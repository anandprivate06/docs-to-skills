import type { Config } from "../config.js";
import type { CachedPage } from "../model.js";
import type { Logger } from "../util.js";
import type { HttpClient } from "./http.js";

/** A page produced by a source, already converted to Markdown. */
export interface SourcePage {
  /** URL the page was requested at (after redirects). */
  url: string;
  title: string;
  description: string;
  markdown: string;
  /** Path used for topic grouping; derived from the URL when absent. */
  path?: string;
  canonical?: string;
  links: string[];
  etag?: string;
  lastModified?: string;
  sitemapLastmod?: string;
  /** True if the page was reused from the sync cache without re-conversion. */
  fromCache: boolean;
}

export interface Skipped {
  url: string;
  reason: string;
}

export interface SourceResult {
  pages: SourcePage[];
  skipped: Skipped[];
}

export interface SourceContext {
  config: Config;
  baseDir: string;
  http: HttpClient;
  /** Previous run's converted pages keyed by request URL (empty for full runs). */
  cache: Map<string, CachedPage>;
  log: Logger;
}

const NON_HTML_EXT = /\.(png|jpe?g|gif|webp|svg|ico|pdf|zip|gz|tgz|tar|mp4|webm|mp3|wav|woff2?|ttf|eot|css|js|mjs|json|xml|txt|map|wasm|dmg|exe)$/i;

/** Normalise a URL for identity: no fragment, no tracking params, no trailing slash (except root). */
export function urlKey(url: string): string {
  const u = new URL(url);
  u.hash = "";
  for (const k of [...u.searchParams.keys()]) {
    if (/^(utm_|ref$|fbclid$|gclid$)/i.test(k)) u.searchParams.delete(k);
  }
  u.searchParams.sort();
  u.pathname = u.pathname.replace(/\/index\.html?$/i, "/");
  if (u.pathname.length > 1 && u.pathname.endsWith("/")) u.pathname = u.pathname.slice(0, -1);
  return u.toString();
}

export function looksLikeHtmlUrl(url: string): boolean {
  return !NON_HTML_EXT.test(new URL(url).pathname);
}

export function cachedToSourcePage(c: CachedPage): SourcePage {
  return { ...c, links: [...c.links], fromCache: true };
}

export function sourcePageToCache(p: SourcePage): CachedPage {
  const { fromCache: _fromCache, ...rest } = p;
  return rest;
}
