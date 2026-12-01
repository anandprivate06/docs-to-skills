import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { chunkMarkdown, firstParagraph, listHeadings, splitOversized } from "../src/markdown/chunk.js";
import { mdxToMarkdown, splitFrontMatter } from "../src/markdown/mdx.js";
import { shiftHeadings, packUnits, pagesToUnits } from "../src/emit/common.js";
import { FIXTURE_LOCAL } from "./helpers/server.js";
import type { Page } from "../src/model.js";

describe("chunkMarkdown", () => {
  const md = "Intro text.\n\n## Install\n\nRun it.\n\n```sh\n## not a heading\n```\n\n### From source\n\nBuild.\n\n## Usage\n\nUse it.\n";

  it("splits on headings up to the configured level and ignores headings inside code fences", () => {
    const chunks = chunkMarkdown("u", md, { maxHeadingLevel: 3, maxChars: 10_000 });
    expect(chunks.map((c) => c.headings)).toEqual([[], ["Install"], ["Install", "From source"], ["Usage"]]);
    expect(chunks[1]?.markdown).toContain("## not a heading");
  });

  it("respects maxHeadingLevel", () => {
    const chunks = chunkMarkdown("u", md, { maxHeadingLevel: 2, maxChars: 10_000 });
    expect(chunks.map((c) => c.headings)).toEqual([[], ["Install"], ["Usage"]]);
  });

  it("splits oversized sections on paragraph boundaries, never inside fences", () => {
    const big = ["para one ".repeat(20), "```\nline\n\nline\n```", "para two ".repeat(20)].join("\n\n");
    const pieces = splitOversized(big, 150);
    expect(pieces.length).toBe(3);
    expect(pieces[1]).toBe("```\nline\n\nline\n```");
  });

  it("finds headings and the first prose paragraph", () => {
    expect(listHeadings(md).map((h) => h.text)).toEqual(["Install", "From source", "Usage"]);
    expect(firstParagraph("# T\n\n- list\n\nSee [the docs](x) for **more**.\n\nNext")).toBe("See the docs for more.");
  });
});

describe("MDX cleanup", () => {
  it("reads front matter and strips imports, JSX, comments and admonition syntax", () => {
    const raw = readFileSync(join(FIXTURE_LOCAL, "guides/install.mdx"), "utf8");
    const { data, body } = splitFrontMatter(raw);
    expect(data.title).toBe("Install widgets");
    expect(data.sidebar_label).toBe("Install");
    const md = mdxToMarkdown(body);
    expect(md).not.toMatch(/import|export const|<Tabs>|<Badge|hidden comment/);
    expect(md).toContain("**npm**");
    expect(md).toContain("```bash\nnpm install widgets\n# this is a comment, not a heading\n```");
    expect(md).toContain("> **Fast path:**\n> Use the CDN build for prototypes.");
  });

  it("leaves plain Markdown JSX-looking lines alone when jsx is off", () => {
    expect(mdxToMarkdown("export FOO=1\n<Thing />\n", { jsx: false })).toBe("export FOO=1\n<Thing />\n");
  });
});

describe("heading shift and packing", () => {
  it("shifts headings outside fences and caps at h6", () => {
    expect(shiftHeadings("# A\n```\n# keep\n```\n###### F", 1)).toBe("## A\n```\n# keep\n```\n###### F");
  });

  it("splits big pages and packs units under the budget", () => {
    const mk = (title: string, size: number): Page => ({
      url: `https://x/${title}`,
      path: `/${title}`,
      title,
      description: "",
      hash: "",
      markdown: Array.from({ length: Math.ceil(size / 100) }, (_, i) => `## S${i}\n\n${"w".repeat(90)}`).join("\n\n"),
    });
    const units = pagesToUnits([mk("small", 500), mk("big", 6000)], 2000);
    expect(units.filter((u) => u.title === "big").length).toBeGreaterThan(2);
    expect(units.every((u) => Buffer.byteLength(u.markdown) <= 2000)).toBe(true);
    const groups = packUnits(units, 2000);
    for (const g of groups) {
      expect(g.reduce((n, u) => n + Buffer.byteLength(u.markdown) + 200, 0)).toBeLessThanOrEqual(2000 + 2000);
    }
    expect(groups.flat().length).toBe(units.length);
  });
});
