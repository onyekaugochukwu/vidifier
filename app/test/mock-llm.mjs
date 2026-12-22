// A stand-in for the OpenAI / DeepSeek chat-completions endpoint, for tests only (never used in production).
// It answers from what the request is, so every branch of the procedure is exercised:
//   draft                     anchor word that is never spoken        -> validation fails -> AI fix
//   repair at "validate"      edge label overlapping the Pod box      -> preflight QA fails -> AI fix
//   repair at "qa"            correct spec                            -> renders
//   revise                    correct spec with the last beat reworded, plus "changes"
//   revise "vertical"         the vertical example's scenes
//   brief from material       form fields
// It also checks that each request has the shape the real APIs require.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const RENDERER = resolve(process.env.RENDERER_DIR || join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'renderer'));
const good = YAML.parse(readFileSync(join(RENDERER, 'examples', 'k8s-request', 'video.yaml'), 'utf8'));
const short = YAML.parse(readFileSync(join(RENDERER, 'examples', 'k8s-short', 'video.yaml'), 'utf8'));
const APP_FIELDS = ['video', 'theme', 'format', 'captions', 'voice', 'pronounce', 'brand'];

const clone = (o) => JSON.parse(JSON.stringify(o));
function variant(kind) {
  const spec = clone(good);
  const comps = spec.scenes[0].components, beats = spec.scenes[0].beats;
  if (kind === 'bad-anchor') beats[0].do[2].at = 'balancr';                                    // not in the narration
  if (kind === 'overlap') comps.find(c => c.id === 'e4').labelDx = -100;                       // label over the Pod
  if (kind === 'revised') beats[3].say = 'The reply takes the same path back to you, hop by hop, so you always get an answer.';
  if (kind === 'vertical') {
    const v = clone(short); for (const k of APP_FIELDS) delete v[k];
    return { title: 'A request\'s path', spec: v, compute_py: null, summary: 'The same path, laid out for phones.', changes: ['Re-laid out for a vertical screen'] };
  }
  if (kind === 'brief') return { title: 'How DNS finds a server', brief: 'Explain how a DNS resolver walks from the root to the authoritative server.', audience: 'beginners', minutes: 1.5, facts: 'TTL is 300 seconds', style: '' };
  return { title: 'How a request reaches your Pod', spec, compute_py: null, summary: 'Follows one request through the load balancer, Ingress, Service and kube-proxy to a Pod, and back.' };
}
function kindOf(messages) {
  const sys = messages[0]?.content || '', first = messages.find(m => m.role === 'user')?.content || '', last = messages.at(-1).content;
  if (/You help plan/.test(sys)) return 'brief';
  const stage = /at the "([a-z]+)" stage/.exec(last)?.[1];
  if (/^Here is an existing video/.test(first)) return /Turn this into a vertical/.test(first) ? 'vertical' : 'revised';
  if (!stage) return 'bad-anchor';
  return stage === 'validate' ? 'overlap' : 'good';
}

export function startMock(port = 4010) {
  const calls = [];
  const srv = http.createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    const fail = (code, msg) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: msg } })); };
    if (req.method === 'GET' && req.url.endsWith('/models')) {      // the AI keys page tests a key here
      if (!/^Bearer \S+/.test(req.headers.authorization || '') || /bad-key/.test(req.headers.authorization)) return fail(401, 'invalid API key');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ object: 'list', data: [{ id: 'gpt-test' }, { id: 'gpt-test-mini' }] }));
    }
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) return fail(404, 'not found');
    if (!/^Bearer \S+/.test(req.headers.authorization || '')) return fail(401, 'missing API key');
    let body; try { body = JSON.parse(raw); } catch { return fail(400, 'bad JSON'); }
    const problems = [];
    if (!body.model) problems.push('model missing');
    if (body.response_format?.type !== 'json_object') problems.push('response_format must be json_object');
    if (!Array.isArray(body.messages) || !body.messages.some(m => /json/i.test(m.content))) problems.push('messages must mention JSON');
    if (problems.length) return fail(400, problems.join('; '));
    const kind = kindOf(body.messages);
    const last = body.messages.at(-1).content;
    calls.push({ kind, repair: /failed checks/.test(last), stageInPrompt: /at the "([a-z]+)" stage/.exec(last)?.[1] || null });
    const out = variant(kind);
    if (kind === 'revised') out.changes = ['Reworded the last beat'];
    const content = JSON.stringify(out);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: `mock-${calls.length}`, object: 'chat.completion', model: `mock-${body.model}`,
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
      usage: { prompt_tokens: Math.round(JSON.stringify(body.messages).length / 4), completion_tokens: Math.round(content.length / 4), total_tokens: 0 } }));
  });
  return new Promise(r => srv.listen(port, '0.0.0.0', () => r({ srv, calls })));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = parseInt(process.env.MOCK_PORT || '4010', 10);
  await startMock(port);
  console.log(`mock LLM on :${port}`);
}
