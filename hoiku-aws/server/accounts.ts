// アカウントまわり：Google／Microsoft でのログイン、園ごとの共有アカウント（主任用・職員用）、職員を「消す」、機能キーでの API の守り。
// 招待メールは作らない（本部と、自園については園長が、登録・停止・削除・パスワードの出し直しをする）。
import type { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { createHash, randomBytes } from 'node:crypto';
import { type Me, hashPassword, initialPassword, createSession } from './auth.ts';
import { type Deps, type Env, type C, HttpError, bad, forbidden, notFound, str, uuidOrNull, can, audit } from './http.ts';
import { hasFeature } from './features.ts';
import { type SsoId, SSO_IDS, ssoConfig, pkceOf, authorizeUrl, exchangeCode, verifyIdToken, OidcError } from './oidc.ts';
import type { Db } from './db.ts';

const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const STATE_MINUTES = 10;
const SSO_COOKIE = 'hoiku_sso';
const SSO_PATH = '/api/login';

/** メールアドレスを小文字にそろえる。形がおかしければ空文字 */
export function normEmail(v: unknown): string {
  const e = str(v, 254).normalize('NFKC').toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : '';
}
/** 共有アカウントの名前（画面に出す名前）。例：「みほん第一保育園 職員」 */
export const sharedName = (nurseryName: string, role: string) => `${nurseryName} ${role === 'chief' ? '主任' : '職員'}`.trim();

/* ---------- 既存の API を、機能キーでも守る（役割の確かめは、それぞれの API に残っている） ---------- */
// 本部が「この役割・このアカウントでは使わせない」と決めた機能は、画面から消えるだけでなく、API でも断る。
const GUARDS: [RegExp, 'any' | 'write', string][] = [
  [/^\/api\/users(\/|$)/, 'any', 'people'], [/^\/api\/import\//, 'any', 'people'], [/^\/api\/classes(\/|$)/, 'write', 'people'], [/^\/api\/nurseries\/[^/]+\/shared$/, 'write', 'people'],
  [/^\/api\/materials(\/|$)/, 'write', 'materials'], [/^\/api\/templates(\/|$)/, 'write', 'templates'],
  [/^\/api\/connect(\/|$)/, 'any', 'connect'], [/^\/api\/usage$/, 'any', 'usage'],
];
export function guardPath(me: Me, method: string, path: string): void {
  for (const [re, when, key] of GUARDS) if (re.test(path) && (when === 'any' || method !== 'GET') && !hasFeature(me, key)) throw forbidden();
}

/* ================= ログインの前に使えるもの：Google／Microsoft でログイン ================= */
export function loginRoutes(app: Hono<Env>, deps: Deps, opts: { cookie: string; secure: boolean }): void {
  const { db } = deps;
  const originOf = (c: C): string => {
    const fixed = (process.env.APP_BASE_URL ?? '').trim();
    if (fixed) { try { const u = new URL(fixed); if (u.protocol === 'https:' || u.protocol === 'http:') return u.origin; } catch { /* 下へ */ } }
    const u = new URL(c.req.url); const proto = (c.req.header('x-forwarded-proto') ?? '').split(',')[0]!.trim();
    return `${proto === 'https' || proto === 'http' ? proto + ':' : u.protocol}//${u.host}`;
  };
  const redirectUri = (c: C, p: SsoId) => `${originOf(c)}/api/login/${p}/callback`;
  const provider = (c: C): SsoId => { const p = c.req.param('provider') as SsoId; if (!SSO_IDS.includes(p)) throw notFound(); return p; };

  /** ログイン画面に出すボタン（鍵が設定されている方式だけ） */
  app.get('/api/login/options', (c) => c.json({ google: !!ssoConfig('google'), microsoft: !!ssoConfig('microsoft') }));

  /** 相手のログイン画面へ送る。state は 1 回きり・10 分。PKCE と nonce は、このブラウザのクッキーからだけ作れる。 */
  app.get('/api/login/:provider/start', async (c) => {
    const p = provider(c); const cfg = ssoConfig(p); if (!cfg) throw notFound();
    await db.q(`delete from login_states where created_at < now() - interval '${STATE_MINUTES} minutes'`);
    const state = randomBytes(24).toString('base64url'), secret = randomBytes(32).toString('base64url');
    await db.q('insert into login_states (state_hash, provider, browser_hash) values ($1,$2,$3)', [sha(state), p, sha(secret)]);
    setCookie(c, SSO_COOKIE, secret, { httpOnly: true, sameSite: 'Lax', path: SSO_PATH, secure: opts.secure, maxAge: STATE_MINUTES * 60 });
    const k = pkceOf(secret, state);
    return c.redirect(authorizeUrl(cfg, redirectUri(c, p), state, k.challenge, k.nonce), 302);
  });

  /** 相手から戻ってきたところ。登録済みのメールと一致するアカウントにだけ入れる（自動では作らない）。共有アカウントには入れない。 */
  app.get('/api/login/:provider/callback', async (c) => {
    const p = provider(c); const cfg = ssoConfig(p); if (!cfg) throw notFound();
    const back = (code: string) => c.redirect(`/login?e=${code}`, 302);
    const secret = getCookie(c, SSO_COOKIE) ?? ''; deleteCookie(c, SSO_COOKIE, { path: SSO_PATH });
    const state = str(c.req.query('state'), 200), code = str(c.req.query('code'), 4000);
    // state は、合っていてもいなくても、ここで使い切る（同じものは 2 度使えない）
    const row = state ? await db.one<{ provider: string; browser_hash: string; fresh: boolean }>(`delete from login_states where state_hash = $1 returning provider, browser_hash, (created_at > now() - interval '${STATE_MINUTES} minutes') as fresh`, [sha(state)]) : null;
    if (!row || !row.fresh || row.provider !== p || !secret || row.browser_hash !== sha(secret)) return back('sso_state');
    if (c.req.query('error') || !code) return back('sso_cancel');
    let email: string;
    try {
      const k = pkceOf(secret, state);
      const idToken = await exchangeCode(cfg, code, redirectUri(c, p), k.verifier);
      email = (await verifyIdToken(cfg, idToken, { nonce: k.nonce, now: deps.now() })).email;
    } catch (e) {
      if (!(e instanceof OidcError)) throw e;
      console.error('[sso]', p, e.kind, e.message);   // 種類だけ（トークンやメールは書かない）
      return back(e.kind === 'unverified' ? 'sso_unverified' : 'sso_failed');
    }
    const u = await db.one<{ id: string; org_id: string }>(`select id, org_id from users where lower(email) = $1 and status = 'active' and not is_shared and deleted_at is null`, [email]);
    if (!u) return back('sso_nomatch');
    const token = await createSession(db, u, false);
    setCookie(c, opts.cookie, token, { httpOnly: true, sameSite: 'Lax', path: '/', secure: opts.secure });
    await audit(db, { orgId: u.org_id, id: u.id }, 'login', '', { via: p });
    return c.redirect('/', 302);
  });
}

/* ================= ログインのあと：共有アカウントをつくる、職員を消す ================= */
/** その園の共有アカウント（主任用・職員用）のうち、まだないものを作る。もうあるものは、そのまま（パスワードは変えない）。 */
export async function ensureSharedAccounts(db: Db, me: { orgId: string; id: string | null }, nurseryId: string) {
  const n = await db.one<{ id: string; name: string; pos: number }>(`select id, name, (select count(*)::int from nurseries x where x.org_id = n.org_id and (x.sort, x.name, x.id::text) <= (n.sort, n.name, n.id::text)) as pos from nurseries n where org_id = $1 and id = $2`, [me.orgId, nurseryId]);
  if (!n) throw notFound();
  const out: { id: string; role: string; name: string; loginId: string; initialPassword: string | null; existed: boolean }[] = [];
  for (const role of ['chief', 'staff']) {
    const ex = await db.one<{ id: string; login_id: string }>('select id, login_id from users where org_id = $1 and nursery_id = $2 and role = $3 and is_shared and deleted_at is null', [me.orgId, n.id, role]);
    const name = sharedName(n.name, role);
    if (ex) { out.push({ id: ex.id, role, name, loginId: ex.login_id, initialPassword: null, existed: true }); continue; }
    const stem = `${role === 'chief' ? 'shunin' : 'staff'}${n.pos}`; let loginId = stem;
    for (let i = 2; await db.one('select 1 as x from users where org_id = $1 and login_id = $2', [me.orgId, loginId]); i++) loginId = `${stem}-${i}`;
    const pw = initialPassword();
    // 共有アカウントは「はじめてのパスワード決め」をしない（だれか 1 人が変えると、ほかの人が入れなくなるため）
    const u = await db.one<{ id: string }>('insert into users (org_id, login_id, name, role, nursery_id, pw_hash, must_change, is_shared) values ($1,$2,$3,$4,$5,$6,false,true) returning id', [me.orgId, loginId, name, role, n.id, await hashPassword(pw)]);
    await audit(db, me, 'user_create', u!.id, { role, shared: true });
    out.push({ id: u!.id, role, name, loginId, initialPassword: pw, existed: false });
  }
  return out;
}

export function accountRoutes(app: Hono<Env>, deps: Deps): void {
  const { db } = deps;
  app.post('/api/nurseries/:id/shared', async (c) => {
    const me = c.get('me'); const nurseryId = uuidOrNull(c.req.param('id'));
    if (!nurseryId || !(await db.one('select 1 as x from nurseries where org_id = $1 and id = $2', [me.orgId, nurseryId]))) throw notFound();
    if (!can.manageUser(me, { role: 'chief', nurseryId })) throw forbidden();
    return c.json({ accounts: await ensureSharedAccounts(db, me, nurseryId) });
  });

  /** 消す：一覧から消え、ログインID とメールが空く。もうログインできない。作った書類と相談は残る（「止める」は PUT の status）。 */
  app.delete('/api/users/:id', async (c) => {
    const me = c.get('me');
    const t = await db.one<{ id: string; role: string; nursery_id: string | null; is_owner: boolean }>('select id, role, nursery_id, is_owner from users where org_id = $1 and id = $2 and deleted_at is null', [me.orgId, uuidOrNull(c.req.param('id'))]);
    if (!t) throw notFound(); if (!can.manageUser(me, { role: t.role, nurseryId: t.nursery_id })) throw forbidden();
    if (t.is_owner) throw bad('代表管理者は消せません。先に、ほかの人を代表管理者にしてください。');
    if (t.id === me.id) throw bad('自分を消すことはできません。');
    await db.tx(async (x) => {
      await x.q(`update users set status = 'stopped', deleted_at = now(), login_id = 'deleted-' || replace(id::text, '-', ''), email = null, pw_hash = 'x', can_audit = false, features = '{}'::jsonb where id = $1`, [t.id]);
      await x.q('delete from sessions where user_id = $1', [t.id]);
      await x.q('delete from class_staff where user_id = $1', [t.id]);
    });
    await audit(db, me, 'user_delete', t.id, { role: t.role });
    return c.json({ ok: true });
  });
}

/** メールでさがす（メール＋パスワードのログイン用）。メールは全体で一意なので、法人コードは要らない。 */
export const userByEmail = (db: Db, email: string) => db.one(`select u.id, u.org_id, u.pw_hash, u.status, o.settings from users u join orgs o on o.id = u.org_id where lower(u.email) = $1 and u.deleted_at is null`, [email]);
/** そのメールを、ほかのアカウント（ほかの法人もふくむ）が使っていないか */
export async function emailTaken(db: Db, email: string, exceptUserId: string | null): Promise<boolean> {
  return !!(await db.one('select 1 as x from users where lower(email) = $1 and ($2::uuid is null or id <> $2)', [email, exceptUserId]));
}
export const EMAIL_DUP = () => new HttpError(400, 'DUPLICATE', 'このメールアドレスは、もう ほかのアカウントで使われています。');
