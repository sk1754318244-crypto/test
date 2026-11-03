import test from "node:test";
import assert from "node:assert/strict";
import { extractProduct, extractTikTokSummary, csvCell } from "./extract.ts";
import { pageIssue } from "./page-state.ts";
import { activeProfiles, chooseProfile, localEndpoint } from "./browser.ts";

test("SunBrowser 摘要：区分 38 条评价与 685 sold，并使用现价", () => {
  // 根据本次原生浏览器可访问性文本和截图核对构造；尚不代替真实 DOM 联调。
  const title = "UltraFlex Durable High Bounce Ball for Dogs (4 Sizes) Waterproof";
  const body = `8 / 8\n-10% S$ 8 . 91 S$9.90\n${title}\nSold by OUTPLAY PETS\n4.8\n38\n685 sold\nFree shipping\nSelect options\nMini (Yellow)`;
  assert.deepEqual(extractTikTokSummary(body, title), { name: title, price: "S$8.91", currency: "SGD", sold: "685 sold", shop: "OUTPLAY PETS", rating: "4.8" });
});
test("缺少目标标题时不从推荐商品提取字段", () => {
  assert.deepEqual(extractTikTokSummary("Recommended toy S$5.90 100 sold", "Target toy"), {});
});
test("多个 AdsPower 环境不能自动选择错误的环境", () => {
  const profiles = [{ user_id: "a", ws: { puppeteer: "ws://localhost:1234/a" } }, { user_id: "b", ws: { puppeteer: "ws://localhost:1235/b" } }];
  assert.throws(() => chooseProfile(profiles, ""), /多个/);
  assert.equal(chooseProfile(profiles, "b").user_id, "b");
  assert.throws(() => chooseProfile(profiles, "missing"), /未找到/);
});
test("AdsPower 密钥只发送给本机接口，拒绝外部地址及重定向", async () => {
  assert.throws(() => localEndpoint("https://example.com"), /本机/);
  const request: typeof fetch = async (_url, options) => {
    assert.equal((options?.headers as Record<string, string>).Authorization, "Bearer test-key");
    assert.equal(options?.redirect, "error");
    return Response.json({ code: 0, data: { list: [] } });
  };
  assert.deepEqual(await activeProfiles("http://127.0.0.1:50325", "test-key", request), []);
  const unauthenticated: typeof fetch = async () => Response.json({ code: -1, msg: "Require api-key" });
  await assert.rejects(activeProfiles("http://127.0.0.1:50325", "", unauthenticated), /ADSPOWER_API_KEY/);
});

test("真实分享链接返回的地区不可用页面不能当成商品详情", () => {
  const observed = "销售\n更多\n获取应用\n此国家或地区未提供的商品\n请连接到互联网后重试。";
  assert.equal(pageIssue(observed)?.status, "unavailable");
  assert.equal(pageIssue("This product is not available in your region")?.status, "unavailable");
  assert.equal(pageIssue("This product is available in your country or region"), undefined);
  assert.equal(pageIssue("Verify you're human")?.status, "blocked");
  assert.equal(pageIssue("UltraFlex Toy S$5.90 1.2K sold"), undefined);
});

test("价格范围保持原样，评论数量不能当成销量", () => {
  const result = extractProduct([JSON.stringify({ "@graph": [{ "@type": "Product", name: "Toy", offers: { "@type": "AggregateOffer", lowPrice: "5.90", highPrice: "9.90", priceCurrency: "SGD" }, aggregateRating: { ratingValue: 4.8, ratingCount: 123 } }] })]);
  assert.equal(result.price, "5.90–9.90");
  assert.equal(result.currency, "SGD");
  assert.equal(result.rating, "4.8");
  assert.equal(result.sold, "");
});
test("多个商品或多个 SKU 报价时不猜测当前商品和价格", () => {
  const product = { "@type": "Product", name: "Toy", offers: [{ price: 5 }, { price: 9 }] };
  assert.equal(extractProduct([JSON.stringify(product)]).price, "");
  assert.equal(extractProduct([JSON.stringify([product, product])]).name, "");
});
test("页面指定字段优先，缺失字段为空，损坏 JSON 不影响其他块", () => {
  const result = extractProduct(["bad json", JSON.stringify({ "@type": "Product", name: "Toy", offers: { price: "5.90" } })], { price: "S$4.90", sold: "1.2K sold" });
  assert.equal(result.name, "Toy");
  assert.equal(result.price, "S$4.90");
  assert.equal(result.sold, "1.2K sold");
  assert.equal(result.shop, "");
});
test("CSV 处理逗号、换行、引号和公式文本", () => {
  assert.equal(csvCell('a,"b"\nc'), '"a,""b""\nc"');
  assert.equal(csvCell("=HYPERLINK(1)"), '"\'=HYPERLINK(1)"');
});
