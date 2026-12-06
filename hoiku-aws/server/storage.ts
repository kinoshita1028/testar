// 保存先の共通の口。資料・書類・相談履歴などの「本体」は、法人の保存先（Google ドライブ／OneDrive）に置く。
// 保存先がまだつながっていない法人（見本・試用中）だけ、DB の blobs 表に置く（試用モード）。
// 決まり：かならず storeFor(db, orgId) を通す。path は保存先のルートからの相対（例：相談履歴/<userId>/<id>.json）。
import type { Db } from './db.ts';
import { HttpError, bad } from './http.ts';

export type StoreKind = 'builtin' | 'gdrive' | 'onedrive';
export interface StoreItem { name: string; path: string; ref: string; size: number; updatedAt: string; isDir: boolean }
export interface StorePut { ref: string; name: string; updatedAt: string }
export interface StoreHit { name: string; path: string; ref: string }
export interface Store {
  kind: StoreKind;
  /** 置く（同じ path があれば入れ替える）。ref は保存先でのファイルの ID */
  put(path: string, bytes: Uint8Array, mime?: string): Promise<StorePut>;
  /** 読む。なければ null */
  get(path: string): Promise<Uint8Array | null>;
  /** フォルダのすぐ下にあるもの（ファイルとフォルダ） */
  list(dir: string): Promise<StoreItem[]>;
  remove(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  /** 保存先の検索機能でさがす（dirs の中だけ）。ない保存先もある */
  search?(query: string, dirs: string[]): Promise<StoreHit[]>;
}
/** 法人の保存先の設定（orgs.settings.storage）。鍵は入れない（connectionId で引く） */
export interface StorageConf { kind: 'gdrive' | 'onedrive'; connectionId?: string; folderId?: string; folderName?: string; aiFolders?: { path: string; scope: string }[]; [k: string]: unknown }
export type StoreFactory = (db: Db, orgId: string, conf: StorageConf) => Store | Promise<Store>;

/** path をきれいにして確かめる。「..」や先頭の「/」、制御文字は入れられない */
export function cleanPath(path: string, allowEmpty = false): string {
  const p = String(path ?? '').normalize('NFC').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!p) { if (allowEmpty) return ''; throw bad('保存する場所の名前が空です。', 'BAD_PATH'); }
  const parts = p.split('/');
  if (p.length > 600 || parts.some((s) => !s.trim() || s === '.' || s === '..' || s.length > 200 || /[\u0000-\u001f\u007f]/.test(s))) throw bad('保存する場所の名前が正しくありません。', 'BAD_PATH');
  return parts.map((s) => s.trim()).join('/');
}
const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const isTextMime = (m: string) => /^text\/|json|csv|markdown/.test(m);

/* ---------- 内蔵（試用モード）：DB の blobs 表。org_id でかならず絞る ---------- */
export function builtinStore(db: Db, orgId: string): Store {
  if (!orgId) throw new Error('builtinStore: orgId がありません');
  const iso = (v: unknown) => new Date(v as string).toISOString();
  return {
    kind: 'builtin',
    async put(path, bytes, mime = 'application/octet-stream') {
      const p = cleanPath(path);
      const r = await db.one(`insert into blobs (org_id, path, bytes, mime, size, updated_at) values ($1,$2,$3,$4,$5, now())
        on conflict (org_id, path) do update set bytes = excluded.bytes, mime = excluded.mime, size = excluded.size, updated_at = now() returning updated_at`, [orgId, p, Buffer.from(bytes), mime, bytes.length]);
      return { ref: 'builtin:' + p, name: baseName(p), updatedAt: iso(r.updated_at) };
    },
    async get(path) {
      const r = await db.one<{ bytes: Uint8Array }>('select bytes from blobs where org_id = $1 and path = $2', [orgId, cleanPath(path)]);
      return r ? new Uint8Array(r.bytes) : null;
    },
    async list(dir) {
      const d = cleanPath(dir, true); const prefix = d ? d + '/' : '';
      const rows = await db.q<{ path: string; size: number; updated_at: string }>('select path, size, updated_at from blobs where org_id = $1 and left(path, char_length($2)) = $2 order by path', [orgId, prefix]);
      const out = new Map<string, StoreItem>();
      for (const r of rows) {
        const rest = r.path.slice(prefix.length); const i = rest.indexOf('/');
        if (i < 0) out.set(rest, { name: rest, path: r.path, ref: 'builtin:' + r.path, size: Number(r.size), updatedAt: iso(r.updated_at), isDir: false });
        else {
          const name = rest.slice(0, i); const cur = out.get(name); const at = iso(r.updated_at);
          if (!cur) out.set(name, { name, path: prefix + name, ref: 'builtin:' + prefix + name, size: 0, updatedAt: at, isDir: true });
          else if (cur.isDir && at > cur.updatedAt) cur.updatedAt = at;
        }
      }
      return [...out.values()];
    },
    async remove(path) { await db.q('delete from blobs where org_id = $1 and path = $2', [orgId, cleanPath(path)]); },
    async exists(path) { return !!(await db.one('select 1 as x from blobs where org_id = $1 and path = $2', [orgId, cleanPath(path)])); },
    /** かんたんな検索：ファイル名と、文字のファイルの中身に、言葉が入っているか（試用モード用） */
    async search(query, dirs) {
      const words = String(query ?? '').normalize('NFKC').toLowerCase().split(/[\s　、。,]+/).filter((w) => w.length >= 2).slice(0, 8);
      if (!words.length) return [];
      const prefixes = (dirs.length ? dirs : ['']).map((d) => { const c = cleanPath(d, true); return c ? c + '/' : ''; });
      const rows = await db.q<{ path: string; mime: string; size: number }>('select path, mime, size from blobs where org_id = $1 order by updated_at desc limit 2000', [orgId]);
      const hits: (StoreHit & { score: number })[] = [];
      for (const r of rows) {
        if (!prefixes.some((p) => r.path.startsWith(p))) continue;
        let hay = baseName(r.path).normalize('NFKC').toLowerCase();
        if (isTextMime(r.mime) && Number(r.size) < 400_000) {
          const b = await db.one<{ bytes: Uint8Array }>('select bytes from blobs where org_id = $1 and path = $2', [orgId, r.path]);
          if (b) hay += '\n' + new TextDecoder().decode(b.bytes).normalize('NFKC').toLowerCase();
        }
        const score = words.filter((w) => hay.includes(w)).length;
        if (score) hits.push({ name: baseName(r.path), path: r.path, ref: 'builtin:' + r.path, score });
      }
      return hits.sort((a, b) => b.score - a.score).slice(0, 20).map(({ score: _s, ...h }) => h);
    },
  };
}

/* ---------- 保存先の種類の登録（gdrive／onedrive は保存先担当が差し込む） ---------- */
const factories = new Map<string, StoreFactory>();
export function registerStore(kind: 'gdrive' | 'onedrive', factory: StoreFactory): void { factories.set(kind, factory); }

const confOf = async (db: Db, orgId: string): Promise<StorageConf | null> => {
  const o = await db.one<{ settings: any }>('select settings from orgs where id = $1', [orgId]);
  if (!o) throw new HttpError(404, 'NOT_FOUND', '見つかりませんでした。');
  const s = o.settings?.storage;
  return s && (s.kind === 'gdrive' || s.kind === 'onedrive') ? (s as StorageConf) : null;
};
/** 法人の保存先を返す。つながっていなければ内蔵（試用モード）。設定があるのに使えないときは、内蔵に落とさずエラーにする（本文を DB に入れないため）。 */
export async function storeFor(db: Db, orgId: string): Promise<Store> {
  const conf = await confOf(db, orgId);
  if (!conf) return builtinStore(db, orgId);
  const unavailable = () => new HttpError(503, 'STORE_UNAVAILABLE', '保存先につながりませんでした。少し待ってから、もう一度ためしてください。続くときは、本部の人に「保存先のつなぎ直し」をたのんでください。');
  const f = factories.get(conf.kind); if (!f) throw unavailable();
  try { return await f(db, orgId, conf); }
  catch (e) { if (e instanceof HttpError) throw e; console.error('[storage]', conf.kind, (e as Error)?.name); throw unavailable(); }
}
/** 画面に出すための、保存先のようす。trial＝試用中（保存先がつながっていない） */
export async function storageInfo(db: Db, orgId: string): Promise<{ kind: StoreKind; trial: boolean; folderName: string }> {
  const conf = await confOf(db, orgId);
  return conf ? { kind: conf.kind, trial: false, folderName: String(conf.folderName ?? '') } : { kind: 'builtin', trial: true, folderName: '' };
}
/** 試用モードで DB に置いたものを、保存先へ移して DB から消す。途中で止まっても、もう一度流せる。 */
export async function migrateBuiltin(db: Db, orgId: string, to: Store, limit = 500): Promise<{ moved: number; left: number }> {
  if (to.kind === 'builtin') throw bad('移す先の保存先が つながっていません。');
  const rows = await db.q<{ path: string; mime: string }>('select path, mime from blobs where org_id = $1 order by path limit $2', [orgId, limit]);
  let moved = 0;
  for (const r of rows) {
    const b = await db.one<{ bytes: Uint8Array }>('select bytes from blobs where org_id = $1 and path = $2', [orgId, r.path]); if (!b) continue;
    await to.put(r.path, new Uint8Array(b.bytes), r.mime);
    await db.q('delete from blobs where org_id = $1 and path = $2', [orgId, r.path]); moved++;
  }
  const left = (await db.one<{ n: number }>('select count(*)::int as n from blobs where org_id = $1', [orgId]))?.n ?? 0;
  return { moved, left };
}

/** まだ DB に本体が残っているものの数（試用中の置き場・古い形の ひな形／書類の下書き／相談／資料）。保存先をつないだあと、0 になるまで「保存先へ移す」を出す。 */
export async function legacyLeft(db: Db, orgId: string): Promise<number> {
  return (await db.one<{ n: number }>(`select (select count(*) from blobs where org_id = $1)::int
    + (select count(*) from templates where org_id = $1 and store_path is null and bytes is not null)::int
    + (select count(*) from documents where org_id = $1 and store_path is null and (memo <> '' or vals <> '{}'::jsonb or flags <> '[]'::jsonb))::int
    + (select count(distinct conversation_id) from messages where org_id = $1)::int
    + (select count(*) from materials where org_id = $1 and store_path is null)::int as n`, [orgId]))?.n ?? 0;
}

/* ---------- JSON の読み書き ---------- */
export async function getJson<T = any>(store: Store, path: string): Promise<T | null> {
  const b = await store.get(path); if (!b) return null;
  try { return JSON.parse(new TextDecoder().decode(b)) as T; } catch { return null; }
}
export const putJson = (store: Store, path: string, data: unknown): Promise<StorePut> => store.put(path, new TextEncoder().encode(JSON.stringify(data)), 'application/json');

/* ---------- 短い時間だけの覚え書き（メモリの中だけ。再起動で消える。最長 10 分） ---------- */
// 決まり：key の頭に orgId を入れる（例：`${orgId}:search:${q}`）。ほかの法人のものが混ざらないようにするため。
export const MEMO_MAX_MS = 10 * 60_000;
const memos = new Map<string, { until: number; value: Promise<unknown> }>();
export function memo<T>(key: string, ttlMs: number, fn: () => Promise<T>, now = Date.now()): Promise<T> {
  const hit = memos.get(key); if (hit && hit.until > now) return hit.value as Promise<T>;
  if (memos.size >= 500) { for (const [k, v] of memos) if (v.until <= now) memos.delete(k); if (memos.size >= 500) memos.delete(memos.keys().next().value!); }
  const value = fn(); memos.set(key, { until: now + Math.max(0, Math.min(ttlMs, MEMO_MAX_MS)), value });
  value.catch(() => { if (memos.get(key)?.value === value) memos.delete(key); });   // 失敗は覚えない
  return value;
}
/** 頭が prefix の覚え書きを消す（例：memoClear(`${orgId}:`)）。何も渡さなければ全部 */
export function memoClear(prefix = ''): void { for (const k of [...memos.keys()]) if (k.startsWith(prefix)) memos.delete(k); }
