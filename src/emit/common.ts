import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { normalizeMarkdown } from "../html/convert.js";
import { chunkMarkdown, splitOversized } from "../markdown/chunk.js";
import type { Page, Topic } from "../model.js";

export interface OutputFile {
  /** Path relative to outDir, with forward slashes. */
  path: string;
  content: string;
}

/** Shift ATX headings outside code fences by `by` levels (capped at h6). */
export function shiftHeadings(markdown: string, by: number): string {
  if (by === 0) return markdown;
  let fence: string | null = null;
  return markdown
    .split("\n")
    .map((line) => {
      const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
      if (fence === null && f) {
        fence = f[1] as string;
        return line;
      }
      if (fence !== null) {
        if (f && (f[1] as string)[0] === fence[0] && line.trim() === f[1]) fence = null;
        return line;
      }
      const m = /^(#{1,6})(\s+.*)$/.exec(line);
      if (!m) return line;
      const level = Math.min(6, Math.max(1, (m[1] as string).length + by));
      return `${"#".repeat(level)}${m[2]}`;
    })
    .join("\n");
}

export function bytes(s: string): number {
  return Buffer.byteLength(s, "utf8");
}

/** A page or a slice of a page that fits a size budget. */
export interface Unit {
  title: string;
  url: string;
  markdown: string;
  /** 1-based part number when a page had to be split. */
  part?: number;
}

const UNIT_OVERHEAD = 200;

/** Break pages into units no larger than `budget` bytes (splitting big pages by headings, then paragraphs). */
export function pagesToUnits(pages: Page[], budget: number): Unit[] {
  const units: Unit[] = [];
  const limit = Math.max(200, budget - UNIT_OVERHEAD);
  for (const p of pages) {
    if (bytes(p.markdown) <= limit) {
      // `part` is always present so templates never fall back to an outer `part` variable.
      units.push({ title: p.title, url: p.url, markdown: p.markdown, part: undefined });
      continue;
    }
    const pieces: string[] = [];
    let buf = "";
    for (const c of chunkMarkdown(p.url, p.markdown, { maxHeadingLevel: 6, maxChars: limit })) {
      for (const piece of splitOversized(c.markdown, limit)) {
        if (buf && bytes(buf) + bytes(piece) + 2 > limit) {
          pieces.push(buf);
          buf = "";
        }
        buf = buf ? `${buf}\n\n${piece}` : piece;
      }
    }
    if (buf) pieces.push(buf);
    pieces.forEach((markdown, i) =>
      units.push({ title: p.title, url: p.url, markdown, part: pieces.length > 1 ? i + 1 : undefined }),
    );
  }
  return units;
}

/** Greedily pack units into groups whose total size stays under `budget`. */
export function packUnits(units: Unit[], budget: number): Unit[][] {
  const groups: Unit[][] = [];
  let cur: Unit[] = [];
  let size = 0;
  for (const u of units) {
    const s = bytes(u.markdown) + UNIT_OVERHEAD;
    if (cur.length > 0 && size + s > budget) {
      groups.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(u);
    size += s;
  }
  if (cur.length > 0) groups.push(cur);
  return groups;
}

/** Split a topic into budget-sized parts. Returns at least one part. */
export function splitTopic(topic: Topic, budget: number, headingShift: number): Unit[][] {
  const shifted = topic.pages.map((p) => ({ ...p, markdown: shiftHeadings(p.markdown, headingShift) }));
  const parts = packUnits(pagesToUnits(shifted, budget), budget);
  return parts.length > 0 ? parts : [[]];
}

/** Resolve an inline or file template, falling back to the built-in default. */
export async function loadTemplate(
  inline: string | undefined,
  file: string | undefined,
  baseDir: string,
  fallback: string,
): Promise<string> {
  if (inline !== undefined) return inline;
  if (file !== undefined) return readFile(resolve(baseDir, file), "utf8");
  return fallback;
}

/** Collapse blank-line runs outside code fences and end with exactly one newline. */
export function finalize(text: string): string {
  return normalizeMarkdown(text);
}
