// Google Cloud（Cloud Run＋Cloud SQL）で動かすための確かめ。
// つなぎ先の決め方、定期の仕事の入口（/tasks）の守りと排他、接続元の見分け、Vertex AI（鍵なし）、記録の形、止まるときの後始末、アップロードの上限。
// Google は にせの発行元、メタデータサーバーと Vertex AI も にせのサーバー（どれも このテストの中で立てる）。本物の Google Cloud は呼ばない。
// 本物の PostgreSQL に unix ソケットでつなぐ確かめは、TEST_DB_SOCKET_DIR と TEST_INSTANCE_CONNECTION_NAME があるときだけ動く（なければ とばす）。
// ※ TEST_DB_SOCKET_DIR は短い道にする（例 /cloudsql、/tmp/cs）。unix ソケットの道は 107 バイトまでなので、長いフォルダ（スクラッチなど）だと失敗する。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { spawn } from 'node:child_process';
import { generateKeyPairSync, sign as signData } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb, dbTarget, hasRealDb, SCHEMA_HASH, type Db } from '../server/db.ts';
import { fakeAi, makeAi, sampleAllowed } from '../server/ai.ts';
import { makeImager } from '../server/image.ts';
import { createApp } from '../server/app.ts';
import { clientIp, clientIpFromRight } from '../server/auth.ts';
import { forgetJwks } from '../server/oidc.ts';
import { TASKS, runTask, taskAllowed, taskBudgetMs, cleanup } from '../server/tasks.ts';
import { forgetAccessToken, localTimersEnabled, onCloudRun, vertexLocation } from '../server/gcp.ts';
import { logLine, jsonLogging, traceOf } from '../server/log.ts';
import { makeShutdown, shutdownGraceMs } from '../server/shutdown.ts';
import { MAX_UPLOAD_BYTES } from '../server/http.ts';
import { meteredAi } from '../server/usage.ts';
import { operatorDevEnabled } from '../server/operator.ts';
import { seedDemo, DEMO_PASSWORD } from '../tools/seed.ts';

const ENV_KEYS = ['GOOGLE_API_BASE', 'APP_BASE_URL', 'TASKS_INVOKER_EMAIL', 'TASKS_AUDIENCE', 'TASKS_SECRET', 'TASKS_REQUIRE_OIDC', 'CLIENT_IP_FROM_RIGHT', 'DB_HOST', 'DATABASE_URL', 'INSTANCE_CONNECTION_NAME', 'K_SERVICE', 'LOCAL_TIMERS'];
const savedEnv: Record<string, string | undefined> = {};
let db: Db; let app: ReturnType<typeof createApp>; let mihon = '';
let google: Server; let googleUrl = ''; let cloud: Server; let cloudUrl = '';
const APP_URL = 'https://hoiku.example.test';
const INVOKER = 'scheduler@demo-proj.iam.gserviceaccount.com';
const TASK_SECRET = 'local-only-task-secret-0123456789';

/* ---------- にせの Google（公開鍵）。Cloud Scheduler の OIDC トークンを作る ---------- */
const kp = generateKeyPairSync('rsa', { modulusLength: 2048 }); const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...kp.publicKey.export({ format: 'jwk' }), kid: 'g1', use: 'sig', alg: 'RS256' };
const b64 = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
const jwt = (claims: Record<string, unknown>, key = kp.privateKey, head: Record<string, unknown> = { alg: 'RS256', kid: 'g1', typ: 'JWT' }) => {
  const h = `${b64(head)}.${b64(claims)}`; return `${h}.${signData('RSA-SHA256', Buffer.from(h), key).toString('base64url')}`;
};
const nowSec = () => Math.floor(Date.now() / 1000);
const schedulerToken = (over: Record<string, unknown> = {}, key = kp.privateKey) =>
  jwt({ iss: 'https://accounts.google.com', aud: `${APP_URL}/tasks/cleanup`, azp: '1234567890', email: INVOKER, email_verified: true, sub: '1234567890', iat: nowSec() - 5, exp: nowSec() + 3600, ...over }, key);

/* ---------- にせのメタデータサーバーと、にせの Vertex AI ---------- */
const cloudHits: { path: string; headers: Record<string, any>; body: any }[] = [];
const cloudCfg = { tokenCalls: 0, token: 'ya29.token-SECRET-1', rejectFirst: false, metadataDown: false };
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
function startCloud(): Promise<void> {
  cloud = createServer((req, res) => {
    let raw = ''; req.on('data', (d) => { raw += d; }); req.on('end', () => {
      const u = new URL(req.url!, 'http://x'); const path = decodeURIComponent(u.pathname);
      const json = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (path.startsWith('/computeMetadata/v1/')) {
        if (req.headers['metadata-flavor'] !== 'Google' || cloudCfg.metadataDown) { res.writeHead(403); return res.end('Forbidden'); }
        if (path === '/computeMetadata/v1/instance/service-accounts/default/token') { cloudCfg.tokenCalls++; return json(200, { access_token: cloudCfg.token, expires_in: 3599, token_type: 'Bearer' }); }
        if (path === '/computeMetadata/v1/project/project-id') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('meta-proj\n'); }
        res.writeHead(404); return res.end();
      }
      cloudHits.push({ path: path + u.search, headers: req.headers, body: raw ? JSON.parse(raw) : {} });
      const m = /^\/v1\/projects\/([^/]+)\/locations\/([^/]+)\/publishers\/google\/models\/([^:]+):(streamGenerateContent|generateContent)$/.exec(path);
      if (!m) { res.writeHead(404); return res.end('{}'); }
      if (cloudCfg.rejectFirst) { cloudCfg.rejectFirst = false; cloudCfg.token = 'ya29.token-SECRET-2'; return json(401, { error: { status: 'UNAUTHENTICATED' } }); }
      if (req.headers.authorization !== `Bearer ${cloudCfg.token}` || req.headers['x-goog-api-key']) return json(401, { error: { status: 'UNAUTHENTICATED' } });
      const usage = { usageMetadata: { promptTokenCount: 700, candidatesTokenCount: 90, thoughtsTokenCount: 10 } };
      if (m[4] === 'streamGenerateContent') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'バー' }] } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: `テックス（${m[3]}＠${m[2]}・${m[1]}）` }] } }], ...usage })}\n\n`);
        return res.end();
      }
      if (JSON.parse(raw).generationConfig?.responseModalities) return json(200, { candidates: [{ content: { role: 'model', parts: [{ inlineData: { mimeType: 'image/png', data: PNG_B64 } }] } }] });
      return json(200, { candidates: [{ content: { role: 'model', parts: [{ text: '{"ok":true}' }] } }], ...usage });
    });
  });
  return new Promise((ok) => cloud.listen(0, '127.0.0.1', () => { cloudUrl = `http://127.0.0.1:${(cloud.address() as any).port}`; ok(); }));
}
const vertexEnv = (over: Record<string, string> = {}) => ({ GEMINI_VIA: 'vertex', GCP_METADATA_BASE: cloudUrl, VERTEX_BASE_URL: cloudUrl, GOOGLE_CLOUD_PROJECT: 'demo-proj', GEMINI_MODEL_CHAT: 'vx-std', GEMINI_MODEL_FAST: 'vx-fast', AI_SAMPLE: '0', ...over }) as any;

const task = (name: string, headers: Record<string, string> = {}, method = 'POST') => app.request(`/tasks/${name}`, { method, headers });
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

before(async () => {
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k]; }
  google = createServer((req, res) => {
    if (new URL(req.url!, 'http://x').pathname === '/oauth2/v3/certs') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ keys: [jwk] })); }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((ok) => google.listen(0, '127.0.0.1', () => { googleUrl = `http://127.0.0.1:${(google.address() as any).port}`; ok(); }));
  await startCloud();
  Object.assign(process.env, { GOOGLE_API_BASE: googleUrl, APP_BASE_URL: APP_URL, TASKS_INVOKER_EMAIL: INVOKER });
  forgetJwks(); forgetAccessToken();
  db = await openDb({ dataDir: ':memory:' });
  await seedDemo(db, fakeAi());
  mihon = (await db.one(`select id from orgs where code = 'mihon'`)).id;
  app = createApp({ db, ai: fakeAi(), now: () => new Date() });
});
after(async () => {
  await db.close();
  await new Promise((ok) => google.close(ok)); await new Promise((ok) => cloud.close(ok));
  for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
  forgetJwks(); forgetAccessToken();
});

/* ========== つなぎ先（Cloud SQL） ========== */
test('つなぎ先の決め方：DATABASE_URL → INSTANCE_CONNECTION_NAME（unix ソケット）→ DB_HOST（TCP）→ 手元の DB', () => {
  const sock = dbTarget({ INSTANCE_CONNECTION_NAME: 'demo-proj:asia-northeast1:hoiku-db', DB_USER: 'hoiku_app', DB_PASSWORD: 'pw-SECRET', DB_NAME: 'hoiku' } as any) as any;
  assert.equal(sock.kind, 'pg'); assert.equal(sock.via, 'socket');
  assert.equal(sock.config.host, '/cloudsql/demo-proj:asia-northeast1:hoiku-db', 'pg は host がフォルダなら、その中の unix ソケットへつなぐ');
  assert.equal(sock.config.ssl, undefined, 'ソケットでは TLS を使わない'); assert.equal(sock.config.connectionString, undefined);
  assert.deepEqual([sock.config.user, sock.config.database, sock.config.port, sock.config.max], ['hoiku_app', 'hoiku', 5432, 5], 'プールの上限は、既定で小さく（5）');
  assert.equal((dbTarget({ INSTANCE_CONNECTION_NAME: 'demo-proj:asia-northeast1:hoiku-db', DB_SOCKET_DIR: '/tmp/sql/', DB_POOL_MAX: '2' } as any) as any).config.host, '/tmp/sql/demo-proj:asia-northeast1:hoiku-db');
  assert.equal((dbTarget({ INSTANCE_CONNECTION_NAME: 'demo-proj:asia-northeast1:hoiku-db', DB_POOL_MAX: '2' } as any) as any).config.max, 2);
  assert.equal((dbTarget({ INSTANCE_CONNECTION_NAME: 'demo-proj:asia-northeast1:hoiku-db', DB_POOL_MAX: '0' } as any) as any).config.max, 5, 'おかしな値は既定に戻す');
  assert.throws(() => dbTarget({ INSTANCE_CONNECTION_NAME: '../etc/passwd' } as any), /INSTANCE_CONNECTION_NAME/);
  assert.throws(() => dbTarget({ INSTANCE_CONNECTION_NAME: 'only-instance' } as any));

  const url = dbTarget({ DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/hoiku', INSTANCE_CONNECTION_NAME: 'demo-proj:asia-northeast1:hoiku-db', DB_HOST: '10.0.0.5' } as any) as any;
  assert.equal(url.via, 'url', 'DATABASE_URL がいちばん先'); assert.equal(url.config.ssl, undefined);
  assert.deepEqual((dbTarget({ DATABASE_URL: 'postgres://u:p@db.example.test/hoiku?sslmode=require' } as any) as any).config.ssl, { rejectUnauthorized: false });
  const tcp = dbTarget({ DB_HOST: '10.0.0.5', DB_USER: 'u', DB_PASSWORD: 'p' } as any) as any;
  assert.deepEqual([tcp.via, tcp.config.host, tcp.config.ssl], ['tcp', '10.0.0.5', undefined]);
  assert.deepEqual((dbTarget({ DB_HOST: '10.0.0.5', DB_SSL: 'require' } as any) as any).config.ssl, { rejectUnauthorized: false });
  const both = dbTarget({ DB_HOST: '127.0.0.1', INSTANCE_CONNECTION_NAME: 'demo-proj:asia-northeast1:hoiku-db' } as any) as any;
  assert.equal(both.via, 'socket', 'Cloud SQL 接続（ソケット）が TCP より先');

  assert.deepEqual(dbTarget({} as any), { kind: 'pglite', dataDir: './data/pg' });
  assert.deepEqual(dbTarget({ INSTANCE_CONNECTION_NAME: 'demo-proj:asia-northeast1:hoiku-db' } as any, { dataDir: ':memory:' }), { kind: 'pglite', dataDir: ':memory:' }, 'テストがフォルダを指定したら、いつも手元の DB');
  assert.ok(!JSON.stringify(Object.keys(sock)).includes('SECRET'));
});

test('本物の DB の設定があるか：Cloud SQL の接続名だけでも「本番」とみなす（見本の返事・仮の運営者入口を出さない）', () => {
  assert.equal(hasRealDb({} as any), false);
  for (const e of [{ INSTANCE_CONNECTION_NAME: 'p:r:i' }, { DATABASE_URL: 'postgres://x' }, { DB_HOST: 'h' }]) {
    assert.equal(hasRealDb(e as any), true);
    assert.equal(sampleAllowed(e as any), false, '本番では、鍵がなくても見本の返事を出さない');
    assert.equal(operatorDevEnabled({ OPERATOR_DEV: '1', ...e } as any), false, '本番では、運営者の仮の入口は開かない');
    assert.equal(makeAi({ ...e } as any).name, 'none');
  }
  assert.equal(sampleAllowed({} as any), true);
});

test('本物の PostgreSQL に unix ソケットでつなぐ（何台もが同時に起動しても壊れない。2 回目からはスキーマの適用をとばす）', { skip: !(process.env.TEST_DB_SOCKET_DIR && process.env.TEST_INSTANCE_CONNECTION_NAME) && 'TEST_DB_SOCKET_DIR と TEST_INSTANCE_CONNECTION_NAME がないので とばします' }, async () => {
  const keep = { ...process.env };
  Object.assign(process.env, { INSTANCE_CONNECTION_NAME: process.env.TEST_INSTANCE_CONNECTION_NAME, DB_SOCKET_DIR: process.env.TEST_DB_SOCKET_DIR, DB_USER: process.env.TEST_DB_USER ?? 'hoiku_app', DB_NAME: process.env.TEST_DB_NAME ?? 'hoiku', DB_POOL_MAX: '3' });
  try {
    const dbs = await Promise.all([1, 2, 3, 4].map(() => openDb()));
    const d = dbs[0]!;
    assert.equal((await d.one(`select value from schema_meta where key = 'schema_hash'`)).value, SCHEMA_HASH);
    assert.equal((await d.one(`select ssl from pg_stat_ssl where pid = pg_backend_pid()`)).ssl, false, 'ソケットは TLS なし');
    await Promise.all(Array.from({ length: 12 }, () => d.q('select pg_sleep(0.05)')));
    const mine = await d.one(`select count(*)::int as n from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()`);
    assert.ok(mine.n <= 4 * 3, `プールの上限を超えない（${mine.n}）`);
    // 排他は 本物の PostgreSQL でも効く（別々の接続から同時に）
    TASKS['test-pg'] = { about: '', schedule: '', run: async () => { await new Promise((ok) => setTimeout(ok, 150)); return { n: 1 }; } };
    await d.q(`delete from task_runs where name = 'test-pg'`);
    const rs = await Promise.all(dbs.map((x) => runTask({ db: x, ai: fakeAi(), now: () => new Date() }, 'test-pg')));
    assert.equal(rs.filter((r) => !r.skipped).length, 1, '4 台が同時に呼ばれても、走るのは 1 台だけ');
    delete TASKS['test-pg'];
    for (const x of dbs) await x.close();
    const t0 = Date.now(); const again = await openDb(); const ms = Date.now() - t0; await again.close();
    assert.ok(ms < 1500, `2 回目の起動は速い（${ms}ms）`);
  } finally { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); }
});

/* ========== 定期の仕事の入口（Cloud Scheduler → /tasks/<名前>） ========== */
test('/tasks の守り：トークンなし・aud ちがい・別のアカウント・にせの署名・期限切れ・署名を外したトークンは、どれも断る', async () => {
  assert.equal((await task('cleanup')).status, 401, 'トークンなし');
  assert.equal((await task('cleanup', { 'x-hoiku': '1' })).status, 401, '画面用のヘッダーでは入れない');
  assert.equal((await task('cleanup', bearer(schedulerToken({ aud: 'https://yoso.example.test/tasks/cleanup' })))).status, 401, 'aud（あて先）が ちがう');
  assert.equal((await task('cleanup', bearer(schedulerToken({ aud: `${APP_URL}/tasks/sync-drive` })))).status, 401, 'ほかの仕事あての トークンは使えない');
  assert.equal((await task('cleanup', bearer(schedulerToken({ email: 'dareka@demo-proj.iam.gserviceaccount.com' })))).status, 401, '別のサービスアカウント');
  assert.equal((await task('cleanup', bearer(schedulerToken({ email_verified: false })))).status, 401);
  assert.equal((await task('cleanup', bearer(schedulerToken({}, other.privateKey)))).status, 401, 'ほかの鍵で署名したもの');
  assert.equal((await task('cleanup', bearer(schedulerToken({ exp: nowSec() - 600 })))).status, 401, '期限切れ');
  assert.equal((await task('cleanup', bearer(schedulerToken({ iss: 'https://evil.example.test' })))).status, 401, '発行元が ちがう');
  const good = schedulerToken();
  assert.equal((await task('cleanup', bearer(`${good.split('.').slice(0, 2).join('.')}.SIGNATURE_REMOVED_BY_GOOGLE`))).status, 401, '署名が外されたトークンは、本物か確かめられないので通さない');
  assert.equal((await task('cleanup', bearer(jwt({ iss: 'https://accounts.google.com', aud: `${APP_URL}/tasks/cleanup`, email: INVOKER, email_verified: true, exp: nowSec() + 600 }, kp.privateKey, { alg: 'none', kid: 'g1' })))).status, 401, '署名なしの方式');
  assert.equal((await task('cleanup', bearer(good), 'GET')).status, 200, 'GET は画面（index.html）が返るだけで、仕事は走らない');
  assert.equal(await db.one(`select 1 as x from task_runs where name = 'cleanup'`), null);
  const body = await (await task('cleanup', bearer('x.y.z'))).text();
  assert.ok(!body.includes(INVOKER) && !/aud|email|署名/.test(body), '断るとき、理由のくわしい中身は返さない');
});

test('/tasks：正しい OIDC トークン（Google の署名・aud＝自分の URL・決めたサービスアカウント）なら走る。知らない名前は 404', async () => {
  const r = await task('cleanup', bearer(schedulerToken()));
  assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'no-store');
  const j = await r.json() as any;
  assert.equal(j.ok, true); assert.equal(j.skipped, false); assert.deepEqual(Object.keys(j.result).sort(), ['connectStates', 'loginAttempts', 'loginStates', 'operatorSessions', 'sessions']);
  const row = await db.one(`select ok, finished_at, result from task_runs where name = 'cleanup'`);
  assert.equal(row.ok, true); assert.ok(row.finished_at);
  // aud は「アプリの URL だけ」でもよい（Cloud Scheduler で あて先を決めたとき）
  assert.equal((await task('cleanup', bearer(schedulerToken({ aud: APP_URL })))).status, 200);
  assert.equal((await task('sync-drive', bearer(schedulerToken({ aud: `${APP_URL}/tasks/sync-drive` })))).status, 200);
  assert.equal((await task('nai', bearer(schedulerToken({ aud: `${APP_URL}/tasks/nai` })))).status, 404);
  assert.equal((await task('constructor', bearer(schedulerToken({ aud: APP_URL })))).status, 404);
  // TASKS_AUDIENCE を決めたら、それだけを受け付ける
  process.env.TASKS_AUDIENCE = 'https://tasks.example.test, hoiku-tasks';
  try {
    assert.equal((await task('cleanup', bearer(schedulerToken()))).status, 401);
    assert.equal((await task('cleanup', bearer(schedulerToken({ aud: 'hoiku-tasks' })))).status, 200);
  } finally { delete process.env.TASKS_AUDIENCE; }
  // APP_BASE_URL がないときは、OIDC では通さない（リクエストの Host は信用しない）
  delete process.env.APP_BASE_URL;
  try { assert.equal((await task('cleanup', { ...bearer(schedulerToken({ aud: 'http://localhost/tasks/cleanup' })), host: 'localhost' })).status, 401); }
  finally { process.env.APP_BASE_URL = APP_URL; }
});

test('/tasks：手元用の合い言葉（TASKS_SECRET）。本番で OIDC 必須（TASKS_REQUIRE_OIDC=1）にすると使えない', async () => {
  assert.equal((await task('cleanup', { 'x-tasks-secret': TASK_SECRET })).status, 401, '設定がなければ断る');
  process.env.TASKS_SECRET = TASK_SECRET;
  try {
    assert.equal((await task('cleanup', { 'x-tasks-secret': TASK_SECRET })).status, 200);
    assert.equal((await task('cleanup', { 'x-tasks-secret': TASK_SECRET + 'x' })).status, 401);
    assert.equal((await task('cleanup', { 'x-tasks-secret': '' })).status, 401);
    process.env.TASKS_REQUIRE_OIDC = '1';
    assert.equal((await task('cleanup', { 'x-tasks-secret': TASK_SECRET })).status, 401, 'OIDC 必須のときは、合い言葉では入れない');
    assert.equal((await task('cleanup', bearer(schedulerToken()))).status, 200);
    delete process.env.TASKS_REQUIRE_OIDC;
    process.env.TASKS_SECRET = 'short';
    assert.equal((await task('cleanup', { 'x-tasks-secret': 'short' })).status, 401, '短い合い言葉は受け付けない');
    assert.equal(await taskAllowed({ secret: 'short' }, '/tasks/cleanup', { TASKS_SECRET: 'short' } as any), false);
  } finally { delete process.env.TASKS_SECRET; delete process.env.TASKS_REQUIRE_OIDC; }
});

test('排他：同じ仕事が 2 台で同時に呼ばれても、走るのは 1 つ。止まった台の札は、時間がたてば引きつぐ', async () => {
  let runs = 0;
  TASKS['test-slow'] = { about: '', schedule: '', run: async () => { runs++; await new Promise((ok) => setTimeout(ok, 120)); return { n: runs }; } };
  TASKS['test-fail'] = { about: '', schedule: '', run: async () => { throw new Error('こわれた'); } };
  try {
    const deps = { db, ai: fakeAi(), now: () => new Date() };
    const [a, b, c] = await Promise.all([runTask(deps, 'test-slow'), runTask(deps, 'test-slow'), runTask(deps, 'test-slow')]);
    assert.equal(runs, 1); assert.equal([a, b, c].filter((x) => x.skipped).length, 2);
    assert.equal((await runTask(deps, 'test-slow')).skipped, false, '終わったあとは、また走れる'); assert.equal(runs, 2);
    // HTTP の入口でも同じ（スキップは 200。Cloud Scheduler に やり直させない）
    const tok = bearer(schedulerToken({ aud: APP_URL }));
    const rs = await Promise.all([task('test-slow', tok), task('test-slow', tok)]);
    assert.deepEqual(rs.map((r) => r.status), [200, 200]);
    assert.deepEqual((await Promise.all(rs.map((r) => r.json() as any))).map((j) => j.skipped).sort(), [false, true]);
    // 途中で止まった台（終わりの印がない札）：新しい間は走らない。15 分より古ければ引きつぐ
    await db.q(`update task_runs set finished_at = null, ok = null, started_at = now() - interval '5 minutes' where name = 'test-slow'`);
    assert.equal((await runTask(deps, 'test-slow')).skipped, true);
    await db.q(`update task_runs set started_at = now() - interval '16 minutes' where name = 'test-slow'`);
    assert.equal((await runTask(deps, 'test-slow')).skipped, false);
    // 失敗：500 を返し（Cloud Scheduler が やり直す）、札は外れる。エラーの文は返さない
    const f = await task('test-fail', tok); assert.equal(f.status, 500); assert.ok(!(await f.text()).includes('こわれた'));
    assert.deepEqual(await db.one(`select ok, (finished_at is not null) as done from task_runs where name = 'test-fail'`), { ok: false, done: true });
    assert.equal(taskBudgetMs({} as any), 150_000, 'Cloud Scheduler の待ち時間（既定 3 分）より短い'); assert.equal(taskBudgetMs({ TASKS_BUDGET_MS: '60000' } as any), 60_000);
  } finally { delete TASKS['test-slow']; delete TASKS['test-fail']; }
});

test('掃除の仕事：古いログインの試行・切れたセッション・途中の合い札だけを消す（新しいもの・「この端末を覚える」は残す）', async () => {
  const u = await db.one(`select id, org_id from users where org_id = $1 limit 1`, [mihon]);
  await db.q(`insert into login_attempts (org_code, login_id, ok, ip, at) values ('mihon','old-a',false,'198.51.100.9', now() - interval '2 days'), ('mihon','new-a',false,'198.51.100.9', now() - interval '5 minutes')`);
  await db.q(`insert into sessions (token_hash, org_id, user_id, personal, last_seen) values ('t-old',$1,$2,false, now() - interval '2 days'), ('t-new',$1,$2,false, now() - interval '10 minutes'),
    ('t-personal',$1,$2,true, now() - interval '20 days'), ('t-personal-old',$1,$2,true, now() - interval '40 days')`, [u.org_id, u.id]);
  await db.q(`insert into login_states (state_hash, provider, browser_hash, created_at) values ('s-old','google','b', now() - interval '3 days'), ('s-new','google','b', now())`);
  const r = await cleanup(db);
  assert.ok(r.loginAttempts! >= 1 && r.sessions! >= 2 && r.loginStates! >= 1);
  assert.deepEqual((await db.q(`select login_id from login_attempts where login_id in ('old-a','new-a')`)).map((x) => x.login_id), ['new-a']);
  assert.deepEqual((await db.q(`select token_hash from sessions where token_hash like 't-%' order by 1`)).map((x) => x.token_hash), ['t-new', 't-personal']);
  assert.deepEqual((await db.q(`select state_hash from login_states where state_hash like 's-%'`)).map((x) => x.state_hash), ['s-new']);
  await db.q(`delete from sessions where token_hash like 't-%'`); await db.q(`delete from login_attempts where login_id = 'new-a'`); await db.q(`delete from login_states where state_hash = 's-new'`);
});

test('メモリ上のタイマー：Cloud Run の上では動かさない（Cloud Scheduler にまかせる）。手元では動かす', () => {
  assert.equal(onCloudRun({ K_SERVICE: 'hoiku' } as any), true); assert.equal(onCloudRun({} as any), false);
  assert.equal(localTimersEnabled({ K_SERVICE: 'hoiku' } as any), false);
  assert.equal(localTimersEnabled({} as any), true);
  assert.equal(localTimersEnabled({ K_SERVICE: 'hoiku', LOCAL_TIMERS: '1' } as any), true);
  assert.equal(localTimersEnabled({ LOCAL_TIMERS: '0' } as any), false);
  assert.deepEqual(Object.keys(TASKS).sort(), ['cleanup', 'sync-drive']);
});

/* ========== 接続元（ログインの試行制限） ========== */
test('接続元：X-Forwarded-For は後ろから数える。Cloud Run に直接＝いちばん後ろ、外部ロードバランサの後ろ＝後ろから 2 番目', async () => {
  // Cloud Run に直接：Google の入口が、見えた接続元を最後に足す。送る側が先頭に書いた にせの値は使わない
  assert.equal(clientIp('203.0.113.250, 198.51.100.7'), '198.51.100.7');
  assert.equal(clientIp('198.51.100.7'), '198.51.100.7');
  assert.equal(clientIp('1.1.1.1, 2.2.2.2, 2001:DB8::1'), '2001:db8::1');
  // 外部アプリケーション ロードバランサ：「<送る側が書いた値>, <接続元>, <ロードバランサ>」
  assert.equal(clientIp('203.0.113.250, 198.51.100.7, 34.0.0.1', 2), '198.51.100.7');
  assert.equal(clientIp('198.51.100.7, 34.0.0.1', 2), '198.51.100.7');
  assert.equal(clientIp('34.0.0.1', 2), '', '足りないときは「分からない」（にせの値を信じない）');
  assert.equal(clientIp('<script>, x'), ''); assert.equal(clientIp(undefined), ''); assert.equal(clientIp(''), '');
  assert.equal(clientIpFromRight({} as any), 1); assert.equal(clientIpFromRight({ CLIENT_IP_FROM_RIGHT: '2' } as any), 2); assert.equal(clientIpFromRight({ CLIENT_IP_FROM_RIGHT: '99' } as any), 1);
  // 入口でも効く：先頭を書きかえながら試しても、同じ接続元として数える
  const tryLogin = async (xff: string) => (await app.request('/api/login', { method: 'POST', headers: { 'x-hoiku': '1', 'content-type': 'application/json', 'x-forwarded-for': xff }, body: JSON.stringify({ orgCode: 'mihon', loginId: 'encho', password: 'まちがい' }) })).status;
  for (let i = 0; i < 5; i++) assert.equal(await tryLogin(`10.9.9.${i}, 198.51.100.77`), 401);
  assert.equal(await tryLogin('10.9.9.200, 198.51.100.77'), 429, '先頭を変えても、のがれられない');
  process.env.CLIENT_IP_FROM_RIGHT = '2';
  try {
    for (let i = 0; i < 5; i++) assert.equal(await tryLogin(`10.9.9.${i}, 198.51.100.88, 34.0.0.${i}`), 401);
    assert.equal(await tryLogin('10.9.9.200, 198.51.100.88, 34.0.0.9'), 429, 'ロードバランサのアドレスが変わっても、同じ接続元として数える');
  } finally { delete process.env.CLIENT_IP_FROM_RIGHT; }
  await db.q(`delete from login_attempts where login_id = 'encho'`);
});

/* ========== Vertex AI（鍵なしの Gemini） ========== */
test('Vertex AI：GEMINI_VIA=vertex なら、鍵なしで Gemini を呼ぶ（サービスアカウントのトークンをメタデータサーバーから）。利用の記録は provider=vertex', async () => {
  cloudHits.length = 0; cloudCfg.tokenCalls = 0; forgetAccessToken();
  const ai = makeAi(vertexEnv());
  assert.equal(ai.real, true);
  assert.deepEqual(ai.describe!().providers, { openai: false, gemini: false, vertex: true }); assert.equal(ai.describe!().defaultProvider, 'vertex');
  const pieces: string[] = [];
  const r = await meteredAi({ db, ai }, { orgId: mihon, id: null, tier: 'standard' }, 'consult').chatStream([{ role: 'system', content: 'きまり' }, { role: 'user', content: 'こんにちは' }], (t) => pieces.push(t));
  assert.deepEqual([r.text, r.provider, r.model, r.usage.in, r.usage.out], ['バーテックス（vx-std＠asia-northeast1・demo-proj）', 'vertex', 'vx-std', 700, 100]);
  assert.deepEqual(pieces, ['バー', 'テックス（vx-std＠asia-northeast1・demo-proj）'], '少しずつ届く');
  const hit = cloudHits[0]!;
  assert.equal(hit.path, '/v1/projects/demo-proj/locations/asia-northeast1/publishers/google/models/vx-std:streamGenerateContent?alt=sse');
  assert.equal(hit.headers.authorization, 'Bearer ya29.token-SECRET-1'); assert.equal(hit.headers['x-goog-api-key'], undefined);
  assert.deepEqual(hit.body.systemInstruction, { parts: [{ text: 'きまり' }] });
  // JSON の下書きも同じ入口
  const j = await meteredAi({ db, ai }, { orgId: mihon, id: null, tier: 'standard' }, 'docs_draft').json([{ role: 'user', content: 'x' }]);
  assert.deepEqual([j.data, j.provider, j.model], [{ ok: true }, 'vertex', 'vx-fast']);
  assert.equal(cloudCfg.tokenCalls, 1, 'トークンは おぼえておく（毎回は取りに行かない）');
  const rows = await db.q(`select feature, provider, model, tokens_in, tokens_out, ok from ai_usage where provider = 'vertex' order by id`);
  assert.deepEqual(rows, [{ feature: 'consult', provider: 'vertex', model: 'vx-std', tokens_in: 700, tokens_out: 100, ok: true }, { feature: 'docs_draft', provider: 'vertex', model: 'vx-fast', tokens_in: 700, tokens_out: 100, ok: true }]);
  assert.ok(!JSON.stringify(await db.q(`select * from ai_usage where provider = 'vertex'`)).includes('SECRET'), 'トークンは記録に出ない');
  assert.ok(!JSON.stringify(ai.describe!()).includes('SECRET'));
});

test('Vertex AI：トークンが切れていたら取り直す。場所・プロジェクトは環境変数（なければメタデータサーバー）。メタデータサーバーがなければ、はっきりエラー', async () => {
  cloudHits.length = 0; cloudCfg.tokenCalls = 0; forgetAccessToken(); cloudCfg.token = 'ya29.token-SECRET-1';
  const ai = makeAi(vertexEnv({ VERTEX_LOCATION: 'global', GOOGLE_CLOUD_PROJECT: '' }));
  cloudCfg.rejectFirst = true;   // 1 回目は 401（期限切れ）。取り直して通る
  const r = await ai.chatStream([{ role: 'user', content: 'x' }], () => {});
  assert.equal(r.text, 'バーテックス（vx-std＠global・meta-proj）', 'プロジェクトはメタデータサーバーから、場所は VERTEX_LOCATION');
  assert.equal(cloudCfg.tokenCalls, 2); assert.equal(cloudHits.at(-1)!.headers.authorization, 'Bearer ya29.token-SECRET-2');
  assert.equal(vertexLocation({} as any), 'asia-northeast1', '既定は東京'); assert.equal(vertexLocation({ VERTEX_LOCATION: '../x' } as any), 'asia-northeast1');
  // メタデータサーバーに つながらない（手元など）：見本の返事には落とさず、設定のエラーとして記録する
  forgetAccessToken(); cloudCfg.metadataDown = true;
  try {
    await assert.rejects(() => meteredAi({ db, ai: makeAi(vertexEnv()) }, { orgId: mihon, id: null, tier: 'standard' }, 'consult').chatStream([{ role: 'user', content: 'x' }], () => {}), (e: any) => e.code === 'AI_KEY' && !/SECRET|token/i.test(e.message));
    assert.deepEqual(await db.one(`select provider, model, error from ai_usage where not ok and provider = 'vertex' order by id desc limit 1`), { provider: 'vertex', model: 'vx-std', error: 'AI_KEY' });
  } finally { cloudCfg.metadataDown = false; forgetAccessToken(); }
});

test('提供元の選び方：既定は今までどおり GPT。Vertex は足しただけ（gemini: と書いた指定は、GEMINI_VIA=vertex のとき Vertex で動く）', async () => {
  cloudHits.length = 0; forgetAccessToken(); cloudCfg.token = 'ya29.token-SECRET-1';
  // GPT の鍵と Vertex の両方があるとき：既定は GPT。上位だけ Gemini（Vertex）にできる
  const both = makeAi(vertexEnv({ OPENAI_API_KEY: 'oai-key-SECRET', AI_MODEL_CHAT: 'gpt-std', GEMINI_MODEL_PREMIUM: 'vx-pro' }));
  const d = both.describe!();
  assert.equal(d.defaultProvider, 'openai'); assert.deepEqual(d.providers, { openai: true, gemini: false, vertex: true });
  assert.deepEqual([d.models.chat, d.models.premium], ['gpt-std', 'gemini:vx-pro']);
  const p = await both.chatStream([{ role: 'user', content: 'x' }], () => {}, undefined, { tier: 'premium' });
  assert.deepEqual([p.provider, p.model], ['vertex', 'vx-pro']);
  // 法人ごとの指定「gemini:名前」も Vertex へ
  assert.equal((await both.chatStream([{ role: 'user', content: 'x' }], () => {}, undefined, { models: { chat: 'gemini:org-model' } })).provider, 'vertex');
  assert.equal((await both.chatStream([{ role: 'user', content: 'x' }], () => {}, undefined, { models: { chat: 'vertex:org-model' } })).model, 'org-model');
  // Vertex の設定がなければ、今までどおり（vertex は一覧に出ない・GEMINI_API_KEY は鍵で呼ぶ）
  const plain = makeAi({ OPENAI_API_KEY: 'k', GEMINI_API_KEY: 'g', AI_MODEL_CHAT: 'm' } as any).describe!();
  assert.deepEqual(plain.providers, { openai: true, gemini: true }); assert.equal(plain.defaultProvider, 'openai');
  assert.equal(makeAi({ GEMINI_API_KEY: 'g', GEMINI_MODEL_CHAT: 'm' } as any).describe!().defaultProvider, 'gemini');
  // AI_PROVIDER=vertex だけでも使える。GEMINI_API_KEY もあって GEMINI_VIA がないときは、gemini: は鍵のほうへ
  const pv = makeAi({ AI_PROVIDER: 'vertex', GEMINI_API_KEY: 'g', GEMINI_MODEL_CHAT: 'm', GCP_METADATA_BASE: cloudUrl, VERTEX_BASE_URL: cloudUrl, GOOGLE_CLOUD_PROJECT: 'demo-proj' } as any);
  assert.equal(pv.describe!().defaultProvider, 'vertex'); assert.equal(pv.describe!().models.chat, 'gemini:m');
  assert.equal(makeAi({ AI_PROVIDER: 'vertex' } as any).name, 'real', 'Vertex だけの設定でも「鍵なし」のエラーにしない');
});

test('絵をつくる：Vertex AI でも動く（利用の記録用に provider=vertex）', async () => {
  cloudHits.length = 0; forgetAccessToken(); cloudCfg.token = 'ya29.token-SECRET-1';
  const img = await makeImager(vertexEnv({ AI_MODEL_IMAGE: 'gemini:vx-image' })).generate('えんそくの絵');
  assert.deepEqual([img.provider, img.model, img.mime, img.sample], ['vertex', 'vx-image', 'image/png', false]);
  assert.equal(cloudHits[0]!.path, '/v1/projects/demo-proj/locations/asia-northeast1/publishers/google/models/vx-image:generateContent');
  assert.equal(cloudHits[0]!.headers.authorization, 'Bearer ya29.token-SECRET-1');
});

/* ========== 記録（Cloud Logging） ========== */
test('記録：Cloud Run の上では 1 行の JSON（severity・message）。エラーは種類だけ。追いかけ番号はプロジェクトが分かるときだけ', () => {
  const line = logLine('ERROR', ['[consult]', new TypeError('ひみつの本文'), 'a\nb', { n: 1 }], { httpRequest: { requestMethod: 'POST', requestUrl: '/api/x', status: 500 } });
  assert.ok(!line.includes('\n'), '1 行'); const j = JSON.parse(line);
  assert.equal(j.severity, 'ERROR'); assert.equal(j.message, '[consult] TypeError a\nb {"n":1}'); assert.ok(!line.includes('ひみつ'));
  assert.deepEqual(j.httpRequest, { requestMethod: 'POST', requestUrl: '/api/x', status: 500 });
  assert.equal(JSON.parse(logLine('INFO', ['x'.repeat(5000)])).message.length, 2000);
  assert.equal(jsonLogging({ K_SERVICE: 'hoiku' } as any), true); assert.equal(jsonLogging({} as any), false);
  assert.equal(jsonLogging({ K_SERVICE: 'hoiku', LOG_FORMAT: 'text' } as any), false); assert.equal(jsonLogging({ LOG_FORMAT: 'json' } as any), true);
  assert.deepEqual(traceOf('105445aa7843bc8bf206b12000100000/1;o=1', { GOOGLE_CLOUD_PROJECT: 'demo-proj' } as any), { 'logging.googleapis.com/trace': 'projects/demo-proj/traces/105445aa7843bc8bf206b12000100000' });
  assert.deepEqual(traceOf('105445aa7843bc8bf206b12000100000/1;o=1', {} as any), {}); assert.deepEqual(traceOf('<x>', { GOOGLE_CLOUD_PROJECT: 'p' } as any), {});
});

/* ========== Cloud Run の性質 ========== */
test('アップロードの上限：Cloud Run の 1 回のリクエスト（32MB）に収まる。ZIP は 30MB まで', async () => {
  assert.ok(MAX_UPLOAD_BYTES + 1024 * 1024 <= 32 * 1024 * 1024);
  const r0 = await app.request('/api/login', { method: 'POST', headers: { 'x-hoiku': '1', 'content-type': 'application/json' }, body: JSON.stringify({ orgCode: 'mihon', loginId: 'honbu', password: DEMO_PASSWORD }) });
  assert.equal(r0.status, 200); const cookie = r0.headers.get('set-cookie')!.split(';')[0]!;
  const fd = new FormData(); fd.append('file', new File([new Uint8Array(10)], 'a.zip'));
  let checked = 0;
  for (const path of ['/api/materials/zip', '/api/storage/zip']) {
    const r = await app.request(path, { method: 'POST', headers: { 'x-hoiku': '1', cookie, 'content-length': String(40 * 1024 * 1024) }, body: fd });
    if (r.status === 404 || r.status === 403 || r.status === 409) continue;   // 保存先をつないでいないと使えない入口は、ここでは確かめない
    assert.equal(r.status, 400, path); const j = await r.json() as any;
    assert.equal(j.error.code, 'TOO_LARGE'); assert.match(j.error.message, /30MB まで/); checked++;
  }
  assert.ok(checked >= 1, 'ZIP の入口を 1 つ以上 確かめた');
  const web = (f: string) => fileURLToPath(new URL(`../web/js/${f}`, import.meta.url));
  const { readFileSync } = await import('node:fs');
  for (const f of ['v_manage.js', 'v_storage.js']) { const s = readFileSync(web(f), 'utf8'); assert.ok(!s.includes('60MB') && s.includes('30MB'), f); }
});

test('相談の返事（SSE）：途中の中継に ためこませないヘッダーを付ける', async () => {
  const r0 = await app.request('/api/login', { method: 'POST', headers: { 'x-hoiku': '1', 'content-type': 'application/json' }, body: JSON.stringify({ orgCode: 'mihon', loginId: 'hana', password: DEMO_PASSWORD }) });
  const cookie = r0.headers.get('set-cookie')!.split(';')[0]!; const h = { 'x-hoiku': '1', cookie, 'content-type': 'application/json' };
  const id = (await (await app.request('/api/conversations', { method: 'POST', headers: h })).json() as any).conversation.id;
  const r = await app.request(`/api/conversations/${id}/messages`, { method: 'POST', headers: h, body: JSON.stringify({ text: 'お昼寝のコツは？' }) });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type')!, /text\/event-stream/);
  assert.equal(r.headers.get('x-accel-buffering'), 'no'); assert.equal(r.headers.get('cache-control'), 'no-cache, no-transform');
  assert.match(await r.text(), /event: done/);
});

test('止まるとき（SIGTERM）：受付を止め、動いているリクエストは終わらせ、DB を閉じる。時間までに終わらない接続は切る', async () => {
  assert.equal(shutdownGraceMs({} as any), 8000, '全体で 10 秒（Cloud Run の決まり）に収まる'); assert.equal(shutdownGraceMs({ SHUTDOWN_GRACE_MS: '20000' } as any), 8000);
  const mk = async (ms: number) => {
    const srv = createServer((req, res) => { setTimeout(() => { res.writeHead(200); res.end('done'); }, req.url === '/slow' ? ms : 0); });
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', () => ok()));
    return { srv, url: `http://127.0.0.1:${(srv.address() as any).port}` };
  };
  // 1) 動いているリクエストは最後まで返す。そのあとで DB を閉じる
  { const { srv, url } = await mk(200); const order: string[] = [];
    const slow = fetch(`${url}/slow`).then(async (r) => { order.push(`slow:${await r.text()}`); });
    await new Promise((ok) => setTimeout(ok, 50));
    const stop = makeShutdown(srv, { graceMs: 3000, close: async () => { order.push('db-closed'); } });
    const done = stop(); assert.equal(stop(), done, '2 回呼ばれても 1 回だけ');
    await new Promise((ok) => setTimeout(ok, 30));
    await assert.rejects(() => fetch(`${url}/`), '新しい受付は止まっている');
    await Promise.all([slow, done]);
    assert.deepEqual(order, ['slow:done', 'db-closed']); }
  // 2) 時間までに終わらない接続は切って、終わる
  { const { srv, url } = await mk(5000); let closed = false; const t0 = Date.now();
    const slow = fetch(`${url}/slow`).then(() => 'ok', () => 'cut');
    await new Promise((ok) => setTimeout(ok, 50));
    await makeShutdown(srv, { graceMs: 150, close: async () => { closed = true; } })();
    assert.equal(await slow, 'cut'); assert.ok(closed); assert.ok(Date.now() - t0 < 2500); }
  // 3) DB を閉じるのに失敗しても、終わる
  { const { srv } = await mk(0); await makeShutdown(srv, { graceMs: 100, close: async () => { throw new Error('x'); } })(); }
});

test('本物の起動：PORT で待ち、/healthz が返り、SIGTERM で 10 秒以内に きれいに終わる（記録は 1 行の JSON）', async () => {
  const port = 18000 + Math.floor(Math.random() * 1500);
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', PORT: String(port), DATA_DIR: ':memory:', K_SERVICE: 'hoiku-test', LOG_FORMAT: 'json', COOKIE_SECURE: '1', AI_SAMPLE: '1', TASKS_SECRET: TASK_SECRET };
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server/main.ts', import.meta.url))], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  const exited = new Promise<number | null>((ok) => child.on('exit', (code) => ok(code)));
  try {
    const t0 = Date.now(); let up = false;
    while (Date.now() - t0 < 60_000 && !up) { try { up = (await fetch(`http://127.0.0.1:${port}/healthz`)).ok; } catch { await new Promise((ok) => setTimeout(ok, 200)); } }
    assert.ok(up, '起動した');
    assert.equal((await fetch(`http://127.0.0.1:${port}/tasks/cleanup`, { method: 'POST' })).status, 401);
    assert.equal((await fetch(`http://127.0.0.1:${port}/tasks/cleanup`, { method: 'POST', headers: { 'x-tasks-secret': TASK_SECRET } })).status, 200);
    const t1 = Date.now(); child.kill('SIGTERM');
    const code = await Promise.race([exited, new Promise<string>((ok) => setTimeout(() => ok('timeout'), 10_000))]);
    assert.equal(code, 0, `SIGTERM のあと きれいに終わる（${Date.now() - t1}ms）`);
    const lines = out.trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } });
    assert.ok(lines.every((l) => l && typeof l.severity === 'string' && typeof l.message === 'string'), '記録は どの行も JSON：' + out.slice(0, 300));
    assert.ok(lines.some((l) => /起動しました/.test(l.message)) && lines.some((l) => /後始末が終わりました/.test(l.message)));
    assert.ok(lines.some((l) => l.severity === 'ERROR' && /Cloud SQL の設定/.test(l.message)), 'Cloud Run の上で DB の設定がないときは、はっきり知らせる');
    assert.ok(!out.includes(TASK_SECRET));
  } finally { if (child.exitCode === null) child.kill('SIGKILL'); }
});
