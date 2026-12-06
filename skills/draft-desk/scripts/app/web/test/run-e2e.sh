#!/bin/bash
# 起一份測試用 server.ts（預設 8775、臨時資料夾），跑完只停自己起的那個程序。
# 不用 8774：那是試用伺服器，撞埠時測試會默默打到它身上
set -euo pipefail
HERE="$(cd "$(dirname "$0")/../.." && pwd)"
FIXTURE="${1:?用法：run-e2e.sh <含表格／清單／程式碼／註解的 fixture.md>}"
export E2E_PORT="${E2E_PORT:-8775}"
if lsof -iTCP:"$E2E_PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "埠 $E2E_PORT 已被佔用，換 E2E_PORT 再跑" >&2; exit 1; fi
ROOT="$(mktemp -d)/root"; mkdir -p "$ROOT"
(cd "$HERE/web" && pnpm -s build >/dev/null)
DRAFT_DESK_AUTHOR="測試者" DRAFT_DESK_ROOT="$ROOT" DRAFT_DESK_PORT="$E2E_PORT" node "$HERE/server.ts" 2>"$ROOT/../server.log" &
PID=$!
trap 'kill $PID 2>/dev/null || true' EXIT
for _ in $(seq 50); do curl -fsS -o /dev/null "http://127.0.0.1:$E2E_PORT/" 2>/dev/null && break; sleep 0.1; done
cd "$HERE/web" && node test/e2e.mjs "$ROOT" "$FIXTURE"
