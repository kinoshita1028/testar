// アプリ本体：ログイン・ホーム・基本データ（園・クラス・職員）・権限の付与・設定。相談と書類は別ファイル。
import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, normalize, extname } from 'node:path';
import { type Me, hashPassword, verifyPassword, initialPassword, createSession, loadSession, dropSession, dropUserSessions, tooManyFailures, isLeader, idleMinutes } from './auth.ts';
import { HttpError, bad, forbidden, notFound, type Deps, type Env, str, isUuid, uuidOrNull, can, requireRole, audit, bump, ROLE_WORDS } from './http.ts';
import { consultRoutes } from './consult.ts';
import { docRoutes } from './docs.ts';
import { connectRoutes } from './connect.ts';
import { fiscalYearOf, todayJst } from './materials.ts';

const WEB = fileURLToPath(new URL('../web/', import.meta.url));
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
const COOKIE = 'hoiku_sid';

/** 使うほど開く機能。毎日の仕事に要るものは入れない（便利さとあそびだけ）。 */
export const UNLOCKS = [
  { key: 'play_friends', title: 'あそびばに なかまが ふえる', hint: '書類を 1 回つくる', counter: 'docs', need: 1 },
  { key: 'play_colors', title: 'でんしゃの 色が ふえる', hint: 'AIに 3 回相談する', counter: 'consults', need: 3 },
  { key: 'pin_templates', title: 'よく使う書式を ホームに置ける', hint: '書類を 3 回つくる', counter: 'docs', need: 3 },
  { key: 'quick_questions', title: 'よく聞くことを ホームに置ける', hint: 'AIに 5 回相談する', counter: 'consults', need: 5 },
  { key: 'buddy', title: 'ホームの なかまを えらべる', hint: 'あそびばを 3 回ひらく', counter: 'plays', need: 3 },
] as const;
export function unlocksOf(me: Me) {
  const all = !!me.orgSettings.unlockAll;
  return UNLOCKS.map((u) => { const have = Number(me.counters[u.counter] ?? 0); return { key: u.key, title: u.title, hint: u.hint, need: u.need, have: Math.min(have, u.need), open: all || have >= u.need }; });
}

export function createApp(deps: Deps): Hono<Env> {
  const { db } = deps;
  const app = new Hono<Env>();
  const secure = process.env.COOKIE_SECURE === '1';

  app.onError((e, c) => {
    if (e instanceof HttpError) return c.json({ error: { code: e.code, message: e.message } }, e.status as any);
    const code = (e as any)?.code;
    if (typeof code === 'string' && code.startsWith('AI_')) return c.json({ error: { code, message: (e as Error).message } }, 502);
    console.error('[error]', c.req.method, new URL(c.req.url).pathname, (e as Error)?.name, String((e as Error)?.message ?? '').slice(0, 200));
    return c.json({ error: { code: 'SERVER', message: 'うまくいきませんでした。少し待ってから、もう一度ためしてください。' } }, 500);
  });

  app.use('*', async (c, next) => {
    await next();
    c.header('x-content-type-options', 'nosniff'); c.header('referrer-policy', 'same-origin'); c.header('x-frame-options', 'DENY');
    c.header('permissions-policy', 'microphone=(self), camera=(), geolocation=()');
    c.header('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  });

  app.get('/healthz', async (c) => { await db.one('select 1 as ok'); return c.json({ ok: true }); });

  /* ---------- API：ログインの前に使えるもの ---------- */
  app.use('/api/*', async (c, next) => {
    c.header('cache-control', 'no-store');
    if (c.req.method !== 'GET' && c.req.header('x-hoiku') !== '1') throw new HttpError(403, 'CSRF', 'この操作はできません。画面を読み込み直してください。');
    await next();
  });
  app.get('/api/org/:code', async (c) => {
    const o = await db.one('select name, settings from orgs where code = $1', [c.req.param('code').toLowerCase()]);
    if (!o) throw new HttpError(404, 'NO_ORG', '法人コードが見つかりません。もう一度たしかめてください。');
    return c.json({ name: o.name, allowPersonal: o.settings?.allowPersonal !== false, aiReal: deps.ai.real });
  });
  app.post('/api/login', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const orgCode = str(b.orgCode, 60).toLowerCase(), loginId = str(b.loginId, 60).toLowerCase(), password = typeof b.password === 'string' ? b.password : '';
    const wrong = new HttpError(401, 'LOGIN_FAILED', 'ログインID か パスワードが ちがいます。');
    if (!orgCode || !loginId || !password) throw wrong;
    if (await tooManyFailures(db, orgCode, loginId)) throw new HttpError(429, 'LOCKED', '何回かまちがえたので、15分のあいだログインを止めています。少し待つか、園長・本部に新しいパスワードを出してもらってください。');
    const u = await db.one(`select u.id, u.org_id, u.pw_hash, u.status, o.settings from users u join orgs o on o.id = u.org_id where o.code = $1 and u.login_id = $2`, [orgCode, loginId]);
    const ok = !!u && u.status === 'active' && (await verifyPassword(password, u.pw_hash));
    if (!u) await verifyPassword(password, 's1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
    await db.q('insert into login_attempts (org_code, login_id, ok) values ($1,$2,$3)', [orgCode, loginId, ok]);
    if (!ok) throw wrong;
    const personal = !!b.personal && u.settings?.allowPersonal !== false;
    const token = await createSession(db, u, personal);
    setCookie(c, COOKIE, token, { httpOnly: true, sameSite: 'Lax', path: '/', secure, maxAge: personal ? 60 * 60 * 24 * 30 : undefined });
    await audit(db, { orgId: u.org_id, id: u.id }, 'login');
    return c.json({ ok: true });
  });
  app.post('/api/logout', async (c) => {
    const t = getCookie(c, COOKIE); if (t) await dropSession(db, t);
    deleteCookie(c, COOKIE, { path: '/' }); c.header('clear-site-data', '"cache", "storage"');
    return c.json({ ok: true });
  });

  /* ---------- ここから下はログインが要る ---------- */
  app.use('/api/*', async (c, next) => {
    const me = await loadSession(db, getCookie(c, COOKIE), deps.now());
    if (!me) throw new HttpError(401, 'NEED_LOGIN', 'ログインしてください。');
    const path = new URL(c.req.url).pathname;
    if (me.mustChange && !['/api/me', '/api/password'].includes(path)) throw new HttpError(403, 'MUST_CHANGE', 'はじめに、自分のパスワードを決めてください。');
    c.set('me', me);
    await next();
  });

  const myClasses = (me: Me, fy: number) => db.q(`select c.id, c.name, c.age, c.headcount, c.nursery_id, (cs.user_id is not null) as mine
    from classes c left join class_staff cs on cs.class_id = c.id and cs.user_id = $2
    where c.org_id = $1 and c.fiscal_year = $3 and ($4::uuid is null or c.nursery_id = $4) order by (cs.user_id is null), c.sort, c.name`, [me.orgId, me.id, fy, me.role === 'hq' ? null : me.nurseryId]);

  app.get('/api/me', async (c) => {
    const me = c.get('me'); const today = todayJst(deps.now()); const fy = fiscalYearOf(today);
    const auditors = await db.q<{ name: string }>(`select name from users where org_id = $1 and can_audit and role = 'hq' and status = 'active' order by name`, [me.orgId]);
    return c.json({
      user: { id: me.id, name: me.name, loginId: me.loginId, role: me.role, nurseryId: me.nurseryId, nurseryName: me.nurseryName, isOwner: me.isOwner, canAudit: me.canAudit, mustChange: me.mustChange, prefs: me.prefs, personal: me.personal },
      org: { code: me.orgCode, name: me.orgName, settings: { idleMinutes: idleMinutes(me), unlockAll: !!me.orgSettings.unlockAll, allowPersonal: me.orgSettings.allowPersonal !== false } },
      today, fiscalYear: fy, classes: me.mustChange ? [] : await myClasses(me, fy), auditors: auditors.map((a) => a.name), unlocks: unlocksOf(me), aiReal: deps.ai.real,
    });
  });
  app.post('/api/password', async (c) => {
    const me = c.get('me'); const b = await c.req.json().catch(() => ({}));
    const cur = typeof b.current === 'string' ? b.current : '', nw = typeof b.next === 'string' ? b.next : '';
    if (nw.length < 8 || nw.length > 128) throw bad('新しいパスワードは 8 文字以上にしてください。');
    const u = await db.one('select pw_hash from users where id = $1', [me.id]);
    if (!(await verifyPassword(cur, u.pw_hash))) throw bad('いまのパスワードが ちがいます。');
    if (cur === nw) throw bad('いまと同じパスワードは使えません。');
    await db.q('update users set pw_hash = $2, must_change = false where id = $1', [me.id, await hashPassword(nw)]);
    await audit(db, me, 'password_change');
    return c.json({ ok: true });
  });
  app.put('/api/prefs', async (c) => {
    const me = c.get('me'); const b = await c.req.json().catch(() => ({})); const open = new Set(unlocksOf(me).filter((u) => u.open).map((u) => u.key));
    const p: Record<string, unknown> = { ...me.prefs };
    if (typeof b.quiet === 'boolean') p.quiet = b.quiet;
    if (Array.isArray(b.pinnedTemplates) && open.has('pin_templates')) p.pinnedTemplates = b.pinnedTemplates.filter(isUuid).slice(0, 4);
    if (Array.isArray(b.quickQuestions) && open.has('quick_questions')) p.quickQuestions = b.quickQuestions.map((x: unknown) => str(x, 80)).filter(Boolean).slice(0, 4);
    if (typeof b.buddy === 'string' && open.has('buddy') && ['mojapo', 'piyo', 'mimi', 'moko', 'ho'].includes(b.buddy)) p.buddy = b.buddy;
    await db.q('update users set prefs = $2::jsonb where id = $1', [me.id, JSON.stringify(p)]);
    return c.json({ prefs: p });
  });
  app.post('/api/play/ping', async (c) => { await bump(db, c.get('me'), 'plays'); return c.json({ ok: true }); });

  /* ---------- ホーム（役割ごと） ---------- */
  app.get('/api/home', async (c) => {
    const me = c.get('me');
    const conversations = await db.q(`select id, title, updated_at from conversations where org_id = $1 and user_id = $2 and not archived order by updated_at desc limit 3`, [me.orgId, me.id]);
    const drafts = me.role === 'hq' ? [] : await db.q(`select id, title, status, doc_date, updated_at from documents where org_id = $1 and user_id = $2 and status in ('draft','returned') order by updated_at desc limit 3`, [me.orgId, me.id]);
    const out: Record<string, unknown> = { conversations, drafts, unlocks: unlocksOf(me) };
    const pins: string[] = Array.isArray(me.prefs.pinnedTemplates) ? me.prefs.pinnedTemplates.filter(isUuid) : [];
    out.pinnedTemplates = pins.length ? await db.q(`select id, name from templates where org_id = $1 and id = any($2::uuid[]) and published and (nursery_id is null or nursery_id = $3 or $4)`, [me.orgId, pins, me.nurseryId, me.role === 'hq']) : [];
    if (isLeader(me)) {
      out.reviews = await db.q(`select d.id, d.title, d.status, d.doc_date, d.updated_at, u.name as writer from documents d join users u on u.id = d.user_id
        where d.org_id = $1 and d.nursery_id = $2 and d.user_id <> $3 and d.status in ('requested','recheck') order by d.updated_at limit 20`, [me.orgId, me.nurseryId, me.id]);
      out.counts = await db.one(`select (select count(*)::int from classes where org_id = $1 and nursery_id = $2 and fiscal_year = $3) as classes,
        (select count(*)::int from users where org_id = $1 and nursery_id = $2 and status = 'active') as staff,
        (select count(*)::int from materials where org_id = $1 and (nursery_id is null or nursery_id = $2) and audience in ('all','leaders')) as materials`, [me.orgId, me.nurseryId, fiscalYearOf(todayJst(deps.now()))]);
    }
    if (me.role === 'hq') {
      out.counts = await db.one(`select (select count(*)::int from nurseries where org_id = $1) as nurseries, (select count(*)::int from users where org_id = $1 and status = 'active') as staff,
        (select count(*)::int from materials where org_id = $1) as materials, (select count(*)::int from templates where org_id = $1) as templates,
        (select count(*)::int from templates where org_id = $1 and not published) as "unpublished", (select count(*)::int from materials where org_id = $1 and status = 'failed') as "failedMaterials"`, [me.orgId]);
      out.reviews = await db.q(`select d.id, d.title, d.status, d.doc_date, d.updated_at, u.name as writer, coalesce(n.name,'') as nursery from documents d join users u on u.id = d.user_id left join nurseries n on n.id = d.nursery_id
        where d.org_id = $1 and d.user_id <> $2 and d.status in ('requested','recheck') and u.role in ('director','chief') order by d.updated_at limit 10`, [me.orgId, me.id]);
    }
    return c.json(out);
  });

  /* ---------- 園 ---------- */
  app.get('/api/nurseries', async (c) => {
    const me = c.get('me');
    return c.json({ nurseries: await db.q(`select n.id, n.name, (select count(*)::int from users u where u.nursery_id = n.id and u.status = 'active') as staff from nurseries n where n.org_id = $1 and ($2::uuid is null or n.id = $2) order by n.sort, n.name`, [me.orgId, me.role === 'hq' ? null : me.nurseryId]) });
  });
  app.post('/api/nurseries', async (c) => {
    const me = c.get('me'); requireRole(me, 'hq'); const name = str((await c.req.json()).name, 60); if (!name) throw bad('園の名前を入れてください。');
    const r = await db.one('insert into nurseries (org_id, name, sort) values ($1,$2,(select coalesce(max(sort),0)+1 from nurseries where org_id = $1)) returning id, name', [me.orgId, name]);
    await audit(db, me, 'nursery_create', r.id); return c.json({ nursery: r });
  });
  app.put('/api/nurseries/:id', async (c) => {
    const me = c.get('me'); requireRole(me, 'hq'); const name = str((await c.req.json()).name, 60); if (!name) throw bad('園の名前を入れてください。');
    const r = await db.one('update nurseries set name = $3 where org_id = $1 and id = $2 returning id, name', [me.orgId, uuidOrNull(c.req.param('id')), name]);
    if (!r) throw notFound(); return c.json({ nursery: r });
  });

  /* ---------- クラス ---------- */
  app.get('/api/classes', async (c) => {
    const me = c.get('me'); const fy = Number(c.req.query('fy')) || fiscalYearOf(todayJst(deps.now()));
    const nid = me.role === 'hq' ? uuidOrNull(c.req.query('nurseryId')) : me.nurseryId;
    const rows = await db.q(`select c.id, c.name, c.age, c.headcount, c.nursery_id, c.fiscal_year, n.name as nursery,
        coalesce((select json_agg(json_build_object('id', u.id, 'name', u.name) order by u.name) from class_staff cs join users u on u.id = cs.user_id where cs.class_id = c.id), '[]'::json) as staff
      from classes c join nurseries n on n.id = c.nursery_id where c.org_id = $1 and c.fiscal_year = $2 and ($3::uuid is null or c.nursery_id = $3) order by n.sort, c.sort, c.name`, [me.orgId, fy, nid]);
    return c.json({ classes: rows, fiscalYear: fy });
  });
  const saveClass = async (me: Me, id: string | null, b: any) => {
    const name = str(b.name, 40); if (!name) throw bad('クラスの名前を入れてください。');
    const nurseryId = me.role === 'hq' ? uuidOrNull(b.nurseryId) : me.nurseryId; if (!nurseryId || !can.manageClass(me, nurseryId)) throw forbidden();
    if (!(await db.one('select 1 as x from nurseries where org_id = $1 and id = $2', [me.orgId, nurseryId]))) throw notFound();
    const fy = Number(b.fiscalYear) || fiscalYearOf(todayJst(deps.now())); const head = Math.max(0, Math.min(200, Number(b.headcount) || 0));
    const staffIds: string[] = Array.isArray(b.staffIds) ? b.staffIds.filter(isUuid) : [];
    return db.tx(async (t) => {
      let row;
      if (id) { row = await t.one('update classes set name = $3, age = $4, headcount = $5 where org_id = $1 and id = $2 and nursery_id = $6 returning id', [me.orgId, id, name, str(b.age, 20), head, nurseryId]); if (!row) throw notFound(); }
      else row = await t.one('insert into classes (org_id, nursery_id, name, age, headcount, fiscal_year, sort) values ($1,$2,$3,$4,$5,$6,(select coalesce(max(sort),0)+1 from classes where org_id = $1 and nursery_id = $2)) returning id', [me.orgId, nurseryId, name, str(b.age, 20), head, fy]);
      await t.q('delete from class_staff where class_id = $1', [row.id]);
      for (const uid of staffIds) await t.q(`insert into class_staff (org_id, class_id, user_id) select $1, $2, u.id from users u where u.id = $3 and u.org_id = $1 and u.nursery_id = $4 on conflict do nothing`, [me.orgId, row.id, uid, nurseryId]);
      return row.id as string;
    });
  };
  app.post('/api/classes', async (c) => { const me = c.get('me'); const id = await saveClass(me, null, await c.req.json()); await audit(db, me, 'class_create', id); return c.json({ id }); });
  app.put('/api/classes/:id', async (c) => { const me = c.get('me'); const id = await saveClass(me, uuidOrNull(c.req.param('id')) ?? '00000000-0000-0000-0000-000000000000', await c.req.json()); await audit(db, me, 'class_update', id); return c.json({ id }); });
  app.delete('/api/classes/:id', async (c) => {
    const me = c.get('me'); const row = await db.one('select id, nursery_id from classes where org_id = $1 and id = $2', [me.orgId, uuidOrNull(c.req.param('id'))]);
    if (!row) throw notFound(); if (!can.manageClass(me, row.nursery_id)) throw forbidden();
    await db.q('delete from classes where id = $1', [row.id]); await audit(db, me, 'class_delete', row.id); return c.json({ ok: true });
  });
  app.post('/api/classes/copy-year', async (c) => {
    const me = c.get('me'); const b = await c.req.json(); const nurseryId = me.role === 'hq' ? uuidOrNull(b.nurseryId) : me.nurseryId;
    if (!nurseryId || !can.manageClass(me, nurseryId)) throw forbidden();
    const to = Number(b.toYear); if (!to) throw bad('年度を選んでください。');
    if (await db.one('select 1 as x from classes where org_id = $1 and nursery_id = $2 and fiscal_year = $3 limit 1', [me.orgId, nurseryId, to])) throw bad(`${to}年度のクラスは、もう登録されています。`);
    const r = await db.q(`insert into classes (org_id, nursery_id, name, age, headcount, fiscal_year, sort) select org_id, nursery_id, name, age, headcount, $4, sort from classes where org_id = $1 and nursery_id = $2 and fiscal_year = $3 returning id`, [me.orgId, nurseryId, to - 1, to]);
    return c.json({ copied: r.length });
  });

  /* ---------- 職員 ---------- */
  const userList = (me: Me, nurseryId: string | null) => db.q(`select u.id, u.login_id, u.name, u.role, u.nursery_id, coalesce(n.name,'') as nursery, u.status, u.must_change, u.is_owner, u.can_audit,
      coalesce((select json_agg(json_build_object('id', c.id, 'name', c.name)) from class_staff cs join classes c on c.id = cs.class_id where cs.user_id = u.id and c.fiscal_year = $3), '[]'::json) as classes
    from users u left join nurseries n on n.id = u.nursery_id where u.org_id = $1 and ($2::uuid is null or u.nursery_id = $2) order by (u.role <> 'hq'), n.sort nulls first, array_position(array['director','chief','staff','hq'], u.role), u.name`, [me.orgId, nurseryId, fiscalYearOf(todayJst(deps.now()))]);
  app.get('/api/users', async (c) => {
    const me = c.get('me'); if (me.role === 'staff') throw forbidden();
    return c.json({ users: await userList(me, me.role === 'hq' ? uuidOrNull(c.req.query('nurseryId')) : me.nurseryId) });
  });
  const createUser = async (me: Me, b: any) => {
    const name = str(b.name, 40), loginId = str(b.loginId, 40).toLowerCase(), role = str(b.role, 20);
    if (!name) throw bad('名前を入れてください。');
    if (!/^[a-z0-9._-]{3,40}$/.test(loginId)) throw bad('ログインID は、半角の英数字 3 文字以上で入れてください（例：yamada.hana）。');
    if (!['hq', 'director', 'chief', 'staff'].includes(role)) throw bad('役割を選んでください。');
    const nurseryId = role === 'hq' ? null : me.role === 'hq' ? uuidOrNull(b.nurseryId) : me.nurseryId;
    if (role !== 'hq' && !nurseryId) throw bad('所属する園を選んでください。');
    if (!can.manageUser(me, { role, nurseryId })) throw forbidden();
    if (nurseryId && !(await db.one('select 1 as x from nurseries where org_id = $1 and id = $2', [me.orgId, nurseryId]))) throw notFound();
    if (await db.one('select 1 as x from users where org_id = $1 and login_id = $2', [me.orgId, loginId])) throw bad(`ログインID「${loginId}」は、もう使われています。`, 'DUPLICATE');
    const pw = initialPassword();
    const u = await db.one('insert into users (org_id, login_id, name, role, nursery_id, pw_hash) values ($1,$2,$3,$4,$5,$6) returning id', [me.orgId, loginId, name, role, nurseryId, await hashPassword(pw)]);
    for (const cid of (Array.isArray(b.classIds) ? b.classIds.filter(isUuid) : [])) await db.q(`insert into class_staff (org_id, class_id, user_id) select $1, c.id, $3 from classes c where c.id = $2 and c.org_id = $1 and c.nursery_id = $4 on conflict do nothing`, [me.orgId, cid, u.id, nurseryId]);
    await audit(db, me, 'user_create', u.id, { role });
    return { id: u.id as string, name, loginId, initialPassword: pw };
  };
  app.post('/api/users', async (c) => c.json({ user: await createUser(c.get('me'), await c.req.json()) }));
  app.put('/api/users/:id', async (c) => {
    const me = c.get('me'); const b = await c.req.json();
    const t = await db.one('select id, role, nursery_id, is_owner from users where org_id = $1 and id = $2', [me.orgId, uuidOrNull(c.req.param('id'))]);
    if (!t) throw notFound(); if (!can.manageUser(me, { role: t.role, nurseryId: t.nursery_id })) throw forbidden();
    const role = ['hq', 'director', 'chief', 'staff'].includes(b.role) ? b.role : t.role;
    const nurseryId = role === 'hq' ? null : me.role === 'hq' ? (uuidOrNull(b.nurseryId) ?? t.nursery_id) : me.nurseryId;
    if (!can.manageUser(me, { role, nurseryId })) throw forbidden();
    if (role !== 'hq' && !nurseryId) throw bad('所属する園を選んでください。');
    const status = b.status === 'stopped' ? 'stopped' : 'active';
    if (t.is_owner && (status === 'stopped' || role !== 'hq')) throw bad('代表管理者は、止めたり役割を変えたりできません。先に、ほかの人を代表管理者にしてください。');
    if (t.id === me.id && status === 'stopped') throw bad('自分を止めることはできません。');
    await db.tx(async (x) => {
      await x.q(`update users set name = $2, role = $3, nursery_id = $4, status = $5, can_audit = (can_audit and $3 = 'hq') where id = $1`, [t.id, str(b.name, 40) || '（名前なし）', role, nurseryId, status]);
      if (Array.isArray(b.classIds)) {
        await x.q('delete from class_staff where user_id = $1', [t.id]);
        for (const cid of b.classIds.filter(isUuid)) await x.q(`insert into class_staff (org_id, class_id, user_id) select $1, c.id, $3 from classes c where c.id = $2 and c.org_id = $1 and c.nursery_id = $4 on conflict do nothing`, [me.orgId, cid, t.id, nurseryId]);
      }
      if (status === 'stopped' || role !== t.role || nurseryId !== t.nursery_id) await x.q('delete from sessions where user_id = $1', [t.id]);
    });
    await audit(db, me, 'user_update', t.id, { role, status });
    return c.json({ ok: true });
  });
  app.post('/api/users/:id/reset', async (c) => {
    const me = c.get('me'); const t = await db.one('select id, role, nursery_id, name, login_id from users where org_id = $1 and id = $2', [me.orgId, uuidOrNull(c.req.param('id'))]);
    if (!t) throw notFound(); if (!can.manageUser(me, { role: t.role, nurseryId: t.nursery_id })) throw forbidden();
    const pw = initialPassword();
    await db.q('update users set pw_hash = $2, must_change = true where id = $1', [t.id, await hashPassword(pw)]); await dropUserSessions(db, t.id);
    await audit(db, me, 'password_reset', t.id);
    return c.json({ user: { id: t.id, name: t.name, loginId: t.login_id, initialPassword: pw } });
  });
  /** 表（タブ区切り・カンマ区切り）からまとめて登録。列：名前, ログインID, 役割, 園, クラス（任意） */
  app.post('/api/users/import', async (c) => {
    const me = c.get('me'); if (me.role !== 'hq' && me.role !== 'director') throw forbidden();
    const text = String((await c.req.json()).text ?? '').slice(0, 200_000);
    const nurseries = await db.q('select id, name from nurseries where org_id = $1', [me.orgId]);
    const classes = await db.q('select id, name, nursery_id from classes where org_id = $1 and fiscal_year = $2', [me.orgId, fiscalYearOf(todayJst(deps.now()))]);
    const created: unknown[] = []; const errors: { line: number; message: string }[] = [];
    const lines = text.split(/\r?\n/).map((l) => l.split(/\t|,/).map((x) => x.trim())).filter((r) => r.some(Boolean));
    for (let i = 0; i < lines.length && i < 500; i++) {
      const [name, loginId, roleWord, nurseryName, className] = lines[i]!;
      if (i === 0 && /名前|氏名/.test(name ?? '')) continue;
      try {
        const role = ROLE_WORDS[roleWord ?? '']; if (!role) throw bad(`役割「${roleWord ?? ''}」が分かりません（本部・園長・主任・保育士のどれかにしてください）。`);
        const n = role === 'hq' ? null : me.role === 'hq' ? nurseries.find((x) => x.name === nurseryName) : { id: me.nurseryId };
        if (role !== 'hq' && !n) throw bad(`園「${nurseryName ?? ''}」が登録されていません。`);
        const cls = className ? classes.filter((x) => x.nursery_id === n?.id && className.split(/[・、\/]/).map((s) => s.trim()).includes(x.name)) : [];
        created.push(await createUser(me, { name, loginId, role, nurseryId: n?.id, classIds: cls.map((x) => x.id) }));
      } catch (e) { errors.push({ line: i + 1, message: e instanceof HttpError ? e.message : '登録できませんでした。' }); }
    }
    return c.json({ created, errors });
  });

  /* ---------- 相談履歴を読める権限の付与（代表管理者だけ） ---------- */
  app.post('/api/grants', async (c) => {
    const me = c.get('me'); if (!me.isOwner) throw forbidden();
    const b = await c.req.json(); const u = await db.one('select pw_hash from users where id = $1', [me.id]);
    if (!(await verifyPassword(String(b.password ?? ''), u.pw_hash))) throw bad('パスワードが ちがいます。');
    const t = await db.one(`select id, role from users where org_id = $1 and id = $2 and status = 'active'`, [me.orgId, uuidOrNull(b.userId)]);
    if (!t) throw notFound(); if (t.role !== 'hq') throw bad('相談履歴を読める権限は、本部の人にだけ付けられます。');
    const on = !!b.canAudit;
    await db.q('update users set can_audit = $2, audit_granted_by = $3, audit_granted_at = now() where id = $1', [t.id, on, me.id]);
    await audit(db, me, on ? 'grant_audit' : 'revoke_audit', t.id);
    return c.json({ ok: true });
  });

  /* ---------- 法人の設定・利用のようす（本部） ---------- */
  app.put('/api/settings', async (c) => {
    const me = c.get('me'); requireRole(me, 'hq'); const b = await c.req.json(); const s = { ...me.orgSettings };
    if (b.idleMinutes != null) s.idleMinutes = Math.max(5, Math.min(240, Number(b.idleMinutes) || 15));
    if (typeof b.unlockAll === 'boolean') s.unlockAll = b.unlockAll;
    if (typeof b.allowPersonal === 'boolean') s.allowPersonal = b.allowPersonal;
    await db.q('update orgs set settings = $2::jsonb where id = $1', [me.orgId, JSON.stringify(s)]); await audit(db, me, 'settings_update');
    return c.json({ settings: s });
  });
  /** 園ごとの数だけ（だれが何を相談したかは出さない） */
  app.get('/api/usage', async (c) => {
    const me = c.get('me'); requireRole(me, 'hq');
    const rows = await db.q(`select n.id, n.name,
        (select count(*)::int from users u where u.nursery_id = n.id and u.status = 'active') as staff,
        (select count(distinct m.conversation_id)::int from messages m join conversations cv on cv.id = m.conversation_id join users u on u.id = cv.user_id where u.nursery_id = n.id and m.created_at > now() - interval '30 days') as consults,
        (select count(*)::int from documents d where d.nursery_id = n.id and d.created_at > now() - interval '30 days') as documents
      from nurseries n where n.org_id = $1 order by n.sort, n.name`, [me.orgId]);
    return c.json({ nurseries: rows });
  });

  consultRoutes(app, deps);
  docRoutes(app, deps);
  connectRoutes(app, deps);
  app.all('/api/*', () => { throw notFound(); });

  /* ---------- 画面（静的ファイル）。知らない道は index.html を返す ---------- */
  app.get('*', async (c) => {
    let p = decodeURIComponent(new URL(c.req.url).pathname);
    if (p.includes('\0')) throw notFound();
    let file = normalize(join(WEB, p));
    if (!file.startsWith(WEB) || !extname(file)) file = join(WEB, 'index.html');
    try {
      const data = await readFile(file);
      return new Response(data, { headers: { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': extname(file) === '.html' ? 'no-store' : 'no-cache' } });
    } catch { return c.text('Not Found', 404); }
  });
  return app;
}
