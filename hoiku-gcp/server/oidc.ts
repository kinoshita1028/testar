// Google／Microsoft でログイン（OpenID Connect：認可コード＋PKCE）。
// ここでは「相手がだれか（確かめ済みのメールアドレス）」を調べるだけ。アカウントは作らない（呼ぶ側が、登録済みのメールと照らす）。
// ID トークンの署名は、発行元の公開鍵（JWKS）で確かめる。トークンや合い言葉は、ログにも画面にも出さない。
import { createHash, createPublicKey, verify as verifySignature, timingSafeEqual } from 'node:crypto';

export type SsoId = 'google' | 'microsoft';
export const SSO_IDS: SsoId[] = ['google', 'microsoft'];
export interface SsoCfg { id: SsoId; clientId: string; clientSecret: string; tenant: string }
export class OidcError extends Error {
  kind: 'exchange' | 'token' | 'unverified';
  constructor(kind: 'exchange' | 'token' | 'unverified', message: string = kind) { super(message); this.kind = kind; }
}

/* ---------- 設定（環境変数だけ。ドライブ連携の鍵とは分ける：LOGIN_ で始まる名前） ---------- */
const DEFAULT_BASE = {
  GOOGLE_OAUTH_BASE: 'https://accounts.google.com',
  GOOGLE_TOKEN_BASE: 'https://oauth2.googleapis.com',
  GOOGLE_API_BASE: 'https://www.googleapis.com',
  MS_LOGIN_BASE: 'https://login.microsoftonline.com',
} as const;
/** 宛先の土台。確かめ（テスト）のときだけ環境変数で差しかえられる。https か、自分の機械（127.0.0.1 / localhost）だけ受け付ける。 */
function base(name: keyof typeof DEFAULT_BASE): string {
  const v = (process.env[name] ?? '').trim().replace(/\/+$/, '');
  if (v) {
    try { const u = new URL(v); if (u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname))) return u.origin; } catch { /* 下の既定に落とす */ }
  }
  return DEFAULT_BASE[name];
}
/** 鍵がそろっているときだけ設定を返す（そろっていなければ、画面にボタンを出さない） */
export function ssoConfig(id: SsoId, env: NodeJS.ProcessEnv = process.env): SsoCfg | null {
  const clientId = ((id === 'google' ? env.LOGIN_GOOGLE_CLIENT_ID : env.LOGIN_MS_CLIENT_ID) ?? '').trim();
  const clientSecret = ((id === 'google' ? env.LOGIN_GOOGLE_CLIENT_SECRET : env.LOGIN_MS_CLIENT_SECRET) ?? '').trim();
  const t = (env.LOGIN_MS_TENANT ?? '').trim().toLowerCase();
  return clientId && clientSecret ? { id, clientId, clientSecret, tenant: /^[a-z0-9.-]{1,80}$/.test(t) ? t : 'common' } : null;
}
const MS_ISSUER = 'https://login.microsoftonline.com';
const MS_CONSUMER_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';   // 個人用の Microsoft アカウント
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const endpoints = (cfg: SsoCfg) => (cfg.id === 'google'
  ? { authorize: `${base('GOOGLE_OAUTH_BASE')}/o/oauth2/v2/auth`, token: `${base('GOOGLE_TOKEN_BASE')}/token`, jwks: `${base('GOOGLE_API_BASE')}/oauth2/v3/certs` }
  : { authorize: `${base('MS_LOGIN_BASE')}/${cfg.tenant}/oauth2/v2.0/authorize`, token: `${base('MS_LOGIN_BASE')}/${cfg.tenant}/oauth2/v2.0/token`, jwks: `${base('MS_LOGIN_BASE')}/${cfg.tenant}/discovery/v2.0/keys` });

const b64 = (buf: Buffer) => buf.toString('base64url');
const sha = (t: string) => createHash('sha256').update(t).digest();
/** PKCE の合い言葉と nonce を、ブラウザだけが持つ秘密（クッキー）と state から作る（DB には置かない） */
export function pkceOf(browserSecret: string, state: string): { verifier: string; challenge: string; nonce: string } {
  const verifier = b64(sha(`pkce:${browserSecret}:${state}`));
  return { verifier, challenge: b64(sha(verifier)), nonce: b64(sha(`nonce:${browserSecret}:${state}`)) };
}
export function authorizeUrl(cfg: SsoCfg, redirectUri: string, state: string, challenge: string, nonce: string): string {
  const p = new URLSearchParams({ client_id: cfg.clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid email profile', state, nonce, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account' });
  if (cfg.id === 'microsoft') p.set('response_mode', 'query');
  return `${endpoints(cfg).authorize}?${p}`;
}

const MAX_BODY = 200_000;
async function fetchJson(url: string, init: RequestInit = {}): Promise<{ status: number; json: any }> {
  const res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(10_000) });
  const text = (await res.text()).slice(0, MAX_BODY);
  let json: any = null; try { json = JSON.parse(text); } catch { /* JSON でなければ null */ }
  return { status: res.status, json };
}
/** 認可コードを ID トークンに替える */
export async function exchangeCode(cfg: SsoCfg, code: string, redirectUri: string, verifier: string): Promise<string> {
  let r;
  try {
    r = await fetchJson(endpoints(cfg).token, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: code.slice(0, 4000), redirect_uri: redirectUri, client_id: cfg.clientId, client_secret: cfg.clientSecret, code_verifier: verifier }) });
  } catch { throw new OidcError('exchange'); }
  const t = r.json?.id_token;
  if (r.status !== 200 || typeof t !== 'string' || t.length > 20_000) throw new OidcError('exchange');
  return t;
}

/* ---------- 公開鍵（JWKS）。1 時間おぼえる。知らない鍵の番号が来たら、1 分に 1 回まで取り直す ---------- */
interface Jwk { kid?: string; kty?: string; use?: string; n?: string; e?: string; issuer?: string }
const jwksCache = new Map<string, { at: number; keys: Jwk[] }>();
async function jwkFor(url: string, kid: string): Promise<Jwk | null> {
  const find = (keys: Jwk[]) => keys.find((k) => k.kid === kid && k.kty === 'RSA' && (!k.use || k.use === 'sig')) ?? null;
  const hit = jwksCache.get(url); const now = Date.now();
  if (hit && now - hit.at < 3_600_000) { const k = find(hit.keys); if (k || now - hit.at < 60_000) return k; }
  let r; try { r = await fetchJson(url); } catch { throw new OidcError('token', 'jwks'); }
  const keys: Jwk[] = r.status === 200 && Array.isArray(r.json?.keys) ? r.json.keys.filter((k: unknown) => k && typeof k === 'object').slice(0, 50) : [];
  if (!keys.length) throw new OidcError('token', 'jwks');
  jwksCache.set(url, { at: now, keys });
  return find(keys);
}
/** テスト用：おぼえた公開鍵を忘れる */
export const forgetJwks = () => jwksCache.clear();

const part = (s: string): any => { try { return JSON.parse(Buffer.from(s, 'base64url').toString('utf8')); } catch { return null; } };
const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

/**
 * ID トークンを確かめて、確かめ済みのメールアドレス（小文字）を返す。
 * 確かめること：署名（RS256・発行元の公開鍵）、発行元（iss）、あて先（aud）、期限（exp）、nonce、メールが確かめ済みか。
 */
export async function verifyIdToken(cfg: SsoCfg, idToken: string, want: { nonce: string; now?: Date }): Promise<{ email: string; sub: string }> {
  const bad = (why: string) => new OidcError('token', why);
  const seg = idToken.split('.'); if (seg.length !== 3) throw bad('shape');
  const head = part(seg[0]!), claims = part(seg[1]!);
  if (!head || !claims || typeof claims !== 'object') throw bad('shape');
  if (head.alg !== 'RS256' || typeof head.kid !== 'string') throw bad('alg');   // 「署名なし」や共通鍵の方式は受け付けない
  const jwk = await jwkFor(endpoints(cfg).jwks, head.kid); if (!jwk) throw bad('kid');
  let ok = false;
  try { ok = verifySignature('RSA-SHA256', Buffer.from(`${seg[0]}.${seg[1]}`), createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e } as any, format: 'jwk' }), Buffer.from(seg[2]!, 'base64url')); } catch { ok = false; }
  if (!ok) throw bad('signature');

  const iss = typeof claims.iss === 'string' ? claims.iss : '';
  if (cfg.id === 'google') { if (iss !== 'https://accounts.google.com' && iss !== 'accounts.google.com') throw bad('iss'); }
  else {
    const tid = typeof claims.tid === 'string' ? claims.tid.toLowerCase() : '';
    if (!GUID.test(tid) || iss !== `${MS_ISSUER}/${tid}/v2.0`) throw bad('iss');
    if (GUID.test(cfg.tenant) && tid !== cfg.tenant) throw bad('tenant');                                  // テナントをしぼっているとき
    if (typeof jwk.issuer === 'string' && jwk.issuer.replace('{tenantid}', tid) !== iss) throw bad('iss');   // その鍵が、その発行元のものか
  }
  const aud = claims.aud;
  if (!(aud === cfg.clientId || (Array.isArray(aud) && aud.includes(cfg.clientId) && claims.azp === cfg.clientId))) throw bad('aud');
  const now = Math.floor((want.now ?? new Date()).getTime() / 1000);
  if (typeof claims.exp !== 'number' || claims.exp <= now - 60) throw bad('exp');
  if (typeof claims.iat === 'number' && claims.iat > now + 300) throw bad('iat');
  if (typeof claims.nonce !== 'string' || !same(claims.nonce, want.nonce)) throw bad('nonce');

  let email = '';
  if (cfg.id === 'google') { if (claims.email_verified === true && typeof claims.email === 'string') email = claims.email; }
  else if (typeof claims.email === 'string' && (claims.email_verified === true || claims.xms_edov === true)) email = claims.email;
  // 職場・学校のアカウントは、サインイン名（その組織が持ち主だと確かめたドメインのもの）を使う。個人用のアカウントは、確かめ済みの印がなければ受け付けない。
  else if (typeof claims.preferred_username === 'string' && String(claims.tid).toLowerCase() !== MS_CONSUMER_TENANT) email = claims.preferred_username;
  email = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new OidcError('unverified');
  return { email, sub: String(claims.sub ?? '') };
}

/**
 * Google のサービスアカウントの ID トークンを確かめる（Cloud Scheduler が /tasks/<名前> を呼ぶときに付けるもの）。
 * 確かめること：署名（RS256・Google の公開鍵）、発行元（iss）、あて先（aud が決めた URL のどれか）、期限、サービスアカウントのメール（確かめ済み）。
 * Cloud Run が署名を外して渡してきたトークン（署名の所が置きかえられたもの）は、ここでは通さない（本物かどうか、アプリからは確かめられないため）。
 */
export async function verifyGoogleServiceToken(idToken: string, want: { audiences: string[]; email: string; now?: Date }): Promise<{ email: string; sub: string; aud: string }> {
  const bad = (why: string) => new OidcError('token', why);
  const seg = String(idToken ?? '').split('.'); if (seg.length !== 3 || idToken.length > 20_000) throw bad('shape');
  const head = part(seg[0]!), claims = part(seg[1]!);
  if (!head || !claims || typeof claims !== 'object') throw bad('shape');
  if (head.alg !== 'RS256' || typeof head.kid !== 'string') throw bad('alg');
  const jwk = await jwkFor(`${base('GOOGLE_API_BASE')}/oauth2/v3/certs`, head.kid); if (!jwk) throw bad('kid');
  let ok = false;
  try { ok = verifySignature('RSA-SHA256', Buffer.from(`${seg[0]}.${seg[1]}`), createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e } as any, format: 'jwk' }), Buffer.from(seg[2]!, 'base64url')); } catch { ok = false; }
  if (!ok) throw bad('signature');
  if (claims.iss !== 'https://accounts.google.com' && claims.iss !== 'accounts.google.com') throw bad('iss');
  const aud = typeof claims.aud === 'string' ? claims.aud : '';
  if (!aud || !want.audiences.some((a) => a && same(a, aud))) throw bad('aud');
  const now = Math.floor((want.now ?? new Date()).getTime() / 1000);
  if (typeof claims.exp !== 'number' || claims.exp <= now - 60) throw bad('exp');
  if (typeof claims.iat === 'number' && claims.iat > now + 300) throw bad('iat');
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  if (!email || claims.email_verified !== true || !want.email || !same(email, want.email.trim().toLowerCase())) throw bad('email');
  return { email, sub: String(claims.sub ?? ''), aud };
}
