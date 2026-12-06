// ドライブ・OneDrive 連携の確かめ。Google と Microsoft の役をする にせのサーバー（この機械の中だけ）を立てて、アプリを通して動かす。
//   node --test tests/connect.test.ts
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';
import { openDb, type Db } from '../server/db.ts';
import { fakeAi } from '../server/ai.ts';
import { createApp } from '../server/app.ts';
import { hashPassword } from '../server/auth.ts';
import { search } from '../server/materials.ts';
import { syncDue } from '../server/connect.ts';
import { seedDemo, DEMO_PASSWORD } from '../tools/seed.ts';

/* MOCK-BEGIN ---------- にせの Google / Microsoft ---------- */
const ooxmlHead = '<?xml version="1.0" encoding="UTF-8"?>';
const mkDocx = (text: string) => zipSync({
  '[Content_Types].xml': strToU8(`${ooxmlHead}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`),
  '_rels/.rels': strToU8(`${ooxmlHead}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`),
  'word/document.xml': strToU8(`${ooxmlHead}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`),
});
const mkXlsx = (cells: string[]) => zipSync({
  '[Content_Types].xml': strToU8(`${ooxmlHead}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`),
  '_rels/.rels': strToU8(`${ooxmlHead}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
  'xl/workbook.xml': strToU8(`${ooxmlHead}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="担当表" sheetId="1" r:id="rId1"/></sheets></workbook>`),
  'xl/_rels/workbook.xml.rels': strToU8(`${ooxmlHead}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`),
  'xl/worksheets/sheet1.xml': strToU8(`${ooxmlHead}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1">${cells.map((c, i) => `<c r="${'ABCDEF'[i]}1" t="inlineStr"><is><t>${c}</t></is></c>`).join('')}</row></sheetData></worksheet>`),
});
type NodeType = 'folder' | 'file' | 'gdoc' | 'gsheet' | 'gslides';
interface MockNode { id: string; name: string; type: NodeType; parent: string; rev: string; body?: Uint8Array | string }
const G_MIME: Record<NodeType, string> = { folder: 'application/vnd.google-apps.folder', file: 'application/octet-stream', gdoc: 'application/vnd.google-apps.document', gsheet: 'application/vnd.google-apps.spreadsheet', gslides: 'application/vnd.google-apps.presentation' };
const bytesOf = (n: MockNode) => (typeof n.body === 'string' ? strToU8(n.body) : n.body ?? new Uint8Array(0));
function demoTree(): MockNode[] {
  return [
    { id: 'F1', name: '園の資料', type: 'folder', parent: 'root', rev: '1' },
    { id: 'F9', name: 'わたしの写真', type: 'folder', parent: 'root', rev: '1' },
    { id: 'a1', name: '避難訓練の計画.txt', type: 'file', parent: 'F1', rev: 'r1', body: '避難訓練の計画\n今年度の避難訓練は 6月12日 に行います。集合場所は園庭です。' },
    { id: 'g1', name: 'おたよりの決まり', type: 'gdoc', parent: 'F1', rev: '2026-04-01T00:00:00Z', body: mkDocx('おたよりは毎月25日に配ります。担当は主任です。') },
    { id: 's1', name: '行事の担当表', type: 'gsheet', parent: 'F1', rev: '2026-04-02T00:00:00Z', body: mkXlsx(['行事', '担当', '夏まつり', 'うさぎ組']) },
    { id: 'p1', name: '集合写真.png', type: 'file', parent: 'F1', rev: 'r1', body: 'png' },
    { id: 'l1', name: '説明会スライド', type: 'gslides', parent: 'F1', rev: '2026-04-03T00:00:00Z' },
    { id: 'F2', name: 'マニュアル', type: 'folder', parent: 'F1', rev: '1' },
    { id: 'b1', name: '午睡の手順.md', type: 'file', parent: 'F2', rev: 'r1', body: '# 午睡の手順\n\n午睡のときは 5分ごとに 呼吸を確かめます。' },
    { id: 'D2', name: '二段目', type: 'folder', parent: 'F2', rev: '1' },
    { id: 'D3', name: '三段目', type: 'folder', parent: 'D2', rev: '1' },
    { id: 'D4', name: '四段目', type: 'folder', parent: 'D3', rev: '1' },
    { id: 'z1', name: '深いところ.txt', type: 'file', parent: 'D4', rev: 'r1', body: 'ここは深すぎて読まれない' },
  ];
}
export interface Mock {
  url: string; close(): Promise<void>;
  google: MockNode[]; microsoft: MockNode[];
  /** いま有効な更新用トークン（provider ごと） */
  refresh: Record<string, string>; revoked: string[]; hits: string[];
  /** 更新用トークンを止める（つなぎ直しが要る状態にする） */
  breakRefresh(provider: 'google' | 'microsoft'): void;
  /** 配ったアクセストークンを、全部 期限切れにする */
  expireAccess(): void;
}
export async function startMock(port = 0): Promise<Mock> {
  const challenges = new Map<string, { challenge: string; provider: string }>();
  const access = new Set<string>(); let seq = 0;
  const m: Mock = { url: '', close: async () => {}, google: demoTree(), microsoft: demoTree(), refresh: { google: 'mock-google-refresh-SECRET', microsoft: 'mock-ms-refresh-SECRET-0' }, revoked: [], hits: [],
    breakRefresh(p) { m.refresh[p] = `broken-${++seq}`; access.clear(); }, expireAccess() { access.clear(); } };
  const send = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    const buf = body instanceof Uint8Array ? Buffer.from(body) : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    res.writeHead(status, { 'content-type': body instanceof Uint8Array ? 'application/octet-stream' : 'application/json', 'content-length': String(buf.length), ...headers }); res.end(buf);
  };
  const readBody = (req: IncomingMessage) => new Promise<string>((ok) => { const parts: Buffer[] = []; req.on('data', (d) => parts.push(d)); req.on('end', () => ok(Buffer.concat(parts).toString('utf8'))); });
  const authed = (req: IncomingMessage) => { const t = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]; return !!t && access.has(t); };
  const server = createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://mock'); const path = u.pathname; const q = u.searchParams;
    m.hits.push(`${req.method} ${path}`);
    try {
      // --- 同意の画面（にせ物は、すぐに「はい」と答えて戻す） ---
      if (path === '/o/oauth2/v2/auth' || path === '/common/oauth2/v2.0/authorize') {
        const provider = path.startsWith('/o/') ? 'google' : 'microsoft';
        if (q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge') || !q.get('state') || !q.get('client_id')) return send(res, 400, { error: 'invalid_request' });
        if (provider === 'google' && (q.get('access_type') !== 'offline' || q.get('scope') !== 'https://www.googleapis.com/auth/drive.readonly')) return send(res, 400, { error: 'invalid_scope' });
        if (provider === 'microsoft' && q.get('scope') !== 'Files.Read.All offline_access') return send(res, 400, { error: 'invalid_scope' });
        const code = `code-${++seq}`; challenges.set(code, { challenge: q.get('code_challenge')!, provider });
        const back = new URL(q.get('redirect_uri')!); back.searchParams.set('code', code); back.searchParams.set('state', q.get('state')!);
        return send(res, 302, '', { location: back.toString() });
      }
      // --- トークンの窓口 ---
      if (req.method === 'POST' && (path === '/token' || path === '/common/oauth2/v2.0/token')) {
        const provider = path === '/token' ? 'google' : 'microsoft'; const f = new URLSearchParams(await readBody(req));
        if (f.get('client_id') !== 'test-client' || f.get('client_secret') !== 'test-client-secret') return send(res, 401, { error: 'invalid_client' });
        if (f.get('grant_type') === 'authorization_code') {
          const c = challenges.get(f.get('code') ?? ''); challenges.delete(f.get('code') ?? '');
          const ok = c && c.provider === provider && createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') === c.challenge && /\/api\/connect\/(google|microsoft)\/callback$/.test(f.get('redirect_uri') ?? '');
          if (!ok) return send(res, 400, { error: 'invalid_grant' });
          if (m.refresh[provider]!.startsWith('broken')) m.refresh[provider] = `mock-${provider}-refresh-SECRET-${++seq}`;
        } else if (f.get('grant_type') === 'refresh_token') {
          if (f.get('refresh_token') !== m.refresh[provider]) return send(res, 400, { error: 'invalid_grant' });
          // Microsoft は、更新用トークンを取りかえてくる
          if (provider === 'microsoft') m.refresh.microsoft = `mock-ms-refresh-SECRET-${++seq}`;
        } else return send(res, 400, { error: 'unsupported_grant_type' });
        const at = `at-${provider}-${++seq}`; access.add(at);
        return send(res, 200, { access_token: at, expires_in: 3600, token_type: 'Bearer', refresh_token: m.refresh[provider] });
      }
      if (req.method === 'POST' && path === '/revoke') { m.revoked.push(new URLSearchParams(await readBody(req)).get('token') ?? ''); return send(res, 200, {}); }
      if (path.startsWith('/dl/')) { const n = m.microsoft.find((x) => x.id === path.slice(4)); return n ? send(res, 200, bytesOf(n)) : send(res, 404, {}); }
      if (!authed(req)) return send(res, 401, { error: { code: 401 } });
      // --- Google ドライブ ---
      if (path === '/drive/v3/about') return send(res, 200, { user: { displayName: 'みほん 本部' } });
      if (path === '/drive/v3/drives') return send(res, 200, { drives: [] });
      if (path === '/drive/v3/files') {
        const parent = /^'([^']+)' in parents/.exec(q.get('q') ?? '')?.[1];
        const files = m.google.filter((n) => n.parent === parent).map((n) => ({ id: n.id, name: n.name, mimeType: G_MIME[n.type], modifiedTime: n.type === 'file' ? '2026-04-01T00:00:00Z' : n.rev, ...(n.type === 'file' ? { size: String(bytesOf(n).length), md5Checksum: n.rev } : {}) }));
        return send(res, 200, { files });
      }
      let mm = /^\/drive\/v3\/files\/([^/]+)(\/export)?$/.exec(path);
      if (mm) {
        const n = m.google.find((x) => x.id === mm![1]) ?? (mm[1] === 'root' ? { id: 'root', name: 'マイドライブ', type: 'folder' as NodeType, parent: '', rev: '1' } : undefined);
        if (!n) return send(res, 404, { error: { code: 404 } });
        if (mm[2]) return n.type === 'gdoc' || n.type === 'gsheet' ? send(res, 200, bytesOf(n)) : send(res, 403, { error: { code: 403 } });
        if (q.get('alt') === 'media') return n.type === 'file' ? send(res, 200, bytesOf(n)) : send(res, 403, { error: { code: 403 } });
        return send(res, 200, { id: n.id, name: n.name, mimeType: G_MIME[n.type] });
      }
      // --- Microsoft Graph（OneDrive） ---
      const item = (n: MockNode) => ({ id: n.id, name: n.name, parentReference: { driveId: 'drv1' }, lastModifiedDateTime: '2026-04-01T00:00:00Z', cTag: n.rev, ...(n.type === 'folder' ? { folder: { childCount: 1 } } : { file: { mimeType: 'x' }, size: bytesOf(n).length }) });
      if (path === '/v1.0/me/drive') return send(res, 200, { driveType: 'business', owner: { user: { displayName: 'みほん 園長' } } });
      if (path === '/v1.0/me/drive/root/children') return send(res, 200, { value: m.microsoft.filter((n) => n.parent === 'root').map(item) });
      mm = /^\/v1\.0\/drives\/drv1\/items\/([^/]+)(\/children|\/content)?$/.exec(path);
      if (mm) {
        const n = m.microsoft.find((x) => x.id === mm![1]); if (!n) return send(res, 404, { error: { code: 'itemNotFound' } });
        if (mm[2] === '/children') return send(res, 200, { value: m.microsoft.filter((x) => x.parent === n.id).map(item) });
        if (mm[2] === '/content') return send(res, 302, '', { location: `/dl/${n.id}` });
        return send(res, 200, item(n));
      }
      return send(res, 404, { error: 'not found' });
    } catch { return send(res, 500, { error: 'mock failed' }); }
  });
  await new Promise<void>((ok) => server.listen(port, '127.0.0.1', ok));
  m.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  m.close = () => new Promise<void>((ok) => { server.closeAllConnections?.(); server.close(() => ok()); });
  return m;
}
/* MOCK-END */

let db: Db; let app: ReturnType<typeof createApp>; let mock: Mock;
const deps = () => ({ db, ai: fakeAi(), now: () => new Date() });
const jars = new Map<string, string>();
const ENV_KEYS = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'MS_CLIENT_ID', 'MS_CLIENT_SECRET', 'CONNECT_KEY', 'APP_BASE_URL', 'GOOGLE_OAUTH_BASE', 'GOOGLE_TOKEN_BASE', 'GOOGLE_API_BASE', 'MS_LOGIN_BASE', 'MS_GRAPH_BASE', 'DB_HOST'];
const savedEnv: Record<string, string | undefined> = {};

async function call(who: string | null, method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
  const h: Record<string, string> = { 'x-hoiku': '1', ...extra }; if (who) h.cookie = [jars.get(who)!, extra.cookie].filter(Boolean).join('; ');
  if (body !== undefined) h['content-type'] = 'application/json';
  return app.request(path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
const json = async (who: string, method: string, path: string, body?: unknown) => { const r = await call(who, method, path, body); return { status: r.status, body: await r.json().catch(() => null) as any }; };
async function login(name: string, loginId: string, orgCode = 'mihon') {
  const r = await call(null, 'POST', '/api/login', { orgCode, loginId, password: DEMO_PASSWORD });
  assert.equal(r.status, 200); jars.set(name, r.headers.get('set-cookie')!.split(';')[0]!);
}
async function upload(who: string, path: string, name: string, content: string | Uint8Array) {
  const fd = new FormData(); fd.append('file', new File([typeof content === 'string' ? content : Buffer.from(content)], name));
  const r = await app.request(path, { method: 'POST', headers: { 'x-hoiku': '1', cookie: jars.get(who)! }, body: fd });
  return { status: r.status, body: await r.json().catch(() => null) as any };
}
/** つなぐ流れを最後まで：始める → にせの同意画面 → 戻ってくる。戻り先（/connect?…）を返す。 */
async function startFlow(who: string, provider: string, body: unknown = {}) {
  const r = await call(who, 'POST', `/api/connect/${provider}/start`, body);
  const nonce = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
  return { status: r.status, body: await r.json().catch(() => null) as any, nonce };
}
async function consent(url: string) {
  const r = await fetch(url, { redirect: 'manual' }); assert.equal(r.status, 302, 'にせの同意画面が受け付ける');
  const back = new URL(r.headers.get('location')!); assert.equal(back.origin, 'http://app.test');
  return back;
}
async function connect(who: string, provider: string, body: unknown = {}): Promise<string> {
  const s = await startFlow(who, provider, body); assert.equal(s.status, 200);
  const back = await consent(s.body.url);
  const r = await call(who, 'GET', back.pathname + back.search, undefined, { cookie: s.nonce });
  assert.equal(r.status, 302);
  const loc = r.headers.get('location')!; assert.match(loc, /^\/connect\?ok=[0-9a-f-]{36}$/, loc);
  return loc.split('=')[1]!;
}
const conns = async (who: string) => (await json(who, 'GET', '/api/connect')).body.connections as any[];
const countOf = (s: any) => s.counts;
const byName = (s: any, part: string) => (s.items as any[]).find((i) => i.name.includes(part));
const chunksText = async (who: string, id: string) => ((await json(who, 'GET', `/api/materials/${id}`)).body.chunks as any[]).map((c) => c.body).join('\n');

before(async () => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  mock = await startMock();
  Object.assign(process.env, { GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-client-secret', MS_CLIENT_ID: 'test-client', MS_CLIENT_SECRET: 'test-client-secret',
    CONNECT_KEY: randomBytes(32).toString('base64'), APP_BASE_URL: 'http://app.test',
    GOOGLE_OAUTH_BASE: mock.url, GOOGLE_TOKEN_BASE: mock.url, GOOGLE_API_BASE: mock.url, MS_LOGIN_BASE: mock.url, MS_GRAPH_BASE: mock.url });
  delete process.env.DB_HOST;
  db = await openDb({ dataDir: ':memory:' });
  await seedDemo(db, fakeAi());
  const o = await db.one(`insert into orgs (code, name) values ('betsu', 'べつの法人（テスト）') returning id`);
  await db.q(`insert into users (org_id, login_id, name, role, pw_hash, must_change) values ($1, 'honbu', 'べつの 本部', 'hq', $2, false)`, [o.id, await hashPassword(DEMO_PASSWORD)]);
  app = createApp(deps());
  for (const u of ['hana', 'encho', 'shunin', 'encho2', 'sora', 'honbu']) await login(u, u);
  await login('betsu', 'honbu', 'betsu');
});
after(async () => {
  await db.close(); await mock.close();
  for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
});

let gid = ''; let mid = '';

test('設定がない保存先は「使えない」と出て、つなぎ始められない', async () => {
  const keep = process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_ID;
  try {
    const d = (await json('honbu', 'GET', '/api/connect')).body;
    assert.equal(d.providers.find((p: any) => p.id === 'google').available, false);
    assert.equal(d.providers.find((p: any) => p.id === 'microsoft').available, true);
    const s = await startFlow('honbu', 'google'); assert.equal(s.status, 409); assert.equal(s.body.error.code, 'NOT_CONFIGURED');
  } finally { process.env.GOOGLE_CLIENT_ID = keep; }
  // 本物の DB で動かすときは、暗号化の鍵（CONNECT_KEY）がなければ使えない
  const key = process.env.CONNECT_KEY; delete process.env.CONNECT_KEY; process.env.DB_HOST = 'db.example.internal';
  try {
    assert.ok((await json('honbu', 'GET', '/api/connect')).body.providers.every((p: any) => !p.available));
    assert.equal((await startFlow('honbu', 'microsoft')).status, 409);
  } finally { process.env.CONNECT_KEY = key; delete process.env.DB_HOST; }
  assert.equal((await startFlow('honbu', 'dropbox')).status, 404);
});

test('保育士は、連携を見ることも つなぐこともできない', async () => {
  assert.equal((await json('hana', 'GET', '/api/connect')).status, 403);
  assert.equal((await startFlow('hana', 'google')).status, 403);
});

test('戻ってきたときの合言葉（state）がちがえば、つながない', async () => {
  const s = await startFlow('honbu', 'google'); assert.equal(s.status, 200);
  const back = await consent(s.body.url);
  // 合言葉を書きかえた
  const wrong = new URL(back); wrong.searchParams.set('state', 'wrong-state');
  let r = await call('honbu', 'GET', wrong.pathname + wrong.search, undefined, { cookie: s.nonce });
  assert.equal(r.status, 302); assert.equal(r.headers.get('location'), '/connect?e=state');
  // 合言葉は合っているが、別の人が持ってきた
  r = await call('encho', 'GET', back.pathname + back.search, undefined, { cookie: s.nonce });
  assert.equal(r.headers.get('location'), '/connect?e=state');
  // 合言葉は合っているが、始めたブラウザの目印（Cookie）がない
  r = await call('honbu', 'GET', back.pathname + back.search);
  assert.equal(r.headers.get('location'), '/connect?e=state');
  // 一度使った合言葉は、もう使えない
  r = await call('honbu', 'GET', back.pathname + back.search, undefined, { cookie: s.nonce });
  assert.equal(r.headers.get('location'), '/connect?e=state');
  assert.equal((await db.q('select id from connections')).length, 0);
  // 同意画面で「いいえ」を選んだとき
  const s2 = await startFlow('honbu', 'google'); const st = new URL(s2.body.url).searchParams.get('state')!;
  r = await call('honbu', 'GET', `/api/connect/google/callback?error=access_denied&state=${st}`, undefined, { cookie: s2.nonce });
  assert.equal(r.headers.get('location'), '/connect?e=denied');
  assert.equal((await db.q('select id from connections')).length, 0);
});

test('つなぐと、更新用トークンは暗号化して置かれ、どこにも平文で出てこない', async () => {
  gid = await connect('honbu', 'google');
  const rows = await db.q('select * from connections');
  assert.equal(rows.length, 1);
  const raw = JSON.stringify(rows);
  assert.ok(!raw.includes(mock.refresh.google!), 'DB の行に、更新用トークンがそのまま入っていない');
  assert.match(rows[0].token_enc, /^v1\./);
  assert.equal((await db.q('select 1 from connect_states')).length, 0, '使い終わった合言葉は残さない');
  const res = await call('honbu', 'GET', '/api/connect'); const text = await res.text();
  assert.ok(!/token|SECRET|at-google/i.test(text), '画面への答えにトークンを入れない');
  const c = JSON.parse(text).connections[0];
  assert.equal(c.id, gid); assert.equal(c.scope, '本部'); assert.equal(c.mine, true); assert.match(c.label, /Google ドライブ/);
  assert.ok(!raw.includes('@'), 'メールアドレスは置かない');
  assert.equal((await db.q(`select 1 from audit_log where action = 'connect_create' and target = $1`, [gid])).length, 1);
});

test('ほかの法人・ほかの園からは、連携が見えない（404）', async () => {
  assert.equal((await conns('betsu')).length, 0);
  for (const who of ['betsu', 'encho']) {
    assert.equal((await json(who, 'GET', `/api/connect/${gid}/folders`)).status, 404, who);
    assert.equal((await json(who, 'PUT', `/api/connect/${gid}`, { kind: '方針' })).status, 404, who);
    assert.equal((await json(who, 'POST', `/api/connect/${gid}/sync`)).status, 404, who);
    assert.equal((await json(who, 'DELETE', `/api/connect/${gid}`)).status, 404, who);
    assert.equal((await startFlow(who, 'google', { reconnect: gid })).status, 404, who);
  }
  assert.equal((await conns('encho')).length, 0);
  assert.equal((await db.q('select id from connections')).length, 1);
});

test('フォルダをたどって えらぶ。名前は保存先に聞いたものを使う', async () => {
  assert.equal((await json('honbu', 'POST', `/api/connect/${gid}/sync`)).status, 400, 'フォルダをえらぶ前は取り込めない');
  const top = (await json('honbu', 'GET', `/api/connect/${gid}/folders`)).body;
  assert.deepEqual(top.folders.map((f: any) => f.id), ['root', '@shared', '@drives']);
  const root = (await json('honbu', 'GET', `/api/connect/${gid}/folders?parent=root`)).body;
  assert.deepEqual(root.folders.map((f: any) => f.name), ['園の資料', 'わたしの写真']);
  assert.equal((await json('honbu', 'GET', `/api/connect/${gid}/folders?parent=${encodeURIComponent("x' or '1")}`)).status, 404, 'おかしな id は保存先に送らない');
  assert.equal((await json('honbu', 'PUT', `/api/connect/${gid}`, { folderId: 'nope' })).status, 404);
  const r = await json('honbu', 'PUT', `/api/connect/${gid}`, { folderId: 'F1', folderName: 'にせの名前', kind: '', fiscalYear: 2026, nurseryId: '', audience: 'leaders' });
  assert.equal(r.status, 200);
  assert.equal(r.body.connection.folderName, '園の資料'); assert.equal(r.body.connection.audience, 'leaders'); assert.equal(r.body.connection.fiscalYear, 2026);
  assert.equal((await db.q(`select 1 from audit_log where action = 'connect_folder' and target = $1`, [gid])).length, 1);
});

test('取り込み：読める物は資料になり、読めない物は理由つきで とばす。二度目は「変わりなし」', async () => {
  const r = await json('honbu', 'POST', `/api/connect/${gid}/sync`); assert.equal(r.status, 200);
  const s = r.body.summary;
  assert.equal(countOf(s).added, 4, JSON.stringify(s.items)); assert.equal(countOf(s).failed, 0);
  assert.equal(byName(s, '避難訓練').result, 'added'); assert.equal(byName(s, 'おたよりの決まり.docx').result, 'added'); assert.equal(byName(s, '行事の担当表.xlsx').result, 'added');
  assert.equal(byName(s, 'マニュアル/午睡の手順.md').result, 'added');
  assert.equal(byName(s, '集合写真').result, 'skipped'); assert.match(byName(s, '集合写真').reason, /読み取れません/);
  assert.equal(byName(s, '説明会スライド').result, 'skipped');
  assert.equal(byName(s, '四段目').result, 'skipped'); assert.match(byName(s, '四段目').reason, /深すぎる/);
  const mats = (await json('honbu', 'GET', '/api/materials')).body.materials as any[];
  const a = mats.find((m) => m.title === '避難訓練の計画'); assert.ok(a);
  assert.equal(a.audience, 'leaders'); assert.equal(a.fiscal_year, 2026); assert.equal(a.nursery_id, null); assert.equal(a.kind, '年間計画');
  assert.match(await chunksText('honbu', mats.find((m) => m.title === 'おたよりの決まり').id), /毎月25日/);
  assert.match(await chunksText('honbu', mats.find((m) => m.title === '行事の担当表').id), /夏まつり/);
  assert.ok(!(await json('hana', 'GET', '/api/materials')).body.materials.some((m: any) => m.title === '避難訓練の計画'), '見せる範囲（園長・主任まで）を守る');
  assert.ok(!mats.some((m) => m.title === '深いところ'));
  // 二度目
  const s2 = (await json('honbu', 'POST', `/api/connect/${gid}/sync`)).body.summary;
  assert.equal(countOf(s2).added, 0); assert.equal(countOf(s2).unchanged, 4); assert.equal(countOf(s2).updated, 0);
  assert.equal(((await json('honbu', 'GET', '/api/materials')).body.materials as any[]).filter((m) => m.title === '避難訓練の計画').length, 1, '同じ物を二重に取り込まない');
  const c = (await conns('honbu'))[0]; assert.ok(c.lastSyncAt); assert.equal(c.materialCount, 4); assert.equal(c.lastSync.counts.unchanged, 4);
  assert.ok((await db.q(`select 1 from audit_log where action = 'connect_sync' and target = $1`, [gid])).length >= 2);
});

test('変わったファイルは、同じ資料のまま中身が入れかわる（さがす言葉も新しくなる）', async () => {
  const before = ((await json('honbu', 'GET', '/api/materials')).body.materials as any[]).find((m) => m.title === '避難訓練の計画');
  const n = mock.google.find((x) => x.id === 'a1')!; n.rev = 'r2'; n.body = '避難訓練の計画（変更）\n今年度の避難訓練は 9月3日 に変わりました。集合場所は ホール です。';
  const s = (await json('honbu', 'POST', `/api/connect/${gid}/sync`)).body.summary;
  assert.equal(countOf(s).updated, 1); assert.equal(countOf(s).unchanged, 3); assert.equal(countOf(s).added, 0);
  assert.equal(byName(s, '避難訓練').materialId, before.id, '資料の id は変わらない');
  const text = await chunksText('honbu', before.id);
  assert.match(text, /9月3日/); assert.ok(!text.includes('6月12日'));
  const me = { ...(await db.one(`select u.id, u.org_id as "orgId", u.role, u.nursery_id as "nurseryId" from users u join orgs o on o.id = u.org_id where o.code = 'mihon' and u.login_id = 'honbu'`)) } as any;
  const hits = await search(db, fakeAi(), me, '避難訓練 集合場所 ホール', { fiscalYear: 2026 });
  assert.ok(hits.some((h) => h.materialId === before.id && h.body.includes('ホール')), '新しい中身でさがせる');
  assert.ok(!hits.some((h) => h.body.includes('園庭です')), '古い中身は残っていない');
});

test('読めない中身に変わったときは、前の中身を残して知らせる', async () => {
  const g = mock.google.find((x) => x.id === 'g1')!; const keepBody = g.body, keepRev = g.rev; g.rev = '2026-05-01T00:00:00Z'; g.body = 'これは Word のファイルではない';
  const s = (await json('honbu', 'POST', `/api/connect/${gid}/sync`)).body.summary;
  assert.equal(byName(s, 'おたよりの決まり').result, 'failed'); assert.match(byName(s, 'おたよりの決まり').reason, /そのまま残して/);
  assert.match(await chunksText('honbu', byName(s, 'おたよりの決まり').materialId), /毎月25日/);
  g.body = keepBody; g.rev = keepRev;
});

test('保存先から なくなったファイルは、消さずに印を付ける。残すかどうかは人が決める', async () => {
  mock.google = mock.google.filter((x) => x.id !== 'b1');
  const s = (await json('honbu', 'POST', `/api/connect/${gid}/sync`)).body.summary;
  assert.equal(countOf(s).missing, 1); const item = (s.items as any[]).find((i) => i.result === 'missing'); assert.equal(item.name, '午睡の手順');
  const m = (await json('honbu', 'GET', `/api/materials/${item.materialId}`)); assert.equal(m.status, 200, '資料は消えていない');
  assert.match(await chunksText('honbu', item.materialId), /5分ごと/);
  const row = await db.one('select source_missing, note from materials where id = $1', [item.materialId]);
  assert.equal(row.source_missing, true); assert.match(row.note, /なくなりました/);
  assert.deepEqual((await conns('honbu'))[0].missing, [{ id: item.materialId, title: '午睡の手順' }]);
  // 「このまま残す」と決めると、連携から外れて ふつうの資料になる
  assert.equal((await json('betsu', 'POST', `/api/connect/${gid}/keep`, { materialId: item.materialId })).status, 404);
  assert.equal((await json('honbu', 'POST', `/api/connect/${gid}/keep`, { materialId: item.materialId })).status, 200);
  assert.equal((await conns('honbu'))[0].missing.length, 0);
  const s2 = (await json('honbu', 'POST', `/api/connect/${gid}/sync`)).body.summary; assert.equal(countOf(s2).missing, 0);
  assert.equal((await json('honbu', 'GET', `/api/materials/${item.materialId}`)).status, 200);
});

test('園長がつなぐと、自分の園の資料として取り込まれる（OneDrive）', async () => {
  mid = await connect('encho', 'microsoft');
  const first = mock.refresh.microsoft!;
  const c = (await conns('encho'))[0]; assert.equal(c.id, mid); assert.equal(c.scope, 'みほん第一保育園'); assert.match(c.label, /OneDrive/);
  const n1 = c.ownerNurseryId; assert.ok(n1); assert.equal(c.nurseryId, n1);
  const root = (await json('encho', 'GET', `/api/connect/${mid}/folders`)).body;
  const f1 = root.folders.find((f: any) => f.name === '園の資料'); assert.equal(f1.id, 'drv1:F1');
  const n2 = (await db.one(`select id from nurseries where name = 'みほん第二保育園'`)).id;
  // 園の連携では、ほかの園・法人全体・本部だけ には できない
  assert.equal((await json('encho', 'PUT', `/api/connect/${mid}`, { folderId: f1.id, audience: 'hq' })).status, 403);
  const put = await json('encho', 'PUT', `/api/connect/${mid}`, { folderId: f1.id, nurseryId: n2, audience: 'all', kind: 'マニュアル' });
  assert.equal(put.status, 200); assert.equal(put.body.connection.nurseryId, n1); assert.equal(put.body.connection.folderName, '園の資料');
  const s = (await json('encho', 'POST', `/api/connect/${mid}/sync`)).body.summary;
  assert.equal(countOf(s).added, 2, JSON.stringify(s.items));   // txt と md（OneDrive のにせ物では、Google の書類は ただの読めないファイル）
  const rows = await db.q('select nursery_id, audience, kind, created_by from materials where connection_id = $1', [mid]);
  assert.ok(rows.length >= 2 && rows.every((r) => r.nursery_id === n1 && r.audience === 'all' && r.kind === 'マニュアル'));
  assert.ok((await json('hana', 'GET', '/api/materials')).body.materials.some((m: any) => m.title === '午睡の手順' && m.nursery === 'みほん第一保育園'), '同じ園の保育士は見られる');
  assert.ok(!(await json('sora', 'GET', '/api/materials')).body.materials.some((m: any) => m.title === '午睡の手順'), 'ほかの園の保育士には見えない');
  assert.ok(mock.hits.some((h) => h.startsWith('GET /dl/')), 'ダウンロードの転送をたどった');
  // Microsoft が取りかえた更新用トークンを、暗号化して置きなおしている
  mock.expireAccess();
  const s2 = await json('encho', 'POST', `/api/connect/${mid}/sync`); assert.equal(s2.status, 200); assert.equal(countOf(s2.body.summary).unchanged, 2);
  assert.notEqual(mock.refresh.microsoft, first, 'アクセストークンが切れたら、更新用トークンで取り直す');
  mock.expireAccess();
  assert.equal((await json('encho', 'POST', `/api/connect/${mid}/sync`)).status, 200, '取りかえられた更新用トークンで、次も動く');
  const raw = JSON.stringify(await db.q('select * from connections')); assert.ok(!raw.includes('mock-ms-refresh-SECRET'));
  // 同じ園の主任：見える・取り込める。でも、つないだ人のフォルダは たどれない
  const sh = (await conns('shunin')); assert.equal(sh.length, 1); assert.equal(sh[0].mine, false);
  assert.equal((await json('shunin', 'GET', `/api/connect/${mid}/folders`)).status, 403);
  assert.equal((await json('shunin', 'PUT', `/api/connect/${mid}`, { folderId: 'drv1:F9' })).status, 403);
  assert.equal((await json('shunin', 'POST', `/api/connect/${mid}/sync`)).status, 200);
  // ほかの園の園長には見えない。本部には見える
  assert.equal((await json('encho2', 'POST', `/api/connect/${mid}/sync`)).status, 404);
  assert.equal((await conns('honbu')).length, 2);
});

test('資料の入れかえ：できる人だけ。id は そのまま。読めないファイルなら前の中身を残す', async () => {
  const mats = (await json('honbu', 'GET', '/api/materials')).body.materials as any[];
  const corp = mats.find((m) => m.nursery_id === null && m.audience === 'all' && !m.title.includes('避難訓練の計画'));
  const n1mat = mats.find((m) => m.nursery === 'みほん第一保育園' && m.audience === 'all');
  assert.ok(corp && n1mat);
  const r = await upload('honbu', `/api/materials/${corp.id}/replace`, '新しい方針.txt', '入れかえた後の中身です。プールあそびは 7月から 始めます。');
  assert.equal(r.status, 200); assert.equal(r.body.material.id, corp.id); assert.equal(r.body.material.status, 'ready'); assert.ok(r.body.material.chunkCount >= 1);
  assert.match(await chunksText('honbu', corp.id), /プールあそび/);
  assert.equal((await json('honbu', 'GET', `/api/materials/${corp.id}`)).body.material.title, corp.title, '名前は変えない');
  assert.equal((await upload('hana', `/api/materials/${n1mat.id}/replace`, 'x.txt', 'だめ')).status, 403, '保育士はできない');
  assert.equal((await upload('encho', `/api/materials/${corp.id}/replace`, 'x.txt', 'だめ')).status, 403, '園長は、法人全体の資料を入れかえられない');
  assert.equal((await upload('encho2', `/api/materials/${n1mat.id}/replace`, 'x.txt', 'だめ')).status, 404, 'ほかの園の資料は見えない');
  assert.equal((await upload('betsu', `/api/materials/${corp.id}/replace`, 'x.txt', 'だめ')).status, 404, 'ほかの法人の資料は見えない');
  assert.equal((await upload('encho', `/api/materials/${n1mat.id}/replace`, '園の資料.txt', '園長が入れかえました。おひるねは 12時半から。')).status, 200);
  assert.equal((await upload('honbu', `/api/materials/${corp.id}/replace`, 'x.exe', 'だめ')).status, 400);
  const bad = await upload('honbu', `/api/materials/${corp.id}/replace`, 'こわれた.docx', 'Word ではない'); assert.equal(bad.status, 400);
  assert.match(bad.body.error.message, /そのまま残して/);
  assert.match(await chunksText('honbu', corp.id), /プールあそび/);
  const noHeader = await app.request(`/api/materials/${corp.id}/replace`, { method: 'POST', headers: { cookie: jars.get('honbu')! }, body: new FormData() });
  assert.equal(noHeader.status, 403, '目印のない書きこみは断る');
});

test('つながりが切れたら「もう一度つなぐ」。同じ連携のまま直る', async () => {
  mock.breakRefresh('google');
  const r = await json('honbu', 'POST', `/api/connect/${gid}/sync`); assert.equal(r.status, 409); assert.equal(r.body.error.code, 'RECONNECT');
  assert.equal((await conns('honbu')).find((c) => c.id === gid).needsReconnect, true);
  const again = await connect('honbu', 'google', { reconnect: gid }); assert.equal(again, gid);
  const c = (await conns('honbu')).find((x) => x.id === gid); assert.equal(c.needsReconnect, false); assert.equal(c.folderName, '園の資料');
  assert.equal((await json('honbu', 'POST', `/api/connect/${gid}/sync`)).status, 200);
  assert.equal((await db.q('select id from connections')).length, 2);
});

test('自動の見回り：24 時間 取り込んでいない連携だけを取り込む。取り込み中の連携は、二重に動かさない', async () => {
  assert.equal(await syncDue(deps()), 0, '取り込んだばかりなら何もしない');
  await db.q(`update connections set last_sync_at = now() - interval '2 days' where id = $1`, [gid]);
  mock.google.push({ id: 'n9', name: '新しく置いた資料.txt', type: 'file', parent: 'F1', rev: 'r1', body: '見回りで見つかる資料。うんどうかいは 10月10日 です。' });
  assert.equal(await syncDue(deps()), 1);
  const c = (await conns('honbu')).find((x) => x.id === gid); assert.equal(c.lastSync.by, 'auto'); assert.equal(c.lastSync.counts.added, 1);
  await db.q(`update connections set sync_started_at = now(), last_sync_at = now() - interval '2 days' where id = $1`, [gid]);
  const r = await json('honbu', 'POST', `/api/connect/${gid}/sync`); assert.equal(r.status, 409); assert.equal(r.body.error.code, 'SYNC_BUSY');
  assert.equal(await syncDue(deps()), 0);
  await db.q('update connections set sync_started_at = null where id = $1', [gid]);
});

test('連携をやめると、鍵は消える。取り込んだ資料は残る', async () => {
  const before = (await db.q('select id from materials where connection_id = $1', [gid])).map((r) => r.id);
  assert.ok(before.length >= 3);
  const current = mock.refresh.google!;
  assert.equal((await json('shunin', 'DELETE', `/api/connect/${gid}`)).status, 404, '園の主任は、本部の連携をやめられない');
  assert.equal((await json('honbu', 'DELETE', `/api/connect/${gid}`)).status, 200);
  assert.deepEqual(mock.revoked, [current], '保存先の側でも鍵を止める');
  assert.equal((await db.q('select id from connections where id = $1', [gid])).length, 0);
  assert.equal((await db.q('select id from materials where id = any($1::uuid[])', [before])).length, before.length);
  assert.equal((await json('honbu', 'POST', `/api/connect/${gid}/sync`)).status, 404);
  for (const a of ['connect_delete', 'connect_reconnect', 'connect_folder', 'connect_sync', 'connect_create', 'material_replace']) assert.ok((await db.q('select 1 from audit_log where action = $1', [a])).length >= 1, a);
  const log = JSON.stringify(await db.q(`select detail from audit_log where action like 'connect%'`)); assert.ok(!/SECRET|at-google|at-microsoft/.test(log));
});
