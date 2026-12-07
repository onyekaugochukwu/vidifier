// Turn material the user already has (notes, a transcript, a document) into plain text for the AI.
// Supported: .txt .md .csv .json, subtitles (.srt .vtt), .html, .docx, .pdf (text layer only).
import { extname } from 'node:path';
import { readZipEntry } from './zip.mjs';

export const MAX_MATERIAL_CHARS = 40000;
export const MATERIAL_TYPES = ['.txt', '.md', '.markdown', '.csv', '.json', '.srt', '.vtt', '.html', '.htm', '.docx', '.pdf'];

const decodeEntities = (s) => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n));

function fromHtml(html) {
  return decodeEntities(html
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|tr|section|article|br)>|<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, ' '));
}

function fromSubtitles(text) {
  return text.replace(/^WEBVTT.*$/m, '')
    .split(/\r?\n/)
    .filter(l => l.trim() && !/^\d+$/.test(l.trim()) && !/-->/.test(l) && !/^(NOTE|STYLE|REGION)\b/.test(l))
    .map(l => l.replace(/<[^>]+>/g, '').trim())
    .join(' ');
}

function fromDocx(buf) {
  const xml = readZipEntry(buf, 'word/document.xml');
  if (!xml) throw new Error('this .docx has no document text');
  const s = xml.toString('utf8')
    .replace(/<w:tab\/>/g, '\t').replace(/<w:br[^>]*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(s);
}

async function fromPdf(buf) {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const doc = await getDocumentProxy(new Uint8Array(buf));
  const { text } = await extractText(doc, { mergePages: true });
  if (!text.trim()) throw new Error('this PDF has no text layer (it may be a scan); copy the text in instead');
  return text;
}

export const tidy = (s) => String(s).replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();

/** @returns {Promise<{text, chars, truncated}>} */
export async function extractMaterial(filename, buf) {
  const ext = extname(filename || '').toLowerCase();
  if (!MATERIAL_TYPES.includes(ext)) throw new Error(`unsupported file type "${ext || filename}"; use ${MATERIAL_TYPES.join(' ')}`);
  let text;
  if (ext === '.docx') text = fromDocx(buf);
  else if (ext === '.pdf') text = await fromPdf(buf);
  else {
    const raw = buf.toString('utf8');
    text = ext === '.html' || ext === '.htm' ? fromHtml(raw) : ext === '.srt' || ext === '.vtt' ? fromSubtitles(raw) : raw;
  }
  return clip(tidy(text));
}

export function clip(text) {
  const t = tidy(text);
  return { text: t.slice(0, MAX_MATERIAL_CHARS), chars: t.length, truncated: t.length > MAX_MATERIAL_CHARS };
}
