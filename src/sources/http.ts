import type { HttpConfig } from "../config.js";
import { type Logger, silentLogger, sleep } from "../util.js";
import { ALLOW_ALL, parseRobots, type Robots } from "./robots.js";

export interface FetchResult {
  /** Final URL after redirects. */
  url: string;
  status: number;
  notModified: boolean;
  body: string;
  contentType: string;
  etag?: string;
  lastModified?: string;
}

export interface ConditionalHeaders {
  etag?: string;
  lastModified?: string;
}

export class FetchError extends Error {
  override name = "FetchError";
  constructor(
    message: string,
    readonly url: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/**
 * Polite HTTP client: one request at a time per host with a minimum delay,
 * robots.txt enforcement, timeouts, a response-size cap and retries with backoff.
 */
export class HttpClient {
  private readonly lastRequestAt = new Map<string, number>();
  private readonly robots = new Map<string, Promise<Robots>>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly cfg: HttpConfig,
    private readonly log: Logger = silentLogger,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
  ) {}

  /** Robots rules for the URL's origin (cached). */
  async robotsFor(url: string): Promise<Robots> {
    if (!this.cfg.respectRobots) return ALLOW_ALL;
    const origin = new URL(url).origin;
    let p = this.robots.get(origin);
    if (!p) {
      p = this.loadRobots(origin);
      this.robots.set(origin, p);
    }
    return p;
  }

  private async loadRobots(origin: string): Promise<Robots> {
    const robotsUrl = `${origin}/robots.txt`;
    try {
      const res = await this.request(robotsUrl, {}, false);
      if (res.status >= 200 && res.status < 300) return parseRobots(res.body, this.cfg.userAgent);
      if (res.status >= 400 && res.status < 500) return ALLOW_ALL; // RFC 9309: unavailable => allowed
      this.log.warn(`robots.txt at ${robotsUrl} returned ${res.status}; treating site as disallowed`);
    } catch (err) {
      this.log.warn(`robots.txt at ${robotsUrl} unreachable (${(err as Error).message}); treating site as disallowed`);
    }
    return { isAllowed: () => false, sitemaps: [] };
  }

  async isAllowed(url: string): Promise<boolean> {
    const u = new URL(url);
    const robots = await this.robotsFor(url);
    return robots.isAllowed(u.pathname + u.search);
  }

  /** GET a URL, honouring robots.txt. Throws FetchError for disallowed URLs and non-2xx/304 responses. */
  async get(url: string, conditional: ConditionalHeaders = {}): Promise<FetchResult> {
    if (!(await this.isAllowed(url))) throw new FetchError("disallowed by robots.txt", url);
    const res = await this.request(url, conditional, true);
    if (res.notModified) return res;
    if (res.status < 200 || res.status >= 300) throw new FetchError(`HTTP ${res.status}`, url, res.status);
    return res;
  }

  /** Serialise requests and space them out by the configured delay (or robots Crawl-delay). */
  private schedule<T>(host: string, delayMs: number, fn: () => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const last = this.lastRequestAt.get(host);
      if (last !== undefined) {
        const wait = last + delayMs - Date.now();
        if (wait > 0) await sleep(wait);
      }
      try {
        return await fn();
      } finally {
        this.lastRequestAt.set(host, Date.now());
      }
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async delayFor(url: string, useRobots: boolean): Promise<number> {
    let delay = this.cfg.delayMs;
    if (useRobots && this.cfg.respectRobots) {
      const robots = await this.robotsFor(url);
      if (robots.crawlDelaySec !== undefined) {
        delay = Math.max(delay, Math.min(robots.crawlDelaySec * 1000, this.cfg.maxCrawlDelayMs));
      }
    }
    return delay;
  }

  private async request(url: string, conditional: ConditionalHeaders, useRobots: boolean): Promise<FetchResult> {
    const host = new URL(url).host;
    const delay = await this.delayFor(url, useRobots);
    let attempt = 0;
    while (true) {
      try {
        const res = await this.schedule(host, delay, () => this.once(url, conditional));
        if ((res.status === 429 || res.status >= 500) && attempt < this.cfg.retries) {
          attempt++;
          await sleep(Math.min(250 * 2 ** attempt, 5000));
          continue;
        }
        return res;
      } catch (err) {
        if (err instanceof FetchError && err.status === undefined && err.message.startsWith("response too large")) throw err;
        if (attempt >= this.cfg.retries) {
          throw err instanceof FetchError ? err : new FetchError((err as Error).message, url);
        }
        attempt++;
        await sleep(Math.min(250 * 2 ** attempt, 5000));
      }
    }
  }

  private async once(url: string, conditional: ConditionalHeaders): Promise<FetchResult> {
    this.log.debug(`GET ${url}`);
    const headers: Record<string, string> = {
      "user-agent": this.cfg.userAgent,
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5",
    };
    if (conditional.etag) headers["if-none-match"] = conditional.etag;
    if (conditional.lastModified) headers["if-modified-since"] = conditional.lastModified;
    const res = await this.fetchImpl(url, {
      headers,
      redirect: "follow",
      signal: AbortSignal.timeout(this.cfg.timeoutMs),
    });
    const base = {
      url: res.url || url,
      status: res.status,
      contentType: res.headers.get("content-type") ?? "",
      etag: res.headers.get("etag") ?? undefined,
      lastModified: res.headers.get("last-modified") ?? undefined,
    };
    if (res.status === 304) {
      await res.body?.cancel();
      return { ...base, notModified: true, body: "" };
    }
    const declared = Number(res.headers.get("content-length") ?? "0");
    if (declared > this.cfg.maxBytes) {
      await res.body?.cancel();
      throw new FetchError(`response too large (${declared} bytes)`, url);
    }
    const body = await readLimited(res, this.cfg.maxBytes, url);
    return { ...base, notModified: false, body };
  }
}

async function readLimited(res: Response, maxBytes: number, url: string): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new FetchError(`response too large (> ${maxBytes} bytes)`, url);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
