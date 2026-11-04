#!/bin/zsh
set -eu
cd -- "$(dirname -- "$0")"
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
if node --env-file-if-exists=.env.local src/automation.ts; then
  echo "任务结束，可运行 npm run auto:status 查看结果。"
else
  result=$?
  echo "任务未全部完成，可运行 npm run auto:status 查看原因和日志位置。"
  exit "$result"
fi
