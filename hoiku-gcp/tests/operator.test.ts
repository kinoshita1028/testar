// 運営者画面・利用量と原価・複数モデル（B08・E01・E02・E03）の確かめ。
// Google は にせの発行元、Gemini と OpenAI 互換は にせの AI サーバー（どちらも このテストの中で立てる）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { generateKeyPairSync, sign as signData, createHash } from 'node:crypto';
import { openDb, type Db } from '../server/db.ts';
import { fakeAi, makeAi, type Ai } from '../server/ai.ts';
import { createApp } from '../server/app.ts';
import { meteredAi, recordAi, canPremium } from '../server/usage.ts';
import { costOf, priceAt, imageQuota } from '../server/pricing.ts';
import { operatorEmails, operatorDevEnabled, usageCsv } from '../server/operator.ts';
import { seedDemo, DEMO_PASSWORD } from '../tools/seed.ts';

let db: Db; let app: ReturnType<typeof createApp>; let aiApp: ReturnType<typeof createApp>; let realAi: Ai;
let issuer: Server; let issuerUrl = ''; let aiMock: Server; let aiUrl = '';
const jars = new Map<string, string>();
const G_CLIENT = 'test-google-client';
const OP_MAIL = 'unei@unei.example', OTHER_MAIL = 'yoso@yoso.example';
const SECRET_TEXT = 'ひみつの相談ほんぶん-9f3a';

/* ---------- にせの Google（公開鍵と、コードを ID トークンに替える口） ---------- */
const kp = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...kp.publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
const b64 = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
const jwt = (claims: Record<string, unknown>) => { const head = `${b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' })}.${b64(claims)}`; return `${head}.${signData('RSA-SHA256', Buffer.from(head), kp.privateKey).toString('base64url')}`; };
const codes = new Map<string, { challenge: string; idToken: string }>();
function startIssuer(): Promise<void> {
  issuer = createServer((req, res) => {
    const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const path = new URL(req.url!, 'http://x').pathname;
    if (req.method === 'GET' && path === '/oauth2/v3/certs') return send(200, { keys: [jwk] });
    if (req.method === 'POST' && path === '/token') {
      let raw = ''; req.on('data', (d) => { raw += d; }); req.on('end', () => {
        const f = new URLSearchParams(raw); const c = codes.get(f.get('code') ?? ''); codes.delete(f.get('code') ?? '');
        if (!c || createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') !== c.challenge) return send(400, { error: 'invalid_grant' });
        send(200, { token_type: 'Bearer', access_token: 'unused', id_token: c.idToken });
      });
      return;
    }
    send(404, {});
  });
  return new Promise((r) => issuer.listen(0, '127.0.0.1', () => { issuerUrl = `http://127.0.0.1:${(issuer.address() as any).port}`; r(); }));
}

/* ---------- にせの AI サーバー（Gemini の generateContent と、OpenAI 互換の chat/completions） ---------- */
const aiHits: { path: string; headers: Record<string, any>; body: any }[] = [];
const aiCfg = { geminiUsage: true };
function startAiMock(): Promise<void> {
  aiMock = createServer((req, res) => {
    let raw = ''; req.on('data', (d) => { raw += d; }); req.on('end', () => {
      const u = new URL(req.url!, 'http://x'); const path = decodeURIComponent(u.pathname); const body = raw ? JSON.parse(raw) : {};
      aiHits.push({ path: path + u.search, headers: req.headers, body });
      const m = /^\/gem\/models\/([^:]+):(streamGenerateContent|generateContent)$/.exec(path);
      if (m) {
        if (req.headers['x-goog-api-key'] !== 'gem-key-SECRET') { res.writeHead(403, { 'content-type': 'application/json' }); return res.end('{}'); }
        const usage = aiCfg.geminiUsage ? { usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 300, thoughtsTokenCount: 50 } } : {};
        if (m[2] === 'streamGenerateContent') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'こん' }] } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: '（考え中）', thought: true }, { text: `にちは（${m[1]}）` }] } }], ...usage })}\n\n`);
          return res.end();
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: '{"fields":{"a":"1"},"unsure":[]}' }] } }], ...usage }));
      }
      if (path === '/oai/chat/completions') {
        if (req.headers.authorization !== 'Bearer oai-key-SECRET') { res.writeHead(401); return res.end('{}'); }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `やあ（${body.model}）` } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 40, completion_tokens: 8 } })}\n\ndata: [DONE]\n\n`);
        return res.end();
      }
      res.writeHead(404, { 'content-type': 'application/json' }); res.end('{}');
    });
  });
  return new Promise((r) => aiMock.listen(0, '127.0.0.1', () => { aiUrl = `http://127.0.0.1:${(aiMock.address() as any).port}`; r(); }));
}

const cookieOf = (r: Response, name: string) => (r.headers.getSetCookie?.() ?? []).map((x) => x.split(';')[0]!).find((x) => x.startsWith(name + '=') && x.length > name.length + 1) ?? '';
async function call(who: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = { 'x-hoiku': '1' }, on = app) {
  const h: Record<string, string> = { ...headers }; if (who) h.cookie = jars.get(who) ?? '';
  if (body !== undefined) h['content-type'] = 'application/json';
  return on.request(path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
const op = (method: string, path: string, body?: unknown) => call('op', method, '/operator/api' + path, body);
async function login(as: string, loginId: string, password = DEMO_PASSWORD, orgCode = 'mihon') {
  const r = await call(null, 'POST', '/api/login', { orgCode, loginId, password });
  if (r.status === 200) jars.set(as, cookieOf(r, 'hoiku_sid'));
  return r;
}
/** Google でのログインを通す（運営者の入口） */
async function opSso(email: string, extra: Record<string, unknown> = {}) {
  const st = await app.request('/operator/api/login/start'); assert.equal(st.status, 302);
  const q = new URL(st.headers.get('location')!).searchParams;
  assert.match(q.get('redirect_uri')!, /\/operator\/api\/login\/callback$/);
  const code = 'c-' + Math.random().toString(36).slice(2); const now = Math.floor(Date.now() / 1000);
  codes.set(code, { challenge: q.get('code_challenge')!, idToken: jwt({ iss: 'https://accounts.google.com', aud: G_CLIENT, sub: 's', email, email_verified: true, iat: now, exp: now + 600, nonce: q.get('nonce'), ...extra }) });
  const cb = await app.request(`/operator/api/login/callback?code=${code}&state=${encodeURIComponent(q.get('state')!)}`, { headers: { cookie: cookieOf(st, 'hoiku_op_sso') } });
  assert.equal(cb.status, 302);
  return { location: cb.headers.get('location')!, cookie: cookieOf(cb, 'hoiku_op'), raw: (cb.headers.getSetCookie?.() ?? []).join('\n') };
}
let mihon = '';
const userId = async (loginId: string) => (await db.one<{ id: string }>(`select u.id from users u join orgs o on o.id = u.org_id where o.code = 'mihon' and u.login_id = $1`, [loginId]))!.id;

before(async () => {
  await startIssuer(); await startAiMock();
  Object.assign(process.env, { GOOGLE_OAUTH_BASE: issuerUrl, GOOGLE_TOKEN_BASE: issuerUrl, GOOGLE_API_BASE: issuerUrl, LOGIN_GOOGLE_CLIENT_ID: G_CLIENT, LOGIN_GOOGLE_CLIENT_SECRET: 'test-secret', OPERATOR_EMAILS: `${OP_MAIL}, Second@Unei.Example` });
  delete process.env.OPERATOR_DEV; delete process.env.COOKIE_SECURE;
  db = await openDb({ dataDir: ':memory:' });
  await seedDemo(db, fakeAi());
  mihon = (await db.one<{ id: string }>(`select id from orgs where code = 'mihon'`))!.id;
  app = createApp({ db, ai: fakeAi(), now: () => new Date() });
  // 本物の AI の入口を、にせの AI サーバーに向けたもの（標準は Gemini、上位も Gemini の別モデル）
  realAi = makeAi({ GEMINI_API_KEY: 'gem-key-SECRET', GEMINI_BASE_URL: aiUrl + '/gem', GEMINI_MODEL_CHAT: 'std-model', GEMINI_MODEL_PREMIUM: 'pro-model', OPENAI_API_KEY: 'oai-key-SECRET', OPENAI_BASE_URL: aiUrl + '/oai', AI_PROVIDER: 'gemini' });
  aiApp = createApp({ db, ai: realAi, now: () => new Date() });
  for (const u of ['honbu', 'rijicho', 'encho']) assert.equal((await login(u, u)).status, 200);
  // 運営者に見えてはいけない本文を、相談として 1 つ入れておく
  const cv = await (await call('encho', 'POST', '/api/conversations', {})).json();
  await db.q(`insert into messages (org_id, conversation_id, role, content) values ($1,$2,'user',$3)`, [mihon, cv.conversation?.id ?? cv.id, SECRET_TEXT]);
  await db.q(`update conversations set title = $2 where id = $1`, [cv.conversation?.id ?? cv.id, SECRET_TEXT]);
});
after(async () => { await db.close(); await new Promise((r) => issuer.close(r)); await new Promise((r) => aiMock.close(r)); });

test('B08：入れるのは OPERATOR_EMAILS の Google アカウントだけ。許可外のメールは入れない', async () => {
  assert.deepEqual(operatorEmails(), [OP_MAIL, 'second@unei.example']);
  assert.deepEqual(await (await app.request('/operator/api/login/options')).json(), { google: true, dev: false, hasSession: false });
  assert.equal((await app.request('/operator/api/me')).status, 401);
  const no = await opSso(OTHER_MAIL);
  assert.equal(no.location, '/operator?e=denied'); assert.equal(no.cookie, '', '許可外のメールには、クッキーを出さない');
  const unverified = await opSso(OP_MAIL, { email_verified: false });
  assert.equal(unverified.location, '/operator?e=failed'); assert.equal(unverified.cookie, '');
  const ok = await opSso(OP_MAIL);
  assert.equal(ok.location, '/operator'); assert.ok(ok.cookie);
  assert.match(ok.raw, /hoiku_op=[^;]+;.*Path=\/operator/i); assert.match(ok.raw, /HttpOnly/i);
  jars.set('op', ok.cookie);
  assert.equal((await (await op('GET', '/me')).json()).email, OP_MAIL);
  // 断ったことも記録に残る（メールは伏せ字）
  const log = (await (await op('GET', '/log')).json()).log;
  assert.ok(log.some((l: any) => l.action === 'login_denied' && l.email === 'y***@yoso.example'));
  assert.ok(log.some((l: any) => l.action === 'login' && l.email === OP_MAIL));
  // 一覧から外すと、その場で入れなくなる
  const keep = process.env.OPERATOR_EMAILS; process.env.OPERATOR_EMAILS = 'second@unei.example';
  assert.equal((await op('GET', '/me')).status, 401);
  process.env.OPERATOR_EMAILS = keep;
  const again = await opSso(OP_MAIL); jars.set('op', again.cookie);
  // 一覧が空なら、入口そのものが ない
  process.env.OPERATOR_EMAILS = '';
  assert.equal((await app.request('/operator/api/login/start')).status, 404);
  process.env.OPERATOR_EMAILS = keep;
  // 画面は、法人の画面とは別のファイル
  const page = await app.request('/operator'); assert.equal(page.status, 200); assert.match(await page.text(), /operator\.js/);
});

test('B08：仮の入口は OPERATOR_DEV=1 のときだけ。COOKIE_SECURE=1（本番）では かならず無効', async () => {
  assert.equal((await call(null, 'POST', '/operator/api/login/dev', {})).status, 404, '設定がなければ、ない');
  process.env.OPERATOR_DEV = '1';
  try {
    assert.equal(operatorDevEnabled(), true);
    assert.equal((await call(null, 'POST', '/operator/api/login/dev', {}, {})).status, 403, 'x-hoiku がなければ断る');
    assert.equal((await call(null, 'POST', '/operator/api/login/dev', { email: OTHER_MAIL })).status, 403, '仮の入口でも、一覧にないメールは入れない');
    const r = await call(null, 'POST', '/operator/api/login/dev', { email: OP_MAIL }); assert.equal(r.status, 200); assert.ok(cookieOf(r, 'hoiku_op'));
    process.env.COOKIE_SECURE = '1';
    assert.equal(operatorDevEnabled(), false);
    assert.equal((await call(null, 'POST', '/operator/api/login/dev', { email: OP_MAIL })).status, 404, '本番では、仮の入口は ない');
    assert.equal((await (await app.request('/operator/api/login/options')).json()).dev, false);
    assert.equal(operatorDevEnabled({ OPERATOR_DEV: '1', DATABASE_URL: 'postgres://example.invalid/db' } as any), false, '本物のデータベースにつないでいるときも、ない');
    assert.equal(operatorDevEnabled({ OPERATOR_DEV: '1', DB_HOST: 'db.example.internal' } as any), false);
  } finally { delete process.env.OPERATOR_DEV; delete process.env.COOKIE_SECURE; }
});

test('B08：法人のセッションでは運営者の API に入れない。運営者のセッションでは法人の API に入れない', async () => {
  for (const who of ['honbu', 'rijicho', 'encho']) for (const p of ['/me', '/orgs', '/usage', '/prices', '/settings', '/log', '/usage.csv']) assert.equal((await call(who, 'GET', '/operator/api' + p)).status, 401, `${who} ${p}`);
  assert.equal((await call('rijicho', 'POST', '/operator/api/orgs', { code: 'x-kai', name: 'x' })).status, 401);
  // 法人のクッキーの値を、運営者のクッキーの名前で送っても入れない（逆も）
  const sid = jars.get('rijicho')!.split('=')[1]!, opTok = jars.get('op')!.split('=')[1]!;
  assert.equal((await app.request('/operator/api/orgs', { headers: { cookie: `hoiku_op=${sid}` } })).status, 401);
  for (const p of ['/api/me', '/api/conversations', '/api/documents', '/api/materials', '/api/users', '/api/usage']) {
    assert.equal((await call('op', 'GET', p)).status, 401, p);
    assert.equal((await app.request(p, { headers: { cookie: `hoiku_sid=${opTok}` } })).status, 401, p);
  }
  // 書き込みは x-hoiku が要る
  assert.equal((await call('op', 'PUT', '/operator/api/settings', { ai: {} }, {})).status, 403);
});

test('B08：運営者は、相談の本文・書類・資料・保存先の中身に届かない', async () => {
  // 読む口が ない
  for (const p of ['/conversations', '/messages', '/documents', '/materials', '/templates', '/blobs', '/storage', '/audit/conversations', `/orgs/${mihon}/conversations`, `/orgs/${mihon}`]) assert.equal((await op('GET', p)).status, 404, p);
  // ある口の返事のどこにも、本文が入っていない
  for (const p of ['/me', '/orgs', '/settings', '/prices', '/log', '/usage', '/usage?group=user', '/usage?group=nursery', '/usage?group=feature', '/usage?group=model', '/usage?group=day', '/usage.csv?group=user']) {
    const r = await op('GET', p); assert.equal(r.status, 200, p);
    const text = await r.text(); assert.ok(!text.includes(SECRET_TEXT), p);
    assert.ok(!text.includes('pw_hash') && !text.includes('gem-key-SECRET'), p);
  }
  // 運営者のプログラムは、本文のある表に問い合わせない
  const src = readFileSync(new URL('../server/operator.ts', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const t of ['messages', 'conversations', 'documents', 'materials', 'chunks', 'templates', 'blobs', 'connections']) assert.ok(!new RegExp(`\\b(from|join|into|update)\\s+${t}\\b`, 'i').test(src), t);
  assert.ok(!/storeFor|storage\.ts|consult\.ts|docs\.ts/.test(src));
});

test('B08：法人の作成・停止／再開・代表管理者のパスワード出し直し・法人ごとの設定。操作は記録に残る', async () => {
  assert.equal((await op('POST', '/orgs', { code: 'A', name: 'だめ' })).status, 400);
  assert.equal((await op('POST', '/orgs', { code: 'mihon', name: 'かぶり' })).status, 400);
  const made = await (await op('POST', '/orgs', { code: 'tsubomi-kai', name: 'つぼみ会（テスト）', ownerLogin: 'daihyo' })).json();
  assert.equal(made.owner.loginId, 'daihyo'); assert.match(made.owner.initialPassword, /^[a-z0-9]{4}-[a-z0-9]{4}$/);
  assert.equal((await login('daihyo', 'daihyo', made.owner.initialPassword, 'tsubomi-kai')).status, 200);
  const m = await (await call('daihyo', 'GET', '/api/me')).json();
  assert.equal(m.user.mustChange, true); assert.equal(m.user.isOwner, true); assert.equal(m.org.name, 'つぼみ会（テスト）');
  const list = (await (await op('GET', '/orgs')).json()).orgs;
  assert.ok(list.some((o: any) => o.code === 'tsubomi-kai' && o.accounts === 1 && o.ownerLogin === 'daihyo' && !o.stoppedAt));
  // 停止：使っている人は切れ、入れなくなる。データは残る
  const id = made.org.id;
  assert.equal((await op('PUT', `/orgs/${id}`, { stopped: true })).status, 200);
  assert.equal((await call('daihyo', 'GET', '/api/me')).status, 401);
  const stopped = await login('daihyo', 'daihyo', made.owner.initialPassword, 'tsubomi-kai');
  assert.equal(stopped.status, 403); assert.equal((await stopped.json()).error.code, 'ORG_STOPPED');
  assert.equal((await call('rijicho', 'GET', '/api/me')).status, 200, 'ほかの法人には関係ない');
  assert.equal((await op('PUT', `/orgs/${id}`, { stopped: false })).status, 200);
  assert.equal((await login('daihyo', 'daihyo', made.owner.initialPassword, 'tsubomi-kai')).status, 200);
  // パスワードの出し直し：前のものは使えない
  await db.q('update users set can_audit = true where org_id = $1', [id]);
  const reset = await (await op('POST', `/orgs/${id}/owner-reset`)).json();
  // 出し直すと、「相談履歴を読める権限」は外れ、本部の人のホームに知らせが出る（運営者が そのまま本文を読めないように）
  assert.equal((await db.one('select count(*)::int as n from users where org_id = $1 and can_audit', [id])).n, 0);
  assert.equal((await db.one(`select count(*)::int as n from notices where org_id = $1 and title like '運営者が%'`, [id])).n, 1);
  assert.equal((await login('x', 'daihyo', made.owner.initialPassword, 'tsubomi-kai')).status, 401);
  assert.equal((await login('daihyo', 'daihyo', reset.owner.initialPassword, 'tsubomi-kai')).status, 200);
  // 法人ごとの設定
  assert.equal((await op('PUT', `/orgs/${id}`, { ai: { chat: 'だめな 名前' } })).status, 400);
  assert.equal((await op('PUT', `/orgs/${id}`, { ai: { imageMonthlyLimit: -1 } })).status, 400);
  const set = await (await op('PUT', `/orgs/${id}`, { ai: { chat: 'gemini:org-model', premiumAllowed: false, imageMonthlyLimit: 20, showCost: true } })).json();
  assert.deepEqual(set.org.ai, { chat: 'gemini:org-model', premiumAllowed: false, imageMonthlyLimit: 20, showCost: true });
  assert.equal((await op('PUT', '/orgs/00000000-0000-4000-8000-000000000000', { stopped: true })).status, 404);
  // 記録：パスワードは残さない
  const log = JSON.stringify((await (await op('GET', '/log')).json()).log);
  for (const a of ['org_create', 'org_update', 'owner_reset']) assert.ok(log.includes(a), a);
  assert.ok(!log.includes(made.owner.initialPassword) && !log.includes(reset.owner.initialPassword));
  // 法人の側の記録にも「運営者が止めた・出し直した」が残る
  const al = await db.q(`select action from audit_log where org_id = $1`, [id]);
  for (const a of ['operator_org_stop', 'operator_org_resume', 'operator_password_reset']) assert.ok(al.some((x: any) => x.action === a), a);
});

test('E03：運営者だけの設定（上位モデルの可否など）は、本部の API からは変えられない', async () => {
  await op('PUT', `/orgs/${mihon}`, { ai: { premiumAllowed: false } });
  const r = await call('rijicho', 'PUT', '/api/settings', { ai: { premiumAllowed: true, showCost: true, chat: 'x' }, unlockAll: true });
  assert.equal(r.status, 200);
  const o = await db.one<{ settings: any; op_settings: any }>('select settings, op_settings from orgs where id = $1', [mihon]);
  assert.equal(o!.op_settings.premiumAllowed, false); assert.equal(o!.settings.ai, undefined);
  await op('PUT', `/orgs/${mihon}`, { ai: { premiumAllowed: true } });
});

test('E01：原価の計算。記録の時点の単価で確定し、あとで単価を変えても過去は変わらない', async () => {
  assert.equal(costOf({ inPerM: 2, outPerM: 8, perImage: 0.04 }, { inTokens: 1_000_000, outTokens: 500_000, images: 3 }), 6.12);
  assert.equal(costOf({ inPerM: 0.3, outPerM: 2.5, perImage: 0 }, { inTokens: 1200, outTokens: 350 }), 0.001235);
  // 単価が無いあいだ：回数とトークンは残り、原価は空
  await recordAi(db, { orgId: mihon, feature: 'consult', provider: 'gemini', model: 'cost-model', inTokens: 1000, outTokens: 1000, ok: true });
  const a = await db.one<any>(`select cost, currency, price_id from ai_usage where model = 'cost-model'`);
  assert.equal(a.cost, null); assert.equal(a.currency, '');
  // 単価を足す（きのうから）。入力のまちがいは断る
  assert.equal((await op('POST', '/prices', { provider: 'gemini', model: 'cost-model', inPerM: -1, outPerM: 1, currency: 'USD', effectiveFrom: '2026-01-01' })).status, 400);
  assert.equal((await op('POST', '/prices', { provider: 'gemini', model: 'cost-model', inPerM: 1, outPerM: 1, currency: 'ドル', effectiveFrom: '2026-01-01' })).status, 400);
  assert.equal((await op('POST', '/prices', { provider: 'gemini', model: 'cost-model', inPerM: 1, outPerM: 1, currency: 'USD', effectiveFrom: '2026-02-31' })).status, 400);
  const p1 = await op('POST', '/prices', { provider: 'gemini', model: 'cost-model', inPerM: 1, outPerM: 4, perImage: 0.05, currency: 'USD', effectiveFrom: '2020-01-01' });
  assert.equal(p1.status, 200);
  await recordAi(db, { orgId: mihon, feature: 'consult', provider: 'gemini', model: 'cost-model', inTokens: 2_000_000, outTokens: 1_000_000, ok: true });
  await recordAi(db, { orgId: mihon, feature: 'image', provider: 'gemini', model: 'cost-model', images: 2, ok: true });
  const rows = await db.q<any>(`select cost::float8 as cost, currency, price_id from ai_usage where model = 'cost-model' order by id`);
  assert.equal(rows[1].cost, 6); assert.equal(rows[1].currency, 'USD'); assert.ok(rows[1].price_id);
  assert.equal(rows[2].cost, 0.1);
  // 適用開始日：先の日付の単価は、まだ効かない。きょうからの単価は、これからの記録にだけ効く
  await op('POST', '/prices', { provider: 'gemini', model: 'cost-model', inPerM: 100, outPerM: 100, currency: 'USD', effectiveFrom: '2999-01-01' });
  assert.equal((await priceAt(db, 'gemini', 'cost-model'))!.inPerM, 1);
  assert.equal((await priceAt(db, 'gemini', 'cost-model', new Date('2999-06-01T00:00:00Z')))!.inPerM, 100);
  assert.equal(await priceAt(db, 'gemini', 'cost-model', new Date('2019-06-01T00:00:00Z')), null);
  assert.equal(await priceAt(db, 'openai', 'cost-model'), null, '提供元がちがえば別の単価');
  const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  await op('POST', '/prices', { provider: 'gemini', model: 'cost-model', inPerM: 10, outPerM: 40, currency: 'USD', effectiveFrom: today });
  await recordAi(db, { orgId: mihon, feature: 'consult', provider: 'gemini', model: 'cost-model', inTokens: 1_000_000, ok: true });
  const after2 = await db.q<any>(`select cost::float8 as cost from ai_usage where model = 'cost-model' order by id`);
  assert.deepEqual(after2.map((r: any) => r.cost), [null, 6, 0.1, 10], '過去の原価は変わらない');
  // 単価なしだった記録にだけ、その日に効いていた単価を当てる
  const rc = await (await op('POST', '/usage/recost')).json();
  assert.ok(rc.updated >= 1);
  const after3 = await db.q<any>(`select cost::float8 as cost from ai_usage where model = 'cost-model' order by id`);
  assert.deepEqual(after3.map((r: any) => r.cost), [0.05, 6, 0.1, 10]);
  // 使われた単価は消せない。使われていない単価（先の日付）は消せる
  const prices = (await (await op('GET', '/prices')).json()).prices;
  assert.equal((await op('DELETE', `/prices/${rows[1].price_id}`)).status, 400);
  assert.equal((await op('DELETE', `/prices/${prices.find((p: any) => p.effectiveFrom === '2999-01-01').id}`)).status, 200);
});

test('E01：集計（法人／園／アカウント／機能／モデル／日）と CSV', async () => {
  const encho = await userId('encho'); const nursery = (await db.one<any>('select nursery_id from users where id = $1', [encho])).nursery_id;
  await recordAi(db, { orgId: mihon, nurseryId: nursery, userId: encho, feature: 'docs_draft', provider: 'gemini', model: 'cost-model', inTokens: 500_000, outTokens: 0, ms: 2000, ok: true });
  await recordAi(db, { orgId: mihon, nurseryId: nursery, userId: encho, feature: 'docs_draft', provider: 'gemini', model: 'cost-model', ms: 4000, ok: false, error: 'AI_BUSY' });
  const by = async (group: string, extra = '') => (await (await op('GET', `/usage?group=${group}${extra}`)).json());
  const org = await by('org'); const row = org.rows.find((r: any) => r.label === 'みほん福祉会（デモ）');
  assert.ok(row && row.calls >= 6); assert.equal(org.total.calls, org.rows.reduce((a: number, r: any) => a + r.calls, 0));
  const feat = await by('feature', `&orgId=${mihon}`); const draft = feat.rows.find((r: any) => r.label === 'docs_draft');
  assert.deepEqual([draft.calls, draft.errors, draft.tokensIn, draft.avgMs, draft.cost, draft.currency], [2, 1, 500000, 3000, 5, 'USD']);
  const user = await by('user'); assert.ok(user.rows.some((r: any) => r.label === 'encho' && r.calls === 2));
  assert.ok(!JSON.stringify(user).includes('みほん 園長'), '人の名前は出さない（ログインID だけ）');
  const nur = await by('nursery'); assert.ok(nur.rows.some((r: any) => r.calls === 2 && r.sub === 'みほん福祉会（デモ）'));
  const model = await by('model'); assert.ok(model.rows.some((r: any) => r.label === 'gemini / cost-model' && r.sub === 'standard'));
  const day = await by('day'); assert.equal(day.rows.length, 1); assert.match(day.rows[0].key, /^\d{4}-\d{2}-\d{2}$/); assert.deepEqual(day.daily, day.rows);
  // 期間の外は入らない。ほかの法人でしぼると 0
  assert.equal((await by('org', '&from=2020-01-01&to=2020-01-31')).total.calls, 0);
  assert.equal((await by('org', '&orgId=00000000-0000-4000-8000-000000000000')).total.calls, 0);
  // CSV
  const r = await op('GET', `/usage.csv?group=feature&orgId=${mihon}`);
  assert.match(r.headers.get('content-type')!, /text\/csv/); assert.match(r.headers.get('content-disposition')!, /attachment; filename="hoiku-usage-feature-/);
  const bytes = Buffer.from(await r.arrayBuffer()); assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'Excel 用に BOM つき');
  const csv = bytes.subarray(3).toString('utf8'); assert.ok(csv.startsWith('期間,'));
  const lines = csv.trim().split('\r\n');
  assert.equal(lines[1], '機能,補足,回数,エラー数,入力トークン,出力トークン,画像の枚数,平均の時間（ミリ秒）,原価,通貨,単価なしの回数,トークンが概算の回数');
  assert.ok(lines.includes('docs_draft,,2,1,500000,0,0,3000,5,USD,0,0'));
  assert.match(lines.at(-1)!, /^合計,,/);
  // 式として動く文字は、そのまま出さない
  const evil = usageCsv({ from: 'a', to: 'b', group: 'org', orgId: null }, { rows: [{ key: 'k', label: '=cmd|x', sub: 'a,"b"', calls: 1, errors: 0, tokensIn: 0, tokensOut: 0, images: 0, avgMs: 0, cost: 0, currency: '', currencies: 0, unpriced: 0, estimated: 0 }], total: { key: '', label: '合計', sub: '', calls: 1, errors: 0, tokensIn: 0, tokensOut: 0, images: 0, avgMs: 0, cost: 0, currency: '', currencies: 0, unpriced: 0, estimated: 0 } });
  assert.ok(evil.includes(`'=cmd|x,"a,""b"""`));
});

test('E01：本部の「利用のようす」には自分の法人の回数だけ。原価の目安は、運営者が「見せる」にしたときだけ', async () => {
  assert.equal((await call('encho', 'GET', '/api/usage/ai')).status, 403);
  const a = await (await call('rijicho', 'GET', '/api/usage/ai')).json();
  assert.equal(a.showCost, false); assert.ok(a.calls >= 6); assert.equal(a.cost, undefined); assert.ok(a.features.every((f: any) => f.cost === undefined));
  await op('PUT', `/orgs/${mihon}`, { ai: { showCost: true, imageMonthlyLimit: 5 } });
  const b = await (await call('rijicho', 'GET', '/api/usage/ai')).json();
  assert.equal(b.showCost, true); assert.ok(b.cost > 0); assert.equal(b.currency, 'USD');
  assert.deepEqual(b.images, { limit: 5, used: 2, left: 3 });
  // ほかの法人の分は入らない
  await db.q(`update users set must_change = false where login_id = 'daihyo'`);
  const d = await (await call('daihyo', 'GET', '/api/usage/ai')).json();
  assert.equal(d.calls, 0);
  assert.deepEqual(await imageQuota(db, { orgId: mihon, orgSettings: {} }), { limit: null, used: 2, left: null });
  await op('PUT', `/orgs/${mihon}`, { ai: { showCost: false, imageMonthlyLimit: null } });
});

test('E02：Gemini（generateContent の REST）で、相談（少しずつ流す）・下書き・画像入力。トークン数は返事から取って記録する', async () => {
  aiHits.length = 0;
  const me = { orgId: mihon, id: await userId('encho'), nurseryId: null, tier: 'standard' };
  const pieces: string[] = [];
  const r = await meteredAi({ db, ai: realAi }, me, 'consult').chatStream([{ role: 'system', content: 'きまり' }, { role: 'user', content: 'まえの質問' }, { role: 'assistant', content: 'まえの答え' },
    { role: 'user', content: 'この写真は？', images: [{ mime: 'image/png', data: 'AAAA' }] }], (t) => pieces.push(t));
  assert.equal(r.text, 'こんにちは（std-model）'); assert.deepEqual(pieces, ['こん', 'にちは（std-model）'], '考え中の部分は流さない');
  assert.deepEqual([r.provider, r.model, r.usage.in, r.usage.out, r.usage.estimated], ['gemini', 'std-model', 1200, 350, undefined]);
  const hit = aiHits[0]!;
  assert.equal(hit.path, '/gem/models/std-model:streamGenerateContent?alt=sse'); assert.ok(!hit.path.includes('gem-key'), '鍵は URL に付けない');
  assert.deepEqual(hit.body.systemInstruction, { parts: [{ text: 'きまり' }] });
  assert.deepEqual(hit.body.contents.map((c: any) => c.role), ['user', 'model', 'user']);
  assert.deepEqual(hit.body.contents[2].parts, [{ text: 'この写真は？' }, { inlineData: { mimeType: 'image/png', data: 'AAAA' } }]);
  // 下書き（JSON）
  const j = await meteredAi({ db, ai: realAi }, me, 'docs_draft').json([{ role: 'user', content: 'x' }]);
  assert.deepEqual(j.data, { fields: { a: '1' }, unsure: [] });
  assert.equal(aiHits[1]!.path, '/gem/models/std-model:generateContent'); assert.equal(aiHits[1]!.body.generationConfig.responseMimeType, 'application/json');
  // 記録：提供元・モデル・トークン。本文は入っていない
  const rec = await db.q<any>(`select * from ai_usage where model = 'std-model' order by id`);
  assert.deepEqual(rec.map((x: any) => [x.feature, x.provider, x.tier, x.tokens_in, x.tokens_out, x.ok, x.estimated]), [['consult', 'gemini', 'standard', 1200, 350, true, false], ['docs_draft', 'gemini', 'standard', 1200, 350, true, false]]);
  assert.ok(!JSON.stringify(rec).includes('この写真は'));
  // 提供元がトークン数を返さないとき：概算と分かる印が付く
  aiCfg.geminiUsage = false;
  const e = await meteredAi({ db, ai: realAi }, me, 'consult').chatStream([{ role: 'user', content: 'あいうえおかきくけこ' }], () => {});
  aiCfg.geminiUsage = true;
  assert.equal(e.usage.estimated, true); assert.ok(e.usage.in > 0 && e.usage.out > 0);
  assert.equal((await db.one<any>(`select estimated from ai_usage where model = 'std-model' order by id desc limit 1`)).estimated, true);
  // 失敗も記録する（鍵がちがう）。エラーは種類の名前だけ
  const badAi = makeAi({ GEMINI_API_KEY: 'wrong', GEMINI_BASE_URL: aiUrl + '/gem', AI_MODEL_CHAT: 'bad-model' });
  await assert.rejects(() => meteredAi({ db, ai: badAi }, me, 'consult').chatStream([{ role: 'user', content: 'x' }], () => {}), (x: any) => x.code === 'AI_KEY');
  assert.deepEqual(await db.one<any>(`select ok, error, provider from ai_usage where model = 'bad-model'`), { ok: false, error: 'AI_KEY', provider: 'gemini' });
});

test('E02：提供元の差し替え。OpenAI 互換も同じ入口で動き、モデルの追加は設定だけ（運営者の画面から）', async () => {
  aiHits.length = 0;
  const me = { orgId: mihon, id: null, tier: 'standard' };
  const d0 = realAi.describe!();
  assert.deepEqual(d0.providers, { openai: true, gemini: true }); assert.equal(d0.defaultProvider, 'gemini'); assert.ok(!JSON.stringify(d0).includes('SECRET'));
  // 運営者が標準モデルを、別の提供元の新しいモデルに変える
  const opAi = async (m: string, p: string, body?: unknown) => call('op', m, '/operator/api' + p, body, { 'x-hoiku': '1' }, aiApp);
  assert.equal((await opAi('PUT', '/settings', { ai: { chat: 'openai:new model' } })).status, 400);
  const s = await (await opAi('PUT', '/settings', { ai: { chat: 'openai:brand-new-model', premium: '' } })).json();
  assert.equal(s.ai.chat, 'openai:brand-new-model'); assert.equal(s.now.models.chat, 'openai:brand-new-model'); assert.equal(s.now.models.premium, 'gemini:pro-model', '空の欄は環境変数のまま');
  const r = await meteredAi({ db, ai: realAi }, me, 'consult').chatStream([{ role: 'user', content: 'やあ', images: [{ mime: 'image/jpeg', data: 'BBBB' }] }], () => {});
  assert.deepEqual([r.text, r.provider, r.model, r.usage.in, r.usage.out], ['やあ（brand-new-model）', 'openai', 'brand-new-model', 40, 8]);
  assert.equal(aiHits[0]!.path, '/oai/chat/completions');
  assert.deepEqual(aiHits[0]!.body.messages[0].content, [{ type: 'text', text: 'やあ' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,BBBB' } }]);
  // 法人ごとの標準モデル（運営者が決める）は、全体の設定より優先
  const orgMe = { ...me, orgSettings: { ai: { chat: 'gemini:org-model' } } };
  assert.equal((await meteredAi({ db, ai: realAi }, orgMe, 'consult').chatStream([{ role: 'user', content: 'x' }], () => {})).model, 'org-model');
  // もとに戻す（空にすると環境変数のまま）
  const back = await (await opAi('PUT', '/settings', { ai: {} })).json();
  assert.equal(back.now.models.chat, 'gemini:std-model');
  assert.ok((await (await op('GET', '/log')).json()).log.some((l: any) => l.action === 'ai_settings'));
});

test('E03：上位モデルは、本部が指定したアカウントだけ。サーバーで確かめる（画面の指定だけでは上がらない）', async () => {
  const std = { orgId: mihon, id: null, tier: 'standard', orgSettings: {} }, prem = { ...std, tier: 'premium' };
  const ask = async (who: any, want?: unknown) => { const r = await meteredAi({ db, ai: realAi }, who, 'consult', want).chatStream([{ role: 'user', content: 'x' }], () => {}); return r.model; };
  assert.equal(await ask(std), 'std-model'); assert.equal(await ask(std, 'premium'), 'std-model', '権限のない人が「高性能」と送っても標準');
  assert.equal(await ask(prem), 'pro-model'); assert.equal(await ask(prem, 'premium'), 'pro-model'); assert.equal(await ask(prem, 'standard'), 'std-model', '標準に下げることはできる');
  assert.equal(await ask({ ...prem, orgSettings: { ai: { premiumAllowed: false } } }, 'premium'), 'std-model', '運営者が法人に止めていれば標準');
  assert.equal(canPremium(prem), true); assert.equal(canPremium(std), false);
  assert.equal((await db.one<any>(`select tier from ai_usage where model = 'pro-model' order by id desc limit 1`)).tier, 'premium');

  // 画面の API でも同じ：相談で model を送る
  const consult = async (who: string, model: string) => {
    const cv = await (await call(who, 'POST', '/api/conversations', {}, { 'x-hoiku': '1' }, aiApp)).json(); const id = cv.conversation?.id ?? cv.id;
    const r = await call(who, 'POST', `/api/conversations/${id}/messages`, { text: 'こんにちは', model }, { 'x-hoiku': '1' }, aiApp);
    assert.equal(r.status, 200); const t = await r.text(); assert.match(t, /event: done/, t.slice(0, 300));
    return (await db.one<any>(`select model, tier from ai_usage where user_id = $1 and feature = 'consult' order by id desc limit 1`, [await userId(who)]));
  };
  assert.equal((await (await call('encho', 'GET', '/api/me')).json()).aiPremium, false);
  assert.deepEqual(await consult('encho', 'premium'), { model: 'std-model', tier: 'standard' });
  // 本部が encho を「上位モデルを使える」にする（園長からはできない）
  const users = (await (await call('rijicho', 'GET', '/api/users')).json()).users; const u = users.find((x: any) => x.login_id === 'encho');
  assert.equal((await call('rijicho', 'PUT', `/api/users/${u.id}`, { name: u.name, role: u.role, nurseryId: u.nursery_id, tier: 'premium' })).status, 200);
  assert.equal((await login('encho', 'encho')).status, 200);
  assert.equal((await (await call('encho', 'GET', '/api/me')).json()).aiPremium, true);
  assert.deepEqual(await consult('encho', 'premium'), { model: 'pro-model', tier: 'premium' });
  assert.deepEqual(await consult('encho', 'standard'), { model: 'std-model', tier: 'standard' });
  // 運営者が この法人の上位モデルを止めると、指定があっても標準。画面にも出ない
  await op('PUT', `/orgs/${mihon}`, { ai: { premiumAllowed: false } });
  assert.equal((await (await call('encho', 'GET', '/api/me')).json()).aiPremium, false);
  assert.deepEqual(await consult('encho', 'premium'), { model: 'std-model', tier: 'standard' });
  await op('PUT', `/orgs/${mihon}`, { ai: { premiumAllowed: true } });
});
