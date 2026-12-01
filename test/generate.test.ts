import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseConfig, type UserConfig } from "../src/config.js";
import { generate, GenerateError } from "../src/generate.js";
import type { LlmProvider } from "../src/summarize/llm.js";
import { FIXTURE_LOCAL, type FixtureServer, startFixtureServer } from "./helpers/server.js";

let server: FixtureServer;
beforeAll(async () => {
  server = await startFixtureServer();
});
afterAll(async () => {
  await server.close();
});

const tmp = () => mkdtempSync(join(tmpdir(), "d2s-"));
const read = (dir: string, p: string) => readFileSync(join(dir, p), "utf8");

function siteConfig(extra: Partial<UserConfig> = {}) {
  return parseConfig({
    title: "Acme",
    summary: "Acme is a tiny HTTP client.",
    source: { type: "crawl", startUrl: `${server.base}/docs/` },
    http: { delayMs: 0, allowPrivateNetwork: true },
    ...extra,
  });
}

function frontMatter(text: string): Record<string, string> {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) throw new Error("no front matter");
  return Object.fromEntries(
    (m[1] as string).split("\n").map((l) => {
      const i = l.indexOf(":");
      return [l.slice(0, i), l.slice(i + 1).trim()];
    }),
  );
}

describe("generate (crawl → all emitters)", () => {
  it("writes llms.txt, llms-full.txt, a skill folder and Cursor rules", async () => {
    const dir = tmp();
    const result = await generate({ config: siteConfig(), baseDir: dir, now: new Date("2026-12-01T00:00:00Z") });
    expect(result.pages).toBe(5); // install-copy is a content duplicate
    expect(result.stats.duplicateContent).toBe(1);
    expect(result.stats.repeatedSectionsRemoved).toBe(1); // "Need help?" kept only once
    expect(result.topics.map((t) => t.slug)).toEqual(["overview", "guides", "api"]);

    const out = join(dir, "ai-context");
    const llms = read(out, "llms.txt");
    expect(llms).toMatch(/^# Acme\n\n> Acme is a tiny HTTP client\.\n/);
    expect(llms).toContain("## Guides\n\n- [Installation](");
    expect(llms).toContain(`- [Client API](${server.base}/docs/api/client): Reference for the Client class.`);
    expect(llms).not.toContain("Secret");

    const full = read(out, "llms-full.txt");
    expect(full).toContain("# Configuration\n\nSource: ");
    expect(full.match(/## Need help\?/g)).toHaveLength(1);

    const skill = read(out, "skills/acme/SKILL.md");
    const fm = frontMatter(skill);
    expect(fm.name).toBe("acme");
    const description = JSON.parse(fm.description as string) as string;
    expect(description.length).toBeGreaterThan(20);
    expect(description.length).toBeLessThanOrEqual(1024);
    expect(skill).toContain("- [references/guides.md](references/guides.md): **Guides** (2 pages).");
    const guides = read(out, "skills/acme/references/guides.md");
    expect(guides).toMatch(/^# Guides\n/);
    expect(guides).toContain("## Configuration\n\nSource: ");
    expect(guides).toContain("### Options"); // page headings shifted one level down
    expect(guides).toContain("```bash\nnpm install acme");

    const rules = readdirSync(join(out, ".cursor/rules")).sort();
    expect(rules).toEqual(["acme-api.mdc", "acme-guides.mdc", "acme-index.mdc", "acme-overview.mdc"]);
    const rule = read(out, ".cursor/rules/acme-api.mdc");
    expect(rule).toMatch(/^---\ndescription: Acme docs - API\. .+\nglobs:\nalwaysApply: false\n---\n/);

    expect(existsSync(join(out, ".docs-to-skills/state.json"))).toBe(true);
    expect(read(out, "CHANGES.md")).toContain("## 2026-12-01\n\n- Added 5 page(s):");
  });

  it("splits topics that exceed the reference size budget", async () => {
    const dir = tmp();
    const config = siteConfig({ emit: { skill: { maxReferenceBytes: 700 }, cursor: { maxRuleBytes: 700 } } });
    await generate({ config, baseDir: dir });
    const refs = readdirSync(join(dir, "ai-context/skills/acme/references")).sort();
    expect(refs.filter((r) => r.startsWith("guides-")).length).toBeGreaterThan(1);
    for (const r of refs) {
      expect(Buffer.byteLength(read(dir, `ai-context/skills/acme/references/${r}`))).toBeLessThan(1400);
    }
    expect(read(dir, "ai-context/skills/acme/SKILL.md")).toContain("(part 1 of");
  });

  it("supports custom templates and disabling emitters", async () => {
    const dir = tmp();
    const config = siteConfig({
      emit: {
        llmsTxt: { template: "# {{title}}\n{{#each pages}}\n* {{title}}\n{{/each}}\n", fullPath: false },
        skill: { enabled: false },
        cursor: { enabled: false },
      },
      sync: { changelog: false },
    });
    const r = await generate({ config, baseDir: dir });
    expect(read(dir, "ai-context/llms.txt")).toBe("# Acme\n* Overview\n* Installation\n* Configuration\n* Client API\n* Errors\n");
    expect(r.written).toEqual(["llms.txt"]);
    expect(existsSync(join(dir, "ai-context/llms-full.txt"))).toBe(false);
    expect(existsSync(join(dir, "ai-context/CHANGES.md"))).toBe(false);
  });

  it("uses an LLM provider for descriptions when configured", async () => {
    const dir = tmp();
    const provider: LlmProvider = { name: "mock", complete: async ({ prompt }) => (prompt.includes("AI skill") ? "Acme HTTP client docs for install, config and API. Use for Acme code." : "Pages about this topic in detail.") };
    await generate({ config: siteConfig(), baseDir: dir, provider });
    const fm = frontMatter(read(dir, "ai-context/skills/acme/SKILL.md"));
    expect(JSON.parse(fm.description as string)).toBe("Acme HTTP client docs for install, config and API. Use for Acme code.");
  });
});

describe("sync mode", () => {
  it("reuses unchanged pages via conditional requests, rewrites only affected files, and logs a changelog", async () => {
    const dir = tmp();
    const config = siteConfig();
    await generate({ config, baseDir: dir, incremental: true, now: new Date("2026-11-30T00:00:00Z") });

    // Second run: nothing changed
    server.requests.length = 0;
    const second = await generate({ config, baseDir: dir, incremental: true, now: new Date("2026-12-01T00:00:00Z") });
    expect(second.changed).toBe(false);
    expect(second.written).toEqual([]);
    expect(second.fromCache).toBe(second.fetched + second.fromCache);
    expect(server.requests.filter((r) => r.status === 304).length).toBeGreaterThanOrEqual(5);
    expect(read(dir, "ai-context/CHANGES.md")).not.toContain("2026-12-01");

    // Third run: one page changed, one removed
    server.overrides.set(
      "/docs/api/errors",
      "<html><head><title>Errors</title></head><body><main><h1>Errors</h1><p>All errors extend <code>AcmeError</code>. Now with codes.</p></main></body></html>",
    );
    server.overrides.set("/docs/guides/configuration", null);
    const third = await generate({ config, baseDir: dir, incremental: true, now: new Date("2026-12-02T00:00:00Z") });
    server.overrides.clear();

    expect(third.diff.changed.map((c) => c.title)).toEqual(["Errors"]);
    expect(third.diff.removed.map((c) => c.title)).toEqual(["Configuration"]);
    expect(third.written).toContain("skills/acme/references/api.md");
    expect(third.written).toContain("skills/acme/references/guides.md");
    expect(third.written).not.toContain("skills/acme/references/overview.md");
    expect(third.written).not.toContain(".cursor/rules/acme-overview.mdc");
    const changes = read(dir, "ai-context/CHANGES.md");
    expect(changes.indexOf("## 2026-12-02")).toBeLessThan(changes.indexOf("## 2026-11-30"));
    expect(changes).toContain("- Changed 1 page(s):\n  - [Errors]");
    expect(changes).toContain("- Removed 1 page(s):\n  - [Configuration]");
    expect(read(dir, "ai-context/skills/acme/references/api.md")).toContain("Now with codes.");
  });

  it("deletes stale outputs when a topic disappears", async () => {
    const dir = tmp();
    await generate({ config: siteConfig(), baseDir: dir });
    const r = await generate({ config: siteConfig({ exclude: ["/docs/api/**"] }), baseDir: dir });
    expect(r.deleted).toEqual(expect.arrayContaining(["skills/acme/references/api.md", ".cursor/rules/acme-api.mdc"]));
    expect(existsSync(join(dir, "ai-context/skills/acme/references/api.md"))).toBe(false);
  });

  it("refuses to wipe outputs when the source returns nothing or most pages vanish", async () => {
    const dir = tmp();
    const empty = siteConfig({ source: { type: "crawl", startUrl: `${server.base}/nothing-here/` } });
    await expect(generate({ config: empty, baseDir: dir })).rejects.toThrow(GenerateError);

    await generate({ config: siteConfig(), baseDir: dir });
    const shrunk = siteConfig({ exclude: ["/docs/guides/**", "/docs/api/**"] });
    await expect(generate({ config: shrunk, baseDir: dir })).rejects.toThrow(/disappeared/);
    const forced = await generate({ config: shrunk, baseDir: dir, force: true });
    expect(forced.pages).toBe(1);
  });

  it("dry-run writes nothing", async () => {
    const dir = tmp();
    const r = await generate({ config: siteConfig(), baseDir: dir, dryRun: true });
    expect(r.written.length).toBeGreaterThan(0);
    expect(existsSync(join(dir, "ai-context"))).toBe(false);
  });
});

describe("local folder source end to end", () => {
  it("builds all outputs from Markdown/MDX", async () => {
    const dir = tmp();
    const config = parseConfig({ title: "Widgets", source: { type: "local", dir: FIXTURE_LOCAL } });
    const r = await generate({ config, baseDir: dir });
    expect(r.pages).toBe(3);
    const llms = read(dir, "ai-context/llms.txt");
    expect(llms).toContain("- [Install widgets](guides/install.mdx)");
    expect(llms).toContain("> Widgets render charts from JSON.");
    const skill = read(dir, "ai-context/skills/widgets/SKILL.md");
    expect(skill).toContain("name: widgets");
  });
});
