import type { AnyNode, Element } from "domhandler";
import { parseDocument } from "htmlparser2";
import type { ExtractConfig } from "../config.js";
import { findAll, findFirst, parseSelector, parseSelectorList, removeMatching, textContent } from "./dom.js";
import { htmlToMarkdown } from "./convert.js";

export interface ExtractedPage {
  title: string;
  description: string;
  markdown: string;
  /** Canonical URL from <link rel=canonical>, if present and valid. */
  canonical?: string;
  /** Absolute links found anywhere in the document (including navigation), fragments removed. */
  links: string[];
  /** True when the page asked robots not to index it. */
  noindex: boolean;
}

function attr(el: Element | undefined, name: string): string | undefined {
  return el?.attribs[name]?.trim() || undefined;
}

function meta(doc: AnyNode[], key: string): string | undefined {
  const el = findAll(doc, (e) => e.name === "meta" && (e.attribs.name === key || e.attribs.property === key))[0];
  return attr(el, "content");
}

function cleanTitle(title: string): string {
  // "Install | Acme Docs" → "Install"
  const parts = title.split(/\s+[|–—·]\s+|\s+-\s+/);
  return (parts[0] ?? title).trim();
}

/** Extract the main documentation content of an HTML page as Markdown. */
export function extractPage(html: string, pageUrl: string, cfg: ExtractConfig): ExtractedPage {
  const doc = parseDocument(html, { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true });
  const nodes = doc.children;

  const baseHref = attr(findFirst(nodes, parseSelector("base")), "href");
  let baseUrl = pageUrl;
  if (baseHref) {
    try {
      baseUrl = new URL(baseHref, pageUrl).toString();
    } catch {
      // ignore invalid <base>
    }
  }

  const links = new Set<string>();
  for (const a of findAll(nodes, (e) => e.name === "a" && typeof e.attribs.href === "string")) {
    const href = (a.attribs.href as string).trim();
    if (!href || href.startsWith("#") || /^(javascript|mailto|tel|data):/i.test(href)) continue;
    if ((a.attribs.rel ?? "").split(/\s+/).includes("nofollow")) continue;
    try {
      const u = new URL(href, baseUrl);
      u.hash = "";
      links.add(u.toString());
    } catch {
      // ignore malformed hrefs
    }
  }

  let canonical: string | undefined;
  const canonicalEl = findAll(nodes, (e) => e.name === "link" && (e.attribs.rel ?? "").toLowerCase().split(/\s+/).includes("canonical"))[0];
  const canonicalHref = attr(canonicalEl, "href");
  if (canonicalHref) {
    try {
      const u = new URL(canonicalHref, baseUrl);
      u.hash = "";
      canonical = u.toString();
    } catch {
      // ignore
    }
  }

  const robotsMeta = (meta(nodes, "robots") ?? "").toLowerCase();
  const noindex = /\bnoindex\b/.test(robotsMeta);
  const description = meta(nodes, "description") ?? meta(nodes, "og:description") ?? "";
  const titleTag = textContent(findFirst(nodes, parseSelector("title")) ?? doc).trim();

  // Pick content root
  let root: Element | undefined;
  for (const sel of parseSelectorList(cfg.contentSelectors)) {
    root = findFirst(nodes, sel);
    if (root) break;
  }
  const contentNodes: AnyNode[] = root ? [root] : nodes;
  // Work on the children so removing nav etc. does not remove the root itself.
  const working = root ? root.children : nodes;
  removeMatching(working, parseSelectorList(cfg.removeSelectors));

  const h1 = findFirst(contentNodes, parseSelector("h1"));
  const h1Text = h1 ? textContent(h1).replace(/\s+/g, " ").replace(/[#¶]\s*$/, "").trim() : "";
  const ogTitle = meta(nodes, "og:title");
  const title = h1Text || (titleTag ? cleanTitle(titleTag) : "") || ogTitle || new URL(pageUrl).pathname;

  const markdown = htmlToMarkdown(root ? root.children : nodes, { baseUrl });
  return {
    title,
    description: description.replace(/\s+/g, " ").trim(),
    markdown,
    canonical,
    links: [...links],
    noindex,
  };
}
