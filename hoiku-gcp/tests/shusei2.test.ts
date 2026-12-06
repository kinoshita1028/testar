// Google Cloud 版の点検のあとの修正の確かめ。
//   node --test tests/shusei2.test.ts
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openDb, dbTarget, SOCKET_PATH_MAX, type Db } from '../server/db.ts';
import { fakeAi } from '../server/ai.ts';
import { createApp } from '../server/app.ts';
import { acquireLock, releaseLock } from '../server/consult.ts';
import { syncDue } from '../server/connect.ts';
import { registerStore } from '../server/storage.ts';
import { taskAllowed } from '../server/tasks.ts';
import { seedDemo, DEMO_PASSWORD } from '../tools/seed.ts';

let db: Db; let app: ReturnType<typeof createApp>; let org = '';
const jars = new Map<string, string>();
const ENV_KEYS = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'CONNECT_KEY', 'APP_BASE_URL', 'OPERATOR_EMAILS', 'CLIENT_IP_FROM_RIGHT', 'DB_HOST', 'DATABASE_URL', 'INSTANCE_CONNECTION_NAME'];
const savedEnv: Record<string, string | undefined> = {};
const deps = () => ({ db, ai: fakeAi(), now: () => new Date() });
async function call(who: string | null, method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
  const h: Record<string, string> = { 'x-hoiku': '1', ...extra }; if (who) h.cookie = jars.get(who)!;
  if (body !== undefined) h['content-type'] = 'application/json';
  return app.request(path, { method, headers: h, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
}
const json = async (who: string | null, method: string, path: string, body?: unknown, extra: Record<string, string> = {}) => { const r = await call(who, method, path, body, extra); return { status: r.status, body: await r.json().catch(() => null) as any }; };
async function login(name: string, loginId: string) {
  const r = await call(null, 'POST', '/api/login', { orgCode: 'mihon', loginId, password: DEMO_PASSWORD });
  assert.equal(r.status, 200); jars.set(name, r.headers.get('set-cookie')!.split(';')[0]!);
}
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const repoFile = (p: string) => readFileSync(fileURLToPath(new URL(`../${p}`, import.meta.url)), 'utf8');

before(async () => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  Object.assign(process.env, { GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-client-secret', CONNECT_KEY: randomBytes(32).toString('base64'), APP_BASE_URL: 'http://app.test' });
  for (const k of ['DB_HOST', 'DATABASE_URL', 'INSTANCE_CONNECTION_NAME', 'CLIENT_IP_FROM_RIGHT']) delete process.env[k];
  db = await openDb({ dataDir: ':memory:' });
  // 2 台が同時に起動して、同時に見本を入れようとしても、どちらも落ちない（入れるのは 1 台だけ）
  const both = await Promise.all([seedDemo(db, fakeAi()), seedDemo(db, fakeAi())]);
  assert.deepEqual(both.slice().sort(), [false, true]);
  org = (await db.one(`select id from orgs where code = 'mihon'`)).id;
  app = createApp(deps());
  for (const u of ['hana', 'honbu', 'staff1', 'rijicho']) await login(u, u);
});
after(async () => {
  await db.close();
  for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
});

test('見本の法人：同時に 2 回入れても、法人は 1 つ・人も重ならない', async () => {
  assert.equal((await db.one(`select count(*)::int as n from orgs where code = 'mihon'`)).n, 1);
  assert.equal((await db.one(`select count(*)::int as n from users where org_id = $1 and login_id = 'hana'`, [org])).n, 1);
  assert.equal(await seedDemo(db, fakeAi()), false, 'もう入っていれば、何もしない');
});

test('動いているかの確かめ：/health（Cloud Run 用）と /healthz（手元用）の どちらも返る。配置の定義は /health を見る', async () => {
  for (const p of ['/health', '/healthz']) { const r = await app.request(p); assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true }); }
  const tf = repoFile('infra/terraform/main.tf'), sh = repoFile('infra/deploy.sh');
  assert.ok(!/path\s*=\s*"\/healthz"/.test(tf) && (tf.match(/path = "\/health"/g) ?? []).length === 2);
  assert.ok(!sh.includes('httpGet.path=/healthz') && (sh.match(/httpGet\.path=\/health,/g) ?? []).length === 2);
});

test('こわれた JSON を送っても 500 にしない（400）。送った文字は記録に出さない', async () => {
  const logs: string[] = []; const ce = console.error, cl = console.log;
  console.error = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); }; console.log = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
  try {
    for (const path of ['/api/grants', '/api/nurseries', '/api/users']) {
      const r = await json('rijicho', 'POST', path, 'ZQXPASSWORD-hoiku {');
      assert.equal(r.status, 400, path); assert.equal(r.body.error.code, 'BAD_REQUEST');
    }
  } finally { console.error = ce; console.log = cl; }
  assert.ok(!logs.join('\n').includes('ZQXPASSWORD'), '送った文字が記録に出ていない');
  assert.ok(!/slice\(0, 200\)/.test(repoFile('server/app.ts').split('app.onError')[1]!.split('app.use')[0]!), 'エラーの文（message）は記録しない');
});

test('unix ソケットの道が長すぎるとき（107 バイトを超える）は、分かる文で止める', () => {
  const ok = dbTarget({ INSTANCE_CONNECTION_NAME: 'my-project:asia-northeast1:hoiku-pg' } as any);
  assert.equal(ok.kind, 'pg'); assert.equal((ok as any).config.host, '/cloudsql/my-project:asia-northeast1:hoiku-pg');
  const longDir = '/tmp/' + 'a'.repeat(80);
  assert.throws(() => dbTarget({ INSTANCE_CONNECTION_NAME: 'my-project:asia-northeast1:hoiku-pg', DB_SOCKET_DIR: longDir } as any), /unix ソケットの道が長すぎます/);
  // ちょうど上限は通る
  const inst = 'p:r:i'; const base = Buffer.byteLength(`/${inst}/.s.PGSQL.5432`);
  assert.equal(dbTarget({ INSTANCE_CONNECTION_NAME: inst, DB_SOCKET_DIR: '/' + 'd'.repeat(SOCKET_PATH_MAX - base - 1) } as any).kind, 'pg');
  assert.throws(() => dbTarget({ INSTANCE_CONNECTION_NAME: inst, DB_SOCKET_DIR: '/' + 'd'.repeat(SOCKET_PATH_MAX - base) } as any), /長すぎます/);
});

test('相談の札（work_locks）：ほかの台が持っている間は待つ。放したら取れる。期限が切れた札は引きつぐ', async () => {
  const key = `test:${randomUUID()}`;
  assert.equal(await acquireLock(db, key, 'A'), true);
  assert.equal(await acquireLock(db, key, 'B', 300), false, '持たれている間は取れない');
  let got = false; const waiting = acquireLock(db, key, 'B', 5000).then((v) => { got = v; });
  await sleep(300); assert.equal(got, false);
  await releaseLock(db, key, 'A'); await waiting; assert.equal(got, true, '放されたら取れる');
  await releaseLock(db, key, 'A'); assert.equal(await acquireLock(db, key, 'C', 200), false, '持ち主でない人は、放せない');
  await releaseLock(db, key, 'B');
  // 台が急に止まったとき：期限（ここでは 0.2 秒）が切れたら、ほかの台が取れる
  assert.equal(await acquireLock(db, key, 'dead', 0, 200), true);
  assert.equal(await acquireLock(db, key, 'next', 3000), true);
  await releaseLock(db, key, 'next');
  assert.equal((await db.one(`select count(*)::int as n from work_locks where key = $1`, [key])).n, 0, '終わったら行は残らない');
});

test('相談：ほかの台が同じ相談に書いている間は、書きこまずに待つ（発言を落とさない）', async () => {
  const cv = (await json('hana', 'POST', '/api/conversations')).body.conversation.id as string;
  assert.equal(await acquireLock(db, cv, 'ほかの台'), true);
  let done = false;
  const sending = call('hana', 'POST', `/api/conversations/${cv}/messages`, { text: 'おひるねの時間について教えてください' }).then(async (r) => { const t = await r.text(); done = true; return t; });
  await sleep(500);
  assert.equal(done, false, 'まだ終わっていない');
  assert.equal((await db.one('select msg_count from conversations where id = $1', [cv])).msg_count, 0, '待っている間は、何も書いていない');
  await releaseLock(db, cv, 'ほかの台');
  const body = await sending;
  assert.ok(body.includes('event: done'));
  assert.equal((await db.one('select msg_count from conversations where id = $1', [cv])).msg_count, 2);
  assert.equal((await db.one(`select count(*)::int as n from work_locks`)).n, 0);
  // 同時に 4 つ送っても、全部残る
  await Promise.all([1, 2, 3, 4].map((i) => call('hana', 'POST', `/api/conversations/${cv}/messages`, { text: `つづきの質問 ${i}` }).then((r) => r.text())));
  const msgs = (await json('hana', 'GET', `/api/conversations/${cv}`)).body.messages;
  assert.equal(msgs.filter((m: any) => m.role === 'user').length, 5); assert.equal(msgs.filter((m: any) => m.role === 'assistant').length, 5);
});

test('相談の題名：保存先に置けなかったときは、題名も DB に残さない', async () => {
  const keep = (await db.one(`select settings from orgs where id = $1`, [org])).settings;
  const files = new Map<string, Uint8Array>(); let fail = true;
  registerStore('gdrive', (() => ({ kind: 'gdrive',
    async put(p: string, b: Uint8Array) { if (fail) throw new Error('保存先が落ちている'); files.set(p, b); return { ref: p, name: p, updatedAt: '' }; },
    async get(p: string) { return files.get(p) ?? null; }, async list() { return []; }, async remove(p: string) { files.delete(p); }, async exists(p: string) { return files.has(p); } })) as any);
  await db.q(`update orgs set settings = settings || $2::jsonb where id = $1`, [org, JSON.stringify({ storage: { kind: 'gdrive', folderName: 'ほいくAI', aiFolders: [] } })]);
  const ce = console.error; console.error = () => {};
  try {
    await db.q(`update conversations set archived = true where org_id = $1 and msg_count = 0`, [org]);   // 前のテストの空の相談を使い回さない
    const cv = (await json('hana', 'POST', '/api/conversations')).body.conversation.id as string;
    const t1 = await (await call('hana', 'POST', `/api/conversations/${cv}/messages`, { text: 'ZQXTITLE たろうくんの ことで 相談です' })).text();
    assert.ok(t1.includes('event: error'));
    const row = await db.one('select title, msg_count from conversations where id = $1', [cv]);
    assert.equal(row.title, '', '置けなかったので、題名も残さない'); assert.equal(row.msg_count, 0);
    fail = false;
    const t2 = await (await call('hana', 'POST', `/api/conversations/${cv}/messages`, { text: 'ZQXTITLE たろうくんの ことで 相談です' })).text();
    assert.ok(t2.includes('event: done'));
    assert.ok((await db.one('select title from conversations where id = $1', [cv])).title.startsWith('ZQXTITLE'), '置けたあとは、題名が付く（今までどおり）');
  } finally { console.error = ce; await db.q(`update orgs set settings = $2::jsonb where id = $1`, [org, JSON.stringify(keep)]); }
});

test('古い「取り込み」：保存先つきの法人では、ファイルを読みに行かずに理由を返す（409）。自動の見回りも対象にしない', async () => {
  const conn = (await db.one(`insert into connections (org_id, provider, token_enc, folder_id, folder_name, created_at) values ($1, 'google', 'x', 'F1', '資料', now() - interval '3 days') returning id`, [org])).id as string;
  const keep = (await db.one(`select settings from orgs where id = $1`, [org])).settings;
  await db.q(`update orgs set settings = settings || $2::jsonb where id = $1`, [org, JSON.stringify({ storage: { kind: 'gdrive', folderName: 'ほいくAI', aiFolders: [] } })]);
  const errs: string[] = []; const ce = console.error; console.error = (...a: unknown[]) => { errs.push(a.map(String).join(' ')); };
  try {
    const r = await json('honbu', 'POST', `/api/connect/${conn}/sync`);
    assert.equal(r.status, 409); assert.equal(r.body.error.code, 'STORE_LINKED'); assert.match(r.body.error.message, /資料/);
    assert.equal(await syncDue(deps()), 0);
    assert.deepEqual(errs, [], '失敗の記録を出しつづけない');
    const c = await db.one('select last_sync_at, sync_started_at from connections where id = $1', [conn]);
    assert.equal(c.last_sync_at, null); assert.equal(c.sync_started_at, null, '取り込みを始めていない');
  } finally { console.error = ce; await db.q(`update orgs set settings = $2::jsonb where id = $1`, [org, JSON.stringify(keep)]); await db.q('delete from connections where id = $1', [conn]); }
});

test('ホーム：機能を外された人には、その機能の題名（相談・下書き）を返さない', async () => {
  const cv = (await json('staff1', 'POST', '/api/conversations')).body.conversation.id as string;
  await (await call('staff1', 'POST', `/api/conversations/${cv}/messages`, { text: 'ホームに出る相談の題名' })).text();
  assert.ok((await json('staff1', 'GET', '/api/home')).body.conversations.length >= 1);
  assert.equal((await json('honbu', 'PUT', '/api/features', { roles: { staff: { remove: ['consult', 'docs'] } } })).status, 200);
  try {
    const h = (await json('staff1', 'GET', '/api/home')).body;
    assert.deepEqual(h.conversations, []); assert.deepEqual(h.drafts, []);
  } finally { assert.equal((await json('honbu', 'PUT', '/api/features', { roles: { staff: {} } })).status, 200); }
  assert.ok((await json('staff1', 'GET', '/api/home')).body.conversations.length >= 1);
});

test('運営者画面：接続元の見分け方の確かめ（/operator/api/client-ip）。入っていなければ見られない', async () => {
  assert.equal((await app.request('/operator/api/client-ip')).status, 401);
  const token = randomBytes(24).toString('base64url'); const mail = 'op@unei.example';
  process.env.OPERATOR_EMAILS = mail;
  await db.q('insert into operator_sessions (token_hash, email) values ($1, $2)', [createHash('sha256').update(token).digest('hex'), mail]);
  const get = async (xff: string) => (await app.request('/operator/api/client-ip', { headers: { cookie: `hoiku_op=${token}`, 'x-forwarded-for': xff } })).json() as Promise<any>;
  assert.deepEqual(await get('203.0.113.9, 198.51.100.7'), { count: 2, fromRight: 1, picked: '198.51.100.7' });
  process.env.CLIENT_IP_FROM_RIGHT = '2';
  try { assert.deepEqual(await get('203.0.113.9, 198.51.100.7, 192.0.2.1'), { count: 3, fromRight: 2, picked: '198.51.100.7' }); }
  finally { delete process.env.CLIENT_IP_FROM_RIGHT; }
});

test('/tasks：配置で合い言葉の道を選んだとき（TASKS_REQUIRE_OIDC=0）は、合い言葉で通る。OIDC 必須（1）なら通らない', async () => {
  const secret = 'a'.repeat(48); const base = { TASKS_INVOKER_EMAIL: 'hoiku-scheduler@p.iam.gserviceaccount.com', TASKS_AUDIENCE: 'https://hoiku-1.asia-northeast1.run.app', TASKS_SECRET: secret };
  // Cloud Run が署名を外したトークン（確かめられない）を いっしょに送ってきても、合い言葉が合えば通す
  const stripped = 'Bearer eyJhbGciOiJSUzI1NiJ9.eyJhdWQiOiJ4In0.SIGNATURE_REMOVED_BY_GOOGLE';
  assert.equal(await taskAllowed({ authorization: stripped, secret }, '/tasks/cleanup', { ...base, TASKS_REQUIRE_OIDC: '0' } as any), true);
  assert.equal(await taskAllowed({ authorization: stripped, secret: secret + 'x' }, '/tasks/cleanup', { ...base, TASKS_REQUIRE_OIDC: '0' } as any), false);
  assert.equal(await taskAllowed({ authorization: stripped }, '/tasks/cleanup', { ...base, TASKS_REQUIRE_OIDC: '0' } as any), false);
  assert.equal(await taskAllowed({ authorization: stripped, secret }, '/tasks/cleanup', { ...base, TASKS_REQUIRE_OIDC: '1' } as any), false);
});

test('配置の定義：イメージを作る係はソースを読める・Cloud Run の権限はサービスだけ・合い言葉の道を選べる', () => {
  const tf = repoFile('infra/terraform/main.tf'), sh = repoFile('infra/deploy.sh'), vars = repoFile('infra/terraform/variables.tf');
  // ソースの置き場と、読む権限
  assert.match(tf, /resource "google_storage_bucket_iam_member" "build_source_read"[\s\S]*?roles\/storage\.objectViewer/);
  assert.ok(sh.includes('--gcs-source-staging-dir="gs://${BUILD_BUCKET}/source"') && sh.includes('--role=roles/storage.objectViewer'));
  // run.developer は、プロジェクト全体には付けない
  assert.ok(!/google_project_iam_member" "build_roles"[\s\S]{0,200}run\.developer/.test(tf));
  assert.match(tf, /resource "google_cloud_run_v2_service_iam_member" "build_deploy"[\s\S]*?roles\/run\.developer/);
  assert.ok(!sh.includes('project_role "$SA_BUILD" roles/run.developer') && sh.includes('run services add-iam-policy-binding "$NAME"'));
  // 合い言葉の道（変数 1 つ）
  assert.match(vars, /variable "tasks_auth"/); assert.match(tf, /TASKS_REQUIRE_OIDC\s*=\s*local\.tasks_secret \? "0" : "1"/); assert.match(tf, /"x-tasks-secret" = random_password\.tasks\[0\]\.result/);
  assert.ok(sh.includes('TASKS_AUTH="${TASKS_AUTH:-oidc}"') && sh.includes('TASKS_SECRET=${SECRET_TASKS}:latest') && sh.includes('--update-headers="x-tasks-secret=') && !sh.includes('--remove-headers'), 'gcloud は --remove-headers だけだと落ちるので使わない');
  // 追いかけ番号（trace）用のプロジェクト ID
  assert.match(tf, /GOOGLE_CLOUD_PROJECT\s*=\s*var\.project_id/); assert.ok(sh.includes('GOOGLE_CLOUD_PROJECT=${PROJECT_ID}'));
});
