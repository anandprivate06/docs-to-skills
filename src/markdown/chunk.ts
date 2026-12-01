import type { Chunk } from "../model.js";
import { sha256 } from "../util.js";

interface Line {
  text: string;
  inFence: boolean;
}

function markFences(md: string): Line[] {
  const out: Line[] = [];
  let fence: string | null = null;
  for (const text of md.split("\n")) {
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(text);
    if (fence === null && m) {
      fence = m[1] as string;
      out.push({ text, inFence: true });
      continue;
    }
    if (fence !== null) {
      out.push({ text, inFence: true });
      if (m && (m[1] as string)[0] === fence[0] && (m[1] as string).length >= fence.length && text.trim() === m[1]) fence = null;
      continue;
    }
    out.push({ text, inFence: false });
  }
  return out;
}

/** ATX heading level of a line outside code fences, or 0. */
export function headingLevel(line: string): number {
  const m = /^(#{1,6})\s+\S/.exec(line);
  return m ? (m[1] as string).length : 0;
}

export function headingText(line: string): string {
  return line.replace(/^#{1,6}\s+/, "").replace(/\s+#+\s*$/, "").trim();
}

/** Split a long section on blank lines (never inside code fences) so each piece is <= maxChars when possible. */
export function splitOversized(markdown: string, maxChars: number): string[] {
  if (markdown.length <= maxChars) return [markdown];
  const lines = markFences(markdown);
  const paragraphs: string[] = [];
  let cur: string[] = [];
  for (const l of lines) {
    if (!l.inFence && l.text.trim() === "" && cur.length > 0) {
      paragraphs.push(cur.join("\n"));
      cur = [];
    } else if (!(l.text.trim() === "" && cur.length === 0 && !l.inFence)) {
      cur.push(l.text);
    }
  }
  if (cur.length > 0) paragraphs.push(cur.join("\n"));

  const pieces: string[] = [];
  let buf = "";
  for (const p of paragraphs) {
    if (buf && buf.length + p.length + 2 > maxChars) {
      pieces.push(buf);
      buf = "";
    }
    buf = buf ? `${buf}\n\n${p}` : p;
  }
  if (buf) pieces.push(buf);
  return pieces;
}

/**
 * Split a page into heading-delimited chunks (up to `maxHeadingLevel`), fence-aware.
 * Each chunk carries its heading trail so it can be understood out of context.
 */
export function chunkMarkdown(pageUrl: string, markdown: string, opts: { maxHeadingLevel: number; maxChars: number }): Chunk[] {
  const lines = markFences(markdown);
  const sections: { headings: string[]; lines: string[] }[] = [];
  const trail: string[] = [];
  let current: { headings: string[]; lines: string[] } = { headings: [], lines: [] };
  sections.push(current);

  for (const l of lines) {
    const level = l.inFence ? 0 : headingLevel(l.text);
    if (level > 0 && level <= opts.maxHeadingLevel) {
      trail.length = level - 1;
      trail[level - 1] = headingText(l.text);
      current = { headings: trail.filter((h) => h !== undefined), lines: [l.text] };
      sections.push(current);
    } else {
      current.lines.push(l.text);
    }
  }

  const chunks: Chunk[] = [];
  for (const s of sections) {
    const md = s.lines.join("\n").trim();
    if (!md) continue;
    // Skip sections that are only a heading line with no content.
    for (const piece of splitOversized(md, opts.maxChars)) {
      chunks.push({ pageUrl, headings: s.headings, markdown: piece, hash: sha256(normalizeForHash(piece)) });
    }
  }
  return chunks;
}

/** Hash-normalisation: ignore whitespace differences. */
export function normalizeForHash(md: string): string {
  return md.replace(/\s+/g, " ").trim().toLowerCase();
}

/** Headings (outside fences) of a markdown document, with levels. */
export function listHeadings(markdown: string): { level: number; text: string }[] {
  return markFences(markdown)
    .filter((l) => !l.inFence && headingLevel(l.text) > 0)
    .map((l) => ({ level: headingLevel(l.text), text: headingText(l.text) }));
}

/** First prose paragraph (not a heading, list, table, quote, code or image). */
export function firstParagraph(markdown: string): string {
  const lines = markFences(markdown);
  const para: string[] = [];
  for (const l of lines) {
    if (l.inFence) {
      if (para.length) break;
      continue;
    }
    const t = l.text.trim();
    if (t === "") {
      if (para.length) break;
      continue;
    }
    if (/^(#{1,6}\s|[-*+]\s|\d+\.\s|\||>|!\[|---|<)/.test(t)) {
      if (para.length) break;
      continue;
    }
    para.push(t);
  }
  return para
    .join(" ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
