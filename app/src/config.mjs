// Configuration comes from environment variables (see .env.example), read once at startup.
// AI keys, models and the default AI can also be set on the AI keys page; those win.
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
// Keys, models and the default AI chosen on the AI keys page (aikeys.mjs fills these in). They win over .env.
export const overrides = { keys: {}, models: {}, defaultProvider: null };
const provider = (id, p) => ({
  ...p,
  get apiKey() { return overrides.keys[id] || p.envKey; },
  get model() { return overrides.models[id] || p.envModel; },
});

const int = (v, d) => (v === undefined || v === '' ? d : parseInt(v, 10));

export const config = {
  port: int(env.PORT, 8080),
  dataDir: resolve(env.VIDIFIER_DATA || '/data'),
  appRoot: APP_ROOT,
  publicDir: join(APP_ROOT, 'public'),
  // the renderer's validation code, schema, themes and examples (copied into the image)
  rendererDir: resolve(env.RENDERER_DIR || join(APP_ROOT, '..', 'renderer')),

  auth: {
    user: env.APP_USER || 'admin',
    password: env.APP_PASSWORD || '',
    disabled: env.ALLOW_NO_AUTH === 'true',
  },

  get defaultProvider() { return overrides.defaultProvider || (env.LLM_PROVIDER || 'openai').toLowerCase(); },
  providers: {
    openai: provider('openai', {
      label: 'OpenAI',
      baseUrl: (env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
      envKey: env.OPENAI_API_KEY || '',
      envModel: env.OPENAI_MODEL || 'gpt-5.6',
      tokenParam: 'max_completion_tokens',
    }),
    deepseek: provider('deepseek', {
      label: 'DeepSeek',
      baseUrl: (env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, ''),
      envKey: env.DEEPSEEK_API_KEY || '',
      envModel: env.DEEPSEEK_MODEL || 'deepseek-v4-pro',
      tokenParam: 'max_tokens',
    }),
  },
  llm: {
    maxTokens: int(env.LLM_MAX_TOKENS, 16000),
    timeoutMs: int(env.LLM_TIMEOUT_SECONDS, 300) * 1000,
    temperature: env.LLM_TEMPERATURE === undefined || env.LLM_TEMPERATURE === '' ? null : Number(env.LLM_TEMPERATURE),
  },

  // fixed attempt budgets: the orchestrator never loops beyond these
  limits: {
    specRepairs: int(env.MAX_SPEC_REPAIRS, 3),          // AI fixes for problems found by validation
    preflightRounds: int(env.MAX_PREFLIGHT_ROUNDS, 3),  // preflight builds (each failure gets one AI fix)
    preflightTimeoutMs: int(env.PREFLIGHT_TIMEOUT_MINUTES, 20) * 60000,
    renderTimeoutMs: int(env.RENDER_TIMEOUT_MINUTES, 90) * 60000,
    concurrency: int(env.JOB_CONCURRENCY, 2),
  },
};

export function availableProviders() {
  return Object.entries(config.providers).filter(([, p]) => p.apiKey).map(([id, p]) => ({ id, label: p.label, model: p.model }));
}
