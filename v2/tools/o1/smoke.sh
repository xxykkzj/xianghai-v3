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

o1() {
  pwsh -NoProfile -File "$GITHUB_WORKSPACE/v2/tools/o1/deploy.ps1" -Ip 127.0.0.1 -Key "$PWD/o1-client" "$@"
}
host=127.0.0.1.sslip.io
origin=https://$host
request() {
  curl -kfsS --resolve "$host:443:127.0.0.1" "$@"
}
check_site() {
  request "$origin/api/health/ready" | grep -q '"status":"ok"'
  request "$origin/login" | grep -q 'id="app"'
  request "$origin/api/auth/password/config" | grep -q '"configured":true'
}
secrets=/opt/xianghai-o1/runtime.env
o1 -Help >/dev/null
first=$(o1 -TestTls)
[[ $(grep -c '^o1-admin / ' <<<"$first") == 1 ]]
password=$(sed -n 's/^o1-admin \/ //p' <<<"$first")
[[ $password =~ ^[a-f0-9]{64}$ ]]
[[ $(sudo stat -c '%a:%U' "$secrets") == 600:root ]]
fingerprint=$(sudo sha256sum "$secrets")
check_site
printf '{"username":"o1-admin","password":"%s"}' "$password" |
  request -H "Origin: $origin" -H "Idempotency-Key: $(cat /proc/sys/kernel/random/uuid)" \
    -H 'Content-Type: application/json' --data-binary @- -c cookies "$origin/api/auth/password/login" >/dev/null
request -b cookies "$origin/api/session" >/dev/null
o1 -Status | grep -F "$origin/login"
second=$(o1 -TestTls)
[[ $second == *O1_ADMIN_EXISTS* && $second != *'o1-admin / '* ]]
[[ $(sudo sha256sum "$secrets") == "$fingerprint" ]]
check_site
request -b cookies "$origin/api/session" >/dev/null
o1 -Down
[[ -z $(docker ps -q --filter label=com.docker.compose.project=xianghai-o1) ]]
docker volume inspect xianghai-o1_pgdata >/dev/null
