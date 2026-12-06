// 法人の「保存先」（Google ドライブ／OneDrive）への読み書き。土台の server/storage.ts に registerStore で差し込む。
// ・つなぐ手続き・鍵の暗号化・決まった宛先にだけ出る通信は、server/connect.ts のものを そのまま使う。
// ・保存先の場所は orgs.settings.storage（kind・connectionId・folderId・folderName・aiFolders・zipImport）。鍵は入れない。
// ・法人の分離：連携の行は かならず org_id で引く。フォルダの ID の覚え書きも、連携ごと・ルートごとに分ける。
// ・本物のアカウントでは まだ確かめていない（にせのサーバーでの確かめだけ）。確かめられていない点は docs/connect.md に書いた。
import type { Hono } from 'hono';
import { unzipSync } from 'fflate';
import type { Db } from './db.ts';
import type { Me } from './auth.ts';
import { HttpError, bad, notFound, audit, readUpload, requireRole, uuidOrNull, isUuid, MAX_UPLOAD_BYTES, type Deps, type Env } from './http.ts';
import { registerStore, cleanPath, storeFor, storageInfo, migrateBuiltin, legacyLeft, memo, memoClear, type Store, type StoreItem, type StorePut, type StoreHit, type StorageConf } from './storage.ts';
import { base, cfgOf, safeFetch, readCapped, failKind, qs, cleanName, RemoteError, withToken, msItem, MS_PART, G_FOLDER, G_EXPORT, DRIVERS, type Conn, type RemoteKind } from './connect.ts';

/** 保存先のルートの中に用意するフォルダ（名前は 70-integrated.md 5 章 a の決まりどおり） */
export const STD_FOLDERS = ['資料', 'ひな形', '下書き', '完成書類', '相談履歴', '添付', '画像', '業務'] as const;
export const ROOT_NAME = 'ほいくAI';
const MAX_PUT = 50 * 1024 * 1024;      // 1 ファイルの上限（書き込み）
const MAX_JSON = 4 * 1024 * 1024;
const TREE_DEPTH = 3;                  // 検索のとき、指定のフォルダの下 何段まで見るか
const TREE_FOLDERS = 80;               // 検索のとき、見るフォルダの数の上限
const KIND_OF = { google: 'gdrive', microsoft: 'onedrive' } as const;
const PROVIDER_NAME = { google: 'Google ドライブ', microsoft: 'OneDrive' } as const;

/* ---------- 保存先のサーバーへの 1 回の呼び出し ---------- */
interface CallOpts { json?: unknown; bytes?: Uint8Array; mime?: string; headers?: Record<string, string>; /** 失敗にしない状態の番号 */ pass?: number[]; timeoutMs?: number }
async function callOnce(token: string, method: string, url: string, o: CallOpts): Promise<{ status: number; json: any; location: string }> {
  const headers: Record<string, string> = { ...(o.json !== undefined ? { 'content-type': 'application/json; charset=utf-8' } : o.bytes ? { 'content-type': o.mime || 'application/octet-stream' } : {}), ...(o.headers ?? {}) };
  const body = o.bytes ?? (o.json !== undefined ? JSON.stringify(o.json) : undefined);
  const res = await safeFetch(url, { method, token, body, headers, timeoutMs: o.timeoutMs ?? (o.bytes ? 120_000 : 20_000) });
  let j: any = null;
  try { const buf = await readCapped(res, MAX_JSON); if (buf.byteLength) j = JSON.parse(Buffer.from(buf).toString('utf8')); } catch (e) { if (e instanceof RemoteError && res.ok) throw e; }
  if (!res.ok && !(o.pass ?? []).includes(res.status)) {
    let kind: RemoteKind = failKind(res.status);
    // Google は「回数が多すぎる」も 403 で返す。これは権限の問題ではないので「混んでいる」にする
    if (res.status === 403 && /rateLimit|quota/i.test(String(j?.error?.errors?.[0]?.reason ?? j?.error?.status ?? ''))) kind = 'busy';
    throw new RemoteError(kind, `status ${res.status}`);
  }
  return { status: res.status, json: j, location: res.headers.get('location') ?? '' };
}
/** 読むだけの呼び出しは、相手が混んでいたら少し待って 1 度だけやり直す */
async function call(token: string, method: string, url: string, o: CallOpts = {}) {
  try { return await callOnce(token, method, url, o); }
  catch (e) {
    if (method !== 'GET' || !(e instanceof RemoteError) || e.kind !== 'busy') throw e;
    await new Promise((ok) => setTimeout(ok, 500));
    return callOnce(token, method, url, o);
  }
}

/* ---------- 保存先ごとの読み書き（Google ドライブ／OneDrive） ---------- */
interface Node { id: string; name: string; isDir: boolean; size: number; updatedAt: string; /** Google 形式（ドキュメント・スプレッドシート）は、読むときに Word／Excel に書き出す */ exportAs?: 'docx' | 'xlsx'; parent?: string }
interface Backend {
  /** 「どれか 1 つでも」での検索ができるか */
  anyMode: boolean;
  child(token: string, parent: string, name: string): Promise<Node | null>;
  children(token: string, parent: string): Promise<Node[]>;
  mkdir(token: string, parent: string, name: string): Promise<string>;
  upload(token: string, parent: string, name: string, bytes: Uint8Array, mime: string, existing: Node | null): Promise<Node>;
  download(token: string, n: Node): Promise<Uint8Array>;
  /** ごみ箱へ（保存先の側で、あとから戻せる） */
  trash(token: string, n: Node): Promise<void>;
  /** tops＝さがすフォルダ、all＝その下のフォルダもふくめた全部。any＝言葉のどれか 1 つでも */
  search(token: string, words: string[], tops: string[], all: string[], any: boolean): Promise<Node[]>;
  /** その保存先で使えない字を、使える字に置きかえる */
  fixName(name: string): string;
}
const iso = (v: unknown) => { const t = Date.parse(String(v ?? '')); return Number.isNaN(t) ? new Date(0).toISOString() : new Date(t).toISOString(); };

const G_ID = /^[A-Za-z0-9_-]{1,128}$/;
const gApi = () => `${base('GOOGLE_API_BASE')}/drive/v3`;
const gUp = () => `${base('GOOGLE_API_BASE')}/upload/drive/v3`;
const gq = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const G_FIELDS = 'id,name,mimeType,size,modifiedTime,parents';
const G_ALL = { supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' };
function gNode(f: any): Node | null {
  if (typeof f?.id !== 'string' || !G_ID.test(f.id)) return null;
  const name = cleanName(f.name) || '名前なし'; const parent = typeof f.parents?.[0] === 'string' ? f.parents[0] : undefined; const updatedAt = iso(f.modifiedTime);
  if (f.mimeType === G_FOLDER) return { id: f.id, name, isDir: true, size: 0, updatedAt, parent };
  const ex = G_EXPORT[f.mimeType as string];
  if (ex) return { id: f.id, name: `${name}.${ex.ext}`, isDir: false, size: 0, updatedAt, exportAs: ex.ext, parent };
  if (String(f.mimeType ?? '').startsWith('application/vnd.google-apps.')) return null;   // スライド・ショートカットなどは読めない
  return { id: f.id, name, isDir: false, size: Number(f.size) || 0, updatedAt, parent };
}
const google: Backend = {
  anyMode: true,
  fixName: (n) => n,
  async child(token, parent, name) {
    // 名前で さがす。Google 形式は拡張子なしの名前で置かれているので、その名前も いっしょに聞く。Mac から入れたファイルは字の形（NFD）がちがうことがある
    const stem = /\.(docx|xlsx)$/i.test(name) ? name.replace(/\.[a-z]+$/i, '') : '';
    const names = [...new Set([name, name.normalize('NFD'), ...(stem ? [stem, stem.normalize('NFD')] : [])])];
    const q = `'${parent}' in parents and (${names.map((n) => `name = '${gq(n)}'`).join(' or ')}) and trashed = false`;
    const r = await call(token, 'GET', `${gApi()}/files?${qs({ q, pageSize: '50', orderBy: 'modifiedTime desc', fields: `files(${G_FIELDS})`, ...G_ALL })}`);
    const nodes = ((r.json?.files ?? []) as any[]).map(gNode).filter((n): n is Node => !!n && n.name === name);
    return nodes.find((n) => !n.exportAs) ?? nodes[0] ?? null;
  },
  async children(token, parent) {
    const out: Node[] = []; let pageToken = '';
    for (let page = 0; page < 10; page++) {
      const p: Record<string, string> = { q: `'${parent}' in parents and trashed = false`, pageSize: '200', orderBy: 'folder,name', fields: `nextPageToken,files(${G_FIELDS})`, ...G_ALL };
      if (pageToken) p.pageToken = pageToken;
      const r = await call(token, 'GET', `${gApi()}/files?${qs(p)}`);
      for (const f of r.json?.files ?? []) { const n = gNode(f); if (n) out.push(n); }
      pageToken = typeof r.json?.nextPageToken === 'string' ? r.json.nextPageToken : '';
      if (!pageToken) break;
    }
    return out;
  },
  async mkdir(token, parent, name) {
    const r = await call(token, 'POST', `${gApi()}/files?${qs({ fields: 'id', supportsAllDrives: 'true' })}`, { json: { name, mimeType: G_FOLDER, parents: [parent] } });
    if (typeof r.json?.id !== 'string' || !G_ID.test(r.json.id)) throw new RemoteError('remote', 'bad answer');
    return r.json.id;
  },
  async upload(token, parent, name, bytes, mime, existing) {
    // 「続きから送れる」方式（resumable）：はじめに送り先をもらい、そこへ中身を送る。大きさを問わず同じ道を通る
    const q = qs({ uploadType: 'resumable', supportsAllDrives: 'true', fields: G_FIELDS });
    const head = { 'x-upload-content-type': mime, 'x-upload-content-length': String(bytes.byteLength) };
    // Google 形式のファイルには書き戻さない（A07）。同じ名前の Word／Excel を、となりに新しく置く
    const s = existing && !existing.exportAs
      ? await call(token, 'PATCH', `${gUp()}/files/${encodeURIComponent(existing.id)}?${q}`, { json: {}, headers: head })
      : await call(token, 'POST', `${gUp()}/files?${q}`, { json: { name, parents: [parent] }, headers: head });
    if (!s.location) throw new RemoteError('remote', 'no upload session');
    const r = await call(token, 'PUT', s.location, { bytes, mime });
    const n = gNode(r.json); if (!n) throw new RemoteError('remote', 'bad answer');
    return n;
  },
  download: (token, n) => DRIVERS.google.download(token, { id: n.id, name: n.name, size: n.size, rev: '', exportAs: n.exportAs }),
  async trash(token, n) { await call(token, 'PATCH', `${gApi()}/files/${encodeURIComponent(n.id)}?${qs({ supportsAllDrives: 'true', fields: 'id' })}`, { json: { trashed: true } }); },
  async search(token, words, _tops, all, any) {
    const text = words.map((w) => `fullText contains '${gq(w)}'`).join(any ? ' or ' : ' and ');
    const out: Node[] = [];
    for (let i = 0; i < all.length && out.length < 20; i += 25) {
      const q = `(${text}) and (${all.slice(i, i + 25).map((id) => `'${id}' in parents`).join(' or ')}) and trashed = false and mimeType != '${G_FOLDER}'`;
      const r = await call(token, 'GET', `${gApi()}/files?${qs({ q, pageSize: '25', fields: `files(${G_FIELDS})`, ...G_ALL })}`);
      for (const f of r.json?.files ?? []) { const n = gNode(f); if (n) out.push(n); }
    }
    return out;
  },
};

function msNode(raw: any): Node | null {
  const it = raw?.remoteItem ?? raw; const drive = it?.parentReference?.driveId, item = it?.id;
  if (typeof drive !== 'string' || typeof item !== 'string' || !MS_PART.test(drive) || !MS_PART.test(item)) return null;
  if (!it.folder && !it.file) return null;   // ノートブックなどは読めない
  const pid = it.parentReference?.id;
  return { id: `${drive}:${item}`, name: cleanName(raw.name ?? it.name) || '名前なし', isDir: !!it.folder, size: Number(it.size) || 0, updatedAt: iso(it.lastModifiedDateTime ?? raw.lastModifiedDateTime),
    parent: typeof pid === 'string' && MS_PART.test(pid) ? `${drive}:${pid}` : undefined };
}
const microsoft: Backend = {
  anyMode: false,
  // OneDrive では使えない字（" * : < > ? |）と、名前の終わりの「.」「空白」を置きかえる
  fixName: (n) => n.replace(/["*:<>?|]/g, '_').replace(/[. ]+$/, '_'),
  async child(token, parent, name) {
    const r = await call(token, 'GET', `${msItem(parent)}:/${encodeURIComponent(name)}`, { pass: [404] });
    return r.status === 404 ? null : msNode(r.json);
  },
  async children(token, parent) {
    const out: Node[] = []; const graph = base('MS_GRAPH_BASE');
    let url = `${msItem(parent)}/children?${qs({ $top: '200' })}`;
    for (let page = 0; page < 10 && url; page++) {
      const r = await call(token, 'GET', url);
      for (const raw of r.json?.value ?? []) { const n = msNode(raw); if (n) out.push(n); }
      const next = typeof r.json?.['@odata.nextLink'] === 'string' ? r.json['@odata.nextLink'] as string : '';
      url = next && next.startsWith(`${graph}/`) ? next : '';
    }
    return out;
  },
  async mkdir(token, parent, name) {
    const r = await call(token, 'POST', `${msItem(parent)}/children`, { json: { name, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' }, pass: [409] });
    // 同じ名前がもうある（ほかの人が同時に作った）ときは、それを使う
    const n = r.status === 409 ? await this.child(token, parent, name) : msNode(r.json);
    if (!n || !n.isDir) throw new RemoteError('remote', 'bad answer');
    return n.id;
  },
  async upload(token, parent, name, bytes, mime, existing) {
    const url = existing ? `${msItem(existing.id)}/content` : `${msItem(parent)}:/${encodeURIComponent(name)}:/content`;
    const r = await call(token, 'PUT', url, { bytes, mime });
    const n = msNode(r.json); if (!n) throw new RemoteError('remote', 'bad answer');
    return n;
  },
  download: (token, n) => DRIVERS.microsoft.download(token, { id: n.id, name: n.name, size: n.size, rev: '' }),
  async trash(token, n) { await call(token, 'DELETE', msItem(n.id), { pass: [404] }); },
  async search(token, words, tops) {
    const out: Node[] = []; const text = encodeURIComponent(words.join(' ').replace(/'/g, "''"));
    for (const id of tops) {
      if (out.length >= 25) break;
      const r = await call(token, 'GET', `${msItem(id)}/search(q='${text}')?${qs({ $top: '25' })}`);
      for (const raw of r.json?.value ?? []) { const n = msNode(raw); if (n && !n.isDir) out.push(n); }
    }
    return out;
  },
};
const BACKENDS = { google, microsoft } as const;

/* ---------- エラーを、画面に出せる言葉にする ---------- */
const UNAVAILABLE = () => new HttpError(503, 'STORE_UNAVAILABLE', '保存先につながりませんでした。少し待ってから、もう一度ためしてください。続くときは、本部の人に「保存先のつなぎ直し」をたのんでください。');
function storeError(e: unknown): Error {
  if (e instanceof HttpError) return e.code === 'RECONNECT' || e.code === 'NOT_CONFIGURED' ? UNAVAILABLE() : e;
  if (!(e instanceof RemoteError)) return e as Error;
  if (e.kind === 'auth') return UNAVAILABLE();
  if (e.kind === 'notfound') return new HttpError(503, 'STORE_UNAVAILABLE', '保存先のフォルダが見つかりませんでした。消されたか、動かされたかもしれません。本部の人に、保存先の設定を確かめてもらってください。');
  if (e.kind === 'denied') return new HttpError(409, 'STORE_DENIED', '保存先に書きこめませんでした。ほいくAI が作ったファイルではないか、つないだ人に書きこむ権限がありません。');
  if (e.kind === 'toolarge') return new HttpError(413, 'TOO_LARGE', 'ファイルが大きすぎます。');
  return new HttpError(502, 'REMOTE_BUSY', '保存先から返事がありませんでした。少し待ってから、もう一度ためしてください。');
}

/* ---------- フォルダの ID の覚え書き（メモリの中だけ。ID だけで、中身は覚えない） ---------- */
const dirCache = new Map<string, Promise<string | null>>();
const clearDirs = (prefix: string) => { for (const k of [...dirCache.keys()]) if (k.startsWith(prefix)) dirCache.delete(k); };
const split = (p: string): [string, string] => { const i = p.lastIndexOf('/'); return i < 0 ? ['', p] : [p.slice(0, i), p.slice(i + 1)]; };

export interface DriveStore extends Store {
  /** 1 つのファイル（かフォルダ）のようす。なければ null */
  stat(path: string): Promise<StoreItem | null>;
}
function driveStore(db: Db, orgId: string, conn: Conn, root: string, be: Backend): DriveStore {
  const kind = KIND_OF[conn.provider]; const pre = `${conn.id}|${root}|`;
  const fix = (path: string, allowEmpty = false) => { const p = cleanPath(path, allowEmpty); return p ? p.split('/').map((s) => be.fixName(s)).join('/') : ''; };
  /** 保存先に聞く仕事。覚えていたフォルダが なくなっていたら、覚え書きを消して 1 度だけやり直す */
  const op = <T>(work: (token: string) => Promise<T>): Promise<T> => withToken(db, conn, async (token) => {
    try { return await work(token); }
    catch (e) { if (!(e instanceof RemoteError) || e.kind !== 'notfound') throw e; clearDirs(pre); return work(token); }
  }).catch((e) => { throw storeError(e); });
  /** フォルダの道から ID を出す（create＝なければ作る） */
  const dirId = async (token: string, dir: string, create: boolean): Promise<string | null> => {
    if (!dir) return root;
    const key = pre + dir; const hit = dirCache.get(key);
    if (hit) { const v = await hit.catch(() => null); if (v) return v; }
    const p = (async () => {
      const [up, name] = split(dir);
      const parent = await dirId(token, up, create); if (!parent) return null;
      const n = await be.child(token, parent, name);
      if (n) { if (!n.isDir) throw bad('同じ名前のファイルがあるので、フォルダを作れません。', 'BAD_PATH'); return n.id; }
      if (!create) return null;
      const id = await be.mkdir(token, parent, name); memoClear(`${orgId}:tree:`);
      return id;
    })();
    dirCache.set(key, p);
    if (dirCache.size > 3000) dirCache.delete(dirCache.keys().next().value!);
    try { const v = await p; if (!v && dirCache.get(key) === p) dirCache.delete(key); return v; }
    catch (e) { if (dirCache.get(key) === p) dirCache.delete(key); throw e; }
  };
  const find = async (token: string, path: string): Promise<Node | null> => {
    const [dir, name] = split(path); const parent = await dirId(token, dir, false);
    return parent ? be.child(token, parent, name) : null;
  };
  const item = (n: Node, path: string): StoreItem => ({ name: n.name, path, ref: n.id, size: n.size, updatedAt: n.updatedAt, isDir: n.isDir });
  /** 指定のフォルダと、その下のフォルダ（ID → 道）。5 分だけ覚える */
  const tree = (token: string, dir: string) => memo(`${orgId}:tree:${pre}${dir}`, 5 * 60_000, async () => {
    const out = new Map<string, string>(); const top = await dirId(token, dir, false); if (!top) return out;
    const queue = [{ id: top, path: dir, depth: 0 }]; out.set(top, dir);
    while (queue.length && out.size < TREE_FOLDERS) {
      const f = queue.shift()!; if (f.depth >= TREE_DEPTH) continue;
      for (const n of await be.children(token, f.id)) {
        if (!n.isDir || out.has(n.id) || out.size >= TREE_FOLDERS) continue;
        const path = f.path ? `${f.path}/${n.name}` : n.name; out.set(n.id, path); queue.push({ id: n.id, path, depth: f.depth + 1 });
      }
    }
    return out;
  });
  return {
    kind,
    put(path, bytes, mime = 'application/octet-stream') {
      const p = fix(path); const [dir, name] = split(p);
      if (bytes.byteLength > MAX_PUT) throw new HttpError(413, 'TOO_LARGE', `ファイルが大きすぎます（${MAX_PUT / 1024 / 1024}MB まで）。`);
      return op(async (token): Promise<StorePut> => {
        const parent = (await dirId(token, dir, true))!;
        const cur = await be.child(token, parent, name);
        if (cur?.isDir) throw bad('同じ名前のフォルダがあるので、保存できません。', 'BAD_PATH');
        const n = await be.upload(token, parent, name, bytes, mime, cur);
        return { ref: n.id, name, updatedAt: n.updatedAt };
      });
    },
    get(path) {
      const p = fix(path);
      return op(async (token) => { const n = await find(token, p); return n && !n.isDir ? be.download(token, n) : null; });
    },
    list(dir) {
      const d = fix(dir, true);
      return op(async (token) => {
        const id = await dirId(token, d, false); if (!id) return [];
        return (await be.children(token, id)).map((n) => item(n, d ? `${d}/${n.name}` : n.name));
      });
    },
    remove(path) {
      const p = fix(path);
      return op(async (token) => { const n = await find(token, p); if (!n) return; await be.trash(token, n); if (n.isDir) { clearDirs(pre); memoClear(`${orgId}:tree:`); } });
    },
    exists(path) { const p = fix(path); return op(async (token) => !!(await find(token, p))); },
    stat(path) { const p = fix(path); return op(async (token) => { const n = await find(token, p); return n ? item(n, p) : null; }); },
    search(query, dirs) {
      const words = [...new Set(String(query ?? '').normalize('NFKC').split(/[\s　、。,，．・「」（）()?？!！]+/).map((w) => w.trim()).filter((w) => w.length >= 2 && w.length <= 60))].slice(0, 6);
      const ds = [...new Set((dirs.length ? dirs : ['']).map((d) => fix(d, true)))].slice(0, 10);
      if (!words.length) return Promise.resolve([]);
      return op(async (token): Promise<StoreHit[]> => {
        const paths = new Map<string, string>(); const tops: string[] = [];
        for (const d of ds) { const t = await tree(token, d); let first = true; for (const [id, path] of t) { if (first) { tops.push(id); first = false; } if (!paths.has(id)) paths.set(id, path); } }
        if (!tops.length) return [];
        const all = [...paths.keys()];
        let nodes = await be.search(token, words, tops, all, false);
        if (!nodes.length && words.length > 1 && be.anyMode) nodes = await be.search(token, words, tops, all, true);
        const out: StoreHit[] = []; const seen = new Set<string>();
        for (const n of nodes) {
          // どのフォルダにあるか分からないもの（深すぎる所・範囲の外）は、出さない
          const dir = n.parent === undefined ? undefined : paths.get(n.parent);
          if (dir === undefined || n.isDir || seen.has(n.id)) continue;
          seen.add(n.id); out.push({ name: n.name, path: dir ? `${dir}/${n.name}` : n.name, ref: n.id });
          if (out.length >= 20) break;
        }
        return out;
      });
    },
  };
}

/* ---------- 土台への差し込み ---------- */
async function factory(db: Db, orgId: string, conf: StorageConf): Promise<Store> {
  const conn = await db.one<Conn>('select * from connections where org_id = $1 and id = $2', [orgId, uuidOrNull(conf.connectionId)]);
  const folderId = String(conf.folderId ?? '');
  if (!conn || conn.purpose !== 'storage' || KIND_OF[conn.provider] !== conf.kind || conn.needs_reconnect || !cfgOf(conn.provider)) throw UNAVAILABLE();
  if (!folderId || folderId === 'root' || folderId.startsWith('@') || !DRIVERS[conn.provider].validId(folderId)) throw UNAVAILABLE();
  return driveStore(db, orgId, conn, folderId, BACKENDS[conn.provider]);
}
registerStore('gdrive', factory);
registerStore('onedrive', factory);

/* ---------- A08：同時に保存したとき、上書きせずに別のコピーを置く ---------- */
export interface SafePut extends StorePut {
  /** じっさいに置いた場所（競合したときは、別の名前） */
  path: string;
  /** true＝ほかの人が先に保存していた（か、書きかえられないファイルだった）ので、別の名前で置いた */
  conflict: boolean;
}
const stampOf = (now: Date) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}${p.minute}`;
};
/** 「日誌.xlsx」→「日誌（別保存 2026-12-05 1432）.xlsx」 */
export function copyPath(path: string, now = new Date(), n = 0): string {
  const [dir, name] = split(path); const m = /^(.*?)(\.[A-Za-z0-9]{1,8})?$/.exec(name)!;
  const alt = `${(m[1] || name).slice(0, 150)}（別保存 ${stampOf(now)}${n ? `-${n + 1}` : ''}）${m[2] ?? ''}`;
  return dir ? `${dir}/${alt}` : alt;
}
/**
 * 競合を確かめてから置く。baseUpdatedAt＝自分が読んだときの updatedAt（新しく作るつもりなら null）。
 * いま保存先にあるものが それとちがえば、上書きせずに「（別保存 日時）」の名前で置き、conflict: true を返す。
 * 注意：「確かめる」と「置く」の間に、わずかな すきまがある（保存先の側で 1 回の操作にはしていない）。
 */
export async function putSafe(store: Store, path: string, bytes: Uint8Array, baseUpdatedAt?: string | null, mime?: string, now = new Date()): Promise<SafePut> {
  const p = cleanPath(path); const [dir, name] = split(p);
  const stat = (store as Partial<DriveStore>).stat;
  const cur = stat ? await stat.call(store, p) : (await store.list(dir)).find((x) => x.name === name) ?? null;
  if (cur?.isDir) throw bad('同じ名前のフォルダがあるので、保存できません。', 'BAD_PATH');
  const same = !!cur && !!baseUpdatedAt && Date.parse(cur.updatedAt) === Date.parse(baseUpdatedAt);
  if (!cur || same) {
    try { return { ...(await store.put(p, bytes, mime)), path: p, conflict: false }; }
    catch (e) { if (!(e instanceof HttpError) || e.code !== 'STORE_DENIED' || !cur) throw e; }   // 書きかえられないファイル（人が置いた原本）→ 別のコピーへ
  }
  for (let n = 0; n < 6; n++) {
    const alt = copyPath(p, now, n);
    if (await store.exists(alt)) continue;
    return { ...(await store.put(alt, bytes, mime)), path: alt, conflict: true };
  }
  throw new HttpError(409, 'CONFLICT', '同じ時間に 何度も保存されたので、保存できませんでした。少し待ってから、もう一度ためしてください。');
}

/* ---------- 「AI が見てよいフォルダ」 ---------- */
export interface AiFolder { path: string; scope: string }
const DEFAULT_AI_FOLDERS: AiFolder[] = [{ path: '資料', scope: 'org' }];
/** 法人の設定から「AI が見てよいフォルダ」を読む（決めていなければ「資料」を法人全体に） */
export function aiFoldersOfOrg(settings: Record<string, any> | null | undefined): AiFolder[] {
  const a = settings?.storage?.aiFolders;
  if (!Array.isArray(a)) return DEFAULT_AI_FOLDERS;
  // 「資料」の外（相談履歴・下書き・添付・画像・業務 など）は、設定に入っていても読まない（二重の守り）
  return a.filter((x) => x && typeof x.path === 'string' && typeof x.scope === 'string' && inMaterials(x.path)).map((x) => ({ path: x.path, scope: x.scope }));
}
/** AI に見せてよいのは、保存先の「資料」フォルダの中だけ。ほかの人の相談や、給与の入った業務データを読ませないため。 */
export const AI_ROOT = '資料';
export function inMaterials(path: string): boolean { const p = String(path ?? '').normalize('NFC').replace(/^\/+|\/+$/g, ''); return p === AI_ROOT || p.startsWith(AI_ROOT + '/'); }
/**
 * この人の相談・検索で、AI が見てよいフォルダの道（store.search の dirs に そのまま渡せる）。
 * 範囲：org＝法人のみんな／leaders＝園長・主任と本部／hq＝本部だけ／園の ID＝その園の人と本部。
 */
export function aiFoldersFor(me: Pick<Me, 'role' | 'nurseryId' | 'orgSettings'>): string[] {
  const ok = (scope: string) => me.role === 'hq' || scope === 'org' || (scope === 'leaders' && (me.role === 'director' || me.role === 'chief')) || (isUuid(scope) && scope === me.nurseryId);
  return [...new Set(aiFoldersOfOrg(me.orgSettings).filter((f) => ok(f.scope)).map((f) => f.path))];
}

/* ---------- API（設定は本部だけ） ---------- */
/** 「保存先へ移す」で いっしょに流す、ほかの担当の移し替え（ひな形・書類の下書き・古い相談・資料）。app.ts が渡す。 */
export type Migrator = (db: Db, orgId: string, budgetMs?: number) => Promise<{ moved: number; left: number }>;
export function storageRoutes(app: Hono<Env>, deps: Deps, migrators: Migrator[] = []): void {
  const { db } = deps;
  const settingsOf = async (orgId: string): Promise<Record<string, any>> => (await db.one<{ settings: any }>('select settings from orgs where id = $1', [orgId]))?.settings ?? {};
  const saveStorage = (orgId: string, storage: Record<string, unknown>) => db.q(`update orgs set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{storage}', $2::jsonb) where id = $1`, [orgId, JSON.stringify(storage)]);
  const storageConns = (orgId: string) => db.q<Conn & { by_name: string }>(`select c.*, coalesce(u.name, '') as by_name from connections c left join users u on u.id = c.created_by and u.org_id = c.org_id
    where c.org_id = $1 and c.purpose = 'storage' and c.owner_nursery_id is null order by c.created_at`, [orgId]);
  const blobCount = async (orgId: string) => (await db.one<{ n: number }>('select count(*)::int as n from blobs where org_id = $1', [orgId]))?.n ?? 0;

  const overview = async (me: Me) => {
    const settings = await settingsOf(me.orgId); const st = settings.storage ?? {}; const info = await storageInfo(db, me.orgId);
    const conns = await storageConns(me.orgId); const cur = conns.find((x) => x.id === st.connectionId);
    return {
      storage: { kind: info.kind, trial: info.trial, folderName: info.folderName, connectionId: info.trial ? null : st.connectionId ?? null,
        providerName: cur ? PROVIDER_NAME[cur.provider] : '', label: cur?.label ?? '', needsReconnect: !info.trial && (!cur || !!cur.needs_reconnect), available: !cur || !!cfgOf(cur.provider) },
      folders: STD_FOLDERS, rootName: ROOT_NAME, aiFolders: aiFoldersOfOrg(settings), zipImport: st.zipImport === true, trialCount: await legacyLeft(db, me.orgId),
      providers: (['google', 'microsoft'] as const).map((id) => ({ id, name: PROVIDER_NAME[id], available: !!cfgOf(id) })),
      candidates: conns.map((x) => ({ id: x.id, provider: x.provider, providerName: PROVIDER_NAME[x.provider], label: x.label || PROVIDER_NAME[x.provider], mine: x.created_by === me.id, by: x.by_name, needsReconnect: !!x.needs_reconnect, available: !!cfgOf(x.provider) })),
      nurseries: await db.q('select id, name from nurseries where org_id = $1 order by sort, name', [me.orgId]),
    };
  };

  app.get('/api/storage', async (c) => { const me = c.get('me'); requireRole(me, 'hq'); return c.json(await overview(me)); });

  /** 保存先を決める：つないだ連携の中で、ルートのフォルダを えらぶ（か「ほいくAI」を新しく作る）。中に決まったフォルダを用意する。 */
  app.post('/api/storage/choose', async (c) => {
    const me = c.get('me'); requireRole(me, 'hq');
    const b = await c.req.json().catch(() => ({}));
    const conn = (await storageConns(me.orgId)).find((x) => x.id === uuidOrNull(b?.connectionId)); if (!conn) throw notFound();
    if (conn.created_by !== me.id) throw new HttpError(403, 'NOT_OWNER', 'フォルダを えらべるのは、この保存先を つないだ人だけです。');
    if (!cfgOf(conn.provider) || conn.needs_reconnect) throw UNAVAILABLE();
    const driver = DRIVERS[conn.provider]; const be = BACKENDS[conn.provider];
    const valid = (id: unknown): id is string => typeof id === 'string' && driver.validId(id) && !id.startsWith('@');
    let folderId = '', folderName = '';
    try {
      await withToken(db, conn, async (token) => {
        if (b?.create) {
          // 「ほいくAI」を新しく作る（parentId がなければ、いちばん上に）。もうあれば、それを使う
          const parent = b.parentId ? (valid(b.parentId) ? b.parentId : null) : 'root'; if (!parent) throw notFound();
          const cur = await be.child(token, parent, ROOT_NAME);
          if (cur && !cur.isDir) throw bad(`「${ROOT_NAME}」という名前のファイルがあるので、フォルダを作れません。`);
          folderId = cur ? cur.id : await be.mkdir(token, parent, ROOT_NAME); folderName = ROOT_NAME;
        } else {
          if (!valid(b?.folderId) || b.folderId === 'root') throw notFound();
          const info = await driver.folderInfo(token, b.folderId); folderId = info.id; folderName = info.name;   // 名前は保存先に聞く
        }
        // 中のフォルダを用意する（これが「書きこめるか」の確かめにもなる）
        for (const name of STD_FOLDERS) { const n = await be.child(token, folderId, name); if (!n) await be.mkdir(token, folderId, name); else if (!n.isDir) throw bad(`フォルダの中に「${name}」という名前のファイルがあるので、用意できません。べつのフォルダを えらんでください。`); }
      });
    } catch (e) {
      if (e instanceof RemoteError && (e.kind === 'denied' || e.kind === 'notfound')) throw new HttpError(409, 'STORE_DENIED', `このフォルダには書きこめませんでした。「${ROOT_NAME}」フォルダを新しく作る ほうを ためしてください（作ったあとで、ドライブの中の好きな場所へ動かせます）。`);
      throw storeError(e);
    }
    const prev = (await settingsOf(me.orgId)).storage ?? {};
    await saveStorage(me.orgId, { ...prev, kind: KIND_OF[conn.provider], connectionId: conn.id, folderId, folderName, aiFolders: Array.isArray(prev.aiFolders) ? prev.aiFolders : DEFAULT_AI_FOLDERS });
    memoClear(`${me.orgId}:`); clearDirs(`${conn.id}|`);
    await audit(db, me, 'storage_set', conn.id, { provider: conn.provider, folder: folderName, created: !!b?.create });
    return c.json(await overview(me));
  });

  /** 「AI が見てよいフォルダ」を決める（試用モードでも決められる） */
  app.put('/api/storage/ai-folders', async (c) => {
    const me = c.get('me'); requireRole(me, 'hq');
    const b = await c.req.json().catch(() => ({}));
    if (!Array.isArray(b?.aiFolders) || b.aiFolders.length > 40) throw bad('フォルダの決め方が正しくありません。');
    const nurseries = new Set((await db.q<{ id: string }>('select id from nurseries where org_id = $1', [me.orgId])).map((n) => n.id));
    const out: AiFolder[] = [];
    for (const f of b.aiFolders) {
      const path = cleanPath(String(f?.path ?? '')); const scope = String(f?.scope ?? '');
      if (!(['org', 'leaders', 'hq'].includes(scope) || nurseries.has(scope))) throw bad('見てよい人の範囲を えらんでください。');
      if (!inMaterials(path)) throw bad('AI が見てよいフォルダにできるのは、「資料」フォルダの中だけです。相談履歴・下書き・添付・画像・業務 などは えらべません。', 'BAD_PATH');
      if (!out.some((x) => x.path === path && x.scope === scope)) out.push({ path, scope });
    }
    const prev = (await settingsOf(me.orgId)).storage ?? {};
    await saveStorage(me.orgId, { ...prev, aiFolders: out });
    memoClear(`${me.orgId}:`);
    await audit(db, me, 'storage_ai_folders', '', { n: out.length });
    return c.json({ aiFolders: out });
  });

  /** 保存先の中のフォルダを たどる（「AI が見てよいフォルダ」を えらぶため。フォルダの名前だけ返す） */
  app.get('/api/storage/browse', async (c) => {
    const me = c.get('me'); requireRole(me, 'hq');
    const dir = cleanPath(c.req.query('dir') ?? '', true);
    if (dir && !inMaterials(dir)) throw notFound();   // 「資料」の外は たどれない
    const store = await storeFor(db, me.orgId);
    const rows = (await store.list(dir)).filter((x) => x.isDir && inMaterials(x.path)).slice(0, 300);
    return c.json({ dir, folders: rows.map((x) => ({ name: x.name, path: x.path })) });
  });

  /** 入切できるオプション（いまは ZIP の一括取り込みだけ） */
  app.put('/api/storage/options', async (c) => {
    const me = c.get('me'); requireRole(me, 'hq');
    const b = await c.req.json().catch(() => ({}));
    if (typeof b?.zipImport !== 'boolean') throw bad('入・切を えらんでください。');
    const prev = (await settingsOf(me.orgId)).storage ?? {};
    await saveStorage(me.orgId, { ...prev, zipImport: b.zipImport });
    await audit(db, me, 'storage_options', '', { zipImport: b.zipImport });
    return c.json({ zipImport: b.zipImport });
  });

  /** 試用モードで DB に置いたものを、保存先へ移す。置けたものから DB を消す。途中で止まっても、もう一度押せば続きから。 */
  app.post('/api/storage/migrate', async (c) => {
    const me = c.get('me'); requireRole(me, 'hq');
    if ((await storageInfo(db, me.orgId)).trial) throw bad('先に、保存先を つないでください。', 'NO_STORAGE');
    const store = await storeFor(db, me.orgId);
    const started = Date.now(); let moved = 0; let left = await blobCount(me.orgId); let error = '';
    try {
      while (left > 0 && Date.now() - started < 40_000) {
        const before = left; const r = await migrateBuiltin(db, me.orgId, store, 10);
        left = r.left; moved += before - left;
        if (!r.moved) break;
      }
    } catch (e) {
      const now = await blobCount(me.orgId); moved += Math.max(0, left - now); left = now;
      error = e instanceof HttpError ? e.message : '保存先へ移す途中で、止まりました。';
      if (!(e instanceof HttpError)) console.error('[storage] 移行に失敗', (e as Error)?.name ?? '');
    }
    // 試用中の置き場のほかに、DB に本体が残っている古い行（ひな形・書類の下書き・相談・資料）も移す
    if (!error && left === 0) {
      try {
        for (const m of migrators) { const rest = 45_000 - (Date.now() - started); if (rest < 2_000) break; moved += (await m(db, me.orgId, rest)).moved; }
      } catch (e) {
        error = e instanceof HttpError ? e.message : '保存先へ移す途中で、止まりました。';
        if (!(e instanceof HttpError)) console.error('[storage] 移行に失敗', (e as Error)?.name ?? '');
      }
    }
    left = await legacyLeft(db, me.orgId);
    memoClear(`${me.orgId}:`);
    await audit(db, me, 'storage_migrate', '', { moved, left });
    return c.json({ moved, left, ...(error ? { error } : {}) });
  });

  /** A09：ZIP をまとめて取り込む（オプション）。中のファイルを、保存先の「資料/<ZIP の名前>/…」に そのまま置く。 */
  app.post('/api/storage/zip', async (c) => {
    const me = c.get('me'); requireRole(me, 'hq');
    if ((await settingsOf(me.orgId)).storage?.zipImport !== true) throw new HttpError(409, 'ZIP_OFF', 'ZIP の一括取り込みは、いま「切」になっています。保存先の設定で「入」にしてください。');
    const { file } = await readUpload(c, MAX_UPLOAD_BYTES /* Cloud Run の 1 回のリクエストの上限（32MB）に収める */); if (!file || !/\.zip$/i.test(file.name)) throw bad('ZIP ファイルを選んでください。');
    let total = 0, count = 0; let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(file.bytes, { filter: (f) => { if (f.name.endsWith('/') || /(^|\/)(\.|__MACOSX)/.test(f.name)) return false; count++; total += f.originalSize; if (count > 300 || total > 200 * 1024 * 1024) throw new Error('too big'); return f.originalSize <= 20 * 1024 * 1024; } });
    } catch { throw bad('この ZIP は取り込めませんでした（ファイルが多すぎる・大きすぎる・こわれている）。フォルダを小さく分けて、もう一度ためしてください。'); }
    const store = await storeFor(db, me.orgId);
    const top = cleanName(file.name.replace(/\.zip$/i, '')).slice(0, 80) || 'ZIP';
    const saved: string[] = []; const skipped: { name: string; reason: string }[] = []; const started = Date.now();
    for (const [raw, bytes] of Object.entries(entries)) {
      let path: string;
      try { path = cleanPath(`資料/${top}/${raw.split('/').map((s) => cleanName(s)).filter(Boolean).join('/')}`); } catch { skipped.push({ name: raw.slice(-80), reason: '名前が正しくないので、とばしました。' }); continue; }
      if (Date.now() - started > 45_000) { skipped.push({ name: path, reason: '時間がかかるので、ここで止めました。もう一度 同じ ZIP を選ぶと、続きを置きます。' }); continue; }
      // 原本は上書きしない：同じ名前がもうあれば、とばす
      if (await store.exists(path)) { skipped.push({ name: path, reason: 'もう同じ名前のファイルがあるので、とばしました。' }); continue; }
      await store.put(path, bytes); saved.push(path);
    }
    if (count > Object.keys(entries).length) skipped.push({ name: '', reason: `大きすぎるファイル ${count - Object.keys(entries).length} 件は、とばしました（1 つ 20MB まで）。` });
    memoClear(`${me.orgId}:`);
    await audit(db, me, 'storage_zip', '', { n: saved.length });
    return c.json({ folder: `資料/${top}`, saved, skipped });
  });
}
