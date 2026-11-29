export type PageIssue = { status: "unavailable" | "blocked"; message: string };

// 从页面可见文本判断失败状态；不从分享地区推断可配送地区。
export function pageIssue(text: string): PageIssue | undefined {
  if (/verify (?:that )?you(?:'re| are) human|verify to continue|drag the puzzle piece|unusual traffic|too many requests|access denied|完成安全验证|请完成下列验证后继续|按住左边按钮拖动完成上方拼图/i.test(text)) {
    return { status: "blocked", message: "检测到验证或访问限制，停止本批次。" };
  }
  if (/此国家或地区未提供的商品|product (?:is )?(?:not available|unavailable) in (?:your|this) (?:country|region)|product (?:isn't|is not) available in (?:your|this) (?:country|region)/i.test(text)) {
    return { status: "unavailable", message: "当前页面提示商品在此国家或地区不可用，未取得商品详情。" };
  }
  return undefined;
}
