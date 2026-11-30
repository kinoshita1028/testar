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
  g.api('templates.ai', { docType: 'weekly', facilityId: f1, files: [{ dataUrl: png, name: 'a.png' }, { dataUrl: pdf, name: 'b.pdf' }] });
  const o = calls(n)[0];
  assert.strictEqual(o.model, 'gpt-6.2-sol');
  const parts = o.messages[0].content;
  assert(parts.some(p => p.type === 'image_url' && /^data:image\/png;base64,/.test(p.image_url.url)));
  assert(parts.some(p => p.type === 'file' && /^data:application\/pdf;base64,/.test(p.file.file_data)));
  setModels({ 'model.template': 'gemini:gemini-3.8-flash' });
  g.as(USERS.leader);
  n = g.state.aiCalls.length;
  g.api('templates.ai', { docType: 'weekly', facilityId: f1, files: [{ dataUrl: png, name: 'a.png' }, { dataUrl: pdf, name: 'b.pdf' }] });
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
  F.push({ provider: 'openai', throw: 'Timeout: https://api.openai.com/v1/chat/completions', times: 2 });
  expect('AI_NETWORK', /つながりませんでした/);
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

test('録音の文字起こし：ブラウザの webm;codecs=opus も読め、各社の形で送る', () => {
  const audio = Buffer.alloc(4000, 7).toString('base64');
  g.as(USERS.staff);
  let n = g.state.aiCalls.length;
  const r = g.api('ai.transcribe', { dataUrl: 'data:audio/webm;codecs=opus;base64,' + audio, seconds: 5, facilityId: f1 });
  assert(/砂遊び/.test(r.text));
  const c = calls(n)[0];
  assert(c._transcribe && c.model === 'gpt-transcribe' && c.fields.includes('languages[]') && !c.fields.includes('language'));
  assert(/audio\/webm/.test(lastRow('AI利用記録')['入力・相談の内容']));
  // Safari（audio/mp4）・録音ファイル（x-m4a）
  g.api('ai.transcribe', { dataUrl: 'data:audio/mp4;base64,' + audio, facilityId: f1 });
  g.api('ai.transcribe', { dataUrl: 'data:audio/x-m4a;base64,' + audio, name: 'rec.m4a', facilityId: f1 });
  // 前の版のモデル（language は1つ）
  setModels({ 'model.transcribe': 'openai:whisper-1' });
  g.as(USERS.staff);
  n = g.state.aiCalls.length;
  g.api('ai.transcribe', { dataUrl: 'data:audio/webm;codecs=opus;base64,' + audio, facilityId: f1 });
  assert(calls(n)[0].fields.includes('language') && !calls(n)[0].fields.includes('languages[]'));
  // Gemini：音声は inlineData（文章より前）
  setModels({ 'model.transcribe': 'gemini:gemini-3.8-flash' });
  g.as(USERS.staff);
  n = g.state.aiCalls.length;
  assert(/砂遊び/.test(g.api('ai.transcribe', { dataUrl: 'data:audio/webm;codecs=opus;base64,' + audio, facilityId: f1 }).text));
  const gp = calls(n)[0].contents[0].parts;
  assert.strictEqual(gp[0].inlineData.mimeType, 'audio/webm');
  assert(!/^data:/.test(gp[0].inlineData.data));
  // 大きい録音は Files API で送り、使い終わったら消す
  const big = Buffer.alloc(16 * 1024 * 1024, 3).toString('base64');
  n = g.state.aiCalls.length;
  assert(g.api('ai.transcribe', { dataUrl: 'data:audio/mp4;base64,' + big, facilityId: f1 }).text);
  assert(calls(n)[0].contents[0].parts[0].fileData, '大きい録音が inlineData で送られている');
  assert.strictEqual(g.state.fake.deletedFiles, 1);
  throwsCode(() => g.api('ai.transcribe', { dataUrl: 'data:audio/webm;base64', facilityId: f1 }), 'ERROR');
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

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
void log;
