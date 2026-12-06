// 土台の確かめ：保存先（法人の分離を含む）、機能キー、AI の利用記録。
// 手元用の DB（メモリ上）と見本の AI で動く。 npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../server/db.ts';
import { fakeAi, makeAi, AiError, type Ai } from '../server/ai.ts';
import { createApp } from '../server/app.ts';
import { seedDemo, DEMO_PASSWORD } from '../tools/seed.ts';
import { hashPassword } from '../server/auth.ts';
import { storeFor, builtinStore, registerStore, getJson, putJson, memo, memoClear, storageInfo, migrateBuiltin, cleanPath, type Store } from '../server/storage.ts';
import { featuresOf, defaultFeatures, hasFeature, FEATURES } from '../server/features.ts';
import { recordAi, meteredAi } from '../server/usage.ts';

let db: Db; let app: ReturnType<typeof createApp>; let orgA = ''; let orgB = '';
const jars = new Map<string, string>();
const enc = (s: string) => new TextEncoder().encode(s);
async function call(who: string | null, method: string, path: string, body?: unknown) {
  const h: Record<string, string> = { 'x-hoiku': '1' }; if (who) h.cookie = jars.get(who)!;
  if (body !== undefined) h['content-type'] = 'application/json';
  return app.request(path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
async function login(loginId: string, orgCode = 'mihon') {
  const r = await call(null, 'POST', '/api/login', { orgCode, loginId, password: DEMO_PASSWORD });
  assert.equal(r.status, 200); jars.set(orgCode === 'mihon' ? loginId : `${orgCode}:${loginId}`, r.headers.get('set-cookie')!.split(';')[0]!);
}

before(async () => {
  db = await openDb(process.env.TEST_DATABASE_URL ? { url: process.env.TEST_DATABASE_URL } : { dataDir: ':memory:' });
  await seedDemo(db, fakeAi());
  orgA = (await db.one(`select id from orgs where code = 'mihon'`)).id;
  orgB = (await db.one(`insert into orgs (code, name) values ('betsu2', 'べつの法人（テスト）') returning id`)).id;
  await db.q(`insert into users (org_id, login_id, name, role, pw_hash, must_change) values ($1, 'honbu', 'べつの 本部', 'hq', $2, false)`, [orgB, await hashPassword(DEMO_PASSWORD)]);
  app = createApp({ db, ai: fakeAi(), now: () => new Date() });
  for (const u of ['hana', 'encho', 'shunin', 'honbu']) await login(u);
  await login('honbu', 'betsu2');
});
after(async () => { await db.close(); });

test('保存先：置く・読む・一覧・消す。JSON の小道具', async () => {
  const s = await storeFor(db, orgA);
  assert.equal(s.kind, 'builtin');
  const put = await s.put('相談履歴/u1/a.json', enc('{"x":1}'), 'application/json');
  assert.equal(put.name, 'a.json'); assert.ok(put.ref && put.updatedAt);
  await putJson(s, '相談履歴/u1/b.json', { hello: 'こんにちは' });
  await s.put('相談履歴/u2/c.json', enc('{}'), 'application/json');
  await s.put('完成書類/日誌.xlsx', new Uint8Array([1, 2, 3]));
  assert.deepEqual(await getJson(s, '相談履歴/u1/b.json'), { hello: 'こんにちは' });
  assert.equal(await getJson(s, '相談履歴/u1/none.json'), null);
  assert.equal(await s.get('ない/もの'), null);
  assert.deepEqual([...(await s.get('完成書類/日誌.xlsx'))!], [1, 2, 3]);
  assert.deepEqual((await s.list('相談履歴/u1')).map((i) => i.name).sort(), ['a.json', 'b.json']);
  const top = await s.list('相談履歴');
  assert.deepEqual(top.map((i) => [i.name, i.isDir]), [['u1', true], ['u2', true]]);
  assert.ok((await s.list('')).some((i) => i.name === '完成書類' && i.isDir));
  // 入れ替え（同じ path）
  await s.put('相談履歴/u1/a.json', enc('{"x":2}'), 'application/json');
  assert.deepEqual(await getJson(s, '相談履歴/u1/a.json'), { x: 2 });
  assert.equal(await s.exists('相談履歴/u1/a.json'), true);
  await s.remove('相談履歴/u1/a.json');
  assert.equal(await s.exists('相談履歴/u1/a.json'), false);
});

test('保存先：法人の分離。ほかの法人のものは、読めない・一覧に出ない・さがせない・消せない', async () => {
  const a = await storeFor(db, orgA), b = await storeFor(db, orgB);
  await a.put('資料/ひみつ.txt', enc('避難訓練の集合場所はホール'), 'text/plain');
  assert.equal(await b.get('資料/ひみつ.txt'), null);
  assert.equal(await b.exists('資料/ひみつ.txt'), false);
  assert.equal((await b.list('資料')).length, 0);
  assert.equal((await b.list('')).length, 0);
  assert.equal((await b.search!('避難訓練', [])).length, 0);
  await b.remove('資料/ひみつ.txt');
  assert.equal(await a.exists('資料/ひみつ.txt'), true, 'ほかの法人からは消せない');
  // 同じ path でも、法人ごとに別のもの
  await b.put('資料/ひみつ.txt', enc('べつの中身'), 'text/plain');
  assert.equal(new TextDecoder().decode((await a.get('資料/ひみつ.txt'))!), '避難訓練の集合場所はホール');
  // さがす：決めたフォルダの中だけ
  assert.equal((await a.search!('避難訓練 ホール', ['資料'])).length, 1);
  assert.equal((await a.search!('避難訓練', ['完成書類'])).length, 0);
});

test('保存先：あぶない path は断る', async () => {
  const s = builtinStore(db, orgA);
  for (const p of ['../x', 'a/../../b', '', 'a//b', 'a/./b', 'a\u0000b']) await assert.rejects(() => s.put(p, enc('x')), (e: any) => e.code === 'BAD_PATH', p);
  assert.equal(cleanPath('/資料/a.txt/'), '資料/a.txt');
  assert.equal(cleanPath('資料\\a.txt'), '資料/a.txt');
});

test('保存先：つながった法人は登録された保存先を使う。使えないときは内蔵に落とさずエラー。「保存先へ移す」', async () => {
  assert.deepEqual(await storageInfo(db, orgB), { kind: 'builtin', trial: true, folderName: '' });
  const b0 = await storeFor(db, orgB); await b0.put('下書き/x.json', enc('{"a":1}'), 'application/json');
  await db.q(`update orgs set settings = jsonb_set(settings, '{storage}', $2::jsonb) where id = $1`, [orgB, JSON.stringify({ kind: 'onedrive', folderId: 'f1', folderName: 'ほいくAI' })]);
  await assert.rejects(() => storeFor(db, orgB), (e: any) => e.code === 'STORE_UNAVAILABLE' && e.status === 503);
  const files = new Map<string, Uint8Array>();
  const fake: Store = { kind: 'onedrive', async put(p, bytes) { files.set(p, bytes); return { ref: 'r:' + p, name: p, updatedAt: new Date().toISOString() }; }, async get(p) { return files.get(p) ?? null; }, async list() { return []; }, async remove(p) { files.delete(p); }, async exists(p) { return files.has(p); } };
  registerStore('onedrive', async (_db, orgId, conf) => { assert.equal(orgId, orgB); assert.equal(conf.folderId, 'f1'); return fake; });
  const s = await storeFor(db, orgB);
  assert.equal(s.kind, 'onedrive');
  assert.deepEqual(await storageInfo(db, orgB), { kind: 'onedrive', trial: false, folderName: 'ほいくAI' });
  assert.equal((await storeFor(db, orgA)).kind, 'builtin', 'ほかの法人は そのまま');
  const before = (await db.one(`select count(*)::int as n from blobs where org_id = $1`, [orgA])).n;
  const r = await migrateBuiltin(db, orgB, s);
  assert.ok(r.moved >= 1); assert.equal(r.left, 0);
  assert.ok(files.has('下書き/x.json'));
  assert.equal((await db.one(`select count(*)::int as n from blobs where org_id = $1`, [orgB])).n, 0, '移したら DB から消える');
  assert.equal((await db.one(`select count(*)::int as n from blobs where org_id = $1`, [orgA])).n, before, 'ほかの法人のものは動かない');
  registerStore('onedrive', async () => { throw new Error('token expired'); });
  await assert.rejects(() => storeFor(db, orgB), (e: any) => e.code === 'STORE_UNAVAILABLE');
  await db.q(`update orgs set settings = settings - 'storage' where id = $1`, [orgB]);
});

test('短い覚え書き（memo）：同じ key は 1 回だけ計算。時間が過ぎたら計算し直す。最長 10 分。失敗は覚えない', async () => {
  memoClear(); let n = 0; const fn = async () => ++n;
  assert.equal(await memo(`${orgA}:k`, 1000, fn, 0), 1);
  assert.equal(await memo(`${orgA}:k`, 1000, fn, 500), 1);
  assert.equal(await memo(`${orgB}:k`, 1000, fn, 500), 2, 'key に法人が入っていれば混ざらない');
  assert.equal(await memo(`${orgA}:k`, 1000, fn, 1001), 3);
  assert.equal(await memo(`${orgA}:long`, 60 * 60_000, fn, 0), 4);
  assert.equal(await memo(`${orgA}:long`, 60 * 60_000, fn, 10 * 60_000 + 1), 5, '10 分をこえて覚えない');
  await assert.rejects(() => memo(`${orgA}:bad`, 1000, async () => { throw new Error('x'); }, 0));
  assert.equal(await memo(`${orgA}:bad`, 1000, async () => 'ok', 1), 'ok');
  memoClear(`${orgA}:`);
  assert.equal(await memo(`${orgA}:k`, 1000, fn, 1002), 6);
});

test('機能キー：役割ごとの既定。上の役割は下の機能を含む。本部は全部', () => {
  const staff = defaultFeatures('staff'), chief = defaultFeatures('chief'), director = defaultFeatures('director'), hq = defaultFeatures('hq');
  for (const k of ['consult', 'docs', 'play', 'shift_view']) assert.ok(staff.includes(k), k);
  for (const k of ['ai_search', 'docs_leader', 'shift_edit', 'payroll', 'nursery_ops', 'labor', 'org_status', 'usage']) assert.ok(!staff.includes(k), k);
  for (const k of [...staff, 'ai_search', 'docs_leader', 'shift_edit', 'payroll', 'nursery_ops']) { assert.ok(chief.includes(k), k); assert.ok(director.includes(k), k); }
  for (const k of ['labor', 'org_status', 'docs_hq']) assert.ok(!director.includes(k), k);
  assert.equal(hq.length, FEATURES.length);
  // 上書き：役割ごと → アカウントごと。配れないもの（fixed）は足せない。本部は減らせない
  const org = { features: { staff: { add: ['shift_edit', 'audit'], remove: ['play'] } } };
  const f = featuresOf({ role: 'staff', orgSettings: org });
  assert.ok(f.includes('shift_edit')); assert.ok(!f.includes('play')); assert.ok(!f.includes('audit'));
  const g = featuresOf({ role: 'staff', orgSettings: org, featureOverride: { add: ['play', 'labor'], remove: ['consult'] } });
  assert.ok(g.includes('play') && g.includes('labor') && !g.includes('consult'));
  assert.ok(!featuresOf({ role: 'chief', orgSettings: org }).includes('audit'));
  assert.equal(featuresOf({ role: 'hq', orgSettings: { features: { hq: { remove: ['consult'] } } }, featureOverride: { remove: ['people'] } }).length, FEATURES.length);
  assert.equal(hasFeature({ role: 'staff' } as any, 'payroll'), false);
  assert.equal(hasFeature({ role: 'director' } as any, 'payroll'), true);
});

test('機能キー：/api/me に features が入る。本部だけが増減でき、止めた機能は API でも使えない。ほかの法人には効かない', async () => {
  const me = async (who: string) => (await (await call(who, 'GET', '/api/me')).json());
  const hana = await me('hana');
  assert.ok(hana.features.includes('consult') && !hana.features.includes('payroll'));
  assert.equal(hana.storage.trial, true); assert.equal(hana.aiSample, true);
  assert.equal(hana.user.isShared, false); assert.equal(hana.user.tier, 'standard');
  assert.ok((await me('encho')).features.includes('payroll'));
  assert.equal((await call('hana', 'GET', '/api/features')).status, 403);
  assert.equal((await call('encho', 'PUT', '/api/features', { roles: { staff: { remove: ['consult'] } } })).status, 403);
  const list = await (await call('honbu', 'GET', '/api/features')).json();
  assert.ok(list.features.length === FEATURES.length && list.roles.staff.includes('consult'));
  assert.ok(list.users.every((u: any) => u.role !== 'hq'));
  // 役割ごと：職員の相談を止め、シフトの編集を足す
  const r = await call('honbu', 'PUT', '/api/features', { roles: { staff: { remove: ['consult'], add: ['shift_edit', 'features', 'no_such'] } } });
  assert.equal(r.status, 200); const after1 = await r.json();
  assert.ok(!after1.roles.staff.includes('consult') && after1.roles.staff.includes('shift_edit') && !after1.roles.staff.includes('features'));
  assert.deepEqual(after1.overrides.roles.staff.add, ['shift_edit']);
  assert.ok(!(await me('hana')).features.includes('consult'));
  assert.equal((await call('hana', 'POST', '/api/conversations')).status, 403, '止めた機能は API でも断る');
  assert.equal((await call('hana', 'GET', '/api/documents')).status, 200);
  assert.equal((await call('encho', 'POST', '/api/conversations')).status, 200, '園長には効かない');
  assert.ok((await me('betsu2:honbu')).features.includes('consult'));
  // アカウントごと：はな さんだけ相談を戻す
  const hanaId = hana.user.id;
  assert.equal((await call('honbu', 'PUT', '/api/features', { user: { id: hanaId, add: ['consult'] } })).status, 200);
  assert.equal((await call('hana', 'POST', '/api/conversations')).status, 200);
  // ほかの法人の人は「ない」と同じ。本部の人・本部の役割は減らせない
  assert.equal((await call('betsu2:honbu', 'PUT', '/api/features', { user: { id: hanaId, remove: ['docs'] } })).status, 404);
  assert.equal((await call('honbu', 'PUT', '/api/features', { roles: { hq: { remove: ['people'] } } })).status, 400);
  // 元にもどす
  assert.equal((await call('honbu', 'PUT', '/api/features', { roles: { staff: {} }, user: { id: hanaId } })).status, 200);
  assert.ok((await me('hana')).features.includes('consult'));
  assert.deepEqual((await db.one(`select settings->'features' as f from orgs where id = $1`, [orgA])).f, {});
});

test('利用記録：recordAi は 数だけを残す。相談と下書きは meteredAi を通って、機能・モデル・園つきで記録される', async () => {
  await db.q('delete from ai_usage');
  await recordAi(db, { orgId: orgA, userId: null, feature: 'image', provider: 'gemini', model: 'some-model', tier: 'premium', images: 2, ms: 1234, ok: false, error: 'AI_BUSY' });
  const row = await db.one(`select * from ai_usage where feature = 'image'`);
  assert.equal(row.org_id, orgA); assert.equal(row.kind, 'image'); assert.equal(row.provider, 'gemini'); assert.equal(row.tier, 'premium');
  assert.equal(row.images, 2); assert.equal(row.ms, 1234); assert.equal(row.ok, false); assert.equal(row.error, 'AI_BUSY');
  await recordAi(db, { orgId: 'not-a-uuid', feature: 'x' });   // 記録に失敗しても投げない
  // 相談（画面の API から）
  const cv = await (await call('hana', 'POST', '/api/conversations')).json();
  const secret = 'ひみつの相談：あしたは雨。室内でできる あそびを教えて';
  const sse = await (await call('hana', 'POST', `/api/conversations/${cv.conversation.id}/messages`, { text: secret })).text();
  assert.match(sse, /event: done/);
  const u = await db.one(`select u.*, us.nursery_id as user_nursery from ai_usage u join users us on us.id = u.user_id where u.feature = 'consult' and u.ok`);
  assert.equal(u.org_id, orgA); assert.equal(u.nursery_id, u.user_nursery); assert.equal(u.provider, 'sample'); assert.equal(u.tier, 'standard');
  assert.ok(u.tokens_in > 0 && u.tokens_out > 0);
  const all = JSON.stringify(await db.q('select * from ai_usage'));
  assert.ok(!all.includes('ひみつ') && !all.includes('あそび'), '本文は記録しない');
});

test('利用記録：上位モデルは tier が premium の人だけ。失敗も記録する', async () => {
  await db.q('delete from ai_usage');
  const seen: (string | undefined)[] = [];
  const ai: Ai = { name: 't', real: true, sample: false,
    async chatStream(_m, _d, _s, opts) { seen.push(opts?.tier); return { text: 'ok', usage: { in: 3, out: 4 }, provider: 'openai', model: opts?.tier === 'premium' ? 'big' : 'small' }; },
    async json() { const e = new AiError('AI_BUSY', 'こみあっています'); e.provider = 'gemini'; e.model = 'small'; throw e; },
    async embed() { return null; } };
  const std = { orgId: orgA, id: null, nurseryId: null, tier: 'standard' }, pre = { ...std, tier: 'premium' };
  await meteredAi({ db, ai }, std, 'consult').chatStream([], () => {}, undefined, { tier: 'premium' });   // 呼ぶ側が勝手に上位を指定しても、効かない
  await meteredAi({ db, ai }, pre, 'consult').chatStream([], () => {});
  assert.deepEqual(seen, ['standard', 'premium']);
  await assert.rejects(() => meteredAi({ db, ai }, std, 'docs_draft').json([]), (e: any) => e.code === 'AI_BUSY');
  const rows = await db.q('select feature, model, tier, ok, error, provider, tokens_in from ai_usage order by id');
  assert.deepEqual(rows.map((r) => [r.feature, r.model, r.tier, r.ok, r.error]), [['consult', 'small', 'standard', true, ''], ['consult', 'big', 'premium', true, ''], ['docs_draft', 'small', 'standard', false, 'AI_BUSY']]);
  assert.equal(rows[2].provider, 'gemini');
});

test('AI：鍵がないとき、見本の返事は 見本用の設定のときだけ。本番（DB あり）ではエラー', async () => {
  assert.equal(makeAi({}).sample, true, '手元の内蔵 DB では既定で見本');
  assert.equal(makeAi({ AI_SAMPLE: '0' }).sample, false);
  const prod = makeAi({ DATABASE_URL: 'postgres://example.invalid/db' });
  assert.equal(prod.sample, false); assert.equal(prod.real, false);
  await assert.rejects(() => prod.chatStream([], () => {}), (e: any) => e.code === 'AI_KEY_MISSING');
  assert.equal(makeAi({ DATABASE_URL: 'postgres://example.invalid/db', AI_SAMPLE: '1' }).sample, true);
  const real = makeAi({ GEMINI_API_KEY: 'k' });
  assert.equal(real.real, true);
  await assert.rejects(() => real.json([]), (e: any) => e.code === 'AI_MODEL', 'モデル名がなければ、呼ぶ前にエラー');
});
