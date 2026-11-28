# Nimbus Browser — manager

Self-hosted, multi-profile Tor browser. One service (`manager`, a small Python
aiohttp app) is the only front door: it creates/opens/regenerates/wipes/deletes
browser profiles, proxies noVNC to each browser over HTTP and WebSocket, and
erases ephemeral profiles automatically.

Each profile is its own `bl-<id>` container: own Firefox profile, own Tor
circuit, own fingerprint (timezone, language, screen, hardwareConcurrency, UA),
~1 GB RAM, no host port of its own.

## Deploy (one command)

```bash
cd product
docker compose up -d --build
```

Open `http://<host>:${LAB_PORT:-8080}/`. If `LAB_TOKEN` is unset the manager
generates one and prints it in the log:

```bash
docker compose logs manager | grep token
```

Then visit `http://<host>:8080/?token=<token>`; the landing page keeps the token
in the URL for its links. Set `LAB_TOKEN` in `.env` (see `.env.example`) for a
fixed secret.

The manager needs the Docker socket (mounted) to launch browser containers. On
first run, if `browser-lab:latest` is missing it builds it from `../Dockerfile`
(the repo is mounted read-only at `/browser`). No pre-built image required.

## Layout

- `manager/app.py` — HTTP surface, profile store, reverse proxy, idle wiper.
- `manager/dockerops.py` — network/image/container orchestration.
- `manager/fingerprints.py` — randomised per-profile fingerprint.
- `compose.yml` — the `manager` service plus the shared `nimbus` network.
- `data/` — profile state (`profiles.json`) and per-profile Firefox data.
- `../web/` — landing/wrapper pages, mounted read-only at `/app/web`.

## Notes

- **Firewall / ports.** Only `${LAB_PORT}` needs to be reachable. Browser
  containers are on the internal `nimbus` network and are never published, so
  don't open 6080/310x. On a cloud VPS allow the port in the provider's security
  group (e.g. TCP 8080) in addition to any host firewall.
- **ARM / amd64.** The manager image and the browser image are multi-arch
  (`python:3.12-slim` and `debian:bookworm` both ship arm64 and amd64) and the
  build is architecture-neutral, so the same command works on either. Expect the
  first build to be slower on ARM.
- **Ephemeral profiles** post a heartbeat every ~5 s while open and are wiped
  after `IDLE_WIPE_SECONDS` (default 60) without one, and on `close`.
- Do not run this against the existing 5-session lab on port 8080 at the same
  time; use `LAB_PORT=8090` for a side-by-side test.
