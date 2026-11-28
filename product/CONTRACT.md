# Nimbus Browser — build contract (read before coding)

Turning the working 5-session Tor lab into a self-hosted, **profile-based** product:
one container to run, a landing page, create/open/settings/delete/regenerate profiles,
each browser isolated (own profile + own Tor circuit + own fingerprint), ~1 GB RAM each.

Base dir: `/home/ubuntu/projects/browser-lab/product/`
The **browser image already exists** as `browser-lab:latest` (Debian + firefox-esr + tor +
Xvfb/openbox/x11vnc/websockify/noVNC + CanvasBlocker). Its entrypoint accepts env:
`SESSION, TZ, ACCEPT_LANG, SCREEN, HWC, UA`. Do not rename that image.

## Split of work (do NOT edit the other side's files)

| Area | Owner | Paths |
|---|---|---|
| Manager service, API, orchestration, compose, README | **Agent A** | `product/manager/**`, `product/compose.yml`, `product/.env.example`, `product/README.md` |
| Wrapper page, mobile controls, fullscreen/maximize, noVNC UX | **Agent B** | `product/web/**`, `browser-lab/entrypoint.sh`, `browser-lab/start-firefox.sh`, `browser-lab/Dockerfile` |

Cross-boundary rules:
- Agent A serves static files from `product/web/` (mount `../web:/app/web:ro`) and only
  substitutes the single token `__LAB__` in `wrapper.html` and `index.html`.
- Agent B must NOT need any other server-side substitution. Any data the page needs comes
  from `window.LAB` (see below) or from the API.
- Agent A must not modify `product/web/**`; Agent B must not modify `product/manager/**`.

## Runtime model (Agent A)

- Single service `manager` (Python + aiohttp), published on `${LAB_PORT:-8080}:8080`.
- Mounts `/var/run/docker.sock` to launch/stop browser containers.
- All containers (manager + browsers) share a user-defined Docker network `nimbus`
  (manager creates it if missing). The manager reaches a browser as `http://bl-<id>:6080`.
  Browser containers are **not** published on the host; the manager is the only front door.
- Browser container run per profile:
  `docker run -d --name bl-<id> --network nimbus --memory 1g --shm-size 256m
   -v <DATA_DIR>/<id>:/home/ff/.mozilla -e SESSION=<id> -e TZ=.. -e ACCEPT_LANG=.. -e SCREEN=.. -e HWC=.. -e UA=.. browser-lab:latest`
- Ephemeral profiles: on wipe, stop the container, delete `<DATA_DIR>/<id>`, recreate empty.
- State file: `<DATA_DIR>/profiles.json`.
- Manager also mounts the repo read-only at `/browser` and **builds `browser-lab:latest`
  from `/browser/Dockerfile` if the image is missing**, so a fresh VPS needs only
  `docker compose up -d --build`.
- `compose.yml` declares a fixed-name network `nimbus` and attaches `manager` to it, so the
  manager can start browser containers onto the same network.

### Manager HTTP surface
- `GET /`                      → landing page (`web/index.html`, `__LAB__` substituted)
- `GET /f/<id>`                → wrapper page (`web/wrapper.html`, `__LAB__` substituted)
- `GET /v/<id>/<rest...>`      → reverse proxy (HTTP **and** WebSocket) to the profile's
                                 `http://bl-<id>:6080/<rest...>` (websockify / noVNC)
- `GET /api/profiles`          → `[{id,name,state,ephemeral,exit_ip,tz,lang,screen,hwc,ua,proxy,created}]`
- `POST /api/profiles`         → create (json: {name?, ephemeral?, proxy?}) → profile
- `PATCH /api/profiles/<id>`   → update settings ({name,ephemeral})
- `POST /api/profiles/<id>/open`      → ensure container up, return `{url:"/f/<id>"}`
- `POST /api/profiles/<id>/regenerate`→ new Tor circuit + new fingerprint (recreate container), keep or wipe data per `wipe` flag
- `POST /api/profiles/<id>/wipe`      → clear cookies/storage (delete data dir, restart)
- `POST /api/profiles/<id>/close`     → stop container; **if ephemeral, wipe**
- `POST /api/profiles/<id>/heartbeat` → called every ~5 s by the wrapper while open
- `DELETE /api/profiles/<id>`         → destroy (stop+rm container, delete data dir, forget)
- Auth: if env `LAB_TOKEN` is set, require `?token=` (or `X-Lab-Token` header / `lab_token` cookie).
  The landing page must accept `/?token=...` and keep it in the URL for links.

### Ephemeral "erase on close"
Wrapper posts `/api/profiles/<id>/heartbeat` every 5 s. If an ephemeral profile has no
heartbeat for `IDLE_WIPE_SECONDS` (default 60), the manager wipes it. `close` also wipes.

## `window.LAB` contract (Agent A injects, Agent B consumes)

`wrapper.html` and `index.html` contain the literal token `__LAB__` once, inside
`<script>window.LAB = __LAB__;</script>`. Agent A replaces it with JSON:

```json
{ "token": "...", "base": "", "id": "abc123", "name": "Profile 1",
  "api": "/api", "vncPath": "/v/abc123/", "wsPath": "/v/abc123/websockify" }
```

`index.html` gets `id:null` and uses `api` + `base` to list/create profiles.
Agent B's `mobile.js` uses only `window.LAB`.

## Front-end requirements (Agent B)

1. **Wrapper `/f/<id>`**: hosts noVNC in an **iframe** to
   `LAB.vncPath + "vnc.html?autoconnect=1&resize=scale&reconnect=1&path=" + LAB.wsPath`
   filling the viewport. Same-origin, so the toolbar may talk to the iframe.
2. **Fullscreen**: (a) the Firefox window inside the container must open **maximized** so
   the VNC desktop isn't a small window in a big black screen — fix in `start-firefox.sh`
   (e.g. `wmctrl`/`xdotool` after launch, or openbox `Maximize` rules); (b) a page
   **Fullscreen** button that requests browser fullscreen on the wrapper so it fills a phone.
   Verify with an `xwd` screenshot: Firefox fills the whole Xvfb screen.
3. **Mobile controls** toolbar (works on a phone): show/hide on-screen keyboard, modifier
   keys **Ctrl Alt Shift Esc Tab**, arrow keys, Ctrl+V paste, fullscreen, reload, back.
   Prefer noVNC's own extra-keys bar; if driving keys from outside, dispatch real
   `KeyboardEvent`s into the same-origin iframe's document **and** focus the canvas.
   Add a text field to paste typeable text (clipboard) into the remote.
4. **Touch**: ensure `resize=scale`, pinch/scroll work; big tap targets; toolbar collapses.
5. Keep it dependency-free (vanilla JS/CSS). No build step.

## Acceptance (both agents, run it)
- `cd product && docker compose up -d` → landing at `http://<host>:${LAB_PORT}/` returns 200.
- Create a profile via the UI → a `bl-<id>` container starts; `/f/<id>` shows the desktop
  **maximized**; exit IP is shown.
- Delete removes the container and data dir. Regenerate changes the exit IP. Ephemeral
  wipes after close.
- `docker stats` shows each browser near/below 1 GB.
- Provide evidence: `docker compose ps`, a screenshot of a maximized session, curl output of
  the API, and the exit IP before/after regenerate.
