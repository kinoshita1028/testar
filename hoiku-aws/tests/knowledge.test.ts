// 資料と検索（保存先を原本にする）の確かめ：A01・A02・C07・B05。
// にせの保存先（メモリの中だけ）で動かす。本物の Google ドライブ／OneDrive では確かめていない。
//   node --test tests/knowledge.test.ts
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../server/db.ts';
import { fakeAi, type Ai } from '../server/ai.ts';
import { createApp } from '../server/app.ts';
import { hashPassword } from '../server/auth.ts';
import { registerStore, memoClear, getJson, storeFor, type Store, type StoreItem } from '../server/storage.ts';
import { addMaterial, MaterialError } from '../server/materials.ts';
import { searchTerms, coverOf, canSeePath, childColumns, fiscalYearIn } from '../server/knowledge.ts';
import { seedDemo, DEMO_PASSWORD } from '../tools/seed.ts';

/* ---------- にせの保存先 ---------- */
interface Fake extends Store { files: Map<string, { bytes: Uint8Array; at: string }>; gets: string[]; searches: { q: string; dirs: string[] }[]; /** 全文検索に出てこないファイル（日本語の分かち書きで漏れる様子） */ noFullText: Set<string>; set(path: string, text: string): void }
const enc = (s: string) => new TextEncoder().encode(s);
function fakeStore(): Fake {
  const files = new Map<string, { bytes: Uint8Array; at: string }>(); let clock = Date.parse('2026-11-01T00:00:00Z');
  const tick = () => new Date((clock += 1000)).toISOString();
  const f: Fake = {
    kind: 'gdrive', files, gets: [], searches: [], noFullText: new Set(),
    set(path, text) { files.set(path, { bytes: enc(text), at: tick() }); },
    async put(path, bytes) { const at = tick(); files.set(path, { bytes, at }); return { ref: 'ref:' + path, name: path.slice(path.lastIndexOf('/') + 1), updatedAt: at }; },
    async get(path) { f.gets.push(path); return files.get(path)?.bytes ?? null; },
    async list(dir) {
      const prefix = dir ? dir + '/' : ''; const out = new Map<string, StoreItem>();
      for (const [p, v] of files) {
        if (!p.startsWith(prefix)) continue; const rest = p.slice(prefix.length); const i = rest.indexOf('/');
        if (i < 0) out.set(rest, { name: rest, path: p, ref: 'ref:' + p, size: v.bytes.byteLength, updatedAt: v.at, isDir: false });
        else out.set(rest.slice(0, i), { name: rest.slice(0, i), path: prefix + rest.slice(0, i), ref: 'dir:' + prefix + rest.slice(0, i), size: 0, updatedAt: v.at, isDir: true });
      }
      return [...out.values()];
    },
    async remove(path) { files.delete(path); },
    async exists(path) { return files.has(path); },
    async search(query, dirs) {
      f.searches.push({ q: query, dirs }); const words = query.split(/\s+/).filter(Boolean);
      return [...files].filter(([p, v]) => dirs.some((d) => p.startsWith(d + '/')) && !f.noFullText.has(p) && words.every((w) => new TextDecoder().decode(v.bytes).includes(w)))
        .map(([p]) => ({ name: p.slice(p.lastIndexOf('/') + 1), path: p, ref: 'ref:' + p }));
    },
  };
  return f;
}

/* ---------- 下ごしらえ ---------- */
let db: Db; let app: ReturnType<typeof createApp>; let orgA = '', orgB = '', n1 = '', n2 = '';
const stores = new Map<string, Fake>(); let A: Fake; let B: Fake;
const jars = new Map<string, string>();
const NOW = new Date('2026-12-05T03:00:00Z');
async function call(who: string | null, method: string, path: string, body?: unknown, a = app) {
  const h: Record<string, string> = { 'x-hoiku': '1' }; if (who) h.cookie = jars.get(who)!;
  if (body !== undefined) h['content-type'] = 'application/json';
  return a.request(path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
const json = async (who: string, method: string, path: string, body?: unknown) => { const r = await call(who, method, path, body); return { status: r.status, body: await r.json().catch(() => null) as any }; };
async function login(name: string, loginId: string, orgCode = 'mihon') {
  const r = await call(null, 'POST', '/api/login', { orgCode, loginId, password: DEMO_PASSWORD });
  assert.equal(r.status, 200); jars.set(name, r.headers.get('set-cookie')!.split(';')[0]!);
}
async function ask(who: string, text: string, a = app) {
  const cv = await (await call(who, 'POST', '/api/conversations', undefined, a)).json() as any;
  const r = await call(who, 'POST', `/api/conversations/${cv.conversation.id}/messages`, { text }, a);
  const sse = await r.text(); const done = /event: done\ndata: (.+)/.exec(sse);
  assert.ok(done, 'answer finished: ' + sse.slice(0, 300));
  return JSON.parse(done[1]!).message as { content: string; citations: { n: number; materialId: string; title: string; quote: string }[] };
}
const upload = async (who: string, path: string, name: string, text: string, fields: Record<string, string> = {}) => {
  const fd = new FormData(); fd.append('file', new File([enc(text)], name)); for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  const r = await app.request(path, { method: 'POST', headers: { 'x-hoiku': '1', cookie: jars.get(who)! }, body: fd });
  return { status: r.status, body: await r.json().catch(() => null) as any };
};

before(async () => {
  db = await openDb({ dataDir: ':memory:' });
  await seedDemo(db, fakeAi());   // 見本の法人：試用モードのあいだに、DB へ資料（本文と chunks）が入っている
  orgA = (await db.one(`select id from orgs where code = 'mihon'`)).id;
  [n1, n2] = (await db.q<{ id: string }>('select id from nurseries where org_id = $1 order by sort', [orgA])).map((n) => n.id) as [string, string];
  orgB = (await db.one(`insert into orgs (code, name) values ('betsu5', 'べつの法人（テスト）') returning id`)).id;
  await db.q(`insert into users (org_id, login_id, name, role, pw_hash, must_change) values ($1, 'honbu', 'べつの 本部', 'hq', $2, false)`, [orgB, await hashPassword(DEMO_PASSWORD)]);
  // にせの保存先を、本物の代わりに差し込む（app.ts を読みこんだあとなので、こちらが勝つ）
  A = fakeStore(); B = fakeStore(); stores.set(orgA, A); stores.set(orgB, B);
  registerStore('gdrive', (_db, orgId) => { const s = stores.get(orgId); if (!s) throw new Error('no store'); return s; });
  const conf = (aiFolders: unknown) => JSON.stringify({ storage: { kind: 'gdrive', folderName: 'ほいくAI', aiFolders } });
  await db.q('update orgs set settings = $2::jsonb where id = $1', [orgA, conf([{ path: '資料', scope: 'org' }, { path: '資料/本部', scope: 'hq' }, { path: '資料/園/みほん第二保育園', scope: n2 }])]);
  await db.q('update orgs set settings = $2::jsonb where id = $1', [orgB, conf([{ path: '資料', scope: 'org' }])]);
  A.set('資料/避難訓練マニュアル.txt', '避難訓練は、毎月15日に行います。\n避難訓練の担当は、主任です。\n集合場所は、園庭の東がわです。');
  A.set('資料/本部/給与規程.txt', '避難訓練の手当は、本部が決めます。手当の金額は 12345 円です。');
  A.set('資料/園/みほん第二保育園/第二の避難訓練.txt', '第二保育園の避難訓練は、毎月28日に行います。');
  A.set('そのほか/ひみつ.txt', '避難訓練の ひみつの計画。範囲の外に置いたファイル。');
  A.set('資料/2026年度 年間行事計画.csv', '日付,行事,担当\n12月18日,クリスマス会,主任\n12月25日,大そうじ,園長\n');
  A.set('資料/運動会の持ち物.txt', '運動会の持ち物は、ぼうし・すいとう・タオルです。'); A.noFullText.add('資料/運動会の持ち物.txt');
  A.set('資料/園のしおり.txt', '午睡は 12時30分から 14時30分までです。'); A.noFullText.add('資料/園のしおり.txt');
  B.set('資料/避難訓練（べつ）.txt', 'べつの法人の避難訓練は、毎月3日に行います。');
  app = createApp({ db, ai: fakeAi(), now: () => NOW });
  for (const u of ['hana', 'encho', 'honbu', 'sora']) await login(u, u);
  await login('betsu', 'honbu', 'betsu5');
});
after(async () => { memoClear(); await db.close(); });

/* ---------- 小さな部品 ---------- */
test('検索語：質問文から、漢字・カタカナの言葉を取り出す（ひらがなだけの質問は、区切った言葉）', () => {
  assert.deepEqual(searchTerms('避難訓練はいつですか？担当者も教えて'), ['避難訓練', '担当者']);
  assert.deepEqual(searchTerms('クリスマス会の準備'), ['クリスマス']);
  assert.deepEqual(searchTerms('おひるねの きまりは？'), ['おひるねの', 'きまりは']);
  assert.equal(fiscalYearIn('資料/2026年度 年間行事計画.csv'), 2026); assert.equal(fiscalYearIn('令和8年度 計画'), 2026); assert.equal(fiscalYearIn('マニュアル'), null);
});
test('見える範囲：いちばん細かいフォルダの範囲で決まる（資料＝みんな、資料/本部＝本部だけ）', () => {
  const folders = [{ path: '資料', scope: 'org' }, { path: '資料/本部', scope: 'hq' }, { path: '資料/園/あ', scope: n2 }];
  const staff = { role: 'staff' as const, nurseryId: n1 }, hq = { role: 'hq' as const, nurseryId: null };
  assert.equal(canSeePath(staff, folders, '資料/a.txt'), true);
  assert.equal(canSeePath(staff, folders, '資料/本部/a.txt'), false, '広いフォルダの中でも、せまい範囲が勝つ');
  assert.equal(canSeePath(staff, folders, '資料/本部2/a.txt'), true, '名前の頭が同じだけの別フォルダは別もの');
  assert.equal(canSeePath(staff, folders, '資料/園/あ/a.txt'), false); assert.equal(canSeePath({ role: 'staff', nurseryId: n2 }, folders, '資料/園/あ/a.txt'), true);
  assert.equal(canSeePath(hq, folders, '資料/本部/a.txt'), true); assert.equal(canSeePath(hq, folders, 'そのほか/a.txt'), false, 'AI のフォルダの外は、本部でも読まない');
  assert.equal(coverOf(folders, 'そのほか/x').length, 0);
});

/* ---------- 検索 → 出典つき回答 ---------- */
test('保存先の検索 → その場で読む → 出典（資料名）つきで答える。範囲外のフォルダは読まない', async () => {
  A.gets.length = 0;
  const m = await ask('hana', '避難訓練はいつですか？');
  assert.match(m.content, /15日/); assert.match(m.content, /\[1\]/);
  assert.ok(m.citations.length >= 1); assert.equal(m.citations[0]!.title, '避難訓練マニュアル');
  assert.ok(m.citations.every((c) => c.quote === ''), '出典の引用文は DB に残さない');
  assert.ok(!m.content.includes('12345') && !m.content.includes('28日') && !m.content.includes('ひみつ'));
  assert.ok(A.gets.length > 0);
  assert.ok(A.gets.every((p) => !p.startsWith('資料/本部/') && !p.startsWith('資料/園/') && !p.startsWith('そのほか/')), '見てよくないファイルは、取得もしない：' + A.gets.join(','));
  assert.ok(A.searches.every((s) => s.dirs.every((d) => d === '資料')), '検索は「AI が見てよいフォルダ」の中だけ');
  // 出典を開ける（見てよい人だけ）
  const cid = m.citations[0]!.materialId;
  assert.equal((await json('hana', 'GET', `/api/citations/${cid}`)).status, 200);
  assert.equal((await json('betsu', 'GET', `/api/citations/${cid}`)).status, 404);
  assert.equal((await json('betsu', 'GET', `/api/materials/${cid}`)).status, 404);
  assert.equal((await call('betsu', 'GET', `/api/materials/${cid}/file`)).status, 404);
});
test('範囲：本部は本部のフォルダも、第二保育園の人は自分の園のフォルダも読める', async () => {
  const hq = await ask('honbu', '避難訓練の手当はいくらですか？');
  assert.match(hq.content, /12345/); assert.ok(hq.citations.some((c) => c.title === '給与規程'));
  const sora = await ask('sora', '避難訓練は何日ですか？');
  assert.ok(sora.citations.some((c) => c.title === '第二の避難訓練')); assert.ok(!sora.content.includes('12345'));
  // 職員は、本部の資料の出典を開けない
  const id = hq.citations.find((c) => c.title === '給与規程')!.materialId;
  assert.equal((await json('hana', 'GET', `/api/citations/${id}`)).status, 404);
  assert.equal((await json('hana', 'GET', `/api/materials/${id}`)).status, 404);
});
test('0 件のときは「確認できませんでした」', async () => {
  const m = await ask('hana', 'プール開きの水温は何度ですか？');
  assert.equal(m.citations.length, 0); assert.match(m.content, /確認できませんでした/);
});
test('全文検索で漏れても、ファイル名の一致で見つかる', async () => {
  const m = await ask('hana', '運動会の持ち物を教えて');
  assert.ok(m.citations.some((c) => c.title === '運動会の持ち物'), JSON.stringify(m)); assert.match(m.content, /すいとう/);
});
test('「いつも読む資料」（ピン留め）は、検索で当たらなくても読む。職員は指定できない', async () => {
  const before = await ask('hana', '午睡は何時からですか？');
  assert.equal(before.citations.length, 0, 'ピン留めの前は、見つからない');
  const list = await json('honbu', 'GET', '/api/materials'); const row = list.body.materials.find((x: any) => x.path === '資料/園のしおり.txt'); assert.ok(row);
  assert.equal((await json('hana', 'POST', `/api/materials/${row.id}/pin`, { pinned: true })).status, 403);
  assert.equal((await json('honbu', 'POST', `/api/materials/${row.id}/pin`, { pinned: true })).status, 200);
  const m = await ask('hana', '午睡は何時からですか？');
  assert.ok(m.citations.some((c) => c.title === '園のしおり')); assert.match(m.content, /12時30分/);
});
test('AI に検索語を出してもらう（本物の AI のときだけ）。利用は記録され、相談の回数には数えない', async () => {
  A.set('資料/おやつのきまり.txt', '補食は 15時に出します。'); memoClear(`${orgA}:k`);
  const base = fakeAi(); const ai: Ai = { ...base, real: true, sample: false, async json() { return { data: { terms: ['補食'] }, usage: { in: 10, out: 5 }, provider: 'test', model: 'test-fast' }; } };
  const app2 = createApp({ db, ai, now: () => NOW });
  A.gets.length = 0; const m = await ask('hana', 'おやつは なんじですか', app2);
  void m;
  assert.ok(A.searches.some((x) => x.q.includes('補食')), 'AI が出した言葉で、もう一度さがす');
  assert.ok(A.gets.includes('資料/おやつのきまり.txt'), '見つけたファイルを読む');
  const u = await db.q(`select feature, ok from ai_usage where org_id = $1 and feature = 'consult_terms'`, [orgA]);
  assert.equal(u.length, 1); assert.equal(u[0]!.ok, true);
});

/* ---------- 法人の分離 ---------- */
test('法人の分離：べつの法人の保存先は読まない・答えに混ざらない', async () => {
  const a0 = A.gets.length, b0 = B.gets.length;
  const m = await ask('betsu', '避難訓練はいつですか？');
  assert.match(m.content, /3日/); assert.ok(!m.content.includes('15日'));
  assert.equal(A.gets.length, a0, 'A 法人の保存先には触らない'); assert.ok(B.gets.length > b0);
  const a = await ask('hana', '避難訓練はいつですか？'); assert.ok(!a.content.includes('3日に'));
  const listB = await json('betsu', 'GET', '/api/materials');
  assert.equal(listB.body.remote, true); assert.deepEqual(listB.body.materials.map((x: any) => x.path), ['資料/避難訓練（べつ）.txt']);
});

/* ---------- 画面のための一覧・登録 ---------- */
test('一覧：保存先のフォルダの中身。AI が読む範囲が分かる。職員には、見てよいものだけ', async () => {
  const hq = (await json('honbu', 'GET', '/api/materials')).body;
  assert.equal(hq.remote, true); assert.equal(hq.folderName, 'ほいくAI');
  const paths = hq.materials.map((x: any) => x.path);
  assert.ok(paths.includes('資料/本部/給与規程.txt') && paths.includes('資料/避難訓練マニュアル.txt')); assert.ok(!paths.some((p: string) => p.startsWith('そのほか/')));
  assert.deepEqual(hq.materials.find((x: any) => x.path === '資料/本部/給与規程.txt').scopes, ['本部だけ']);
  assert.deepEqual(hq.materials.find((x: any) => x.path === '資料/避難訓練マニュアル.txt').scopes, ['法人のみんな']);
  assert.ok(hq.destinations.length >= 4);
  const st = (await json('hana', 'GET', '/api/materials')).body;
  assert.ok(st.materials.length > 0); assert.ok(st.materials.every((x: any) => !x.path.startsWith('資料/本部/') && !x.path.startsWith('資料/園/')));
  assert.equal(st.canRegister, false); assert.equal(st.legacy, 0);
  // 中身の下見（その場で読むだけ）と、元のファイル
  const id = st.materials.find((x: any) => x.path === '資料/避難訓練マニュアル.txt').id;
  const one = await json('hana', 'GET', `/api/materials/${id}`);
  assert.equal(one.status, 200); assert.equal(one.body.material.remote, true); assert.match(one.body.chunks[0].body, /毎月15日/);
  const file = await call('hana', 'GET', `/api/materials/${id}/file`); assert.equal(file.status, 200); assert.match(await file.text(), /集合場所/);
});
test('登録：保存先の「資料」フォルダへ置く。同じ名前は上書きしない。DB は参照だけ', async () => {
  assert.equal((await upload('hana', '/api/materials', 'x.txt', 'あ')).status, 403);
  const r = await upload('encho', '/api/materials', 'お散歩マップ.txt', 'お散歩の行き先は、みどり公園です。');
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.material.status, 'ready');
  assert.equal(r.body.material.path, '資料/園/みほん第一保育園/お散歩マップ.txt'); assert.ok(A.files.has(r.body.material.path));
  const r2 = await upload('encho', '/api/materials', 'お散歩マップ.txt', 'お散歩の行き先は、かわぞい公園です。');
  assert.equal(r2.body.material.path, '資料/園/みほん第一保育園/お散歩マップ (2).txt');
  assert.match(new TextDecoder().decode(A.files.get('資料/園/みほん第一保育園/お散歩マップ.txt')!.bytes), /みどり公園/, '前のファイルは そのまま');
  // 園長は、ほかの場所（法人全体・本部）には置けない
  assert.equal((await upload('encho', '/api/materials', 'y.txt', 'あ', { dest: '資料/本部' })).status, 400);
  // 自分の園の人は読める。ほかの園の人は読めない（置いた場所が、その園だけの範囲になる）
  assert.ok((await ask('hana', 'お散歩の行き先はどこですか')).citations.some((c) => c.title.startsWith('お散歩マップ')));
  assert.equal((await ask('sora', 'お散歩の行き先はどこですか')).citations.length, 0);
  const row = await db.one(`select bytes, store_path, store_ref, chunk_count from materials where org_id = $1 and id = $2`, [orgA, r.body.material.id]);
  assert.equal(row.bytes, null); assert.equal(row.store_path, r.body.material.path); assert.equal(row.chunk_count, 0);
  // 消す：保存先から消えて、参照も消える。ほかの園の園長は消せない
  await login('encho2', 'encho2');
  assert.equal((await json('encho2', 'DELETE', `/api/materials/${r2.body.material.id}`)).status, 404);
  assert.equal((await json('encho', 'DELETE', `/api/materials/${r2.body.material.id}`)).status, 200);
  assert.ok(!A.files.has('資料/園/みほん第一保育園/お散歩マップ (2).txt'));
  assert.equal((await upload('encho', '/api/materials/zip', 'a.zip', 'x')).status, 409);
});

/* ---------- DB に本文が残らない ---------- */
test('試用中に DB へ入れた資料は「保存先へ移す」で移り、DB から本文と chunks が消える。そのあと DB に本文は残らない', async () => {
  const legacy = (await db.one(`select count(*)::int as n from materials where org_id = $1 and store_path is null`, [orgA])).n;
  assert.ok(legacy > 0, '見本の資料が DB にある'); assert.ok((await db.one(`select count(*)::int as n from chunks where org_id = $1`, [orgA])).n > 0);
  assert.equal((await json('honbu', 'GET', '/api/materials')).body.legacy, legacy);
  assert.equal((await json('encho', 'POST', '/api/materials/migrate')).status, 403);
  const r = await json('honbu', 'POST', '/api/materials/migrate');
  assert.equal(r.status, 200); assert.equal(r.body.moved, legacy); assert.equal(r.body.left, 0);
  assert.equal((await db.one(`select count(*)::int as n from chunks where org_id = $1`, [orgA])).n, 0, 'chunks は 0 件');
  assert.equal((await db.one(`select count(*)::int as n from materials where org_id = $1 and (bytes is not null or store_path is null or chunk_count <> 0)`, [orgA])).n, 0, '本文つきの行は 0 件');
  assert.equal((await db.one(`select count(*)::int as n from blobs where org_id = $1`, [orgA])).n, 0);
  // 相談のあとも、資料の本文は DB のどこにもない（参照の行と、出典の番号・資料名だけ）
  await ask('hana', '避難訓練はいつですか？');
  // 相談の本文は保存先にある（DB の messages 表には書かない）。出典は、保存先の相談のファイルから読む
  assert.equal((await db.one(`select count(*)::int as n from messages where org_id = $1`, [orgA])).n, 0);
  const cvs = await db.q(`select id, user_id from conversations where org_id = $1 and msg_count > 0`, [orgA]); const cites: any[] = [];
  for (const cv of cvs) cites.push(...((await getJson(await storeFor(db, orgA), `相談履歴/${cv.user_id}/${cv.id}.json`))?.messages ?? []).filter((m: any) => m.role === 'assistant'));
  assert.ok(cites.length > 0); assert.ok(cites.every((m: any) => (m.citations ?? []).every((c: any) => !c.quote)));
  const dump = JSON.stringify(await db.q(`select title, filename, note, kind, store_path from materials where org_id = $1`, [orgA]));
  assert.ok(!dump.includes('集合場所') && !dump.includes('12345'));
  // 保存先がつながっている法人には、古い入口からも本文を入れられない
  const me: any = { id: (await db.one(`select id from users where org_id = $1 and login_id = 'honbu'`, [orgA])).id, orgId: orgA };
  await assert.rejects(addMaterial(db, fakeAi(), me, { title: 't', kind: 'その他', fiscalYear: null, nurseryId: null, audience: 'all', filename: 't.txt', bytes: enc('本文') }), MaterialError);
  // 移した資料は、移した先の範囲で読める
  assert.ok([...A.files.keys()].some((p) => p.startsWith('資料/') && /年間|マニュアル|方針|\.xlsx|\.docx|\.pdf/.test(p)));
});

/* ---------- C07：これからの行事 ---------- */
test('園長ホームの「これからの行事」は、保存先の年間計画から出る', async () => {
  const h = await json('encho', 'GET', '/api/home');
  assert.equal(h.status, 200); assert.equal(h.body.hasPlan, true);
  const names = h.body.events.map((e: any) => `${e.date} ${e.name}`);
  assert.ok(names.includes('2026-12-18 クリスマス会'), JSON.stringify(names)); assert.ok(names.includes('2026-12-25 大そうじ'));
  assert.ok(h.body.events.every((e: any) => /^[0-9a-f-]{36}$/.test(e.materialId)));
});

/* ---------- B05 ---------- */
test('B05：クラス表は、クラス構成だけ。園児の名簿らしい列がある表は、理由を出して取り込まない', async () => {
  assert.deepEqual(childColumns([{ cells: ['クラス名', '年齢', '人数', '担任'] }]), []);
  assert.deepEqual(childColumns([{ cells: ['クラス', '氏名', 'ふりがな', '生年月日'] }]), ['氏名', 'ふりがな', '生年月日']);
  const ok = await json('encho', 'POST', '/api/import/preview', { kind: 'classes', text: 'クラス名,年齢,人数\nつき組,5歳児,20\n' });
  assert.equal(ok.status, 200); assert.equal(ok.body.counts.add, 1);
  const ng = await json('encho', 'POST', '/api/import/preview', { kind: 'classes', text: 'クラス,氏名,ふりがな,生年月日\nつき組,みほん たろう,みほん たろう,2021/5/1\n' });
  assert.equal(ng.status, 400); assert.equal(ng.body.error?.code ?? ng.body.code, 'CHILD_COLUMNS'); assert.match(JSON.stringify(ng.body), /園児の名簿らしい列（氏名・ふりがな・生年月日）/);
  // 職員の表（名前の列がある）は、これまでどおり受け付ける
  const users = await json('encho', 'POST', '/api/import/preview', { kind: 'users', text: '名前,ログインID,役割\nみほん はなこ,hanako9,保育士\n' });
  assert.equal(users.status, 200);
});

/* ---------- 試用モードは、これまでどおり ---------- */
test('試用モード（保存先なし）に戻した法人は、これまでどおり DB に登録して答える', async () => {
  await db.q(`update orgs set settings = settings - 'storage' where id = $1`, [orgB]); memoClear(`${orgB}:`);
  const r = await upload('betsu', '/api/materials', 'えんそく.txt', '遠足は、5月10日に行きます。');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok((await db.one(`select count(*)::int as n from chunks where org_id = $1`, [orgB])).n > 0);
  const list = await json('betsu', 'GET', '/api/materials'); assert.ok(!list.body.remote); assert.equal(list.body.materials.length, 1);
  const m = await ask('betsu', '遠足はいつですか'); assert.match(m.content, /5月10日/); assert.ok(m.citations[0]!.quote.length > 0);
});
