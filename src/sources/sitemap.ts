import { matchesAny } from "../util.js";
import { convertResponse, isHtmlResponse } from "./convert-page.js";
import { FetchError, type RedirectPolicy, sameHostPolicy } from "./http.js";
import { cachedToSourcePage, looksLikeHtmlUrl, type SourceContext, type SourcePage, type SourceResult, urlKey } from "./types.js";

export interface SitemapEntry {
  loc: string;
  lastmod?: string;
}

function decodeXml(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, "&")
    .trim();
}

/** Parse a sitemap or sitemap index (namespace prefixes tolerated). */
export function parseSitemap(xml: string): { kind: "urlset" | "index"; entries: SitemapEntry[] } {
  const isIndex = /<(?:\w+:)?sitemapindex[\s>]/i.test(xml);
  const tag = isIndex ? "sitemap" : "url";
  const entries: SitemapEntry[] = [];
  const blockRe = new RegExp(`<(?:\\w+:)?${tag}[\\s>][\\s\\S]*?</(?:\\w+:)?${tag}>`, "gi");
  for (const block of xml.match(blockRe) ?? []) {
    const loc = /<(?:\w+:)?loc>([\s\S]*?)<\/(?:\w+:)?loc>/i.exec(block)?.[1];
    if (!loc) continue;
    const lastmod = /<(?:\w+:)?lastmod>([\s\S]*?)<\/(?:\w+:)?lastmod>/i.exec(block)?.[1];
    entries.push({ loc: decodeXml(loc), lastmod: lastmod ? decodeXml(lastmod) : undefined });
  }
  return { kind: isIndex ? "index" : "urlset", entries };
}

async function collectEntries(ctx: SourceContext, url: string, depth: number, seen: Set<string>): Promise<SitemapEntry[]> {
  if (seen.has(url) || depth > 3) return [];
  seen.add(url);
  if (/\.gz$/i.test(new URL(url).pathname)) {
    ctx.log.warn(`skipping gzipped sitemap ${url} (not supported in v0.1)`);
    return [];
  }
  const res = await ctx.http.get(url, { allowRedirect: sameHostPolicy(url) });
  const parsed = parseSitemap(res.body);
  if (parsed.kind === "urlset") return parsed.entries;
  const out: SitemapEntry[] = [];
  for (const child of parsed.entries) {
    try {
      out.push(...(await collectEntries(ctx, new URL(child.loc, url).toString(), depth + 1, seen)));
    } catch (err) {
      ctx.log.warn(`sitemap ${child.loc}: ${(err as Error).message}`);
    }
  }
  return out;
}

export async function fromSitemap(ctx: SourceContext): Promise<SourceResult> {
  const src = ctx.config.source;
  if (src.type !== "sitemap") throw new Error("fromSitemap called with non-sitemap source");
  const origin = new URL(src.url).origin;
  const entries = await collectEntries(ctx, src.url, 0, new Set());
  const max = src.maxPages ?? 500;
  const result: SourceResult = { pages: [], skipped: [] };
  const seen = new Set<string>();
  /** Scope check for sitemap entries and for every redirect hop while fetching them. */
  const pageScope: RedirectPolicy = (u) => {
    if (u.protocol !== "http:" && u.protocol !== "https:") return "unsupported protocol";
    if (!src.allowCrossOrigin && u.origin !== origin) return "different origin";
    if (!looksLikeHtmlUrl(u.toString())) return "not an HTML page";
    if (ctx.config.include?.length && !matchesAny(u.pathname, ctx.config.include)) return "not included";
    if (matchesAny(u.pathname, ctx.config.exclude)) return "excluded";
    return undefined;
  };

  for (const entry of entries) {
    if (result.pages.length >= max) {
      result.skipped.push({ url: entry.loc, reason: `maxPages (${max}) reached` });
      continue;
    }
    let url: string;
    try {
      url = new URL(entry.loc, src.url).toString();
    } catch {
      result.skipped.push({ url: entry.loc, reason: "invalid URL" });
      continue;
    }
    const key = urlKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    const u = new URL(url);
    const reason = pageScope(u);
    if (reason) {
      result.skipped.push({ url, reason });
      continue;
    }

    const cached = ctx.cache.get(url);
    if (cached && entry.lastmod && cached.sitemapLastmod === entry.lastmod) {
      result.pages.push(cachedToSourcePage(cached));
      continue;
    }
    try {
      const res = await ctx.http.get(url, {
        ...(cached ? { etag: cached.etag, lastModified: cached.lastModified } : {}),
        allowRedirect: pageScope,
      });
      let page: SourcePage;
      if (res.notModified && cached) {
        page = { ...cachedToSourcePage(cached), sitemapLastmod: entry.lastmod };
      } else {
        if (!isHtmlResponse(res)) {
          result.skipped.push({ url, reason: `content-type ${res.contentType || "unknown"}` });
          continue;
        }
        const converted = convertResponse(res, ctx.config.extract);
        if ("noindex" in converted) {
          result.skipped.push({ url, reason: "noindex" });
          continue;
        }
        page = { ...converted, url, sitemapLastmod: entry.lastmod };
      }
      result.pages.push(page);
      ctx.log.debug(`page ${url}${page.fromCache ? " (cached)" : ""}`);
    } catch (err) {
      const reason = err instanceof FetchError ? err.message : `error: ${(err as Error).message}`;
      result.skipped.push({ url, reason });
      ctx.log.warn(`${url}: ${reason}`);
    }
  }
  return result;
}
