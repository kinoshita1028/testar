/**
 * サーバー側の確認（権限・名前の置き換え・復元・書式の標準項目・利用記録）
 *   node dev/test-server.js                 … このファイルのテストと、dev/tests/*.test.js をすべて
 *   node dev/test-server.js --only approval … dev/tests/approval.test.js だけ（カンマ区切りで複数。main はこのファイルのテスト）
 *
 * 流れ（WS-A〜E）ごとのテストは dev/tests/<名前>.test.js に足します（spec 6.3）。
 * どのファイルも、お試しデータを入れた直後の状態から始まります（ファイルの順番で結果が変わらないように）。
 * 道具（fullDiary・asUser・snapshotState・sweepHandlers など）は dev/tests/helpers.js にあります。
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { seed, USERS } = require('./seed');
const { makeHelpers, throwsCode, tryCode } = require('./tests/helpers');

const argv = process.argv.slice(2);
const onlyArg = argv.indexOf('--only') >= 0 ? argv[argv.indexOf('--only') + 1] || '' : '';
const only = onlyArg ? onlyArg.split(',').map(x => x.trim()).filter(Boolean) : null;
let passed = 0, failed = 0, skipMain = !!(only && only.indexOf('main') < 0);
function test(name, fn) {
  if (skipMain) return;
  try { fn(); passed++; console.log('✓', name); }
  catch (e) { failed++; console.log('✗', name, '\n   ', e.message); process.exitCode = 1; }
}

const S = seed();
const { g, f1, f2, f3, usagi } = S;
// お試しデータを入れた直後の状態（流れごとのテストのファイルは、ここから始める）
const SEEDED = g.snapshot();
const H = makeHelpers(S);
const { fullDiary, fullContent } = H;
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
  // v6：IDで開こうとしても、見られない記録は「見つからない」と同じ（あるかどうかを探られない）
  throwsCode(() => g.api('records.get', { id: mine[0].id }), 'NOT_FOUND');
  throwsCode(() => g.api('ai.draft', { docType: 'diary', facilityId: f1, input: 'x' }), 'FORBIDDEN');
});

test('役割：保育者は確認・利用記録・設定を使えない', () => {
  g.as(USERS.staff);
  const r = g.api('records.list', { status: 'submitted' }).items[0];
  // v6：自分の書類なら SELF_APPROVE（どちらにしても確認はできない）
  assert(['FORBIDDEN', 'SELF_APPROVE'].indexOf(tryCode(() => g.api('records.status', { id: r.id, action: 'approve', version: r.version }))) >= 0);
  g.as(USERS.staffAll);
  throwsCode(() => g.api('records.status', { id: r.id, action: 'approve', version: r.version }), 'FORBIDDEN');
  g.as(USERS.staff);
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
  // v6：ほかの人の相談は、ないときと同じ「見つからない」（IDで探られないように）
  g.as(USERS.staff2);
  throwsCode(() => g.api('consult.get', { id: a.threadId }), 'NOT_FOUND');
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
  // ほかの園の書式は、ない書式と同じ「書式が見つかりません」（ある ID かどうかを答えで知られない。見直し2・G2。前は FORBIDDEN）
  g.as(USERS.staff2);
  throwsCode(() => g.api('templates.get', { id: t.id }), 'NOT_FOUND');
});

// 確認したあとに直したときの決まりは dev/tests/approval.test.js（WS-A）へ移しました（spec 6.2）
test('提出 → 確認（全部の項目を書いた日誌）', () => {
  g.as(USERS.staff);
  const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, submit: true, content: fullDiary({ date: '2026-11-03', children: 'a', activities: 'b' }) });
  assert.strictEqual(r.status, 'submitted');
  g.as(USERS.director);
  const ap = g.api('records.status', { id: r.id, action: 'approve', version: r.version, comment: 'OK' });
  assert.strictEqual(ap.status, 'approved');
});

test('がんばりシール：今月自分が提出した数だけを数える（ほかの人の提出は入らない）', () => {
  g.as(USERS.staff);
  const before = g.api('home.counts', {}).mySubmittedThisMonth;
  assert.strictEqual(typeof before, 'number');
  g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, submit: true, content: fullDiary({ date: '2026-11-04', children: 'a', activities: 'b' }) });
  g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: { date: '2026-11-05', children: 'a' } });
  assert.strictEqual(g.api('home.counts', {}).mySubmittedThisMonth, before + 1);
  g.as(USERS.leader);
  const leaderBefore = g.api('home.counts', {}).mySubmittedThisMonth;
  g.as(USERS.staff2);
  g.api('records.save', { docType: 'diary', facilityId: f2, classId: S.momo, submit: true, content: fullDiary({ date: '2026-11-04', children: 'a' }) });
  g.as(USERS.staff);
  assert.strictEqual(g.api('home.counts', {}).mySubmittedThisMonth, before + 1);
  g.as(USERS.leader);
  assert.strictEqual(g.api('home.counts', {}).mySubmittedThisMonth, leaderBefore);
});

test('差し戻しには理由が必要', () => {
  g.as(USERS.staff);
  const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, submit: true, content: fullDiary({ date: '2026-10-04', children: 'a' }) });
  g.as(USERS.leader);
  assert.throws(() => g.api('records.status', { id: r.id, action: 'return', version: r.version, comment: '' }));
  const rt = g.api('records.status', { id: r.id, action: 'return', version: r.version, comment: '健康の欄を書いてください' });
  assert.strictEqual(rt.status, 'returned');
});

test('ヒヤリハットの提出で園長・主任にメールが届く', () => {
  const before = g.state.mails.length;
  g.as(USERS.staff);
  g.api('records.save', { docType: 'incident', facilityId: f1, submit: true, content: fullContent('incident', { occurredAt: '2026-11-30T09:00', place: '保育室', category: 'その他', situation: 'x' }) });
  const m = g.state.mails.slice(before);
  // v6：確認の流れ（ヒヤリハットは園長）に合わせて、確認する人に1人1通（作った保育者には送らない）
  assert(m.length >= 1 && m.every(x => /encho|shunin/.test(x.to)) && !m.some(x => /sensei/.test(x.to)), 'メールが送られていない: ' + JSON.stringify(m.map(x => x.to)));
});

test('園の状況：本部は全園、ヒヤリハットの集計が出る', () => {
  g.as(USERS.hq);
  const o = g.api('dash.overview', {});
  assert.strictEqual(o.facilities.length, 3);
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

test('APIキーの未設定・形式チェック（GPT・Gemini とも）', () => {
  g.as(USERS.admin);
  throwsCode(() => g.api('settings.key', { key: 'abc' }), 'ERROR');
  throwsCode(() => g.api('settings.key', { provider: 'gemini', key: 'sk-test-0000000000000000' }), 'ERROR');
  throwsCode(() => g.api('settings.key', { provider: 'gemini', key: 'AIzaSyTest 0000000000000000000000001234' }), 'ERROR');
  const keys = { o: g.state.props.OPENAI_API_KEY, g: g.state.props.GEMINI_API_KEY };
  delete g.state.props.OPENAI_API_KEY;
  delete g.state.props.GEMINI_API_KEY;
  g.as(USERS.staff);
  throwsCode(() => g.api('ai.refine', { text: 'x', facilityId: f1 }), 'NO_KEY');
  assert.strictEqual(g.api('boot', {}).settings.aiReady, false);
  g.state.props.OPENAI_API_KEY = keys.o;
  g.state.props.GEMINI_API_KEY = keys.g;
  g.as(USERS.admin);
  const s = g.api('settings.get', {});
  assert.strictEqual(s.ai.providers.openai.last4, '0000');
  assert.strictEqual(s.ai.providers.gemini.last4, '1234');
  assert.strictEqual(s.ai.providers.openai.prop, 'OPENAI_API_KEY');
  assert.strictEqual(s.ai.providers.gemini.prop, 'GEMINI_API_KEY');
  assert(!JSON.stringify(s).includes(keys.o) && !JSON.stringify(s).includes(keys.g), 'キーが画面に出ている');
});

test('書き出し：Googleドキュメント・PDF・利用記録のスプレッドシート', () => {
  g.as(USERS.staff);
  const r = g.api('records.list', { docType: 'diary' }).items[0];
  assert(/docs\.google\.com\/(document|open)/.test(g.api('records.doc', { id: r.id }).url));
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

/* ===== AI（GPT・Gemini）===== */
const { createGas } = require('./gas-mock');
const lastRow = (name) => { const sh = g.db().getSheets().find(x => x.getName().indexOf(name) === 0 && /_\d{4}-\d{2}$/.test(x.getName())); const h = sh.data[0]; const r = sh.data[sh.getLastRow() - 1]; const o = {}; h.forEach((k, i) => { o[k] = r[i]; }); return o; };
const setModels = (values) => { g.as(USERS.admin); g.api('settings.save', { values }); };
const defaults = () => { const v = {}; ['draft', 'refine', 'consult', 'vision', 'template', 'import', 'summary', 'analyze', 'transcribe'].forEach(k => { v['model.' + k] = g.context.Models.format('openai', g.context.Models.recommended(k, 'openai')); }); v.aiDepth = 'auto'; return v; };
const calls = (from) => g.state.aiCalls.slice(from);

test('AIの振り分け：機能ごとに選んだ会社・モデルで呼び、Gemini には Gemini の形で送る', () => {
  setModels({ 'model.draft': 'gemini:gemini-3.8-flash', 'model.refine': 'openai:gpt-6-luna', 'model.consult': 'gemini:gemini-4-hydrogen', 'model.analyze': 'openai:gpt-6.2-sol' });
  g.as(USERS.staff);
  let n = g.state.aiCalls.length;
  const res = g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, date: '2026-11-30', input: '山田はなちゃんが砂場で遊んだ。' });
  const c = calls(n);
  assert.strictEqual(c.length, 1);
  assert.strictEqual(c[0]._provider, 'gemini');
  assert.strictEqual(c[0]._model, 'gemini-3.8-flash');
  assert.deepStrictEqual(c[0].generationConfig.thinkingConfig, { thinkingLevel: 'low' });
  assert.strictEqual(c[0].generationConfig.responseMimeType, 'application/json');
  assert(c[0].systemInstruction && c[0].contents.every(x => x.role === 'user' || x.role === 'model'));
  assert(!/山田|はな/.test(JSON.stringify(c[0])), 'Gemini に名前が送られている');
  assert(/はな/.test(JSON.stringify(res.fields)), 'Gemini の返答で名前が戻っていない');
  const row = lastRow('AI利用記録');
  assert.strictEqual(row['AIの会社'], 'Gemini（Google）');
  assert.strictEqual(row['モデル'], 'gemini-3.8-flash');
  assert(row['トークン数'] > 0);
  n = g.state.aiCalls.length;
  g.api('ai.refine', { text: 'はなちゃんが笑った', action: 'polish', facilityId: f1 });
  const r = calls(n)[0];
  assert.strictEqual(r._provider, 'openai');
  assert.strictEqual(r.model, 'gpt-6-luna');
  assert.strictEqual(r.reasoning_effort, 'none');
  assert(r.max_completion_tokens > 0 && r.max_tokens === undefined && r.temperature === undefined);
  n = g.state.aiCalls.length;
  g.api('consult.send', { text: 'かみつきが続く子への対応は？' });
  const cc = calls(n)[0];
  assert.strictEqual(cc._model, 'gemini-4-hydrogen');
  assert.strictEqual(cc.generationConfig.thinkingConfig.thinkingLevel, 'low');
  g.as(USERS.hq);
  n = g.state.aiCalls.length;
  g.api('dash.analyze', { from: '2020-01-01', to: '2099-12-31' });
  const an = calls(n)[0];
  assert.strictEqual(an.model, 'gpt-6.2-sol');
  assert.strictEqual(an.reasoning_effort, 'medium', '分析はふつうの深さ');
  setModels({ aiDepth: 'fast' });
  n = g.state.aiCalls.length;
  g.as(USERS.hq);
  g.api('dash.analyze', { from: '2020-01-01', to: '2099-12-31' });
  assert.strictEqual(calls(n)[0].reasoning_effort, 'low', 'GPT-6.2 Sol には none を送らない');
  setModels(defaults());
});

test('AIの振り分け：写真・PDFは各社の形で送り、選べないモデルは保存できない', () => {
  const png = 'data:image/png;base64,' + Buffer.from('PNGDATA').toString('base64');
  const pdf = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4').toString('base64');
  g.as(USERS.leader);
  let n = g.state.aiCalls.length;
  g.api('templates.ai', { docType: 'weekly', facilityId: f1, consent: true, files: [{ dataUrl: png, name: 'a.png' }, { dataUrl: pdf, name: 'b.pdf' }] });
  const o = calls(n)[0];
  assert.strictEqual(o.model, 'gpt-6.2-sol');
  const parts = o.messages[0].content;
  assert(parts.some(p => p.type === 'image_url' && /^data:image\/png;base64,/.test(p.image_url.url)));
  assert(parts.some(p => p.type === 'file' && /^data:application\/pdf;base64,/.test(p.file.file_data)));
  setModels({ 'model.template': 'gemini:gemini-3.8-flash' });
  g.as(USERS.leader);
  n = g.state.aiCalls.length;
  g.api('templates.ai', { docType: 'weekly', facilityId: f1, consent: true, files: [{ dataUrl: png, name: 'a.png' }, { dataUrl: pdf, name: 'b.pdf' }] });
  const gm = calls(n)[0];
  const gp = gm.contents[0].parts;
  assert.strictEqual(gp[0].inlineData.mimeType, 'image/png');
  assert.strictEqual(gp[1].inlineData.mimeType, 'application/pdf');
  assert(typeof gp[2].text === 'string', '写真・PDFの後に文章');
  assert.strictEqual(gm.generationConfig.mediaResolution, 'MEDIA_RESOLUTION_HIGH');
  g.as(USERS.admin);
  throwsCode(() => g.api('settings.save', { values: { 'model.vision': 'openai:gpt-transcribe' } }), 'ERROR');
  throwsCode(() => g.api('settings.save', { values: { 'model.transcribe': 'openai:gpt-6.2-sol' } }), 'ERROR');
  throwsCode(() => g.api('settings.save', { values: { 'model.draft': 'claude:something' } }), 'ERROR');
  g.api('settings.save', { values: { 'model.transcribe': 'gemini:gemini-3.5-flash-lite' } });
  setModels(defaults());
});

test('キー：選んだ会社のキーがなければ、もう一方のキーのおすすめを使う', () => {
  const k = g.state.props.OPENAI_API_KEY;
  delete g.state.props.OPENAI_API_KEY;
  g.as(USERS.staff);
  const n = g.state.aiCalls.length;
  g.api('ai.refine', { text: 'はなちゃんが笑った', action: 'polish', facilityId: f1 });
  const c = calls(n)[0];
  assert.strictEqual(c._provider, 'gemini');
  assert.strictEqual(c._model, 'gemini-3.5-flash-lite');
  assert.deepStrictEqual(c.generationConfig.thinkingConfig, { thinkingLevel: 'minimal' });
  g.state.props.OPENAI_API_KEY = k;
});

test('キー：画面・ブラウザに渡す情報・記録・シート・エラーにキーが出ない', () => {
  const OK = 'sk-proj-SECRETopenaiKEY1234567890abcdWXYZ';
  const GK = 'AIzaSySECRETgeminiKEY12345678901234QRST';
  const out = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  ['log', 'warn', 'error'].forEach(k => { console[k] = (...a) => out.push(a.map(String).join(' ')); });
  try {
    g.as(USERS.admin);
    g.api('settings.key', { provider: 'openai', key: OK });
    g.api('settings.key', { provider: 'gemini', key: GK });
    const views = [];
    Object.values(USERS).forEach(u => { g.as(u); views.push(JSON.stringify(g.api('boot', {}))); views.push(g.call('doGet', { parameter: {} }).getContent()); });
    g.as(USERS.admin);
    views.push(JSON.stringify(g.api('settings.get', {})));
    views.push(JSON.stringify(g.api('settings.test', {})));
    views.push(JSON.stringify(g.api('settings.models', {})));
    // 相手がキーを含むエラーを返しても、利用者に見せるメッセージ・記録には出さない
    g.state.fake.faults.push({ provider: 'openai', status: 401, body: { error: { message: 'Incorrect API key provided: ' + OK, type: 'invalid_request_error', code: 'invalid_api_key' } } });
    g.state.fake.faults.push({ provider: 'gemini', status: 400, body: { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'weird ' + GK + ' ?key=' + GK } } });
    g.as(USERS.staff);
    try { g.api('ai.refine', { text: 'x', facilityId: f1 }); assert.fail('エラーになるはず'); } catch (e) { assert.strictEqual(e.code, 'AI_KEY'); views.push(e.message); }
    setModels({ 'model.refine': 'gemini:gemini-3.5-flash-lite' });
    g.as(USERS.staff);
    try { g.api('ai.refine', { text: 'x', facilityId: f1 }); assert.fail('エラーになるはず'); } catch (e) { assert.strictEqual(e.code, 'AI_ERROR'); views.push(e.message); }
    setModels(defaults());
    g.as(USERS.hq);
    views.push(JSON.stringify(g.api('audit.search', { kind: 'op', from: '2020-01-01', to: '2099-12-31', q: 'APIキー' })));
    const all = views.join('\n') + g.storedText() + out.join('\n');
    [OK, GK, OK.slice(3, -4), GK.slice(4, -4)].forEach(k => assert(!all.includes(k), 'キーが漏れている: ' + k.slice(0, 8)));
    assert(/末尾 WXYZ/.test(g.storedText()) && /末尾 QRST/.test(g.storedText()), '操作記録に末尾4文字が残っていない');
    const keyProps = Object.keys(g.state.props).filter(k => /SECRET/.test(g.state.props[k]));
    assert.deepStrictEqual(keyProps.sort(), ['GEMINI_API_KEY', 'OPENAI_API_KEY']);
  } finally {
    Object.assign(console, orig);
    g.state.props.OPENAI_API_KEY = 'sk-test-0000000000000000';
    g.state.props.GEMINI_API_KEY = 'AIzaSyTest000000000000000000000000001234';
  }
});

test('モデルが使えなくなったら：同じ会社のおすすめで1回だけ呼び直し、管理者に知らせる', () => {
  setModels({ 'model.refine': 'openai:gpt-5.4-mini' });
  g.state.fake.goneModels.push('gpt-5.4-mini');
  g.as(USERS.staff);
  const n = g.state.aiCalls.length;
  const r = g.api('ai.refine', { text: 'はなちゃんが笑った', action: 'polish', facilityId: f1 });
  assert(r.text);
  assert.deepStrictEqual(calls(n).map(c => c.model), ['gpt-5.4-mini', 'gpt-6-luna']);
  assert(/使えなかった/.test(lastRow('AI利用記録')['エラー']));
  assert.strictEqual(g.api('boot', {}).settings.modelIssues, 0, '保育者には出さない');
  g.as(USERS.admin);
  assert.strictEqual(g.api('boot', {}).settings.modelIssues, 1);
  const s = g.api('settings.get', {});
  assert(s.ai.issues.some(x => x.feature === 'refine' && x.model === 'gpt-5.4-mini' && x.instead === 'gpt-6-luna'));
  setModels({ 'model.refine': 'openai:gpt-6.1-terra' });
  assert.strictEqual(g.api('boot', {}).settings.modelIssues, 0, '選び直すと消える');
  // Gemini：無料枠では使えないモデル → 標準のモデルで
  g.state.fake.geminiFreeTier = true;
  setModels({ 'model.analyze': 'gemini:gemini-4-neon' });
  g.as(USERS.hq);
  const m = g.state.aiCalls.length;
  g.api('dash.analyze', { from: '2020-01-01', to: '2099-12-31' });
  assert.deepStrictEqual(calls(m).map(c => c._model), ['gemini-4-neon', 'gemini-3.8-flash']);
  g.state.fake.geminiFreeTier = false;
  g.state.fake.goneModels = [];
  setModels(defaults());
});

test('前の版の設定（モデルが1つ）から、機能ごとの設定に移る', () => {
  const h = createGas({ owner: USERS.admin });
  h.as(USERS.admin);
  h.call('setup');
  h.state.props.OPENAI_API_KEY = 'sk-test-0000000000000000';
  const sh = h.db().getSheetByName('設定');
  sh.data = sh.data.filter(r => !/^(model\.|aiDepth)/.test(String(r[0])));
  sh.data.push(['model', 'gpt-5-mini', ''], ['visionModel', 'gpt-5.5', ''], ['transcribeModel', 'gpt-4o-mini-transcribe', ''], ['reasoningEffort', 'medium', '']);
  h.call('api', 'boot', {});
  assert.strictEqual(h.context.Models.setting('draft').model, 'gpt-6.2-sol', '終了するモデルは新しいおすすめに');
  assert.strictEqual(h.context.Models.setting('vision').model, 'gpt-5.5', '使えるモデルを選んでいたらそのまま');
  assert.strictEqual(h.context.Models.setting('transcribe').model, 'gpt-transcribe');
  const n = h.state.aiCalls.length;
  h.api('ai.refine', { text: 'テストの文です。', action: 'polish' });
  assert.strictEqual(h.state.aiCalls[n].model, 'gpt-6-luna', '移す前でも新しいモデルで動く');
  assert.strictEqual(h.state.aiCalls[n].reasoning_effort, 'medium', '前の「medium」は「じっくり」に');
  const s = h.api('settings.get', {});
  assert.strictEqual(s.values['model.draft'], 'openai:gpt-6.2-sol');
  assert.strictEqual(s.values['model.template'], 'openai:gpt-5.5');
  assert.strictEqual(s.values['model.transcribe'], 'openai:gpt-transcribe');
  assert.strictEqual(s.values.aiDepth, 'deep');
  h.call('setup');
  const keys = h.db().getSheetByName('設定').data.map(r => r[0]);
  assert.strictEqual(keys.filter(k => k === 'model.draft').length, 1, '設定の行が重複している');
  assert(/前の版/.test(h.db().getSheetByName('設定').data.find(r => r[0] === 'model')[2]));
  // 新しく導入した場合は GPT のおすすめが入る
  const fresh = createGas({ owner: USERS.admin });
  fresh.as(USERS.admin);
  fresh.call('setup');
  const vals = {};
  fresh.db().getSheetByName('設定').data.forEach(r => { vals[r[0]] = r[1]; });
  assert.strictEqual(vals['model.draft'], 'openai:gpt-6.2-sol');
  assert.strictEqual(vals['model.transcribe'], 'openai:gpt-transcribe');
  assert.strictEqual(vals.aiDepth, 'auto');
  assert(!('model' in vals), '新しい導入では前の版の設定を作らない');
});

test('最新のモデル一覧を取得：文章・文字起こしに使える新しいモデルだけ残り、選べるようになる', () => {
  g.as(USERS.admin);
  const s = g.api('settings.models', {});
  assert.deepStrictEqual(s.refreshed.openai.extra, ['gpt-6.3-nova']);
  assert.deepStrictEqual(s.refreshed.gemini.extra, ['gemini-4.1-helium'], '2ページ目まで読み、埋め込み・画像・音声合成・自動で回されるモデルは除く');
  assert(s.ai.lists.openai.ids.includes('gpt-6.2-sol') && !s.ai.lists.openai.ids.includes('gpt-image-2'));
  const nova = s.ai.models.find(m => m.id === 'gpt-6.3-nova');
  assert(nova && nova.discovered);
  assert(s.ai.features.find(f => f.key === 'draft').capable.includes('openai:gpt-6.3-nova'));
  assert(!s.ai.features.find(f => f.key === 'transcribe').capable.includes('openai:gpt-6.3-nova'));
  assert(s.ai.features.find(f => f.key === 'transcribe').capable.includes('gemini:gemini-4.1-helium'));
  setModels({ 'model.draft': 'openai:gpt-6.3-nova' });
  g.as(USERS.staff);
  const n = g.state.aiCalls.length;
  g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, date: '2026-11-30', input: '砂場で遊んだ。' });
  assert.strictEqual(calls(n)[0].model, 'gpt-6.3-nova');
  assert.strictEqual(calls(n)[0].reasoning_effort, 'low');
  setModels(defaults());
});

test('エラーの伝え方：GPT（OpenAI）', () => {
  g.as(USERS.staff);
  const F = g.state.fake.faults;
  const refine = () => g.api('ai.refine', { text: 'はなちゃんが笑った', action: 'polish', facilityId: f1 });
  const expect = (code, re) => { try { refine(); } catch (e) { assert.strictEqual(e.code, code, e.message); if (re) assert(re.test(e.message), e.message); return e; } assert.fail('エラーになるはず ' + code); };
  let n = g.state.aiLog.length;
  F.push({ provider: 'openai', status: 429, body: { error: { message: 'You exceeded your current quota, please check your plan and billing details.', type: 'insufficient_quota', code: 'insufficient_quota' } } });
  expect('AI_QUOTA', /利用枠/);
  assert.strictEqual(g.state.aiLog.length - n, 1, '残高不足は呼び直さない');
  const row = lastRow('AI利用記録');
  assert(row['成功'] === false || row['成功'] === 'FALSE', '失敗が成功になっている');
  assert(/利用枠/.test(row['エラー']) && row['AIの会社'] === 'GPT（OpenAI）' && row['モデル'] === 'gpt-6-luna', '失敗が記録されていない');
  g.state.slept = 0; n = g.state.aiLog.length;
  F.push({ provider: 'openai', status: 429, times: 3, headers: { 'retry-after': '2' }, body: { error: { message: 'Rate limit reached for requests', type: 'requests', code: 'rate_limit_exceeded' } } });
  expect('AI_BUSY', /混み合って/);
  assert.strictEqual(g.state.aiLog.length - n, 3, '3回まで');
  assert.strictEqual(g.state.slept, 4000, '相手の指定（2秒）だけ待ち、最後のあとは待たない');
  F.push({ provider: 'openai', status: 503, times: 2, body: { error: { message: 'The engine is currently overloaded' } } });
  assert(refine().text, '一時的な不調は呼び直して成功する');
  F.push({ provider: 'openai', status: 400, body: { error: { message: 'Your prompt was flagged as potentially violating our usage policy.', type: 'invalid_request_error', code: 'invalid_prompt' } } });
  expect('AI_SAFETY', /安全/);
  F.push({ provider: 'openai', status: 200, body: { model: 'gpt-6-luna', choices: [{ index: 0, message: { role: 'assistant', content: null, refusal: 'I can’t help with that.' }, finish_reason: 'stop' }], usage: { total_tokens: 3 } } });
  expect('AI_SAFETY');
  F.push({ provider: 'openai', status: 200, times: 2, body: { model: 'gpt-6-luna', choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'length' }], usage: { total_tokens: 8000 } } });
  expect('AI_LENGTH', /途中で止まり/);
  F.push({ provider: 'openai', throw: 'DNS error: api.openai.com', times: 1 });
  assert(refine().text, '通信の失敗は1回だけ呼び直す');
  F.push({ provider: 'openai', throw: 'Address unavailable: https://api.openai.com/v1/chat/completions', times: 2 });
  expect('AI_NETWORK', /つながりませんでした/);
  // 時間切れ：本物では1回で数十秒〜かかるので、呼び直さない（呼び直すと6分の上限を超えて、失敗の記録も残らない）
  F.push({ provider: 'openai', throw: 'Timeout: https://api.openai.com/v1/chat/completions', times: 2, elapse: 90000 });
  expect('AI_TIMEOUT', /時間がかかりすぎました/);
  assert.strictEqual(F.length === 1 && F[0].times, 1, '時間切れは呼び直さない');
  F.length = 0;
  assert(/時間がかかりすぎ/.test(lastRow('AI利用記録')['エラー']), '時間切れの失敗が記録されていない');
  // 長くかかった混み合いのあと、待ってから呼び直すと6分を超える → 呼び直さずにそのまま伝える
  n = g.state.aiLog.length;
  F.push({ provider: 'openai', status: 503, times: 3, elapse: 300000, body: { error: { message: 'The engine is currently overloaded' } } });
  expect('AI_BUSY');
  assert.strictEqual(g.state.aiLog.length - n, 1, '残り時間が足りなければ呼び直さない');
  F.length = 0;
  F.push({ provider: 'openai', status: 400, body: { error: { message: "Unsupported value: 'reasoning_effort' does not support 'none' with this model.", type: 'invalid_request_error', code: 'unsupported_value', param: 'reasoning_effort' } } });
  n = g.state.aiCalls.length;
  assert(refine().text);
  assert.deepStrictEqual(calls(n).map(c => c.reasoning_effort), ['none', 'low'], '受け付けない指定を変えて呼び直す');
  assert.strictEqual(F.length, 0);
});

test('エラーの伝え方：Gemini（Google）', () => {
  setModels({ 'model.refine': 'gemini:gemini-3.8-flash' });
  g.as(USERS.staff);
  const F = g.state.fake.faults;
  const refine = () => g.api('ai.refine', { text: 'はなちゃんが笑った', action: 'polish', facilityId: f1 });
  const expect = (code, re) => { try { refine(); } catch (e) { assert.strictEqual(e.code, code, e.message); if (re) assert(re.test(e.message), e.message); return e; } assert.fail('エラーになるはず ' + code); };
  const q = (id) => ({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota, please check your plan and billing details.', details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests', quotaId: id }] }, { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '3s' }] } });
  let n = g.state.aiLog.length;
  F.push({ provider: 'gemini', status: 429, body: q('GenerateRequestsPerDayPerProjectPerModel-FreeTier') });
  expect('AI_QUOTA', /今日の利用回数/);
  assert.strictEqual(g.state.aiLog.length - n, 1, '1日の上限は呼び直さない');
  g.state.slept = 0;
  F.push({ provider: 'gemini', status: 429, times: 1, body: q('GenerateRequestsPerMinutePerProjectPerModel-FreeTier') });
  assert(refine().text, '1分あたりの上限は待って呼び直す');
  assert.strictEqual(g.state.slept, 3000, 'RetryInfo の 3秒');
  F.push({ provider: 'gemini', status: 503, times: 3, body: { error: { code: 503, status: 'UNAVAILABLE', message: 'The model is overloaded. Please try again later.' } } });
  expect('AI_BUSY', /一時的/);
  F.push({ provider: 'gemini', status: 400, body: { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }] } } });
  expect('AI_KEY', /Gemini（Google）のAPIキー/);
  F.push({ provider: 'gemini', status: 402, body: { error: { code: 402, status: 'RESOURCE_EXHAUSTED', message: 'Prepay credit balance depleted.' } } });
  expect('AI_QUOTA');
  F.push({ provider: 'gemini', status: 200, body: { promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { totalTokenCount: 5 } } });
  expect('AI_SAFETY');
  F.push({ provider: 'gemini', status: 200, body: { candidates: [{ content: { role: 'model', parts: [] }, finishReason: 'SAFETY', index: 0 }] } });
  expect('AI_SAFETY');
  F.push({ provider: 'gemini', status: 200, times: 2, body: { candidates: [{ content: { role: 'model', parts: [{ text: '考え中', thought: true }] }, finishReason: 'MAX_TOKENS', index: 0 }], usageMetadata: { totalTokenCount: 8000 } } });
  expect('AI_LENGTH');
  F.push({ provider: 'gemini', status: 200, body: { candidates: [{ content: { role: 'model', parts: [] }, finishReason: 'MAX_TOKENS', index: 0 }], usageMetadata: { totalTokenCount: 8000 } } });
  n = g.state.aiCalls.length;
  assert(refine().text, '考える分で上限を使い切ったら、上限を増やして1回だけ呼び直す');
  const two = calls(n);
  assert(two[1].generationConfig.maxOutputTokens === two[0].generationConfig.maxOutputTokens * 2);
  F.push({ provider: 'gemini', status: 400, body: { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Unsupported thinking_level "low" for this model.' } } });
  n = g.state.aiCalls.length;
  assert(refine().text);
  assert(calls(n)[0].generationConfig.thinkingConfig && !calls(n)[1].generationConfig.thinkingConfig, '受け付けない考える深さの指定を外して呼び直す');
  F.push({ provider: 'gemini', throw: 'Address unavailable: generativelanguage.googleapis.com', times: 2 });
  expect('AI_NETWORK', /Gemini（Google）につながりませんでした/);
  assert.strictEqual(F.length, 0);
  setModels(defaults());
});

test('AIの細かい対応：Responses専用のモデル・HEICの写真・返答の上限・考える分の上限・いつも最新の名前', () => {
  const F = g.state.fake.faults;
  // Chat Completions で呼べないモデル → 「使えないモデル」として、おすすめのモデルで呼び直す
  g.as(USERS.staff);
  F.push({ provider: 'openai', model: 'gpt-6-luna', status: 400, body: { error: { message: 'This model is only supported in v1/responses and not in v1/chat/completions.', type: 'invalid_request_error', param: 'model', code: null } } });
  let n = g.state.aiCalls.length;
  assert(g.api('ai.refine', { text: 'はなちゃんが笑った', action: 'polish', facilityId: f1 }).text);
  assert.deepStrictEqual(calls(n).map(c => c.model), ['gpt-6-luna', 'gpt-6.1-terra']);
  // HEIC の写真は GPT では読めない → わかりやすいエラー（送らない）
  setModels({ 'model.vision': 'openai:gpt-6.1-terra' });
  g.as(USERS.staff);
  n = g.state.aiCalls.length;
  throwsCode(() => g.api('ai.extract', { dataUrl: 'data:image/heic;base64,' + Buffer.from('heic').toString('base64'), name: 'IMG_0001.HEIC', facilityId: f1, mode: 'ai', consent: true }), 'AI_FORMAT');
  assert.strictEqual(calls(n).length, 0, 'HEIC を OpenAI に送っている');
  // 返答の上限：GPT-4o は 16384 まで。途中で切れて呼び直すときも超えない
  setModels({ 'model.draft': 'openai:gpt-4o' });
  g.as(USERS.staff);
  F.push({ provider: 'openai', status: 200, body: { model: 'gpt-4o', choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'length' }], usage: { total_tokens: 16000 } } });
  n = g.state.aiCalls.length;
  g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, date: '2026-11-30', input: '砂場で遊んだ。' });
  assert.deepStrictEqual(calls(n).map(c => c.max_completion_tokens), [16000, 16384]);
  // 「max_tokens is too large」は入力が長すぎるのではなく、上限を合わせて呼び直す
  F.push({ provider: 'openai', status: 400, body: { error: { message: 'max_tokens is too large: 8000. This model supports at most 4096 completion tokens, whereas you provided 8000.', type: 'invalid_request_error', param: 'max_tokens', code: 'invalid_value' } } });
  n = g.state.aiCalls.length;
  assert(g.api('ai.refine', { text: 'はなちゃんが笑った', action: 'polish', facilityId: f1 }).text);
  assert.deepStrictEqual(calls(n).map(c => c.max_completion_tokens), [8000, 4096]);
  // Gemini 2.5：考える分の上限は返答の上限より小さく
  setModels({ 'model.summary': 'gemini:gemini-2.5-flash-lite', aiDepth: 'deep' });
  const rt = g.context.Models.route('summary');
  assert.strictEqual(g.context.Ai._geminiThinking(rt.family, rt.level).thinkingBudget, 4096);
  setModels({ 'model.refine': 'gemini:gemini-2.5-flash-lite', aiDepth: 'deep' });
  g.as(USERS.staff);
  n = g.state.aiCalls.length;
  g.api('ai.refine', { text: 'はなちゃんが笑った', action: 'polish', facilityId: f1 });
  const gc = calls(n)[0].generationConfig;
  assert(gc.thinkingConfig.thinkingBudget < gc.maxOutputTokens, JSON.stringify(gc));
  // 「いつも最新」の名前が二重にならない
  g.as(USERS.admin);
  const ai = g.api('settings.get', {}).ai;
  ai.models.filter(m => m.status === 'alias').forEach(m => assert(!/いつも最新/.test(m.label), m.label));
  // GPT のキーがなく Gemini に自動で切り替えるときは、有料プランのみ・要確認のおすすめを避ける
  const k = g.state.props.OPENAI_API_KEY;
  delete g.state.props.OPENAI_API_KEY;
  g.context.Models.reset();
  assert.strictEqual(g.context.Models.route('analyze').model, 'gemini-3.8-flash');
  assert.strictEqual(g.context.Models.route('template').model, 'gemini-3.8-flash');
  assert.strictEqual(g.context.Models.route('draft').model, 'gemini-3.8-flash');
  g.state.props.OPENAI_API_KEY = k;
  assert.strictEqual(F.length, 0);
  setModels(defaults());
});

test('録音の文字起こし：ブラウザの webm;codecs=opus も読め、各社の形で送る', () => {
  const audio = Buffer.alloc(4000, 7).toString('base64');
  g.as(USERS.staff);
  let n = g.state.aiCalls.length;
  const r = g.api('ai.transcribe', { dataUrl: 'data:audio/webm;codecs=opus;base64,' + audio, seconds: 5, facilityId: f1, consent: true });
  assert(/砂遊び/.test(r.text));
  const c = calls(n)[0];
  assert(c._transcribe && c.model === 'gpt-transcribe' && c.fields.includes('languages[]') && !c.fields.includes('language'));
  assert(/audio\/webm/.test(lastRow('AI利用記録')['入力・相談の内容']));
  // Safari（audio/mp4）・録音ファイル（x-m4a）
  g.api('ai.transcribe', { dataUrl: 'data:audio/mp4;base64,' + audio, facilityId: f1, consent: true });
  g.api('ai.transcribe', { dataUrl: 'data:audio/x-m4a;base64,' + audio, name: 'rec.m4a', facilityId: f1, consent: true });
  // 前の版のモデル（language は1つ）
  setModels({ 'model.transcribe': 'openai:whisper-1' });
  g.as(USERS.staff);
  n = g.state.aiCalls.length;
  g.api('ai.transcribe', { dataUrl: 'data:audio/webm;codecs=opus;base64,' + audio, facilityId: f1, consent: true });
  assert(calls(n)[0].fields.includes('language') && !calls(n)[0].fields.includes('languages[]'));
  // Gemini：音声は inlineData（文章より前）
  setModels({ 'model.transcribe': 'gemini:gemini-3.8-flash' });
  g.as(USERS.staff);
  n = g.state.aiCalls.length;
  assert(/砂遊び/.test(g.api('ai.transcribe', { dataUrl: 'data:audio/webm;codecs=opus;base64,' + audio, facilityId: f1, consent: true }).text));
  const gp = calls(n)[0].contents[0].parts;
  assert.strictEqual(gp[0].inlineData.mimeType, 'audio/webm');
  assert(!/^data:/.test(gp[0].inlineData.data));
  // 大きい録音は Files API で送り、使い終わったら消す
  const big = Buffer.alloc(16 * 1024 * 1024, 3).toString('base64');
  n = g.state.aiCalls.length;
  assert(g.api('ai.transcribe', { dataUrl: 'data:audio/mp4;base64,' + big, facilityId: f1, consent: true }).text);
  assert(calls(n)[0].contents[0].parts[0].fileData, '大きい録音が inlineData で送られている');
  assert.strictEqual(g.state.fake.deletedFiles, 1);
  throwsCode(() => g.api('ai.transcribe', { dataUrl: 'data:audio/webm;base64', facilityId: f1, consent: true }), 'ERROR');
  setModels(defaults());
});

test('接続を試す：キーのある会社ごとに、選んでいるモデルを確かめる', () => {
  setModels({ 'model.consult': 'gemini:gemini-3.8-flash' });
  const t = g.api('settings.test', {});
  const byModel = {};
  t.results.forEach(r => { byModel[r.provider + ':' + r.model] = r; });
  assert(byModel['openai:gpt-6.2-sol'].ok && byModel['openai:gpt-6.2-sol'].features.includes('書類の下書き'));
  assert(byModel['gemini:gemini-3.8-flash'].ok && /接続できました/.test(byModel['gemini:gemini-3.8-flash'].text));
  assert(byModel['openai:gpt-transcribe'].ok && byModel['openai:gpt-transcribe'].transcribe);
  g.state.fake.goneModels.push('gpt-6.2-sol');
  const t2 = g.api('settings.test', {});
  const bad = t2.results.find(r => r.model === 'gpt-6.2-sol');
  assert(!bad.ok && bad.code === 'AI_MODEL', '使えないモデルが「使える」になっている');
  g.state.fake.goneModels = [];
  setModels(defaults());
});

/* ---------- 印刷・保存（本物にあるメソッドだけのモックで確かめる） ---------- */
const DOC_TYPE_KEYS = ['diary', 'weekly', 'monthly', 'notice', 'newsletter', 'event', 'incident', 'minutes', 'custom'];
const b64 = s => Buffer.from(s, 'base64').toString('utf8');
const sharedWith = (url, email) => {
  const id = (/\/d\/([^/?]+)|[?&]id=([^&]+)/.exec(url) || []).slice(1).find(Boolean);
  const f = g.drive.peek(id);
  return f ? f.shares.filter(s => s.email === email).map(s => s.role) : [];
};
const folderPath = (id) => {
  const out = [];
  let f = g.drive.peek(id);
  while (f && f.parents && f.parents.length) { f = g.drive.peek(f.parents[0]); if (f && f.id !== 'root_folder') out.unshift(f.name); }
  return out;
};
const tempDocsLeft = () => g.drive.find(f => /^一時_/.test(f.name) && !f.trashed).length;
/** 書類の種類ごとに、全部の項目に値を入れた記録を作る */
function fullRecord(docType, date) {
  const fields = g.context.DOC_TYPES[docType].fields;
  const content = {};
  fields.forEach((f, i) => {
    if (f.type === 'date') content[f.key] = date;
    else if (f.type === 'datetime') content[f.key] = date + 'T10:15';
    else if (f.type === 'month') content[f.key] = date.slice(0, 7);
    else if (f.type === 'select') content[f.key] = f.options[0];
    else if (f.type === 'table') content[f.key] = (f.rows || ['1', '2']).map((r, j) => { const o = { row: r }; f.columns.forEach(c => { o[c.key] = c.label + j + '＝テスト'; }); return o; });
    else content[f.key] = f.label + 'の内容' + (f.type === 'textarea' ? '\n2行目は=SUM(A1)で始まらない' : '');
  });
  return g.api('records.save', { docType, facilityId: f1, classId: g.context.DOC_TYPES[docType].perClass ? usagi : '', content });
}

test('きびしいモック：本物の Apps Script にないメソッドはエラーになる（前のバグ：Paragraph.setForegroundColor）', () => {
  const doc = g.context.DocumentApp.create('テスト');
  const p = doc.getBody().appendParagraph('文字');
  assert.throws(() => p.setForegroundColor('#555555'), /本物の Apps Script にありません/);
  p.editAsText().setForegroundColor('#555555'); // 本物にある書き方
  assert.throws(() => g.context.DriveApp.getFileById(doc.getId()).getAs(g.context.MimeType.MICROSOFT_WORD), /not supported/);
  assert.throws(() => g.context.Utilities.newBlob('x').getAs('application/vnd.ms-excel'), /not supported/);
  doc.saveAndClose();
  assert.throws(() => doc.getBody().appendParagraph('閉じたあと'), /closed/);
});

test('書き出し：9種類すべての書類 × PDF・Word・Googleドキュメント・ドライブ保管', () => {
  g.as(USERS.staff);
  const date = '2026-12-01';
  DOC_TYPE_KEYS.forEach(docType => {
    const r = fullRecord(docType, date);
    const label = g.context.DOC_TYPES[docType].label;
    // 週案は週のはじめの月曜日（2026-11-30）にそろう（WS-E。spec 5.1）
    const expect = (docType === 'weekly' ? '2026-11-30_' : '2026-12-01_') + label + (g.context.DOC_TYPES[docType].perClass ? '_うさぎ組' : '');
    const pdf = g.api('export.record', { id: r.id, format: 'pdf' });
    assert(pdf.name.indexOf(expect) === 0 && /\.pdf$/.test(pdf.name), docType + ' のPDFの名前: ' + pdf.name);
    const pdfText = b64(pdf.data);
    assert(/^%PDF/.test(pdfText), docType + ' がPDFになっていない');
    const firstText = g.context.DOC_TYPES[docType].fields.find(f => f.type === 'text' || f.type === 'textarea');
    assert(pdfText.indexOf(firstText.label + 'の内容') >= 0, docType + ' のPDFに内容がない');
    const table = g.context.DOC_TYPES[docType].fields.find(f => f.type === 'table');
    if (table) assert(pdfText.indexOf(table.columns[0].label + '0＝テスト') >= 0, docType + ' のPDFに表がない');
    const docx = g.api('export.record', { id: r.id, format: 'docx' });
    assert(/\.docx$/.test(docx.name) && /^PK/.test(b64(docx.data)) && b64(docx.data).indexOf(firstText.label + 'の内容') >= 0, docType + ' のWord');
    assert.strictEqual(docx.mime, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    const gd = g.api('export.record', { id: r.id, format: 'gdoc' });
    assert.deepStrictEqual(sharedWith(gd.url, USERS.staff), ['writer'], docType + ' のドキュメントが編集で共有されていない');
    const dr = g.api('export.record', { id: r.id, format: 'drive' });
    assert.deepStrictEqual(sharedWith(dr.url, USERS.staff), ['reader'], docType + ' のPDFが閲覧で共有されていない');
    const id = /\/d\/([^/]+)/.exec(dr.url)[1];
    assert.deepStrictEqual(folderPath(id), ['ほいくAIのファイル', '書類', 'さくら保育園', '2026年度', label], docType + ' の保管場所: ' + folderPath(id).join('/'));
    assert(dr.name.indexOf(expect) === 0 && /^[^\\/:*?"<>|]+\.pdf$/.test(dr.name), docType + ' の保管の名前: ' + dr.name);
    const now = g.api('records.get', { id: r.id });
    assert(now.hasPdf && now.hasDoc && !now.pdfUrl && !now.docUrl, '記録に「保存したファイルがある」印がない（またはURLをそのまま渡している）');
  });
  assert.strictEqual(tempDocsLeft(), 0, '一時ドキュメントが残っている');
});

test('書き出し：同じ名前は上書きせず (2) (3)、名前に使えない文字は除く', () => {
  g.as(USERS.staff);
  const r = g.api('records.save', { docType: 'notice', facilityId: f1, content: { date: '2026-12-02', subject: '持ち物:お願い/12月', body: '本文', audience: '皆さま' } });
  const a = g.api('export.record', { id: r.id, format: 'drive' });
  const b = g.api('export.record', { id: r.id, format: 'drive' });
  const c = g.api('export.record', { id: r.id, format: 'drive' });
  // まだ確認されていない書類の名前には「_確認前」（WS-A。spec 3.2）
  assert.strictEqual(a.name, '2026-12-02_保護者への連絡_持ち物_お願い_12月_確認前.pdf');
  assert.strictEqual(b.name, '2026-12-02_保護者への連絡_持ち物_お願い_12月_確認前(2).pdf');
  assert.strictEqual(c.name, '2026-12-02_保護者への連絡_持ち物_お願い_12月_確認前(3).pdf');
  assert(a.url !== b.url && b.url !== c.url, '上書きされている');
});

test('書き出し：変換に失敗しても一時ドキュメントはゴミ箱へ（Word の変換エラー）', () => {
  g.as(USERS.staff);
  const r = g.api('records.list', { docType: 'diary' }).items[0];
  const orig = g.context.UrlFetchApp.fetch;
  g.context.UrlFetchApp.fetch = () => ({ getResponseCode: () => 500, getContentText: () => 'error', getBlob: () => null });
  try {
    throwsCode(() => g.api('export.record', { id: r.id, format: 'docx' }), 'EXPORT');
  } finally { g.context.UrlFetchApp.fetch = orig; }
  assert.strictEqual(tempDocsLeft(), 0, '失敗したときの一時ドキュメントが残っている');
});

test('書き出し：見られない記録は書き出せない（1件・まとめて・ほかの園の指定）', () => {
  g.as(USERS.staff);
  const mine = g.api('records.list', { docType: 'diary' }).items;
  g.as(USERS.staff2);
  // v6：見られない記録は「見つからない」と同じ。担当外の園を指定したまとめ（下）は役割での断りなので FORBIDDEN のまま
  ['pdf', 'docx', 'gdoc', 'drive'].forEach(format => throwsCode(() => g.api('export.record', { id: mine[0].id, format }), 'NOT_FOUND'));
  const own = g.api('records.list', {}).items;
  throwsCode(() => g.api('export.bulk', { ids: [own[0].id, mine[0].id], format: 'pdf' }), 'NOT_FOUND');
  throwsCode(() => g.api('export.bulk', { preset: 'monthDiary', facilityId: f1, format: 'pdf' }), 'FORBIDDEN');
  // 本部でも担当外の園は入らない
  g.as(USERS.admin);
  g.api('master.user', { item: { email: 'hq2@example-hoiku.jp', name: '本部 二', role: 'hq', facilityId: '', scope: f2 } });
  g.as('hq2@example-hoiku.jp');
  // その月のヒヤリハットのまとめ：ひまわりこども園のヒヤリハットのある月で（お試しデータの日付は今日から数えるので、
  // 月のはじめの数日は日誌とヒヤリハットの月がちがう。日誌の月で探すと、月のはじめだけ 0件になっていた）
  const incOwn = own.find(x => x.docType === 'incident') || own[0];
  const res = g.api('export.bulk', { preset: 'monthIncident', date: incOwn.date, format: 'pdf' });
  assert(res.count >= 1 && b64(res.data).indexOf('さくら保育園') < 0, '担当外の園の記録が入っている');
  const csv = b64(g.api('export.list', { format: 'csv', from: '2020-01-01' }).data);
  assert(csv.indexOf('さくら保育園') < 0 && csv.indexOf('ひまわりこども園') > 0, '一覧に担当外の園が入っている');
});

test('まとめて：この月の日誌を1つのPDF・Word、1件ずつのPDF（ZIP）に', () => {
  g.as(USERS.staff);
  const diaries = g.api('records.list', { docType: 'diary', classId: usagi, from: '2026-11-01', to: '2026-11-30' }).items;
  assert(diaries.length >= 3);
  const pdf = g.api('export.bulk', { preset: 'monthDiary', date: '2026-11-15', classId: usagi, format: 'pdf' });
  assert.strictEqual(pdf.count, diaries.length);
  assert.strictEqual(pdf.name, '2026-11_保育日誌_うさぎ組_' + diaries.length + '件.pdf');
  const text = b64(pdf.data);
  diaries.forEach(d => assert(text.indexOf(d.title) >= 0, d.title + ' が入っていない'));
  assert.strictEqual((text.match(/\f/g) || []).length, diaries.length - 1, '1件ごとに改ページしていない');
  const sorted = diaries.map(d => d.title).sort((a, b) => text.indexOf(a) - text.indexOf(b));
  assert.deepStrictEqual(sorted, diaries.slice().sort((a, b) => (a.date < b.date ? -1 : 1)).map(d => d.title), '日付の順に並んでいない');
  const docx = g.api('export.bulk', { preset: 'monthDiary', date: '2026-11-15', classId: usagi, format: 'docx' });
  assert(/\.docx$/.test(docx.name) && /^PK/.test(b64(docx.data)));
  const zip = g.api('export.bulk', { ids: diaries.slice(0, 3).map(d => d.id), format: 'zip' });
  const files = g.context.Utilities.unzip(g.context.Utilities.newBlob(Buffer.from(zip.data, 'base64')));
  assert.strictEqual(files.length, 3);
  assert(files.every(f => /^\d{4}-\d{2}-\d{2}_保育日誌_うさぎ組_(確認前|版\d+_確認済み)(\(\d\))?\.pdf$/.test(f.getName()) && /^%PDF/.test(f.getDataAsString())), files.map(f => f.getName()).join(','));
  const week = g.api('export.bulk', { preset: 'weekDiary', date: diaries[0].date, format: 'pdf' });
  assert(/^\d{4}-\d{2}-\d{2}〜/.test(week.name), week.name);
  const inc = g.api('export.bulk', { preset: 'monthIncident', date: '2026-11-28', format: 'pdf' });
  assert(/ヒヤリハット報告/.test(inc.name) && inc.count >= 1);
  throwsCode(() => g.api('export.bulk', { preset: 'monthIncident', date: '2019-01-10', format: 'pdf' }), 'EMPTY');
  assert.strictEqual(tempDocsLeft(), 0);
});

test('まとめて：件数の上限（ZIP は30件まで）', () => {
  g.as(USERS.staff);
  const lim = g.context.Exporter.LIMITS;
  const ids = g.api('records.list', {}).items.map(r => r.id);
  assert(ids.length > 3);
  const keep = lim.zip;
  lim.zip = 2;
  try { throwsCode(() => g.api('export.bulk', { ids, format: 'zip' }), 'TOO_MANY'); } finally { lim.zip = keep; }
});

test('受け取り方：リンク（閲覧で共有）・両方・大きいファイルはドライブ', () => {
  g.as(USERS.staff);
  const r = g.api('records.list', { docType: 'diary' }).items[0];
  const link = g.api('export.record', { id: r.id, format: 'pdf', delivery: 'link' });
  assert(!link.data && link.url && link.temp, 'リンクで渡していない');
  assert.deepStrictEqual(sharedWith(link.url, USERS.staff), ['reader']);
  const id = /\/d\/([^/]+)/.exec(link.url)[1];
  assert.deepStrictEqual(folderPath(id), ['ほいくAIのファイル', 'ダウンロード用（一時）']);
  const both = g.api('export.record', { id: r.id, format: 'pdf', delivery: 'both' });
  assert(both.data && both.url, '両方そろっていない');
  const lim = g.context.Exporter.LIMITS;
  const keep = lim.inline;
  lim.inline = 10;
  try {
    const big = g.api('export.record', { id: r.id, format: 'pdf' });
    assert(!big.data && big.url && big.big, '大きいファイルをそのまま渡している');
  } finally { lim.inline = keep; }
  // 古い一時ファイルだけをドライブで探して、完全に消す（ゴミ箱で容量を使わない）
  g.drive.peek(id).created = new Date(Date.now() - 20 * 86400000);
  const fresh = g.api('export.record', { id: r.id, format: 'pdf', delivery: 'link' });
  assert(!g.drive.peek(id), '古い一時ファイルが残っている');
  assert(g.drive.peek(/\/d\/([^/]+)/.exec(fresh.url)[1]), '新しい一時ファイルまで消えた');
});

test('一覧：Excel（.xlsx）・CSV（文字化けしない・式にならない）', () => {
  g.as(USERS.staff);
  const all = g.api('records.list', { from: '2020-01-01' });
  const csv = g.api('export.list', { format: 'csv', from: '2020-01-01' });
  const text = b64(csv.data);
  assert.strictEqual(text.charCodeAt(0), 0xFEFF, 'BOM がない');
  const lines = text.slice(1).trim().split('\r\n');
  assert(/^日付,書類の種類,タイトル,園,クラス,状態,作成者/.test(lines[0]));
  assert.strictEqual(csv.count, all.total);
  const diary = b64(g.api('export.list', { format: 'csv', docType: 'diary', from: '2020-01-01' }).data);
  assert(/,子どもの姿,/.test(diary.split('\r\n')[0]), '書類の項目が列に入っていない');
  g.api('records.save', { docType: 'notice', facilityId: f1, content: { date: '2026-12-03', subject: '=HYPERLINK("http://x")', body: '+1', audience: '皆さま' } });
  const inj = b64(g.api('export.list', { format: 'csv', docType: 'notice', from: '2020-01-01' }).data);
  assert(inj.indexOf(',"\'=HYPERLINK(""http://x"")"') > 0 || inj.indexOf("'=HYPERLINK") > 0, '式がそのまま入っている');
  assert(!/(^|,)=HYPERLINK/.test(inj), '式がそのまま入っている');
  const x = g.api('export.list', { format: 'xlsx', from: '2020-01-01' });
  assert(/\.xlsx$/.test(x.name) && /^PK/.test(b64(x.data)) && b64(x.data).indexOf('記録ID') > 0);
  assert.strictEqual(g.drive.find(f => /^一時_/.test(f.name) && !f.trashed && /spreadsheet/.test(f.mime)).length, 0, '一時のスプレッドシートが残っている');
  throwsCode(() => g.api('export.list', { format: 'csv', q: 'ぜったいに見つからないことば' }), 'EMPTY');
});

test('自動保管：確認済みでPDFを保管、失敗したら記録して管理者に見せる（確認は止めない）', () => {
  g.as(USERS.admin);
  g.api('settings.save', { values: { autoPdf: 'TRUE' } });
  g.as(USERS.staff);
  const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, submit: true, content: fullDiary({ date: '2026-12-04', children: 'a' }) });
  g.as(USERS.director);
  const ok = g.api('records.status', { id: r.id, action: 'approve', version: r.version });
  assert(ok.autoPdf && ok.autoPdf.ok && ok.hasPdf, '自動保管されていない');
  assert.deepStrictEqual(sharedWith(ok.autoPdf.url, USERS.director), ['reader'], '自動保管のPDFが確認した人に共有されていない');
  assert.deepStrictEqual(sharedWith(ok.autoPdf.url, USERS.staff), ['reader'], '自動保管のPDFが作った人に共有されていない');
  g.as(USERS.admin);
  assert(/PDFを自動で保管/.test(JSON.stringify(g.api('audit.search', { kind: 'op', from: '2020-01-01', to: '2099-12-31', q: r.id }).items)));
  // 失敗させる
  g.as(USERS.staff);
  const r2 = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, submit: true, content: fullDiary({ date: '2026-12-05', children: 'b' }) });
  const DA = g.context.DocumentApp;
  const orig = DA.create;
  DA.create = () => { throw new Error('ドライブの容量がいっぱいです'); };
  let ng;
  g.as(USERS.director);
  try { ng = g.api('records.status', { id: r2.id, action: 'approve', version: r2.version }); } finally { DA.create = orig; }
  assert.strictEqual(ng.status, 'approved', '確認が止まった');
  assert(ng.autoPdf && ng.autoPdf.ok === false && !ng.hasPdf);
  g.as(USERS.admin);
  assert.strictEqual(g.api('boot', {}).exportIssues, 1);
  const issues = g.api('export.issues', {});
  assert(issues[0].id === r2.id && /容量/.test(issues[0].message));
  const ops = g.api('audit.search', { kind: 'op', from: '2020-01-01', to: '2099-12-31', q: 'PDFの自動保管に失敗' });
  assert(ops.items.length >= 1, '操作記録に残っていない');
  g.as(USERS.director);
  throwsCode(() => g.api('export.issues', {}), 'FORBIDDEN');
  assert.strictEqual(g.api('boot', {}).exportIssues, 0);
  g.as(USERS.admin);
  g.api('export.issues.clear', {});
  assert.strictEqual(g.api('boot', {}).exportIssues, 0);
  g.api('settings.save', { values: { autoPdf: 'FALSE' } });
});

test('保存したファイルを開く：見られる人だけに、そのとき共有してから開く（URLはそのまま渡さない）', () => {
  g.as(USERS.staff);
  const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: { date: '2026-12-08', children: '共有のテスト' } });
  const dr = g.api('export.record', { id: r.id, format: 'drive' });
  const gd = g.api('export.record', { id: r.id, format: 'gdoc' });
  assert.deepStrictEqual(sharedWith(dr.url, USERS.leader), [], 'まだ共有されていないはず');
  g.as(USERS.leader);
  const rec = g.api('records.get', { id: r.id });
  assert(rec.hasPdf && rec.hasDoc && !rec.pdfUrl && !rec.docUrl);
  const o = g.api('export.open', { id: r.id, kind: 'pdf' });
  assert.strictEqual(o.url, dr.url);
  assert.deepStrictEqual(sharedWith(dr.url, USERS.leader), ['reader'], '開いた人に閲覧で共有されていない');
  const od = g.api('export.open', { id: r.id, kind: 'doc' });
  const fid = (u) => (/\/d\/([^/?]+)|[?&]id=([^&]+)/.exec(u) || []).slice(1).find(Boolean);
  assert.strictEqual(fid(od.url), fid(gd.url));
  assert.deepStrictEqual(sharedWith(gd.url, USERS.leader), ['reader'], 'ドキュメントは閲覧で共有（編集は作った人だけ）');
  assert.deepStrictEqual(sharedWith(gd.url, USERS.staff), ['writer']);
  // 作った本人が「前に作ったドキュメントを開く」を使っても、編集の権限は閲覧に下がらない
  g.as(USERS.staff);
  g.api('export.open', { id: r.id, kind: 'doc' });
  assert.deepStrictEqual(sharedWith(gd.url, USERS.staff), ['writer'], '作った人の編集の権限が閲覧に下がった');
  // ほかの園の人は開けない（共有もされない）
  g.as(USERS.staff2);
  let denied = false;
  try { g.api('export.open', { id: r.id, kind: 'pdf' }); } catch (e) { denied = true; }
  assert(denied, 'ほかの園の人が開けた');
  // 画面から silent を送っても、自動保管のふりはできない（共有され、記録は「PDFで保管」）
  g.as(USERS.staff);
  const sp = g.api('records.pdf', { id: r.id, silent: true });
  assert.deepStrictEqual(sharedWith(sp.url, USERS.staff), ['reader']);
  g.as(USERS.admin);
  const ops = JSON.stringify(g.api('audit.search', { kind: 'op', from: '2020-01-01', to: '2099-12-31', q: r.id }).items);
  assert(!/PDFを自動で保管/.test(ops), '手で保管したのに「自動で保管」と記録された');
  // ドライブでファイルを消したら、わかりやすく伝える
  g.drive.peek(/\/d\/([^/]+)/.exec(sp.url)[1]).trashed = true;
  g.as(USERS.staff);
  throwsCode(() => g.api('export.open', { id: r.id, kind: 'pdf' }), 'NOT_FOUND');
  // ゴミ箱の記録は書き出せない（1件のどの形でも）
  g.api('records.delete', { id: r.id });
  ['pdf', 'docx', 'gdoc', 'drive'].forEach(fmt => throwsCode(() => g.api('export.record', { id: r.id, format: fmt }), 'DELETED'));
  throwsCode(() => g.api('records.pdf', { id: r.id }), 'DELETED');
  // 一時ドキュメントはゴミ箱に残さず、完全に消している
  assert.strictEqual(g.drive.find(f => /^一時_/.test(f.name)).length, 0, '一時ファイルがドライブ（ゴミ箱）に残っている');
});

/* ---------- 同時に直したとき（別保存） ---------- */

test('同時に保存：後から保存した人の内容は上書きせず、同じ場所に「別保存」として残る', () => {
  g.as(USERS.staff);
  const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: { date: '2026-10-20', children: 'はじめの姿', activities: '砂遊び' } });
  assert.strictEqual(r.version, 1);
  // 先生と主任が同じ記録（版1）を開いている
  const opened = g.api('records.get', { id: r.id });
  g.as(USERS.leader);
  const leaderSaved = g.api('records.save', { id: r.id, docType: 'diary', baseVersion: 1, content: Object.assign({}, opened.content, { children: '主任が直した姿' }) });
  assert.strictEqual(leaderSaved.version, 2);
  assert(!leaderSaved.conflict);
  g.as(USERS.staff);
  const mine = g.api('records.save', { id: r.id, docType: 'diary', baseVersion: opened.version, content: Object.assign({}, opened.content, { children: '先生が直した姿' }) });
  assert(mine.conflict, '別保存になっていない');
  assert.notStrictEqual(mine.id, r.id);
  assert.strictEqual(mine.conflict.originalId, r.id);
  assert.strictEqual(mine.conflict.savedBy, '主任 美香');
  assert(mine.conflict.canEditOriginal);
  assert.strictEqual(mine.conflictOf, r.id);
  assert.strictEqual(mine.status, 'draft');
  assert(/^.+（先生 一郎の別保存 \d{2}\/\d{2} \d{2}:\d{2}）$/.test(mine.title), mine.title);
  assert(mine.title.indexOf(opened.title) === 0);
  ['facilityId', 'classId', 'docType', 'date'].forEach(k => assert.strictEqual(mine[k], opened[k], k + ' がちがう'));
  assert.strictEqual(mine.content.children, '先生が直した姿');
  // 元の記録は主任の内容のまま
  assert.strictEqual(g.api('records.get', { id: r.id }).content.children, '主任が直した姿');
  // 一覧に「別保存」の印が出せる
  assert(g.api('records.list', {}).items.some(x => x.id === mine.id && x.conflictOf === r.id));
  // 変更の記録・操作の記録に残る
  const h = g.api('history.list', { entity: 'records', id: r.id });
  assert(h.some(x => x.action === '別保存'));
  assert(g.api('history.list', { entity: 'records', id: mine.id }).some(x => x.action === '作成（別保存）'));
  g.as(USERS.hq);
  const ops = g.api('audit.search', { kind: 'op', from: '2020-01-01', to: '2099-12-31', q: '別に保存' });
  assert(ops.items.some(x => x.target === mine.id));
});

test('同時に保存：確認・提出など状態の変更は「内容の版」を進めないので、別保存にならない', () => {
  g.as(USERS.staff);
  const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, submit: true, content: fullDiary({ date: '2026-10-21', children: 'a', activities: 'b' }) });
  const v = r.version;
  g.as(USERS.director);
  const ap = g.api('records.status', { id: r.id, action: 'approve', version: v });
  assert.strictEqual(ap.version, v);
  g.as(USERS.staff);
  // v6：確認済みは、理由を書いて「直す」で開き直してから（開き直しも内容の版は進めない）
  const re = g.api('records.reopen', { id: r.id, reason: '書きまちがいを直す', mode: 'creator' }).record;
  assert.strictEqual(re.status, 'draft');
  assert.strictEqual(re.version, v);
  const ed = g.api('records.save', { id: r.id, docType: 'diary', baseVersion: v, content: Object.assign({}, r.content, { children: '直した' }) });
  assert(!ed.conflict);
  assert.strictEqual(ed.id, r.id);
  assert.strictEqual(ed.version, v + 1);
  // 何も変えずに保存しても版は進まない
  const same = g.api('records.save', { id: r.id, docType: 'diary', baseVersion: ed.version, content: ed.content });
  assert.strictEqual(same.version, ed.version);
});

test('同時に保存：何も変えていない人が提出だけしても、別保存は作らない', () => {
  g.as(USERS.staff);
  const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary({ date: '2026-10-22', children: 'a', activities: 'b' }) });
  g.as(USERS.leader);
  g.api('records.save', { id: r.id, docType: 'diary', baseVersion: 1, content: Object.assign({}, r.content, { children: '主任が足した' }) });
  g.as(USERS.staff);
  const before = g.api('records.list', { limit: 999 }).total;
  const sub = g.api('records.save', { id: r.id, docType: 'diary', baseVersion: 1, untouched: true, submit: true, content: r.content });
  assert(!sub.conflict);
  assert.strictEqual(sub.status, 'submitted');
  assert.strictEqual(sub.content.children, '主任が足した');
  assert.strictEqual(g.api('records.list', { limit: 999 }).total, before);
});

test('別保存を元の記録に反映：編集できる人だけ・見くらべた版のときだけ・変更の記録に残る', () => {
  g.as(USERS.staff);
  const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: { date: '2026-10-23', children: 'もと', activities: 'もと' } });
  g.as(USERS.leader);
  const l = g.api('records.save', { id: r.id, docType: 'diary', baseVersion: 1, content: Object.assign({}, r.content, { activities: '主任版' }) });
  g.as(USERS.staff);
  const c = g.api('records.save', { id: r.id, docType: 'diary', baseVersion: 1, content: Object.assign({}, r.content, { children: '先生版' }) });
  assert(c.conflict);
  // 見くらべたあとに元の記録がまた変わっていたら、反映しない
  throwsCode(() => g.api('records.applyCopy', { id: c.id, originalVersion: l.version - 1 }), 'CONFLICT');
  // 元の記録を編集できない人は反映できない（v6：担当クラスのない人には、うさぎ組の日誌は見えない＝見つからない。
  // 「園のすべての記録」を見られる設定なら見えるが、直せないので FORBIDDEN）
  g.as(USERS.admin);
  g.api('master.user', { item: { email: 'sensei3@example-hoiku.jp', name: '先生 三子', role: 'staff', facilityId: f1, classIds: '' } });
  g.as('sensei3@example-hoiku.jp');
  throwsCode(() => g.api('records.applyCopy', { id: c.id, originalVersion: l.version }), 'NOT_FOUND');
  g.as(USERS.admin);
  g.api('settings.save', { values: { staffView: 'facility' } });
  g.as('sensei3@example-hoiku.jp');
  throwsCode(() => g.api('records.applyCopy', { id: c.id, originalVersion: l.version }), 'FORBIDDEN');
  g.as(USERS.admin);
  g.api('settings.save', { values: { staffView: 'class' } });
  g.as(USERS.staff);
  const done = g.api('records.applyCopy', { id: c.id, originalVersion: l.version });
  assert.strictEqual(done.id, r.id);
  assert.strictEqual(done.content.children, '先生版');
  assert.strictEqual(done.version, l.version + 1);
  assert.strictEqual(done.title, r.title);
  assert(g.api('history.list', { entity: 'records', id: r.id }).some(x => x.action === '別保存から反映'));
  // 反映した別保存は「削除したもの」へ
  assert(g.api('trash.list', {}).some(x => x.id === c.id));
});

test('書式を同時に保存：後から保存した方は「（別保存）」の書式として同じ園に残る', () => {
  g.as(USERS.leader);
  const t = g.api('templates.save', { template: { docType: 'minutes', facilityId: f1, name: '園の会議録', fields: [] } });
  assert.strictEqual(t.version, 1);
  const same = g.api('templates.save', { template: t });
  assert.strictEqual(same.version, 1, '変えていないのに版が進んだ');
  g.as(USERS.director);
  const d = g.api('templates.save', { template: Object.assign({}, t, { note: '園長のメモ' }) });
  assert.strictEqual(d.version, 2);
  g.as(USERS.leader);
  const c = g.api('templates.save', { template: Object.assign({}, t, { name: '園の会議録（主任案）' }) });
  assert(c.conflict, '別保存になっていない');
  assert.notStrictEqual(c.id, t.id);
  assert.strictEqual(c.name, '園の会議録（主任案）（別保存）');
  assert.strictEqual(c.facilityId, f1);
  assert.strictEqual(c.isDefault, false);
  assert.strictEqual(c.conflictOf, t.id);
  assert.strictEqual(c.conflict.savedBy, '園長 花子');
  assert.strictEqual(g.api('templates.get', { id: t.id }).name, '園の会議録');
});

/* ---------- 権限の表（役割 × 元に戻す・AI・申請） ---------- */

const ROLES = ['staff', 'leader', 'director', 'hq', 'admin'];

test('権限：本部の担当範囲が空欄なら、どの園も見られない（* のときだけ全園）', () => {
  g.as(USERS.admin);
  g.api('master.user', { item: { email: 'hq0@example-hoiku.jp', name: '本部 空', role: 'hq', facilityId: '', scope: '' } });
  g.api('master.user', { item: { email: 'hq2@example-hoiku.jp', name: '本部 ひまわり', role: 'hq', facilityId: '', scope: f2 } });
  g.as('hq0@example-hoiku.jp');
  const b = g.api('boot', {});
  assert.deepStrictEqual(b.user.facilities, []);
  assert.strictEqual(g.api('records.list', {}).total, 0);
  g.as('hq2@example-hoiku.jp');
  assert.deepStrictEqual(g.api('boot', {}).user.facilities, [f2]);
  g.as(USERS.hq);
  assert.deepStrictEqual(g.api('boot', {}).user.facilities.slice().sort(), [f1, f2, f3].sort());
});

test('権限の表：職員の役割・所属・担当範囲などを「元に戻す」で戻せるのは管理者だけ（元本部の職員を本部に戻せない）', () => {
  const email = 'motohonbu@example-hoiku.jp';
  g.as(USERS.admin);
  g.api('master.user', { item: { email, name: '元本部 花', role: 'hq', facilityId: '', scope: '*', auditor: true, auditScope: '*', status: 'active' } });
  const asStaff = () => g.api('master.user', { item: { email, name: '元本部 はな', role: 'staff', facilityId: f1, scope: '', auditor: false, auditScope: '', status: 'stopped' } });
  asStaff();
  const entry = g.api('history.list', { entity: 'users', id: email })[0];
  const keys = ['role', 'facilityId', 'scope', 'auditor', 'auditScope', 'status'];
  keys.forEach(k => assert(entry.items.some(i => i.key === k), k + ' が変更の記録にない'));
  // 画面でも、管理者以外にはチェックを出さない
  g.as(USERS.director);
  const seen = g.api('history.list', { entity: 'users', id: email })[0];
  keys.forEach(k => assert.strictEqual(seen.items.find(i => i.key === k).restorable, false, k));
  assert.strictEqual(seen.items.find(i => i.key === 'name').restorable, true);
  const table = {};
  ROLES.forEach(role => {
    table[role] = {};
    keys.forEach(k => {
      g.as(USERS[role]);
      table[role][k] = tryCode(() => g.api('history.restore', { historyId: entry.id, part: entry.part, keys: [k] }));
      g.as(USERS.admin);
      asStaff();
    });
  });
  // 管理者でも、所属する園だけを空に戻すと「保育者なのに所属する園がない」職員になるので、職員の情報の保存と同じく断る
  // （統合のときの見直し：変更の記録から戻すときも saveUser の決まりを守る。役割といっしょに戻すのは下で確かめる）
  ROLES.forEach(role => keys.forEach(k => assert.strictEqual(table[role][k], role === 'admin' ? (k === 'facilityId' ? 'ERROR' : 'OK') : 'FORBIDDEN', role + ' × ' + k + ' = ' + table[role][k])));
  g.as(USERS.admin);
  assert.throws(() => g.api('history.restore', { historyId: entry.id, part: entry.part, keys: ['facilityId'] }), /所属する園がないので元に戻せません/);
  // 園長が「元に戻す」をしても、本部の権限にはならない
  g.as(USERS.admin);
  g.api('master.user', { item: { email, name: '元本部 はな', role: 'staff', facilityId: f1, status: 'active' } });
  g.as(email);
  assert.deepStrictEqual(g.api('boot', {}).user.facilities, [f1]);
  // 名前のように権限にかかわらない項目は、園長も戻せる
  g.as(USERS.director);
  g.api('history.restore', { historyId: entry.id, part: entry.part, keys: ['name'] });
  g.as(USERS.admin);
  assert.strictEqual(g.api('master.load', {}).users.find(u => u.email === email).name, '元本部 花');
  // 管理者が戻すと、本部に戻る
  g.api('history.restore', { historyId: entry.id, part: entry.part, keys: ['role', 'facilityId', 'scope'] });
  g.as(email);
  assert.strictEqual(g.api('boot', {}).user.role, 'hq');
  g.as(USERS.admin);
  g.api('master.user', { item: { email, name: '元本部 はな', role: 'staff', facilityId: f1, scope: '', status: 'stopped' } });
});

test('権限の表：クラス・園児・書式・資料の「所属する園」は、担当していない園へは戻せない', () => {
  g.as(USERS.admin);
  const cid = g.api('master.class', { item: { facilityId: f2, name: '移動するクラス' } });
  g.api('master.class', { item: { id: cid, facilityId: f1, name: '移動するクラス' } });
  const pid = g.api('master.child', { item: { facilityId: f2, name: '移動 する子' } });
  g.api('master.child', { item: { id: pid, facilityId: f1, name: '移動 する子' } });
  const t = g.api('templates.save', { template: { docType: 'custom', facilityId: f2, name: '移動する書式' } });
  g.api('templates.save', { template: Object.assign({}, t, { facilityId: f1 }) });
  const m = g.api('materials.save', { item: { facilityId: f2, title: '移動する資料', text: '本文', summary: 'x' } });
  g.api('materials.save', { item: { id: m.id, facilityId: f1, title: '移動する資料', text: '本文', summary: 'x' } });
  const cases = [['classes', cid], ['children', pid], ['templates', t.id], ['materials', m.id]];
  cases.forEach(([entity, id]) => {
    const entry = g.api('history.list', { entity, id }).find(h => h.items.some(i => i.key === 'facilityId'));
    assert(entry, entity + ' の変更の記録がない');
    ['staff', 'leader', 'director'].forEach(role => {
      g.as(USERS[role]);
      const code = tryCode(() => g.api('history.restore', { historyId: entry.id, part: entry.part, keys: ['facilityId'] }));
      assert.strictEqual(code, 'FORBIDDEN', role + ' × ' + entity + ' = ' + code);
    });
    // v6：担当していない園のものは、ないときと同じ「見つからない」（IDで探られないように）
    g.as('hq0@example-hoiku.jp');
    assert.strictEqual(tryCode(() => g.api('history.restore', { historyId: entry.id, part: entry.part, keys: ['facilityId'] })), 'NOT_FOUND', '担当なしの本部 × ' + entity);
    g.as(USERS.admin);
    assert.strictEqual(tryCode(() => g.api('history.restore', { historyId: entry.id, part: entry.part, keys: ['facilityId'] })), 'OK', 'admin × ' + entity);
  });
  // 園の情報：担当範囲の外の園は戻せない
  g.as(USERS.admin);
  g.api('master.facility', { item: { id: f1, name: 'さくら保育園', tel: '03-0000-9999', order: 1 } });
  g.api('master.facility', { item: { id: f1, name: 'さくら保育園', tel: '03-0000-1111', order: 1 } });
  const fe = g.api('history.list', { entity: 'facilities', id: f1 }).find(h => h.items.some(i => i.key === 'tel'));
  g.as('hq2@example-hoiku.jp');
  assert.strictEqual(tryCode(() => g.api('history.restore', { historyId: fe.id, part: fe.part, keys: ['tel'] })), 'NOT_FOUND');
  assert.strictEqual(tryCode(() => g.api('master.facility', { item: { id: f1, name: 'のっとり保育園' } })), 'FORBIDDEN');
  g.as(USERS.staff2);
  assert.strictEqual(tryCode(() => g.api('history.restore', { historyId: fe.id, part: fe.part, keys: ['tel'] })), 'NOT_FOUND');
  g.as(USERS.hq);
  assert.strictEqual(tryCode(() => g.api('history.restore', { historyId: fe.id, part: fe.part, keys: ['tel'] })), 'OK');
});

test('権限の表：削除した本部の職員を、園長は「削除したもの」から戻せない', () => {
  g.as(USERS.admin);
  g.api('master.user', { item: { email: 'delhq@example-hoiku.jp', name: '削除 本部', role: 'hq', facilityId: f1, scope: '*' } });
  g.api('master.delete', { kind: 'users', id: 'delhq@example-hoiku.jp' });
  g.as(USERS.director);
  const item = g.api('trash.list', {}).find(x => x.id === 'delhq@example-hoiku.jp');
  assert(item && item.canRestore === false);
  throwsCode(() => g.api('trash.restore', { entity: 'users', id: 'delhq@example-hoiku.jp' }), 'FORBIDDEN');
  g.as(USERS.admin);
  g.api('trash.restore', { entity: 'users', id: 'delhq@example-hoiku.jp' });
});

test('権限の表：AIで書式・名簿を読み取る機能は、その登録ができる人だけ', () => {
  const tplAi = (fid) => () => g.api('templates.ai', { docType: 'diary', facilityId: fid, text: '上にねらい、下に反省の欄' });
  const expect = {
    staff: { tplF1: 'FORBIDDEN', tplAll: 'FORBIDDEN', users: 'FORBIDDEN', children: 'FORBIDDEN', classes: 'FORBIDDEN', facilities: 'FORBIDDEN', childrenOut: 'FORBIDDEN' },
    leader: { tplF1: 'OK', tplAll: 'FORBIDDEN', users: 'FORBIDDEN', children: 'OK', classes: 'OK', facilities: 'FORBIDDEN', childrenOut: 'FORBIDDEN' },
    director: { tplF1: 'OK', tplAll: 'FORBIDDEN', users: 'OK', children: 'OK', classes: 'OK', facilities: 'FORBIDDEN', childrenOut: 'FORBIDDEN' },
    hq: { tplF1: 'OK', tplAll: 'OK', users: 'OK', children: 'FORBIDDEN', classes: 'OK', facilities: 'OK', childrenOut: 'FORBIDDEN' },
    admin: { tplF1: 'OK', tplAll: 'OK', users: 'OK', children: 'OK', classes: 'OK', facilities: 'OK', childrenOut: 'OK' }
  };
  ROLES.forEach(role => {
    g.as(USERS[role]);
    const got = {
      tplF1: tryCode(tplAi(f1)), tplAll: tryCode(tplAi('ALL')),
      users: tryCode(() => g.api('master.ai', { kind: 'users', text: '山田 花子 yamada@example.jp 保育者', facilityId: f1 })),
      children: tryCode(() => g.api('master.ai', { kind: 'children', text: '山田 花子', facilityId: f1 })),
      classes: tryCode(() => g.api('master.ai', { kind: 'classes', text: 'ひよこ組 0歳', facilityId: f1 })),
      facilities: tryCode(() => g.api('master.ai', { kind: 'facilities', text: 'たんぽぽ保育園' })),
      childrenOut: tryCode(() => g.api('master.ai', { kind: 'children', text: '山田 花子', facilityId: role === 'admin' ? f2 : 'F-nowhere' }))
    };
    Object.keys(expect[role]).forEach(k => {
      const want = expect[role][k];
      // OK のはずのものは「権限で断られない」ことだけを確かめる（お試しのAIの返事の形は問わない）
      if (want === 'OK') assert.notStrictEqual(got[k], 'FORBIDDEN', role + ' × ' + k);
      else assert.strictEqual(got[k], want, role + ' × ' + k + ' = ' + got[k]);
    });
  });
});

test('権限の表：利用の申請で選べるのは保育者・主任・園長だけ。止められた人は申請し直せない', () => {
  ['hq', 'admin', '本部・経営', '管理者'].forEach((role, i) => {
    g.as('want' + i + '@example-hoiku.jp');
    throwsCode(() => g.api('register.request', { name: '申請 する', facilityId: f1, role }), 'FORBIDDEN');
  });
  g.as('plain@example-hoiku.jp');
  g.api('register.request', { name: '申請 ふつう', facilityId: f1 });
  g.as(USERS.admin);
  const plain = g.api('master.load', {}).users.find(u => u.email === 'plain@example-hoiku.jp');
  assert.strictEqual(plain.role, 'staff');
  assert.strictEqual(plain.status, 'pending');
  ['leader', 'director'].forEach(role => {
    g.as(role + '-req@example-hoiku.jp');
    assert.strictEqual(g.api('register.request', { name: '申請 ' + role, facilityId: f1, role }).status, 'pending');
  });
  // 止められた人は申請で「申請中」に戻せない
  g.as(USERS.admin);
  g.api('master.user', { item: { email: 'stopped@example-hoiku.jp', name: '停止 中', role: 'staff', facilityId: f1, status: 'stopped' } });
  g.as('stopped@example-hoiku.jp');
  throwsCode(() => g.api('register.request', { name: '停止 中', facilityId: f1 }), 'STOPPED');
  // 削除された元本部の人が申請し直しても、前の担当範囲や利用記録の権限は残らない
  g.as(USERS.admin);
  g.api('master.user', { item: { email: 'exhq@example-hoiku.jp', name: '元 本部', role: 'hq', facilityId: f1, scope: '*', auditor: true, auditScope: '*' } });
  g.api('master.delete', { kind: 'users', id: 'exhq@example-hoiku.jp' });
  g.as('exhq@example-hoiku.jp');
  g.api('register.request', { name: '元 本部', facilityId: f1, role: 'staff' });
  g.as(USERS.director);
  g.api('master.user', { item: { email: 'exhq@example-hoiku.jp', name: '元 本部', role: 'staff', facilityId: f1, status: 'active' } });
  g.as('exhq@example-hoiku.jp');
  const b = g.api('boot', {});
  assert.strictEqual(b.user.auditor, false);
  assert.deepStrictEqual(b.user.facilities, [f1]);
});

test('個人情報：AIの利用ルールは初期の文章があり、管理者が変えられて「使い方」に出る', () => {
  g.as(USERS.staff);
  const p0 = g.api('boot', {}).settings.aiPolicy;
  assert(/個人を特定できる情報/.test(p0) && /OpenAI/.test(p0) && /Google/.test(p0));
  throwsCode(() => g.api('settings.save', { values: { aiPolicy: 'x' } }), 'FORBIDDEN');
  g.as(USERS.admin);
  const s = g.api('settings.get', {});
  assert(s.aiPolicyDefault && s.defs.some(d => d[0] === 'aiPolicy'));
  g.api('settings.save', { values: { aiPolicy: '法人のルール：氏名は入れない' } });
  g.as(USERS.staff);
  assert.strictEqual(g.api('boot', {}).settings.aiPolicy, '法人のルール：氏名は入れない');
  g.as(USERS.admin);
  g.api('settings.save', { values: { aiPolicy: '' } });
  g.as(USERS.staff);
  assert.strictEqual(g.api('boot', {}).settings.aiPolicy, p0);
});

test('個人情報：「名前はAIに送られません」のような、事実とちがう説明が画面に残っていない', () => {
  const fs = require('fs');
  const path = require('path');
  const dir = path.join(__dirname, '..', 'src');
  fs.readdirSync(dir).forEach(f => {
    const t = fs.readFileSync(path.join(dir, f), 'utf8');
    assert(!/名前が送られません|名前は送られません|名前を送りません|名前は送りません/.test(t), f + ' に不正確な説明が残っている');
  });
});

test('権限：複数の園を担当する本部の人を開いて保存しても、担当範囲は広がらない', () => {
  g.as(USERS.admin);
  const f3 = g.api('master.facility', { item: { name: 'たんぽぽ保育園', kind: '保育園', order: 3 } });
  const two = [f1, f2].join(',');
  g.api('master.user', { item: { email: 'hqx@example-hoiku.jp', name: '本部 二園', role: 'hq', facilityId: '', scope: two, auditor: true, auditScope: two } });
  const row = () => { g.context.Db.reset(); return g.context.Db.get('users', 'hqx@example-hoiku.jp'); };
  assert.strictEqual(row().scope, two);
  // 画面と同じ形（担当範囲・確認できる範囲をそのまま送る）で、何も変えずに保存
  g.api('master.user', { item: { email: 'hqx@example-hoiku.jp', name: '本部 二園', role: 'hq', facilityId: '', status: 'active', scope: two, auditor: true, auditScope: two } });
  assert.strictEqual(row().scope, two);
  assert.strictEqual(row().auditScope, two);
  // 担当範囲を送らない保存（古い画面など）でも、今の値のまま
  g.api('master.user', { item: { email: 'hqx@example-hoiku.jp', name: '本部 二園（改名）', role: 'hq', facilityId: '', status: 'active' } });
  assert.strictEqual(row().scope, two);
  assert.strictEqual(row().auditScope, two);
  assert.strictEqual(row().auditor, true);
  g.as('hqx@example-hoiku.jp');
  assert.deepStrictEqual(g.api('boot', {}).user.facilities.slice().sort(), [f1, f2].sort());
  assert(g.api('boot', {}).user.facilities.indexOf(f3) < 0, '担当していない園が見えている');
  // 重なり・空白はそろえる
  g.as(USERS.admin);
  g.api('master.user', { item: { email: 'hqx@example-hoiku.jp', name: '本部 二園', role: 'hq', facilityId: '', scope: f1 + ', ' + f1 + ',' + f2 } });
  assert.strictEqual(row().scope, two);
  // 画面：保存してある複数の園が、そのまま選ばれた状態で出る（「すべての園」にならない）
  const html = g.call('doGet', { parameter: {} }).getContent();
  assert(/function scopePickHtml/.test(html) && !/id="mu-scope"><option/.test(html), '担当範囲が1つしか選べない選び方のまま');
  g.api('master.facility', { item: { id: f3, name: 'たんぽぽ保育園', kind: '保育園', order: 3, active: false } });
});

test('権限：園長は、止められた職員を「利用中」に戻せない。ほかの園のクラスに園児を入れられない。削除された人の申請には印がつく', () => {
  g.as(USERS.admin);
  g.api('master.user', { item: { email: 'stop@example-hoiku.jp', name: '止め られた', role: 'staff', facilityId: f1, status: 'stopped' } });
  g.as(USERS.director);
  throwsCode(() => g.api('master.user', { item: { email: 'stop@example-hoiku.jp', name: '止め られた', role: 'staff', facilityId: f1, status: 'active' } }), 'FORBIDDEN');
  // 止めたままの変更（名前など）はできる
  g.api('master.user', { item: { email: 'stop@example-hoiku.jp', name: '止め られた（改名）', role: 'staff', facilityId: f1, status: 'stopped' } });
  // 申請の承認（申請中 → 利用中）はできる
  g.as('newbie@example-hoiku.jp');
  g.api('register.request', { name: '新人 さん', role: 'staff', facilityId: f1 });
  g.as(USERS.director);
  g.api('master.user', { item: { email: 'newbie@example-hoiku.jp', name: '新人 さん', role: 'staff', facilityId: f1, status: 'active' } });
  g.as(USERS.admin);
  g.api('master.user', { item: { email: 'stop@example-hoiku.jp', name: '止め られた', role: 'staff', facilityId: f1, status: 'active' } });
  // ほかの園のクラス
  const f2cls = g.api('master.load', {}).classes.find(c => c.facilityId === f2);
  g.as(USERS.director);
  throwsCode(() => g.api('master.child', { item: { facilityId: f1, name: 'まちがい 組', classId: f2cls.id } }), 'ERROR');
  assert(g.api('master.child', { item: { facilityId: f1, name: 'ただしい 組', classId: usagi } }));
  // 削除された人がもう一度申請 → 管理者にわかる印
  g.as(USERS.admin);
  g.api('master.user', { item: { email: 'gone@example-hoiku.jp', name: '削除 される', role: 'staff', facilityId: f1 } });
  g.api('master.delete', { kind: 'users', id: 'gone@example-hoiku.jp' });
  g.as('gone@example-hoiku.jp');
  g.api('register.request', { name: '削除 される', role: 'director', facilityId: f1, note: 'もう一度' });
  g.context.Db.reset();
  const u = g.context.Db.get('users', 'gone@example-hoiku.jp');
  assert(/前に削除された職員/.test(u.note) && /pending|申請中/.test(u.status), JSON.stringify(u));
});

test('同時に保存：別保存は「今日の日誌」・参考の候補・園の状況の数に入らない', () => {
  const today = g.context.U.today();
  const yest = g.context.U.addDays(today, -1);
  g.as(USERS.staff);
  const prev = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: { date: yest, children: '前の日' } });
  const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: { date: today, children: 'はじめ' } });
  g.as(USERS.leader);
  g.api('records.save', { id: r.id, docType: 'diary', baseVersion: 1, content: { date: today, children: '主任' } });
  g.as(USERS.staff);
  const copy = g.api('records.save', { id: r.id, docType: 'diary', baseVersion: 1, content: { date: today, children: '先生' } });
  assert(copy.conflict);
  assert.strictEqual(g.api('home.counts', {}).todayDiary[usagi].id, r.id, '今日の日誌が別保存を指している');
  const refs = g.api('records.refs', { docType: 'diary', facilityId: f1, classId: usagi, date: g.context.U.addDays(today, 1) });
  const prevRef = refs.find(x => /前回の日誌/.test(x.label));
  assert(prevRef && prevRef.ids[0] === r.id, '前回の日誌に別保存が選ばれている: ' + JSON.stringify(prevRef));
  g.as(USERS.director);
  const ov = g.api('dash.overview', {});
  const o = ov.facilities.find(f => f.id === f1);
  g.context.Db.reset();
  const inMonth = g.context.Db.all('records').filter(x => !x.deleted && x.facilityId === f1 && x.docType === 'diary' && x.date >= ov.from && x.date <= ov.to);
  assert(inMonth.some(x => x.conflictOf), '別保存がない（テストの前提）');
  assert.strictEqual(o.diaryCount, inMonth.filter(x => !x.conflictOf).length, '別保存が日誌の数に入っている');
});

test('同時に保存：開いているあいだに削除された記録に保存すると、ゴミ箱に入れずに新しい記録として残す', () => {
  g.as(USERS.staff);
  const r = g.api('records.save', { docType: 'notice', facilityId: f1, content: { date: '2026-12-09', subject: '削除のテスト', body: 'はじめ', audience: '皆さま' } });
  g.as(USERS.leader);
  g.api('records.delete', { id: r.id });
  g.as(USERS.staff);
  const res = g.api('records.save', { id: r.id, docType: 'notice', baseVersion: 1, content: { date: '2026-12-09', subject: '削除のテスト', body: '先生が直した', audience: '皆さま' } });
  assert(res.conflict && res.conflict.originalDeleted, '削除されていたことを知らせていない');
  assert.notStrictEqual(res.id, r.id);
  assert(!res.deleted && !res.conflictOf, '新しい記録になっていない');
  assert.strictEqual(res.content.body, '先生が直した');
  assert.strictEqual(res.conflict.savedBy, '主任 美香');
  g.context.Db.reset();
  assert.strictEqual(g.context.Db.get('bodies', r.id).content.body, 'はじめ', 'ゴミ箱の記録が書き換えられた');
});

test('同時に保存：ロックを外す前に書き込みを確定させる（本物のスプレッドシートは書き込みをまとめて送るため）', () => {
  const S = g.context.SpreadsheetApp;
  const orig = S.flush;
  let n = 0;
  S.flush = () => { n++; };
  try {
    g.as(USERS.staff);
    const r = g.api('records.save', { docType: 'notice', facilityId: f1, content: { date: '2026-12-10', subject: '確定', body: 'a', audience: '皆さま' } });
    n = 0;
    g.api('records.save', { id: r.id, docType: 'notice', baseVersion: 1, content: { date: '2026-12-10', subject: '確定', body: 'b', audience: '皆さま' } });
    assert(n >= 1, '保存のあとに flush していない');
    g.as(USERS.leader);
    const t = g.api('templates.save', { template: { docType: 'notice', facilityId: f1, name: 'ロックの書式' } });
    n = 0;
    g.api('templates.save', { template: Object.assign({}, t, { name: 'ロックの書式2' }) });
    assert(n >= 1, '書式の保存のあとに flush していない');
  } finally { S.flush = orig; }
});

test('画面の部品：配布するファイルはそのまま通り、どのファイルにも最後の行の目印が1つずつある', () => {
  const fs = require('fs'), path = require('path');
  g.state.htmlOverride = {};
  g.as(USERS.admin);
  const html = g.call('doGet', { parameter: {} }).getContent();
  assert(/window\.BOOT = /.test(html) && !/アプリのファイルが正しく入っていません/.test(html), '配布するファイルなのにエラーになった');
  assert(/window\.HOIKU_NEED = \["js_core","js_input","js_export","js_home","js_editor","js_review","js_savepath","js_consult","js_manage","js_admin"\]/.test(html), '確かめる部品の一覧が入っていない');
  assert(/window\.HOIKU_WARN = \[\]/.test(html), '配布するファイルなのに注意が出る');
  assert(html.indexOf('<script>window.hoikuBoot();</script>') > 0 && html.indexOf('<script>window.hoikuBoot();</script>') < html.indexOf('<svg id="hoiku-sprite"'), '絵が起動の呼び出しより前にある（切れたときに画面を巻きこむ）');
  g.context.APP_PARTS.forEach(p => {
    const text = fs.readFileSync(path.join(__dirname, '..', 'src', p.name + '.html'), 'utf8');
    assert.strictEqual(g.context.Parts.problemOf(p), null, p.name + ' が確かめで引っかかる');
    if (p.mark) {
      assert.strictEqual(text.split("(window.HOIKU_PARTS = window.HOIKU_PARTS || []).push('" + p.name + "');").length - 1, 1, p.name + ' の目印が1つでない');
      // 最後の行は、目印とファイルの版（アプリの版と同じ）が同じ行にある
      const last = text.replace(/\n<\/script>\n?$/, '').split('\n').pop();
      assert.strictEqual(last, "(window.HOIKU_PARTS = window.HOIKU_PARTS || []).push('" + p.name + "'); (window.HOIKU_PV = window.HOIKU_PV || {})." + p.name + " = '" + g.context.APP_VERSION + "';", p.name + ' の最後の行に目印と版がない');
      assert(/\n<\/script>\n?$/.test(text), p.name + ' の最後の行が </script> でない');
    }
  });
  // index.html が読み込む部品と、確かめる部品の一覧が同じ。起動はページの最後ではなく、最初に登録している
  const idx = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.html'), 'utf8');
  const inc = [...idx.matchAll(/include_\('([^']+)'\)/g)].map(m => m[1]);
  assert.deepStrictEqual(inc, JSON.parse(JSON.stringify(g.context.APP_PARTS.map(p => p.name))), 'index.html の読み込みと APP_PARTS がずれている');
  assert(idx.indexOf('DOMContentLoaded') < idx.indexOf("include_('js_core')") && /include_\('js_admin'\) \?>\n<script>window\.hoikuBoot\(\);<\/script>\n<\?!= include_\('sprite'\) \?>\n<\/body>/.test(idx), '起動の処理が、あとのファイルの閉じ忘れに巻きこまれる位置にある');
});

test('画面の部品：ページがこわれる欠け（閉じ忘れ・途中まで・ない・読めない）は、開く前にファイル名と直し方を出す', () => {
  const fs = require('fs'), path = require('path');
  const src = n => fs.readFileSync(path.join(__dirname, '..', 'src', n + '.html'), 'utf8');
  // 画面の文字だけにして確かめる（ファイル名と理由のあいだのタグは「 … 」に置きかえる）
  const open = (who) => { g.as(who || USERS.staff); return g.call('doGet', { parameter: {} }).getContent().replace(/<\/b><br>/g, ' … ').replace(/<(?!\/?script)[^>]+>/g, ''); };
  const consult = src('js_consult');
  const quiet = console.error; console.error = () => {};
  try {
    // 最後の </script> が欠けた（ほかの画面まで動かなくなる、いちばん起きやすい貼り付けミス）
    g.state.htmlOverride = { js_consult: consult.replace(/<\/script>\s*$/, '') };
    let html = open();
    assert(/アプリのファイルが正しく入っていません/.test(html) && /js_consult\.html … 最後まで入っていません（最後の &lt;\/script&gt; がありません）/.test(html), html.slice(-900));
    assert(/管理者でない方は、この画面を管理者にお知らせください/.test(html), '管理者でない人への一言がない');
    assert(/最初の行から最後の行まで/.test(html) && /新バージョン/.test(html), '直し方が出ていない');
    assert(!/window\.BOOT = /.test(html), 'こわれたまま画面を開いてしまった');
    // 途中までしか入っていない・最初の行だけない
    g.state.htmlOverride = { js_consult: consult.slice(0, Math.floor(consult.length / 2)) };
    assert(/js_consult\.html … 最後まで入っていません/.test(open()));
    g.state.htmlOverride = { js_consult: consult.replace(/^<script>\n/, '') };
    assert(/js_consult\.html … 中身が入っていないか/.test(open()));
    // ファイルがない・読めない（ほかのエラー）
    g.state.htmlOverride = { js_manage: null };
    assert(/js_manage\.html … ファイルがありません/.test(open()));
    g.state.htmlOverride = { js_manage: new Error('Malformed HTML content: <scr') };
    html = open();
    assert(/js_manage\.html … ファイルを読み込めませんでした（Malformed HTML content/.test(html) && !/ファイルがありません/.test(html), html.slice(-600));
    // 2つ同時：両方の名前が出る。styles の閉じ忘れはページ全体が真っ白になるので止める
    g.state.htmlOverride = { js_consult: consult.replace(/<\/script>\s*$/, ''), styles: src('styles').replace(/<\/style>\s*$/, '') };
    html = open();
    assert(/styles\.html … 最後まで入っていません（最後の &lt;\/style&gt; がありません）/.test(html) && /js_consult\.html/.test(html));
  } finally { g.state.htmlOverride = {}; console.error = quiet; }
  assert(/window\.BOOT = /.test(open()), '元に戻したのに開けない');
});

test('画面の部品：動くもの（2回貼った・前の版・書き方のちがい・ひな形の中）は止めずに開き、管理者に知らせる', () => {
  const fs = require('fs'), path = require('path');
  const src = n => fs.readFileSync(path.join(__dirname, '..', 'src', n + '.html'), 'utf8');
  const open = (who) => { g.as(who || USERS.staff); return g.call('doGet', { parameter: {} }).getContent(); };
  const warnOf = html => JSON.parse((/window\.HOIKU_WARN = (\[.*?\]);\n/.exec(html) || [])[1] || 'null');
  const consult = src('js_consult');
  try {
    // 2回貼った → 開く。注意に出る
    g.state.htmlOverride = { js_consult: consult + '\n' + consult };
    let html = open();
    assert(/window\.BOOT = /.test(html), '2回貼っただけで止めた');
    let w = warnOf(html);
    assert(w.length === 1 && w[0].name === 'js_consult' && /2回以上/.test(w[0].problem), JSON.stringify(w));
    // 前の版・ちがう中身（目印がない）→ 開く。注意に出る
    g.state.htmlOverride = { js_consult: src('js_manage') };
    html = open();
    assert(/window\.BOOT = /.test(html));
    w = warnOf(html);
    assert(w.length === 1 && /目印/.test(w[0].problem), JSON.stringify(w));
    // 絵（sprite）の閉じ忘れ → 絵だけなので止めずに開き、注意に出す
    g.state.htmlOverride = { sprite: src('sprite').replace(/<\/svg>\s*$/, '') };
    html = open();
    assert(/window\.BOOT = /.test(html), '絵が欠けただけで止めた');
    w = warnOf(html);
    assert(w.length === 1 && w[0].name === 'sprite' && /最後まで/.test(w[0].problem), JSON.stringify(w));
    // 書き方のちがい：CRLF・大文字のタグ・</script >・目印の引用符や空白・BOM・後ろの空行 → 何も言わずに開く
    const variants = {
      crlf: consult.replace(/\n/g, '\r\n'),
      upper: consult.replace('<script>', '<SCRIPT>').replace(/<\/script>\s*$/, '</SCRIPT>\n'),
      spaced: consult.replace(/<\/script>\s*$/, '</script >\n'),
      dq: consult.replace("push('js_consult');", 'push("js_consult");'),
      pvdq: consult.replace(".js_consult = '" + g.context.APP_VERSION + "';", '.js_consult="' + g.context.APP_VERSION + '"'),
      nospace: consult.replace('(window.HOIKU_PARTS = window.HOIKU_PARTS || []).push', '(window.HOIKU_PARTS=window.HOIKU_PARTS||[]).push'),
      bom: '﻿' + consult + '\n\n  \n',
      tpl: '<!DOCTYPE html>\n<html>\n  <head>\n    <base target="_top">\n  </head>\n  <body>\n' + consult + '\n  </body>\n</html>\n'
    };
    Object.keys(variants).forEach(k => {
      g.state.htmlOverride = { js_consult: variants[k] };
      const h = open();
      assert(/window\.BOOT = /.test(h), k + ' で止めた');
      assert.deepStrictEqual(warnOf(h), [], k + ' で注意が出た');
    });
  } finally { g.state.htmlOverride = {}; }
});

test('画面の部品：ブラウザと同じ読み方で確かめる（コメントの中のタグは数えない・閉じたあとの文字・重ね貼り・index.html の欠け）', () => {
  const fs = require('fs'), path = require('path');
  const src = n => fs.readFileSync(path.join(__dirname, '..', 'src', n + '.html'), 'utf8');
  const open = (who) => { g.as(who || USERS.staff); return g.call('doGet', { parameter: {} }).getContent(); };
  const text = h => h.replace(/<\/b><br>/g, ' … ').replace(/<(?!\/?script)[^>]+>/g, '');
  const warnOf = html => JSON.parse((/window\.HOIKU_WARN = (\[.*?\]);\n/.exec(html) || [])[1] || 'null');
  const consult = src('js_consult'), styles = src('styles'), index = src('index');
  const quiet = console.error; console.error = () => {};
  try {
    // スクリプトの中のコメントや文字列に <script> と書いてあっても、ブラウザは気にしない → 止めない
    g.state.htmlOverride = { js_consult: consult.replace('/* ===== AIに相談', "/* <script> タグは書かない */\nconst PRINT_TAIL_X = '<script>window.print()<\\/script>';\n/* ===== AIに相談") };
    let html = open();
    assert(/window\.BOOT = /.test(html), text(html).slice(-400));
    assert.deepStrictEqual(warnOf(html), []);
    // CSS のコメントに </style> と書くと、ブラウザはそこで終わってしまう → 気になるところとして知らせる
    g.state.htmlOverride = { styles: styles.replace(':root {', '/* 最後の行は </style> です */\n:root {') };
    html = open();
    let w = warnOf(html);
    assert(/window\.BOOT = /.test(html) && w.length === 1 && w[0].name === 'styles' && w[0].code === 'tail', JSON.stringify(w));
    // 途中まで貼ってから全部を貼った → ブラウザでは1つのスクリプトになって閉じている（次のファイルは巻きこまない）→ 止めない
    g.state.htmlOverride = { js_consult: consult.slice(0, Math.floor(consult.length / 2)) + consult };
    assert(/window\.BOOT = /.test(open()), '重ね貼りで止めた');
    // 全部を貼ってから途中までを貼った → あとの方が閉じていない（次のファイルを巻きこむ）→ 止める
    g.state.htmlOverride = { js_consult: consult + consult.slice(0, Math.floor(consult.length / 2)) };
    assert(/js_consult\.html … 最後まで入っていません/.test(text(open())));
    // 前の版の js_core（目印なし）→ 開いて、管理者に知らせる。目印がないことを「mark」として渡す
    g.state.htmlOverride = { js_core: src('js_core').replace(/\/\* この行までが js_core[^\n]*\n[^\n]*push\('js_core'\);[^\n]*\n/, '') };
    html = open();
    w = warnOf(html);
    assert(/window\.BOOT = /.test(html) && w.length === 1 && w[0].name === 'js_core' && w[0].code === 'mark', JSON.stringify(w));
    // 絵（sprite）がどこで切れても止めない（ページの最後にあるので、あとを巻きこまない）
    [0.05, 0.5, 0.95].forEach(r => {
      const sp = src('sprite');
      g.state.htmlOverride = { sprite: sp.slice(0, Math.floor(sp.length * r)) };
      const h = open();
      assert(/window\.BOOT = /.test(h), '絵が切れただけで止めた ' + r);
      const ww = warnOf(h);
      assert(ww.length === 1 && ww[0].name === 'sprite', JSON.stringify(ww));
    });
    // index.html が途中で切れた（部品や起動の処理が入らない）→ 止めて index.html を名指しする
    const lines = index.split('\n');
    [0.3, 0.5, 0.7, 0.85, 0.9].forEach(r => {
      g.state.htmlOverride = { index: lines.slice(0, Math.floor(lines.length * r)).join('\n') };
      const t = text(open());
      assert(/index\.html … /.test(t) && !/window\.BOOT = /.test(t.replace(/index\.html[\s\S]*/, '')), r + ': ' + t.slice(-500));
    });
    // 最後の </body></html> がないだけなら、そのまま開く
    g.state.htmlOverride = { index: lines.slice(0, lines.length - 3).join('\n') };
    html = open();
    assert(/window\.BOOT = /.test(html) && /hoiku-sprite/.test(html), '最後の </body></html> がないだけで止めた');
    assert.deepStrictEqual(warnOf(html), []);
    // 絵の読み込み（と最後の起動の呼び出し）まで欠けた → 開いて（起動はページを読み終えたときに動く）、絵が出ないことを管理者に知らせる
    g.state.htmlOverride = { index: lines.slice(0, lines.indexOf("<?!= include_('js_admin') ?>") + 1).join('\n') };
    html = open();
    w = warnOf(html);
    assert(/window\.BOOT = /.test(html) && w.length === 1 && w[0].name === 'index' && /絵/.test(w[0].problem), JSON.stringify(w));
    // 前の版の部品（目印なし）は、index.html のせいにしない
    g.state.htmlOverride = { js_consult: consult.replace(/\/\* この行までが js_consult[^\n]*\n[^\n]*push\('js_consult'\);[^\n]*\n/, '') };
    html = open();
    assert(/window\.BOOT = /.test(html) && !/index\.html/.test(text(html).slice(0, 3000)), '目印のない部品を index.html のせいにした');
  } finally { g.state.htmlOverride = {}; console.error = quiet; }
  assert(/window\.BOOT = /.test(open()));
});

test('画面の部品：版がまざったら（前の版・版の目印なし）、止めずに開いて、版をそろえるよう管理者に知らせる', () => {
  const fs = require('fs'), path = require('path');
  const src = n => fs.readFileSync(path.join(__dirname, '..', 'src', n + '.html'), 'utf8');
  const open = (who) => { g.as(who || USERS.admin); return g.call('doGet', { parameter: {} }).getContent(); };
  const warnOf = html => JSON.parse((/window\.HOIKU_WARN = (\[.*?\]);\n/.exec(html) || [])[1] || 'null');
  const v = g.context.APP_VERSION;
  const review = src('js_review'), editor = src('js_editor');
  try {
    // 前の版のファイル（版がちがう）
    g.state.htmlOverride = { js_review: review.replace(".js_review = '" + v + "';", ".js_review = '5.9.0';") };
    let html = open();
    let w = warnOf(html);
    assert(/window\.BOOT = /.test(html), '版がちがうだけで止めた');
    assert(w.length === 1 && w[0].name === 'js_review' && w[0].code === 'ver' && /5\.9\.0/.test(w[0].problem) && /同じ版にそろえて/.test(w[0].problem), JSON.stringify(w));
    // 目印はあるが版がない（v6 より前のファイル）。2つまざっても、それぞれ知らせる
    g.state.htmlOverride = {
      js_review: review.replace(" (window.HOIKU_PV = window.HOIKU_PV || {}).js_review = '" + v + "';", ''),
      js_editor: editor.replace(".js_editor = '" + v + "'", ".js_editor = '6.0.0-old'")
    };
    w = warnOf(open());
    assert.deepStrictEqual(w.map(x => x.name + ':' + x.code), ['js_editor:ver', 'js_review:ver'], JSON.stringify(w));
    assert(/版の目印がありません/.test(w[1].problem), w[1].problem);
    // 版のちがうファイルを知らせても、目印がない（mark）扱いにはしない（ブラウザ側で欠けた部品と数えないように）
    assert(!w.some(x => x.code === 'mark'));
  } finally { g.state.htmlOverride = {}; }
  assert.deepStrictEqual(warnOf(open()), []);
  assert.strictEqual(g.context.Parts.versionOf("(window.HOIKU_PV=window.HOIKU_PV||{}).js_core=\"6.1.0\";", 'js_core'), '6.1.0');
});

test('画面の部品：ファイルの版がまざって「〜 is not defined」になったときは、版をそろえるよう案内する', () => {
  const out = g.context.Page.error(new Error('Parts is not defined')).getContent();
  assert(/前の版のまま/.test(out) && /同じ版にそろえて/.test(out), out.slice(-500));
  const other = g.context.Page.error(new Error('なにかのエラー')).getContent();
  assert(/しばらくしてから開き直してください/.test(other));
});

/* ===== v6 の土台（F0） ===== */

test('指紋・封印の道具：並べかえた JSON・SHA-256・HMAC が既知の値と合う（日本語・絵文字・= も）', () => {
  const U = g.context.U;
  assert.strictEqual(U.canonicalJson({ b: 1, a: { d: [3, { z: 1, y: '2' }], c: null } }), '{"a":{"c":null,"d":[3,{"y":"2","z":1}]},"b":1}');
  assert.strictEqual(U.canonicalJson({ 'が': 'ぱ' }), '{"が":"ぱ"}', 'NFC にそろっていない');
  assert.strictEqual(U.canonicalJson({ a: undefined, b: 'x' }), '{"b":"x"}');
  assert.strictEqual(U.sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.strictEqual(U.sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  const nodeCrypto = require('crypto');
  const text = 'はなちゃん🌸ＡＢＣ１２３=SUM(A1)\'先頭';
  assert.strictEqual(U.sha256Hex(text), nodeCrypto.createHash('sha256').update(text, 'utf8').digest('hex'));
  assert.strictEqual(U.hmacHex('The quick brown fox jumps over the lazy dog', 'key'), 'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8');
  const json = U.canonicalJson({ content: { children: text }, id: 'R-1' });
  assert.strictEqual(U.hmacHex(json, '鍵🔑'), nodeCrypto.createHmac('sha256', '鍵🔑').update(json, 'utf8').digest('hex'));
  // 本物と同じく、Apps Script のバイト列は -128〜127
  const bytes = g.context.Utilities.computeDigest(g.context.Utilities.DigestAlgorithm.SHA_256, 'abc', g.context.Utilities.Charset.UTF_8);
  assert(bytes.length === 32 && bytes.some(b => b < 0) && bytes.every(b => b >= -128 && b <= 127));
  // 日本時間の日付（UTC 15時は日本の翌日0時）
  assert.strictEqual(U.jstToday(Date.UTC(2026, 11, 31, 14, 59, 59)), '2026-12-31');
  assert.strictEqual(U.jstToday(Date.UTC(2026, 11, 31, 15, 0, 0)), '2027-01-01');
  const st = g.context.SelfTest.run();
  assert(st.ok && st.items.some(i => i.key === 'crypto') && st.items.every(i => i.ok), JSON.stringify(st.items));
});

test('画面への返事：いつもサーバーの版（v）を付け、エラーには code と detail を付ける', () => {
  g.as(USERS.staff);
  const ok = JSON.parse(g.context.api('home.counts', {}));
  const V = g.context.APP_VERSION;
  assert(/^6\.\d+\.\d+/.test(V), V);
  assert.strictEqual(ok.v, V);
  assert.strictEqual(g.api('boot', {}).app.version, V);
  assert.strictEqual(typeof g.api('boot', {}).nowMs, 'number');
  const ng = JSON.parse(g.context.api('records.get', { id: 'R-ない' }));
  assert(!ng.ok && ng.code === 'NOT_FOUND' && ng.v === V && 'detail' in ng);
  const R = g.context.Records, orig = R.find;
  R.find = () => { throw new g.context.AppError('テストのエラー', 'TEST', { items: [{ key: 'a' }] }); };
  try {
    let err = null;
    try { g.api('records.find', {}); } catch (e) { err = e; }
    assert(err && err.code === 'TEST' && err.detail.items[0].key === 'a', 'detail が画面に届かない');
  } finally { R.find = orig; }
});

test('確認：管理者は「確認できる園」の指名がなければ確認しない（主任・園長は今までどおり）', () => {
  g.as(USERS.staff);
  const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, submit: true, content: fullDiary({ date: '2026-11-06', children: 'a', activities: 'b' }) });
  g.as(USERS.admin);
  assert.strictEqual(g.api('boot', {}).user.can.approve, false);
  assert.strictEqual(g.api('records.get', { id: r.id }).canApprove, false);
  assert(!g.api('records.review', {}).items.some(x => x.id === r.id));
  throwsCode(() => g.api('records.status', { id: r.id, action: 'approve', version: r.version }), 'FORBIDDEN');
  g.as(USERS.leader);
  assert.strictEqual(g.api('boot', {}).user.can.approve, true);
  // 本部・管理者は approveScope で指名された園だけ代理で確認できる。代理は、その園に確認できる主任・園長がいないときだけ（spec 1.1-2 の 4）
  const r5 = g.context.Db.get('records', S.R.R5);
  g.context.Db.update('users', USERS.admin, { approveScope: f2 });
  try {
    g.as(USERS.admin);
    assert.strictEqual(g.api('boot', {}).user.can.approve, true);
    assert.strictEqual(g.api('records.get', { id: r.id }).canApprove, false, '指名されていない園の書類を確認できる');
    assert(g.api('records.review', {}).items.some(x => x.id === r5.id), 'f2 の日誌（主任・園長のいない園）が確認待ちに出ない');
    assert.strictEqual(g.api('records.status', { id: r5.id, action: 'approve', version: r5.version }).status, 'approved');
    g.context.Db.update('users', USERS.admin, { approveScope: f1 });
    assert.strictEqual(g.api('records.get', { id: r.id }).canApprove, false, '主任・園長のいる園で、代理が確認できる');
  } finally { g.context.Db.update('users', USERS.admin, { approveScope: '' }); }
});

test('提出中・確認済みを直したとき（spec 1.1）：提出中は状態のまま版だけ上がる。確認済みは直せない（REOPEN_REQUIRED・管理者でも）', () => {
  g.as(USERS.staff);
  const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, submit: true, content: fullDiary({ date: '2026-10-05' }) });
  const edit = (who, base, text) => { g.as(who); return g.api('records.save', { id: r.id, docType: 'diary', baseVersion: base.version, content: Object.assign({}, base.content, { children: text }) }); };
  // 管理者・乳児主任が提出中を直す → 提出中のまま、版だけ上がる（前の版への確認は数えなくなる）
  const a = edit(USERS.admin, r, '管理者が直した');
  assert.strictEqual(a.status, 'submitted');
  assert.strictEqual(a.reopened, false);
  assert.strictEqual(a.version, r.version + 1);
  // v6：本部が園の記録を直せるのは設定 hqEdit のときだけ（WS-B）
  throwsCode(() => edit(USERS.hq, a, '本部が直した'), 'FORBIDDEN');
  const l2 = edit(USERS.leader2, a, '乳児主任が直した');
  assert.strictEqual(l2.status, 'submitted');
  assert.strictEqual(l2.version, a.version + 1);
  // 古い版のまま確認しようとすると CHANGED。開いた版なら確認できる
  g.as(USERS.leader);
  throwsCode(() => g.api('records.status', { id: r.id, action: 'approve', version: a.version }), 'CHANGED');
  const ok = g.api('records.status', { id: r.id, action: 'approve', version: l2.version });
  assert.strictEqual(ok.status, 'approved');
  // 確認済みは、管理者でも保育者でも、そのままでは直せない
  throwsCode(() => edit(USERS.admin, ok, '確認のあとに管理者が直した'), 'REOPEN_REQUIRED');
  const e = throwsCode(() => edit(USERS.staff, ok, '確認のあとに保育者が直した'), 'REOPEN_REQUIRED');
  assert.strictEqual(e.detail.reopenBy, 'creator');
  assert(/主任/.test(e.detail.approvedByName), JSON.stringify(e.detail));
  g.as(USERS.staff);
  assert.strictEqual(g.api('records.get', { id: r.id }).content.children, '乳児主任が直した');
});

test('再確認待ち：確認待ちと同じに、確認の一覧・件数・園の状況に入る', () => {
  g.as(USERS.staff);
  const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, submit: true, content: fullDiary({ date: '2026-11-07', children: 'a', activities: 'b' }) });
  g.as(USERS.director);
  const waitBefore = g.api('dash.overview', {}).facilities.find(f => f.id === f1).waiting;
  g.as(USERS.leader);
  const countBefore = g.api('home.counts', {}).review;
  g.context.Db.update('records', r.id, { status: 'recheck' });
  assert.strictEqual(g.api('records.get', { id: r.id }).canApprove, true);
  assert(g.api('records.review', {}).items.some(x => x.id === r.id && x.status === 'recheck'), '確認の一覧に出ない');
  assert.strictEqual(g.api('home.counts', {}).review, countBefore, '件数が変わった');
  assert(g.api('records.list', { status: 'recheck' }).items.some(x => x.id === r.id));
  assert.strictEqual(g.api('boot', {}).statuses.recheck.label, '再確認待ち');
  g.as(USERS.director);
  assert.strictEqual(g.api('dash.overview', {}).facilities.find(f => f.id === f1).waiting, waitBefore, '園の状況の確認待ちに入らない');
  g.as(USERS.leader);
  assert.strictEqual(g.api('records.status', { id: r.id, action: 'approve', version: r.version }).status, 'approved');
});

test('操作の一覧：v6 の P0 の操作はすべて登録され、まだ中身のないものは「まだ使えません」', () => {
  const names = Object.keys(g.context.Handlers_());
  const p0 = ['records.save', 'records.status', 'records.get', 'records.list', 'records.review', 'records.delete', 'records.applyCopy', 'history.restore',
    'home.counts', 'materials.save', 'ai.extract', 'ai.transcribe', 'master.ai', 'ai.draft', 'master.user', 'master.class', 'export.record', 'export.open',
    'settings.get', 'settings.save', 'records.reopen', 'records.check', 'records.alert', 'records.version', 'records.find', 'handover.list', 'handover.add',
    'handover.delete', 'master.transition', 'access.preview', 'shares.list', 'shares.revoke', 'shares.step', 'shares.scan', 'jobs.install', 'jobs.uninstall',
    'jobs.status', 'feedback.add', 'feedback.list', 'dash.trial'];
  p0.forEach(a => assert(names.includes(a), a + ' が登録されていない'));
  g.as(USERS.admin);
  // 確認のしくみ（records.reopen・check・alert・version）は WS-A、引き継ぎ（handover.*）・見える範囲（access.preview）・職員の手続き・
  // ドライブの共有・毎晩の自動処理・試行のようす・職員からの声は WS-B が作った（まだ中身のない操作は残っていない）
  // records.find は WS-D が入れた（中身は dev/tests/nav.test.js）。上のテストで作った 11/7 のうさぎ組の日誌が見つかる
  const found = g.api('records.find', { docType: 'diary', classId: usagi, date: '2026-11-07' });
  assert(found.match && found.match.classId === usagi && found.match.date === '2026-11-07', JSON.stringify(found));
});

test('サーバーのファイルが欠けたら、開く前にファイルの名前と、版をそろえる直し方を出す', () => {
  g.as(USERS.staff);
  assert(/window\.BOOT = /.test(g.call('doGet', { parameter: {} }).getContent()), 'そろっているのに開けない');
  const keep = g.context.Access;
  const quiet = console.error;
  console.error = () => {};
  try {
    g.context.Access = undefined;
    const html = g.call('doGet', { parameter: {} }).getContent();
    assert(/Access\.gs/.test(html) && /同じ版にそろえて/.test(html) && !/window\.BOOT = /.test(html), html.slice(-800));
    const st = g.context.SelfTest.run();
    assert.strictEqual(st.ok, true, 'Access は点検の対象ではない');
    const keepA = g.context.Approval;
    g.context.Approval = undefined;
    try {
      const st2 = g.context.SelfTest.run();
      assert(!st2.ok && st2.items.some(i => i.key === 'Approval' && !i.ok), '欠けたファイルを点検で見つけない');
    } finally { g.context.Approval = keepA; }
  } finally { g.context.Access = keep; console.error = quiet; }
});

test('サーバーのファイル：前の版の .gs がまざったら、開く前にそのファイルを名指しする（Config.gs だけが古いときは Config だけ）', () => {
  const C = g.context;
  const keep = { APP_VERSION: C.APP_VERSION, GS_V_Records: C.GS_V_Records, GS_V_Generate: C.GS_V_Generate, GS_V_Config: C.GS_V_Config, GS_V_Auth: C.GS_V_Auth };
  const open = () => { g.as(USERS.staff); return g.call('doGet', { parameter: {} }).getContent(); };
  const missing = () => Array.from(C.missingGsFiles_());
  try {
    assert.deepStrictEqual(missing(), []);
    // 前の版の Records.gs（版の行なし）と Generate.gs（版がちがう）
    C.GS_V_Records = undefined;
    C.GS_V_Generate = '5.9.0';
    assert.deepStrictEqual(missing(), ['Records', 'Generate']);
    const html = open();
    assert(/Records\.gs/.test(html) && /Generate\.gs/.test(html) && /前の版のまま/.test(html) && !/window\.BOOT = /.test(html), html.slice(-800));
    assert(!/Auth\.gs/.test(html), 'そろっているファイルまで名指しした');
    Object.assign(C, keep);
    // 前の版の Config.gs（APP_VERSION が古く、版の行もない）：ほかのファイルを「古い」と言わずに Config だけ
    C.APP_VERSION = '1.0.0';
    C.GS_V_Config = undefined;
    assert.deepStrictEqual(missing(), ['Config']);
    Object.assign(C, keep);
    // 前の版の Auth.gs（中身の名前はあるが、版の行がない）
    C.GS_V_Auth = undefined;
    assert.deepStrictEqual(missing(), ['Auth']);
  } finally { Object.assign(C, keep); }
  assert.deepStrictEqual(missing(), []);
  assert(/window\.BOOT = /.test(open()));
});

test('モジュールの約束（spec 3.5）：F0 で作る関数がそろう。Ai.chat は送ったもの（sent）を返す（くわしくは ai-send.test.js）', () => {
  const C = g.context;
  const want = {
    RecordLife: 'mutate save writeContent setStatus reopen remove undelete restoreFields applyCopy review decorate countsApproval check alert version',
    RecordRead: 'list get suggestRefs asText countsBase handover',
    RecordSave: 'prepare cleanContent autoTitle insertNew sizeCheck sameSaver slotKey labelOf selfCheck',
    RecordFind: 'find mineCounts',
    Approval: 'route steps candidates canApprove eligible readiness scanMarkers normalizeMarkers seal verify stamps coverage snapshot migrate unmigrate selfCheck',
    Access: 'canView assertView filter canEdit canCreate typeView readFacilities migrate preview',
    Shares: 'grant revoke revalidate revokeForRecord step sweep scan selfCheck',
    Notify: 'submitted returned edited stepDone firstReport send selfCheck',
    Jobs: 'install uninstall status nightly_ selfCheck',
    Ai: 'chat transcribe trusted',
    Mask: 'build stoplist apply restore',
    Materials: 'save list get remove',
    SelfTest: 'run'
  };
  Object.keys(want).forEach(m => want[m].split(' ').forEach(f => assert.strictEqual(typeof C[m][f], 'function', m + '.' + f + ' がない')));
  // Ai.chat(messages, { feature, send }) → { text, sent }（送った文と、ファイルは種類・名前・大きさ・指紋だけ）
  const mask = C.Mask.build([f1], {});
  const res = C.Ai.chat([{ role: 'system', content: C.Ai.trusted('決まった文') }, { role: 'user', content: C.Ai.contentWithFiles('写真の説明', [{ dataUrl: 'data:image/png;base64,iVBORw0KGgo=', name: 'a.png' }]) }],
    { feature: 'refine', send: { mask, facilityIds: [f1], files: 'consented' } });
  assert(res.text && res.sent, JSON.stringify(Object.keys(res)));
  assert.strictEqual(res.sent.text, '決まった文\n\n写真の説明');
  const files = JSON.parse(JSON.stringify(res.sent.files));
  assert.deepStrictEqual(files.map(f => [f.kind, f.mime, f.name, f.bytes]), [['image', 'image/png', 'a.png', 8]]);
  assert(/^[0-9a-f]{64}$/.test(files[0].sha256), '写真の指紋がない');
  assert.strictEqual(res.sent.maskOn, true);
  assert.strictEqual(res.sent.consent, 'ai-file');
  assert.deepStrictEqual(Array.from(res.sent.facilityIds), [f1]);
  throwsCode(() => C.Ai.chat([{ role: 'user', content: 'こんにちは' }], { feature: 'refine' }), 'AI_SEND_UNDECLARED');
  assert(C.Mask.stoplist([f1]).indexOf('さくら保育園') >= 0, '園の名前を守っていない');
});

test('記録の書きかえの入口（mutate）：ロックの中で読み直し、中にいるあいだだけ印が立つ。新しい記録もロックの中で作る', () => {
  const C = g.context;
  g.as(USERS.staff);
  const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: { date: '2026-11-08', children: 'a' } });
  const LS = C.LockService, origLock = LS.getScriptLock, origInsert = C.Db.insert;
  let held = false, locks = 0;
  const insertsWithoutLock = [];
  LS.getScriptLock = () => ({ tryLock: () => { held = true; locks++; return true; }, waitLock: () => {}, releaseLock: () => { held = false; } });
  C.Db.insert = function (table) { if ((table === 'records' || table === 'bodies') && !held) insertsWithoutLock.push(table); return origInsert.apply(this, arguments); };
  try {
    const ctx = C.Auth.build(C.Db.get('users', USERS.staff));
    // 外で読んだあとに、ほかの人が書いた → mutate の中では新しい内容が見える
    C.Db.update('records', r.id, { title: 'ほかの人が直したタイトル' });
    let sawTitle = '', inside = false, during = 0;
    const out = C.Records.mutate(r.id, ctx, (rec, tx) => {
      inside = C.RecordLife.inMutate();
      during = held;
      sawTitle = rec.title;
      assert.strictEqual(tx.content().children, 'a');
      tx.saveRecord({ summary: 'mutate で書いた' });
      return rec.summary;
    });
    assert(inside && during && !held, 'ロックの中で呼ばれていない');
    assert.strictEqual(C.RecordLife.inMutate(), false);
    assert.strictEqual(sawTitle, 'ほかの人が直したタイトル', 'ロックの中で読み直していない');
    assert.strictEqual(out, 'mutate で書いた');
    assert.strictEqual(C.Db.get('records', r.id).summary, 'mutate で書いた');
    let missing = null;
    try { C.Records.mutate('R-ない', ctx, () => 1); } catch (e) { missing = e.code; }
    assert.strictEqual(missing, 'NOT_FOUND');
    // 新しい記録（作成・別保存）は、記録と記録の内容をロックの中で書く
    locks = 0;
    g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: { date: '2026-11-09', children: 'b' } });
    assert.deepStrictEqual(insertsWithoutLock, [], 'ロックの外で記録を作った');
    assert(locks >= 1);
  } finally { LS.getScriptLock = origLock; C.Db.insert = origInsert; }
});

test('書式：振り返りで書く項目・引き継ぎの印・見られる範囲が、保存済みの書式にも付く（v6 の書類の種類）', () => {
  g.as(USERS.leader);
  const t = g.api('templates.save', { template: { docType: 'weekly', facilityId: f1, name: '園の週案（v5）', fields: [
    { key: 'weekStart', label: '週', type: 'date' },
    { key: 'days', label: '日ごと', type: 'table', rows: ['月', '火'], columns: [{ key: 'activity', label: '活動' }] },
    { key: 'reflection', label: '反省', type: 'textarea' }
  ] } });
  const days = t.fields.find(f => f.key === 'days');
  assert.deepStrictEqual(days.columns.map(c => c.key), ['activity', 'actual'], '振り返りの列が足されていない');
  assert.strictEqual(days.columns.find(c => c.key === 'actual').stage, 'review');
  assert.strictEqual(t.fields.find(f => f.key === 'reflection').stage, 'review');
  assert.strictEqual(t.view, 'class');
  const boot = g.api('boot', {});
  assert.deepStrictEqual(boot.docTypes.weekly.stages, ['plan', 'review']);
  assert.strictEqual(boot.docTypes.notice.audience, 'parents');
  assert.strictEqual(boot.docTypes.incident.view, 'facility');
  assert(boot.docTypes.diary.fields.find(f => f.key === 'contact').handover);
  assert(boot.docTypes.incident.fields.some(f => f.key === 'reporter'));
  assert(boot.docTypes.custom.fields.find(f => f.key === 'subject').required);
});

test('書式の印刷の倍率（print.scale）：0.95〜1.05 におさめて保存し、ないときは 1。エラーの文（spec 3.1）がそろう', () => {
  g.as(USERS.leader);
  const save = (scale) => g.api('templates.save', { template: { docType: 'diary', facilityId: f1, name: '倍率 ' + scale, fields: [{ key: 'date', label: '日付', type: 'date' }],
    print: { paper: 'A4', offsetX: 1.5, scale } } }).print;
  assert.strictEqual(save(0.98).scale, 0.98);
  assert.strictEqual(save(1.2).scale, 1.05);
  assert.strictEqual(save('0.9').scale, 0.95);
  assert.strictEqual(save('あ').scale, 1);
  const p = save(undefined);
  assert.strictEqual(p.scale, 1);
  assert.strictEqual(p.offsetX, 1.5, 'ほかの調整が消えた');
  assert.strictEqual(g.api('templates.get', { id: 'builtin-weekly' }).print.scale, 1);
  const E = g.context.ERROR_TEXT;
  ['NEEDS_CHECK', 'SELF_APPROVE', 'INVALID_STATE', 'STALE_CLIENT', 'CHANGED', 'REOPEN_REQUIRED', 'REASON_REQUIRED', 'EDITED_BY_APPROVER', 'COPY',
    'CLASS_NOT_MINE', 'NEEDS_CONSENT', 'FILE_AI_OFF', 'ROSTER_AI_OFF', 'AUDIO_OFF', 'AI_SEND_UNDECLARED', 'TOO_LONG', 'NOT_FOUND', 'MAINTENANCE', 'OLD_CLIENT']
    .forEach(k => assert(typeof E[k] === 'string' && E[k].length > 5, k + ' の文がない'));
  assert(/法人の設定で止められています/.test(E.FILE_AI_OFF + E.ROSTER_AI_OFF + E.AUDIO_OFF));
  assert(/書類全体で約4万5千字まで/.test(E.TOO_LONG) && /\{field\}/.test(E.TOO_LONG) && /\{chars\}/.test(E.TOO_LONG));
  // 録音をAIで文字にしない設定のときは、AUDIO_OFF の文
  g.as(USERS.admin);
  g.api('settings.save', { values: { useAudioAI: 'FALSE' } });
  try {
    g.as(USERS.staff);
    const e = throwsCode(() => g.api('ai.transcribe', { dataUrl: 'data:audio/webm;base64,AAAA', facilityId: f1 }), 'AUDIO_OFF');
    assert.strictEqual(e.message, E.AUDIO_OFF);
  } finally { g.as(USERS.admin); g.api('settings.save', { values: { useAudioAI: 'TRUE' } }); }
});

test('職員の新しい項目：役職の呼び名・共有アカウント・退職する日を保存でき、代理で確認できる園は管理者だけが決める', () => {
  const read = email => g.api('master.load', {}).users.find(u => u.email === email);
  g.as(USERS.admin);
  g.api('master.user', { item: { email: 'v6user@example-hoiku.jp', name: '新項目 はな', role: 'hq', facilityId: '', scope: '*',
    title: ' 副本部長 ', shared: false, leftAt: '2027-03-31', approveScope: 'すべて, ALL' } });
  let u = read('v6user@example-hoiku.jp');
  assert.strictEqual(u.title, '副本部長');
  assert.strictEqual(u.shared, false);
  assert.strictEqual(String(u.leftAt).slice(0, 10), '2027-03-31');
  assert.strictEqual(u.approveScope, '*', '確認できる園がそろっていない');
  g.as('v6user@example-hoiku.jp');
  assert(g.api('boot', {}).user.can.approve, '確認できる園を指名したのに確認できない');
  // 送られていない項目は今の値のまま。日付でない退職日は空にする
  g.as(USERS.admin);
  g.api('master.user', { item: { email: 'v6user@example-hoiku.jp', name: '新項目 はな', role: 'hq', facilityId: '', leftAt: 'あした' } });
  u = read('v6user@example-hoiku.jp');
  assert.strictEqual(u.title, '副本部長');
  assert.strictEqual(u.approveScope, '*');
  assert.strictEqual(u.leftAt, '');
  // 園長は役職の呼び名・共有アカウントを決められるが、代理で確認できる園は変えられない
  g.as(USERS.director);
  g.api('master.user', { item: { email: 'ipad@example-hoiku.jp', name: 'うさぎ組のiPad', role: 'staff', facilityId: f1, shared: true, title: '', approveScope: '*' } });
  g.as(USERS.admin);
  u = read('ipad@example-hoiku.jp');
  assert.strictEqual(u.shared, true);
  assert(!u.approveScope, '管理者でない人が、代理で確認できる園を決められた');
});

/* ===== 流れごとのテスト（dev/tests/*.test.js） ===== */
skipMain = false;
const dir = path.join(__dirname, 'tests');
const testFiles = fs.readdirSync(dir).filter(f => /\.test\.js$/.test(f)).sort()
  .filter(f => !only || only.indexOf(f.replace(/\.test\.js$/, '')) >= 0);
testFiles.forEach(f => {
  const name = f.replace(/\.test\.js$/, '');
  console.log('\n— ' + f);
  g.restore(SEEDED);
  g.as(USERS.admin);
  const t = Object.assign({}, S, H, {
    file: name, assert, USERS,
    test: (title, fn) => test('[' + name + '] ' + title, fn),
    /** お試しデータを入れた直後の状態に戻す */
    fresh: () => { g.restore(SEEDED); g.as(USERS.admin); }
  });
  try { require(path.join(dir, f))(t); }
  catch (e) { failed++; console.log('✗', f + ' を読み込めませんでした', '\n   ', e.stack || e.message); process.exitCode = 1; }
});
if (only) only.filter(n => n !== 'main' && testFiles.indexOf(n + '.test.js') < 0).forEach(n => { failed++; console.log('✗ --only ' + n + '：dev/tests/' + n + '.test.js がありません'); process.exitCode = 1; });

console.log(`\n${passed} passed, ${failed} failed`);
void log;
