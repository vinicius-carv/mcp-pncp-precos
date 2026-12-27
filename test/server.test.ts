import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createHttp } from "../src/http.js";
import { createServer } from "../src/server.js";

const NAMES = ["dataset_info", "item_prices", "item_search"];
const index = readFileSync(new URL("./fixtures/index-sample.json", import.meta.url), "utf8");
const text = (r: unknown) => (r as { content: { text: string }[] }).content[0]!.text;

describe("server (in-process)", async () => {
  const http = createHttp({ fetch: async () => new Response(index), sleep: async () => {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(http).connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);

  it("lists the three tools", async () => {
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(NAMES);
  });

  it("returns search JSON", async () => {
    const r = await client.callTool({ name: "item_search", arguments: { query: "café" } });
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(text(r)).total).toBe(2);
  });

  it("reports an invalid UF as isError", async () => {
    const r = await client.callTool({ name: "item_prices", arguments: { id: "00dcd8a9e6", uf: "XX" } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/invalid UF/);
  });

  it.each([-1, 1.5])("rejects offset %s", async (offset) => {
    const r = await client.callTool({ name: "item_prices", arguments: { id: "00dcd8a9e6", offset } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/offset/);
  });
});

describe("server (stdio process)", () => {
  it("lists the three tools from dist/index.js", async () => {
    const client = new Client({ name: "test", version: "0" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"] }));
    try {
      expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(NAMES);
    } finally {
      await client.close();
    }
  });
});
