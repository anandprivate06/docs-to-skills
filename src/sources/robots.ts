/**
 * robots.txt parsing and matching, following RFC 9309:
 * - the group whose user-agent token matches our product token is used, otherwise `*`;
 * - the longest matching rule wins; on a tie `allow` wins;
 * - `*` matches any sequence and `$` anchors the end.
 */

interface Rule {
  allow: boolean;
  pattern: string;
  re: RegExp;
}

interface Group {
  agents: string[];
  rules: Rule[];
  crawlDelaySec?: number;
}

export interface Robots {
  isAllowed(pathWithQuery: string): boolean;
  /** Crawl-delay in seconds, if declared for our group. */
  crawlDelaySec?: number;
  sitemaps: string[];
}

function patternToRegExp(pattern: string): RegExp {
  let re = "^";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i] as string;
    if (c === "*") re += ".*";
    else if (c === "$" && i === pattern.length - 1) re += "$";
    else re += c.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(re);
}

/** Percent-encode characters the same way on both sides so comparisons are stable. */
function normalizePath(p: string): string {
  try {
    return encodeURI(decodeURI(p));
  } catch {
    return p;
  }
}

export function parseRobots(text: string, userAgent: string): Robots {
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let current: Group | undefined;
  let lastWasAgent = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();

    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (key === "sitemap") {
      sitemaps.push(value);
      continue;
    }
    if (!current) continue;
    if (key === "allow" || key === "disallow") {
      if (value === "") continue; // empty disallow = allow everything
      const pattern = normalizePath(value);
      current.rules.push({ allow: key === "allow", pattern, re: patternToRegExp(pattern) });
    } else if (key === "crawl-delay") {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.crawlDelaySec = n;
    }
  }

  // Product token: the part before "/" in the UA, lowercase.
  const token = userAgent.split("/")[0]?.trim().toLowerCase() ?? "";
  const specific = groups.filter((g) => g.agents.some((a) => a !== "*" && token !== "" && token.includes(a)));
  const selected = specific.length > 0 ? specific : groups.filter((g) => g.agents.includes("*"));
  const rules = selected.flatMap((g) => g.rules);
  const crawlDelaySec = selected.find((g) => g.crawlDelaySec !== undefined)?.crawlDelaySec;

  return {
    sitemaps,
    crawlDelaySec,
    isAllowed(pathWithQuery: string): boolean {
      const path = normalizePath(pathWithQuery || "/");
      if (path === "/robots.txt") return true;
      let best: Rule | undefined;
      for (const rule of rules) {
        if (!rule.re.test(path)) continue;
        if (
          !best ||
          rule.pattern.length > best.pattern.length ||
          (rule.pattern.length === best.pattern.length && rule.allow && !best.allow)
        ) {
          best = rule;
        }
      }
      return best ? best.allow : true;
    },
  };
}

export const ALLOW_ALL: Robots = { isAllowed: () => true, sitemaps: [] };
