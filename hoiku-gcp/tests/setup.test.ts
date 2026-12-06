// はじめの設定（F10）の確かめ：本部だけが使える、済み／あとで／まだ を覚える、途中からでも続けられる、動作確認、法人の分離。
// 手元用の DB（メモリ上）と見本の AI で動く。 npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../server/db.ts';
import { fakeAi, missingAi } from '../server/ai.ts';
import { createApp } from '../server/app.ts';
import { seedDemo, DEMO_PASSWORD } from '../tools/seed.ts';
import { hashPassword } from '../server/auth.ts';

let db: Db; let app: ReturnType<typeof createApp>; let orgB = '';
const jars = new Map<string, string>();
async function call(who: string | null, method: string, path: string, body?: unknown, csrf = true, on = app) {
  const h: Record<string, string> = csrf ? { 'x-hoiku': '1' } : {}; if (who) h.cookie = jars.get(who)!;
  if (body !== undefined) h['content-type'] = 'application/json';
  return on.request(path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
const json = async (who: string | null, method: string, path: string, body?: unknown, on = app) => { const r = await call(who, method, path, body, true, on); return { status: r.status, body: await r.json() as any }; };
async function login(loginId: string, orgCode = 'mihon') {
  const r = await call(null, 'POST', '/api/login', { orgCode, loginId, password: DEMO_PASSWORD });
  assert.equal(r.status, 200); jars.set(orgCode === 'mihon' ? loginId : `${orgCode}:${loginId}`, r.headers.get('set-cookie')!.split(';')[0]!);
}
const step = (d: any, key: string) => d.steps.find((s: any) => s.key === key);

before(async () => {
  db = await openDb(process.env.TEST_DATABASE_URL ? { url: process.env.TEST_DATABASE_URL } : { dataDir: ':memory:' });
  await seedDemo(db, fakeAi());
  // 作ったばかりの法人（園も共有アカウントも まだない。代表管理者が 1 人だけ）
  orgB = (await db.one(`insert into orgs (code, name) values ('betsu9', 'べつの法人（テスト）') returning id`)).id;
  await db.q(`insert into users (org_id, login_id, name, role, pw_hash, must_change, is_owner) values ($1, 'daihyo', 'べつの 代表', 'hq', $2, false, true)`, [orgB, await hashPassword(DEMO_PASSWORD)]);
  app = createApp({ db, ai: fakeAi(), now: () => new Date() });
  for (const u of ['rijicho', 'honbu', 'encho', 'shunin1', 'staff1']) await login(u);
  await login('daihyo', 'betsu9');
});
after(async () => { await db.close(); });

test('はじめの設定は、本部だけ。園長・共有アカウントは 403。書き込みは CSRF ヘッダーが要る', async () => {
  for (const who of ['encho', 'shunin1', 'staff1']) {
    assert.equal((await call(who, 'GET', '/api/setup')).status, 403);
    assert.equal((await call(who, 'PUT', '/api/setup', { step: 'design', status: 'done' })).status, 403);
    assert.equal((await call(who, 'POST', '/api/setup/check/storage')).status, 403);
    assert.equal((await call(who, 'POST', '/api/setup/check/ai')).status, 403);
  }
  assert.equal((await call('honbu', 'GET', '/api/setup')).status, 200);
  assert.equal((await call('honbu', 'PUT', '/api/setup', { step: 'design', status: 'done' }, false)).status, 403);
  assert.equal((await call(null, 'GET', '/api/setup')).status, 401);
});

test('新しい法人：代表管理者には 自動で案内する（1 回だけ）。開いたあとは「つづき」になる', async () => {
  const me1 = (await json('betsu9:daihyo', 'GET', '/api/me')).body;
  assert.deepEqual(me1.setup, { auto: true, open: true });
  const d = (await json('betsu9:daihyo', 'GET', '/api/setup')).body;
  assert.equal(d.total, 7); assert.equal(d.done, 0); assert.equal(d.finished, false);
  assert.deepEqual(d.steps.map((s: any) => s.key), ['storage', 'people', 'features', 'docs', 'aifolders', 'design', 'check']);
  assert.ok(d.steps.every((s: any) => s.status === 'todo'));
  assert.equal(step(d, 'storage').facts.trial, true);
  assert.deepEqual(step(d, 'people').facts.nurseries, []);
  const me2 = (await json('betsu9:daihyo', 'GET', '/api/me')).body;
  assert.deepEqual(me2.setup, { auto: false, open: true });
});

test('見本の法人：一度見たことにしてあるので 自動では飛ばない。園と共有アカウントは「できている」と分かる', async () => {
  const me = (await json('rijicho', 'GET', '/api/me')).body;
  assert.deepEqual(me.setup, { auto: false, open: true });
  assert.deepEqual((await json('encho', 'GET', '/api/me')).body.setup, { auto: false, open: false });
  const d = (await json('rijicho', 'GET', '/api/setup')).body;
  const p = step(d, 'people'); assert.equal(p.status, 'done'); assert.equal(p.auto, true);
  assert.equal(p.facts.nurseries.length, 2); assert.ok(p.facts.nurseries.every((n: any) => n.chief && n.staff && n.director));
  assert.equal(step(d, 'storage').status, 'todo');
  assert.ok(step(d, 'docs').facts.buttons > 0, '標準ひな形のボタンが入っている');
  // 役割ごとの入口：共有アカウントの数と、使える機能の名前
  const staff = d.roles.find((r: any) => r.role === 'staff'); assert.equal(staff.accounts, 2); assert.ok(staff.features.includes('AIに相談')); assert.ok(!staff.features.includes('給与計算の支え'));
  const chief = d.roles.find((r: any) => r.role === 'chief'); assert.equal(chief.accounts, 2); assert.ok(chief.features.includes('シフトをつくる・直す'));
  assert.equal(d.loginPath, '/o/mihon');
});

test('済み／あとで／まだ を覚える。途中でやめても 続きから。自分で「まだ」に戻せる', async () => {
  let r = await json('rijicho', 'PUT', '/api/setup', { step: 'storage', status: 'later' });
  assert.equal(r.status, 200); assert.equal(step(r.body, 'storage').status, 'later');
  r = await json('rijicho', 'PUT', '/api/setup', { step: 'features', status: 'done' });
  assert.equal(step(r.body, 'features').status, 'done');
  // べつの本部の人が開いても、同じ続きが見える
  const d = (await json('honbu', 'GET', '/api/setup')).body;
  assert.equal(step(d, 'storage').status, 'later'); assert.equal(step(d, 'features').status, 'done'); assert.equal(d.done, 2);
  // できていると分かる段も、自分で「まだ」に戻せる
  r = await json('honbu', 'PUT', '/api/setup', { step: 'people', status: 'todo' });
  assert.equal(step(r.body, 'people').status, 'todo'); assert.equal(step(r.body, 'people').auto, false);
  await json('honbu', 'PUT', '/api/setup', { step: 'people', status: 'done' });
  // おかしな入力は 400
  assert.equal((await call('rijicho', 'PUT', '/api/setup', { step: 'nothing', status: 'done' })).status, 400);
  assert.equal((await call('rijicho', 'PUT', '/api/setup', { step: 'design', status: 'maybe' })).status, 400);
  // 法人の設定を保存しても、覚え書きは消えない
  assert.equal((await call('rijicho', 'PUT', '/api/settings', { idleMinutes: 20 })).status, 200);
  assert.equal(step((await json('rijicho', 'GET', '/api/setup')).body, 'features').status, 'done');
});

test('動作確認：保存先へ試し書き（試用モードの置き場。あとに何も残さない）と、AI へ試しの質問（見本の返事と分かる）', async () => {
  const orgA = (await db.one(`select id from orgs where code = 'mihon'`)).id;
  const before = (await db.one('select count(*)::int as n from blobs where org_id = $1', [orgA])).n;
  const s = await json('rijicho', 'POST', '/api/setup/check/storage');
  assert.equal(s.status, 200); assert.equal(s.body.check.ok, true); assert.equal(s.body.check.trial, true);
  assert.equal((await db.one('select count(*)::int as n from blobs where org_id = $1', [orgA])).n, before, '試し書きのファイルは消してある');
  const usage0 = (await db.one(`select count(*)::int as n from ai_usage where org_id = $1 and feature = 'setup'`, [orgA])).n;
  const a = await json('rijicho', 'POST', '/api/setup/check/ai');
  assert.equal(a.status, 200); assert.equal(a.body.check.ok, true); assert.equal(a.body.check.sample, true); assert.ok(a.body.reply.length > 0);
  assert.equal((await db.one(`select count(*)::int as n from ai_usage where org_id = $1 and feature = 'setup'`, [orgA])).n, usage0 + 1, '利用の記録に数だけ残る');
  const chk = step(a.body.setup, 'check'); assert.equal(chk.status, 'done'); assert.equal(chk.facts.storage.ok, true); assert.equal(chk.facts.ai.ok, true);
  // 覚え書きに、答えの本文は入れない
  const saved = JSON.stringify((await db.one('select settings from orgs where id = $1', [orgA])).settings.setup);
  assert.ok(!saved.includes(a.body.reply));
});

test('AI の鍵がない本番では、動作確認が「うまくいかない」と分かる（見本の返事で ごまかさない）', async () => {
  const strict = createApp({ db, ai: missingAi(), now: () => new Date() });
  const a = await json('rijicho', 'POST', '/api/setup/check/ai', undefined, strict);
  assert.equal(a.status, 200); assert.equal(a.body.check.ok, false); assert.equal(a.body.check.code, 'AI_KEY_MISSING'); assert.ok(a.body.message.length > 0);
  assert.notEqual(step(a.body.setup, 'check').status, 'done');
  await json('rijicho', 'POST', '/api/setup/check/ai');   // もとに戻す
});

test('全部 済みにすると「終わり」。1 つ戻すと、また「途中」。ホームに出さない設定もできる', async () => {
  for (const k of ['storage', 'people', 'features', 'docs', 'aifolders', 'design', 'check']) await json('rijicho', 'PUT', '/api/setup', { step: k, status: 'done' });
  let d = (await json('rijicho', 'GET', '/api/setup')).body;
  assert.equal(d.done, 7); assert.equal(d.finished, true);
  assert.deepEqual((await json('rijicho', 'GET', '/api/me')).body.setup, { auto: false, open: false });
  d = (await json('rijicho', 'PUT', '/api/setup', { step: 'storage', status: 'later' })).body;
  assert.equal(d.finished, false);
  assert.equal((await json('honbu', 'GET', '/api/me')).body.setup.open, true);
  d = (await json('rijicho', 'PUT', '/api/setup', { dismissed: true })).body;
  assert.equal(d.dismissed, true);
  assert.equal((await json('honbu', 'GET', '/api/me')).body.setup.open, false);
});

test('法人の分離：ほかの法人の覚え書きは 変わらない・見えない', async () => {
  const d = (await json('betsu9:daihyo', 'GET', '/api/setup')).body;
  assert.equal(d.done, 0); assert.equal(d.dismissed, false); assert.equal(d.loginPath, '/o/betsu9');
  assert.equal(step(d, 'check').facts.storage, null);
  assert.equal(d.roles.find((r: any) => r.role === 'staff').accounts, 0);
  const b = (await db.one('select settings from orgs where id = $1', [orgB])).settings.setup;
  assert.ok(b.seenAt); assert.equal(b.marks, undefined);
});
