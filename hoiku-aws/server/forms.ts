// 書式：登録のときに欄を読み取り、書類を作るときに元のファイルの必要なところだけ書きかえる。
import { readPackage, getText, type Pkg } from './lib/ooxml/zip.ts';
import * as X from './lib/ooxml/xlsx.ts';
import * as D from './lib/ooxml/docx.ts';
import { fillPackage, type FillItem, type Place } from './lib/ooxml/fill.ts';
import { autoValue, suggestFor, AUTO_SOURCES, type AutoContext, type AutoSource } from './lib/ooxml/fields.ts';

export interface Field {
  key: string; label: string; kind: 'auto' | 'text'; autoSource?: AutoSource;
  input: 'area' | 'line' | 'number'; ai: boolean; choices?: string[]; multiline: boolean; places: Place[]; where: string;
}
export const AUTO_LABELS: Record<string, string> = { date: '日付（2026年12月3日）', date_dow: '日付と曜日（2026年12月3日（木））', date_wareki: '和暦の日付（令和8年12月3日）', date_wareki_dow: '和暦の日付と曜日',
  date_slash: '日付（2026/12/3）', year: '年', month: '月', day: '日', wareki_era_year: '和暦の年（令和8）', weekday: '曜日', fiscal_year: '年度', fiscal_year_wareki: '和暦の年度',
  org_name: '法人名', nursery_name: '園名', class_name: 'クラス名', class_staff: '担当者（クラスの担任）', writer: '記入者（書いた人）' };
export { AUTO_SOURCES };
export class FormError extends Error {}

export function scanTemplate(bytes: Uint8Array, filename: string): { kind: 'xlsx' | 'docx'; fields: Field[]; notices: string[] } {
  let pkg; try { pkg = readPackage(bytes); } catch { throw new FormError('このファイルは開けませんでした。Excel（.xlsx）か Word（.docx）のファイルを登録してください（古い形式の .xls / .doc は、保存し直してから登録してください）。'); }
  const fields: Field[] = []; const notices: string[] = []; const used = new Map<string, number>();
  const uniq = (k: string) => { const n = (used.get(k) ?? 0) + 1; used.set(k, n); return n === 1 ? k : `${k}_${n}`; };
  const add = (label: string, place: Place, where: string, multiline: boolean) => {
    const sg = suggestFor(label);
    const same = fields.find((f) => f.label === label && f.places[0]!.type === 'mark' && place.type === 'mark');
    if (same) return;
    if (sg?.kind === 'auto') fields.push({ key: uniq(sg.key), label, kind: 'auto', autoSource: sg.autoSource, input: 'line', ai: false, multiline: false, places: [place], where });
    else fields.push({ key: uniq(sg?.key ?? 'f'), label, kind: 'text', input: sg?.input ?? (multiline ? 'area' : 'line'), ai: sg ? !!sg.ai : multiline, choices: sg?.choices, multiline: multiline || sg?.input === 'area', places: [place], where });
  };
  if (pkg.kind === 'xlsx') {
    const wb = X.openWorkbook(pkg); const st = X.parseStyles(wb.stylesPart ? getText(pkg, wb.stylesPart) : '<styleSheet/>');
    for (const info of wb.sheets) {
      if (info.hidden) continue;
      const g = X.readGrid(pkg, wb, info);
      const marks = new Set<string>(); for (const c of g.cells.values()) for (const m of c.marks) marks.add(m);
      for (const m of marks) add(m, { type: 'mark', name: m }, `目印 {{${m}}}`, false);
      for (const c of X.proposeCells(g, st)) add(X_label(c.label), { type: 'xlsx_cell', sheet: c.sheet, ref: c.ref }, `${c.sheet} の ${c.range}`, c.multiline);
    }
  } else {
    const sc = D.scanDoc(pkg);
    for (const m of sc.marks) add(m, { type: 'mark', name: m }, `目印 {{${m}}}`, false);
    for (const b of sc.blankCells) add(X_label(b.label), { type: 'docx_cell', table: b.table, row: b.row, cell: b.cell }, `表${b.table + 1} の ${b.row + 1}行め`, true);
    for (const m of sideMarks(pkg)) add(m, { type: 'mark', name: m }, `目印 {{${m}}}（ヘッダー・フッター）`, false);
    orderByDocument(fields, getText(pkg, D.docxParts(pkg).main));
    if (sc.notices.includes('TPL_MARK_IN_TEXTBOX')) notices.push('図形（テキストボックス）の中の目印は、いまは記入できません。');
    if (sc.notices.includes('TPL_TRACKED_CHANGES')) notices.push('変更の記録（校閲）が残っています。すべて反映してから登録すると安心です。');
  }
  if (!fields.length) notices.push('記入する欄が見つかりませんでした。書式の中の入れたい場所に {{日付}} {{クラス名}} {{活動}} のような目印を書いてから、もう一度登録してください。');
  return { kind: pkg.kind, fields, notices };
}
const X_label = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 40);

/* ---------- Word のヘッダー・フッター（本文の外）にある目印 ---------- */
const PARA_RE = /<w:p(?:\s[^>]*)?>(?:(?!<w:p[\s>])[\s\S])*?<\/w:p>/g;
const T_RE = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g;
const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const escXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const normMarks = (s: string) => s.replace(/｛/g, '{').replace(/｝/g, '}');   // 1 字 → 1 字なので位置はずれない
const sideParts = (pkg: Pkg): string[] => (pkg.kind === 'docx' ? D.docxParts(pkg).others.filter((n) => /(header|footer)\d*\.xml$/i.test(n)) : []);
/** ヘッダー・フッターに書いてある目印の名前 */
function sideMarks(pkg: Pkg): string[] {
  const out = new Set<string>();
  for (const name of sideParts(pkg)) for (const para of getText(pkg, name).match(PARA_RE) ?? []) {
    const full = normMarks([...para.matchAll(T_RE)].map((m) => unesc(m[1]!)).join(''));
    for (const m of full.matchAll(D.MARK_RE)) out.add(m[1]!);
  }
  return [...out];
}
/** 1 つの部品の中の目印を値に置きかえる。目印がいくつかの文字のまとまりに分かれていても、はじめのまとまりに値を入れる。 */
export function fillMarksInXml(xml: string, marks: Record<string, string>): string {
  return xml.replace(PARA_RE, (para) => {
    const segs = [...para.matchAll(T_RE)].map((m) => { const start = m.index! + m[0].indexOf('>') + 1; return { start, end: start + m[1]!.length, text: unesc(m[1]!) }; });
    const full = segs.map((s) => s.text).join(''); const norm = normMarks(full);
    if (!norm.includes('{{') || norm.length !== full.length) return para;
    const bounds: [number, number][] = []; let n = 0; for (const s of segs) { bounds.push([n, n + s.text.length]); n += s.text.length; }
    const out = segs.map(() => ''); let cur = 0, any = false;
    const keep = (from: number, to: number) => bounds.forEach(([a, b], i) => { if (b > from && a < to) out[i] += full.slice(Math.max(a, from), Math.min(b, to)); });
    for (const m of norm.matchAll(D.MARK_RE)) {
      if (!Object.prototype.hasOwnProperty.call(marks, m[1]!)) continue;
      keep(cur, m.index!); out[bounds.findIndex(([, b]) => b > m.index!)] += marks[m[1]!]!.replace(/\s*\n\s*/g, ' '); cur = m.index! + m[0].length; any = true;
    }
    if (!any) return para;
    keep(cur, full.length);
    let res = para; for (let i = segs.length - 1; i >= 0; i--) res = res.slice(0, segs[i]!.start) + escXml(out[i]!) + res.slice(segs[i]!.end);
    return res.replace(/<w:t>/g, '<w:t xml:space="preserve">');
  });
}
/** Word の欄を、文書に出てくる順にならべる（目印と表の欄がまざっていても、画面で上から順に書けるように）。 */
function orderByDocument(fields: Field[], mainXml: string): void {
  const plain = normMarks(unesc(mainXml.replace(/<[^>]+>/g, ''))).replace(/\s+/g, '');
  let lastCell = 0;   // 表の欄は上から順に読み取っているので、見出しは前の欄より後ろでさがす
  const at = fields.map((f, i) => {
    const pl = f.places[0]!; let p = -1;
    if (pl.type === 'mark') p = plain.indexOf('{{' + pl.name.replace(/\s+/g, '') + '}}');
    else if (pl.type === 'docx_cell') { p = plain.indexOf(f.label.replace(/\s+/g, ''), lastCell); if (p < 0) p = lastCell; else lastCell = p + 1; }
    return { f, p: p < 0 ? Number.MAX_SAFE_INTEGER : p, i };
  });
  at.sort((a, b) => a.p - b.p || a.i - b.i);
  fields.splice(0, fields.length, ...at.map((x) => x.f));
}

/** 記入済みファイルを作る。値のない欄は空のまま（目印は消す）。 */
export function fillTemplate(bytes: Uint8Array, fields: Field[], values: Record<string, string>, ctx: AutoContext): Uint8Array {
  let pkg = readPackage(bytes);
  // Word：ヘッダー・フッターの目印は、先にここで書きかえておく（本文は下の fillPackage が書く）
  const side = sideParts(pkg);
  if (side.length) {
    const marks: Record<string, string> = {};
    for (const f of fields) for (const pl of f.places) if (pl.type === 'mark') marks[pl.name] = f.kind === 'auto' ? autoValue(f.autoSource ?? 'date', ctx) : String(values[f.key] ?? '');
    const enc = new TextEncoder();
    pkg = { ...pkg, entries: pkg.entries.map((e) => { if (!side.includes(e.name)) return e; const src = getText(pkg, e.name); const neu = fillMarksInXml(src, marks); return neu === src ? e : { name: e.name, data: enc.encode(neu) }; }) };
  }
  const items: FillItem[] = fields.map((f) => {
    const value = f.kind === 'auto' ? autoValue(f.autoSource ?? 'date', ctx) : String(values[f.key] ?? '');
    const num = f.input === 'number' && /^\d+(\.\d+)?$/.test(value.normalize('NFKC').trim());
    return { key: f.key, value: num ? value.normalize('NFKC').trim() : value, valueType: num ? 'number' : 'text', multiline: f.multiline || /\n/.test(value), places: f.places };
  });
  return fillPackage(pkg, { items }, new Date('2026-01-01T00:00:00Z')).bytes;
}
export const autoValues = (fields: Field[], ctx: AutoContext): Record<string, string> =>
  Object.fromEntries(fields.filter((f) => f.kind === 'auto').map((f) => [f.key, autoValue(f.autoSource ?? 'date', ctx)]));

/** 入力メモにないことが足されていないかを、プログラムで照らす（数字・時刻・「」の発言・◯◯ちゃん／くん／さん）。 */
export function groundingFlags(memo: string, values: Record<string, string>, extra = ''): { key: string; phrase: string; reason: string }[] {
  const base = (memo + '\n' + extra).normalize('NFKC'); const out: { key: string; phrase: string; reason: string }[] = [];
  const seen = new Set<string>();
  const push = (key: string, phrase: string, reason: string) => { const k = key + '|' + phrase; if (!seen.has(k)) { seen.add(k); out.push({ key, phrase, reason }); } };
  for (const [key, raw] of Object.entries(values)) {
    const v = String(raw ?? '');
    for (const m of v.matchAll(/「([^」]{1,60})」/g)) if (!base.includes(m[1]!.normalize('NFKC'))) push(key, m[0], '入力メモにない発言です');
    for (const m of v.matchAll(/[0-9０-９]+(?:[.:：][0-9０-９]+)?\s*(?:時|分|人|名|回|歳|才|度|cm|㎝|個|枚|月|日)?/g)) {
      const n = m[0].normalize('NFKC').replace(/\s/g, ''); const digits = /[0-9]+(?:[.:][0-9]+)?/.exec(n)?.[0] ?? '';
      if (digits && !base.includes(digits)) push(key, m[0].trim(), '入力メモにない数字です');
    }
    for (const m of v.matchAll(/([A-Za-zＡ-Ｚぁ-んァ-ヶ一-龠々]{1,8})(ちゃん|くん|君|さん|先生)/g)) {
      const name = m[1]!.normalize('NFKC'); if (/^(お母|お父|みな|皆|保護者|お子|子ども|こども|職員|園長|主任|保育者)$/.test(name)) continue;
      if (!base.includes(name + m[2]!.normalize('NFKC')) && !base.includes(name)) push(key, m[0], '入力メモにない名前です');
    }
  }
  return out;
}
