// txt / md / csv
import { cellText, cleanText, type Block, type Extracted } from './blocks.ts';

/** UTF-8（BOM あり・なし）→ だめなら Shift_JIS（windows-31j）。どちらでもなければ例外。 */
export function decodeText(bytes: Uint8Array): { text: string; encoding: 'utf-8' | 'shift_jis' } {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(bytes), encoding: 'utf-8' };
  try { return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes), encoding: 'utf-8' }; } catch { /* 次へ */ }
  try { return { text: new TextDecoder('shift_jis', { fatal: true }).decode(bytes), encoding: 'shift_jis' }; } catch { throw new Error('MAT_ENCODING'); }
}
export function extractTxt(bytes: Uint8Array): Extracted {
  const blocks: Block[] = cleanText(decodeText(bytes).text).split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((text) => ({ kind: 'para', text }));
  return { blocks, pageCount: null, warnings: [] };
}
export function extractMd(bytes: Uint8Array): Extracted {
  const blocks: Block[] = []; let buf: string[] = []; let fence = false;
  const flush = () => { const t = buf.join('\n').trim(); if (t) blocks.push({ kind: 'para', text: t }); buf = []; };
  for (const line of cleanText(decodeText(bytes).text).split('\n')) {
    if (/^(```|~~~)/.test(line)) { fence = !fence; continue; }
    const m = fence ? null : /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (m) { flush(); blocks.push({ kind: 'heading', level: m[1]!.length, text: m[2]! }); }
    else if (!fence && line.trim() === '') flush();
    else buf.push(line);
  }
  flush();
  return { blocks, pageCount: null, warnings: [] };
}
/** RFC 4180 の CSV。区切りは 1 行目のカンマとタブの多いほう。 */
export function parseCsv(text: string): string[][] {
  const first = text.split('\n', 1)[0] ?? ''; const sep = (first.match(/\t/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? '\t' : ',';
  const rows: string[][] = []; let row: string[] = []; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"' && cur === '') q = true;
    else if (ch === sep) { row.push(cur); cur = ''; }
    else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
export function extractCsv(bytes: Uint8Array): Extracted {
  const rows = parseCsv(cleanText(decodeText(bytes).text)).map((r) => r.map(cellText)).filter((r) => r.some(Boolean));
  const width = Math.max(0, ...rows.map((r) => r.length)); const head = rows[0] ?? []; const filled = head.filter(Boolean);
  if (rows.length >= 2 && filled.length >= 2 && new Set(filled).size === filled.length)
    return { blocks: [{ kind: 'table', header: Array.from({ length: width }, (_, j) => head[j] || `${j + 1}列目`), rows: rows.slice(1).map((r, i) => ({ n: i + 2, cells: Array.from({ length: width }, (_, j) => r[j] ?? '') })) }], pageCount: null, warnings: [] };
  return { blocks: rows.map((r) => ({ kind: 'para', text: r.filter(Boolean).join(' ｜ ') })), pageCount: null, warnings: [] };
}
