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

stream_status() {
  local worker started
  if worker=$(compose ps -q worker) && [[ -n $worker ]] &&
     started=$(docker inspect --format '{{.State.StartedAt}}' "$worker") &&
     compose exec -T -e "O1_WORKER_STARTED=$started" worker node apps/api/dist/worker.js --stream-status; then
    return
  fi
  echo '钉钉 Stream 状态读取失败，请检查 worker 容器'
}

status() {
  compose ps --all
  stream_status
  printf 'https://%s/login\n' "$(sed -n 's/^V2_PUBLIC_ADDRESS=//p' "$home/deployment.env")"
}

demo() {
  local accounts=$home/demo-accounts.txt
  touch "$accounts"
  chmod 600 "$accounts"
  trap 'chown root:root "$home/demo-accounts.txt"' EXIT
  chown xianghai-o1:xianghai-o1 "$accounts"
  compose run --rm --no-deps -T -v "$accounts:/demo-accounts.txt" bootstrap node --import tsx tools/o1/demo.ts
  echo 'O1 demo ready. Initial credentials: /opt/xianghai-o1/demo-accounts.txt'
}

providers() {
  local line key value file=$home/runtime.env
  local -A updates=()
  local -a services=(api)
  while IFS= read -r line || [[ -n $line ]]; do
    line=${line%$'\r'}
    [[ $line =~ ^(V2_(DINGTALK_(MODE|CLIENT_ID|CLIENT_SECRET|CORP_ID|AGENT_ID)|WECHAT_(MODE|APP_ID|APP_SECRET)))=([a-zA-Z0-9_./+=-]{1,256})$ ]] || return 1
    key=${line%%=*}
    [[ ! -v updates[$key] ]] || return 1
    updates[$key]=${line#*=}
    if [[ $key == V2_DINGTALK_* ]]; then services=(api worker); fi
  done
  (( ${#updates[@]} > 0 )) || return 1
  staged=$(mktemp "$home/providers.XXXXXXXX")
  trap 'rm -f -- "$staged"' EXIT
  while IFS= read -r line || [[ -n $line ]]; do
    key=${line%%=*}
    if [[ $key != V2_DINGTALK_* && $key != V2_WECHAT_* ]]; then
      printf '%s\n' "$line"
    elif [[ ! -v updates[$key] ]]; then
      updates[$key]=${line#*=}
    fi
  done <"$file" >"$staged"
  for key in "${!updates[@]}"; do
    value=${updates[$key]}
    if [[ $key == *_MODE && $value != official && $value != disabled ]]; then return 1; fi
    printf '%s=%s\n' "$key" "$value" >>"$staged"
  done
  if [[ ${updates[V2_DINGTALK_MODE]:-disabled} == official ]]; then
    [[ -n ${updates[V2_DINGTALK_CLIENT_SECRET]:-} && -n ${updates[V2_DINGTALK_CLIENT_ID]:-} && -n ${updates[V2_DINGTALK_CORP_ID]:-} ]] || return 1
    value=${updates[V2_DINGTALK_AGENT_ID]:-}
    [[ $value =~ ^[1-9][0-9]{0,15}$ && $value -le 9007199254740991 ]] || return 1
    (( ${#updates[V2_DINGTALK_CLIENT_ID]} <= 200 && ${#updates[V2_DINGTALK_CORP_ID]} <= 200 )) || return 1
  fi
  if [[ ${updates[V2_WECHAT_MODE]:-disabled} == official ]]; then
    [[ -n ${updates[V2_WECHAT_APP_ID]:-} && -n ${updates[V2_WECHAT_APP_SECRET]:-} ]] || return 1
    (( ${#updates[V2_WECHAT_APP_ID]} <= 200 )) || return 1
  fi
  # awk 只补齐末尾换行，逐行保留原键值和顺序，不把差异输出到日志。
  local keep='!/^V2_(DINGTALK|WECHAT)_/ {print}'
  cmp -s <(awk "$keep" "$file") <(awk "$keep" "$staged") || {
    echo '非提供方配置发生变化，已取消更新' >&2
    return 1
  }
  chmod 600 "$staged"
  local backup=$home/runtime.env.bak
  install -m 600 "$file" "$backup"
  mv "$staged" "$file"
  trap - EXIT
  local -a recreate=(up -d --no-deps --pull never --force-recreate --wait --wait-timeout 120)
  if ! compose "${recreate[@]}" "${services[@]}"; then
    install -m 600 "$backup" "$staged"
    mv "$staged" "$file"
    echo '容器重建失败，已恢复 runtime.env' >&2
    if compose "${recreate[@]}" "${services[@]}"; then
      echo '已按原配置启动容器' >&2
      stream_status
    else
      echo '按原配置重建容器失败，请检查服务状态' >&2
    fi
    return 1
  fi
  echo '容器已启动'
  stream_status
}

case "${1:-}" in
  demo) demo; exit ;;
  providers) providers; exit ;;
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
  O1_ADMIN_CREATED)
    credentials=$(mktemp "$home/admin.XXXXXXXX")
    printf 'o1-admin %s\n' "$admin" >"$credentials"
    chmod 600 "$credentials"
    mv "$credentials" "$home/admin-account.txt"
    echo 'o1-admin 初始密码保存在 /opt/xianghai-o1/admin-account.txt'
    ;;
  O1_ADMIN_EXISTS) echo 'O1_ADMIN_EXISTS' ;;
  *) echo 'O1 bootstrap failed' >&2; exit 1 ;;
esac
unset admin
compose up -d --pull never --wait --wait-timeout 300 api worker edge
echo '容器已启动'
status
