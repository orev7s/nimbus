#!/bin/bash
set -euo pipefail

# Per-container identity. All env is provided by the manager.
SESSION="${SESSION:-s1}"
: "${TZ:=UTC}"
: "${ACCEPT_LANG:=en-US,en;q=0.9}"
: "${SCREEN:=1280x720x24}"
: "${HWC:=4}"
: "${UA:=Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0}"
: "${IPLOCK:=1}"     # 1 = keep the same Tor exit relay for the whole session
: "${FPS:=30}"        # max frames/s the VNC server will send

MOZ=/home/ff/.mozilla
PROFILE=${MOZ}/firefox/profile
TORDIR=/var/lib/tor-${SESSION}
GEOM="${SCREEN%x*}"   # 1440x900x24 -> 1440x900

# --- startup job (written by the manager): replay a saved click, or record one
JOBFILE="${MOZ}/nimbus-job.json"
JOBMODE=""; JOBURL=""
if [ -s "${JOBFILE}" ]; then
    JOBMODE=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("mode",""))' "${JOBFILE}" 2>/dev/null || true)
    JOBURL=$(python3 -c 'import json,sys; j=json.load(open(sys.argv[1])); print(j.get("url","") if j.get("mode")=="run" else "")' "${JOBFILE}" 2>/dev/null || true)
fi

# --- timezone ---------------------------------------------------------------
ln -sf "/usr/share/zoneinfo/${TZ}" /etc/localtime
echo "${TZ}" > /etc/timezone

# --- tor: own data dir, own circuit ----------------------------------------
mkdir -p "${TORDIR}" && chmod 700 "${TORDIR}"
: > /var/log/tor.log
TOR_EXTRA=()
if [ "${IPLOCK}" = "1" ]; then
    TOR_EXTRA+=(--MaxCircuitDirtiness 2592000)
    if [ -s "${MOZ}/exit_fp" ]; then
        TOR_EXTRA+=(--ExitNodes "\$$(cat "${MOZ}/exit_fp")" --StrictNodes 1)
    fi
fi
# SocksPort is reachable only on the private `nimbus` docker network and is
# never published; Firefox in this container uses 127.0.0.1:9050.
tor --DataDirectory "${TORDIR}" \
    --SocksPort 0.0.0.0:9050 \
    --ControlPort 127.0.0.1:9051 \
    --CookieAuthentication 1 \
    --ClientOnly 1 --AvoidDiskWrites 1 \
    --CircuitPadding 0 --ReducedConnectionPadding 1 \
    --Log "notice file /var/log/tor.log" \
    "${TOR_EXTRA[@]}" &
TOR_PID=$!

# Tor bootstraps in the background; the display and browser come up in parallel
# instead of waiting for it. Once tor is ready, pin the exit relay (IP lock).
(
    for _ in $(seq 1 360); do
        grep -q "Bootstrapped 100%" /var/log/tor.log && break
        sleep 0.5
    done
    if grep -q "Bootstrapped 100%" /var/log/tor.log; then
        echo "[entrypoint] tor ready"
        if [ "${IPLOCK}" = "1" ]; then
            /usr/local/bin/iplock.py ensure || true
        fi
        # open the job's site only now: Tor is up and the exit IP is pinned
        if [ -n "${JOBURL}" ]; then
            /usr/local/bin/openurl.sh "${JOBURL}" || true
        fi
    else
        echo "[entrypoint] tor failed to bootstrap"; tail -n 20 /var/log/tor.log
    fi
) &

# --- firefox profile --------------------------------------------------------
su ff -s /bin/bash -c \
    "firefox-esr -CreateProfile 'default ${PROFILE}'" >/dev/null 2>&1 || true
mkdir -p "${PROFILE}/extensions"

cat > "${PROFILE}/user.js" <<EOF
// managed by nimbus entrypoint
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
// --- performance: this browser is viewed over VNC on small hardware ------
// no animations: every animated frame is a frame that has to be encoded
user_pref("general.smoothScroll", false);
user_pref("toolkit.cosmeticAnimations.enabled", false);
user_pref("browser.tabs.animate", false);
user_pref("browser.fullscreen.animate", false);
// VNC delivers at most ${FPS} fps; do not paint more than that
user_pref("layout.frame_rate", ${FPS});
// no GPU here: software compositing, fewer content processes, small caches
user_pref("gfx.webrender.software", true);
user_pref("layers.acceleration.disabled", true);
user_pref("media.hardware-video-decoding.enabled", false);
user_pref("dom.ipc.processCount", 2);
user_pref("dom.ipc.processPrelaunch.enabled", false);
user_pref("browser.cache.memory.capacity", 65536);
user_pref("browser.cache.disk.enable", false);
user_pref("browser.sessionstore.interval", 60000);
user_pref("browser.tabs.unloadOnLowMemory", true);
// background traffic that only wastes Tor bandwidth / circuits
user_pref("network.dns.disablePrefetch", true);
user_pref("network.prefetch-next", false);
user_pref("network.predictor.enabled", false);
user_pref("network.http.speculative-parallel-limit", 0);
user_pref("network.captive-portal-service.enabled", false);
user_pref("network.connectivity-service.enabled", false);
user_pref("browser.safebrowsing.malware.enabled", false);
user_pref("browser.safebrowsing.phishing.enabled", false);
user_pref("browser.safebrowsing.downloads.enabled", false);
user_pref("app.normandy.enabled", false);
user_pref("messaging-system.rsexperimentloader.enabled", false);
user_pref("extensions.pocket.enabled", false);
// --- memory: heavy sites must not get the tab OOM-killed in a 1 GB container
// one shared web content process instead of one per site
user_pref("fission.webContentIsolationStrategy", 0);
user_pref("media.autoplay.default", 5);
user_pref("media.autoplay.blocking_policy", 2);
user_pref("media.memory_cache_max_size", 16384);
user_pref("image.mem.max_decoded_image_kb", 51200);
user_pref("image.mem.surfacecache.max_size_kb", 65536);
user_pref("browser.sessionhistory.max_total_viewers", 0);
user_pref("gfx.canvas.accelerated", false);
user_pref("memory.free_dirty_pages", true);
EOF

cp /opt/canvasblocker.xpi "${PROFILE}/extensions/CanvasBlocker@kkapsner.de.xpi"

# --- startup job extension: records or replays clicks (unpacked, loaded from the profile)
EXTDIR="${PROFILE}/extensions/nimbus-job@nimbus.local"
rm -rf "${EXTDIR}" "${MOZ}/nimbus-out"
if [ -n "${JOBMODE}" ]; then
    mkdir -p "${EXTDIR}"
    cp /opt/nimbus-job-ext/* "${EXTDIR}/"
    cp "${JOBFILE}" "${EXTDIR}/job.json"
    echo 'user_pref("xpinstall.signatures.required", false);' >> "${PROFILE}/user.js"
    if [ "${JOBMODE}" = "record" ]; then
        # the extension saves what it records as a download into this folder
        mkdir -p "${MOZ}/nimbus-out"
        cat >> "${PROFILE}/user.js" <<EOT
user_pref("browser.download.folderList", 2);
user_pref("browser.download.dir", "${MOZ}/nimbus-out");
user_pref("browser.download.useDownloadDir", true);
user_pref("browser.download.alwaysOpenPanel", false);
user_pref("browser.download.always_ask_before_handling_new_types", false);
EOT
    fi
fi
chown -R ff:ff /home/ff/.mozilla

# --- display: TigerVNC's native X server (no screen scraping) ---------------
# Xvnc is the X server AND the VNC server: it tracks damage itself instead of
# x11vnc polling an Xvfb framebuffer, and sends the cursor as a separate shape.
XVNC=$(command -v Xtigervnc || command -v Xvnc)
"${XVNC}" :1 -geometry "${GEOM}" -depth 24 -rfbport 5900 -localhost \
    -SecurityTypes None -AlwaysShared -FrameRate "${FPS}" \
    -nolisten tcp -ac >/var/log/xvnc.log 2>&1 &
XVNC_PID=$!
for _ in $(seq 1 100); do
    [ -S /tmp/.X11-unix/X1 ] && break
    sleep 0.1
done
export DISPLAY=:1
# vncconfig keeps the VNC clipboard and the X selections in sync (paste button)
vncconfig -nowin >/var/log/vncconfig.log 2>&1 &
openbox --config-file /usr/local/etc/openbox-rc.xml >/var/log/openbox.log 2>&1 &
websockify --web /usr/share/novnc 6080 127.0.0.1:5900 \
    >/var/log/websockify.log 2>&1 &

/usr/local/bin/start-firefox.sh

echo "[entrypoint] ${SESSION} ready: ${GEOM} TZ=${TZ} lang=${ACCEPT_LANG} iplock=${IPLOCK}"

# Exit (so the manager can restart us) when the display or tor dies.
while kill -0 "${XVNC_PID}" 2>/dev/null && kill -0 "${TOR_PID}" 2>/dev/null; do
    sleep 2
done
echo "[entrypoint] a core process died; exiting"
exit 1
