#!/usr/bin/env bash
# AI 创作台基础冒烟脚本：先等服务就绪（含工作流目录预热），再逐项校验
set -u
BASE="${1:-http://127.0.0.1:6006}"
fail=0
# 就绪等待：重启后工作流目录在后台预热，最多等 90 秒
ready=0
for i in $(seq 1 45); do
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 30 "$BASE/api/workflows")
  if [ "$code" = "200" ]; then ready=1; break; fi
  sleep 2
done
if [ "$ready" != "1" ]; then echo "FAIL  service not ready (/api/workflows 未就绪)"; exit 1; fi
chk() {
  local name="$1" url="$2" want="$3"
  local code
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 25 "$BASE$url")
  if [ "$code" = "$want" ]; then echo "PASS  $name ($code)"; else echo "FAIL  $name (got $code want $want)"; fail=1; fi
}
chk "health" "/api/health" "200"
chk "access status" "/api/access/status" "200"
chk "settings" "/api/settings" "200"
chk "providers" "/api/providers" "200"
chk "projects" "/api/projects" "200"
chk "tasks" "/api/tasks" "200"
chk "system status" "/api/system/status" "200"
chk "workflows" "/api/workflows" "200"
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "$BASE/api/not-exist")
if [ "$code" = "404" ] || [ "$code" = "401" ]; then echo "PASS  unknown api ($code)"; else echo "FAIL  unknown api ($code)"; fail=1; fi
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "$BASE/")
if [ "$code" = "200" ]; then echo "PASS  index"; else echo "FAIL  index ($code)"; fail=1; fi
exit $fail
