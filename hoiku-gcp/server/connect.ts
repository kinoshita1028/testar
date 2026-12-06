// Google ドライブ・OneDrive との連携（指定した保存先から資料を取り込む）。
// ・つなぐ：OAuth 2.0（認可コード＋PKCE）。更新用トークンは AES-256-GCM で暗号化して DB に置く（平文では置かない・出さない）。
// ・外へ出る通信は、下の決まった宛先だけ（利用者が入れた URL には行かない）。時間切れと大きさの上限を付ける。
// ・取り込み：新しいファイルは資料に足し、変わったファイルは同じ資料の中身を入れかえ、なくなったファイルは印だけ付ける（勝手に消さない）。
import type { Hono } from 'hono';
import { meteredAi } from './usage.ts';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { hasRealDb, type Db } from './db.ts';
import { localTimersEnabled } from './gcp.ts';
import { isLeader, type Me } from './auth.ts';
import { HttpError, bad, forbidden, notFound, audit, readUpload, uuidOrNull, can, type Deps, type Env, type C } from './http.ts';
import { storageInfo } from './storage.ts';
import { addMaterial, replaceMaterial, visibleWhere, KINDS, SUPPORTED_EXT, extOf, guessKind } from './materials.ts';

type ProviderId = 'google' | 'microsoft';
const PROVIDERS: ProviderId[] = ['google', 'microsoft'];
const PROVIDER_NAME: Record<ProviderId, string> = { google: 'Google ドライブ', microsoft: 'OneDrive' };
const isProvider = (v: unknown): v is ProviderId => v === 'google' || v === 'microsoft';

/* ---------- 上限 ---------- */
const MAX_FILE = 20 * 1024 * 1024;        // 1 ファイル（手で登録するときと同じ）
const MAX_TOTAL = 200 * 1024 * 1024;      // 1 回の取り込みで受け取る合計
const MAX_FILES = 300;                    // 1 回の取り込みで見るファイルの数
const MAX_DEPTH = 3;                      // えらんだフォルダの下、何段まで見るか
const MAX_FOLDERS = 200;                  // 1 回の取り込みで開くフォルダの数
const MAX_JSON = 4 * 1024 * 1024;
const MAX_CONNECTIONS = 30;               // 1 法人あたり
const STATE_MINUTES = 10;
const SYNC_BUDGET_MS = 60_000;            // 画面から押したとき。長くなったら いったん止めて、続きは次に回す（Cloud Run のリクエストの制限時間より短く）
const AUTO_BUDGET_MS = 10 * 60_000;       // 自動の見回りのとき
const AUTO_EVERY_MS = 60 * 60_000;        // 見回りの間隔
const MISSING_NOTE = '保存先から なくなりました';

/* ---------- 設定（環境変数だけ） ---------- */
const DEFAULT_BASE = {
  GOOGLE_OAUTH_BASE: 'https://accounts.google.com',
  GOOGLE_TOKEN_BASE: 'https://oauth2.googleapis.com',
  GOOGLE_API_BASE: 'https://www.googleapis.com',
  MS_LOGIN_BASE: 'https://login.microsoftonline.com',
  MS_GRAPH_BASE: 'https://graph.microsoft.com',
} as const;
type BaseName = keyof typeof DEFAULT_BASE;
/** 宛先の土台。確かめ（テスト）のときだけ環境変数で差しかえられる。https か、自分の機械（127.0.0.1 / localhost）だけ受け付ける。 */
export function base(name: BaseName): string {
  const v = (process.env[name] ?? '').trim().replace(/\/+$/, '');
  if (v) {
    try { const u = new URL(v); if (u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname))) return u.origin; } catch { /* 下の既定に落とす */ }
  }
  return DEFAULT_BASE[name];
}
let processKey: Buffer | null = null;
/** トークンを暗号化する鍵。本番（本物の DB）では CONNECT_KEY が必須。手元・お試しでは、起動のたびに作る鍵で代える。 */
function cryptoKey(): Buffer | null {
  const raw = (process.env.CONNECT_KEY ?? '').trim();
  if (raw) { const k = Buffer.from(raw, 'base64'); return k.length === 32 ? k : null; }
  if (hasRealDb()) return null;
  return (processKey ??= randomBytes(32));
}
interface Cfg { id: ProviderId; clientId: string; clientSecret: string; key: Buffer }
export function cfgOf(id: ProviderId): Cfg | null {
  const env = process.env; const key = cryptoKey();
  const clientId = (id === 'google' ? env.GOOGLE_CLIENT_ID : env.MS_CLIENT_ID) ?? '', clientSecret = (id === 'google' ? env.GOOGLE_CLIENT_SECRET : env.MS_CLIENT_SECRET) ?? '';
  return clientId && clientSecret && key ? { id, clientId, clientSecret, key } : null;
}
const NOT_CONFIGURED = () => new HttpError(409, 'NOT_CONFIGURED', 'この連携は、まだ使えるようになっていません。提供元（アプリを用意している会社）に設定をたのんでください。');
const NEED_RECONNECT = () => new HttpError(409, 'RECONNECT', '保存先とのつながりが切れています。「もう一度つなぐ」を押してください。');

/* ---------- 暗号化（AES-256-GCM。どの行のものかを AAD に入れて、ほかの行へ移しても開けないようにする） ---------- */
function seal(key: Buffer, plain: string, aad: string): string {
  const iv = randomBytes(12); const ci = createCipheriv('aes-256-gcm', key, iv); ci.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([ci.update(plain, 'utf8'), ci.final()]);
  return ['v1', iv.toString('base64url'), ci.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
}
function unseal(key: Buffer, sealed: string, aad: string): string | null {
  try {
    const [v, iv, tag, ct] = sealed.split('.'); if (v !== 'v1' || !iv || !tag || !ct) return null;
    const de = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url')); de.setAAD(Buffer.from(aad)); de.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([de.update(Buffer.from(ct, 'base64url')), de.final()]).toString('utf8');
  } catch { return null; }
}
const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const rand = (n: number) => randomBytes(n).toString('base64url');

/* ---------- 外への通信 ---------- */
export type RemoteKind = 'auth' | 'notfound' | 'denied' | 'busy' | 'toolarge' | 'remote';
export class RemoteError extends Error {
  kind: RemoteKind;
  constructor(kind: RemoteKind, message: string = kind) { super(message); this.kind = kind; }
}
const fixedOrigins = () => new Set((Object.keys(DEFAULT_BASE) as BaseName[]).map((n) => base(n)));
function privateAddress(ip: string): boolean {
  const v4 = /^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/i.exec(ip);
  if (v4) { const a = Number(v4[1]), b = Number(v4[2]); return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224; }
  const s = ip.toLowerCase(); return s === '::' || s === '::1' || s.startsWith('fc') || s.startsWith('fd') || s.startsWith('fe8') || s.startsWith('fe9') || s.startsWith('fea') || s.startsWith('feb');
}
/** 転送先（OneDrive のダウンロードは別の名前のサーバーへ回される）が、外の https のサーバーであることを確かめる */
async function publicHttps(u: URL): Promise<boolean> {
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return !privateAddress(host);
  try { const all = await lookup(host, { all: true }); return all.length > 0 && all.every((a) => !privateAddress(a.address)); } catch { return false; }
}
/**
 * 決まった宛先にだけ出る fetch。はじめの宛先は上の「土台」のどれかでなければならない。
 * 転送は自分でたどり（3 回まで）、アクセストークンは はじめの宛先と同じ所にだけ付ける。
 */
export async function safeFetch(url: string, opts: { method?: string; token?: string; form?: Record<string, string>; timeoutMs?: number; /** 送る中身（保存先への書き込み用）。はじめの宛先にだけ送る */ body?: Uint8Array | string; headers?: Record<string, string> } = {}): Promise<Response> {
  const fixed = fixedOrigins(); const first = new URL(url);
  if (!fixed.has(first.origin)) throw new RemoteError('remote', 'unexpected destination');
  const signal = AbortSignal.timeout(opts.timeoutMs ?? 20_000);
  let cur = first;
  for (let hop = 0; hop < 4; hop++) {
    const headers: Record<string, string> = { accept: 'application/json, */*' };
    if (opts.token && cur.origin === first.origin) headers.authorization = `Bearer ${opts.token}`;
    const init: RequestInit = { method: hop === 0 ? opts.method ?? 'GET' : 'GET', headers, redirect: 'manual', signal };
    if (hop === 0 && opts.form) { headers['content-type'] = 'application/x-www-form-urlencoded'; init.body = new URLSearchParams(opts.form).toString(); }
    else if (hop === 0 && opts.body !== undefined) { Object.assign(headers, opts.headers ?? {}); init.body = typeof opts.body === 'string' ? opts.body : Buffer.from(opts.body); }
    let res: Response;
    try { res = await fetch(cur, init); } catch { throw new RemoteError('remote', 'no answer'); }
    if (res.status < 300 || res.status >= 400) return res;
    const loc = res.headers.get('location'); await res.body?.cancel().catch(() => {});
    if (!loc) throw new RemoteError('remote', 'bad redirect');
    const next = new URL(loc, cur);
    if (!fixed.has(next.origin) && !(await publicHttps(next))) throw new RemoteError('remote', 'redirect refused');
    cur = next;
  }
  throw new RemoteError('remote', 'too many redirects');
}
export async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  if (Number(res.headers.get('content-length') ?? 0) > max) { await res.body?.cancel().catch(() => {}); throw new RemoteError('toolarge'); }
  const reader = res.body?.getReader(); if (!reader) return new Uint8Array(0);
  const parts: Uint8Array[] = []; let n = 0;
  for (;;) {
    let step: { done: boolean; value?: Uint8Array };
    try { step = await reader.read(); } catch { throw new RemoteError('remote', 'cut off'); }
    if (step.done) break;
    n += step.value!.byteLength; if (n > max) { await reader.cancel().catch(() => {}); throw new RemoteError('toolarge'); }
    parts.push(step.value!);
  }
  const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.byteLength; }
  return out;
}
export const failKind = (status: number): RemoteKind => (status === 401 ? 'auth' : status === 404 || status === 410 ? 'notfound' : status === 403 ? 'denied' : status === 429 || status >= 500 ? 'busy' : 'remote');
async function getJson(url: string, token: string): Promise<any> {
  const res = await safeFetch(url, { token });
  if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new RemoteError(failKind(res.status), `status ${res.status}`); }
  try { return JSON.parse(Buffer.from(await readCapped(res, MAX_JSON)).toString('utf8')); } catch (e) { if (e instanceof RemoteError) throw e; throw new RemoteError('remote', 'bad answer'); }
}
async function getBytes(url: string, token: string, max: number): Promise<Uint8Array> {
  const res = await safeFetch(url, { token, timeoutMs: 60_000 });
  if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new RemoteError(failKind(res.status), `status ${res.status}`); }
  return readCapped(res, max);
}
export const qs = (o: Record<string, string>) => new URLSearchParams(o).toString();

/* ---------- OAuth ---------- */
const SCOPES: Record<ProviderId, string> = { google: 'https://www.googleapis.com/auth/drive.readonly', microsoft: 'Files.Read.All offline_access' };
// 「保存先」として つなぐときだけ、書き込みの許可も もらう（取り込みだけの連携は、これまでどおり見るだけ）。
// Google：drive.file＝このアプリが作ったファイルだけ書ける。OneDrive：Files.ReadWrite＝つないだ人のドライブに書ける。理由は docs/connect.md。
const STORAGE_SCOPES: Record<ProviderId, string> = { google: 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.readonly', microsoft: 'Files.ReadWrite Files.Read.All offline_access' };
export type Purpose = 'ingest' | 'storage';
const scopeOf = (id: ProviderId, purpose: unknown) => (purpose === 'storage' ? STORAGE_SCOPES : SCOPES)[id];
const tokenUrl = (id: ProviderId) => (id === 'google' ? `${base('GOOGLE_TOKEN_BASE')}/token` : `${base('MS_LOGIN_BASE')}/common/oauth2/v2.0/token`);
function authorizeUrl(cfg: Cfg, redirectUri: string, state: string, challenge: string, purpose: Purpose = 'ingest'): string {
  const common = { client_id: cfg.clientId, redirect_uri: redirectUri, response_type: 'code', scope: scopeOf(cfg.id, purpose), state, code_challenge: challenge, code_challenge_method: 'S256' };
  return cfg.id === 'google'
    ? `${base('GOOGLE_OAUTH_BASE')}/o/oauth2/v2/auth?${qs({ ...common, access_type: 'offline', prompt: 'consent' })}`
    : `${base('MS_LOGIN_BASE')}/common/oauth2/v2.0/authorize?${qs({ ...common, response_mode: 'query', prompt: 'select_account' })}`;
}
interface Tokens { access: string; refresh: string; expiresIn: number }
/** トークンの窓口に聞く。答えの中身（トークン）は、ログにもエラーにも出さない。 */
async function tokenRequest(cfg: Cfg, form: Record<string, string>): Promise<Tokens> {
  const res = await safeFetch(tokenUrl(cfg.id), { method: 'POST', form: { client_id: cfg.clientId, client_secret: cfg.clientSecret, ...form } });
  let j: any = {};
  try { j = JSON.parse(Buffer.from(await readCapped(res, 256 * 1024)).toString('utf8')); } catch { /* 下で失敗にする */ }
  // invalid_grant ＝ 鍵が止められた・期限が切れた（つなぎ直しが要る）。ほかは、こちらの設定か相手の不調
  if (!res.ok || typeof j.access_token !== 'string') throw new RemoteError(j.error === 'invalid_grant' ? 'auth' : 'busy', `token ${res.status} ${typeof j.error === 'string' ? j.error.slice(0, 40) : ''}`);
  return { access: j.access_token, refresh: typeof j.refresh_token === 'string' ? j.refresh_token : '', expiresIn: Number(j.expires_in) || 3000 };
}

/* ---------- 保存先ごとの読み方 ---------- */
interface RemoteFolder { id: string; name: string }
interface RemoteFile { id: string; name: string; size: number; rev: string; exportAs?: 'docx' | 'xlsx'; skip?: string }
interface Listing { folders: RemoteFolder[]; files: RemoteFile[]; /** 多すぎて、全部は数えられなかった */ more: boolean }
interface Driver {
  validId(id: string): boolean;
  label(token: string): Promise<string>;
  /** いちばん上に見せる入口 */
  top(): Promise<RemoteFolder[]>;
  folderInfo(token: string, id: string): Promise<RemoteFolder>;
  children(token: string, id: string, limit: number): Promise<Listing>;
  download(token: string, f: RemoteFile): Promise<Uint8Array>;
  revoke?(refresh: string): Promise<void>;
}
export const cleanName = (v: unknown) => String(v ?? '').normalize('NFC').replace(/[\\/\u0000-\u001f]/g, '_').trim().slice(0, 200);
/** 連携の表示名に使う「持ち主の名前」。メールアドレスの形をしていたら使わない（アドレスは保存しない決まり） */
const ownerName = (v: unknown) => { const n = cleanName(v).slice(0, 40); return n.includes('@') ? '' : n; };

export const G_FOLDER = 'application/vnd.google-apps.folder';
export const G_EXPORT: Record<string, { ext: 'docx' | 'xlsx'; mime: string }> = {
  'application/vnd.google-apps.document': { ext: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  'application/vnd.google-apps.spreadsheet': { ext: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
};
const google: Driver = {
  validId: (id) => /^[A-Za-z0-9_-]{1,128}$/.test(id) || id === '@shared' || id === '@drives',
  async label(token) {
    const j = await getJson(`${base('GOOGLE_API_BASE')}/drive/v3/about?${qs({ fields: 'user(displayName)' })}`, token);
    const n = ownerName(j?.user?.displayName); return n ? `${n} さんの Google ドライブ` : 'Google ドライブ';
  },
  async top() { return [{ id: 'root', name: 'マイドライブ' }, { id: '@shared', name: '共有アイテム' }, { id: '@drives', name: '共有ドライブ' }]; },
  async folderInfo(token, id) {
    if (id === 'root') return { id, name: 'マイドライブ' };
    if (id.startsWith('@')) throw new RemoteError('notfound');
    const j = await getJson(`${base('GOOGLE_API_BASE')}/drive/v3/files/${encodeURIComponent(id)}?${qs({ fields: 'id,name,mimeType', supportsAllDrives: 'true' })}`, token);
    if (j?.mimeType !== G_FOLDER) throw new RemoteError('notfound');
    return { id, name: cleanName(j.name) || 'フォルダ' };
  },
  async children(token, id, limit) {
    const out: Listing = { folders: [], files: [], more: false };
    if (id === '@drives') {
      const j = await getJson(`${base('GOOGLE_API_BASE')}/drive/v3/drives?${qs({ pageSize: '100', fields: 'drives(id,name)' })}`, token);
      for (const d of j?.drives ?? []) if (typeof d?.id === 'string' && this.validId(d.id)) out.folders.push({ id: d.id, name: cleanName(d.name) || '共有ドライブ' });
      return out;
    }
    const q = id === '@shared' ? 'sharedWithMe and trashed = false' : `'${id}' in parents and trashed = false`;
    let pageToken = '';
    for (let page = 0; page < 10; page++) {
      const p: Record<string, string> = { q, pageSize: '200', orderBy: 'folder,name', fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime,md5Checksum)', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' };
      if (pageToken) p.pageToken = pageToken;
      const j = await getJson(`${base('GOOGLE_API_BASE')}/drive/v3/files?${qs(p)}`, token);
      for (const f of j?.files ?? []) {
        if (typeof f?.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(f.id)) continue;
        const name = cleanName(f.name) || '名前なし';
        if (f.mimeType === G_FOLDER) { out.folders.push({ id: f.id, name }); continue; }
        const ex = G_EXPORT[f.mimeType as string]; const rev = String(f.md5Checksum || f.modifiedTime || '');
        if (ex) out.files.push({ id: f.id, name: `${name}.${ex.ext}`, size: 0, rev: String(f.modifiedTime || ''), exportAs: ex.ext });
        else if (String(f.mimeType ?? '').startsWith('application/vnd.google-apps.')) out.files.push({ id: f.id, name, size: 0, rev, skip: f.mimeType === 'application/vnd.google-apps.shortcut' ? 'ショートカットは取り込めません（元のファイルを このフォルダに入れてください）。' : 'この種類（Google スライドなど）は まだ読み取れません。PDF にして同じフォルダに置くと読めます。' });
        else out.files.push({ id: f.id, name, size: Number(f.size) || 0, rev });
      }
      pageToken = typeof j?.nextPageToken === 'string' ? j.nextPageToken : '';
      if (!pageToken) break;
      if (out.files.length + out.folders.length >= limit || page === 9) { out.more = true; break; }
    }
    return out;
  },
  download(token, f) {
    const ex = Object.values(G_EXPORT).find((e) => e.ext === f.exportAs);
    const u = `${base('GOOGLE_API_BASE')}/drive/v3/files/${encodeURIComponent(f.id)}`;
    return getBytes(f.exportAs && ex ? `${u}/export?${qs({ mimeType: ex.mime })}` : `${u}?${qs({ alt: 'media', supportsAllDrives: 'true' })}`, token, MAX_FILE);
  },
  async revoke(refresh) {
    const res = await safeFetch(`${base('GOOGLE_TOKEN_BASE')}/revoke`, { method: 'POST', form: { token: refresh }, timeoutMs: 8000 });
    await res.body?.cancel().catch(() => {});
  },
};

export const MS_PART = /^[A-Za-z0-9!_.-]{1,200}$/;
/** OneDrive の品物の道。id は「ドライブ:品物」（共有された物・SharePoint へのショートカットは、別のドライブにある）か、自分のドライブの「root」。 */
export function msItem(id: string): string {
  const g = base('MS_GRAPH_BASE');
  if (id === 'root') return `${g}/v1.0/me/drive/root`;
  const [drive, item] = id.split(':');
  return `${g}/v1.0/drives/${encodeURIComponent(drive!)}/items/${encodeURIComponent(item!)}`;
}
const microsoft: Driver = {
  validId: (id) => { if (id === 'root') return true; const p = id.split(':'); return p.length === 2 && MS_PART.test(p[0]!) && MS_PART.test(p[1]!); },
  async label(token) {
    const j = await getJson(`${base('MS_GRAPH_BASE')}/v1.0/me/drive?${qs({ $select: 'driveType,owner' })}`, token);
    const n = ownerName(j?.owner?.user?.displayName); return n ? `${n} さんの OneDrive` : 'OneDrive';
  },
  async top() { return [{ id: 'root', name: 'OneDrive（自分のファイル）' }]; },
  async folderInfo(token, id) {
    if (id === 'root') return { id, name: 'OneDrive（自分のファイル）' };
    const j = await getJson(`${msItem(id)}?${qs({ $select: 'id,name,folder' })}`, token);
    if (!j?.folder) throw new RemoteError('notfound');
    return { id, name: cleanName(j.name) || 'フォルダ' };
  },
  async children(token, id, limit) {
    const out: Listing = { folders: [], files: [], more: false }; const graph = base('MS_GRAPH_BASE');
    let url = `${msItem(id)}/children?${qs({ $select: 'id,name,size,file,folder,package,cTag,eTag,lastModifiedDateTime,parentReference,remoteItem', $top: '200' })}`;
    for (let page = 0; page < 10 && url; page++) {
      const j = await getJson(url, token);
      for (const raw of j?.value ?? []) {
        const it = raw?.remoteItem ?? raw; const drive = it?.parentReference?.driveId, item = it?.id;
        if (typeof drive !== 'string' || typeof item !== 'string' || !MS_PART.test(drive) || !MS_PART.test(item)) continue;
        const ref = `${drive}:${item}`; const name = cleanName(raw.name ?? it.name) || '名前なし';
        if (it.folder) { out.folders.push({ id: ref, name }); continue; }
        const rev = String(it.cTag || it.eTag || it.lastModifiedDateTime || raw.cTag || raw.lastModifiedDateTime || '');
        if (!it.file) out.files.push({ id: ref, name, size: 0, rev, skip: 'この種類（ノートブックなど）は読み取れません。' });
        else out.files.push({ id: ref, name, size: Number(it.size) || 0, rev });
      }
      // 続きの道は相手が返してくる。決まった宛先（Graph）のものだけ たどる
      const next = typeof j?.['@odata.nextLink'] === 'string' ? j['@odata.nextLink'] as string : '';
      url = next && next.startsWith(`${graph}/`) ? next : '';
      if (url && (out.files.length + out.folders.length >= limit || page === 9)) { out.more = true; url = ''; }
    }
    out.folders.sort((a, b) => a.name.localeCompare(b.name, 'ja'));
    return out;
  },
  download: (token, f) => getBytes(`${msItem(f.id)}/content`, token, MAX_FILE),
};
export const DRIVERS: Record<ProviderId, Driver> = { google, microsoft };

/* ---------- 連携（DB の行） ---------- */
export interface Conn {
  /** 'ingest'＝資料の取り込み（見るだけ）／'storage'＝法人の保存先（読み書き） */
  purpose?: Purpose;
  id: string; org_id: string; provider: ProviderId; created_by: string | null; owner_nursery_id: string | null; label: string; token_enc: string; needs_reconnect: boolean;
  folder_id: string; folder_name: string; kind: string; fiscal_year: number | null; nursery_id: string | null; audience: 'all' | 'leaders' | 'hq';
  last_sync_at: string | null; last_sync: any; sync_started_at: string | null;
}
const aadOf = (orgId: string, id: string) => `conn:${orgId}:${id}`;
const tokenCache = new Map<string, { token: string; until: number }>();
/** いま使えるアクセストークンを出す（更新用トークンで取り直す）。だめなら「もう一度つなぐ」の印を付ける。 */
async function accessToken(db: Db, conn: Conn): Promise<string> {
  const hit = tokenCache.get(conn.id); if (hit && hit.until > Date.now()) return hit.token;
  const cfg = cfgOf(conn.provider); if (!cfg) throw NOT_CONFIGURED();
  const broken = async () => { tokenCache.delete(conn.id); await db.q('update connections set needs_reconnect = true where org_id = $1 and id = $2', [conn.org_id, conn.id]); return NEED_RECONNECT(); };
  const refresh = unseal(cfg.key, conn.token_enc, aadOf(conn.org_id, conn.id));
  if (!refresh) throw await broken();
  let t: Tokens;
  try { t = await tokenRequest(cfg, { grant_type: 'refresh_token', refresh_token: refresh, ...(conn.provider === 'microsoft' ? { scope: scopeOf('microsoft', conn.purpose) } : {}) }); }
  catch (e) { if (e instanceof RemoteError && e.kind === 'auth') throw await broken(); throw remoteToHttp(e); }
  // OneDrive は更新用トークンを取りかえてくる。新しいほうを暗号化して置きなおす
  if (t.refresh && t.refresh !== refresh) await db.q('update connections set token_enc = $3 where org_id = $1 and id = $2', [conn.org_id, conn.id, seal(cfg.key, t.refresh, aadOf(conn.org_id, conn.id))]);
  tokenCache.set(conn.id, { token: t.access, until: Date.now() + Math.max(60, Math.min(t.expiresIn, 3600) - 120) * 1000 });
  return t.access;
}
/** 保存先に聞く仕事を、アクセストークン付きで行う。覚えていたトークンが断られたら、取り直して一度だけやり直す。 */
export async function withToken<T>(db: Db, conn: Conn, work: (token: string) => Promise<T>): Promise<T> {
  try { return await work(await accessToken(db, conn)); }
  catch (e) {
    if (!(e instanceof RemoteError) || e.kind !== 'auth') throw e;
    tokenCache.delete(conn.id);
    return work(await accessToken(db, conn));
  }
}
/** 相手のサーバーの失敗を、画面に出せる言葉にする */
export function remoteToHttp(e: unknown): Error {
  if (e instanceof HttpError) return e;
  if (!(e instanceof RemoteError)) return e as Error;
  if (e.kind === 'auth') return NEED_RECONNECT();
  if (e.kind === 'notfound') return new HttpError(404, 'REMOTE_GONE', 'フォルダが見つかりませんでした。消されたか、見られなくなったかもしれません。フォルダを えらび直してください。');
  if (e.kind === 'denied') return new HttpError(403, 'REMOTE_DENIED', '保存先から「見てはいけない」と言われました。つないだ人が、そのフォルダを見られるか確かめてください。');
  return new HttpError(502, 'REMOTE_BUSY', '保存先から返事がありませんでした。少し待ってから、もう一度ためしてください。');
}
const REASON: Record<RemoteKind, string> = {
  auth: '保存先とのつながりが切れました。', notfound: 'ファイルが見つかりませんでした。', denied: 'このファイルを見ることが ゆるされていません。',
  busy: '保存先から返事がありませんでした。', toolarge: '大きすぎます（20MB まで）。', remote: '受け取れませんでした。',
};

/* ---------- 取り込み ---------- */
type ItemResult = 'added' | 'updated' | 'unchanged' | 'skipped' | 'failed' | 'missing';
interface SyncItem { name: string; result: ItemResult; reason?: string; materialId?: string }
export interface SyncSummary { at: string; by: 'hand' | 'auto'; counts: Record<ItemResult, number>; items: SyncItem[]; partial: boolean; error?: string }
const running = new Set<string>();
const STORE_LINKED = () => new HttpError(409, 'STORE_LINKED', '法人の保存先が つながっているので、取り込みは使いません。資料は、保存先の「資料」フォルダに置いてください（AI は そこから読みます）。');
const BUSY = () => new HttpError(409, 'SYNC_BUSY', 'いま、取り込みの途中です。少し待ってから、もう一度ためしてください。');

async function syncConnection(deps: Deps, conn: Conn, actorId: string | null, budgetMs: number): Promise<SyncSummary> {
  const { db } = deps;
  if (!conn.folder_id) throw bad('はじめに、取り込むフォルダを えらんでください。', 'NO_FOLDER');
  // 保存先がつながっている法人では、取り込み（本文を ほいくAI の中に写すこと）はしない。ファイルを読みに行く前に、理由を返す
  if (!(await storageInfo(db, conn.org_id)).trial) throw STORE_LINKED();
  if (running.has(conn.id)) throw BUSY();
  running.add(conn.id);
  try {
    // 同じ連携を、別の台（Cloud Run のインスタンス）が同時に取り込まないようにする。20 分たっても終わっていない印は、止まったものとみなす
    const lock = await db.one(`update connections set sync_started_at = now() where org_id = $1 and id = $2 and (sync_started_at is null or sync_started_at < now() - interval '20 minutes') returning id`, [conn.org_id, conn.id]);
    if (!lock) throw BUSY();
    const sum: SyncSummary = { at: deps.now().toISOString(), by: actorId ? 'hand' : 'auto', counts: { added: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0, missing: 0 }, items: [], partial: false };
    const push = (name: string, result: ItemResult, reason?: string, materialId?: string) => { sum.counts[result]++; if (sum.items.length < 400) sum.items.push({ name: name.slice(0, 200), result, ...(reason ? { reason } : {}), ...(materialId ? { materialId } : {}) }); };
    try {
      await withToken(db, conn, (token) => { sum.counts = { added: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0, missing: 0 }; sum.items = []; sum.partial = false; return runSync(deps, conn, token, actorId, budgetMs, sum, push); });
    } catch (e) {
      if (e instanceof RemoteError && e.kind === 'auth') await db.q('update connections set needs_reconnect = true where org_id = $1 and id = $2', [conn.org_id, conn.id]);
      const he = remoteToHttp(e);
      sum.error = he instanceof HttpError ? he.message : 'うまく取り込めませんでした。';
      await db.q('update connections set sync_started_at = null, last_sync_at = $3, last_sync = $4::jsonb where org_id = $1 and id = $2', [conn.org_id, conn.id, deps.now(), JSON.stringify(sum)]);
      throw he;
    }
    await db.q('update connections set sync_started_at = null, last_sync_at = $3, last_sync = $4::jsonb where org_id = $1 and id = $2', [conn.org_id, conn.id, deps.now(), JSON.stringify(sum)]);
    await audit(db, { orgId: conn.org_id, id: actorId }, 'connect_sync', conn.id, { by: sum.by, ...sum.counts });
    return sum;
  } finally { running.delete(conn.id); }
}

async function runSync(deps: Deps, conn: Conn, token: string, actorId: string | null, budgetMs: number, sum: SyncSummary, push: (name: string, result: ItemResult, reason?: string, materialId?: string) => void): Promise<void> {
  const { db } = deps; const ai = meteredAi(deps, { orgId: conn.org_id }, 'materials_sync'); const driver = DRIVERS[conn.provider]; const started = Date.now();
  // 1) フォルダの中を数える（えらんだフォルダと、その下 3 段まで）
  const files: (RemoteFile & { path: string })[] = []; let complete = true; let opened = 0;
  const queue: { id: string; path: string; depth: number }[] = [{ id: conn.folder_id, path: '', depth: 0 }];
  while (queue.length) {
    const f = queue.shift()!;
    if (Date.now() - started > budgetMs) { complete = false; sum.partial = true; push(f.path || conn.folder_name, 'skipped', '時間がかかるので、このフォルダは まだ見ていません。もう一度「いま取り込む」を押してください。'); continue; }
    if (opened >= MAX_FOLDERS) { complete = false; push(f.path || conn.folder_name, 'skipped', 'フォルダが多すぎるので、ここは見ていません。'); continue; }
    opened++;
    const list = await driver.children(token, f.id, MAX_FILES + 50);
    if (list.more) { complete = false; push(f.path || conn.folder_name, 'skipped', 'このフォルダは中身が多すぎるので、全部は見られませんでした。フォルダを小さく分けてください。'); }
    for (const x of list.files) {
      if (files.length >= MAX_FILES) { complete = false; push(f.path + x.name, 'skipped', `一度に取り込めるのは ${MAX_FILES} 件までです。フォルダを小さく分けてください。`); continue; }
      files.push({ ...x, path: f.path + x.name });
    }
    for (const d of list.folders) {
      // 深すぎるフォルダの中は、もともと取り込まない。「なくなった」の判断は止めない
      if (f.depth >= MAX_DEPTH) { push(`${f.path}${d.name}/`, 'skipped', `フォルダが深すぎるので、中は見ていません（${MAX_DEPTH} 段まで）。`); continue; }
      queue.push({ id: d.id, path: `${f.path}${d.name}/`, depth: f.depth + 1 });
    }
  }
  // 2) 前に取り込んだものと くらべる
  const have = new Map<string, { id: string; remote_rev: string | null; source_missing: boolean }>();
  for (const r of await db.q('select id, remote_id, remote_rev, source_missing from materials where org_id = $1 and connection_id = $2', [conn.org_id, conn.id])) if (r.remote_id) have.set(r.remote_id, r);
  const actor = { orgId: conn.org_id, id: actorId ?? conn.created_by } as unknown as Me;
  const seen = new Set<string>(); let total = 0;
  for (const f of files) {
    seen.add(f.id);
    const old = have.get(f.id);
    // 前に取り込んだものが、保存先にまた現れたら、印を外す
    if (old?.source_missing) await db.q(`update materials set source_missing = false, note = case when note = $3 then '' else note end where org_id = $1 and id = $2`, [conn.org_id, old.id, MISSING_NOTE]);
    if (f.skip) { push(f.path, 'skipped', f.skip); continue; }
    if (!SUPPORTED_EXT.includes(extOf(f.name))) { push(f.path, 'skipped', 'この種類のファイルは読み取れません（Excel・Word・PDF・テキストを取り込みます）。'); continue; }
    if (f.size > MAX_FILE) { push(f.path, 'skipped', REASON.toolarge); continue; }
    if (old && old.remote_rev === f.rev && f.rev) { push(f.path, 'unchanged', undefined, old.id); continue; }
    if (Date.now() - started > budgetMs) { sum.partial = true; push(f.path, 'skipped', '時間がかかるので、ここで いったん止めました。もう一度「いま取り込む」を押すと、続きを取り込みます。'); continue; }
    if (total > MAX_TOTAL) { sum.partial = true; push(f.path, 'skipped', '一度に取り込める量をこえました。もう一度「いま取り込む」を押すと、続きを取り込みます。'); continue; }
    let bytes: Uint8Array;
    try { bytes = await driver.download(token, f); }
    catch (e) {
      if (e instanceof RemoteError && e.kind === 'auth') throw e;
      push(f.path, 'failed', e instanceof RemoteError ? REASON[e.kind] : REASON.remote, old?.id); continue;
    }
    total += bytes.byteLength;
    const filename = f.name.slice(-120);
    if (old) {
      const r = await replaceMaterial(db, ai, conn.org_id, old.id, { filename, bytes });
      if (!r.replaced) { push(f.path, 'failed', `${r.note} 前に取り込んだ中身を、そのまま残しています。`, old.id); continue; }
      await db.q('update materials set remote_rev = $3 where org_id = $1 and id = $2', [conn.org_id, old.id, f.rev]);
      push(f.path, 'updated', undefined, old.id);
    } else {
      const r = await addMaterial(db, ai, actor, { title: f.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 80), kind: KINDS.includes(conn.kind) ? conn.kind : guessKind(f.name), fiscalYear: conn.fiscal_year, nurseryId: conn.nursery_id, audience: conn.audience, filename, bytes });
      await db.q('update materials set connection_id = $3, remote_id = $4, remote_rev = $5 where org_id = $1 and id = $2', [conn.org_id, r.id, conn.id, f.id, f.rev]);
      if (r.status === 'failed') push(f.path, 'failed', r.note, r.id); else push(f.path, 'added', undefined, r.id);
    }
  }
  // 3) 保存先から なくなったもの：資料は残して、印だけ付ける（消すかどうかは人が決める）。全部を見られなかった回は、判断しない
  if (complete) {
    for (const [remoteId, m] of have) {
      if (seen.has(remoteId)) continue;
      const row = await db.one<{ title: string }>(`update materials set source_missing = true, note = case when status = 'ready' and note = '' then $3 else note end where org_id = $1 and id = $2 returning title`, [conn.org_id, m.id, MISSING_NOTE]);
      push(row?.title ?? '資料', 'missing', '保存先から なくなりました。資料は残してあります。', m.id);
    }
  }
}

/**
 * しばらく取り込んでいない連携を、順に取り込む（自動の見回り）。Cloud Scheduler からの仕事（POST /tasks/sync-drive）と、手元のタイマーから呼ぶ。
 * budgetMs＝この回に使ってよい時間。途中で止めた連携（partial）は、24 時間を待たずに 次の回（1 時間後）に続きを取り込む。
 */
export async function syncDue(deps: Deps, staleHours = 24, limit = 3, budgetMs = AUTO_BUDGET_MS * limit): Promise<number> {
  const started = Date.now();
  const rows = await deps.db.q<Conn>(`select * from connections where folder_id <> '' and not needs_reconnect
    and (coalesce(last_sync_at, created_at) < now() - make_interval(hours => $1::int)
      or (last_sync->>'partial' = 'true' and last_sync->>'by' = 'auto' and last_sync_at < now() - interval '50 minutes'))
    and (sync_started_at is null or sync_started_at < now() - interval '20 minutes')
    and not exists (select 1 from orgs o where o.id = connections.org_id and o.settings->'storage'->>'kind' in ('gdrive','onedrive'))
    order by coalesce(last_sync_at, created_at) limit $2`, [staleHours, limit]);   // 保存先がつながっている法人は、見回らない（取り込みを使わない）
  let done = 0;
  for (const conn of rows) {
    const rest = budgetMs - (Date.now() - started);
    if (rest < 5_000) break;   // 残りは次の回に
    if (!cfgOf(conn.provider)) continue;
    try { await syncConnection(deps, conn, null, Math.min(AUTO_BUDGET_MS, rest)); done++; }
    catch (e) { console.error('[connect] 自動の取り込みに失敗', conn.provider, (e as any)?.code ?? (e as Error)?.name ?? ''); }
  }
  return done;
}

/* ---------- API ---------- */
export function connectRoutes(app: Hono<Env>, deps: Deps): void {
  const { db, ai } = deps;
  const secure = process.env.COOKIE_SECURE === '1';
  const NONCE = 'hoiku_oc';
  const mayUse = (me: Me) => { if (!(me.role === 'hq' || isLeader(me))) throw forbidden(); };
  /** 連携が見える範囲：本部は法人のすべて、園長・主任は自分の園のものだけ */
  const connOf = async (me: Me, id: string | undefined): Promise<Conn> => {
    const row = await db.one<Conn>(`select * from connections c where c.org_id = $1 and c.id = $2 and ($3::boolean or c.owner_nursery_id = $4)`, [me.orgId, uuidOrNull(id), me.role === 'hq', me.nurseryId]);
    if (!row) throw notFound(); return row;
  };
  const publicConn = (me: Me, r: any) => ({
    id: r.id, provider: r.provider, providerName: PROVIDER_NAME[r.provider as ProviderId], label: r.label || PROVIDER_NAME[r.provider as ProviderId],
    scope: r.owner_nursery_id ? r.owner_nursery : '本部', ownerNurseryId: r.owner_nursery_id, mine: r.created_by === me.id, by: r.by_name ?? '',
    folderId: r.folder_id, folderName: r.folder_name, kind: r.kind, fiscalYear: r.fiscal_year, nurseryId: r.nursery_id, nursery: r.nursery ?? '', audience: r.audience,
    needsReconnect: !!r.needs_reconnect, available: !!cfgOf(r.provider), lastSyncAt: r.last_sync_at, lastSync: r.last_sync ?? null,
    syncing: !!r.sync_started_at && Date.now() - new Date(r.sync_started_at).getTime() < 20 * 60_000,
  });
  const listConns = async (me: Me, id?: string) => {
    const rows = await db.q(`select c.*, coalesce(n.name,'') as nursery, coalesce(o.name,'') as owner_nursery, coalesce(u.name,'') as by_name
      from connections c left join nurseries n on n.id = c.nursery_id left join nurseries o on o.id = c.owner_nursery_id left join users u on u.id = c.created_by and u.org_id = c.org_id
      where c.org_id = $1 and ($2::boolean or c.owner_nursery_id = $3) and ($4::uuid is null or c.id = $4) and c.purpose <> 'storage' order by c.created_at`, [me.orgId, me.role === 'hq', me.nurseryId, id ?? null]);
    const out = rows.map((r) => ({ ...publicConn(me, r), materialCount: 0, missing: [] as { id: string; title: string }[] }));
    if (out.length) {
      const ms = await db.q(`select m.id, m.title, m.connection_id, m.source_missing from materials m where ${visibleWhere(me)} and m.connection_id = any($3::uuid[])`, [me.orgId, me.nurseryId, out.map((c) => c.id)]);
      for (const m of ms) { const c = out.find((x) => x.id === m.connection_id); if (!c) continue; c.materialCount++; if (m.source_missing && c.missing.length < 50) c.missing.push({ id: m.id, title: m.title }); }
    }
    return out;
  };
  const originOf = (c: C): string => {
    const fixed = (process.env.APP_BASE_URL ?? '').trim();
    if (fixed) { try { const u = new URL(fixed); if (u.protocol === 'https:' || u.protocol === 'http:') return u.origin; } catch { /* 下へ */ } }
    const u = new URL(c.req.url); const proto = (c.req.header('x-forwarded-proto') ?? '').split(',')[0]!.trim();
    return `${proto === 'https' || proto === 'http' ? proto + ':' : u.protocol}//${u.host}`;
  };
  const redirectUri = (c: C, p: ProviderId) => `${originOf(c)}/api/connect/${p}/callback`;

  app.get('/api/connect', async (c) => {
    const me = c.get('me'); mayUse(me);
    const nurseries = me.role === 'hq' ? await db.q('select id, name from nurseries where org_id = $1 order by sort, name', [me.orgId]) : [];
    return c.json({ providers: PROVIDERS.map((id) => ({ id, name: PROVIDER_NAME[id], available: !!cfgOf(id) })), connections: await listConns(me), kinds: KINDS, nurseries,
      limits: { files: MAX_FILES, depth: MAX_DEPTH, fileMb: MAX_FILE / 1024 / 1024 } });
  });

  app.post('/api/connect/:provider/start', async (c) => {
    const me = c.get('me'); mayUse(me);
    const p = c.req.param('provider'); if (!isProvider(p)) throw notFound();
    const cfg = cfgOf(p); if (!cfg) throw NOT_CONFIGURED();
    if (me.role !== 'hq' && !me.nurseryId) throw bad('所属の園が決まっていないので、つなげません。本部に園を登録してもらってください。');
    const b = await c.req.json().catch(() => ({}));
    let reconnect: string | null = null;
    // 保存先として つなぐ（書き込みの許可も もらう）のは本部だけ。つなぎ直しは、前と同じ目的で
    let purpose: Purpose = b?.purpose === 'storage' ? 'storage' : 'ingest';
    if (b?.reconnect) { const conn = await connOf(me, b.reconnect); if (conn.provider !== p) throw notFound(); reconnect = conn.id; purpose = conn.purpose === 'storage' ? 'storage' : 'ingest'; }
    else if (((await db.one<{ n: number }>('select count(*)::int as n from connections where org_id = $1', [me.orgId]))?.n ?? 0) >= MAX_CONNECTIONS) throw bad('連携の数が上限になりました。使っていない連携を やめてから、もう一度ためしてください。');
    if (purpose === 'storage' && me.role !== 'hq') throw forbidden();
    const state = rand(24), verifier = rand(48), nonce = rand(24);
    await db.q(`delete from connect_states where created_at < now() - interval '30 minutes' or user_id = $1`, [me.id]);
    await db.q('insert into connect_states (state_hash, org_id, user_id, provider, connection_id, nonce_hash, verifier_enc, purpose) values ($1,$2,$3,$4,$5,$6,$7,$8)',
      [sha(state), me.orgId, me.id, p, reconnect, sha(nonce), seal(cfg.key, verifier, `state:${me.orgId}:${me.id}`), purpose]);
    // 同じブラウザで始めた人だけが戻ってこられるように、目印の Cookie を置く
    setCookie(c, NONCE, nonce, { httpOnly: true, sameSite: 'Lax', path: '/api/connect', secure, maxAge: STATE_MINUTES * 60 });
    return c.json({ url: authorizeUrl(cfg, redirectUri(c, p), state, createHash('sha256').update(verifier).digest('base64url'), purpose) });
  });

  /** 保存先の同意画面から戻ってくる所。結果は /connect の画面で伝える（ここでは文字を出さない）。 */
  app.get('/api/connect/:provider/callback', async (c) => {
    const me = c.get('me'); const p = c.req.param('provider');
    const back = (q: string) => c.redirect(`/connect?${q}`, 302);
    const nonce = getCookie(c, NONCE) ?? ''; deleteCookie(c, NONCE, { path: '/api/connect' });
    if (!isProvider(p) || !(me.role === 'hq' || isLeader(me))) return back('e=state');
    const state = c.req.query('state') ?? '', code = c.req.query('code') ?? '';
    // 合言葉（state）は一度きり。始めた本人・同じブラウザ・10 分以内でなければ受け付けない
    const st = state ? await db.one(`delete from connect_states where state_hash = $1 and org_id = $2 and user_id = $3 and provider = $4 and created_at > now() - make_interval(mins => $5::int) returning connection_id, nonce_hash, verifier_enc, purpose`,
      [sha(state), me.orgId, me.id, p, STATE_MINUTES]) : null;
    if (!st || !nonce || sha(nonce) !== st.nonce_hash) return back('e=state');
    if (c.req.query('error') || !code) return back('e=denied');
    const cfg = cfgOf(p); if (!cfg) return back('e=config');
    try {
      const verifier = unseal(cfg.key, st.verifier_enc, `state:${me.orgId}:${me.id}`); if (!verifier) return back('e=state');
      const t = await tokenRequest(cfg, { grant_type: 'authorization_code', code: code.slice(0, 4000), redirect_uri: redirectUri(c, p), code_verifier: verifier, ...(p === 'microsoft' ? { scope: scopeOf('microsoft', st.purpose) } : {}) });
      if (!t.refresh) return back('e=norefresh');
      const label = await DRIVERS[p].label(t.access).catch(() => PROVIDER_NAME[p]);
      let id: string;
      if (st.connection_id) {
        const conn = await connOf(me, st.connection_id); id = conn.id;
        await db.q('update connections set token_enc = $3, needs_reconnect = false, label = $4, created_by = $5 where org_id = $1 and id = $2', [me.orgId, id, seal(cfg.key, t.refresh, aadOf(me.orgId, id)), label, me.id]);
        await audit(db, me, 'connect_reconnect', id, { provider: p });
      } else {
        id = randomUUID(); const nursery = me.role === 'hq' ? null : me.nurseryId;
        if (st.purpose === 'storage' && me.role !== 'hq') return back('e=state');
        await db.q('insert into connections (id, org_id, provider, created_by, owner_nursery_id, nursery_id, label, token_enc, purpose) values ($1,$2,$3,$4,$5,$5,$6,$7,$8)', [id, me.orgId, p, me.id, nursery, label, seal(cfg.key, t.refresh, aadOf(me.orgId, id)), st.purpose === 'storage' ? 'storage' : 'ingest']);
        await audit(db, me, 'connect_create', id, { provider: p });
      }
      tokenCache.set(id, { token: t.access, until: Date.now() + Math.max(60, Math.min(t.expiresIn, 3600) - 120) * 1000 });
      return back(`ok=${id}`);
    } catch (e) {
      console.error('[connect] つなぐのに失敗', p, e instanceof RemoteError ? e.kind : (e as any)?.code ?? (e as Error)?.name ?? '');
      return back(e instanceof HttpError && e.status === 404 ? 'e=state' : 'e=failed');
    }
  });

  /** フォルダをたどる（サーバーが代わりに保存先へ聞く）。たどれるのは、つないだ本人だけ。 */
  app.get('/api/connect/:id/folders', async (c) => {
    const me = c.get('me'); mayUse(me); const conn = await connOf(me, c.req.param('id'));
    if (conn.created_by !== me.id) throw new HttpError(403, 'NOT_OWNER', 'フォルダを えらべるのは、この保存先を つないだ人だけです。');
    const driver = DRIVERS[conn.provider]; const parent = c.req.query('parent') ?? '';
    if (parent && !driver.validId(parent)) throw notFound();
    try {
      if (!parent) { const top = await driver.top(); if (top.length > 1) return c.json({ folders: top, canChoose: false }); }
      const id = parent || 'root';
      const list = await withToken(db, conn, (token) => driver.children(token, id, 400));
      return c.json({ folders: list.folders.slice(0, 400), files: list.files.length, canChoose: !id.startsWith('@') });
    } catch (e) { throw remoteToHttp(e); }
  });

  app.put('/api/connect/:id', async (c) => {
    const me = c.get('me'); mayUse(me); const conn = await connOf(me, c.req.param('id'));
    const b = await c.req.json().catch(() => ({}));
    let folderId = conn.folder_id, folderName = conn.folder_name; let folderChanged = false;
    if (typeof b.folderId === 'string' && b.folderId && b.folderId !== conn.folder_id) {
      if (conn.created_by !== me.id) throw new HttpError(403, 'NOT_OWNER', 'フォルダを えらべるのは、この保存先を つないだ人だけです。');
      const driver = DRIVERS[conn.provider]; if (!driver.validId(b.folderId) || b.folderId.startsWith('@')) throw notFound();
      // フォルダの名前は、画面から受け取らずに保存先へ聞く（見られるフォルダかどうかも、ここで確かめる）
      try { const info = await withToken(db, conn, (token) => driver.folderInfo(token, b.folderId)); folderId = info.id; folderName = info.name; folderChanged = true; } catch (e) { throw remoteToHttp(e); }
    }
    const kind = b.kind === undefined ? conn.kind : KINDS.includes(b.kind) ? b.kind : '';
    const fy = b.fiscalYear === undefined ? conn.fiscal_year : Number.isInteger(Number(b.fiscalYear)) && Number(b.fiscalYear) >= 2000 && Number(b.fiscalYear) <= 2100 ? Number(b.fiscalYear) : null;
    // 園の連携は、その園の資料として取り込む。本部の連携だけ、法人全体か園かを えらべる
    let nurseryId = conn.owner_nursery_id ?? conn.nursery_id;
    if (!conn.owner_nursery_id && b.nurseryId !== undefined) {
      nurseryId = uuidOrNull(b.nurseryId);
      if (nurseryId && !(await db.one('select 1 as x from nurseries where org_id = $1 and id = $2', [me.orgId, nurseryId]))) throw notFound();
    }
    let audience = conn.audience;
    if (b.audience !== undefined) {
      if (!['all', 'leaders', 'hq'].includes(b.audience)) throw bad('見せる範囲を えらんでください。');
      if (b.audience === 'hq' && (me.role !== 'hq' || conn.owner_nursery_id)) throw forbidden();
      audience = b.audience;
    }
    await db.q('update connections set folder_id = $3, folder_name = $4, kind = $5, fiscal_year = $6, nursery_id = $7, audience = $8 where org_id = $1 and id = $2', [me.orgId, conn.id, folderId, folderName, kind, fy, nurseryId, audience]);
    await audit(db, me, folderChanged ? 'connect_folder' : 'connect_update', conn.id, folderChanged ? { folder: folderName } : {});
    return c.json({ connection: (await listConns(me, conn.id))[0] });
  });

  app.post('/api/connect/:id/sync', async (c) => {
    const me = c.get('me'); mayUse(me); const conn = await connOf(me, c.req.param('id'));
    if (!cfgOf(conn.provider)) throw NOT_CONFIGURED();
    if (conn.needs_reconnect) throw NEED_RECONNECT();
    const summary = await syncConnection(deps, conn, me.id, SYNC_BUDGET_MS);
    return c.json({ summary, connection: (await listConns(me, conn.id))[0] });
  });

  app.delete('/api/connect/:id', async (c) => {
    const me = c.get('me'); mayUse(me); const conn = await connOf(me, c.req.param('id'));
    // 法人の「保存先」として使っている連携は、やめられない（書類や相談の置き場がなくなるため）
    const inUse = await db.one<{ id: string | null }>(`select settings->'storage'->>'connectionId' as id from orgs where id = $1`, [me.orgId]);
    if (inUse?.id === conn.id) throw new HttpError(409, 'STORAGE_IN_USE', 'この連携は、法人の「保存先」として使っています。先に、保存先を べつの連携に変えてください。');
    // 保存先の側でも、できれば鍵を止める（できなくても、こちらの鍵は必ず消す）
    const cfg = cfgOf(conn.provider); const driver = DRIVERS[conn.provider];
    if (cfg && driver.revoke) { const refresh = unseal(cfg.key, conn.token_enc, aadOf(conn.org_id, conn.id)); if (refresh) await driver.revoke(refresh).catch(() => {}); }
    tokenCache.delete(conn.id);
    await db.q('delete from connections where org_id = $1 and id = $2', [me.orgId, conn.id]);
    await audit(db, me, 'connect_delete', conn.id, { provider: conn.provider });
    return c.json({ ok: true });
  });

  /** 保存先から なくなった資料を「このまま残す」と決める（連携から外して、ふつうの資料にする） */
  app.post('/api/connect/:id/keep', async (c) => {
    const me = c.get('me'); mayUse(me); const conn = await connOf(me, c.req.param('id'));
    const b = await c.req.json().catch(() => ({}));
    const row = await db.one(`update materials set connection_id = null, remote_id = null, remote_rev = null, source_missing = false, note = case when note = $4 then '' else note end
      where org_id = $1 and connection_id = $2 and id = $3 and source_missing returning id`, [me.orgId, conn.id, uuidOrNull(b?.materialId), MISSING_NOTE]);
    if (!row) throw notFound();
    await audit(db, me, 'connect_keep', row.id);
    return c.json({ ok: true });
  });

  /** 資料のファイルを新しいものに入れかえる（資料の id はそのまま。前の相談の出典が切れない）。 */
  app.post('/api/materials/:id/replace', async (c) => {
    const me = c.get('me');
    const m = await db.one(`select m.id, m.nursery_id from materials m where ${visibleWhere(me)} and m.id = $3`, [me.orgId, me.nurseryId, uuidOrNull(c.req.param('id'))]);
    if (!m) throw notFound();
    if (me.role === 'staff' || !(can.manageScoped(me, m.nursery_id) || me.role === 'hq')) throw forbidden();
    const { file } = await readUpload(c); if (!file) throw bad('ファイルを選んでください。');
    if (!SUPPORTED_EXT.includes(extOf(file.name))) throw bad('このファイルの種類は読み取れません。Excel（.xlsx）・Word（.docx）・PDF・テキスト（.txt / .csv）を選んでください。');
    const r = await replaceMaterial(db, meteredAi(deps, me, 'materials'), me.orgId, m.id, { filename: file.name, bytes: file.bytes });
    if (!r.replaced) throw bad(`${r.note} 前の中身は、そのまま残しています。`, 'UNREADABLE');
    // 保存先から なくなっていた資料を手で入れかえたら、これからは手で世話をする資料として、連携から外す
    await db.q('update materials set connection_id = case when source_missing then null else connection_id end, remote_id = case when source_missing then null else remote_id end, source_missing = false where org_id = $1 and id = $2', [me.orgId, m.id]);
    await audit(db, me, 'material_replace', m.id);
    return c.json({ material: { id: r.id, status: r.status, note: r.note, chunkCount: r.chunkCount } });
  });

  // 自動の見回り：24 時間 取り込んでいない連携を取り込む。
  // Cloud Run では台数が 0 になったり、リクエストのない間は CPU が止まったりするので、メモリ上のタイマーには頼らない。
  // Cloud Scheduler が 1 時間ごとに POST /tasks/sync-drive を呼ぶ（tasks.ts）。タイマーは手元で動かすときだけ。
  if (localTimersEnabled()) {
    let ticking = false;
    const tick = async () => { if (ticking) return; ticking = true; try { await syncDue(deps); } catch { /* DB が閉じているときなど。次の回にまかせる */ } finally { ticking = false; } };
    setInterval(tick, AUTO_EVERY_MS).unref();
  }
}
