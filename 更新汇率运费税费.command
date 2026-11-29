#!/bin/zsh
set -u
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
cd -- "$(dirname -- "$0")" || exit 1
echo "本次更新五国汇率、官方运费与税费参考资料，并尝试发布网站。"
echo "商品榜单与商品采集时间保持原值；需要刷新商品请运行“一键采集并更新网站.command”。"
npm run reference:auto
result=$?
printf '\n===== 本机与网站结果 =====\n'
node src/automation.ts status || true
case "$result" in
  0) echo "参考资料更新与发布流程已完成；商品采集日期保持原值。" ;;
  2) echo "部分参考来源仍待核对；网站是否发布成功请以上方发布回执及日志为准。" ;;
  *) echo "参考资料更新或发布未完成，请查看上方错误；保留此前有效资料。" ;;
esac
if [[ -t 0 ]]; then
  printf '\n按回车关闭。'
  read -r reply
fi
exit "$result"
