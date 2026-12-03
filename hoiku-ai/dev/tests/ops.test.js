/**
 * 運用のテスト — 担当：F0（spec 6.4.11：更新中の関門・移行・元に戻す・動作の点検・速さ・静的な確かめ）
 *
 * 静的な確かめ（dev/tools/static-checks.js）・版を上げる道具（dev/tools/bump-version.js）、
 * テストの道具（時計・ロック・読み書きの数・途中で止まる保存・メール・トリガー・キャッシュ・どこから動かしたか・写して戻す・たくさんの記録）と、
 * 運用（spec 1.6・2.7）：更新中の関門（MAINTENANCE）・v6への更新（migrateV6 → もう一度 → unmigrateV6 → もう一度）・
 * 区切り（ロック3秒まで・区切りのあいだの保存・途中の確認済み）・動作の点検（selfTest_・authorize_）。
 * 速さの決まり（seedBulk(20000, 60000) で読み書きの数を数える）。各流れは、一覧・件数・保存を直したら、このテストが通ることを確かめます。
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
      // 読みこむ順番：関数の外でほかのファイルの名前を使う・同じ名前を2つのファイルで作る・版の行がない
      add('Jobs.gs', 'var Jobs = {', "var JOBS_ROUTE = Approval.route('diary');\nvar Jobs = {");
      add('Shares.gs', 'var Shares = {', "function guardOwner_() {}\nvar Shares = {");
      add('Notify.gs', "var GS_V_Notify = '" + g.context.APP_VERSION + "';", '');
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
      has(/^Jobs\.gs:\d+ 関数の外で、ほかのファイルの名前「Approval」を使っています/);
      has(/^Jobs\.gs:\d+ すべての \.gs を逆の順番で読みこむと/);
      has(/^同じ名前「guardOwner_」を、2つ以上のファイル（Setup\.gs・Shares\.gs）で作っています/);
      has(/^Notify\.gs: 最後の行が、このファイルの版の行ではありません/);
      // コメント・文字列の中は数えない
      assert(!r.problems.some(p => /^(Code|Ai)\.gs/.test(p)), r.problems.join('\n'));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('版を上げる道具：APP_VERSION と、すべての部品・.gs の最後の行の版がそろう。1つだけちがうと見つかる', () => {
    const dir = copySrc();
    try {
      const r = bump('6.0.1', { src: dir });
      assert.strictEqual(r.from, g.context.APP_VERSION);
      const parts = g.context.APP_PARTS.filter(p => p.mark).map(p => p.name + '.html');
      const gs = fs.readdirSync(SRC).filter(f => /\.gs$/.test(f));
      assert.deepStrictEqual(r.files.slice().sort(), [...parts, ...gs].sort());
      assert(/var APP_VERSION = '6\.0\.1';/.test(fs.readFileSync(path.join(dir, 'Config.gs'), 'utf8')));
      assert(/\nvar GS_V_Records = '6\.0\.1';\n$/.test(fs.readFileSync(path.join(dir, 'Records.gs'), 'utf8')));
      const ok = checks.run({ src: dir, readme: README });
      assert(ok.ok, ok.problems.join('\n'));
      // 1つの部品だけ前の版のまま
      const p = path.join(dir, 'js_review.html');
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(".js_review = '6.0.1';", ".js_review = '6.0.0';"));
      const ng = checks.run({ src: dir, readme: README });
      assert(ng.problems.length === 1 && /^js_review\.html: 最後の <\/script> の前の行が、目印と版（6\.0\.1）/.test(ng.problems[0]), ng.problems.join('\n'));
      // 1つの .gs だけ前の版のまま
      const q = path.join(dir, 'RecordFind.gs');
      fs.writeFileSync(q, fs.readFileSync(q, 'utf8').replace("GS_V_RecordFind = '6.0.1';", "GS_V_RecordFind = '6.0.0';"));
      const ng2 = checks.run({ src: dir, readme: README });
      assert(ng2.problems.length === 2 && ng2.problems.some(x => /^RecordFind\.gs: 最後の行が、このファイルの版の行ではありません/.test(x)), ng2.problems.join('\n'));
      assert.throws(() => bump('v7', { src: dir }), /6\.0\.1 のように/);
      // 版の行がない .gs があると、版を上げない
      fs.writeFileSync(q, fs.readFileSync(q, 'utf8').replace("var GS_V_RecordFind = '6.0.0';", ''));
      assert.throws(() => bump('6.0.2', { src: dir }), /RecordFind\.gs の版の行/);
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

  test('保存の順番を長く待った（spec 5.6）：5秒より長い待ちは操作記録に1行（10分に1行。あいだの待ちと待ちきれなかった数は次の行に）。試行のようすにも出る', () => {
    t.fresh();
    g.state.now = '2026-12-07T13:00:00+09:00';
    const X = g.context;
    const ACTION = '保存の順番を長く待った';
    const rows = () => { X.Db.reset(); return X.Db.all('opLog', X.Db.partName('opLog', '2026-12')).filter(o => o.action === ACTION); };
    try {
      g.as(USERS.staff);
      let rec = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary({ date: '2026-12-04', children: '1回め' }) });
      const save = (text) => { rec = g.api('records.save', { id: rec.id, docType: 'diary', baseVersion: rec.version, content: Object.assign({}, rec.content, { children: text }) }); return rec; };
      assert.strictEqual(rows().length, 0, 'ふだんの保存で残した');
      // 4秒：残さない
      g.state.lockWaitMs = 4000;
      save('4秒待った');
      assert.strictEqual(rows().length, 0, '5秒より短い待ちを残した');
      // 6秒：1行（保存はふつうにできる）
      g.state.lockWaitMs = 6000;
      assert.strictEqual(save('6秒待った').content.children, '6秒待った');
      let r = rows();
      assert.strictEqual(r.length, 1, '6秒の待ちを残していない');
      assert(/6秒 待ちました/.test(r[0].detail) && /長く待った：1回/.test(r[0].detail), r[0].detail);
      assert.strictEqual(r[0].facilityId, '本部');
      assert(r[0].detail.indexOf('6秒待った') < 0, '内容の文が操作記録に入った');
      // 同じ10分のうちに、もう一度長く待った・待ちきれなかった（BUSY）：行は足さずに数えておく
      g.state.lockWaitMs = 7000;
      save('7秒待った');
      g.state.lockBusy = 1;
      throwsCode(() => save('待ちきれない'), 'BUSY');
      assert.strictEqual(rows().length, 1, '10分のうちに2行目を残した');
      // まだ行に書いていない分も、試行のようすには今日の分として出る
      g.as(USERS.hq);
      assert.deepStrictEqual(g.api('dash.trial', { facilityId: f1 }).lockWaits, { count: 2, maxSec: 7, busy: 1 }, '10分のあいだの待ちが試行のようすに出ない');
      g.as(USERS.staff);
      // 10分たって、また長く待った：2行目に、あいだの数をまとめる
      X.Utilities.sleep(11 * 60000);
      g.state.lockWaitMs = 9000;
      save('9秒待った');
      r = rows();
      assert.strictEqual(r.length, 2, '10分たっても2行目がない');
      assert(/9秒 待ちました/.test(r[1].detail) && /長く待った：2回/.test(r[1].detail) && /いちばん長い：9秒/.test(r[1].detail) && /保存できなかった：1回/.test(r[1].detail), r[1].detail);
      assert.deepStrictEqual(Object.assign({}, X.Db.lockWaitOf(r[1])), { count: 2, maxSec: 9, busy: 1 });
      // 試行のようす（本部）：すべての園の合計
      g.as(USERS.hq);
      const m = g.api('dash.trial', { facilityId: f1 });
      assert.deepStrictEqual(m.lockWaits, { count: 3, maxSec: 9, busy: 1 }, '試行のようすの保存の混み合い');
      // キャッシュが使えないときも、保存は止めずに毎回1行残す
      const cs = X.CacheService.getScriptCache;
      X.CacheService.getScriptCache = () => { throw new Error('cache down'); };
      try {
        g.as(USERS.staff);
        g.state.lockWaitMs = 6000;
        assert.strictEqual(save('キャッシュなし').content.children, 'キャッシュなし');
        assert.strictEqual(rows().length, 3, 'キャッシュが使えないときに残していない');
      } finally { X.CacheService.getScriptCache = cs; }
    } finally { g.state.now = null; g.state.lockWaitMs = 0; g.state.lockBusy = 0; }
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
    // 前の版には v6 への更新の進み具合がない（更新が終わるまで、担当範囲が空欄の管理者は今までどおりすべての園を見る。WS-B）
    delete h.state.props.MIGRATED_V6;
    const list = h.api('records.list', { limit: 999, from: '2020-01-01' });
    assert.strictEqual(list.total, 10, JSON.stringify(list.items.map(x => x.id)));
    const self = h.api('records.get', { id: 'R-v5-admin-self' });
    assert.strictEqual(self.status, 'approved');
    // 画面に渡す記録には確認の記録（メールアドレスつき）を入れない（WS-A）。シートの行で見る
    h.context.Db.reset();
    const selfRow = h.context.Db.get('records', 'R-v5-admin-self');
    assert.strictEqual(selfRow.approvals[0].email, selfRow.createdBy, '管理者が自分で確認した日誌（移行で再確認待ちにするもの）');
    assert(!/@example-hoiku\.jp/.test(JSON.stringify(self.stamps)) && self.approvals === undefined, '画面に確認の記録のメールアドレスが出た');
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

  /* ===== 運用（spec 6.4.11） ===== */

  test('速さの決まり（spec 1.6）：記録2万件・変更履歴6万行。一覧・件数・確認待ちは記録を1回だけ読み、変更履歴は読まない。開く・保存は行だけ', () => {
    seedBulk(20000, 60000);
    const C = g.context;
    const big = ['記録', '記録の内容', '変更履歴'];
    const isBig = (sheet) => big.some(b => sheet === b || sheet.indexOf(b + '_') === 0);
    const run = (who, action, payload) => { g.as(who); C.Db.reset(); g.resetIo(); return g.api(action, payload); };
    // 一覧・ホームの件数・確認待ち：記録を読むのは1回まで。記録の内容・変更履歴は読まない
    [
      [USERS.staff, 'records.list', { limit: 50 }], [USERS.leader, 'records.list', { limit: 50, status: 'submitted' }],
      [USERS.director, 'records.list', { limit: 50, from: '2020-01-01' }], [USERS.hq, 'records.list', { limit: 50 }],
      [USERS.staff, 'home.counts', {}], [USERS.leader, 'home.counts', {}], [USERS.director, 'home.counts', {}],
      [USERS.leader, 'records.review', {}], [USERS.director, 'records.review', {}]
    ].forEach(([who, action, payload]) => {
      const res = run(who, action, payload);
      const rec = g.io('記録'), label = action + '（' + who + '）';
      assert(rec.fullReads <= 1 && rec.fullReads + rec.rowReads >= 1, label + ' の記録の読み方: ' + JSON.stringify(rec));
      assert.strictEqual(g.io('記録の内容').reads, 0, label + ' が記録の内容を読んだ');
      assert.strictEqual(g.io('変更履歴').reads, 0, label + ' が変更履歴を読んだ');
      if (action === 'records.list') assert(res.total > 1000, label + ' の件数: ' + res.total);
    });
    // 1件を開く：記録の行は2回まで、記録の内容は1行だけ。まるごとは読まない
    run(USERS.leader, 'records.get', { id: 'RB-000001' });
    const getRec = g.io('記録'), getBody = g.io('記録の内容');
    assert(getRec.fullReads === 0 && getRec.rowReads <= 2, '開く（記録）: ' + JSON.stringify(getRec));
    assert(getBody.fullReads === 0 && getBody.rowReads === 1, '開く（記録の内容）: ' + JSON.stringify(getBody));
    assert.strictEqual(g.io('変更履歴').reads, 0);
    // 今ある記録の保存（直す）：ロックの中でシートをまるごと読まない・行を書くのは6行まで・ロックは1.5秒まで
    // 直すのは下書き（RB-000005。確認済みの RB-000001 は REOPEN_REQUIRED になるため）
    const cur = run(USERS.staff, 'records.get', { id: 'RB-000005' });
    assert.strictEqual(cur.status, 'draft');
    run(USERS.staff, 'records.save', { id: cur.id, docType: cur.docType, baseVersion: cur.version, content: Object.assign({}, cur.content, { children: '2万件のなかで直した' }) });
    const locks = g.state.lockLog.filter(l => !l.busy);
    assert(locks.length >= 1, 'ロックを取っていない');
    locks.forEach(l => {
      const full = l.reads.filter(r => r.kind === 'full');
      assert.deepStrictEqual(full.map(r => r.sheet), [], 'ロックの中でシートをまるごと読んだ');
      assert(l.heldMs <= 1500, 'ロックを ' + l.heldMs + ' ミリ秒持っていた');
    });
    assert(g.io().rowWrites <= 6, '保存で書いた行: ' + g.io().rowWrites);
    assert(locks.some(l => l.reads.some(r => isBig(r.sheet))), 'ロックの中で記録を読み直していない');
    // 新しく作る保存も、ロックの中でシートをまるごと読まない
    run(USERS.staff, 'records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary({ date: '2026-11-14' }) });
    g.state.lockLog.filter(l => !l.busy).forEach(l => assert.deepStrictEqual(l.reads.filter(r => r.kind === 'full').map(r => r.sheet), [], '作る保存のロックの中でまるごと読んだ'));
    assert(g.io().rowWrites <= 6, '作る保存で書いた行: ' + g.io().rowWrites);
    t.fresh();
  });

  test('更新中の関門：MAINTENANCE のあいだ、書く操作は MAINTENANCE（進み具合つき）で断り、読む操作は使える', () => {
    const C = g.context;
    const names = Object.keys(C.Handlers_());
    C.MAINTENANCE_OPEN.forEach(a => assert(names.indexOf(a) >= 0, '更新中も使える操作の一覧に、ない操作があります: ' + a));
    g.as(USERS.staff);
    // R1 は確認済みなので、先に開き直しておく（確認済みの内容は REOPEN_REQUIRED。WS-A）
    g.api('records.reopen', { id: R.R1, reason: '更新のテストで直す', mode: 'creator' });
    const before = g.api('records.get', { id: R.R1 });
    const saveR1 = () => g.api('records.save', { id: R.R1, docType: 'diary', baseVersion: before.version, content: Object.assign({}, before.content, { children: '更新中に書いた' }) });
    // 更新中の印は 20 秒キャッシュに覚える（Setup.maintenanceRaw。WS-B）。手で書きかえたあとは、キャッシュが切れたことにする
    const cacheGone = () => C.CacheService.getScriptCache().remove(C.Setup.MAINT_CACHE_KEY);
    g.state.props.MAINTENANCE = JSON.stringify({ since: '2026-12-01T20:00:00', by: USERS.admin, job: 'migrate', label: 'v6への更新', step: '記録', done: 30, total: 120 });
    cacheGone();
    try {
      const e = throwsCode(saveR1, 'MAINTENANCE');
      assert.strictEqual(e.message, C.ERROR_TEXT.MAINTENANCE);
      assert.deepStrictEqual(e.detail, { done: 30, total: 120 });
      throwsCode(() => g.api('records.status', { id: R.R1, action: 'withdraw' }), 'MAINTENANCE');
      throwsCode(() => g.api('register.request', { name: 'あたらしい 人', facilityId: f1, role: 'staff' }), 'MAINTENANCE');
      // 読む操作は使える（書いた内容は変わっていない）
      assert.strictEqual(g.api('records.get', { id: R.R1 }).content.children, before.content.children);
      assert(g.api('records.list', {}).items.length > 0);
      assert(g.api('home.counts', {}));
      assert(Array.isArray(g.api('register.facilities', {})));
      // 画面には進み具合だけを渡す（メールアドレスは入れない）
      const boot = g.api('boot', {});
      assert.deepStrictEqual(boot.maintenance, { since: '2026-12-01T20:00:00', step: '記録', label: 'v6への更新', done: 30, total: 120 });
      // すべての操作：一覧にあるものは断らず、ないものは MAINTENANCE で断る（管理者でも）
      const quiet = console.error;
      console.error = () => {};   // 中身のない payload で動かすので、思わぬエラーの記録は出さない
      let sweep;
      try { sweep = t.sweepHandlers(USERS.admin, { '*': {} }, []); } finally { console.error = quiet; }
      assert.strictEqual(sweep.length, names.length);
      sweep.forEach(r => {
        if (C.MAINTENANCE_OPEN.indexOf(r.action) >= 0) assert.notStrictEqual(r.code, 'MAINTENANCE', r.action + ' は読むだけの操作なのに断られた');
        else assert.strictEqual(r.code, 'MAINTENANCE', r.action + ' が更新中に断られない（' + r.code + '）');
      });
      // 手で「1」を入れても更新中として扱う（進み具合は 0 / 0）
      g.state.props.MAINTENANCE = '1';
      cacheGone();
      g.as(USERS.staff);
      assert.deepStrictEqual(throwsCode(saveR1, 'MAINTENANCE').detail, { done: 0, total: 0 });
    } finally { delete g.state.props.MAINTENANCE; cacheGone(); }
    // 終われば保存できる
    g.as(USERS.staff);
    assert.strictEqual(saveR1().content.children, '更新中に書いた');
    assert.strictEqual(g.api('boot', {}).maintenance, null);
    t.fresh();
  });

  /** 前の版（v5）のデータを入れた、新しいモック。over(sheets) でデータを変えられる。鍵と持ち主・更新の進み具合は、前の版にはまだない */
  function v5Gas(over) {
    const sheets = JSON.parse(JSON.stringify(require('../fixtures/v5-snapshot.json').sheets));
    if (over) over(sheets);
    const h = createGas({ owner: USERS.admin });
    h.as(USERS.admin);
    const quiet = console.log;
    console.log = () => {};
    try { h.call('setup'); } finally { console.log = quiet; }
    t.loadSheets(h, sheets);
    ['INTEGRITY_KEY', 'OWNER_EMAIL', 'MIGRATED_V6', 'V6_BANNERS'].forEach(k => { delete h.state.props[k]; });
    h.context.Setup.dropTriggers();
    return h;
  }
  /** シートの行を、見出し → 値 の形で */
  function sheetRows(h, name) {
    const data = h.db().getSheetByName(name).data;
    const head = data[0];
    return data.slice(1).filter(r => r && r.some(v => v !== '' && v !== undefined && v !== null))
      .map(r => { const o = {}; head.forEach((k, i) => { o[k] = r[i] === undefined ? '' : r[i]; }); return o; });
  }
  const asMenu = (h, fn) => h.withContext({ call: 'menu', user: USERS.admin }, () => { h.state.uiResponses = [{ button: 'YES' }]; return fn(); });
  /** 更新が終わるまで、1分ずつ時計を進めてトリガーを動かす → 動かした回数 */
  function runUntilDone(h, max) {
    let runs = 0;
    while (h.state.props.MAINTENANCE && runs < (max || 30)) {
      h.state.now = h.now() + 61 * 1000;
      const res = h.runTriggers();
      assert(res.length === 1 && res[0].ok && res[0].handler === 'migrateStep', JSON.stringify(res));
      runs++;
    }
    assert(!h.state.props.MAINTENANCE, '更新が終わらない');
    return runs;
  }

  test('v6への更新：v5 のデータ → 更新（メニューと1分ごとのトリガー）→ もう一度（何も変わらない）→ 元に戻す → もう一度更新', () => {
    const crypto = require('crypto');
    const V5 = require('../fixtures/v5-snapshot.json');
    const h = v5Gas();
    const C = h.context;
    C.Setup.BATCH_ROWS = 4;   // 記録10件を3回に分ける
    C.Setup.RUN_MS = 0;       // 1回の実行で1区切りだけ（続きはトリガー）
    const r = asMenu(h, () => h.call('menuMigrateV6'));
    assert.strictEqual(r.state, 'running');
    assert(/途中まで進めました/.test(h.state.ui[h.state.ui.length - 1].prompt), JSON.stringify(h.state.ui.slice(-1)));
    const m = JSON.parse(h.state.props.MAINTENANCE);
    assert(m.total >= 10 && m.done >= 1 && m.done < m.total && m.by === USERS.admin && m.label === 'v6への更新', JSON.stringify(m));
    assert.deepStrictEqual(h.state.triggers.map(x => x.handler), ['migrateStep']);
    // 更新中：書く操作は断られ、読む操作は使える
    h.as('sensei@example-hoiku.jp');
    t.throwsCode(() => h.api('records.save', { docType: 'diary', facilityId: 'F-v5-sakura', classId: 'K-v5-usagi', content: fullDiary({ date: '2026-10-20' }) }), 'MAINTENANCE');
    assert.strictEqual(h.api('records.get', { id: 'R-v5-legacy' }).status, 'approved');
    // 1分ごとのトリガーで続きを進める（進み具合は増えていく）
    const runs = runUntilDone(h);
    assert(runs >= 4, '区切って進めていない: ' + runs);
    assert.deepStrictEqual(h.state.triggers, [], '続きのトリガーが残っている');
    const cur = JSON.parse(h.state.props.MIGRATED_V6);
    assert.strictEqual(cur.job, 'migrate');
    assert.strictEqual(cur.state, 'done');
    assert(C.Setup.migrated());
    // 鍵と持ち主
    const key = JSON.parse(h.state.props.INTEGRITY_KEY);
    assert(/^k\d{8}$/.test(key.id) && /^[0-9a-f]{64}$/.test(key.key), JSON.stringify(Object.keys(key)));
    assert.strictEqual(h.state.props.OWNER_EMAIL, USERS.admin);
    // 設定：確認の流れ（approveFlow any → 標準）・見られる範囲（class とお知らせの印）。approveFlow は残す
    C.Settings.reset();
    assert.strictEqual(C.Settings.stored('approveRoute.incident'), 'director');
    assert.strictEqual(C.Settings.stored('approveRoute.notice'), 'director');
    assert.strictEqual(C.Settings.stored('approveRoute.diary'), 'any');
    assert.strictEqual(C.Settings.stored('staffView'), 'class');
    assert.strictEqual(C.Settings.stored('approveFlow'), 'any');
    assert(JSON.parse(h.state.props.V6_BANNERS).staffView, '見られる範囲のお知らせの印がない');
    // 記録：書類の枠・データの版。記録の内容：内容の版（= 版）・内容の指紋（並べかえた JSON の SHA-256）
    C.Db.reset();
    const recs = C.Db.all('records');
    assert.strictEqual(recs.length, 10);
    recs.forEach(x => assert.strictEqual(x.schemaV, 6, x.id + ' の schemaV'));
    const byId = {};
    recs.forEach(x => { byId[x.id] = x; });
    assert.strictEqual(byId['R-v5-legacy'].slotKey, 'diary|K-v5-usagi|2026-10-01');
    assert.strictEqual(byId['R-v5-weekly'].slotKey, 'weekly|K-v5-usagi|2026-10-05');
    assert.strictEqual(byId['R-v5-incident'].slotKey, '');
    C.Db.all('bodies').forEach(b => {
      assert.strictEqual(b.bodyVersion, byId[b.id].version, b.id + ' の内容の版');
      const want = crypto.createHash('sha256').update(C.U.canonicalJson(b.content), 'utf8').digest('hex');
      assert.strictEqual(b.contentHash, want, b.id + ' の内容の指紋');
    });
    assert.strictEqual(C.Db.get('bodies', 'R-v5-edited').bodyVersion, 2);
    // 操作記録
    const ops = C.Db.all('opLog', C.Db.partName('opLog', C.U.month())).map(o => o.action);
    assert(ops.indexOf('v6への更新を始めました') >= 0 && ops.indexOf('v6への更新が終わりました') >= 0, ops.join(' / '));
    // 更新のあとは書ける
    h.as('sensei@example-hoiku.jp');
    const added = h.api('records.save', { docType: 'diary', facilityId: 'F-v5-sakura', classId: 'K-v5-usagi', content: fullDiary({ date: '2026-10-20' }) });
    C.Db.reset();
    assert.strictEqual(C.Db.get('records', added.id).schemaV, 6, '新しく作った記録が v6 の行になっていない');
    assert.strictEqual(C.Db.get('records', added.id).slotKey, 'diary|K-v5-usagi|2026-10-20', '書類の枠は保存のときに書く（WS-E）');

    // もう一度：何も変わらない（鍵も同じ）
    const dump = () => ['記録', '記録の内容', '設定', '職員'].map(n => JSON.stringify(h.db().getSheetByName(n).data)).join('\n');
    C.Setup.RUN_MS = 4 * 60 * 1000;
    // 更新のあとに作った記録は、はじめから schemaV=6 と書類の枠（WS-E）。内容の版・指紋は、もう一度動かすと埋まる
    const snapKey = h.state.props.INTEGRITY_KEY;
    const r2 = asMenu(h, () => C.Setup.migrateV6());
    assert.strictEqual(r2.state, 'done');
    const once = dump();
    const r3 = asMenu(h, () => C.Setup.migrateV6());
    assert.strictEqual(r3.state, 'done');
    assert.strictEqual(dump(), once, 'もう一度動かしたら変わった');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r3.changed)), { keys: 0, settings: 0, users: 0, records: 0, protect: 0 });
    assert.strictEqual(h.state.props.INTEGRITY_KEY, snapKey, '鍵が作り直された');
    C.Db.reset();
    assert.strictEqual(C.Db.get('records', added.id).schemaV, 6);

    // 元に戻す（確認のしるしの更新 Approval.migrate が作った「再確認待ち」：自分で確認・管理者だけの確認・確認のあとに直した）
    C.Db.reset();
    const RECHECK = ['R-v5-admin-self', 'R-v5-admin-only', 'R-v5-edited'];
    RECHECK.forEach(id => assert.strictEqual(C.Db.get('records', id).status, 'recheck', id));
    // 毎晩の自動処理（README 3-7 の手順6）を始めていた：元に戻すと止まる（トリガーは保存した最新のコードを動かすため。見直し1・G4）
    h.withContext({ call: 'menu', user: USERS.admin }, () => C.Jobs.install({}, null, { menu: true }));
    assert.deepStrictEqual(h.state.triggers.map(x => x.handler), ['jobsNightly']);
    // 本部の書類（会議の記録・法人全体）を v6 で作った
    h.as(USERS.admin);
    const corp = h.api('records.save', { docType: 'minutes', facilityId: 'ALL', content: { date: '2026-10-21', kind: '園長会', attendees: '園長', agenda: '行事', summary: '話し合った', decisions: '決めた' } });
    assert.strictEqual(corp.facilityId, 'ALL');
    const u = asMenu(h, () => h.call('menuUnmigrateV6'));
    assert.strictEqual(u.state, 'done');
    assert(/元に戻すが終わりました/.test(h.state.ui[h.state.ui.length - 1].prompt));
    assert(/毎晩の自動処理（v6）を止めます/.test(h.state.ui[h.state.ui.length - 2].prompt), '元に戻す前の確かめに、毎晩の自動処理を止めることが書いていない');
    // v6 で作った本部の書類（園ID ALL）は、前の版ではだれも開けない：元に戻す前の確かめに数と「先に PDF に」（見直し1・G4）
    assert(/v6 で作った本部の書類（会議・研修の記録など 1件）は、前の版では開けません（管理者も）/.test(h.state.ui[h.state.ui.length - 2].prompt), h.state.ui[h.state.ui.length - 2].prompt);
    assert(/先に PDF に保存してください/.test(h.state.ui[h.state.ui.length - 2].prompt));
    assert.deepStrictEqual(h.state.triggers.map(x => x.handler), [], '元に戻したあとも毎晩の自動処理のトリガーが残っている');
    assert.strictEqual(u.changed.jobs, 1);
    assert.strictEqual(JSON.parse(h.state.props.JOB_STATUS).installed, false);
    C.Db.reset(); C.Settings.reset();
    assert(!C.Db.all('records').some(x => x.status === 'recheck'), '再確認待ちが残っている');
    assert.strictEqual(C.Settings.stored('approveFlow'), 'any', '書類ごとの流れがまちまちなら any');
    assert.strictEqual(JSON.parse(h.state.props.MIGRATED_V6).job, 'unmigrate');
    assert(!C.Setup.migrated());
    // 前の版の列は、そのまま（状態だけ「確認待ち」に）
    const head5 = V5.sheets['記録'][0];
    const now = {};
    sheetRows(h, '記録').forEach(x => { now[x['記録ID']] = x; });
    V5.sheets['記録'].slice(1).forEach(row => {
      head5.forEach((k, i) => {
        let want = String(row[i]);
        if (k === '状態' && RECHECK.indexOf(row[0]) >= 0) want = 'submitted';
        assert.strictEqual(String(now[row[0]][k]), want, row[0] + ' の「' + k + '」');
      });
    });
    const body5 = {};
    V5.sheets['記録の内容'].slice(1).forEach(row => { body5[row[0]] = row[1]; });
    sheetRows(h, '記録の内容').forEach(x => { if (body5[x['記録ID']] !== undefined) assert.deepStrictEqual(JSON.parse(x['内容']), JSON.parse(body5[x['記録ID']])); });
    // 前の版の読み方でも10件＋あとで作った2件（日誌・本部の会議の記録）
    h.as(USERS.admin);
    assert.strictEqual(h.api('records.list', { limit: 999, from: '2020-01-01' }).total, 12);

    // もう一度更新：v6 の列はそろったまま
    const again = asMenu(h, () => C.Setup.migrateV6());
    assert.strictEqual(again.state, 'done');
    C.Db.reset();
    assert(C.Db.all('records').every(x => x.schemaV === 6));
    assert(C.Setup.migrated());
  });

  test('v6への更新：前の版で「園長が確認したら完了」なら、すべての書類の流れが「園長」に。元に戻すとまた director', () => {
    const h = v5Gas(sheets => { sheets['設定'].find(r => r[0] === 'approveFlow')[1] = 'director'; });
    const C = h.context;
    assert.strictEqual(asMenu(h, () => C.Setup.migrateV6()).state, 'done');
    C.Settings.reset();
    Object.keys(C.DOC_TYPES).forEach(k => assert.strictEqual(C.Settings.stored('approveRoute.' + k), 'director', k));
    assert.strictEqual(asMenu(h, () => C.Setup.unmigrateV6()).state, 'done');
    C.Settings.reset();
    assert.strictEqual(C.Settings.stored('approveFlow'), 'director');
    // 1つでも「園長」でなければ any
    C.Settings.set('approveRoute.minutes', 'any');
    assert.strictEqual(asMenu(h, () => C.Setup.unmigrateV6()).state, 'done');
    C.Settings.reset();
    assert.strictEqual(C.Settings.stored('approveFlow'), 'any');
    // 新しく初期設定をした法人（approveFlow が any）は、書類ごとの標準の流れが「設定」シートに入る
    g.context.Settings.reset();
    assert.strictEqual(g.context.Settings.stored('approveRoute.notice'), 'director');
    assert.strictEqual(g.context.Settings.stored('approveRoute.diary'), 'any');
  });

  test('v6を公開して更新を始めるまで：前の版で「園長が確認したら完了」なら、主任の確認では完了しない（設定の画面も「園長」）', () => {
    // README 3-7：手順4（v6 を公開）と手順5（v6への更新を始める）のあいだは、approveRoute.〜 がまだ設定のシートにない（見直し1・G4）
    const h = v5Gas(sheets => { sheets['設定'].find(r => r[0] === 'approveFlow')[1] = 'director'; });
    const C = h.context;
    assert.strictEqual(C.Setup.migrated(), false);
    assert.strictEqual(C.Settings.stored('approveRoute.diary'), undefined);
    assert.strictEqual(C.Approval.route('diary'), 'director', '前の版の approveFlow=director を守る');
    h.as(USERS.leader);
    const rec = h.api('records.get', { id: 'R-v5-submitted' });
    h.api('records.status', { id: 'R-v5-submitted', action: 'approve', version: rec.version });
    h.as(USERS.director);
    assert.strictEqual(h.api('records.get', { id: 'R-v5-submitted' }).status, 'submitted', '主任の確認で完了した（園長を待たない）');
    // 設定の画面は、いま効いている流れ（園長）を出す。そのまま保存すると、その値が設定のシートに入る（変更の記録には書かない）
    h.as(USERS.admin);
    const got = h.api('settings.get', {});
    assert.strictEqual(got.values['approveRoute.diary'], 'director');
    const settingOps = () => { C.Db.reset(); return C.Db.parts('opLog').reduce((n, pt) => n + C.Db.all('opLog', C.Db.partName('opLog', pt)).filter(x => x.action === '設定を変更').length, 0); };
    const opsBefore = settingOps();
    h.api('settings.save', { values: Object.assign({}, got.values) });
    C.Settings.reset();
    assert.strictEqual(C.Settings.stored('approveRoute.diary'), 'director');
    assert.strictEqual(settingOps(), opsBefore, '変えていないのに変更の記録が増えた');
    // 管理者が「主任か園長」に変えたら、それが入る
    h.api('settings.save', { values: { 'approveRoute.weekly': 'any' } });
    C.Settings.reset();
    assert.strictEqual(C.Settings.stored('approveRoute.weekly'), 'any');
    assert.strictEqual(C.Approval.route('weekly'), 'any');
  });

  test('v6への更新の区切り：1回のロックは3秒まで・区切りのあいだの保存は通る・途中の確認済みは final:false（更新中）', () => {
    const h = v5Gas();
    const C = h.context;
    C.Setup.RUN_MS = 0;
    // 1件ごとに 0.7 秒かかる記録（3秒の前に区切る）
    const orig = C.RecordSave.backfill;
    C.RecordSave.backfill = function () { C.Utilities.sleep(700); return orig.apply(this, arguments); };
    let slices = 0;
    const slice = C.Db.slice;
    C.Db.slice = function (table) { if (table === 'records') slices++; return slice.apply(this, arguments); };
    // 区切りのあいだ（記録の手順の2回目のロックの直前）に、更新が始まる前に受け付けていた保存が届く
    let fired = false, saved = null;
    h.state.onLock = Array.from({ length: 300 }, () => () => {
      if (fired) return;
      const cur = C.Setup.migrationState();
      if (!cur || cur.state !== 'running' || cur.step !== 3 || cur.from === 0) return;
      fired = true;
      C.Db.reset();
      const ctx = C.Auth.build(C.Db.get('users', 'shunin@example-hoiku.jp'));
      saved = C.Records.save({ id: 'R-v5-draft', docType: 'diary', baseVersion: 1, content: fullDiary({ date: '2026-10-07', children: '区切りのあいだに保存' }) }, ctx);
    });
    h.resetIo();
    try {
      asMenu(h, () => C.Setup.migrateV6());
      // 記録の手順の途中まで進める
      let guard = 0;
      while (guard++ < 10) {
        const cur = C.Setup.migrationState();
        if (cur.step === 3 && cur.from > 0) break;
        h.state.now = h.now() + 61 * 1000;
        h.runTriggers();
      }
      // 途中：済んだ行は schemaV=6、まだの確認済みは final:false と「更新中」の知らせ
      C.Db.reset();
      const done = C.Db.get('records', 'R-v5-legacy'), todo = C.Db.get('records', 'R-v5-incident');
      assert.strictEqual(done.schemaV, 6);
      assert.strictEqual(todo.schemaV, null);
      const sd = C.Approval.stamps(done), st = C.Approval.stamps(todo);
      assert.strictEqual(sd.final, true);
      assert.strictEqual(sd.note, '');
      assert.strictEqual(st.final, false);
      assert.strictEqual(st.note, '更新中のため確認コードはまだありません');
      assert.strictEqual(st.items[0].name, '園長 花子', '前の決まりの確認印は出す');
      runUntilDone(h);
    } finally { h.state.onLock = []; C.RecordSave.backfill = orig; C.Db.slice = slice; }
    assert(fired && saved, '区切りのあいだの保存が届いていない');
    assert.strictEqual(saved.version, 2);
    assert(!saved.conflict, '区切りのあいだの保存が別保存になった');
    assert(slices >= 3, '記録を区切って読んでいない: ' + slices);
    const held = h.state.lockLog.filter(l => !l.busy);
    assert(held.length >= 6, 'ロックの記録が少ない: ' + held.length);
    held.forEach(l => assert(l.heldMs <= 3000, 'ロックを ' + l.heldMs + ' ミリ秒持っていた'));
    C.Db.reset();
    const draft = C.Db.get('records', 'R-v5-draft');
    assert.strictEqual(draft.version, 2);
    assert.strictEqual(draft.schemaV, 6);
    assert.strictEqual(C.Db.get('bodies', 'R-v5-draft').bodyVersion, 2, '区切りのあいだの保存のあとの版で埋める');
  });

  test('新しく作った記録は v6 の行（schemaV=6）：確認すれば確認印は final:true（v6への更新の前も後も）。記録のない法人は初期設定で更新が済む', () => {
    const quiet = console.log;
    console.log = () => {};
    // 新しく初期設定をした法人（記録がない）：初期設定のなかで v6への更新も終わる（「更新中」の印が残らない）
    const fresh = createGas({ owner: USERS.admin });
    fresh.as(USERS.admin);
    try { fresh.call('setup'); } finally { console.log = quiet; }
    assert(fresh.context.Setup.migrated(), '新しく始めた法人が、更新の済んでいない扱いのまま');
    assert(!fresh.state.props.MAINTENANCE && fresh.state.triggers.length === 0, '初期設定のあとに更新中・トリガーが残っている');
    assert(g.context.Setup.migrated(), 'お試しデータの法人（初期設定のあとに記録を入れた）');
    // お試しデータの法人：作って・提出して・確認すると final:true
    const C0 = g.context;
    g.as(USERS.staff);
    const mine = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, submit: true, content: fullDiary({ date: '2026-11-13' }) });
    g.as(USERS.leader);
    g.api('records.status', { id: mine.id, action: 'approve', version: mine.version });
    C0.Db.reset();
    const st0 = C0.Approval.stamps(C0.Db.get('records', mine.id));
    assert.strictEqual(st0.final, true, JSON.stringify(st0));
    assert.strictEqual(st0.note, '');

    // 前の版（v5）のデータ：更新の前に作って確認したものも、更新の後に作って確認したものも final:true
    const h = v5Gas();
    const C = h.context;
    const approveNew = (date) => {
      h.as('sensei@example-hoiku.jp');
      const r = h.api('records.save', { docType: 'diary', facilityId: 'F-v5-sakura', classId: 'K-v5-usagi', submit: true, content: fullDiary({ date }) });
      h.as('shunin@example-hoiku.jp');
      h.api('records.status', { id: r.id, action: 'approve', version: r.version });
      C.Db.reset();
      return C.Db.get('records', r.id);
    };
    assert(!C.Setup.migrated());
    const before = approveNew('2026-10-22');
    assert.strictEqual(before.status, 'approved');
    assert.strictEqual(before.schemaV, 6);
    const sb = C.Approval.stamps(before);
    assert.strictEqual(sb.final, true, '更新の前に v6 で作った書類が「更新中」に見える: ' + JSON.stringify(sb));
    assert.strictEqual(sb.note, '');
    // 前の版の確認済み（まだ更新していない行）は、前の決まりの印で final:false
    assert.strictEqual(C.Approval.stamps(C.Db.get('records', 'R-v5-legacy')).final, false);
    assert.strictEqual(asMenu(h, () => C.Setup.migrateV6()).state, 'done');
    const after = approveNew('2026-10-23');
    assert.strictEqual(C.Approval.stamps(after).final, true);
    C.Db.reset();
    assert.strictEqual(C.Approval.stamps(C.Db.get('records', before.id)).final, true);
    assert.strictEqual(C.Approval.stamps(C.Db.get('records', 'R-v5-legacy')).final, true, '更新のあとは前の版の確認済みも final:true');
    t.fresh();
  });

  test('v6への更新：エラーが続くと止めてアプリを使えるようにし、メニューからまた始めると止まったところから続ける', () => {
    const h = v5Gas();
    const C = h.context;
    const orig = C.RecordSave.backfill;
    let fail = true;
    C.RecordSave.backfill = function () { if (fail) throw new Error('テストのエラー'); return orig.apply(this, arguments); };
    const quiet = console.error;
    console.error = () => {};
    try {
      let r = asMenu(h, () => C.Setup.migrateV6());
      assert.strictEqual(r.state, 'running');
      assert.strictEqual(r.error, 'テストのエラー');
      assert(h.state.props.MAINTENANCE && h.state.triggers.length === 1, '1分後にもう一度試す');
      h.state.now = h.now() + 61 * 1000; h.runTriggers();
      h.state.now = h.now() + 61 * 1000; h.runTriggers();
      const cur = C.Setup.migrationState();
      assert.strictEqual(cur.state, 'stopped');
      assert(!h.state.props.MAINTENANCE, '止めたのに更新中のまま');
      assert.deepStrictEqual(h.state.triggers, []);
      h.as('sensei@example-hoiku.jp');
      assert(h.api('records.save', { docType: 'diary', facilityId: 'F-v5-sakura', classId: 'K-v5-usagi', content: fullDiary({ date: '2026-10-21' }) }).id, '止めたあとに保存できない');
      fail = false;
      r = asMenu(h, () => h.call('menuMigrateV6'));
      assert.strictEqual(r.state, 'done');
      assert.strictEqual(C.Setup.migrationState().changed.keys, 2, '止まったところから続けていない（鍵の手順をやり直した）');
    } finally { console.error = quiet; C.RecordSave.backfill = orig; }
  });

  test('動作の点検（selfTest_）：モックではすべてよい。結果は操作記録と SELFTEST_LAST に残り、封印の鍵はどこにも出ない', () => {
    const C = g.context;
    g.as(USERS.admin);
    const quiet = console.log;
    console.log = () => {};
    try { selfTestChecks(C); } finally { console.log = quiet; }
    t.fresh();
  });
  test('アプリのフォルダ：一時的なエラー・持ち主でない管理者のメニューでは作り直さない（FOLDER_ID は変えない）。ほんとうに消されたら持ち主だけが作り直す', () => {
    t.fresh();
    const C = g.context;
    const folderCount = () => Object.values(g.state.files).filter(f => f.mime === 'application/vnd.google-apps.folder' && f.name === C.APP_NAME + 'のファイル' && !f.trashed).length;
    const before = g.state.props.FOLDER_ID;
    assert(before && folderCount() === 1);
    const real = C.DriveApp;
    const failing = (n, msg) => {
      let left = n;
      C.DriveApp = new Proxy(real, { get(tg, k) { if (k === 'getFolderById') return (id) => { if (left-- > 0) throw new Error(msg); return tg.getFolderById(id); }; return tg[k]; } });
    };
    const SERVER = "We're sorry, a server error occurred. Please wait a bit and try again.";
    try {
      // 1回だけの一時的なエラー：少し待ってもう一度開けば、同じフォルダ（見直し1・G4）
      failing(1, SERVER);
      g.as(USERS.staff);
      const pdf = g.api('export.record', { id: R.R1, format: 'pdf', delivery: 'link' });
      assert(pdf.url);
      assert.strictEqual(g.state.props.FOLDER_ID, before, '1回のエラーで FOLDER_ID が変わった');
      // 続く一時的なエラー：わけを伝えて断る。作り直さない
      failing(5, SERVER);
      const e = throwsCode(() => g.api('export.record', { id: R.R1, format: 'pdf', delivery: 'link' }), 'FOLDER_OPEN');
      assert(/アプリのフォルダ/.test(e.message), e.message);
      assert.strictEqual(g.state.props.FOLDER_ID, before);
      C.DriveApp = real;
      // 持ち主でない管理者がメニューから動作の点検：開けなくても（その人には見えないフォルダ）、その人のドライブに作らない。点検は「だめ」と伝える
      failing(99, 'No item with the given ID could be found. Possibly because you have not edited this item or you do not have permission to access it.');
      const quiet = console.log;
      console.log = () => {};
      let r;
      try { r = g.withContext({ call: 'menu', user: USERS.itAdmin }, () => g.call('selfTest')); } finally { console.log = quiet; }
      const it = r.items.find(i => i.key === 'folder');
      assert(it && !it.ok, C.SelfTest.text(r));
      assert.strictEqual(g.state.props.FOLDER_ID, before, '持ち主でない管理者の点検で FOLDER_ID が変わった');
      assert.strictEqual(folderCount(), 1, '2つ目のアプリのフォルダができた');
      C.DriveApp = real;
      // ほんとうに消された（持ち主のアカウントで2回とも見つからない）：作り直して、操作記録に残す
      g.state.files[before].mime = 'deleted';
      g.as(USERS.staff);
      g.api('export.record', { id: R.R1, format: 'pdf', delivery: 'link' });
      assert.notStrictEqual(g.state.props.FOLDER_ID, before);
      C.Db.reset();
      const ops = C.Db.all('opLog', C.Db.partName('opLog', C.U.month()));
      assert(ops.some(o => o.action === 'アプリのフォルダを作り直した'), '作り直したことが操作記録にない');
    } finally { C.DriveApp = real; t.fresh(); }
  });

  /** console.log を止めた中で呼ぶ（selfTest がメニュー用の文を出すため） */
  function selfTestChecks(C) {
    const r = g.call('selfTest_');
    assert(r.ok, C.SelfTest.text(r));
    const keys = r.items.map(i => i.key);
    ['crypto', 'roundTrip', 'mail', 'lock'].forEach(k => assert(keys.indexOf(k) >= 0, k + ' の点検がない'));
    assert(r.items.every(i => i.ok && !i.warn), C.SelfTest.text(r));
    assert(/すべてよい/.test(C.SelfTest.text(r)));
    const last = JSON.parse(g.state.props.SELFTEST_LAST);
    assert.strictEqual(last.ok, true);
    assert.strictEqual(last.items.length, r.items.length);
    assert.strictEqual(last.version, C.APP_VERSION);
    const ops = C.Db.all('opLog', C.Db.partName('opLog', C.U.month()));
    assert(ops.some(o => o.action === '動作の点検' && /^よい/.test(o.detail)), '操作記録に残っていない');
    assert(!g.db().getSheets().some(s => /^動作の点検_/.test(s.name)), '点検用のシートが残っている');
    // 封印の鍵と持ち主は初期設定で作られ、保存したもの・点検の結果・設定の画面に出ない
    const key = JSON.parse(g.state.props.INTEGRITY_KEY).key;
    assert(/^[0-9a-f]{64}$/.test(key));
    assert.strictEqual(g.state.props.OWNER_EMAIL, USERS.admin);
    const settings = g.api('settings.get', {});
    assert.strictEqual(settings.selfTest.ok, true);
    assert.strictEqual(settings.maintenance, null);
    [g.storedText(), g.state.props.SELFTEST_LAST, JSON.stringify(settings)].forEach(s => assert(s.indexOf(key) < 0, '封印の鍵が出ている'));
    // メールの残りが少ないときは注意（だめにはしない）。ロックが取れないときは、だめ
    g.state.mailQuota = 5;
    try {
      const r2 = g.call('selfTest_');
      assert(r2.ok && r2.warn === 1 && r2.items.find(i => i.key === 'mail').warn, C.SelfTest.text(r2));
      assert(/注意 1件/.test(C.SelfTest.text(r2)));
    } finally { g.state.mailQuota = 100; }
    g.state.lockBusy = 1;
    try {
      const r3 = g.call('selfTest_');
      assert(!r3.ok && !r3.items.find(i => i.key === 'lock').ok, C.SelfTest.text(r3));
      assert(!JSON.parse(g.state.props.SELFTEST_LAST).ok);
    } finally { g.state.lockBusy = 0; }
    // 権限の確認（authorize_）：使うサービスにさわって、すべて使える
    // アプリの持ち主（OWNER_EMAIL）がまだなければ、権限の確認を実行した人が持ち主になる（持ち主が空のすき間を閉じる。統合のときの見直し）
    delete g.state.props.OWNER_EMAIL;
    const a = g.call('authorize_');
    assert(a.ok, a.text);
    assert(g.state.props.OWNER_EMAIL, '権限の確認のあとも、アプリの持ち主が空');
    assert(a.items.some(x => /アプリの持ち主/.test(x)), a.text);
    assert(a.items.some(x => /トリガー/.test(x)) && a.items.some(x => /メール/.test(x)) && a.items.some(x => /ドライブ/.test(x)));
    // エディタ・メニューの名前（selfTest・authorize・migrateStep）は、Webアプリの画面から職員が呼ぶと断る
    const entries = ['setup', 'setupSampleData', 'menuSetApiKey', 'selfTest', 'authorize', 'migrateStep', 'menuMigrateV6', 'menuUnmigrateV6'];
    g.as(USERS.staff);
    entries.forEach(fn => {
      assert.throws(() => g.call(fn), /スクリプトの持ち主/, fn + ' を職員が呼べた');
    });
    // 止めた管理者も断る（利用中の管理者は通る）
    C.Db.insert('users', { email: 'kanri2@example-hoiku.jp', name: '管理 五郎', facilityId: '', role: '管理者', status: '停止', deleted: false });
    g.as('kanri2@example-hoiku.jp');
    assert.throws(() => g.call('selfTest'), /スクリプトの持ち主/, '止めた管理者が点検を動かせた');
    C.Db.update('users', 'kanri2@example-hoiku.jp', { status: '利用中' });
    assert(g.call('selfTest').items.length > 0, '利用中の管理者が点検を動かせない');
    // 画面から呼ばれて、開いている人が分からない（空）ときも断る。トリガーのふりをしても、今あるトリガーの ID でなければ断る
    g.as('');
    entries.forEach(fn => {
      assert.throws(() => g.call(fn), /スクリプトの持ち主/, fn + ' を、だれか分からない人が呼べた');
    });
    assert.throws(() => g.call('migrateStep', { triggerUid: 'trig_1', authMode: 'FULL' }), /スクリプトの持ち主/, 'トリガーのふりで更新を進められた');
    // 本物のトリガー（持ち主が作ったもの）から動いたときは通る
    C.ScriptApp.newTrigger('migrateStep').timeBased().after(60 * 1000).create();
    g.state.now = g.now() + 61 * 1000;
    try {
      const res = g.runTriggers({ handler: 'migrateStep' });
      assert.deepStrictEqual(res.map(x => x.ok), [true], JSON.stringify(res));
    } finally { g.state.now = null; }
    assert.deepStrictEqual(g.state.triggers.filter(x => x.handler === 'migrateStep'), [], '更新が終わっているのに、続きのトリガーが残っている');
    g.as(USERS.admin);
  }

  test('マニフェスト：トリガーの権限（script.scriptapp）がある。メニューに更新・元に戻す・動作の点検', () => {
    const man = JSON.parse(fs.readFileSync(path.join(SRC, 'appsscript.json'), 'utf8'));
    assert(man.oauthScopes.indexOf('https://www.googleapis.com/auth/script.scriptapp') >= 0);
    g.withContext({ call: 'menu', user: USERS.admin }, () => g.call('onOpen'));
    const items = (g.state.menus['ほいくAI'] || []).map(i => i.caption + '→' + i.fn);
    ['初期設定を行う→setup', 'v6への更新を始める→menuMigrateV6', 'v6の更新を元に戻す→menuUnmigrateV6', '動作の点検→selfTest'].forEach(x => assert(items.indexOf(x) >= 0, x + '：' + items.join(' / ')));
    ['menuMigrateV6', 'menuUnmigrateV6', 'selfTest', 'migrateStep', 'authorize', 'setup'].forEach(fn => assert.strictEqual(typeof g.context[fn], 'function', fn));
    const readme = fs.readFileSync(README, 'utf8');
    ['authorize', 'selfTest', 'v6への更新を始める', 'v6の更新を元に戻す', 'script.scriptapp'].forEach(w => assert(readme.indexOf(w) >= 0, 'README に ' + w + ' がない'));
  });
};
