/** A documentation page after conversion to Markdown. */
export interface Page {
  /** Canonical absolute URL (or `file://` / relative path for local sources). */
  url: string;
  /** URL path (or relative file path) used for topic grouping, always starting with `/`. */
  path: string;
  title: string;
  /** Short description: meta description or first paragraph. */
  description: string;
  /** Clean Markdown body (no front matter). */
  markdown: string;
  /** sha256 of `markdown`. */
  hash: string;
  /** Other URLs whose content was identical and were merged into this page. */
  aliases?: string[];
}

/** A heading-delimited section of a page. */
export interface Chunk {
  pageUrl: string;
  /** Heading trail, e.g. ["Install", "From source"]. Empty for the lead section. */
  headings: string[];
  /** Markdown of the chunk, including its heading line. */
  markdown: string;
  hash: string;
}

/** A group of pages emitted together (one reference file / one rule). */
export interface Topic {
  slug: string;
  title: string;
  description: string;
  pages: Page[];
}

/** Converted (pre-dedupe) page persisted between runs so unchanged pages are not re-fetched or re-converted. */
export interface CachedPage {
  url: string;
  title: string;
  description: string;
  /** Markdown exactly as produced by the converter, before cross-page dedupe. */
  markdown: string;
  path?: string;
  canonical?: string;
  links: string[];
  etag?: string;
  lastModified?: string;
  sitemapLastmod?: string;
}
