// 自動で入る欄の値（AI に頼まない）。日付は 'YYYY-MM-DD' の文字列だけで計算する。
const DOW = '日月火水木金土';
const ERAS = [{ name: '令和', from: '2019-05-01', y0: 2018 }, { name: '平成', from: '1989-01-08', y0: 1988 }, { name: '昭和', from: '1926-12-25', y0: 1925 }] as const;
export function parseYmd(iso: string): { y: number; m: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso); if (!m) return null;
  const y = +m[1]!, mo = +m[2]!, d = +m[3]!; const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? { y, m: mo, d } : null;
}
const era = (iso: string): { era: string; year: number } | null => { const e = ERAS.find((x) => iso >= x.from); return e ? { era: e.name, year: parseYmd(iso)!.y - e.y0 } : null; };
const nen = (n: number): string => (n === 1 ? '元' : String(n));
export interface AutoContext { date: string; orgName: string; nurseryName: string; className: string; classStaff: string[]; writer: string }
export const AUTO_SOURCES = ['date', 'date_dow', 'date_wareki', 'date_wareki_dow', 'date_slash', 'year', 'month', 'day', 'wareki_era_year', 'weekday',
  'fiscal_year', 'fiscal_year_wareki', 'org_name', 'nursery_name', 'class_name', 'class_staff', 'writer'] as const;
export type AutoSource = (typeof AUTO_SOURCES)[number];
export function autoValue(src: AutoSource, c: AutoContext): string {
  const p = parseYmd(c.date); if (!p) return src.startsWith('date') || ['year', 'month', 'day', 'weekday', 'wareki_era_year', 'fiscal_year', 'fiscal_year_wareki'].includes(src) ? '' : autoText(src, c);
  const dw = DOW[new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()]!; const e = era(c.date); const fy = p.m >= 4 ? p.y : p.y - 1; const fe = era(`${fy}-04-01`);
  switch (src) {
    case 'date': return `${p.y}年${p.m}月${p.d}日`;
    case 'date_dow': return `${p.y}年${p.m}月${p.d}日（${dw}）`;
    case 'date_wareki': return e ? `${e.era}${nen(e.year)}年${p.m}月${p.d}日` : '';
    case 'date_wareki_dow': return e ? `${e.era}${nen(e.year)}年${p.m}月${p.d}日（${dw}）` : '';
    case 'date_slash': return `${p.y}/${p.m}/${p.d}`;
    case 'year': return String(p.y); case 'month': return String(p.m); case 'day': return String(p.d);
    case 'wareki_era_year': return e ? `${e.era}${nen(e.year)}` : '';
    case 'weekday': return dw;
    case 'fiscal_year': return `${fy}年度`;
    case 'fiscal_year_wareki': return fe ? `${fe.era}${nen(fe.year)}年度` : '';
    default: return autoText(src, c);
  }
}
function autoText(src: AutoSource, c: AutoContext): string {
  switch (src) { case 'org_name': return c.orgName; case 'nursery_name': return c.nurseryName; case 'class_name': return c.className;
    case 'class_staff': return c.classStaff.join('・'); case 'writer': return c.writer; default: return ''; }
}

/** ラベル → 欄の提案（決まりは設計 30 の 3.4）。上から順に、最初に合ったもの。 */
export interface Suggest { kind: 'auto' | 'text'; autoSource?: AutoSource; key: string; input?: 'area' | 'line' | 'number'; ai?: boolean; choices?: string[] }
const DICT: [RegExp, Suggest][] = [
  [/^(日付|年月日|記録日|月日|実施日|日にち|日時)$/, { kind: 'auto', autoSource: 'date_dow', key: 'date' }],
  [/^(曜日|曜)$/, { kind: 'auto', autoSource: 'weekday', key: 'weekday' }],
  [/^年度$/, { kind: 'auto', autoSource: 'fiscal_year', key: 'fiscal_year' }],
  [/^(法人名|法人)$/, { kind: 'auto', autoSource: 'org_name', key: 'org_name' }],
  [/^(園名|施設名|園)$/, { kind: 'auto', autoSource: 'nursery_name', key: 'nursery_name' }],
  [/^(クラス名|クラス|組|組名)$/, { kind: 'auto', autoSource: 'class_name', key: 'class_name' }],
  [/^(担任|担当|担当者|担任名|保育者|クラス担任)$/, { kind: 'auto', autoSource: 'class_staff', key: 'class_staff' }],
  [/^(記入者|記録者|記載者|作成者|記入)$/, { kind: 'auto', autoSource: 'writer', key: 'writer' }],
  [/^(天気|天候)$/, { kind: 'text', key: 'weather', input: 'line', ai: false, choices: ['晴れ', 'くもり', '雨', '雪'] }],
  [/^(出席|出席数|出席人数)$/, { kind: 'text', key: 'present', input: 'number', ai: false }],
  [/^(欠席|欠席数|欠席人数)$/, { kind: 'text', key: 'absent', input: 'number', ai: false }],
  [/^(在籍|在籍数)$/, { kind: 'text', key: 'enrolled', input: 'number', ai: false }],
  [/ねらい/, { kind: 'text', key: 'aim', input: 'area', ai: true }],
  [/活動/, { kind: 'text', key: 'activities', input: 'area', ai: true }],
  [/子どもの(姿|様子)|こどもの(姿|様子)|子供の(姿|様子)/, { kind: 'text', key: 'children', input: 'area', ai: true }],
  [/援助|配慮/, { kind: 'text', key: 'support', input: 'area', ai: true }],
  [/健康|安全|けが|怪我/, { kind: 'text', key: 'health', input: 'area', ai: true }],
  [/評価|反省|振り返り|ふりかえり/, { kind: 'text', key: 'reflection', input: 'area', ai: true }],
  [/連絡|引き継ぎ|引継|申し送り/, { kind: 'text', key: 'contact', input: 'area', ai: true }],
  [/備考|その他|特記/, { kind: 'text', key: 'notes', input: 'area', ai: false }],
];
export const normLabel = (s: string): string => s.normalize('NFKC').replace(/[\s　]+/g, '').replace(/[（(][^）)]*[）)]/g, '').replace(/[：:]+$/, '');
export function suggestFor(label: string): Suggest | null { const n = normLabel(label); for (const [re, s] of DICT) if (re.test(n)) return s; return null; }
