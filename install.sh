#!/usr/bin/env bash
# Nimbus one-line installer.
#
#   curl -fsSL https://raw.githubusercontent.com/orev7s/nimbus/main/install.sh | bash
#
# Env overrides: LAB_PORT (default 8080), NIMBUS_DIR (default ~/nimbus),
#                NIMBUS_REPO, NIMBUS_BRANCH
set -euo pipefail

REPO="${NIMBUS_REPO:-orev7s/nimbus}"
BRANCH="${NIMBUS_BRANCH:-main}"
PORT="${LAB_PORT:-8080}"
SPORT="${SOCKS_PORT:-8091}"
DIR="${NIMBUS_DIR:-$HOME/nimbus}"

log() { printf '\033[1m>>\033[0m %s\n' "$*"; }
die() { printf '\033[31m!!\033[0m %s\n' "$*" >&2; exit 1; }

have() { command -v "$1" >/dev/null 2>&1; }

SUDO=""
if [ "$(id -u)" != "0" ]; then
    if have sudo; then SUDO="sudo"; else SUDO=""; fi
fi
# shellcheck disable=SC2086
docker_() { $SUDO docker "$@"; }

if ! have docker; then
    log "Docker not found — installing via get.docker.com"
    if [ "$(id -u)" != "0" ] && [ -z "$SUDO" ]; then
        die "Install Docker first: https://docs.docker.com/engine/install/"
    fi
    curl -fsSL https://get.docker.com | $SUDO sh
    $SUDO systemctl enable --now docker 2>/dev/null || true
fi

if ! docker_ compose version >/dev/null 2>&1; then
    die "Docker Compose v2 plugin is required (docker compose). See https://docs.docker.com/compose/install/linux/"
fi

have curl || die "curl is required"
have tar  || die "tar is required"

log "Downloading $REPO@$BRANCH into $DIR"
mkdir -p "$DIR"
curl -fsSL "https://github.com/$REPO/archive/refs/heads/$BRANCH.tar.gz" \
    | tar xz --strip-components=1 -C "$DIR"

cd "$DIR/product"

if [ ! -f .env ]; then
    TOKEN="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
    printf 'LAB_PORT=%s\nSOCKS_PORT=%s\nLAB_TOKEN=%s\n' "$PORT" "$SPORT" "$TOKEN" > .env
    chmod 600 .env
    log "Wrote product/.env with a fresh token"
else
    log "Keeping existing product/.env"
fi
TOKEN="$(grep '^LAB_TOKEN=' .env | cut -d= -f2)"

log "Building the browser image (first run downloads Debian packages — a few minutes)"
docker_ build -t browser-lab:latest "$DIR"

log "Starting the manager"
docker_ compose up -d --build

IP="$(curl -4 -fsS --max-time 5 https://ifconfig.me 2>/dev/null || true)"
[ -n "${IP:-}" ] || IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
PORT="$(grep '^LAB_PORT=' .env | cut -d= -f2)"
SPORT="$(grep '^SOCKS_PORT=' .env | cut -d= -f2)"

cat <<EOF

  Nimbus is running.

    Open   http://${IP:-<your-server-ip>}:${PORT}/?token=${TOKEN}

  "Use my browser" SOCKS5 endpoint: ${IP:-<your-server-ip>}:${SPORT}
  (username = profile id, password = the same token).

  Keep that token private — it is the only thing protecting the control panel.
  If the page does not load, open TCP ${PORT} and ${SPORT} in your firewall /
  cloud security group.

  Update later:
    cd $DIR && curl -fsSL https://github.com/$REPO/archive/refs/heads/$BRANCH.tar.gz | tar xz --strip-components=1 && (cd product && docker compose up -d --build)

EOF
