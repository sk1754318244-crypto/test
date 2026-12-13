import test from 'node:test';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import { filterAndSortProducts, freshnessMessages, parseMetricLowerBound } from './ranking-client-model.ts';
import { dashboardResources, versionedReportPage } from './ranking-report.ts';
import { minifyCss, minifyJs } from './minify.ts';

test('多币种与区间指标下界解析兼容新加坡/马来/越南点号千分位/泰铢/比索及百分比', () => {
  assert.equal(parseMetricLowerBound('S$3,909.00 ~ S$3,909.00'), 3909);
  assert.equal(parseMetricLowerBound('RM49.99 ~ RM239.99'), 49.99);
  assert.equal(parseMetricLowerBound('23.000.000₫ ~ 23.000.000₫'), 23000000);
  assert.equal(parseMetricLowerBound('500.000₫'), 500000);
  assert.equal(parseMetricLowerBound('฿4,590.00 ~ ฿10,999.00'), 4590);
  assert.equal(parseMetricLowerBound('₱21,999.00 ~ ₱25,999.00'), 21999);
  assert.equal(parseMetricLowerBound('$27万 ~ $51万'), 270000);
  assert.equal(parseMetricLowerBound('0.6% ~ 1%'), 0.6);
  assert.equal(parseMetricLowerBound('4.8'), 4.8);
  assert.equal(parseMetricLowerBound('未知'), null);
});

test('榜单按价格、GMV下界、点击率、评分排序并将缺失值置于末尾，支持译名搜索与多条件过滤', () => {
  const sample = [
    { rank: 1, name: 'Phone Stand', name_zh: '手机支架', shop: 'ShopA', category: '数码', price_range: 'S$19.90', gmv_text: '$10万 ~ $20万', gmv_low: 100000, ctr_text: '2.5% ~ 4%', rating: '0' },
    { rank: 2, name: 'Pet Bowl', name_zh: '宠物饮水碗', shop: 'ShopB', category: '宠物', price_range: 'S$9.90 ~ S$15.90', gmv_text: '$25万 ~ $30万', gmv_low: 250000, ctr_text: '6.2% ~ 9%', rating: '4.9' },
    { rank: 3, name: 'Desk Lamp', name_zh: '折叠台灯', shop: 'ShopC', category: '家居', price_range: 'S$45.00', gmv_text: '$15万 ~ $22万', gmv_low: 150000, ctr_text: '4.1% ~ 6%', rating: '4.5' },
  ];

  assert.deepEqual(filterAndSortProducts(sample, { sortBy: 'price', sortDir: 'asc' }).map(p => p.rank), [2, 1, 3]);
  assert.deepEqual(filterAndSortProducts(sample, { sortBy: 'price', sortDir: 'desc' }).map(p => p.rank), [3, 1, 2]);
  assert.deepEqual(filterAndSortProducts(sample, { sortBy: 'gmv', sortDir: 'desc' }).map(p => p.rank), [2, 3, 1]);
  assert.deepEqual(filterAndSortProducts(sample, { sortBy: 'ctr', sortDir: 'desc' }).map(p => p.rank), [2, 3, 1]);
  // 升序按评分时，评分为 0/缺失的商品仍排在末尾
  assert.deepEqual(filterAndSortProducts(sample, { sortBy: 'rating', sortDir: 'asc' }).map(p => p.rank), [3, 2, 1]);
  assert.deepEqual(filterAndSortProducts(sample, { query: '饮水碗' }).map(p => p.rank), [2]);
  assert.deepEqual(filterAndSortProducts(sample, { minRating: 4.5, minCtr: 5 }).map(p => p.rank), [2]);
});

test('前端打包脚本可解析，包含榜单排序/筛选/卡片控件且静态资源版不再重定向到 latest.html', () => {
  const resources = dashboardResources();
  assert.doesNotThrow(() => new Script(resources.script));
  const minimalReport = {
    market: 'SG', report_date: '2026-11-28', generated_at: '2026-11-28T00:00:00Z',
    status: 'complete', warnings: [], data_scope: 'seller_center_only',
    coverage: { official_boards_complete: true },
    boards: [{ period_days: 7, start_date: '2026-11-21', end_date: '2026-11-27', products: [], expected_count: 0, complete: true }],
    category_boards: [{ period_days: 7, categories: [], classified_count: 0, unclassified_count: 0 }],
    observations: [], cumulative_board: [], observed_delta_boards: [],
  };
  const { html } = versionedReportPage(minimalReport, {
    staticSite: true,
    assets: { css: '/assets/dashboard.css', script: '/assets/dashboard.js', pricing: '/assets/pricing.json', board30: '/assets/sg-30d.json' },
  });
  assert.ok(!html.includes("location.replace('latest.html'"));
  for (const id of ['filter-category', 'filter-rating', 'filter-ctr', 'filter-sort', 'product-cards', 'pricing-product-ref']) {
    assert.ok(html.includes(id), `missing element id ${id}`);
  }
});

test('顶部提示仅在官方总榜缺失或真实报错时触发，主动跳过类目且日报正常时不误报缺失字段', () => {
  const base = {
    report_date: '2026-12-02',
    generated_at: '2026-12-02T00:05:00Z',
    status: 'partial',
    failure: null,
    category_error: null,
    coverage: { official_boards_complete: true, categories_complete: false, cumulative_sales_applicable: false, cumulative_sales_complete: null },
    dashboard: { latest_attempt: { failed: false, report_date: '2026-12-02', generated_at: '2026-12-02T00:05:00Z' } },
  };
  assert.deepEqual(freshnessMessages(base, '2026-12-02'), []);
  assert.deepEqual(freshnessMessages({ ...base, category_error: '模拟类目超时' }, '2026-12-02'), ['本份报告有缺失字段，请查看底部采集质量。']);
  assert.deepEqual(freshnessMessages({ ...base, coverage: { official_boards_complete: false } }, '2026-12-02'), ['本份报告有缺失字段，请查看底部采集质量。']);
  assert.deepEqual(freshnessMessages({ ...base, coverage: { official_boards_complete: true, cumulative_sales_applicable: true, cumulative_sales_complete: false } }, '2026-12-02'), ['本份报告有缺失字段，请查看底部采集质量。']);
  assert.deepEqual(freshnessMessages(base, '2026-12-03'), ['当前展示 2026-12-02 的有效快照，尚非今日数据。']);
});

test('CSS 与 JS 压缩器保留媒体查询、calc 空格、正则与模板字符串且可正常执行', () => {
  const css = '/* comment */\n.a :is(b, c) { width: calc(100% - 36px); background: url("data:image/svg+xml,%3Csvg%3E%3C/svg%3E"); }';
  const minCss = minifyCss(css);
  assert.ok(!minCss.includes('comment'));
  assert.ok(minCss.includes('.a :is(b,c){'));
  assert.ok(minCss.includes('calc(100% - 36px)'));
  assert.ok(minCss.includes('data:image/svg+xml'));

  const js = '// lead\nconst re = /^\\/test\\/([a-z]+)$/i;\nconst msg = `hi ${1 + 2} /* keep */`;\nfunction fn(x) { /* block */ return x / 2; }';
  const minJs = minifyJs(js);
  assert.ok(!minJs.includes('lead'));
  assert.ok(!minJs.includes('block'));
  assert.ok(minJs.includes('/* keep */'));
  assert.doesNotThrow(() => new Script(minJs));
});
