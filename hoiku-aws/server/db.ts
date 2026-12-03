// データベースの入口。DATABASE_URL があれば PostgreSQL（本番＝RDS）、なければ PGlite（手元・お試し用。フォルダに保存）。
// どちらも同じ SQL。法人の分離は、すべての問い合わせに org_id を付けることで守る（data 層の決まり）。
import { readFileSync, existsSync } from 'node:fs';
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

export async function openDb(opts: { url?: string; dataDir?: string } = {}): Promise<Db> {
  const env = process.env; const url = opts.url ?? env.DATABASE_URL;
  if (url || (env.DB_HOST && opts.dataDir === undefined)) {
    const pg = (await import('pg')).default;
    // RDS へは TLS でつなぎ、AWS の認証局の証明書（infra/certs）で相手を確かめる
    const caPath = fileURLToPath(new URL('../infra/certs/rds-global-bundle.pem', import.meta.url));
    const rds = /rds\.amazonaws\.com/.test(url ?? env.DB_HOST ?? '');
    const ssl = rds && existsSync(caPath) ? { ca: readFileSync(caPath, 'utf8') } : rds || /sslmode=require/.test(url ?? '') ? { rejectUnauthorized: false } : undefined;
    const pool = new pg.Pool(url ? { connectionString: url, max: 10, ssl } : { host: env.DB_HOST, port: Number(env.DB_PORT ?? 5432), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME ?? 'hoiku', max: 10, ssl });
    await pool.query(SCHEMA);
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
  const dir = opts.dataDir ?? process.env.DATA_DIR ?? './data/pg';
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

/** 本番用の DB（PostgreSQL）につなぐ設定があるか */
export const hasRealDb = (): boolean => !!(process.env.DATABASE_URL || process.env.DB_HOST);
