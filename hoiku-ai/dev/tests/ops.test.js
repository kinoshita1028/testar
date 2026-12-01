/**
 * 運用のテスト — 担当：F0（spec 6.4.11：更新中の関門・移行・元に戻す・動作の点検・速さ・静的な確かめ）
 *
 * いまは土台の確かめです：静的な確かめ（dev/tools/static-checks.js）・版を上げる道具（dev/tools/bump-version.js）と、
 * テストの道具（時計・ロック・読み書きの数・途中で止まる保存・メール・トリガー・キャッシュ・どこから動かしたか・写して戻す・たくさんの記録）。
 * 更新中の関門（MAINTENANCE）・移行（migrateV6 / unmigrateV6）・selfTest_ のテストは、運用の手順を入れるときにここへ足します。
 *
 * このファイルは、お試しデータを入れた直後の状態から始まります。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const checks = require('../tools/static-checks');
const { bump } = require('../tools/bump-version');
const { createGas } = require('../gas-mock');

const SRC = path.join(__dirname, '..', '..', 'src');
const README = path.join(__dirname, '..', '..', 'README.md');

/** src をまるごと作業用のフォルダに写す */
function copySrc() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoiku-src-'));
  fs.readdirSync(SRC).forEach(f => fs.copyFileSync(path.join(SRC, f), path.join(dir, f)));
  return dir;
}

module.exports = function (t) {
  const { test, assert, g, USERS, f1, usagi, R, throwsCode, fullDiary, seedBulk } = t;

  test('静的な確かめ：いまのファイルは問題なし。わざと入れたまちがいは、ファイルと行・場所つきで見つかる', () => {
    const now = checks.run();
    assert(now.ok, now.problems.join('\n'));
    const dir = copySrc();
    try {
      const add = (f, find, put) => {
        const p = path.join(dir, f);
        const s = fs.readFileSync(p, 'utf8');
        assert(s.indexOf(find) >= 0, f + ' に ' + find + ' がない（テストの前提）');
        fs.writeFileSync(p, s.replace(find, put));
      };
      add('RecordFind.gs', 'var RecordFind', "function peek_(id) { var a = x?.y; var b = a ?? 1; return Db.get('records', id); }\nvar RecordFind");
      add('js_savepath.html', '<script>\n', "<script>\nconst q1 = /(?<=a)b/; try { q1.test('x'); } catch { }\nclass Box { size = 1; }\nconst tag = '<?';\n");
      add('Export.gs', 'var Exporter', "function share_(f, e) { return Exporter.share(f, e); }\nvar Exporter");
      const r = checks.run({ src: dir, readme: README });
      const has = (re) => assert(r.problems.some(p => re.test(p)), re + ' が見つからない:\n' + r.problems.join('\n'));
      has(/^RecordFind\.gs:\d+ 「\?\.」/);
      has(/^RecordFind\.gs:\d+ 「\?\?」/);
      has(/^js_savepath\.html:\d+ 正規表現の後読み/);
      has(/^js_savepath\.html:\d+ 「catch \{」/);
      has(/^js_savepath\.html:\d+ クラスのフィールド/);
      has(/^js_savepath\.html:\d+ 「<」のすぐあとに「\?」/);
      has(/記録（records・bodies）の行を読む場所：決まった場所の外です → RecordFind\.gs:peek_/);
      has(/Exporter\.share.*決まった場所の外です → Export\.gs:share_/);
      // コメント・文字列の中は数えない
      assert(!r.problems.some(p => /^(Code|Ai)\.gs/.test(p)), r.problems.join('\n'));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('版を上げる道具：APP_VERSION と、すべての部品の最後の行の版がそろう。1つだけちがうと見つかる', () => {
    const dir = copySrc();
    try {
      const r = bump('6.0.1', { src: dir });
      assert.strictEqual(r.from, g.context.APP_VERSION);
      const parts = g.context.APP_PARTS.filter(p => p.mark).map(p => p.name + '.html');
      assert.deepStrictEqual(r.files.slice().sort(), ['Config.gs'].concat(parts).sort());
      assert(/var APP_VERSION = '6\.0\.1';/.test(fs.readFileSync(path.join(dir, 'Config.gs'), 'utf8')));
      const ok = checks.run({ src: dir, readme: README });
      assert(ok.ok, ok.problems.join('\n'));
      // 1つの部品だけ前の版のまま
      const p = path.join(dir, 'js_review.html');
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(".js_review = '6.0.1';", ".js_review = '6.0.0';"));
      const ng = checks.run({ src: dir, readme: README });
      assert(ng.problems.length === 1 && /^js_review\.html: 最後の <\/script> の前の行が、目印と版（6\.0\.1）/.test(ng.problems[0]), ng.problems.join('\n'));
      assert.throws(() => bump('v7', { src: dir }), /6\.0\.1 のように/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('道具：時計（g.state.now）・ロックが取れない（lockBusy）・ロックの記録（lockLog）', () => {
    g.state.now = '2026-12-07T08:00:00+09:00';
    try {
      assert.strictEqual(g.context.U.today(), '2026-12-07');
      g.context.Utilities.sleep(60000);
      assert.strictEqual(g.context.U.now(), '2026-12-07T08:01:00');
      g.as(USERS.staff);
      const before = g.api('records.get', { id: R.R6 });
      g.state.lockBusy = 1;
      throwsCode(() => g.api('records.save', { id: R.R6, docType: 'weekly', baseVersion: before.version, content: Object.assign({}, before.content, { aim: 'ロックが取れない' }) }), 'BUSY');
      assert.strictEqual(g.api('records.get', { id: R.R6 }).content.aim, before.content.aim, 'ロックが取れないのに書いた');
      assert(g.state.lockLog.some(l => l.busy && l.waitedMs === 30000), 'ロックを待った記録がない');
      // ロックを取る直前に、ほかの人が保存した（onLock）→ 後から保存した人は別保存
      g.resetIo();
      g.state.onLock = [() => { g.as(USERS.leader); g.api('records.save', { id: R.R6, docType: 'weekly', baseVersion: before.version, content: Object.assign({}, before.content, { aim: '主任が先に' }) }); }];
      const mine = g.api('records.save', { id: R.R6, docType: 'weekly', baseVersion: before.version, content: Object.assign({}, before.content, { aim: '先生があとから' }) });
      assert(mine.conflict && mine.id !== R.R6, '別保存にならない');
      assert.strictEqual(g.state.user, USERS.staff, 'onLock のあと、人が元に戻っていない');
      const held = g.state.lockLog.filter(l => !l.busy);
      assert(held.length >= 2 && held.every(l => typeof l.heldMs === 'number' && l.io && Array.isArray(l.reads)), JSON.stringify(held.map(l => l.kind)));
    } finally { g.state.now = null; g.state.onLock = []; g.state.lockBusy = 0; }
  });

  test('道具：読み書きの数（g.state.io）と、保存の途中で止まる（failAfter）', () => {
    g.as(USERS.staff);
    g.resetIo();
    g.api('records.get', { id: R.R1 });
    const io = g.io('記録');
    assert(io.reads >= 1 && io.writes === 0, JSON.stringify(io));
    assert.strictEqual(g.io('記録の内容').fullReads, 0, '1件を開くのに記録の内容をすべて読んだ');
    const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary({ date: '2026-11-10' }) });
    g.state.failAfter = { table: 'bodies', op: 'update' };
    let err = null;
    try { g.api('records.save', { id: r.id, docType: 'diary', baseVersion: r.version, content: fullDiary({ date: '2026-11-10', children: '途中で止まる' }) }); } catch (e) { err = e; }
    assert(err && err.code === 'ERROR' && /Exceeded maximum execution time/.test(err.message), err && err.message);
    assert.strictEqual(g.state.failAfter, null, '1回で消えない');
    g.context.Db.reset();
    assert.strictEqual(g.context.Db.get('bodies', r.id).content.children, '途中で止まる', '記録の内容は書かれている');
    assert.strictEqual(g.context.Db.get('records', r.id).version, r.version, '記録の行は書かれていない（途中で止まった）');
  });

  test('道具：メールの残り回数・送れないとき・トリガー・キャッシュ・どこから動かしたか', () => {
    const C = g.context;
    // メール：残りが0でも、提出は止まらない（送れなかっただけ）
    g.state.mailQuota = 0;
    const quiet = console.error; console.error = () => {};
    try {
      g.as(USERS.staff);
      const n = g.state.mails.length;
      const r = g.api('records.save', { docType: 'incident', facilityId: f1, submit: true, content: t.fullContent('incident') });
      assert.strictEqual(r.status, 'submitted');
      assert.strictEqual(g.state.mails.length, n, '残りが0なのに送れた');
      assert.throws(() => C.MailApp.sendEmail('a@example-hoiku.jp', '件名', '本文'), /too many times/);
      g.state.mailQuota = 10;
      g.state.mailFail = '送れません（テスト）';
      assert.throws(() => C.MailApp.sendEmail({ to: 'a@example-hoiku.jp', subject: 's', body: 'b' }), /送れません/);
      g.state.mailFail = null;
      C.MailApp.sendEmail({ to: 'a@example-hoiku.jp,b@example-hoiku.jp', subject: 's', body: 'b', noReply: true });
      assert.strictEqual(C.MailApp.getRemainingDailyQuota(), 8);
      assert.strictEqual(g.state.mails[g.state.mails.length - 1].noReply, true);
    } finally { console.error = quiet; g.state.mailQuota = 100; g.state.mailFail = null; }
    // トリガー：Webアプリでは持ち主のもの。1回だけのものは時間が来たら動く
    C.__ranTrigger = 0;
    C.testTrigger_ = function () { C.__ranTrigger++; };
    const tr = C.ScriptApp.newTrigger('testTrigger_').timeBased().after(60 * 1000).create();
    assert.strictEqual(g.state.triggers[0].owner, USERS.admin);
    assert.deepStrictEqual(g.runTriggers(), [], 'まだ時間が来ていないのに動いた');
    g.state.now = g.now() + 61 * 1000;
    try { assert.deepStrictEqual(g.runTriggers().map(x => x.ok), [true]); } finally { g.state.now = null; }
    assert.strictEqual(C.__ranTrigger, 1);
    assert.throws(() => C.ScriptApp.newTrigger('testTrigger_').timeBased().everyHours(3).create(), /hours/);
    // メニューから動かすと、押した人として動く（その人のトリガーだけが見える）
    g.withContext({ call: 'menu', user: USERS.director }, () => {
      assert.strictEqual(C.Session.getEffectiveUser().getEmail(), USERS.director);
      assert.strictEqual(C.ScriptApp.getProjectTriggers().length, 0);
      assert.doesNotThrow(() => C.SpreadsheetApp.getUi().alert('テスト'));
    });
    assert.strictEqual(C.Session.getEffectiveUser().getEmail(), USERS.admin);
    assert.throws(() => C.SpreadsheetApp.getUi(), /Cannot call SpreadsheetApp\.getUi/);
    C.ScriptApp.deleteTrigger(tr);
    assert.strictEqual(g.state.triggers.length, 0);
    // キャッシュ：時間が来たら消える
    const cache = C.CacheService.getScriptCache();
    cache.put('k', 'v', 60);
    assert.strictEqual(cache.get('k'), 'v');
    g.state.now = g.now() + 61 * 1000;
    try { assert.strictEqual(cache.get('k'), null); } finally { g.state.now = null; }
    // 本物にないメソッドはエラー
    assert.throws(() => C.LockService.getScriptLock().forceUnlock(), /本物の Apps Script にありません/);
  });

  test('前の版（v5）のデータ（dev/fixtures/v5-snapshot.json）：入れても今の版で読め、v6 の列は見出しに足される', () => {
    const V5 = require('../fixtures/v5-snapshot.json');
    const h = createGas({ owner: USERS.admin });
    h.as(USERS.admin);
    h.call('setup');
    t.loadSheets(h, V5.sheets);
    const list = h.api('records.list', { limit: 999, from: '2020-01-01' });
    assert.strictEqual(list.total, 10, JSON.stringify(list.items.map(x => x.id)));
    const self = h.api('records.get', { id: 'R-v5-admin-self' });
    assert.strictEqual(self.status, 'approved');
    assert.strictEqual(self.approvals[0].email, self.createdBy, '管理者が自分で確認した日誌（移行で再確認待ちにするもの）');
    const sh = h.db().getSheetByName('記録');
    const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    assert(head.indexOf('確認した版') >= 0 && head.indexOf('書類の枠') >= 0, 'v6 の列が足されていない');
    h.as(USERS.staff);
    t.throwsCode(() => h.api('records.get', { id: 'R-v5-f2' }), 'NOT_FOUND');
  });

  test('道具：写して戻す（snapshot / restore）と、たくさんの記録（seedBulk）', () => {
    const snap = t.snapshotState();
    g.as(USERS.staff);
    const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary({ date: '2026-11-12' }) });
    t.restoreState(snap);
    t.throwsCode(() => g.api('records.get', { id: r.id }), 'NOT_FOUND');
    const bulk = seedBulk(3000, 5000);
    assert.strictEqual(bulk.ids.length, 3000);
    g.as(USERS.leader);
    g.resetIo();
    const list = g.api('records.list', { limit: 50 });
    assert(list.total > 2000, '一覧にたくさんの記録が入っていない: ' + list.total);
    assert(g.io('記録').fullReads >= 1);
    t.fresh();
  });
};
