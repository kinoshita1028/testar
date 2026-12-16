import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../server/db.ts';
import { fakeAi } from '../server/ai.ts';
import { createApp } from '../server/app.ts';
import { seedDemo, DEMO_PASSWORD } from '../tools/seed.ts';
import { allowance } from '../server/operations.ts';
import { readTable } from '../server/app.ts';

let db: Db, app: ReturnType<typeof createApp>, n: string, other: string;
const cookies: Record<string, string> = {};
function req(id: string, path: string, body?: any, method?: string) {
  return app.request('/api/' + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { cookie: cookies[id] || '', 'x-hoiku': '1', 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
}
async function json(id: string, path: string, body?: any, method?: string) {
  const res = await req(id, path, body, method);
  const data = await res.json();
  assert.equal(res.status, 200, JSON.stringify(data));
  return data;
}
before(async () => {
  db = await openDb(process.env.TEST_OPS_URL ? { url: process.env.TEST_OPS_URL } : { dataDir: ':memory:' });
  await seedDemo(db, fakeAi());
  await (
    await import('../server/biz.ts')
  ).seedBizDemo(db, (await db.one("select id from orgs where code='mihon'")).id);
  process.env.HOIKU_LAB = '1';
  app = createApp({ db, ai: fakeAi(), now: () => new Date() });
  delete process.env.HOIKU_LAB;
  for (const id of ['encho', 'honbu', 'staff1', 'shunin1', 'other', 'second']) {
    const res = await req('', 'login', {
      orgCode: 'mihon',
      loginId: id === 'other' ? 'encho2' : id === 'second' ? 'staff1' : id,
      password: DEMO_PASSWORD,
    });
    cookies[id] = res.headers.get('set-cookie')!.split(';')[0]!;
  }
  n = (await json('encho', 'me')).user.nurseryId;
  other = (await json('other', 'me')).user.nurseryId;
});
after(() => db.close());
test('試算の端数・上限、照合', () => {
  assert.equal(allowance({ unit: 239, count: 6, rate: '2.75', planned: 30 }).balance, 9);
  assert.throws(() => allowance({ unit: 1, count: 0, rate: 1, planned: 0 }));
  assert.throws(() => allowance({ unit: 1, count: 1, rate: 101, planned: 0 }));
});
test('契約は本部のみ、他園の職員は選べず、上書きを防ぐ', async () => {
  const path = 'operations/contracts/' + n;
  assert.equal((await req('encho', path)).status, 403);
  const { staff, version } = await json('honbu', path);
  const row = {
    title: '入職手続き',
    owner: '担当',
    action: '入職',
    status: '準備中',
    start: '2026-01-02',
    due: '2026-01-01',
    version,
  };
  assert.equal((await req('honbu', path, { ...row, staffId: 'no' }, 'PUT')).status, 400);
  const body = { ...row, staffId: staff[0].id };
  const results = await Promise.all([req('honbu', path, body, 'PUT'), req('honbu', path, body, 'PUT')]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const saved = await json('honbu', path);
  assert.equal(saved.rows.length, 1);
  assert.equal(saved.rows[0].person, staff[0].name);
  assert.equal((await req('staff1', path + '/excel')).status, 403);
});
test('監査項目の確認、園の分離、一般職員と共有アカウントの制限', async () => {
  const path = 'operations/inspection/' + n;
  for (const id of ['staff1', 'shunin1']) assert.equal((await req(id, path)).status, 403);
  assert.equal((await req('other', path)).status, 404);
  assert.notEqual(other, n);
  const body = {
    title: '確認票',
    owner: '担当',
    due: '2026-10-01',
    version: 0,
    status: '確認済み',
    checks: '記録\n署名',
    confirmed: true,
  };
  assert.equal((await req('encho', path, body, 'PUT')).status, 400);
  await json('encho', path, { ...body, done: ['署名', '記録'] }, 'PUT');
  assert.ok((await json('honbu', path)).rows[0].checker);
  assert.equal((await json('other', 'operations/inspection/' + other)).rows.length, 0);
});
test('処遇改善の根拠、金額再計算、Excelの往復、履歴に金額を保存しない', async () => {
  const path = 'operations/allowance/' + n;
  const b = {
    title: '試算',
    owner: '担当',
    due: '2026-09-30',
    version: 0,
    status: '試算中',
    unit: 12345678,
    count: 3,
    rate: 5,
    planned: 1000,
    basis: '要領',
    municipality: '架空市',
    updated: '2026-04-01',
    total: 1,
  };
  assert.equal((await req('encho', path, { ...b, updated: '2026-02-31' }, 'PUT')).status, 400);
  const { rows } = await json('encho', path, b, 'PUT');
  assert.equal(rows[0].total, 1851851);
  const bytes = await (await req('honbu', path + '/excel')).arrayBuffer();
  assert.ok(readTable({ bytes: new Uint8Array(bytes), filename: 'test.xlsx' }).length > 1);
  const form = new FormData();
  form.append('file', new Blob([bytes]), 'test.xlsx');
  const r = await app.request('/api/' + path + '/import', {
    method: 'POST',
    body: form,
    headers: { cookie: cookies.honbu!, 'x-hoiku': '1' },
  });
  const out = await r.json();
  assert.equal(out.options?.[0].total, rows[0].total, JSON.stringify(out));
  assert.ok(!JSON.stringify(await db.q("select * from biz_files where kind='allowance'")).includes('12345678'));
});
test('こどもモードは同じセッションの業務APIだけをロックする', async () => {
  await json('staff1', 'play/lock', {});
  assert.equal((await req('staff1', 'me')).status, 423);
  assert.equal((await req('staff1', 'conversations')).status, 423);
  assert.equal((await req('second', 'me')).status, 200);
  await json('staff1', 'play/unlock', {});
  assert.equal((await req('staff1', 'me')).status, 200);
});
test('実API試験の二社切替、同一利用者の別セッションへの分離、SSE、ログアウト、通常環境は無効', async (t) => {
  const deps = { db, ai: fakeAi(), now: () => new Date() };
  assert.equal(
    (
      await createApp(deps)
        .request('/api/demo')
        .then((r) => r.json())
    ).enabled,
    false,
  );
  const key = 'synthetic-only-123456789';
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: any) => {
    const g = url.startsWith('https://generativelanguage.googleapis.com/');
    assert.ok(g || url.startsWith('https://api.openai.com/'));
    calls.push(g ? 'gemini' : 'openai');
    assert.equal(
      g ? init.headers['x-goog-api-key'] : new Headers(init.headers).get('authorization'),
      g ? key : 'Bearer ' + key,
    );
    if (!init.body)
      return Response.json(
        g
          ? { models: [{ name: 'models/test', supportedGenerationMethods: ['generateContent'] }] }
          : { data: [{ id: 'test' }] },
      );
    const streaming = g ? url.includes('streamGenerateContent') : JSON.parse(init.body).stream;
    const text = streaming ? 'OK' : '{"status":"ok"}';
    const value = g
      ? { candidates: [{ content: { parts: [{ text }] } }] }
      : { choices: [{ delta: { content: text }, message: { content: text } }] };
    return streaming ? new Response('data: ' + JSON.stringify(value) + '\n\n') : Response.json(value);
  });
  for (const provider of ['openai', 'gemini']) {
    assert.deepEqual((await json('staff1', 'lab/models', { provider, key })).models, ['test']);
    const data = await json('staff1', 'lab/test', { provider, key, model: 'test' });
    assert.equal(data.active, provider);
    assert.ok(!JSON.stringify(data).includes(key));
    assert.equal((await json('staff1', 'me')).aiReal, true);
    assert.equal((await json('second', 'me')).aiSample, true);
  }
  assert.equal((await json('staff1', 'lab/switch', { provider: 'openai' })).clients.length, 2);
  const cv = await json('staff1', 'conversations', {});
  const res = await req('staff1', 'conversations/' + cv.conversation.id + '/messages', {
    text: 'あそびのテストです',
  });
  assert.match(await res.text(), /OK/);
  assert.equal(calls.at(-1), 'openai');
  await json('staff1', 'lab/switch', { provider: '' });
  assert.equal((await json('staff1', 'me')).aiSample, true);
  await json('staff1', 'lab/erase', { provider: 'openai' });
  assert.equal((await json('staff1', 'lab')).clients.length, 1);
  assert.ok(!JSON.stringify(await db.q('select * from ai_usage')).includes(key));
  await json('staff1', 'logout', {});
  assert.equal((await req('staff1', 'lab')).status, 401);
});
