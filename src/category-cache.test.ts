import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { OfficialBoard, RankedProduct } from './ranking-model.ts';
import { applyCachedCategories, loadCategoryCache, prioritizedCategoryNames, recordClassifiedBoards, saveCategoryCache } from './category-cache.ts';

function product(overrides: Partial<RankedProduct> = {}): RankedProduct {
  return {
    rank: 1, key: 'k1', name: 'Serum A', shop: 'Shop A', price_range: '$10', rating: '4.9',
    gmv_text: '$100', gmv_low: 100, gmv_high: 100, clicks_text: '10', ctr_text: '2%',
    source_rank_text: '1', product_id: null, product_url: null, category: null, ...overrides,
  };
}

function board(products: RankedProduct[]): OfficialBoard {
  return {
    period_days: 7, start_date: '2026-11-25', end_date: '2026-12-01',
    source_timezone: 'UTC', metric: 'official_hot_products_order_with_gmv_ranges',
    products, expected_count: products.length, complete: true, qr_binding_version: 2,
  };
}

test('跨日类目缓存优先按 product_id 与唯一 name+shop 命中，同店异类目歧义不猜测', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'yq-cat-cache-'));
  const root = pathToFileURL(dir + '/');
  try {
    const dayDir = new URL('2026-12-01/run-1/', root);
    await mkdir(dayDir, { recursive: true });
    await writeFile(new URL('report.json', dayDir), JSON.stringify({
      market: 'SG',
      failure: null,
      generated_at: '2026-12-01T01:00:00Z',
      boards: [board([
        product({ key: 'k1', product_id: '1729000000001', name: 'Serum A', shop: 'Shop A', category: '美妆个护' }),
        product({ key: 'k2', name: 'Cable  USB', shop: 'Shop B', category: '手机和电子产品' }),
        product({ key: 'k3', name: 'Combo Item', shop: 'Shop C', category: '美妆个护' }),
        product({ key: 'k4', name: 'Combo Item', shop: 'Shop C', category: '食品饮料' }),
      ])],
    }));

    const cache = await loadCategoryCache(root, 'SG');
    const todayBoard = board([
      product({ key: 'new-price-k1', product_id: '1729000000001', name: 'Serum A Updated', shop: 'Shop A', category: null }),
      product({ key: 'k2-new', name: '  serum / cable USB ', shop: 'Shop B', category: null }),
      product({ key: 'k2-match', name: 'cable usb', shop: 'shop b', category: null }),
      product({ key: 'k3-ambiguous', name: 'Combo Item', shop: 'Shop C', category: null }),
    ]);

    const summary = applyCachedCategories([todayBoard], cache);
    assert.equal(summary.reused, 2);
    assert.equal(summary.classified, 2);
    assert.equal(summary.allClassified, false);
    assert.equal(todayBoard.products[0]!.category, '美妆个护');
    assert.equal(todayBoard.products[1]!.category, null);
    assert.equal(todayBoard.products[2]!.category, '手机和电子产品');
    assert.equal(todayBoard.products[3]!.category, null);

    // 新确认类目落盘并覆盖持久化读取。
    todayBoard.products[1]!.category = '电脑和办公设备';
    recordClassifiedBoards(cache, [todayBoard], '2026-12-02T01:00:00Z');
    await saveCategoryCache(root, cache);
    const reloaded = await loadCategoryCache(root, 'SG');
    assert.equal(reloaded.by_id['1729000000001']?.category, '美妆个护');
    assert.equal(reloaded.by_name_shop['serum / cable usb\0shop b']?.category, '电脑和办公设备');
    assert.deepEqual(prioritizedCategoryNames(reloaded), ['美妆个护', '手机和电子产品', '电脑和办公设备']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
