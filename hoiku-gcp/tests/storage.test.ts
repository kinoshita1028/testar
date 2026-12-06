// 保存先（Google ドライブ／OneDrive への読み書き）の確かめ。
// Google と Microsoft の役をする にせのサーバー（この機械の中だけ）を立てて動かす。本物のアカウントでは確かめていない。
//   node --test tests/storage.test.ts
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';
import { openDb, type Db } from '../server/db.ts';
import { fakeAi } from '../server/ai.ts';
import { createApp } from '../server/app.ts';
import { hashPassword } from '../server/auth.ts';
import { storeFor, builtinStore, storageInfo, getJson, putJson, type Store } from '../server/storage.ts';
import { putSafe, copyPath, aiFoldersFor, STD_FOLDERS, type DriveStore } from '../server/storage_drive.ts';
import { seedDemo, DEMO_PASSWORD } from '../tools/seed.ts';
import { startMock, G_SCOPE, MS_SCOPE, type Mock } from './helpers/drive_mock.ts';

/* ---------- 下ごしらえ ---------- */
let db: Db; let app: ReturnType<typeof createApp>; let mock: Mock; let orgA = ''; let orgB = '';
const jars = new Map<string, string>();
const ENV_KEYS = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'MS_CLIENT_ID', 'MS_CLIENT_SECRET', 'CONNECT_KEY', 'APP_BASE_URL', 'GOOGLE_OAUTH_BASE', 'GOOGLE_TOKEN_BASE', 'GOOGLE_API_BASE', 'MS_LOGIN_BASE', 'MS_GRAPH_BASE', 'DB_HOST'];
const savedEnv: Record<string, string | undefined> = {};
const enc = (s: string) => new TextEncoder().encode(s); const dec = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : null);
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
/** つなぐ流れを最後まで（始める → にせの同意画面 → 戻る）。連携の id を返す */
async function connect(who: string, provider: string, body: unknown): Promise<string> {
  const s = await call(who, 'POST', `/api/connect/${provider}/start`, body); assert.equal(s.status, 200);
  const nonce = (s.headers.get('set-cookie') ?? '').split(';')[0]!;
  const r1 = await fetch((await s.json() as any).url, { redirect: 'manual' }); assert.equal(r1.status, 302, 'にせの同意画面が受け付ける（許可の範囲が合っている）');
  const back = new URL(r1.headers.get('location')!);
  const r = await call(who, 'GET', back.pathname + back.search, undefined, { cookie: nonce });
  const loc = r.headers.get('location')!; assert.match(loc, /^\/connect\?ok=[0-9a-f-]{36}$/, loc);
  return loc.split('=')[1]!;
}
const gLive = () => mock.google.filter((n) => !n.trashed);
const gChild = (parent: string, name: string) => gLive().filter((n) => n.parent === parent && n.name === name);
const upload = async (who: string, path: string, name: string, bytes: Uint8Array) => {
  const fd = new FormData(); fd.append('file', new File([Buffer.from(bytes)], name));
  const r = await app.request(path, { method: 'POST', headers: { 'x-hoiku': '1', cookie: jars.get(who)! }, body: fd });
  return { status: r.status, body: await r.json().catch(() => null) as any };
};

before(async () => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  mock = await startMock();
  Object.assign(process.env, { GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-client-secret', MS_CLIENT_ID: 'test-client', MS_CLIENT_SECRET: 'test-client-secret',
    CONNECT_KEY: randomBytes(32).toString('base64'), APP_BASE_URL: 'http://app.test',
    GOOGLE_OAUTH_BASE: mock.url, GOOGLE_TOKEN_BASE: mock.url, GOOGLE_API_BASE: mock.url, MS_LOGIN_BASE: mock.url, MS_GRAPH_BASE: mock.url });
  delete process.env.DB_HOST;
  db = await openDb({ dataDir: ':memory:' });
  await seedDemo(db, fakeAi());
  orgA = (await db.one(`select id from orgs where code = 'mihon'`)).id;
  orgB = (await db.one(`insert into orgs (code, name) values ('betsu3', 'べつの法人（テスト）') returning id`)).id;
  await db.q(`insert into users (org_id, login_id, name, role, pw_hash, must_change) values ($1, 'honbu', 'べつの 本部', 'hq', $2, false)`, [orgB, await hashPassword(DEMO_PASSWORD)]);
  app = createApp({ db, ai: fakeAi(), now: () => new Date() });
  for (const u of ['hana', 'encho', 'honbu']) await login(u, u);
  await login('betsu', 'honbu', 'betsu3');
  // 利用者が前から持っているフォルダ（このアプリが作ったものではない）
  mock.add('google', { id: 'OLD', name: '園の資料', parent: 'root', type: 'folder' });
});
after(async () => {
  await db.close(); await mock.close();
  for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
});

let gid = ''; let mid = ''; let rootA = ''; let A: DriveStore; let B: DriveStore;

test('はじめは試用モード。保存先として つなげるのは本部だけで、書き込みの許可も もらう', async () => {
  const d0 = (await json('honbu', 'GET', '/api/storage')).body;
  assert.equal(d0.storage.trial, true); assert.equal(d0.storage.kind, 'builtin'); assert.deepEqual(d0.candidates, []);
  assert.equal((await json('encho', 'GET', '/api/storage')).status, 403);
  assert.equal((await call('encho', 'POST', '/api/connect/google/start', { purpose: 'storage' })).status, 403, '園長は、保存先としては つなげない');
  gid = await connect('honbu', 'google', { purpose: 'storage' });
  assert.ok(mock.scopes.includes(`google:${G_SCOPE}`), '保存先のときは drive.file ＋ drive.readonly');
  assert.equal((await db.one('select purpose from connections where id = $1', [gid])).purpose, 'storage');
  // 取り込みの連携の一覧には出ない。保存先の候補には出る。トークンは どこにも出ない
  assert.equal((await json('honbu', 'GET', '/api/connect')).body.connections.length, 0);
  const res = await call('honbu', 'GET', '/api/storage'); const text = await res.text();
  assert.ok(!/SECRET|at-google|token_enc|refresh/i.test(text));
  const d = JSON.parse(text); assert.equal(d.candidates.length, 1); assert.equal(d.candidates[0].id, gid); assert.equal(d.candidates[0].mine, true);
  assert.equal(d.storage.trial, true, 'フォルダを決めるまでは、まだ試用モード');
});

test('「ほいくAI」を新しく作ると、中に決まったフォルダが用意されて、試用モードが終わる', async () => {
  // 利用者が前から持っているフォルダは、このアプリからは書けない（drive.file）→ やさしい言葉で断り、設定は変えない
  const no = await json('honbu', 'POST', '/api/storage/choose', { connectionId: gid, folderId: 'OLD' });
  assert.equal(no.status, 409); assert.equal(no.body.error.code, 'STORE_DENIED'); assert.match(no.body.error.message, /新しく作る/);
  assert.equal((await storageInfo(db, orgA)).trial, true);
  assert.equal((await json('betsu', 'POST', '/api/storage/choose', { connectionId: gid, create: true })).status, 404, 'ほかの法人の連携は使えない');
  assert.equal((await json('encho', 'POST', '/api/storage/choose', { connectionId: gid, create: true })).status, 403);
  const r = await json('honbu', 'POST', '/api/storage/choose', { connectionId: gid, create: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.storage.trial, false); assert.equal(r.body.storage.kind, 'gdrive'); assert.equal(r.body.storage.folderName, 'ほいくAI');
  const roots = gChild('root', 'ほいくAI'); assert.equal(roots.length, 1); rootA = roots[0]!.id;
  assert.deepEqual(gLive().filter((n) => n.parent === rootA).map((n) => n.name).sort(), [...STD_FOLDERS].sort());
  // もう一度 押しても、二重には作らない
  assert.equal((await json('honbu', 'POST', '/api/storage/choose', { connectionId: gid, create: true })).status, 200);
  assert.equal(gChild('root', 'ほいくAI').length, 1); assert.equal(gLive().filter((n) => n.parent === rootA).length, STD_FOLDERS.length);
  const me = (await json('hana', 'GET', '/api/me')).body; assert.equal(me.storage.trial, false); assert.equal(me.storage.kind, 'gdrive');
  const st = (await db.one('select settings from orgs where id = $1', [orgA])).settings.storage;
  assert.equal(st.connectionId, gid); assert.equal(st.folderId, rootA); assert.ok(!JSON.stringify(st).includes('SECRET'));
  assert.equal((await db.q(`select 1 from audit_log where action = 'storage_set' and org_id = $1`, [orgA])).length, 2);
  // 保存先として使っている連携は、やめられない
  const del = await json('honbu', 'DELETE', `/api/connect/${gid}`); assert.equal(del.status, 409); assert.equal(del.body.error.code, 'STORAGE_IN_USE');
  A = await storeFor(db, orgA) as DriveStore; assert.equal(A.kind, 'gdrive');
});

test('Google ドライブ：置く（フォルダは自動で作る）・読む・上書き・一覧・あるか・消す', async () => {
  const p1 = await A.put('相談履歴/u1/a.json', enc('{"x":1}'), 'application/json');
  assert.equal(p1.name, 'a.json'); assert.ok(p1.ref && p1.updatedAt);
  const hist = gChild(rootA, '相談履歴')[0]!; const u1 = gChild(hist.id, 'u1'); assert.equal(u1.length, 1, 'とちゅうのフォルダを作る');
  assert.equal(dec(await A.get('相談履歴/u1/a.json')), '{"x":1}');
  await Promise.all([putJson(A, '相談履歴/u1/b.json', { a: 1 }), putJson(A, '相談履歴/u1/c.json', { a: 2 }), putJson(A, '相談履歴/u9/d.json', { a: 3 })]);
  assert.equal(gChild(hist.id, 'u1').length, 1, '同時に置いても、同じフォルダを二重に作らない');
  // 上書き：同じファイルのまま中身が変わる（同じ名前が 2 つにならない）
  const p2 = await A.put('相談履歴/u1/a.json', enc('{"x":2}'), 'application/json');
  assert.equal(p2.ref, p1.ref); assert.notEqual(p2.updatedAt, p1.updatedAt); assert.equal(gChild(u1[0]!.id, 'a.json').length, 1);
  assert.deepEqual(await getJson(A, '相談履歴/u1/a.json'), { x: 2 });
  assert.equal(await A.get('相談履歴/u1/none.json'), null); assert.equal(await A.get('ない/もの.txt'), null); assert.equal(await getJson(A, 'ない/もの.json'), null);
  const list = await A.list('相談履歴/u1'); assert.deepEqual(list.map((i) => i.name).sort(), ['a.json', 'b.json', 'c.json']);
  assert.equal(list.find((i) => i.name === 'a.json')!.path, '相談履歴/u1/a.json'); assert.equal(list.find((i) => i.name === 'a.json')!.updatedAt, p2.updatedAt);
  assert.deepEqual((await A.list('相談履歴')).map((i) => [i.name, i.isDir]).sort(), [['u1', true], ['u9', true]]);
  assert.deepEqual(await A.list('ないフォルダ'), []);
  assert.equal(await A.exists('相談履歴/u1/b.json'), true); assert.equal(await A.exists('相談履歴/u1/zzz.json'), false);
  assert.equal((await A.stat('相談履歴/u1/b.json'))!.isDir, false); assert.equal(await A.stat('相談履歴/u1/zzz'), null);
  await A.remove('相談履歴/u1/b.json'); assert.equal(await A.exists('相談履歴/u1/b.json'), false);
  assert.ok(mock.google.find((n) => n.name === 'b.json')!.trashed, '消すときは、ごみ箱へ（保存先の側で戻せる）');
  await A.remove('相談履歴/u1/b.json');   // ないものを消しても、エラーにしない
  // 道の決まり
  await assert.rejects(async () => A.put('../x.txt', enc('x')), /正しくありません/);
  await assert.rejects(async () => A.get('/'), /空/);
  // 名前に「'」があっても、問い合わせが こわれない
  await A.put("資料/本部/it's メモ.txt", enc('ok')); assert.equal(dec(await A.get("資料/本部/it's メモ.txt")), 'ok');
});

test('Google 形式（ドキュメント）は Word に書き出して読む。人が置いたファイルは書きかえない', async () => {
  const shiryo = gChild(rootA, '資料')[0]!;
  mock.add('google', { name: 'おたよりの決まり', parent: shiryo.id, type: 'gdoc', body: enc('DOCX-BYTES') });
  mock.add('google', { name: '人が置いた手順.txt', parent: shiryo.id, body: enc('午睡のときは 5分ごとに 呼吸を確かめます。') });
  assert.ok((await A.list('資料')).some((i) => i.name === 'おたよりの決まり.docx'), '一覧では Word の名前で見える');
  assert.equal(dec(await A.get('資料/おたよりの決まり.docx')), 'DOCX-BYTES');
  assert.ok(mock.hits.some((h) => /\/export$/.test(h)), '書き出し（export）で読んだ');
  // Google 形式には書き戻さない（A07）：同じ名前の Word を、となりに新しく置く
  await A.put('資料/おたよりの決まり.docx', enc('NEW-DOCX'));
  assert.equal(dec(mock.google.find((n) => n.type === 'gdoc')!.body), 'DOCX-BYTES');
  assert.equal(dec(await A.get('資料/おたよりの決まり.docx')), 'NEW-DOCX');
  // 人が置いたファイル：読める。書きかえ・消すは できない（drive.file の決まり）
  assert.match(dec(await A.get('資料/人が置いた手順.txt'))!, /呼吸/);
  await assert.rejects(() => A.put('資料/人が置いた手順.txt', enc('x')), (e: any) => e.code === 'STORE_DENIED' && e.status === 409);
  await assert.rejects(() => A.remove('資料/人が置いた手順.txt'), (e: any) => e.code === 'STORE_DENIED');
  // putSafe なら、別のコピーを置いて知らせる
  const cur = (await A.stat('資料/人が置いた手順.txt'))!;
  const r = await putSafe(A, '資料/人が置いた手順.txt', enc('直したもの'), cur.updatedAt, 'text/plain', new Date('2026-12-05T05:32:00Z'));
  assert.equal(r.conflict, true); assert.equal(r.path, '資料/人が置いた手順（別保存 2026-12-05 1432）.txt');
  assert.match(dec(await A.get('資料/人が置いた手順.txt'))!, /呼吸/, '原本は そのまま');
});

test('検索：保存先の全文検索を使う。さがすのは、指定したフォルダと その下だけ', async () => {
  await A.put('資料/本部/避難訓練の計画.txt', enc('今年度の避難訓練は 6月12日 に行います。集合場所は園庭です。'), 'text/plain');
  await A.put('資料/園/n1/マニュアル/午睡.txt', enc('午睡のときは 5分ごとに 呼吸を確かめます。'), 'text/plain');
  await A.put('下書き/u1/避難訓練のメモ.txt', enc('避難訓練 の下書き'), 'text/plain');
  mock.queries.length = 0;
  const hits = await A.search!('避難訓練 集合場所', ['資料']);
  assert.deepEqual(hits.map((h) => h.path), ['資料/本部/避難訓練の計画.txt']); assert.equal(hits[0]!.name, '避難訓練の計画.txt'); assert.ok(hits[0]!.ref);
  const q = mock.queries.find((x) => x.includes('fullText'))!;
  assert.match(q, /fullText contains '避難訓練' and fullText contains '集合場所'/); assert.match(q, /in parents/); assert.match(q, /trashed = false/);
  // 範囲の外（下書き）は出ない。範囲を しぼれば、その下だけ
  assert.ok(!(await A.search!('避難訓練', ['資料'])).some((h) => h.path.startsWith('下書き')));
  assert.deepEqual((await A.search!('避難訓練', ['資料/園/n1'])).map((h) => h.path), []);
  assert.deepEqual((await A.search!('呼吸', ['資料/園/n1'])).map((h) => h.path), ['資料/園/n1/マニュアル/午睡.txt'], '下のフォルダの中も さがす');
  assert.deepEqual((await A.search!('呼吸', ['資料/本部', '資料/園/n1'])).map((h) => h.path), ['資料/園/n1/マニュアル/午睡.txt']);
  // 全部の言葉では見つからないとき、どれか 1 つでも入っているものを出す
  assert.ok((await A.search!('避難訓練 うんどうかい', ['資料'])).some((h) => h.path === '資料/本部/避難訓練の計画.txt'));
  assert.deepEqual(await A.search!('', ['資料']), []); assert.deepEqual(await A.search!('呼吸', ['ないフォルダ']), []);
  // 「'」の入った言葉でも、問い合わせが こわれない
  assert.deepEqual(await A.search!("it's' or name contains '", ['下書き']), []);
});

test('A08：同時に保存したら、上書きせずに「（別保存 日時）」のコピーを置いて知らせる', async () => {
  const now = new Date('2026-12-05T05:32:00Z');
  assert.equal(copyPath('完成書類/2026/日誌.xlsx', now), '完成書類/2026/日誌（別保存 2026-12-05 1432）.xlsx');
  assert.equal(copyPath('メモ', now, 1), 'メモ（別保存 2026-12-05 1432-2）');
  for (const [label, s] of [['Google ドライブ', A], ['試用モード', builtinStore(db, orgB)]] as [string, Store][]) {
    const first = await putSafe(s, '完成書類/2026/日誌.xlsx', enc('v1'), null, undefined, now);
    assert.equal(first.conflict, false, label); assert.equal(first.path, '完成書類/2026/日誌.xlsx');
    // 2 人が同じ v1 を開いて、順に保存した
    const a = await putSafe(s, '完成書類/2026/日誌.xlsx', enc('v2-a'), first.updatedAt, undefined, now);
    assert.equal(a.conflict, false, label); assert.notEqual(a.updatedAt, first.updatedAt);
    const b = await putSafe(s, '完成書類/2026/日誌.xlsx', enc('v2-b'), first.updatedAt, undefined, now);
    assert.equal(b.conflict, true, label); assert.equal(b.path, '完成書類/2026/日誌（別保存 2026-12-05 1432）.xlsx'); assert.equal(b.name, '日誌（別保存 2026-12-05 1432）.xlsx');
    assert.equal(dec(await s.get('完成書類/2026/日誌.xlsx')), 'v2-a', `${label}：先に保存した人の中身は残る`);
    assert.equal(dec(await s.get(b.path)), 'v2-b', `${label}：あとの人の中身も なくならない`);
    // 新しく作るつもりだったのに、もう同じ名前があった。同じ分に もう一度 ぶつかっても、名前が重ならない
    const c = await putSafe(s, '完成書類/2026/日誌.xlsx', enc('v3'), null, undefined, now);
    assert.equal(c.conflict, true); assert.equal(c.path, '完成書類/2026/日誌（別保存 2026-12-05 1432-2）.xlsx');
    // 新しい updatedAt を持っていれば、ふつうに上書きできる
    assert.equal((await putSafe(s, '完成書類/2026/日誌.xlsx', enc('v4'), a.updatedAt, undefined, now)).conflict, false);
    assert.equal(dec(await s.get('完成書類/2026/日誌.xlsx')), 'v4');
  }
  await builtinStore(db, orgB).remove('完成書類/2026/日誌.xlsx');
  for (const p of (await builtinStore(db, orgB).list('完成書類/2026'))) await builtinStore(db, orgB).remove(p.path);
});

test('「AI が見てよいフォルダ」：範囲ごとに決める。人によって、見てよいフォルダが変わる', async () => {
  const n1 = (await db.one(`select id from nurseries where org_id = $1 and name = 'みほん第一保育園'`, [orgA])).id as string;
  const d = (await json('honbu', 'GET', '/api/storage')).body;
  assert.deepEqual(d.aiFolders, [{ path: '資料', scope: 'org' }], '決める前は「資料」を法人のみんなに');
  const b = (await json('honbu', 'GET', '/api/storage/browse?dir=' + encodeURIComponent('資料'))).body;
  assert.deepEqual(b.folders.map((f: any) => f.path).sort(), ['資料/園', '資料/本部']);
  assert.equal((await json('encho', 'GET', '/api/storage/browse')).status, 403);
  assert.equal((await json('honbu', 'GET', '/api/storage/browse?dir=..')).status, 400);
  const set = (aiFolders: unknown) => json('honbu', 'PUT', '/api/storage/ai-folders', { aiFolders });
  assert.equal((await set([{ path: '../x', scope: 'org' }])).status, 400);
  assert.equal((await set([{ path: '資料', scope: 'だれでも' }])).status, 400);
  assert.equal((await set([{ path: '資料', scope: '00000000-0000-4000-8000-000000000000' }])).status, 400, 'ほかの法人の園・ない園は えらべない');
  assert.equal((await json('encho', 'PUT', '/api/storage/ai-folders', { aiFolders: [] })).status, 403);
  const ok = await set([{ path: '資料/共通', scope: 'org' }, { path: '資料/本部', scope: 'hq' }, { path: '資料/リーダー', scope: 'leaders' }, { path: `資料/園/n1`, scope: n1 }]);
  assert.equal(ok.status, 200); assert.equal(ok.body.aiFolders.length, 4);
  const me = async (who: string) => { const u = (await json(who, 'GET', '/api/me')).body.user; const settings = (await db.one('select settings from orgs where id = $1', [orgA])).settings; return { role: u.role, nurseryId: u.nurseryId ?? null, orgSettings: settings }; };
  assert.deepEqual(aiFoldersFor(await me('hana') as any), ['資料/共通', '資料/園/n1']);
  assert.deepEqual(aiFoldersFor(await me('encho') as any), ['資料/共通', '資料/リーダー', '資料/園/n1']);
  assert.deepEqual(aiFoldersFor(await me('honbu') as any), ['資料/共通', '資料/本部', '資料/リーダー', '資料/園/n1']);
  assert.deepEqual(aiFoldersFor({ role: 'staff', nurseryId: 'x', orgSettings: {} } as any), ['資料']);
  assert.deepEqual(aiFoldersFor({ role: 'staff', nurseryId: '11111111-1111-4111-8111-111111111111', orgSettings: { storage: { aiFolders: [{ path: '資料/園/n1', scope: n1 }] } } } as any), [], 'ほかの園の人には見せない');
  const st = (await db.one('select settings from orgs where id = $1', [orgA])).settings.storage;
  assert.equal(st.connectionId, gid, '保存先の設定は そのまま');
});

test('OneDrive：試用モードで置いたものを「保存先へ移す」。途中で止まっても、やり直せる', async () => {
  const trial = await storeFor(db, orgB); assert.equal(trial.kind, 'builtin');
  for (let i = 1; i <= 6; i++) await trial.put(`相談履歴/u1/${i}.json`, enc(`{"n":${i}}`), 'application/json');
  await trial.put('完成書類/2026/日誌: 4月?.txt', enc('日誌の中身'), 'text/plain');
  assert.equal((await json('betsu', 'POST', '/api/storage/migrate')).status, 400, 'つなぐ前は移せない');
  mid = await connect('betsu', 'microsoft', { purpose: 'storage' });
  assert.ok(mock.scopes.includes(`microsoft:${MS_SCOPE}`));
  const ch = await json('betsu', 'POST', '/api/storage/choose', { connectionId: mid, create: true });
  assert.equal(ch.status, 200, JSON.stringify(ch.body)); assert.equal(ch.body.storage.kind, 'onedrive'); assert.equal(ch.body.trialCount, 7);
  const root = mock.microsoft.find((n) => n.parent === 'root' && n.name === 'ほいくAI')!; assert.ok(root);
  assert.deepEqual(mock.microsoft.filter((n) => n.parent === root.id).map((n) => n.name).sort(), [...STD_FOLDERS].sort());
  assert.equal((await json('encho', 'POST', '/api/storage/migrate')).status, 403);
  // とちゅうで保存先が こわれる
  mock.failWritesAfter = 4;
  const r1 = await json('betsu', 'POST', '/api/storage/migrate'); assert.equal(r1.status, 200);
  assert.ok(r1.body.error, '止まったことを知らせる'); assert.ok(r1.body.left > 0 && r1.body.left < 7, JSON.stringify(r1.body)); assert.equal(r1.body.moved + r1.body.left, 7);
  assert.equal((await db.one('select count(*)::int as n from blobs where org_id = $1', [orgB])).n, r1.body.left, '置けたものだけ、DB から消えている');
  // 直ったので、もう一度
  mock.failWritesAfter = -1;
  const r2 = await json('betsu', 'POST', '/api/storage/migrate'); assert.equal(r2.status, 200); assert.equal(r2.body.left, 0); assert.equal(r2.body.error, undefined); assert.equal(r2.body.moved, r1.body.left);
  assert.equal((await db.one('select count(*)::int as n from blobs where org_id = $1', [orgB])).n, 0);
  B = await storeFor(db, orgB) as DriveStore; assert.equal(B.kind, 'onedrive');
  for (let i = 1; i <= 6; i++) assert.deepEqual(await getJson(B, `相談履歴/u1/${i}.json`), { n: i });
  assert.equal((await B.list('相談履歴/u1')).length, 6, '二重に置いていない');
  // OneDrive で使えない字（: ?）は置きかえて置く。同じ道で読める
  assert.equal(dec(await B.get('完成書類/2026/日誌: 4月?.txt')), '日誌の中身');
  assert.ok(mock.microsoft.some((n) => n.name === '日誌_ 4月_.txt'));
  assert.equal((await json('betsu', 'POST', '/api/storage/migrate')).body.moved, 0, '移すものがなければ、何もしない');
});

test('OneDrive：置く・読む・上書き・一覧・消す・検索', async () => {
  const p1 = await B.put('資料/本部/行事の予定.txt', enc('夏まつりは 7月20日 です。担当は うさぎ組。'), 'text/plain');
  const p2 = await B.put('資料/本部/行事の予定.txt', enc('夏まつりは 7月27日 に変わりました。'), 'text/plain');
  assert.equal(p2.ref, p1.ref); assert.notEqual(p2.updatedAt, p1.updatedAt);
  assert.match(dec(await B.get('資料/本部/行事の予定.txt'))!, /7月27日/);
  assert.ok(mock.hits.some((h) => h.startsWith('GET /dl/')), 'ダウンロードの転送をたどった');
  await B.put('下書き/u1/夏まつりのメモ.txt', enc('夏まつり の下書き'), 'text/plain');
  assert.deepEqual((await B.list('資料/本部')).map((i) => [i.name, i.path, i.isDir]), [['行事の予定.txt', '資料/本部/行事の予定.txt', false]]);
  assert.equal(await B.exists('資料/本部/行事の予定.txt'), true); assert.equal(await B.get('資料/本部/ない.txt'), null);
  assert.deepEqual((await B.search!('夏まつり', ['資料'])).map((h) => h.path), ['資料/本部/行事の予定.txt']);
  assert.deepEqual((await B.search!('夏まつり', ['資料', '下書き'])).map((h) => h.path).sort(), ['下書き/u1/夏まつりのメモ.txt', '資料/本部/行事の予定.txt']);
  const c = await putSafe(B, '資料/本部/行事の予定.txt', enc('べつの人'), p1.updatedAt, 'text/plain', new Date('2026-12-05T05:32:00Z'));
  assert.equal(c.conflict, true); assert.equal(c.path, '資料/本部/行事の予定（別保存 2026-12-05 1432）.txt');
  await B.remove('下書き/u1/夏まつりのメモ.txt'); assert.equal(await B.exists('下書き/u1/夏まつりのメモ.txt'), false);
});

test('法人の分離：ほかの法人の保存先は、見えない・使えない', async () => {
  await B.put('資料/本部/べつの法人だけ.txt', enc('べつの法人のひみつ'), 'text/plain');
  assert.equal(await A.get('資料/本部/べつの法人だけ.txt'), null); assert.equal(await A.exists('資料/本部/行事の予定.txt'), false);
  assert.equal(await B.get('資料/本部/避難訓練の計画.txt'), null);
  assert.deepEqual(await A.search!('ひみつ', ['資料']), []); assert.deepEqual(await B.search!('避難訓練', ['資料', '下書き']), []);
  assert.ok(!(await json('betsu', 'GET', '/api/storage/browse?dir=' + encodeURIComponent('資料'))).body.folders.some((f: any) => f.path === '資料/園'));
  // ほかの法人の連携を、自分の法人の設定に書きこんでも つながらない（試用モードにも落とさない）
  const keep = (await db.one('select settings from orgs where id = $1', [orgB])).settings;
  await db.q(`update orgs set settings = jsonb_set(settings, '{storage,connectionId}', to_jsonb($2::text)) where id = $1`, [orgB, gid]);
  await assert.rejects(() => storeFor(db, orgB), (e: any) => e.code === 'STORE_UNAVAILABLE' && e.status === 503);
  await db.q('update orgs set settings = $2::jsonb where id = $1', [orgB, JSON.stringify(keep)]);
  assert.equal((await json('betsu', 'DELETE', `/api/connect/${gid}`)).status, 404);
  assert.equal((await json('honbu', 'POST', '/api/storage/choose', { connectionId: mid, create: true })).status, 404);
});

test('A09：ZIP の一括取り込みは、法人の設定で「入」にしたときだけ。保存先の「資料」に そのまま置く', async () => {
  const zip = zipSync({ 'マニュアル/午睡の手順.txt': strToU8('5分ごとに確かめる'), 'マニュアル/写真/メモ.md': strToU8('# メモ'), '__MACOSX/x': strToU8('x'), '.DS_Store': strToU8('x') });
  const off = await upload('honbu', '/api/storage/zip', '園のマニュアル.zip', zip); assert.equal(off.status, 409); assert.equal(off.body.error.code, 'ZIP_OFF');
  assert.equal((await json('encho', 'PUT', '/api/storage/options', { zipImport: true })).status, 403);
  assert.equal((await json('honbu', 'PUT', '/api/storage/options', { zipImport: 'yes' })).status, 400);
  assert.equal((await json('honbu', 'PUT', '/api/storage/options', { zipImport: true })).status, 200);
  assert.equal((await json('honbu', 'GET', '/api/storage')).body.zipImport, true);
  assert.equal((await upload('encho', '/api/storage/zip', '園のマニュアル.zip', zip)).status, 403);
  assert.equal((await upload('honbu', '/api/storage/zip', 'x.txt', enc('x'))).status, 400);
  const r = await upload('honbu', '/api/storage/zip', '園のマニュアル.zip', zip); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.saved.sort(), ['資料/園のマニュアル/マニュアル/写真/メモ.md', '資料/園のマニュアル/マニュアル/午睡の手順.txt']);
  assert.equal(dec(await A.get('資料/園のマニュアル/マニュアル/午睡の手順.txt')), '5分ごとに確かめる');
  assert.equal((await db.one(`select count(*)::int as n from blobs where org_id = $1`, [orgA])).n, 0, 'DB には置かない');
  // 同じ ZIP をもう一度：原本は上書きしない
  const again = await upload('honbu', '/api/storage/zip', '園のマニュアル.zip', zip); assert.equal(again.body.saved.length, 0); assert.equal(again.body.skipped.length, 2);
});

test('つながりが切れたら、試用モードに落とさずに知らせる。つなぎ直すと、同じ保存先のまま直る', async () => {
  mock.breakRefresh('google');
  const s = await storeFor(db, orgA);
  await assert.rejects(() => s.put('下書き/u1/x.txt', enc('x')), (e: any) => e.code === 'STORE_UNAVAILABLE' && e.status === 503);
  await assert.rejects(() => storeFor(db, orgA), (e: any) => e.code === 'STORE_UNAVAILABLE', '「つなぎ直しが要る」の印が付いたあとも、内蔵には落とさない');
  assert.equal((await db.one(`select count(*)::int as n from blobs where org_id = $1`, [orgA])).n, 0, '本文が DB に入っていない');
  const d = (await json('honbu', 'GET', '/api/storage')).body; assert.equal(d.storage.needsReconnect, true); assert.equal(d.storage.trial, false);
  assert.equal((await json('honbu', 'GET', '/api/storage/browse')).status, 503);
  assert.equal(await connect('honbu', 'google', { reconnect: gid }), gid);
  assert.ok(mock.scopes.filter((x) => x === `google:${G_SCOPE}`).length >= 2, 'つなぎ直しも、保存先の許可で');
  const s2 = await storeFor(db, orgA); assert.deepEqual(await getJson(s2, '相談履歴/u1/a.json'), { x: 2 });
  assert.equal((await json('honbu', 'GET', '/api/storage')).body.storage.needsReconnect, false);
  const log = JSON.stringify(await db.q(`select detail from audit_log where action like 'storage%'`)); assert.ok(!/SECRET|at-google|at-microsoft/.test(log));
});
