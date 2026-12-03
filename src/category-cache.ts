import { readdir, readFile } from 'node:fs/promises';
import { atomicJson } from './atomic-file.ts';
import type { OfficialBoard } from './ranking-model.ts';

export type CategoryCacheEntry = {
  category: string | null;
  updated_at: string;
};

export type CategoryCache = {
  version: 1;
  market: string;
  updated_at: string;
  by_id: Record<string, { category: string; updated_at: string }>;
  by_name_shop: Record<string, CategoryCacheEntry>;
};

const CACHE_FILE = 'category-cache.json';

function normText(value: string): string {
  return value.trim().replaceAll(/\s+/g, ' ').toLowerCase();
}

export function categoryIdentityKey(product: { name: string; shop: string }): string {
  return `${normText(product.name)}\0${normText(product.shop)}`;
}

function emptyCache(market: string): CategoryCache {
  return { version: 1, market, updated_at: new Date(0).toISOString(), by_id: {}, by_name_shop: {} };
}

/**
 * Record verified category assignments from classified boards into the persistent cache.
 * Products with conflicting categories under the same (name, shop) key within a snapshot
 * are explicitly flagged ambiguous (`category: null`) so we never guess across variants.
 */
export function recordClassifiedBoards(
  cache: CategoryCache,
  boards: OfficialBoard[],
  updatedAt = new Date().toISOString(),
): number {
  let updated = 0;
  const seenNameShop = new Map<string, Set<string>>();
  for (const board of boards) {
    for (const product of board.products) {
      if (!product.category) continue;
      if (product.product_id) {
        const prev = cache.by_id[product.product_id];
        if (!prev || prev.category !== product.category) {
          cache.by_id[product.product_id] = { category: product.category, updated_at: updatedAt };
          updated++;
        }
      }
      const key = categoryIdentityKey(product);
      const set = seenNameShop.get(key) || new Set<string>();
      set.add(product.category);
      seenNameShop.set(key, set);
    }
  }
  for (const [key, categories] of seenNameShop) {
    const nextCategory = categories.size === 1 ? [...categories][0]! : null;
    const prev = cache.by_name_shop[key];
    if (!prev || prev.category !== nextCategory) {
      cache.by_name_shop[key] = { category: nextCategory, updated_at: updatedAt };
      updated++;
    }
  }
  if (updated > 0) cache.updated_at = updatedAt;
  return updated;
}

/**
 * Load persistent category cache for a market, bootstrapping once from recent valid
 * daily reports in the market directory when `category-cache.json` does not yet exist.
 */
export async function loadCategoryCache(output: URL, market: string): Promise<CategoryCache> {
  const path = new URL(CACHE_FILE, output);
  try {
    const raw = JSON.parse(await readFile(path, 'utf8')) as Partial<CategoryCache>;
    if (raw?.version === 1 && raw.market === market && raw.by_id && raw.by_name_shop) {
      return {
        version: 1,
        market,
        updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : new Date().toISOString(),
        by_id: raw.by_id,
        by_name_shop: raw.by_name_shop,
      };
    }
  } catch { /* 无缓存文件时从历史快照初始化 */ }

  const cache = emptyCache(market);
  try {
    const days = (await readdir(output, { withFileTypes: true }))
      .filter(d => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name))
      .map(d => d.name)
      .sort()
      .slice(-14);
    for (const day of days) {
      const dayDir = new URL(`${day}/`, output);
      let runs: string[] = [];
      try {
        runs = (await readdir(dayDir, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name).sort().reverse();
      } catch { continue; }
      for (const run of runs) {
        try {
          const report = JSON.parse(await readFile(new URL(`${run}/report.json`, dayDir), 'utf8')) as {
            market?: string; failure?: string | null; generated_at?: string; categories_updated_at?: string; boards?: OfficialBoard[];
          };
          if (report.market !== market || report.failure || !Array.isArray(report.boards)) continue;
          if (!report.boards.some(b => b.products?.some(p => p.category))) continue;
          recordClassifiedBoards(cache, report.boards, report.categories_updated_at || report.generated_at || new Date().toISOString());
          break;
        } catch { /* 未完成或损坏快照跳过 */ }
      }
    }
  } catch { /* 无历史目录时返回空缓存 */ }
  return cache;
}

export async function saveCategoryCache(output: URL, cache: CategoryCache): Promise<void> {
  await atomicJson(new URL(CACHE_FILE, output), cache);
}

/** Rank category names by historical hit frequency so classify checks high-yield categories first. */
export function prioritizedCategoryNames(cache: CategoryCache): string[] {
  const counts = new Map<string, number>();
  for (const entry of Object.values(cache.by_name_shop)) {
    if (entry.category) counts.set(entry.category, (counts.get(entry.category) || 0) + 1);
  }
  for (const entry of Object.values(cache.by_id)) {
    if (entry.category) counts.set(entry.category, (counts.get(entry.category) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name]) => name);
}

/**
 * Fill missing `category` fields on boards from known verified cache entries.
 * Never overwrites products that already have a category assigned.
 */
export function applyCachedCategories(boards: OfficialBoard[], cache: CategoryCache) {
  let reused = 0;
  let classified = 0;
  let total = 0;
  for (const board of boards) {
    for (const product of board.products) {
      total++;
      if (product.category) {
        classified++;
        continue;
      }
      if (product.product_id && cache.by_id[product.product_id]?.category) {
        product.category = cache.by_id[product.product_id]!.category;
        reused++;
        classified++;
        continue;
      }
      const entry = cache.by_name_shop[categoryIdentityKey(product)];
      if (entry?.category) {
        product.category = entry.category;
        reused++;
        classified++;
      }
    }
  }
  return { reused, classified, total, allClassified: total > 0 && classified === total };
}
