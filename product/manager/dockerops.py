"""Docker orchestration for the manager.

Wraps the `docker` SDK: ensure the shared network and browser image exist,
start/stop/remove one browser container per profile, and read the profile's
Tor exit IP. All calls are blocking, so callers run them via asyncio.to_thread.
"""
import os
import shutil
import socket

import docker
from docker.errors import ImageNotFound, NotFound

IMAGE = "browser-lab:latest"
NETWORK = "nimbus"
BUILD_CONTEXT = os.environ.get("BROWSER_SRC", "/browser")
MOUNT = "/home/ff/.mozilla"


class DockerOps:
    def __init__(self, data_dir):
        self.client = docker.from_env()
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
    def state(self, pid):
        try:
            c = self.client.containers.get(f"bl-{pid}")
            return "running" if c.status == "running" else "stopped"
        except NotFound:
            return "off"

    def _run(self, pid, fp):
        name = f"bl-{pid}"
        try:
            self.client.containers.get(name).remove(force=True)
        except NotFound:
            pass
        self.client.containers.run(
            IMAGE, name=name, detach=True, network=NETWORK,
            mem_limit="1g", shm_size="256m",
            volumes={self.host_dir(pid): {"bind": MOUNT, "mode": "rw"}},
            environment={
                "SESSION": pid, "TZ": fp["tz"], "ACCEPT_LANG": fp["lang"],
                "SCREEN": fp["screen"], "HWC": str(fp["hwc"]), "UA": fp["ua"],
            },
        )

    def ensure_running(self, pid, fp):
        name = f"bl-{pid}"
        try:
            c = self.client.containers.get(name)
            if c.status != "running":
                c.start()
            return
        except NotFound:
            pass
        self._run(pid, fp)

    def recreate(self, pid, fp, wipe=False):
        if wipe:
            self.wipe_dir(pid)
        self._run(pid, fp)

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
                "curl -s --max-time 15 --socks5-hostname 127.0.0.1:9050 "
                "https://icanhazip.com"
            )
            return r.output.decode(errors="replace").strip()
        except Exception:
            return ""
