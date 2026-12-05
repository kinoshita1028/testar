// ポータル（C01〜C04・C07）：見た目のテーマ、ホームの並べ替え、お知らせ・必須タスク、外部リンク、月のカレンダー。
// お知らせの本文は短い連絡なので DB に置く（保存方針の対象は 相談・書類・資料）。すべての問い合わせで org_id を条件にする。
import type { Hono } from 'hono';
import type { Me } from './auth.ts';
import type { Db } from './db.ts';
import { type Deps, type Env, bad, forbidden, notFound, str, isUuid, uuidOrNull, requireRole, audit } from './http.ts';
import { hasFeature, requireFeature } from './features.ts';
import { fiscalYearOf, todayJst, visibleWhere } from './materials.ts';
import { remotePlan } from './knowledge.ts';
import { upcomingEvents } from './app.ts';

/* ---------- テーマ（見た目だけ。ボタンの配置と機能は同じ） ---------- */
export const THEMES = [
  { key: 'current', label: 'いまのデザイン', note: 'クレヨンと紙の、にぎやかな見た目' },
  { key: 'simple', label: 'シンプル', note: '白地に細い線。落ち着いた業務向け' },
  { key: 'kawaii', label: 'かわいい', note: 'パステルで丸く、やわらかい見た目' },
] as const;
const THEME_KEYS: string[] = THEMES.map((t) => t.key);
/** 知らない名前は「いまのデザイン」にする */
export const cleanTheme = (v: unknown): string => (typeof v === 'string' && THEME_KEYS.includes(v) ? v : 'current');
/** 回数を 1 つ足す（AI ではない、かんたんな利用記録。本文や名前は入れない） */
async function countUp(db: Db, orgId: string, kind: string, value: string): Promise<void> {
  await db.q(`insert into ui_counts (org_id, kind, value, n) values ($1,$2,$3,1)
    on conflict (org_id, kind, value) do update set n = ui_counts.n + 1, updated_at = now()`, [orgId, kind, value]);
}

/* ---------- 小さな確かめ ---------- */
const ROLES = ['hq', 'director', 'chief', 'staff'];
const ICONS = ['link', 'external', 'calendar', 'mail', 'folder', 'doc', 'chart', 'users', 'board', 'book', 'home', 'search', 'shield', 'bulb', 'sparkle'];
const COLORS = ['blue', 'teal', 'green', 'orange', 'pink', 'purple', 'brown', 'gray', 'indigo', 'sky', 'yellow', 'red'];
const KEY_RE = /^[A-Za-z0-9_:.\-]{1,80}$/;
const keyList = (v: unknown, max = 80): string[] => [...new Set((Array.isArray(v) ? v : []).filter((k): k is string => typeof k === 'string' && KEY_RE.test(k)))].slice(0, max);
const roleList = (v: unknown, allowed = ROLES): string[] => [...new Set((Array.isArray(v) ? v : []).filter((r): r is string => typeof r === 'string' && allowed.includes(r)))];
const dateOrNull = (v: unknown): string | null => {
  if (v == null || v === '') return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw bad('期限の日付を確かめてください。');
  const d = new Date(v + 'T00:00:00Z'); if (isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw bad('期限の日付を確かめてください。');
  return v;
};
const iso = (v: unknown): string | null => (v == null ? null : v instanceof Date ? new Date(v.getTime() - v.getTimezoneOffset() * 60000).toISOString().slice(0, 10) : String(v).slice(0, 10));
/** この法人の園だけを残す（ほかの法人の園の ID は入れられない） */
async function nurseriesIn(db: Db, orgId: string, v: unknown): Promise<string[]> {
  const ids = [...new Set((Array.isArray(v) ? v : []).filter(isUuid))].slice(0, 200); if (!ids.length) return [];
  const rows = await db.q<{ id: string }>('select id from nurseries where org_id = $1 and id = any($2::uuid[])', [orgId, ids]);
  if (rows.length !== ids.length) throw bad('えらんだ園を確かめてください。');
  return rows.map((r) => r.id);
}
/** 外部リンクの URL：https だけ。ID・パスワード入りや、こわれた URL は断る */
export function cleanLinkUrl(v: unknown): string {
  const s = str(v, 500); let u: URL;
  try { u = new URL(s); } catch { throw bad('URL を確かめてください（https:// から始まるもの）。'); }
  if (u.protocol !== 'https:') throw bad('URL は https:// から始まるものだけ登録できます。');
  if (u.username || u.password || !u.hostname || !u.hostname.includes('.')) throw bad('URL を確かめてください。');
  return u.href;
}

/* ---------- 見せる相手の判定（お知らせ・リンク共通） ---------- */
interface Target { nurseries: string[]; roles: string[] }
const targetOf = (t: any): Target => ({ nurseries: Array.isArray(t?.nurseries) ? t.nurseries : [], roles: Array.isArray(t?.roles) ? t.roles : [] });
/** 園をしぼってあるときは、その園の人だけ（本部の人は園を持たないので入らない）。役割をしぼってあるときは、その役割だけ。 */
const sees = (u: { role: string; nurseryId: string | null }, t: Target): boolean =>
  (!t.roles.length || t.roles.includes(u.role)) && (!t.nurseries.length || (!!u.nurseryId && t.nurseries.includes(u.nurseryId)));

interface NoticeRow { id: string; nursery_id: string | null; kind: 'notice' | 'task'; title: string; body: string; due: unknown; target: any; created_at: string; closed_at: string | null; from_name: string; done_at?: string | null }
/** 出せる人：本部（notices_edit）は法人のどこへでも。園長（と、本部が notices_edit を配った園の人）は自分の園だけ。 */
const postScope = (me: Me): 'org' | 'nursery' | null =>
  me.role === 'hq' ? (hasFeature(me, 'notices_edit') ? 'org' : null) : me.nurseryId && ((me.role === 'director' && hasFeature(me, 'nursery_ops')) || hasFeature(me, 'notices_edit')) ? 'nursery' : null;   // 園長は「園の運営」を持っているときだけ
const canEditNotice = (me: Me, n: { nursery_id: string | null }) => { const s = postScope(me); return s === 'org' || (s === 'nursery' && n.nursery_id === me.nurseryId); };

export function portalRoutes(app: Hono<Env>, deps: Deps): void {
  const { db } = deps;
  const today = () => todayJst(deps.now());

  const noticeOut = (n: NoticeRow) => ({ id: n.id, kind: n.kind, title: n.title, body: n.body, due: iso(n.due), from: n.nursery_id ? n.from_name : '本部', createdAt: n.created_at, closed: !!n.closed_at,
    target: targetOf(n.target), done: !!n.done_at });
  /** いまの人に見せる お知らせ・必須タスク（閉じたもの、期限をすぎた お知らせ、済みにして期限をすぎたタスクは出さない） */
  async function visibleNotices(me: Me) {
    const t = today();
    const rows = await db.q<NoticeRow>(`select n.id, n.nursery_id, n.kind, n.title, n.body, to_char(n.due, 'YYYY-MM-DD') as due, n.target, n.created_at, n.closed_at, coalesce(nu.name,'') as from_name, d.done_at
      from notices n left join nurseries nu on nu.id = n.nursery_id left join notice_done d on d.notice_id = n.id and d.user_id = $2
      where n.org_id = $1 and n.closed_at is null order by n.created_at desc limit 300`, [me.orgId, me.id]);
    return rows.filter((n) => sees(me, targetOf(n.target))).map(noticeOut).filter((n) => {
      if (n.kind === 'notice') return !n.due || n.due >= t;
      if (!n.done) return true;                                    // まだの必須タスクは、期限をすぎても出しつづける
      const row = rows.find((r) => r.id === n.id)!;
      return n.due ? n.due >= t : Date.now() - new Date(row.done_at!).getTime() < 3 * 86400000;
    }).sort((a, b) => Number(b.kind === 'task' && !b.done) - Number(a.kind === 'task' && !a.done) || (a.due ?? '9999').localeCompare(b.due ?? '9999'));
  }
  async function visibleLinks(me: Me) {
    const rows = await db.q<{ id: string; name: string; url: string; icon: string; color: string; target: any; sort: number }>(
      'select id, name, url, icon, color, target, sort from portal_links where org_id = $1 order by sort, created_at', [me.orgId]);
    return rows.filter((l) => sees(me, targetOf(l.target))).map((l) => ({ id: l.id, name: l.name, url: l.url, icon: l.icon, color: l.color }));
  }
  const homePrefs = (me: Me) => { const h = me.prefs?.home ?? {}; return { order: keyList(h.order), fav: keyList(h.fav), hidden: keyList(h.hidden) }; };

  /** ホームがいちどに取るもの：テーマ、お知らせ、リンク、自分の並べ替え */
  app.get('/api/portal', async (c) => {
    const me = c.get('me');
    return c.json({ theme: { org: cleanTheme(me.orgSettings.theme), mine: me.theme && THEME_KEYS.includes(me.theme) ? me.theme : '', choices: THEMES },
      notices: await visibleNotices(me), links: await visibleLinks(me), home: homePrefs(me), canPost: postScope(me), canLinks: hasFeature(me, 'links_edit') });
  });

  /* ---------- C01 テーマ ---------- */
  /** 自分のアカウントの見た目を変える（''＝法人の初期設定にまかせる）。切替の回数を残す。 */
  app.put('/api/theme', async (c) => {
    const me = c.get('me'); const b = await c.req.json().catch(() => ({}));
    if (b.theme !== '' && !THEME_KEYS.includes(b.theme)) throw bad('えらべるデザインは 3 つです。');
    await db.q('update users set theme = $3 where org_id = $1 and id = $2', [me.orgId, me.id, b.theme]);
    if (b.theme !== me.theme) await countUp(db, me.orgId, 'theme_switch', b.theme || 'default');
    return c.json({ theme: b.theme, effective: b.theme || cleanTheme(me.orgSettings.theme) });
  });
  /** 法人の初期設定（本部）。ログイン前の画面と、自分で選んでいない人の見た目になる。 */
  app.put('/api/theme/org', async (c) => {
    const me = c.get('me'); requireRole(me, 'hq'); const b = await c.req.json().catch(() => ({}));
    if (!THEME_KEYS.includes(b.theme)) throw bad('えらべるデザインは 3 つです。');
    await db.q(`update orgs set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{theme}', to_jsonb($2::text)) where id = $1`, [me.orgId, b.theme]);
    if (b.theme !== cleanTheme(me.orgSettings.theme)) await countUp(db, me.orgId, 'theme_org', b.theme);
    await audit(db, me, 'theme_org_update', '', { theme: b.theme });
    return c.json({ theme: b.theme });
  });
  /** どのデザインが選ばれているか（本部。数だけ） */
  app.get('/api/theme/stats', async (c) => {
    const me = c.get('me'); requireRole(me, 'hq');
    const acc = await db.q<{ theme: string; n: number }>(`select theme, count(*)::int as n from users where org_id = $1 and status = 'active' and deleted_at is null group by theme`, [me.orgId]);
    const sw = await db.q<{ value: string; n: number }>(`select value, n from ui_counts where org_id = $1 and kind = 'theme_switch'`, [me.orgId]);
    const accounts: Record<string, number> = { default: 0 }; const switches: Record<string, number> = { default: 0 };
    for (const k of THEME_KEYS) { accounts[k] = 0; switches[k] = 0; }
    for (const r of acc) accounts[THEME_KEYS.includes(r.theme) ? r.theme : 'default'] += r.n;
    for (const r of sw) if (r.value in switches) switches[r.value] = r.n;
    return c.json({ org: cleanTheme(me.orgSettings.theme), choices: THEMES, accounts, switches });
  });

  /* ---------- C02 ホームの並べ替え・お気に入り・隠す（アカウントごと。users.prefs.home） ---------- */
  app.put('/api/home-prefs', async (c) => {
    const me = c.get('me'); const b = await c.req.json().catch(() => ({}));
    // 必須のお知らせ（notices）は、隠すものに入れられない
    const home = { order: keyList(b.order), fav: keyList(b.fav, 12), hidden: keyList(b.hidden).filter((k) => k !== 'sec:notices') };
    await db.q(`update users set prefs = jsonb_set(coalesce(prefs, '{}'::jsonb), '{home}', $3::jsonb) where org_id = $1 and id = $2`, [me.orgId, me.id, JSON.stringify(home)]);
    return c.json({ home });
  });

  /* ---------- C03 お知らせ・必須タスク ---------- */
  async function readNoticeBody(me: Me, b: any, old?: NoticeRow) {
    const scope = postScope(me); if (!scope) throw forbidden();
    const kind = b.kind === 'task' ? 'task' : 'notice';
    const title = str(b.title, 80); if (!title) throw bad('題名を入れてください。');
    const body = str(b.body, 1000);
    const due = dateOrNull(b.due);
    let nurseries: string[]; let roles: string[];
    if (scope === 'org' && !(old && old.nursery_id)) { nurseries = await nurseriesIn(db, me.orgId, b.nurseries); roles = roleList(b.roles); }
    else { nurseries = [old?.nursery_id ?? me.nurseryId!]; roles = roleList(b.roles, ['director', 'chief', 'staff']); }   // 園から出すものは、その園の中だけ
    return { kind, title, body, due, target: { nurseries, roles } };
  }
  /** 出した側の一覧：済みの数と、見せている相手の数（アカウントの数。共有アカウントは 1 つと数える） */
  app.get('/api/notices', async (c) => {
    const me = c.get('me');
    if (c.req.query('manage') !== '1') return c.json({ notices: await visibleNotices(me) });
    const scope = postScope(me); if (!scope) throw forbidden();
    const rows = await db.q<NoticeRow & { done_n: number }>(`select n.id, n.nursery_id, n.kind, n.title, n.body, to_char(n.due, 'YYYY-MM-DD') as due, n.target, n.created_at, n.closed_at, coalesce(nu.name,'') as from_name,
        (select count(*)::int from notice_done d join users u on u.id = d.user_id where d.notice_id = n.id and u.status = 'active' and u.deleted_at is null) as done_n
      from notices n left join nurseries nu on nu.id = n.nursery_id
      where n.org_id = $1 and ($2::uuid is null or n.nursery_id = $2) order by (n.closed_at is not null), n.created_at desc limit 200`, [me.orgId, scope === 'org' ? null : me.nurseryId]);
    const users = await db.q<{ role: string; nursery_id: string | null }>(`select role, nursery_id from users where org_id = $1 and status = 'active' and deleted_at is null`, [me.orgId]);
    const nurseries = await db.q<{ id: string; name: string }>('select id, name from nurseries where org_id = $1 and ($2::uuid is null or id = $2) order by sort, name', [me.orgId, scope === 'org' ? null : me.nurseryId]);
    return c.json({ scope, nurseries, today: today(),
      notices: rows.map((n) => ({ ...noticeOut(n), doneCount: n.done_n, targetCount: users.filter((u) => sees({ role: u.role, nurseryId: u.nursery_id }, targetOf(n.target))).length })) });
  });
  app.post('/api/notices', async (c) => {
    const me = c.get('me'); const v = await readNoticeBody(me, await c.req.json().catch(() => ({})));
    const r = await db.one<{ id: string }>(`insert into notices (org_id, nursery_id, kind, title, body, due, target, created_by) values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8) returning id`,
      [me.orgId, postScope(me) === 'org' ? null : me.nurseryId, v.kind, v.title, v.body, v.due, JSON.stringify(v.target), me.id]);
    await audit(db, me, 'notice_create', r!.id, { kind: v.kind });
    return c.json({ id: r!.id });
  });
  const loadNotice = async (me: Me, id: string) => {
    const n = await db.one<NoticeRow>(`select n.id, n.nursery_id, n.kind, n.title, n.body, to_char(n.due, 'YYYY-MM-DD') as due, n.target, n.created_at, n.closed_at, '' as from_name from notices n where n.org_id = $1 and n.id = $2`, [me.orgId, uuidOrNull(id)]);
    if (!n) throw notFound();
    return n;
  };
  app.put('/api/notices/:id', async (c) => {
    const me = c.get('me'); const n = await loadNotice(me, c.req.param('id')); if (!canEditNotice(me, n)) throw notFound();
    const b = await c.req.json().catch(() => ({}));
    if (typeof b.closed === 'boolean' && b.title === undefined) {   // 「おわりにする」「もう一度出す」だけ
      await db.q('update notices set closed_at = $3 where org_id = $1 and id = $2', [me.orgId, n.id, b.closed ? deps.now() : null]);
    } else {
      const v = await readNoticeBody(me, b, n);
      await db.q(`update notices set kind = $3, title = $4, body = $5, due = $6, target = $7::jsonb where org_id = $1 and id = $2`, [me.orgId, n.id, v.kind, v.title, v.body, v.due, JSON.stringify(v.target)]);
    }
    await audit(db, me, 'notice_update', n.id);
    return c.json({ ok: true });
  });
  app.delete('/api/notices/:id', async (c) => {
    const me = c.get('me'); const n = await loadNotice(me, c.req.param('id')); if (!canEditNotice(me, n)) throw notFound();
    await db.q('delete from notices where org_id = $1 and id = $2', [me.orgId, n.id]); await audit(db, me, 'notice_delete', n.id);
    return c.json({ ok: true });
  });
  /** 必須タスクを「済み」にする・取り消す（アカウント単位。共有アカウントは、そのアカウントで 1 つ） */
  app.post('/api/notices/:id/done', async (c) => {
    const me = c.get('me'); const n = await loadNotice(me, c.req.param('id'));
    if (n.closed_at || !sees(me, targetOf(n.target))) throw notFound();   // 見えないものは「ない」
    if (n.kind !== 'task') throw bad('お知らせには「済み」は ありません。');
    const b = await c.req.json().catch(() => ({}));
    if (b.done === false) await db.q('delete from notice_done where org_id = $1 and notice_id = $2 and user_id = $3', [me.orgId, n.id, me.id]);
    else await db.q('insert into notice_done (org_id, notice_id, user_id) values ($1,$2,$3) on conflict (notice_id, user_id) do nothing', [me.orgId, n.id, me.id]);
    return c.json({ done: b.done !== false });
  });

  /* ---------- C04 外部リンク（本部が足す。https だけ） ---------- */
  async function readLinkBody(me: Me, b: any) {
    const name = str(b.name, 40); if (!name) throw bad('リンクの名前を入れてください。');
    return { name, url: cleanLinkUrl(b.url), icon: ICONS.includes(b.icon) ? b.icon : 'link', color: COLORS.includes(b.color) ? b.color : 'sky',
      target: { nurseries: await nurseriesIn(db, me.orgId, b.nurseries), roles: roleList(b.roles) }, sort: Math.max(0, Math.min(999, Math.round(Number(b.sort) || 0))) };
  }
  app.get('/api/links', async (c) => {
    const me = c.get('me');
    if (c.req.query('manage') !== '1') return c.json({ links: await visibleLinks(me) });
    requireFeature(c, 'links_edit');
    const rows = await db.q('select id, name, url, icon, color, target, sort from portal_links where org_id = $1 order by sort, created_at', [me.orgId]);
    const nurseries = await db.q('select id, name from nurseries where org_id = $1 order by sort, name', [me.orgId]);
    return c.json({ links: rows.map((l: any) => ({ ...l, target: targetOf(l.target) })), nurseries, icons: ICONS, colors: COLORS });
  });
  app.post('/api/links', async (c) => {
    const me = requireFeature(c, 'links_edit'); const v = await readLinkBody(me, await c.req.json().catch(() => ({})));
    const n = await db.one<{ n: number }>('select count(*)::int as n from portal_links where org_id = $1', [me.orgId]);
    if ((n?.n ?? 0) >= 40) throw bad('リンクは 40 個までです。使っていないものを消してください。');
    const r = await db.one<{ id: string }>(`insert into portal_links (org_id, name, url, icon, color, target, sort, created_by) values ($1,$2,$3,$4,$5,$6::jsonb,$7,$8) returning id`,
      [me.orgId, v.name, v.url, v.icon, v.color, JSON.stringify(v.target), v.sort, me.id]);
    await audit(db, me, 'link_create', r!.id);
    return c.json({ id: r!.id });
  });
  app.put('/api/links/:id', async (c) => {
    const me = requireFeature(c, 'links_edit'); const id = uuidOrNull(c.req.param('id'));
    if (!(await db.one('select 1 as x from portal_links where org_id = $1 and id = $2', [me.orgId, id]))) throw notFound();
    const v = await readLinkBody(me, await c.req.json().catch(() => ({})));
    await db.q(`update portal_links set name = $3, url = $4, icon = $5, color = $6, target = $7::jsonb, sort = $8 where org_id = $1 and id = $2`, [me.orgId, id, v.name, v.url, v.icon, v.color, JSON.stringify(v.target), v.sort]);
    await audit(db, me, 'link_update', id!);
    return c.json({ ok: true });
  });
  app.delete('/api/links/:id', async (c) => {
    const me = requireFeature(c, 'links_edit'); const id = uuidOrNull(c.req.param('id'));
    const r = await db.q('delete from portal_links where org_id = $1 and id = $2 returning id', [me.orgId, id]); if (!r.length) throw notFound();
    await audit(db, me, 'link_delete', id!);
    return c.json({ ok: true });
  });

  /* ---------- C07 月のカレンダー（行事と、お知らせ・タスクの期限）。Google カレンダーとは つながない ---------- */
  app.get('/api/calendar', async (c) => {
    const me = c.get('me'); const t = today();
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(c.req.query('month') ?? '') ? c.req.query('month')! : t.slice(0, 7);
    const first = `${month}-01`; const [y, m] = month.split('-').map(Number) as [number, number];
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate(); const last = `${month}-${String(days).padStart(2, '0')}`;
    const items: { date: string; kind: 'event' | 'notice' | 'task'; title: string; done?: boolean; note?: string }[] = [];
    // 行事：見てよい年間計画の資料の、日付のある行から（ホームの「これからの行事」と同じ読み方）
    try {
      const fy = fiscalYearOf(first);
      const plan = (await remotePlan(db, me, t)) ?? await db.q(`select c.body, m.id as "materialId", m.title, m.fiscal_year as "fiscalYear" from chunks c join materials m on m.id = c.material_id
        where ${visibleWhere(me)} and m.status = 'ready' and (m.kind = '年間計画' or m.title like '%年間%' or m.title like '%行事%') and (m.fiscal_year is null or m.fiscal_year in ($3, $4))
        order by m.created_at desc, c.ordinal limit 3000`, [me.orgId, me.nurseryId, fy, fy + 1]);
      for (const e of upcomingEvents(plan as any, first, days - 1, 80)) items.push({ date: e.date, kind: 'event', title: e.name, note: e.person ? `担当：${e.person}` : '' });
    } catch { /* 行事が読めないときは、お知らせとタスクだけ出す */ }
    for (const n of await visibleNotices(me)) if (n.due && n.due >= first && n.due <= last) items.push({ date: n.due, kind: n.kind, title: n.title, done: n.done });
    items.sort((a, b) => a.date.localeCompare(b.date));
    return c.json({ month, today: t, items });
  });
}
