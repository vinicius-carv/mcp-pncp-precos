import { createRequire } from "node:module";

export const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

export const USER_AGENT = `mcp-pncp-precos/${version} (+https://github.com/vinicius-carv/mcp-pncp-precos)`;

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
export interface HttpDeps {
  fetch?: FetchLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}
export interface GetOptions {
  timeoutMs?: number;
  ttlMs?: number;
  notFoundTtlMs?: number;
  minIntervalMs?: number;
  retries?: number;
  /** Runs on a response about to be cached; a throw propagates, skips caching and is not retried. */
  validate?: (r: HttpResult) => void;
}
export interface HttpResult {
  status: number;
  text: string;
}

export class HttpError extends Error {
  constructor(
    message: string,
    readonly kind: "timeout" | "network" | "http",
    readonly status?: number,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

const MAX_CACHE = 500;
const MAX_RETRY_AFTER_MS = 5000;

export function createHttp(deps: HttpDeps = {}) {
  const doFetch: FetchLike = deps.fetch ?? ((url, init) => fetch(url, init));
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const cache = new Map<string, { expires: number; result: HttpResult }>();
  const lastStart = new Map<string, number>();
  const queues = new Map<string, Promise<unknown>>();

  function remember(url: string, ttl: number, result: HttpResult) {
    if (ttl <= 0) return;
    cache.delete(url);
    cache.set(url, { expires: now() + ttl, result });
    if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value!);
  }

  const cached = (url: string) => {
    const hit = cache.get(url);
    return hit && hit.expires > now() ? hit.result : undefined;
  };

  async function attemptLoop(url: string, o: Required<Omit<GetOptions, "validate">>): Promise<HttpResult> {
    const host = new URL(url).host;
    for (let attempt = 0; ; attempt++) {
      const wait = o.minIntervalMs - (now() - (lastStart.get(host) ?? -Infinity));
      if (wait > 0) await sleep(wait);
      lastStart.set(host, now());

      let failure: HttpError;
      let retryAfterMs: number | undefined;
      try {
        const r = await doFetch(url, {
          headers: { "User-Agent": USER_AGENT },
          signal: AbortSignal.timeout(o.timeoutMs),
        });
        if (r.status !== 429 && r.status < 500) return { status: r.status, text: await r.text() };
        const ra = Number(r.headers.get("Retry-After"));
        if (ra > 0) retryAfterMs = Math.min(ra * 1000, MAX_RETRY_AFTER_MS);
        failure = new HttpError(`HTTP ${r.status}`, "http", r.status);
      } catch (e) {
        const err = e as { name?: string; message?: string; cause?: { code?: string } };
        failure =
          err.name === "TimeoutError" || err.name === "AbortError"
            ? new HttpError(`timeout after ${o.timeoutMs}ms`, "timeout")
            : new HttpError(`network error: ${err.cause?.code ?? err.message}`, "network");
      }
      if (attempt >= o.retries) throw failure;
      await sleep(retryAfterMs ?? 500 * 2 ** attempt);
    }
  }

  return {
    async get(url: string, opts: GetOptions = {}): Promise<HttpResult> {
      const { validate, ...rest } = opts;
      const o = {
        timeoutMs: 10_000,
        ttlMs: 0,
        notFoundTtlMs: 3_600_000,
        minIntervalMs: 250,
        retries: 2,
        ...rest,
      };
      const hit = cached(url);
      if (hit) return hit;

      // Serialize per host; the chain never rejects so one failure doesn't block the next.
      const host = new URL(url).host;
      const run = (queues.get(host) ?? Promise.resolve()).then(async () => {
        // Checked again: a request ahead in the queue may have fetched this URL.
        const hit = cached(url);
        if (hit) return hit;
        const result = await attemptLoop(url, o);
        if (result.status === 404 || (result.status >= 200 && result.status < 300)) validate?.(result);
        if (result.status === 404) remember(url, o.notFoundTtlMs, result);
        else if (result.status >= 200 && result.status < 300) remember(url, o.ttlMs, result);
        return result;
      });
      queues.set(host, run.catch(() => {}));
      return run;
    },
  };
}

export type Http = ReturnType<typeof createHttp>;
