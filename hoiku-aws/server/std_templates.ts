// 標準ひな形（D02）：運営者が用意する、どの法人にも属さない共通のひな形。顧客のデータではないので、アプリに同梱する。
// ファイルは、ここでプログラムから作る（Excel／Word）。法人は、書類ボタンの設定で 自分のひな形に差し替えられる。
// 中身は見本（未決事項：標準ひな形の最終の中身）。欄は {{目印}} で作るので、既存の「書式への記入」がそのまま使える。
import { zipSync, strToU8 } from 'fflate';
import { scanTemplate, type Field } from './forms.ts';

export interface StdRow { label: string; /** 長い文を書く欄（AI が整える） */ long?: boolean; /** AI が整えない（自分で書く） */ self?: boolean }
export interface StdInput { key: string; label: string; /** メモにこの言葉があれば「分かっている」とみなす */ words: string[]; required: boolean; question: string }
export interface StdDef {
  key: string; name: string; kind: 'xlsx' | 'docx'; note: string;
  /** 標準の並びの中での置き場所（カテゴリーの名前） */
  category: string; level: 'all' | 'leader' | 'hq';
  rows: StdRow[]; inputs: StdInput[]; instruction: string; needReview: boolean; needGrounding: boolean; saveDir: string;
}

/** 標準のカテゴリー（業務 → 書類）。本部が、あとから名前を変えたり足したりできる。 */
export const STD_CATEGORIES: { name: string; children: string[] }[] = [
  { name: '保育の記録', children: ['日誌', '個別の記録'] },
  { name: '計画', children: ['週案・月案', '年間の計画'] },
  { name: '行事', children: [] },
  { name: '安全・ヒヤリハット', children: [] },
  { name: '園内の文書（保護者向けでないもの）', children: ['会議・研修'] },
  { name: '労務・契約', children: [] },
  { name: '監査', children: [] },
];

const inp = (key: string, label: string, question: string, words: string[], required = true): StdInput => ({ key, label, question, words, required });
export const STD_TEMPLATES: StdDef[] = [
  { key: 'nisshi', name: '保育日誌（標準）', kind: 'xlsx', category: '日誌', level: 'all', note: 'その日のクラスのようすを書きます。', needReview: false, needGrounding: false, saveDir: '保育日誌',
    rows: [{ label: '日付' }, { label: 'クラス名' }, { label: '記入者' }, { label: '天気' }, { label: '出席' }, { label: '欠席' },
      { label: 'ねらい', long: true }, { label: '主な活動', long: true }, { label: '子どもの様子', long: true }, { label: '健康・安全', long: true }, { label: '連絡・引き継ぎ', long: true }, { label: '評価・反省', long: true }],
    inputs: [inp('activity', '主な活動', 'きょうは、どんな活動をしましたか？', ['活動', 'あそ', '遊', '散歩', '園庭', '製作', '公園', '体操', '絵本']),
      inp('children', '子どもの様子', '子どもたちは、どんなようすでしたか？', ['様子', 'ようす', '楽し', '喜', '泣', '笑', '「', '言っ'], false)],
    instruction: '保育の記録の書き方で、簡潔に書く。' },
  { key: 'shuan', name: '週案（標準）', kind: 'xlsx', category: '週案・月案', level: 'all', note: '1 週間の計画を書きます。', needReview: false, needGrounding: false, saveDir: '週案',
    rows: [{ label: '日付' }, { label: 'クラス名' }, { label: '記入者' }, { label: '週のねらい', long: true }, { label: '月曜日の活動', long: true }, { label: '火曜日の活動', long: true }, { label: '水曜日の活動', long: true },
      { label: '木曜日の活動', long: true }, { label: '金曜日の活動', long: true }, { label: '環境と援助', long: true }, { label: '家庭との連絡', long: true }, { label: '評価・反省', long: true }],
    inputs: [inp('aim', '週のねらい', 'この週の ねらいは 何ですか？', ['ねらい', '目標'])],
    instruction: '計画なので「〜する。」「〜を楽しむ。」の形で書く。メモにない曜日は空にする。' },
  { key: 'hiyari', name: 'ヒヤリハット報告（標準）', kind: 'docx', category: '安全・ヒヤリハット', level: 'all', note: 'ひやりとしたこと・はっとしたことを、短く残します。名前を書いてかまいません。', needReview: false, needGrounding: false, saveDir: 'ヒヤリハット',
    rows: [{ label: '日付' }, { label: '園名' }, { label: '記入者' }, { label: '起きた時間' }, { label: '起きた場所' }, { label: 'クラス・年齢' },
      { label: '何が起きたか', long: true }, { label: 'そのときの対応', long: true }, { label: '考えられる原因', long: true }, { label: '再発を防ぐために', long: true }],
    inputs: [inp('when', '起きた時間', 'それは、何時ごろ（いつ）のことですか？', ['時', '午前', '午後', '朝', '昼', '夕', '午睡', '給食', 'おやつ', '登園', '降園']),
      inp('where', '起きた場所', 'どこで起きましたか？', ['園庭', '保育室', '部屋', 'ホール', '廊下', 'トイレ', '玄関', '公園', '階段', 'テラス', '散歩', '場所', 'プール', '遊具']),
      inp('what', '何が起きたか', '何が起きましたか？（見たままで大丈夫です）', ['転', 'ぶつ', '落ち', '誤', 'はさ', '噛', 'かみ', '飛び出', 'けが', '口に', 'すべ', '倒', '起き']),
      inp('action', 'そのときの対応', 'そのとき、どう対応しましたか？', ['対応', '冷や', '確認', '報告', '連絡', '声をかけ', '止め', '見守', '手当'])],
    instruction: '事実（見たこと・したこと）と、考え（原因・防ぐ方法）を分けて書く。メモにないけがの程度や原因を、想像で書かない。' },
  { key: 'gyoji', name: '行事計画（標準）', kind: 'docx', category: '行事', level: 'leader', note: '行事のねらい・流れ・役割を まとめます。', needReview: false, needGrounding: false, saveDir: '行事',
    rows: [{ label: '行事の名前' }, { label: '実施日' }, { label: '園名' }, { label: '記入者' }, { label: 'ねらい', long: true }, { label: '内容と流れ', long: true }, { label: '準備するもの', long: true },
      { label: '役割の分担', long: true }, { label: '安全への配慮', long: true }, { label: '雨のとき', long: true }],
    inputs: [inp('name', '行事の名前', '何の行事ですか？', ['会', '遠足', '運動会', '発表', '訓練', 'まつり', '祭', '式', '参観', '行事'])],
    instruction: '計画なので、だれが・いつ・何をするかが分かるように、短い文で書く。' },
  { key: 'kaigi', name: '会議録（標準）', kind: 'docx', category: '会議・研修', level: 'all', note: '職員会議・打ち合わせの記録です。', needReview: false, needGrounding: false, saveDir: '会議録',
    rows: [{ label: '日付' }, { label: '園名' }, { label: '記入者' }, { label: '会議の名前' }, { label: '出席者' }, { label: '話し合ったこと', long: true }, { label: '決まったこと', long: true }, { label: '次回までにすること', long: true }],
    inputs: [inp('decided', '決まったこと', '決まったことは 何ですか？（なければ「なし」）', ['決ま', '決定', 'することにし', 'なし'])],
    instruction: '話し合ったことと、決まったことを分ける。だれが言ったかは、メモにあるときだけ書く。' },
  { key: 'kansa', name: '監査の自己点検メモ（標準）', kind: 'docx', category: '監査', level: 'hq', note: '本部向け。数字や名前は、もとの資料と照らして確かめます。', needReview: true, needGrounding: true, saveDir: '監査',
    rows: [{ label: '日付' }, { label: '園名' }, { label: '記入者' }, { label: '点検した項目' }, { label: '確かめたこと', long: true }, { label: '足りなかったこと', long: true }, { label: '直す予定', long: true }],
    inputs: [inp('item', '点検した項目', 'どの項目を 点検しましたか？', ['項目', '点検', '帳簿', '記録', '計画', '名簿', '避難', '健康診断'])],
    instruction: '確かめた事実だけを書く。メモにない数字・日付・名前を足さない。' },
];
export const stdDef = (key: string): StdDef | null => STD_TEMPLATES.find((t) => t.key === key) ?? null;

/* ---------- ファイルを作る（最小の Word／Excel） ---------- */
const x = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const MTIME = new Date('2026-01-01T00:00:00Z');
const zip = (parts: Record<string, string>): Uint8Array => zipSync(Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, [strToU8(v), { level: 6, mtime: MTIME }]])) as any);
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const RELS = (target: string, type: string) => `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/></Relationships>`;

/** Word：題名と、「見出し｜{{目印}}」の表 */
export function buildDocx(title: string, rows: StdRow[]): Uint8Array {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const run = (t: string, bold = false, size = 21) => `<w:r><w:rPr><w:rFonts w:ascii="Yu Gothic" w:hAnsi="Yu Gothic" w:eastAsia="Yu Gothic"/>${bold ? '<w:b/>' : ''}<w:sz w:val="${size}"/></w:rPr><w:t xml:space="preserve">${x(t)}</w:t></w:r>`;
  const cell = (w: number, inner: string, shade = false) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${shade ? '<w:shd w:val="clear" w:color="auto" w:fill="EEF3F8"/>' : ''}</w:tcPr><w:p>${inner}</w:p></w:tc>`;
  const border = (n: string) => `<w:${n} w:val="single" w:sz="4" w:space="0" w:color="808080"/>`;
  const tr = (r: StdRow) => `<w:tr>${r.long ? '<w:trPr><w:trHeight w:val="1400"/></w:trPr>' : ''}${cell(2400, run(r.label, true), true)}${cell(7200, run(`{{${r.label}}}`))}</w:tr>`;
  const doc = `${XML}<w:document ${W}><w:body><w:p><w:pPr><w:jc w:val="center"/><w:spacing w:after="200"/></w:pPr>${run(title, true, 32)}</w:p>
<w:tbl><w:tblPr><w:tblW w:w="9600" w:type="dxa"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('')}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="7200"/></w:tblGrid>${rows.map(tr).join('')}</w:tbl>
<w:p/><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  return zip({
    '[Content_Types].xml': `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': RELS('word/document.xml', 'officeDocument'),
    'word/document.xml': doc,
  });
}

/** Excel：題名と、「見出し｜{{目印}}（B〜E を結合）」の表 */
export function buildXlsx(title: string, rows: StdRow[]): Uint8Array {
  const is = (ref: string, s: number, t: string) => `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${x(t)}</t></is></c>`;
  const blank = (ref: string, s: number) => `<c r="${ref}" s="${s}"/>`;
  const body: string[] = [`<row r="1" ht="30" customHeight="1">${is('A1', 3, title)}${['B1', 'C1', 'D1', 'E1'].map((r) => blank(r, 3)).join('')}</row>`];
  const merges = ['A1:E1'];
  rows.forEach((r, i) => {
    const n = i + 3;
    body.push(`<row r="${n}" ht="${r.long ? 78 : 24}" customHeight="1">${is(`A${n}`, 1, r.label)}${is(`B${n}`, 2, `{{${r.label}}}`)}${['C', 'D', 'E'].map((c) => blank(c + n, 2)).join('')}</row>`);
    merges.push(`B${n}:E${n}`);
  });
  const sheet = `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="18"/>
<cols><col min="1" max="1" width="20" customWidth="1"/><col min="2" max="5" width="17" customWidth="1"/></cols><sheetData>${body.join('')}</sheetData><mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>
<pageMargins left="0.6" right="0.6" top="0.7" bottom="0.7" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="portrait" fitToHeight="0"/></worksheet>`;
  const bd = (on: boolean) => (on ? '<border><left style="thin"><color rgb="FF808080"/></left><right style="thin"><color rgb="FF808080"/></right><top style="thin"><color rgb="FF808080"/></top><bottom style="thin"><color rgb="FF808080"/></bottom><diagonal/></border>' : '<border><left/><right/><top/><bottom/><diagonal/></border>');
  const styles = `${XML}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="3"><font><sz val="11"/><name val="Yu Gothic"/></font><font><b/><sz val="11"/><name val="Yu Gothic"/></font><font><b/><sz val="16"/><name val="Yu Gothic"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEEF3F8"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2">${bd(false)}${bd(true)}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  return zip({
    '[Content_Types].xml': `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    '_rels/.rels': RELS('xl/workbook.xml', 'officeDocument'),
    'xl/workbook.xml': `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="記入" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': styles,
    'xl/worksheets/sheet1.xml': sheet,
  });
}

export interface BuiltTemplate { name: string; kind: 'xlsx' | 'docx'; filename: string; bytes: Uint8Array; fields: Field[] }
/** 見出しの並びから、ひな形（ファイルと欄）を作る。長い欄は「AI が整える欄」にする。 */
export function buildTemplate(name: string, kind: 'xlsx' | 'docx', rows: StdRow[]): BuiltTemplate {
  const seen = new Set<string>();
  const clean = rows.map((r) => ({ ...r, label: String(r.label ?? '').replace(/[{}｛｝\u0000-\u001f]/g, '').trim().slice(0, 30) })).filter((r) => r.label && !seen.has(r.label) && !!seen.add(r.label)).slice(0, 30);
  const title = name.replace(/（標準）$/, '');
  const bytes = kind === 'xlsx' ? buildXlsx(title, clean) : buildDocx(title, clean);
  const filename = `${title}.${kind}`;
  const fields = scanTemplate(bytes, filename).fields.map((f) => {
    const r = clean.find((c) => c.label === f.label);
    if (f.kind !== 'text' || !r?.long) return f;
    return { ...f, input: 'area' as const, multiline: true, ai: !r.self };
  });
  return { name, kind, filename, bytes, fields };
}
const cache = new Map<string, BuiltTemplate>();
/** 標準ひな形を 1 つ（はじめて使うときに作って、覚えておく。中身はどの法人でも同じ） */
export function stdTemplate(key: string): BuiltTemplate | null {
  const d = stdDef(key); if (!d) return null;
  let t = cache.get(key); if (!t) { t = buildTemplate(d.name, d.kind, d.rows); cache.set(key, t); }
  return t;
}
