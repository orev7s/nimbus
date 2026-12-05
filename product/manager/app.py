"""Nimbus manager: single aiohttp service that owns the HTTP surface, the
profile store, browser-container orchestration and the noVNC reverse proxy.

See ../CONTRACT.md for the full contract.
"""
import asyncio
import json
import logging
import os
import secrets
import time
from pathlib import Path

import aiohttp
from aiohttp import web

from dockerops import DockerOps
from fingerprints import new_fingerprint
from restore import restore_action
import socks5

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("manager")

DATA_DIR = os.environ.get("DATA_DIR", "/data")
WEB_ROOT = Path(os.environ.get("WEB_ROOT", "/app/web"))
STATE_FILE = os.path.join(DATA_DIR, "profiles.json")
IDLE_WIPE_SECONDS = int(os.environ.get("IDLE_WIPE_SECONDS", "60"))
TOKEN = os.environ.get("LAB_TOKEN", "").strip() or secrets.token_urlsafe(24)
SOCKS_PORT = int(os.environ.get("SOCKS_PORT", "8091"))
SOCKS_BIND = os.environ.get("SOCKS_BIND", "0.0.0.0")
IP_TTL = 30
IP_NEG_TTL = 5
HOP = {"connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
       "te", "trailers", "transfer-encoding", "upgrade"}


# --------------------------------------------------------------------------- store
class Store:
    def __init__(self, path):
        self.path = path
        self.profiles = []
        self.job = None            # saved startup job: {"url", "steps"} or None
        self.load()

    def load(self):
        try:
            data = json.loads(Path(self.path).read_text())
            self.profiles = data["profiles"]
            self.job = data.get("job")
        except Exception:
            self.profiles = []
            self.job = None

    def save(self):
        tmp = self.path + ".tmp"
        Path(tmp).write_text(json.dumps({"profiles": self.profiles, "job": self.job}))
        os.replace(tmp, self.path)

    def get(self, pid):
        return next((p for p in self.profiles if p["id"] == pid), None)

    def add(self, p):
        self.profiles.append(p)
        self.save()

    def remove(self, pid):
        self.profiles = [p for p in self.profiles if p["id"] != pid]
        self.save()


# --------------------------------------------------------------------------- app
store = Store(STATE_FILE)
ops = DockerOps(DATA_DIR)
ip_cache = {}          # pid -> (ip, ts)


def job_for(pid):
    """What the browser container for this profile should do at start."""
    p = store.get(pid)
    if not p:
        return None
    if p.get("recording"):
        return {"mode": "record"}
    j = store.job
    if j and j.get("steps") and p.get("job_on", False):
        return {"mode": "run", "url": j["url"], "steps": j["steps"]}
    return None


ops.job_provider = job_for


def serialize(p, states=None):
    fp = p["fp"]
    state = states.get(p["id"], "off") if states is not None else ops.state(p["id"])
    return {
        "id": p["id"], "name": p["name"], "state": state,
        "iplock": p.get("iplock", True), "pinned": ops.pinned(p["id"]), "job_on": bool(p.get("job_on", False)),
        "ephemeral": p["ephemeral"], "proxy": p.get("proxy"),
        "exit_ip": get_ip(p["id"]) if state == "running" else "", "tz": fp["tz"], "lang": fp["lang"],
        "screen": fp["screen"], "hwc": fp["hwc"], "ua": fp["ua"],
        "created": p["created"],
    }


ip_pending = set()


def schedule_ip(pid):
    """Refresh a profile's exit IP in the background; never block a request."""
    if pid in ip_pending:
        return
    ip_pending.add(pid)

    async def job():
        try:
            ip = await asyncio.to_thread(ops.exit_ip, pid)
            ip_cache[pid] = (ip, time.time())
        finally:
            ip_pending.discard(pid)

    asyncio.get_running_loop().create_task(job())


def get_ip(pid):
    """Cached exit IP, instantly. A stale/missing value triggers a background refresh."""
    now = time.time()
    cached = ip_cache.get(pid)
    if cached:
        ttl = IP_TTL if cached[0] else IP_NEG_TTL
        if now - cached[1] < ttl:
            return cached[0]
    schedule_ip(pid)
    return cached[0] if cached else ""


def web_page(name, lab):
    """Serve a page from WEB_ROOT, substituting the single __LAB__ token.
    Falls back to a small built-in page when Agent B's web/ is absent."""
    f = WEB_ROOT / name
    if f.is_file():
        html = f.read_text()
        return html.replace("__LAB__", json.dumps(lab))
    return (
        "<!doctype html><meta charset=utf-8><title>Nimbus</title>"
        "<h1>Nimbus manager</h1>"
        "<p>web/%s is not installed yet.</p>"
        "<script>window.LAB = %s;</script>" % (name, json.dumps(lab))
    )


def lab_json(pid=None, name=None, rec=False):
    return {
        "token": TOKEN, "base": "", "id": pid, "name": name,
        "api": "/api", "vncPath": f"/v/{pid}/" if pid else None,
        "wsPath": f"v/{pid}/websockify" if pid else None,
        "socksPort": SOCKS_PORT, "recording": bool(rec),
    }


# --------------------------------------------------------------------------- auth
@web.middleware
async def auth_mw(request, handler):
    tok = (request.query.get("token") or request.headers.get("X-Lab-Token")
           or request.cookies.get("lab_token"))
    if not TOKEN or tok == TOKEN:
        resp = await handler(request)
        if (TOKEN and request.query.get("token") == TOKEN
                and not isinstance(resp, web.WebSocketResponse)):
            resp.set_cookie("lab_token", TOKEN, httponly=True, samesite="Lax")
        return resp
    return web.Response(status=401, text="unauthorized")


# --------------------------------------------------------------------------- handlers
async def index(request):
    return web.Response(text=web_page("index.html", lab_json()),
                        content_type="text/html")


async def wrapper(request):
    pid = request.match_info["id"]
    p = store.get(pid)
    if not p:
        raise web.HTTPNotFound(text="no such profile")
    lab = lab_json(pid, p["name"], p.get("recording"))
    return web.Response(text=web_page("wrapper.html", lab), content_type="text/html")


async def list_profiles(request):
    states = await asyncio.to_thread(ops.states)
    return web.json_response([serialize(p, states) for p in store.profiles if not p.get("recording")])


async def create_profile(request):
    try:
        body = await request.json()
    except Exception:
        body = {}
    pid = secrets.token_hex(4)
    p = {
        "id": pid,
        "name": body.get("name") or f"Profile {len(store.profiles) + 1}",
        "ephemeral": bool(body.get("ephemeral", False)),
        "proxy": body.get("proxy"),
        "job_on": bool(body.get("job_on", bool(store.job))),
        "fp": new_fingerprint(),
        "created": int(time.time()),
        "last_heartbeat": int(time.time()),
    }
    ops.wipe_dir(pid)
    store.add(p)
    await asyncio.to_thread(ops.ensure_running, pid, p["fp"], p.get("iplock", True))
    return web.json_response(serialize(p), status=201)


async def patch_profile(request):
    p = store.get(request.match_info["id"])
    if not p:
        raise web.HTTPNotFound()
    body = await request.json()
    if "name" in body and body["name"]:
        p["name"] = body["name"]
    if "ephemeral" in body:
        p["ephemeral"] = bool(body["ephemeral"])
    if "iplock" in body and bool(body["iplock"]) != p.get("iplock", True):
        p["iplock"] = bool(body["iplock"])
        if await asyncio.to_thread(ops.state, p["id"]) == "running":
            await asyncio.to_thread(ops.iplock, p["id"], "pin" if p["iplock"] else "unpin")
    if "job_on" in body:
        p["job_on"] = bool(body["job_on"])      # takes effect the next time the browser starts
    store.save()
    return web.json_response(serialize(p))


async def wait_ready(app, pid, timeout=90):
    """Wait until the profile's websockify/noVNC port answers, so Open never 502s."""
    url = f"http://bl-{pid}:6080/"
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            async with app["session"].get(url, timeout=aiohttp.ClientTimeout(total=3)) as r:
                if r.status < 500:
                    return True
        except Exception:  # noqa: BLE001
            pass
        await asyncio.sleep(1)
    return False


async def open_profile(request):
    p = store.get(request.match_info["id"])
    if not p:
        raise web.HTTPNotFound()
    p["last_heartbeat"] = int(time.time())
    store.save()
    await asyncio.to_thread(ops.ensure_running, p["id"], p["fp"], p.get("iplock", True))
    await wait_ready(request.app, p["id"])
    return web.json_response({"url": f"/f/{p['id']}"})


async def regenerate(request):
    p = store.get(request.match_info["id"])
    if not p:
        raise web.HTTPNotFound()
    try:
        body = await request.json()
    except Exception:
        body = {}
    p["fp"] = new_fingerprint()
    ip_cache.pop(p["id"], None)
    store.save()
    await asyncio.to_thread(ops.recreate, p["id"], p["fp"], bool(body.get("wipe")), p.get("iplock", True))
    return web.json_response(serialize(p))


async def wipe(request):
    p = store.get(request.match_info["id"])
    if not p:
        raise web.HTTPNotFound()
    ip_cache.pop(p["id"], None)
    await asyncio.to_thread(ops.recreate, p["id"], p["fp"], True, p.get("iplock", True))
    return web.json_response(serialize(p))


async def close_profile(request):
    p = store.get(request.match_info["id"])
    if not p:
        raise web.HTTPNotFound()
    await asyncio.to_thread(ops.stop, p["id"])
    if p["ephemeral"]:
        ip_cache.pop(p["id"], None)
        await asyncio.to_thread(ops.wipe_dir, p["id"])
    return web.json_response({"ok": True})


async def heartbeat(request):
    p = store.get(request.match_info["id"])
    if not p:
        raise web.HTTPNotFound()
    p["last_heartbeat"] = int(time.time())
    store.save()
    return web.json_response({"ok": True})


async def delete_profile(request):
    pid = request.match_info["id"]
    p = store.get(pid)
    if not p:
        raise web.HTTPNotFound()
    ip_cache.pop(pid, None)
    await asyncio.to_thread(ops.remove, pid)
    await asyncio.to_thread(ops.remove_dir, pid)
    store.remove(pid)
    return web.json_response({"ok": True})


# --------------------------------------------------------------------------- proxy
async def newip(request):
    """Pick a fresh exit relay on purpose (re-pinned when the IP lock is on)."""
    p = store.get(request.match_info["id"])
    if not p:
        raise web.HTTPNotFound()
    if await asyncio.to_thread(ops.state, p["id"]) != "running":
        raise web.HTTPConflict(text="profile is not running")
    args = ["newip"] + (["lock"] if p.get("iplock", True) else [])
    code, out = await asyncio.to_thread(ops.iplock, p["id"], *args)
    ip_cache.pop(p["id"], None)
    if code not in (0, 2):
        return web.json_response({"ok": False, "error": out}, status=502)
    return web.json_response({"ok": True})


JOB_MAX_STEPS = 10


def job_summary():
    j = store.job
    if not j:
        return {"job": None}
    return {"job": {"url": j["url"], "steps": [
        {"text": s.get("text") or s.get("aria") or s.get("tag") or "", "url": s.get("url")}
        for s in j["steps"]]}}


async def drop_profile(pid):
    ip_cache.pop(pid, None)
    await asyncio.to_thread(ops.remove, pid)
    await asyncio.to_thread(ops.remove_dir, pid)
    store.remove(pid)


async def get_job(request):
    return web.json_response(job_summary())


async def delete_job(request):
    store.job = None
    store.save()
    return web.json_response({"ok": True})


async def record_job(request):
    """Start a throwaway browser; the extension records what the user clicks in it."""
    for old in [q for q in store.profiles if q.get("recording")]:
        await drop_profile(old["id"])
    pid = secrets.token_hex(4)
    p = {
        "id": pid, "name": "Record startup job", "ephemeral": True, "recording": True,
        "job_on": False, "proxy": None, "fp": new_fingerprint(),
        "created": int(time.time()), "last_heartbeat": int(time.time()),
    }
    ops.wipe_dir(pid)
    store.add(p)
    await asyncio.to_thread(ops.ensure_running, pid, p["fp"], True)
    await wait_ready(request.app, pid)
    return web.json_response({"id": pid, "url": "/f/" + pid})


async def finish_job(request):
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001
        body = {}
    pid = body.get("id")
    p = store.get(pid) if pid else None
    if not p or not p.get("recording"):
        raise web.HTTPNotFound()
    steps = []
    try:
        steps = json.loads(Path(DATA_DIR, pid, "nimbus-out", "recorded.json").read_text()).get("steps", [])
    except Exception:  # noqa: BLE001
        steps = []
    steps = [s for s in steps if isinstance(s, dict) and s.get("url")][:JOB_MAX_STEPS]
    if not steps:
        return web.json_response({"ok": False, "error": "No click recorded yet. Open your site, tap the button you always press, then tap Done."}, status=409)
    store.job = {"url": steps[0]["url"], "steps": steps}
    store.save()
    await drop_profile(pid)
    return web.json_response({"ok": True, **job_summary()})


async def cancel_job(request):
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001
        body = {}
    p = store.get(body.get("id") or "")
    if p and p.get("recording"):
        await drop_profile(p["id"])
    return web.json_response({"ok": True})


async def proxy(request):
    pid = request.match_info["id"]
    rest = request.match_info.get("rest", "")
    if request.headers.get("Upgrade", "").lower() == "websocket":
        return await proxy_ws(request, pid, rest)
    return await proxy_http(request, pid, rest)


async def proxy_http(request, pid, rest):
    url = f"http://bl-{pid}:6080/{rest}"
    if request.query_string:
        url += "?" + request.query_string
    headers = {k: v for k, v in request.headers.items() if k.lower() not in HOP}
    headers.pop("Host", None)
    try:
        async with request.app["session"].get(url, headers=headers) as up:
            body = await up.read()
            resp = web.Response(body=body, status=up.status)
            if up.status == 200:
                resp.headers["Cache-Control"] = "public, max-age=3600"
            for k, v in up.headers.items():
                if k.lower() not in HOP and k.lower() not in ("content-length",):
                    resp.headers[k] = v
            return resp
    except aiohttp.ClientError as e:
        return web.Response(status=502, text=f"upstream unreachable: {e}")


async def proxy_ws(request, pid, rest):
    ws = web.WebSocketResponse(compress=False, heartbeat=30)
    await ws.prepare(request)
    url = f"ws://bl-{pid}:6080/{rest}"
    if request.query_string:
        url += "?" + request.query_string
    proto = request.headers.get("Sec-WebSocket-Protocol")
    protocols = [p.strip() for p in proto.split(",")] if proto else ()

    async def pump(src, dst):
        async for msg in src:
            if msg.type == aiohttp.WSMsgType.TEXT:
                await dst.send_str(msg.data)
            elif msg.type == aiohttp.WSMsgType.BINARY:
                await dst.send_bytes(msg.data)
            elif msg.type == aiohttp.WSMsgType.CLOSE:
                await dst.close()
                break
            elif msg.type == aiohttp.WSMsgType.ERROR:
                break

    try:
        async with request.app["session"].ws_connect(url, protocols=protocols, compress=0, max_msg_size=0) as up:
            t1 = asyncio.ensure_future(pump(ws, up))
            t2 = asyncio.ensure_future(pump(up, ws))
            _, pending = await asyncio.wait({t1, t2}, return_when=asyncio.FIRST_COMPLETED)
            for t in pending:
                t.cancel()
    except Exception as e:
        log.warning("websocket proxy error for %s: %s", pid, e)
    return ws


async def static(request):
    rel = request.match_info.get("tail", "")
    root = WEB_ROOT.resolve()
    target = (root / rel).resolve()
    if root not in target.parents and target != root:
        raise web.HTTPForbidden()
    if target.is_file():
        resp = web.FileResponse(target)
        if rel.startswith("novnc/"):
            resp.headers["Cache-Control"] = "public, max-age=86400"
        return resp
    if rel in ("", "index.html"):
        return web.Response(text=web_page("index.html", lab_json()),
                            content_type="text/html")
    raise web.HTTPNotFound()


# --------------------------------------------------------------------------- wiper
async def wiper(app):
    while True:
        await asyncio.sleep(5)
        now = int(time.time())
        for p in list(store.profiles):
            if p.get("recording") and now - p.get("last_heartbeat", 0) > 600:
                log.info("dropping stale recording profile %s", p["id"])
                await drop_profile(p["id"])
                continue
            if not p["ephemeral"]:
                continue
            if await asyncio.to_thread(ops.state, p["id"]) != "running":
                continue
            if now - p.get("last_heartbeat", 0) > IDLE_WIPE_SECONDS:
                log.info("idle wipe of ephemeral profile %s", p["id"])
                ip_cache.pop(p["id"], None)
                await asyncio.to_thread(ops.stop, p["id"])
                await asyncio.to_thread(ops.wipe_dir, p["id"])


# --------------------------------------------------------------------------- startup
async def restore_profiles():
    """Bring profiles back after a restart; browser containers have no restart policy."""
    counts = {"ensure": 0, "skip": 0, "wipe": 0, "error": 0}
    for p in list(store.profiles):
        try:
            state = await asyncio.to_thread(ops.state, p["id"])
            action = restore_action(p, state)[0]
            if action == "ensure":
                await asyncio.to_thread(ops.ensure_running, p["id"], p["fp"], p.get("iplock", True))
            elif action == "wipe":
                await asyncio.to_thread(ops.wipe_dir, p["id"])
        except Exception as e:  # noqa: BLE001
            counts["error"] += 1
            log.warning("restore failed for %s: %s", p["id"], e)
            continue
        counts[action] += 1
    log.info("restore: %d started, %d left running, %d wiped, %d failed",
             counts["ensure"], counts["skip"], counts["wipe"], counts["error"])


async def on_startup(app):
    if not os.environ.get("LAB_TOKEN", "").strip():
        log.info("LAB_TOKEN unset; generated token: %s", TOKEN)
    os.makedirs(DATA_DIR, exist_ok=True)
    app["session"] = aiohttp.ClientSession()
    built = await asyncio.to_thread(ops.ensure_network)
    log.info("network %s ready", "nimbus")
    if await asyncio.to_thread(ops.ensure_image):
        log.info("built browser-lab:latest from %s", os.environ.get("BROWSER_SRC", "/browser"))
    await restore_profiles()
    app["socks"] = await socks5.start(store, ops, TOKEN, SOCKS_BIND, SOCKS_PORT)
    app["wiper"] = asyncio.create_task(wiper(app))


async def on_cleanup(app):
    app["wiper"].cancel()
    app["socks"].close()
    await app["socks"].wait_closed()
    await app["session"].close()


def make_app():
    app = web.Application(
        middlewares=[
            web.normalize_path_middleware(append_slash=False, remove_slash=False, merge_slashes=True),
            auth_mw,
        ],
        client_max_size=1024 ** 3,
    )
    app.router.add_get("/", index)
    app.router.add_get("/f/{id}", wrapper)
    app.router.add_get("/api/profiles", list_profiles)
    app.router.add_post("/api/profiles", create_profile)
    app.router.add_patch("/api/profiles/{id}", patch_profile)
    app.router.add_post("/api/profiles/{id}/open", open_profile)
    app.router.add_post("/api/profiles/{id}/regenerate", regenerate)
    app.router.add_post("/api/profiles/{id}/wipe", wipe)
    app.router.add_post("/api/profiles/{id}/close", close_profile)
    app.router.add_post("/api/profiles/{id}/heartbeat", heartbeat)
    app.router.add_post("/api/profiles/{id}/newip", newip)
    app.router.add_get("/api/job", get_job)
    app.router.add_delete("/api/job", delete_job)
    app.router.add_post("/api/job/record", record_job)
    app.router.add_post("/api/job/finish", finish_job)
    app.router.add_post("/api/job/cancel", cancel_job)
    app.router.add_delete("/api/profiles/{id}", delete_profile)
    app.router.add_route("*", "/v/{id}/{rest:.*}", proxy)
    app.router.add_get("/{tail:.*}", static)
    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    return app


if __name__ == "__main__":
    web.run_app(make_app(), host="0.0.0.0", port=8080, print=None)
