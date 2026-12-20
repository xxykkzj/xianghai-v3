#!/usr/bin/env bash
set -euo pipefail
umask 077
home=/opt/xianghai-o1
data=/var/lib/xianghai-o1
exec 9>/run/lock/xianghai-o1.lock
flock -n 9 || { echo 'O1 deployment already running' >&2; exit 1; }

compose() {
  docker compose -p xianghai-o1 --env-file "$home/runtime.env" --env-file "$home/deployment.env" \
    -f "$home/compose.yml" -f "$home/compose.yaml" "$@"
}

status() {
  compose ps --all
  printf 'https://%s/login\n' "$(sed -n 's/^V2_PUBLIC_ADDRESS=//p' "$home/deployment.env")"
}

case "${1:-}" in
  status) status; exit ;;
  down) compose down; exit ;;
  deploy) address=$2; issuer=$3 ;;
  *) exit 2 ;;
esac

packages=()
command -v docker >/dev/null || packages+=(docker.io)
docker compose version >/dev/null 2>&1 || packages+=(docker-compose-v2)
docker buildx version >/dev/null 2>&1 || packages+=(docker-buildx)
if (( ${#packages[@]} )); then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y "${packages[@]}"
fi
docker info >/dev/null 2>&1 || systemctl enable --now docker

install -d -m 700 "$home"
if [[ ! -e $home/runtime.env ]] && docker volume inspect xianghai-o1_pgdata >/dev/null 2>&1; then
  echo 'Existing O1 database found. Restore runtime.env before deploying.' >&2
  exit 1
fi
id -u xianghai-o1 >/dev/null 2>&1 || useradd --system --user-group --home-dir "$data" --shell /usr/sbin/nologin xianghai-o1
install -d -m 700 -o xianghai-o1 -g xianghai-o1 "$data" "$data/backups"

# Keep swap temporary and private on 2 GiB hosts. Never touch pre-existing swap.
swap=
cleanup() {
  if [[ -n $swap ]]; then
    if grep -qF "$swap" /proc/swaps; then swapoff "$swap"; fi
    rm -f -- "$swap"
  fi
}
trap cleanup EXIT
if awk '/^(MemTotal|SwapTotal):/ {total+=$2} END {exit total >= 3500000}' /proc/meminfo; then
  swap=$(mktemp "$home/swap.XXXXXXXX")
  fallocate -l 3G "$swap"
  mkswap "$swap" >/dev/null
  swapon "$swap"
fi

# Share BuildKit layers and keep the previous services live until all images build.
for target in build runtime edge; do
  tag=$target
  if [[ $tag == build ]]; then tag=bootstrap; fi
  docker build -f tools/ops/deploy/Dockerfile --target "$target" \
    --build-arg NODE_OPTIONS=--max-old-space-size=2560 -t "local/xianghai-o1-$tag:current" .
done

if [[ ! -e $home/runtime.env ]]; then
  secrets=$(mktemp "$home/runtime.XXXXXXXX")
  password=$(openssl rand -hex 32)
  {
    echo "POSTGRES_PASSWORD=$password"
    echo "DATABASE_URL=postgresql://hms_o1:$password@postgres:5432/hms_uat_o1"
    echo 'NODE_ENV=production'
    echo 'V2_DATABASE_PURPOSE=uat'
    echo 'V2_ACCOUNTS_ENABLED=true'
    echo 'V2_PERSONAL_KEY_VERSION=o1-v1'
    for name in ENVIRONMENT_MARKER IDENTITY_ENCRYPTION_KEY IDENTITY_HMAC_KEY DRAFT_ENCRYPTION_KEY; do
      key=$(openssl rand -hex 32)
      echo "V2_$name=$key"
    done
  } >"$secrets"
  unset password key
  mv "$secrets" "$home/runtime.env"
fi
chmod 600 "$home/runtime.env"
for name in POSTGRES_PASSWORD V2_ENVIRONMENT_MARKER V2_IDENTITY_ENCRYPTION_KEY V2_IDENTITY_HMAC_KEY V2_DRAFT_ENCRYPTION_KEY; do
  grep -Eq "^${name}=[0-9a-f]{64}$" "$home/runtime.env" || { echo "Invalid $name in runtime.env" >&2; exit 1; }
done
cat >"$home/deployment.env" <<EOF
V2_RELEASE_IMAGE=local/xianghai-o1-runtime:current
V2_EDGE_IMAGE=local/xianghai-o1-edge:current
V2_RUNTIME_ENV_FILE=$home/runtime.env
V2_BACKUP_HOST_DIRECTORY=$data/backups
V2_PUBLIC_ADDRESS=$address
V2_TLS_ISSUER=$issuer
O1_USER=$(id -u xianghai-o1):$(id -g xianghai-o1)
EOF
install -m 600 tools/ops/deploy/compose.yml tools/o1/compose.yaml tools/o1/server.sh "$home/"

compose up -d --wait --wait-timeout 120 postgres
# No writes from the old release during migration. Bootstrap checks the UAT marker.
compose stop edge worker api
admin=$(openssl rand -hex 32)
result=$(printf '%s\n' "$admin" | compose run --rm --no-deps -T bootstrap)
case "$result" in
  O1_ADMIN_CREATED) printf 'o1-admin / %s\n' "$admin" ;;
  O1_ADMIN_EXISTS) echo 'O1_ADMIN_EXISTS' ;;
  *) echo 'O1 bootstrap failed' >&2; exit 1 ;;
esac
unset admin
compose up -d --pull never --wait --wait-timeout 300 api worker edge
status
