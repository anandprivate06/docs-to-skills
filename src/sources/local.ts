import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { listHeadings } from "../markdown/chunk.js";
import { mdxToMarkdown, splitFrontMatter } from "../markdown/mdx.js";
import { matchesAny } from "../util.js";
import type { SourceContext, SourceResult } from "./types.js";

const DOC_EXT = /\.(md|mdx|markdown)$/i;
const MAX_FILE_BYTES = 5_000_000;

async function walk(dir: string, out: string[]): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    if (e.name.startsWith(".") || e.name === "node_modules") continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) await walk(full, out);
    else if (e.isFile() && DOC_EXT.test(e.name)) out.push(full);
  }
}

/** `/guides/install` for `guides/install.md`; `/guides` for `guides/index.md` or `guides/README.md`. */
export function docPath(rel: string): string {
  let p = `/${rel.split(sep).join("/")}`.replace(DOC_EXT, "");
  p = p.replace(/\/(index|readme)$/i, "") || "/";
  return p;
}

/** Read a folder of Markdown / MDX files. */
export async function fromLocal(ctx: SourceContext): Promise<SourceResult> {
  const src = ctx.config.source;
  if (src.type !== "local") throw new Error("fromLocal called with non-local source");
  const root = resolve(ctx.baseDir, src.dir);
  const files: string[] = [];
  await walk(root, files);
  const result: SourceResult = { pages: [], skipped: [] };
  const max = src.maxPages ?? 2000;

  for (const file of files) {
    const rel = relative(root, file);
    const path = docPath(rel);
    const relUrl = rel.split(sep).join("/");
    const url = src.baseUrl ? new URL(path.replace(/^\//, ""), src.baseUrl.endsWith("/") ? src.baseUrl : `${src.baseUrl}/`).toString() : relUrl;
    if (ctx.config.include?.length && !matchesAny(path, ctx.config.include)) {
      result.skipped.push({ url, reason: "not included" });
      continue;
    }
    if (matchesAny(path, ctx.config.exclude)) {
      result.skipped.push({ url, reason: "excluded" });
      continue;
    }
    if (result.pages.length >= max) {
      result.skipped.push({ url, reason: `maxPages (${max}) reached` });
      continue;
    }
    const st = await stat(file);
    if (st.size > MAX_FILE_BYTES) {
      result.skipped.push({ url, reason: "file too large" });
      continue;
    }
    const raw = await readFile(file, "utf8");
    const { data, body } = splitFrontMatter(raw);
    if (data.draft === "true" || data.unlisted === "true") {
      result.skipped.push({ url, reason: "draft" });
      continue;
    }
    const markdown = mdxToMarkdown(body, { jsx: /\.mdx$/i.test(file) });
    const h1 = listHeadings(markdown).find((h) => h.level === 1);
    const title = data.title ?? h1?.text ?? data.sidebar_label ?? (path === "/" ? "Overview" : (path.split("/").pop() as string));
    result.pages.push({
      url,
      title,
      description: data.description ?? "",
      markdown,
      path,
      links: [],
      fromCache: false,
    });
  }
  return result;
}
