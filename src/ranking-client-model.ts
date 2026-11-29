export type ProductSortKey = 'rank' | 'price' | 'gmv' | 'ctr' | 'rating';
export type SortDirection = 'asc' | 'desc';

export type SortableProduct = {
  rank: number;
  name: string;
  name_zh?: string | null;
  shop: string;
  category?: string | null;
  price_range?: string;
  gmv_text?: string;
  gmv_low?: number | null;
  ctr_text?: string;
  rating?: string;
};

export type ProductFilterOptions = {
  query?: string;
  category?: string;
  minRating?: number;
  minCtr?: number;
  sortBy?: ProductSortKey;
  sortDir?: SortDirection;
};

/** Parse the lower bound of metric strings across SG/MY/VN/TH/PH formats (self-contained for browser embedding). */
export function parseMetricLowerBound(text: unknown): number | null {
  if (typeof text === 'number') return Number.isFinite(text) ? text : null;
  const raw = String(text ?? '').trim();
  if (!raw || raw === '未知' || raw === '—') return null;
  const head = raw.split(/\s*[~～–-]\s*/).find(Boolean)?.trim() ?? '';
  const match = head.match(/(\d[\d.,]*)\s*(亿|万|[KMB](?![a-z]))?/i);
  if (!match) return null;
  let digits = match[1]!;
  const multiDot = (digits.match(/\./g) || []).length > 1;
  if (!digits.includes(',') && (multiDot || (raw.includes('₫') && /^\d{1,3}(?:\.\d{3})+$/.test(digits)))) {
    digits = digits.replaceAll('.', '');
  } else {
    digits = digits.replaceAll(',', '');
  }
  const base = Number(digits);
  if (!Number.isFinite(base)) return null;
  const unit = match[2]?.toUpperCase() || '';
  const factor = unit === '亿' ? 1e8 : unit === '万' ? 1e4 : unit === 'B' ? 1e9 : unit === 'M' ? 1e6 : unit === 'K' ? 1e3 : 1;
  const value = base * factor;
  return Number.isFinite(value) ? value : null;
}

/** Filter and sort official ranking products deterministically with missing metrics placed last. */
export function filterAndSortProducts<T extends SortableProduct>(products: T[], options: ProductFilterOptions = {}): T[] {
  const metricNum = (text: unknown): number | null => {
    if (typeof text === 'number') return Number.isFinite(text) ? text : null;
    const raw = String(text ?? '').trim();
    if (!raw || raw === '未知' || raw === '—') return null;
    const head = raw.split(/\s*[~～–-]\s*/).find(Boolean)?.trim() ?? '';
    const match = head.match(/(\d[\d.,]*)\s*(亿|万|[KMB](?![a-z]))?/i);
    if (!match) return null;
    let digits = match[1]!;
    const multiDot = (digits.match(/\./g) || []).length > 1;
    if (!digits.includes(',') && (multiDot || (raw.includes('₫') && /^\d{1,3}(?:\.\d{3})+$/.test(digits)))) {
      digits = digits.replaceAll('.', '');
    } else {
      digits = digits.replaceAll(',', '');
    }
    const base = Number(digits);
    if (!Number.isFinite(base)) return null;
    const unit = match[2]?.toUpperCase() || '';
    const factor = unit === '亿' ? 1e8 : unit === '万' ? 1e4 : unit === 'B' ? 1e9 : unit === 'M' ? 1e6 : unit === 'K' ? 1e3 : 1;
    const value = base * factor;
    return Number.isFinite(value) ? value : null;
  };
  const ratingValue = (p: SortableProduct): number | null => {
    const v = metricNum(p.rating);
    return v !== null && v > 0 ? v : null;
  };
  const metricValue = (p: SortableProduct, key: ProductSortKey): number | null => {
    if (key === 'rank') return Number.isFinite(p.rank) ? p.rank : null;
    if (key === 'price') return metricNum(p.price_range);
    if (key === 'gmv') return typeof p.gmv_low === 'number' && Number.isFinite(p.gmv_low) ? p.gmv_low : metricNum(p.gmv_text);
    if (key === 'ctr') return metricNum(p.ctr_text);
    if (key === 'rating') return ratingValue(p);
    return Number.isFinite(p.rank) ? p.rank : null;
  };
  const query = String(options.query || '').trim().toLocaleLowerCase();
  const category = String(options.category || '');
  const minRating = Number(options.minRating || 0);
  const minCtr = Number(options.minCtr || 0);
  const sortBy: ProductSortKey = (['rank', 'price', 'gmv', 'ctr', 'rating'] as const).includes(options.sortBy as ProductSortKey) ? (options.sortBy as ProductSortKey) : 'rank';
  const sortDir: SortDirection = options.sortDir === 'desc' ? 'desc' : 'asc';

  const filtered = (products || []).filter(p => {
    if (category && (p.category || '未归类') !== category) return false;
    if (query && ![p.name, p.name_zh, p.shop, p.category].join(' ').toLocaleLowerCase().includes(query)) return false;
    if (minRating > 0) {
      const r = ratingValue(p);
      if (r === null || r < minRating) return false;
    }
    if (minCtr > 0) {
      const c = metricNum(p.ctr_text);
      if (c === null || c < minCtr) return false;
    }
    return true;
  });

  if (sortBy === 'rank' && sortDir === 'asc') {
    return [...filtered].sort((a, b) => (a.rank || 0) - (b.rank || 0));
  }
  return [...filtered].sort((a, b) => {
    const av = metricValue(a, sortBy), bv = metricValue(b, sortBy);
    if (av === null && bv === null) return (a.rank || 0) - (b.rank || 0);
    if (av === null) return 1;
    if (bv === null) return -1;
    if (av !== bv) return sortDir === 'desc' ? bv - av : av - bv;
    return (a.rank || 0) - (b.rank || 0);
  });
}
