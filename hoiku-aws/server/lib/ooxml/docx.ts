// docx：本文（word/document.xml）の目印の置きかえと、表のセルへの記入。P0 はテキストボックス・ヘッダー・フッターに書かない。
import { OoxmlError, tokens, attrs, unesc, escText, cleanText, applyOps, type Op, type Tok } from './xml.ts';
import { type Pkg, getText } from './zip.ts';

export const MARK_RE = /\{\{\s*([^{}\u0000]+?)\s*\}\}/g;
const normMarks = (s: string): string => s.replace(/｛/g, '{').replace(/｝/g, '}');   // 1 字 → 1 字なので位置はずれない

/** 本文の部品の名前。[Content_Types].xml から引く（変えない）。 */
export function docxParts(pkg: Pkg): { main: string; others: string[] } {
  const ct = getText(pkg, '[Content_Types].xml');
  let main = 'word/document.xml'; const others: string[] = [];
  for (const t of tokens(ct)) {
    if (t.name.replace(/^.*:/, '') !== 'Override' || t.kind === 'close') continue;
    const a = attrs(ct.slice(t.start, t.end)); const part = (a.PartName ?? '').replace(/^\//, ''); const type = a.ContentType ?? '';
    if (/wordprocessingml\.document\.main\+xml$/.test(type)) main = part;
    else if (/wordprocessingml\.(header|footer|footnotes|endnotes)\+xml$/.test(type)) others.push(part);
  }
  return { main, others };
}

interface Seg { tagStart: number; start: number; end: number; text: string; sep: boolean }
interface Para { start: number; end: number; openEnd: number; selfClose: boolean; segs: Seg[]; inTextbox: boolean; cell: CellInfo | null; pPrEnd: number; firstRPr: string; pRPr: string }
export interface CellInfo { table: number; row: number; cell: number; start: number; end: number; vMergeCont: boolean; gridSpan: number; paras: Para[]; hasObject: boolean; widthTw: number }
export interface DocModel { w: string; paras: Para[]; tables: CellInfo[][][]; tracked: boolean; textboxMarks: string[] }

/** 本文を 1 回なめて、段落・表・セルの位置を出す。 */
export function parseDoc(xml: string): DocModel {
  const tk = tokens(xml);
  const root = tk.find((t) => t.kind === 'open');
  if (!root) throw new OoxmlError('XML_BROKEN');
  const rootTag = xml.slice(root.start, root.end);
  const nsm = /xmlns:([A-Za-z0-9]+)="(?:http:\/\/schemas\.openxmlformats\.org\/wordprocessingml\/2006\/main|http:\/\/purl\.oclc\.org\/ooxml\/wordprocessingml\/main)"/.exec(rootTag);
  const w = (nsm ? nsm[1]! : 'w') + ':';
  const M: DocModel = { w, paras: [], tables: [], tracked: false, textboxMarks: [] };
  type Frame = { name: string; para?: Para; tbl?: number; row?: number; cell?: CellInfo };
  const stack: Frame[] = [];
  const nearest = <K extends 'para' | 'cell'>(k: K): NonNullable<Frame[K]> | null => { for (let i = stack.length - 1; i >= 0; i--) { const v = stack[i]![k]; if (v) return v as NonNullable<Frame[K]>; if (k === 'cell' && stack[i]!.tbl !== undefined) return null; } return null; };
  const nearestTbl = (): number => { for (let i = stack.length - 1; i >= 0; i--) if (stack[i]!.tbl !== undefined) return stack[i]!.tbl!; return -1; };
  const nearestRow = (): number => { for (let i = stack.length - 1; i >= 0; i--) { if (stack[i]!.row !== undefined) return stack[i]!.row!; if (stack[i]!.tbl !== undefined) return -1; } return -1; };
  let tboxDepth = 0, curT: { tagStart: number; start: number } | null = null, rPrStart = -1, inPPr = 0, inRun = 0;
  const on = (t: Tok, name: string): boolean => t.name === w + name;
  for (const t of tk) {
    if (!t.name) continue;
    if (on(t, 'ins') || on(t, 'del') || on(t, 'moveFrom') || on(t, 'moveTo')) M.tracked = true;
    if (on(t, 'txbxContent')) { if (t.kind === 'open') tboxDepth++; else if (t.kind === 'close') tboxDepth--; }
    if (t.kind === 'close') {
      const f = stack.pop();
      if (!f || f.name !== t.name) throw new OoxmlError('XML_BROKEN');
      if (f.para) f.para.end = t.end;
      if (f.cell && on(t, 'tc')) f.cell.end = t.end;
      if (on(t, 'pPr')) { inPPr--; const p = nearest('para'); if (p && inPPr === 0) p.pPrEnd = t.end; }
      if (on(t, 'r')) inRun--;
      if (on(t, 'rPr') && rPrStart >= 0) {
        const p = nearest('para'); const raw = xml.slice(rPrStart, t.end);
        if (p) { if (inPPr > 0) p.pRPr = raw; else if (inRun > 0 && !p.firstRPr) p.firstRPr = raw; }
        rPrStart = -1;
      }
      if (on(t, 't') && curT) { const p = nearest('para'); if (p) p.segs.push({ tagStart: curT.tagStart, start: curT.start, end: t.start, text: unesc(xml.slice(curT.start, t.start)), sep: false }); curT = null; }
      continue;
    }
    const f: Frame = { name: t.name };
    if (on(t, 'p')) {
      const cell = tboxDepth === 0 ? nearest('cell') : null;
      const p: Para = { start: t.start, end: t.end, openEnd: t.end, selfClose: t.kind === 'empty', segs: [], inTextbox: tboxDepth > 0, cell, pPrEnd: -1, firstRPr: '', pRPr: '' };
      M.paras.push(p); if (cell) cell.paras.push(p); f.para = p;
    } else if (on(t, 'tbl')) { f.tbl = M.tables.length; M.tables.push([]); }
    else if (on(t, 'tr')) { const tb = nearestTbl(); if (tb >= 0) { f.row = M.tables[tb]!.length; M.tables[tb]!.push([]); } }
    else if (on(t, 'tc')) {
      const tb = nearestTbl(), r = nearestRow();
      if (tb >= 0 && r >= 0) { const c: CellInfo = { table: tb, row: r, cell: M.tables[tb]![r]!.length, start: t.start, end: t.end, vMergeCont: false, gridSpan: 1, paras: [], hasObject: false, widthTw: 0 }; M.tables[tb]![r]!.push(c); f.cell = c; }
    } else if (on(t, 'vMerge')) { const c = nearest('cell'); if (c && attrs(xml.slice(t.start, t.end))[w + 'val'] !== 'restart') c.vMergeCont = true; }
    else if (on(t, 'gridSpan')) { const c = nearest('cell'); if (c) c.gridSpan = Number(attrs(xml.slice(t.start, t.end))[w + 'val'] ?? 1); }
    else if (on(t, 'tcW')) { const c = nearest('cell'); if (c) c.widthTw = Number(attrs(xml.slice(t.start, t.end))[w + 'w'] ?? 0); }
    else if (on(t, 'drawing') || on(t, 'pict') || on(t, 'object')) { const c = nearest('cell'); if (c) c.hasObject = true; }
    else if (on(t, 'pPr')) { if (t.kind === 'open') inPPr++; else { const p = nearest('para'); if (p) p.pPrEnd = t.end; } }
    else if (on(t, 'r') && t.kind === 'open') inRun++;
    else if (on(t, 'rPr') && t.kind === 'open') rPrStart = t.start;
    else if (on(t, 't') && t.kind === 'open') curT = { tagStart: t.start, start: t.end };
    else if (on(t, 'tab') || on(t, 'br') || on(t, 'cr')) { const p = nearest('para'); if (p && inRun > 0) p.segs.push({ tagStart: t.start, start: t.start, end: t.start, text: '\u0000', sep: true }); }
    if (t.kind === 'open') stack.push(f);
    else if (f.para && on(t, 'p')) { /* <w:p/>：入れ物は積まない */ }
  }
  for (const p of M.paras) if (p.inTextbox) for (const m of normMarks(p.segs.map((s) => s.text).join('')).matchAll(MARK_RE)) M.textboxMarks.push(m[1]!);
  return M;
}

export const paraText = (p: Para): string => p.segs.map((s) => (s.sep ? '\n' : s.text)).join('');
export const cellTextOf = (c: CellInfo): string => c.paras.map(paraText).join('\n');
/** 画面で選べるセル：文字も図も無く、縦の結合の続きでなく、段落が 1 つ以上ある */
export const isBlankCell = (c: CellInfo): boolean => !c.vMergeCont && !c.hasObject && c.paras.length > 0 && cellTextOf(c).trim() === '';

const runBody = (w: string, text: string): string =>
  cleanText(text).split('\n').map((line) => line.split('\t').map((x) => `<${w}t xml:space="preserve">${escText(x)}</${w}t>`).join(`<${w}tab/>`)).join(`<${w}br/>`);
/** <w:t>…</w:t> の中に入れる形（最初と最後の <w:t> タグは元のものを使う） */
const inlineText = (w: string, text: string): string =>
  cleanText(text).split('\n').map((line) => line.split('\t').map(escText).join(`</${w}t><${w}tab/><${w}t xml:space="preserve">`)).join(`</${w}t><${w}br/><${w}t xml:space="preserve">`);
const stripTracked = (w: string, rPr: string): string => rPr.replace(new RegExp(`<${w}(ins|del|moveFrom|moveTo)\\b[^>]*/>`, 'g'), '').replace(new RegExp(`<${w}rPrChange\\b[\\s\\S]*?</${w}rPrChange>`, 'g'), '');

export interface DocxCellEdit { table: number; row: number; cell: number; text: string }
export interface DocxFillResult { xml: string; replaced: string[]; left: string[] }

/** 目印（values）と表のセル（cells）を 1 回で書く。 */
export function fillDocXml(xml: string, values: Record<string, string>, cells: DocxCellEdit[]): DocxFillResult {
  const M = parseDoc(xml); const w = M.w; const ops: Op[] = [];
  const replaced = new Set<string>(), left = new Set<string>();
  for (const p of M.paras) {
    if (p.inTextbox) continue;                                         // P0：テキストボックスは対象外
    const full = normMarks(p.segs.map((s) => s.text).join(''));
    if (!full.includes('{{')) continue;
    const pos: [number, number, number][] = []; let n = 0;
    p.segs.forEach((s, i) => { pos.push([n, n + s.text.length, i]); n += s.text.length; });
    const pieces: (string[] | null)[] = p.segs.map((s) => (s.sep ? null : []));
    const emit = (from: number, to: number, raw?: string): void => {
      if (raw === undefined) { for (const [a, b, i] of pos) { if (b <= from || a >= to || !pieces[i]) continue; pieces[i]!.push(escText(p.segs[i]!.text.slice(Math.max(a, from) - a, Math.min(b, to) - a))); } }
      else { const first = pos.find(([, b, i]) => b > from && pieces[i]); pieces[first![2]]!.push(raw); }       // 値は目印の最初の文字があるランに入れる
    };
    let cur = 0, any = false;
    for (const m of full.matchAll(MARK_RE)) {
      const name = m[1]!;
      if (!Object.prototype.hasOwnProperty.call(values, name)) { left.add(name); continue; }
      emit(cur, m.index); emit(m.index, m.index + m[0].length, inlineText(w, values[name]!)); cur = m.index + m[0].length;
      replaced.add(name); any = true;
    }
    if (!any) continue;
    emit(cur, full.length);
    p.segs.forEach((s, i) => {
      if (s.sep) return;
      const neu = pieces[i]!.join('');
      if (neu === xml.slice(s.start, s.end)) return;
      ops.push({ at: s.start, del: s.end - s.start, ins: neu });
      const tag = xml.slice(s.tagStart, s.start);
      if (!/xml:space=/.test(tag)) ops.push({ at: s.tagStart, del: tag.length, ins: tag.replace(/^<([^\s>]+)/, '<$1 xml:space="preserve"') });
    });
  }
  for (const e of cells) {
    const c = M.tables[e.table]?.[e.row]?.[e.cell];
    if (!c) throw new OoxmlError('CELL_NOT_FOUND', { table: e.table, row: e.row, cell: e.cell });
    if (c.vMergeCont) throw new OoxmlError('VMERGE_CONTINUE', { table: e.table, row: e.row, cell: e.cell });
    if (!isBlankCell(c)) throw new OoxmlError('CELL_NOT_EMPTY', { table: e.table, row: e.row, cell: e.cell });
    if (cleanText(e.text) === '') continue;
    const p = c.paras[0]!;
    const rPr = stripTracked(w, p.firstRPr || p.pRPr);
    const run = `<${w}r>${rPr}${runBody(w, e.text)}</${w}r>`;
    if (p.selfClose) ops.push({ at: p.start, del: p.end - p.start, ins: xml.slice(p.start, p.end).replace(/\s*\/>$/, '>') + run + `</${w}p>` });
    else ops.push({ at: p.pPrEnd >= 0 ? p.pPrEnd : p.openEnd, del: 0, ins: run });
  }
  return { xml: applyOps(xml, ops), replaced: [...replaced], left: [...left] };
}

/** 登録のときの読み取り：目印・選べるセル・知らせ */
export function scanDoc(pkg: Pkg): { marks: string[]; blankCells: { table: number; row: number; cell: number; label: string; widthTw: number }[]; notices: string[] } {
  const parts = docxParts(pkg); const xml = getText(pkg, parts.main); const M = parseDoc(xml);
  const marks = new Set<string>(); const notices: string[] = [];
  for (const p of M.paras) if (!p.inTextbox) for (const m of normMarks(p.segs.map((s) => s.text).join('')).matchAll(MARK_RE)) marks.add(m[1]!);
  if (M.textboxMarks.length) notices.push('TPL_MARK_IN_TEXTBOX');
  if (M.tracked) notices.push('TPL_TRACKED_CHANGES');
  for (const o of parts.others) if (/\{\{|｛｛/.test(getText(pkg, o).replace(/<[^>]+>/g, ''))) { notices.push('TPL_MARK_IN_HEADER_FOOTER'); break; }
  const blankCells: { table: number; row: number; cell: number; label: string; widthTw: number }[] = [];
  M.tables.forEach((rows) => rows.forEach((row, r) => row.forEach((c, i) => {
    if (!isBlankCell(c)) return;
    let label = '';
    for (let k = i - 1; k >= 0 && !label; k--) label = cellTextOf(row[k]!).trim();                       // 同じ行の左
    for (let rr = r - 1; rr >= Math.max(0, r - 3) && !label; rr--) label = cellTextOf(rows[rr]![i] ?? rows[rr]![rows[rr]!.length - 1]!).trim();   // 無ければ上
    if (label && !/\{\{/.test(label)) blankCells.push({ table: c.table, row: c.row, cell: c.cell, label, widthTw: c.widthTw });
  })));
  return { marks: [...marks], blankCells, notices };
}
