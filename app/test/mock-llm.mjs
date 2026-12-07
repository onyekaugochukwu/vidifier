// A stand-in for the OpenAI / DeepSeek chat-completions endpoint, for tests only (never used in production).
// It answers in a fixed sequence that exercises every branch of the procedure:
//   call 1 (draft)            anchor word that is never spoken        -> validation fails -> AI fix
//   call 2 (repair-validate)  edge label overlapping the Pod box      -> preflight QA fails -> AI fix
//   call 3 (repair-qa)        correct spec                            -> renders
// It also checks that each request has the shape the real APIs require.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const RENDERER = resolve(process.env.RENDERER_DIR || join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'renderer'));
const good = YAML.parse(readFileSync(join(RENDERER, 'examples', 'k8s-request', 'video.yaml'), 'utf8'));

const clone = (o) => JSON.parse(JSON.stringify(o));
function variant(kind) {
  const spec = clone(good);
  const comps = spec.scenes[0].components, beats = spec.scenes[0].beats;
  if (kind === 'bad-anchor') beats[0].do[2].at = 'balancr';                                    // not in the narration
  if (kind === 'overlap') comps.find(c => c.id === 'e4').labelDx = -100;                       // label over the Pod
  return { title: 'How a request reaches your Pod', spec, compute_py: null, summary: 'Follows one request through the load balancer, Ingress, Service and kube-proxy to a Pod, and back.' };
}
const SEQUENCE = ['bad-anchor', 'overlap', 'good'];

export function startMock(port = 4010) {
  const calls = [];
  const srv = http.createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    const fail = (code, msg) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: msg } })); };
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) return fail(404, 'not found');
    if (!/^Bearer \S+/.test(req.headers.authorization || '')) return fail(401, 'missing API key');
    let body; try { body = JSON.parse(raw); } catch { return fail(400, 'bad JSON'); }
    const problems = [];
    if (!body.model) problems.push('model missing');
    if (body.response_format?.type !== 'json_object') problems.push('response_format must be json_object');
    if (!Array.isArray(body.messages) || !body.messages.some(m => /json/i.test(m.content))) problems.push('messages must mention JSON');
    if (problems.length) return fail(400, problems.join('; '));
    const kind = SEQUENCE[Math.min(calls.length, SEQUENCE.length - 1)];
    const last = body.messages.at(-1).content;
    calls.push({ kind, repair: /failed checks/.test(last), stageInPrompt: /at the "([a-z]+)" stage/.exec(last)?.[1] || null });
    const content = JSON.stringify(variant(kind));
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
