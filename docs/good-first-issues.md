# Good first issues

Each item below is small, self-contained and testable offline. Comment on the matching GitHub issue (or open one) before you start so work isn't duplicated.

---

### 1. Support gzipped sitemaps (`.xml.gz`)

**Context:** `collectEntries` in `src/sources/sitemap.ts` skips `.gz` sitemaps with a warning.
**Acceptance criteria:** `.xml.gz` sitemaps are fetched and gunzipped (use `node:zlib`, which is already used in `src/sources/http.ts`), and the existing size cap still applies to the decompressed bytes. Add a test that serves a gzipped fixture from the test server.
**Pointers:** `src/sources/sitemap.ts`, `src/sources/http.ts`, `test/helpers/server.ts`.

### 2. `--check` mode for CI

**Context:** Teams want CI to fail when generated files are stale.
**Acceptance criteria:** `docs-to-skills sync --check` runs like `--dry-run` and exits with code 3 when any output would change. The README CLI reference is updated. There is a test via `main()`.
**Pointers:** `src/cli.ts`, `GenerateResult.changed` in `src/generate.ts`, `test/cli-http.test.ts`.

### 3. Descendant combinator in selectors

**Context:** `extract.contentSelectors` cannot express `.theme-doc-markdown article`.
**Acceptance criteria:** `parseSelectorList` accepts space-separated compound selectors, and `findFirst` / `removeMatching` honour them. Unsupported syntax (`>`, `+`, `~`, pseudo-classes) still throws a clear error. Add unit tests.
**Pointers:** `src/html/dom.ts`, `test/convert.test.ts`.

### 4. Docusaurus extraction preset

**Context:** Many docs sites use Docusaurus. Good defaults would avoid custom config.
**Acceptance criteria:** A new `extract.preset: "docusaurus"` option sets content and remove selectors (for example `.theme-doc-markdown`, `.theme-doc-toc-mobile`, `.pagination-nav`). There is a fixture page and a test.
**Pointers:** `src/config.ts` (`defaultConfig`), `test/fixtures/`.

### 5. MkDocs Material admonitions and tabs

**Context:** `div.admonition` and `.tabbed-set` come out as plain paragraphs.
**Acceptance criteria:** Admonitions become `> **Note:** …` blockquotes using their `.admonition-title`, and tab labels become bold lines before their content. There is a fixture-based test.
**Pointers:** `src/html/convert.ts` (`renderBlockElement`).

### 6. `rowspan` in tables

**Context:** `renderTable` handles `colspan` but ignores `rowspan`, which shifts cells.
**Acceptance criteria:** Cells covered by a `rowspan` are filled with empty cells so columns stay aligned. Add a unit test.
**Pointers:** `src/html/convert.ts` (`renderTable`).

### 7. Emit per-page `.md` mirrors

**Context:** The llms.txt proposal recommends `page.html.md` copies of each page.
**Acceptance criteria:** A new optional emitter `emit.pages` (disabled by default) writes one Markdown file per page under a configurable directory. llms.txt links can point to the mirrors when `emit.pages.linkFromLlmsTxt` is true. Add tests.
**Pointers:** `src/emit/`, `src/generate.ts`.

### 8. Token-based size budgets

**Context:** Budgets are in bytes, but assistants care about tokens.
**Acceptance criteria:** Add an optional `budgetUnit: "bytes" | "approx-tokens"`, where approx-tokens means bytes divided by 4 and the heuristic is documented. Packing respects the chosen unit. No tokenizer dependency.
**Pointers:** `src/emit/common.ts` (`bytes`, `pagesToUnits`, `packUnits`).

### 9. Respect `<meta name="robots" content="nofollow">`

**Context:** `rel="nofollow"` on links is honoured, but page-level `nofollow` is not.
**Acceptance criteria:** When a page has a robots `nofollow` meta tag, the crawler does not enqueue its links. Add a fixture and a test in `test/sources.test.ts`.
**Pointers:** `src/html/extract.ts`, `src/sources/crawl.ts`.

### 10. Sitemap `<priority>` ordering

**Context:** Pages are emitted in sitemap order.
**Acceptance criteria:** Optional `source.sortBy: "sitemap" | "priority" | "path"`, applied before `maxPages`. Add tests.
**Pointers:** `src/sources/sitemap.ts`.

### 11. JSON Schema for the config file

**Context:** Editors could validate and autocomplete `docs-to-skills.config.json`.
**Acceptance criteria:** Add `schema/config.schema.json` covering every key in `src/config.ts`, reference it from `examples/docs-to-skills.config.json` via `$schema`, and accept (ignore) `$schema` in `parseConfig`. Add a test that checks the example config against the schema's required keys.
**Pointers:** `src/config.ts`, `examples/`.

### 12. Better `cleanTitle` heuristics

**Context:** `<title>Install · Acme v2 Docs</title>` cleanup handles `|`, `–`, `—`, `·` and ` - `, but not titles where the site name comes first ("Acme Docs | Install").
**Acceptance criteria:** When the `<title>` fallback is used and one side of the separator is identical across most pages, that side is dropped. This means a cross-page pass in `processPages`. Add tests.
**Pointers:** `src/html/extract.ts`, `src/process.ts`.

### 13. Progress output for long crawls

**Context:** Large crawls print nothing until they finish.
**Acceptance criteria:** In non-quiet mode, a progress line is written to stderr every N pages (for example `fetched 50/200`). Nothing is written to stdout, so `--json` stays clean. Add a test using a logger spy.
**Pointers:** `src/sources/crawl.ts`, `src/sources/sitemap.ts`, `src/util.ts` (`Logger`).
