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

Options: `LAB_PORT=8080` (HTTP/noVNC port), `SOCKS_PORT=8091` (SOCKS5 port for
"use my own browser"), `NIMBUS_DIR=~/nimbus` (install dir). Example:

```bash
LAB_PORT=9000 SOCKS_PORT=9091 curl -fsSL https://raw.githubusercontent.com/orev7s/nimbus/main/install.sh | bash
```

Open the chosen TCP ports in your firewall / cloud security group.

## What you get

- **Create profile** → a new browser container (≤1 GB) with a fresh fingerprint + Tor exit.
- **Open** → maximized remote browser in noVNC, fullscreen-capable.
- **Use my browser** → copyable SOCKS5 endpoint (username = profile id, password =
  token) to route your own browser through that profile's Tor circuit — no VNC,
  native speed.
- **Mobile toolbar** → Fullscreen, keyboard show/hide, Ctrl/Alt/Shift/Esc/Tab, arrows,
  Paste, Reload, Back, and a “type text to remote” box.
- **Settings** → rename, toggle **erase-on-close** (ephemeral).
- **Regenerate** → new Tor circuit + new fingerprint.
- **Delete** → removes the container and its data.
- Ephemeral profiles wipe on close and after ~60 s of inactivity.

Profiles never publish their own ports — the **manager** is the only front door and
reverse-proxies noVNC (HTTP + WebSocket) to each browser container, plus an
authenticated SOCKS5 listener for "use my own browser".

## Use your own browser (fast, no VNC)

Each profile card's **Use my browser** panel shows a standard SOCKS5 endpoint:
host = your server, port = `SOCKS_PORT` (default **8091**), username = the
profile id, password = your token. Tor resolves DNS at the exit, so turn on
remote/proxy DNS.

- **Android (NekoBox/sing-box):** install NekoBox or sing-box, add a **SOCKS5**
  outbound with these values, turn on **VPN / TUN mode**, enable **remote DNS**,
  then browse in any browser.
- **Desktop:** set the browser's SOCKS5 proxy to the same host/port with these
  credentials (SOCKS v5, proxy DNS on).

Open the extra TCP port (`SOCKS_PORT`, default 8091) in your firewall / cloud
security group as well. After upgrading, an existing profile needs one
**Regenerate** (or a manager restart) before its container has the new browser
image's `0.0.0.0:9050` Tor bind.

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
browser → manager (:8080) ── HTTP + WS ── bl-<id>:6080 (noVNC)
        └ manager (:8091) ── SOCKS5 ────── bl-<id>:9050 (Tor, private net)
                             │
                 docker.sock ┴── creates/removes bl-<id> containers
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

## Startup job

On the landing page, **Startup job > Set up** opens a throwaway browser. Go to your site, press the
button you always press (for example *Sign in*), then tap **Done**. Nimbus remembers the site and the
button (by its text and selector, not screen position). New profiles have **Run the startup job when
this browser starts** switched on; each time such a browser starts it waits for Tor, opens the site and
presses the button. Touching the screen or keyboard cancels it. Text typed into fields is never
recorded, and query strings are not saved.
