export const fields = ["name", "price", "currency", "sold", "rating", "shop"] as const;
export type Field = typeof fields[number];
export type Values = Record<Field, string>;

const object = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const scalar = (v: unknown): string => typeof v === "string" || typeof v === "number" ? String(v).trim() : "";

// 回退读取已在 SunBrowser 中核对过的英文商品摘要；仅限标题附近，避免推荐区串值。
export function extractTikTokSummary(body: string, heading: string): Partial<Values> {
  const index = heading ? body.indexOf(heading) : -1;
  if (index < 0) return {};
  const values: Partial<Values> = { name: heading.trim() };
  const beforeTitle = body.slice(Math.max(0, index - 160), index);
  const prices = [...beforeTitle.matchAll(/S\$\s*(\d[\d,]*(?:\s*\.\s*\d{1,2})?)/g)];
  // 此页面将现价放在划线价之前；超过两个金额时不猜测。
  if (prices.length > 0 && prices.length <= 2) {
    values.price = `S$${prices[0]![1]!.replaceAll(/\s/g, "")}`;
    values.currency = "SGD";
  }
  const summary = body.slice(index + heading.length, index + heading.length + 1_000)
    .split(/Select options|About this product|Product description/i)[0]!;
  // 数字不含空格，避免把相邻的“38 条评价”和“685 sold”连成 38685。
  const sold = summary.match(/\b(\d[\d,]*(?:\.\d+)?[KMB]?\s+sold)\b/i);
  if (sold) values.sold = sold[1]!.replaceAll(/\s+/g, " ");
  const seller = summary.match(/Sold by\s+([^\r\n]+)/i);
  if (seller) {
    const shop = seller[1]!.replace(/\s+[0-5]\.\d+(?=\s|$)[\s\S]*$/, "").trim();
    if (shop && !/\bsold\b|free shipping/i.test(shop)) {
      values.shop = shop;
      const afterShop = summary.slice(summary.indexOf(shop, seller.index) + shop.length);
      const rating = afterShop.match(/^[\s★☆]*([0-4](?:\.\d+)?|5(?:\.0+)?)(?=\s|$)/);
      if (rating) values.rating = rating[1]!;
    }
  }
  return values;
}

// 仅遍历 JSON-LD 顶层与 @graph，避免把推荐商品误当成当前商品。
export function extractProduct(blocks: string[], visible: Partial<Values> = {}): Values {
  const nodes: Record<string, unknown>[] = [];
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) { v.forEach(visit); return; }
    const item = object(v);
    const types = Array.isArray(item["@type"]) ? item["@type"] : [item["@type"]];
    if (types.includes("Product")) nodes.push(item);
    if (item["@graph"]) visit(item["@graph"]);
  };
  for (const block of blocks) {
    try { visit(JSON.parse(block)); } catch { /* 忽略损坏的独立 JSON-LD 块 */ }
  }
  // 有多个候选时不猜测；用针对真实页面验证过的选择器。
  const product = nodes.length === 1 ? nodes[0]! : {};
  const offer = object(Array.isArray(product.offers) ? product.offers.length === 1 ? product.offers[0] : {} : product.offers);
  const seller = object(offer.seller);
  const rating = object(product.aggregateRating);
  const low = scalar(offer.lowPrice);
  const high = scalar(offer.highPrice);
  const values: Values = {
    name: scalar(product.name),
    price: scalar(offer.price) || (low && high ? low === high ? low : `${low}–${high}` : low),
    currency: scalar(offer.priceCurrency),
    sold: "",
    rating: scalar(rating.ratingValue),
    shop: scalar(seller.name),
  };
  for (const key of fields) if (visible[key]?.trim()) values[key] = visible[key]!.trim();
  return values;
}

export function csvCell(value: unknown): string {
  let text = String(value ?? "");
  // 避免网页文本被表格软件当作公式执行。
  if (/^[\s]*[=+@-]/.test(text) || /^[\t\r\n]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}
