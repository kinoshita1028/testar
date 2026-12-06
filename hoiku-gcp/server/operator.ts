// 運営者画面（B08・E01）：/operator。法人の画面とは別の入口・別のセッション・別のクッキー。
// 入れるのは、環境変数 OPERATOR_EMAILS に書かれた Google アカウントだけ（Google の OpenID Connect。検証は oidc.ts を再利用）。
// 決まり：運営者の API は、相談の本文・書類・資料・保存先の中身を読まない（この ファイルは、それらの表に問い合わせない）。
//         見るのは 法人の一覧・設定と、AI の利用記録（ai_usage。本文は入っていない）だけ。操作は operator_log に残す。
import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { hashPassword, initialPassword, clientIp, clientIpFromRight } from './auth.ts';
import { type Deps, type Env, type C, HttpError, bad, notFound, str, uuidOrNull, audit } from './http.ts';
import { ssoConfig, pkceOf, authorizeUrl, exchangeCode, verifyIdToken, OidcError } from './oidc.ts';
import { requireFeature } from './features.ts';
import { syncAiSettings } from './usage.ts';
import { PROVIDER_IDS } from './ai.ts';
import { listPrices, jstDate, imageQuota } from './pricing.ts';
import { hasRealDb, type Db } from './db.ts';

const OP_HTML = fileURLToPath(new URL('../web/operator.html', import.meta.url));
const OP_COOKIE = 'hoiku_op';            // 法人の画面のクッキー（hoiku_sid）とは別。/operator の下にだけ送られる
const OP_PATH = '/operator';
const SSO_COOKIE = 'hoiku_op_sso';
const SSO_PATH = '/operator/api/login';
const STATE_MINUTES = 10;
const IDLE_MINUTES = 30;                 // さわらないまま 30 分で切れる
const MAX_HOURS = 12;                    // 続けて使っても 12 時間で入り直し
const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;
const DEV_EMAIL = 'operator@example.jp';

/** 手元の確認用の仮の入口を使ってよいか。本番（COOKIE_SECURE=1、または本物のデータベースにつないでいるとき）では、かならず無効。 */
export const operatorDevEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => env.OPERATOR_DEV === '1' && env.COOKIE_SECURE !== '1' && !hasRealDb(env);
/** 運営者として入れるメールアドレス（小文字）。OPERATOR_EMAILS をカンマか空白で区切る。 */
export function operatorEmails(env: NodeJS.ProcessEnv = process.env): string[] {
  const list = [...new Set((env.OPERATOR_EMAILS ?? '').toLowerCase().split(/[,\s]+/).map((s) => s.trim()).filter((s) => EMAIL.test(s) && s.length <= 254))];
  return list.length || !operatorDevEnabled(env) ? list : [DEV_EMAIL];   // 仮の入口だけのとき（一覧が空）は、見本のアドレス 1 つ
}
const maskEmail = (e: string) => e.replace(/^(.).*(@.*)$/, '$1***$2').slice(0, 80);
const spec = (v: unknown): string => { const s = str(v, 80); if (s && !/^[A-Za-z0-9_.:\-\/]+$/.test(s)) throw bad('モデルの名前は、半角の英数字と . _ - : / だけで入れてください。'); return s; };
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;

interface Op { email: string; dev: boolean }
type OpEnv = { Variables: { op: Op } };

export async function opLog(db: Db, email: string, action: string, target = '', detail: Record<string, unknown> = {}): Promise<void> {
  await db.q('insert into operator_log (email, action, target, detail) values ($1,$2,$3,$4::jsonb)', [email, action, target, JSON.stringify(detail)]);
}

/* ================= 利用量と原価の集計（本文は読まない。ai_usage と、名前を出すための表だけ） ================= */
export const USAGE_GROUPS = ['org', 'nursery', 'user', 'feature', 'model', 'day'] as const;
export type UsageGroup = (typeof USAGE_GROUPS)[number];
const FEATURE_SQL = `coalesce(nullif(a.feature, ''), a.kind)`;
const DAY_SQL = `to_char(a.at at time zone 'Asia/Tokyo', 'YYYY-MM-DD')`;
// アカウントは、ログインID と役割で見分ける（人の名前は出さない）
const GROUP_SQL: Record<UsageGroup, { key: string; label: string; sub: string }> = {
  org: { key: `a.org_id::text`, label: `max(o.name)`, sub: `max(o.code)` },
  nursery: { key: `a.org_id::text || '/' || coalesce(a.nursery_id::text, '')`, label: `coalesce(max(n.name), '（園なし・本部）')`, sub: `max(o.name)` },
  user: { key: `a.org_id::text || '/' || coalesce(a.user_id::text, '')`, label: `coalesce(max(u.login_id), '（消えたアカウント）')`, sub: `max(o.name) || coalesce(' ／ ' || max(n.name), '') || coalesce(' ／ ' || max(u.role), '')` },
  feature: { key: FEATURE_SQL, label: `max(${FEATURE_SQL})`, sub: `''` },
  model: { key: `a.provider || ' / ' || a.model || ' / ' || a.tier`, label: `max(a.provider || ' / ' || a.model)`, sub: `max(a.tier)` },
  day: { key: DAY_SQL, label: `max(${DAY_SQL})`, sub: `''` },
};
const AGG = `count(*)::int as calls, (count(*) filter (where not a.ok))::int as errors, coalesce(sum(a.tokens_in), 0)::float8 as "tokensIn", coalesce(sum(a.tokens_out), 0)::float8 as "tokensOut",
  coalesce(sum(a.images), 0)::int as images, coalesce(round(avg(a.ms)), 0)::int as "avgMs", coalesce(sum(a.cost), 0)::float8 as cost, coalesce(max(a.currency), '') as currency,
  (count(distinct a.currency) filter (where a.currency <> ''))::int as currencies, (count(*) filter (where a.cost is null))::int as unpriced, (count(*) filter (where a.estimated))::int as estimated`;
export interface UsageRow { key: string; label: string; sub: string; calls: number; errors: number; tokensIn: number; tokensOut: number; images: number; avgMs: number; cost: number; currency: string; currencies: number; unpriced: number; estimated: number }
export interface UsageQuery { from: string; to: string; group: UsageGroup; orgId: string | null }

/** 画面と CSV の問い合わせの形をそろえる。日付は日本の日付。期間は長くても 400 日。 */
export function usageQuery(q: { from?: unknown; to?: unknown; group?: unknown; orgId?: unknown }, now: Date): UsageQuery {
  const today = jstDate(now);
  const to = isDate(q.to) ? q.to : today;
  let from = isDate(q.from) ? q.from : new Date(Date.parse(to + 'T00:00:00Z') - 29 * 86400_000).toISOString().slice(0, 10);
  if (from > to) from = to;
  const min = new Date(Date.parse(to + 'T00:00:00Z') - 399 * 86400_000).toISOString().slice(0, 10); if (from < min) from = min;
  return { from, to, group: (USAGE_GROUPS as readonly string[]).includes(String(q.group)) ? (q.group as UsageGroup) : 'org', orgId: uuidOrNull(q.orgId) };
}
const RANGE = `a.at >= ($1::date::timestamp at time zone 'Asia/Tokyo') and a.at < (($2::date + 1)::timestamp at time zone 'Asia/Tokyo') and ($3::uuid is null or a.org_id = $3)`;
const FROM = `from ai_usage a join orgs o on o.id = a.org_id left join nurseries n on n.id = a.nursery_id left join users u on u.id = a.user_id`;
export async function usageReport(db: Db, q: UsageQuery): Promise<{ rows: UsageRow[]; total: UsageRow; daily: UsageRow[] }> {
  const p = [q.from, q.to, q.orgId]; const g = GROUP_SQL[q.group];
  const rows = await db.q<UsageRow>(`select ${g.key} as key, ${g.label} as label, ${g.sub} as sub, ${AGG} ${FROM} where ${RANGE} group by 1 order by ${q.group === 'day' ? '1' : 'calls desc, 1'} limit 2000`, p);
  const total = (await db.one<UsageRow>(`select '' as key, '合計' as label, '' as sub, ${AGG} ${FROM} where ${RANGE}`, p))!;
  const daily = q.group === 'day' ? rows : await db.q<UsageRow>(`select ${DAY_SQL} as key, max(${DAY_SQL}) as label, '' as sub, ${AGG} ${FROM} where ${RANGE} group by 1 order by 1`, p);
  return { rows, total, daily };
}
const GROUP_LABEL: Record<UsageGroup, string> = { org: '法人', nursery: '園', user: 'アカウント', feature: '機能', model: 'モデル', day: '日' };
/** CSV（Excel でそのまま開けるように BOM つき）。「=」などで始まる文字は、式として動かないように ' を付ける。 */
export function usageCsv(q: UsageQuery, r: { rows: UsageRow[]; total: UsageRow }): string {
  const cell = (v: unknown) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s) && typeof v !== 'number') s = "'" + s; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = [GROUP_LABEL[q.group], '補足', '回数', 'エラー数', '入力トークン', '出力トークン', '画像の枚数', '平均の時間（ミリ秒）', '原価', '通貨', '単価なしの回数', 'トークンが概算の回数'];
  const line = (x: UsageRow) => [x.label, x.sub, x.calls, x.errors, x.tokensIn, x.tokensOut, x.images, x.avgMs, Math.round(x.cost * 1e6) / 1e6, x.currencies > 1 ? '（通貨が混ざっています）' : x.currency, x.unpriced, x.estimated].map(cell).join(',');
  return '\uFEFF' + [`期間,${q.from},${q.to}`, head.map(cell).join(','), ...r.rows.map(line), line(r.total)].join('\r\n') + '\r\n';
}

/* ================= 運営者の画面と API ================= */
export function operatorRoutes(app: Hono<Env>, deps: Deps): void {
  const { db } = deps;
  const op = new Hono<OpEnv>();
  const secure = () => process.env.COOKIE_SECURE === '1';
  const originOf = (c: { req: C['req'] }): string => {
    const fixed = (process.env.APP_BASE_URL ?? '').trim();
    if (fixed) { try { const u = new URL(fixed); if (u.protocol === 'https:' || u.protocol === 'http:') return u.origin; } catch { /* 下へ */ } }
    const u = new URL(c.req.url); const proto = (c.req.header('x-forwarded-proto') ?? '').split(',')[0]!.trim();
    return `${proto === 'https' || proto === 'http' ? proto + ':' : u.protocol}//${u.host}`;
  };
  const redirectUri = (c: { req: C['req'] }) => `${originOf(c)}/operator/api/login/callback`;
  const startSession = async (c: any, email: string, via: string) => {
    await db.q(`delete from operator_sessions where created_at < now() - interval '${MAX_HOURS} hours'`);
    const token = randomBytes(32).toString('base64url');
    await db.q('insert into operator_sessions (token_hash, email) values ($1,$2)', [sha(token), email]);
    setCookie(c, OP_COOKIE, token, { httpOnly: true, sameSite: 'Lax', path: OP_PATH, secure: secure(), maxAge: MAX_HOURS * 3600 });
    await opLog(db, email, 'login', '', { via });
  };

  op.use('*', async (c, next) => {
    c.header('cache-control', 'no-store');
    if (c.req.method !== 'GET' && c.req.header('x-hoiku') !== '1') throw new HttpError(403, 'CSRF', 'この操作はできません。画面を読み込み直してください。');
    await next();
  });

  /* ---------- 入る前に使えるもの ---------- */
  op.get('/login/options', (c) => c.json({ google: !!ssoConfig('google') && operatorEmails().length > 0, dev: operatorDevEnabled(), hasSession: !!getCookie(c, OP_COOKIE) }));   // hasSession：クッキーがあるかだけ（正しいかは /me で確かめる）
  op.get('/login/start', async (c) => {
    const cfg = ssoConfig('google'); if (!cfg || !operatorEmails().length) throw notFound();
    await db.q(`delete from login_states where created_at < now() - interval '${STATE_MINUTES} minutes'`);
    const state = randomBytes(24).toString('base64url'), secret = randomBytes(32).toString('base64url');
    await db.q('insert into login_states (state_hash, provider, browser_hash) values ($1,$2,$3)', [sha(state), 'operator', sha(secret)]);
    setCookie(c, SSO_COOKIE, secret, { httpOnly: true, sameSite: 'Lax', path: SSO_PATH, secure: secure(), maxAge: STATE_MINUTES * 60 });
    const k = pkceOf(secret, state);
    return c.redirect(authorizeUrl(cfg, redirectUri(c as any), state, k.challenge, k.nonce), 302);
  });
  /** Google から戻ってきたところ。確かめ済みのメールが OPERATOR_EMAILS にあるときだけ入れる。 */
  op.get('/login/callback', async (c) => {
    const cfg = ssoConfig('google'); if (!cfg) throw notFound();
    const back = (code: string) => c.redirect(`/operator?e=${code}`, 302);
    const secret = getCookie(c, SSO_COOKIE) ?? ''; deleteCookie(c, SSO_COOKIE, { path: SSO_PATH });
    const state = str(c.req.query('state'), 200), code = str(c.req.query('code'), 4000);
    const row = state ? await db.one<{ provider: string; browser_hash: string; fresh: boolean }>(`delete from login_states where state_hash = $1 returning provider, browser_hash, (created_at > now() - interval '${STATE_MINUTES} minutes') as fresh`, [sha(state)]) : null;
    if (!row || !row.fresh || row.provider !== 'operator' || !secret || row.browser_hash !== sha(secret)) return back('state');
    if (c.req.query('error') || !code) return back('cancel');
    let email: string;
    try {
      const k = pkceOf(secret, state);
      email = (await verifyIdToken(cfg, await exchangeCode(cfg, code, redirectUri(c as any), k.verifier), { nonce: k.nonce, now: deps.now() })).email;
    } catch (e) {
      if (!(e instanceof OidcError)) throw e;
      console.error('[operator-sso]', e.kind, e.message);   // 種類だけ（トークンやメールは書かない）
      return back('failed');
    }
    if (!operatorEmails().includes(email)) { await opLog(db, maskEmail(email), 'login_denied'); return back('denied'); }
    await startSession(c, email, 'google');
    return c.redirect('/operator', 302);
  });
  /** 手元の確認用の仮の入口。OPERATOR_DEV=1 のときだけ。COOKIE_SECURE=1（本番）では「ない」と同じ答え。 */
  op.post('/login/dev', async (c) => {
    if (!operatorDevEnabled()) throw notFound();
    const email = str((await c.req.json().catch(() => ({}))).email, 254).toLowerCase() || operatorEmails()[0]!;
    if (!operatorEmails().includes(email)) throw new HttpError(403, 'OPERATOR_DENIED', 'このメールアドレスは、運営者として登録されていません。');
    await startSession(c, email, 'dev');
    return c.json({ ok: true });
  });
  op.post('/logout', async (c) => {
    const t = getCookie(c, OP_COOKIE); if (t) await db.q('delete from operator_sessions where token_hash = $1', [sha(t)]);
    deleteCookie(c, OP_COOKIE, { path: OP_PATH });
    return c.json({ ok: true });
  });

  /* ---------- ここから下は、運営者として入っているときだけ ---------- */
  op.use('*', async (c, next) => {
    const t = getCookie(c, OP_COOKIE); const now = deps.now();
    const s = t ? await db.one<{ email: string; created_at: string; last_seen: string }>('select email, created_at, last_seen from operator_sessions where token_hash = $1', [sha(t)]) : null;
    const alive = !!s && operatorEmails().includes(s.email)   // 一覧から外したら、その場で入れなくなる
      && now.getTime() - new Date(s.last_seen).getTime() <= IDLE_MINUTES * 60_000 && now.getTime() - new Date(s.created_at).getTime() <= MAX_HOURS * 3600_000;
    if (!alive) { if (t && s) await db.q('delete from operator_sessions where token_hash = $1', [sha(t)]); throw new HttpError(401, 'NEED_OPERATOR', '運営者としてログインしてください。'); }
    if (now.getTime() - new Date(s!.last_seen).getTime() > 30_000) await db.q('update operator_sessions set last_seen = $2 where token_hash = $1', [sha(t!), now]);
    c.set('op', { email: s!.email, dev: operatorDevEnabled() });
    await next();
  });
  op.get('/me', (c) => c.json({ email: c.get('op').email, dev: c.get('op').dev, aiSample: deps.ai.sample, aiReal: deps.ai.real }));

  /* ---------- 法人：一覧・作成・停止／再開・設定・代表管理者のパスワード出し直し ---------- */
  const orgAi = (v: any) => ({ chat: typeof v?.chat === 'string' ? v.chat : '', premiumAllowed: v?.premiumAllowed !== false, imageMonthlyLimit: Number.isFinite(Number(v?.imageMonthlyLimit)) && v?.imageMonthlyLimit !== null && v?.imageMonthlyLimit !== '' ? Number(v.imageMonthlyLimit) : null, showCost: v?.showCost === true });
  const orgRows = async (id: string | null) => (await db.q(`select o.id, o.code, o.name, o.created_at as "createdAt", o.stopped_at as "stoppedAt", o.op_settings,
      (select count(*)::int from nurseries n where n.org_id = o.id) as nurseries,
      (select count(*)::int from users u where u.org_id = o.id and u.status = 'active' and u.deleted_at is null) as accounts,
      (select count(*)::int from users u where u.org_id = o.id and u.tier = 'premium' and u.status = 'active' and u.deleted_at is null) as "premiumAccounts",
      (select u.login_id from users u where u.org_id = o.id and u.is_owner and u.deleted_at is null order by u.created_at limit 1) as "ownerLogin",
      (select count(*)::int from ai_usage a where a.org_id = o.id and a.at > now() - interval '30 days') as calls30,
      (select coalesce(sum(a.cost), 0)::float8 from ai_usage a where a.org_id = o.id and a.at > now() - interval '30 days') as cost30,
      (select coalesce(max(a.currency), '') from ai_usage a where a.org_id = o.id and a.at > now() - interval '30 days') as currency30
    from orgs o where ($1::uuid is null or o.id = $1) order by o.created_at, o.code`, [id])).map(({ op_settings, ...o }) => ({ ...o, ai: orgAi(op_settings) }));
  op.get('/orgs', async (c) => c.json({ orgs: await orgRows(null) }));
  op.post('/orgs', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const code = str(b.code, 40).toLowerCase(), name = str(b.name, 60), login = (str(b.ownerLogin, 40) || 'rijicho').toLowerCase(), ownerName = str(b.ownerName, 40) || '代表管理者';
    if (!/^[a-z0-9-]{3,30}$/.test(code)) throw bad('法人コードは、半角の英数字と - だけ、3〜30 文字で入れてください（例：sakura-kai）。');
    if (!name) throw bad('法人の名前を入れてください。');
    if (!/^[a-z0-9._-]{3,40}$/.test(login)) throw bad('代表管理者のログインID は、半角の英数字 3 文字以上で入れてください。');
    if (await db.one('select 1 as x from orgs where code = $1', [code])) throw bad(`法人コード「${code}」は、もう使われています。`, 'DUPLICATE');
    const pw = initialPassword(); const hash = await hashPassword(pw);
    const org = await db.tx(async (t) => {
      const o = await t.one<{ id: string }>('insert into orgs (code, name) values ($1,$2) returning id', [code, name]);
      await t.q(`insert into users (org_id, login_id, name, role, pw_hash, is_owner) values ($1,$2,$3,'hq',$4,true)`, [o!.id, login, ownerName, hash]);
      return o!;
    });
    await opLog(db, c.get('op').email, 'org_create', org.id, { code });
    return c.json({ org: (await orgRows(org.id))[0], owner: { loginId: login, initialPassword: pw } });   // 初期パスワードは、この 1 回だけ返す
  });
  op.put('/orgs/:id', async (c) => {
    const id = uuidOrNull(c.req.param('id')); const b = await c.req.json().catch(() => ({}));
    const cur = id ? await db.one<{ id: string; name: string; stopped_at: string | null; op_settings: any }>('select id, name, stopped_at, op_settings from orgs where id = $1', [id]) : null;
    if (!cur) throw notFound();
    const changed: Record<string, unknown> = {};
    if (b.name !== undefined) { const name = str(b.name, 60); if (!name) throw bad('法人の名前を入れてください。'); if (name !== cur.name) { await db.q('update orgs set name = $2 where id = $1', [cur.id, name]); changed.name = true; } }
    if (b.ai && typeof b.ai === 'object') {
      const next = orgAi(cur.op_settings);
      if (b.ai.chat !== undefined) next.chat = spec(b.ai.chat);
      if (typeof b.ai.premiumAllowed === 'boolean') next.premiumAllowed = b.ai.premiumAllowed;
      if (typeof b.ai.showCost === 'boolean') next.showCost = b.ai.showCost;
      if (b.ai.imageMonthlyLimit !== undefined) {
        const v = b.ai.imageMonthlyLimit;
        if (v === null || v === '') next.imageMonthlyLimit = null;
        else { const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > 1_000_000) throw bad('画像の月の上限は、0 以上の整数で入れてください（空にすると上限なし）。'); next.imageMonthlyLimit = n; }
      }
      await db.q('update orgs set op_settings = $2::jsonb where id = $1', [cur.id, JSON.stringify(next)]); changed.ai = next;
    }
    if (typeof b.stopped === 'boolean' && b.stopped !== !!cur.stopped_at) {
      await db.q('update orgs set stopped_at = $2 where id = $1', [cur.id, b.stopped ? deps.now() : null]);
      if (b.stopped) await db.q('delete from sessions where org_id = $1', [cur.id]);   // 使っている人は、その場でログアウトになる
      await audit(db, { orgId: cur.id, id: null }, b.stopped ? 'operator_org_stop' : 'operator_org_resume');   // 法人の側の記録にも残す
      changed.stopped = b.stopped;
    }
    await opLog(db, c.get('op').email, 'org_update', cur.id, changed);
    return c.json({ org: (await orgRows(cur.id))[0] });
  });
  op.post('/orgs/:id/owner-reset', async (c) => {
    const id = uuidOrNull(c.req.param('id'));
    const u = id ? await db.one<{ id: string; login_id: string }>(`select id, login_id from users where org_id = $1 and is_owner and role = 'hq' and deleted_at is null order by created_at limit 1`, [id]) : null;
    if (!u) throw notFound();
    const pw = initialPassword();
    await db.q(`update users set pw_hash = $2, must_change = true, status = 'active' where id = $1`, [u.id, await hashPassword(pw)]);
    await db.q('delete from sessions where user_id = $1', [u.id]);
    // 出し直したパスワードで入った人が、そのまま相談履歴を読めないように：「相談履歴を読める権限」は法人の全員から外す（付け直しは代表管理者が行い、記録に残る）。
    // 本部の人のホームにも知らせを出す（気づけるように）。※ これでも「運営者が代表管理者として入れる」こと自体は残る（70-integrated 6 章 7）。
    const revoked = await db.q<{ id: string }>('update users set can_audit = false where org_id = $1 and can_audit returning id', [id]);
    await db.q(`insert into notices (org_id, kind, title, body, target) values ($1, 'notice', $2, $3, $4::jsonb)`, [id, '運営者が、代表管理者のパスワードを出し直しました',
      '心あたりがないときは、代表管理者に確かめてください。安全のため、「相談履歴を読める権限」は いったん全員から外しました。要るときは、代表管理者が付け直してください。', JSON.stringify({ nurseries: [], roles: ['hq'] })]);
    await audit(db, { orgId: id!, id: null }, 'operator_password_reset', u.id, { auditRevoked: revoked.length });
    await opLog(db, c.get('op').email, 'owner_reset', id!);
    return c.json({ owner: { loginId: u.login_id, initialPassword: pw } });
  });

  /* ---------- 全体の AI の設定（標準・下書き用・上位モデル）。鍵は環境変数だけ（ここでは見せない・変えられない） ---------- */
  const aiSettings = async () => {
    const r = await db.one<{ value: any }>(`select value from app_settings where key = 'ai'`); const v = r?.value ?? {};
    return { ai: { chat: str(v.chat, 80), fast: str(v.fast, 80), premium: str(v.premium, 80) }, now: deps.ai.describe?.() ?? null, providers: PROVIDER_IDS, aiSample: deps.ai.sample, aiReal: deps.ai.real };
  };
  op.get('/settings', async (c) => c.json(await aiSettings()));
  op.put('/settings', async (c) => {
    const b = (await c.req.json().catch(() => ({}))).ai ?? {};
    const v = { chat: spec(b.chat), fast: spec(b.fast), premium: spec(b.premium) };
    await db.q(`insert into app_settings (key, value, updated_at) values ('ai', $1::jsonb, now()) on conflict (key) do update set value = excluded.value, updated_at = now()`, [JSON.stringify(v)]);
    await syncAiSettings(db, deps.ai, Date.now(), true);   // この機械では すぐ反映（ほかの機械は 1 分以内）
    await opLog(db, c.get('op').email, 'ai_settings', '', v);
    return c.json(await aiSettings());
  });

  /* ---------- 単価表（足していく。前の単価も残る） ---------- */
  op.get('/prices', async (c) => c.json({ prices: await listPrices(db), today: jstDate(deps.now()), models: await db.q(`select provider, model, count(*)::int as calls, (count(*) filter (where cost is null))::int as unpriced from ai_usage where provider <> '' and model <> '' group by 1, 2 order by 1, 2`) }));
  op.post('/prices', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const provider = spec(b.provider).slice(0, 30), model = spec(b.model), currency = str(b.currency, 3).toUpperCase() || 'USD';
    if (!provider || !model) throw bad('提供元とモデルの名前を入れてください。');
    if (!/^[A-Z]{3}$/.test(currency)) throw bad('通貨は、USD や JPY のように 3 文字で入れてください。');
    if (!isDate(b.effectiveFrom)) throw bad('適用開始日を入れてください。');
    const money = (v: unknown, label: string) => { const n = v === '' || v == null ? 0 : Number(v); if (!Number.isFinite(n) || n < 0 || n > 1_000_000_000) throw bad(`${label}は、0 以上の数字で入れてください。`); return n; };
    const r = await db.one<{ id: number }>(`insert into ai_prices (provider, model, in_per_m, out_per_m, per_image, currency, effective_from, created_by) values ($1,$2,$3,$4,$5,$6,$7::date,$8) returning id`,
      [provider, model, money(b.inPerM, '入力の単価'), money(b.outPerM, '出力の単価'), money(b.perImage, '画像 1 枚の単価'), currency, b.effectiveFrom, c.get('op').email]);
    await opLog(db, c.get('op').email, 'price_add', String(r!.id), { provider, model, effectiveFrom: b.effectiveFrom });
    return c.json({ prices: await listPrices(db) });
  });
  op.delete('/prices/:id', async (c) => {
    const id = Number(c.req.param('id')); if (!Number.isInteger(id) || id <= 0) throw notFound();
    if (await db.one('select 1 as x from ai_usage where price_id = $1 limit 1', [id])) throw bad('この単価は、もう原価の計算に使われているので消せません。単価が変わったときは、新しい適用開始日で足してください。', 'IN_USE');
    const r = await db.one('delete from ai_prices where id = $1 returning id', [id]); if (!r) throw notFound();
    await opLog(db, c.get('op').email, 'price_delete', String(id));
    return c.json({ prices: await listPrices(db) });
  });

  /* ---------- 利用量と原価 ---------- */
  op.get('/usage', async (c) => { const q = usageQuery(c.req.query(), deps.now()); return c.json({ ...q, ...(await usageReport(db, q)) }); });
  op.get('/usage.csv', async (c) => {
    const q = usageQuery(c.req.query(), deps.now()); const csv = usageCsv(q, await usageReport(db, q));
    await opLog(db, c.get('op').email, 'usage_csv', q.orgId ?? '', { from: q.from, to: q.to, group: q.group });
    return new Response(csv, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="hoiku-usage-${q.group}-${q.from}_${q.to}.csv"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
  });
  /** 単価がまだ無かった記録（原価が空）にだけ、その日に効いていた単価を当てる。もう確定した原価は変えない。 */
  op.post('/usage/recost', async (c) => {
    const r = await db.q(`update ai_usage a set cost = round((a.tokens_in * p.in_per_m + a.tokens_out * p.out_per_m) / 1000000 + a.images * p.per_image, 6), currency = p.currency, price_id = p.id
      from ai_prices p where a.cost is null and p.id = (select p2.id from ai_prices p2 where p2.provider = a.provider and p2.model = a.model and p2.effective_from <= (a.at at time zone 'Asia/Tokyo')::date order by p2.effective_from desc, p2.id desc limit 1)
      returning a.id`);
    await opLog(db, c.get('op').email, 'usage_recost', '', { rows: r.length });
    return c.json({ updated: r.length });
  });

  /* ---------- 配置の確かめ：接続元の見分け方（CLIENT_IP_FROM_RIGHT）が合っているか ---------- */
  // 開いた運営者 自身の接続元と、X-Forwarded-For に入っていた数だけを返す（記録には残さない）。使い方は README の 8.6
  op.get('/client-ip', (c) => {
    const xff = c.req.header('x-forwarded-for');
    return c.json({ count: String(xff ?? '').split(',').map((v) => v.trim()).filter(Boolean).length, fromRight: clientIpFromRight(), picked: clientIp(xff) });
  });

  /* ---------- 操作の記録 ---------- */
  op.get('/log', async (c) => c.json({ log: await db.q(`select l.id, l.email, l.action, l.target, l.detail, l.at, coalesce(o.name, '') as "orgName" from operator_log l left join orgs o on o.id::text = l.target order by l.at desc, l.id desc limit 200`) }));

  op.all('*', () => { throw notFound(); });
  app.route('/operator/api', op as any);

  /* ---------- 画面（法人の画面とは別のファイル） ---------- */
  const page = async () => new Response(await readFile(OP_HTML), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  app.get('/operator', page);
  app.get('/operator/*', page);
}

/* ================= 法人の画面「利用のようす」（本部）：自分の法人の AI の回数。原価の目安は、運営者が「見せる」にしたときだけ ================= */
export function orgUsageRoutes(app: Hono<Env>, deps: Deps): void {
  const { db } = deps;
  app.get('/api/usage/ai', async (c) => {
    const me = requireFeature(c, 'usage'); if (me.role !== 'hq') throw new HttpError(403, 'FORBIDDEN', 'この操作はできません。');
    const showCost = me.orgSettings.ai?.showCost === true;
    const rows = await db.q<{ feature: string; calls: number; errors: number; cost: number; currency: string; unpriced: number }>(`select ${FEATURE_SQL} as feature, count(*)::int as calls, (count(*) filter (where not a.ok))::int as errors,
        coalesce(sum(a.cost), 0)::float8 as cost, coalesce(max(a.currency), '') as currency, (count(*) filter (where a.cost is null))::int as unpriced
      from ai_usage a where a.org_id = $1 and a.at > now() - interval '30 days' group by 1 order by calls desc, 1`, [me.orgId]);
    const sum = (k: 'calls' | 'errors' | 'cost' | 'unpriced') => rows.reduce((a, r) => a + Number(r[k]), 0);
    return c.json({
      days: 30, calls: sum('calls'), errors: sum('errors'), showCost,
      features: rows.map((r) => ({ feature: r.feature, calls: r.calls, ...(showCost ? { cost: r.cost } : {}) })),
      ...(showCost ? { cost: Math.round(sum('cost') * 1e4) / 1e4, currency: rows.find((r) => r.currency)?.currency ?? '', unpriced: sum('unpriced') } : {}),
      images: await imageQuota(db, me, deps.now()),
    });
  });
}
