// ポータルの確かめ：お知らせの範囲（他園・他法人に見えない）、必須タスクの済み、外部リンクの検証、ホームの並べ替え、テーマの保存。
// 手元用の DB（メモリ上）と見本の AI で動く。 npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../server/db.ts';
import { fakeAi } from '../server/ai.ts';
import { createApp } from '../server/app.ts';
import { seedDemo, DEMO_PASSWORD } from '../tools/seed.ts';
import { hashPassword } from '../server/auth.ts';
import { cleanLinkUrl, cleanTheme } from '../server/portal.ts';

let db: Db; let app: ReturnType<typeof createApp>; let orgA = ''; let orgB = ''; let n1 = ''; let n2 = '';
const jars = new Map<string, string>();
async function call(who: string | null, method: string, path: string, body?: unknown, csrf = true) {
  const h: Record<string, string> = csrf ? { 'x-hoiku': '1' } : {}; if (who) h.cookie = jars.get(who)!;
  if (body !== undefined) h['content-type'] = 'application/json';
  return app.request(path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
const json = async (who: string | null, method: string, path: string, body?: unknown) => { const r = await call(who, method, path, body); return { status: r.status, body: await r.json() as any }; };
async function login(loginId: string, orgCode = 'mihon') {
  const r = await call(null, 'POST', '/api/login', { orgCode, loginId, password: DEMO_PASSWORD });
  assert.equal(r.status, 200); jars.set(orgCode === 'mihon' ? loginId : `${orgCode}:${loginId}`, r.headers.get('set-cookie')!.split(';')[0]!);
}
const titles = async (who: string) => (await json(who, 'GET', '/api/portal')).body.notices.map((n: any) => n.title);

before(async () => {
  db = await openDb(process.env.TEST_DATABASE_URL ? { url: process.env.TEST_DATABASE_URL } : { dataDir: ':memory:' });
  await seedDemo(db, fakeAi());
  orgA = (await db.one(`select id from orgs where code = 'mihon'`)).id;
  await db.q('delete from notices where org_id = $1', [orgA]); await db.q('delete from portal_links where org_id = $1', [orgA]);   // 見本のお知らせ・リンクは、ここでは空から始める
  const ns = await db.q<{ id: string }>('select id from nurseries where org_id = $1 order by sort, name', [orgA]); n1 = ns[0]!.id; n2 = ns[1]!.id;
  orgB = (await db.one(`insert into orgs (code, name) values ('betsu5', 'べつの法人（テスト）') returning id`)).id;
  await db.q(`insert into users (org_id, login_id, name, role, pw_hash, must_change) values ($1, 'honbu', 'べつの 本部', 'hq', $2, false)`, [orgB, await hashPassword(DEMO_PASSWORD)]);
  app = createApp({ db, ai: fakeAi(), now: () => new Date() });
  for (const u of ['hana', 'encho', 'encho2', 'sora', 'honbu', 'staff1', 'shunin1']) await login(u);
  await login('honbu', 'betsu5');
});
after(async () => { await db.close(); });

test('お知らせ：本部は 全園／園を選ぶ／役割を選ぶ。ほかの園・ほかの法人には見えない', async () => {
  const all = await json('honbu', 'POST', '/api/notices', { kind: 'notice', title: '全園へのお知らせ', body: '来週、研修があります。' });
  assert.equal(all.status, 200);
  assert.equal((await json('honbu', 'POST', '/api/notices', { title: '第一だけ', nurseries: [n1] })).status, 200);
  assert.equal((await json('honbu', 'POST', '/api/notices', { title: '園長だけ', roles: ['director'] })).status, 200);
  assert.equal((await json('honbu', 'POST', '/api/notices', { title: '第二の職員だけ', nurseries: [n2], roles: ['staff'] })).status, 200);

  assert.deepEqual((await titles('hana')).sort(), ['全園へのお知らせ', '第一だけ'].sort());                 // 第一の職員
  assert.deepEqual((await titles('encho')).sort(), ['全園へのお知らせ', '第一だけ', '園長だけ'].sort());      // 第一の園長
  assert.deepEqual((await titles('sora')).sort(), ['全園へのお知らせ', '第二の職員だけ'].sort());            // 第二の職員
  assert.deepEqual((await titles('encho2')).sort(), ['全園へのお知らせ', '園長だけ'].sort());                // 第二の園長
  assert.deepEqual(await titles('betsu5:honbu'), []);                                                        // ほかの法人には 1 つも出ない

  // ほかの法人からは、ID が分かっても さわれない（見えないものは 404）
  for (const [m, p, b] of [['PUT', `/api/notices/${all.body.id}`, { title: 'のっとり' }], ['DELETE', `/api/notices/${all.body.id}`, undefined], ['POST', `/api/notices/${all.body.id}/done`, {}]] as const)
    assert.equal((await call('betsu5:honbu', m, p, b)).status, 404);
  // ほかの法人の園は、見せる相手に選べない
  assert.equal((await json('betsu5:honbu', 'POST', '/api/notices', { title: 'x', nurseries: [n1] })).status, 400);
  // 職員は出せない。CSRF ヘッダーがなければ断る
  assert.equal((await json('hana', 'POST', '/api/notices', { title: 'x' })).status, 403);
  assert.equal((await json('hana', 'GET', '/api/notices?manage=1')).status, 403);
  assert.equal((await call('honbu', 'POST', '/api/notices', { title: 'x' }, false)).status, 403);
  // 題名なし・こわれた日付は断る
  assert.equal((await json('honbu', 'POST', '/api/notices', { title: '' })).status, 400);
  assert.equal((await json('honbu', 'POST', '/api/notices', { title: 'x', due: '2026-02-31' })).status, 400);
});

test('お知らせ：園長は自分の園にだけ出せる。ほかの園のものは直せない', async () => {
  const r = await json('encho', 'POST', '/api/notices', { kind: 'task', title: '第一の園長から', nurseries: [n2], roles: ['staff', 'hq'] });   // 園の指定は無視されて、自園になる
  assert.equal(r.status, 200);
  assert.ok((await titles('hana')).includes('第一の園長から'));
  assert.ok(!(await titles('sora')).includes('第一の園長から'));
  assert.ok(!(await titles('encho2')).includes('第一の園長から'));
  const hanaView = (await json('hana', 'GET', '/api/portal')).body.notices.find((n: any) => n.title === '第一の園長から');
  assert.equal(hanaView.from, 'みほん第一保育園');
  // 第二の園長からは、見えないし 直せない（404）
  assert.equal((await json('encho2', 'PUT', `/api/notices/${r.body.id}`, { title: 'かきかえ' })).status, 404);
  assert.equal((await json('encho2', 'DELETE', `/api/notices/${r.body.id}`)).status, 404);
  // 園長の一覧は、自園から出したものだけ（本部の出したものは入らない）
  const mine = (await json('encho', 'GET', '/api/notices?manage=1')).body;
  assert.equal(mine.scope, 'nursery'); assert.deepEqual(mine.notices.map((n: any) => n.title), ['第一の園長から']);
  // 本部は、園長の出したものも直せる（園は変わらない）
  assert.equal((await json('honbu', 'PUT', `/api/notices/${r.body.id}`, { kind: 'task', title: '第一の園長から', nurseries: [] })).status, 200);
  assert.ok(!(await titles('sora')).includes('第一の園長から'));
});

test('必須タスク：済みを押せる。出した側は済みの数が分かる（共有アカウントはアカウント単位）', async () => {
  const due = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  const t = await json('honbu', 'POST', '/api/notices', { kind: 'task', title: '健康診断の書類を出す', nurseries: [n1], due });
  const id = t.body.id;
  const row = async () => (await json('honbu', 'GET', '/api/notices?manage=1')).body.notices.find((n: any) => n.id === id);
  const first = await row();
  assert.equal(first.doneCount, 0); assert.ok(first.targetCount >= 4); assert.equal(first.due, due);
  assert.equal((await json('hana', 'POST', `/api/notices/${id}/done`, {})).status, 200);
  assert.equal((await json('hana', 'POST', `/api/notices/${id}/done`, {})).status, 200);     // 2 回押しても 1 つ
  assert.equal((await json('staff1', 'POST', `/api/notices/${id}/done`, {})).status, 200);   // 共有アカウントは、アカウントで 1 つ
  assert.equal((await row()).doneCount, 2);
  const mine = (await json('hana', 'GET', '/api/portal')).body.notices.find((n: any) => n.id === id);
  assert.equal(mine.done, true);
  assert.equal((await json('shunin1', 'GET', '/api/portal')).body.notices.find((n: any) => n.id === id).done, false);   // ほかのアカウントは まだ
  // 取り消せる
  await json('hana', 'POST', `/api/notices/${id}/done`, { done: false });
  assert.equal((await row()).doneCount, 1);
  // 見せる相手でない人（第二の園・ほかの法人）は、済みにできない
  assert.equal((await json('sora', 'POST', `/api/notices/${id}/done`, {})).status, 404);
  assert.equal((await json('betsu5:honbu', 'POST', `/api/notices/${id}/done`, {})).status, 404);
  // お知らせ（タスクでない）には 済みが ない
  const n = await json('honbu', 'POST', '/api/notices', { title: 'ただのお知らせ' });
  assert.equal((await json('hana', 'POST', `/api/notices/${n.body.id}/done`, {})).status, 400);
  // カレンダーに、期限の日として出る
  const cal = (await json('hana', 'GET', `/api/calendar?month=${due.slice(0, 7)}`)).body;
  assert.ok(cal.items.some((i: any) => i.kind === 'task' && i.title === '健康診断の書類を出す' && i.date === due));
  assert.ok(!(await json('sora', 'GET', `/api/calendar?month=${due.slice(0, 7)}`)).body.items.some((i: any) => i.title === '健康診断の書類を出す'));
  // 「おわりにする」と、ホームから消える
  assert.equal((await json('honbu', 'PUT', `/api/notices/${id}`, { closed: true })).status, 200);
  assert.ok(!(await titles('hana')).includes('健康診断の書類を出す'));
  assert.equal((await json('hana', 'POST', `/api/notices/${id}/done`, {})).status, 404);
});

test('期限：すぎた お知らせは出ない。まだの必須タスクは、すぎても出しつづける', async () => {
  const past = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
  await json('honbu', 'POST', '/api/notices', { title: 'すぎたお知らせ', due: past });
  await json('honbu', 'POST', '/api/notices', { kind: 'task', title: 'すぎたタスク', due: past });
  const t = await titles('hana');
  assert.ok(!t.includes('すぎたお知らせ')); assert.ok(t.includes('すぎたタスク'));
});

test('外部リンク：https だけ。本部だけが足せる。見せる役割・園で出し分け、ほかの法人には出ない', async () => {
  for (const bad of ['http://example.com/', 'javascript:alert(1)', 'data:text/html,x', 'ftp://example.com/', 'example.com', '', 'https://user:pw@example.com/', 'https://localhost/', '//example.com'])
    assert.equal((await json('honbu', 'POST', '/api/links', { name: 'だめ', url: bad })).status, 400, bad);
  assert.throws(() => cleanLinkUrl('JAVASCRIPT:alert(1)'));
  assert.equal(cleanLinkUrl(' https://example.com/a b '), 'https://example.com/a%20b');
  assert.equal((await json('honbu', 'POST', '/api/links', { name: '', url: 'https://example.com/' })).status, 400);
  assert.equal((await json('hana', 'POST', '/api/links', { name: 'x', url: 'https://example.com/' })).status, 403);
  assert.equal((await json('encho', 'GET', '/api/links?manage=1')).status, 403);

  const a = await json('honbu', 'POST', '/api/links', { name: '勤怠システム', url: 'https://kintai.example.com/', icon: 'calendar', color: 'teal' });
  assert.equal(a.status, 200);
  await json('honbu', 'POST', '/api/links', { name: '園長むけの資料', url: 'https://docs.example.com/encho', roles: ['director', 'hq'] });
  await json('honbu', 'POST', '/api/links', { name: '第二の連絡帳', url: 'https://renraku.example.com/2', nurseries: [n2], icon: 'へんな名前' });
  const names = async (who: string) => (await json(who, 'GET', '/api/portal')).body.links.map((l: any) => l.name);
  assert.deepEqual(await names('hana'), ['勤怠システム']);
  assert.deepEqual(await names('encho'), ['勤怠システム', '園長むけの資料']);
  assert.deepEqual(await names('sora'), ['勤怠システム', '第二の連絡帳']);
  assert.deepEqual(await names('honbu'), ['勤怠システム', '園長むけの資料']);
  assert.deepEqual(await names('betsu5:honbu'), []);
  const list = (await json('honbu', 'GET', '/api/links?manage=1')).body.links;
  assert.equal(list.find((l: any) => l.name === '第二の連絡帳').icon, 'link');     // 知らないアイコンは、ふつうのリンクの絵に
  // 直すときも https だけ。ほかの法人からは 404
  assert.equal((await json('honbu', 'PUT', `/api/links/${a.body.id}`, { name: '勤怠', url: 'http://kintai.example.com/' })).status, 400);
  assert.equal((await json('honbu', 'PUT', `/api/links/${a.body.id}`, { name: '勤怠', url: 'https://kintai.example.com/new' })).status, 200);
  assert.equal((await json('betsu5:honbu', 'PUT', `/api/links/${a.body.id}`, { name: 'x', url: 'https://evil.example.com/' })).status, 404);
  assert.equal((await json('betsu5:honbu', 'DELETE', `/api/links/${a.body.id}`)).status, 404);
  assert.equal((await json('honbu', 'DELETE', `/api/links/${a.body.id}`)).status, 200);
  assert.deepEqual(await names('hana'), []);
});

test('ホームの並べ替え：アカウントごとに保存。必須のお知らせは隠せない。ほかの設定を消さない', async () => {
  await json('hana', 'PUT', '/api/prefs', { quiet: true });
  const r = await json('hana', 'PUT', '/api/home-prefs', { order: ['play', 'docs_new', 'play', 'bad key!', 5], fav: ['docs_new'], hidden: ['sec:notices', 'sec:calendar', 'play'] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.home, { order: ['play', 'docs_new'], fav: ['docs_new'], hidden: ['sec:calendar', 'play'] });
  const me = (await json('hana', 'GET', '/api/me')).body;
  assert.equal(me.user.prefs.quiet, true); assert.deepEqual(me.user.prefs.home.order, ['play', 'docs_new']);
  assert.deepEqual((await json('hana', 'GET', '/api/portal')).body.home.hidden, ['sec:calendar', 'play']);
  // ほかのアカウントには うつらない
  assert.deepEqual((await json('sora', 'GET', '/api/portal')).body.home, { order: [], fav: [], hidden: [] });
  // もとの /api/prefs を使っても、並べ替えは残る
  await json('hana', 'PUT', '/api/prefs', { quiet: false });
  assert.deepEqual((await json('hana', 'GET', '/api/me')).body.user.prefs.home.fav, ['docs_new']);
});

test('テーマ：法人の初期設定（本部）と、アカウントごとの切替。ログイン前は法人の初期設定。切替の回数が残る', async () => {
  assert.equal(cleanTheme('へん'), 'current'); assert.equal(cleanTheme('kawaii'), 'kawaii');
  assert.equal((await json(null, 'GET', '/api/org/mihon')).body.theme, 'current');
  // 本部だけが、法人の初期設定を変えられる
  assert.equal((await json('encho', 'PUT', '/api/theme/org', { theme: 'simple' })).status, 403);
  assert.equal((await json('honbu', 'PUT', '/api/theme/org', { theme: 'ない' })).status, 400);
  assert.equal((await json('honbu', 'PUT', '/api/theme/org', { theme: 'simple' })).status, 200);
  assert.equal((await json(null, 'GET', '/api/org/mihon')).body.theme, 'simple');
  assert.equal((await json(null, 'GET', '/api/org/betsu5')).body.theme, 'current');     // ほかの法人は そのまま
  let me = (await json('hana', 'GET', '/api/me')).body;
  assert.equal(me.org.settings.theme, 'simple'); assert.equal(me.user.theme, '');
  // ほかの法人の設定（自動ログアウトの時間など）は消えていない
  assert.equal((await json('honbu', 'PUT', '/api/settings', { idleMinutes: 30 })).status, 200);
  assert.equal((await json(null, 'GET', '/api/org/mihon')).body.theme, 'simple');

  // 自分のアカウントは、すぐ変えられる
  assert.equal((await json('hana', 'PUT', '/api/theme', { theme: 'ない' })).status, 400);
  const r = await json('hana', 'PUT', '/api/theme', { theme: 'kawaii' });
  assert.equal(r.status, 200); assert.equal(r.body.effective, 'kawaii');
  me = (await json('hana', 'GET', '/api/me')).body; assert.equal(me.user.theme, 'kawaii');
  assert.equal((await json('sora', 'GET', '/api/me')).body.user.theme, '');
  await json('hana', 'PUT', '/api/theme', { theme: 'kawaii' });          // 同じものを選び直しても、回数は増えない
  await json('sora', 'PUT', '/api/theme', { theme: 'kawaii' });
  await json('sora', 'PUT', '/api/theme', { theme: 'current' });
  const back = await json('sora', 'PUT', '/api/theme', { theme: '' });   // 法人の初期設定にまかせる
  assert.equal(back.body.effective, 'simple');

  const st = await json('honbu', 'GET', '/api/theme/stats');
  assert.equal(st.status, 200); assert.equal(st.body.org, 'simple');
  assert.deepEqual(st.body.switches, { default: 1, current: 1, simple: 0, kawaii: 2 });
  assert.equal(st.body.accounts.kawaii, 1); assert.ok(st.body.accounts.default >= 5);
  assert.equal((await json('encho', 'GET', '/api/theme/stats')).status, 403);
  // ほかの法人の回数は 0 のまま
  assert.deepEqual((await json('betsu5:honbu', 'GET', '/api/theme/stats')).body.switches, { default: 0, current: 0, simple: 0, kawaii: 0 });
  assert.equal((await call('hana', 'PUT', '/api/theme', { theme: 'simple' }, false)).status, 403);   // CSRF ヘッダーなしは断る
});
