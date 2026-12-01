import { normalizeMarkdown } from "../html/convert.js";

export interface FrontMatter {
  [key: string]: string;
}

/**
 * Parse a leading YAML front matter block. Only flat `key: value` pairs are read
 * (enough for title/description/sidebar_label); nested structures are ignored.
 */
export function splitFrontMatter(source: string): { data: FrontMatter; body: string } {
  const text = source.replace(/^\uFEFF/, "");
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { data: {}, body: text };
  const data: FrontMatter = {};
  for (const line of (m[1] as string).split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    let value = (kv[2] as string).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (value && value !== "|" && value !== ">") data[kv[1] as string] = value;
  }
  return { data, body: text.slice(m[0].length) };
}

/**
 * Turn MDX into plain Markdown with conservative heuristics (JSX rules only apply when `jsx` is true):
 * - drop top-level `import` / `export` statements;
 * - drop self-closing JSX components on their own line (`<Foo bar="x" />`);
 * - unwrap block JSX tags on their own line (`<Tabs>`, `</Tabs>`), keeping their children;
 * - convert `:::note Title` admonitions into blockquotes;
 * - remove `{/* comments *\/}`.
 * Code fences are never touched.
 */
export function mdxToMarkdown(source: string, opts: { jsx?: boolean } = {}): string {
  const jsx = opts.jsx ?? true;
  const lines = source.split(/\r?\n/);
  const out: string[] = [];
  let fence: string | null = null;
  let inAdmonition = false;
  let skippingStatement = false;

  for (const line of lines) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence !== null) {
      out.push(inAdmonition ? `> ${line}` : line);
      if (fenceMatch && (fenceMatch[1] as string)[0] === fence[0] && line.trim() === fenceMatch[1]) fence = null;
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1] as string;
      out.push(inAdmonition ? `> ${line}` : line);
      continue;
    }
    if (skippingStatement) {
      if (/;\s*$|^\s*$|^\s*}\s*$|from\s+['"][^'"]+['"]\s*;?\s*$/.test(line)) skippingStatement = false;
      continue;
    }
    if (jsx && /^(import|export)\s/.test(line)) {
      // Multi-line import/export: skip until it looks finished.
      if (!/;\s*$|from\s+['"][^'"]+['"]\s*;?\s*$/.test(line) && /[{(]\s*$|,\s*$/.test(line)) skippingStatement = true;
      continue;
    }
    const adm = /^:::(\w+)(?:\[(.*)\]|\s+(.*))?\s*$/.exec(line.trim());
    if (adm) {
      const kind = adm[1] as string;
      const title = (adm[2] ?? adm[3] ?? "").trim();
      inAdmonition = true;
      out.push(`> **${title || kind.charAt(0).toUpperCase() + kind.slice(1)}:**`);
      continue;
    }
    if (inAdmonition && line.trim() === ":::") {
      inAdmonition = false;
      out.push("");
      continue;
    }
    let l = jsx ? line.replace(/\{\/\*[\s\S]*?\*\/\}/g, "") : line;
    const trimmed = jsx ? l.trim() : "";
    if (/^<\/?(TabItem|Tab|details|summary)\b[^>]*>$/i.test(trimmed)) {
      const label = /label=["']([^"']+)["']/.exec(trimmed);
      if (label) out.push(`**${label[1]}**`, "");
      continue;
    }
    if (/^<[A-Z][\w.]*(\s[^>]*)?\/>$/.test(trimmed)) continue; // <Component ... />
    if (/^<\/?[A-Z][\w.]*(\s[^>]*)?>$/.test(trimmed)) continue; // <Tabs> / </Tabs>
    if (inAdmonition) l = l ? `> ${l}` : ">";
    out.push(l);
  }
  return normalizeMarkdown(out.join("\n"));
}

/** Remove a leading H1 that repeats the page title (the emitters add their own heading). */
export function stripLeadingTitle(markdown: string, title: string): string {
  const m = /^#\s+(.+)\n+/.exec(markdown);
  if (m && (m[1] as string).trim().toLowerCase() === title.trim().toLowerCase()) return markdown.slice(m[0].length);
  return markdown;
}
