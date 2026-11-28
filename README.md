# Nimbus — self-hosted multi-profile Tor browser

Spin up as many **isolated browser profiles** as you want on one VPS. Each profile is
its own container with its own Firefox profile, its own **Tor circuit**, and its own
randomized fingerprint (timezone, language, screen size, user-agent,
hardware-concurrency; canvas/WebGL/audio randomized; WebRTC off). Open them from one
web page, fullscreen, with a mobile toolbar. ~1 GB RAM per browser.

## One-line install

```bash
curl -fsSL https://raw.githubusercontent.com/orev7s/nimbus/main/install.sh | bash
```

It installs Docker if needed, builds the images, starts everything, and prints your URL
with an access token. Open that URL and hit **Create profile**.

Options: `LAB_PORT=8080` (host port), `NIMBUS_DIR=~/nimbus` (install dir). Example:

```bash
LAB_PORT=9000 curl -fsSL https://raw.githubusercontent.com/orev7s/nimbus/main/install.sh | bash
```

Open the chosen TCP port in your firewall / cloud security group.

## What you get

- **Create profile** → a new browser container (≤1 GB) with a fresh fingerprint + Tor exit.
- **Open** → maximized remote browser in noVNC, fullscreen-capable.
- **Mobile toolbar** → Fullscreen, keyboard show/hide, Ctrl/Alt/Shift/Esc/Tab, arrows,
  Paste, Reload, Back, and a “type text to remote” box.
- **Settings** → rename, toggle **erase-on-close** (ephemeral).
- **Regenerate** → new Tor circuit + new fingerprint.
- **Delete** → removes the container and its data.
- Ephemeral profiles wipe on close and after ~60 s of inactivity.

Profiles never publish their own ports — the **manager** is the only front door and
reverse-proxies noVNC (HTTP + WebSocket) to each browser container.

## Manual install

```bash
git clone https://github.com/orev7s/nimbus
cd nimbus/product
printf 'LAB_PORT=8080\nLAB_TOKEN=%s\n' "$(openssl rand -hex 12)" > .env
docker build -t browser-lab:latest ..        # the browser image
docker compose up -d --build                 # the manager
```

Then open `http://<your-ip>:8080/?token=<your-token>`.

## Architecture

```
browser → Caddy-less single front door: manager (:8080) ── HTTP + WS ── bl-<id>:6080 (noVNC)
                                                          │
                                          docker.sock ────┴── creates/removes bl-<id> containers
```

- `Dockerfile` — the browser image: Debian + firefox-esr + tor + Xvfb + openbox +
  x11vnc + websockify + noVNC + CanvasBlocker.
- `product/manager/` — aiohttp app: profile lifecycle, HTTP+WebSocket reverse proxy,
  token auth, ephemeral reaper.
- `product/web/` — landing page and the noVNC wrapper with the mobile toolbar.
- `product/compose.yml` — the `manager` service and the `nimbus` Docker network.

## Security & limits

- The manager mounts `/var/run/docker.sock` (root-equivalent on the host). Run it on a
  VPS you control.
- `LAB_TOKEN` is the only auth. Keep the URL with the token private.
- **Tor exits are publicly listable**; some sites flag or CAPTCHA them. Browser
  fingerprint isolation is real, but **IP and server-side signals still dominate**.
- Public/free proxies are untrusted — don't log into real accounts through them.
- `product/data/` is written by the manager container (root-owned files on the host).

MIT licensed. See `product/README.md` for manager details and `product/CONTRACT.md`
for the API.
