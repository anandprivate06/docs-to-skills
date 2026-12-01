#!/usr/bin/env node
import { appendFile, writeFile } from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ConfigError, EXAMPLE_CONFIG, type LoadedConfig, loadConfig, parseConfig } from "./config.js";
import { generate, GenerateError, type GenerateResult } from "./generate.js";
import { createLogger } from "./util.js";

export const VERSION = "0.1.0";

const HELP = `docs-to-skills ${VERSION}
Turn a documentation site into llms.txt, a Claude Code skill and Cursor rules.

Usage:
  docs-to-skills init [--config <file>]       write a starter docs-to-skills.config.json
  docs-to-skills build [options]              full regeneration (ignores the page cache)
  docs-to-skills sync [options]               incremental: reuse unchanged pages, write a changelog

Options:
  -c, --config <file>   config file (default: docs-to-skills.config.json)
  -o, --out <dir>       override outDir
      --url <url>       quick start without a config: crawl from this URL
      --sitemap <url>   quick start without a config: read this sitemap
      --dir <folder>    quick start without a config: read a local Markdown/MDX folder
      --title <text>    title when using --url/--sitemap/--dir
      --max-pages <n>   override source.maxPages
      --dry-run         compute everything, write nothing
      --allow-private   allow fetching loopback/private/link-local addresses (SSRF guard off;
                        needed for intranet docs or a local dev server)
      --force           continue even if more than half of the pages disappeared
      --json            print the result as JSON on stdout
  -q, --quiet           only print warnings
  -v, --verbose         debug logging
  -h, --help            show this help
      --version         print the version

Environment:
  The LLM key is read from the variable named by summarize.apiKeyEnv (default OPENAI_API_KEY or ANTHROPIC_API_KEY).
  When GITHUB_OUTPUT is set, "changed=true|false" is appended to it.
`;

function summaryText(r: GenerateResult): string {
  const lines = [
    `pages: ${r.pages} (${r.fetched} fetched, ${r.fromCache} from cache), topics: ${r.topics.length}`,
    `diff: +${r.diff.added.length} ~${r.diff.changed.length} -${r.diff.removed.length} (${r.diff.unchanged} unchanged)`,
    `files: ${r.written.length} written, ${r.deleted.length} deleted, ${r.unchangedFiles} unchanged`,
  ];
  if (r.stats.duplicateContent + r.stats.duplicateUrls > 0) {
    lines.push(`dedupe: ${r.stats.duplicateUrls} duplicate URLs, ${r.stats.duplicateContent} duplicate pages, ${r.stats.repeatedSectionsRemoved} repeated sections removed`);
  }
  if (r.llmCalls > 0) lines.push(`llm calls: ${r.llmCalls}`);
  lines.push(`output: ${r.outDir}`);
  return lines.join("\n");
}

export async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: "string", short: "c" },
      out: { type: "string", short: "o" },
      url: { type: "string" },
      sitemap: { type: "string" },
      dir: { type: "string" },
      title: { type: "string" },
      "max-pages": { type: "string" },
      "dry-run": { type: "boolean" },
      force: { type: "boolean" },
      "allow-private": { type: "boolean" },
      json: { type: "boolean" },
      quiet: { type: "boolean", short: "q" },
      verbose: { type: "boolean", short: "v" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean" },
    },
  });
  if (values.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  const command = positionals[0];
  if (values.help || !command) {
    process.stdout.write(HELP);
    return command || values.help ? 0 : 1;
  }
  const log = createLogger({ quiet: values.quiet || values.json, verbose: values.verbose });
  const configPath = values.config ?? "docs-to-skills.config.json";

  if (command === "init") {
    const target = resolve(configPath);
    if (existsSync(target)) {
      log.warn(`${target} already exists; not overwriting`);
      return 1;
    }
    await writeFile(target, `${JSON.stringify(EXAMPLE_CONFIG, null, 2)}\n`, "utf8");
    log.info(`wrote ${target}`);
    return 0;
  }
  if (command !== "build" && command !== "sync" && command !== "generate") {
    log.warn(`unknown command "${command}"`);
    process.stdout.write(HELP);
    return 1;
  }

  let loaded: LoadedConfig;
  const quick = values.url ?? values.sitemap ?? values.dir;
  if (quick) {
    const source = values.url
      ? { type: "crawl", startUrl: values.url }
      : values.sitemap
        ? { type: "sitemap", url: values.sitemap }
        : { type: "local", dir: values.dir };
    const title = values.title ?? (values.dir ? values.dir : new URL(quick).hostname);
    loaded = { config: parseConfig({ title, source }), baseDir: process.cwd() };
  } else {
    loaded = await loadConfig(configPath);
  }
  const { config } = loaded;
  if (values.out) config.outDir = resolve(values.out);
  if (values["allow-private"]) config.http.allowPrivateNetwork = true;
  if (values["max-pages"]) {
    const n = Number(values["max-pages"]);
    if (!Number.isInteger(n) || n <= 0) throw new ConfigError("--max-pages must be a positive integer");
    config.source.maxPages = n;
  }

  const result = await generate({
    config,
    baseDir: loaded.baseDir,
    incremental: command === "sync",
    dryRun: values["dry-run"],
    force: values.force,
    log,
  });

  if (values.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else log.info(summaryText(result));
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `changed=${result.changed}\npages=${result.pages}\n`);
  }
  return 0;
}

function isMainModule(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

const isMain = isMainModule();
if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      if (err instanceof ConfigError || err instanceof GenerateError) process.stderr.write(`error: ${err.message}\n`);
      else process.stderr.write(`error: ${(err as Error).stack ?? String(err)}\n`);
      process.exit(2);
    },
  );
}
