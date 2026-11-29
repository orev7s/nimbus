#!/bin/bash
# Simulate a VPS reboot: kill a browser container behind the manager's back,
# restart the manager, and require the profile to come back with an exit IP.
set -uo pipefail

LAB_PORT="${LAB_PORT:-8090}"
: "${LAB_TOKEN:?set LAB_TOKEN}"
BASE="http://127.0.0.1:${LAB_PORT}"
ID=""

api() { curl -sS -H "X-Lab-Token: ${LAB_TOKEN}" "$@"; }

cleanup() {
    [ -n "$ID" ] && api -X DELETE "$BASE/api/profiles/$ID" >/dev/null 2>&1
}
trap cleanup EXIT

profile() {  # -> "<state> <exit_ip>" for $ID
    api "$BASE/api/profiles" | python3 -c '
import json, sys
p = next((x for x in json.load(sys.stdin) if x["id"] == sys.argv[1]), None)
if p:
    print(p["state"], p["exit_ip"])
else:
    print("missing ")
' "$ID"
}

raw_id() {
    python3 -c 'import json,sys; print(json.load(sys.stdin).get("id",""))'
}

echo "[1/4] creating profile"
ID=$(api -X POST "$BASE/api/profiles" -H 'Content-Type: application/json' \
        -d '{"name":"restart-test"}' | raw_id)
[ -n "$ID" ] || { echo "FAIL: could not create profile"; exit 1; }
echo "      id=$ID"

echo "[2/4] waiting for a non-empty exit_ip (up to 120s)"
ok=0
for _ in $(seq 1 60); do
    read -r state ip <<<"$(profile)"
    if [ -n "${ip:-}" ]; then ok=1; break; fi
    sleep 2
done
[ "$ok" = 1 ] || { echo "FAIL: no exit_ip while running (state=${state:-?})"; exit 1; }
echo "      exit_ip=$ip"

echo "[3/4] docker stop bl-$ID; docker restart nimbus-manager-1"
docker stop "bl-$ID" >/dev/null || { echo "FAIL: docker stop failed"; exit 1; }
docker restart nimbus-manager-1 >/dev/null || { echo "FAIL: docker restart failed"; exit 1; }

echo "[4/4] polling the API for recovery (up to 90s)"
ok=0
for _ in $(seq 1 45); do
    sleep 2
    read -r state ip <<<"$(profile 2>/dev/null || echo ' down ')"
    echo "      state=$state exit_ip=${ip:-}"
    if [ "$state" = running ] && [ -n "${ip:-}" ]; then ok=1; break; fi
done

if [ "$ok" = 1 ]; then
    echo "PASS: profile $ID recovered after manager restart"
    exit 0
fi
echo "FAIL: profile $ID did not recover (state=${state:-?} exit_ip=${ip:-})"
exit 1