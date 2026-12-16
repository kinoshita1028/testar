// データベースの入口。本番は Cloud SQL for PostgreSQL、手元・お試しは PGlite（フォルダに保存）。
// どちらも同じ SQL。法人の分離は、すべての問い合わせに org_id を付けることで守る（data 層の決まり）。
//
// つなぎ先の決め方（上から順に、最初に当てはまるもの）：
//   1) DATABASE_URL                … 接続文字列（手元の PostgreSQL、Cloud SQL Auth Proxy など）
//   2) INSTANCE_CONNECTION_NAME    … Cloud Run の「Cloud SQL 接続」。unix ソケット /cloudsql/<プロジェクト:地域:インスタンス> へつなぐ（TLS なし。通り道は Google が守る）
//   3) DB_HOST                     … TCP（プライベート IP、Cloud SQL Auth Proxy、手元）
//   4) どれもない                   … PGlite（./data/pg）
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export interface Db {
  q<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  one<T = any>(sql: string, params?: unknown[]): Promise<T | null>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
const wrap = (query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>): Pick<Db, 'q' | 'one'> => ({
  q: async (sql, params) => (await query(sql, params)).rows,
  one: async (sql, params) => (await query(sql, params)).rows[0] ?? null,
});
const SCHEMA = readFileSync(fileURLToPath(new URL('./schema.sql', import.meta.url)), 'utf8');
/** スキーマの中身のしるし。DB に同じしるしが残っていれば、起動のときに適用をとばす（起動を速くする） */
export const SCHEMA_HASH = createHash('sha256').update(SCHEMA).digest('hex').slice(0, 32);

type Env = NodeJS.ProcessEnv;
const posInt = (v: unknown, def: number, min: number, max: number) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : def; };

export interface PgTarget {
  kind: 'pg';
  /** どの決め方でつなぐか（記録用。値そのものは出さない） */
  via: 'url' | 'socket' | 'tcp';
  /** pg.Pool に渡す設定（パスワードを含む。ログに出さない） */
  config: Record<string, any>;
}
export type DbTarget = PgTarget | { kind: 'pglite'; dataDir: string };

/** unix ソケットの道の長さの上限（Linux の sockaddr_un は 108 バイト。終わりのしるしの分を引く） */
export const SOCKET_PATH_MAX = 107;
/** Cloud SQL の接続名（プロジェクト:地域:インスタンス）の形か */
const INSTANCE_NAME = /^[a-z][a-z0-9.-]{0,62}(:[a-z0-9.-]{1,62})?:[a-z][a-z0-9-]{0,30}:[a-z][a-z0-9-]{0,97}$/;

/**
 * 環境変数から、つなぎ先を決める（つなぎはしない。確かめやすいように分けてある）。
 * プールの上限は DB_POOL_MAX（既定 5）。Cloud Run は台数が増えるので、「台数の上限 × DB_POOL_MAX」が Cloud SQL の max_connections を超えないように決める。
 */
export function dbTarget(env: Env = process.env, opts: { url?: string; dataDir?: string } = {}): DbTarget {
  const url = opts.url ?? env.DATABASE_URL;
  const lite = (): DbTarget => ({ kind: 'pglite', dataDir: opts.dataDir ?? env.DATA_DIR ?? './data/pg' });
  if (!url && opts.dataDir !== undefined) return lite();
  const pool = {
    max: posInt(env.DB_POOL_MAX, 5, 1, 100),
    idleTimeoutMillis: posInt(env.DB_POOL_IDLE_MS, 30_000, 1000, 3_600_000),   // 使っていない接続は返す（Cloud SQL の接続数を空ける）
    connectionTimeoutMillis: posInt(env.DB_CONNECT_TIMEOUT_MS, 10_000, 500, 120_000),
  };
  const who = { user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME ?? 'hoiku' };
  if (url) return { kind: 'pg', via: 'url', config: { connectionString: url, ...pool, ssl: sslFor(env, /[?&]sslmode=(require|verify-ca|verify-full)\b/.test(url)) } };
  const inst = (env.INSTANCE_CONNECTION_NAME ?? '').trim();
  if (inst) {
    if (!INSTANCE_NAME.test(inst)) throw new Error('INSTANCE_CONNECTION_NAME の形が正しくありません（プロジェクト:地域:インスタンス）。');
    // pg は host がフォルダのとき、その中の .s.PGSQL.<port> という unix ソケットへつなぐ。ソケットでは TLS を使わない。
    const dir = (env.DB_SOCKET_DIR ?? '/cloudsql').replace(/\/+$/, '');
    const port = posInt(env.DB_PORT, 5432, 1, 65535);
    // unix ソケットの道は、OS の決まりで 107 バイトまで（Linux）。超えると「見つかりません（ENOENT）」になって分かりにくいので、先に止める
    const sock = Buffer.byteLength(`${dir}/${inst}/.s.PGSQL.${port}`);
    if (sock > SOCKET_PATH_MAX) throw new Error(`DB の unix ソケットの道が長すぎます（${sock} バイト。${SOCKET_PATH_MAX} バイトまで）。プロジェクト ID・インスタンスの名前・DB_SOCKET_DIR を短くするか、TCP（DB_HOST）でつないでください。`);
    return { kind: 'pg', via: 'socket', config: { host: `${dir}/${inst}`, port: posInt(env.DB_PORT, 5432, 1, 65535), ...who, ...pool } };
  }
  if (env.DB_HOST) return { kind: 'pg', via: 'tcp', config: { host: env.DB_HOST, port: posInt(env.DB_PORT, 5432, 1, 65535), ...who, ...pool, ssl: sslFor(env, false) } };
  return lite();
}
/**
 * TCP でつなぐときの TLS。DB_SSL=require で暗号化、DB_SSL_CA（PEM ファイルの場所。Cloud SQL の「サーバー CA」）があれば相手の証明書も確かめる。
 * Cloud SQL の証明書の名前は IP アドレスではないので、名前の照らし合わせはしない（証明書が その CA のものかは確かめる）。
 */
function sslFor(env: Env, fromUrl: boolean): Record<string, any> | undefined {
  const mode = (env.DB_SSL ?? '').trim().toLowerCase(); const caPath = (env.DB_SSL_CA ?? '').trim();
  if (mode === 'verify-full') return { ...(caPath ? {ca: readFileSync(caPath,'utf8')} : {}), rejectUnauthorized:true };
  if (mode === 'disable' || mode === '0' || mode === 'off') return undefined;
  if (caPath) return { ca: readFileSync(caPath, 'utf8'), rejectUnauthorized: true, checkServerIdentity: () => undefined };
  return mode === 'require' || mode === '1' || fromUrl ? { rejectUnauthorized: false } : undefined;
}

/** 本番用の DB（PostgreSQL）につなぐ設定があるか */
export const hasRealDb = (env: Env = process.env): boolean => !!(env.DATABASE_URL || env.INSTANCE_CONNECTION_NAME || env.DB_HOST);

const MIGRATE_LOCK = 4_815_162_342;   // スキーマを当てる人を 1 人にする合い札（advisory lock の番号。このアプリだけの決め）
/**
 * スキーマを当てる。Cloud Run では何台も同時に起動するので、
 *  ・DB に残したしるし（schema_meta）が今のスキーマと同じなら、何もしない（問い合わせ 1 回）
 *  ・ちがうときは、advisory lock で 1 台ずつ。待っている間に ほかの台が当て終えたら、何もしない
 * DB_MIGRATE=0 のときは当てない（別の仕事で当てる運用のとき）。
 */
async function applySchema(pool: any, env: Env): Promise<'skipped' | 'applied' | 'off'> {
  if (env.DB_MIGRATE === '0') return 'off';
  const current = async (c: any): Promise<string | null> => {
    try { return (await c.query(`select value from schema_meta where key = 'schema_hash'`)).rows[0]?.value ?? null; }
    catch (e) { if ((e as any)?.code === '42P01') return null; throw e; }   // 表がまだない＝はじめての起動
  };
  if ((await current(pool)) === SCHEMA_HASH) return 'skipped';
  const c = await pool.connect();
  try {
    await c.query('select pg_advisory_lock($1)', [MIGRATE_LOCK]);
    try {
      if ((await current(c)) === SCHEMA_HASH) return 'skipped';
      await c.query(SCHEMA);
      await c.query(`insert into schema_meta (key, value, updated_at) values ('schema_hash', $1, now()) on conflict (key) do update set value = excluded.value, updated_at = now()`, [SCHEMA_HASH]);
      return 'applied';
    } finally { await c.query('select pg_advisory_unlock($1)', [MIGRATE_LOCK]).catch(() => {}); }
  } finally { c.release(); }
}

export async function openDb(opts: { url?: string; dataDir?: string } = {}): Promise<Db> {
  const env = process.env; const target = dbTarget(env, opts);
  if (target.kind === 'pg') {
    const pg = (await import('pg')).default;
    const pool = new pg.Pool(target.config);
    pool.on('error', () => { /* 使っていない接続が切れたとき（Cloud SQL の再起動など）。次に使うとき つなぎ直す */ });
    try { await applySchema(pool, env); } catch (e) { await pool.end().catch(() => {}); throw e; }
    return {
      ...wrap((s, p) => pool.query(s, p as any[])),
      async tx(fn) {
        const c = await pool.connect();
        try { await c.query('begin'); const r = await fn({ ...wrap((s, p) => c.query(s, p as any[])), tx: (f) => f(this as Db), close: async () => {} } as Db); await c.query('commit'); return r; }
        catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
      },
      close: () => pool.end(),
    };
  }
  const { PGlite } = await import('@electric-sql/pglite');
  const dir = target.dataDir;
  if (dir !== ':memory:') (await import('node:fs')).mkdirSync(dir, { recursive: true });
  const lite = dir === ':memory:' ? new PGlite() : new PGlite(dir);
  await lite.exec(SCHEMA);
  let chain: Promise<unknown> = Promise.resolve();
  return {
    ...wrap((s, p) => lite.query(s, p as any[])),
    tx(fn) {
      // PGlite は接続が 1 つ。トランザクションは順番に流す。
      const run = chain.then(() => lite.transaction(async (t) => fn({ ...wrap((s, p) => t.query(s, p as any[])), tx: (f: any) => f(null as any), close: async () => {} } as Db)));
      chain = run.catch(() => {});
      return run as Promise<any>;
    },
    close: () => lite.close(),
  };
}
