#!/bin/zsh
set -u
cd -- "$(dirname -- "$0")" || exit 1
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
echo "本次处理五国商品榜单。各国本机采集和 AI 总结结束后，才统一上传网站。"
echo "请等到出现网站发布回执；本机采集完成不代表网站已更新。"
node --env-file-if-exists=.env.local src/automation.ts
result=$?
printf '\n===== 本机与网站结果 =====\n'
node src/automation.ts status || true
case "$result" in
  0) echo "本轮流程完成，网站是否更新及各国日期见上方回执。" ;;
  2) echo "本轮部分国家、字段或总结未完成；有效数据可能已发布，请核对上方各国网站日期。" ;;
  *) echo "本轮任务未完成。已保存的本机数据保留，网站是否更新请以上方回执为准。" ;;
esac
if [[ -t 0 ]]; then
  printf '\n按回车关闭。'
  read -r reply
fi
exit "$result"
