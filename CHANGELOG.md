# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [0.1.0] - Unreleased

### Added

- Sources: sitemap (with indexes and `lastmod`), same-origin crawl (robots.txt per RFC 9309, Crawl-delay, rate limit, `maxPages`, `maxDepth`, noindex), and local Markdown/MDX folders.
- HTML → Markdown converter that keeps code blocks with languages, GFM tables, nested lists, quotes, links and images; navigation and boilerplate are stripped.
- Dedupe by canonical URL, normalised URL, identical content and repeated sections; heading-based chunking.
- Emitters: `llms.txt`, `llms-full.txt`, an Agent Skills / Claude Code skill folder with size-budgeted reference files, and Cursor `.mdc` rules. All are templated.
- Optional LLM descriptions (OpenAI-compatible or Anthropic), cached by input hash, with a heuristic fallback.
- Sync mode: content hashes, conditional requests, write-if-changed, stale-file cleanup, `CHANGES.md` changelog, and a safety stop when pages vanish.
- CLI (`init`, `build`, `sync`) and a composite GitHub Action that opens a PR on change.

### Security

- SSRF protection: manual redirect handling with per-hop scope and robots checks, a hop limit, and blocking of private, loopback and link-local addresses at connect time (opt out with `--allow-private`).
