import { matchesAny } from "../util.js";
import { convertResponse, isHtmlResponse } from "./convert-page.js";
import { FetchError } from "./http.js";
import { cachedToSourcePage, looksLikeHtmlUrl, type SourceContext, type SourcePage, type SourceResult, urlKey } from "./types.js";

/** Default path prefix: the "directory" of the start URL (`/docs/intro` → `/docs/`). */
export function defaultPathPrefix(startUrl: string): string {
  const p = new URL(startUrl).pathname;
  return p.endsWith("/") ? p : p.slice(0, p.lastIndexOf("/") + 1) || "/";
}

/**
 * Breadth-first, same-origin crawl from a start URL.
 * Respects robots.txt and rate limits through the HttpClient, stays under `pathPrefix`,
 * and stops after `maxPages` pages.
 */
export async function fromCrawl(ctx: SourceContext): Promise<SourceResult> {
  const src = ctx.config.source;
  if (src.type !== "crawl") throw new Error("fromCrawl called with non-crawl source");
  const start = new URL(src.startUrl);
  const origin = start.origin;
  const prefix = src.pathPrefix ?? defaultPathPrefix(src.startUrl);
  const maxPages = src.maxPages ?? 200;
  const maxDepth = src.maxDepth ?? 20;
  const result: SourceResult = { pages: [], skipped: [] };

  const queued = new Set<string>([urlKey(start.toString())]);
  const queue: { url: string; depth: number }[] = [{ url: start.toString(), depth: 0 }];

  const inScope = (u: URL): string | undefined => {
    if (u.protocol !== "http:" && u.protocol !== "https:") return "unsupported protocol";
    if (u.origin !== origin) return "different origin";
    if (!u.pathname.startsWith(prefix) && `${u.pathname}/` !== prefix) return "outside path prefix";
    if (!looksLikeHtmlUrl(u.toString())) return "not an HTML page";
    if (ctx.config.include?.length && !matchesAny(u.pathname, ctx.config.include)) return "not included";
    if (matchesAny(u.pathname, ctx.config.exclude)) return "excluded";
    return undefined;
  };

  const enqueue = (links: string[], depth: number) => {
    if (depth > maxDepth) return;
    for (const link of links) {
      let u: URL;
      try {
        u = new URL(link);
      } catch {
        continue;
      }
      u.hash = "";
      if (inScope(u)) continue;
      const key = urlKey(u.toString());
      if (queued.has(key)) continue;
      queued.add(key);
      queue.push({ url: u.toString(), depth });
    }
  };

  while (queue.length > 0) {
    const { url, depth } = queue.shift() as { url: string; depth: number };
    if (result.pages.length >= maxPages) {
      result.skipped.push({ url, reason: `maxPages (${maxPages}) reached` });
      continue;
    }
    const scopeReason = inScope(new URL(url));
    // The start URL may itself be excluded but is still used to discover links.
    const collect = scopeReason === undefined;
    const cached = ctx.cache.get(url);
    try {
      const res = await ctx.http.get(url, cached ? { etag: cached.etag, lastModified: cached.lastModified } : {});
      if (res.notModified && cached) {
        if (collect) result.pages.push(cachedToSourcePage(cached));
        enqueue(cached.links, depth + 1);
        continue;
      }
      const finalUrl = new URL(res.url);
      const redirectReason = res.url !== url ? inScope(finalUrl) : undefined;
      if (redirectReason) {
        result.skipped.push({ url, reason: `redirected ${redirectReason}` });
        continue;
      }
      if (res.url !== url) {
        const key = urlKey(res.url);
        if (queued.has(key) && key !== urlKey(url)) {
          // Redirect target is (or will be) crawled on its own.
          continue;
        }
        queued.add(key);
      }
      if (!isHtmlResponse(res)) {
        result.skipped.push({ url, reason: `content-type ${res.contentType || "unknown"}` });
        continue;
      }
      const converted = convertResponse(res, ctx.config.extract);
      enqueue(converted.links, depth + 1);
      if ("noindex" in converted) {
        result.skipped.push({ url, reason: "noindex" });
        continue;
      }
      if (!collect) {
        result.skipped.push({ url, reason: scopeReason ?? "out of scope" });
        continue;
      }
      const page: SourcePage = converted;
      result.pages.push(page);
      ctx.log.debug(`page ${url} (depth ${depth})`);
    } catch (err) {
      const reason = err instanceof FetchError ? err.message : `error: ${(err as Error).message}`;
      result.skipped.push({ url, reason });
      if (depth === 0) ctx.log.warn(`start URL ${url}: ${reason}`);
      else ctx.log.debug(`${url}: ${reason}`);
    }
  }
  return result;
}
