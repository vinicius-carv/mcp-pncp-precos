import type { Http } from "./http.js";

/** Site that publishes the data. Override with PNCP_PRECOS_BASE_URL to point at a local copy. */
export const SITE = "https://pncp.vinicius-carv.com.br";
export const baseUrl = () => (process.env.PNCP_PRECOS_BASE_URL ?? SITE).replace(/\/+$/, "");

export const UFS: readonly string[] = [
  "AC", "AL", "AM", "AP", "BA", "CE", "DF", "ES", "GO", "MA", "MG", "MS", "MT", "PA",
  "PB", "PE", "PI", "PR", "RJ", "RN", "RO", "RR", "RS", "SC", "SE", "SP", "TO",
];
const UNITS: Record<string, string> = { un: "unidade", kg: "kg", l: "litro" };
// The data is rebuilt about once a week; an hour keeps a long session fresh enough.
const TTL = 3_600_000;

export class InvalidInput extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidInput";
  }
}

interface IndexEntry {
  id: string;
  name: string;
  display_name: string;
  synonyms?: string[];
  category: string;
  median: number | null;
  n: number;
  uncertain: boolean;
}
export interface Purchase {
  price: number;
  uf: string | null;
  agency: string | null;
  date: string;
  description: string | null;
  pncp_url: string;
  // Original purchase as published; absent in older data.
  orig_price?: number;
  orig_unit?: string;
  qty?: number;
  item_no?: number;
}
interface Group {
  id: string;
  display_name: string;
  category: string;
  base_unit: string;
  unit_label: string | null;
  uncertain: boolean;
  rows: Purchase[];
  excluded_unparsed?: number;
}

async function getJson<T>(http: Http, path: string, what: string): Promise<T | null> {
  const r = await http
    .get(`${baseUrl()}/${path}`, {
      ttlMs: TTL,
      validate: (x) => {
        if (x.status === 200) JSON.parse(x.text);
      },
    })
    .catch((e: Error) => {
      throw new Error(`${what}: ${e.message}`);
    });
  if (r.status === 404) return null;
  if (r.status !== 200) throw new Error(`${what}: HTTP ${r.status}`);
  return JSON.parse(r.text) as T;
}

// --- Mirrors of the site's search.js and stats.js; keep them in step. ---

export const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function search<T extends Pick<IndexEntry, "name" | "display_name" | "synonyms" | "n">>(query: string, index: T[]): T[] {
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return index
    .filter((e) => {
      const hay = norm([e.display_name, e.name, ...(e.synonyms ?? [])].join(" "));
      return words.every((w) => hay.includes(w));
    })
    .sort((a, b) => b.n - a.n);
}

const quantile = (s: number[], q: number) => {
  const h = (s.length - 1) * q;
  const lo = Math.floor(h);
  const hi = Math.min(lo + 1, s.length - 1);
  return s[lo]! + (h - lo) * (s[hi]! - s[lo]!);
};
const asc = (a: number[]) => [...a].sort((x, y) => x - y);

/** Tukey fences (1.5 x IQR) on log prices, linear (type 7) quantiles. Null below 3 kept prices. */
export function priceStats(prices: number[]) {
  if (prices.some((p) => !(p > 0))) throw new RangeError("prices must be positive");
  if (prices.length < 3) return null;
  const lg = prices.map(Math.log);
  const s = asc(lg);
  const q1 = quantile(s, 0.25), q3 = quantile(s, 0.75);
  const fence = 1.5 * (q3 - q1);
  const kept: number[] = [], outliers: number[] = [];
  lg.forEach((v, i) => (v >= q1 - fence && v <= q3 + fence ? kept.push(prices[i]!) : outliers.push(i)));
  if (kept.length < 3) return null;
  const k = asc(kept);
  return { median: quantile(k, 0.5), p25: quantile(k, 0.25), p75: quantile(k, 0.75), n: k.length, outliers };
}

// --- Tools ---

export async function itemSearch(http: Http, query: string, limit = 20) {
  const q = query.trim();
  if (!q) throw new InvalidInput("query is empty");
  const index = await getJson<IndexEntry[]>(http, "data/index.json", "index");
  if (!index) throw new Error("index: not found");
  const hits = search(q, index);
  return {
    query: q,
    total: hits.length,
    results: hits.slice(0, Math.min(Math.max(1, limit), 100)).map((e) => ({
      id: e.id,
      name: e.display_name,
      category: e.category,
      median_brl: e.median,
      purchases: e.n,
      uncertain_grouping: e.uncertain,
      url: `${SITE}/item.html?id=${e.id}`,
    })),
  };
}

export interface PricesOptions {
  uf?: string;
  sort?: "date_desc" | "date_asc" | "price_asc" | "price_desc";
  include_purchases?: boolean;
  max_purchases?: number;
  since?: string;
  offset?: number;
}
const SORTS = {
  date_desc: (a: Purchase, b: Purchase) => b.date.localeCompare(a.date),
  date_asc: (a: Purchase, b: Purchase) => a.date.localeCompare(b.date),
  price_asc: (a: Purchase, b: Purchase) => a.price - b.price,
  price_desc: (a: Purchase, b: Purchase) => b.price - a.price,
};

type Cmp = (a: Purchase, b: Purchase) => number;

// Stats use the file order (outlier indexes refer to it); only the listed purchases are sorted.
function summary(rows: Purchase[], cmp: Cmp, withPurchases: boolean, max: number, offset: number) {
  const list = (r: Purchase[]) => [...r].sort(cmp).slice(offset, offset + max);
  const s = priceStats(rows.map((r) => r.price));
  if (!s) {
    return {
      enough_data: false as const,
      purchases_found: rows.length,
      note: "needs at least 3 purchases after removing outliers",
      ...(withPurchases && { purchases: list(rows), purchases_truncated: rows.length > offset + max }),
    };
  }
  const out = new Set(s.outliers);
  const used = rows.filter((_, i) => !out.has(i));
  const outliers = rows.filter((_, i) => out.has(i));
  const dates = used.map((r) => r.date).sort();
  return {
    enough_data: true as const,
    median: s.median,
    p25: s.p25,
    p75: s.p75,
    purchases_used: s.n,
    purchases_outside_range: outliers.length,
    date_from: dates[0],
    date_to: dates.at(-1),
    ...(withPurchases && {
      purchases: list(used),
      purchases_truncated: used.length > offset + max,
      outside_range: list(outliers),
      outside_range_truncated: outliers.length > offset + max,
    }),
  };
}

export async function itemPrices(http: Http, id: string, o: PricesOptions = {}) {
  if (!/^[0-9a-f]{10}$/.test(id)) throw new InvalidInput(`invalid id: ${id} (use the 10-character id from item_search)`);
  const uf = o.uf?.trim().toUpperCase();
  if (uf && !UFS.includes(uf)) throw new InvalidInput(`invalid UF: ${o.uf}`);
  const { since } = o;
  // Date rolls 2026-02-30 over to March, so require an exact round-trip.
  if (since !== undefined) {
    const d = new Date(since);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== since)
      throw new InvalidInput(`invalid since: ${since} (use YYYY-MM-DD)`);
  }
  const g = await getJson<Group>(http, `data/groups/${id}.json`, "item");
  if (!g) return { found: false, id };
  const withP = o.include_purchases ?? true;
  const max = Math.min(Math.max(1, o.max_purchases ?? 50), 500);
  const sum = (rows: Purchase[]) => summary(rows, SORTS[o.sort ?? "date_desc"], withP, max, o.offset ?? 0);
  const rows = since === undefined ? g.rows : g.rows.filter((r) => r.date >= since);
  const counts: Record<string, number> = {};
  for (const r of rows) if (r.uf) counts[r.uf] = (counts[r.uf] ?? 0) + 1;
  return {
    found: true,
    id: g.id,
    name: g.display_name,
    category: g.category,
    unit: g.unit_label ?? UNITS[g.base_unit] ?? "unidade",
    currency: "BRL",
    uncertain_grouping: g.uncertain,
    url: `${SITE}/item.html?id=${g.id}${uf ? `&uf=${uf}` : ""}`,
    ...(since !== undefined && { since }),
    excluded_unreadable_unit: g.excluded_unparsed ?? 0,
    purchases_by_uf: counts,
    brasil: sum(rows),
    ...(uf && { uf: { uf, ...sum(rows.filter((r) => r.uf === uf)) } }),
  };
}

export async function datasetInfo(http: Http) {
  const m = await getJson<Record<string, unknown>>(http, "data/meta.json", "meta");
  if (!m) throw new Error("meta: not found");
  return { ...m, site: SITE, methodology: `${SITE}/como-calculamos.html` };
}
