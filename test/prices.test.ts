import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createHttp } from "../src/http.js";
import { datasetInfo, InvalidInput, itemPrices, itemSearch, priceStats, search } from "../src/prices.js";

const fx = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8");
const FILES: Record<string, string> = {
  "/data/index.json": fx("index-sample.json"),
  "/data/meta.json": fx("meta.json"),
  "/data/groups/00dcd8a9e6.json": fx("group-00dcd8a9e6.json"),
};
const setup = () => {
  const fetch = vi.fn(async (url: string) => {
    const body = FILES[new URL(url).pathname];
    return new Response(body ?? "not found", { status: body ? 200 : 404 });
  });
  return { fetch, http: createHttp({ fetch, sleep: async () => {} }) };
};

describe("priceStats (same cases as the site's stats.js and stats.py)", () => {
  const cases = JSON.parse(fx("stats_cases.json")) as { prices: number[]; expected: null | Record<string, unknown> }[];
  it.each(cases.map((c, i) => [i, c] as const))("case %i", (_, { prices, expected }) => {
    const s = priceStats(prices);
    if (expected === null) return expect(s).toBeNull();
    for (const k of ["median", "p25", "p75"] as const) expect(s![k]).toBeCloseTo(expected[k] as number, 9);
    expect(s!.n).toBe(expected.n);
    expect(s!.outliers).toEqual(expected.outliers);
  });
  it("rejects non-positive prices", () => {
    expect(() => priceStats([1, 0, 3])).toThrow(RangeError);
    expect(() => priceStats([1, NaN, 3])).toThrow(RangeError);
  });
});

describe("search (same rules as the site's search.js)", () => {
  const idx = [
    { id: "a", name: "cafe torrado moido", display_name: "Café torrado", synonyms: [], n: 5 },
    { id: "b", name: "caneta esferografica azul", display_name: "caneta esferográfica azul", synonyms: ["esferografica"], n: 9 },
    { id: "c", name: "caneta marca texto", display_name: "Caneta marca-texto", synonyms: [], n: 20 },
  ];
  it("accent- and case-insensitive, AND of words, ranked by n", () => {
    expect(search("cafe", idx)[0]!.id).toBe("a");
    expect(search("CANETA", idx).map((e) => e.id)).toEqual(["c", "b"]);
    expect(search("caneta azul", idx).map((e) => e.id)).toEqual(["b"]);
    expect(search("xyz", idx)).toEqual([]);
  });
});

describe("itemSearch", () => {
  it("maps results with links and honors limit", async () => {
    const r = await itemSearch(setup().http, "caneta azul", 1);
    expect(r.total).toBe(3); // same count as the site's search.js on this fixture
    expect(r.results).toHaveLength(1);
    expect(r.results[0]).toMatchObject({ id: "1ba499b650", median_brl: 0.75, url: expect.stringContaining("item.html?id=1ba499b650") });
  });
  it("caches the index", async () => {
    const { http, fetch } = setup();
    await itemSearch(http, "caneta");
    await itemSearch(http, "cafe");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("rejects a blank query without a request", async () => {
    const { http, fetch } = setup();
    await expect(itemSearch(http, "  ")).rejects.toThrow(InvalidInput);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("itemPrices", () => {
  // Expected values computed with the site's stats.js on the same fixture.
  it("national range, outlier listed apart", async () => {
    const r = await itemPrices(setup().http, "00dcd8a9e6");
    if (!r.found) throw new Error("not found");
    expect(r.brasil).toMatchObject({ enough_data: true, median: 15.15, purchases_used: 24, purchases_outside_range: 1 });
    expect(r.brasil.enough_data && r.brasil.p25).toBeCloseTo(9.6225, 9);
    expect(r.purchases_by_uf.SP).toBe(6);
    expect(r.uf).toBeUndefined();
  });
  it("UF range and price sort", async () => {
    const r = await itemPrices(setup().http, "00dcd8a9e6", { uf: "sp", sort: "price_asc", max_purchases: 3 });
    if (!r.found || !r.uf?.enough_data) throw new Error("expected SP range");
    expect(r.uf).toMatchObject({ uf: "SP", median: 13.15, purchases_used: 6, purchases_truncated: true });
    const prices = r.uf.purchases!.map((p) => p.price);
    expect(prices).toHaveLength(3);
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
    expect(r.uf.purchases!.every((p) => p.uf === "SP")).toBe(true);
  });
  it("default sort is newest first; include_purchases=false drops lists", async () => {
    const { http } = setup();
    const r = await itemPrices(http, "00dcd8a9e6");
    if (!r.found || !r.brasil.enough_data) throw new Error();
    const d = r.brasil.purchases!.map((p) => p.date);
    expect(d).toEqual([...d].sort().reverse());
    const lean = await itemPrices(http, "00dcd8a9e6", { include_purchases: false });
    expect(lean.found && "purchases" in lean.brasil).toBe(false);
  });
  it("a UF with too few purchases says so", async () => {
    const r = await itemPrices(setup().http, "00dcd8a9e6", { uf: "AC" });
    expect(r.found && r.uf).toMatchObject({ uf: "AC", enough_data: false, purchases_found: 0 });
  });
  it("unknown id returns found:false", async () => {
    expect(await itemPrices(setup().http, "ffffffffff")).toEqual({ found: false, id: "ffffffffff" });
  });
  it("since filters before the statistics", async () => {
    const r = await itemPrices(setup().http, "00dcd8a9e6", { since: "2026-09-01" });
    if (!r.found) throw new Error();
    expect(r).toMatchObject({ since: "2026-09-01", excluded_unreadable_unit: 0 });
    expect(r.brasil).toMatchObject({ enough_data: true, median: 26.9, purchases_used: 4, purchases_outside_range: 1 });
    expect(r.purchases_by_uf.SP).toBe(1);
  });
  it("since that leaves too few purchases says so", async () => {
    const r = await itemPrices(setup().http, "00dcd8a9e6", { since: "2026-10-01" });
    expect(r.found && r.brasil).toMatchObject({ enough_data: false, purchases_found: 2 });
  });
  it("says whether a too-short list was cut", async () => {
    const { http } = setup();
    const few = async (o: { max_purchases?: number; offset?: number }) => {
      const r = await itemPrices(http, "00dcd8a9e6", { since: "2026-10-01", ...o });
      return r.found ? r.brasil : undefined;
    };
    expect(await few({ max_purchases: 1 })).toMatchObject({ enough_data: false, purchases_truncated: true });
    expect(await few({ max_purchases: 1, offset: 1 })).toMatchObject({ purchases_truncated: false });
    expect(await few({})).toMatchObject({ purchases_truncated: false });
  });
  it("pages cover every purchase once", async () => {
    const { http } = setup();
    const page = async (offset: number) => {
      const r = await itemPrices(http, "00dcd8a9e6", { offset, max_purchases: 10 });
      if (!r.found || !r.brasil.enough_data) throw new Error();
      return r.brasil;
    };
    const pages = [await page(0), await page(10), await page(20)];
    expect(pages.map((p) => p.purchases!.length)).toEqual([10, 10, 4]);
    expect(pages.map((p) => p.purchases_truncated)).toEqual([true, true, false]);
    const all = await itemPrices(http, "00dcd8a9e6");
    expect(pages.flatMap((p) => p.purchases!)).toEqual(all.found && all.brasil.enough_data && all.brasil.purchases);
  });
  it("since includes purchases made on that day", async () => {
    const r = await itemPrices(setup().http, "00dcd8a9e6", { since: "2026-10-06" });
    expect(r.found && r.brasil).toMatchObject({ enough_data: false, purchases_found: 2 });
  });
  it("offset also pages the outliers", async () => {
    const { http } = setup();
    const first = await itemPrices(http, "00dcd8a9e6", { max_purchases: 1 });
    expect(first.found && first.brasil).toMatchObject({ outside_range: [expect.anything()], outside_range_truncated: false });
    const next = await itemPrices(http, "00dcd8a9e6", { max_purchases: 1, offset: 1 });
    expect(next.found && next.brasil).toMatchObject({ outside_range: [], outside_range_truncated: false });
  });
  it("omits original-price fields when the data has none", async () => {
    const r = await itemPrices(setup().http, "00dcd8a9e6");
    expect(r.found && r.brasil.enough_data && "orig_price" in r.brasil.purchases![0]!).toBe(false);
  });
  it("passes original-price fields through", async () => {
    const g = JSON.parse(fx("group-00dcd8a9e6.json"));
    for (const x of g.rows) Object.assign(x, { orig_price: 50, orig_unit: "CX 50", qty: 3, item_no: 7 });
    const http = createHttp({ fetch: async () => new Response(JSON.stringify({ ...g, excluded_unparsed: 5 })), sleep: async () => {} });
    const r = await itemPrices(http, "00dcd8a9e6");
    if (!r.found || !r.brasil.enough_data) throw new Error();
    expect(r.excluded_unreadable_unit).toBe(5);
    expect(r.brasil.purchases![0]).toMatchObject({ orig_price: 50, orig_unit: "CX 50", qty: 3, item_no: 7 });
  });
  it.each([
    ["../x", {}],
    ["00dcd8a9e6", { uf: "XX" }],
    ["00dcd8a9e6", { since: "2026-02-30" }],
    ["00dcd8a9e6", { since: "01/09/2026" }],
  ])("rejects %s %o without a request", async (id, o) => {
    const { http, fetch } = setup();
    await expect(itemPrices(http, id, o)).rejects.toThrow(InvalidInput);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("datasetInfo", () => {
  it("returns meta plus links", async () => {
    expect(await datasetInfo(setup().http)).toMatchObject({ window: { since: "2025-12-06" }, methodology: expect.stringContaining("como-calculamos") });
  });
  it("non-2xx throws with context", async () => {
    const http = createHttp({ fetch: async () => new Response("", { status: 503 }), sleep: async () => {} });
    await expect(datasetInfo(http)).rejects.toThrow("meta: HTTP 503");
  });
});
