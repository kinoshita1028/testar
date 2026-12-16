// ログインまわり：パスワード（scrypt）とセッション（Cookie は乱数、DB には SHA-256 だけ置く）。
import { scrypt, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import type { Db } from './db.ts';

const N = 1 << 15;
export function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  return new Promise((res, rej) => scrypt(pw.normalize('NFKC'), salt, 32, { N, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }, (e, k) => (e ? rej(e) : res(`s1$${salt.toString('base64')}$${k.toString('base64')}`))));
}
export function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [v, s, h] = stored.split('$'); if (v !== 's1' || !s || !h) return Promise.resolve(false);
  const want = Buffer.from(h, 'base64');
  return new Promise((res) => scrypt(pw.normalize('NFKC'), Buffer.from(s, 'base64'), 32, { N, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }, (e, k) => res(!e && k.length === want.length && timingSafeEqual(k, want))));
}
/** 配るための初期パスワード（読みまちがえにくい字だけ）。例：kupa-7m3x */
export function initialPassword(): string {
  const a = 'abcdefghjkmnpqrstuvwxyz23456789'; const b = randomBytes(8);
  const s = [...b].map((x) => a[x % a.length]).join('');
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}
const sha = (t: string) => createHash('sha256').update(t).digest('hex');
/** セッションの合い言葉から、DB に置く形（SHA-256）を作る */
export const sessionHash = sha;

export interface Me {
  id: string; orgId: string; orgCode: string; orgName: string; orgSettings: Record<string, any>;
  loginId: string; name: string; role: 'hq' | 'director' | 'chief' | 'staff'; nurseryId: string | null; nurseryName: string;
  isOwner: boolean; canAudit: boolean; mustChange: boolean; counters: Record<string, number>; prefs: Record<string, any>; personal: boolean;
  /** 共有アカウント（主任用・職員用） */
  isShared: boolean; email: string; tier: 'standard' | 'premium'; theme: string;
  /** アカウントごとの機能の増減（本部が決める） */
  featureOverride: { add?: string[]; remove?: string[] };
  /** 使える機能キー（features.ts の featuresOf で決まる。API の入口で入れる） */
  features?: string[]; kids?: boolean;
}
export const isLeader = (me: Me) => me.role === 'director' || me.role === 'chief';
export const idleMinutes = (me: { orgSettings: Record<string, any>; personal: boolean }) => (me.personal ? 60 * 24 * 30 : Number(me.orgSettings.idleMinutes ?? 15));

export async function createSession(db: Db, user: { id: string; org_id: string }, personal: boolean): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.q('insert into sessions (token_hash, org_id, user_id, personal) values ($1,$2,$3,$4)', [sha(token), user.org_id, user.id, personal]);
  return token;
}
export async function loadSession(db: Db, token: string | undefined, now = new Date()): Promise<Me | null> {
  if (!token) return null;
  const r = await db.one(`select s.kids, s.personal, s.last_seen, u.id, u.org_id, u.login_id, u.name, u.role, u.nursery_id, u.is_owner, u.can_audit, u.must_change, u.counters, u.prefs, u.status, u.is_shared, u.email, u.tier, u.theme, u.features,
      o.code as org_code, o.name as org_name, o.settings as org_settings, o.stopped_at as org_stopped_at, o.op_settings as org_op_settings, coalesce(n.name,'') as nursery_name
    from sessions s join users u on u.id = s.user_id join orgs o on o.id = u.org_id left join nurseries n on n.id = u.nursery_id
    where s.token_hash = $1`, [sha(token)]);
  if (!r || r.status !== 'active' || r.org_stopped_at) return null;   // 運営者が止めた法人は、入れない
  // 共有アカウントの名前は「○○園 主任」「○○園 職員」（人の名前ではない）
  const name = r.is_shared && r.nursery_name ? `${r.nursery_name} ${r.role === 'chief' ? '主任' : '職員'}` : r.name;
  const me: Me = { kids:!!r.kids, id: r.id, orgId: r.org_id, orgCode: r.org_code, orgName: r.org_name, orgSettings: { ...(r.org_settings ?? {}), ai: r.org_op_settings ?? {} } /* ai＝運営者だけが決める設定（本部の API からは変えられない） */, loginId: r.login_id, name, role: r.role,
    nurseryId: r.nursery_id, nurseryName: r.nursery_name, isOwner: r.is_owner, canAudit: r.can_audit && r.role === 'hq', mustChange: r.must_change, counters: r.counters ?? {}, prefs: r.prefs ?? {}, personal: r.personal,
    isShared: !!r.is_shared, email: r.email ?? '', tier: r.tier === 'premium' ? 'premium' : 'standard', theme: r.theme ?? '', featureOverride: r.features ?? {} };
  if (now.getTime() - new Date(r.last_seen).getTime() > idleMinutes(me) * 60_000) { await db.q('delete from sessions where token_hash = $1', [sha(token)]); return null; }
  if (!r.kids && now.getTime() - new Date(r.last_seen).getTime() > 30_000) await db.q('update sessions set last_seen = $2 where token_hash = $1', [sha(token), now]);
  return me;
}
export const dropSession = (db: Db, token: string) => db.q('delete from sessions where token_hash = $1', [sha(token)]);
export const dropUserSessions = (db: Db, userId: string) => db.q('delete from sessions where user_id = $1', [userId]);

/** X-Forwarded-For の、後ろから何番目を接続元とみなすか（CLIENT_IP_FROM_RIGHT。既定 1＝いちばん後ろ） */
export function clientIpFromRight(env: NodeJS.ProcessEnv = process.env): number { const n = Number(env.CLIENT_IP_FROM_RIGHT); return Number.isInteger(n) && n >= 1 && n <= 5 ? n : 1; }
/**
 * 接続元（ログインの試行制限に使う）。分からなければ ''。
 * X-Forwarded-For は「送る側が書いた値, …, Google の入口が足した値」の順。先頭は送る側が自由に書けるので使わない。後ろから数える。
 * ・Cloud Run に直接つなぐとき（run.app の URL や ドメインのマッピング）：Google の入口が、見えた接続元を最後に足す → いちばん後ろ（fromRight = 1。既定）
 * ・外部アプリケーション ロードバランサを前に置くとき：ロードバランサが「接続元, ロードバランサのアドレス」の 2 つを足す → 後ろから 2 番目（CLIENT_IP_FROM_RIGHT=2）
 * 数をまちがえると、(a) 大きすぎ＝送る側が書いた値を信じてしまう (b) 小さすぎ＝全員が同じ接続元に見える。配置を変えたら、必ず見直す。
 */
export function clientIp(xff: string | undefined, fromRight = clientIpFromRight()): string {
  const list = String(xff ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const v = list[list.length - fromRight] ?? '';
  return /^[0-9A-Fa-f:.]{3,45}$/.test(v) ? v.toLowerCase() : '';
}
/**
 * 続けてまちがえたら 15 分のあいだ止める（存在しない ID でも同じ答えにする）。
 * ・同じ接続元から、同じ ID を 5 回まちがえた → その接続元だけ止める（ほかの人が、共有アカウントを かんたんに締め出せないように）
 * ・どこからでも、同じ ID を 20 回まちがえた → その ID を止める（たくさんの接続元からの総当たりを止める）
 * ・同じ接続元から、ID を変えながら 30 回まちがえた → その接続元を止める
 * 接続元が分からないとき（手元で動かすとき）は、これまでどおり ID ごとに 5 回。
 */
export async function tooManyFailures(db: Db, orgCode: string, loginId: string, ip = ''): Promise<boolean> {
  const r = await db.one<{ mine: number; anyone: number; from_ip: number }>(`select
      (select count(*)::int from login_attempts where org_code = $1 and login_id = $2 and not ok and at > now() - interval '15 minutes' and ($3 = '' or ip = $3)
        and at > coalesce((select max(at) from login_attempts where org_code = $1 and login_id = $2 and ok and ($3 = '' or ip = $3)), 'epoch')) as mine,
      (select count(*)::int from login_attempts where org_code = $1 and login_id = $2 and not ok and at > now() - interval '15 minutes') as anyone,
      (select count(*)::int from login_attempts where $3 <> '' and ip = $3 and not ok and at > now() - interval '15 minutes') as from_ip`, [orgCode, loginId, ip]);
  return (r?.mine ?? 0) >= 5 || (r?.anyone ?? 0) >= 20 || (r?.from_ip ?? 0) >= 30;
}
