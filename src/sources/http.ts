import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import type { Readable } from "node:stream";
import type { HttpConfig } from "../config.js";
import { type Logger, silentLogger, sleep } from "../util.js";
import { type AddressPredicate, BlockedAddressError, checkLiteralHost, createGuardedLookup, isBlockedAddress } from "./netguard.js";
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

/**
 * Decides whether a redirect target may be followed.
 * Return undefined to allow, or a short reason (e.g. "different origin") to refuse.
 */
export type RedirectPolicy = (target: URL) => string | undefined;

export interface GetOptions extends ConditionalHeaders {
  allowRedirect?: RedirectPolicy;
}

export class FetchError extends Error {
  override name = "FetchError";
  constructor(
    message: string,
    readonly url: string,
    readonly status?: number,
    /** Permanent errors (blocked, too large, redirect refused) are never retried. */
    readonly permanent = false,
  ) {
    super(message);
  }
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Same-host redirects only (any of http/https). Used for robots.txt and sitemap files. */
export const sameHostPolicy =
  (from: string): RedirectPolicy =>
  (target) => {
    if (target.protocol !== "http:" && target.protocol !== "https:") return "unsupported protocol";
    return target.hostname === new URL(from).hostname ? undefined : "different host";
  };

interface RawResponse {
  status: number;
  headers: IncomingMessage["headers"];
  body: string;
}

/**
 * Polite, SSRF-aware HTTP client:
 * - one request at a time with a minimum delay (or robots.txt Crawl-delay);
 * - robots.txt enforcement for every URL, including each redirect hop;
 * - redirects followed manually (max `maxRedirects`), each hop checked by the caller's policy;
 * - private, loopback and link-local addresses refused at connect time unless `allowPrivateNetwork`;
 * - timeouts, a response-size cap, gzip/deflate/br decoding and retries with backoff for 429/5xx/network errors.
 */
export class HttpClient {
  private readonly lastRequestAt = new Map<string, number>();
  private readonly robots = new Map<string, Promise<Robots>>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly isBlocked: AddressPredicate;
  private readonly lookup: ReturnType<typeof createGuardedLookup>;

  constructor(
    private readonly cfg: HttpConfig,
    private readonly log: Logger = silentLogger,
    /** Override which addresses are blocked (tests); ignored when allowPrivateNetwork is true. */
    opts: { isBlockedAddress?: AddressPredicate } = {},
  ) {
    this.isBlocked = opts.isBlockedAddress ?? isBlockedAddress;
    this.lookup = createGuardedLookup(this.isBlocked);
  }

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
      const res = await this.fetchFollowing(robotsUrl, {}, sameHostPolicy(robotsUrl), false);
      if (res.status >= 200 && res.status < 300) return parseRobots(res.body, this.cfg.userAgent);
      if (res.status >= 400 && res.status < 500) return ALLOW_ALL; // RFC 9309: unavailable => allowed
      this.log.warn(`robots.txt at ${robotsUrl} returned ${res.status}; treating site as disallowed`);
    } catch (err) {
      if (err instanceof FetchError && err.permanent) throw err;
      this.log.warn(`robots.txt at ${robotsUrl} unreachable (${(err as Error).message}); treating site as disallowed`);
    }
    return { isAllowed: () => false, sitemaps: [] };
  }

  async isAllowed(url: string): Promise<boolean> {
    const u = new URL(url);
    const robots = await this.robotsFor(url);
    return robots.isAllowed(u.pathname + u.search);
  }

  /**
   * GET a URL, honouring robots.txt. Redirects are only followed when `allowRedirect` accepts the target
   * (default: same origin). Throws FetchError for disallowed/blocked URLs and non-2xx/304 responses.
   */
  async get(url: string, opts: GetOptions = {}): Promise<FetchResult> {
    const policy = opts.allowRedirect ?? ((t: URL) => (t.origin === new URL(url).origin ? undefined : "different origin"));
    const res = await this.fetchFollowing(url, opts, policy, true);
    if (res.notModified) return res;
    if (res.status < 200 || res.status >= 300) throw new FetchError(`HTTP ${res.status}`, res.url, res.status);
    return res;
  }

  private async fetchFollowing(
    startUrl: string,
    conditional: ConditionalHeaders,
    policy: RedirectPolicy,
    useRobots: boolean,
  ): Promise<FetchResult> {
    let current = new URL(startUrl);
    for (let hop = 0; ; hop++) {
      if (current.protocol !== "http:" && current.protocol !== "https:") {
        throw new FetchError(`unsupported protocol ${current.protocol}`, current.toString(), undefined, true);
      }
      if (!this.cfg.allowPrivateNetwork) {
        const blocked = checkLiteralHost(current.hostname, this.isBlocked);
        if (blocked) throw new FetchError(blocked, current.toString(), undefined, true);
      }
      if (useRobots && !(await this.isAllowed(current.toString()))) {
        throw new FetchError("disallowed by robots.txt", current.toString(), undefined, true);
      }
      // Conditional headers only make sense for the URL they were recorded for.
      const res = await this.requestWithRetry(current, hop === 0 ? conditional : {}, useRobots);
      const location = res.headers.location;
      if (REDIRECT_STATUSES.has(res.status) && typeof location === "string") {
        if (hop >= this.cfg.maxRedirects) {
          throw new FetchError(`too many redirects (> ${this.cfg.maxRedirects})`, startUrl, res.status, true);
        }
        let next: URL;
        try {
          next = new URL(location, current);
        } catch {
          throw new FetchError(`invalid redirect location`, current.toString(), res.status, true);
        }
        next.hash = "";
        const reason = policy(next);
        if (reason) throw new FetchError(`redirected ${reason} (${next.toString()})`, startUrl, res.status, true);
        this.log.debug(`redirect ${current.toString()} -> ${next.toString()}`);
        current = next;
        continue;
      }
      const header = (name: string) => {
        const v = res.headers[name];
        return Array.isArray(v) ? v[0] : v;
      };
      return {
        url: current.toString(),
        status: res.status,
        notModified: res.status === 304,
        body: res.status === 304 ? "" : res.body,
        contentType: header("content-type") ?? "",
        etag: header("etag"),
        lastModified: header("last-modified"),
      };
    }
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

  private async delayFor(url: URL, useRobots: boolean): Promise<number> {
    let delay = this.cfg.delayMs;
    if (useRobots && this.cfg.respectRobots) {
      const robots = await this.robotsFor(url.toString());
      if (robots.crawlDelaySec !== undefined) {
        delay = Math.max(delay, Math.min(robots.crawlDelaySec * 1000, this.cfg.maxCrawlDelayMs));
      }
    }
    return delay;
  }

  private async requestWithRetry(url: URL, conditional: ConditionalHeaders, useRobots: boolean): Promise<RawResponse> {
    const delay = await this.delayFor(url, useRobots);
    let attempt = 0;
    while (true) {
      try {
        const res = await this.schedule(url.host, delay, () => this.once(url, conditional));
        if ((res.status === 429 || res.status >= 500) && attempt < this.cfg.retries) {
          attempt++;
          await sleep(Math.min(250 * 2 ** attempt, 5000));
          continue;
        }
        return res;
      } catch (err) {
        if (err instanceof FetchError && err.permanent) throw err;
        if (err instanceof BlockedAddressError) throw new FetchError(err.message, url.toString(), undefined, true);
        if (attempt >= this.cfg.retries) {
          throw err instanceof FetchError ? err : new FetchError((err as Error).message, url.toString());
        }
        attempt++;
        await sleep(Math.min(250 * 2 ** attempt, 5000));
      }
    }
  }

  private once(url: URL, conditional: ConditionalHeaders): Promise<RawResponse> {
    this.log.debug(`GET ${url.toString()}`);
    const headers: Record<string, string> = {
      "user-agent": this.cfg.userAgent,
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5",
      "accept-encoding": "gzip, deflate, br",
    };
    if (conditional.etag) headers["if-none-match"] = conditional.etag;
    if (conditional.lastModified) headers["if-modified-since"] = conditional.lastModified;
    const requestFn = url.protocol === "https:" ? httpsRequest : httpRequest;
    const maxBytes = this.cfg.maxBytes;

    return new Promise<RawResponse>((resolve, reject) => {
      const req = requestFn(
        url,
        {
          method: "GET",
          headers,
          signal: AbortSignal.timeout(this.cfg.timeoutMs),
          ...(this.cfg.allowPrivateNetwork ? {} : { lookup: this.lookup }),
        },
        (res) => {
          const status = res.statusCode ?? 0;
          const declared = Number(res.headers["content-length"] ?? "0");
          if (declared > maxBytes) {
            res.destroy();
            reject(new FetchError(`response too large (${declared} bytes)`, url.toString(), status, true));
            return;
          }
          if (status === 304 || REDIRECT_STATUSES.has(status)) {
            res.resume();
            resolve({ status, headers: res.headers, body: "" });
            return;
          }
          let stream: Readable = res;
          const encoding = String(res.headers["content-encoding"] ?? "").toLowerCase();
          if (encoding === "gzip" || encoding === "x-gzip") stream = res.pipe(createGunzip());
          else if (encoding === "deflate") stream = res.pipe(createInflate());
          else if (encoding === "br") stream = res.pipe(createBrotliDecompress());
          const chunks: Buffer[] = [];
          let total = 0;
          stream.on("data", (chunk: Buffer) => {
            total += chunk.length;
            if (total > maxBytes) {
              res.destroy();
              stream.destroy();
              reject(new FetchError(`response too large (> ${maxBytes} bytes)`, url.toString(), status, true));
              return;
            }
            chunks.push(chunk);
          });
          stream.on("end", () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
          stream.on("error", reject);
        },
      );
      req.on("error", (err) => {
        // Node wraps lookup errors; surface the guard's message.
        if ((err as NodeJS.ErrnoException).code === "EBLOCKED" || err instanceof BlockedAddressError) {
          reject(new FetchError(err.message, url.toString(), undefined, true));
        } else reject(err);
      });
      req.end();
    });
  }
}
