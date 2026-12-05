// こわれてはいけない所の確かめ：法人の分離、相談の秘密と閲覧権限、資料の見える範囲、書式への記入。
// 手元用の DB（メモリ上）と見本の AI で動く。 npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from 'fflate';
import { openDb, type Db } from '../server/db.ts';
import { fakeAi } from '../server/ai.ts';
import { createApp } from '../server/app.ts';
import { hashPassword } from '../server/auth.ts';
import { groundingFlags } from '../server/forms.ts';
import { seedDemo, DEMO_PASSWORD } from '../tools/seed.ts';

let db: Db; let app: ReturnType<typeof createApp>;
const jars = new Map<string, string>();
async function call(who: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = { 'x-hoiku': '1' }) {
  const h: Record<string, string> = { ...headers }; if (who) h.cookie = jars.get(who)!;
  if (body !== undefined) h['content-type'] = 'application/json';
  return app.request(path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
const get = async (who: string, path: string) => { const r = await call(who, 'GET', path); return { status: r.status, body: r.status === 200 ? await r.json() : null }; };
async function login(loginId: string, orgCode = 'mihon', password = DEMO_PASSWORD) {
  const r = await call(null, 'POST', '/api/login', { orgCode, loginId, password });
  if (r.status === 200) jars.set(loginId, r.headers.get('set-cookie')!.split(';')[0]!);
  return r.status;
}
/** 相談を 1 つ送って、最後の答え（done）を返す */
async function ask(who: string, text: string) {
  const cv = await (await call(who, 'POST', '/api/conversations')).json();
  const r = await call(who, 'POST', `/api/conversations/${cv.conversation.id}/messages`, { text });
  const sse = await r.text(); const done = /event: done\ndata: (.+)/.exec(sse);
  assert.ok(done, 'answer finished');
  return { id: cv.conversation.id as string, message: JSON.parse(done[1]!).message };
}

before(async () => {
  // TEST_DATABASE_URL を入れると、本物の PostgreSQL（空の DB）で同じ確かめをする
  db = await openDb(process.env.TEST_DATABASE_URL ? { url: process.env.TEST_DATABASE_URL } : { dataDir: ':memory:' });
  await seedDemo(db, fakeAi());
  // もう 1 つの法人（分離の確かめ用）
  const o = await db.one(`insert into orgs (code, name) values ('betsu', 'べつの法人（テスト）') returning id`);
  const n = await db.one(`insert into nurseries (org_id, name) values ($1, 'べつの園') returning id`, [o.id]);
  await db.q(`insert into users (org_id, login_id, name, role, nursery_id, pw_hash, must_change) values ($1, 'hana', 'べつの はな', 'director', $2, $3, false)`, [o.id, n.id, await hashPassword(DEMO_PASSWORD)]);
  app = createApp({ db, ai: fakeAi(), now: () => new Date() });
  for (const u of ['hana', 'midori', 'encho', 'honbu', 'rijicho', 'sora']) assert.equal(await login(u), 200);
});
after(async () => { await db.close(); });

test('ログイン：まちがったパスワードは入れない。目印のない書きこみは断る', async () => {
  assert.equal(await login('taiyo', 'mihon', 'wrong-password'), 401);
  assert.equal((await call('hana', 'POST', '/api/conversations', undefined, {})).status, 403);
  assert.equal((await call(null, 'GET', '/api/me')).status, 401);
});

test('法人の分離：ほかの法人の資料・書類・職員は見えない', async () => {
  const r = await call(null, 'POST', '/api/login', { orgCode: 'betsu', loginId: 'hana', password: DEMO_PASSWORD });
  assert.equal(r.status, 200); jars.set('betsu', r.headers.get('set-cookie')!.split(';')[0]!);
  assert.equal((await get('betsu', '/api/materials')).body.materials.length, 0);
  assert.equal((await get('betsu', '/api/templates')).body.templates.length, 0);
  assert.equal((await get('betsu', '/api/users')).body.users.length, 1);
  const mine = (await get('encho', '/api/materials')).body.materials[0];
  assert.equal((await get('betsu', `/api/materials/${mine.id}`)).status, 404);
  assert.equal((await get('betsu', `/api/materials/${mine.id}/file`)).status, 404);
  const a = await ask('betsu', '今年度の避難訓練はいつ？');
  assert.equal(a.message.citations.length, 0, 'ほかの法人の資料を出典にしない');
});

test('資料の見える範囲：保育士は園長・主任向けの資料も、ほかの園の資料も見えない', async () => {
  const titles = async (who: string) => (await get(who, '/api/materials')).body.materials.map((m: any) => m.title as string);
  const hana = await titles('hana'), encho = await titles('encho'), sora = await titles('sora');
  assert.ok(encho.some((t) => t.includes('保護者対応')));
  assert.ok(!hana.some((t) => t.includes('保護者対応')));
  assert.ok(hana.some((t) => t.includes('みほん第一')) && !hana.some((t) => t.includes('みほん第二')));
  assert.ok(sora.some((t) => t.includes('みほん第二')) && !sora.some((t) => t.includes('みほん第一')));
  const a = await ask('hana', '保護者から苦情があったときの対応は？');
  assert.ok(!a.message.citations.some((c: any) => c.title.includes('保護者対応')), '見えない資料は AI も読まない');
});

test('相談：資料を読んで出典を付け、書いていない担当者は「確認できなかった」と答える', async () => {
  const a = await ask('hana', '今年度の避難訓練はいつ？担当は誰？');
  assert.ok(a.message.citations.length >= 1);
  assert.match(a.message.content, /6月10日/);
  assert.match(a.message.content, /確認できませんでした/);
  assert.ok(a.message.citations.every((c: any) => a.message.content.includes(`[${c.n}]`)));
});

test('相談の秘密：ほかの職員・園長・権限のない本部には読めない。権限のある人が開くと記録が残る', async () => {
  const a = await ask('hana', 'かみつきがあったとき、保護者にどう伝える？');
  assert.equal((await get('hana', `/api/conversations/${a.id}`)).status, 200);
  assert.equal((await get('midori', `/api/conversations/${a.id}`)).status, 404);
  assert.equal((await get('encho', `/api/conversations/${a.id}`)).status, 404);
  for (const who of ['hana', 'encho', 'honbu']) {
    assert.equal((await get(who, '/api/audit/conversations')).status, 403, `${who} は一覧を見られない`);
    assert.equal((await get(who, `/api/audit/conversations/${a.id}`)).status, 403);
  }
  const list = await get('rijicho', '/api/audit/conversations');
  assert.ok(list.body.conversations.some((c: any) => c.id === a.id));
  assert.equal((await get('rijicho', `/api/audit/conversations/${a.id}`)).body.messages.length, 2);
  const log = (await get('rijicho', '/api/audit/log')).body.log;
  assert.ok(log.some((l: any) => l.action === 'audit_open' && l.target === a.id));
  // 権限の付与は、代表管理者がパスワードを入れたときだけ
  const honbu = (await get('rijicho', '/api/users')).body.users.find((u: any) => u.login_id === 'honbu');
  assert.equal((await call('honbu', 'POST', '/api/grants', { userId: honbu.id, canAudit: true, password: DEMO_PASSWORD })).status, 403);
  assert.equal((await call('rijicho', 'POST', '/api/grants', { userId: honbu.id, canAudit: true, password: 'wrong' })).status, 400);
  assert.equal((await call('rijicho', 'POST', '/api/grants', { userId: honbu.id, canAudit: true, password: DEMO_PASSWORD })).status, 200);
  assert.equal((await get('honbu', '/api/audit/conversations')).status, 200);
  assert.equal((await call('rijicho', 'POST', '/api/grants', { userId: honbu.id, canAudit: false, password: DEMO_PASSWORD })).status, 200);
  assert.equal((await get('honbu', '/api/audit/conversations')).status, 403);
});

test('書類：メモから欄を整え、園の書式にそのまま記入したファイルが出る', async () => {
  const tpl = (await get('hana', '/api/templates')).body.templates.find((t: any) => t.kind === 'xlsx');   // 見本の書式は Excel と Word の 2 つ
  const me = (await get('hana', '/api/me')).body; const cls = me.classes.find((c: any) => c.mine);
  // D05・D06：確認依頼と裏付けチェックは、書類ごとのオプション（既定は切）。ここでは、両方を入にした書類ボタンを本部が作って使う。
  const btn = await (await call('honbu', 'POST', '/api/doc-buttons', { name: '保育日誌（確認つき）', templateId: tpl.id, needReview: true, needGrounding: true, saveDir: '保育日誌' })).json();
  const made = await (await call('hana', 'POST', '/api/documents', { buttonId: btn.id, date: me.today, classId: cls.id })).json();
  const memo = '天気は晴れ。出席16人、欠席2人。\n午前は園庭でどんぐり拾い。ひろくんが「ぼうしみたい」と言っていた。\n給食はみんなよく食べた。';
  const dr = await (await call('hana', 'POST', `/api/documents/${made.id}/draft`, { memo })).json();
  assert.ok(Object.values(dr.vals).some((v) => String(v).includes('どんぐり')));
  assert.ok(Object.values(dr.vals).includes('晴れ') && Object.values(dr.vals).includes('16'));
  // AI が入力にない数字を書いたら、印が付いて、片づけるまで仕上げられない
  const key = Object.keys(dr.vals).find((k) => String(dr.vals[k]).includes('どんぐり'))!;
  const vals = { ...dr.vals, [key]: dr.vals[key] + '5人が転んだ。' };
  const flags = groundingFlags(memo, vals).map((f) => ({ ...f, resolved: false }));
  assert.ok(flags.some((f) => f.phrase.includes('5')));
  let saved = await (await call('hana', 'PUT', `/api/documents/${made.id}`, { memo, vals, flags, version: 1 })).json();
  assert.equal((await call('hana', 'POST', `/api/documents/${made.id}/status`, { action: 'finish' })).status, 400);
  assert.equal((await get('hana', `/api/documents/${made.id}/file`)).status, 400);
  saved = await (await call('hana', 'PUT', `/api/documents/${made.id}`, { memo, vals: dr.vals, flags: [], version: saved.version })).json();
  assert.equal((await call('hana', 'POST', `/api/documents/${made.id}/status`, { action: 'request' })).status, 200);
  const file = await call('hana', 'GET', `/api/documents/${made.id}/file`);
  assert.equal(file.status, 200);
  const zip = unzipSync(new Uint8Array(await file.arrayBuffer()));
  const xml = Object.entries(zip).filter(([n]) => /sharedStrings|sheet\d+\.xml$/.test(n)).map(([, b]) => strFromU8(b)).join('');
  assert.ok(xml.includes('どんぐり拾い') && xml.includes('みほん第一保育園') && xml.includes('山田 はな'));
  assert.ok(Object.keys(zip).includes('xl/styles.xml'), '元の書式の部品が残っている');
  // ほかの保育士には見えない。園長は見えて、確認できる。ほかの園の人には見えない。
  assert.equal((await get('midori', `/api/documents/${made.id}`)).status, 404);
  assert.equal((await get('sora', `/api/documents/${made.id}`)).status, 404);
  assert.equal((await get('encho', `/api/documents/${made.id}`)).body.document.canReview, true);
  assert.equal((await call('midori', 'POST', `/api/documents/${made.id}/status`, { action: 'confirm' })).status, 404);
  assert.equal((await call('encho', 'POST', `/api/documents/${made.id}/status`, { action: 'confirm', comment: 'OK' })).status, 200);
  // 古い版で保存すると、上書きせずに別保存になる
  const stale = await (await call('hana', 'PUT', `/api/documents/${made.id}`, { memo, vals: dr.vals, flags: [], version: 1 })).json();
  assert.equal(stale.copied, true);
});

test('入力にないことの見張り：数字・発言・名前', () => {
  const f = groundingFlags('出席16人。ひろくんが「ぼうしみたい」と言った。', { a: '出席16人。ひろくんが「ぼうしみたい」と言った。', b: '18人で散歩。まいちゃんが「たのしい」と言った。' });
  assert.ok(!f.some((x) => x.key === 'a'));
  assert.deepEqual(f.filter((x) => x.key === 'b').map((x) => x.reason).sort(), ['入力メモにない発言です', '入力メモにない名前です', '入力メモにない数字です'].sort());
});

test('役割：保育士は職員の一覧や登録を使えない。園長は自分の園だけ', async () => {
  assert.equal((await get('hana', '/api/users')).status, 403);
  assert.equal((await call('hana', 'POST', '/api/users', { name: 'x', loginId: 'xxx1', role: 'staff' })).status, 403);
  const us = (await get('encho', '/api/users')).body.users;
  assert.ok(us.length > 0 && us.every((u: any) => u.nursery === 'みほん第一保育園'));
  assert.equal((await call('encho', 'POST', '/api/users', { name: 'x', loginId: 'xxx2', role: 'hq' })).status, 403);
  assert.equal((await get('encho', '/api/usage')).status, 403);
});
