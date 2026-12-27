# mcp-pncp-precos

[![CI](https://github.com/vinicius-carv/mcp-pncp-precos/actions/workflows/ci.yml/badge.svg)](https://github.com/vinicius-carv/mcp-pncp-precos/actions/workflows/ci.yml)

*Servidor MCP de preços de referência para compras públicas: mediana, faixa P25–P75 e as compras de origem no PNCP, para a pesquisa de preços da Lei 14.133 (art. 23).*

An [MCP](https://modelcontextprotocol.io) server that gives AI assistants reference prices for common goods bought by Brazilian public bodies, with no API keys. It serves the same data as [pncp.vinicius-carv.com.br](https://pncp.vinicius-carv.com.br): homologated item prices from public purchases (PNCP / Compras.gov.br, Lei 14.133), equivalent items grouped together, and a median and interquartile range with a link to every source purchase.

Brazilian buyers must justify estimated prices with market research (Lei 14.133/2021, art. 23) and mostly do it by hand. With this server an assistant can answer "what is the reference price of a blue ballpoint pen in SP?" and cite each purchase it used.

## Tools

| Tool | What it does |
|------|--------------|
| `item_search` | Search item groups by words in Portuguese (accent- and case-insensitive; every word must match). Most purchases first. |
| `item_prices` | Median, P25–P75 and period for one group, nationally and optionally for one `uf`; the purchases used and the outliers left out, each with its PNCP link. `sort`: `date_desc` (default), `date_asc`, `price_asc`, `price_desc`. `since` (`YYYY-MM-DD`, inclusive) keeps only purchases from that date on, before the statistics. `max_purchases` (default 50, up to 500) and `offset` page through the lists. |
| `dataset_info` | When the data was generated and the purchase-date window it covers. |

Prices are in BRL per base unit (unit, kg or litre, given in `unit`). An unknown id returns `{"found": false, "id": "..."}`, not an error. A state with too few purchases returns `enough_data: false` with the purchases found. When the data has them, purchases also carry `orig_price`, `orig_unit`, `qty` and `item_no` (the purchase as published), and `excluded_unreadable_unit` counts the purchases left out of the whole group because their unit could not be read (`since` and `uf` do not change it; 0 if the data does not say).

### Examples

Real output, trimmed. Call: `item_search {"query": "caneta azul", "limit": 2}`

```json
{
  "query": "caneta azul", "total": 27,
  "results": [
    { "id": "1ba499b650", "name": "Caneta esferográfica · azul · média", "category": "escritorio",
      "median_brl": 0.75, "purchases": 813, "uncertain_grouping": false,
      "url": "https://pncp.vinicius-carv.com.br/item.html?id=1ba499b650" },
    { "id": "015eb2b04d", "name": "Caneta esferográfica · azul · fina", "median_brl": 0.65, "purchases": 367, "...": "..." }
  ]
}
```

`item_prices {"id": "1ba499b650", "uf": "SP", "sort": "price_asc", "max_purchases": 1}`

```json
{
  "found": true, "id": "1ba499b650", "name": "Caneta esferográfica · azul · média",
  "unit": "unidade", "currency": "BRL", "uncertain_grouping": false,
  "url": "https://pncp.vinicius-carv.com.br/item.html?id=1ba499b650&uf=SP",
  "purchases_by_uf": { "SP": 177, "RJ": 99 },
  "brasil": {
    "enough_data": true, "median": 0.75, "p25": 0.53, "p75": 1.54,
    "purchases_used": 813, "purchases_outside_range": 41,
    "date_from": "2025-12-08", "date_to": "2026-11-19",
    "purchases": [{ "price": 0.318, "uf": "AC", "agency": "SECRETARIA DE ESTADO DE INDUSTRIA, CIENCIA E TECNOLOGIA",
      "date": "2026-02-23", "description": "CANETA ESFEROGRÁFICA, MATERIAL: PLÁSTICO ...",
      "pncp_url": "https://pncp.gov.br/app/editais/16958425000148/2025/755" }],
    "purchases_truncated": true,
    "outside_range": [{ "price": 13.25, "uf": "DF", "agency": "TRIBUNAL SUPERIOR DO TRABALHO", "...": "..." }]
  },
  "uf": { "uf": "SP", "enough_data": true, "median": 0.6168, "p25": 0.5, "p75": 0.8285, "purchases_used": 159, "...": "..." }
}
```

## Install

Requires Node.js 22 or newer.

Claude Code:

```sh
claude mcp add pncp-precos -- npx -y @vinicius-carv/mcp-pncp-precos
```

Claude Desktop (`claude_desktop_config.json`), Cursor (`~/.cursor/mcp.json`) and other clients:

```json
{
  "mcpServers": {
    "pncp-precos": {
      "command": "npx",
      "args": ["-y", "@vinicius-carv/mcp-pncp-precos"]
    }
  }
}
```

From source:

```sh
git clone https://github.com/vinicius-carv/mcp-pncp-precos && cd mcp-pncp-precos
npm ci && npm run build
node dist/index.js   # stdio server; point your MCP client at this command
```

## How it works

There is no database or API behind the site: a batch pipeline ([pncp-price-check](https://github.com/vinicius-carv/pncp-price-check)) builds static JSON periodically. This server reads the same files (`data/index.json`, `data/groups/<id>.json`, `data/meta.json`) and applies the same search and statistics as the site, so its numbers match what the site shows. With `since`, only the tool's numbers are filtered: the linked page always shows the full period.

- **Statistics:** Tukey fences (1.5 × IQR) on log prices flag outliers; median and P25–P75 come from the remaining prices (linear quantiles). At least 3 purchases are needed. The method is explained in [Como calculamos](https://pncp.vinicius-carv.com.br/como-calculamos.html).
- **HTTP:** 10 s timeout, up to 2 retries with backoff on network errors, 429 and 5xx, and requests serialized per host.
- **In-memory cache:** 1 h (the data is refreshed periodically). Errors are never cached.
- Inputs are validated before any network call (10-character hex id, the 27 UF codes, enums).

Set `PNCP_PRECOS_BASE_URL` to read from another copy of the site (for example `python -m http.server 8000 -d site` in pncp-price-check).

## Limitations

- Common goods only (office supplies, cleaning products, IT peripherals); no services, no specialised items.
- Data is refreshed periodically (`dataset_info` gives the date it was generated and the period it covers; `item_prices` gives `date_from` and `date_to` when there is enough data), and recent results keep arriving for weeks after inclusion.
- Groups can be wrong or mix different items (`uncertain_grouping` flags the doubtful ones). Always check the listed purchases before using a price.
- This is not legal advice and does not replace the buyer's own price research.

## Development

```sh
npm ci
npm test            # build + offline tests (recorded fixtures, no network)
npm run test:live   # one real call per tool against the production site
```

CI runs the offline suite on Node 22 and 24, Linux and Windows.

## Data sources and terms

Purchase data comes from public sources: [PNCP](https://pncp.gov.br) and [Compras.gov.br open data](https://dadosabertos.compras.gov.br). Not affiliated with them or with the Brazilian government.

## License

[MIT](LICENSE)
