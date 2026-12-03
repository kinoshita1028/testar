// docx から見出し・段落・表を取り出す
import { unzipSync, strFromU8 } from 'fflate';
import { xmlTokens } from './xml.ts';
import { cellText, cleanText, type Block, type Extracted } from './blocks.ts';

export function extractDocx(bytes: Uint8Array): Extracted {
  const zip = unzipSync(bytes, { filter: (f) => (f.name === 'word/document.xml' || f.name === 'word/styles.xml') && f.originalSize <= 50_000_000 });
  const docXml = zip['word/document.xml']; if (!docXml) throw new Error('MAT_FILE_BROKEN');
  // スタイル：styleId → 見出しの深さ（名前が heading N / 見出し N / Title、または outlineLvl）
  const headingOf = new Map<string, number>();
  if (zip['word/styles.xml']) { let id: string | null = null;
    for (const k of xmlTokens(strFromU8(zip['word/styles.xml']!))) {
      if (k.t === 'text') continue;
      if (k.name === 'w:style' && k.t === 'open') id = k.attrs['w:styleId'] ?? null;
      else if (k.name === 'w:style' && k.t === 'close') id = null;
      else if (id && k.name === 'w:name' && k.t !== 'close') { const m = /^(?:heading|見出し)\s*([1-6])$/i.exec(k.attrs['w:val'] ?? ''); if (m) headingOf.set(id, Number(m[1])); else if (/^(title|表題)$/i.test(k.attrs['w:val'] ?? '')) headingOf.set(id, 1); }
      else if (id && k.name === 'w:outlineLvl' && k.t !== 'close') { const n = Number(k.attrs['w:val']); if (n >= 0 && n <= 5 && !headingOf.has(id)) headingOf.set(id, n + 1); }
    } }
  const blocks: Block[] = []; const warnings: string[] = [];
  // 表は入れ子がありうるので積む。入れ子の表の文字は、外のセルの文字としてつなぐ
  type Tbl = { rows: string[][]; row: string[] | null; cell: string[] | null; vmerge: (string | null)[]; col: number; span: number; vm: 'restart' | 'cont' | null };
  const tbls: Tbl[] = [];
  let para: { text: string; level: number } | null = null; let inT = false; let skip = 0; let fallback = 0; let pageBreaks = 0;
  for (const k of xmlTokens(strFromU8(docXml))) {
    if (k.t === 'text') { if (para && inT && !skip && !fallback) para.text += k.text; continue; }
    const n = k.name;
    if (n === 'mc:Fallback') { fallback += k.t === 'open' ? 1 : k.t === 'close' ? -1 : 0; continue; }       // テキストボックスの 2 つめの写しは読まない
    if (fallback) continue;
    if (n === 'w:del' || n === 'w:moveFrom') { skip += k.t === 'open' ? 1 : k.t === 'close' ? -1 : 0; continue; }   // 消した文（変更の記録）は読まない
    if (n === 'w:p' && k.t === 'open') { if (!para) para = { text: '', level: 0 }; else para.text += '\n'; }          // テキストボックスの中の段落は外の段落につなぐ
    else if (n === 'w:pStyle' && para && k.t !== 'close') para.level = headingOf.get(k.attrs['w:val'] ?? '') ?? para.level;
    else if (n === 'w:outlineLvl' && para && k.t !== 'close') { const v = Number(k.attrs['w:val']); if (v >= 0 && v <= 5) para.level = v + 1; }
    else if (n === 'w:t') inT = k.t === 'open';
    else if ((n === 'w:br' || n === 'w:cr') && para) { if (k.attrs['w:type'] === 'page') pageBreaks++; else para.text += '\n'; }
    else if (n === 'w:tab' && para) para.text += ' ';
    else if (n === 'w:lastRenderedPageBreak') pageBreaks++;
    else if (n === 'w:p' && k.t === 'close' && para) {
      const t = tbls[tbls.length - 1];
      if (t?.cell) { if (para.text.trim()) t.cell.push(para.text); }
      else { const text = cleanText(para.text).trim(); if (text) blocks.push(para.level ? { kind: 'heading', level: para.level, text: text.replace(/\n/g, ' ') } : { kind: 'para', text }); }
      para = null;
    }
    else if (n === 'w:tbl' && k.t === 'open') tbls.push({ rows: [], row: null, cell: null, vmerge: [], col: 0, span: 1, vm: null });
    else if (n === 'w:tr' && k.t === 'open') { const t = tbls[tbls.length - 1]; if (t) { t.row = []; t.col = 0; } }
    else if (n === 'w:tc' && k.t === 'open') { const t = tbls[tbls.length - 1]; if (t) { t.cell = []; t.span = 1; t.vm = null; } }
    else if (n === 'w:gridSpan' && k.t !== 'close') { const t = tbls[tbls.length - 1]; if (t) t.span = Math.max(1, Number(k.attrs['w:val']) || 1); }
    else if (n === 'w:vMerge' && k.t !== 'close') { const t = tbls[tbls.length - 1]; if (t) t.vm = k.attrs['w:val'] === 'restart' ? 'restart' : 'cont'; }
    else if (n === 'w:tc' && k.t === 'close') { const t = tbls[tbls.length - 1]; if (t?.row && t.cell) {
      let text = cellText(t.cell.join('\n'));
      if (t.vm === 'cont') text = t.vmerge[t.col] ?? '';                              // 縦の結合の続き：上の値を写す
      for (let i = 0; i < t.span; i++) { t.row.push(text); t.vmerge[t.col + i] = text; }
      t.col += t.span; t.cell = null;
    } }
    else if (n === 'w:tr' && k.t === 'close') { const t = tbls[tbls.length - 1]; if (t?.row) { t.rows.push(t.row); t.row = null; } }
    else if (n === 'w:tbl' && k.t === 'close') {
      const t = tbls.pop()!; const outer = tbls[tbls.length - 1];
      const rows = t.rows.filter((r) => r.some(Boolean));
      if (outer?.cell) { outer.cell.push(rows.map((r) => r.filter(Boolean).join(' ')).join('\n')); continue; }
      const width = Math.max(0, ...rows.map((r) => r.length));
      const head = rows[0] ?? []; const filled = head.filter(Boolean);
      if (rows.length >= 2 && width >= 2 && filled.length >= 2 && new Set(filled).size === filled.length)
        blocks.push({ kind: 'table', header: Array.from({ length: width }, (_, j) => head[j] || `${j + 1}列目`), rows: rows.slice(1).map((r, i) => ({ n: i + 2, cells: Array.from({ length: width }, (_, j) => r[j] ?? '') })) });
      else for (const r of rows) blocks.push({ kind: 'para', text: [...new Set(r.filter(Boolean))].join(' ｜ ') });    // 1 列だけ・枠として使った表は文として
    }
  }
  void pageBreaks;
  return { blocks, pageCount: null, warnings };
}
