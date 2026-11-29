import { createHash } from "node:crypto";

export type RankedProduct = {
  rank: number; key: string; name: string; shop: string; price_range: string; rating: string;
  gmv_text: string; gmv_low: number | null; gmv_high: number | null;
  clicks_text: string; ctr_text: string; source_rank_text: string;
  product_id: string | null; product_url: string | null; category: string | null;
  image_url?: string | null; image_data?: string | null; image_thumbnail?: string; name_zh?: string | null;
};
export type OfficialBoard = {
  thumbnail_sheets?: (string|null)[];
  period_days: number; start_date: string; end_date: string; source_timezone: "UTC";
  metric: "official_hot_products_order_with_gmv_ranges"; products: RankedProduct[];
  expected_count: number; complete: boolean; qr_binding_version: 2;
};
export type SoldObservation = {
  product_id: string; observed_at: string; sold_text: string; count: number | null; approximate: boolean;
  status: "ok" | "missing" | "blocked" | "unavailable" | "error" | "identity_mismatch" | "not_attempted";
  error?: string;
};

export function latestValidObservations(records: SoldObservation[], day: string): Map<string, SoldObservation> {
  const valid = new Map<string, SoldObservation>();
  for (const observation of records) {
    if (observation.status !== "ok" || observation.count === null || !Number.isFinite(observation.count) || observation.count < 0 || !Number.isFinite(Date.parse(observation.observed_at)) || dateKey(new Date(observation.observed_at)) !== day) continue;
    const old = valid.get(observation.product_id);
    if (!old || old.observed_at < observation.observed_at) valid.set(observation.product_id, observation);
  }
  return valid;
}

export function productKey(name: string, shop: string, price: string): string {
  return createHash("sha256").update([name, shop, price].map(s => s.trim().replaceAll(/\s+/g, " ")).join("\0")).digest("hex").slice(0, 24);
}

export function parseQuantity(text: string): { value: number | null; approximate: boolean } {
  const match = text.replaceAll(",", "").trim().match(/^(?:S\$|\$)?\s*(\d+(?:\.\d+)?)\s*(万|亿|[KMB])?(?:\s+sold)?$/i);
  if (!match) return { value: null, approximate: false };
  const unit = match[2]?.toUpperCase();
  const factor = ({ "万": 1e4, "亿": 1e8, K: 1e3, M: 1e6, B: 1e9 } as Record<string, number>)[unit || ""] || 1;
  const value = Number(match[1]) * factor;
  return { value: Number.isFinite(value) ? value : null, approximate: !!unit };
}

export function numericRange(text: string): [number | null, number | null] {
  const parts = text.split(/\s*[~～–]\s*/);
  if (parts.length > 2 || !parts.length) return [null, null];
  const low = parseQuantity(parts[0]!).value;
  const high = parts.length === 1 ? low : parseQuantity(parts[1]!).value;
  return low === null || high === null || low > high ? [null, null] : [low, high];
}

export function parseRankRow(cells: string[], position: number): RankedProduct {
  if (cells.length !== 8) throw new Error("榜单表格字段结构改变，停止解析。");
  const info = cells[1]!;
  const name = info.split(/\n?价格范围[:：]|\n?Price range[:：]/i)[0]!.trim();
  if (!name || !cells[5]?.trim()) throw new Error("榜单商品名或店铺为空。");
  const price = info.match(/(?:价格范围|Price range)[:：]\s*([^\n]+)/i)?.[1]?.trim() || "";
  const rating = info.match(/(?:商品评分|Product rating)[:：]\s*([\d.]+)\s*\/\s*5/i)?.[1] || "";
  const [gmv_low, gmv_high] = numericRange(cells[2]!);
  return { rank: position, key: productKey(name, cells[5]!, price), name, shop: cells[5]!.trim(), price_range: price, rating,
    gmv_text: cells[2]!.trim(), gmv_low, gmv_high, clicks_text: cells[3]!.trim(), ctr_text: cells[4]!.trim(),
    source_rank_text: cells[0]!.trim(), product_id: null, product_url: null, category: null };
}

export function dateKey(date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

export function offsetDate(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function observedDelta(current: SoldObservation, previous?: SoldObservation) {
  if (!previous || previous.product_id !== current.product_id || previous.status !== "ok" || previous.count === null || current.status !== "ok" || current.count === null) {
    return { value: null, status: "no_comparable_baseline", approximate: false };
  }
  if (current.count < previous.count) return { value: null, status: "counter_decreased", approximate: current.approximate || previous.approximate };
  return { value: current.count - previous.count, status: "observed_counter_delta", approximate: current.approximate || previous.approximate };
}

export function rankByObservedDelta<T extends { product_id: string; delta_7d: ReturnType<typeof observedDelta>; delta_30d: ReturnType<typeof observedDelta> }>(products: T[], days: 7 | 30, limit = 200) {
  const field = days === 7 ? "delta_7d" : "delta_30d";
  return products.filter(p => p[field].value !== null && p[field].status === "observed_counter_delta")
    .sort((a,b) => b[field].value! - a[field].value! || a.product_id.localeCompare(b.product_id))
    .slice(0, limit).map((p, index) => ({ ...p, rank: index + 1 }));
}

export function categoryRanking(products: RankedProduct[]) {
  const groups = new Map<string, { category: string; listed_products: number; gmv_low_sum: number; gmv_high_sum: number; gmv_range_count: number; best_source_rank: number }>();
  for (const p of products) {
    if (!p.category) continue;
    const g = groups.get(p.category) || { category: p.category, listed_products: 0, gmv_low_sum: 0, gmv_high_sum: 0, gmv_range_count: 0, best_source_rank: p.rank };
    g.listed_products++;
    g.best_source_rank = Math.min(g.best_source_rank, p.rank);
    if (p.gmv_low !== null && p.gmv_high !== null) { g.gmv_low_sum += p.gmv_low; g.gmv_high_sum += p.gmv_high; g.gmv_range_count++; }
    groups.set(p.category, g);
  }
  return [...groups.values()].sort((a,b) => b.listed_products - a.listed_products || a.best_source_rank - b.best_source_rank || a.category.localeCompare(b.category)).map((g, i) => ({
    rank: i + 1, ...g,
    gmv_low_sum: g.gmv_range_count === g.listed_products ? g.gmv_low_sum : null,
    gmv_high_sum: g.gmv_range_count === g.listed_products ? g.gmv_high_sum : null,
  }));
}
