import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import { extractPage } from "../src/html/extract.js";
import { FIXTURE_SITE } from "./helpers/server.js";

const extract = defaultConfig({ title: "t", source: { type: "local", dir: "." } }).extract;
const fixture = (p: string) => readFileSync(join(FIXTURE_SITE, p), "utf8");

describe("extractPage", () => {
  it("strips navigation, header, sidebar, footer, scripts and permalink anchors", () => {
    const page = extractPage(fixture("docs/index.html"), "https://acme.test/docs/", extract);
    expect(page.title).toBe("Overview");
    expect(page.description).toBe("Acme is a tiny HTTP client for talking to the Acme API.");
    expect(page.canonical).toBe("https://acme.test/docs/");
    expect(page.markdown).toContain("# Overview\n");
    expect(page.markdown).not.toContain("Copyright");
    expect(page.markdown).not.toContain("Blog");
    expect(page.markdown).not.toContain("analytics");
    expect(page.markdown).not.toContain("color: red");
    expect(page.markdown).not.toMatch(/Overview\s*#/);
    expect(page.markdown).toContain("Acme is a **tiny** HTTP client for the [Acme API](https://acme.test/docs/api/client).");
    expect(page.markdown).toContain("- Retries with backoff\n- Typed errors\n  - Network errors\n  - HTTP errors");
  });

  it("collects links from the whole document, including navigation, without fragments or mailto", () => {
    const page = extractPage(fixture("docs/index.html"), "https://acme.test/docs/", extract);
    expect(page.links).toContain("https://acme.test/docs/guides/install");
    expect(page.links).toContain("https://acme.test/docs/api/errors");
    expect(page.links.some((l) => l.startsWith("mailto:"))).toBe(false);
    expect(page.links.some((l) => l.includes("#"))).toBe(false);
  });

  it("keeps code blocks with languages from several highlighter conventions", () => {
    const install = extractPage(fixture("docs/guides/install.html"), "https://acme.test/docs/guides/install", extract);
    expect(install.title).toBe("Installation");
    expect(install.markdown).toContain("```bash\nnpm install acme\n# or\npnpm add acme\n```");
    expect(install.markdown).toContain('```ts\nimport { Client } from "acme";\nconst client = new Client({ token: process.env.ACME_TOKEN });\n```');
    expect(install.markdown).toContain("> **Note:** Node 20 or newer is required.");
    expect(install.markdown).toContain("[Configuration](https://acme.test/docs/guides/configuration)");
    expect(install.markdown).not.toContain("Edit this page");

    const client = extractPage(fixture("docs/api/client.html"), "https://acme.test/docs/api/client", extract);
    expect(client.markdown).toContain("```typescript\n");
    expect(client.markdown).toContain("```js\nawait client.get(\"/users\");\n```");
  });

  it("converts tables, ordered lists with start, nested code, line breaks and images", () => {
    const page = extractPage(fixture("docs/guides/configuration.html"), "https://acme.test/docs/guides/configuration", extract);
    expect(page.markdown).toContain("| Option | Type | Default |\n| --- | --- | --- |\n| `token` | string | — |");
    expect(page.markdown).toContain('| `mode` | `"a" \\| "b"` | `"a"` |');
    expect(page.markdown).toContain("3. Create a token.\n\n4. Set `ACME_TOKEN`.\n\n   ```sh\n   export ACME_TOKEN=xyz\n   ```");
    expect(page.markdown).toContain("Use *custom* transports.\nOne per client.");
    expect(page.markdown).toContain("![Transport diagram](https://acme.test/img/diagram.png)");
    expect(page.markdown).not.toContain("spacer");
    expect(page.markdown).not.toContain("Copy");
    expect(page.markdown).not.toContain("toc");
  });

  it("renders definition lists and flags noindex pages", () => {
    const errors = extractPage(fixture("docs/api/errors.html"), "https://acme.test/docs/api/errors", extract);
    expect(errors.markdown).toContain("**NetworkError**\n\nThe request never reached the server.");
    const hidden = extractPage(fixture("docs/hidden.html"), "https://acme.test/docs/hidden", extract);
    expect(hidden.noindex).toBe(true);
  });

  it("uses fences longer than any backtick run inside code", () => {
    const html = "<main><pre><code>a ``` b</code></pre><p>x <code>a`b</code></p></main>";
    const page = extractPage(html, "https://x.test/", extract);
    expect(page.markdown).toContain("````\na ``` b\n````");
    expect(page.markdown).toContain("``a`b``");
  });

  it("falls back to <title> and resolves <base href>", () => {
    const html = '<html><head><title>Guide | Site</title><base href="https://cdn.test/root/"></head><body><p><a href="x">X</a></p></body></html>';
    const page = extractPage(html, "https://x.test/guide", extract);
    expect(page.title).toBe("Guide");
    expect(page.markdown).toContain("[X](https://cdn.test/root/x)");
  });
});
