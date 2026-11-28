FROM debian:bookworm

ENV DEBIAN_FRONTEND=noninteractive

# This VPS egress blocks outbound :80 from containers and the slim image has no
# CA bundle yet, so apt is forced over https. The first pass skips TLS peer
# verification only to bootstrap ca-certificates; Debian .deb/Release files are
# still GPG-verified against the archive keyring, then apt verifies normally.
RUN sed -i 's|http://|https://|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::https::Verify-Peer=false -o Acquire::https::Verify-Host=false update \
    && apt-get -o Acquire::https::Verify-Peer=false -o Acquire::https::Verify-Host=false \
        install -y --no-install-recommends \
        firefox-esr tor xvfb openbox x11vnc novnc websockify \
        fonts-dejavu fonts-liberation imagemagick xdotool wmctrl curl \
        ca-certificates dbus-x11 x11-apps procps python3 \
    && rm -rf /var/lib/apt/lists/*

# CanvasBlocker: per-session canvas/WebGL/audio readout randomization.
# shortcut: pinned to "latest" at build time; pin a version URL if reproducibility matters.
RUN curl -fsSL -o /opt/canvasblocker.xpi \
        https://addons.mozilla.org/firefox/downloads/latest/canvasblocker/latest.xpi

COPY entrypoint.sh start-firefox.sh newnym.py /usr/local/bin/
RUN chmod +x /usr/local/bin/entrypoint.sh /usr/local/bin/start-firefox.sh /usr/local/bin/newnym.py

# Openbox: maximize every window so the VNC desktop is not a small window on a
# big black Xvfb screen. Only Firefox runs on this display.
RUN cat > /usr/local/etc/openbox-rc.xml <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<openbox_config xmlns="http://openbox.org/3.4/rc">
  <applications>
    <application class="*">
      <maximized>yes</maximized>
    </application>
  </applications>
</openbox_config>
EOF

# Firefox runs as an unprivileged user; X apps run as root.
RUN useradd -m -u 1000 ff

EXPOSE 6080
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
