import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { createHttp, version, type Http } from "./http.js";
import { datasetInfo, itemPrices, itemSearch } from "./prices.js";

async function run(fn: () => Promise<unknown>) {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(await fn(), null, 2) }] };
  } catch (e) {
    return { isError: true, content: [{ type: "text" as const, text: e instanceof Error ? e.message : String(e) }] };
  }
}

export function createServer(http: Http = createHttp()): McpServer {
  const server = new McpServer({ name: "mcp-pncp-precos", version });
  const readOnly = { readOnlyHint: true, openWorldHint: true };

  server.registerTool(
    "item_search",
    {
      title: "Search items",
      description:
        "Search groups of common goods bought by Brazilian public bodies (office, cleaning, IT peripherals) by words in Portuguese, accent- and case-insensitive (e.g. \"caneta azul\", \"papel a4\", \"cafe\"). Every word must match. Returns each group's `id` (input for item_prices), national median price in BRL and number of purchases, most purchases first.",
      inputSchema: {
        query: z.string().min(1).max(200).describe("words in Portuguese"),
        limit: z.number().int().min(1).max(100).optional().describe("max results, default 20"),
      },
      annotations: readOnly,
    },
    ({ query, limit }) => run(() => itemSearch(http, query, limit)),
  );

  server.registerTool(
    "item_prices",
    {
      title: "Reference price",
      description:
        "Reference price for one item group, for price research under Lei 14.133 (art. 23): median and P25-P75 range per unit, period, and the source purchases (date, UF, agency, description, price, PNCP link). Outliers (Tukey fences on log price) are listed apart and left out of the range. Pass `uf` to also get that state's range, `since` to use only purchases from that date on, and `offset` to page through the listed purchases.",
      inputSchema: {
        id: z.string().regex(/^[0-9a-f]{10}$/).describe("10-character id from item_search"),
        uf: z.string().trim().length(2).optional().describe("two-letter state code, e.g. SP"),
        sort: z.enum(["date_desc", "date_asc", "price_asc", "price_desc"]).optional().describe("order of the listed purchases, default date_desc"),
        include_purchases: z.boolean().optional().describe("list the source purchases, default true"),
        max_purchases: z.number().int().min(1).max(500).optional().describe("max purchases listed per section, default 50"),
        since: z.string().optional().describe("YYYY-MM-DD; only purchases on or after this date count, statistics included"),
        offset: z.number().int().min(0).optional().describe("listed purchases to skip in each list, default 0"),
      },
      annotations: readOnly,
    },
    ({ id, ...o }) => run(() => itemPrices(http, id, o)),
  );

  server.registerTool(
    "dataset_info",
    {
      title: "Dataset info",
      description: "When the data was generated, the purchase-date window it covers, and row counts.",
      inputSchema: {},
      annotations: readOnly,
    },
    () => run(() => datasetInfo(http)),
  );

  return server;
}
