// xlsx：読む（ブック・シート・書式）／書く（セルの差しかえ・折り返し・式の後始末）
import { OoxmlError, tokens, attrs, unesc, escText, escAttr, cleanText, applyOps, type Op } from './xml.ts';
import { type Pkg, getText, hasPart } from './zip.ts';

/* ───────── 番地 ───────── */
export function colNum(s: string): number { let n = 0; for (const c of s) n = n * 26 + (c.charCodeAt(0) - 64); return n; }
export function colName(n: number): string { let s = ''; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = (n - 1 - r) / 26; } return s; }
export function parseRef(ref: string): { col: number; row: number } {
  const m = /^\$?([A-Z]{1,3})\$?(\d{1,7})$/.exec(ref);
  if (!m) throw new OoxmlError('BAD_REF', { ref });
  const col = colNum(m[1]!), row = Number(m[2]);
  if (col < 1 || col > 16384 || row < 1 || row > 1048576) throw new OoxmlError('BAD_REF', { ref });
  return { col, row };
}

/* ───────── 文字（_xHHHH_ の逃がし） ───────── */
export const escXlsx = (s: string): string => escText(cleanText(s).replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_'));
export const unescXlsx = (s: string): string => unesc(s).replace(/_x([0-9A-Fa-f]{4})_/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
const local = (name: string): string => name.replace(/^.*:/, '');

/** <si> / <is> の中の文字。<rPh>（ふりがな）は読まない。runs = 書式のちがう <r> の数 */
export function richText(xml: string): { text: string; runs: number } {
  let out = '', skip = 0, inT = false, last = 0, runs = 0;
  for (const t of tokens(xml)) {
    if (inT && !skip) out += unescXlsx(xml.slice(last, t.start));
    const n = local(t.name);
    if (n === 'rPh') { if (t.kind === 'open') skip++; else if (t.kind === 'close') skip--; }
    if (n === 'r' && t.kind === 'open' && !skip) runs++;
    inT = n === 't' && t.kind === 'open';
    last = t.end;
  }
  return { text: out, runs };
}

/* ───────── ブック ───────── */
export interface SheetInfo { name: string; part: string; hidden: boolean }
export interface Workbook { sheets: SheetInfo[]; sst: { text: string; runs: number }[]; workbookPart: string; stylesPart: string | null }

export function openWorkbook(pkg: Pkg): Workbook {
  const workbookPart = 'xl/workbook.xml';
  const wb = getText(pkg, workbookPart);
  const rels = getText(pkg, 'xl/_rels/workbook.xml.rels');
  const target = new Map<string, string>();
  let stylesPart: string | null = null, sstPart: string | null = null;
  for (const t of tokens(rels)) {
    if (local(t.name) !== 'Relationship' || t.kind === 'close') continue;
    const a = attrs(rels.slice(t.start, t.end));
    const tg = a.Target ?? '';
    const part = tg.startsWith('/') ? tg.slice(1) : 'xl/' + tg;           // 相対（xl/ から）と絶対の両方がある
    target.set(a.Id ?? '', part);
    if (/\/styles$/.test(a.Type ?? '')) stylesPart = part;
    if (/\/sharedStrings$/.test(a.Type ?? '')) sstPart = part;
  }
  const sheets: SheetInfo[] = [];
  for (const t of tokens(wb)) {
    if (local(t.name) !== 'sheet' || t.kind === 'close') continue;
    const a = attrs(wb.slice(t.start, t.end));
    const rid = a['r:id'] ?? Object.entries(a).find(([k]) => k.endsWith(':id'))?.[1] ?? '';
    const part = target.get(rid);
    if (!part || !hasPart(pkg, part)) continue;                             // グラフシートなどは対象外
    if (!/worksheets\//.test(part)) continue;
    sheets.push({ name: a.name ?? '', part, hidden: a.state === 'hidden' || a.state === 'veryHidden' });
  }
  const sst: { text: string; runs: number }[] = [];
  if (sstPart && hasPart(pkg, sstPart)) {
    const x = getText(pkg, sstPart);
    let open = -1;
    for (const t of tokens(x)) {
      if (local(t.name) !== 'si') continue;
      if (t.kind === 'empty') sst.push({ text: '', runs: 0 });
      else if (t.kind === 'open') open = t.end;
      else { sst.push(richText(x.slice(open, t.start))); open = -1; }
    }
  }
  return { sheets, sst, workbookPart, stylesPart };
}

/* ───────── シート ───────── */
export interface Cell { ref: string; col: number; start: number; tagEnd: number; end: number; attrs: Record<string, string>; inner: string }
export interface Row { r: number; start: number; tagEnd: number; innerEnd: number; end: number; selfClose: boolean; attrs: Record<string, string>; cells: Cell[]; lastCol: number }
export interface Merge { c1: number; r1: number; c2: number; r2: number; ref: string }
export interface Sheet {
  p: string; rows: Row[]; merges: Merge[]; cols: { min: number; max: number; style?: string; width?: number }[];
  sheetData: { start: number; innerStart: number; innerEnd: number; end: number; selfClose: boolean } | null;
  dimension: { start: number; end: number; ref: string } | null;
  defaultRowHeight: number; defaultColWidth: number; hasTable: boolean; mergeXml: string;
}

export function parseSheet(xml: string): Sheet {
  const tk = tokens(xml);
  const root = tk.find((t) => t.kind === 'open' || t.kind === 'empty');
  if (!root) throw new OoxmlError('XML_BROKEN');
  const p = root.name.includes(':') ? root.name.split(':')[0] + ':' : '';
  const S: Sheet = { p, rows: [], merges: [], cols: [], sheetData: null, dimension: null, defaultRowHeight: 15, defaultColWidth: 8.43, hasTable: false, mergeXml: '' };
  let row: Row | null = null, cell: Cell | null = null, lastRow = 0, mergeStart = -1;
  for (const t of tk) {
    if (!t.name || !t.name.startsWith(p)) continue;
    const n = t.name.slice(p.length);
    const raw = xml.slice(t.start, t.end);
    if (n === 'sheetData') {
      if (t.kind === 'empty') S.sheetData = { start: t.start, innerStart: t.end, innerEnd: t.end, end: t.end, selfClose: true };
      else if (t.kind === 'open') S.sheetData = { start: t.start, innerStart: t.end, innerEnd: t.end, end: t.end, selfClose: false };
      else if (S.sheetData) { S.sheetData.innerEnd = t.start; S.sheetData.end = t.end; }
    } else if (n === 'row') {
      if (t.kind === 'close') { if (row) { row.end = t.end; row.innerEnd = t.start; } row = null; continue; }
      const a = attrs(raw);
      const r = a.r ? Number(a.r) : lastRow + 1;                              // r は省略できる
      if (!(r > lastRow)) throw new OoxmlError('ROW_ORDER');
      lastRow = r;
      row = { r, start: t.start, tagEnd: t.end, innerEnd: t.end, end: t.end, selfClose: t.kind === 'empty', attrs: a, cells: [], lastCol: 0 };
      S.rows.push(row);
      if (t.kind === 'empty') row = null;
    } else if (n === 'c' && row) {
      if (t.kind === 'close') { if (cell) { cell.end = t.end; cell.inner = xml.slice(cell.tagEnd, t.start); } cell = null; continue; }
      const a = attrs(raw);
      const at = a.r ? parseRef(a.r) : { col: row.lastCol + 1, row: row.r };
      if (at.row !== row.r) throw new OoxmlError('CELL_ORDER');
      if (!(at.col > row.lastCol)) throw new OoxmlError('CELL_ORDER');
      row.lastCol = at.col;
      cell = { ref: colName(at.col) + row.r, col: at.col, start: t.start, tagEnd: t.end, end: t.end, attrs: a, inner: '' };
      row.cells.push(cell);
      if (t.kind === 'empty') cell = null;
    } else if (n === 'mergeCells') {
      if (t.kind === 'open') mergeStart = t.start; else if (t.kind === 'close' && mergeStart >= 0) S.mergeXml = xml.slice(mergeStart, t.end);
    } else if (n === 'mergeCell' && t.kind !== 'close') {
      const m = /^([A-Z]+\d+):([A-Z]+\d+)$/.exec(attrs(raw).ref ?? '');
      if (m) { const a = parseRef(m[1]!), b = parseRef(m[2]!); S.merges.push({ c1: a.col, r1: a.row, c2: b.col, r2: b.row, ref: m[0] }); }
    } else if (n === 'dimension' && t.kind !== 'close') {
      S.dimension = { start: t.start, end: t.end, ref: attrs(raw).ref ?? '' };
    } else if (n === 'col' && t.kind !== 'close') {
      const a = attrs(raw);
      const c: Sheet['cols'][number] = { min: Number(a.min), max: Number(a.max) };
      if (a.style !== undefined) c.style = a.style;
      if (a.width !== undefined) c.width = Number(a.width);
      S.cols.push(c);
    } else if (n === 'sheetFormatPr' && t.kind !== 'close') {
      const a = attrs(raw);
      if (a.defaultRowHeight) S.defaultRowHeight = Number(a.defaultRowHeight);
      if (a.defaultColWidth) S.defaultColWidth = Number(a.defaultColWidth);
    } else if (n === 'tablePart') S.hasTable = true;
  }
  if (!S.sheetData) throw new OoxmlError('XML_BROKEN');
  return S;
}

export const mergeAt = (S: Sheet, col: number, row: number): Merge | null =>
  S.merges.find((m) => col >= m.c1 && col <= m.c2 && row >= m.r1 && row <= m.r2) ?? null;
/** 結合の中なら左上のセルに */
export function anchorOf(S: Sheet, ref: string): string {
  const c = parseRef(ref); const m = mergeAt(S, c.col, c.row);
  return m ? colName(m.c1) + m.r1 : colName(c.col) + c.row;
}
const F_RE = /<(?:[A-Za-z0-9]+:)?f[\s>\/]/;
export const hasFormula = (cell: Cell): boolean => F_RE.test(cell.inner);
const V_RE = /<(?:[A-Za-z0-9]+:)?v>([^<]*)<\/(?:[A-Za-z0-9]+:)?v>/;
export function cellText(cell: Cell | undefined, wb: Workbook): { text: string; runs: number } {
  if (!cell) return { text: '', runs: 0 };
  if (cell.attrs.t === 's') { const v = V_RE.exec(cell.inner); return v ? (wb.sst[Number(v[1])] ?? { text: '', runs: 0 }) : { text: '', runs: 0 }; }
  if (cell.attrs.t === 'inlineStr') return richText(cell.inner);
  const v = V_RE.exec(cell.inner);
  return { text: v ? unesc(v[1]!) : '', runs: 0 };
}
export const findCell = (S: Sheet, ref: string): Cell | undefined => {
  const c = parseRef(ref); return S.rows.find((r) => r.r === c.row)?.cells.find((x) => x.col === c.col);
};

/* ───────── 書式（styles.xml） ───────── */
export interface Styles {
  xfs: { start: number; end: number; raw: string; fontId: number; borderId: number; fillId: number; wrap: boolean; hAlign: string; vAlign: string }[];
  cellXfsOpen: { start: number; end: number; raw: string }; cellXfsCloseStart: number;
  fonts: { sz: number; b: boolean; i: boolean }[]; borders: { l: boolean; r: boolean; t: boolean; b: boolean }[]; fills: (string | null)[];
  p: string;
}
export function parseStyles(xml: string): Styles {
  const tk = tokens(xml);
  const root = tk.find((t) => t.kind === 'open')!;
  const p = root.name.includes(':') ? root.name.split(':')[0] + ':' : '';
  const st: Styles = { xfs: [], cellXfsOpen: { start: -1, end: -1, raw: '' }, cellXfsCloseStart: -1, fonts: [], borders: [], fills: [], p };
  const path: string[] = [];
  let xfStart = -1;
  for (const t of tk) {
    if (!t.name) continue;
    const n = local(t.name);
    const raw = xml.slice(t.start, t.end);
    const parent = path[path.length - 1], grand = path[path.length - 2];
    if (t.kind === 'close') {
      path.pop();
      if (n === 'cellXfs') st.cellXfsCloseStart = t.start;
      if (n === 'xf' && path[path.length - 1] === 'cellXfs' && xfStart >= 0) {
        const whole = xml.slice(xfStart, t.end); const a = attrs(whole.slice(0, whole.indexOf('>') + 1));
        const al = /<(?:\w+:)?alignment\b[^>]*>/.exec(whole); const aa = al ? attrs(al[0]) : {};
        st.xfs.push({ start: xfStart, end: t.end, raw: whole, fontId: Number(a.fontId ?? 0), borderId: Number(a.borderId ?? 0), fillId: Number(a.fillId ?? 0),
          wrap: aa.wrapText === '1' || aa.wrapText === 'true', hAlign: aa.horizontal ?? '', vAlign: aa.vertical ?? '' });
        xfStart = -1;
      }
      continue;
    }
    if (n === 'cellXfs' && t.kind === 'open') st.cellXfsOpen = { start: t.start, end: t.end, raw };
    if (n === 'xf' && parent === 'cellXfs') {
      if (t.kind === 'empty') { const a = attrs(raw); st.xfs.push({ start: t.start, end: t.end, raw, fontId: Number(a.fontId ?? 0), borderId: Number(a.borderId ?? 0), fillId: Number(a.fillId ?? 0), wrap: false, hAlign: '', vAlign: '' }); }
      else xfStart = t.start;
    }
    if (n === 'font' && parent === 'fonts') st.fonts.push({ sz: 11, b: false, i: false });
    if (grand === 'fonts' && parent === 'font') {
      const f = st.fonts[st.fonts.length - 1]!; const a = attrs(raw);
      if (n === 'sz') f.sz = Number(a.val ?? 11);
      if (n === 'b') f.b = a.val !== '0' && a.val !== 'false';
      if (n === 'i') f.i = a.val !== '0' && a.val !== 'false';
    }
    if (n === 'border' && parent === 'borders') st.borders.push({ l: false, r: false, t: false, b: false });
    if (grand === 'borders' && parent === 'border') {
      const b = st.borders[st.borders.length - 1]!; const on = !!attrs(raw).style && attrs(raw).style !== 'none';
      if (n === 'left' || n === 'start') b.l = on; if (n === 'right' || n === 'end') b.r = on; if (n === 'top') b.t = on; if (n === 'bottom') b.b = on;
    }
    if (n === 'fill' && parent === 'fills') st.fills.push(null);
    if (n === 'fgColor' && grand === 'fill') { const rgb = attrs(raw).rgb; if (rgb && /^[0-9A-Fa-f]{8}$/.test(rgb)) st.fills[st.fills.length - 1] = '#' + rgb.slice(2); }
    if (t.kind === 'open') path.push(n);
  }
  return st;
}

/** s 番の書式を写して折り返しを足したものを cellXfs の末尾に足す → 新しい番号。すでに折り返しありなら同じ番号。 */
export function ensureWrapXf(stylesXml: string, s: number): { xml: string; s: number } {
  const st = parseStyles(stylesXml);
  const xf = st.xfs[s];
  if (!xf) throw new OoxmlError('OUTPUT_CHECK_FAILED', { check: 'xf' });
  if (xf.wrap) return { xml: stylesXml, s };
  let neu = xf.raw;
  const al = /<((?:\w+:)?)alignment\b([^>]*?)(\/?)>/.exec(neu);
  if (al) neu = neu.replace(al[0], `<${al[1]}alignment${al[2].replace(/\swrapText="[^"]*"/, '')} wrapText="1"${al[3]}>`);
  else if (/\/>$/.test(neu) && neu.indexOf('>') === neu.length - 1) neu = neu.replace(/\s*\/>$/, `><${st.p}alignment wrapText="1"/></${st.p}xf>`);
  else neu = neu.replace(/^(<[^>]*>)/, `$1<${st.p}alignment wrapText="1"/>`);          // alignment は xf の最初の子
  neu = /\sapplyAlignment="/.test(neu) ? neu.replace(/\sapplyAlignment="[^"]*"/, ' applyAlignment="1"') : neu.replace(/^<([^\s>\/]+)/, '<$1 applyAlignment="1"');
  const ops: Op[] = [{ at: st.cellXfsCloseStart, del: 0, ins: neu }];
  const open = st.cellXfsOpen.raw;
  if (/\scount="\d+"/.test(open)) ops.push({ at: st.cellXfsOpen.start, del: open.length, ins: open.replace(/\scount="\d+"/, ` count="${st.xfs.length + 1}"`) });
  return { xml: applyOps(stylesXml, ops), s: st.xfs.length };
}

/* ───────── 書く ───────── */
export interface CellEdit { ref: string; text: string; valueType: 'text' | 'number'; s?: number }   // s = 書式番号を差しかえるとき（折り返し）

function cellXml(p: string, ref: string, style: string | undefined, e: CellEdit): string {
  const s = style !== undefined && style !== '' ? ` s="${escAttr(style)}"` : '';
  const text = cleanText(e.text);
  if (text === '') return `<${p}c r="${ref}"${s}/>`;
  if (e.valueType === 'number') {
    const half = text.normalize('NFKC').trim();
    if (/^-?\d+(\.\d+)?$/.test(half)) return `<${p}c r="${ref}"${s}><${p}v>${half}</${p}v></${p}c>`;
  }
  return `<${p}c r="${ref}"${s} t="inlineStr"><${p}is><${p}t xml:space="preserve">${escXlsx(text)}</${p}t></${p}is></${p}c>`;
}

/** 1 枚のシートにセルを書く。番地は結合の左上にそろえてから渡すこと。 */
export function setCells(xml: string, edits: CellEdit[]): string {
  const S = parseSheet(xml); const p = S.p; const sd = S.sheetData!;
  const want = new Map<string, CellEdit>();
  for (const e of edits) {
    if (cleanText(e.text).length > 32767) throw new OoxmlError('TOO_LONG_CELL', { ref: e.ref });
    want.set(anchorOf(S, e.ref), e);
  }
  const ops: Op[] = [];
  const byRow = new Map<number, { col: number; ref: string; e: CellEdit }[]>();
  for (const [ref, e] of want) { const c = parseRef(ref); if (!byRow.has(c.row)) byRow.set(c.row, []); byRow.get(c.row)!.push({ col: c.col, ref, e }); }
  const colStyle = (col: number): string | undefined => S.cols.find((x) => col >= x.min && col <= x.max)?.style;
  const pick = (e: CellEdit, orig: string | undefined): string | undefined => (e.s !== undefined ? String(e.s) : orig);
  let minC = Infinity, maxC = 0, minR = Infinity, maxR = 0;
  const newRows: { r: number; xml: string }[] = [];
  for (const [r, list] of byRow) {
    list.sort((a, b) => a.col - b.col);
    const row = S.rows.find((x) => x.r === r);
    if (!row) {
      newRows.push({ r, xml: `<${p}row r="${r}">` + list.map((x) => cellXml(p, x.ref, pick(x.e, colStyle(x.col)), x.e)).join('') + `</${p}row>` });
    } else {
      const rowStyle = row.attrs.customFormat === '1' || row.attrs.customFormat === 'true' ? row.attrs.s : undefined;
      const ins: typeof list = [];
      for (const x of list) {
        const cell = row.cells.find((c) => c.col === x.col);
        if (!cell) { ins.push(x); continue; }
        if (hasFormula(cell)) throw new OoxmlError('FORMULA_CELL', { ref: x.ref });
        if (cell.attrs.cm !== undefined || cell.attrs.vm !== undefined) throw new OoxmlError('SPECIAL_CELL', { ref: x.ref });
        ops.push({ at: cell.start, del: cell.end - cell.start, ins: cellXml(p, x.ref, pick(x.e, cell.attrs.s), x.e) });
      }
      if (ins.length) {
        const body = (x: (typeof list)[number]): string => cellXml(p, x.ref, pick(x.e, rowStyle ?? colStyle(x.col)), x.e);
        let openTag = xml.slice(row.start, row.tagEnd).replace(/\sspans="[^"]*"/, '');     // spans は古い値のままにしない
        if (row.selfClose) {
          openTag = openTag.replace(/\s*\/>$/, '>');
          ops.push({ at: row.start, del: row.tagEnd - row.start, ins: openTag + ins.map(body).join('') + `</${p}row>` });
        } else {
          if (openTag !== xml.slice(row.start, row.tagEnd)) ops.push({ at: row.start, del: row.tagEnd - row.start, ins: openTag });
          for (const x of ins) { const next = row.cells.find((c) => c.col > x.col); ops.push({ at: next ? next.start : row.innerEnd, del: 0, ins: body(x), order: x.col }); }
        }
      }
    }
    for (const x of list) { minC = Math.min(minC, x.col); maxC = Math.max(maxC, x.col); }
    minR = Math.min(minR, r); maxR = Math.max(maxR, r);
  }
  newRows.sort((a, b) => a.r - b.r);
  if (newRows.length) {
    if (sd.selfClose) ops.push({ at: sd.start, del: sd.end - sd.start, ins: `<${p}sheetData>` + newRows.map((x) => x.xml).join('') + `</${p}sheetData>` });
    else for (const nr of newRows) { const next = S.rows.find((x) => x.r > nr.r); ops.push({ at: next ? next.start : sd.innerEnd, del: 0, ins: nr.xml, order: nr.r }); }
  }
  if (S.dimension && want.size) {
    const m = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/.exec(S.dimension.ref);
    if (m) {
      const a = { col: colNum(m[1]!), row: Number(m[2]) }, b = m[3] ? { col: colNum(m[3]), row: Number(m[4]) } : a;
      const ref = colName(Math.min(a.col, minC)) + Math.min(a.row, minR) + ':' + colName(Math.max(b.col, maxC)) + Math.max(b.row, maxR);
      const cur = m[3] ? S.dimension.ref : S.dimension.ref + ':' + S.dimension.ref;
      if (ref !== cur) ops.push({ at: S.dimension.start, del: S.dimension.end - S.dimension.start, ins: `<${p}dimension ref="${ref}"/>` });
    }
  }
  return applyOps(xml, ops);
}

/** 式のセルの古い計算結果 <v> を取りのぞく（<f> と属性は残す）→ { xml, count } */
export function stripFormulaValues(xml: string): { xml: string; count: number } {
  const S = parseSheet(xml); const ops: Op[] = [];
  for (const row of S.rows) for (const cell of row.cells) {
    if (!hasFormula(cell)) continue;
    const m = /<((?:[A-Za-z0-9]+:)?)v(?:>[^<]*<\/\1v>|\s*\/>)/.exec(cell.inner);
    if (m) ops.push({ at: cell.tagEnd + m.index, del: m[0].length, ins: '' });
  }
  return { xml: applyOps(xml, ops), count: ops.length };
}
export const sheetHasFormula = (xml: string): boolean => F_RE.test(xml);

/** workbook.xml に fullCalcOnLoad="1" を付ける */
export function setFullCalc(xml: string): string {
  const tk = tokens(xml);
  const root = tk.find((t) => t.kind === 'open')!;
  const p = root.name.includes(':') ? root.name.split(':')[0] + ':' : '';
  const calc = tk.find((t) => t.name === p + 'calcPr' && t.kind !== 'close');
  if (calc) {
    const raw = xml.slice(calc.start, calc.end);
    if (/\sfullCalcOnLoad="(1|true)"/.test(raw)) return xml;
    const neu = raw.replace(/\sfullCalcOnLoad="[^"]*"/, '').replace(/^<([^\s>\/]+)/, '<$1 fullCalcOnLoad="1"');
    return applyOps(xml, [{ at: calc.start, del: raw.length, ins: neu }]);
  }
  for (const name of ['definedNames', 'externalReferences', 'functionGroups', 'sheets']) {      // CT_Workbook の子の順
    const t = [...tk].reverse().find((x) => x.name === p + name && (x.kind === 'close' || x.kind === 'empty'));
    if (t) return applyOps(xml, [{ at: t.end, del: 0, ins: `<${p}calcPr fullCalcOnLoad="1"/>` }]);
  }
  throw new OoxmlError('XML_BROKEN');
}

/* ───────── 画面のための読み取り（格子・候補・入る量） ───────── */
export interface GridCell { ref: string; text: string; s: number; formula: boolean; special: boolean; runs: number; marks: string[] }
export interface Grid { name: string; hidden: boolean; maxRow: number; maxCol: number; cells: Map<string, GridCell>; sheet: Sheet; hasTable: boolean }
export const MARK_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;
export const normMarks = (s: string): string => s.replace(/｛/g, '{').replace(/｝/g, '}');

export function readGrid(pkg: Pkg, wb: Workbook, info: SheetInfo): Grid {
  const xml = getText(pkg, info.part); const S = parseSheet(xml);
  const cells = new Map<string, GridCell>(); let maxRow = 0, maxCol = 0;
  for (const row of S.rows) for (const c of row.cells) {
    const t = cellText(c, wb); const isStr = c.attrs.t === 's' || c.attrs.t === 'inlineStr';
    cells.set(c.ref, { ref: c.ref, text: t.text, s: Number(c.attrs.s ?? 0), formula: hasFormula(c), special: c.attrs.cm !== undefined || c.attrs.vm !== undefined, runs: t.runs,
      marks: isStr ? [...normMarks(t.text).matchAll(MARK_RE)].map((m) => m[1]!) : [] });
    maxRow = Math.max(maxRow, row.r); maxCol = Math.max(maxCol, c.col);
  }
  for (const m of S.merges) { maxRow = Math.max(maxRow, m.r2); maxCol = Math.max(maxCol, m.c2); }
  return { name: info.name, hidden: info.hidden, maxRow, maxCol, cells, sheet: S, hasTable: S.hasTable };
}

/** 入る量の目安（字）。調査 7.2 の 12 と同じ式。 */
export function capacityOf(g: Grid, st: Styles, ref: string): { perLine: number; lines: number; capacity: number } {
  const S = g.sheet; const c = parseRef(ref); const m = mergeAt(S, c.col, c.row) ?? { c1: c.col, r1: c.row, c2: c.col, r2: c.row };
  let W = 0, H = 0;
  for (let col = m.c1; col <= m.c2; col++) W += S.cols.find((x) => col >= x.min && col <= x.max)?.width ?? S.defaultColWidth;
  for (let r = m.r1; r <= m.r2; r++) { const ht = S.rows.find((x) => x.r === r)?.attrs.ht; H += ht ? Number(ht) : S.defaultRowHeight; }
  const s = g.cells.get(colName(m.c1) + m.r1)?.s ?? 0; const xf = st.xfs[s];
  const sz = st.fonts[xf?.fontId ?? 0]?.sz ?? 11; const d = st.fonts[0]?.sz ?? 11;
  const perLine = Math.max(1, Math.floor((W * (d / sz)) / 2));
  const lines = xf?.wrap || m.r2 > m.r1 ? Math.max(1, Math.floor(H / (S.defaultRowHeight * (sz / d)))) : 1;
  return { perLine, lines, capacity: Math.max(1, Math.floor(perLine * lines * 0.85)) };
}

export interface Candidate { sheet: string; ref: string; range: string; labelRef: string | null; label: string; dir: 'left' | 'up' | null; multiline: boolean }
/** 「書ける欄の候補」を出す（決まりは設計 30 の 3.4）。 */
export function proposeCells(g: Grid, st: Styles): Candidate[] {
  const S = g.sheet; const out: Candidate[] = [];
  if (g.hasTable) return out;
  const textAt = (col: number, row: number): { text: string; ref: string } => {
    const m = mergeAt(S, col, row); const ref = m ? colName(m.c1) + m.r1 : colName(col) + row;
    return { text: (g.cells.get(ref)?.text ?? '').trim(), ref };
  };
  const hasBorder = (ref: string): boolean => { const b = st.borders[st.xfs[g.cells.get(ref)?.s ?? 0]?.borderId ?? 0]; return !!b && (b.l || b.r || b.t || b.b); };
  const seen = new Set<string>();
  for (let r = 1; r <= Math.min(g.maxRow, 200); r++) for (let c = 1; c <= Math.min(g.maxCol, 52); c++) {
    const m = mergeAt(S, c, r);
    if (m && !(m.c1 === c && m.r1 === r)) continue;                       // 結合は左上だけ
    const ref = colName(c) + r; const cell = g.cells.get(ref);
    if (seen.has(ref)) continue;
    if (cell && (cell.text.trim() !== '' || cell.formula || cell.special)) continue;
    if (!m && !hasBorder(ref)) continue;                                  // 罫線も結合も無い空きセルは欄とみなさない
    seen.add(ref);
    let label = '', labelRef: string | null = null, dir: Candidate['dir'] = null;
    for (let cc = c - 1; cc >= Math.max(1, c - 8); cc--) { const t = textAt(cc, r); if (t.text) { label = t.text; labelRef = t.ref; dir = 'left'; break; } }
    if (!label) for (let rr = r - 1; rr >= Math.max(1, r - 3); rr--) { const t = textAt(c, rr); if (t.text) { label = t.text; labelRef = t.ref; dir = 'up'; break; } }
    if (!label) continue;                                                 // ラベルの無い空きセルは候補にしない（人が選ぶことはできる）
    if (/^(名|人|歳|才|時|分|月|日|年|円|%|％|組|℃|度)$/.test(label)) continue;   // 単位だけのセルはラベルにしない
    if (/\{\{/.test(normMarks(label))) continue;                         // 目印のセルをラベルにしない
    out.push({ sheet: g.name, ref, range: m ? m.ref : ref, labelRef, label, dir, multiline: !!m && m.r2 > m.r1 });
  }
  return out;
}
