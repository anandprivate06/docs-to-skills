# Security policy

## Supported versions

Only the latest release receives security fixes. The current version is 0.1.x.

## Reporting a vulnerability

Please do **not** open a public issue. Report it privately through GitHub's "Report a vulnerability" (security advisories) on this repository, or contact the maintainer at hello@vexlari.tech. Include steps to reproduce and the impact. You should get an acknowledgement within 7 days.

## Threat model and built-in protections

docs-to-skills fetches URLs and processes untrusted HTML and Markdown.

- **SSRF**: redirects are followed manually and checked hop by hop against the source scope and robots.txt. Private, loopback, link-local (including cloud metadata) and unique-local addresses are refused at connect time unless `--allow-private` is set.
- **Resource limits**: response size cap (`http.maxBytes`), request timeouts, `maxPages`, `maxDepth`, `maxRedirects`, and a 5 MB cap on local files.
- **Path traversal**: every output path is checked to stay inside `outDir`.
- **Secrets**: LLM keys are read only from environment variables and are never logged or written to disk. Error messages do not include request headers.
- **LLM output**: used only as sanitised one-line description text, never executed.

Known limitation: content from a docs site flows into the generated files and, when summaries are enabled, into LLM prompts. Review generated pull requests before merging, as you would any third-party content.
