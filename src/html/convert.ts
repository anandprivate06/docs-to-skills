import { type AnyNode, type Element, isTag, isText } from "domhandler";
import { textContent } from "./dom.js";

/**
 * HTML → Markdown converter tuned for documentation pages:
 * keeps headings, code blocks (with language), tables (GFM), lists, quotes, links and images with alt text;
 * drops everything presentational.
 */

const BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "body", "center", "dd", "details", "dialog", "div", "dl", "dt",
  "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup",
  "hr", "html", "li", "main", "menu", "nav", "ol", "p", "pre", "section", "summary", "table", "tbody", "td",
  "tfoot", "th", "thead", "tr", "ul", "caption",
]);

const SKIP_TAGS = new Set(["script", "style", "noscript", "template", "head", "meta", "link", "title", "svg", "canvas"]);

const LINE_NUMBER_CLASSES = /(^|\s)(line-?numbers?|linenos?|lineno|gutter|code-line-number|line-number-anchor)(\s|$)/i;

export interface ConvertOptions {
  /** Base URL used to resolve relative links and images. */
  baseUrl?: string;
}

interface Ctx {
  baseUrl?: string;
}

export function htmlToMarkdown(nodes: AnyNode[], opts: ConvertOptions = {}): string {
  const ctx: Ctx = { baseUrl: opts.baseUrl };
  const blocks = renderBlocks(nodes, ctx);
  return normalizeMarkdown(blocks.join("\n\n"));
}

/** Tidy blank lines and trailing spaces outside fenced code blocks. */
export function normalizeMarkdown(md: string): string {
  const lines = md.split("\n");
  const out: string[] = [];
  let fence: string | null = null;
  let blank = 0;
  for (const line of lines) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence === null && fenceMatch) {
      fence = fenceMatch[1] as string;
      blank = 0;
      out.push(line.trimEnd());
      continue;
    }
    if (fence !== null) {
      out.push(line);
      if (fenceMatch && (fenceMatch[1] as string).startsWith(fence[0] as string) && (fenceMatch[1] as string).length >= fence.length && line.trim() === fenceMatch[1]) {
        fence = null;
      }
      continue;
    }
    const t = line.trimEnd();
    if (t === "") {
      blank++;
      if (blank > 1) continue;
    } else {
      blank = 0;
    }
    out.push(t);
  }
  return out.join("\n").replace(/^\n+/, "").replace(/\n+$/, "") + "\n";
}

function isBlock(node: AnyNode): boolean {
  return isTag(node) && BLOCK_TAGS.has(node.name.toLowerCase());
}

function resolveUrl(href: string, ctx: Ctx): string {
  if (!ctx.baseUrl) return href;
  try {
    return new URL(href, ctx.baseUrl).toString();
  } catch {
    return href;
  }
}

/** Render a list of sibling nodes as Markdown blocks, grouping runs of inline content into paragraphs. */
function renderBlocks(nodes: AnyNode[], ctx: Ctx): string[] {
  const blocks: string[] = [];
  let inline: AnyNode[] = [];
  const flush = () => {
    if (inline.length === 0) return;
    const text = renderInline(inline, ctx).trim();
    if (text) blocks.push(text);
    inline = [];
  };
  for (const node of nodes) {
    if (isTag(node) && SKIP_TAGS.has(node.name.toLowerCase())) continue;
    if (isBlock(node)) {
      flush();
      blocks.push(...renderBlockElement(node as Element, ctx));
    } else {
      inline.push(node);
    }
  }
  flush();
  return blocks.filter((b) => b.trim() !== "");
}

function renderBlockElement(el: Element, ctx: Ctx): string[] {
  const tag = el.name.toLowerCase();
  switch (tag) {
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6": {
      const level = Number(tag[1]);
      const text = cleanHeading(renderInline(el.children, ctx));
      return text ? [`${"#".repeat(level)} ${text}`] : [];
    }
    case "p":
    case "summary":
    case "dt":
    case "caption":
    case "figcaption": {
      const text = renderInline(el.children, ctx).trim();
      if (!text) return [];
      if (tag === "summary" || tag === "dt") return [`**${text}**`];
      return [text];
    }
    case "pre":
      return [renderPre(el)];
    case "ul":
    case "ol":
    case "menu":
      return [renderList(el, ctx)];
    case "blockquote": {
      const inner = renderBlocks(el.children, ctx).join("\n\n");
      return inner ? [inner.split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n")] : [];
    }
    case "hr":
      return ["---"];
    case "table":
      return [renderTable(el, ctx)];
    default:
      // Generic container (div, section, li-less dd, figure, details...)
      return renderBlocks(el.children, ctx);
  }
}

function cleanHeading(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .replace(/\s*(?:[#¶§]|🔗|Permalink|Direct link to.*)\s*$/u, "")
    .trim();
}

function longestRun(text: string, ch: string): number {
  let max = 0;
  let cur = 0;
  for (const c of text) {
    if (c === ch) {
      cur++;
      if (cur > max) max = cur;
    } else cur = 0;
  }
  return max;
}

function detectLanguage(el: Element): string {
  const candidates: Element[] = [el];
  const code = el.children.find((c): c is Element => isTag(c) && c.name.toLowerCase() === "code");
  if (code) candidates.unshift(code);
  for (const c of candidates) {
    const data = c.attribs["data-language"] ?? c.attribs["data-lang"];
    if (data) return data.toLowerCase();
    const cls = c.attribs.class ?? "";
    const m =
      /(?:^|\s)(?:language|lang)-([\w+#.-]+)/.exec(cls) ??
      /(?:^|\s)highlight-(?:source-)?([\w+#.-]+)/.exec(cls) ??
      /brush:\s*([\w+#.-]+)/.exec(cls);
    if (m && m[1] && m[1] !== "none" && m[1] !== "text" && m[1] !== "default") return m[1].toLowerCase();
  }
  // Parent wrappers like <div class="language-ts highlighter-rouge"><pre>
  const parent = el.parent;
  if (parent && isTag(parent)) {
    const m = /(?:^|\s)(?:language|lang)-([\w+#.-]+)/.exec(parent.attribs.class ?? "");
    if (m && m[1]) return m[1].toLowerCase();
  }
  return "";
}

/** Text of a code block, keeping line breaks from <br> and per-line block wrappers, dropping line numbers. */
function preText(node: AnyNode): string {
  if (isText(node)) return node.data;
  if (!isTag(node)) return "";
  const tag = node.name.toLowerCase();
  if (tag === "br") return "\n";
  if (LINE_NUMBER_CLASSES.test(node.attribs.class ?? "")) return "";
  if (node.attribs["aria-hidden"] === "true" || node.attribs["data-line-number"] !== undefined) return "";
  if (tag === "button" || SKIP_TAGS.has(tag)) return "";
  const inner = node.children.map(preText).join("");
  if (tag === "div" || tag === "p" || tag === "tr") return inner.endsWith("\n") ? inner : `${inner}\n`;
  return inner;
}

function renderPre(el: Element): string {
  const lang = detectLanguage(el);
  const code = preText(el).replace(/\r\n?/g, "\n").replace(/^\n+/, "").replace(/\s+$/, "");
  const fence = "`".repeat(Math.max(3, longestRun(code, "`") + 1));
  return `${fence}${lang}\n${code}\n${fence}`;
}

function renderList(el: Element, ctx: Ctx): string {
  const ordered = el.name.toLowerCase() === "ol";
  let n = Number(el.attribs.start ?? "1");
  if (!Number.isFinite(n)) n = 1;
  const items: string[] = [];
  for (const child of el.children) {
    if (!isTag(child)) continue;
    const isItem = child.name.toLowerCase() === "li";
    const blocks = isItem ? renderBlocks(child.children, ctx) : renderBlockElement(child, ctx);
    if (blocks.length === 0) continue;
    const marker = ordered ? `${n}. ` : "- ";
    if (isItem) n++;
    const indent = " ".repeat(marker.length);
    let body = "";
    blocks.forEach((b, i) => {
      const lines = b.split("\n");
      const text = lines.map((l, j) => (i === 0 && j === 0 ? marker + l : l ? indent + l : "")).join("\n");
      // A nested list directly after the item's text stays tight.
      if (i > 0) body += /^(?:[-*+]|\d+\.)\s/.test(b) ? "\n" : "\n\n";
      body += text;
    });
    items.push(body);
  }
  // Tight list unless an item spans multiple blocks.
  const loose = items.some((i) => /\n\n/.test(i));
  return items.join(loose ? "\n\n" : "\n");
}

function renderTable(el: Element, ctx: Ctx): string {
  const rows: { cells: string[]; header: boolean }[] = [];
  const collect = (nodes: AnyNode[], inHead: boolean) => {
    for (const n of nodes) {
      if (!isTag(n)) continue;
      const tag = n.name.toLowerCase();
      if (tag === "thead") collect(n.children, true);
      else if (tag === "tbody" || tag === "tfoot") collect(n.children, false);
      else if (tag === "tr") {
        const cells: string[] = [];
        let header = inHead;
        for (const c of n.children) {
          if (!isTag(c)) continue;
          const ctag = c.name.toLowerCase();
          if (ctag !== "td" && ctag !== "th") continue;
          if (ctag === "th" && inHead) header = true;
          const text = renderCell(c, ctx);
          const span = Math.min(Math.max(Number(c.attribs.colspan ?? "1") || 1, 1), 20);
          cells.push(text);
          for (let i = 1; i < span; i++) cells.push("");
        }
        if (cells.length > 0) rows.push({ cells, header });
      }
    }
  };
  collect(el.children, false);
  if (rows.length === 0) return "";
  // If no explicit header, use a first row made only of <th>, else the first row.
  let headerIdx = rows.findIndex((r) => r.header);
  if (headerIdx === -1) headerIdx = 0;
  const header = rows[headerIdx] as { cells: string[] };
  const body = rows.filter((_, i) => i !== headerIdx);
  const width = Math.max(...rows.map((r) => r.cells.length));
  const pad = (cells: string[]) => [...cells, ...Array(width - cells.length).fill("")];
  const line = (cells: string[]) => `| ${pad(cells).join(" | ")} |`;
  const caption = el.children.find((c): c is Element => isTag(c) && c.name.toLowerCase() === "caption");
  const out = [line(header.cells), `| ${Array(width).fill("---").join(" | ")} |`, ...body.map((r) => line(r.cells))];
  if (caption) {
    const cap = renderInline(caption.children, ctx).trim();
    if (cap) out.unshift(`**${cap}**`, "");
  }
  return out.join("\n");
}

function renderCell(cell: Element, ctx: Ctx): string {
  // Cells may contain blocks (lists, code); flatten them to a single line.
  const parts: string[] = [];
  for (const n of cell.children) {
    if (isTag(n) && n.name.toLowerCase() === "pre") {
      const code = preText(n).trim().replace(/\s*\n\s*/g, " ");
      parts.push(inlineCode(code));
    } else if (isBlock(n)) {
      parts.push(renderBlocks([n], ctx).join(" "));
    } else {
      parts.push(renderInline([n], ctx));
    }
  }
  return parts
    .join(" ")
    .replace(/\s*\n\s*/g, " ")
    .replace(/\|/g, "\\|")
    .replace(/\s+/g, " ")
    .trim();
}

function inlineCode(text: string): string {
  if (!text) return "";
  const ticks = "`".repeat(longestRun(text, "`") + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${ticks}${pad}${text}${pad}${ticks}`;
}

function wrap(marker: string, inner: string): string {
  const t = inner.trim();
  if (!t) return inner;
  const lead = inner.startsWith(" ") ? " " : "";
  const trail = inner.endsWith(" ") ? " " : "";
  return `${lead}${marker}${t}${marker}${trail}`;
}

function renderInline(nodes: AnyNode[], ctx: Ctx): string {
  let out = "";
  for (const node of nodes) out += renderInlineNode(node, ctx);
  // Collapse whitespace except explicit line breaks.
  return out
    .split("\n")
    .map((l) => l.replace(/[ \t\f\v\u00a0]+/g, " "))
    .join("\n")
    .replace(/ *\n */g, "\n");
}

function renderInlineNode(node: AnyNode, ctx: Ctx): string {
  if (isText(node)) return node.data.replace(/[\r\n\t]+/g, " ");
  if (!isTag(node)) return "";
  const tag = node.name.toLowerCase();
  if (SKIP_TAGS.has(tag)) return "";
  switch (tag) {
    case "br":
      return "\n";
    case "strong":
    case "b":
      return wrap("**", renderInline(node.children, ctx));
    case "em":
    case "i":
      return wrap("*", renderInline(node.children, ctx));
    case "del":
    case "s":
    case "strike":
      return wrap("~~", renderInline(node.children, ctx));
    case "code":
    case "kbd":
    case "samp":
    case "tt":
      return inlineCode(textContent(node).replace(/\s+/g, " ").trim());
    case "a": {
      const text = renderInline(node.children, ctx).trim();
      const href = node.attribs.href?.trim();
      if (!text) return "";
      if (!href || href.startsWith("#") || /^javascript:/i.test(href)) return text;
      return `[${text.replace(/\n/g, " ")}](${resolveUrl(href, ctx).replace(/ /g, "%20").replace(/\)/g, "%29")})`;
    }
    case "img": {
      const alt = (node.attribs.alt ?? "").replace(/\s+/g, " ").trim();
      const src = node.attribs.src?.trim();
      if (!alt) return "";
      if (!src || src.startsWith("data:")) return alt;
      return `![${alt}](${resolveUrl(src, ctx).replace(/ /g, "%20")})`;
    }
    case "input":
      if (node.attribs.type === "checkbox") return node.attribs.checked !== undefined ? "[x] " : "[ ] ";
      return "";
    case "button":
    case "select":
    case "textarea":
      return "";
    default:
      if (isBlock(node)) return ` ${renderBlocks([node], ctx).join(" ")} `;
      return renderInline(node.children, ctx);
  }
}
