// Google ドライブ／OneDrive の役をする にせのサーバー（この機械の中だけ。書き込み・検索もできる）。
// tests/storage.test.ts と、手元で画面を確かめるときに使う。本物の Google／Microsoft とは、細かい所がちがうかもしれない。
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { strFromU8 } from 'fflate';

/* ---------- にせの Google ドライブ／OneDrive（書き込みもできる） ---------- */
type NodeType = 'folder' | 'file' | 'gdoc' | 'gsheet';
interface MockNode { id: string; name: string; type: NodeType; parent: string; body: Uint8Array; mtime: string; /** このアプリが作ったもの（drive.file で書けるもの） */ app: boolean; trashed: boolean }
const G_MIME: Record<NodeType, string> = { folder: 'application/vnd.google-apps.folder', file: 'application/octet-stream', gdoc: 'application/vnd.google-apps.document', gsheet: 'application/vnd.google-apps.spreadsheet' };
export const G_SCOPE = 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.readonly';
export const MS_SCOPE = 'Files.ReadWrite Files.Read.All offline_access';
export interface Mock {
  url: string; close(): Promise<void>; google: MockNode[]; microsoft: MockNode[]; queries: string[]; hits: string[]; scopes: string[];
  /** 0 より大きいと、その回数だけ書き込みを受けたあと、書き込みを 500 で断る（途中で止まる様子を作る） */
  failWritesAfter: number;
  add(where: 'google' | 'microsoft', n: Partial<MockNode> & { name: string; parent: string }): MockNode;
  breakRefresh(p: 'google' | 'microsoft'): void;
}
export async function startMock(port = 0): Promise<Mock> {
  const challenges = new Map<string, { challenge: string; provider: string }>(); const access = new Set<string>(); let seq = 0; let clock = Date.parse('2026-04-01T00:00:00Z');
  const sessions = new Map<string, { id?: string; name?: string; parent?: string }>();
  const refresh: Record<string, string> = { google: 'mock-g-refresh-SECRET', microsoft: 'mock-ms-refresh-SECRET' };
  const tick = () => new Date((clock += 1000)).toISOString();
  const m: Mock = { url: '', close: async () => {}, google: [], microsoft: [], queries: [], hits: [], scopes: [], failWritesAfter: -1,
    add(where, n) { const node: MockNode = { id: n.id ?? `n${++seq}`, type: n.type ?? 'file', body: n.body ?? new Uint8Array(0), mtime: tick(), app: n.app ?? false, trashed: false, name: n.name, parent: n.parent }; m[where].push(node); return node; },
    breakRefresh(p) { refresh[p] = `broken-${++seq}`; access.clear(); } };
  const send = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    const buf = body instanceof Uint8Array ? Buffer.from(body) : Buffer.from(body === '' ? '' : typeof body === 'string' ? body : JSON.stringify(body));
    res.writeHead(status, { 'content-type': body instanceof Uint8Array ? 'application/octet-stream' : 'application/json', 'content-length': String(buf.length), ...headers }); res.end(buf);
  };
  const readBody = (req: IncomingMessage) => new Promise<Buffer>((ok) => { const parts: Buffer[] = []; req.on('data', (d) => parts.push(d)); req.on('end', () => ok(Buffer.concat(parts))); });
  const authed = (req: IncomingMessage) => { const t = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]; return !!t && access.has(t); };
  const writeGate = () => { if (m.failWritesAfter === 0) return false; if (m.failWritesAfter > 0) m.failWritesAfter--; return true; };
  const gFile = (n: MockNode) => ({ id: n.id, name: n.name, mimeType: G_MIME[n.type], modifiedTime: n.mtime, parents: [n.parent], ...(n.type === 'file' ? { size: String(n.body.length) } : {}) });
  const gWritable = (id: string) => id === 'root' || !!m.google.find((x) => x.id === id && x.app && !x.trashed);
  const msItem = (n: MockNode) => ({ id: n.id, name: n.name, parentReference: { driveId: 'drv1', id: n.parent }, lastModifiedDateTime: n.mtime, ...(n.type === 'folder' ? { folder: { childCount: 0 } } : { file: { mimeType: 'x' }, size: n.body.length }) });
  const textOf = (n: MockNode) => `${n.name}\n${n.type === 'file' && n.body.length < 100_000 ? strFromU8(n.body) : ''}`;
  const server = createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://mock'); const path = decodeURIComponent(u.pathname); const q = u.searchParams; const method = req.method ?? 'GET';
    m.hits.push(`${method} ${path}`);
    try {
      if (path === '/o/oauth2/v2/auth' || path === '/common/oauth2/v2.0/authorize') {
        const provider = path.startsWith('/o/') ? 'google' : 'microsoft'; m.scopes.push(`${provider}:${q.get('scope')}`);
        if (q.get('scope') !== (provider === 'google' ? G_SCOPE : MS_SCOPE)) return send(res, 400, { error: 'invalid_scope' });
        const code = `code-${++seq}`; challenges.set(code, { challenge: q.get('code_challenge')!, provider });
        const back = new URL(q.get('redirect_uri')!); back.searchParams.set('code', code); back.searchParams.set('state', q.get('state')!);
        return send(res, 302, '', { location: back.toString() });
      }
      if (method === 'POST' && (path === '/token' || path === '/common/oauth2/v2.0/token')) {
        const provider = path === '/token' ? 'google' : 'microsoft'; const f = new URLSearchParams((await readBody(req)).toString('utf8'));
        if (f.get('grant_type') === 'authorization_code') {
          const c = challenges.get(f.get('code') ?? ''); challenges.delete(f.get('code') ?? '');
          if (!c || c.provider !== provider || createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') !== c.challenge) return send(res, 400, { error: 'invalid_grant' });
          if (refresh[provider]!.startsWith('broken')) refresh[provider] = `mock-${provider}-refresh-SECRET-${++seq}`;
        } else if (f.get('refresh_token') !== refresh[provider]) return send(res, 400, { error: 'invalid_grant' });
        if (provider === 'microsoft' && f.get('scope') !== MS_SCOPE) return send(res, 400, { error: 'invalid_scope' });
        const at = `at-${provider}-${++seq}`; access.add(at);
        return send(res, 200, { access_token: at, expires_in: 3600, token_type: 'Bearer', refresh_token: refresh[provider] });
      }
      if (method === 'POST' && path === '/revoke') { await readBody(req); return send(res, 200, {}); }
      if (path.startsWith('/dl/')) { const n = m.microsoft.find((x) => x.id === path.slice(4)); return n ? send(res, 200, n.body) : send(res, 404, {}); }
      if (!authed(req)) return send(res, 401, { error: { code: 401 } });

      /* --- Google ドライブ --- */
      if (path === '/drive/v3/about') return send(res, 200, { user: { displayName: 'みほん 本部' } });
      if (path === '/drive/v3/drives') return send(res, 200, { drives: [] });
      if (path === '/drive/v3/files' && method === 'GET') {
        const query = q.get('q') ?? ''; m.queries.push(query);
        const un = (s: string) => s.replace(/\\(.)/g, '$1');
        const parents = [...query.matchAll(/'([^']+)' in parents/g)].map((x) => x[1]);
        const names = [...query.matchAll(/name = '((?:[^'\\]|\\.)*)'/g)].map((x) => un(x[1]!));
        const words = [...query.matchAll(/fullText contains '((?:[^'\\]|\\.)*)'/g)].map((x) => un(x[1]!));
        const any = / or fullText/.test(query); const noFolder = query.includes('mimeType !=');
        const files = m.google.filter((n) => !n.trashed && parents.includes(n.parent) && (!names.length || names.includes(n.name)) && !(noFolder && n.type === 'folder')
          && (!words.length || (any ? words.some((w) => textOf(n).includes(w)) : words.every((w) => textOf(n).includes(w))))).map(gFile);
        return send(res, 200, { files });
      }
      if (path === '/drive/v3/files' && method === 'POST') {
        const b = JSON.parse((await readBody(req)).toString('utf8'));
        if (!writeGate()) return send(res, 500, { error: { code: 500 } });
        if (!gWritable(b.parents?.[0])) return send(res, 403, { error: { code: 403, errors: [{ reason: 'insufficientFilePermissions' }] } });
        const n = m.add('google', { name: b.name, parent: b.parents[0], type: 'folder', app: true });
        return send(res, 200, { id: n.id });
      }
      let mm = /^\/upload\/drive\/v3\/files(?:\/([^/]+))?$/.exec(path);
      if (mm && q.get('uploadType') === 'resumable') {
        const b = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        if (!writeGate()) return send(res, 500, { error: { code: 500 } });
        if (method === 'PATCH') { const n = m.google.find((x) => x.id === mm![1]); if (!n) return send(res, 404, {}); if (!n.app) return send(res, 403, { error: { code: 403, errors: [{ reason: 'appNotAuthorizedToFile' }] } }); }
        else if (!gWritable(b.parents?.[0])) return send(res, 403, { error: { code: 403 } });
        const sid = `s${++seq}`; sessions.set(sid, method === 'PATCH' ? { id: mm[1] } : { name: b.name, parent: b.parents[0] });
        return send(res, 200, '', { location: `${m.url}/upload/session/${sid}` });
      }
      mm = /^\/upload\/session\/([^/]+)$/.exec(path);
      if (mm && method === 'PUT') {
        const s = sessions.get(mm[1]!); sessions.delete(mm[1]!); const body = new Uint8Array(await readBody(req)); if (!s) return send(res, 404, {});
        let n: MockNode;
        if (s.id) { n = m.google.find((x) => x.id === s.id)!; n.body = body; n.mtime = tick(); } else n = m.add('google', { name: s.name!, parent: s.parent!, body, app: true });
        return send(res, 200, gFile(n));
      }
      mm = /^\/drive\/v3\/files\/([^/]+)(\/export)?$/.exec(path);
      if (mm) {
        const n = m.google.find((x) => x.id === mm![1]) ?? (mm[1] === 'root' ? { id: 'root', name: 'マイドライブ', type: 'folder' as NodeType, parent: '', body: new Uint8Array(0), mtime: '', app: false, trashed: false } : undefined);
        if (!n) return send(res, 404, { error: { code: 404 } });
        if (method === 'PATCH') { await readBody(req); if (!n.app) return send(res, 403, { error: { code: 403 } }); n.trashed = true; return send(res, 200, { id: n.id }); }
        if (mm[2]) return n.type === 'gdoc' || n.type === 'gsheet' ? send(res, 200, n.body) : send(res, 403, { error: { code: 403 } });
        if (q.get('alt') === 'media') return n.type === 'file' ? send(res, 200, n.body) : send(res, 403, { error: { code: 403 } });
        return send(res, 200, gFile(n));
      }

      /* --- Microsoft Graph（OneDrive） --- */
      if (path === '/v1.0/me/drive') return send(res, 200, { driveType: 'business', owner: { user: { displayName: 'べつの 本部' } } });
      mm = /^\/v1\.0\/(?:me\/drive\/root|drives\/drv1\/items\/([^/:]+))(.*)$/.exec(path);
      if (mm) {
        const id = mm[1] ?? 'root'; const rest = mm[2] ?? ''; const live = m.microsoft.filter((x) => !x.trashed);
        const self = id === 'root' ? ({ id: 'root', type: 'folder' } as MockNode) : live.find((x) => x.id === id);
        if (!self) return send(res, 404, { error: { code: 'itemNotFound' } });
        const byName = (name: string) => live.find((x) => x.parent === id && x.name.toLowerCase() === name.toLowerCase());
        let p: RegExpExecArray | null;
        if (rest === '' && method === 'GET') return send(res, 200, msItem(self));
        if (rest === '' && method === 'DELETE') { self.trashed = true; return send(res, 204, ''); }
        if (rest === '/children' && method === 'GET') return send(res, 200, { value: live.filter((x) => x.parent === id).map(msItem) });
        if (rest === '/children' && method === 'POST') {
          const b = JSON.parse((await readBody(req)).toString('utf8'));
          if (!writeGate()) return send(res, 500, {});
          if (/["*:<>?|]/.test(b.name)) return send(res, 400, { error: { code: 'invalidRequest' } });
          if (byName(b.name)) return send(res, 409, { error: { code: 'nameAlreadyExists' } });
          return send(res, 201, msItem(m.add('microsoft', { name: b.name, parent: id, type: 'folder' })));
        }
        if (rest === '/content' && method === 'GET') return send(res, 302, '', { location: `/dl/${id}` });
        if (rest === '/content' && method === 'PUT') { const body = new Uint8Array(await readBody(req)); if (!writeGate()) return send(res, 500, {}); self.body = body; self.mtime = tick(); return send(res, 200, msItem(self)); }
        if ((p = /^:\/(.+):\/content$/.exec(rest)) && method === 'PUT') {
          const body = new Uint8Array(await readBody(req)); if (!writeGate()) return send(res, 500, {});
          if (/["*:<>?|]/.test(p[1]!)) return send(res, 400, { error: { code: 'invalidRequest' } });
          const cur = byName(p[1]!); if (cur) { cur.body = body; cur.mtime = tick(); return send(res, 200, msItem(cur)); }
          return send(res, 201, msItem(m.add('microsoft', { name: p[1]!, parent: id, body })));
        }
        if ((p = /^:\/(.+)$/.exec(rest)) && method === 'GET') { const n = byName(p[1]!); return n ? send(res, 200, msItem(n)) : send(res, 404, { error: { code: 'itemNotFound' } }); }
        if ((p = /^\/search\(q='(.*)'\)$/.exec(rest)) && method === 'GET') {
          const words = p[1]!.replace(/''/g, "'").split(' ').filter(Boolean); m.queries.push(`ms:${id}:${words.join(' ')}`);
          const under = (n: MockNode): boolean => n.parent === id || (!!live.find((x) => x.id === n.parent) && under(live.find((x) => x.id === n.parent)!));
          return send(res, 200, { value: live.filter((n) => under(n) && words.every((w) => textOf(n).includes(w))).map(msItem) });
        }
      }
      return send(res, 404, { error: 'not found' });
    } catch { return send(res, 500, { error: 'mock failed' }); }
  });
  await new Promise<void>((ok) => server.listen(port, '127.0.0.1', ok));
  m.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  m.close = () => new Promise<void>((ok) => { server.closeAllConnections?.(); server.close(() => ok()); });
  return m;
}
