// AI 相談の確かめ（A05・B04・B07・E04〜E08）：本文は保存先に置かれ DB に残らない、他人・他法人は 404、監査の閲覧記録、
// 検索・削除、添付、絵の上限、個人情報の警告の判定、見本の返事。手元用の DB（メモリ上）と見本の AI で動く。 npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../server/db.ts';
import { fakeAi, missingAi, type Ai, type ChatMsg } from '../server/ai.ts';
import { createApp } from '../server/app.ts';
import { seedDemo, DEMO_PASSWORD } from '../tools/seed.ts';
import { hashPassword } from '../server/auth.ts';
import { storeFor, getJson } from '../server/storage.ts';
import { convPath, migrateConsult, searchBodies, type ConvFile } from '../server/consult.ts';
import { makeImager, sampleSvg, sniffImage, type Imager } from '../server/image.ts';
import { piiCheck, findNames } from '../web/js/pii.js';

type App = ReturnType<typeof createApp>;
let db: Db; let app: App; let spyApp: App; let orgA = ''; let orgB = '';
const jars = new Map<string, string>(); const ids: Record<string, string> = {};
/** AI に渡ったものを覚えておく にせの AI（添付・文脈が届いたかを確かめる） */
const seen: ChatMsg[][] = [];
const spyAi: Ai = { name: 'spy', real: true, sample: false,
  async chatStream(messages, onDelta) { seen.push(messages); onDelta('はい。'); return { text: 'はい。', usage: { in: 1, out: 1 }, provider: 'spy', model: 'spy-model' }; },
  async json() { return { data: {}, usage: { in: 1, out: 1 }, provider: 'spy', model: 'spy-model' }; }, async embed() { return null; } };
// いちばん小さい PNG（1×1）
const PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
let drawn = 0;
const pngImager: Imager = { sample: false, async generate() { drawn++; return { bytes: PNG, mime: 'image/png', ext: 'png', provider: 'spy', model: 'spy-image', sample: false }; } };

async function call(who: string | null, method: string, path: string, body?: unknown, a: App = app) {
  const h: Record<string, string> = { 'x-hoiku': '1' }; if (who) h.cookie = jars.get(who)!;
  if (body instanceof FormData) return a.request(path, { method, headers: h, body });
  if (body !== undefined) h['content-type'] = 'application/json';
  return a.request(path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
const get = async (who: string, path: string, a: App = app) => { const r = await call(who, 'GET', path, undefined, a); return { status: r.status, body: r.status === 200 ? await r.json() as any : null }; };
async function login(loginId: string, orgCode = 'mihon') {
  const r = await call(null, 'POST', '/api/login', { orgCode, loginId, password: DEMO_PASSWORD });
  assert.equal(r.status, 200); jars.set(orgCode === 'mihon' ? loginId : `${orgCode}:${loginId}`, r.headers.get('set-cookie')!.split(';')[0]!);
}
const newConv = async (who: string, a: App = app) => (await (await call(who, 'POST', '/api/conversations', undefined, a)).json() as any).conversation.id as string;
/** 相談を 1 つ送って、SSE の中身と done を返す */
async function say(who: string, id: string, body: Record<string, unknown>, a: App = app) {
  const r = await call(who, 'POST', `/api/conversations/${id}/messages`, body, a);
  const sse = await r.text(); const done = /event: done\ndata: (.+)/.exec(sse);
  return { status: r.status, sse, done: done ? JSON.parse(done[1]!) : null };
}
async function ask(who: string, text: string, a: App = app) { const id = await newConv(who, a); const r = await say(who, id, { text }, a); assert.ok(r.done, 'answer finished'); return { id, message: r.done.message }; }
const upload = (who: string, name: string, bytes: Uint8Array, a: App = app) => { const f = new FormData(); f.append('file', new File([bytes], name)); return call(who, 'POST', '/api/attachments', f, a); };
const blobPaths = async (org: string, prefix: string) => (await db.q<{ path: string }>('select path from blobs where org_id = $1 and left(path, char_length($2)) = $2 order by path', [org, prefix])).map((r) => r.path);

before(async () => {
  db = await openDb(process.env.TEST_DATABASE_URL ? { url: process.env.TEST_DATABASE_URL } : { dataDir: ':memory:' });
  await seedDemo(db, fakeAi());
  orgA = (await db.one(`select id from orgs where code = 'mihon'`)).id;
  orgB = (await db.one(`insert into orgs (code, name) values ('betsu3', 'べつの法人（テスト）') returning id`)).id;
  await db.q(`insert into users (org_id, login_id, name, role, pw_hash, must_change) values ($1, 'honbu', 'べつの 本部', 'hq', $2, false)`, [orgB, await hashPassword(DEMO_PASSWORD)]);
  app = createApp({ db, ai: fakeAi(), now: () => new Date() });
  spyApp = createApp({ db, ai: spyAi, now: () => new Date(), imager: pngImager } as any);
  for (const u of ['hana', 'midori', 'encho', 'honbu', 'rijicho']) { await login(u); ids[u] = (await db.one(`select id from users where org_id = $1 and login_id = $2`, [orgA, u])).id; }
  await login('honbu', 'betsu3');
});
after(async () => { await db.close(); });

test('A05：相談の本文は保存先に置かれ、DB には参照情報だけが残る。一覧用のファイルもできる', async () => {
  const text = 'あしたは雨のようです。室内でできる あそびを教えてください。ひみつの合言葉はカスタネット';
  const a = await ask('hana', text);
  // 保存先（試用モードなので builtin）に、決まった場所で置かれている
  const store = await storeFor(db, orgA);
  const file = await getJson<ConvFile>(store, convPath(ids.hana!, a.id));
  assert.ok(file); assert.equal(file.messages.length, 2);
  assert.equal(file.messages[0]!.content, text); assert.equal(file.messages[1]!.role, 'assistant');
  const index = await getJson<any>(store, `相談履歴/${ids.hana}/index.json`);
  assert.ok(index.conversations.some((c: any) => c.id === a.id && c.messages === 2));
  // DB：messages 表には書かない。conversations には 題名・数・場所だけ（本文の後ろのほうや、答えは入っていない）
  assert.equal((await db.one(`select count(*)::int as n from messages where conversation_id = $1`, [a.id])).n, 0);
  const row = await db.one(`select * from conversations where id = $1`, [a.id]);
  assert.equal(row.msg_count, 2); assert.equal(row.store_path, convPath(ids.hana!, a.id)); assert.ok(row.store_ref);
  const dump = JSON.stringify(row);
  assert.ok(!dump.includes('カスタネット') && !dump.includes(file.messages[1]!.content.slice(0, 20)), '本文は DB の行に入れない');
  assert.ok(!JSON.stringify(await db.q(`select * from ai_usage`)).includes('カスタネット') && !JSON.stringify(await db.q(`select * from audit_log`)).includes('カスタネット'));
  // 操作感は同じ：開くと つづきが読める／つづけて送れる
  const again = await get('hana', `/api/conversations/${a.id}`);
  assert.equal(again.body.messages.length, 2); assert.equal(again.body.messages[0].content, text);
  assert.ok((await say('hana', a.id, { text: 'もう 1 つ教えて' })).done);
  assert.equal((await get('hana', `/api/conversations/${a.id}`)).body.messages.length, 4);
  assert.ok((await get('hana', '/api/conversations')).body.conversations.some((c: any) => c.id === a.id));
  assert.ok((await get('hana', '/api/home')).body.conversations.some((c: any) => c.id === a.id), 'ホームの「つづきから」にも出る');
});

test('E08：見本の返事には「見本」の印が付く。本番で鍵がないときは、分かるエラーになる', async () => {
  const a = await ask('hana', '避難訓練はいつですか？');
  assert.equal(a.message.sample, true);
  assert.equal((await get('hana', `/api/conversations/${a.id}`)).body.messages[1].sample, true);
  // 本物の AI（にせ）のときは印が付かない
  const b = await ask('hana', 'こんにちは', spyApp); assert.equal(b.message.sample, false);
  // 鍵がない本番
  const bare = createApp({ db, ai: missingAi(), now: () => new Date() });
  const id = await newConv('hana', bare); const r = await say('hana', id, { text: 'こんにちは' }, bare);
  assert.equal(r.done, null); assert.match(r.sse, /event: error/); assert.match(r.sse, /キー/);
});

test('法人の分離：他人・他法人の相談・添付・絵は 404（読めない・送れない・消せない）', async () => {
  const a = await ask('hana', 'おひるねの時間について教えて');
  for (const who of ['midori', 'encho', 'honbu', 'betsu3:honbu']) {
    assert.equal((await get(who, `/api/conversations/${a.id}`)).status, 404, who);
    assert.equal((await call(who, 'POST', `/api/conversations/${a.id}/messages`, { text: 'のぞき見' })).status, 404, who);
    assert.equal((await call(who, 'PATCH', `/api/conversations/${a.id}`, { title: 'x' })).status, 404, who);
    assert.equal((await call(who, 'DELETE', `/api/conversations/${a.id}`)).status, 404, who);
    assert.equal((await call(who, 'POST', `/api/conversations/${a.id}/images`, { prompt: 'ねこ' })).status, 404, who);
    assert.ok(!(await get(who, `/api/conversations?q=${encodeURIComponent('おひるね')}`)).body.conversations.some((c: any) => c.id === a.id), who);
  }
  assert.equal((await get('betsu3:honbu', `/api/audit/conversations/${a.id}`)).status, 403);
  // 他法人の保存先には何もない
  assert.equal((await blobPaths(orgB, '')).length, 0);
  assert.equal(await getJson(await storeFor(db, orgB), convPath(ids.hana!, a.id)), null);
  assert.equal((await get('hana', `/api/conversations/${a.id}`)).body.messages.length, 2, '本人は読める');
  // 書き込みは CSRF のヘッダーが要る
  assert.equal((await app.request(`/api/conversations/${a.id}`, { method: 'DELETE', headers: { cookie: jars.get('hana')! } })).status, 403);
});

test('B07：権限のある人は、保存先から読んで閲覧できる。開いたことが記録される。本文でもさがせる', async () => {
  const a = await ask('midori', '保護者への連絡帳の書き方で、気をつけることは？ めじるしはトライアングル');
  assert.equal((await get('honbu', `/api/audit/conversations/${a.id}`)).status, 403, '権限のない本部は読めない');
  const list = await get('rijicho', '/api/audit/conversations');
  const hit = list.body.conversations.find((c: any) => c.id === a.id);
  assert.ok(hit); assert.equal(hit.messages, 2); assert.equal(hit.user_name, '佐藤 みどり');
  const open = await get('rijicho', `/api/audit/conversations/${a.id}`);
  assert.equal(open.body.messages.length, 2); assert.match(open.body.messages[0].content, /トライアングル/);
  const log = await db.one(`select actor_id, detail from audit_log where org_id = $1 and action = 'audit_open' and target = $2`, [orgA, a.id]);
  assert.equal(log.actor_id, ids.rijicho); assert.equal(log.detail.owner, ids.midori);
  assert.ok((await get('rijicho', '/api/audit/log')).body.log.some((l: any) => l.action === 'audit_open' && l.target === a.id));
  assert.ok(!JSON.stringify(await db.q(`select * from audit_log`)).includes('トライアングル'), '記録に本文は入らない');
  // 本文（28 字より後ろ＝題名に入っていない所）でもさがせる
  const found = await get('rijicho', `/api/audit/conversations?q=${encodeURIComponent('トライアングル')}`);
  assert.equal(found.body.total, 1); assert.equal(found.body.conversations[0].id, a.id);
  assert.equal((await get('rijicho', `/api/audit/conversations?q=${encodeURIComponent('どこにもない言葉')}`)).body.total, 0);
});

test('A05：古い messages 表の相談は、開いたときに保存先へ移り、DB から本文が消える（まとめて移す関数もある）', async () => {
  const mk = async (who: string, q: string) => {
    const id = (await db.one(`insert into conversations (org_id, user_id, title, msg_count) values ($1,$2,$3,2) returning id`, [orgA, ids[who], q.slice(0, 28)])).id as string;
    await db.q(`insert into messages (org_id, conversation_id, role, content, created_at) values ($1,$2,'user',$3, now() - interval '2 minutes'), ($1,$2,'assistant',$4, now() - interval '1 minute')`, [orgA, id, q, '古い答え：ホールに集まります。']);
    return id;
  };
  const a = await mk('encho', '古い相談：運動会の雨のときは？');
  const r = await get('encho', `/api/conversations/${a}`);
  assert.deepEqual(r.body.messages.map((m: any) => m.role), ['user', 'assistant']); assert.match(r.body.messages[1].content, /ホール/);
  assert.equal((await db.one(`select count(*)::int as n from messages where conversation_id = $1`, [a])).n, 0);
  assert.equal((await getJson<ConvFile>(await storeFor(db, orgA), convPath(ids.encho!, a)))!.messages.length, 2);
  assert.equal((await get('encho', `/api/conversations/${a}`)).body.messages.length, 2, '2 回目も読める');
  // まとめて移す
  const b = await mk('encho', '古い相談：発表会の持ち物は？'); const c = await mk('midori', '古い相談：お迎えが遅いとき');
  const m = await migrateConsult(db, orgA);
  assert.ok(m.moved >= 2); assert.equal(m.left, 0);
  assert.equal((await db.one(`select count(*)::int as n from messages where org_id = $1`, [orgA])).n, 0);
  for (const [who, id] of [['encho', b], ['midori', c]] as const) assert.equal((await getJson<ConvFile>(await storeFor(db, orgA), convPath(ids[who]!, id)))!.messages.length, 2);
  assert.deepEqual(await migrateConsult(db, orgA), { moved: 0, left: 0 }, 'もう一度流しても同じ');
});

test('E07：自分の履歴を題名と本文でさがせる。消すと、保存先のファイルも消える', async () => {
  const a = await ask('encho', '七夕の笹かざりの作り方を教えて。あいことばはタンバリン');
  const b = await ask('encho', '給食の時間の声かけについて');
  const q = async (who: string, word: string) => (await get(who, `/api/conversations?q=${encodeURIComponent(word)}`)).body.conversations.map((c: any) => c.id);
  assert.deepEqual(await q('encho', 'タンバリン'), [a.id], '本文でさがす');
  assert.deepEqual(await q('encho', '給食'), [b.id], '題名でさがす');
  assert.deepEqual(await q('encho', 'どこにもない言葉'), []);
  assert.deepEqual(await q('hana', 'タンバリン'), [], 'ほかの人の履歴は出ない');
  assert.deepEqual(await searchBodies(await storeFor(db, orgB), [`相談履歴/${ids.encho}`], 'タンバリン'), [], '他法人の保存先からは見つからない');
  // しまった相談も、さがせば出る
  assert.equal((await call('encho', 'PATCH', `/api/conversations/${a.id}`, { archived: true })).status, 200);
  assert.deepEqual(await q('encho', 'タンバリン'), [a.id]);
  // 消す
  const path = convPath(ids.encho!, a.id); const store = await storeFor(db, orgA);
  assert.equal(await store.exists(path), true);
  assert.equal((await call('encho', 'DELETE', `/api/conversations/${a.id}`)).status, 200);
  assert.equal(await store.exists(path), false, '保存先のファイルも消える');
  assert.equal((await db.one(`select count(*)::int as n from conversations where id = $1`, [a.id])).n, 0);
  assert.equal((await get('encho', `/api/conversations/${a.id}`)).status, 404);
  assert.deepEqual(await q('encho', 'タンバリン'), []);
  assert.ok(!(await getJson<any>(store, `相談履歴/${ids.encho}/index.json`)).conversations.some((c: any) => c.id === a.id));
  assert.equal((await get('rijicho', `/api/audit/conversations/${a.id}`)).status, 404);
  assert.equal((await get('encho', `/api/conversations/${b.id}`)).status, 200, 'ほかの相談は残る');
});

test('E05：添付は保存先の「添付」に置かれ、AI へ渡る（画像は画像、文書は文字）。大きすぎ・種類ちがいは断る', async () => {
  // 文書（テキスト）
  const up = await upload('hana', 'えんそくのしおり.txt', new TextEncoder().encode('遠足の集合は 8 時 45 分、もちものは おべんとうと すいとう。'), spyApp);
  assert.equal(up.status, 200); const doc = (await up.json() as any).attachment;
  assert.equal(doc.kind, 'file'); assert.equal(doc.name, 'えんそくのしおり.txt');
  assert.deepEqual(await blobPaths(orgA, `添付/${ids.hana}/`), [`添付/${ids.hana}/${doc.id}`]);
  // 写真
  const img = (await (await upload('hana', 'しゃしん.png', PNG, spyApp)).json() as any).attachment; assert.equal(img.kind, 'image');
  const id = await newConv('hana', spyApp); seen.length = 0;
  const r = await say('hana', id, { text: 'このしおりの集合時間は？', attachments: [{ id: doc.id, name: doc.name }, { id: img.id, name: img.name }] }, spyApp);
  assert.ok(r.done);
  const last = seen.at(-1)!.at(-1)!;
  assert.match(last.content, /8 時 45 分/, '文書は、取り出した文字で渡る'); assert.match(last.content, /えんそくのしおり\.txt/);
  assert.deepEqual(last.images, [{ mime: 'image/png', data: Buffer.from(PNG).toString('base64') }], '画像は、画像として渡る');
  // 画面には添付の名前が返る（取り出した文字は返さない）
  const got = await get('hana', `/api/conversations/${id}`, spyApp);
  assert.deepEqual(got.body.messages[0].attachments, [{ id: doc.id, name: doc.name, kind: 'file' }, { id: img.id, name: img.name, kind: 'image' }]);
  assert.equal(got.body.messages[0].attachText, undefined);
  // 次の質問でも、文書の中身を覚えている（画像は その回だけ）
  await say('hana', id, { text: 'もちものは？' }, spyApp);
  const hist = seen.at(-1)!; assert.ok(hist.some((m) => m.role === 'user' && /すいとう/.test(m.content))); assert.equal(hist.at(-1)!.images, undefined);
  // 自分の添付は開ける。ほかの人・ほかの法人は 404
  const mine = await call('hana', 'GET', `/api/attachments/${img.id}`); assert.equal(mine.status, 200); assert.equal(mine.headers.get('content-type'), 'image/png');
  assert.match(mine.headers.get('content-security-policy') ?? '', /sandbox/, '添付は、専用のきびしい決まり（sandbox）で返す');
  assert.equal(new Uint8Array(await mine.arrayBuffer()).length, PNG.length);
  for (const who of ['midori', 'rijicho', 'betsu3:honbu']) assert.equal((await call(who, 'GET', `/api/attachments/${img.id}`)).status, 404, who);
  assert.equal((await say('midori', await newConv('midori', spyApp), { text: 'ぬすみ見', attachments: [{ id: img.id, name: 'x.png' }] }, spyApp)).status, 400, '他人の添付は使えない');
  // 運営者側（DB のほかの表）には残さない：置き場は保存先（試用モードの blobs）だけ
  for (const t of ['conversations', 'messages', 'ai_usage', 'audit_log']) assert.ok(!JSON.stringify(await db.q(`select * from ${t}`)).includes('8 時 45 分'), t);
  // 断るもの
  assert.equal((await upload('hana', 'big.txt', new Uint8Array(10 * 1024 * 1024 + 1).fill(65))).status, 400, '10MB をこえる');
  assert.equal((await upload('hana', 'run.exe', new Uint8Array([1, 2, 3]))).status, 400, '種類ちがい');
  assert.equal((await upload('hana', 'にせもの.png', new TextEncoder().encode('<svg onload=alert(1)>'))).status, 400, '中身が画像でない');
  assert.equal((await say('hana', id, { text: 'x', attachments: [{ id: '../../x.png' }, { id: `${id}.png`, name: 'ない' }] }, spyApp)).status, 400, 'ない添付');
  // 消すと、添付も保存先から消える
  assert.equal((await call('hana', 'DELETE', `/api/conversations/${id}`)).status, 200);
  assert.deepEqual(await blobPaths(orgA, `添付/${ids.hana}/`), []);
  // 添付の機能を止められた人は、置けない
  await call('honbu', 'PUT', '/api/features', { user: { id: ids.midori, add: [], remove: ['attach'] } });
  assert.equal((await upload('midori', 'a.txt', new TextEncoder().encode('こんにちは'))).status, 403);
  await call('honbu', 'PUT', '/api/features', { user: { id: ids.midori, add: [], remove: [] } });
});

test('E04：画面から渡した文脈は、その相談の中だけで AI に渡る（ほかのアカウントには出ない）', async () => {
  const id = await newConv('encho', spyApp); seen.length = 0;
  await say('encho', id, { text: 'ここの書き方を直して', context: { feature: 'docs', title: '保育日誌 12月5日', context: '午前：園庭で どんぐり拾い。' } }, spyApp);
  assert.match(seen.at(-1)![0]!.content, /保育日誌 12月5日/); assert.match(seen.at(-1)![0]!.content, /どんぐり拾い/);
  await say('encho', id, { text: 'もう少し短く' }, spyApp);
  assert.match(seen.at(-1)![0]!.content, /どんぐり拾い/, '同じ相談の中では、つづけて使う');
  assert.deepEqual((await get('encho', `/api/conversations/${id}`, spyApp)).body.context, { feature: 'docs', title: '保育日誌 12月5日' });
  const other = await newConv('hana', spyApp); await say('hana', other, { text: 'こんにちは' }, spyApp);
  assert.ok(!/どんぐり拾い/.test(seen.at(-1)![0]!.content), 'ほかのアカウントの相談には出ない');
  assert.equal((await get('hana', `/api/conversations/${id}`, spyApp)).status, 404);
});

test('E06：絵をつくる。アカウントごと・法人ごとの月の上限。絵は保存先へ。利用は images の数で記録', async () => {
  await db.q(`update orgs set settings = settings || '{"imageUserMonthlyLimit": 2}'::jsonb where id = $1`, [orgA]);
  for (const u of ['hana', 'midori', 'encho']) await login(u);     // 設定を読み直すため
  const id = await newConv('hana', spyApp); drawn = 0;
  const q0 = await get('hana', '/api/images/quota', spyApp);
  assert.deepEqual(q0.body.user, { limit: 2, used: 0, left: 2 }); assert.equal(q0.body.org.limit, 200, '法人の上限の既定値');
  const r1 = await call('hana', 'POST', `/api/conversations/${id}/images`, { prompt: 'クリスマス会のサンタの絵。ひみつはマラカス' }, spyApp);
  assert.equal(r1.status, 200); const d1 = await r1.json() as any;
  const imageId = d1.messages[1].images[0].id as string; assert.match(imageId, /\.png$/); assert.equal(d1.quota.user.left, 1);
  assert.deepEqual(await blobPaths(orgA, `画像/${ids.hana}/`), [`画像/${ids.hana}/${imageId}`], '絵は保存先の「画像」へ');
  const pic = await call('hana', 'GET', `/api/images/${imageId}`, undefined, spyApp); assert.equal(pic.status, 200); assert.equal(pic.headers.get('content-type'), 'image/png');
  await pic.arrayBuffer();
  for (const who of ['midori', 'rijicho', 'betsu3:honbu']) assert.equal((await call(who, 'GET', `/api/images/${imageId}`, undefined, spyApp)).status, 404, who);
  // 相談の中に残る（保存先）。利用の記録は数だけ
  assert.equal((await get('hana', `/api/conversations/${id}`, spyApp)).body.messages[1].images[0].id, imageId);
  const use = await db.q(`select images, ok, provider, model, user_id from ai_usage where org_id = $1 and feature = 'image'`, [orgA]);
  assert.deepEqual(use.map((u: any) => [u.images, u.ok, u.user_id]), [[1, true, ids.hana]]);
  assert.ok(!JSON.stringify(await db.q(`select * from ai_usage`)).includes('マラカス'), 'どんな絵かは記録しない');
  // アカウントの上限（2 枚）
  assert.equal((await call('hana', 'POST', `/api/conversations/${id}/images`, { prompt: 'ゆきだるま' }, spyApp)).status, 200);
  const over = await call('hana', 'POST', `/api/conversations/${id}/images`, { prompt: 'もう 1 枚' }, spyApp);
  assert.equal(over.status, 429); assert.equal((await over.json() as any).error.code, 'IMAGE_LIMIT'); assert.equal(drawn, 2, '上限のあとは AI を呼ばない');
  // 法人の上限（運営者の設定）：法人で 3 枚まで → みどりは 1 枚だけ
  await db.q(`update orgs set op_settings = op_settings || '{"imageMonthlyLimit": 3}'::jsonb where id = $1`, [orgA]); await login('midori');
  const mid = await newConv('midori', spyApp);
  assert.equal((await call('midori', 'POST', `/api/conversations/${mid}/images`, { prompt: 'おひさま' }, spyApp)).status, 200);
  assert.equal((await call('midori', 'POST', `/api/conversations/${mid}/images`, { prompt: 'にじ' }, spyApp)).status, 429);
  assert.equal(drawn, 3);
  // 機能を止められた人は使えない／消すと絵も保存先から消える
  await call('honbu', 'PUT', '/api/features', { user: { id: ids.encho, add: [], remove: ['image'] } });
  assert.equal((await call('encho', 'POST', `/api/conversations/${await newConv('encho', spyApp)}/images`, { prompt: 'ねこ' }, spyApp)).status, 403);
  await call('honbu', 'PUT', '/api/features', { user: { id: ids.encho, add: [], remove: [] } });
  assert.equal((await call('hana', 'DELETE', `/api/conversations/${id}`, undefined, spyApp)).status, 200);
  assert.deepEqual(await blobPaths(orgA, `画像/${ids.hana}/`), []);
  await db.q(`update orgs set op_settings = op_settings - 'imageMonthlyLimit', settings = settings - 'imageUserMonthlyLimit' where id = $1`, [orgA]);
});

test('E06・E08：鍵がないとき、見本の設定なら「見本の絵」（SVG）を見本と明示して返す。本番ではエラー', async () => {
  const sample = makeImager({ AI_SAMPLE: '1' } as any); assert.equal(sample.sample, true);
  const s = await sample.generate('なんでも'); assert.equal(s.sample, true); assert.equal(s.ext, 'svg');
  const svg = new TextDecoder().decode(sampleSvg()); assert.match(svg, /見本/); assert.ok(!/<script|onload|href/i.test(svg));
  await assert.rejects(makeImager({ DATABASE_URL: 'postgres://x' } as any).generate('ねこ'), (e: any) => e.code === 'AI_KEY_MISSING');
  await assert.rejects(makeImager({ OPENAI_API_KEY: 'k', DATABASE_URL: 'postgres://x' } as any).generate('ねこ'), (e: any) => e.code === 'AI_MODEL', 'モデル名は環境変数。なければ分かるエラー');
  assert.equal(sniffImage(PNG), 'image/png'); assert.equal(sniffImage(sampleSvg()), null);
  // 画面の API：見本の絵には sample の印。SVG は、スクリプトが動かない形で返す
  await login('encho'); const id = await newConv('encho');
  const r = await call('encho', 'POST', `/api/conversations/${id}/images`, { prompt: 'うさぎ' });
  assert.equal(r.status, 200); const d = await r.json() as any;
  assert.equal(d.messages[1].sample, true); assert.match(d.messages[1].content, /見本/); assert.match(d.messages[1].images[0].id, /\.svg$/);
  const pic = await call('encho', 'GET', `/api/images/${d.messages[1].images[0].id}`);
  assert.equal(pic.headers.get('content-type'), 'image/svg+xml'); assert.equal(pic.headers.get('x-content-type-options'), 'nosniff');
  await pic.arrayBuffer();
});

test('B04：氏名らしい語と、病気・アレルギー・住所などの語が いっしょのときだけ警告する（氏名だけでは出さない）', () => {
  const warn = (t: string) => piiCheck(t).warn;
  // 警告する
  assert.equal(warn('はなちゃんは卵アレルギーがあります。給食のときの配慮を教えて'), true);
  assert.deepEqual(piiCheck('たろうくんは ぜんそくの持病があり、お母さんの勤務先は市役所です').topics, ['持病・病気', '保護者の職業・勤め先']);
  assert.equal(warn('山田さんの住所は みほん市1丁目2番地です'), true);
  assert.equal(warn('氏名：鈴木一郎　電話番号 090-1234-5678'), true);
  assert.equal(warn('ユウトくんの家は ひとり親で、年収のことで相談がありました'), true);
  assert.equal(warn('美咲ちゃんに発達の遅れがあるかもしれないと診断されました'), true);
  // 警告しない：氏名だけ
  assert.equal(warn('はなちゃんが、きょう はじめて さかあがりを しました'), false);
  assert.equal(warn('たろうくんと じろうくんが けんかをしました。どう声をかける？'), false);
  // 警告しない：話題だけ（名前がない）
  assert.equal(warn('卵アレルギーの子への給食の配慮を教えてください'), false);
  assert.equal(warn('保護者から、離婚のことで相談されたときの聞き方は？'), false);
  assert.equal(warn('お母さんから アレルギーの相談がありました。みなさんは どうしていますか'), false);
  assert.equal(warn('たくさんの子が かぜで休んでいます。病気の広がりを防ぐには？'), false);
  assert.equal(warn('Aさんは卵アレルギーです'), false, '「Aさん」のように変えてあれば出さない');
  assert.equal(warn(''), false);
  assert.deepEqual(findNames('はなちゃんのお母さん'), ['はなちゃん']);
  assert.deepEqual(findNames('保護者さん、職員さん、園長先生、みなさん'), []);
});
