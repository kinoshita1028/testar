// 書式：登録のときに欄を読み取り、書類を作るときに元のファイルの必要なところだけ書きかえる。
import { readPackage, getText } from './lib/ooxml/zip.ts';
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
    if (sc.notices.includes('TPL_MARK_IN_TEXTBOX')) notices.push('図形（テキストボックス）の中の目印は、いまは記入できません。');
    if (sc.notices.includes('TPL_MARK_IN_HEADER_FOOTER')) notices.push('ヘッダー・フッターの中の目印は、いまは記入できません。');
    if (sc.notices.includes('TPL_TRACKED_CHANGES')) notices.push('変更の記録（校閲）が残っています。すべて反映してから登録すると安心です。');
  }
  if (!fields.length) notices.push('記入する欄が見つかりませんでした。書式の中の入れたい場所に {{日付}} {{クラス名}} {{活動}} のような目印を書いてから、もう一度登録してください。');
  return { kind: pkg.kind, fields, notices };
}
const X_label = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 40);

/** 記入済みファイルを作る。値のない欄は空のまま（目印は消す）。 */
export function fillTemplate(bytes: Uint8Array, fields: Field[], values: Record<string, string>, ctx: AutoContext): Uint8Array {
  const pkg = readPackage(bytes);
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
