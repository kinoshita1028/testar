// アカウントの確かめ：4 つの入り方、共有アカウント、止める・消す、機能ごとの権限。
// Google／Microsoft は、にせの発行元サーバー（このテストの中で立てる）で確かめる。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { generateKeyPairSync, sign as signData, createHash, type KeyObject } from 'node:crypto';
import { openDb, type Db } from '../server/db.ts';
import { fakeAi } from '../server/ai.ts';
import { createApp } from '../server/app.ts';
import { hashPassword } from '../server/auth.ts';
import { forgetJwks } from '../server/oidc.ts';
import { seedDemo, DEMO_PASSWORD } from '../tools/seed.ts';

let db: Db; let app: ReturnType<typeof createApp>; let issuer: Server; let issuerUrl = '';
const jars = new Map<string, string>();
const G_CLIENT = 'test-google-client', M_CLIENT = 'test-ms-client';
const TENANT = '11111111-2222-4333-8444-555555555555', CONSUMER = '9188040d-6c67-4c5b-b112-36a304b66dad';

/* ---------- にせの発行元（公開鍵の一覧と、コードを ID トークンに替える口だけ） ---------- */
const keyOf = (kid: string) => { const k = generateKeyPairSync('rsa', { modulusLength: 2048 }); return { kid, priv: k.privateKey, jwk: { ...k.publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' } }; };
const good = keyOf('k1'), stranger = keyOf('k1');   // stranger：同じ番号を名のる、よその鍵
const b64 = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
function jwt(claims: Record<string, unknown>, opts: { key?: KeyObject; alg?: string; kid?: string } = {}): string {
  const head = `${b64({ alg: opts.alg ?? 'RS256', kid: opts.kid ?? 'k1', typ: 'JWT' })}.${b64(claims)}`;
  return `${head}.${opts.alg === 'none' ? '' : signData('RSA-SHA256', Buffer.from(head), opts.key ?? good.priv).toString('base64url')}`;
}
const codes = new Map<string, { challenge: string; redirectUri: string; clientId: string; idToken: string }>();
let tokenCalls = 0;
function startIssuer(): Promise<void> {
  issuer = createServer((req, res) => {
    const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const path = new URL(req.url!, 'http://x').pathname;
    if (req.method === 'GET' && (path === '/oauth2/v3/certs' || path === '/common/discovery/v2.0/keys')) return send(200, { keys: [path.startsWith('/common') ? { ...good.jwk, issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0' } : good.jwk] });
    if (req.method === 'POST' && (path === '/token' || path === '/common/oauth2/v2.0/token')) {
      let raw = ''; req.on('data', (d) => { raw += d; }); req.on('end', () => {
        tokenCalls++;
        const f = new URLSearchParams(raw); const c = codes.get(f.get('code') ?? ''); codes.delete(f.get('code') ?? '');
        const pkceOk = !!c && createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') === c.challenge;
        if (!c || !pkceOk || f.get('redirect_uri') !== c.redirectUri || f.get('client_id') !== c.clientId || f.get('grant_type') !== 'authorization_code' || !f.get('client_secret')) return send(400, { error: 'invalid_grant' });
        send(200, { token_type: 'Bearer', access_token: 'unused', id_token: c.idToken });
      });
      return;
    }
    send(404, {});
  });
  return new Promise((r) => issuer.listen(0, '127.0.0.1', () => { issuerUrl = `http://127.0.0.1:${(issuer.address() as any).port}`; r(); }));
}

async function call(who: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = { 'x-hoiku': '1' }) {
  const h: Record<string, string> = { ...headers }; if (who) h.cookie = jars.get(who)!;
  if (body !== undefined) h['content-type'] = 'application/json';
  return app.request(path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
const cookieOf = (r: Response, name: string) => (r.headers.getSetCookie?.() ?? []).map((x) => x.split(';')[0]!).find((x) => x.startsWith(name + '=') && x.length > name.length + 1) ?? '';
async function login(as: string, body: Record<string, unknown>) {
  const r = await call(null, 'POST', '/api/login', body);
  if (r.status === 200) jars.set(as, cookieOf(r, 'hoiku_sid'));
  return r.status;
}
const byId = (as: string, loginId: string, password = DEMO_PASSWORD, orgCode = 'mihon') => login(as, { orgCode, loginId, password });
const me = async (who: string) => { const r = await call(who, 'GET', '/api/me'); return r.status === 200 ? await r.json() : null; };
const now = () => Math.floor(Date.now() / 1000);

/** Google／Microsoft でログインを、はじめから終わりまで通す。戻り先（Location）と、入れたときのクッキーを返す。 */
async function sso(p: 'google' | 'microsoft', claims: Record<string, unknown>, o: { as?: string; key?: KeyObject; alg?: string; kid?: string; noCookie?: boolean; tamper?: (v: { state: string; nonce: string }) => void; raw?: (v: { nonce: string }) => string } = {}) {
  const st = await app.request(`/api/login/${p}/start`); assert.equal(st.status, 302);
  const to = new URL(st.headers.get('location')!); const q = to.searchParams;
  assert.equal(to.origin, issuerUrl); assert.equal(q.get('response_type'), 'code'); assert.equal(q.get('code_challenge_method'), 'S256'); assert.match(q.get('scope')!, /openid/); assert.ok(q.get('nonce'));
  const v = { state: q.get('state')!, nonce: q.get('nonce')! }; o.tamper?.(v);
  const base = p === 'google'
    ? { iss: 'https://accounts.google.com', aud: G_CLIENT, sub: 's-1', email_verified: true }
    : { iss: `https://login.microsoftonline.com/${TENANT}/v2.0`, aud: M_CLIENT, sub: 's-2', tid: TENANT };
  const code = 'code-' + Math.random().toString(36).slice(2);
  const idToken = o.raw ? o.raw(v) : jwt({ ...base, iat: now(), exp: now() + 600, nonce: v.nonce, ...claims }, o);
  codes.set(code, { challenge: q.get('code_challenge')!, redirectUri: q.get('redirect_uri')!, clientId: q.get('client_id')!, idToken });
  const cb = await app.request(`/api/login/${p}/callback?code=${code}&state=${encodeURIComponent(v.state)}`, { headers: o.noCookie ? {} : { cookie: cookieOf(st, 'hoiku_sso') } });
  assert.equal(cb.status, 302);
  const sid = cookieOf(cb, 'hoiku_sid'); if (sid && o.as) jars.set(o.as, sid);
  return { location: cb.headers.get('location')!, sid, state: v.state, sso: cookieOf(st, 'hoiku_sso'), code };
}

let betsuNursery = '';
before(async () => {
  await startIssuer();
  Object.assign(process.env, { GOOGLE_OAUTH_BASE: issuerUrl, GOOGLE_TOKEN_BASE: issuerUrl, GOOGLE_API_BASE: issuerUrl, MS_LOGIN_BASE: issuerUrl });
  db = await openDb({ dataDir: ':memory:' });
  await seedDemo(db, fakeAi());
  const o = await db.one(`insert into orgs (code, name) values ('betsu', 'べつの法人（テスト）') returning id`);
  const n = await db.one(`insert into nurseries (org_id, name) values ($1, 'べつの園') returning id`, [o.id]); betsuNursery = n.id;
  await db.q(`insert into users (org_id, login_id, name, role, nursery_id, pw_hash, must_change, email) values ($1, 'hana', 'べつの はな', 'director', $2, $3, false, 'hana@betsu.example')`, [o.id, n.id, await hashPassword(DEMO_PASSWORD)]);
  app = createApp({ db, ai: fakeAi(), now: () => new Date() });
  for (const u of ['honbu', 'rijicho', 'encho', 'encho2', 'hana', 'shunin']) assert.equal(await byId(u, u), 200);
});
after(async () => { await db.close(); await new Promise((r) => issuer.close(r)); });

test('入り方 1：法人コード＋ID＋パスワード。共有アカウントは「○○園 職員」と出る', async () => {
  assert.equal(await byId('staff1', 'staff1'), 200);
  const m = await me('staff1');
  assert.equal(m.user.name, 'みほん第一保育園 職員'); assert.equal(m.user.isShared, true); assert.equal(m.user.role, 'staff'); assert.equal(m.user.mustChange, false);
  assert.equal(await byId('shunin1', 'shunin1'), 200);
  assert.equal((await me('shunin1')).user.name, 'みほん第一保育園 主任');
  assert.equal(await byId('x', 'staff1', 'wrong-password'), 401);
  assert.equal(await byId('x', 'staff1', DEMO_PASSWORD, 'betsu'), 401, 'ほかの法人コードでは入れない');
});

test('入り方 2：メールアドレス＋パスワード（法人コードなし）。知らないメール・ちがうパスワードは同じ答え。続けてまちがえると止まる', async () => {
  assert.equal(await login('honbu-mail', { email: 'Honbu@Mihon.Example', password: DEMO_PASSWORD }), 200);
  assert.equal((await me('honbu-mail')).user.loginId, 'honbu');
  assert.equal(await login('x', { email: 'honbu@mihon.example', password: 'wrong-password' }), 401);
  assert.equal(await login('x', { email: 'nobody@mihon.example', password: DEMO_PASSWORD }), 401);
  assert.equal(await login('x', { email: 'not-a-mail', password: DEMO_PASSWORD }), 401);
  // ほかの法人のメールは、その法人のアカウントにだけ入る（こちらの法人のものは何も見えない）
  assert.equal(await login('betsu', { email: 'hana@betsu.example', password: DEMO_PASSWORD }), 200);
  const b = await me('betsu'); assert.equal(b.org.code, 'betsu');
  assert.equal((await (await call('betsu', 'GET', '/api/users')).json()).users.length, 1);
  // 止めた人は、メールでも入れない
  await db.q(`update users set email = 'sora@mihon.example' where login_id = 'sora'`); await db.q(`update users set status = 'stopped' where login_id = 'sora'`);
  assert.equal(await login('x', { email: 'sora@mihon.example', password: DEMO_PASSWORD }), 401);
  await db.q(`update users set status = 'active' where login_id = 'sora'`);
  for (let i = 0; i < 4; i++) assert.equal(await login('x', { email: 'sora@mihon.example', password: 'wrong-' + i }), 401);   // 止めていたときの 1 回と合わせて 5 回
  assert.equal(await login('x', { email: 'sora@mihon.example', password: DEMO_PASSWORD }), 429);
});

test('入り方 3・4：鍵がないときはボタンを出さず、入口も ない', async () => {
  assert.deepEqual(await (await app.request('/api/login/options')).json(), { google: false, microsoft: false });
  assert.equal((await app.request('/api/login/google/start')).status, 404);
  assert.equal((await app.request('/api/login/microsoft/callback?code=x&state=y')).status, 404);
  assert.equal((await app.request('/api/login/github/start')).status, 404);
  Object.assign(process.env, { LOGIN_GOOGLE_CLIENT_ID: G_CLIENT, LOGIN_GOOGLE_CLIENT_SECRET: 'g-secret-for-test', LOGIN_MS_CLIENT_ID: M_CLIENT, LOGIN_MS_CLIENT_SECRET: 'm-secret-for-test' });
  assert.deepEqual(await (await app.request('/api/login/options')).json(), { google: true, microsoft: true });
});

test('入り方 3：Google でログイン。登録済みのメールと一致したアカウントにだけ入れる（自動では作らない）', async () => {
  const users0 = (await db.one('select count(*)::int as n from users')).n;
  const ok = await sso('google', { email: 'honbu@mihon.example' }, { as: 'honbu-google' });
  assert.equal(ok.location, '/'); assert.ok(ok.sid);
  assert.equal((await me('honbu-google')).user.loginId, 'honbu');
  // 同じ state とコードは、2 度使えない
  const again = await app.request(`/api/login/google/callback?code=${ok.code}&state=${encodeURIComponent(ok.state)}`, { headers: { cookie: ok.sso } });
  assert.equal(again.headers.get('location'), '/login?e=sso_state'); assert.equal(cookieOf(again, 'hoiku_sid'), '');
  // 登録のないメール：入れない。アカウントも作らない
  const no = await sso('google', { email: 'someone@elsewhere.example' });
  assert.equal(no.location, '/login?e=sso_nomatch'); assert.equal(no.sid, '');
  assert.equal((await db.one('select count(*)::int as n from users')).n, users0);
  // ほかの法人のメール：その法人のアカウントに入る（こちらの法人には入れない）
  const other = await sso('google', { email: 'hana@betsu.example' }, { as: 'betsu-google' });
  assert.equal(other.location, '/'); assert.equal((await me('betsu-google')).org.code, 'betsu');
  // 共有アカウントは、メールを登録してあっても Google では入れない
  await db.q(`update users set email = 'staff1@mihon.example' where login_id = 'staff1'`);
  assert.equal((await sso('google', { email: 'staff1@mihon.example' })).location, '/login?e=sso_nomatch');
  assert.equal(await login('staff1-mail', { email: 'staff1@mihon.example', password: DEMO_PASSWORD }), 200, '共有アカウントも、メール＋パスワードなら入れる');
  // 止めた人は入れない
  await db.q(`update users set status = 'stopped' where login_id = 'honbu'`);
  assert.equal((await sso('google', { email: 'honbu@mihon.example' })).location, '/login?e=sso_nomatch');
  await db.q(`update users set status = 'active' where login_id = 'honbu'`);
});

test('入り方 3：ID トークンの確かめ（署名・発行元・あて先・期限・nonce・メールの確かめ済み）と、state・ブラウザの結びつき', async () => {
  const mail = { email: 'honbu@mihon.example' };
  const failed = async (claims: Record<string, unknown>, o: Parameters<typeof sso>[2] = {}, want = '/login?e=sso_failed') => { const r = await sso('google', { ...mail, ...claims }, o); assert.equal(r.location, want, JSON.stringify(claims)); assert.equal(r.sid, ''); };
  await failed({ email_verified: false }, {}, '/login?e=sso_unverified');
  await failed({ email_verified: 'true' }, {}, '/login?e=sso_unverified');
  await failed({ iss: 'https://accounts.google.com.evil.example' });
  await failed({ aud: 'another-client' });
  await failed({ aud: [G_CLIENT, 'another-client'] });                      // あて先が複数なのに azp がない
  await failed({ exp: now() - 3600 });
  await failed({ nonce: 'someone-elses-nonce' });
  await failed({}, { key: stranger.priv });                                 // よその鍵で署名
  await failed({}, { alg: 'none' });                                        // 署名なし
  await failed({}, { alg: 'HS256' });
  await failed({}, { kid: 'unknown-key' });
  await failed({}, { raw: () => 'not-a-token' });
  // 署名のあとで中身を書きかえたもの
  await failed({}, { raw: (v) => { const t = jwt({ iss: 'https://accounts.google.com', aud: G_CLIENT, exp: now() + 600, nonce: v.nonce, email: 'someone@elsewhere.example', email_verified: true }).split('.'); t[1] = b64({ iss: 'https://accounts.google.com', aud: G_CLIENT, exp: now() + 600, nonce: v.nonce, email: 'honbu@mihon.example', email_verified: true }); return t.join('.'); } });
  // state がちがう／ブラウザのクッキーがない／ほかのブラウザのクッキー：入れない（コードの交換もしない）
  const calls = tokenCalls;
  assert.equal((await sso('google', mail, { tamper: (v) => { v.state = 'forged-state'; } })).location, '/login?e=sso_state');
  assert.equal((await sso('google', mail, { noCookie: true })).location, '/login?e=sso_state');
  const a = await app.request('/api/login/google/start'), b = await app.request('/api/login/google/start');
  const sa = new URL(a.headers.get('location')!).searchParams.get('state')!;
  const cross = await app.request(`/api/login/google/callback?code=x&state=${encodeURIComponent(sa)}`, { headers: { cookie: cookieOf(b, 'hoiku_sso') } });
  assert.equal(cross.headers.get('location'), '/login?e=sso_state');
  assert.equal(tokenCalls, calls);
  // 10 分をすぎた state は使えない
  const st = await app.request('/api/login/google/start'); const s2 = new URL(st.headers.get('location')!).searchParams.get('state')!;
  await db.q(`update login_states set created_at = now() - interval '11 minutes'`);
  const late = await app.request(`/api/login/google/callback?code=x&state=${encodeURIComponent(s2)}`, { headers: { cookie: cookieOf(st, 'hoiku_sso') } });
  assert.equal(late.headers.get('location'), '/login?e=sso_state');
  // 相手の画面で「やめる」を押したとき
  const st3 = await app.request('/api/login/google/start'); const s3 = new URL(st3.headers.get('location')!).searchParams.get('state')!;
  const cancel = await app.request(`/api/login/google/callback?error=access_denied&state=${encodeURIComponent(s3)}`, { headers: { cookie: cookieOf(st3, 'hoiku_sso') } });
  assert.equal(cancel.headers.get('location'), '/login?e=sso_cancel');
  // まともなものは、いまも入れる
  assert.equal((await sso('google', mail)).location, '/');
});

test('入り方 4：Microsoft でログイン。発行元はテナントごと。個人用のアカウントは、確かめ済みの印がなければ入れない', async () => {
  forgetJwks();
  const ok = await sso('microsoft', { preferred_username: 'Honbu@mihon.example' }, { as: 'honbu-ms' });
  assert.equal(ok.location, '/'); assert.equal((await me('honbu-ms')).user.loginId, 'honbu');
  assert.equal((await sso('microsoft', { email: 'honbu@mihon.example', xms_edov: true })).location, '/');
  assert.equal((await sso('microsoft', { preferred_username: 'nobody@mihon.example' })).location, '/login?e=sso_nomatch');
  // 確かめ済みの印のない email は使わない（サインイン名のほうを見る）
  assert.equal((await sso('microsoft', { email: 'honbu@mihon.example', preferred_username: 'nobody@mihon.example' })).location, '/login?e=sso_nomatch');
  // 個人用のアカウント（だれでも作れる）は、確かめ済みの印がないと入れない
  const consumer = { tid: CONSUMER, iss: `https://login.microsoftonline.com/${CONSUMER}/v2.0` };
  assert.equal((await sso('microsoft', { ...consumer, preferred_username: 'honbu@mihon.example' })).location, '/login?e=sso_unverified');
  assert.equal((await sso('microsoft', { ...consumer, email: 'honbu@mihon.example', email_verified: true })).location, '/');
  // 発行元とテナントが合わない／Google 用のトークンを Microsoft の口へ
  assert.equal((await sso('microsoft', { preferred_username: 'honbu@mihon.example', iss: `https://login.microsoftonline.com/${CONSUMER}/v2.0` })).location, '/login?e=sso_failed');
  assert.equal((await sso('microsoft', { preferred_username: 'honbu@mihon.example', iss: 'https://accounts.google.com', aud: G_CLIENT, email: 'honbu@mihon.example', email_verified: true })).location, '/login?e=sso_failed');
  assert.equal((await sso('microsoft', { preferred_username: 'honbu@mihon.example', aud: G_CLIENT })).location, '/login?e=sso_failed');
});

test('共有アカウント：パスワードを変えると、ログイン中の端末は すべて切れる。変えられるのは本部と、その園の園長だけ', async () => {
  assert.equal(await byId('tabletA', 'staff1'), 200); assert.equal(await byId('tabletB', 'staff1'), 200);
  assert.ok(await me('tabletA')); assert.ok(await me('tabletB'));
  const list = (await (await call('encho', 'GET', '/api/users')).json()).users;
  const s1 = list.find((u: any) => u.login_id === 'staff1'); assert.equal(s1.is_shared, true);
  // 共有アカウント自身は、パスワードを変えられない（だれか 1 人が変えると、みんなが入れなくなる）
  assert.equal((await call('tabletA', 'POST', '/api/password', { current: DEMO_PASSWORD, next: 'changed-by-staff' })).status, 403);
  // ほかの園の園長・主任・職員は変えられない。ほかの法人からは「ない」
  assert.equal((await call('encho2', 'POST', `/api/users/${s1.id}/reset`, { password: 'by-other-nursery' })).status, 403);
  assert.equal((await call('shunin', 'POST', `/api/users/${s1.id}/reset`, {})).status, 403);
  assert.equal((await call('hana', 'POST', `/api/users/${s1.id}/reset`, {})).status, 403);
  assert.equal((await call('betsu', 'POST', `/api/users/${s1.id}/reset`, {})).status, 404);
  assert.ok(await me('tabletA'), 'まだ切れていない');
  assert.equal((await call('encho', 'POST', `/api/users/${s1.id}/reset`, { password: 'short' })).status, 400);
  // 園長が、決めたパスワードに変える
  const r = await call('encho', 'POST', `/api/users/${s1.id}/reset`, { password: 'atarashii-pass-1' }); assert.equal(r.status, 200);
  const body = await r.json(); assert.equal(body.user.initialPassword, null); assert.equal(body.user.shared, true);
  assert.equal(await me('tabletA'), null); assert.equal(await me('tabletB'), null); assert.equal(await me('staff1-mail'), null);
  assert.equal(await byId('x', 'staff1'), 401, '前のパスワードは使えない');
  assert.equal(await byId('tabletA', 'staff1', 'atarashii-pass-1'), 200);
  assert.equal((await me('tabletA')).user.mustChange, false, '共有アカウントは「はじめてのパスワード決め」をしない');
  // 本部が、自動で作ったパスワードに変える
  const r2 = await (await call('honbu', 'POST', `/api/users/${s1.id}/reset`, {})).json();
  assert.match(r2.user.initialPassword, /^[a-z0-9]{4}-[a-z0-9]{4}$/);
  assert.equal(await me('tabletA'), null);
  assert.equal(await byId('staff1', 'staff1', r2.user.initialPassword), 200);
  // ほかの共有アカウントは、そのまま
  assert.ok(await me('shunin1'));
  // 共有アカウントの名前・役割・園は変えられない（止める・メールだけ）
  assert.equal((await call('honbu', 'PUT', `/api/users/${s1.id}`, { name: 'べつの名前', role: 'director', nurseryId: betsuNursery })).status, 200);
  const after1 = (await (await call('honbu', 'GET', '/api/users')).json()).users.find((u: any) => u.id === s1.id);
  assert.equal(after1.name, 'みほん第一保育園 職員'); assert.equal(after1.role, 'staff'); assert.equal(after1.nursery_id, s1.nursery_id);
});

test('園を作ると、共有アカウントを 2 つ作れる（主任用・職員用）。2 回目は増えない。園の名前を変えると、名前も変わる', async () => {
  const n = (await (await call('honbu', 'POST', '/api/nurseries', { name: 'みほん第三保育園' })).json()).nursery;
  assert.equal((await call('hana', 'POST', `/api/nurseries/${n.id}/shared`)).status, 403);
  assert.equal((await call('encho', 'POST', `/api/nurseries/${n.id}/shared`)).status, 403, 'ほかの園の園長は作れない');
  assert.equal((await call('betsu', 'POST', `/api/nurseries/${n.id}/shared`)).status, 404);
  assert.equal((await call('honbu', 'POST', `/api/nurseries/${betsuNursery}/shared`)).status, 404);
  const r = await (await call('honbu', 'POST', `/api/nurseries/${n.id}/shared`)).json();
  assert.deepEqual(r.accounts.map((a: any) => [a.role, a.loginId, a.name, a.existed]), [['chief', 'shunin3', 'みほん第三保育園 主任', false], ['staff', 'staff3', 'みほん第三保育園 職員', false]]);
  assert.equal(await byId('staff3', 'staff3', r.accounts[1].initialPassword), 200);
  const m = await me('staff3'); assert.equal(m.user.isShared, true); assert.equal(m.user.mustChange, false); assert.equal(m.user.nurseryId, n.id);
  const again = await (await call('honbu', 'POST', `/api/nurseries/${n.id}/shared`)).json();
  assert.ok(again.accounts.every((a: any) => a.existed && a.initialPassword === null));
  assert.equal((await db.one('select count(*)::int as n from users where nursery_id = $1 and is_shared', [n.id])).n, 2);
  await call('honbu', 'PUT', `/api/nurseries/${n.id}`, { name: 'みほん さくら保育園' });
  assert.equal((await me('staff3')).user.name, 'みほん さくら保育園 職員');
  assert.ok((await (await call('honbu', 'GET', `/api/users?nurseryId=${n.id}`)).json()).users.some((u: any) => u.name === 'みほん さくら保育園 主任'));
  // 自園の園長は、自分の園の共有アカウントを作れる（もうあるので、増えない）
  const own = await call('encho', 'POST', `/api/nurseries/${(await me('encho')).user.nurseryId}/shared`); assert.equal(own.status, 200);
  assert.ok((await own.json()).accounts.every((a: any) => a.existed));
});

test('止める と 消す は別。止めた人は戻せる。消した人は一覧から消え、ID とメールが空き、書類は残る', async () => {
  const users = async (who = 'honbu') => (await (await call(who, 'GET', '/api/users')).json()).users as any[];
  const midori = (await users()).find((u) => u.login_id === 'midori');
  assert.equal(await byId('midori', 'midori'), 200);
  // 止める → 入れない・切れる → 戻す
  assert.equal((await call('encho', 'PUT', `/api/users/${midori.id}`, { name: midori.name, role: 'staff', status: 'stopped' })).status, 200);
  assert.equal(await me('midori'), null); assert.equal(await byId('midori', 'midori'), 401);
  assert.ok((await users()).some((u) => u.id === midori.id && u.status === 'stopped'), '止めた人は一覧に残る');
  assert.equal((await call('encho', 'PUT', `/api/users/${midori.id}`, { name: midori.name, role: 'staff', status: 'active' })).status, 200);
  assert.equal(await byId('midori', 'midori'), 200);
  // 消す：権限のない人・ほかの法人・自分・代表管理者は消せない
  const hana = (await users()).find((u) => u.login_id === 'hana');
  assert.equal((await call('midori', 'DELETE', `/api/users/${hana.id}`)).status, 403);
  assert.equal((await call('encho2', 'DELETE', `/api/users/${hana.id}`)).status, 403);
  assert.equal((await call('betsu', 'DELETE', `/api/users/${hana.id}`)).status, 404);
  const encho = (await users()).find((u) => u.login_id === 'encho'); assert.equal((await call('encho', 'DELETE', `/api/users/${encho.id}`)).status, 403, '園長は園長を消せない');
  const honbu = (await users()).find((u) => u.login_id === 'honbu'), rijicho = (await users()).find((u) => u.login_id === 'rijicho');
  assert.equal((await call('rijicho', 'DELETE', `/api/users/${rijicho.id}`)).status, 400);
  assert.equal((await call('honbu', 'DELETE', `/api/users/${honbu.id}`)).status, 403, '本部どうしは、代表管理者だけが消せる');
  // 消す
  const docs0 = (await db.one('select count(*)::int as n from documents where user_id = $1', [hana.id])).n; assert.ok(docs0 >= 1);
  await call('honbu', 'PUT', `/api/users/${hana.id}`, { name: hana.name, role: 'staff', status: 'active', email: 'hana@mihon.example' });
  assert.equal((await call('encho', 'DELETE', `/api/users/${hana.id}`)).status, 200);
  assert.equal(await me('hana'), null); assert.equal(await byId('hana', 'hana'), 401);
  assert.equal(await login('x', { email: 'hana@mihon.example', password: DEMO_PASSWORD }), 401);
  assert.ok(!(await users()).some((u) => u.id === hana.id), '一覧から消える');
  assert.equal((await db.one('select count(*)::int as n from documents where user_id = $1', [hana.id])).n, docs0, '書類は残る');
  assert.equal((await call('honbu', 'PUT', `/api/users/${hana.id}`, { name: 'x', role: 'staff' })).status, 404);
  assert.equal((await call('honbu', 'POST', `/api/users/${hana.id}/reset`, {})).status, 404);
  assert.equal((await call('honbu', 'DELETE', `/api/users/${hana.id}`)).status, 404);
  // 同じ ID・同じメールで、登録し直せる
  const made = await call('encho', 'POST', '/api/users', { name: '山田 はな', loginId: 'hana', role: 'staff', email: 'hana@mihon.example' }); assert.equal(made.status, 200);
});

test('メールアドレスは全体で 1 つだけ。ほかの法人が使っているメールは登録できない。上位モデルの指定は本部だけ', async () => {
  const users = (await (await call('honbu', 'GET', '/api/users')).json()).users as any[];
  const midori = users.find((u) => u.login_id === 'midori'), shunin = users.find((u) => u.login_id === 'shunin');
  const put = (who: string, u: any, extra: Record<string, unknown>) => call(who, 'PUT', `/api/users/${u.id}`, { name: u.name, role: u.role, status: 'active', ...extra });
  assert.equal((await put('honbu', midori, { email: 'hana@betsu.example' })).status, 400, 'ほかの法人が使っているメール');
  assert.equal((await put('honbu', midori, { email: 'HONBU@mihon.example' })).status, 400, '同じ法人のほかの人のメール');
  assert.equal((await put('honbu', midori, { email: 'これはメールではない' })).status, 400);
  assert.equal((await put('encho', midori, { email: 'Midori@Mihon.Example' })).status, 200);
  assert.equal((await put('encho', midori, { email: 'midori@mihon.example' })).status, 200, '自分のメールのままなら通る');
  assert.equal(await login('midori-mail', { email: 'midori@mihon.example', password: DEMO_PASSWORD }), 200);
  assert.equal((await call('honbu', 'POST', '/api/users', { name: 'あたらしい ひと', loginId: 'atarashii', role: 'staff', nurseryId: midori.nursery_id, email: 'midori@mihon.example' })).status, 400);
  assert.equal((await put('encho', midori, { email: '' })).status, 200);
  assert.equal(await login('x', { email: 'midori@mihon.example', password: DEMO_PASSWORD }), 401, 'メールを外したら入れない');
  // 上位モデル：園長が送っても変わらない。本部が決める。
  assert.equal((await put('encho', shunin, { tier: 'premium' })).status, 200);
  assert.equal((await me('shunin')).user.tier, 'standard');
  assert.equal((await put('honbu', shunin, { tier: 'premium' })).status, 200);
  assert.equal((await me('shunin')).user.tier, 'premium');
  assert.equal((await put('honbu', shunin, {})).status, 200);
  assert.equal((await me('shunin')).user.tier, 'premium', '送らなければ そのまま');
});

test('機能ごとの権限：役割ごとの入切と、アカウントごとの増減。切った機能は API でも使えない', async () => {
  const feats = async (who: string) => (await me(who)).features as string[];
  assert.ok((await feats('shunin1')).includes('people')); assert.ok(!(await feats('staff1')).includes('people'));
  assert.equal((await call('shunin1', 'GET', '/api/users')).status, 200);
  // 設定できるのは本部だけ
  for (const who of ['staff1', 'shunin1', 'encho']) { assert.equal((await call(who, 'GET', '/api/features')).status, 403); assert.equal((await call(who, 'PUT', '/api/features', { roles: { staff: { add: ['usage'] } } })).status, 403); }
  assert.equal((await call('staff1', 'GET', '/api/usage')).status, 403);
  assert.equal((await call('staff1', 'GET', '/api/nothing-here')).status, 404);
  // 役割ごと：主任から「クラスと職員」を外す → 主任は使えない。園長は そのまま
  const view = await (await call('honbu', 'PUT', '/api/features', { roles: { chief: { remove: ['people'] } } })).json();
  assert.ok(!view.roles.chief.includes('people')); assert.ok(view.roles.director.includes('people'));
  assert.ok(!(await feats('shunin1')).includes('people'));
  assert.equal((await call('shunin1', 'GET', '/api/users')).status, 403);
  assert.equal((await call('shunin1', 'POST', '/api/classes', { name: 'あたらしい組' })).status, 403);
  assert.equal((await call('shunin1', 'POST', '/api/import/preview', { kind: 'classes', text: 'クラス\nもも組' })).status, 403);
  assert.equal((await call('shunin1', 'GET', '/api/classes')).status, 200, '見るだけの API は、そのまま');
  assert.equal((await call('encho', 'GET', '/api/users')).status, 200);
  // アカウントごと：個人の主任にだけ戻す
  const shunin = view.users.find((u: any) => u.name === '小林 あきら');
  await call('honbu', 'PUT', '/api/features', { user: { id: shunin.id, add: ['people'] } });
  assert.equal((await call('shunin', 'GET', '/api/users')).status, 200);
  assert.equal((await call('shunin1', 'GET', '/api/users')).status, 403);
  // 職員の役割から「AIに相談」を切る → 共有の職員アカウントは使えない。アカウントごとに外すこともできる
  await call('honbu', 'PUT', '/api/features', { roles: { staff: { remove: ['consult'] }, chief: {} } });
  assert.equal((await call('staff1', 'POST', '/api/conversations')).status, 403);
  assert.equal((await call('shunin1', 'GET', '/api/users')).status, 200, '主任は、はじめの決まりに戻った');
  await call('honbu', 'PUT', '/api/features', { roles: { staff: {} } });
  assert.equal((await call('staff1', 'POST', '/api/conversations')).status, 200);
  const staff1 = view.users.find((u: any) => u.name === 'みほん第一保育園 職員'); assert.equal(staff1.isShared, true);
  await call('honbu', 'PUT', '/api/features', { user: { id: staff1.id, remove: ['docs'] } });
  assert.equal((await call('staff1', 'GET', '/api/documents')).status, 403);
  assert.equal((await call('staff3', 'GET', '/api/documents')).status, 200, 'ほかの園の共有アカウントは そのまま');
  // 資料・書式の登録、連携、利用のようす も、機能キーで止まる
  await call('honbu', 'PUT', '/api/features', { roles: { director: { remove: ['materials', 'templates', 'connect'] } } });
  assert.equal((await call('encho', 'POST', '/api/materials', {})).status, 403);
  assert.equal((await call('encho', 'DELETE', '/api/templates/00000000-0000-0000-0000-000000000000')).status, 403);
  assert.equal((await call('encho', 'GET', '/api/connect')).status, 403);
  assert.equal((await call('encho', 'GET', '/api/materials')).status, 200);
  await call('honbu', 'PUT', '/api/features', { roles: { director: {} } });
  assert.equal((await call('encho', 'GET', '/api/connect')).status, 200);
  // 本部の人は、いつも全部使える（締め出されない）
  assert.equal((await call('honbu', 'PUT', '/api/features', { roles: { hq: { remove: ['features'] } } })).status, 400);
  assert.equal((await call('honbu', 'GET', '/api/features')).status, 200);
  // ほかの法人のアカウントは、設定できない（ない、と答える）
  assert.equal((await call('betsu', 'PUT', '/api/features', { user: { id: staff1.id, add: ['usage'] } })).status, 403);
});

test('段階解放か全部表示かは、本部の設定で決まる（1 人ずつの切り替えは ない）', async () => {
  assert.ok((await me('staff3')).unlocks.some((u: any) => !u.open));
  assert.equal((await call('staff3', 'PUT', '/api/settings', { unlockAll: true })).status, 403);
  assert.equal((await call('staff3', 'PUT', '/api/prefs', { unlockAll: true })).status, 200);
  assert.ok((await me('staff3')).unlocks.some((u: any) => !u.open), '自分では変えられない');
  assert.equal((await call('honbu', 'PUT', '/api/settings', { unlockAll: true })).status, 200);
  assert.ok((await me('staff3')).unlocks.every((u: any) => u.open));
  assert.ok(!(await me('staff3')).features.includes('people'), '全部ひらいても、権限は増えない');
});
