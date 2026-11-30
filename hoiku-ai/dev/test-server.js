/**
 * サーバー側の確認（権限・名前の置き換え・復元・書式の標準項目・利用記録）
 *   node dev/test-server.js
 */
'use strict';
const assert = require('assert');
const { seed, USERS } = require('./seed');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('✓', name); }
  catch (e) { console.log('✗', name, '\n   ', e.message); process.exitCode = 1; }
}
function throwsCode(fn, code) {
  try { fn(); } catch (e) { assert.strictEqual(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return; }
  assert.fail('expected error ' + code);
}

const { g, f1, f2, usagi } = seed();
const log = { info: console.log };

test('名前の置き換え：AIに送る文章に園児・職員の名前が含まれず、返答では元に戻る', () => {
  g.as(USERS.staff);
  const before = g.state.aiCalls.length;
  const res = g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, date: '2026-11-30', input: '山田はなちゃんがそうくんと砂場で遊んだ。主任 美香先生も一緒に見ていた。' });
  const sent = JSON.stringify(g.state.aiCalls.slice(before));
  assert(!/山田|はな|そう(?=くん)|美香/.test(sent), 'AIへの送信に名前が残っている: ' + sent.match(/.{0,20}(山田|はな|美香).{0,20}/));
  assert(/\[子ども\d\]/.test(sent), '記号に置き換わっていない');
  const all = JSON.stringify(res.fields);
  assert(/はな/.test(all), '返答で名前が戻っていない: ' + all.slice(0, 200));
  assert(!/\[子ども/.test(all), '記号が残っている');
  assert(res.masked > 0);
});

test('名前の置き換え：設定でオフにすると置き換えない', () => {
  g.as(USERS.admin);
  g.api('settings.save', { values: { maskNames: 'FALSE' } });
  g.as(USERS.staff);
  const before = g.state.aiCalls.length;
  g.api('ai.refine', { text: 'はなちゃんが笑った', action: 'polish', facilityId: f1 });
  assert(/はなちゃん/.test(JSON.stringify(g.state.aiCalls.slice(before))));
  g.as(USERS.admin);
  g.api('settings.save', { values: { maskNames: 'TRUE' } });
});

test('閲覧の範囲：ほかの園の記録は開けない・一覧に出ない', () => {
  g.as(USERS.staff);
  const mine = g.api('records.list', {}).items;
  assert(mine.length > 0 && mine.every(r => r.facilityId === f1));
  g.as(USERS.staff2);
  const other = g.api('records.list', {}).items;
  assert(other.every(r => r.facilityId === f2));
  throwsCode(() => g.api('records.get', { id: mine[0].id }), 'FORBIDDEN');
  throwsCode(() => g.api('ai.draft', { docType: 'diary', facilityId: f1, input: 'x' }), 'FORBIDDEN');
});

test('役割：保育者は確認・利用記録・設定を使えない', () => {
  g.as(USERS.staff);
  const r = g.api('records.list', { status: 'submitted' }).items[0];
  throwsCode(() => g.api('records.status', { id: r.id, action: 'approve' }), 'FORBIDDEN');
  throwsCode(() => g.api('audit.search', {}), 'FORBIDDEN');
  throwsCode(() => g.api('settings.get', {}), 'FORBIDDEN');
  throwsCode(() => g.api('templates.save', { template: { docType: 'diary', facilityId: f1, name: 'x' } }), 'FORBIDDEN');
});

test('役割：園長は利用記録を確認する人を指名できない（管理者だけ）', () => {
  g.as(USERS.director);
  g.api('master.user', { item: { email: 'x1@example-hoiku.jp', name: 'テスト', role: 'staff', facilityId: f1, auditor: true, auditScope: '*' } });
  g.as(USERS.admin);
  const u = g.api('master.load', {}).users.find(x => x.email === 'x1@example-hoiku.jp');
  assert.strictEqual(u.auditor, false);
  g.as(USERS.director);
  throwsCode(() => g.api('master.user', { item: { email: 'x2@example-hoiku.jp', name: 'テスト', role: 'hq', facilityId: f1 } }), 'FORBIDDEN');
});

test('利用記録：指名された人は担当範囲の園だけ見られ、見たことも記録される', () => {
  g.as(USERS.admin);
  g.api('master.user', { item: { email: 'aud@example-hoiku.jp', name: '監査 四郎', role: 'hq', facilityId: '', scope: f2, auditor: true, auditScope: f2 } });
  g.as('aud@example-hoiku.jp');
  const res = g.api('audit.search', { kind: 'ai', from: '2020-01-01', to: '2099-12-31' });
  assert(res.items.every(r => r.facilityId === f2), '範囲外の記録が見えている');
  const ops = g.api('audit.search', { kind: 'op', from: '2020-01-01', to: '2099-12-31', q: '利用記録を確認' });
  assert(ops.items.some(r => r.email === 'aud@example-hoiku.jp' && r.action === '利用記録を確認'), '閲覧の記録が残っていない');
  g.as(USERS.hq);
  const all = g.api('audit.search', { kind: 'ai', from: '2020-01-01', to: '2099-12-31', feature: '日誌' });
  const d = g.api('audit.detail', { kind: 'ai', id: all.items[0].id, part: all.items[0].part });
  assert(/山田はな|はなちゃん/.test(d.input), '入力の内容（元の文章）が確認できない');
});

test('相談：続けてやり取りでき、指名された人は相談の全体を確認できる', () => {
  g.as(USERS.staff);
  const a = g.api('consult.send', { text: 'かみつきが続く子への対応は？' });
  const b = g.api('consult.send', { threadId: a.threadId, text: '保護者にはどう伝える？' });
  const t = g.api('consult.get', { id: a.threadId });
  assert.strictEqual(t.messages.length, 4);
  const lastCall = g.state.aiCalls[g.state.aiCalls.length - 1];
  assert(lastCall.messages.some(m => /かみつき/.test(m.content)), '前のやり取りがAIに渡っていない');
  g.as(USERS.staff2);
  throwsCode(() => g.api('consult.get', { id: a.threadId }), 'FORBIDDEN');
  g.as(USERS.hq);
  const list = g.api('audit.search', { kind: 'ai', feature: '相談', from: '2020-01-01', to: '2099-12-31' });
  const d = g.api('audit.detail', { kind: 'ai', id: list.items[0].id, part: list.items[0].part });
  assert(d.thread && d.thread.length >= 2);
  assert(b.messages[1].content.length > 0);
});

test('復元：選んだ項目だけ変更前に戻り、ほかの項目はそのまま', () => {
  g.as(USERS.staff);
  const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: { date: '2026-11-02', children: 'もとの子どもの姿', reflection: 'もとの反省' } });
  g.api('records.save', { id: r.id, docType: 'diary', content: Object.assign({}, r.content, { children: 'まちがえた姿', reflection: '新しい反省' }) });
  const hist = g.api('history.list', { entity: 'records', id: r.id });
  const upd = hist.find(h => h.action === '更新');
  assert(upd.items.some(i => i.key === 'c.children'));
  g.api('history.restore', { historyId: upd.id, part: upd.part, keys: ['c.children'] });
  const now = g.api('records.get', { id: r.id });
  assert.strictEqual(now.content.children, 'もとの子どもの姿');
  assert.strictEqual(now.content.reflection, '新しい反省');
  const hist2 = g.api('history.list', { entity: 'records', id: r.id });
  assert(hist2.some(h => h.action === '復元'), '復元が変更の記録に残っていない');
});

test('削除したもの：削除した記録を元に戻せる', () => {
  g.as(USERS.staff);
  const r = g.api('records.save', { docType: 'notice', facilityId: f1, content: { date: '2026-11-30', subject: '消すお知らせ', body: '本文', audience: '皆さま' } });
  g.api('records.delete', { id: r.id });
  assert(!g.api('records.list', {}).items.some(x => x.id === r.id));
  const trash = g.api('trash.list', {});
  assert(trash.some(t => t.id === r.id));
  g.api('trash.restore', { entity: 'records', id: r.id });
  assert(g.api('records.list', {}).items.some(x => x.id === r.id));
});

test('書式：法人の標準項目は消しても自動で戻り、名前の変更は残る', () => {
  g.as(USERS.leader);
  const t = g.api('templates.save', { template: { docType: 'incident', facilityId: f1, name: '園のヒヤリハット', fields: [
    { key: 'occurredAt', label: 'いつ', type: 'datetime' }, { key: 'memo', label: '園のメモ', type: 'textarea' }
  ] } });
  const keys = t.fields.map(f => f.key);
  ['place', 'category', 'situation', 'cause', 'prevention'].forEach(k => assert(keys.includes(k), k + ' が戻っていない'));
  assert.strictEqual(t.fields.find(f => f.key === 'occurredAt').label, 'いつ');
  assert(t.addedLocked.length >= 5);
  g.as(USERS.staff2);
  throwsCode(() => g.api('templates.get', { id: t.id }), 'FORBIDDEN');
});

test('提出 → 確認 → 編集すると下書きに戻る（再提出が必要）', () => {
  g.as(USERS.staff);
  const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, submit: true, content: { date: '2026-11-03', children: 'a', activities: 'b' } });
  assert.strictEqual(r.status, 'submitted');
  g.as(USERS.director);
  const ap = g.api('records.status', { id: r.id, action: 'approve', comment: 'OK' });
  assert.strictEqual(ap.status, 'approved');
  g.as(USERS.staff);
  const ed = g.api('records.save', { id: r.id, docType: 'diary', content: Object.assign({}, ap.content, { children: '直した' }) });
  assert.strictEqual(ed.status, 'draft');
  assert.strictEqual(ed.reopened, true);
});

test('がんばりシール：今月自分が提出した数だけを数える（ほかの人の提出は入らない）', () => {
  g.as(USERS.staff);
  const before = g.api('home.counts', {}).mySubmittedThisMonth;
  assert.strictEqual(typeof before, 'number');
  g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, submit: true, content: { date: '2026-11-04', children: 'a', activities: 'b' } });
  g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: { date: '2026-11-05', children: 'a' } });
  assert.strictEqual(g.api('home.counts', {}).mySubmittedThisMonth, before + 1);
  g.as(USERS.leader);
  const leaderBefore = g.api('home.counts', {}).mySubmittedThisMonth;
  g.as(USERS.staff2);
  g.api('records.save', { docType: 'diary', facilityId: f2, submit: true, content: { date: '2026-11-04', children: 'a' } });
  g.as(USERS.staff);
  assert.strictEqual(g.api('home.counts', {}).mySubmittedThisMonth, before + 1);
  g.as(USERS.leader);
  assert.strictEqual(g.api('home.counts', {}).mySubmittedThisMonth, leaderBefore);
});

test('差し戻しには理由が必要', () => {
  g.as(USERS.staff);
  const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, submit: true, content: { date: '2026-11-04', children: 'a' } });
  g.as(USERS.leader);
  assert.throws(() => g.api('records.status', { id: r.id, action: 'return', comment: '' }));
  const rt = g.api('records.status', { id: r.id, action: 'return', comment: '健康の欄を書いてください' });
  assert.strictEqual(rt.status, 'returned');
});

test('ヒヤリハットの提出で園長・主任にメールが届く', () => {
  const before = g.state.mails.length;
  g.as(USERS.staff);
  g.api('records.save', { docType: 'incident', facilityId: f1, submit: true, content: { occurredAt: '2026-11-30T09:00', place: '保育室', category: 'その他', situation: 'x' } });
  const m = g.state.mails.slice(before);
  assert(m.length === 1 && /encho|shunin/.test(m[0].to), 'メールが送られていない');
});

test('園の状況：本部は全園、ヒヤリハットの集計が出る', () => {
  g.as(USERS.hq);
  const o = g.api('dash.overview', {});
  assert.strictEqual(o.facilities.length, 2);
  const inc = g.api('dash.incidents', { from: '2020-01-01', to: '2099-12-31' });
  assert(inc.total >= 3 && inc.byPlace.length > 0 && inc.byHour.length > 0);
  g.as(USERS.staff);
  throwsCode(() => g.api('dash.overview', {}), 'FORBIDDEN');
});

test('利用の申請 → 園長が承認すると使えるようになる', () => {
  g.as('newbie@example-hoiku.jp');
  throwsCode(() => g.api('boot', {}), 'NOT_REGISTERED');
  g.call('api', 'register.request', { name: '新人 ゆき', facilityId: f1, role: 'staff' });
  throwsCode(() => g.api('boot', {}), 'PENDING');
  g.as(USERS.director);
  g.api('master.user', { item: { email: 'newbie@example-hoiku.jp', name: '新人 ゆき', role: 'staff', facilityId: f1, status: 'active' } });
  g.as('newbie@example-hoiku.jp');
  assert.strictEqual(g.api('boot', {}).user.name, '新人 ゆき');
});

test('データ：記録は一覧用と内容用に分かれ、ログは月ごとのシートに入る', () => {
  const names = g.db().getSheets().map(s => s.getName());
  assert(names.includes('記録') && names.includes('記録の内容'));
  assert(names.some(n => /^AI利用記録_\d{4}-\d{2}$/.test(n)));
  assert(names.some(n => /^変更履歴_\d{4}$/.test(n)));
});

test('APIキーの未設定・形式チェック', () => {
  g.as(USERS.admin);
  throwsCode(() => g.api('settings.key', { key: 'abc' }), 'ERROR');
  const key = g.state.props.OPENAI_API_KEY;
  delete g.state.props.OPENAI_API_KEY;
  g.as(USERS.staff);
  throwsCode(() => g.api('ai.refine', { text: 'x', facilityId: f1 }), 'NO_KEY');
  g.state.props.OPENAI_API_KEY = key;
  g.as(USERS.admin);
  const s = g.api('settings.get', {});
  assert(/…0000/.test(s.apiKey) && !s.apiKey.includes('sk-test'), 'キーが画面に出ている');
});

test('書き出し：Googleドキュメント・PDF・利用記録のスプレッドシート', () => {
  g.as(USERS.staff);
  const r = g.api('records.list', { docType: 'diary' }).items[0];
  assert(/docs\.google\.com\/document/.test(g.api('records.doc', { id: r.id }).url));
  assert(/drive\.google\.com/.test(g.api('records.pdf', { id: r.id }).url));
  g.as(USERS.hq);
  const x = g.api('audit.export', { kind: 'ai', from: '2020-01-01', to: '2099-12-31' });
  assert(x.count > 0 && /spreadsheets/.test(x.url));
});

test('印刷画面：記録・書式テストのページが作れ、ほかの園の記録は開けない', () => {
  g.as(USERS.staff);
  const r = g.api('records.list', { docType: 'diary' }).items[0];
  ['sheet', 'form', 'paste'].forEach(mode => assert(/window\.DATA = \{/.test(g.call('doGet', { parameter: { page: 'print', id: r.id, mode } }).getContent())));
  g.as(USERS.staff2);
  assert(/開けませんでした/.test(g.call('doGet', { parameter: { page: 'print', id: r.id } }).getContent()));
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
void log;
