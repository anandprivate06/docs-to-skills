# docs-to-skills

Turn a documentation site into context files for AI assistants: `llms.txt` / `llms-full.txt`, a Claude Code (Agent Skills) skill folder, and Cursor `.mdc` rules. A scheduled GitHub Action keeps them in sync.

> Not yet published to npm; install from GitHub as shown below. The npm package name will be confirmed at the first release.

## Why

Coding assistants work better when they can read the real docs of the libraries you use. Each tool wants those docs in a different shape, though:

- [`llms.txt`](https://llmstxt.org): an H1, a blockquote summary and H2 sections of links. `llms-full.txt` holds the full text.
- [Agent Skills / Claude Code skills](https://agentskills.io/specification): a `SKILL.md` with `name` and `description` front matter, plus reference files that are loaded on demand.
- [Cursor rules](https://cursor.com/docs/context/rules): `.cursor/rules/*.mdc` files with `description`, `globs` and `alwaysApply` front matter.

docs-to-skills crawls or reads your docs once, cleans them into Markdown and writes all three formats. Each run keeps a record of the previous one, so later runs re-fetch only the pages that changed and log what changed.

## Install

Requires Node.js 20.19 or newer.

```bash
npm install -g github:anandprivate06/docs-to-skills   # builds on install

# or from a clone
git clone https://github.com/anandprivate06/docs-to-skills.git && cd docs-to-skills
npm ci && npm run build
npm link            # optional: puts `docs-to-skills` on your PATH
```

## 60-second quickstart

```bash
# 1. Crawl a docs site (same origin, robots.txt respected, 500 ms between requests)
docs-to-skills build --url https://docs.example.com/ --title "Example" --max-pages 100

# or read a sitemap
docs-to-skills build --sitemap https://docs.example.com/sitemap.xml --title "Example"

# or a local Markdown / MDX folder
docs-to-skills build --dir ./docs --title "Example"

# 2. Look at the output
ls ai-context/
#   llms.txt  llms-full.txt  skills/example/SKILL.md  skills/example/references/*.md
#   .cursor/rules/example-*.mdc  CHANGES.md  .docs-to-skills/

# 3. For repeatable runs, write a config and use incremental sync
docs-to-skills init          # writes docs-to-skills.config.json
docs-to-skills sync          # only changed pages are re-fetched; CHANGES.md is updated
```

To use the outputs:

- **Claude Code**: copy `ai-context/skills/<name>/` to `.claude/skills/<name>/`, or set `emit.skill.dir` to `.claude/skills` with `outDir: "."`.
- **Cursor**: copy `ai-context/.cursor/rules/*.mdc` to your project's `.cursor/rules/`, or set `outDir: "."`.
- **llms.txt**: publish `llms.txt` / `llms-full.txt` at the root of your docs site.

## What it does

1. **Sources**
   - `sitemap`: reads `sitemap.xml` and follows sitemap indexes. `lastmod` is used to skip unchanged pages.
   - `crawl`: breadth-first crawl from a start URL. Stays on the same origin and under a path prefix. Respects robots.txt (RFC 9309 matching and `Crawl-delay`), `<meta name="robots" content="noindex">`, a request delay, `maxPages` and `maxDepth`.
   - `local`: reads a folder of `.md` / `.mdx` / `.markdown` files. Uses front matter for title and description and skips `draft: true` files. MDX imports, exports and JSX wrappers are removed and admonitions become blockquotes.
2. **HTML → Markdown**: picks the main content (`main`, `article`, … configurable) and strips nav, sidebars, footers, scripts, buttons and permalink anchors. It keeps headings, code blocks (language detected from `language-*`, `lang-*`, `highlight-*` and `data-language`), GFM tables, nested lists, blockquotes, links (resolved to absolute URLs) and images that have alt text.
3. **Dedupe**: canonical URLs, URL normalisation (fragments, `utm_*`, trailing slashes, `index.html`), identical-content pages (kept once and recorded as aliases), and sections repeated on many pages (kept only on the first page).
4. **Chunk and group**: pages are split on headings (fence-aware) and grouped into topics. Grouping uses your `topics` rules, or else the first path segment after the common prefix.
5. **Emit**:
   - `llms.txt` and `llms-full.txt`.
   - A skill folder. `SKILL.md` gets a name that follows the spec (lowercase, digits and hyphens, at most 64 chars) and a description of at most 1024 chars, plus an index. Reference files are split by topic and kept under `maxReferenceBytes`. `SKILL.md` is kept under `maxSkillLines`.
   - Cursor rules: one "Apply Intelligently" rule per topic (split under `maxRuleBytes`) plus an index rule.

   Every output is rendered from a template you can override.
6. **Optional LLM summaries**: off by default. When enabled, an LLM writes the skill and topic descriptions. Supported providers are any OpenAI-compatible Chat Completions endpoint (OpenAI, Ollama, vLLM, OpenRouter, …) and the Anthropic Messages API. Answers are cached by input hash, so unchanged docs never trigger a new call. On any failure the tool falls back to the heuristic text. Without an LLM, descriptions come from headings, meta descriptions and first paragraphs.
7. **Sync**: each run computes content hashes, uses ETag / If-None-Match and sitemap `lastmod` to avoid re-fetching, writes only files whose content changed, deletes stale outputs and prepends a dated entry to `CHANGES.md`. If no pages are found, or more than half the known pages disappear, the run refuses to overwrite anything unless you pass `--force`.

## CLI reference

```
docs-to-skills init [--config <file>]
docs-to-skills build [options]     full regeneration (ignores the page cache)
docs-to-skills sync  [options]     incremental, with changelog

  -c, --config <file>   config file (default: docs-to-skills.config.json)
  -o, --out <dir>       override outDir
      --url <url>       quick start: crawl from this URL (no config file needed)
      --sitemap <url>   quick start: read this sitemap
      --dir <folder>    quick start: read a local Markdown/MDX folder
      --title <text>    title for quick-start mode
      --max-pages <n>   override source.maxPages
      --allow-private   allow loopback/private/link-local addresses (intranet docs, local dev server)
      --dry-run         compute everything, write nothing
      --force           continue even if more than half of the pages disappeared
      --json            machine-readable result on stdout
  -q, --quiet / -v, --verbose
```

Exit codes: `0` success, `1` usage error, `2` failure (config, network or the safety checks). When `GITHUB_OUTPUT` is set, the CLI appends `changed=true|false` and `pages=<n>` to it.

## Configuration (`docs-to-skills.config.json`)

See [`examples/docs-to-skills.config.json`](examples/docs-to-skills.config.json). All keys except `title` and `source` are optional.

| Key | Default | Notes |
| --- | --- | --- |
| `title`, `summary` | (required), none | H1 / blockquote of llms.txt; `summary` also leads `SKILL.md` |
| `name` | slug of `title` | Skill name; must follow Agent Skills naming rules |
| `source` | (required) | `{type:"sitemap",url,maxPages?,allowCrossOrigin?}`, `{type:"crawl",startUrl,maxPages?,pathPrefix?,maxDepth?}`, or `{type:"local",dir,baseUrl?,maxPages?}` |
| `include`, `exclude` | none | Globs (`*`, `**`, `?`) matched against the URL path |
| `outDir` | `ai-context` | Relative to the config file |
| `http` | `delayMs: 500`, `timeoutMs: 15000`, `maxBytes: 5000000`, `retries: 2`, `maxRedirects: 5`, `respectRobots: true`, `allowPrivateNetwork: false`, `maxCrawlDelayMs: 10000` | |
| `extract.contentSelectors` / `removeSelectors` | see `src/config.ts` | Simple selectors: `tag`, `#id`, `.class`, `[attr=value]` and combinations (no descendant combinators) |
| `chunk` | `maxHeadingLevel: 3`, `maxChars: 8000` | |
| `dedupe` | `repeatedSections: true`, `minSectionChars: 80` | |
| `topics` | `[]` | `[{slug, title?, match: [globs]}]`, matched in order |
| `emit.llmsTxt` | `path: llms.txt`, `fullPath: llms-full.txt` | `template` / `templateFile`, `fullTemplate` / `fullTemplateFile`; `fullPath: false` disables |
| `emit.skill` | `dir: skills`, `maxReferenceBytes: 80000`, `maxSkillLines: 400` | `template(File)`, `referenceTemplate(File)` |
| `emit.cursor` | `dir: .cursor/rules`, `globs: ""`, `alwaysApply: false`, `maxRuleBytes: 40000` | `template(File)` |
| `summarize` | `provider: "none"` | `"openai-compatible"` or `"anthropic"`, plus `model` (required), `baseUrl`, `apiKeyEnv`, `maxInputChars`, `timeoutMs` |
| `sync` | `stateDir: .docs-to-skills`, `changelog: CHANGES.md` | `changelog: false` disables |

### Templates

The template language is a small Mustache-like subset:

- `{{ value }}` inserts a value. Filters: `| yaml`, `| json`, `| oneline`, `| upper`, `| lower`, `| trim`, `| truncate 200`, `| default "x"`.
- Blocks: `{{#each list}}…{{else}}…{{/each}}`, which provides `@index`, `@number`, `@first` and `@last` inside the loop; `{{#if x}}…{{else}}…{{/if}}`; and `{{#unless x}}…{{/unless}}`.

The defaults are exported as `DEFAULT_LLMS_TXT_TEMPLATE`, `DEFAULT_SKILL_TEMPLATE`, `DEFAULT_REFERENCE_TEMPLATE`, `DEFAULT_CURSOR_TEMPLATE` and so on. The data available to each template is documented in `src/emit/*.ts`.

### LLM summaries

```json
"summarize": { "provider": "openai-compatible", "model": "<model id>", "apiKeyEnv": "OPENAI_API_KEY" }
"summarize": { "provider": "openai-compatible", "model": "llama3.1", "baseUrl": "http://localhost:11434/v1" }
"summarize": { "provider": "anthropic", "model": "<model id>" }
```

The key is read only from the named environment variable and never written to disk or logs. Cost depends on your provider's current pricing and on the size of your docs. Each run sends at most one prompt per topic plus one for the skill (each up to `maxInputChars`), and only when that input changed. No prices are bundled because they change; check your provider's pricing page.

## GitHub Action

[`action.yml`](action.yml) is a composite action. It builds the tool from the action's own source, runs `sync` (or `build`), and when files changed it pushes a branch and opens or updates a pull request with `gh`.

```yaml
on:
  schedule: [{ cron: "17 4 * * 1" }]
  workflow_dispatch:
permissions: { contents: write, pull-requests: write }
jobs:
  update:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: OWNER/docs-to-skills@v0   # replace with the published location
        with:
          config: docs-to-skills.config.json
```

Inputs: `config`, `working-directory`, `mode` (`sync` | `build`), `node-version`, `create-pr`, `branch`, `base`, `commit-message`, `pr-title`, `token`. Outputs: `changed`, `pages`, `pr-url`. Commit the `.docs-to-skills/` state folder so later runs stay incremental. Without it the run is still correct, only slower.

## Library API

```ts
import { loadConfig, generate } from "docs-to-skills";

const { config, baseDir } = await loadConfig("docs-to-skills.config.json");
const result = await generate({ config, baseDir, incremental: true });
console.log(result.diff, result.written);
```

Lower-level helpers are exported as well: `extractPage`, `htmlToMarkdown`, `chunkMarkdown`, `mdxToMarkdown`, `parseRobots`, `parseSitemap`, `processPages`, `groupTopics`, `renderTemplate`, `openAiCompatible`, `anthropic`.

## Security and data handling

- No telemetry. The only network requests go to the docs source you configure and, if you enable it, the LLM endpoint you configure.
- **SSRF guard.** Redirects are followed manually, at most `http.maxRedirects` hops, and each hop must pass the source's scope rules (origin, path prefix, include/exclude) and robots.txt before it is requested. Loopback, RFC 1918, CGNAT, link-local (including cloud metadata `169.254.169.254`), `::1`, `fc00::/7` and `fe80::/10` addresses are refused. The check runs on the resolved address at connect time. Use `--allow-private` / `http.allowPrivateNetwork` only for trusted intranet docs or a local dev server.
- Responses are capped at `http.maxBytes`, and every request has a timeout.
- When summaries are enabled, page excerpts (titles, headings and first paragraphs) are sent to the LLM provider. LLM output is used only as a one-line description: it is sanitised (no `<`/`>`, length-capped) and never executed. A malicious docs page could still influence that description text (prompt injection).
- The state folder caches converted page Markdown. Treat it like the docs themselves.

## Limitations (v0.1)

- No JavaScript rendering. Pages that are fully rendered client-side produce little content. Use a sitemap of pre-rendered pages, or the local source.
- Gzipped sitemaps (`.xml.gz`) are skipped.
- CSS selector support is intentionally small (no descendant or child combinators).
- MDX handling is heuristic: unusual inline JSX may leave fragments.
- Crawl is sequential (one request at a time). That is polite, but large sites take a while.
- In crawl mode, a page that is no longer reachable within `maxPages` is reported as "removed".
- Cursor front matter values are written unquoted, as Cursor writes them. Colons in descriptions become ` - `.

## Roadmap

- Pluggable headless-browser fetcher for client-rendered docs
- `.xml.gz` sitemaps and `llms.txt` discovery as a source
- Per-page `.md` mirrors (`page.html.md`) as described in the llms.txt proposal
- `--check` mode for CI (fail when outputs are stale)
- Descendant selectors, per-site extraction presets (Docusaurus, MkDocs, Sphinx, VitePress)
- Token-based (instead of byte-based) size budgets

See [docs/good-first-issues.md](docs/good-first-issues.md) if you want to help.

## License

Apache-2.0. Copyright 2026 Anand Mishra.
