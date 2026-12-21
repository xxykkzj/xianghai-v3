#!/usr/bin/env bash
# 用法：bash v2/tools/ci/failures.sh <PR 号或 run id>
# 只列失败作业、失败用例和第一处报错，每个作业最多 MAX 行（默认 12），不读整份日志。
set -euo pipefail
ref=${1:?需要 PR 号或 run id}
if [ ${#ref} -lt 8 ]; then
  jobs=$(gh pr checks "$ref" --json link,state -q '.[]|select(.state=="FAILURE")|.link' | sed -E 's#.*/job/([0-9]+).*#\1#' | sort -u)
else
  jobs=$(gh run view "$ref" --json jobs -q '.jobs[]|select(.conclusion=="failure")|.databaseId')
fi
[ -z "$jobs" ] && { echo "没有失败作业"; exit 0; }
for job in $jobs; do
  echo "== $(gh api "repos/{owner}/{repo}/actions/jobs/$job" -q .name)"
  gh api --allow-escape-sequences "repos/{owner}/{repo}/actions/jobs/$job/logs" \
    | sed -E 's/\x1b\[[0-9;]*m//g; s/^[0-9TZ:.-]+ //' \
    | grep -E '✘|^ *× | FAIL |Error:|^ *> *[0-9]+ \||RAISE|code: ' | grep -v 'Error Context' \
    | awk '!seen[$0]++' | cut -c1-220 | head -"${MAX:-12}"
done
