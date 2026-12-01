import type { Config } from "../config.js";
import type { Page, Topic } from "../model.js";

export interface EmitContext {
  config: Config;
  baseDir: string;
  title: string;
  summary: string;
  /** Agent Skills compliant name. */
  name: string;
  /** Skill description (heuristic or LLM). */
  description: string;
  topics: Topic[];
  /** All pages in topic order. */
  pages: Page[];
  /** Human readable source, e.g. a URL or folder. */
  source: string;
}

export function describeSource(config: Config): string {
  const s = config.source;
  if (s.type === "sitemap") return s.url;
  if (s.type === "crawl") return s.startUrl;
  return s.baseUrl ?? s.dir;
}
