# Contributing

Thanks for helping! Bug reports, fixtures from real docs sites and focused pull requests are all welcome.

## Setup

```bash
npm ci
npm run check      # lint + typecheck + tests + build
npm run test:watch
```

Node.js 20.19+ is required. Tests never touch the internet. They use HTML fixtures in `test/fixtures/` and a local HTTP server (`test/helpers/server.ts`), and LLM calls are mocked.

## Layout

| Path | What |
| --- | --- |
| `src/sources/` | sitemap, crawl and local sources; `http.ts` (polite, SSRF-guarded client); `robots.ts`; `netguard.ts` |
| `src/html/` | HTML parsing, selectors, HTML → Markdown |
| `src/markdown/` | chunking, MDX cleanup |
| `src/process.ts`, `src/topics.ts` | dedupe and topic grouping |
| `src/emit/` | llms.txt, skill and Cursor emitters and their default templates |
| `src/summarize/` | heuristic and LLM descriptions |
| `src/sync/` | state, diff and changelog |
| `src/generate.ts`, `src/cli.ts` | pipeline and CLI |

## Guidelines

- Keep runtime dependencies minimal (currently `htmlparser2` and `domhandler`). Discuss new ones in an issue first.
- Every behaviour change needs a test. Conversion bugs are easiest to fix with a small HTML fixture taken from the site that broke.
- Never add network access to tests.
- Follow [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:` …).
- Run `npm run check` before opening a PR. CI runs the same checks on Node 20 and 22.

Starter tasks are listed in [docs/good-first-issues.md](docs/good-first-issues.md).

By contributing you agree that your contributions are licensed under Apache-2.0 and that you follow the [Code of Conduct](CODE_OF_CONDUCT.md).
