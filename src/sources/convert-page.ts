import type { ExtractConfig } from "../config.js";
import { extractPage } from "../html/extract.js";
import type { FetchResult } from "./http.js";
import type { SourcePage } from "./types.js";

export function isHtmlResponse(res: FetchResult): boolean {
  const ct = res.contentType.toLowerCase();
  if (ct === "") return /^\s*<(!doctype html|html|head|body)/i.test(res.body.slice(0, 512));
  return ct.includes("text/html") || ct.includes("application/xhtml");
}

/** Convert a fetched HTML response into a SourcePage. Returns undefined for noindex pages. */
export function convertResponse(res: FetchResult, extract: ExtractConfig): SourcePage | { noindex: true; links: string[] } {
  const page = extractPage(res.body, res.url, extract);
  if (page.noindex) return { noindex: true, links: page.links };
  return {
    url: res.url,
    title: page.title,
    description: page.description,
    markdown: page.markdown,
    canonical: page.canonical,
    links: page.links,
    etag: res.etag,
    lastModified: res.lastModified,
    fromCache: false,
  };
}
