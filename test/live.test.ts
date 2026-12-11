import { describe, expect, it } from "vitest";
import { createHttp } from "../src/http.js";
import { datasetInfo, itemPrices, itemSearch } from "../src/prices.js";

const http = createHttp();

describe("live site (pncp.vinicius-carv.com.br)", () => {
  let id = "";
  it("item_search", async () => {
    const r = await itemSearch(http, "caneta azul");
    expect(r.total).toBeGreaterThan(0);
    id = r.results[0]!.id;
  });
  it("item_prices", async () => expect(await itemPrices(http, id, { uf: "SP" })).toMatchObject({ found: true, brasil: { enough_data: true } }));
  it("dataset_info", async () => expect(await datasetInfo(http)).toHaveProperty("generated_at"));
});
