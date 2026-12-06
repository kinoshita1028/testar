// 書類（D01〜D07・A03・A04・A08）の確かめ：階層、書類ボタンの設定、役割で見えない書類は 404、足りない所だけ聞く、
// 確認依頼・裏付けチェックはオプション、中身は保存先へ（DB に本文を残さない）、同時保存は別保存。
// 手元用の DB（メモリ上）と見本の AI で動く。保存先は試用モード（blobs 表）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from 'fflate';
import { openDb, type Db } from '../server/db.ts';
import { fakeAi } from '../server/ai.ts';
import { createApp } from '../server/app.ts';
import { hashPassword } from '../server/auth.ts';
import { seedDemo, DEMO_PASSWORD } from '../tools/seed.ts';
import { STD_TEMPLATES, stdTemplate, buildTemplate } from '../server/std_templates.ts';
import { migrateDocs } from '../server/docs.ts';

let db: Db; let app: ReturnType<typeof createApp>; let wild: ReturnType<typeof createApp>;
const jars = new Map<string, string>();
async function call(who: string | null, method: string, path: string, body?: unknown, on = app) {
  const h: Record<string, string> = { 'x-hoiku': '1' }; if (who) h.cookie = jars.get(who)!;
  if (body !== undefined && !(body instanceof FormData)) h['content-type'] = 'application/json';
  return on.request(path, { method, headers: h, body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body) });
}
const j = async (who: string, method: string, path: string, body?: unknown, on = app) => { const r = await call(who, method, path, body, on); return { status: r.status, body: (await r.json().catch(() => null)) as any }; };
const get = (who: string, path: string) => j(who, 'GET', path);
async function login(loginId: string, orgCode = 'mihon', password = DEMO_PASSWORD) {
  const r = await call(null, 'POST', '/api/login', { orgCode, loginId, password });
  assert.equal(r.status, 200, loginId); jars.set(loginId, r.headers.get('set-cookie')!.split(';')[0]!);
}
const blob = async (path: string) => { const r = await db.one<{ bytes: Uint8Array }>(`select b.bytes from blobs b join orgs o on o.id = b.org_id where o.code = 'mihon' and b.path = $1`, [path]); return r ? new Uint8Array(r.bytes) : null; };
const blobPaths = async (prefix: string) => (await db.q<{ path: string }>(`select b.path from blobs b join orgs o on o.id = b.org_id where o.code = 'mihon' and b.path like $1 order by b.path`, [prefix + '%'])).map((r) => r.path);
let me: any; let cls: any; let menu: any;
const btnOf = (key: string) => menu.buttons.find((b: any) => b.name === STD_TEMPLATES.find((t) => t.key === key)!.name.replace(/（標準）$/, ''));

before(async () => {
  db = await openDb({ dataDir: ':memory:' });
  await seedDemo(db, fakeAi());
  const o = await db.one(`insert into orgs (code, name) values ('betsu', 'べつの法人（テスト）') returning id`);
  await db.q(`insert into users (org_id, login_id, name, role, pw_hash, must_change, is_owner) values ($1,'betsu','べつの 本部','hq',$2,false,true)`, [o.id, await hashPassword(DEMO_PASSWORD)]);
  app = createApp({ db, ai: fakeAi(), now: () => new Date() });
  // メモにない数字を かってに足す AI（裏付けチェックの確かめ用）
  const base = fakeAi();
  wild = createApp({ db, now: () => new Date(), ai: { ...base, async json(messages: any[]) {
    const u = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
    const keys = [...u.matchAll(/^- ([A-Za-z_0-9]+)（/gm)].map((m) => m[1]!);
    return { data: { fields: Object.fromEntries(keys.map((k) => [k, '5人が転んだ。'])), unsure: [] }, usage: { in: 1, out: 1 }, provider: 'sample', model: 'sample' };
  } } as any });
  for (const u of ['rijicho', 'honbu', 'encho', 'hana', 'midori', 'sora']) await login(u);
  await login('betsu', 'betsu');
  me = (await get('hana', '/api/me')).body; cls = me.classes.find((c: any) => c.mine);
  menu = (await get('hana', '/api/doc-menu')).body;
});
after(async () => { await db.close(); });

test('D02：標準ひな形は Excel と Word で作られ、欄を読めて、記入できる', () => {
  assert.ok(STD_TEMPLATES.length >= 5);
  assert.ok(STD_TEMPLATES.some((t) => t.kind === 'xlsx') && STD_TEMPLATES.some((t) => t.kind === 'docx'));
  for (const d of STD_TEMPLATES) {
    const t = stdTemplate(d.key)!; assert.equal(t.fields.length, d.rows.length, d.key);
    assert.ok(t.fields.some((f) => f.kind === 'auto') && t.fields.some((f) => f.kind === 'text' && f.ai), d.key);
  }
  assert.equal(buildTemplate('x', 'docx', [{ label: '{{わるい}}名前' }, { label: '' }, { label: '内容', long: true }, { label: '内容' }]).fields.length, 2, '目印の記号・空・重なりは除く');
});

test('D01：業務カテゴリーは階層。標準の並びが入り、本部だけが足したり動かしたりできる', async () => {
  const cats = menu.categories; const top = cats.filter((c: any) => !c.parentId).map((c: any) => c.name);
  assert.ok(top.includes('保育の記録') && top.includes('安全・ヒヤリハット'));
  const nisshi = cats.find((c: any) => c.name === '日誌'); assert.equal(cats.find((c: any) => c.id === nisshi.parentId).name, '保育の記録');
  assert.equal(btnOf('nisshi').categoryId, nisshi.id); assert.equal(btnOf('nisshi').standard, true);
  assert.ok(!top.includes('監査'), '使える書類のないカテゴリーは、職員には出ない');
  // 2 回開いても、標準は 1 回しか入らない
  const again = (await get('hana', '/api/doc-menu')).body; assert.equal(again.buttons.length, menu.buttons.length);
  // 本部：下にカテゴリーを足す。自分の中や、輪になる場所には入れられない
  const all = (await get('honbu', '/api/doc-settings')).body;
  const parent = all.categories.find((c: any) => c.name === '行事');
  const made = await j('honbu', 'POST', '/api/doc-categories', { name: '運動会', parentId: parent.id }); assert.equal(made.status, 200);
  const child = await j('honbu', 'POST', '/api/doc-categories', { name: '係の計画', parentId: made.body.id }); assert.equal(child.status, 200);
  assert.equal((await j('honbu', 'PUT', `/api/doc-categories/${parent.id}`, { name: '行事', parentId: child.body.id })).status, 400);
  assert.equal((await j('honbu', 'PUT', `/api/doc-categories/${made.body.id}`, { name: '運動会', parentId: made.body.id })).status, 400);
  assert.equal((await j('honbu', 'PUT', `/api/doc-categories/${made.body.id}`, { name: 'うんどう会', parentId: parent.id })).status, 200);
  // 職員・園長・ほかの法人は、設定をさわれない
  assert.equal((await j('hana', 'POST', '/api/doc-categories', { name: 'だめ' })).status, 403);
  assert.equal((await get('encho', '/api/doc-settings')).status, 403);
  assert.equal((await j('betsu', 'PUT', `/api/doc-categories/${made.body.id}`, { name: 'のっとり' })).status, 404);
  assert.equal((await j('betsu', 'DELETE', `/api/doc-categories/${made.body.id}`)).status, 404);
  // 親を消すと、中のカテゴリーも消える
  assert.equal((await j('honbu', 'DELETE', `/api/doc-categories/${made.body.id}`)).status, 200);
  assert.ok(!(await get('honbu', '/api/doc-settings')).body.categories.some((c: any) => c.id === child.body.id));
});

test('D03：書類ボタンごとの設定を本部が足せる。ほかの法人のひな形・資料・アカウントは入らない', async () => {
  const all = (await get('honbu', '/api/doc-settings')).body;
  const hana = all.users.find((u: any) => u.name === '山田 はな'); const mat = all.materials[0]; const tpl = all.templates[0];
  const betsuUser = await db.one(`select u.id from users u join orgs o on o.id = u.org_id where o.code = 'betsu'`);
  const made = await j('honbu', 'POST', '/api/doc-buttons', { name: '購入のお願い', note: '10 万円までの買い物', categoryId: all.categories.find((c: any) => c.name === '労務・契約').id, templateId: tpl.id, level: 'leader',
    userIds: [hana.id, betsuUser.id], instruction: 'ていねいな言い方で書く。', inputs: [{ label: '金額', question: 'いくらですか？', words: '円、金額' }, { label: '' }], refs: { materials: [mat.id, betsuUser.id], folders: ['資料/本部'] },
    saveDir: '完成書類/購入/2026', needReview: true, needGrounding: true });
  assert.equal(made.status, 200);
  const b = (await get('honbu', '/api/doc-settings')).body.buttons.find((x: any) => x.id === made.body.id);
  assert.deepEqual([b.level, b.userIds, b.refs, b.saveDir, b.needReview, b.needGrounding, b.instruction], ['leader', [hana.id], { materials: [mat.id], folders: ['資料/本部'] }, '購入/2026', true, true, 'ていねいな言い方で書く。']);
  assert.deepEqual(b.inputs.map((i: any) => [i.label, i.words, i.required]), [['金額', ['円', '金額'], true]]);
  // 既定は、確認依頼も裏付けチェックも切
  const plain = await j('honbu', 'POST', '/api/doc-buttons', { name: 'ただの書類', stdKey: 'kaigi' });
  const p = (await get('honbu', '/api/doc-settings')).body.buttons.find((x: any) => x.id === plain.body.id);
  assert.deepEqual([p.needReview, p.needGrounding, p.level, p.stdKey], [false, false, 'all', 'kaigi']);
  // わるい入力：保存先の外へ出る道、ほかの法人のひな形
  assert.equal((await j('honbu', 'POST', '/api/doc-buttons', { name: 'x', saveDir: '../よそ' })).status, 400);
  const betsuTpl = await db.one(`insert into templates (org_id, name, filename, kind, fields, published) select id, 'べつ', 'b.docx', 'docx', '[]'::jsonb, true from orgs where code = 'betsu' returning id`);
  assert.equal((await j('honbu', 'POST', '/api/doc-buttons', { name: 'x', templateId: betsuTpl.id })).status, 400);
  assert.equal((await j('betsu', 'PUT', `/api/doc-buttons/${made.body.id}`, { name: 'のっとり' })).status, 404);
  assert.equal((await j('hana', 'POST', '/api/doc-buttons', { name: 'だめ' })).status, 403);
  assert.equal((await j('honbu', 'DELETE', `/api/doc-buttons/${plain.body.id}`)).status, 200);
});

test('役割で見えない書類は 404（一覧にも出ない）。名指しのアカウントと、機能を足した人には見える', async () => {
  const hq = await j('honbu', 'POST', '/api/doc-buttons', { name: '本部だけの書類', stdKey: 'kaigi', level: 'hq' });
  const leader = await j('honbu', 'POST', '/api/doc-buttons', { name: '園長・主任の書類', stdKey: 'kaigi', level: 'leader' });
  const off = await j('honbu', 'POST', '/api/doc-buttons', { name: 'まだ使えない書類', stdKey: 'kaigi', published: false });
  const n2 = (await get('honbu', '/api/doc-settings')).body.nurseries.find((n: any) => /第二/.test(n.name));
  const other = await j('honbu', 'POST', '/api/doc-buttons', { name: '第二だけの書類', stdKey: 'kaigi', nurseryId: n2.id });
  const names = (who: string) => get(who, '/api/doc-menu').then((r) => r.body.buttons.map((b: any) => b.name));
  const mine = await names('hana');
  for (const n of ['本部だけの書類', '園長・主任の書類', 'まだ使えない書類', '第二だけの書類', '監査の自己点検メモ', '行事計画']) assert.ok(!mine.includes(n), n);
  for (const id of [hq.body.id, leader.body.id, off.body.id, other.body.id]) {
    assert.equal((await get('hana', `/api/doc-buttons/${id}`)).status, 404);
    assert.equal((await get('hana', `/api/doc-buttons/${id}/template`)).status, 404);
    assert.equal((await j('hana', 'POST', '/api/documents', { buttonId: id, date: me.today, classId: cls.id })).status, 404);
    assert.equal((await j('hana', 'PUT', '/api/doc-favorites', { id, on: true })).status, 404);
    assert.equal((await get('betsu', `/api/doc-buttons/${id}`)).status, 404);
  }
  const enchoNames = await names('encho');
  assert.ok(enchoNames.includes('園長・主任の書類') && enchoNames.includes('行事計画') && !enchoNames.includes('本部だけの書類') && !enchoNames.includes('第二だけの書類'));
  assert.ok((await names('sora')).includes('第二だけの書類'));
  assert.ok((await names('honbu')).includes('本部だけの書類'));
  // 本部が、山田さんを名指しで許す → 見える。機能キー（園長・主任向けの書類）を足しても見える
  const set = (await get('honbu', '/api/doc-settings')).body; const hana = set.users.find((u: any) => u.name === '山田 はな');
  await j('honbu', 'PUT', `/api/doc-buttons/${hq.body.id}`, { name: '本部だけの書類', stdKey: 'kaigi', level: 'hq', userIds: [hana.id] });
  assert.equal((await get('hana', `/api/doc-buttons/${hq.body.id}`)).status, 200);
  await j('honbu', 'PUT', '/api/features', { user: { id: hana.id, add: ['docs_leader'] } });
  assert.equal((await get('hana', `/api/doc-buttons/${leader.body.id}`)).status, 200);
  await j('honbu', 'PUT', '/api/features', { user: { id: hana.id, add: [] } });
  assert.equal((await get('hana', `/api/doc-buttons/${leader.body.id}`)).status, 404);
  // ほかの法人の書類は、ID を知っていても開けない
  const d = await j('hana', 'POST', '/api/documents', { buttonId: btnOf('kaigi').id, date: me.today });
  assert.equal(d.status, 200);
  for (const [m, p, b] of [['GET', '', undefined], ['PUT', '', { memo: 'x', vals: {}, flags: [], version: 1 }], ['POST', '/draft', { memo: 'のっとりのメモ' }], ['POST', '/status', { action: 'finish', downloadOnly: true }], ['GET', '/file', undefined], ['DELETE', '', undefined]] as const)
    assert.equal((await call('betsu', m, `/api/documents/${d.body.id}${p}`, b)).status, 404, `${m} ${p}`);
  assert.equal((await call('midori', 'GET', `/api/documents/${d.body.id}`)).status, 404, 'ほかの保育士にも見えない');
});

test('お気に入りは、アカウントごと', async () => {
  const id = btnOf('hiyari').id;
  assert.equal((await j('hana', 'PUT', '/api/doc-favorites', { id, on: true })).status, 200);
  assert.equal((await get('hana', '/api/doc-menu')).body.buttons.find((b: any) => b.id === id).fav, true);
  assert.equal((await get('midori', '/api/doc-menu')).body.buttons.find((b: any) => b.id === id).fav, false);
  await j('hana', 'PUT', '/api/doc-favorites', { id, on: false });
  assert.equal((await get('hana', '/api/doc-menu')).body.buttons.find((b: any) => b.id === id).fav, false);
});

test('D04・D07：ヒヤリハットは標準ひな形で作れる。足りない項目だけを聞き、答えたら下書きができる（氏名は可）', async () => {
  const detail = (await get('hana', `/api/doc-buttons/${btnOf('hiyari').id}`)).body;
  assert.equal(detail.template.source, 'std'); assert.equal(detail.needsClass, false); assert.equal(detail.button.needReview, false); assert.equal(detail.button.needGrounding, false);
  const d = (await j('hana', 'POST', '/api/documents', { buttonId: btnOf('hiyari').id, date: me.today })).body;
  // 場所と出来事は書いてある。時間と対応は書いていない → その 2 つだけ聞く
  const memo = '園庭のすべり台で、ひろくんが足をすべらせて転んだ。けがはなかった。';
  const q = await j('hana', 'POST', `/api/documents/${d.id}/draft`, { memo });
  assert.equal(q.status, 200); assert.deepEqual(q.body.questions.map((x: any) => x.label), ['起きた時間', 'そのときの対応']); assert.equal(q.body.vals, undefined);
  // 1 つ答える → 残りだけ聞く
  const q2 = await j('hana', 'POST', `/api/documents/${d.id}/draft`, { memo, answers: { when: '10時ごろ' } });
  assert.deepEqual(q2.body.questions.map((x: any) => x.label), ['そのときの対応']);
  // 答えて進む（分からない項目は とばせる）
  const dr = await j('hana', 'POST', `/api/documents/${d.id}/draft`, { memo, answers: { when: '10時ごろ', action: '' }, skipQuestions: true });
  assert.equal(dr.status, 200); assert.equal(dr.body.questions, undefined);
  assert.ok(dr.body.memo.includes('起きた時間：10時ごろ'), '答えは、メモの後ろに足される');
  assert.deepEqual(dr.body.flags, [], '裏付けチェックが切の書類には、印が付かない');
  // ぜんぶ書いてあれば、何も聞かない
  const full = await j('hana', 'POST', `/api/documents/${d.id}/draft`, { memo: memo + ' 午前10時ごろ。すぐに声をかけて、全身を確認した。' });
  assert.equal(full.body.questions, undefined); assert.ok(full.body.vals);
});

test('D05・D06：確認依頼と裏付けチェックは、書類ごとのオプション（既定は切。入のときだけ働く）', async () => {
  const memo = '職員会議。運動会の係を話し合った。決まったこと：用具係は主任がする。';
  // 切の書類：メモにない数字を AI が足しても印は付かず、本人の確認だけで できあがりにできる。確認のお願いはできない
  const d = (await j('hana', 'POST', '/api/documents', { buttonId: btnOf('kaigi').id, date: me.today })).body;
  const dr = await j('hana', 'POST', `/api/documents/${d.id}/draft`, { memo }, wild);
  assert.ok(Object.values(dr.body.vals).some((v) => String(v).includes('5人'))); assert.deepEqual(dr.body.flags, []);
  const doc = (await get('hana', `/api/documents/${d.id}`)).body.document; assert.deepEqual([doc.needReview, doc.needGrounding], [false, false]);
  const s = await j('hana', 'PUT', `/api/documents/${d.id}`, { memo, vals: dr.body.vals, flags: dr.body.flags, version: 1 });
  assert.equal((await j('hana', 'POST', `/api/documents/${d.id}/status`, { action: 'request' })).body.error.code, 'NO_REVIEW');
  const fin = await j('hana', 'POST', `/api/documents/${d.id}/status`, { action: 'finish' });
  assert.equal(fin.status, 200); assert.equal(fin.body.status, 'done'); assert.equal(fin.body.saved.path, `完成書類/会議録/会議録 ${doc.title.split(' ')[1]}.docx`);
  assert.ok(s.body.version > 1);
  // 入の書類（本部向けの見本）：印が付き、片づけるまで進めない。本人だけでは できあがりにできず、確認のあとで保存先に置かれる
  const kansa = (await get('honbu', '/api/doc-menu')).body.buttons.find((b: any) => b.name === '監査の自己点検メモ');
  assert.deepEqual([kansa.needReview, kansa.needGrounding], [true, true]);
  const k = (await j('honbu', 'POST', '/api/documents', { buttonId: kansa.id, date: me.today })).body;   // 本部の人も書類を作れる
  const kd = await j('honbu', 'POST', `/api/documents/${k.id}/draft`, { memo: '避難訓練の記録を点検した。足りない月はなかった。', skipQuestions: true }, wild);
  assert.ok(kd.body.flags.length > 0 && kd.body.flags.every((f: any) => f.reason === '入力メモにない数字です'));
  let saved = await j('honbu', 'PUT', `/api/documents/${k.id}`, { memo: kd.body.memo, vals: kd.body.vals, flags: kd.body.flags, version: 1 });
  assert.equal((await j('honbu', 'POST', `/api/documents/${k.id}/status`, { action: 'request' })).body.error.code, 'NEEDS_CHECK');
  assert.equal((await get('honbu', `/api/documents/${k.id}/file`)).status, 400);
  saved = await j('honbu', 'PUT', `/api/documents/${k.id}`, { memo: kd.body.memo, vals: kd.body.vals, flags: kd.body.flags.map((f: any) => ({ ...f, resolved: true })), version: saved.body.version });
  assert.equal((await j('honbu', 'POST', `/api/documents/${k.id}/status`, { action: 'finish' })).body.error.code, 'NEEDS_REVIEW');
  const req = await j('honbu', 'POST', `/api/documents/${k.id}/status`, { action: 'request' });
  assert.equal(req.body.status, 'requested'); assert.equal(req.body.saved, null, '確認の前は、まだ保存先に置かない');
  assert.equal((await j('honbu', 'POST', `/api/documents/${k.id}/status`, { action: 'confirm' })).status, 400, '書いた本人は確認できない');
  const ok = await j('rijicho', 'POST', `/api/documents/${k.id}/status`, { action: 'confirm', comment: '確認しました' });
  assert.equal(ok.body.status, 'confirmed'); assert.match(ok.body.saved.path, /^完成書類\/監査\/監査の自己点検メモ .+\.docx$/);
  assert.ok(await blob(ok.body.saved.path));
  // 確認・差し戻しのコメントは、DB ではなく保存先に置く。画面には、これまでどおり出る
  assert.equal((await db.one('select review_comment from documents where id = $1', [k.id])).review_comment, '');
  assert.equal((await get('honbu', `/api/documents/${k.id}`)).body.document.review_comment, '確認しました');
  // 確認済みを直すと、再確認待ちに戻る
  const v = (await get('honbu', `/api/documents/${k.id}`)).body.document;
  assert.equal((await j('honbu', 'PUT', `/api/documents/${k.id}`, { memo: v.memo, vals: v.vals, flags: v.flags, version: v.version })).body.status, 'recheck');
});

test('A03・A04：下書きと完成書類は保存先へ。DB の documents には本文が残らない。ひな形の原本は変わらない', async () => {
  const d = (await j('hana', 'POST', '/api/documents', { buttonId: btnOf('nisshi').id, date: me.today, classId: cls.id })).body;
  const memo = '天気は晴れ。出席16人、欠席2人。\n午前は園庭でどんぐり拾い。ひろくんが「ぼうしみたい」と言っていた。\n給食はみんなよく食べた。';
  const dr = (await j('hana', 'POST', `/api/documents/${d.id}/draft`, { memo, skipQuestions: true })).body;
  const saved = await j('hana', 'PUT', `/api/documents/${d.id}`, { memo, vals: dr.vals, flags: [], version: 1 });
  assert.equal(saved.status, 200);
  // DB：参照情報と状態だけ
  const row = await db.one('select * from documents where id = $1', [d.id]);
  assert.equal(row.memo, ''); assert.deepEqual(row.vals, {}); assert.deepEqual(row.flags, []);
  assert.equal(row.store_path, `下書き/${me.user.id}/${d.id}.json`); assert.ok(row.store_ref && row.store_at);
  assert.ok(!JSON.stringify(row).includes('どんぐり'), 'documents の行に、書いた言葉が入っていない');
  // 保存先：下書きの中身（あとで再開できる）
  const draft = JSON.parse(strFromU8((await blob(row.store_path))!));
  assert.equal(draft.memo, memo); assert.ok(Object.values(draft.vals).some((v) => String(v).includes('どんぐり')));
  const reopened = (await get('hana', `/api/documents/${d.id}`)).body.document;
  assert.equal(reopened.memo, memo); assert.deepEqual(reopened.vals, dr.vals); assert.equal(reopened.status, 'draft');
  assert.ok((await get('hana', '/api/home')).body.drafts.some((x: any) => x.id === d.id), 'ホームから再開できる');
  // できあがり → 書類ごとに決めたフォルダへ
  const fin = await j('hana', 'POST', `/api/documents/${d.id}/status`, { action: 'finish' });
  assert.equal(fin.body.saved.conflict, false); assert.match(fin.body.saved.path, /^完成書類\/保育日誌\/保育日誌 .+ぱんだ組\.xlsx$/);
  const out = unzipSync((await blob(fin.body.saved.path))!);
  const xml = Object.entries(out).filter(([n]) => /sheet\d+\.xml$/.test(n)).map(([, b]) => strFromU8(b)).join('');
  assert.ok(xml.includes('どんぐり拾い') && xml.includes('ぱんだ組') && xml.includes('山田 はな') && !xml.includes('{{'));
  const after = await db.one('select status, final_path, final_ref, save_dir from documents where id = $1', [d.id]);
  assert.deepEqual([after.status, after.final_path, after.save_dir], ['done', fin.body.saved.path, '保育日誌']);
  // ひな形の原本（標準）は、目印のまま
  const orig = await call('hana', 'GET', `/api/doc-buttons/${btnOf('nisshi').id}/template`);
  assert.ok(strFromU8(unzipSync(new Uint8Array(await orig.arrayBuffer()))['xl/worksheets/sheet1.xml']!).includes('{{主な活動}}'));
  // 直して保存すると下書きに戻り、もう一度できあがりにすると、自分のファイルは入れかわる（別保存にはならない）
  const v = (await get('hana', `/api/documents/${d.id}`)).body.document;
  assert.equal((await j('hana', 'PUT', `/api/documents/${d.id}`, { memo, vals: { ...v.vals, notes: 'x' }, flags: [], version: v.version })).body.status, 'draft');
  const fin2 = await j('hana', 'POST', `/api/documents/${d.id}/status`, { action: 'finish' });
  assert.deepEqual(fin2.body.saved, fin.body.saved);
  // 消すと、下書きの中身も消える（完成書類は残る）
  assert.equal((await call('hana', 'DELETE', `/api/documents/${d.id}`)).status, 200);
  assert.equal(await blob(row.store_path), null); assert.ok(await blob(fin.body.saved.path));
});

test('保存先のフォルダが決まっていない書類：選ぶ か ダウンロードだけ', async () => {
  const b = await j('honbu', 'POST', '/api/doc-buttons', { name: 'フォルダなしの書類', stdKey: 'kaigi' });
  const mk = async () => { const d = (await j('hana', 'POST', '/api/documents', { buttonId: b.body.id, date: me.today })).body; await j('hana', 'PUT', `/api/documents/${d.id}`, { memo: 'メモ', vals: {}, flags: [], version: 1 }); return d.id as string; };
  const a = await mk();
  assert.equal((await j('hana', 'POST', `/api/documents/${a}/status`, { action: 'finish' })).body.error.code, 'NEED_FOLDER');
  assert.equal((await j('hana', 'POST', `/api/documents/${a}/status`, { action: 'finish', saveDir: '../../資料' })).status, 400);
  const dl = await j('hana', 'POST', `/api/documents/${a}/status`, { action: 'finish', downloadOnly: true });
  assert.equal(dl.body.status, 'done'); assert.equal(dl.body.saved, null);
  assert.equal((await call('hana', 'GET', `/api/documents/${a}/file`)).status, 200);
  const c = await mk();
  const fin = await j('hana', 'POST', `/api/documents/${c}/status`, { action: 'finish', saveDir: 'えらんだ場所' });
  assert.match(fin.body.saved.path, /^完成書類\/えらんだ場所\//);
  assert.ok((await get('hana', '/api/doc-folders')).body.folders.includes('えらんだ場所'));
});

test('A08：同時に保存したら、上書きせずに別保存（下書きも、完成書類も）', async () => {
  const btn = btnOf('kaigi').id;
  const d = (await j('hana', 'POST', '/api/documents', { buttonId: btn, date: '2026-07-01' })).body;
  const first = await j('hana', 'PUT', `/api/documents/${d.id}`, { memo: 'はじめの端末', vals: {}, flags: [], version: 1 });
  assert.equal(first.body.copied, undefined);
  // 古い版のまま、ほかの端末から保存 → 別保存の書類になる。もとの中身は そのまま
  const stale = await j('hana', 'PUT', `/api/documents/${d.id}`, { memo: 'あとの端末', vals: {}, flags: [], version: 1 });
  assert.equal(stale.body.copied, true); assert.notEqual(stale.body.id, d.id);
  assert.equal((await get('hana', `/api/documents/${d.id}`)).body.document.memo, 'はじめの端末');
  const cp = (await get('hana', `/api/documents/${stale.body.id}`)).body.document;
  assert.equal(cp.memo, 'あとの端末'); assert.ok(cp.title.endsWith('（別保存）'));
  // 保存先の中で、下書きが先に書きかえられていた（版は合っている）→ これも別保存
  const path = `下書き/${me.user.id}/${d.id}.json`;
  await db.q(`update blobs set updated_at = now() + interval '5 seconds' where path = $1`, [path]);
  const clash = await j('hana', 'PUT', `/api/documents/${d.id}`, { memo: '三つめ', vals: {}, flags: [], version: first.body.version });
  assert.equal(clash.body.copied, true);
  assert.match((await db.one('select store_path from documents where id = $1', [clash.body.id])).store_path, /（別保存 /);
  assert.equal(JSON.parse(strFromU8((await blob(path))!)).memo, 'はじめの端末', '先にあった下書きは、上書きされていない');
  // 完成書類：同じ名前のファイルを ほかの書類が先に置いていたら、別の名前で置いて知らせる
  const e = (await j('hana', 'POST', '/api/documents', { buttonId: btn, date: '2026-07-02' })).body;
  const f = (await j('hana', 'POST', '/api/documents', { buttonId: btn, date: '2026-07-02' })).body;
  assert.ok(f.same.some((x: any) => x.id === e.id), '同じ日の書類があることを知らせる');
  for (const id of [e.id, f.id]) await j('hana', 'PUT', `/api/documents/${id}`, { memo: 'メモ', vals: {}, flags: [], version: 1 });
  const one = await j('hana', 'POST', `/api/documents/${e.id}/status`, { action: 'finish' });
  const two = await j('hana', 'POST', `/api/documents/${f.id}/status`, { action: 'finish' });
  assert.equal(one.body.saved.conflict, false); assert.equal(two.body.saved.conflict, true);
  assert.match(two.body.saved.path, /^完成書類\/会議録\/会議録 7月2日（別保存 .+）\.docx$/);
  assert.equal((await blobPaths('完成書類/会議録/会議録 7月2日')).length, 2);
});

test('D02：ひな形が決まっていない書類は、確認してから新しく作る（AI が見出しと欄を提案）', async () => {
  const b = await j('honbu', 'POST', '/api/doc-buttons', { name: '研修の報告', saveDir: '研修' });
  const detail = (await get('hana', `/api/doc-buttons/${b.body.id}`)).body; assert.equal(detail.template, null);
  assert.equal((await j('hana', 'POST', '/api/documents', { buttonId: b.body.id, date: me.today })).body.error.code, 'NEED_LAYOUT');
  const pr = await j('hana', 'POST', `/api/doc-buttons/${b.body.id}/propose`);
  assert.equal(pr.status, 200); assert.ok(pr.body.layout.rows.length >= 3 && pr.body.layout.rows.some((r: any) => r.long));
  assert.equal((await j('hana', 'POST', `/api/doc-buttons/${btnOf('kaigi').id}/propose`)).status, 400, 'ひな形がある書類では、提案しない');
  const rows = [...pr.body.layout.rows, { label: '学んだこと', long: true }];
  const d = await j('hana', 'POST', '/api/documents', { buttonId: b.body.id, date: me.today, layout: { rows } });
  assert.equal(d.status, 200);
  const doc = (await get('hana', `/api/documents/${d.body.id}`)).body.document;
  assert.equal(doc.templateSource, 'adhoc'); assert.ok(doc.fields.some((f: any) => f.label === '学んだこと' && f.ai));
  const key = doc.fields.find((f: any) => f.label === '学んだこと').key;
  await j('hana', 'PUT', `/api/documents/${d.body.id}`, { memo: '研修に行った', vals: { [key]: '声かけの工夫を学んだ。' }, flags: [], version: doc.version });
  const fin = await j('hana', 'POST', `/api/documents/${d.body.id}/status`, { action: 'finish' });
  const text = strFromU8(unzipSync((await blob(fin.body.saved.path))!)['word/document.xml']!).replace(/<[^>]+>/g, '');
  assert.ok(text.includes('学んだこと') && text.includes('声かけの工夫を学んだ。') && !text.includes('{{'));
  assert.equal((await db.one('select std_key, template_id from documents where id = $1', [d.body.id])).std_key, 'adhoc');
});

test('A01：法人のひな形の本体は保存先（ひな形/）に置き、DB には欄の定義と場所だけ。法人は標準ひな形から差し替えられる', async () => {
  const src = buildTemplate('園の会議録', 'docx', [{ label: '日付' }, { label: '議題' }, { label: '決まったこと', long: true }]);
  const fd = new FormData(); fd.append('name', '園の会議録'); fd.append('file', new File([src.bytes], '園の会議録.docx'));
  const up = await j('honbu', 'POST', '/api/templates', fd); assert.equal(up.status, 200);
  const row = await db.one('select bytes, store_path, store_ref from templates where id = $1', [up.body.id]);
  assert.equal(row.bytes, null); assert.equal(row.store_path, 'ひな形/園の会議録.docx');
  assert.deepEqual(await blob('ひな形/園の会議録.docx'), src.bytes);
  // 同じ名前でもう一度 登録しても、先の原本は上書きされない
  const fd2 = new FormData(); fd2.append('file', new File([buildTemplate('園の会議録', 'docx', [{ label: '日付' }, { label: 'べつの欄' }]).bytes], '園の会議録.docx'));
  const up2 = await j('honbu', 'POST', '/api/templates', fd2);
  assert.match((await db.one('select store_path from templates where id = $1', [up2.body.id])).store_path, /^ひな形\/園の会議録（別保存 .+）\.docx$/);
  assert.deepEqual(await blob('ひな形/園の会議録.docx'), src.bytes);
  // 書類ボタンのひな形を、標準から法人のものへ差し替える
  const set = (await get('honbu', '/api/doc-settings')).body; const kaigi = set.buttons.find((b: any) => b.stdKey === 'kaigi' && b.name === '会議録');
  assert.equal((await j('honbu', 'PUT', `/api/doc-buttons/${kaigi.id}`, { ...kaigi, stdKey: '', templateId: up.body.id })).status, 200);
  const detail = (await get('hana', `/api/doc-buttons/${kaigi.id}`)).body;
  assert.equal(detail.template.source, 'org'); assert.ok(detail.template.texts.some((t: any) => t.label === '議題'));
  const file = await call('hana', 'GET', `/api/templates/${up.body.id}/file`); assert.equal(file.status, 404, 'まだ「使えるようにする」前の書式は、書式の一覧からは見えない');
  const d = (await j('hana', 'POST', '/api/documents', { buttonId: kaigi.id, date: '2026-08-01' })).body;
  const doc = (await get('hana', `/api/documents/${d.id}`)).body.document;
  await j('hana', 'PUT', `/api/documents/${d.id}`, { memo: 'm', vals: { [doc.fields.find((f: any) => f.label === '議題').key]: '夏まつりの係' }, flags: [], version: 1 });
  const fin = await j('hana', 'POST', `/api/documents/${d.id}/status`, { action: 'finish' });
  assert.ok(strFromU8(unzipSync((await blob(fin.body.saved.path))!)['word/document.xml']!).includes('夏まつりの係'));
  assert.deepEqual(await blob('ひな形/園の会議録.docx'), src.bytes, '記入しても、原本は変わらない');
  await j('honbu', 'PUT', `/api/doc-buttons/${kaigi.id}`, { ...kaigi });   // 標準に戻す
});

test('古い行（DB に本文がある書類・ひな形）は、開いたとき か migrateDocs で保存先へ移り、DB は空になる', async () => {
  const old = await db.one(`select d.id, d.memo from documents d join orgs o on o.id = d.org_id where o.code = 'mihon' and d.memo <> '' limit 1`);
  assert.ok(old, '見本の「確認待ち」の日誌は、古い形で入っている');
  const seen = (await get('encho', `/api/documents/${old.id}`)).body.document;
  assert.equal(seen.memo, old.memo); assert.equal(seen.canReview, true);
  const row = await db.one('select memo, vals, store_path from documents where id = $1', [old.id]);
  assert.equal(row.memo, ''); assert.deepEqual(row.vals, {}); assert.ok(await blob(row.store_path));
  const org = (await db.one(`select id from orgs where code = 'mihon'`)).id;
  const r = await migrateDocs(db, org); assert.equal(r.left, 0); assert.ok(r.moved >= 2, '見本の書式 2 つが移る');
  assert.equal((await db.one(`select count(*)::int as n from templates where org_id = $1 and bytes is not null`, [org])).n, 0);
  // 移したあとも、書式は使える
  const tpl = (await get('hana', '/api/templates')).body.templates.find((t: any) => t.kind === 'xlsx' && t.published);
  assert.equal((await call('hana', 'GET', `/api/templates/${tpl.id}/file`)).status, 200);
  const d = await j('hana', 'POST', '/api/documents', { templateId: tpl.id, date: me.today, classId: cls.id });   // 書類ボタンのない書式も、そのまま使える
  assert.equal(d.status, 200);
  assert.equal((await j('hana', 'POST', `/api/documents/${d.body.id}/status`, { action: 'finish', downloadOnly: true })).status, 200);
});
