import type { Config } from "./config.js";
import { chunkMarkdown, firstParagraph, normalizeForHash } from "./markdown/chunk.js";
import { stripLeadingTitle } from "./markdown/mdx.js";
import { normalizeMarkdown } from "./html/convert.js";
import type { Page } from "./model.js";
import { type SourcePage, urlKey } from "./sources/types.js";
import { type Logger, sha256, silentLogger } from "./util.js";

export interface ProcessStats {
  duplicateUrls: number;
  duplicateContent: number;
  repeatedSectionsRemoved: number;
  emptyPages: number;
}

function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

function pagePath(p: SourcePage, url: string): string {
  if (p.path) return p.path;
  if (isHttpUrl(url)) {
    const path = new URL(url).pathname.replace(/\/index\.html?$/i, "/").replace(/\.html?$/i, "");
    return path.length > 1 ? path.replace(/\/$/, "") : path;
  }
  return `/${url.replace(/\.(md|mdx|markdown)$/i, "")}`;
}

/**
 * Turn source pages into final pages:
 * canonical URLs, URL and content dedupe, leading-title removal, cross-page repeated-section removal, hashing.
 */
export function processPages(
  sourcePages: SourcePage[],
  config: Config,
  log: Logger = silentLogger,
): { pages: Page[]; stats: ProcessStats } {
  const stats: ProcessStats = { duplicateUrls: 0, duplicateContent: 0, repeatedSectionsRemoved: 0, emptyPages: 0 };
  const byKey = new Map<string, Page>();
  const byContent = new Map<string, Page>();
  const pages: Page[] = [];

  for (const sp of sourcePages) {
    let url = sp.url;
    if (sp.canonical && isHttpUrl(sp.url)) {
      try {
        if (new URL(sp.canonical).origin === new URL(sp.url).origin) url = sp.canonical;
      } catch {
        // keep request URL
      }
    }
    const key = isHttpUrl(url) ? urlKey(url) : url;
    if (byKey.has(key)) {
      stats.duplicateUrls++;
      const existing = byKey.get(key) as Page;
      if (sp.url !== existing.url) (existing.aliases ??= []).push(sp.url);
      continue;
    }
    const markdown = normalizeMarkdown(stripLeadingTitle(sp.markdown, sp.title));
    if (markdown.trim() === "") {
      stats.emptyPages++;
      log.debug(`empty page ${url}`);
      continue;
    }
    const contentHash = sha256(normalizeForHash(markdown));
    const dup = byContent.get(contentHash);
    if (dup) {
      stats.duplicateContent++;
      (dup.aliases ??= []).push(url);
      byKey.set(key, dup);
      continue;
    }
    const page: Page = {
      url,
      path: pagePath(sp, url),
      title: sp.title.trim() || pagePath(sp, url),
      description: sp.description.trim(),
      markdown,
      hash: "",
    };
    byKey.set(key, page);
    byContent.set(contentHash, page);
    pages.push(page);
  }

  if (config.dedupe.repeatedSections && pages.length > 1) {
    const seen = new Set<string>();
    for (const page of pages) {
      const chunks = chunkMarkdown(page.url, page.markdown, { maxHeadingLevel: 6, maxChars: Number.MAX_SAFE_INTEGER });
      const kept: string[] = [];
      let removed = 0;
      for (const c of chunks) {
        if (c.markdown.length >= config.dedupe.minSectionChars && seen.has(c.hash)) {
          removed++;
          continue;
        }
        seen.add(c.hash);
        kept.push(c.markdown);
      }
      if (removed > 0) {
        stats.repeatedSectionsRemoved += removed;
        page.markdown = normalizeMarkdown(kept.join("\n\n"));
      }
    }
  }

  for (const page of pages) {
    if (!page.description) page.description = firstParagraph(page.markdown);
    page.hash = sha256(`${page.title}\n${page.markdown}`);
  }
  return { pages, stats };
}
