// 点検のあとの修正の確かめ。
//   node --test tests/shusei.test.ts
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openDb, type Db } from '../server/db.ts';
import { fakeAi } from '../server/ai.ts';
import { createApp } from '../server/app.ts';
import { storeFor } from '../server/storage.ts';
import { aiFoldersOfOrg, inMaterials } from '../server/storage_drive.ts';
import { clientIp } from '../server/auth.ts';
import { seedDemo, DEMO_PASSWORD } from '../tools/seed.ts';
import { startMock, type Mock } from './helpers/drive_mock.ts';

let db: Db; let app: ReturnType<typeof createApp>; let mock: Mock; let org = '';
const jars = new Map<string, string>();
const ENV_KEYS = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'MS_CLIENT_ID', 'MS_CLIENT_SECRET', 'CONNECT_KEY', 'APP_BASE_URL', 'GOOGLE_OAUTH_BASE', 'GOOGLE_TOKEN_BASE', 'GOOGLE_API_BASE', 'MS_LOGIN_BASE', 'MS_GRAPH_BASE', 'DB_HOST'];
const savedEnv: Record<string, string | undefined> = {};
async function call(who: string | null, method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
  const h: Record<string, string> = { 'x-hoiku': '1', ...extra }; if (who) h.cookie = [jars.get(who)!, extra.cookie].filter(Boolean).join('; ');
  if (body !== undefined) h['content-type'] = 'application/json';
  return app.request(path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
const json = async (who: string, method: string, path: string, body?: unknown) => { const r = await call(who, method, path, body); return { status: r.status, body: await r.json().catch(() => null) as any }; };
async function login(name: string, loginId: string) {
  const r = await call(null, 'POST', '/api/login', { orgCode: 'mihon', loginId, password: DEMO_PASSWORD });
  assert.equal(r.status, 200); jars.set(name, r.headers.get('set-cookie')!.split(';')[0]!);
}
const tryLogin = async (loginId: string, password: string, ip: string) => (await call(null, 'POST', '/api/login', { orgCode: 'mihon', loginId, password }, { 'x-forwarded-for': `203.0.113.250, ${ip}` })).status;

before(async () => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  mock = await startMock();
  Object.assign(process.env, { GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-client-secret', MS_CLIENT_ID: 'test-client', MS_CLIENT_SECRET: 'test-client-secret',
    CONNECT_KEY: randomBytes(32).toString('base64'), APP_BASE_URL: 'http://app.test',
    GOOGLE_OAUTH_BASE: mock.url, GOOGLE_TOKEN_BASE: mock.url, GOOGLE_API_BASE: mock.url, MS_LOGIN_BASE: mock.url, MS_GRAPH_BASE: mock.url });
  delete process.env.DB_HOST;
  db = await openDb({ dataDir: ':memory:' });
  await seedDemo(db, fakeAi());
  org = (await db.one(`select id from orgs where code = 'mihon'`)).id;
  app = createApp({ db, ai: fakeAi(), now: () => new Date() });
  for (const u of ['hana', 'encho', 'honbu', 'staff1']) await login(u, u);
});
after(async () => {
  await db.close(); await mock.close();
  for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
});

test('機能キー：ひな形の読み出し・お知らせの投稿・あそびばの記録も、外した機能はサーバーで断る', async () => {
  assert.equal((await json('staff1', 'GET', '/api/templates')).status, 200);
  assert.equal((await json('staff1', 'POST', '/api/play/ping', {})).status, 200);
  const n1 = await json('encho', 'POST', '/api/notices', { title: '園長からの お知らせ', body: '' }); assert.equal(n1.status, 200);
  assert.equal((await json('honbu', 'PUT', '/api/features', { roles: { staff: { remove: ['docs', 'play'] }, director: { remove: ['nursery_ops'] } } })).status, 200);
  assert.equal((await json('staff1', 'GET', '/api/templates')).status, 403);
  const tid = (await db.one('select id from templates where org_id = $1 limit 1', [org])).id;
  assert.equal((await call('staff1', 'GET', `/api/templates/${tid}/file`)).status, 403);
  assert.equal((await json('staff1', 'POST', '/api/play/ping', {})).status, 403);
  assert.equal((await json('encho', 'POST', '/api/notices', { title: 'もう出せない', body: '' })).status, 403);
  assert.equal((await json('encho', 'GET', '/api/templates')).status, 200, '園長は「書類」を持っているので読める');
  assert.equal((await json('honbu', 'PUT', '/api/features', { roles: { staff: {}, director: {} } })).status, 200);
  assert.equal((await json('staff1', 'GET', '/api/templates')).status, 200);
});

test('ホームの「あたらしく ひらきました」：見たしるしは アカウントの設定に残る（入り直しても出ない）', async () => {
  const r = await json('staff1', 'PUT', '/api/prefs', { seenUnlocks: ['play_friends', 'ない機能'] });
  assert.equal(r.status, 200); assert.deepEqual(r.body.prefs.seenUnlocks, ['play_friends']);
  await login('staff1b', 'staff1');
  assert.deepEqual((await json('staff1b', 'GET', '/api/me')).body.user.prefs.seenUnlocks, ['play_friends']);
});

test('ログインの試行制限：接続元ごとに数える。ほかの接続元からの まちがいで、共有アカウントは止まらない', async () => {
  assert.equal(clientIp('1.2.3.4, 198.51.100.7'), '198.51.100.7', 'いちばん後ろ（Google の入口が足したもの）を使う');
  assert.equal(clientIp('<script>'), ''); assert.equal(clientIp(undefined), '');
  for (let i = 0; i < 5; i++) assert.equal(await tryLogin('shunin1', 'まちがい', '198.51.100.1'), 401);
  assert.equal(await tryLogin('shunin1', DEMO_PASSWORD, '198.51.100.1'), 429, 'まちがえた接続元は 15 分 止まる');
  assert.equal(await tryLogin('shunin1', DEMO_PASSWORD, '198.51.100.2'), 200, 'ほかの接続元からは、正しいパスワードで入れる');
  // ID を変えながら たくさん試す接続元は、止まる
  for (let i = 0; i < 30; i++) assert.equal(await tryLogin(`dareka${i}`, 'まちがい', '198.51.100.3'), 401);
  assert.equal(await tryLogin('midori', DEMO_PASSWORD, '198.51.100.3'), 429);
  assert.equal(await tryLogin('midori', DEMO_PASSWORD, '198.51.100.4'), 200);
  // たくさんの接続元から 同じ ID を試したら、その ID は止まる（総当たりを止める）
  for (let i = 0; i < 20; i++) assert.equal(await tryLogin('sora', 'まちがい', `198.51.100.${100 + i}`), 401);
  assert.equal(await tryLogin('sora', DEMO_PASSWORD, '198.51.100.200'), 429);
});

test('「保存先へ移す」で、ひな形・書類の下書き・古い相談・資料の本体も DB から なくなる。残っているうちは、セットアップの「保存先」は済みにならない', async () => {
  // 古い形の相談（messages 表に本文）を 1 件
  const hana = (await db.one(`select id from users where org_id = $1 and login_id = 'hana'`, [org])).id;
  const cv = (await db.one(`insert into conversations (org_id, user_id, title) values ($1, $2, '古い相談') returning id`, [org, hana])).id;
  await db.q(`insert into messages (org_id, conversation_id, role, content) values ($1, $2, 'user', 'ZZMARK_OLD ふるい相談の本文')`, [org, cv]);
  const left = async () => (await db.one<{ t: number; d: number; m: number; mt: number; b: number }>(`select
      (select count(*)::int from templates where org_id = $1 and bytes is not null) as t,
      (select count(*)::int from documents where org_id = $1 and (memo <> '' or vals <> '{}'::jsonb)) as d,
      (select count(*)::int from messages where org_id = $1) as m,
      (select count(*)::int from materials where org_id = $1 and bytes is not null) as mt,
      (select count(*)::int from blobs where org_id = $1) as b`, [org]))!;
  const b0 = await left(); assert.ok(b0.t > 0 && b0.m > 0, JSON.stringify(b0));
  // 保存先（にせの Google ドライブ）をつなぐ
  const s = await call('honbu', 'POST', '/api/connect/google/start', { purpose: 'storage' }); assert.equal(s.status, 200);
  const nonce = (s.headers.get('set-cookie') ?? '').split(';')[0]!;
  const r1 = await fetch((await s.json() as any).url, { redirect: 'manual' }); const back = new URL(r1.headers.get('location')!);
  const cb = await call('honbu', 'GET', back.pathname + back.search, undefined, { cookie: nonce });
  const connId = cb.headers.get('location')!.split('=')[1]!;
  const ch = await json('honbu', 'POST', '/api/storage/choose', { connectionId: connId, create: true }); assert.equal(ch.status, 200, JSON.stringify(ch.body));
  assert.ok(ch.body.trialCount > 0, '残りの数に、ひな形や古い相談も入る');
  const step = async () => (await json('honbu', 'GET', '/api/setup')).body.steps.find((x: any) => x.key === 'storage');
  assert.equal((await step()).status, 'todo'); assert.ok((await step()).facts.left > 0);
  let r = await json('honbu', 'POST', '/api/storage/migrate');
  for (let i = 0; i < 5 && r.body.left > 0 && !r.body.error; i++) r = await json('honbu', 'POST', '/api/storage/migrate');
  assert.equal(r.status, 200); assert.equal(r.body.error, undefined); assert.equal(r.body.left, 0, JSON.stringify(r.body));
  assert.deepEqual(await left(), { t: 0, d: 0, m: 0, mt: 0, b: 0 });
  assert.equal((await step()).status, 'done');
  // 移したあとも、古い相談は読める（保存先から）
  const got = await json('hana', 'GET', `/api/conversations/${cv}`);
  assert.equal(got.status, 200); assert.match(JSON.stringify(got.body.messages), /ZZMARK_OLD/);
});

test('「AI が見てよいフォルダ」は「資料」の中だけ。相談履歴・業務などは えらべず、設定に入っていても読まない', async () => {
  assert.equal(inMaterials('資料'), true); assert.equal(inMaterials('資料/園'), true); assert.equal(inMaterials('資料室'), false); assert.equal(inMaterials('相談履歴'), false);
  const set = (aiFolders: unknown) => json('honbu', 'PUT', '/api/storage/ai-folders', { aiFolders });
  for (const p of ['相談履歴', '業務', '下書き', '添付', '画像', '完成書類', 'ひな形', '業務/職員台帳']) assert.equal((await set([{ path: p, scope: 'hq' }])).status, 400, p);
  assert.equal((await set([{ path: '資料', scope: 'org' }, { path: '資料/本部', scope: 'hq' }])).status, 200);
  // フォルダえらびは「資料」の下だけ
  assert.deepEqual((await json('honbu', 'GET', '/api/storage/browse')).body.folders.map((f: any) => f.path), ['資料']);
  assert.equal((await json('honbu', 'GET', '/api/storage/browse?dir=' + encodeURIComponent('相談履歴'))).status, 404);
  assert.equal((await json('honbu', 'GET', '/api/storage/browse?dir=' + encodeURIComponent('資料'))).status, 200);
  // 前に入ってしまった設定があっても、読むときに はじく
  assert.deepEqual(aiFoldersOfOrg({ storage: { aiFolders: [{ path: '相談履歴', scope: 'org' }, { path: '資料', scope: 'org' }] } }), [{ path: '資料', scope: 'org' }]);
  await db.q(`update orgs set settings = jsonb_set(settings, '{storage,aiFolders}', $2::jsonb) where id = $1`, [org, JSON.stringify([{ path: '相談履歴', scope: 'org' }, { path: '業務', scope: 'org' }, { path: '資料', scope: 'org' }])]);
  const hana = (await db.one(`select id from users where org_id = $1 and login_id = 'hana'`, [org])).id;
  const store = await storeFor(db, org);
  const path = `相談履歴/${hana}/zzmark.json`;
  const put = await store.put(path, new TextEncoder().encode('{"messages":[{"content":"ZZMARK_SECRET"}]}'), 'application/json');
  const mid = (await db.one(`insert into materials (org_id, title, kind, filename, store_path, store_ref, status) values ($1, 'zzmark', 'その他', 'zzmark.json', $2, $3, 'ready') returning id`, [org, path, put.ref])).id;
  for (const who of ['honbu', 'staff1', 'hana']) {
    const list = await json(who, 'GET', '/api/materials'); assert.equal(list.status, 200);
    assert.ok(!list.body.materials.some((m: any) => String(m.path).startsWith('相談履歴') || String(m.path).startsWith('業務')), who);
    assert.equal((await call(who, 'GET', `/api/materials/${mid}/file`)).status, 404, who);
    assert.equal((await call(who, 'GET', `/api/materials/${mid}`)).status, 404, who);
    assert.equal((await call(who, 'GET', `/api/citations/${mid}`)).status, 404, who);
  }
});
