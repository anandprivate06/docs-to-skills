import type { Config } from "../config.js";

/** Minimal provider-agnostic text completion interface. */
export interface LlmProvider {
  readonly name: string;
  complete(req: { system: string; prompt: string; maxTokens: number }): Promise<string>;
}

export class LlmError extends Error {
  override name = "LlmError";
}

interface ProviderOptions {
  model: string;
  apiKey: string;
  baseUrl?: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

async function postJson(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  timeoutMs: number,
): Promise<unknown> {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) {
    // Never echo request headers (they contain the key); the response body is safe to show truncated.
    throw new LlmError(`LLM request failed: HTTP ${res.status} ${text.slice(0, 300)}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new LlmError("LLM response was not JSON");
  }
}

/** Any OpenAI-compatible Chat Completions endpoint (OpenAI, Azure-compatible gateways, Ollama, vLLM, OpenRouter...). */
export function openAiCompatible(opts: ProviderOptions): LlmProvider {
  const base = (opts.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");
  const f = opts.fetchImpl ?? globalThis.fetch;
  return {
    name: "openai-compatible",
    async complete({ system, prompt, maxTokens }) {
      const data = (await postJson(
        f,
        `${base}/chat/completions`,
        opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {},
        {
          model: opts.model,
          max_tokens: maxTokens,
          temperature: 0.2,
          messages: [
            { role: "system", content: system },
            { role: "user", content: prompt },
          ],
        },
        opts.timeoutMs,
      )) as { choices?: { message?: { content?: unknown } }[] };
      const content = data.choices?.[0]?.message?.content;
      if (typeof content !== "string") throw new LlmError("unexpected response shape (choices[0].message.content)");
      return content;
    },
  };
}

/** Anthropic Messages API. */
export function anthropic(opts: ProviderOptions): LlmProvider {
  const base = (opts.baseUrl ?? "https://api.anthropic.com").replace(/\/+$/, "");
  const f = opts.fetchImpl ?? globalThis.fetch;
  return {
    name: "anthropic",
    async complete({ system, prompt, maxTokens }) {
      const data = (await postJson(
        f,
        `${base}/v1/messages`,
        { "x-api-key": opts.apiKey, "anthropic-version": "2023-06-01" },
        { model: opts.model, max_tokens: maxTokens, system, messages: [{ role: "user", content: prompt }] },
        opts.timeoutMs,
      )) as { content?: { type?: string; text?: unknown }[] };
      const text = data.content?.find((c) => c.type === "text")?.text;
      if (typeof text !== "string") throw new LlmError("unexpected response shape (content[].text)");
      return text;
    },
  };
}

/** Build the configured provider, or undefined when summarisation is off. */
export function createProvider(
  cfg: Config["summarize"],
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl?: typeof fetch,
): LlmProvider | undefined {
  if (cfg.provider === "none") return undefined;
  if (!cfg.model) throw new LlmError(`summarize.model is required when summarize.provider is "${cfg.provider}"`);
  const keyEnv = cfg.apiKeyEnv ?? (cfg.provider === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY");
  const apiKey = env[keyEnv] ?? "";
  // Local OpenAI-compatible servers (e.g. Ollama) may not need a key.
  if (!apiKey && cfg.provider === "anthropic") throw new LlmError(`environment variable ${keyEnv} is not set`);
  if (!apiKey && !cfg.baseUrl) throw new LlmError(`environment variable ${keyEnv} is not set`);
  const opts: ProviderOptions = { model: cfg.model, apiKey, baseUrl: cfg.baseUrl, timeoutMs: cfg.timeoutMs, fetchImpl };
  return cfg.provider === "anthropic" ? anthropic(opts) : openAiCompatible(opts);
}
