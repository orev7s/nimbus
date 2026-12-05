"""Docker orchestration for the manager.

Wraps the `docker` SDK: ensure the shared network and browser image exist,
start/stop/remove one browser container per profile, read the profile's Tor
exit IP and drive its exit-IP lock. All calls are blocking, so callers run them
via asyncio.to_thread.
"""
import json
import os
import shutil
import socket

import docker
from docker.errors import ImageNotFound, NotFound

IMAGE = "browser-lab:latest"
NETWORK = "nimbus"
BUILD_CONTEXT = os.environ.get("BROWSER_SRC", "/browser")
MOUNT = "/home/ff/.mozilla"
FPS = os.environ.get("VNC_FPS", "30")
MEM_LIMIT = os.environ.get("BROWSER_MEM", "1g")
# RAM + swap. The kernel OOM-kills Firefox tab processes at the RAM limit, so
# allow some swap instead of letting heavy sites crash the tab.
MEMSWAP_LIMIT = os.environ.get("BROWSER_SWAP", "2g")


class DockerOps:
    def __init__(self, data_dir):
        self.client = docker.from_env()
        self.job_provider = lambda pid: None   # set by app.py: pid -> job dict or None
        self.data_dir = data_dir                 # path inside the manager container
        self.host_data_dir = self._host_data_dir()

    # -- host path resolution -------------------------------------------------
    def _host_data_dir(self):
        """The bind-mount source on the HOST for DATA_DIR.

        Browser containers are launched through the host daemon, so the bind
        source must be a host path. When DATA_DIR is itself a bind mount (the
        compose case) we recover the host path from our own container inspect;
        otherwise assume we are running directly on the host.
        """
        try:
            me = self.client.containers.get(socket.gethostname())
            for m in me.attrs.get("Mounts", []):
                if m.get("Destination") == self.data_dir and m.get("Type") == "bind":
                    return m["Source"]
        except Exception:
            pass
        return self.data_dir

    def host_dir(self, pid):
        return os.path.join(self.host_data_dir, pid)

    def local_dir(self, pid):
        return os.path.join(self.data_dir, pid)

    # -- setup ----------------------------------------------------------------
    def ensure_network(self):
        try:
            self.client.networks.get(NETWORK)
        except NotFound:
            self.client.networks.create(NETWORK, driver="bridge")

    def ensure_image(self):
        try:
            self.client.images.get(IMAGE)
            return False
        except ImageNotFound:
            self.client.images.build(
                path=BUILD_CONTEXT, dockerfile="Dockerfile",
                tag=IMAGE, rm=True, forcerm=True,
            )
            return True

    # -- containers -----------------------------------------------------------
    def states(self):
        """One docker call for every browser container: {pid: 'running'|'stopped'}."""
        out = {}
        try:
            for c in self.client.containers.list(all=True, filters={"name": "bl-"}):
                if c.name.startswith("bl-"):
                    out[c.name[3:]] = "running" if c.status == "running" else "stopped"
        except Exception:  # noqa: BLE001
            pass
        return out

    def state(self, pid):
        try:
            c = self.client.containers.get(f"bl-{pid}")
            return "running" if c.status == "running" else "stopped"
        except NotFound:
            return "off"

    def _run(self, pid, fp, iplock=True):
        name = f"bl-{pid}"
        try:
            self.client.containers.get(name).remove(force=True)
        except NotFound:
            pass
        self._write_job(pid)
        self.client.containers.run(
            IMAGE, name=name, detach=True, network=NETWORK, init=True,
            mem_limit=MEM_LIMIT, memswap_limit=MEMSWAP_LIMIT, shm_size="256m",
            pids_limit=512,
            volumes={self.host_dir(pid): {"bind": MOUNT, "mode": "rw"}},
            environment={
                "SESSION": pid, "TZ": fp["tz"], "ACCEPT_LANG": fp["lang"],
                "SCREEN": fp["screen"], "HWC": str(fp["hwc"]), "UA": fp["ua"],
                "IPLOCK": "1" if iplock else "0", "FPS": FPS,
            },
        )

    def _write_job(self, pid):
        """Put this profile's startup job (or nothing) where the entrypoint reads it."""
        path = os.path.join(self.local_dir(pid), "nimbus-job.json")
        try:
            job = self.job_provider(pid)
        except Exception:  # noqa: BLE001
            job = None
        try:
            os.makedirs(self.local_dir(pid), exist_ok=True)
            if job:
                with open(path, "w") as fh:
                    json.dump(job, fh)
            elif os.path.exists(path):
                os.remove(path)
        except OSError:
            pass

    def ensure_running(self, pid, fp, iplock=True):
        name = f"bl-{pid}"
        try:
            c = self.client.containers.get(name)
            if c.status != "running":
                c.start()
            return
        except NotFound:
            pass
        self._run(pid, fp, iplock)

    def recreate(self, pid, fp, wipe=False, iplock=True):
        if wipe:
            self.wipe_dir(pid)
        else:
            # a regenerated profile must get a NEW exit, not its old pinned relay
            try:
                os.remove(os.path.join(self.local_dir(pid), "exit_fp"))
            except OSError:
                pass
        self._run(pid, fp, iplock)

    def stop(self, pid):
        try:
            self.client.containers.get(f"bl-{pid}").stop(timeout=5)
        except NotFound:
            pass

    def remove(self, pid):
        try:
            self.client.containers.get(f"bl-{pid}").remove(force=True)
        except NotFound:
            pass

    def wipe_dir(self, pid):
        """Clear a profile's data, then recreate it empty (per contract)."""
        d = self.local_dir(pid)
        shutil.rmtree(d, ignore_errors=True)
        os.makedirs(d, exist_ok=True)

    def remove_dir(self, pid):
        """Delete a profile's data dir entirely (used by DELETE)."""
        shutil.rmtree(self.local_dir(pid), ignore_errors=True)

    def exit_ip(self, pid):
        try:
            c = self.client.containers.get(f"bl-{pid}")
            if c.status != "running":
                return ""
            r = c.exec_run(
                "curl -s --max-time 12 --socks5-hostname 127.0.0.1:9050 "
                "https://icanhazip.com"
            )
            return r.output.decode(errors="replace").strip()
        except Exception:
            return ""

    # -- exit-IP lock ---------------------------------------------------------
    def iplock(self, pid, *args):
        """Run iplock.py inside the container; returns (exit_code, output)."""
        c = self.client.containers.get(f"bl-{pid}")
        r = c.exec_run(["/usr/local/bin/iplock.py", *args])
        return r.exit_code, r.output.decode(errors="replace").strip()

    def pinned(self, pid):
        """True when the profile currently holds a pinned exit relay."""
        return os.path.isfile(os.path.join(self.local_dir(pid), "exit_fp"))
