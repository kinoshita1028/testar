// 業務機能（A06・F01・F02・F03・F07・F09）：職員台帳、シフト、給与の目安、各園の状況。
// データの本体は保存先（storeFor）の「業務/…」に、JSON と、人が開ける Excel の両方で置く。DB には「どこに置いたか」と設定だけ。
//   業務/職員台帳/職員台帳.json ・ 職員台帳.xlsx                    … 本部だけ（機能 labor）。時給・月給が入る
//   業務/シフト/データ/<園ID>/<月>.json ・ 業務/シフト/<園名>/<月> シフト.xlsx   … 氏名と職種だけ（台帳の金額は入れない）
//   業務/給与/データ/<園ID>/<月>.json ・ 業務/給与/<園名>/<月> 給与の目安.xlsx   … 園長（自園）と本部（機能 payroll）
import type { Hono } from 'hono';
import { randomUUID } from 'node:crypto';
import type { Me } from './auth.ts';
import { type Deps, type Env, HttpError, bad, forbidden, notFound, str, isUuid, uuidOrNull, audit, readUpload, download } from './http.ts';
import { requireFeature, hasFeature } from './features.ts';
import { storeFor, getJson, putJson, storageInfo, type Store } from './storage.ts';
import { meteredAi } from './usage.ts';
import { readTable, type RawRow } from './app.ts';
import { todayJst } from './materials.ts';
import { tableXlsx, type XSheet } from './biz_xlsx.ts';
import { type Pattern, type Slot, type ShiftData, type ShiftRow, type PayStaff, DEFAULT_PATTERNS, DEFAULT_SLOTS, cleanPatterns, cleanSlots, cleanRules, cleanCells, coverOfDay, shiftStats, ruleDraft,
  payrollTable, isMonth, daysIn, weekday, prevMonth, hoursOf, dayWork, DEFAULT_RULES } from './payroll.ts';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const PAY_NOTE = 'この表は、シフトの時刻から出した「目安」です。実際の給与は、出勤の記録・手当・控除などで変わります。給与ソフトや社会保険労務士の確認が要ります。';
const WD = '日月火水木金土';

/* ================= 職員台帳（F02・F03・A06） ================= */
export interface Staff { id: string; no: string; name: string; nurseryId: string | null; job: string; employment: string; payType: 'hourly' | 'monthly' | ''; wage: number; hoursPerDay: number; monthlyHours: number; note: string; active: boolean }
/** 標準の表のひな形（どの法人でも使える列）。label＝Excel の見出し、re＝取り込みで同じ意味とみなす見出し（別のツールから書き出した表の ゆれを受ける） */
export const STAFF_FIELDS: { key: string; label: string; re: RegExp; hint?: string }[] = [
  { key: 'no', label: '職員番号', re: /^(職員番号|社員番号|従業員番号|職員コード|社員コード|従業員コード|職員id|社員id|番号|no|コード|id)$/ },
  { key: 'name', label: '氏名', re: /^(氏名|名前|職員名|職員氏名|社員名|従業員名|氏名漢字|なまえ|お名前|name)$/ },
  { key: 'nursery', label: '園', re: /^(園|園名|所属|所属園|保育園|保育園名|施設|施設名|勤務園|勤務先|事業所|事業所名|部署|部門)$/ },
  { key: 'job', label: '職種', re: /^(職種|職名|役職|資格|職務|担当|職位|job)$/ },
  { key: 'employment', label: '雇用形態', re: /^(雇用形態|雇用区分|雇用|勤務形態|契約形態|区分|身分|常勤非常勤|正規非正規)$/ },
  { key: 'payType', label: '給与の形', re: /^(給与の形|給与形態|給与区分|賃金形態|支給形態|時給月給|給与種別)$/, hint: '時給 か 月給' },
  { key: 'hourly', label: '時給', re: /^(時給|時間給|時給額|時間単価|単価)$/ },
  { key: 'monthly', label: '月給', re: /^(月給|月額|基本給|月給額|基本給額|本給|基本給月額)$/ },
  { key: 'hoursPerDay', label: '1日の所定時間', re: /^(1日の所定時間|所定時間|所定労働時間|1日の所定労働時間|日所定時間|1日の勤務時間|契約時間)$/ },
  { key: 'monthlyHours', label: '月の所定時間', re: /^(月の所定時間|月所定時間|月の所定労働時間|月所定労働時間|月平均所定労働時間|月間所定時間)$/ },
  { key: 'note', label: 'メモ', re: /^(メモ|備考|摘要|note)$/ },
];
const normHead = (s: string) => s.normalize('NFKC').replace(/[\s　]+/g, '').replace(/[（(][^）)]*[）)]/g, '').replace(/[:：*※]+$/, '').toLowerCase();
const squash = (s: string) => s.normalize('NFKC').replace(/[\s　]+/g, '');
/** 「1,200円」「２５万」などを数字に（読めなければ 0） */
export function moneyOf(v: unknown): number {
  const s = String(v ?? '').normalize('NFKC').replace(/[,，\s円¥￥]/g, ''); if (!s) return 0;
  const man = /^(\d+(?:\.\d+)?)万(\d+)?$/.exec(s); if (man) return Math.round(Number(man[1]) * 10000 + Number(man[2] ?? 0));
  const n = Number(s.replace(/[^\d.]/g, '')); return Number.isFinite(n) && n >= 0 && n < 100_000_000 ? n : 0;
}
/** 「7時間45分」「7:45」「7.75」を時間の数字に */
export function hoursFrom(v: unknown): number {
  const s = String(v ?? '').normalize('NFKC').replace(/\s/g, ''); if (!s) return 0;
  const a = /^(\d+)時間(?:(\d+)分)?$/.exec(s) ?? /^(\d+):(\d{2})$/.exec(s); if (a) return Math.round((Number(a[1]) + Number(a[2] ?? 0) / 60) * 100) / 100;
  const n = Number(s.replace(/[^\d.]/g, '')); return Number.isFinite(n) && n >= 0 && n <= 744 ? n : 0;
}
/** 見出しの行をさがし、列の意味を決める。custom＝法人が決めた列の対応 { 項目: 見出しの文字 }（あれば そちらが先） */
export function mapStaffColumns(rows: RawRow[], custom: Record<string, string> = {}): { headerAt: number; headers: string[]; mapping: Record<string, number> } {
  const cust = Object.entries(custom).filter(([k, v]) => STAFF_FIELDS.some((f) => f.key === k) && typeof v === 'string' && v).map(([k, v]) => [k, normHead(v)] as const);
  let best = { headerAt: -1, headers: [] as string[], mapping: {} as Record<string, number>, score: 0 };
  rows.slice(0, 30).forEach((r, at) => {
    const heads = r.cells.map(normHead); const mapping: Record<string, number> = {};
    for (const [k, h] of cust) { const i = heads.indexOf(h); if (i >= 0) mapping[k] = i; }
    for (const f of STAFF_FIELDS) { if (mapping[f.key] !== undefined) continue; const i = heads.findIndex((h, j) => f.re.test(h) && !Object.values(mapping).includes(j)); if (i >= 0) mapping[f.key] = i; }
    const score = Object.keys(mapping).length;
    if (mapping.name !== undefined && score >= 2 && score > best.score) best = { headerAt: at, headers: r.cells.slice(), mapping, score };
  });
  return { headerAt: best.headerAt, headers: best.headers, mapping: best.mapping };
}
const staffXlsx = (list: Staff[], nurseryName: (id: string | null) => string): Uint8Array => tableXlsx([{
  name: '職員台帳', title: '職員台帳', notes: ['この表は ほいくAI が書き出したものです。直すときは、ほいくAI の「職員台帳」で直すか、この形の表を取り込んでください。'],
  header: STAFF_FIELDS.map((f) => f.label), widths: [12, 18, 22, 14, 12, 10, 10, 12, 14, 14, 30],
  rows: list.map((s) => [s.no, s.name, nurseryName(s.nurseryId), s.job, s.employment, s.payType === 'hourly' ? '時給' : s.payType === 'monthly' ? '月給' : '', s.payType === 'hourly' ? s.wage : '', s.payType === 'monthly' ? s.wage : '', s.hoursPerDay || '', s.monthlyHours || '', s.note]),
}]);
/** 標準の表のひな形（空の表に、書き方の見本を 2 行）。見本の人は架空。 */
export const staffTemplateXlsx = (): Uint8Array => tableXlsx([{
  name: '職員台帳', title: '職員台帳（ひな形）', notes: ['2 行の見本を消して、職員を 1 行に 1 人ずつ入れてください。「給与の形」は 時給 か 月給。見出しの名前が少し ちがっても読み取ります。'],
  header: STAFF_FIELDS.map((f) => f.label), widths: [12, 18, 22, 14, 12, 10, 10, 12, 14, 14, 30],
  rows: [['001', '見本 たろう', 'みほん第一保育園', '保育士', '正規', '月給', '', 220000, 8, 160, ''], ['002', '見本 はなこ', 'みほん第一保育園', '保育補助', 'パート', '時給', 1200, '', 5, '', '午前のみ']],
}]);

/* ================= シフトの Excel ================= */
function shiftXlsx(data: ShiftData, nurseryName: string): Uint8Array {
  const days = daysIn(data.month); const pat = new Map(data.patterns.map((p) => [p.key, p])); const dayHead = Array.from({ length: days }, (_x, i) => `${i + 1}(${WD[weekday(data.month, i + 1)]})`);
  const rules = DEFAULT_RULES;
  const main: XSheet = { name: 'シフト', title: `${nurseryName}　${data.month.replace('-', '年')}月　シフト${data.status === 'fixed' ? '' : '（下書き）'}`, notes: ['ほいくAI が書き出した表です。直すときは、ほいくAI の「シフト」で直してください（この Excel を直しても、ほいくAI には反映されません）。'],
    header: ['氏名', '職種', ...dayHead, '勤務日数', '時間'], widths: [16, 12, ...dayHead.map(() => 6), 9, 8],
    rows: data.rows.map((r) => { let n = 0, min = 0; const cells = Array.from({ length: days }, (_x, i) => { const p = pat.get(data.cells[r.id]?.[String(i + 1)] ?? ''); if (p && !p.off) { n++; min += dayWork(p, 1, rules).work; } return p?.short ?? ''; }); return [r.name, r.job, ...cells, n, hoursOf(min)]; }) };
  const covers = Array.from({ length: days }, (_x, i) => coverOfDay(data, i + 1));
  const cover: XSheet = { name: '人数', title: '時間帯ごとの人数（いちばん少ない時の人数）', notes: ['「必要」より少ない日は、人が足りません。日曜は数えていません。'], header: ['時間帯', '必要(平日)', '必要(土)', ...dayHead], widths: [14, 10, 10, ...dayHead.map(() => 6)],
    rows: data.slots.map((s, i) => [`${s.name} ${s.from}〜${s.to}`, s.need, s.needSat, ...covers.map((c) => c.slots[i]!.have)]) };
  const legend: XSheet = { name: '勤務の型', header: ['しるし', '名前', '始まり', '終わり', '休憩(分)'], widths: [8, 14, 10, 10, 10], rows: data.patterns.map((p) => [p.short, p.name, p.start, p.end, p.off ? '' : p.breakMin]) };
  return tableXlsx([main, cover, legend]);
}

/* ================= 保存先での置き場所（決まり） ================= */
const safeName = (s: string) => s.normalize('NFC').replace(/[\\/\u0000-\u001f\u007f]/g, '_').replace(/^\.+/, '_').trim().slice(0, 80) || '園';
const LEDGER = '業務/職員台帳/職員台帳.json', LEDGER_X = '業務/職員台帳/職員台帳.xlsx';
const shiftPath = (nid: string, month: string) => `業務/シフト/データ/${nid}/${month}.json`;
const shiftXPath = (nname: string, month: string, extra = '') => `業務/シフト/${safeName(nname)}/${month} シフト${extra}.xlsx`;

/** 見本の法人に、職員台帳と今月のシフト（第一の園・確定）を入れる（tools/seed.ts から呼ぶ。人は架空）。もう入っていれば何もしない。 */
export async function seedBizDemo(db: Deps['db'], orgId: string, now = new Date()): Promise<void> {
  if (await db.one('select 1 as x from biz_files where org_id = $1', [orgId])) return;
  const ns = await db.q<{ id: string; name: string }>('select id, name from nurseries where org_id = $1 order by sort, name', [orgId]); if (!ns.length) return;
  const store = await storeFor(db, orgId); const n1 = ns[0]!, n2 = ns[1] ?? ns[0]!;
  const mk = (no: string, name: string, n: { id: string }, job: string, employment: string, payType: 'hourly' | 'monthly', wage: number, hoursPerDay: number, monthlyHours: number): Staff => ({ id: randomUUID(), no, name, nurseryId: n.id, job, employment, payType, wage, hoursPerDay, monthlyHours, note: '', active: true });
  const staff = [mk('101', '石井 ようこ', n1, '園長', '正規', 'monthly', 320000, 8, 160), mk('102', '小林 あきら', n1, '主任保育士', '正規', 'monthly', 280000, 8, 160), mk('103', '山田 はな', n1, '保育士', '正規', 'monthly', 230000, 8, 160),
    mk('104', '佐藤 みどり', n1, '保育士', '正規', 'monthly', 225000, 8, 160), mk('105', '中野 たいよう', n1, '保育士', 'パート', 'hourly', 1250, 6, 0), mk('201', '森本 かずえ', n2, '園長', '正規', 'monthly', 315000, 8, 160), mk('202', '青木 そら', n2, '保育士', '正規', 'monthly', 228000, 8, 160)];
  const a = await putJson(store, LEDGER, { updatedAt: now.toISOString(), staff });
  const b = await store.put(LEDGER_X, staffXlsx(staff, (id) => ns.find((n) => n.id === id)?.name ?? ''), XLSX);
  const ins = (kind: string, scope: string, period: string, path: string, ref: string, xp: string, xref: string, status: string, stats: unknown) => db.q(`insert into biz_files (org_id, kind, scope, period, path, ref, xlsx_path, xlsx_ref, status, stats) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
    on conflict do nothing`, [orgId, kind, scope, period, path, ref, xp, xref, status, JSON.stringify(stats)]);
  await ins('staff', '', '', LEDGER, a.ref, LEDGER_X, b.ref, '', { count: staff.length });
  const month = todayJst(now).slice(0, 7); const rows: ShiftRow[] = staff.filter((s) => s.nurseryId === n1.id).map((s) => ({ id: randomUUID(), staffId: s.id, name: s.name, job: s.job }));
  const wishes = { [rows[2]!.id]: [12, 13], [rows[4]!.id]: [20] };
  const data: ShiftData = { month, nurseryId: n1.id, status: 'fixed', rows, cells: ruleDraft({ month, rows, patterns: DEFAULT_PATTERNS, wishes }), wishes, patterns: DEFAULT_PATTERNS, slots: DEFAULT_SLOTS };
  const j = await putJson(store, shiftPath(n1.id, month), { ...data, updatedAt: now.toISOString() }); const xp = shiftXPath(n1.name, month); const x = await store.put(xp, shiftXlsx(data, n1.name), XLSX);
  await ins('shift', n1.id, month, shiftPath(n1.id, month), j.ref, xp, x.ref, 'fixed', shiftStats(data));
}

export function bizRoutes(app: Hono<Env>, deps: Deps): void {
  const { db } = deps;

  /* ---------- 共通：設定（DB）と、保存先に置いたファイルの参照（DB） ---------- */
  const getSetting = async <T = any>(orgId: string, scope: string, key: string): Promise<T | null> => (await db.one<{ value: T }>('select value from biz_settings where org_id = $1 and scope = $2 and key = $3', [orgId, scope, key]))?.value ?? null;
  const setSetting = (orgId: string, scope: string, key: string, value: unknown) => db.q(`insert into biz_settings (org_id, scope, key, value) values ($1,$2,$3,$4::jsonb)
    on conflict (org_id, scope, key) do update set value = excluded.value, updated_at = now()`, [orgId, scope, key, JSON.stringify(value)]);
  interface FileRef { path: string; xlsx_path: string; status: string; version: number; stats: any; updated_at: string }
  const fileRef = (orgId: string, kind: string, scope: string, period: string) => db.one<FileRef>('select path, xlsx_path, status, version, stats, updated_at from biz_files where org_id = $1 and kind = $2 and scope = $3 and period = $4', [orgId, kind, scope, period]);
  const saveRef = async (me: Me, kind: string, scope: string, period: string, f: { path: string; ref: string; xlsxPath: string; xlsxRef: string; status?: string; stats?: unknown }) =>
    (await db.one<{ version: number }>(`insert into biz_files (org_id, kind, scope, period, path, ref, xlsx_path, xlsx_ref, status, stats, updated_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11)
      on conflict (org_id, kind, scope, period) do update set path = excluded.path, ref = excluded.ref, xlsx_path = excluded.xlsx_path, xlsx_ref = excluded.xlsx_ref, status = excluded.status, stats = excluded.stats, updated_by = excluded.updated_by, updated_at = now(), version = biz_files.version + 1
      returning version`, [me.orgId, kind, scope, period, f.path, f.ref, f.xlsxPath, f.xlsxRef, f.status ?? '', JSON.stringify(f.stats ?? {}), me.id]))!.version;

  const nurseriesOf = (orgId: string) => db.q<{ id: string; name: string }>('select id, name from nurseries where org_id = $1 order by sort, name', [orgId]);
  /** 園をたしかめる：ほかの法人の園・自分の園でない園は「ない」と同じ（404） */
  const nurseryFor = async (me: Me, id: string | undefined): Promise<{ id: string; name: string }> => {
    const nid = uuidOrNull(id); if (!nid || (me.role !== 'hq' && nid !== me.nurseryId)) throw notFound();
    const n = await db.one<{ id: string; name: string }>('select id, name from nurseries where org_id = $1 and id = $2', [me.orgId, nid]); if (!n) throw notFound();
    return n;
  };
  const monthOf = (v: string | undefined): string => { if (!isMonth(v)) throw bad('月の形が正しくありません（例：2026-12）。'); return v; };

  /* ================= 職員台帳 ================= */
  const loadLedger = async (store: Store): Promise<Staff[]> => { const j = await getJson<{ staff: Staff[] }>(store, LEDGER); return Array.isArray(j?.staff) ? j!.staff : []; };
  const saveLedger = async (me: Me, store: Store, list: Staff[]) => {
    const ns = await nurseriesOf(me.orgId); const nameOf = (id: string | null) => ns.find((n) => n.id === id)?.name ?? '';
    const a = await putJson(store, LEDGER, { updatedAt: deps.now().toISOString(), staff: list });
    const b = await store.put(LEDGER_X, staffXlsx(list, nameOf), XLSX);
    await saveRef(me, 'staff', '', '', { path: LEDGER, ref: a.ref, xlsxPath: LEDGER_X, xlsxRef: b.ref, stats: { count: list.length } });   // DB には、置き場所と人数だけ
  };
  /** 画面や取り込みから来た 1 人ぶんを、決まった形に（園は ID か名前で受ける） */
  const cleanStaff = (b: any, ns: { id: string; name: string }[], old?: Staff): Staff => {
    const name = str(b.name, 40); if (!name) throw bad('氏名を入れてください。');
    let nurseryId: string | null = null;
    if (isUuid(b.nurseryId)) { if (!ns.some((n) => n.id === b.nurseryId)) throw notFound(); nurseryId = b.nurseryId; }
    const pt = b.payType === 'hourly' || b.payType === 'monthly' ? b.payType : '';
    const n2 = (v: unknown, max: number) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(max, Math.round(n * 100) / 100) : 0; };
    return { id: old?.id ?? randomUUID(), no: str(b.no, 20), name, nurseryId, job: str(b.job, 30), employment: str(b.employment, 20), payType: pt, wage: pt ? n2(b.wage, 99_999_999) : 0,
      hoursPerDay: n2(b.hoursPerDay, 24), monthlyHours: n2(b.monthlyHours, 744), note: str(b.note, 200), active: b.active !== false };
  };
  const ledgerView = async (me: Me) => {
    const store = await storeFor(db, me.orgId); const [staff, ns, info, mapping] = [await loadLedger(store), await nurseriesOf(me.orgId), await storageInfo(db, me.orgId), await getSetting(me.orgId, '', 'staff_columns')];
    return { staff, nurseries: ns, fields: STAFF_FIELDS.map((f) => ({ key: f.key, label: f.label, hint: f.hint ?? '' })), mapping: mapping ?? {}, file: { path: LEDGER_X, trial: info.trial } };
  };
  app.get('/api/staff', async (c) => c.json(await ledgerView(requireFeature(c, 'labor'))));
  app.post('/api/staff', async (c) => {
    const me = requireFeature(c, 'labor'); const store = await storeFor(db, me.orgId); const list = await loadLedger(store);
    if (list.length >= 2000) throw bad('職員台帳は 2000 人までです。');
    const s = cleanStaff(await c.req.json().catch(() => ({})), await nurseriesOf(me.orgId)); list.push(s);
    await saveLedger(me, store, list); await audit(db, me, 'staff_ledger_add', s.id);
    return c.json({ id: s.id });
  });
  app.put('/api/staff/:id', async (c) => {
    const me = requireFeature(c, 'labor'); const store = await storeFor(db, me.orgId); const list = await loadLedger(store);
    const i = list.findIndex((s) => s.id === c.req.param('id')); if (i < 0) throw notFound();
    list[i] = cleanStaff(await c.req.json().catch(() => ({})), await nurseriesOf(me.orgId), list[i]);
    await saveLedger(me, store, list); await audit(db, me, 'staff_ledger_update', list[i]!.id);
    return c.json({ id: list[i]!.id });
  });
  app.delete('/api/staff/:id', async (c) => {
    const me = requireFeature(c, 'labor'); const store = await storeFor(db, me.orgId); const list = await loadLedger(store);
    const i = list.findIndex((s) => s.id === c.req.param('id')); if (i < 0) throw notFound();
    const [gone] = list.splice(i, 1); await saveLedger(me, store, list); await audit(db, me, 'staff_ledger_remove', gone!.id);
    return c.json({ ok: true });
  });
  app.get('/api/staff/template.xlsx', (c) => { requireFeature(c, 'labor'); return download(c, staffTemplateXlsx(), '職員台帳のひな形.xlsx'); });
  app.get('/api/staff/export.xlsx', async (c) => {
    const me = requireFeature(c, 'labor'); const ns = await nurseriesOf(me.orgId);
    await audit(db, me, 'staff_ledger_export');
    return download(c, staffXlsx(await loadLedger(await storeFor(db, me.orgId)), (id) => ns.find((n) => n.id === id)?.name ?? ''), '職員台帳.xlsx');
  });
  /** 取り込みの下見：何も保存しない。見出しをさがして、行ごとに「足す／書きかえる／とばす（理由）」を返す */
  app.post('/api/staff/import/preview', async (c) => {
    const me = requireFeature(c, 'labor'); let raw: RawRow[]; let custom: Record<string, string> | null = null;
    if ((c.req.header('content-type') ?? '').startsWith('multipart/')) {
      const { fields, file } = await readUpload(c, 5 * 1024 * 1024); if (!file) throw bad('ファイルを選んでください。');
      raw = readTable({ bytes: file.bytes, filename: file.name });
      if (fields.mapping) { try { custom = JSON.parse(fields.mapping); } catch { throw bad('列の対応を読めませんでした。'); } }
    } else { const b = await c.req.json().catch(() => ({})); raw = readTable({ text: String(b.text ?? '') }); if (b.mapping && typeof b.mapping === 'object') custom = b.mapping; }
    if (!raw.length) throw bad('表の中身が見つかりませんでした。1 行目に見出し（氏名・園・職種 など）、2 行目からデータを入れてください。');
    if (raw.length > 2100) throw bad('行が多すぎます（2000 行まで）。ファイルを分けてください。');
    const saved = (await getSetting<Record<string, string>>(me.orgId, '', 'staff_columns')) ?? {};
    const m = mapStaffColumns(raw, custom ?? saved);
    if (m.headerAt < 0) return c.json({ headerFound: false, headers: raw[0]!.cells, candidates: raw.slice(0, 5).map((r) => r.cells), mapping: {}, rows: [], fields: STAFF_FIELDS.map((f) => ({ key: f.key, label: f.label })),
      message: '見出しの行（「氏名」などが並んだ行）が見つかりませんでした。下で、どの列が何かを選んでから、もう一度 読みこんでください。' });
    const ns = await nurseriesOf(me.orgId); const list = await loadLedger(await storeFor(db, me.orgId));
    const findNursery = (w: string) => { const s = squash(w); if (!s) return null; const ex = ns.filter((n) => squash(n.name) === s); if (ex.length === 1) return ex[0]!; const part = ns.filter((n) => squash(n.name).includes(s) || s.includes(squash(n.name))); return part.length === 1 ? part[0]! : null; };
    const rows: { where: string; status: 'add' | 'update' | 'error'; message: string; show: Record<string, string>; data: Record<string, unknown> | null }[] = []; const seen = new Set<string>();
    for (const r of raw.slice(m.headerAt + 1)) {
      const g = (k: string) => (m.mapping[k] === undefined ? '' : (r.cells[m.mapping[k]!] ?? '').trim());
      if (!Object.keys(m.mapping).some((k) => g(k))) continue;
      if (r.cells.map(normHead).join('|') === m.headers.map(normHead).join('|')) continue;   // シートごとに繰り返される見出し
      const name = str(g('name'), 40); const hourly = moneyOf(g('hourly')), monthly = moneyOf(g('monthly')); const ptWord = squash(g('payType'));
      const payType = /時給|時間給|パート|アルバイト/.test(ptWord) ? 'hourly' : /月給|月額|固定/.test(ptWord) ? 'monthly' : hourly && !monthly ? 'hourly' : monthly && !hourly ? 'monthly' : hourly && monthly ? 'monthly' : '';
      const n = findNursery(g('nursery')); const wage = payType === 'hourly' ? hourly : payType === 'monthly' ? monthly : 0;
      const show = { no: g('no'), name, nursery: n?.name ?? g('nursery'), job: g('job'), employment: g('employment'), pay: payType ? `${payType === 'hourly' ? '時給' : '月給'} ${wage ? wage.toLocaleString('ja-JP') + '円' : '（金額なし）'}` : '' };
      if (!name) { rows.push({ where: r.where, status: 'error', message: '氏名が入っていません。', show, data: null }); continue; }
      const key = g('no') ? `no:${squash(g('no'))}` : `nm:${squash(name)}|${n?.id ?? ''}`;
      if (seen.has(key)) { rows.push({ where: r.where, status: 'error', message: '同じ人が、この表に 2 回 出てきます（あとの行は とばします）。', show, data: null }); continue; } seen.add(key);
      const old = list.find((s) => (g('no') ? squash(s.no) === squash(g('no')) : !s.no && squash(s.name) === squash(name) && (s.nurseryId ?? '') === (n?.id ?? '')));
      const warn: string[] = []; if (g('nursery') && !n) warn.push(`園「${g('nursery')}」が見つからないので、園なしで登録します`); if (!payType) warn.push('時給・月給が読めませんでした（あとで直せます）');
      rows.push({ where: r.where, status: old ? 'update' : 'add', message: warn.join('。'), show,
        data: { id: old?.id ?? null, no: g('no'), name, nurseryId: n?.id ?? null, job: g('job'), employment: g('employment'), payType, wage, hoursPerDay: hoursFrom(g('hoursPerDay')), monthlyHours: hoursFrom(g('monthlyHours')), note: g('note') } });
    }
    return c.json({ headerFound: true, headers: m.headers, mapping: Object.fromEntries(Object.entries(m.mapping).map(([k, i]) => [k, m.headers[i] ?? ''])), rows, fields: STAFF_FIELDS.map((f) => ({ key: f.key, label: f.label })) });
  });
  /** 取り込みの登録：下見で返した data を受けて、台帳に足す・書きかえる。列の対応（mapping）を渡すと、次からも使うように覚える */
  app.post('/api/staff/import/commit', async (c) => {
    const me = requireFeature(c, 'labor'); const b = await c.req.json().catch(() => ({})); const items: any[] = Array.isArray(b.rows) ? b.rows : [];
    if (!items.length) throw bad('登録する行がありません。'); if (items.length > 2000) throw bad('一度に登録できるのは 2000 行までです。');
    const store = await storeFor(db, me.orgId); const list = await loadLedger(store); const ns = await nurseriesOf(me.orgId); let added = 0, updated = 0; const errors: string[] = [];
    for (const it of items) {
      try {
        const i = it?.id ? list.findIndex((s) => s.id === it.id) : -1;
        if (i >= 0) { list[i] = cleanStaff({ ...it, active: list[i]!.active }, ns, list[i]); updated++; } else { list.push(cleanStaff(it, ns)); added++; }
      } catch (e) { errors.push(e instanceof HttpError ? (e.status === 404 ? '園が見つかりませんでした。' : e.message) : '登録できませんでした。'); }
    }
    if (list.length > 2000) throw bad('職員台帳は 2000 人までです。');
    await saveLedger(me, store, list);
    if (b.mapping && typeof b.mapping === 'object') await setSetting(me.orgId, '', 'staff_columns', Object.fromEntries(Object.entries(b.mapping).filter(([k, v]) => STAFF_FIELDS.some((f) => f.key === k) && typeof v === 'string' && v).map(([k, v]) => [k, String(v).slice(0, 60)])));
    await audit(db, me, 'staff_ledger_import', '', { added, updated, errors: errors.length });
    return c.json({ added, updated, errors });
  });

  /* ================= シフト（F01） ================= */
  const settingsOf = async (orgId: string, nid: string): Promise<{ patterns: Pattern[]; slots: Slot[] }> => {
    const p = cleanPatterns(await getSetting(orgId, nid, 'shift_patterns')); const s = await getSetting(orgId, nid, 'shift_slots');
    return { patterns: p.length ? p : DEFAULT_PATTERNS, slots: s === null ? DEFAULT_SLOTS : cleanSlots(s) };
  };
  /** 職員台帳から、その園の人の「氏名と職種だけ」を取り出す（金額は渡さない） */
  const staffNames = async (store: Store, nid: string) => (await loadLedger(store)).filter((s) => s.active && s.nurseryId === nid).map((s) => ({ staffId: s.id, name: s.name, job: s.job }));
  const loadShift = async (store: Store, nid: string, month: string): Promise<ShiftData | null> => {
    const j = await getJson<ShiftData>(store, shiftPath(nid, month)); if (!j || !Array.isArray(j.rows)) return null;
    return { month, nurseryId: nid, status: j.status === 'fixed' ? 'fixed' : 'draft', rows: j.rows, cells: j.cells ?? {}, wishes: j.wishes ?? {}, patterns: cleanPatterns(j.patterns), slots: cleanSlots(j.slots) };
  };
  const cleanRows = (input: unknown, names: { staffId: string; name: string; job: string }[]): ShiftRow[] => {
    const out: ShiftRow[] = []; const ids = new Set<string>(); const usedStaff = new Set<string>();
    for (const r of (Array.isArray(input) ? input : []).slice(0, 80)) {
      const led = typeof r?.staffId === 'string' ? names.find((n) => n.staffId === r.staffId) : undefined;
      if (led && usedStaff.has(led.staffId)) continue; if (led) usedStaff.add(led.staffId);
      const name = led ? led.name : str(r?.name, 40); if (!name) continue;   // 台帳の人は、台帳の氏名・職種が正（画面から書きかえられない）
      let id = typeof r?.id === 'string' && /^[A-Za-z0-9-]{1,40}$/.test(r.id) ? r.id : randomUUID(); if (ids.has(id)) id = randomUUID(); ids.add(id);
      out.push({ id, staffId: led ? led.staffId : null, name, job: led ? led.job : str(r?.job, 30) });
    }
    return out;
  };
  const cleanWishes = (input: unknown, rows: ShiftRow[], month: string): Record<string, number[]> => {
    const out: Record<string, number[]> = {}; const days = daysIn(month); const src = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
    for (const r of rows) { const a = src[r.id]; if (Array.isArray(a)) { const d = [...new Set(a.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= days))].sort((x, y) => x - y); if (d.length) out[r.id] = d; } }
    return out;
  };
  const shiftView = (data: ShiftData) => ({ ...data, cover: Array.from({ length: daysIn(data.month) }, (_x, i) => coverOfDay(data, i + 1)), stats: shiftStats(data) });

  app.get('/api/shift/:nid/:month', async (c) => {
    const me = requireFeature(c, 'shift_view'); const n = await nurseryFor(me, c.req.param('nid')); const month = monthOf(c.req.param('month'));
    const canEdit = hasFeature(me, 'shift_edit'); const store = await storeFor(db, me.orgId); const saved = await loadShift(store, n.id, month); const ref = await fileRef(me.orgId, 'shift', n.id, month);
    const base = { nursery: n, month, canEdit, canSettings: canEdit && (me.role === 'hq' || me.role === 'director'), today: todayJst(deps.now()), trial: (await storageInfo(db, me.orgId)).trial };
    // 見るだけの人には、確定したシフトだけを見せる（下書きは、まだ決まっていないので出さない）
    if (!canEdit) return c.json(saved && saved.status === 'fixed' ? { ...base, exists: true, version: ref?.version ?? 0, updatedAt: ref?.updated_at ?? null, shift: shiftView({ ...saved, wishes: {} }) } : { ...base, exists: false, version: 0, updatedAt: null, shift: null });
    const cur = await settingsOf(me.orgId, n.id); const names = await staffNames(store, n.id);
    // 下書きのあいだは、いまの園の設定（型・必要人数）で見る。確定したあとは、確定したときの設定のまま
    const data: ShiftData = saved ? (saved.status === 'fixed' && saved.patterns.length ? saved : { ...saved, patterns: cur.patterns, slots: cur.slots })
      : { month, nurseryId: n.id, status: 'draft', rows: names.map((s) => ({ id: randomUUID(), ...s })), cells: {}, wishes: {}, patterns: cur.patterns, slots: cur.slots };
    return c.json({ ...base, exists: !!saved, version: ref?.version ?? 0, updatedAt: ref?.updated_at ?? null, shift: shiftView(data), staffOptions: names, file: saved ? { path: ref?.xlsx_path ?? '' } : null });
  });
  app.put('/api/shift/:nid/:month', async (c) => {
    const me = requireFeature(c, 'shift_edit'); const n = await nurseryFor(me, c.req.param('nid')); const month = monthOf(c.req.param('month')); const b = await c.req.json().catch(() => ({}));
    const store = await storeFor(db, me.orgId); const cur = await settingsOf(me.orgId, n.id); const rows = cleanRows(b.rows, await staffNames(store, n.id));
    const data: ShiftData = { month, nurseryId: n.id, status: b.status === 'fixed' ? 'fixed' : 'draft', rows, cells: cleanCells(b.cells, rows, cur.patterns, month), wishes: cleanWishes(b.wishes, rows, month), patterns: cur.patterns, slots: cur.slots };
    const ref = await fileRef(me.orgId, 'shift', n.id, month);
    if ((ref?.version ?? 0) !== (Number(b.version) || 0)) {
      // ほかの人が先に保存していた：上書きせず、この人の分は別の名前の Excel で保存先に残して知らせる（A08）
      const t = deps.now().toISOString().slice(11, 19).replace(/:/g, ''); const copy = shiftXPath(n.name, month, `（別コピー ${t}）`);
      await store.put(copy, shiftXlsx(data, n.name), XLSX);
      throw new HttpError(409, 'CONFLICT_COPY', `ほかの人が先に このシフトを保存していました。あなたの分は、上書きせずに「${copy}」として保存先に残しました。画面を開き直して、新しいシフトを確かめてください。`);
    }
    const a = await putJson(store, shiftPath(n.id, month), { ...data, updatedAt: deps.now().toISOString() }); const xp = shiftXPath(n.name, month);
    const x = await store.put(xp, shiftXlsx(data, n.name), XLSX);
    const version = await saveRef(me, 'shift', n.id, month, { path: shiftPath(n.id, month), ref: a.ref, xlsxPath: xp, xlsxRef: x.ref, status: data.status, stats: shiftStats(data) });   // DB には、置き場所と数（埋まり具合・不足の日数）だけ
    await audit(db, me, data.status === 'fixed' ? 'shift_fix' : 'shift_save', `${n.id}:${month}`);
    return c.json({ ok: true, version, shift: shiftView(data), file: { path: xp } });
  });
  app.get('/api/shift/:nid/:month/xlsx', async (c) => {
    const me = requireFeature(c, 'shift_view'); const n = await nurseryFor(me, c.req.param('nid')); const month = monthOf(c.req.param('month'));
    const data = await loadShift(await storeFor(db, me.orgId), n.id, month);
    if (!data || (data.status !== 'fixed' && !hasFeature(me, 'shift_edit'))) throw notFound();
    return download(c, shiftXlsx(data, n.name), `${n.name} ${month} シフト.xlsx`);
  });
  /** AI に下書きを出してもらう（保存はしない。画面に入れて、人が直してから保存する）。AI には 氏名を渡さない（「職員1」など）。 */
  app.post('/api/shift/:nid/:month/draft', async (c) => {
    const me = requireFeature(c, 'shift_edit'); const n = await nurseryFor(me, c.req.param('nid')); const month = monthOf(c.req.param('month')); const b = await c.req.json().catch(() => ({}));
    const store = await storeFor(db, me.orgId); const cur = await settingsOf(me.orgId, n.id); const rows = cleanRows(b.rows, await staffNames(store, n.id));
    if (!rows.length) throw bad('先に、シフトに入る人を足してください。');
    const wishes = cleanWishes(b.wishes, rows, month); const base = ruleDraft({ month, rows, patterns: cur.patterns, wishes }); const days = daysIn(month);
    const label = new Map(rows.map((r, i) => [r.id, `S${i + 1}`])); const ai = meteredAi(deps, me, 'shift_draft');
    let cells = base; let source: 'ai' | 'rule' = 'rule';
    try {
      const r = await ai.json([
        { role: 'system', content: 'あなたは保育園のシフトの下書きを作る助手です。条件を守って、JSON だけで答えます。形：{"cells":{"S1":{"1":"型のkey","2":"型のkey"}}}。希望休の日は必ず休みの型にする。日曜は休みにする。1 人が続けて 6 日以上 働かないようにする。時間帯ごとの必要人数を、できるだけ満たす。同じ人に早番・遅番がかたよらないようにする。' },
        { role: 'user', content: `【月】${month}（${days}日まで。1日は${WD[weekday(month, 1)]}曜日）\n【勤務の型】\n${cur.patterns.map((p) => `- ${p.key}：${p.name}${p.off ? '（休み）' : ` ${p.start}〜${p.end}`}`).join('\n')}\n【必要な人数】\n${cur.slots.map((s) => `- ${s.from}〜${s.to}：平日 ${s.need}人、土曜 ${s.needSat}人`).join('\n') || '（決まりなし）'}\n【人と希望休】\n${rows.map((r) => `- ${label.get(r.id)}（${r.job || '職種なし'}）希望休：${(wishes[r.id] ?? []).join('、') || 'なし'}`).join('\n')}` },
      ]);
      const got = r.data?.cells;
      if (!ai.sample && got && typeof got === 'object') {
        const byId = Object.fromEntries(rows.map((r) => [r.id, got[label.get(r.id)!]])); const cleaned = cleanCells(byId, rows, cur.patterns, month);
        const off = cur.patterns.find((p) => p.off)?.key;
        for (const r of rows) for (const d of wishes[r.id] ?? []) if (off) cleaned[r.id]![String(d)] = off;   // 希望休は、AI の答えにかかわらず休みにする
        if (rows.some((r) => Object.keys(cleaned[r.id] ?? {}).length >= Math.floor(days / 2))) { cells = cleaned; source = 'ai'; }
      }
    } catch (e) { if (e instanceof HttpError) throw e; if ((e as any)?.code === 'AI_KEY_MISSING') throw e; /* AI が答えられないときは、決まりで作った下書きを返す */ }
    const draft: ShiftData = { month, nurseryId: n.id, status: 'draft', rows, cells, wishes, patterns: cur.patterns, slots: cur.slots };
    return c.json({ cells, source, sample: ai.sample, shift: shiftView(draft),
      note: source === 'ai' ? 'AI が作った下書きです。まちがいがあるので、かならず人が見て直してから保存してください。' : ai.sample ? '見本の返事です（AI につながっていないので、決まった順番で入れただけの下書きです）。人が直してから保存してください。' : 'AI の答えを使えなかったので、決まった順番で入れた下書きを出しました。人が直してから保存してください。' });
  });
  /** 勤務の型と、時間帯ごとの必要人数（園ごと）。決められるのは園長と本部 */
  app.put('/api/shift-settings/:nid', async (c) => {
    const me = requireFeature(c, 'shift_edit'); if (me.role !== 'hq' && me.role !== 'director') throw forbidden();
    const n = await nurseryFor(me, c.req.param('nid')); const b = await c.req.json().catch(() => ({}));
    const patterns = cleanPatterns(b.patterns); const slots = cleanSlots(b.slots);
    if (!patterns.some((p) => !p.off)) throw bad('働く型（早番など）を、少なくとも 1 つ入れてください。始まりと終わりの時刻が要ります。');
    await setSetting(me.orgId, n.id, 'shift_patterns', patterns); await setSetting(me.orgId, n.id, 'shift_slots', slots);
    await audit(db, me, 'shift_settings', n.id);
    return c.json({ patterns, slots });
  });

  /* ================= 給与の目安（F07） ================= */
  /** 給与の目安を見られる人：機能 payroll があり、共有アカウントではない（共有の主任用アカウントには金額を出さない） */
  const requirePayroll = (c: Parameters<typeof requireFeature>[0]): Me => { const me = requireFeature(c, 'payroll'); if (me.isShared) throw forbidden(); return me; };
  const rulesOf = async (orgId: string) => cleanRules(await getSetting(orgId, '', 'pay_rules'));
  app.get('/api/payroll/rules', async (c) => { const me = requirePayroll(c); return c.json({ rules: await rulesOf(me.orgId), canEdit: me.role === 'hq' }); });
  app.put('/api/payroll/rules', async (c) => {
    const me = requirePayroll(c); if (me.role !== 'hq') throw forbidden();   // 法人の計算基準は、本部が決める
    const rules = cleanRules(await c.req.json().catch(() => ({}))); await setSetting(me.orgId, '', 'pay_rules', rules); await audit(db, me, 'pay_rules_update');
    return c.json({ rules });
  });
  const payrollOf = async (me: Me, n: { id: string; name: string }, month: string) => {
    const store = await storeFor(db, me.orgId); const rules = await rulesOf(me.orgId);
    const months = rules.closingDay ? [prevMonth(month), month] : [month]; const shifts: Record<string, ShiftData | null> = {};
    for (const m of months) shifts[m] = await loadShift(store, n.id, m);
    const wages: Record<string, PayStaff> = {}; for (const s of await loadLedger(store)) if (s.nurseryId === n.id) wages[s.id] = { payType: s.payType, wage: s.wage, monthlyHours: s.monthlyHours };
    const t = payrollTable(month, shifts, wages, rules); const warnings: string[] = [];
    if (!shifts[month]) warnings.push('この月のシフトが、まだ ありません。');
    else if (shifts[month]!.status !== 'fixed') warnings.push('この月のシフトは、まだ確定していません（下書きから計算した目安です）。');
    for (const m of t.missingMonths) if (m !== month) warnings.push(`締め日のつごうで ${m} のシフトも使いますが、まだ ありません（その分は入っていません）。`);
    if (t.rows.some((r) => !r.payType)) warnings.push('時給・月給が職員台帳にない人がいます（時間だけ出しています）。本部の人に、職員台帳の登録をたのんでください。');
    return { nursery: n, month, from: t.from, to: t.to, rows: t.rows, rules, warnings, note: PAY_NOTE, fixed: shifts[month]?.status === 'fixed',
      totals: { workMin: t.rows.reduce((a, r) => a + r.workMin, 0), total: t.rows.reduce((a, r) => a + r.total, 0) } };
  };
  const payXlsx = (p: Awaited<ReturnType<typeof payrollOf>>): Uint8Array => tableXlsx([{
    name: '給与の目安', title: `${p.nursery.name}　${p.month.replace('-', '年')}月　給与の目安（${p.from}〜${p.to}）`, notes: [PAY_NOTE, ...p.warnings.map((w) => '※ ' + w),
      `計算の基準：残業 ${Math.round(p.rules.overtimeRate * 100)}%（1日 ${hoursOf(p.rules.dailyLimitMin)}時間を超えた分）／深夜 ${Math.round(p.rules.nightRate * 100)}%（${p.rules.nightFrom}〜${p.rules.nightTo}）／休日 ${Math.round(p.rules.holidayRate * 100)}%（${p.rules.holidayWeekdays.map((d) => WD[d]).join('・') || 'なし'}曜）／締め日 ${p.rules.closingDay ? p.rules.closingDay + '日' : '月末'}。週 40 時間の残業・祝日・手当・控除は見ていません。`],
    header: ['氏名', '職種', '給与の形', '1時間あたり', '勤務日数', '勤務時間', '残業時間', '深夜時間', '休日時間', '基本', '残業の割増', '深夜の割増', '休日の割増', '合計の目安', 'メモ'], widths: [16, 12, 9, 11, 9, 9, 9, 9, 9, 11, 11, 11, 11, 12, 40],
    rows: [...p.rows.map((r) => [r.name, r.job, r.payType === 'hourly' ? '時給' : r.payType === 'monthly' ? '月給' : '', r.hourly || '', r.days, hoursOf(r.workMin), hoursOf(r.overtimeMin), hoursOf(r.nightMin), hoursOf(r.holidayMin), r.base, r.overtimePay, r.nightPay, r.holidayPay, r.total, r.note]),
      ['合計', '', '', '', '', hoursOf(p.totals.workMin), '', '', '', '', '', '', '', p.totals.total, '']],
  }]);
  app.get('/api/payroll/:nid/:month', async (c) => {
    const me = requirePayroll(c); const p = await payrollOf(me, await nurseryFor(me, c.req.param('nid')), monthOf(c.req.param('month')));
    await audit(db, me, 'payroll_view', `${p.nursery.id}:${p.month}`);
    return c.json({ ...p, canRules: me.role === 'hq' });
  });
  /** Excel にして、保存先にも置く（業務/給与/…）。そのあと画面からダウンロードできる */
  app.post('/api/payroll/:nid/:month/save', async (c) => {
    const me = requirePayroll(c); const p = await payrollOf(me, await nurseryFor(me, c.req.param('nid')), monthOf(c.req.param('month')));
    if (!p.rows.length) throw bad('この月のシフトに、まだ人が入っていません。先にシフトを作ってください。');
    const store = await storeFor(db, me.orgId); const jp = `業務/給与/データ/${p.nursery.id}/${p.month}.json`; const xp = `業務/給与/${safeName(p.nursery.name)}/${p.month} 給与の目安.xlsx`;
    const a = await putJson(store, jp, { ...p, savedAt: deps.now().toISOString() }); const x = await store.put(xp, payXlsx(p), XLSX);
    await saveRef(me, 'payroll', p.nursery.id, p.month, { path: jp, ref: a.ref, xlsxPath: xp, xlsxRef: x.ref, status: p.fixed ? 'fixed' : 'draft', stats: { rows: p.rows.length } });   // DB に金額は置かない
    await audit(db, me, 'payroll_save', `${p.nursery.id}:${p.month}`);
    return c.json({ ok: true, file: { path: xp } });
  });
  app.get('/api/payroll/:nid/:month/xlsx', async (c) => {
    const me = requirePayroll(c); const p = await payrollOf(me, await nurseryFor(me, c.req.param('nid')), monthOf(c.req.param('month')));
    await audit(db, me, 'payroll_export', `${p.nursery.id}:${p.month}`);
    return download(c, payXlsx(p), `${p.nursery.name} ${p.month} 給与の目安.xlsx`);
  });

  /* ================= 各園の状況（F09）：数の集計だけ。相談や書類の中身は出さない ================= */
  app.get('/api/org-status', async (c) => {
    const me = requireFeature(c, 'org_status'); const today = todayJst(deps.now()); const q = c.req.query('month'); const month = isMonth(q) ? q : today.slice(0, 7);
    const ns = await nurseriesOf(me.orgId); const first = `${month}-01`; const [y, m] = month.split('-').map(Number); const next = `${m === 12 ? y! + 1 : y}-${String(m === 12 ? 1 : m! + 1).padStart(2, '0')}-01`;
    const operations = me.role==='hq' ? await db.q<{scope:string;kind:string;stats:{count:number;closed:number}}>(
      "select scope,kind,stats from biz_files where org_id=$1 and kind in ('contracts','inspection','allowance') and period=''",[me.orgId]) : [];
    const shifts = await db.q<{ scope: string; status: string; stats: any; updated_at: string }>(`select scope, status, stats, updated_at from biz_files where org_id = $1 and kind = 'shift' and period = $2`, [me.orgId, month]);
    const users = await db.q<{ id: string; role: string; nursery_id: string | null; is_shared: boolean; login_id: string }>(`select id, role, nursery_id, is_shared, login_id from users where org_id = $1 and status = 'active' and nursery_id is not null`, [me.orgId]);
    const waiting = await db.q<{ nursery_id: string; n: number }>(`select nursery_id, count(*)::int as n from documents where org_id = $1 and status = 'requested' and nursery_id is not null group by nursery_id`, [me.orgId]);
    const ai = await db.q<{ nursery_id: string; n: number }>(`select nursery_id, count(*)::int as n from ai_usage where org_id = $1 and nursery_id is not null and at >= $2::date and at < $3::date group by nursery_id`, [me.orgId, first, next]);
    const logins = await db.q<{ login_id: string; at: string }>(`select login_id, max(at) as at from login_attempts where org_code = $1 and ok group by login_id`, [me.orgCode]);
    // 必須タスク（お知らせ担当の表）。表がまだ無い・形が変わったときは、この欄だけ「なし」にする
    let tasks: { id: string; nursery_id: string | null; target: any }[] | null = null; let done: { notice_id: string; user_id: string }[] = [];
    try {
      tasks = await db.q(`select id, nursery_id, target from notices where org_id = $1 and kind = 'task' and closed_at is null`, [me.orgId]);
      done = await db.q('select notice_id, user_id from notice_done where org_id = $1', [me.orgId]);
    } catch { tasks = null; }
    const doneSet = new Set(done.map((d) => `${d.notice_id}:${d.user_id}`));
    const rows = ns.map((n) => {
      const sh = shifts.find((s) => s.scope === n.id); const mine = users.filter((u) => u.nursery_id === n.id);
      let total = 0, ok = 0;
      for (const t of tasks ?? []) {
        if (t.nursery_id && t.nursery_id !== n.id) continue; const tn: string[] = Array.isArray(t.target?.nurseries) ? t.target.nurseries : []; const tr: string[] = Array.isArray(t.target?.roles) ? t.target.roles : [];
        if (tn.length && !tn.includes(n.id)) continue;
        for (const u of mine) { if (tr.length && !tr.includes(u.role)) continue; total++; if (doneSet.has(`${t.id}:${u.id}`)) ok++; }
      }
      return { nursery: n,
        operations: Object.fromEntries(operations.filter(item=>item.scope===n.id).map(item=>[item.kind,{count:item.stats.count,closed:item.stats.closed}])),
        shift: sh ? { exists: true, status: sh.status, filledPct: Number(sh.stats?.filledPct) || 0, shortDays: Number(sh.stats?.shortDays) || 0, people: Number(sh.stats?.rows) || 0, updatedAt: sh.updated_at } : { exists: false },
        tasks: tasks === null ? null : { total, done: ok },
        docsWaiting: waiting.find((w) => w.nursery_id === n.id)?.n ?? 0,
        aiCount: ai.find((a) => a.nursery_id === n.id)?.n ?? 0,
        shared: mine.filter((u) => u.is_shared).map((u) => ({ label: u.role === 'chief' ? '主任用' : '職員用', lastLogin: logins.find((l) => l.login_id === u.login_id)?.at ?? null })) };
    });
    return c.json({ month, today, rows, note: '数の集計だけを出しています。相談や書類の中身は、ここには出ません。' });
  });
}
