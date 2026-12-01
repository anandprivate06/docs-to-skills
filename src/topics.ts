import type { TopicRule } from "./config.js";
import type { Page, Topic } from "./model.js";
import { matchesAny, slugify, truncate } from "./util.js";

function titleCase(slug: string): string {
  // Short segments are usually acronyms: api → API, cli → CLI, sdk → SDK.
  if (/^[a-z]{2,3}$/.test(slug)) return slug.toUpperCase();
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/**
 * Longest common directory prefix (segment-wise) of all page paths, e.g. ["docs"].
 * A page may sit exactly at the prefix (an index page), but at least one page must go deeper.
 */
export function commonPrefix(paths: string[]): string[] {
  if (paths.length < 2) return [];
  const split = paths.map((p) => p.split("/").filter(Boolean));
  const first = split.find((s) => s.length > 0) ?? [];
  const prefix: string[] = [];
  for (let i = 0; i < first.length; i++) {
    const seg = first[i] as string;
    const allMatch = split.every((s) => s[i] === seg);
    const deeper = split.filter((s) => s.length > i + 1).length;
    const endsHere = split.filter((s) => s.length === i + 1).length;
    if (allMatch && deeper > 0 && endsHere <= 1) prefix.push(seg);
    else break;
  }
  return prefix;
}

/**
 * Group pages into topics: explicit rules first (in order), then by the first path segment
 * after the common prefix. Pages directly at the root go to "overview".
 */
export function groupTopics(pages: Page[], rules: TopicRule[]): Topic[] {
  const prefix = commonPrefix(pages.map((p) => p.path));
  const topics = new Map<string, Topic>();
  const get = (slug: string, title: string): Topic => {
    let t = topics.get(slug);
    if (!t) {
      t = { slug, title, description: "", pages: [] };
      topics.set(slug, t);
    }
    return t;
  };
  const segsOf = (p: Page) => p.path.split("/").filter(Boolean).slice(prefix.length);
  // First segments that have child pages: an index page at "/guides" joins the "guides" topic.
  const parents = new Set(pages.map(segsOf).filter((s) => s.length > 1).map((s) => s[0] as string));
  // Rule topics keep config order.
  for (const r of rules) get(slugify(r.slug, "topic"), r.title ?? titleCase(r.slug));

  for (const page of pages) {
    const rule = rules.find((r) => matchesAny(page.path, r.match));
    if (rule) {
      get(slugify(rule.slug, "topic"), rule.title ?? titleCase(rule.slug)).pages.push(page);
      continue;
    }
    const segs = segsOf(page);
    if (segs.length === 0 || (segs.length === 1 && !parents.has(segs[0] as string))) {
      get("overview", "Overview").pages.push(page);
    } else {
      const slug = slugify(segs[0] as string, "topic");
      get(slug, titleCase(segs[0] as string)).pages.push(page);
    }
  }
  const result = [...topics.values()].filter((t) => t.pages.length > 0);
  // Put overview first when present.
  result.sort((a, b) => (a.slug === "overview" ? -1 : b.slug === "overview" ? 1 : 0));
  for (const t of result) t.description = heuristicTopicDescription(t);
  return result;
}

export function heuristicTopicDescription(topic: Topic): string {
  const titles = topic.pages.map((p) => p.title);
  return truncate(`${topic.title} documentation: ${titles.join(", ")}.`, 300);
}
