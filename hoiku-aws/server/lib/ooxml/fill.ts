// 記入の入口：書式（Pkg）＋どこに何を入れるか（FillPlan）→ 記入済みのバイト列。出力のたびに自前の検査を通す。
import { OoxmlError, assertBalanced, tokens } from './xml.ts';
import { type Pkg, getText, writePackage, readPackage } from './zip.ts';
import * as X from './xlsx.ts';
import * as D from './docx.ts';

export type Place =
  | { type: 'xlsx_cell'; sheet: string; ref: string }
  | { type: 'docx_cell'; table: number; row: number; cell: number }
  | { type: 'mark'; name: string };
export interface FillItem { key: string; value: string; valueType: 'text' | 'number'; multiline: boolean; places: Place[] }
export interface FillPlan { items: FillItem[] }
export interface FillReport { changedParts: string[]; written: { key: string; place: Place; at: string }[]; marksLeft: string[]; wrapAdded: number; formulasCleared: number }

export function fillPackage(pkg: Pkg, plan: FillPlan, mtime: Date): { bytes: Uint8Array; report: FillReport } {
  const changed = new Map<string, string>();
  const report: FillReport = { changedParts: [], written: [], marksLeft: [], wrapAdded: 0, formulasCleared: 0 };
  const marks: Record<string, string> = {};
  for (const it of plan.items) for (const pl of it.places) if (pl.type === 'mark') marks[pl.name] = it.value;
  const expect: { part: string; ref: string; text: string }[] = [];

  if (pkg.kind === 'xlsx') {
    const wb = X.openWorkbook(pkg);
    const st = wb.stylesPart ? X.parseStyles(getText(pkg, wb.stylesPart)) : null;
    let stylesXml = wb.stylesPart ? getText(pkg, wb.stylesPart) : '';
    const wrapMap = new Map<number, number>();                       // 元の書式番号 → 折り返しつきの番号
    const wrapS = (s: number): number => {
      if (!st || st.xfs[s]?.wrap) return s;
      if (!wrapMap.has(s)) { const r = X.ensureWrapXf(stylesXml, s); stylesXml = r.xml; wrapMap.set(s, r.s); report.wrapAdded++; }
      return wrapMap.get(s)!;
    };
    const bySheet = new Map<string, X.CellEdit[]>();
    const push = (info: X.SheetInfo, e: X.CellEdit): void => { if (!bySheet.has(info.part)) bySheet.set(info.part, []); bySheet.get(info.part)!.push(e); };
    const grids = new Map<string, X.Grid>(); const grid = (i: X.SheetInfo): X.Grid => { if (!grids.has(i.part)) grids.set(i.part, X.readGrid(pkg, wb, i)); return grids.get(i.part)!; };
    // 1) 画面で選んだセル
    for (const it of plan.items) for (const pl of it.places) {
      if (pl.type !== 'xlsx_cell') continue;
      const info = wb.sheets.find((s) => s.name === pl.sheet);
      if (!info) throw new OoxmlError('SHEET_NOT_FOUND', { sheet: pl.sheet });
      const g = grid(info); const ref = X.anchorOf(g.sheet, pl.ref); const cell = g.cells.get(ref);
      if (cell?.formula) throw new OoxmlError('FORMULA_CELL', { ref });
      const e: X.CellEdit = { ref, text: it.value, valueType: it.valueType };
      if (it.multiline && it.value !== '') e.s = wrapS(cell?.s ?? 0);
      push(info, e); expect.push({ part: info.part, ref, text: it.value }); report.written.push({ key: it.key, place: pl, at: `${pl.sheet}!${ref}` });
    }
    // 2) 目印のあるセル（全部のシート）。セルの文字全体を作り直す
    for (const info of wb.sheets) {
      const g = grid(info);
      for (const cell of g.cells.values()) {
        if (!cell.marks.length) continue;
        let any = false;
        const text = X.normMarks(cell.text).replace(X.MARK_RE, (m0, name: string) => {
          if (Object.prototype.hasOwnProperty.call(marks, name)) { any = true; return marks[name]!; }
          if (!report.marksLeft.includes(name)) report.marksLeft.push(name); return m0;
        });
        if (!any) continue;
        const e: X.CellEdit = { ref: cell.ref, text, valueType: 'text' };
        if (text.includes('\n')) e.s = wrapS(cell.s);
        push(info, e); expect.push({ part: info.part, ref: cell.ref, text });
      }
    }
    for (const [part, edits] of bySheet) changed.set(part, X.setCells(getText(pkg, part), edits));
    // 3) 式のあるブック：古い計算結果を消し、開いたときに計算し直させる
    if (bySheet.size > 0) {
      const anyFormula = wb.sheets.some((s) => X.sheetHasFormula(changed.get(s.part) ?? getText(pkg, s.part)));
      if (anyFormula) {
        for (const s of wb.sheets) {
          const r = X.stripFormulaValues(changed.get(s.part) ?? getText(pkg, s.part));
          if (r.count) { changed.set(s.part, r.xml); report.formulasCleared += r.count; }
        }
        const wbXml = getText(pkg, wb.workbookPart); const neu = X.setFullCalc(wbXml);
        if (neu !== wbXml) changed.set(wb.workbookPart, neu);
      }
    }
    if (wrapMap.size && wb.stylesPart) changed.set(wb.stylesPart, stylesXml);
  } else {
    const parts = D.docxParts(pkg);
    const cells: D.DocxCellEdit[] = [];
    for (const it of plan.items) for (const pl of it.places) if (pl.type === 'docx_cell') { cells.push({ table: pl.table, row: pl.row, cell: pl.cell, text: it.value }); report.written.push({ key: it.key, place: pl, at: `table${pl.table}[${pl.row},${pl.cell}]` }); }
    const src = getText(pkg, parts.main);
    const r = D.fillDocXml(src, marks, cells);
    if (r.xml !== src) changed.set(parts.main, r.xml);
    report.marksLeft = r.left;
  }
  report.changedParts = [...changed.keys()];
  const bytes = writePackage(pkg, changed, mtime);
  checkOutput(pkg, bytes, changed, expect, marks);
  return { bytes, report };
}

/** 出力のたびに行う検査。落ちたら OUTPUT_CHECK_FAILED（出力を渡さない）。 */
export function checkOutput(orig: Pkg, outBytes: Uint8Array, changed: Map<string, string>, expect: { part: string; ref: string; text: string }[], marks: Record<string, string>): void {
  const fail = (check: string): never => { throw new OoxmlError('OUTPUT_CHECK_FAILED', { check }); };
  const out = readPackage(outBytes);
  if (out.entries.length !== orig.entries.length) fail('entries');
  orig.entries.forEach((e, i) => {
    const o = out.entries[i]!;
    if (o.name !== e.name) fail('order');
    if (!changed.has(e.name) && Buffer.compare(Buffer.from(o.data), Buffer.from(e.data)) !== 0) fail('untouched:' + e.name);
  });
  for (const name of changed.keys()) { try { assertBalanced(getText(out, name)); } catch { fail('balanced:' + name); } }
  if (orig.kind === 'xlsx') {
    const wb = X.openWorkbook(out); const owb = X.openWorkbook(orig);
    if (wb.sheets.map((s) => s.name + '|' + s.part).join() !== owb.sheets.map((s) => s.name + '|' + s.part).join()) fail('sheets');
    for (const s of wb.sheets) {
      if (!changed.has(s.part)) continue;
      const S = X.parseSheet(getText(out, s.part)); const O = X.parseSheet(getText(orig, s.part));      // parseSheet が行・セルの昇順と重複を確かめる
      if (S.mergeXml !== O.mergeXml) fail('merges:' + s.part);
      const oldRefs = new Set(O.rows.flatMap((r) => r.cells.map((c) => c.ref)));
      const newRefs = new Set(S.rows.flatMap((r) => r.cells.map((c) => c.ref)));
      for (const ref of oldRefs) if (!newRefs.has(ref)) fail('cell-lost:' + ref);
      for (const row of S.rows) for (const c of row.cells) {
        const want = expect.find((e) => e.part === s.part && e.ref === c.ref);
        const oc = O.rows.find((r) => r.r === row.r)?.cells.find((x) => x.col === c.col);
        if (want) { const got = X.cellText(c, wb).text; const w = want.text.replace(/\r\n?/g, '\n'); if (got !== w && got !== w.normalize('NFKC').trim()) fail('value:' + c.ref); }
        else if (oc && !X.hasFormula(oc) && getText(orig, s.part).slice(oc.start, oc.end) !== getText(out, s.part).slice(c.start, c.end)) fail('cell-changed:' + c.ref);
        else if (oc && X.hasFormula(oc) && !X.hasFormula(c)) fail('formula-lost:' + c.ref);
      }
    }
  } else {
    const parts = D.docxParts(out); const x = getText(out, parts.main);
    const M = D.parseDoc(x); const O = D.parseDoc(getText(orig, parts.main));
    const count = (xml: string, name: string): number => tokens(xml).filter((t) => t.name === M.w + name && t.kind !== 'close').length;
    for (const n of ['p', 'tbl', 'tr', 'tc', 'sectPr']) if (count(x, n) !== count(getText(orig, parts.main), n)) fail('count:' + n);
    if (M.tables.length !== O.tables.length) fail('tables');
    for (const p of M.paras) { if (p.inTextbox) continue; for (const m of p.segs.map((s) => s.text).join('').matchAll(D.MARK_RE)) if (Object.prototype.hasOwnProperty.call(marks, m[1]!) && !Object.values(marks).some((v) => v.includes(m[0]))) fail('mark-left:' + m[1]); }
  }
}
