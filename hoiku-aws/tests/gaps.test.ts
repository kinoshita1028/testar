// 要件とのすきまを埋めた所の確かめ：表（Excel・CSV）からの取り込み、年齢・人数に合わせた相談、これからの行事、Word の書式、相談履歴のしぼりこみ。
// 手元用の DB（メモリ上）と見本の AI で動く。 node --test tests/gaps.test.ts
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { openDb, type Db } from '../server/db.ts';
import { fakeAi } from '../server/ai.ts';
import { createApp, readTable, mapColumns, eventFromLine, upcomingEvents } from '../server/app.ts';
import { systemPrompt } from '../server/consult.ts';
import { hashPassword } from '../server/auth.ts';
import { scanTemplate, fillTemplate, fillMarksInXml } from '../server/forms.ts';
import { fiscalYearOf, todayJst } from '../server/materials.ts';
import { seedDemo, DEMO_PASSWORD } from '../tools/seed.ts';

let db: Db; let app: ReturnType<typeof createApp>; let n1 = '', n2 = '', betsuNursery = '';
const jars = new Map<string, string>();
const fy = fiscalYearOf(todayJst());
async function call(who: string | null, method: string, path: string, body?: unknown) {
  const h: Record<string, string> = { 'x-hoiku': '1' }; if (who) h.cookie = jars.get(who)!;
  if (body instanceof FormData) return app.request(path, { method, headers: h, body });
  if (body !== undefined) h['content-type'] = 'application/json';
  return app.request(path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
const get = async (who: string, path: string) => { const r = await call(who, 'GET', path); return { status: r.status, body: r.status === 200 ? await r.json() : null }; };
const post = async (who: string, path: string, body: unknown) => { const r = await call(who, 'POST', path, body); return { status: r.status, body: await r.json() }; };
async function login(key: string, loginId: string, orgCode = 'mihon', password = DEMO_PASSWORD) {
  const r = await app.request('/api/login', { method: 'POST', headers: { 'x-hoiku': '1', 'content-type': 'application/json' }, body: JSON.stringify({ orgCode, loginId, password }) });
  if (r.status === 200) jars.set(key, r.headers.get('set-cookie')!.split(';')[0]!);
  return r.status;
}
async function ask(who: string, text: string) {
  const cv = await (await call(who, 'POST', '/api/conversations')).json();
  const r = await call(who, 'POST', `/api/conversations/${cv.conversation.id}/messages`, { text });
  const done = /event: done\ndata: (.+)/.exec(await r.text()); assert.ok(done, 'answer finished');
  return { id: cv.conversation.id as string, message: JSON.parse(done[1]!).message };
}
/** 確かめ用の小さな Excel ファイルを作る（文字は直接書きこみ、数字はそのまま） */
function xlsx(rows: (string | number)[][], sheet = '職員表'): Uint8Array {
  const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const cell = (v: string | number, ref: string) => (v === '' ? '' : typeof v === 'number' ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`);
  const data = rows.map((r, i) => `<row r="${i + 1}">${r.map((v, j) => cell(v, String.fromCharCode(65 + j) + (i + 1))).join('')}</row>`).join('');
  return zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    'xl/workbook.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${sheet}" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${data}</sheetData></worksheet>`),
  });
}
const upload = (kind: string, bytes: Uint8Array, name: string, more: Record<string, string> = {}) => { const f = new FormData(); f.set('kind', kind); for (const [k, v] of Object.entries(more)) f.set(k, v); f.set('file', new File([bytes], name)); return f; };
const csv = (text: string) => new TextEncoder().encode('﻿' + text);
const userCount = async (code = 'mihon') => (await db.one<{ n: number }>('select count(*)::int as n from users u join orgs o on o.id = u.org_id where o.code = $1', [code]))!.n;

before(async () => {
  db = await openDb(process.env.TEST_DATABASE_URL ? { url: process.env.TEST_DATABASE_URL } : { dataDir: ':memory:' });
  await seedDemo(db, fakeAi());
  const ns = await db.q(`select n.id, n.name from nurseries n join orgs o on o.id = n.org_id where o.code = 'mihon' order by n.sort`); n1 = ns[0].id; n2 = ns[1].id;
  // もう 1 つの法人（分離の確かめ用）：本部の代表と園長
  const o = await db.one(`insert into orgs (code, name) values ('betsu', 'べつの法人（テスト）') returning id`);
  betsuNursery = (await db.one(`insert into nurseries (org_id, name) values ($1, 'べつの園') returning id`, [o.id])).id;
  const pw = await hashPassword(DEMO_PASSWORD);
  await db.q(`insert into users (org_id, login_id, name, role, nursery_id, pw_hash, must_change, is_owner) values ($1, 'daihyo', 'べつの 代表', 'hq', null, $3, false, true), ($1, 'hana', 'べつの はな', 'director', $2, $3, false, false)`, [o.id, betsuNursery, pw]);
  app = createApp({ db, ai: fakeAi(), now: () => new Date() });
  for (const u of ['hana', 'encho', 'shunin', 'honbu', 'rijicho', 'sora']) assert.equal(await login(u, u), 200);
  assert.equal(await login('betsu-hq', 'daihyo', 'betsu'), 200); assert.equal(await login('betsu-encho', 'hana', 'betsu'), 200);
});
after(async () => { await db.close(); });

test('表を読む：Excel も CSV も、見出しの言い方がちがっても列を見分ける', () => {
  const x = mapColumns('users', readTable({ bytes: xlsx([['みほん福祉会 職員表'], ['氏名', 'ログインID（半角）', '役職', '所属園', '担当クラス'], ['春野 さくら', 'haruno.sakura', '保育士', 'みほん第一保育園', 'ぱんだ組']]), filename: '職員表.xlsx' }));
  assert.equal(x.headerFound, true);
  assert.deepEqual(x.records[0]!.rec, { name: '春野 さくら', loginId: 'haruno.sakura', role: '保育士', nursery: 'みほん第一保育園', classes: 'ぱんだ組' });
  assert.match(x.records[0]!.where, /3 行目/);
  const c = mapColumns('classes', readTable({ bytes: csv('園名,クラス名,年齢,人数,担任\r\nみほん第一保育園,"ほし組",4,２０人,山田 はな\r\n'), filename: 'クラス表.csv' }));
  assert.deepEqual(c.records[0]!.rec, { nursery: 'みほん第一保育園', name: 'ほし組', age: '4', headcount: '２０人', staff: '山田 はな' });
  // 見出しがないときは、左から決まった順として読む
  const p = mapColumns('users', readTable({ text: '夏川 うみ\tnatsukawa.umi\t保育士\tみほん第一保育園\t' }));
  assert.equal(p.headerFound, false); assert.equal(p.records[0]!.rec.loginId, 'natsukawa.umi');
  assert.throws(() => readTable({ bytes: new Uint8Array([0xd0, 0xcf]), filename: '古い.xls' }), /xlsx/);
});

test('職員の取り込み：下見では何も保存せず、行ごとに「登録する・とばす・登録できない」と理由が分かる', async () => {
  const before = await userCount();
  const file = xlsx([['名前', 'ログインID', '役割', '園', 'クラス'],
    ['春野 さくら', 'Haruno.Sakura', '保育士', 'みほん第一保育園', 'ぱんだ組・うさぎ'],
    ['山田 はな', 'hana', '保育士', 'みほん第一保育園', ''],             // もう登録されている
    ['秋山 もみじ', 'akiyama', '園長補佐', 'みほん第一保育園', ''],        // 役割が分からない
    ['冬木 ゆき', 'fuyuki', '主任', 'ない保育園', ''],                    // 園がない
    ['春野 さくら', 'haruno.sakura', '保育士', '第一', ''],               // 表の中で重なる
    ['星 ひかる', 'hoshi', '本部', '', ''],                               // 本部の人は代表管理者だけが登録できる
    ['月岡 るな', 'tsukioka', '', '第二', 'ほし組'],                      // 役割が空なら保育士。クラスは見つからない
    ['', 'namae.nashi', '保育士', 'みほん第一保育園', '']]);
  const pv = await post('honbu', '/api/import/preview', upload('users', file, '職員表.xlsx'));
  assert.equal(pv.status, 200);
  assert.deepEqual(pv.body.rows.map((r: any) => r.status), ['add', 'skip', 'error', 'error', 'error', 'error', 'add', 'error']);
  assert.deepEqual(pv.body.counts, { add: 2, update: 0, skip: 1, error: 5 });
  assert.match(pv.body.rows[2].message, /園長補佐/); assert.match(pv.body.rows[3].message, /ない保育園/); assert.match(pv.body.rows[4].message, /重なって/); assert.match(pv.body.rows[5].message, /代表管理者/);
  assert.equal(pv.body.rows[0].show.classes, 'ぱんだ組・うさぎ組'); assert.equal(pv.body.rows[0].data.loginId, 'haruno.sakura');
  assert.equal(pv.body.rows[6].show.role, '保育士'); assert.equal(pv.body.rows[6].show.nursery, 'みほん第二保育園'); assert.match(pv.body.rows[6].message, /ほし組/);
  assert.equal(await userCount(), before, '下見では保存しない');

  // 登録：初期パスワードが 1 回だけ返り、それでログインできる（はじめにパスワードを変える）
  const cm = await post('honbu', '/api/import/commit', { kind: 'users', rows: pv.body.rows.filter((r: any) => r.data).map((r: any) => r.data) });
  assert.equal(cm.status, 200); assert.equal(cm.body.results.length, 2); assert.ok(cm.body.results.every((r: any) => r.ok && /^[a-z0-9]{4}-[a-z0-9]{4}$/.test(r.user.initialPassword)));
  assert.equal(await userCount(), before + 2);
  const sakura = (await get('honbu', '/api/users')).body.users.find((u: any) => u.login_id === 'haruno.sakura');
  assert.deepEqual(sakura.classes.map((c: any) => c.name).sort(), ['うさぎ組', 'ぱんだ組']); assert.equal(sakura.must_change, true);
  assert.equal(await login('sakura', 'haruno.sakura', 'mihon', cm.body.results[0].user.initialPassword), 200);
  assert.equal((await get('sakura', '/api/me')).body.user.mustChange, true);
  assert.ok(!JSON.stringify(await db.q('select detail from audit_log')).includes(cm.body.results[0].user.initialPassword), '初期パスワードは記録に残さない');
  // もう一度同じ表を入れても、二重には登録しない
  const again = await post('honbu', '/api/import/preview', upload('users', file, '職員表.xlsx'));
  assert.equal(again.body.counts.add, 0); assert.equal(again.body.rows[0].status, 'skip');
  const twice = await post('honbu', '/api/import/commit', { kind: 'users', rows: [pv.body.rows[0].data] });
  assert.equal(twice.body.results[0].ok, false); assert.match(twice.body.results[0].message, /もう使われています/);
});

test('取り込みの権限：保育士は使えない。主任はクラスだけ。園長は自分の園だけ（細工した行も通らない）', async () => {
  const f = () => upload('users', csv('名前,ログインID,役割,園\n海野 なぎさ,umino,保育士,みほん第一保育園\n'), 's.csv');
  assert.equal((await post('hana', '/api/import/preview', f())).status, 403);
  assert.equal((await post('hana', '/api/import/commit', { kind: 'users', rows: [{ name: 'x', loginId: 'xxx9', role: 'staff', nurseryId: n1 }] })).status, 403);
  assert.equal((await post('hana', '/api/import/preview', { kind: 'classes', text: 'クラス名,年齢\nほし組,4' })).status, 403);
  assert.equal((await post('shunin', '/api/import/preview', f())).status, 403);
  assert.equal((await post('shunin', '/api/import/preview', { kind: 'classes', text: 'クラス名,年齢\nほし組,4' })).status, 200);
  // 園長：ほかの園の行・園長や本部の行は「登録できない」
  const pv = await post('encho', '/api/import/preview', { kind: 'users', text: '名前,ログインID,役割,園\n海野 なぎさ,umino,保育士,\n川辺 せせらぎ,kawabe,保育士,みほん第二保育園\n山本 いわお,yamamoto,園長,みほん第一保育園\n' });
  assert.deepEqual(pv.body.rows.map((r: any) => r.status), ['add', 'error', 'error']);
  assert.match(pv.body.rows[1].message, /ほかの園/);
  // 下見を通さずに、ほかの園・本部の役割を書いた行を送っても、自分の園の保育士・主任しか作れない
  const forged = await post('encho', '/api/import/commit', { kind: 'users', rows: [{ name: '海野 なぎさ', loginId: 'umino', role: 'staff', nurseryId: n2 }, { name: 'わる もの', loginId: 'warumono', role: 'hq' }, { name: 'わる もの', loginId: 'warumono2', role: 'director', nurseryId: n1 }] });
  assert.deepEqual(forged.body.results.map((r: any) => r.ok), [true, false, false]);
  const umino = await db.one(`select nursery_id, role from users where login_id = 'umino'`);
  assert.equal(umino.nursery_id, n1, '園長が作った人は、かならず自分の園になる');
  assert.equal((await post('honbu', '/api/import/commit', { kind: 'users', rows: new Array(51).fill({}) })).status, 400);
  assert.equal((await post('honbu', '/api/import/preview', { kind: 'sonota', text: 'a,b' })).status, 400);
});

test('取り込みと法人の分離：ほかの法人の園・クラス・職員には、名前でも ID でも届かない', async () => {
  const before = await userCount('mihon');
  const pv = await post('betsu-hq', '/api/import/preview', { kind: 'users', text: '名前,ログインID,役割,園,クラス\n潮 みちる,ushio,保育士,みほん第一保育園,ぱんだ組\n岸 なみ,hana,保育士,べつの園,\n' });
  assert.equal(pv.body.rows[0].status, 'error', 'ほかの法人の園の名前は「登録されていません」');
  assert.equal(pv.body.rows[1].status, 'error', '同じ法人の中で使われている ID は使えない（名前がちがう）');
  assert.ok(!JSON.stringify(pv.body).includes('山田'), 'ほかの法人の人の名前は出ない');
  const panda = await db.one(`select id from classes where name = 'ぱんだ組'`);
  const cm = await post('betsu-hq', '/api/import/commit', { kind: 'users', rows: [{ name: '潮 みちる', loginId: 'ushio', role: 'staff', nurseryId: n1 }, { name: '岸 なみ', loginId: 'kishi', role: 'staff', nurseryId: betsuNursery, classIds: [panda.id] }] });
  assert.deepEqual(cm.body.results.map((r: any) => r.ok), [false, true]);
  assert.equal(await userCount('mihon'), before);
  assert.equal((await db.one(`select count(*)::int as n from class_staff cs join users u on u.id = cs.user_id where u.login_id = 'kishi'`)).n, 0, 'ほかの法人のクラスの担任にはなれない');
  const cc = await post('betsu-hq', '/api/import/commit', { kind: 'classes', rows: [{ name: 'しのびこみ組', nurseryId: n1, fiscalYear: fy }, { id: panda.id, name: 'ぱんだ組', nurseryId: betsuNursery, fiscalYear: fy, headcount: 99 }] });
  assert.deepEqual(cc.body.results.map((r: any) => r.ok), [false, false]);
  assert.equal((await db.one(`select headcount from classes where id = $1`, [panda.id])).headcount, 18);
  assert.equal((await db.one(`select count(*)::int as n from classes where name = 'しのびこみ組'`)).n, 0);
});

test('クラスの取り込み：年齢と人数を読み、あるクラスは直し、同じなら とばす。担任の列がなければ担任はそのまま', async () => {
  const file = xlsx([['園', 'クラス', '年齢', '人数', '担任', '年度'],
    ['みほん第一保育園', 'ほし組', 4, 21, '中野 たいよう、いない ひと', `${fy}年度`],
    ['みほん第一保育園', 'ぱんだ', '3歳児', 19, '', ''],                 // 登録済み：人数だけ直す（担任は そのまま）
    ['みほん第一保育園', 'うさぎ組', '1歳児', 12, '', ''],               // 同じ内容
    ['みほん第二保育園', 'そら組', '５歳', '', '青木 そら', ''],
    ['みほん第一保育園', 'ほし組', 4, 21, '', ''],                       // 表の中で重なる
    ['みほん第一保育園', 'つき組', 2, 'たくさん', '', ''],               // 人数が読めない
    ['どこかの園', 'にじ組', 2, 10, '', '']], 'クラス表');
  const pv = await post('honbu', '/api/import/preview', upload('classes', file, 'クラス表.xlsx'));
  assert.deepEqual(pv.body.rows.map((r: any) => r.status), ['add', 'update', 'skip', 'add', 'error', 'error', 'error']);
  assert.equal(pv.body.rows[0].data.age, '4歳児'); assert.equal(pv.body.rows[0].data.headcount, 21); assert.match(pv.body.rows[0].message, /いない ひと/); assert.equal(pv.body.rows[0].data.staffIds.length, 1);
  assert.equal(pv.body.rows[3].data.age, '5歳児');
  const rows = pv.body.rows.filter((r: any) => r.data).map((r: any) => r.data);
  const cm = await post('honbu', '/api/import/commit', { kind: 'classes', rows });
  assert.ok(cm.body.results.every((r: any) => r.ok));
  const cls = (await get('honbu', `/api/classes?fy=${fy}`)).body.classes;
  const hoshi = cls.find((c: any) => c.name === 'ほし組'), panda = cls.find((c: any) => c.name === 'ぱんだ組'), sora = cls.find((c: any) => c.name === 'そら組');
  assert.equal(hoshi.age, '4歳児'); assert.equal(hoshi.headcount, 21); assert.deepEqual(hoshi.staff.map((s: any) => s.name), ['中野 たいよう']);
  assert.equal(panda.headcount, 19); assert.ok(panda.staff.length >= 2, '担任は消えない');
  assert.equal(sora.nursery, 'みほん第二保育園'); assert.deepEqual(sora.staff.map((s: any) => s.name), ['青木 そら']);
  // 主任（園の人）は、園の列がなくても自分の園に入る。ほかの園の行は登録できない
  const sh = await post('shunin', '/api/import/preview', { kind: 'classes', text: 'クラス名\t年齢\t人数\nもり組\t2\t14\n', fiscalYear: fy + 1 });
  assert.equal(sh.body.rows[0].status, 'add'); assert.equal(sh.body.rows[0].data.nurseryId, n1); assert.equal(sh.body.rows[0].data.fiscalYear, fy + 1);
  const other = await post('shunin', '/api/import/preview', { kind: 'classes', text: '園,クラス名\nみほん第二保育園,もり組\n' });
  assert.equal(other.body.rows[0].status, 'error');
  await db.q(`update classes set headcount = 18 where name = 'ぱんだ組'`);
});

test('相談：担当クラスの年齢と人数が AI に伝わり、あそびの答えがそれに合う', async () => {
  const sys = systemPrompt({ orgName: 'みほん福祉会（デモ）', nurseryName: 'みほん第一保育園', role: 'staff' } as any,
    [{ name: 'ぱんだ組', age: '3歳児', headcount: 18, mine: true }, { name: 'ぞう組', age: '5歳児', headcount: 22, mine: false }, { name: 'もり組', age: '', headcount: 0, mine: false }], '2026-12-03', []);
  assert.match(sys, /担当クラス：ぱんだ組（3歳児・18人）/); assert.match(sys, /園のクラス：ぱんだ組（3歳児・18人）、ぞう組（5歳児・22人）、もり組/);
  assert.match(sys, /年齢と人数に合わせる/);
  const a = await ask('hana', '雨の日の室内遊びを考えて');
  assert.match(a.message.content, /ぱんだ組（3歳児・18人）に合わせた/); assert.match(a.message.content, /18人なので、3つのグループ/);
  // 園長（担当クラスなし）が年齢を言ったら、園のその年齢のクラスの人数に合わせる
  const b = await ask('encho', '雨の日に5歳児クラスでできる遊びは？');
  assert.match(b.message.content, /ぞう組（5歳児・22人）/);
  // 質問に人数が書いてあれば、それを使う
  const c = await ask('hana', '0歳児8人で、室内でできる あそびを教えて');
  assert.match(c.message.content, /0歳児・8人/); assert.match(c.message.content, /ふれあい/);
  // 本部（園なし）は、想定した年齢をことわる
  const d = await ask('honbu', '雨の日の室内遊びを考えて');
  assert.match(d.message.content, /想定しました/);
});

test('これからの行事：年間計画の「日付のある行」だけを、近い順にひろう（あやしい行は出さない）', async () => {
  assert.deepEqual(eventFromLine('月: 12月｜日: 12月15日｜行事: 避難訓練（地震）｜担当: 佐藤 みどり｜備考: 13時30分から', 2026), { date: '2026-12-15', name: '避難訓練（地震）', person: '佐藤 みどり', note: '13時30分から' });
  assert.equal(eventFromLine('月: 1月｜日: 1月20日｜行事: 避難訓練（火災）｜担当: （記載なし）', 2026)!.date, '2027-01-20', '1〜3 月は次の年');
  assert.equal(eventFromLine('月: 2｜日: ３｜内容: 節分の会', 2026)!.date, '2027-02-03', '月と日が別の列');
  assert.equal(eventFromLine('日付: 2026年12月22日（火）｜行事名: おたのしみ会', 2026)!.date, '2026-12-22', 'Excel の日付');
  assert.equal(eventFromLine('実施日: 12/24｜予定: クリスマス会', 2026)!.name, 'クリスマス会');
  assert.equal(eventFromLine('月: 12月｜行事: 大そうじ｜担当: 石井', 2026), null, '日がない行は出さない');
  assert.equal(eventFromLine('日: 2月30日｜行事: ない日', 2026), null, 'ありえない日付は出さない');
  assert.equal(eventFromLine('日: 12月15日｜担当: 佐藤', 2026), null, '行事の名前がない行は出さない');
  assert.equal(eventFromLine('名前: 山田｜担当日数: 12', 2026), null);
  const ev = upcomingEvents([{ materialId: 'm1', title: '2026年度 年間行事計画', fiscalYear: null, body: '日: 12月2日｜行事: おわった会\n日: 12月15日｜行事: 避難訓練\n日: 12月15日｜行事: 避難訓練\n日: 1月14日｜行事: ぎりぎりの会\n日: 1月15日｜行事: まだ先の会\nふつうの文です。' }], '2026-12-03');
  assert.deepEqual(ev.map((e) => `${e.date} ${e.name}`), ['2026-12-15 避難訓練', '2027-01-14 ぎりぎりの会']);

  // 画面：園長・主任のホームに、自分の園の年間計画から出る。ほかの園の行事・保育士・ほかの法人には出ない。
  const day = (plus: number) => { const t = new Date(Date.parse(todayJst() + 'T00:00:00Z') + plus * 86400000); return `${t.getUTCMonth() + 1}月${t.getUTCDate()}日`; };
  const f = new FormData(); f.set('title', `${fy}年度 行事の予定（確かめ用）`); f.set('kind', '年間計画'); f.set('fiscalYear', String(fiscalYearOf(new Date(Date.now() + 9 * 3600_000 + 10 * 86400000).toISOString().slice(0, 10))));
  f.set('file', new File([csv(`日,行事,担当,備考\n${day(10)},たしかめ遠足,小林 あきら,お弁当\n${day(100)},ずっと先の会,,\n`)], '行事の予定.csv'));
  assert.equal((await call('encho', 'POST', '/api/materials', f)).status, 200);
  const f2 = new FormData(); f2.set('title', '第二の行事（確かめ用）'); f2.set('kind', '年間計画'); f2.set('nurseryId', n2); f2.set('fiscalYear', f.get('fiscalYear') as string);
  f2.set('file', new File([csv(`日,行事\n${day(5)},第二だけの会\n`)], '第二の行事.csv'));
  assert.equal((await call('honbu', 'POST', '/api/materials', f2)).status, 200);
  const home = (await get('encho', '/api/home')).body;
  const mine = home.events.find((e: any) => e.name === 'たしかめ遠足');
  assert.ok(mine && mine.person === '小林 あきら' && mine.materialTitle.includes('確かめ用')); assert.equal(home.hasPlan, true);
  assert.ok(!home.events.some((e: any) => e.name === 'ずっと先の会' || e.name === '第二だけの会'));
  assert.ok((await get('shunin', '/api/home')).body.events.some((e: any) => e.name === 'たしかめ遠足'));
  assert.equal((await get('hana', '/api/home')).body.events, undefined);
  const betsu = (await get('betsu-encho', '/api/home')).body; assert.deepEqual(betsu.events, []); assert.equal(betsu.hasPlan, false);
  // 「準備を AI に相談」で送る文：行事の行が資料から見つかり、出典つきで返る（ひらがなの行事名でも）
  const f3 = new FormData(); f3.set('title', `${fy}年度 冬の行事（確かめ用）`); f3.set('kind', '年間計画'); f3.set('fiscalYear', f.get('fiscalYear') as string);
  f3.set('file', new File([csv(`日,行事,担当,備考\n${day(12)},おもちつき会,石井 ようこ,園庭\n`)], '冬の行事.csv'));
  assert.equal((await call('encho', 'POST', '/api/materials', f3)).status, 200);
  const prep = await ask('encho', `${day(12)}の「おもちつき会」に向けて、いまから準備しておくことを教えて。担当や手順が資料にあれば、それも教えて。`);
  assert.match(prep.message.content, /おもちつき会/); assert.match(prep.message.content, /石井 ようこ/);
  assert.ok(prep.message.citations.some((c: any) => /冬の行事/.test(c.title)), '出典に年間計画の資料が付く');
});

test('Word の書式：欄を文書の順に読み、本文・表・フッターに記入したファイルが出る', async () => {
  const bytes = new Uint8Array(readFileSync(fileURLToPath(new URL('../tools/nisshi_lo.docx', import.meta.url))));
  const scan = scanTemplate(bytes, 'クラス日誌.docx');
  assert.equal(scan.kind, 'docx');
  assert.deepEqual(scan.fields.filter((f) => f.kind === 'text').map((f) => f.label), ['天気', 'ねらい', '子どもの姿', '評価・反省'], '画面で上から順に書ける');
  assert.ok(!scan.notices.some((n) => /ヘッダー|フッター/.test(n)));
  const ctx = { date: '2026-12-03', orgName: 'みほん福祉会（デモ）', nurseryName: 'みほん第一保育園', className: 'ぱんだ組（3歳児）', classStaff: ['山田 はな', '佐藤 みどり'], writer: '山田 はな' };
  const zip = unzipSync(fillTemplate(bytes, scan.fields, { weather: '晴れ', aim: '秋の自然に <ふれる> & 楽しむ。', children: '一行目。\n二行目。', reflection: '' }, ctx));
  const doc = strFromU8(zip['word/document.xml']!); const text = doc.replace(/<[^>]+>/g, '');
  for (const w of ['2026年12月3日（木）', 'ぱんだ組（3歳児）', '山田 はな・佐藤 みどり', '晴れ', '秋の自然に &lt;ふれる&gt; &amp; 楽しむ。', '一行目。', '二行目。', '園名：みほん第一保育園']) assert.ok(text.includes(w), w);
  assert.ok(!/\{\{/.test(text), '目印は残らない');
  const foot = Object.entries(zip).filter(([n]) => /footer/.test(n)).map(([, b]) => strFromU8(b).replace(/<[^>]+>/g, '')).join('');
  assert.ok(foot.includes('みほん第一保育園') && !foot.includes('{{'), 'フッターの目印も記入する');
  assert.deepEqual(Object.keys(zip).sort(), Object.keys(unzipSync(bytes)).sort(), '元の書式の部品はそのまま');
  // 目印が文字のまとまりをまたいでいても、知らない目印はそのまま残しても、こわさない
  const x = fillMarksInXml('<w:p><w:r><w:t>園：{{</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>園名</w:t></w:r><w:r><w:t>}}／{{なぞ}}</w:t></w:r></w:p><w:p><w:r><w:t>そのまま</w:t></w:r></w:p>', { 園名: 'A&B園' });
  assert.equal(x.replace(/<[^>]+>/g, ''), '園：A&amp;B園／{{なぞ}}そのまま');

  // 画面からの流れ：見本の Word の書式で 書く → 整える → できあがり → ファイル
  const tpl = (await get('hana', '/api/templates')).body.templates.find((t: any) => t.kind === 'docx');
  assert.ok(tpl && tpl.published, '見本の法人に Word の書式が入っている');
  const me = (await get('hana', '/api/me')).body; const cls = me.classes.find((c: any) => c.mine);
  const made = await post('hana', '/api/documents', { templateId: tpl.id, date: me.today, classId: cls.id });
  const memo = '天気はくもり。ねらいは、秋の自然にふれること。\n園庭でどんぐり拾い。友だちと見せ合って楽しんでいた。\n反省：次は図鑑を用意する。';
  const dr = await post('hana', `/api/documents/${made.body.id}/draft`, { memo });
  assert.equal(dr.body.vals.weather, 'くもり'); assert.ok(String(dr.body.vals.children).includes('見せ合って'));
  const saved = await (await call('hana', 'PUT', `/api/documents/${made.body.id}`, { memo, vals: dr.body.vals, flags: [], version: 1 })).json();
  assert.ok(saved.version > 1);
  assert.equal((await post('hana', `/api/documents/${made.body.id}/status`, { action: 'finish', downloadOnly: true })).status, 200);   // 保存先のフォルダが決まっていない書類：ここでは「ダウンロードだけ」
  const file = await call('hana', 'GET', `/api/documents/${made.body.id}/file`);
  assert.equal(file.status, 200); assert.match(file.headers.get('content-type') ?? '', /wordprocessingml/);
  const out = unzipSync(new Uint8Array(await file.arrayBuffer()));
  const body = strFromU8(out['word/document.xml']!).replace(/<[^>]+>/g, '');
  assert.ok(body.includes('くもり') && body.includes('見せ合って') && body.includes('ぱんだ組') && body.includes('山田 はな') && !body.includes('{{'));
  const outFoot = Object.entries(out).filter(([n]) => /footer/.test(n)).map(([, b]) => strFromU8(b).replace(/<[^>]+>/g, '')).join('');
  assert.ok(outFoot.includes('みほん第一保育園') && !/目印|記入しない/.test(outFoot), '見本の書式に、作業用の注意書きを残さない');
});

test('相談履歴：人・園・ことば・期間でしぼりこめて、ページごとに取れる。権限のない人は使えない', async () => {
  for (let i = 0; i < 3; i++) await ask('sora', `かみつきの相談 その${i + 1}`);
  await ask('hana', 'おひるねの相談');
  const sora = (await get('rijicho', '/api/users')).body.users.find((u: any) => u.login_id === 'sora');
  const all = (await get('rijicho', '/api/audit/conversations')).body;
  assert.ok(all.total >= 4 && all.conversations.length === all.total);
  const byUser = (await get('rijicho', `/api/audit/conversations?userId=${sora.id}`)).body;
  assert.equal(byUser.total, 3); assert.ok(byUser.conversations.every((c: any) => c.user_name === '青木 そら'));
  assert.equal((await get('rijicho', `/api/audit/conversations?nurseryId=${n2}`)).body.total, 3);
  assert.equal((await get('rijicho', `/api/audit/conversations?q=${encodeURIComponent('おひるね')}`)).body.total, 1);
  const p1 = (await get('rijicho', `/api/audit/conversations?userId=${sora.id}&limit=2`)).body, p2 = (await get('rijicho', `/api/audit/conversations?userId=${sora.id}&limit=2&offset=2`)).body;
  assert.equal(p1.conversations.length, 2); assert.equal(p2.conversations.length, 1); assert.equal(p1.total, 3);
  assert.equal(new Set([...p1.conversations, ...p2.conversations].map((c: any) => c.id)).size, 3);
  const today = todayJst(); const tomorrow = new Date(Date.parse(today + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  assert.equal((await get('rijicho', `/api/audit/conversations?userId=${sora.id}&from=${today}&to=${today}`)).body.total, 3);
  assert.equal((await get('rijicho', `/api/audit/conversations?userId=${sora.id}&from=${tomorrow}`)).body.total, 0);
  assert.equal((await get('rijicho', `/api/audit/conversations?userId=${sora.id}&to=2020-01-01`)).body.total, 0);
  assert.equal((await get('honbu', `/api/audit/conversations?userId=${sora.id}`)).status, 403);
  assert.equal((await get('betsu-hq', '/api/audit/conversations')).status, 403);
});

test('相談の一覧：何も聞かずに閉じた相談は たまらず、一覧にも出ない。ほかの人には前の人の相談が見えない', async () => {
  const before = (await get('shunin', '/api/conversations')).body.conversations.length;
  const a = (await (await call('shunin', 'POST', '/api/conversations')).json()).conversation.id;
  const b = (await (await call('shunin', 'POST', '/api/conversations')).json()).conversation.id;
  assert.equal(a, b, '空の相談は使い回す');
  assert.equal((await get('shunin', '/api/conversations')).body.conversations.length, before, '空の相談は一覧に出ない');
  assert.equal((await get('shunin', `/api/conversations/${a}`)).status, 200, '開いて書きはじめることはできる');
  const asked = await ask('shunin', 'さんぽの相談');
  assert.equal(asked.id, a, '聞いたら、その相談が使われる');
  const list = (await get('shunin', '/api/conversations')).body.conversations;
  assert.equal(list.length, before + 1); assert.equal(list[0].id, a);
  const c = (await (await call('shunin', 'POST', '/api/conversations')).json()).conversation.id;
  assert.notEqual(c, a, '聞いたあとの「新しい相談」は別のもの');
  // ほかの人の空の相談は使わない。ほかの人の相談は、一覧にも ID 指定でも出ない
  const other = (await (await call('hana', 'POST', '/api/conversations')).json()).conversation.id;
  assert.notEqual(other, c);
  assert.ok(!(await get('hana', '/api/conversations')).body.conversations.some((x: any) => x.id === a));
  assert.equal((await get('hana', `/api/conversations/${a}`)).status, 404);
  assert.ok(!(await get('shunin', '/api/home')).body.conversations.some((x: any) => x.id === c), 'ホームの「つづきから」にも空の相談は出ない');
});

test('本部のホーム：クラスの数と、相談履歴を読める人の数が分かる（はじめの準備の案内に使う）', async () => {
  const c = (await get('rijicho', '/api/home')).body.counts;
  assert.ok(c.classes >= 1); assert.ok(c.auditors >= 1);
  const other = (await get('betsu-hq', '/api/home')).body.counts;
  assert.equal(other.auditors, 0, 'ほかの法人の人は数えない');
});
