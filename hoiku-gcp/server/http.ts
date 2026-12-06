// API の共通の道具：エラーの形、権限の判定（ここだけに書く）、小さな助け。
import type { Context } from 'hono';
import type { Db } from './db.ts';
import type { Ai } from './ai.ts';
import { type Me, isLeader } from './auth.ts';

export class HttpError extends Error {
  status: number; code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
export const bad = (message: string, code = 'BAD_REQUEST') => new HttpError(400, code, message);
export const forbidden = () => new HttpError(403, 'FORBIDDEN', 'この操作はできません。');
/** 見えないものは「ない」と同じ答えにする */
export const notFound = () => new HttpError(404, 'NOT_FOUND', '見つかりませんでした。');

export interface Deps { db: Db; ai: Ai; now: () => Date }
export type Env = { Variables: { me: Me } };
export type C = Context<Env>;

export const str = (v: unknown, max = 2000): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export const uuidOrNull = (v: unknown): string | null => (isUuid(v) ? v : null);

export const ROLE_LABEL: Record<string, string> = { hq: '本部', director: '園長', chief: '主任', staff: '保育士' };
export const ROLE_WORDS: Record<string, string> = { 本部: 'hq', 園長: 'director', 主任: 'chief', 保育士: 'staff', 保育者: 'staff', 職員: 'staff' };

/* ---------- 権限（判定はここだけ） ---------- */
export const can = {
  /** 資料・書式を登録・変更できる範囲：本部は全体、園長・主任は自園のものだけ */
  manageScoped: (me: Me, nurseryId: string | null) => me.role === 'hq' || (isLeader(me) && !!nurseryId && nurseryId === me.nurseryId),
  /** 職員を登録・変更できるか */
  manageUser: (me: Me, target: { role: string; nurseryId: string | null }) =>
    me.role === 'hq' ? target.role !== 'hq' || me.isOwner : me.role === 'director' && target.nurseryId === me.nurseryId && (target.role === 'staff' || target.role === 'chief'),
  /** クラスと担当を登録・変更できるか */
  manageClass: (me: Me, nurseryId: string) => me.role === 'hq' || (isLeader(me) && nurseryId === me.nurseryId),
  /** 書類を読めるか：本人／同じ園の園長・主任／本部 */
  viewDoc: (me: Me, d: { user_id: string; nursery_id: string | null }) => d.user_id === me.id || me.role === 'hq' || (isLeader(me) && !!d.nursery_id && d.nursery_id === me.nurseryId),
  /** 書類を確認できるか：書いた本人以外の、同じ園の園長・主任と本部 */
  reviewDoc: (me: Me, d: { user_id: string; nursery_id: string | null }) => d.user_id !== me.id && (me.role === 'hq' || (isLeader(me) && !!d.nursery_id && d.nursery_id === me.nurseryId)),
};
export const requireRole = (me: Me, ...roles: string[]) => { if (!roles.includes(me.role)) throw forbidden(); };

export async function audit(db: Db, me: { orgId: string; id: string | null }, action: string, target = '', detail: Record<string, unknown> = {}): Promise<void> {
  await db.q('insert into audit_log (org_id, actor_id, action, target, detail) values ($1,$2,$3,$4,$5::jsonb)', [me.orgId, me.id, action, target, JSON.stringify(detail)]);
}
export async function bump(db: Db, me: Me, counter: string): Promise<void> {
  await db.q(`update users set counters = counters || jsonb_build_object($2::text, coalesce((counters->>$2)::int, 0) + 1) where id = $1`, [me.id, counter]);
}
/**
 * 1 回のリクエストで受け取れる大きさの上限。Cloud Run（HTTP/1）は 1 回のリクエストが 32MB まで。
 * フォームの区切りなどの分を見て、ファイルは 30MB までにする（これより大きい上限は、ここで切りつめる）。
 */
export const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;
export async function readUpload(c: C, maxBytes = 20 * 1024 * 1024): Promise<{ fields: Record<string, string>; file: { name: string; bytes: Uint8Array } | null }> {
  maxBytes = Math.min(maxBytes, MAX_UPLOAD_BYTES);
  const tooLarge = () => bad(`ファイルが大きすぎます（${Math.floor(maxBytes / 1024 / 1024)}MB まで）。`, 'TOO_LARGE');
  const len = Number(c.req.header('content-length') ?? 0);
  if (len > maxBytes + 100_000) throw tooLarge();
  const body = await c.req.parseBody();
  const fields: Record<string, string> = {}; let file: { name: string; bytes: Uint8Array } | null = null;
  for (const [k, v] of Object.entries(body)) {
    if (typeof v === 'string') fields[k] = v;
    else if (v && typeof (v as File).arrayBuffer === 'function') {
      const f = v as File; if (f.size > maxBytes) throw tooLarge();
      file = { name: f.name.normalize('NFC').replace(/[\\/\u0000-\u001f]/g, '_').slice(-120), bytes: new Uint8Array(await f.arrayBuffer()) };
    }
  }
  return { fields, file };
}
export function download(c: C, bytes: Uint8Array, filename: string): Response {
  const ext = (/\.([a-z0-9]+)$/i.exec(filename)?.[1] ?? '').toLowerCase();
  const type = ({ xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', pdf: 'application/pdf', csv: 'text/csv', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8' } as Record<string, string>)[ext] ?? 'application/octet-stream';
  return new Response(Buffer.from(bytes), { headers: { 'content-type': type, 'content-disposition': `attachment; filename="file${ext ? '.' + ext : ''}"; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase())}`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
}
