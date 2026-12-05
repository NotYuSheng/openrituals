/**
 * The model behind ritual assistance (#145): any OpenAI-compatible chat endpoint (OpenAI,
 * Azure, vLLM, Ollama, LM Studio…) or Anthropic's Messages API, over plain HTTP. Configured
 * per instance from the environment; off when unset.
 */
export interface LlmMessage {
  role: "system" | "user";
  content: string;
}

export interface Llm {
  readonly model: string;
  /** The model's reply, as text. Throws on failure or timeout. */
  complete(messages: LlmMessage[], opts?: { maxTokens?: number }): Promise<string>;
}

export interface LlmConfig {
  provider: "openai" | "anthropic";
  baseUrl: string;
  apiKey: string | null;
  model: string;
  timeoutMs: number;
}

export class HttpLlm implements Llm {
  constructor(
    private readonly config: LlmConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  get model() {
    return this.config.model;
  }

  async complete(messages: LlmMessage[], opts: { maxTokens?: number } = {}) {
    const { provider, baseUrl, apiKey, model, timeoutMs } = this.config;
    const base = baseUrl.replace(/\/+$/, "");
    // Room for reasoning models, which think (and spend tokens) before they answer.
    const maxTokens = opts.maxTokens ?? 4000;
    const signal = AbortSignal.timeout(timeoutMs);
    if (provider === "anthropic") {
      const system = messages
        .filter((m) => m.role === "system")
        .map((m) => m.content)
        .join("\n\n");
      const res = await this.fetchImpl(`${base}/messages`, {
        method: "POST",
        signal,
        headers: {
          "content-type": "application/json",
          "anthropic-version": "2023-06-01",
          ...(apiKey && { "x-api-key": apiKey }),
        },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          system,
          messages: messages.filter((m) => m.role === "user"),
        }),
      });
      if (!res.ok) throw new Error(`The model answered ${res.status}`);
      const body = (await res.json()) as { content?: { type: string; text?: string }[] };
      return (body.content ?? []).map((c) => c.text ?? "").join("");
    }
    const res = await this.fetchImpl(`${base}/chat/completions`, {
      method: "POST",
      signal,
      headers: {
        "content-type": "application/json",
        ...(apiKey && { authorization: `Bearer ${apiKey}` }),
      },
      body: JSON.stringify({ model, messages, max_tokens: maxTokens, temperature: 0.3 }),
    });
    if (!res.ok) throw new Error(`The model answered ${res.status}`);
    const body = (await res.json()) as {
      choices?: { message?: { content?: string | null; reasoning_content?: string | null } }[];
    };
    return body.choices?.[0]?.message?.content ?? "";
  }
}

/**
 * The first JSON object in a reply that parses. Models wrap JSON in prose, ``` fences or
 * thinking, so each "{" is tried as a start, read to its balanced "}" (strings respected).
 */
export function jsonIn(text: string): unknown {
  const clean = text.replace(/<think>[\s\S]*?<\/think>/g, "");
  for (let start = clean.indexOf("{"); start >= 0; start = clean.indexOf("{", start + 1)) {
    let depth = 0;
    let inString = false;
    for (let i = start; i < clean.length; i++) {
      const ch = clean[i];
      if (inString) {
        if (ch === "\\") i++;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth++;
      else if (ch === "}" && --depth === 0) {
        try {
          return JSON.parse(clean.slice(start, i + 1));
        } catch {
          break; // not valid JSON from here: try the next "{"
        }
      }
    }
  }
  throw new Error("The model's answer had no JSON in it");
}
