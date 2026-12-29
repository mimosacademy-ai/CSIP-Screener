#!/usr/bin/env bash
# Installs or updates the app on a new Ubuntu server. Run it again to update.
#   sudo bash deploy/server/setup.sh
set -euo pipefail
cd "$(dirname "$0")"

fix_url() { # The driver refuses the self-signed certificate of hosted databases under sslmode=require.
  local url=$1
  case $url in
    *sslmode=*) sed -E 's/sslmode=[^&]*/sslmode=no-verify/' <<<"$url" ;;
    *\?*) echo "$url&sslmode=no-verify" ;;
    *) echo "$url?sslmode=no-verify" ;;
  esac
}
[[ ${1:-} == --fix-url ]] && { fix_url "$2"; exit; }

[[ $EUID -eq 0 ]] || { echo "Run it with sudo."; exit 1; }

if [[ ! -f .env ]]; then
  read -rsp "Database address (postgres://...), it stays hidden: " url; echo
  [[ $url =~ ^postgres(ql)?://[^[:space:]]+@[^[:space:]]+/ ]] || { echo "That is not a database address."; exit 1; }
  ip=$(curl -4fsS --max-time 10 https://api.ipify.org)
  [[ $ip =~ ^[0-9.]+$ ]] || { echo "Could not find the public address of this server."; exit 1; }
  umask 077
  cat > .env <<ENV
SITE=${ip//./-}.sslip.io
DATABASE_URL=$(fix_url "$url")
APP_PASSWORD=$(openssl rand -hex 12)
MCP_AUTH_TOKEN=$(openssl rand -hex 24)
ENV
fi

# The build needs more memory than running does.
if ! swapon --show | grep -q .; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

if ! docker compose version >/dev/null 2>&1; then
  apt-get update -q && apt-get install -yq docker.io docker-compose-v2
fi
systemctl enable --now docker

# Oracle's Ubuntu images close every port but 22 on the server itself.
if iptables -S INPUT | grep -q -- '-j REJECT'; then
  for port in 80 443; do
    iptables -C INPUT -p tcp --dport $port -j ACCEPT 2>/dev/null || iptables -I INPUT -p tcp --dport $port -j ACCEPT
  done
  command -v netfilter-persistent >/dev/null && netfilter-persistent save >/dev/null
fi

docker compose up -d --build
docker image prune -f >/dev/null

echo "Waiting for the first scan (up to 5 minutes)..."
for _ in $(seq 60); do
  if docker compose exec -T app node -e "fetch('http://127.0.0.1:3000/api/health?scan=1').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"; then
    echo "Running: https://$(sed -n 's/^SITE=//p' .env)"
    echo "Password and MCP token: sudo cat $PWD/.env"
    exit 0
  fi
  sleep 5
done
echo "No finished scan yet. The log says:"
docker compose logs --tail 20 app
exit 1
