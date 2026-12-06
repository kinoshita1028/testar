// xlsx から「見出し: 値」のもとになる表を取り出す（fflate で開き、要る部品の XML だけ読む）
import { unzipSync, strFromU8 } from 'fflate';
import { xmlTokens } from './xml.ts';
import { cellText, type Block, type Extracted } from './blocks.ts';

const BUILTIN_DATE = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
export function isDateFormat(code: string): boolean {
  const bare = code.replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/\[[^\]]*\]/g, '').replace(/_.|\*./g, '');
  if (/general/i.test(bare)) return false;
  if (/[ymdhs]/i.test(bare)) return true;
  return /[ge]/i.test(bare) && !/[0#?]/.test(bare);                 // 和暦（ge.m.d）。0.00E+00 は数
}
const WD = ['日', '月', '火', '水', '木', '金', '土'];
export function serialToText(serial: number, date1904: boolean): string {
  const whole = Math.floor(serial); const frac = serial - whole;
  const parts: string[] = [];
  if (whole >= 1) {
    // 1900 年の方式：1 = 1900-01-01。60 = ありもしない 1900-02-29（Excel の有名なまちがい）なので 61 以上は 1 日引く
    const days = date1904 ? whole + 1462 : whole;
    const ms = Date.UTC(1899, 11, 30) + (days < 61 && !date1904 ? days + 1 : days) * 86400000;
    const d = new Date(ms);
    parts.push(`${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日（${WD[d.getUTCDay()]}）`);
  }
  if (frac > 1e-9) {
    const mins = Math.round(frac * 1440); parts.push(`${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`);
  }
  return parts.join(' ') || '0:00';
}
function numText(v: string): string {
  const n = Number(v); if (!Number.isFinite(n)) return v;
  return String(Math.round(n * 1e10) / 1e10);                       // 0.1+0.2 のような端数を落とす
}
function colIndex(ref: string): number { let c = 0; for (const ch of ref) { if (ch >= 'A' && ch <= 'Z') c = c * 26 + (ch.charCodeAt(0) - 64); else break; } return c - 1; }
function rowIndex(ref: string): number { return Number(ref.replace(/^[A-Z]+/, '')); }

export interface XlsxLimits { maxSheets: number; maxRows: number; maxCols: number; maxCells: number }
export const XLSX_LIMITS: XlsxLimits = { maxSheets: 50, maxRows: 5000, maxCols: 60, maxCells: 200_000 };

export function extractXlsx(bytes: Uint8Array, lim: XlsxLimits = XLSX_LIMITS): Extracted {
  const need = /^(xl\/workbook\.xml|xl\/_rels\/workbook\.xml\.rels|xl\/sharedStrings\.xml|xl\/styles\.xml|xl\/worksheets\/[^/]+\.xml)$/;
  const zip = unzipSync(bytes, { filter: (f) => need.test(f.name) && f.originalSize <= 50_000_000 });
  const text = (name: string) => (zip[name] ? strFromU8(zip[name]!) : null);
  const warnings: string[] = [];

  // 共有の文字（<si> の中の <t> をつなぐ。ふりがな <rPh> は捨てる）
  const shared: string[] = [];
  const ss = text('xl/sharedStrings.xml');
  if (ss) { let cur: string | null = null; let inT = false; let skip = 0;
    for (const k of xmlTokens(ss)) {
      if (k.t === 'open' && k.name === 'si') cur = '';
      else if (k.t === 'open' && k.name === 'rPh') skip++;
      else if (k.t === 'close' && k.name === 'rPh') skip--;
      else if (k.t === 'open' && k.name === 't') inT = true;
      else if (k.t === 'close' && k.name === 't') inT = false;
      else if (k.t === 'text' && inT && !skip && cur !== null) cur += k.text;
      else if (k.t === 'close' && k.name === 'si') { shared.push(cur ?? ''); cur = null; }
      else if (k.t === 'empty' && k.name === 'si') shared.push('');
    } }
  // 書式：cellXfs の numFmtId が日付かどうか
  const dateXf: boolean[] = [];
  const st = text('xl/styles.xml');
  if (st) { const custom = new Map<number, string>(); let inXfs = false;
    for (const k of xmlTokens(st)) {
      if (k.t !== 'text' && k.name === 'numFmt' && k.t !== 'close') custom.set(Number(k.attrs.numFmtId), k.attrs.formatCode ?? '');
      else if (k.t === 'open' && k.name === 'cellXfs') inXfs = true;
      else if (k.t === 'close' && k.name === 'cellXfs') inXfs = false;
      else if (inXfs && k.t !== 'text' && k.t !== 'close' && k.name === 'xf') { const id = Number(k.attrs.numFmtId ?? 0); dateXf.push(custom.has(id) ? isDateFormat(custom.get(id)!) : BUILTIN_DATE.has(id)); }
    } }
  // シートの並び・名前・かくしているか
  const wb = text('xl/workbook.xml'); if (!wb) throw new Error('MAT_FILE_BROKEN');
  let date1904 = false; const sheets: { name: string; rid: string; hidden: boolean }[] = [];
  for (const k of xmlTokens(wb)) {
    if (k.t === 'text' || k.t === 'close') continue;
    if (k.name === 'workbookPr' && (k.attrs.date1904 === '1' || k.attrs.date1904 === 'true')) date1904 = true;
    if (k.name === 'sheet') sheets.push({ name: k.attrs.name ?? '', rid: k.attrs['r:id'] ?? '', hidden: (k.attrs.state ?? 'visible') !== 'visible' });
  }
  const rels = new Map<string, string>();
  for (const k of xmlTokens(text('xl/_rels/workbook.xml.rels') ?? '')) if (k.t !== 'text' && k.name === 'Relationship') rels.set(k.attrs.Id ?? '', (k.attrs.Target ?? '').replace(/^\/?(xl\/)?/, 'xl/'));

  const blocks: Block[] = []; let cells = 0;
  for (const sh of sheets.slice(0, lim.maxSheets)) {
    if (sh.hidden) { warnings.push('MAT_WARN_HIDDEN_SHEET'); continue; }           // かくしシートは読まない
    const xml = text(rels.get(sh.rid) ?? ''); if (!xml) continue;
    const grid = new Map<number, Map<number, string>>(); const merges: [number, number, number, number][] = [];
    let cell: { r: number; c: number; t: string; s: number; v: string; f: boolean } | null = null; let where: 'v' | 't' | 'f' | null = null; let truncated = false;
    for (const k of xmlTokens(xml)) {
      if (k.t === 'text') { if (cell && where === 'v') cell.v += k.text; else if (cell && where === 't') cell.v += k.text; continue; }
      if (k.name === 'c' && k.t !== 'close') {
        const ref = k.attrs.r ?? ''; cell = { r: rowIndex(ref), c: colIndex(ref), t: k.attrs.t ?? 'n', s: Number(k.attrs.s ?? 0), v: '', f: false };
        if (k.t === 'empty') cell = null;
      } else if (cell && k.name === 'f') { cell.f = true; where = k.t === 'open' ? 'f' : null; }
      else if (cell && k.name === 'v' && k.t === 'open') where = 'v';
      else if (cell && k.name === 't' && k.t === 'open') where = 't';                // inlineStr
      else if (k.t === 'close' && (k.name === 'v' || k.name === 't' || k.name === 'f')) where = null;
      else if (k.name === 'c' && k.t === 'close' && cell) {
        let out = '';
        if (cell.t === 's') out = shared[Number(cell.v)] ?? '';
        else if (cell.t === 'inlineStr' || cell.t === 'str') out = cell.v;
        else if (cell.t === 'b') out = cell.v === '1' ? 'TRUE' : 'FALSE';
        else if (cell.t === 'e') out = '';                                            // #N/A などは空に
        else if (cell.v !== '') out = dateXf[cell.s] ? serialToText(Number(cell.v), date1904) : numText(cell.v);
        if (cell.f && cell.v === '') warnings.push('MAT_WARN_FORMULA_NO_VALUE');       // 式だけで、計算した値が入っていない
        out = cellText(out);
        if (out && cell.r <= lim.maxRows && cell.c < lim.maxCols && cells < lim.maxCells) {
          if (!grid.has(cell.r)) grid.set(cell.r, new Map()); grid.get(cell.r)!.set(cell.c, out); cells++;
        } else if (out) truncated = true;
        cell = null;
      } else if (k.name === 'mergeCell') {
        const m = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(k.attrs.ref ?? ''); if (m) merges.push([Number(m[2]), colIndex(m[1]!), Number(m[4]), colIndex(m[3]!)]);
      }
    }
    if (truncated) warnings.push('MAT_WARN_TRUNCATED');
    // 結合したセル：左上の値を、結合のすべてのセルに写す（「4月」の縦の結合が各行に入る）
    const spanned = new Set<string>();                                                 // 横に結合した行の印（題の行の見分けに使う）
    for (const [r1, c1, r2, c2] of merges) {
      const v = grid.get(r1)?.get(c1); if (!v) continue;
      for (let r = r1; r <= Math.min(r2, lim.maxRows); r++) for (let c = c1; c <= Math.min(c2, lim.maxCols - 1); c++) {
        if (!grid.has(r)) grid.set(r, new Map()); grid.get(r)!.set(c, v);
      }
      if (c2 > c1 && r1 === r2) spanned.add(`${r1}:${v}`);
    }
    blocks.push(...gridToBlocks(sh.name, grid, spanned));
  }
  return { blocks, pageCount: null, warnings: [...new Set(warnings)] };
}

/** シートのマス目 → 見出し・文・表。空の行で区切った「かたまり」ごとに見る。 */
export function gridToBlocks(sheet: string, grid: Map<number, Map<number, string>>, spanned: Set<string> = new Set()): Block[] {
  const out: Block[] = [{ kind: 'heading', level: 1, text: `シート「${sheet}」` }];
  const rowNos = [...grid.keys()].sort((a, b) => a - b);
  let group: number[] = []; let caption: string | undefined;
  const flush = () => {
    if (!group.length) return;
    // 1 つの値しか無い行（題・注意書き）は表に入れない
    const rows = group.map((n) => ({ n, m: grid.get(n)! }));
    let i = 0;
    while (i < rows.length) {
      const distinct = new Set(rows[i]!.m.values());
      if (distinct.size === 1) { const t = [...distinct][0]!; out.push({ kind: 'para', text: t }); caption = t.slice(0, 80); i++; continue; }
      break;
    }
    const rest = rows.slice(i);
    if (rest.length >= 2) {
      const cols = [...new Set(rest.flatMap((r) => [...r.m.keys()]))].sort((a, b) => a - b);
      const head = rest[0]!;
      const header = cols.map((c) => head.m.get(c) ?? '');
      // 見出しの行らしさ：2 つ以上の列に文字があり、同じ文字のくり返しでない
      const filled = header.filter(Boolean);
      if (filled.length >= 2 && new Set(filled).size === filled.length) {
        // 見出しが空の列は、左の見出し＋番号（結合した見出しの下など）
        const names = header.map((h, j) => h || `${j + 1}列目`);
        out.push({ kind: 'table', sheet, ...(caption ? { caption } : {}), header: names, rows: rest.slice(1).map((r) => ({ n: r.n, cells: cols.map((c) => r.m.get(c) ?? '') })) });
        group = []; return;
      }
    }
    for (const r of rest) out.push({ kind: 'para', text: [...r.m.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]).join(' ｜ ') });
    group = [];
  };
  let prev = -1;
  for (const n of rowNos) { if (prev >= 0 && n - prev > 1) flush(); group.push(n); prev = n; }
  flush();
  void spanned;
  return out;
}
