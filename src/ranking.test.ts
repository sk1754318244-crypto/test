import test from "node:test";
import assert from "node:assert/strict";
import { categoryRanking, numericRange, observedDelta, offsetDate, parseQuantity, parseRankRow, rankByObservedDelta, latestValidObservations } from "./ranking-model.ts";
import { OfficialRankSource, productLinkFromQr } from "./ranking-source.ts";
import type { Page } from "playwright";
import { isExpectedSingaporeProduct } from "./product-page.ts";

test("源站未切换到请求的30天窗口时拒绝当作30天榜单", async () => {
  const page = {
    on: () => {},
    getByPlaceholder: () => ({ evaluate: async () => {} }),
    getByRole: () => ({ evaluate: async () => {} }),
    waitForFunction: async () => {},
  } as unknown as Page;
  const source = new OfficialRankSource(page);
  source.ready = async () => [];
  source.dates = async () => ({ start: "2026-10-26", end: "2026-11-01" });
  await assert.rejects(source.range(30), /实际日期跨度为 7 天，与 30 天不符/);
});

test("二维码交互失败后仍按源站实际分页收齐榜单，不对剩余商品反复重试", async () => {
  let pageIndex = 0, qrAttempts = 0;
  const rows = [2, 3].map((count, page) => Array.from({ length: count }, (_, i) => [
    String((page ? 2 : 0) + i + 1), `Product ${page}-${i}\n价格范围: S$5 ~ S$9`, "$100 ~ $200", "200", "3%", "Shop", "0", "",
  ]));
  const page = {
    on: () => {},
    locator: (selector: string) => selector === ".rank-arco-pagination-total-text"
      ? { innerText: async () => pageIndex ? "3 - 5 / 5" : "1 - 2 / 5" }
      : { getAttribute: async () => "", evaluate: async () => { pageIndex++; } },
    keyboard: { press: async () => {} },
    getByRole: () => ({ click: async () => {} }),
  } as unknown as Page;
  const source = new OfficialRankSource(page);
  source.firstPage = async () => {};
  source.tableAction = async action => { await action(); await source.ready(); };
  source.ready = async () => rows[pageIndex]!;
  source.rowImages = async () => rows[pageIndex]!.map(()=>null);
  source.qr = async () => { qrAttempts++; throw new Error("二维码点击超时"); };
  const result = await source.collect(5, true);
  assert.equal(qrAttempts, 1);
  assert.equal(result.complete, true);
  assert.deepEqual(result.products.map(p => p.rank), [1, 2, 3, 4, 5]);
  assert.ok(result.products.every(p => p.product_id === null && p.product_url === null));
});

test("新加坡 PDP 语义重定向含商品标题路径时仍可识别，其他市场和错误 ID 不接受", () => {
  const id = "1737442277157340376";
  assert.equal(isExpectedSingaporeProduct(`https://shop.tiktok.com/sg/pdp/apple-iphone-title/${id}?source=product_detail`, "TikTok Shop Singapore", id), true);
  assert.equal(isExpectedSingaporeProduct(`https://shop.tiktok.com/my/pdp/${id}`, "TikTok Shop", id), false);
  assert.equal(isExpectedSingaporeProduct(`https://example.com/sg/pdp/${id}`, "Singapore", id), false);
  assert.equal(isExpectedSingaporeProduct(`https://shop.tiktok.com/sg/pdp/${id}`, "Singapore", "123"), false);
});

test("官方二维码 aweme 深链中的商品 ID 数组可解析且多商品时不猜测", () => {
  const url = new URL("aweme://ec/pdp");
  url.searchParams.set("requestParams", JSON.stringify({ product_id: ["1737538248625587373"] }));
  assert.equal(productLinkFromQr(url.href)?.id, "1737538248625587373");
  url.searchParams.set("requestParams", JSON.stringify({ product_id: ["1737538248625587373", "1737538248625587374"] }));
  assert.equal(productLinkFromQr(url.href), null);
});

test("GMV 区间保留上下界，不换算成销量或伪精确值", () => {
  assert.deepEqual(numericRange("$11万 ~ $20万"), [110000, 200000]);
  assert.deepEqual(numericRange("S$2,049.00 ~ S$3,855.00"), [2049, 3855]);
  assert.deepEqual(numericRange("未知"), [null, null]);
  assert.deepEqual(numericRange("20 ~ 10"), [null, null]);
});
test("前三名奖牌和排名变化不能当成当前排名", () => {
  const p = parseRankRow(["16", "Toy\n价格范围: S$5 ~ S$9\n商品评分: 4.8/5(38 条评价)", "$1万 ~ $2万", "200 ~ 400", "3% ~ 5%", "Shop", "0", "发布同款\n收藏"], 3);
  assert.equal(p.rank, 3);
  assert.equal(p.source_rank_text, "16");
  assert.equal(p.gmv_low, 10000);
  assert.equal(p.product_id, null);
  assert.equal(p.category, null);
});
test("累计销量缺失不是零，缺少历史不能生成七天销量", () => {
  assert.deepEqual(parseQuantity("1.2K sold"), { value: 1200, approximate: true });
  assert.deepEqual(parseQuantity("685 sold"), { value: 685, approximate: false });
  assert.equal(parseQuantity("").value, null);
  const current = { product_id: "1", observed_at: "2026-10-31T01:00:00Z", sold_text: "685 sold", count: 685, approximate: false, status: "ok" as const };
  assert.equal(observedDelta(current).value, null);
  assert.equal(observedDelta(current, { ...current, count: 600 }).value, 85);
  assert.equal(observedDelta(current, { ...current, count: 700 }).status, "counter_decreased");
  assert.equal(offsetDate("2026-10-31", -7), "2026-10-24");
});
test("类别排行仅汇总已归类的上榜样本，不猜测未知类别", () => {
  const p = parseRankRow(["1", "Toy\n价格范围: S$5 ~ S$9", "$1万 ~ $2万", "200", "3%", "Shop", "0", ""], 1);
  const result = categoryRanking([{ ...p, category: "宠物用品" }, { ...p, rank: 2, category: null }, { ...p, rank: 3, category: "食品饮料" }, { ...p, rank: 4, category: "食品饮料" }]);
  assert.equal(result[0]!.category, "食品饮料");
  assert.equal(result[0]!.listed_products, 2);
  assert.equal(result.reduce((n, g) => n + g.listed_products, 0), 3);
  const missing = categoryRanking([{ ...p, category: "宠物用品", gmv_low: null, gmv_high: null }]);
  assert.equal(missing[0]!.gmv_low_sum, null);
});

test("增量榜按可比窗口增长排序，不按累计销量；缺少基线的商品不进入榜单", () => {
  const delta = (value: number | null) => ({ value, status: value === null ? "no_comparable_baseline" : "observed_counter_delta", approximate: false });
  const rows = [
    { product_id: "old", total: 100000, delta_7d: delta(10), delta_30d: delta(500) },
    { product_id: "new", total: 500, delta_7d: delta(100), delta_30d: delta(200) },
    { product_id: "no-history", total: 200000, delta_7d: delta(null), delta_30d: delta(null) },
  ];
  assert.deepEqual(rankByObservedDelta(rows, 7).map(p => p.product_id), ["new", "old"]);
  assert.deepEqual(rankByObservedDelta(rows, 30).map(p => p.product_id), ["old", "new"]);
});

test("本日续读保留成功数据；后续失败和其他日期的值不能覆盖它", () => {
  const good = { product_id: "1", observed_at: "2026-10-31T01:00:00Z", sold_text: "435 sold", count: 435, approximate: false, status: "ok" as const };
  const result = latestValidObservations([good, { ...good, status: "error", observed_at: "2026-10-31T02:00:00Z", count: null }, { ...good, product_id: "2", observed_at: "2026-10-30T01:00:00Z" }, { ...good, observed_at: "bad date" }], "2026-10-31");
  assert.equal(result.size, 1);
  assert.equal(result.get("1")?.count, 435);
});
