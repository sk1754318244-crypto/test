import test from "node:test";
import assert from "node:assert/strict";
import { categoryRanking, numericRange, observedDelta, offsetDate, parseQuantity, parseRankRow, rankByObservedDelta, latestValidObservations } from "./ranking-model.ts";
import { OfficialRankSource, extractSellerTableProductIds, extractSellerTableRows, parseLargeIdJson, productLinkFromQr } from "./ranking-source.ts";
import { EventEmitter } from "node:events";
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

test("卖家中心底层表格 JSON 无感提取保留 19 位精度且冲突同名不强配，collect 无二维码也能补全 product_id", async () => {
  const rawJson = `{"code":0,"data":{"products":[
    {"product_id":1729403819283746123,"product_name":"Vitamin Serum","shop_name":"Glow Shop"},
    {"item_id":"1729555555555555555","title":"Duplicate Item","seller_name":"Shop X"},
    {"item_id":"1729666666666666666","title":"Duplicate Item","seller_name":"Shop Y"}
  ]}}`;
  const parsed = parseLargeIdJson(rawJson);
  const extracted = extractSellerTableProductIds(parsed);
  assert.equal(extracted.get("vitamin serum\0glow shop"), "1729403819283746123");
  assert.equal(extracted.get("name:vitamin serum"), "1729403819283746123");
  assert.equal(extracted.get("duplicate item\0shop x"), "1729555555555555555");
  assert.equal(extracted.get("name:duplicate item"), undefined);

  const events = new EventEmitter();
  const page = Object.assign(events, {
    locator: (sel: string) => sel === ".rank-arco-pagination-total-text"
      ? { innerText: async () => "1 - 2 / 2" }
      : { evaluateAll: async () => [null, "1729999999999000002"], count: async () => 0, getAttribute: async () => "" },
  }) as unknown as Page;
  const source = new OfficialRankSource(page);
  source.firstPage = async () => {};
  source.rowImages = async () => [null, null];
  source.ready = async () => [
    ["1", "Vitamin Serum\n价格范围: S$15", "$100", "10", "2%", "Glow Shop", "0", ""],
    ["2", "DOM Row Item\n价格范围: S$25", "$200", "20", "3%", "Dom Shop", "0", ""],
  ];
  events.emit("response", {
    url: () => "https://seller.tiktokshopglobalselling.com/api/v1/pop/product_growth/top_selling/product/overall",
    ok: () => true,
    text: async () => rawJson,
  });
  await new Promise(r => setImmediate(r));
  const res = await source.collect(2, false);
  assert.equal(res.products[0]!.product_id, "1729403819283746123");
  assert.equal(res.products[0]!.product_url, null);
  assert.equal(res.products[1]!.product_id, "1729999999999000002");

  // 验证同店同名两条上榜（例如不同规格或重复条目）时，按当页行序一一对齐 ID，且 withQr=false 时不清空重复 ID。
  const dupJson = `{"code":0,"data":{"products":[
    {"product_id":"1729111111111111111","product_name":"iPhone 18 Pro Max","shop_name":"Mister Mobile"},
    {"product_id":"1729222222222222222","product_name":"iPhone 18 Pro Max","shop_name":"Mister Mobile"}
  ]}}`;
  events.emit("response", {
    url: () => "https://seller.tiktokshopglobalselling.com/api/v1/pop/product_growth/top_selling/product/overall",
    ok: () => true,
    text: async () => dupJson,
  });
  await new Promise(r => setImmediate(r));
  source.ready = async () => [
    ["1", "iPhone 18 Pro Max\n价格范围: S$1999", "$1000", "10", "2%", "Mister Mobile", "0", ""],
    ["2", "iPhone 18 Pro Max\n价格范围: S$2299", "$1200", "12", "2%", "Mister Mobile", "0", ""],
  ];
  const dupRes = await source.collect(2, false);
  assert.equal(dupRes.products[0]!.product_id, "1729111111111111111");
  assert.equal(dupRes.products[1]!.product_id, "1729222222222222222");

  source.resetCategory = async () => {};
  source.range = async days => ({ start: "2026-12-01", end: days === 7 ? "2026-12-07" : "2026-12-30" });
  source.pageSize = async () => {};
  source.collect = async () => ({
    products: [
      { ...dupRes.products[0]!, product_id: "1729111111111111111" },
      { ...dupRes.products[1]!, rank: 2, product_id: "1729111111111111111" },
    ],
    expectedCount: 2,
    complete: true,
  });
  (page as unknown as { getByRole: Function }).getByRole = () => ({ getAttribute: async () => "true" });
  const sellerBoard = await source.board(7, 2, undefined, false);
  assert.equal(sellerBoard.products[0]!.product_id, "1729111111111111111");
  assert.equal(sellerBoard.products[1]!.product_id, "1729111111111111111");
});

test("嵌套 shop_info/seller 与包裹式 product.id 准确归属不同店铺同款，且跨周期与类目互不串扰", async () => {
  const nestedJson = `{"code":0,"data":{"rows":[
    {"shop":{"id":7495000000000000001,"shop_name":"Thunder by TMT"},"product":{"id":1729888888888888801,"name":"Apple iPhone 18 Pro Max"}},
    {"seller":{"name":"Machines Official Store"},"product_info":{"product_id":1729888888888888802,"title":"Apple iPhone 18 Pro Max"}},
    {"product_id":1729888888888888803,"product_name":"Vitamin Serum","shop_info":{"shop_name":"Glow\u200B Shop"}}
  ]}}`;
  const parsed = parseLargeIdJson(nestedJson);
  const rows = extractSellerTableRows(parsed);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(r => [r.id, r.shop]), [
    ["1729888888888888801", "Thunder by TMT"],
    ["1729888888888888802", "Machines Official Store"],
    ["1729888888888888803", "Glow\u200B Shop"],
  ]);
  const ids = extractSellerTableProductIds(parsed);
  assert.equal(ids.get("apple iPhone 18 pro max\0thunder by tmt".toLowerCase()), "1729888888888888801");
  assert.equal(ids.get("apple iPhone 18 pro max\0machines official store".toLowerCase()), "1729888888888888802");
  assert.equal(ids.get("vitamin serum\0glow shop"), "1729888888888888803");
  assert.equal(ids.get("name:apple iphone 18 pro max"), undefined);

  const events = new EventEmitter();
  const page = Object.assign(events, {
    locator: (sel: string) => sel === ".rank-arco-pagination-total-text"
      ? { innerText: async () => "1 - 2 / 2" }
      : { evaluateAll: async () => [], count: async () => 0, getAttribute: async () => "" },
    getByRole: () => ({ getAttribute: async () => "true" }),
  }) as unknown as Page;
  const source = new OfficialRankSource(page);
  source.resetCategory = async () => {};
  source.firstPage = async () => {};
  source.rowImages = async () => [null, null];
  source.pageSize = async () => {};
  source.range = async days => ({ start: "2026-12-01", end: days === 7 ? "2026-12-07" : "2026-12-30" });

  // 7 天榜先读取：若 7 天里出现过某条同名商品的不同 ID，不应污染随后的 30 天榜。
  source.ready = async () => [
    ["1", "Apple iPhone 18 Pro Max\n价格范围: RM5999", "$1000", "10", "2%", "Thunder by TMT", "0", ""],
    ["2", "Vitamin Serum\n价格范围: RM49", "$100", "10", "2%", "Glow Shop", "0", ""],
  ];
  events.emit("response", {
    url: () => "https://seller.tiktokshopglobalselling.com/api/v1/pop/product_growth/top_selling/product/overall",
    ok: () => true,
    text: async () => nestedJson,
  });
  await new Promise(r => setImmediate(r));
  const board7 = await source.board(7, 2, undefined, false);
  assert.equal(board7.products[0]!.product_id, "1729888888888888801");
  assert.equal(board7.products[1]!.product_id, "1729888888888888803");

  // 模拟 30 天时同一商品名换了不同 ID 且未提供店铺，验证未被 7 天历史清空，也不会被类目筛选页覆盖污染。
  const board30Json = `{"code":0,"data":{"rows":[
    {"product_id":"1729888888888888901","product_name":"Vitamin Serum"},
    {"seller":{"shop_name":"Machines Official Store"},"product":{"id":"1729888888888888802","name":"Apple iPhone 18 Pro Max"}}
  ]}}`;
  source.ready = async () => [
    ["1", "Apple iPhone 18 Pro Max\n价格范围: RM5999", "$1000", "10", "2%", "Machines Official Store", "0", ""],
    ["2", "Vitamin Serum\n价格范围: RM49", "$100", "10", "2%", "Glow Shop", "0", ""],
  ];
  events.emit("response", {
    url: () => "https://seller.tiktokshopglobalselling.com/api/v1/pop/product_growth/top_selling/product/overall",
    ok: () => true,
    text: async () => board30Json,
  });
  await new Promise(r => setImmediate(r));
  const board30 = await source.board(30, 2, undefined, false);
  assert.equal(board30.products[0]!.product_id, "1729888888888888802");
  assert.equal(board30.products[1]!.product_id, "1729888888888888901");

  // 类目筛选期间产生的分页响应不能写入全局 ID 索引，防止下一次榜单被冲突清空。
  source.category = async () => {};
  source.collect = async () => {
    events.emit("response", {
      url: () => "https://seller.tiktokshopglobalselling.com/api/v1/pop/product_growth/top_selling/product/overall",
      ok: () => true,
      text: async () => `{"code":0,"data":{"rows":[{"product_id":"1729999999999999999","product_name":"Vitamin Serum"}]}}`,
    });
    await new Promise(r => setImmediate(r));
    return { products: board30.products, expectedCount: 2, complete: true };
  };
  await source.classify(board30, [{ id: "1", name: "美妆个护" }]);
  assert.equal(board30.products[1]!.category, "美妆个护");
});
