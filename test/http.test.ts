import { describe, expect, it, vi } from "vitest";
import { createHttp } from "../src/http.js";

const URL_ = "https://example.test/data/index.json";

describe("createHttp cache", () => {
  it("parallel requests for one URL make one fetch", async () => {
    const fetch = vi.fn(async () => new Response("[]"));
    const http = createHttp({ fetch, sleep: async () => {} });
    const all = await Promise.all(Array.from({ length: 60 }, () => http.get(URL_, { ttlMs: 1000 })));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(all.every((r) => r.text === "[]")).toBe(true);
  });
  it("a failed first fetch does not poison the next request", async () => {
    const fetch = vi.fn(async () => new Response("[]"));
    fetch.mockRejectedValueOnce(new Error("boom"));
    const http = createHttp({ fetch, sleep: async () => {} });
    const get = () => http.get(URL_, { ttlMs: 1000, retries: 0 });
    const [first, second, third] = await Promise.allSettled([get(), get(), get()]);
    expect([first.status, second.status, third.status]).toEqual(["rejected", "fulfilled", "fulfilled"]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
