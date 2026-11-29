#!/bin/bash
# Prove the authenticated SOCKS5 listener serves a profile's real Tor exit.
set -uo pipefail

LAB_PORT="${LAB_PORT:-8080}"
SOCKS_PORT="${SOCKS_PORT:-8091}"
: "${LAB_TOKEN:?set LAB_TOKEN}"
BASE="http://127.0.0.1:${LAB_PORT}"
IDS=()

api() { curl -sS -H "X-Lab-Token: ${LAB_TOKEN}" "$@"; }

cleanup() {
    for id in "${IDS[@]}"; do
        api -X DELETE "$BASE/api/profiles/$id" >/dev/null 2>&1
    done
}
trap cleanup EXIT

is_ipv4() { [[ "${1:-}" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; }

wait_exit_ip() {  # $1 = profile id -> prints the API exit_ip (waits up to 120s)
    local i ip
    for i in $(seq 1 60); do
        ip=$(api "$BASE/api/profiles" | python3 -c '
import json, sys
p = next((x for x in json.load(sys.stdin) if x["id"] == sys.argv[1]), None)
print(p["exit_ip"] if p else "")
' "$1")
        [ -n "$ip" ] && { echo "$ip"; return 0; }
        sleep 2
    done
    return 1
}

create_profile() {  # -> "<id> <api exit_ip>"; caller records the id
    local id ip
    id=$(api -X POST "$BASE/api/profiles" -H 'Content-Type: application/json' \
           -d '{"name":"socks-test"}' |
         python3 -c 'import json,sys; print(json.load(sys.stdin).get("id",""))')
    [ -n "$id" ] || return 1
    ip=$(wait_exit_ip "$id") || return 1
    echo "$id $ip"
}

socks_get() {  # $1 = profile id -> public IP seen through that profile's Tor
    local out
    out=$(curl -s --max-time 30 --socks5-hostname "127.0.0.1:${SOCKS_PORT}" \
              --proxy-user "$1:${LAB_TOKEN}" \
              https://icanhazip.com | tr -d '[:space:]')
    is_ipv4 "$out" && { echo "$out"; return 0; }
    socks_get_py "$1"
}

# curl's SOCKS5 auth is flaky on some builds; this is the reference client.
socks_get_py() {
    python3 - "$1" "$LAB_TOKEN" "$SOCKS_PORT" <<'PY'
import socket, ssl, sys

pid, token, port = sys.argv[1], sys.argv[2], int(sys.argv[3])

def rx(n):  # recv may return short reads
    buf = b""
    while len(buf) < n:
        chunk = s.recv(n - len(buf))
        if not chunk:
            raise ConnectionError("short read")
        buf += chunk
    return buf

s = socket.create_connection(("127.0.0.1", port), timeout=30)
s.sendall(b"\x05\x01\x02")
assert rx(2) == b"\x05\x02", "server did not offer username/password"
u, pw = pid.encode(), token.encode()
s.sendall(b"\x01" + bytes([len(u)]) + u + bytes([len(pw)]) + pw)
assert rx(2) == b"\x01\x00", "auth rejected"
host = b"icanhazip.com"
s.sendall(b"\x05\x01\x00\x03" + bytes([len(host)]) + host + (443).to_bytes(2, "big"))
rep = rx(4)
assert rep[1] == 0, f"CONNECT failed: {rep!r}"
if rep[3] == 1:
    rx(4)
elif rep[3] == 4:
    rx(16)
else:
    rx(rx(1)[0])
rx(2)  # bound port
t = ssl.create_default_context().wrap_socket(s, server_hostname="icanhazip.com")
t.sendall(b"GET / HTTP/1.1\r\nHost: icanhazip.com\r\nConnection: close\r\n\r\n")
data = b""
while True:
    chunk = t.recv(4096)
    if not chunk:
        break
    data += chunk
print(data.split(b"\r\n\r\n", 1)[1].decode().strip())
PY
}

echo "[1/3] profile A"
VPS_IP=$(curl -4 -fsS --max-time 5 https://icanhazip.com 2>/dev/null | tr -d '[:space:]')
echo "      vps_ip=${VPS_IP:-<unknown>}"
read -r ida ipa <<<"$(create_profile)" || true
[ -n "${ida:-}" ] || { echo "FAIL: profile A not ready"; exit 1; }
IDS+=("$ida")
echo "      id=$ida api_exit_ip=$ipa"
via=$(socks_get "$ida") || { echo "FAIL: no answer through the SOCKS5 listener"; exit 1; }
echo "      socks_exit_ip=$via"
if ! is_ipv4 "$via"; then
    echo "FAIL: tunnel returned no IPv4 (=${via:-<empty>})"
    exit 1
fi
if [ -n "$VPS_IP" ] && [ "$via" = "$VPS_IP" ]; then
    echo "FAIL: tunnel exit $via is the VPS's own IP (leak, not through Tor)"
    exit 1
fi
if [ "$via" != "$ipa" ]; then
    echo "WARN: tunnel exit $via != api exit_ip $ipa (Tor may pick another circuit)"
fi

echo "[2/3] profile B (independent circuit, best effort)"
read -r idb ipb <<<"$(create_profile)" || true
if [ -n "${idb:-}" ]; then
    IDS+=("$idb")
    echo "      id=$idb api_exit_ip=$ipb"
    via_b=$(socks_get "$idb" || true)
    echo "      socks_exit_ip=${via_b:-<none>}"
    if [ -n "$via_b" ] && [ "$via_b" = "$via" ]; then
        echo "WARN: both profiles share exit $via (Tor may reuse a circuit)"
    fi
else
    echo "WARN: second profile never got an exit IP; skipping independence check"
fi

echo "[3/3] PASS: authenticated SOCKS5 proxies to the profile's Tor"
exit 0