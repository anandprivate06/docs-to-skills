import { describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config.js";
import type { Topic } from "../src/model.js";
import { createSummarizer, heuristicSkillDescription, MAX_SKILL_DESCRIPTION } from "../src/summarize/index.js";
import { anthropic, createProvider, type LlmProvider, openAiCompatible } from "../src/summarize/llm.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const topic: Topic = {
  slug: "guides",
  title: "Guides",
  description: "Guides documentation: Install.",
  pages: [{ url: "u", path: "/guides/install", title: "Install", description: "How to install the Acme client on Node and Deno.", markdown: "## Steps\n\nRun it.", hash: "h" }],
};

describe("LLM providers (mocked fetch, no network)", () => {
  it("openai-compatible posts chat completions with a bearer key", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      jsonResponse({ choices: [{ message: { content: "Covers installing things." } }] }),
    );
    const p = openAiCompatible({ model: "m", apiKey: "sk-test", baseUrl: "http://llm.local/v1/", timeoutMs: 1000, fetchImpl });
    expect(await p.complete({ system: "s", prompt: "p", maxTokens: 10 })).toBe("Covers installing things.");
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://llm.local/v1/chat/completions");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer sk-test");
    expect(JSON.parse(init.body as string)).toMatchObject({ model: "m", messages: [{ role: "system" }, { role: "user", content: "p" }] });
  });

  it("anthropic posts to /v1/messages with x-api-key and version headers", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      jsonResponse({ content: [{ type: "text", text: "Hello." }] }),
    );
    const p = anthropic({ model: "m", apiKey: "k", timeoutMs: 1000, fetchImpl });
    expect(await p.complete({ system: "s", prompt: "p", maxTokens: 10 })).toBe("Hello.");
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(init.headers).toMatchObject({ "x-api-key": "k", "anthropic-version": "2023-06-01" });
  });

  it("errors on HTTP failures without leaking the key", async () => {
    const p = openAiCompatible({ model: "m", apiKey: "sk-secret", timeoutMs: 1000, fetchImpl: async () => jsonResponse({ error: "nope" }, 401) });
    await expect(p.complete({ system: "s", prompt: "p", maxTokens: 10 })).rejects.toThrow(/HTTP 401/);
    await expect(p.complete({ system: "s", prompt: "p", maxTokens: 10 })).rejects.not.toThrow(/sk-secret/);
  });

  it("createProvider is off by default and requires model + key when on", () => {
    const base = parseConfig({ title: "t", source: { type: "local", dir: "." } });
    expect(createProvider(base.summarize, {})).toBeUndefined();
    expect(() => createProvider({ ...base.summarize, provider: "anthropic" }, {})).toThrow(/model/);
    expect(() => createProvider({ ...base.summarize, provider: "anthropic", model: "m" }, {})).toThrow(/ANTHROPIC_API_KEY/);
    expect(createProvider({ ...base.summarize, provider: "anthropic", model: "m" }, { ANTHROPIC_API_KEY: "k" })?.name).toBe("anthropic");
    // local OpenAI-compatible servers may run without a key
    expect(createProvider({ ...base.summarize, provider: "openai-compatible", model: "m", baseUrl: "http://localhost:11434/v1" }, {})?.name).toBe(
      "openai-compatible",
    );
  });
});

describe("summarizer", () => {
  it("defaults to heuristic descriptions within the Agent Skills limit", async () => {
    const s = createSummarizer({ cache: {}, maxInputChars: 5000 });
    const d = await s.skillDescription("Acme", undefined, [topic]);
    expect(d).toContain("How to install the Acme client on Node and Deno.");
    expect(d).toContain("Use when answering questions about or writing code with Acme, including: Guides.");
    expect(d.length).toBeLessThanOrEqual(MAX_SKILL_DESCRIPTION);
    expect(s.calls).toBe(0);
    const long = heuristicSkillDescription("X", "y ".repeat(2000), [topic]);
    expect(long.length).toBeLessThanOrEqual(MAX_SKILL_DESCRIPTION);
  });

  it("uses the LLM, sanitises output and caches by input", async () => {
    const complete = vi.fn(async () => '"Acme docs: <install>, configure and call the API. Use for Acme questions."');
    const provider: LlmProvider = { name: "mock", complete };
    const cache = {};
    const s = createSummarizer({ provider, cache, maxInputChars: 5000 });
    const d = await s.skillDescription("Acme", "Summary", [topic]);
    expect(d).toBe("Acme docs: install, configure and call the API. Use for Acme questions.");
    await s.skillDescription("Acme", "Summary", [topic]);
    expect(complete).toHaveBeenCalledTimes(1);
    const s2 = createSummarizer({ provider, cache, maxInputChars: 5000 });
    await s2.skillDescription("Acme", "Summary", [topic]);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(Object.keys(s2.usedCache())).toHaveLength(1);
  });

  it("falls back to the heuristic when the LLM fails", async () => {
    const warn = vi.fn();
    const provider: LlmProvider = { name: "mock", complete: async () => Promise.reject(new Error("boom")) };
    const s = createSummarizer({ provider, cache: {}, maxInputChars: 5000, log: { info: () => {}, debug: () => {}, warn } });
    expect(await s.topicDescription(topic)).toBe(topic.description);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("boom"));
  });
});
