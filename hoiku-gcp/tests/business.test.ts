// 業務機能の確かめ：職員台帳（本部だけ・取り込み・保存先に置く）、シフト（権限・他園・他法人・確定前は見せない・同時保存）、給与の目安（割増・端数・締め日）、各園の状況。
// 手元用の DB（メモリ上）と見本の AI で動く。 npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../server/db.ts';
import { fakeAi } from '../server/ai.ts';
import { createApp } from '../server/app.ts';
import { seedDemo, DEMO_PASSWORD } from '../tools/seed.ts';
import { hashPassword } from '../server/auth.ts';
import { builtinStore } from '../server/storage.ts';
import { extractXlsx } from '../server/lib/extract/xlsx.ts';
import { readTable } from '../server/app.ts';
import { mapStaffColumns, moneyOf, hoursFrom, staffTemplateXlsx, seedBizDemo } from '../server/biz.ts';
import { DEFAULT_PATTERNS, DEFAULT_RULES, DEFAULT_SLOTS, cleanRules, cleanPatterns, dayWork, nightMinutes, payOf, payPeriod, payrollTable, roundYen, coverOfDay, shiftStats, ruleDraft, type ShiftData, type Pattern } from '../server/payroll.ts';

let db: Db; let app: ReturnType<typeof createApp>; let orgA = ''; let orgB = ''; let n1 = ''; let n2 = '';
const jars = new Map<string, string>();
async function call(who: string | null, method: string, path: string, body?: unknown, csrf = true) {
  const h: Record<string, string> = csrf ? { 'x-hoiku': '1' } : {}; if (who) h.cookie = jars.get(who)!;
  if (body !== undefined) h['content-type'] = 'application/json';
  return app.request(path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
const json = async (who: string | null, method: string, path: string, body?: unknown) => { const r = await call(who, method, path, body); return { status: r.status, body: await r.json() as any }; };
async function login(loginId: string, orgCode = 'mihon') {
  const r = await call(null, 'POST', '/api/login', { orgCode, loginId, password: DEMO_PASSWORD });
  assert.equal(r.status, 200); jars.set(orgCode === 'mihon' ? loginId : `${orgCode}:${loginId}`, r.headers.get('set-cookie')!.split(';')[0]!);
}
const MONTH = '2031-06';   // 見本のデータと ぶつからない月（2031年6月1日は日曜）

before(async () => {
  db = await openDb(process.env.TEST_DATABASE_URL ? { url: process.env.TEST_DATABASE_URL } : { dataDir: ':memory:' });
  await seedDemo(db, fakeAi());
  orgA = (await db.one(`select id from orgs where code = 'mihon'`)).id;
  const ns = await db.q<{ id: string }>('select id from nurseries where org_id = $1 order by sort, name', [orgA]); n1 = ns[0]!.id; n2 = ns[1]!.id;
  orgB = (await db.one(`insert into orgs (code, name) values ('betsu7', 'べつの法人（テスト）') returning id`)).id;
  await db.q(`insert into users (org_id, login_id, name, role, pw_hash, must_change) values ($1, 'honbu', 'べつの 本部', 'hq', $2, false)`, [orgB, await hashPassword(DEMO_PASSWORD)]);
  await db.q(`delete from blobs where org_id = $1 and path like '業務/%'`, [orgA]); await db.q('delete from biz_files where org_id = $1', [orgA]); await db.q('delete from biz_settings where org_id = $1', [orgA]);   // 見本の業務データは、ここでは空から始める
  app = createApp({ db, ai: fakeAi(), now: () => new Date() });
  for (const u of ['hana', 'encho', 'encho2', 'honbu', 'staff1', 'shunin1', 'shunin']) await login(u);
  await login('honbu', 'betsu7');
});
after(async () => { await db.close(); });

/* ================= 計算（関数だけ） ================= */
const P = (key: string) => DEFAULT_PATTERNS.find((p) => p.key === key)!;
const night: Pattern = { key: 'n', name: '夜', short: '夜', start: '15:00', end: '24:00', breakMin: 60, off: false, color: 'gray' };
const long: Pattern = { key: 'l', name: '長', short: '長', start: '07:00', end: '18:30', breakMin: 60, off: false, color: 'gray' };

test('給与：1 日の計算（休憩・残業・深夜・休日・時間の丸め）', () => {
  assert.deepEqual(dayWork(P('early'), 1, DEFAULT_RULES), { work: 480, night: 0, overtime: 0, holiday: 0 });      // 7:00〜16:00 休憩 60 分 ＝ 8 時間
  assert.deepEqual(dayWork(long, 2, DEFAULT_RULES), { work: 630, night: 0, overtime: 150, holiday: 0 });           // 10.5 時間 → 残業 2.5 時間
  assert.deepEqual(dayWork(night, 3, DEFAULT_RULES), { work: 480, night: 120, overtime: 0, holiday: 0 });          // 22:00〜24:00 が深夜
  assert.deepEqual(dayWork(long, 0, DEFAULT_RULES), { work: 630, night: 0, overtime: 0, holiday: 630 });           // 日曜（法定休日）は、ぜんぶ休日の割増。残業とは重ねない
  assert.deepEqual(dayWork(P('off'), 1, DEFAULT_RULES), { work: 0, night: 0, overtime: 0, holiday: 0 });
  assert.equal(dayWork({ ...P('short'), end: '13:20' }, 1, cleanRules({ timeUnitMin: 15 })).work, 255);            // 4 時間 20 分 → 15 分きざみで切り捨て
  assert.equal(nightMinutes(4 * 60, 8 * 60, 22 * 60, 5 * 60), 60);                                                 // 早朝 4:00〜5:00 も深夜
  assert.equal(nightMinutes(9 * 60, 17 * 60, 22 * 60, 5 * 60), 0);
});
test('給与：端数処理（四捨五入・切り捨て・切り上げ、10 円単位）', () => {
  assert.equal(roundYen(1234.5, { rounding: 'round', roundUnit: 1 }), 1235);
  assert.equal(roundYen(1234.9, { rounding: 'floor', roundUnit: 1 }), 1234);
  assert.equal(roundYen(1234.1, { rounding: 'ceil', roundUnit: 1 }), 1235);
  assert.equal(roundYen(1234, { rounding: 'floor', roundUnit: 10 }), 1230);
  assert.equal(roundYen(1235, { rounding: 'round', roundUnit: 10 }), 1240);
  assert.equal(roundYen(0.1 + 0.2, { rounding: 'ceil', roundUnit: 1 }), 1);
  assert.equal(roundYen(3 * 1.1, { rounding: 'ceil', roundUnit: 1 }), 4);                                          // 3.3000000000000003 を 4 にしてよいが、3.0000000001 を 4 にしない
  assert.equal(roundYen(1100 * 0.25 * 4 + 1e-9, { rounding: 'ceil', roundUnit: 1 }), 1100);
});
test('給与：時給の人（基本＋残業・深夜・休日の割増）', () => {
  const works = [dayWork(P('early'), 1, DEFAULT_RULES), dayWork(long, 2, DEFAULT_RULES), dayWork(night, 3, DEFAULT_RULES), dayWork(P('short'), 0, DEFAULT_RULES)];
  const r = payOf({ payType: 'hourly', wage: 1113 }, works, DEFAULT_RULES);
  assert.equal(r.days, 4); assert.equal(r.workMin, 480 + 630 + 480 + 240); assert.equal(r.overtimeMin, 150); assert.equal(r.nightMin, 120); assert.equal(r.holidayMin, 240);
  assert.equal(r.base, Math.round(1113 * 30.5));               // 33946.5 → 33947
  assert.equal(r.overtimePay, Math.round(1113 * 0.25 * 2.5));   // 695.625 → 696
  assert.equal(r.nightPay, Math.round(1113 * 0.25 * 2));        // 556.5 → 557
  assert.equal(r.holidayPay, Math.round(1113 * 0.35 * 4));      // 1558.2 → 1558
  assert.equal(r.total, r.base + r.overtimePay + r.nightPay + r.holidayPay);
  const fl = payOf({ payType: 'hourly', wage: 1113 }, works, cleanRules({ rounding: 'floor', roundUnit: 10 }));
  assert.equal(fl.base, 33940); assert.equal(fl.overtimePay, 690); assert.equal(fl.nightPay, 550); assert.equal(fl.holidayPay, 1550);
});
test('給与：月給の人（1 時間あたり＝月給÷月の所定時間。残業は 1.25 倍）、台帳に金額がない人は時間だけ', () => {
  const works = [dayWork(long, 2, DEFAULT_RULES)];
  const r = payOf({ payType: 'monthly', wage: 240000, monthlyHours: 160 }, works, DEFAULT_RULES);
  assert.equal(r.hourly, 1500); assert.equal(r.base, 240000); assert.equal(r.overtimePay, 4688); assert.equal(r.total, 244688);   // 1500×1.25×2.5＝4687.5 → 4688
  assert.equal(payOf({ payType: 'monthly', wage: 240000 }, works, cleanRules({ monthlyHours: 150 })).hourly, 1600);   // 職員ごとの所定時間がなければ、法人の標準
  const none = payOf(null, works, DEFAULT_RULES); assert.equal(none.total, 0); assert.equal(none.workMin, 630); assert.match(none.note, /職員台帳/);
});
test('給与：締め日（月末／15 日締めは 前の月の 16 日〜15 日）と、月をまたぐ表', () => {
  assert.equal(payPeriod('2031-06', 0).length, 30);
  const p = payPeriod('2031-06', 15); assert.deepEqual(p[0], { month: '2031-05', day: 16 }); assert.deepEqual(p[p.length - 1], { month: '2031-06', day: 15 }); assert.equal(p.length, 31);
  const mk = (month: string, cells: Record<string, string>): ShiftData => ({ month, nurseryId: 'n', status: 'fixed', rows: [{ id: 'r-' + month, staffId: 's1', name: 'みほん A', job: '保育士' }], cells: { ['r-' + month]: cells }, wishes: {}, patterns: DEFAULT_PATTERNS, slots: [] });
  const t = payrollTable('2031-06', { '2031-05': mk('2031-05', { '15': 'early', '16': 'early', '20': 'early' }), '2031-06': mk('2031-06', { '2': 'early', '16': 'early' }) }, { s1: { payType: 'hourly', wage: 1000 } }, cleanRules({ closingDay: 15 }));
  assert.equal(t.from, '2031-05-16'); assert.equal(t.to, '2031-06-15'); assert.equal(t.rows[0]!.days, 3); assert.equal(t.rows[0]!.total, 24000);   // 5/16・5/20・6/2 の 3 日
  assert.deepEqual(payrollTable('2031-06', { '2031-06': mk('2031-06', {}) }, {}, cleanRules({ closingDay: 15 })).missingMonths, ['2031-05']);
});
test('シフト：人数の過不足と集計、AI を使わない下書き（希望休・日曜は休み）、設定の掃除', () => {
  const rows = [1, 2, 3].map((i) => ({ id: 'r' + i, staffId: null, name: '見本 ' + i, job: '' }));
  const data: ShiftData = { month: MONTH, nurseryId: 'n', status: 'draft', rows, cells: { r1: { '2': 'early', '3': 'early' }, r2: { '2': 'mid' }, r3: { '2': 'late' } }, wishes: {}, patterns: DEFAULT_PATTERNS, slots: DEFAULT_SLOTS };
  const d2 = coverOfDay(data, 2); assert.equal(d2.state, 'ok'); assert.deepEqual(d2.slots.map((s) => s.have), [1, 2, 1]);   // 朝 7〜9 は早番だけ／日中 10〜16 は 3 人だが 9:00〜10:00 は 2 人／夕方 17:30 以降は遅番だけ
  assert.equal(coverOfDay(data, 3).state, 'short'); assert.equal(coverOfDay(data, 1).state, 'none');                        // 6/1 は日曜（数えない）
  const st = shiftStats(data); assert.equal(st.filled, 4); assert.equal(st.cells, 90); assert.equal(st.filledPct, 4); assert.equal(st.shortDays, 24);   // 日曜 5 日を除く 25 日のうち、足りているのは 2 日だけ
  const dr = ruleDraft({ month: MONTH, rows, patterns: DEFAULT_PATTERNS, wishes: { r1: [10] } });
  assert.equal(dr.r1!['10'], 'off'); assert.equal(dr.r1!['1'], 'off'); assert.equal(dr.r2!['8'], 'off'); assert.ok(['early', 'mid', 'late', 'short'].includes(dr.r1!['2']!));
  assert.equal(cleanPatterns([{ name: '早', start: '07:00', end: '06:00' }, { name: '休', off: true }, { name: '', start: '9:00', end: '17:00' }]).length, 1);   // 終わりが先・名前なしは捨てる
  const r = cleanRules({ overtimeRate: 99, closingDay: 31, rounding: 'x', holidayWeekdays: [0, 9, 6] }); assert.equal(r.overtimeRate, 3); assert.equal(r.closingDay, 28); assert.equal(r.rounding, 'round'); assert.deepEqual(r.holidayWeekdays, [0, 6]);
});

/* ================= 職員台帳（本部だけ）と取り込み ================= */
test('取り込み：見出しのゆれ・金額や時間の書き方を読む。標準のひな形（Excel）も、そのまま読める', () => {
  assert.equal(moneyOf('1,200円'), 1200); assert.equal(moneyOf('２５万'), 250000); assert.equal(moneyOf('¥ 220,000'), 220000); assert.equal(moneyOf('なし'), 0);
  assert.equal(hoursFrom('7時間45分'), 7.75); assert.equal(hoursFrom('7:30'), 7.5); assert.equal(hoursFrom('８'), 8);
  const m = mapStaffColumns([{ where: '1', cells: ['給与データ一覧', ''] }, { where: '2', cells: ['社員コード', '従業員名', '事業所名', '職名', '雇用区分', '基本給（円）', '時間給'] }, { where: '3', cells: ['7', '見本 A', 'みほん第一保育園', '保育士', '正規', '210000', ''] }]);
  assert.equal(m.headerAt, 1); assert.deepEqual(m.mapping, { no: 0, name: 1, nursery: 2, job: 3, employment: 4, monthly: 5, hourly: 6 });
  assert.equal(mapStaffColumns([{ where: '1', cells: ['スタッフ', '単価A'] }, { where: '2', cells: ['見本 B', '1100'] }], { name: 'スタッフ', hourly: '単価A' }).mapping.hourly, 1);   // 法人が決めた列の対応
  assert.equal(mapStaffColumns([{ where: '1', cells: ['あ', 'い'] }]).headerAt, -1);
  const bytes = staffTemplateXlsx(); assert.doesNotThrow(() => extractXlsx(bytes));
  const t = mapStaffColumns(readTable({ bytes, filename: 'ひな形.xlsx' })); assert.ok(t.headerAt >= 0); assert.equal(Object.keys(t.mapping).length, 11);
});
test('職員台帳：見られるのは本部だけ。取り込むと、保存先（業務/職員台帳）に JSON と Excel が置かれ、DB には参照と人数だけ', async () => {
  for (const who of ['hana', 'staff1', 'shunin1', 'encho']) { assert.equal((await json(who, 'GET', '/api/staff')).status, 403); assert.equal((await json(who, 'POST', '/api/staff', { name: 'x' })).status, 403); assert.equal((await call(who, 'GET', '/api/staff/export.xlsx')).status, 403); }
  assert.equal((await call('honbu', 'POST', '/api/staff', { name: 'x' }, false)).status, 403);   // CSRF ヘッダーなしは断る
  const csv = '社員番号,氏名,所属,職種,雇用形態,時給,月給,月の所定時間\nA01,見本 いちろう,みほん第一保育園,保育士,正規,,"240,000",160\nA02,見本 にこ,第一,保育補助,パート,1100円,,\nA03,見本 さん,みほん第二保育園,保育士,正規,,220000,\nA04,,第一,保育士,正規,,1,\nA05,見本 ご,どこかの園,調理,パート,1050,,';
  const pv = await json('honbu', 'POST', '/api/staff/import/preview', { text: csv });
  assert.equal(pv.status, 200); assert.equal(pv.body.headerFound, true); assert.deepEqual(pv.body.rows.map((r: any) => r.status), ['add', 'add', 'add', 'error', 'add']);
  assert.equal(pv.body.rows[1].data.nurseryId, n1); assert.equal(pv.body.rows[1].data.payType, 'hourly'); assert.equal(pv.body.rows[1].data.wage, 1100); assert.equal(pv.body.rows[0].data.wage, 240000);
  assert.match(pv.body.rows[4].message, /園「どこかの園」/); assert.equal(pv.body.rows[4].data.nurseryId, null);
  assert.equal((await db.q(`select 1 from blobs where org_id = $1 and path like '業務/%'`, [orgA])).length, 0);   // 下見では何も保存しない
  const cm = await json('honbu', 'POST', '/api/staff/import/commit', { rows: pv.body.rows.filter((r: any) => r.data).map((r: any) => r.data), mapping: pv.body.mapping });
  assert.equal(cm.status, 200); assert.equal(cm.body.added, 4);
  const store = builtinStore(db, orgA);
  assert.ok(await store.exists('業務/職員台帳/職員台帳.json')); const x = await store.get('業務/職員台帳/職員台帳.xlsx'); assert.ok(x);
  assert.match(JSON.stringify(extractXlsx(x!).blocks), /見本 いちろう/);                                             // 人が開ける Excel にも入っている
  const ref = await db.one(`select path, stats from biz_files where org_id = $1 and kind = 'staff'`, [orgA]); assert.equal(ref.stats.count, 4); assert.ok(!JSON.stringify(ref).includes('見本'));
  assert.ok(!JSON.stringify(await db.q('select * from biz_settings where org_id = $1', [orgA])).includes('240000'));   // DB の設定にも金額は入らない
  // もう一度 取り込むと、同じ職員番号の人は書きかえ（増えない）
  const pv2 = await json('honbu', 'POST', '/api/staff/import/preview', { text: '社員番号,氏名,所属,時給\nA02,見本 にこ,第一,1150' });
  assert.equal(pv2.body.rows[0].status, 'update'); await json('honbu', 'POST', '/api/staff/import/commit', { rows: [pv2.body.rows[0].data] });
  const list = (await json('honbu', 'GET', '/api/staff')).body; assert.equal(list.staff.length, 4); assert.equal(list.staff.find((s: any) => s.no === 'A02').wage, 1150); assert.equal(list.mapping.name, '氏名');
  // 1 人ずつの追加・変更・削除。ほかの法人の園は選べない。ほかの法人からは見えない
  const add = await json('honbu', 'POST', '/api/staff', { name: '見本 ろく', nurseryId: n1, job: '保育士', payType: 'hourly', wage: 1200 }); assert.equal(add.status, 200);
  assert.equal((await json('honbu', 'PUT', `/api/staff/${add.body.id}`, { name: '見本 ろく', nurseryId: n1, job: '主任保育士', payType: 'monthly', wage: 260000 })).status, 200);
  assert.equal((await json('betsu7:honbu', 'POST', '/api/staff', { name: 'x', nurseryId: n1 })).status, 404);
  assert.equal((await json('betsu7:honbu', 'PUT', `/api/staff/${add.body.id}`, { name: 'のっとり' })).status, 404);
  assert.equal((await json('betsu7:honbu', 'GET', '/api/staff')).body.staff.length, 0);
  assert.equal((await json('honbu', 'DELETE', `/api/staff/${add.body.id}`)).status, 200); assert.equal((await json('honbu', 'DELETE', `/api/staff/${add.body.id}`)).status, 404);
  assert.equal((await call('honbu', 'GET', '/api/staff/template.xlsx')).status, 200);
});

/* ================= シフト ================= */
let rows: any[] = []; let version = 0;
test('シフト：園長・主任が作る。台帳からは氏名と職種だけが渡る。職員は編集できない。保存先に JSON と Excel', async () => {
  const g = await json('encho', 'GET', `/api/shift/${n1}/${MONTH}`);
  assert.equal(g.status, 200); assert.equal(g.body.exists, false); assert.equal(g.body.canEdit, true); assert.equal(g.body.shift.rows.length, 2);   // 第一の 2 人（台帳から）
  assert.deepEqual(Object.keys(g.body.staffOptions[0]).sort(), ['job', 'name', 'staffId']); assert.ok(!/240000|1150|wage|monthly/.test(JSON.stringify(g.body)));   // 金額は渡らない
  rows = [...g.body.shift.rows, { id: 'extra-1', staffId: null, name: '見本 おうえん', job: 'パート' }];
  const cells = { [rows[0].id]: { '2': 'early', '3': 'early', '4': 'zzz', '40': 'early' }, [rows[1].id]: { '2': 'late' }, 'extra-1': { '2': 'mid' }, nobody: { '2': 'early' } };
  for (const who of ['hana', 'staff1']) assert.equal((await json(who, 'PUT', `/api/shift/${n1}/${MONTH}`, { rows, cells, version: 0 })).status, 403);   // 職員は編集できない
  assert.equal((await call('encho', 'PUT', `/api/shift/${n1}/${MONTH}`, { rows, cells, version: 0 }, false)).status, 403);                               // CSRF
  const s = await json('shunin1', 'PUT', `/api/shift/${n1}/${MONTH}`, { rows: [...rows, { staffId: rows[0].staffId, name: 'にせの名前' }], cells, wishes: { [rows[0].id]: [10, 99] }, version: 0 });   // 主任（共有）も編集できる
  assert.equal(s.status, 200); version = s.body.version; assert.equal(s.body.shift.rows.length, 3);                                                     // 同じ台帳の人を 2 回は入れない
  assert.deepEqual(s.body.shift.cells[rows[0].id], { '2': 'early', '3': 'early' });                                                                     // 知らない型・ない日は捨てる
  assert.equal(s.body.shift.cover[1].state, 'ok'); assert.equal(s.body.shift.stats.filled, 4);
  const store = builtinStore(db, orgA); const j = JSON.parse(new TextDecoder().decode((await store.get(`業務/シフト/データ/${n1}/${MONTH}.json`))!));
  assert.equal(j.rows[0].name, rows[0].name); assert.deepEqual(j.wishes[rows[0].id], [10]); assert.ok(!/wage|240000/.test(JSON.stringify(j)));
  assert.match(JSON.stringify(extractXlsx((await store.get(`業務/シフト/みほん第一保育園/${MONTH} シフト.xlsx`))!).blocks), /見本 おうえん/);
  const ref = await db.one(`select * from biz_files where org_id = $1 and kind = 'shift' and scope = $2 and period = $3`, [orgA, n1, MONTH]);
  assert.equal(ref.status, 'draft'); assert.equal(ref.stats.filled, 4); assert.ok(!JSON.stringify(ref).includes('見本'));                                // DB には数だけ
});
test('シフト：確定するまで職員には見えない。確定したら見える（希望休は渡さない）。他園・他法人は 404', async () => {
  assert.equal((await json('hana', 'GET', `/api/shift/${n1}/${MONTH}`)).body.exists, false);
  assert.equal((await call('hana', 'GET', `/api/shift/${n1}/${MONTH}/xlsx`)).status, 404);
  const cur = (await json('encho', 'GET', `/api/shift/${n1}/${MONTH}`)).body;
  const fx = await json('encho', 'PUT', `/api/shift/${n1}/${MONTH}`, { rows: cur.shift.rows, cells: cur.shift.cells, wishes: cur.shift.wishes, status: 'fixed', version: cur.version });
  assert.equal(fx.status, 200); version = fx.body.version;
  const v = await json('staff1', 'GET', `/api/shift/${n1}/${MONTH}`);
  assert.equal(v.body.exists, true); assert.equal(v.body.canEdit, false); assert.equal(v.body.shift.status, 'fixed'); assert.deepEqual(v.body.shift.wishes, {}); assert.equal(v.body.staffOptions, undefined);
  assert.equal((await call('hana', 'GET', `/api/shift/${n1}/${MONTH}/xlsx`)).status, 200);
  // ほかの園（第二の園長）・ほかの法人・でたらめな ID は、どれも 404
  for (const [who, nid] of [['encho2', n1], ['encho', n2], ['hana', n2], ['betsu7:honbu', n1], ['encho', 'abc']] as const) {
    assert.equal((await json(who, 'GET', `/api/shift/${nid}/${MONTH}`)).status, 404);
    assert.equal((await call(who, 'GET', `/api/shift/${nid}/${MONTH}/xlsx`)).status, 404);
  }
  assert.equal((await json('encho2', 'PUT', `/api/shift/${n1}/${MONTH}`, { rows: [], version })).status, 404);
  assert.equal((await json('betsu7:honbu', 'PUT', `/api/shift/${n1}/${MONTH}`, { rows: [], version })).status, 404);
  assert.equal((await json('betsu7:honbu', 'POST', `/api/shift/${n1}/${MONTH}/draft`, { rows })).status, 404);
  assert.equal((await json('encho', 'GET', `/api/shift/${n1}/2031-13`)).status, 400);
  assert.equal((await json('honbu', 'GET', `/api/shift/${n2}/${MONTH}`)).status, 200);   // 本部は どの園も
});
test('シフト：同時に保存したら上書きせず、別コピーを保存先に残して知らせる（A08）', async () => {
  const old = await json('shunin1', 'PUT', `/api/shift/${n1}/${MONTH}`, { rows, cells: {}, version: version - 1 });
  assert.equal(old.status, 409); assert.equal(old.body.error.code, 'CONFLICT_COPY'); assert.match(old.body.error.message, /別コピー/);
  const files = await builtinStore(db, orgA).list('業務/シフト/みほん第一保育園'); assert.equal(files.filter((f) => f.name.includes('別コピー')).length, 1);
  assert.equal((await json('encho', 'GET', `/api/shift/${n1}/${MONTH}`)).body.shift.stats.filled, 4);   // もとのシフトは そのまま
});
test('シフト：勤務の型と必要人数は、園長・本部が決める（主任・職員は不可）。AI の下書きは保存せず、利用記録に残る', async () => {
  const body = { patterns: [{ key: 'a', name: 'A勤', short: 'A', start: '08:00', end: '17:00', breakMin: 60 }, { key: 'off', name: '休み', short: '休', off: true }], slots: [{ name: '日中', from: '09:00', to: '16:00', need: 1, needSat: 0 }] };
  for (const who of ['shunin1', 'hana']) assert.equal((await json(who, 'PUT', `/api/shift-settings/${n2}`, body)).status, 403);
  assert.equal((await json('shunin1', 'PUT', `/api/shift-settings/${n1}`, body)).status, 403);
  assert.equal((await json('encho', 'PUT', `/api/shift-settings/${n2}`, body)).status, 404);
  assert.equal((await json('encho2', 'PUT', `/api/shift-settings/${n2}`, { patterns: [{ name: '休み', off: true }] })).status, 400);
  assert.equal((await json('encho2', 'PUT', `/api/shift-settings/${n2}`, body)).status, 200);
  const g = (await json('encho2', 'GET', `/api/shift/${n2}/${MONTH}`)).body; assert.deepEqual(g.shift.patterns.map((p: any) => p.key), ['a', 'off']); assert.equal(g.shift.rows.length, 1);
  assert.equal((await json('encho', 'GET', `/api/shift/${n1}/2031-07`)).body.shift.patterns.length, 6);   // 第一は 標準の型のまま
  const before = (await db.one(`select count(*)::int as n from ai_usage where org_id = $1 and feature = 'shift_draft'`, [orgA])).n;
  assert.equal((await json('hana', 'POST', `/api/shift/${n1}/2031-07/draft`, { rows })).status, 403);
  const d = await json('encho', 'POST', `/api/shift/${n1}/2031-07/draft`, { rows, wishes: { [rows[0].id]: [3] } });
  assert.equal(d.status, 200); assert.equal(d.body.sample, true); assert.match(d.body.note, /見本の返事/); assert.equal(d.body.cells[rows[0].id]['3'], 'off'); assert.ok(d.body.shift.stats.filled > 30);
  assert.equal((await db.one(`select count(*)::int as n from ai_usage where org_id = $1 and feature = 'shift_draft'`, [orgA])).n, before + 1);
  assert.equal((await json('encho', 'GET', `/api/shift/${n1}/2031-07`)).body.exists, false);              // 下書きは、保存するまで残らない
});

/* ================= 給与の目安 ================= */
test('給与の目安：園長は自園だけ、本部は全園。職員・共有の主任用アカウント・他園・他法人は不可。計算基準は本部だけが変えられる', async () => {
  for (const who of ['hana', 'staff1', 'shunin1']) assert.equal((await json(who, 'GET', `/api/payroll/${n1}/${MONTH}`)).status, 403);
  assert.equal((await json('encho2', 'GET', `/api/payroll/${n1}/${MONTH}`)).status, 404);
  assert.equal((await json('betsu7:honbu', 'GET', `/api/payroll/${n1}/${MONTH}`)).status, 404);
  assert.equal((await json('encho', 'PUT', '/api/payroll/rules', { overtimeRate: 0.5 })).status, 403);
  const p = await json('encho', 'GET', `/api/payroll/${n1}/${MONTH}`);
  assert.equal(p.status, 200); assert.equal(p.body.fixed, true); assert.match(p.body.note, /目安/); assert.match(p.body.note, /社会保険労務士/);
  const a = p.body.rows.find((r: any) => r.name === '見本 いちろう'), b = p.body.rows.find((r: any) => r.name === '見本 にこ'), e = p.body.rows.find((r: any) => r.name === '見本 おうえん');
  assert.equal(a.days, 2); assert.equal(a.total, 240000); assert.equal(b.workMin, 480); assert.equal(b.total, 1150 * 8); assert.equal(e.total, 0); assert.match(e.note, /職員台帳/);
  assert.ok(p.body.warnings.some((w: string) => /職員台帳にない/.test(w)));
  // 本部が基準を変えると、計算も変わる（1 日 7 時間を超えたら残業、10 円単位で切り捨て）
  const r = await json('honbu', 'PUT', '/api/payroll/rules', { ...DEFAULT_RULES, dailyLimitMin: 420, rounding: 'floor', roundUnit: 10 }); assert.equal(r.status, 200);
  const p2 = (await json('honbu', 'GET', `/api/payroll/${n1}/${MONTH}`)).body; const b2 = p2.rows.find((x: any) => x.name === '見本 にこ');
  assert.equal(b2.overtimeMin, 60); assert.equal(b2.overtimePay, 280); assert.equal(b2.total, 9200 + 280);   // 1150×0.25＝287.5 → 280
  // Excel にして保存先へ。DB には金額を置かない
  assert.equal((await json('hana', 'POST', `/api/payroll/${n1}/${MONTH}/save`, {})).status, 403);
  const sv = await json('encho', 'POST', `/api/payroll/${n1}/${MONTH}/save`, {}); assert.equal(sv.status, 200);
  const x = await builtinStore(db, orgA).get(sv.body.file.path); assert.ok(x); const text = JSON.stringify(extractXlsx(x!).blocks); assert.match(text, /見本 にこ/); assert.match(text, /目安/); assert.match(text, /9480/);
  assert.ok(await builtinStore(db, orgA).exists(`業務/給与/データ/${n1}/${MONTH}.json`));
  assert.ok(!/9480|240000/.test(JSON.stringify(await db.q(`select * from biz_files where org_id = $1`, [orgA]))));
  assert.equal((await call('encho', 'GET', `/api/payroll/${n1}/${MONTH}/xlsx`)).status, 200);
  assert.equal((await call('shunin1', 'GET', `/api/payroll/${n1}/${MONTH}/xlsx`)).status, 403);
  await json('honbu', 'PUT', '/api/payroll/rules', DEFAULT_RULES);
});

/* ================= 各園の状況 ================= */
test('各園の状況：本部だけ。数の集計だけで、名前や本文は出ない。ほかの法人のものは混ざらない', async () => {
  for (const who of ['hana', 'encho', 'shunin1']) assert.equal((await json(who, 'GET', '/api/org-status')).status, 403);
  const s = await json('honbu', 'GET', `/api/org-status?month=${MONTH}`); assert.equal(s.status, 200); assert.equal(s.body.rows.length, 2);
  const a = s.body.rows.find((r: any) => r.nursery.id === n1), b = s.body.rows.find((r: any) => r.nursery.id === n2);
  assert.equal(a.shift.exists, true); assert.equal(a.shift.status, 'fixed'); assert.equal(a.shift.filledPct, 4); assert.equal(a.shift.shortDays, 24); assert.equal(b.shift.exists, false);
  assert.ok(a.tasks.total >= a.tasks.done); assert.equal(typeof a.docsWaiting, 'number'); assert.ok(a.aiCount >= 0);
  assert.deepEqual(a.shared.map((x: any) => x.label).sort(), ['主任用', '職員用']); assert.ok(a.shared.every((x: any) => x.lastLogin));   // このテストで、どちらもログインした
  assert.ok(!/見本 |健康診断|避難訓練/.test(JSON.stringify(s.body)));                                                                    // 職員の名前・お知らせの題名は出ない
  const o = await json('betsu7:honbu', 'GET', `/api/org-status?month=${MONTH}`); assert.equal(o.status, 200); assert.equal(o.body.rows.length, 0);
});

test('見本のデータ：職員台帳（架空の人）と、第一の園の今月のシフト（確定）が保存先に入る。2 回流しても増えない', async () => {
  await db.q(`delete from blobs where org_id = $1 and path like '業務/%'`, [orgA]); await db.q('delete from biz_files where org_id = $1', [orgA]);
  await seedBizDemo(db, orgA); await seedBizDemo(db, orgA);
  assert.equal((await json('honbu', 'GET', '/api/staff')).body.staff.length, 7);
  const month = (await json('hana', 'GET', '/api/me')).body.today.slice(0, 7);
  const v = (await json('hana', 'GET', `/api/shift/${n1}/${month}`)).body; assert.equal(v.exists, true); assert.equal(v.shift.rows.length, 5); assert.ok(v.shift.stats.filledPct > 80);
  assert.equal((await json('encho', 'GET', `/api/payroll/${n1}/${month}`)).body.rows.length, 5);
  assert.equal((await db.q(`select 1 from biz_files where org_id = $1`, [orgA])).length, 2);
});
