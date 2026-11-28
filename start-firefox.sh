#!/bin/bash
# (Re)start Firefox on display :1 as the unprivileged ff user, then maximize it
# to the full Xvfb screen. Openbox also carries a maximize rule
# (/usr/local/etc/openbox-rc.xml); this is a belt-and-suspenders fallback for
# when a persisted profile restores a small window geometry.
pkill -u ff -f firefox-esr 2>/dev/null || true
sleep 1
su ff -s /bin/bash -c \
    "DISPLAY=:1 MOZ_CRASHREPORTER_DISABLE=1 firefox-esr --profile /home/ff/.mozilla/firefox/profile about:blank" \
    >/var/log/firefox.log 2>&1 &

# Maximize once the window appears. Backgrounded so it does not delay
# x11vnc/websockify startup in the entrypoint.
(
    export DISPLAY=:1
    for _ in $(seq 1 60); do
        wid=$(xdotool search --onlyvisible --class firefox 2>/dev/null | head -n1)
        if [ -n "${wid}" ]; then
            wmctrl -i -r "$(printf '0x%x' "${wid}")" \
                -b add,maximized_vert,maximized_horz 2>/dev/null || true
            break
        fi
        sleep 0.5
    done
) &
