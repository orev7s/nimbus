#!/bin/bash
set -euo pipefail

# Per-container identity. All env provided by docker-compose.
SESSION="${SESSION:-s1}"
: "${TZ:=UTC}"
: "${ACCEPT_LANG:=en-US,en;q=0.9}"
: "${SCREEN:=1280x720x24}"
: "${HWC:=4}"
: "${UA:=Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0}"

PROFILE=/home/ff/.mozilla/firefox/profile
TORDIR=/var/lib/tor-${SESSION}

# --- timezone ---------------------------------------------------------------
ln -sf "/usr/share/zoneinfo/${TZ}" /etc/localtime
echo "${TZ}" > /etc/timezone

# --- tor: own data dir, own circuit ----------------------------------------
mkdir -p "${TORDIR}" && chmod 700 "${TORDIR}"
: > /var/log/tor.log
# SocksPort is reachable only on the private `nimbus` docker network and is
# never published; Firefox in this container still uses 127.0.0.1:9050.
tor --DataDirectory "${TORDIR}" \
    --SocksPort 0.0.0.0:9050 \
    --ControlPort 127.0.0.1:9051 \
    --CookieAuthentication 1 \
    --Log "notice file /var/log/tor.log" &
echo "[entrypoint] waiting for tor bootstrap..."
for _ in $(seq 1 180); do
    grep -q "Bootstrapped 100%" /var/log/tor.log && break
    sleep 1
done
grep -q "Bootstrapped 100%" /var/log/tor.log \
    || { echo "[entrypoint] tor failed to bootstrap"; tail -n 20 /var/log/tor.log; exit 1; }
echo "[entrypoint] tor ready"

# --- firefox profile --------------------------------------------------------
su ff -s /bin/bash -c \
    "firefox-esr -CreateProfile 'default ${PROFILE}'" >/dev/null 2>&1 || true
mkdir -p "${PROFILE}/extensions"

cat > "${PROFILE}/user.js" <<EOF
// managed by browser-lab entrypoint
user_pref("network.proxy.type", 1);
user_pref("network.proxy.socks", "127.0.0.1");
user_pref("network.proxy.socks_port", 9050);
user_pref("network.proxy.socks_version", 5);
user_pref("network.proxy.socks_remote_dns", true);
user_pref("network.proxy.no_proxies_on", "");
user_pref("media.peerconnection.enabled", false);
user_pref("general.useragent.override", "${UA}");
user_pref("dom.maxHardwareConcurrency", ${HWC});
user_pref("webgl.enable-debug-renderer-info", false);
user_pref("webgl.disabled", false);
user_pref("intl.accept_languages", "${ACCEPT_LANG}");
user_pref("intl.locale.requested", "${ACCEPT_LANG%%,*}");
user_pref("privacy.resistFingerprinting", false);
user_pref("privacy.trackingprotection.enabled", true);
// keep the five sessions from collapsing to one identical fingerprint
user_pref("extensions.autoDisableScopes", 0);
user_pref("extensions.enabledScopes", 15);
// first-run / telemetry / update noise off
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("browser.startup.homepage", "about:blank");
user_pref("browser.startup.page", 0);
user_pref("browser.aboutwelcome.enabled", false);
user_pref("browser.newtabpage.enabled", false);
user_pref("browser.tabs.warnOnClose", false);
user_pref("startup.homepage_welcome_url", "");
user_pref("datareporting.healthreport.uploadEnabled", false);
user_pref("datareporting.policy.dataSubmissionEnabled", false);
user_pref("toolkit.telemetry.enabled", false);
user_pref("toolkit.telemetry.unified", false);
user_pref("app.update.enabled", false);
user_pref("app.update.auto", false);
user_pref("extensions.update.enabled", false);
user_pref("browser.search.update", false);
user_pref("browser.sessionstore.resume_from_crash", false);
user_pref("signon.rememberSignons", false);
EOF

cp /opt/canvasblocker.xpi "${PROFILE}/extensions/CanvasBlocker@kkapsner.de.xpi"
chown -R ff:ff /home/ff/.mozilla

# --- X stack ----------------------------------------------------------------
# -ac: no X access control so root-run helpers and the ff user share the display
Xvfb :1 -screen 0 "${SCREEN}" -ac -nolisten tcp &
sleep 1
export DISPLAY=:1
openbox --config-file /usr/local/etc/openbox-rc.xml >/var/log/openbox.log 2>&1 &
sleep 1

/usr/local/bin/start-firefox.sh

x11vnc -display :1 -forever -shared -nopw -localhost -rfbport 5900 \
    >/var/log/x11vnc.log 2>&1 &
sleep 1
websockify --web /usr/share/novnc 6080 127.0.0.1:5900 \
    >/var/log/websockify.log 2>&1 &

echo "[entrypoint] ${SESSION} ready: ${SCREEN} TZ=${TZ} lang=${ACCEPT_LANG}"
wait
