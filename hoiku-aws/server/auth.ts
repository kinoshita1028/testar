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

export interface Me {
  id: string; orgId: string; orgCode: string; orgName: string; orgSettings: Record<string, any>;
  loginId: string; name: string; role: 'hq' | 'director' | 'chief' | 'staff'; nurseryId: string | null; nurseryName: string;
  isOwner: boolean; canAudit: boolean; mustChange: boolean; counters: Record<string, number>; prefs: Record<string, any>; personal: boolean;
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
  const r = await db.one(`select s.personal, s.last_seen, u.id, u.org_id, u.login_id, u.name, u.role, u.nursery_id, u.is_owner, u.can_audit, u.must_change, u.counters, u.prefs, u.status,
      o.code as org_code, o.name as org_name, o.settings as org_settings, coalesce(n.name,'') as nursery_name
    from sessions s join users u on u.id = s.user_id join orgs o on o.id = u.org_id left join nurseries n on n.id = u.nursery_id
    where s.token_hash = $1`, [sha(token)]);
  if (!r || r.status !== 'active') return null;
  const me: Me = { id: r.id, orgId: r.org_id, orgCode: r.org_code, orgName: r.org_name, orgSettings: r.org_settings ?? {}, loginId: r.login_id, name: r.name, role: r.role,
    nurseryId: r.nursery_id, nurseryName: r.nursery_name, isOwner: r.is_owner, canAudit: r.can_audit && r.role === 'hq', mustChange: r.must_change, counters: r.counters ?? {}, prefs: r.prefs ?? {}, personal: r.personal };
  if (now.getTime() - new Date(r.last_seen).getTime() > idleMinutes(me) * 60_000) { await db.q('delete from sessions where token_hash = $1', [sha(token)]); return null; }
  if (now.getTime() - new Date(r.last_seen).getTime() > 30_000) await db.q('update sessions set last_seen = $2 where token_hash = $1', [sha(token), now]);
  return me;
}
export const dropSession = (db: Db, token: string) => db.q('delete from sessions where token_hash = $1', [sha(token)]);
export const dropUserSessions = (db: Db, userId: string) => db.q('delete from sessions where user_id = $1', [userId]);

/** 続けてまちがえたら 15 分のあいだ止める（存在しない ID でも同じ答えにする） */
export async function tooManyFailures(db: Db, orgCode: string, loginId: string): Promise<boolean> {
  const r = await db.one<{ n: number }>(`select count(*)::int as n from login_attempts where org_code = $1 and login_id = $2 and not ok and at > now() - interval '15 minutes'
    and at > coalesce((select max(at) from login_attempts where org_code = $1 and login_id = $2 and ok), 'epoch')`, [orgCode, loginId]);
  return (r?.n ?? 0) >= 5;
}
