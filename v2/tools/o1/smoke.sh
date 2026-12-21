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
accounts=/opt/xianghai-o1/demo-accounts.txt
demo_counts() {
  docker exec "$(service_id postgres)" psql -U hms_o1 -d hms_uat_o1 -Atc '
    select (select count(*) from employee_account), (select count(*) from building),
           (select count(*) from room), (select count(*) from plan_asset),
           (select count(*) from bed), (select count(*) from card_batch),
           (select count(*) from approval_inbox), (select count(*) from task),
           (select count(*) from room_stay where status=$$CHECKED_OUT$$)'
}
demo_log=$(o1 -Demo)
[[ $(sudo stat -c '%a:%U' "$accounts") == 600:root ]]
credentials=$(sudo sha256sum "$accounts")
[[ $(demo_counts) == '5|4|43|7|99|10|4|14|14' ]]
demo_log+=$(o1 -Demo)
[[ $(sudo sha256sum "$accounts") == "$credentials" ]]
[[ $(demo_counts) == '5|4|43|7|99|10|4|14|14' ]]
for username in demo-front2 demo-admin demo-clean demo-front1; do
  pass=$(sudo awk -v name="$username" '$1 == name {print $2}' "$accounts")
  [[ $pass =~ ^[0-9a-f]{48}$ && $demo_log != *"$pass"* ]]
  printf '{"username":"%s","password":"%s"}' "$username" "$pass" |
    request -H "Origin: $default_origin" -H "Idempotency-Key: $(cat /proc/sys/kernel/random/uuid)" \
      -H 'Content-Type: application/json' --data-binary @- -c demo-cookies "$default_origin/api/auth/password/login" >/dev/null
  request -b demo-cookies "$default_origin/api/account" |
    jq -e --arg user "$username" '.mustChangePassword == ($user == "demo-front2")' >/dev/null
done
demo_api() {
  request -b demo-cookies "$default_origin/api/$1"
}
building=$(demo_api buildings | jq -er '.buildings[] | select(.name == "合成东楼") | .id')
floor=$(demo_api "buildings/$building/floors" | jq -er '.floors[0].id')
asset=$(demo_api "floors/$floor/rooms" |
  jq -er 'select((.rooms | length) == 6 and all(.rooms[]; .position and .bedCount > 0)) | .floor.planAsset.id')
demo_api "plan-assets/$asset" >demo.png
[[ $(file -b --mime-type demo.png) == image/png ]]
demo_api 'tasks?type=CLEANING' | jq -e '(.tasks | length) == 6 and any(.tasks[]; .status == "IN_PROGRESS")
  and any(.tasks[]; .status == "PENDING" and (.description | contains("待核对")))' >/dev/null
demo_api approvals | jq -e '(.approvals | length) == 4 and any(.approvals[]; .progress.registered == 1 and .progress.remaining == 2)
  and any(.approvals[]; .processingState == "REVOKED") and any(.approvals[]; .issueCounts.blocking > 0 and .source.state == "AGREED")' >/dev/null
demo_api card-batches | jq -e 'any(.items[]; .source == "IMPORT") and any(.items[]; .needsReview)
  and any(.items[]; .returnedCount == 1) and any(.items[]; .status == "overdue")
  and any(.items[]; [.rooms[].roomNumber] == ["101","101"] and ([.rooms[].buildingName] | unique | length) == 2)' >/dev/null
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
canary=$(openssl rand -hex 16)
printf 'V2_WECHAT_APP_SECRET=%s\nDATABASE_URL=%s\n' "$canary" "$canary" >bad.env
if rejected=$(o1 -Providers bad.env 2>&1); then exit 1; fi
[[ $rejected != *"$canary"* && $(sudo sha256sum "$secrets") == "$fingerprint" ]]
cat >providers.env <<EOF
V2_DINGTALK_MODE=disabled
V2_DINGTALK_CLIENT_ID=client-$canary
V2_DINGTALK_CLIENT_SECRET=secret-$canary
V2_DINGTALK_CORP_ID=corp-$canary
V2_DINGTALK_AGENT_ID=agent-$canary
V2_WECHAT_MODE=disabled
V2_WECHAT_APP_ID=app-$canary
V2_WECHAT_APP_SECRET=wechat-$canary
EOF
batch=$(o1 -Providers providers.env 2>&1)
[[ $batch != *"$canary"* && $(sudo stat -c '%a:%U' "$secrets") == 600:root ]]
while IFS= read -r entry; do sudo grep -Fxq "$entry" "$secrets"; done <providers.env
[[ $(docker exec "$(service_id api)" printenv V2_WECHAT_APP_SECRET) == "wechat-$canary" ]]
[[ $(docker exec "$(service_id worker)" printenv V2_DINGTALK_CLIENT_SECRET) == "secret-$canary" ]]
[[ -z $(docker exec "$(service_id worker)" printenv V2_WECHAT_APP_SECRET) ]]
worker=$(service_id worker)
printf 'V2_WECHAT_APP_SECRET=changed-%s\n' "$canary" >wechat.env
batch=$(o1 -Providers wechat.env 2>&1)
[[ $batch != *"$canary"* && $(service_id worker) == "$worker" ]]
[[ $(docker exec "$(service_id api)" printenv V2_WECHAT_APP_SECRET) == "changed-$canary" ]]
[[ $(docker exec "$(service_id api)" printenv V2_DINGTALK_CLIENT_SECRET) == "secret-$canary" ]]
[[ $(demo_counts) == '5|4|43|7|99|10|4|14|14' ]]
check_site
request -b cookies "$default_origin/api/session" >/dev/null
o1 -Down
[[ -z $(docker ps -q --filter label=com.docker.compose.project=xianghai-o1) ]]
docker volume inspect xianghai-o1_pgdata >/dev/null
