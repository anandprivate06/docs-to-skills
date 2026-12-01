import type { Page, Topic } from "../model.js";
import { firstParagraph, listHeadings } from "../markdown/chunk.js";
import { type Logger, sha256, silentLogger, truncate } from "../util.js";
import type { LlmProvider } from "./llm.js";

/** Agent Skills spec limit for `description`. */
export const MAX_SKILL_DESCRIPTION = 1024;

export interface SummaryCache {
  [inputHash: string]: string;
}

/** Make text safe for a one-line front matter description. */
export function cleanDescription(text: string, max: number): string {
  return truncate(
    text
      .replace(/^["'`]+|["'`]+$/g, "")
      .replace(/[<>]/g, "")
      .replace(/^(description|summary)\s*:\s*/i, ""),
    max,
  );
}

/** Default (no-LLM) skill description: summary or first paragraph, plus the topic list as triggers. */
export function heuristicSkillDescription(title: string, summary: string | undefined, topics: Topic[]): string {
  const lead =
    summary?.trim() ||
    topics.flatMap((t) => t.pages).map((p) => p.description || firstParagraph(p.markdown)).find((d) => d.length > 20) ||
    `Documentation for ${title}.`;
  const leadSentence = /[.!?]$/.test(lead.trim()) ? lead.trim() : `${lead.trim()}.`;
  const topicList = topics.map((t) => t.title).join(", ");
  return cleanDescription(
    `${leadSentence} Use when answering questions about or writing code with ${title}${topicList ? `, including: ${topicList}` : ""}.`,
    MAX_SKILL_DESCRIPTION,
  );
}

function outline(pages: Page[], maxChars: number): string {
  const parts: string[] = [];
  let size = 0;
  for (const p of pages) {
    const heads = listHeadings(p.markdown)
      .filter((h) => h.level <= 3)
      .map((h) => h.text)
      .slice(0, 12);
    const entry = `- ${p.title}: ${truncate(p.description || firstParagraph(p.markdown), 200)}${heads.length ? ` [sections: ${heads.join("; ")}]` : ""}`;
    if (size + entry.length > maxChars) break;
    parts.push(entry);
    size += entry.length + 1;
  }
  return parts.join("\n");
}

const SYSTEM =
  "You write concise descriptions for AI-assistant context files generated from documentation. " +
  "Reply with plain text only: no markdown, no quotes, no preamble.";

export interface Summarizer {
  skillDescription(title: string, summary: string | undefined, topics: Topic[]): Promise<string>;
  topicDescription(topic: Topic): Promise<string>;
  /** Number of LLM calls made (cache misses). */
  readonly calls: number;
  /** Cache entries read or written during this run. */
  usedCache(): SummaryCache;
}

/**
 * Summariser that uses headings and first paragraphs by default, and an LLM when one is configured.
 * LLM answers are cached by a hash of their input so unchanged docs never trigger new calls.
 * Any LLM failure falls back to the heuristic text.
 */
export function createSummarizer(opts: {
  provider?: LlmProvider;
  cache: SummaryCache;
  maxInputChars: number;
  log?: Logger;
}): Summarizer {
  const log = opts.log ?? silentLogger;
  let calls = 0;
  const used: SummaryCache = {};
  const ask = async (prompt: string, fallback: string, max: number): Promise<string> => {
    if (!opts.provider) return fallback;
    const key = sha256(`${opts.provider.name}\n${prompt}`);
    const hit = opts.cache[key];
    if (hit) {
      used[key] = hit;
      return hit;
    }
    try {
      calls++;
      const out = cleanDescription(await opts.provider.complete({ system: SYSTEM, prompt, maxTokens: 400 }), max);
      if (out.length < 20) throw new Error("description too short");
      opts.cache[key] = out;
      used[key] = out;
      return out;
    } catch (err) {
      log.warn(`LLM summarisation failed, using heuristic description: ${(err as Error).message}`);
      return fallback;
    }
  };
  return {
    get calls() {
      return calls;
    },
    usedCache: () => ({ ...used }),
    async skillDescription(title, summary, topics) {
      const fallback = heuristicSkillDescription(title, summary, topics);
      const topicOutline = topics
        .map((t) => `## ${t.title}\n${outline(t.pages, Math.floor(opts.maxInputChars / Math.max(1, topics.length)))}`)
        .join("\n\n");
      const prompt = (
        `Write a description (max 900 characters, 2-4 sentences) for an AI skill that contains the documentation of "${title}". ` +
        `Say what the docs cover and when the assistant should use the skill; include concrete keywords (APIs, features, commands).\n\n` +
        (summary ? `Project summary: ${summary}\n\n` : "") +
        `Topics:\n${topicOutline}`
      ).slice(0, opts.maxInputChars);
      return ask(prompt, fallback, MAX_SKILL_DESCRIPTION);
    },
    async topicDescription(topic) {
      const prompt = (
        `Write one sentence (max 250 characters) describing what this section of the documentation covers, ` +
        `so an assistant can decide whether to open it.\n\nSection: ${topic.title}\n${outline(topic.pages, opts.maxInputChars)}`
      ).slice(0, opts.maxInputChars);
      return ask(prompt, topic.description, 300);
    },
  };
}
