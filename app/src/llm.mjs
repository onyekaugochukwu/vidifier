// OpenAI / DeepSeek client: one chat-completions call that must return a JSON object.
// Both providers expose the same OpenAI-compatible endpoint and JSON mode. Transport problems
// (network errors, 429, 5xx, empty or non-JSON content) are retried a fixed number of times.
import { config } from './config.mjs';

export class LlmError extends Error {}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const BACKOFF = [2000, 8000, 20000];

export async function callJson(providerId, messages, { maxTokens = config.llm.maxTokens } = {}) {
  const p = config.providers[providerId];
  if (!p) throw new LlmError(`unknown provider "${providerId}"`);
  if (!p.apiKey) throw new LlmError(`${p.label} has no API key configured`);

  const body = { model: p.model, messages, response_format: { type: 'json_object' }, [p.tokenParam]: maxTokens };
  if (config.llm.temperature !== null) body.temperature = config.llm.temperature;

  let lastErr;
  for (let attempt = 0; attempt <= BACKOFF.length; attempt++) {
    if (attempt) await sleep(BACKOFF[attempt - 1]);
    const t0 = Date.now();
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), config.llm.timeoutMs);
    try {
      const res = await fetch(`${p.baseUrl}/chat/completions`, {
        method: 'POST', signal: ctl.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.apiKey}` },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      if (res.status === 429 || res.status >= 500) { lastErr = new LlmError(`${p.label} HTTP ${res.status}: ${text.slice(0, 300)}`); continue; }
      if (!res.ok) throw new LlmError(`${p.label} HTTP ${res.status}: ${text.slice(0, 600)}`);   // 4xx other than 429: not retried
      const data = JSON.parse(text);
      const choice = data.choices?.[0];
      const content = choice?.message?.content?.trim();
      if (!content) { lastErr = new LlmError(`${p.label} returned empty content (finish_reason ${choice?.finish_reason})`); continue; }
      if (choice.finish_reason === 'length') throw new LlmError(`${p.label} stopped at the token limit (${maxTokens}); raise LLM_MAX_TOKENS or ask for a shorter video`);
      let json;
      try { json = JSON.parse(content); } catch { lastErr = new LlmError(`${p.label} returned text that is not valid JSON`); continue; }
      return { json, content, usage: data.usage || {}, model: data.model || p.model, provider: providerId, ms: Date.now() - t0, attempts: attempt + 1 };
    } catch (e) {
      if (e instanceof LlmError) throw e;
      lastErr = new LlmError(e.name === 'AbortError' ? `${p.label} did not answer within ${config.llm.timeoutMs / 1000}s` : `${p.label} request failed: ${e.message}`);
    } finally { clearTimeout(timer); }
  }
  throw lastErr;
}
