import { rm } from "node:fs/promises";
import { resolve, sep } from "node:path";
import type { Config } from "./config.js";
import type { OutputFile } from "./emit/common.js";
import { describeSource, type EmitContext } from "./emit/context.js";
import { emitCursor } from "./emit/cursor.js";
import { emitLlmsTxt } from "./emit/llmstxt.js";
import { emitSkill } from "./emit/skill.js";
import type { CachedPage } from "./model.js";
import { type ProcessStats, processPages } from "./process.js";
import { fromCrawl } from "./sources/crawl.js";
import { HttpClient } from "./sources/http.js";
import { fromLocal } from "./sources/local.js";
import { fromSitemap } from "./sources/sitemap.js";
import { type SourceContext, type SourceResult, sourcePageToCache, type Skipped } from "./sources/types.js";
import { createSummarizer } from "./summarize/index.js";
import { createProvider, type LlmProvider } from "./summarize/llm.js";
import {
  changelogEntry,
  diffPages,
  loadCache,
  loadState,
  type PageCache,
  type PageDiff,
  prependChangelog,
  saveState,
  type SyncState,
} from "./sync/state.js";
import { groupTopics } from "./topics.js";
import { type Logger, sha256, silentLogger, toSkillName, writeIfChanged } from "./util.js";

export interface GenerateOptions {
  config: Config;
  /** Directory relative paths in the config resolve against. */
  baseDir: string;
  /** Reuse cached pages and conditional requests (sync mode). */
  incremental?: boolean;
  /** Compute everything but write nothing. */
  dryRun?: boolean;
  /** Proceed even if most pages disappeared since the last run. */
  force?: boolean;
  log?: Logger;
  /** fetch used for LLM calls only (documentation pages always go through the guarded HttpClient). */
  fetchImpl?: typeof fetch;
  /** Override the LLM provider (tests, custom integrations). */
  provider?: LlmProvider;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}

export interface GenerateResult {
  outDir: string;
  pages: number;
  topics: { slug: string; title: string; pages: number }[];
  fetched: number;
  fromCache: number;
  skipped: Skipped[];
  stats: ProcessStats;
  diff: PageDiff;
  written: string[];
  deleted: string[];
  unchangedFiles: number;
  llmCalls: number;
  /** True when any output file was written or deleted. */
  changed: boolean;
}

export class GenerateError extends Error {
  override name = "GenerateError";
}

async function runSource(ctx: SourceContext): Promise<SourceResult> {
  switch (ctx.config.source.type) {
    case "sitemap":
      return fromSitemap(ctx);
    case "crawl":
      return fromCrawl(ctx);
    case "local":
      return fromLocal(ctx);
  }
}

function insideDir(root: string, rel: string): string {
  const abs = resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + sep)) throw new GenerateError(`output path escapes outDir: ${rel}`);
  return abs;
}

/** Run the full pipeline: source → convert → dedupe → topics → summaries → emitters → sync state. */
export async function generate(opts: GenerateOptions): Promise<GenerateResult> {
  const { config } = opts;
  const log = opts.log ?? silentLogger;
  const outDir = resolve(opts.baseDir, config.outDir);
  const stateDir = insideDir(outDir, config.sync.stateDir);

  const state: SyncState = await loadState(stateDir);
  const previousCache: PageCache = opts.incremental ? await loadCache(stateDir) : {};

  const http = new HttpClient(config.http, log);
  const cache = new Map<string, CachedPage>(Object.entries(previousCache));
  log.info(`reading ${config.source.type} source ${describeSource(config)}`);
  const source = await runSource({ config, baseDir: opts.baseDir, http, cache, log });
  const fromCache = source.pages.filter((p) => p.fromCache).length;
  log.info(`found ${source.pages.length} page(s) (${fromCache} unchanged from cache), skipped ${source.skipped.length}`);

  if (source.pages.length === 0) {
    throw new GenerateError("no pages found; refusing to overwrite outputs (check the source URL, robots.txt and include/exclude)");
  }

  const { pages, stats } = processPages(source.pages, config, log);
  const previousCount = Object.keys(state.pages).length;
  const diffPreview = diffPages(state.pages, pages);
  if (!opts.force && previousCount >= 5 && diffPreview.removed.length > previousCount / 2) {
    throw new GenerateError(
      `${diffPreview.removed.length} of ${previousCount} pages disappeared since the last run; refusing to continue without --force`,
    );
  }

  const topics = groupTopics(pages, config.topics);
  const provider = opts.provider ?? createProvider(config.summarize, opts.env ?? process.env, opts.fetchImpl);
  const summarizer = createSummarizer({
    provider,
    cache: state.summaries,
    maxInputChars: config.summarize.maxInputChars,
    log,
  });
  for (const t of topics) t.description = await summarizer.topicDescription(t);
  const description = await summarizer.skillDescription(config.title, config.summary, topics);
  const summary = config.summary?.trim() || description;

  const ctx: EmitContext = {
    config,
    baseDir: opts.baseDir,
    title: config.title,
    summary,
    name: config.name ?? toSkillName(config.title),
    description,
    topics,
    pages: topics.flatMap((t) => t.pages),
    source: describeSource(config),
  };
  const outputs: OutputFile[] = [...(await emitLlmsTxt(ctx)), ...(await emitSkill(ctx)), ...(await emitCursor(ctx))];

  const seenPaths = new Set<string>();
  for (const f of outputs) {
    if (seenPaths.has(f.path)) throw new GenerateError(`two outputs map to the same path: ${f.path}`);
    seenPaths.add(f.path);
  }

  const written: string[] = [];
  const deleted: string[] = [];
  let unchangedFiles = 0;
  const files: Record<string, string> = {};
  for (const f of outputs) {
    const abs = insideDir(outDir, f.path);
    files[f.path] = sha256(f.content);
    if (opts.dryRun) {
      if (state.files[f.path] !== files[f.path]) written.push(f.path);
      else unchangedFiles++;
      continue;
    }
    if (await writeIfChanged(abs, f.content)) written.push(f.path);
    else unchangedFiles++;
  }
  for (const old of Object.keys(state.files)) {
    if (files[old] !== undefined) continue;
    deleted.push(old);
    if (!opts.dryRun) await rm(insideDir(outDir, old), { force: true });
  }

  const diff = diffPages(state.pages, pages);
  if (!opts.dryRun) {
    const newState: SyncState = {
      version: state.version,
      pages: Object.fromEntries(pages.map((p) => [p.url, { hash: p.hash, title: p.title }])),
      files,
      // Only answers used in this run are kept, so the cache never grows without bound.
      summaries: summarizer.usedCache(),
    };
    const newCache: PageCache = Object.fromEntries(source.pages.map((p) => [p.url, sourcePageToCache(p)]));
    await saveState(stateDir, newState, newCache);
    if (config.sync.changelog) {
      const entry = changelogEntry(opts.now ?? new Date(), diff, { written, deleted });
      await prependChangelog(insideDir(outDir, config.sync.changelog), entry);
    }
  }

  return {
    outDir,
    pages: pages.length,
    topics: topics.map((t) => ({ slug: t.slug, title: t.title, pages: t.pages.length })),
    fetched: source.pages.length - fromCache,
    fromCache,
    skipped: source.skipped,
    stats,
    diff,
    written,
    deleted,
    unchangedFiles,
    llmCalls: summarizer.calls,
    changed: written.length > 0 || deleted.length > 0,
  };
}
