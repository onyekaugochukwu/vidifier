// Reads the text on a screenshot with Tesseract, so specs can point at "the PivotTable button" by its
// label. Used by the app when a screenshot is added, and by `explainer screen-text` for hand-written specs.
// The result is saved next to the image (<image>.regions.json); rendering only reads that file, so a
// video never depends on OCR being installed or giving the same answer twice.
import { spawn } from 'node:child_process';

const MIN_CONFIDENCE = 55;

function run(cmd, args, input) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => reject(e.code === 'ENOENT' ? new Error('Tesseract is not installed (needed to read text on screenshots)') : e));
    p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`tesseract failed: ${err.trim().split('\n').pop()}`))));
    if (input) p.stdin.end(input); else p.stdin.end();
  });
}

/** Words on the image: [{text, box: [x, y, w, h], line}], in reading order. `image` is a path or a Buffer. */
export async function readScreenText(image, { timeoutMs = 60_000 } = {}) {
  const input = Buffer.isBuffer(image) ? image : null;
  const args = [input ? 'stdin' : image, 'stdout', '--psm', '11', '-l', 'eng', 'tsv'];
  const tsv = await Promise.race([
    run(process.env.TESSERACT || 'tesseract', args, input),
    new Promise((_, reject) => setTimeout(() => reject(new Error('reading the text took too long')), timeoutMs)),
  ]);
  // Sparse-text mode gives each word its own block/line numbers: rebuild lines from positions instead.
  const words = [];
  for (const row of tsv.split('\n').slice(1)) {
    const f = row.split('\t');
    if (f.length < 12 || f[0] !== '5') continue;
    const text = f.slice(11).join('\t').trim();
    const conf = Number(f[10]);
    if (!text || conf < MIN_CONFIDENCE || !/[\p{L}\p{N}]/u.test(text)) continue;
    words.push({ text, box: [Number(f[6]), Number(f[7]), Number(f[8]), Number(f[9])] });
  }
  return groupLines(words);
}

/** Words that sit side by side at the same height, a normal word gap apart, share a line number. */
export function groupLines(words) {
  const sorted = [...words].sort((a, b) => a.box[1] + a.box[3] / 2 - (b.box[1] + b.box[3] / 2) || a.box[0] - b.box[0]);
  const lines = [];
  for (const w of sorted) {
    const cy = w.box[1] + w.box[3] / 2;
    const line = lines.find((l) => {
      const last = l.at(-1);
      const lcy = last.box[1] + last.box[3] / 2;
      const gap = w.box[0] - (last.box[0] + last.box[2]);
      return Math.abs(lcy - cy) <= Math.max(4, Math.min(last.box[3], w.box[3]) * 0.45) && gap > -2 && gap < Math.max(14, last.box[3] * 0.9);
    });
    if (line) line.push(w); else lines.push([w]);
  }
  lines.sort((a, b) => a[0].box[1] - b[0].box[1] || a[0].box[0] - b[0].box[0]);
  return lines.flatMap((l, i) => l.sort((a, b) => a.box[0] - b.box[0]).map((w) => ({ text: w.text, box: w.box, line: i + 1 })));
}

/** Lines of text as phrases, for showing people (and the AI) what can be pointed at. */
export function phrases(words) {
  const byLine = new Map();
  for (const w of words) byLine.set(w.line, [...(byLine.get(w.line) || []), w]);
  return [...byLine.values()].map((ws) => ({
    text: ws.map((w) => w.text).join(' '),
    box: [ws[0].box[0], Math.min(...ws.map((w) => w.box[1])), ws.at(-1).box[0] + ws.at(-1).box[2] - ws[0].box[0], Math.max(...ws.map((w) => w.box[1] + w.box[3])) - Math.min(...ws.map((w) => w.box[1]))],
  }));
}
