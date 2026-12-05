#!/bin/bash
# (Re)start Firefox on display :1 as the unprivileged ff user and maximize it.
# Optional $1 = start URL (default about:blank). Openbox also carries a maximize
# rule (/usr/local/etc/openbox-rc.xml); this is a fallback for when a persisted
# profile restores a small window geometry.
URL="${1:-about:blank}"
pkill -u ff -f firefox-esr 2>/dev/null || true
for _ in $(seq 1 20); do
    pgrep -u ff -f firefox-esr >/dev/null || break
    sleep 0.25
done
su ff -s /bin/bash -c \
    "DISPLAY=:1 MOZ_CRASHREPORTER_DISABLE=1 firefox-esr --profile /home/ff/.mozilla/firefox/profile '${URL}'" \
    >/var/log/firefox.log 2>&1 &

# Maximize once the window appears (backgrounded so startup is not delayed).
(
    export DISPLAY=:1
    for _ in $(seq 1 120); do
        wid=$(xdotool search --onlyvisible --class firefox 2>/dev/null | head -n1)
        if [ -n "${wid}" ]; then
            wmctrl -i -r "$(printf '0x%x' "${wid}")" \
                -b add,maximized_vert,maximized_horz 2>/dev/null || true
            break
        fi
        sleep 0.25
    done
) &
