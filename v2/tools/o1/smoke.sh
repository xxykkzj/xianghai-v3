#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$RUNNER_TEMP"
ssh-keygen -q -t ed25519 -N '' -f o1-client
ssh-keygen -q -t ed25519 -N '' -f o1-host
mkdir -p ~/.ssh
echo 'Host 127.0.0.1
  Port 22222
  StrictHostKeyChecking yes' > ~/.ssh/config
printf '[127.0.0.1]:22222 %s\n' "$(cat o1-host.pub)" >> ~/.ssh/known_hosts
sudo mkdir -p /run/sshd
sudo install -m 600 o1-client.pub /run/o1-authorized
sudo /usr/sbin/sshd -f /dev/null -h "$PWD/o1-host" -p 22222 \
  -o ListenAddress=127.0.0.1 -o PidFile=/run/o1-sshd.pid \
  -o AuthorizedKeysFile=/run/o1-authorized -o PermitRootLogin=prohibit-password \
  -o UsePAM=yes -o AuthenticationMethods=publickey -o PasswordAuthentication=no -o 'Subsystem=sftp internal-sftp'
trap 'sudo kill "$(sudo cat /run/o1-sshd.pid)"' EXIT

# Use reserved names so DNS checks do not depend on a public resolver.
printf '127.0.0.1 o1.test\n127.0.0.2 o1-bad.test\n' | sudo tee -a /etc/hosts >/dev/null

o1() {
  pwsh -NoProfile -File "$GITHUB_WORKSPACE/v2/tools/o1/deploy.ps1" -Ip 127.0.0.1 -Key "$PWD/o1-client" "$@"
}
service_id() {
  docker ps -q --filter label=com.docker.compose.project=xianghai-o1 \
    --filter "label=com.docker.compose.service=$1"
}
request() {
  curl -fsS --cacert o1-root.crt --resolve "$host:443:127.0.0.1" "$@"
}
check_site() {
  local origin="https://$host" service
  request "$origin/api/health/ready" | grep '"status":"ok"' >/dev/null
  request "$origin/login" | grep 'id="app"' >/dev/null
  request "$origin/api/auth/password/config" | grep '"configured":true' >/dev/null
  o1 -Status | grep -Fx "$origin/login"
  for service in api worker; do
    docker exec "$(service_id "$service")" printenv V2_ORIGIN | grep -Fx "$origin"
  done
}
secrets=/opt/xianghai-o1/runtime.env
o1 -Help | grep -F -- '-Domain <host>'
if rejected=$(o1 -TestTls -Domain o1-bad.test 2>&1); then
  echo 'O1 accepted a domain pointing to the wrong IPv4 address' >&2
  exit 1
fi
grep -F '先把 o1-bad.test 的 A 记录改成 127.0.0.1' <<<"$rejected"

default_host=127.0.0.1.sslip.io
default_origin=https://$default_host
host=$default_host
first=$(o1 -TestTls)
[[ $(grep -c '^o1-admin / ' <<<"$first") == 1 ]]
password=$(sed -n 's/^o1-admin \/ //p' <<<"$first")
[[ $password =~ ^[a-f0-9]{64}$ ]]
[[ $(sudo stat -c '%a:%U' "$secrets") == 600:root ]]
fingerprint=$(sudo sha256sum "$secrets")
docker exec "$(service_id edge)" cat /data/caddy/pki/authorities/local/root.crt >o1-root.crt
check_site
printf '{"username":"o1-admin","password":"%s"}' "$password" |
  request -H "Origin: $default_origin" -H "Idempotency-Key: $(cat /proc/sys/kernel/random/uuid)" \
    -H 'Content-Type: application/json' --data-binary @- -c cookies "$default_origin/api/auth/password/login" >/dev/null
request -b cookies "$default_origin/api/session" >/dev/null
host=o1.test
custom=$(o1 -TestTls -Domain "$host")
[[ $custom == *O1_ADMIN_EXISTS* && $custom != *'o1-admin / '* ]]
[[ $(sudo sha256sum "$secrets") == "$fingerprint" ]]
check_site

host=$default_host
restored=$(o1 -TestTls)
[[ $restored == *O1_ADMIN_EXISTS* && $restored != *'o1-admin / '* ]]
[[ $(sudo sha256sum "$secrets") == "$fingerprint" ]]
check_site
request -b cookies "$default_origin/api/session" >/dev/null
o1 -Down
[[ -z $(docker ps -q --filter label=com.docker.compose.project=xianghai-o1) ]]
docker volume inspect xianghai-o1_pgdata >/dev/null
