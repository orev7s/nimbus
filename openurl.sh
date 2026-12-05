#!/bin/bash
# Load a URL in the running Firefox once its window exists (used by startup jobs).
export DISPLAY=:1
URL="${1:?usage: openurl.sh URL}"
for _ in $(seq 1 120); do
    xdotool search --onlyvisible --class firefox >/dev/null 2>&1 && break
    sleep 0.5
done
sleep 1.5
xdotool key ctrl+l
sleep 0.4
xdotool type --delay 8 -- "${URL}"
sleep 0.2
xdotool key Return
