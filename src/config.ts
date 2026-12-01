import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

export type SourceConfig =
  | {
      type: "sitemap";
      /** URL of sitemap.xml (sitemap indexes are followed). */
      url: string;
      maxPages?: number;
      /** Allow page URLs on a different origin than the sitemap. Default false. */
      allowCrossOrigin?: boolean;
    }
  | {
      type: "crawl";
      startUrl: string;
      maxPages?: number;
      /** Only follow links whose path starts with this prefix. Default: directory of startUrl. */
      pathPrefix?: string;
      maxDepth?: number;
    }
  | {
      type: "local";
      /** Folder with .md / .mdx files, relative to the config file. */
      dir: string;
      /** Optional public base URL; links in llms.txt become `${baseUrl}/${path}`. */
      baseUrl?: string;
      maxPages?: number;
    };

export interface HttpConfig {
  userAgent: string;
  /** Minimum delay between requests to the same host, in ms. */
  delayMs: number;
  timeoutMs: number;
  /** Maximum response size in bytes. Larger pages are skipped. */
  maxBytes: number;
  respectRobots: boolean;
  /** Upper bound for a robots.txt Crawl-delay, in ms. */
  maxCrawlDelayMs: number;
  /** Retries for 429/5xx/network errors. */
  retries: number;
  /** Maximum redirect hops per request. */
  maxRedirects: number;
  /** Allow fetching loopback, private, link-local and metadata addresses (SSRF guard off). Default false. */
  allowPrivateNetwork: boolean;
}

export interface ExtractConfig {
  /** Tried in order; the first selector that matches becomes the content root. */
  contentSelectors: string[];
  /** Elements removed before conversion (nav, footers, banners...). */
  removeSelectors: string[];
}

export interface TopicRule {
  /** Slug used in file names. */
  slug: string;
  title?: string;
  /** Globs matched against the page path, e.g. "/api/**". */
  match: string[];
}

export interface TemplateRef {
  /** Inline template string. */
  template?: string;
  /** Path to a template file, relative to the config file. */
  templateFile?: string;
}

export interface Config {
  /** Project or product name; used as the llms.txt H1 and skill title. */
  title: string;
  /** One or two sentence summary; used in llms.txt blockquote and as fallback skill description. */
  summary?: string;
  /** Skill name (Agent Skills rules are applied: lowercase, digits, hyphens). Defaults to slug of title. */
  name?: string;
  source: SourceConfig;
  include?: string[];
  exclude?: string[];
  outDir: string;
  http: HttpConfig;
  extract: ExtractConfig;
  chunk: {
    /** Split on headings up to this level (2 = h1/h2). */
    maxHeadingLevel: number;
    /** Sections longer than this are split on paragraph boundaries. */
    maxChars: number;
  };
  dedupe: {
    /** Drop sections that appear verbatim on several pages (keeps the first). */
    repeatedSections: boolean;
    /** Ignore repeated sections shorter than this many characters. */
    minSectionChars: number;
  };
  /** Explicit topic rules; unmatched pages are grouped by their first path segment. */
  topics: TopicRule[];
  emit: {
    llmsTxt: TemplateRef & {
      enabled: boolean;
      path: string;
      fullPath: string | false;
      fullTemplate?: string;
      fullTemplateFile?: string;
    };
    skill: TemplateRef & {
      enabled: boolean;
      /** Directory (relative to outDir) that will contain `<name>/SKILL.md`. */
      dir: string;
      /** Max bytes per reference file; topics above this are split. */
      maxReferenceBytes: number;
      /** Max lines for SKILL.md body before the index is shortened. */
      maxSkillLines: number;
      referenceTemplate?: string;
      referenceTemplateFile?: string;
    };
    cursor: TemplateRef & {
      enabled: boolean;
      dir: string;
      /** Comma separated globs for "Apply to Specific Files" rules. Empty = "Apply Intelligently". */
      globs: string;
      alwaysApply: boolean;
      maxRuleBytes: number;
    };
  };
  summarize: {
    provider: "none" | "openai-compatible" | "anthropic";
    model?: string;
    baseUrl?: string;
    /** Name of the environment variable holding the API key. */
    apiKeyEnv?: string;
    maxInputChars: number;
    timeoutMs: number;
  };
  sync: {
    /** Where state/cache live, relative to outDir. */
    stateDir: string;
    /** Changelog file, relative to outDir, or false to disable. */
    changelog: string | false;
  };
}

export type UserConfig = Omit<Partial<Config>, "http" | "extract" | "chunk" | "dedupe" | "emit" | "summarize" | "sync"> & {
  title: string;
  source: SourceConfig;
  http?: Partial<HttpConfig>;
  extract?: Partial<ExtractConfig>;
  chunk?: Partial<Config["chunk"]>;
  dedupe?: Partial<Config["dedupe"]>;
  emit?: {
    llmsTxt?: Partial<Config["emit"]["llmsTxt"]>;
    skill?: Partial<Config["emit"]["skill"]>;
    cursor?: Partial<Config["emit"]["cursor"]>;
  };
  summarize?: Partial<Config["summarize"]>;
  sync?: Partial<Config["sync"]>;
};

export const DEFAULT_REMOVE_SELECTORS = [
  "script",
  "style",
  "noscript",
  "template",
  "iframe",
  "svg",
  "canvas",
  "form",
  "button",
  "nav",
  ".site-header",
  "#header",
  "footer",
  "aside",
  "[role=navigation]",
  "[role=banner]",
  "[role=contentinfo]",
  "[role=search]",
  "[aria-hidden=true]",
  ".sidebar",
  ".toc",
  ".table-of-contents",
  ".breadcrumb",
  ".breadcrumbs",
  ".navbar",
  ".pagination",
  ".edit-this-page",
  ".skip-link",
  ".cookie-banner",
  ".headerlink",
  ".hash-link",
  ".anchor",
];

export function defaultConfig(user: UserConfig): Config {
  return {
    title: user.title,
    summary: user.summary,
    name: user.name,
    source: user.source,
    include: user.include,
    exclude: user.exclude,
    outDir: user.outDir ?? "ai-context",
    http: {
      userAgent: "docs-to-skills/0.1",
      delayMs: 500,
      timeoutMs: 15_000,
      maxBytes: 5_000_000,
      respectRobots: true,
      maxCrawlDelayMs: 10_000,
      retries: 2,
      maxRedirects: 5,
      allowPrivateNetwork: false,
      ...user.http,
    },
    extract: {
      contentSelectors: ["main", "article", "[role=main]", "#content", ".content", "body"],
      removeSelectors: DEFAULT_REMOVE_SELECTORS,
      ...user.extract,
    },
    chunk: { maxHeadingLevel: 3, maxChars: 8000, ...user.chunk },
    dedupe: { repeatedSections: true, minSectionChars: 80, ...user.dedupe },
    topics: user.topics ?? [],
    emit: {
      llmsTxt: { enabled: true, path: "llms.txt", fullPath: "llms-full.txt", ...user.emit?.llmsTxt },
      skill: { enabled: true, dir: "skills", maxReferenceBytes: 80_000, maxSkillLines: 400, ...user.emit?.skill },
      cursor: {
        enabled: true,
        dir: ".cursor/rules",
        globs: "",
        alwaysApply: false,
        maxRuleBytes: 40_000,
        ...user.emit?.cursor,
      },
    },
    summarize: { provider: "none", maxInputChars: 12_000, timeoutMs: 60_000, ...user.summarize },
    sync: { stateDir: ".docs-to-skills", changelog: "CHANGES.md", ...user.sync },
  };
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function assertUrl(value: unknown, field: string): void {
  if (typeof value !== "string") throw new ConfigError(`${field} must be a string URL`);
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new ConfigError(`${field} is not a valid URL: ${value}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new ConfigError(`${field} must use http or https`);
  }
}

function assertPositive(value: unknown, field: string): void {
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new ConfigError(`${field} must be a non-negative number`);
  }
}

function assertStringArray(value: unknown, field: string): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
    throw new ConfigError(`${field} must be an array of strings`);
  }
}

/** Validate untrusted JSON and return a fully defaulted config. */
export function parseConfig(raw: unknown): Config {
  if (!isObject(raw)) throw new ConfigError("config must be a JSON object");
  if (typeof raw.title !== "string" || raw.title.trim() === "") throw new ConfigError("title is required");
  const source = raw.source;
  if (!isObject(source)) throw new ConfigError("source is required");
  switch (source.type) {
    case "sitemap":
      assertUrl(source.url, "source.url");
      break;
    case "crawl":
      assertUrl(source.startUrl, "source.startUrl");
      assertPositive(source.maxDepth, "source.maxDepth");
      if (source.pathPrefix !== undefined && (typeof source.pathPrefix !== "string" || !source.pathPrefix.startsWith("/"))) {
        throw new ConfigError("source.pathPrefix must start with '/'");
      }
      break;
    case "local":
      if (typeof source.dir !== "string") throw new ConfigError("source.dir is required for local sources");
      if (source.baseUrl !== undefined) assertUrl(source.baseUrl, "source.baseUrl");
      break;
    default:
      throw new ConfigError(`source.type must be "sitemap", "crawl" or "local"`);
  }
  assertPositive(source.maxPages, "source.maxPages");
  assertStringArray(raw.include, "include");
  assertStringArray(raw.exclude, "exclude");
  if (raw.topics !== undefined) {
    if (!Array.isArray(raw.topics)) throw new ConfigError("topics must be an array");
    for (const [i, t] of raw.topics.entries()) {
      if (!isObject(t) || typeof t.slug !== "string") throw new ConfigError(`topics[${i}].slug is required`);
      assertStringArray(t.match, `topics[${i}].match`);
    }
  }
  if (isObject(raw.http)) {
    for (const k of ["delayMs", "timeoutMs", "maxBytes", "maxCrawlDelayMs", "retries", "maxRedirects"]) {
      assertPositive(raw.http[k], `http.${k}`);
    }
    for (const k of ["respectRobots", "allowPrivateNetwork"]) {
      if (raw.http[k] !== undefined && typeof raw.http[k] !== "boolean") throw new ConfigError(`http.${k} must be a boolean`);
    }
  }
  if (isObject(raw.summarize)) {
    const p = raw.summarize.provider;
    if (p !== undefined && p !== "none" && p !== "openai-compatible" && p !== "anthropic") {
      throw new ConfigError(`summarize.provider must be "none", "openai-compatible" or "anthropic"`);
    }
    if (raw.summarize.baseUrl !== undefined) assertUrl(raw.summarize.baseUrl, "summarize.baseUrl");
  }
  const config = defaultConfig(raw as unknown as UserConfig);
  if (config.name !== undefined && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(config.name)) {
    throw new ConfigError("name must be lowercase letters, digits and single hyphens (Agent Skills naming rules)");
  }
  if (config.name !== undefined && config.name.length > 64) throw new ConfigError("name must be at most 64 characters");
  return config;
}

export interface LoadedConfig {
  config: Config;
  /** Directory of the config file; relative paths resolve against it. */
  baseDir: string;
}

export async function loadConfig(path: string): Promise<LoadedConfig> {
  const abs = resolve(path);
  let text: string;
  try {
    text = await readFile(abs, "utf8");
  } catch (err) {
    throw new ConfigError(`cannot read config ${abs}: ${(err as Error).message}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new ConfigError(`config ${abs} is not valid JSON: ${(err as Error).message}`);
  }
  return { config: parseConfig(raw), baseDir: dirname(abs) };
}

export const EXAMPLE_CONFIG = {
  title: "Example Docs",
  summary: "Documentation for Example, a library that does X.",
  source: { type: "crawl", startUrl: "https://docs.example.com/", maxPages: 200 },
  exclude: ["/blog/**", "/changelog/**"],
  outDir: "ai-context",
  http: { delayMs: 500 },
  topics: [{ slug: "api", title: "API reference", match: ["/api/**"] }],
  emit: {
    llmsTxt: { enabled: true },
    skill: { enabled: true, maxReferenceBytes: 80000 },
    cursor: { enabled: true, globs: "" },
  },
  summarize: { provider: "none" },
};
