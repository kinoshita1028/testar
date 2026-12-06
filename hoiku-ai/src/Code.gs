/**
 * ほいくAI — 入口（Webアプリの表示・画面からの呼び出し・スプレッドシートのメニュー）
 */

/** Webアプリを開いたとき */
function doGet(e) {
  var p = (e && e.parameter) || {};
  try {
    var lost = missingGsFiles_();
    if (lost.length) throw gsFilesError_(lost);
    Db.reset(); Auth.reset(); Settings.reset(); Models.reset(); Ai.reset();
    if (typeof Parts !== 'undefined') Parts.reset();
    if (p.page === 'print') return Print.page(p);
    return Page.app();
  } catch (err) {
    return Page.error(err);
  }
}

/**
 * 画面からの呼び出しはすべてここを通ります（権限の確認と、エラーのそろえ方を一か所に）
 * 返り値は JSON 文字列：{ ok: true, data, v } または { ok: false, error, code, detail, v }
 * v はサーバーの版（APP_VERSION）。画面は自分の版とくらべて、古い画面のままかを知ります
 */
/** いま api を呼んでいる人のメールアドレス（返事の JSON で、記録の作った人を mine にするため。U.publicJson） */
var API_EMAIL_ = '';

function api(action, payload) {
  var started = Date.now();
  API_EMAIL_ = '';
  try {
    Db.reset(); Auth.reset(); Settings.reset(); Models.reset(); Ai.reset();
    payload = payload || {};
    if (action === 'register.facilities') return ok_(Page.publicFacilities());
    // 更新中（v6への更新など）は、書く操作を断り、読む操作だけ通す（spec 1.6）
    maintenanceGate_(action);
    if (action === 'register.request') return ok_(Master.requestAccess(payload));
    var ctx = Auth.context();
    API_EMAIL_ = ctx && ctx.email ? ctx.email : '';
    var h = Handlers_()[action];
    // 知らない操作：古い画面が、なくなった操作を呼んでいる（新しい版になった）。画面は「新しい版になりました」を出す（spec 5.7・WS-D）
    if (!h) throw new AppError(ERROR_TEXT.OLD_CLIENT, 'OLD_CLIENT', { action: U.str(action) });
    return ok_(h(payload, ctx));
  } catch (e) {
    var isApp = e instanceof AppError || e.name === 'AppError';
    if (!isApp) console.error(action + ': ' + (e && e.stack || e));
    return JSON.stringify({
      ok: false, code: isApp ? e.code : 'ERROR',
      error: isApp ? e.message : '思わぬエラーが起きました。少し待ってからもう一度お試しください。（' + (e && e.message || e) + '）',
      detail: isApp && e.detail !== undefined ? e.detail : null,
      v: APP_VERSION
    });
  } finally {
    if (Date.now() - started > 20000) console.warn('slow api ' + action + ' ' + (Date.now() - started) + 'ms');
  }
}

function ok_(data) {
  return U.publicJson({ ok: true, data: data === undefined ? null : data, v: APP_VERSION }, API_EMAIL_);
}

/**
 * 更新中（スクリプトのプロパティ MAINTENANCE があるあいだ）も使える操作。ここにない操作は、更新中は MAINTENANCE で断ります。
 * 入れてよいのは、記録・職員・設定などの表に書かない操作だけです（操作記録・AI利用記録に1行残すものは入れてよい）。
 * AIの下書き・整え・文字起こし・読み取りは記録に書かないので使えます（書いた内容は端末に残り、更新のあとに保存できる）。
 * 新しい「読むだけ」の操作を Handlers_ に足したら、ここにも足します（dev/tests/ops.test.js が一覧を確かめます）。
 */
var MAINTENANCE_OPEN = [
  'boot', 'app.status', 'home.counts',
  'records.list', 'records.get', 'records.review', 'records.refs', 'records.version', 'records.find',
  'handover.list',
  'export.list', 'export.issues',
  'ai.draft', 'ai.refine', 'ai.transcribe', 'ai.extract', 'ai.micFail',
  'consult.list', 'consult.get',
  'templates.list', 'templates.get', 'templates.bg',
  'materials.list', 'materials.get',
  'master.load', 'access.preview',
  'shares.list', 'jobs.status', 'feedback.list',
  'history.list', 'trash.list',
  'audit.search', 'audit.detail',
  'dash.overview', 'dash.incidents', 'dash.trial',
  'settings.get'
];

/** 更新中なら、MAINTENANCE_OPEN にない操作を断る（進み具合 { done, total } を detail に入れる） */
function maintenanceGate_(action) {
  var m = Setup.maintenance();
  if (!m || MAINTENANCE_OPEN.indexOf(action) >= 0) return;
  throw new AppError(ERROR_TEXT.MAINTENANCE, 'MAINTENANCE', { done: Number(m.done) || 0, total: Number(m.total) || 0 });
}

/**
 * Apps Script のエディタから1回実行する：v6 で増えた権限（トリガー＝script.scriptapp など）を許可する（デプロイの手順の2つめ）。
 * 使うサービスに1回ずつさわって、使えるかを返します（実行ログにも出ます）。メールは送りません。
 */
function authorize_() {
  guardOwner_();
  var lines = [];
  var t = function (label, fn) {
    try { fn(); lines.push('○ ' + label); } catch (e) { lines.push('× ' + label + '：' + U.str(e && e.message || e)); }
  };
  t('利用者（メールアドレス）', function () { Session.getEffectiveUser().getEmail(); });
  t('スクリプトのプロパティ', function () { Props.get('DB_ID'); });
  t('スプレッドシート（データ）', function () { Db.ss().getName(); });
  t('ドライブ', function () { DriveApp.getRootFolder().getName(); });
  t('ドライブ（共有の操作）', function () { Drive.Files.list({ pageSize: 1, fields: 'files(id)' }); });
  t('トリガー（毎晩の自動処理・更新の続き）', function () { ScriptApp.getProjectTriggers(); });
  t('メール（今日の残り）', function () { MailApp.getRemainingDailyQuota(); });
  t('ロック', function () { var l = LockService.getScriptLock(); if (l.tryLock(10000)) l.releaseLock(); });
  t('キャッシュ', function () { CacheService.getScriptCache().get('authorize'); });
  t('計算（指紋・封印）', function () { U.sha256Hex('authorize'); });
  // アプリの持ち主（OWNER_EMAIL）と封印の鍵：まだなければ、ここで実行した人（デプロイするアカウント）を持ち主にする。
  // 持ち主が空のあいだの「だれでも通れる」すき間を、v6 への更新の前に閉じる（統合のときの見直し。WS-B の guardOwner_）
  t('アプリの持ち主と確認の封印の鍵', function () { Setup.ensureKeys(); if (!U.str(Props.get('OWNER_EMAIL')).trim()) throw new Error('持ち主のメールアドレスを読めませんでした'); });
  var ok = lines.every(function (x) { return x.charAt(0) === '○'; });
  var text = (ok ? '権限の確認：すべて使えます。次に selfTest（動作の点検）を実行してください。' : '権限の確認：使えないものがあります。') + '\n' + lines.join('\n');
  var me = '';
  try { me = Session.getEffectiveUser().getEmail(); } catch (e) { me = ''; }
  Logs.op({ email: U.str(me).toLowerCase(), name: '権限の確認', facilityId: '本部' }, '権限の確認（authorize）', '設定', lines.join(' '));
  console.log(text);
  return { ok: ok, items: lines, text: text };
}

/** Apps Script のエディタ・メニューから：動作の点検（デプロイの手順の3つめ。ステージングでも本番でも）。結果は SelfTest.run が残す */
function selfTest_() {
  guardOwner_();
  Db.reset(); Settings.reset();
  var r = SelfTest.run();
  var text = SelfTest.text(r);
  console.log(text);
  try { SpreadsheetApp.getUi().alert('動作の点検', text, SpreadsheetApp.getUi().ButtonSet.OK); } catch (e) { /* エディタから実行したとき */ }
  return r;
}

/*
 * Apps Script は、名前が「_」で終わる関数をエディタの「実行」の一覧に出しません。
 * そのため、エディタ・メニューからはこの名前（authorize・selfTest）で実行します。中身は上の関数と同じです。
 * （Webアプリの画面から直接は呼べないように、どちらも持ち主・管理者かを確かめます）
 */
function authorize() { return authorize_(); }
function selfTest() { return selfTest_(); }

/**
 * 画面からの操作の一覧（操作の名前 → 中身の関数）。
 * どれも呼ばれたときに中身のファイルを参照する短い関数です（ファイルを読み込む順番に関係しないように）。
 * まだ中身のない操作（v6 で足すもの）は、中身のファイルが「まだ使えません（NOT_READY）」を返します。
 */
function Handlers_() {
  return {
    'boot': function (p, c) { return Page.boot(c); },
    // 更新中に、画面が「更新が終わったか」を確かめる軽い読み取り（boot のようにシートをたくさん読まない。WS-D・spec 1.6）
    'app.status': function (p, c) { return { maintenance: Setup.maintenance(true), nowMs: Date.now() }; },
    'home.counts': function (p, c) {
      var out = Records.counts(c);
      // 管理者：導入の準備とお知らせも、boot と同じものを返す（済ませたら、読み込み直さなくてもホームから消える。見直し1・G3）
      if (c.role === 'admin' && out) {
        try { out.setup = AppSettings.checklistAll(); } catch (e) { /* なくてもホームは出せる */ }
        try { out.banners = AppSettings.banners(c); } catch (e) { /* なくてもホームは出せる */ }
      }
      return out;
    },
    'prefs.save': function (p, c) { return Master.savePrefs(p, c); },

    'records.list': function (p, c) { return Records.list(p, c); },
    'records.get': function (p, c) { return Records.get(p, c); },
    'records.save': function (p, c) { return Records.save(p, c); },
    'records.status': function (p, c) { return Records.setStatus(p, c); },
    'records.applyCopy': function (p, c) { return Records.applyCopy(p, c); },
    // 記録を消したら、その記録のファイルの共有も外す（ロックの外。外せなかった分は毎晩の見直しが外す。WS-B・spec 1.4）
    'records.delete': function (p, c) {
      var r = Records.remove(p, c);
      try { Shares.revokeForRecord(p.id, '記録の削除', c); } catch (e) { console.error('記録の削除のあとの共有の見直し: ' + (e && e.stack || e)); }
      return r;
    },
    'records.review': function (p, c) { return Records.review(p, c); },
    'records.refs': function (p, c) { return Records.suggestRefs(p, c); },
    'records.reopen': function (p, c) { return Records.reopen(p, c); },
    'records.check': function (p, c) { return Records.check(p, c); },
    'records.alert': function (p, c) { return Records.alert(p, c); },
    'records.version': function (p, c) { return Records.version(p, c); },
    'records.find': function (p, c) { return Records.find(p, c); },
    'records.doc': function (p, c) { return Exporter.toDoc(p, c); },
    'records.pdf': function (p, c) { return Exporter.toPdf(p, c); },

    'handover.list': function (p, c) { return Records.handover(p, c); },
    'handover.add': function (p, c) { return Records.handoverAdd(p, c); },
    'handover.delete': function (p, c) { return Records.handoverDelete(p, c); },

    'export.record': function (p, c) { return Exporter.record(p, c); },
    'export.open': function (p, c) { return Exporter.openSaved(p, c); },
    'export.bulk': function (p, c) { return Exporter.bulk(p, c); },
    'export.list': function (p, c) { return Exporter.list(p, c); },
    'export.issues': function (p, c) { return Exporter.issues(p, c); },
    'export.issues.clear': function (p, c) { return Exporter.clearIssues(p, c); },

    'ai.draft': function (p, c) { return Generate.draft(p, c); },
    'ai.refine': function (p, c) { return Generate.refine(p, c); },
    'ai.transcribe': function (p, c) { return Generate.transcribe(p, c); },
    'ai.extract': function (p, c) { return Generate.extract(p, c); },
    'ai.micFail': function (p, c) { return Generate.micFail(p, c); },   // WS-C：マイクが使えなかったときの操作ログ（端末のようすだけ）

    'consult.list': function (p, c) { return Consult.list(p, c); },
    'consult.get': function (p, c) { return Consult.get(p, c); },
    'consult.send': function (p, c) { return Consult.send(p, c); },
    'consult.rename': function (p, c) { return Consult.rename(p, c); },
    'consult.delete': function (p, c) { return Consult.remove(p, c); },

    'templates.list': function (p, c) { return Templates.list(p, c); },
    'templates.get': function (p, c) { return Templates.get(p, c); },
    'templates.save': function (p, c) { return Templates.save(p, c); },
    'templates.default': function (p, c) { return Templates.setDefault(p, c); },
    'templates.duplicate': function (p, c) { return Templates.duplicate(p, c); },
    'templates.delete': function (p, c) { return Templates.remove(p, c); },
    'templates.boxes': function (p, c) { return Templates.saveBoxes(p, c); },
    'templates.bg.save': function (p, c) { return Templates.saveBackground(p, c); },
    'templates.bg': function (p, c) { return Templates.background(p, c); },
    'templates.ai': function (p, c) { return Templates.aiPropose(p, c); },

    'materials.list': function (p, c) { return Materials.list(p, c); },
    'materials.get': function (p, c) { return Materials.get(p, c); },
    'materials.save': function (p, c) { return Materials.save(p, c); },
    'materials.delete': function (p, c) { return Materials.remove(p, c); },

    'master.load': function (p, c) { return Master.load(p, c); },
    'master.facility': function (p, c) { return Master.saveFacility(p, c); },
    'master.class': function (p, c) { return Master.saveClass(p, c); },
    'master.child': function (p, c) { return Master.saveChild(p, c); },
    'master.user': function (p, c) { return Master.saveUser(p, c); },
    'master.delete': function (p, c) { return Master.remove(p, c); },
    'master.ai': function (p, c) { return Master.aiImport(p, c); },
    'master.bulk': function (p, c) { return Master.bulkSave(p, c); },
    'master.transition': function (p, c) { return Master.transition(p, c); },

    'access.preview': function (p, c) { return Access.preview(p, c); },

    'shares.list': function (p, c) { return Shares.list(p, c); },
    'shares.revoke': function (p, c) { return Shares.revoke(p, c); },
    'shares.step': function (p, c) { return Shares.step(p, c); },
    'shares.scan': function (p, c) { return Shares.scan(p, c); },

    'jobs.install': function (p, c) { return Jobs.install(p, c); },
    'jobs.uninstall': function (p, c) { return Jobs.uninstall(p, c); },
    'jobs.status': function (p, c) { return Jobs.status(p, c); },

    'feedback.add': function (p, c) { return Trial.feedbackAdd(p, c); },
    'feedback.list': function (p, c) { return Trial.feedbackList(p, c); },
    'feedback.mark': function (p, c) { return Trial.feedbackMark(p, c); },

    'history.list': function (p, c) { return Restore.list(p, c); },
    'history.restore': function (p, c) { return Restore.apply(p, c); },
    'trash.list': function (p, c) { return Restore.trash(p, c); },
    'trash.restore': function (p, c) { return Restore.undelete(p, c); },

    'audit.search': function (p, c) { return Audit.search(p, c); },
    'audit.detail': function (p, c) { return Audit.detail(p, c); },
    'audit.export': function (p, c) { return Audit.exportSheet(p, c); },

    'dash.overview': function (p, c) { return Dashboard.overview(p, c); },
    'dash.incidents': function (p, c) { return Dashboard.incidents(p, c); },
    'dash.analyze': function (p, c) { return Dashboard.analyze(p, c); },
    'dash.trial': function (p, c) { return Trial.measures(p, c); },

    'settings.get': function (p, c) { return AppSettings.get(p, c); },
    'settings.save': function (p, c) { return AppSettings.save(p, c); },
    'settings.key': function (p, c) { return AppSettings.setKey(p, c); },
    'settings.test': function (p, c) { return AppSettings.test(p, c); },
    'settings.models': function (p, c) { return AppSettings.refreshModels(p, c); }
  };
}

/**
 * サーバーのファイル（.gs）の点検。Apps Script エディタへの貼り付けでファイルが欠けたり、前の版のファイルがまざったりすると
 * 「〜 is not defined」や思わぬエラーになるので、開く前にどのファイルかを伝えます。
 *  ok：そのファイルの中身（主な名前）があるか
 *  v ：そのファイルの版。どの .gs も最後の行が var GS_V_<ファイル名> = '<版>'; です（dev/tools/bump-version.js が APP_VERSION とそろえて書きかえ、
 *      dev/tools/static-checks.js が確かめます）。前の版のファイルには、この行がないか、版がちがいます
 * どちらも呼ばれたときに中身を参照します（読み込む順番に関係しないように）。
 */
var GS_FILES = [
  { file: 'Config', ok: function () { return typeof APP_VERSION !== 'undefined' && typeof TABLES !== 'undefined'; }, v: function () { return typeof GS_V_Config === 'undefined' ? '' : GS_V_Config; } },
  { file: 'Util', ok: function () { return typeof U !== 'undefined' && typeof Parts !== 'undefined'; }, v: function () { return typeof GS_V_Util === 'undefined' ? '' : GS_V_Util; } },
  { file: 'Db', ok: function () { return typeof Db !== 'undefined' && typeof Settings !== 'undefined'; }, v: function () { return typeof GS_V_Db === 'undefined' ? '' : GS_V_Db; } },
  { file: 'Auth', ok: function () { return typeof Auth !== 'undefined'; }, v: function () { return typeof GS_V_Auth === 'undefined' ? '' : GS_V_Auth; } },
  { file: 'Access', ok: function () { return typeof Access !== 'undefined'; }, v: function () { return typeof GS_V_Access === 'undefined' ? '' : GS_V_Access; } },
  { file: 'Approval', ok: function () { return typeof Approval !== 'undefined'; }, v: function () { return typeof GS_V_Approval === 'undefined' ? '' : GS_V_Approval; } },
  { file: 'Log', ok: function () { return typeof Logs !== 'undefined' && typeof History !== 'undefined'; }, v: function () { return typeof GS_V_Log === 'undefined' ? '' : GS_V_Log; } },
  { file: 'Models', ok: function () { return typeof Models !== 'undefined'; }, v: function () { return typeof GS_V_Models === 'undefined' ? '' : GS_V_Models; } },
  { file: 'Ai', ok: function () { return typeof Ai !== 'undefined'; }, v: function () { return typeof GS_V_Ai === 'undefined' ? '' : GS_V_Ai; } },
  { file: 'Records', ok: function () { return typeof Records !== 'undefined'; }, v: function () { return typeof GS_V_Records === 'undefined' ? '' : GS_V_Records; } },
  { file: 'RecordLife', ok: function () { return typeof RecordLife !== 'undefined'; }, v: function () { return typeof GS_V_RecordLife === 'undefined' ? '' : GS_V_RecordLife; } },
  { file: 'RecordRead', ok: function () { return typeof RecordRead !== 'undefined'; }, v: function () { return typeof GS_V_RecordRead === 'undefined' ? '' : GS_V_RecordRead; } },
  { file: 'RecordSave', ok: function () { return typeof RecordSave !== 'undefined'; }, v: function () { return typeof GS_V_RecordSave === 'undefined' ? '' : GS_V_RecordSave; } },
  { file: 'RecordFind', ok: function () { return typeof RecordFind !== 'undefined'; }, v: function () { return typeof GS_V_RecordFind === 'undefined' ? '' : GS_V_RecordFind; } },
  { file: 'Generate', ok: function () { return typeof Generate !== 'undefined'; }, v: function () { return typeof GS_V_Generate === 'undefined' ? '' : GS_V_Generate; } },
  { file: 'Templates', ok: function () { return typeof Templates !== 'undefined'; }, v: function () { return typeof GS_V_Templates === 'undefined' ? '' : GS_V_Templates; } },
  { file: 'Consult', ok: function () { return typeof Consult !== 'undefined'; }, v: function () { return typeof GS_V_Consult === 'undefined' ? '' : GS_V_Consult; } },
  { file: 'Master', ok: function () { return typeof Master !== 'undefined'; }, v: function () { return typeof GS_V_Master === 'undefined' ? '' : GS_V_Master; } },
  { file: 'Materials', ok: function () { return typeof Materials !== 'undefined'; }, v: function () { return typeof GS_V_Materials === 'undefined' ? '' : GS_V_Materials; } },
  { file: 'Oversight', ok: function () { return typeof Restore !== 'undefined' && typeof Dashboard !== 'undefined' && typeof Trial !== 'undefined'; }, v: function () { return typeof GS_V_Oversight === 'undefined' ? '' : GS_V_Oversight; } },
  { file: 'Export', ok: function () { return typeof Exporter !== 'undefined'; }, v: function () { return typeof GS_V_Export === 'undefined' ? '' : GS_V_Export; } },
  { file: 'Notify', ok: function () { return typeof Notify !== 'undefined'; }, v: function () { return typeof GS_V_Notify === 'undefined' ? '' : GS_V_Notify; } },
  { file: 'Shares', ok: function () { return typeof Shares !== 'undefined'; }, v: function () { return typeof GS_V_Shares === 'undefined' ? '' : GS_V_Shares; } },
  { file: 'Jobs', ok: function () { return typeof Jobs !== 'undefined'; }, v: function () { return typeof GS_V_Jobs === 'undefined' ? '' : GS_V_Jobs; } },
  { file: 'SelfTest', ok: function () { return typeof SelfTest !== 'undefined'; }, v: function () { return typeof GS_V_SelfTest === 'undefined' ? '' : GS_V_SelfTest; } },
  { file: 'Setup', ok: function () { return typeof setup === 'function' && typeof Setup !== 'undefined'; }, v: function () { return typeof GS_V_Setup === 'undefined' ? '' : GS_V_Setup; } },
  { file: 'Code', ok: function () { return typeof doGet === 'function' && typeof api === 'function'; }, v: function () { return typeof GS_V_Code === 'undefined' ? '' : GS_V_Code; } }
];

/** サーバーのファイルが欠けているときに画面に出すエラー（Page.error が項目ごとに表示する） */
function gsFilesError_(lost) {
  var e = new AppError('アプリのファイル（.gs）が足りないか、前の版のままです。\n' + lost.map(function (n) { return '・' + n + '.gs'; }).join('\n'), 'PARTS');
  e.lead = 'アプリのファイル（.gs）が足りないか、前の版のままです。';
  e.items = lost.map(function (n) {
    return { head: n + '.gs', text: 'このファイルがないか、中身が前の版です。Apps Script に「' + n + '」という名前のスクリプトを作り、配布されたファイルの中身を最初の行から最後の行まで貼り付けてください' };
  });
  e.hint = '管理者でない方は、この画面を管理者にお知らせください。\n' +
    '管理者の方へ：配布されたファイルをすべて同じ版にそろえて貼り付け直してください。' +
    'そのあと「デプロイ」→「デプロイを管理」→ 編集（鉛筆）→ バージョン「新バージョン」→「デプロイ」で更新します。';
  return e;
}

/**
 * 欠けている・前の版のままのサーバーのファイル（名前の一覧）。
 * そろえる版は、いちばん多くのファイルがそろっている版（同じ数なら APP_VERSION）。
 * Config.gs だけが前の版のとき、ほかのファイルをすべて「前の版」と言わずに Config だけを名指しするため
 */
function missingGsFiles_() {
  var vers = GS_FILES.map(function (f) {
    try { return f.ok() ? String(f.v() || '') : ''; } catch (e) { return ''; }
  });
  var app = typeof APP_VERSION === 'undefined' ? '' : String(APP_VERSION);
  var count = {};
  vers.forEach(function (v) { if (v) count[v] = (count[v] || 0) + 1; });
  var want = app;
  Object.keys(count).forEach(function (v) { if (count[v] > (count[want] || 0)) want = v; });
  var out = GS_FILES.filter(function (f, i) { return vers[i] !== want; }).map(function (f) { return f.file; });
  if (app !== want && out.indexOf('Config') < 0) out.unshift('Config');
  return out;
}

/** 画面の組み立て */
var Page = (function () {
  function url() {
    try { return ScriptApp.getService().getUrl() || ''; } catch (e) { return ''; }
  }

  function output(t, title) {
    return t.evaluate()
      .setTitle(title || APP_NAME)
      .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }

  function publicFacilities() {
    return Db.all('facilities').filter(function (f) { return !f.deleted && f.active !== false; })
      .sort(function (a, b) { return (a.order || 999) - (b.order || 999); })
      .map(function (f) { return { id: f.id, name: f.name }; });
  }

  /** 画面を開いたときに最初に渡す情報 */
  function boot(ctx) {
    var facs = Db.all('facilities').filter(function (f) { return !f.deleted && ctx.facilities.indexOf(f.id) >= 0; })
      .sort(function (a, b) { return (a.order || 999) - (b.order || 999); });
    var fids = facs.map(function (f) { return f.id; });
    var classes = Db.all('classes').filter(function (c) { return !c.deleted && c.active !== false && fids.indexOf(c.facilityId) >= 0; })
      .sort(function (a, b) { return (a.order || 999) - (b.order || 999); });
    var docTypes = {};
    Object.keys(DOC_TYPES).forEach(function (k) {
      var d = DOC_TYPES[k];
      docTypes[k] = { label: d.label, perClass: d.perClass, dateKey: d.dateKey, printStyle: d.printStyle, fields: d.fields,
        view: d.view || 'facility', audience: d.audience || 'staff', stages: d.stages || [] };
    });
    var s = Settings.all();
    return {
      state: 'ok',
      app: { name: APP_NAME, version: APP_VERSION, url: url(), corpName: s.corpName || '' },
      user: {
        email: ctx.email, name: ctx.name, role: ctx.role, roleLabel: ctx.roleLabel, facilityId: ctx.facilityId,
        classIds: ctx.classIds, facilities: ctx.facilities, auditor: ctx.auditor, can: ctx.can, prefs: ctx.prefs,
        // 記録を扱える範囲（WS-B：Access.summary。書類をつくる入口がカードを灰色にするのに使う）
        title: ctx.title, shared: ctx.shared, access: Access.summary(ctx)
      },
      facilities: facs.map(function (f) { return { id: f.id, name: f.name, kind: f.kind, director: f.director, tel: f.tel, address: f.address }; }),
      // 共有の端末（クラスのiPadなど）の記入者の候補：この園の職員の名前（名前だけ。登録の名前で選ぶと、確認のときに本人を見分けられる。見直し1）
      writers: ctx.shared ? safe(function () { return Approval.staffNames(ctx.facilities); }, []) : [],
      classes: classes.map(function (c) { return { id: c.id, facilityId: c.facilityId, name: c.name, age: c.age, count: c.count }; }),
      templates: Templates.visible(ctx).map(function (t) { return Templates.withDefaults(t); }),
      builtins: Object.keys(DOC_TYPES).map(function (k) { return Templates.builtin(k); }),
      docTypes: docTypes,
      roles: ROLE_DEFS,
      statuses: STATUS_DEFS,
      materialCategories: Materials.CATEGORIES,
      papers: PAPERS,
      settings: {
        aiReady: Ai.hasKey(), useAudioAI: Settings.bool('useAudioAI'), maskNames: Settings.bool('maskNames'),
        // AIに送るもの（WS-C。spec 1.3）：写真・PDFを「AIで読む」・資料の「AIで要約して保存」・名簿の読み取りを出すか
        aiFiles: Ai.filesAllowed(), aiSummary: Settings.bool('aiSummary'), aiRoster: Settings.bool('aiRoster'),
        consultNotice: s.consultNotice || '',
        modelIssues: ctx.can.settings ? safe(function () { return Models.currentIssues().length; }, 0) : 0,
        aiPolicy: Ai.policyText()
      },
      counts: Records.counts(ctx),
      exportIssues: Exporter.issueCount(ctx),
      setup: ctx.role === 'admin' ? AppSettings.checklistAll() : null,
      // 管理者に1回だけ出すお知らせ（v6 への更新で変わったこと。消したものは表示設定 prefs.banners に残す。WS-B）
      banners: ctx.role === 'admin' ? AppSettings.banners(ctx) : [],
      today: U.today(),
      // サーバーの時刻（画面の時計がずれていないか・日付が変わったかを、画面で確かめるため）
      nowMs: Date.now(),
      // 更新中（v6への更新など）の進み具合。画面は「読むだけ」の知らせを出す（なければ null）
      maintenance: Setup.maintenance(true)
    };
  }

  function app() {
    var data;
    try {
      data = boot(Auth.context());
    } catch (e) {
      var code = e && e.code;
      if (code === 'NOT_REGISTERED' || code === 'PENDING' || code === 'STOPPED') {
        data = { state: 'register', code: code, message: e.message, email: Auth.email(), facilities: safe(publicFacilities, []), app: { name: APP_NAME, url: url() } };
      } else if (code === 'NO_LOGIN') {
        data = { state: 'nologin', message: e.message, app: { name: APP_NAME, url: url() } };
      } else if (code === 'NO_DB') {
        data = { state: 'setup', message: e.message, app: { name: APP_NAME, url: url() } };
      } else {
        throw e;
      }
    }
    // 画面の部品を確かめる。ページがこわれるもの（タグの閉じ忘れなど）は開く前にファイル名を伝え、
    // それ以外（目印がない・2回ある）は開いたうえで管理者に知らせる
    var parts = typeof Parts !== 'undefined' ? Parts.check() : { fatal: [], warn: [] };
    if (parts.fatal.length) throw Parts.error(parts.fatal);
    var t = HtmlService.createTemplateFromFile('index');
    t.bootJson = U.safeJsonForHtml(data);
    t.partsJson = U.safeJsonForHtml(typeof Parts !== 'undefined' ? Parts.scriptNames() : []);
    t.partsWarnJson = U.safeJsonForHtml(parts.warn);
    if (typeof Parts === 'undefined') return output(t);
    // index.html 自体が途中で切れていないかも、組み立てたページで確かめる
    var out;
    try { out = output(t); } catch (e) {
      throw Parts.error([{ name: 'index', problem: 'ページを組み立てられませんでした（' + (e && e.message || e) + '）。最後まで入っていないかもしれません' }]);
    }
    var pg = Parts.pageProblem(out.getContent());
    if (pg.fatal) throw Parts.error([pg.fatal]);
    if (pg.warn) { // 知らせるだけのもの：注意を足して組み立て直す
      parts.warn.push(pg.warn);
      t.partsWarnJson = U.safeJsonForHtml(parts.warn);
      out = output(t);
    }
    return out;
  }

  function safe(fn, fallback) {
    try { return fn(); } catch (e) { return fallback; }
  }

  function error(err) {
    var msg = err && err.message ? err.message : String(err);
    var hint = (err && err.hint) || (/is not defined|が定義されていません/.test(msg)
      ? 'アプリのファイルの一部が前の版のままかもしれません。管理者の方は、配布されたファイルをすべて同じ版にそろえて貼り付け直してください（管理者でない方は、この画面を管理者にお知らせください）。'
      : 'しばらくしてから開き直してください。続くときは、管理者にこの画面をお知らせください。');
    var html_ = function (t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>'); };
    console.error(err && err.stack || err);
    // アプリと同じ「クレヨンのノート」の見た目。ほかのファイルに頼らず、この画面だけで表示できるようにしている
    var html = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Hachi+Maru+Pop&family=Zen+Maru+Gothic:wght@500;700&display=swap">' +
      "<style>body{margin:0;color:#33251B;font-family:\"Zen Maru Gothic\",\"Hiragino Maru Gothic ProN\",sans-serif;background-color:#FFF8EC;background-image:url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='480' height='480' viewBox='0 0 480 480'%3E%3Cg fill='none' stroke='%238A6A4C' stroke-width='1.7' stroke-linecap='round' stroke-linejoin='round' opacity='0.34'%3E%3Cpath d='M60 46l6 13 14 1-11 9 4 14-13-8-12 8 4-14-11-9 14-1z'/%3E%3Cpath d='M360 74c-8-12-26-4-18 10l18 16 18-16c8-14-10-22-18-10z'/%3E%3Cpath d='M222 214c0-6 8-6 8 0s-12 10-14 0 10-16 20-10 10 22-4 26-26-4-26-18'/%3E%3Cpath d='M96 326c6-8 16-8 22 0M94 314v.1M120 314v.1M86 326a21 21 0 1 0 42 0a21 21 0 1 0-42 0'/%3E%3Cpath d='M402 300l10 10M412 300l-10 10M407 296v18M398 305h18'/%3E%3Cpath d='M286 410c6-14 20-14 26 0M282 410h34M290 410l-6 10M308 410l6 10M288 420a4 4 0 1 0 1 0M310 420a4 4 0 1 0 1 0'/%3E%3Cpath d='M160 120q10-12 20 0t20 0'/%3E%3Cpath d='M420 172c-10 0-14-10-6-14 0-10 14-12 18-4 8-4 16 4 10 12 6 6-2 12-8 8-4 6-14 4-14-2z'/%3E%3Cpath d='M30 430v-26l14 6-14 6'/%3E%3Cpath d='M190 448a10 10 0 1 0 20 0a10 10 0 1 0-20 0M200 438v-6M200 464v-6M190 448h-6M216 448h-6'/%3E%3C/g%3E%3C/svg%3E\"),url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='260' height='260'%3E%3Cg fill='%239A7552'%3E%3Ccircle cx='0' cy='150.4' r='0.5' opacity='0.11'/%3E%3Ccircle cx='102.2' cy='163.2' r='0.9' opacity='0.07'/%3E%3Ccircle cx='39.4' cy='56.2' r='0.9' opacity='0.08'/%3E%3Ccircle cx='252.6' cy='107.9' r='1' opacity='0.09'/%3E%3Ccircle cx='14' cy='24' r='0.9' opacity='0.14'/%3E%3Ccircle cx='2.6' cy='62.7' r='0.5' opacity='0.07'/%3E%3Ccircle cx='40' cy='84' r='0.5' opacity='0.14'/%3E%3Ccircle cx='257.9' cy='107.7' r='1.2' opacity='0.07'/%3E%3Ccircle cx='38.9' cy='148.1' r='1.1' opacity='0.15'/%3E%3Ccircle cx='153.8' cy='20' r='1.2' opacity='0.09'/%3E%3Ccircle cx='250.8' cy='205.6' r='1' opacity='0.05'/%3E%3Ccircle cx='212.7' cy='226.8' r='0.9' opacity='0.12'/%3E%3Ccircle cx='70.9' cy='61.6' r='0.6' opacity='0.13'/%3E%3Ccircle cx='221.9' cy='77.7' r='0.7' opacity='0.16'/%3E%3Ccircle cx='217.9' cy='200.7' r='1.2' opacity='0.13'/%3E%3Ccircle cx='222.5' cy='14.1' r='0.6' opacity='0.14'/%3E%3Ccircle cx='218.3' cy='241.2' r='0.6' opacity='0.06'/%3E%3Ccircle cx='97' cy='230.1' r='0.4' opacity='0.12'/%3E%3Ccircle cx='84.5' cy='251.1' r='0.7' opacity='0.11'/%3E%3Ccircle cx='75.9' cy='156.3' r='0.5' opacity='0.08'/%3E%3Ccircle cx='242.8' cy='131.1' r='0.6' opacity='0.08'/%3E%3Ccircle cx='108.9' cy='144.2' r='1.2' opacity='0.13'/%3E%3Ccircle cx='258.3' cy='172.3' r='1.1' opacity='0.12'/%3E%3Ccircle cx='55.2' cy='41.4' r='0.5' opacity='0.07'/%3E%3Ccircle cx='245.7' cy='25.5' r='0.6' opacity='0.16'/%3E%3Ccircle cx='116.4' cy='159.9' r='0.8' opacity='0.07'/%3E%3Ccircle cx='219.6' cy='223.6' r='1' opacity='0.09'/%3E%3Ccircle cx='107.5' cy='255.3' r='0.8' opacity='0.16'/%3E%3Ccircle cx='170.3' cy='179.1' r='0.8' opacity='0.06'/%3E%3Ccircle cx='238.5' cy='143.8' r='0.9' opacity='0.11'/%3E%3Ccircle cx='23.9' cy='76.7' r='0.4' opacity='0.16'/%3E%3Ccircle cx='83.9' cy='134.6' r='0.6' opacity='0.15'/%3E%3Ccircle cx='44.4' cy='210.7' r='1' opacity='0.14'/%3E%3Ccircle cx='209' cy='45.8' r='1' opacity='0.12'/%3E%3Ccircle cx='259.2' cy='200.3' r='0.4' opacity='0.07'/%3E%3Ccircle cx='21.1' cy='120.9' r='1' opacity='0.14'/%3E%3Ccircle cx='207.9' cy='235.4' r='1' opacity='0.14'/%3E%3Ccircle cx='6.6' cy='224.2' r='0.9' opacity='0.11'/%3E%3Ccircle cx='133.2' cy='103.2' r='1.1' opacity='0.11'/%3E%3Ccircle cx='135.3' cy='211.9' r='0.8' opacity='0.12'/%3E%3Ccircle cx='253.3' cy='186.5' r='1' opacity='0.10'/%3E%3Ccircle cx='88.5' cy='213.2' r='0.5' opacity='0.13'/%3E%3Ccircle cx='96.2' cy='240.2' r='0.9' opacity='0.12'/%3E%3Ccircle cx='27.6' cy='246.1' r='1.2' opacity='0.09'/%3E%3Ccircle cx='9.5' cy='161.5' r='0.8' opacity='0.10'/%3E%3Ccircle cx='50.5' cy='111.2' r='1' opacity='0.07'/%3E%3Ccircle cx='213.1' cy='151.6' r='0.5' opacity='0.15'/%3E%3Ccircle cx='0.4' cy='85.9' r='1' opacity='0.06'/%3E%3Ccircle cx='53.2' cy='210.8' r='0.5' opacity='0.11'/%3E%3Ccircle cx='108.3' cy='154.1' r='0.6' opacity='0.15'/%3E%3Ccircle cx='69.6' cy='110.9' r='1.2' opacity='0.10'/%3E%3Ccircle cx='56' cy='122.7' r='0.8' opacity='0.07'/%3E%3Ccircle cx='62.7' cy='251.8' r='1.2' opacity='0.11'/%3E%3Ccircle cx='72.9' cy='196.8' r='0.8' opacity='0.11'/%3E%3Ccircle cx='158.2' cy='124.4' r='1.2' opacity='0.08'/%3E%3Ccircle cx='164.4' cy='78' r='0.9' opacity='0.14'/%3E%3Ccircle cx='145.9' cy='225.5' r='0.4' opacity='0.07'/%3E%3Ccircle cx='102.6' cy='259.9' r='0.8' opacity='0.12'/%3E%3Ccircle cx='137.1' cy='174.3' r='0.8' opacity='0.15'/%3E%3Ccircle cx='152.5' cy='91.6' r='1.1' opacity='0.07'/%3E%3Ccircle cx='150.3' cy='71.9' r='0.9' opacity='0.12'/%3E%3Ccircle cx='99.3' cy='139.9' r='1.3' opacity='0.14'/%3E%3Ccircle cx='147.1' cy='103' r='0.4' opacity='0.05'/%3E%3Ccircle cx='72.9' cy='189.3' r='1.1' opacity='0.05'/%3E%3Ccircle cx='49.4' cy='43.4' r='0.8' opacity='0.05'/%3E%3Ccircle cx='131.8' cy='245.6' r='0.5' opacity='0.16'/%3E%3Ccircle cx='43.7' cy='144.3' r='0.9' opacity='0.11'/%3E%3Ccircle cx='252.9' cy='173.1' r='0.8' opacity='0.09'/%3E%3Ccircle cx='176.3' cy='59.9' r='0.7' opacity='0.09'/%3E%3Ccircle cx='83.8' cy='105.7' r='0.5' opacity='0.09'/%3E%3Ccircle cx='85.2' cy='35.3' r='0.7' opacity='0.14'/%3E%3Ccircle cx='241.4' cy='217.5' r='1' opacity='0.14'/%3E%3Ccircle cx='55.2' cy='31.9' r='1.2' opacity='0.15'/%3E%3Ccircle cx='222.4' cy='22.4' r='1.1' opacity='0.07'/%3E%3Ccircle cx='164.6' cy='160.3' r='0.7' opacity='0.11'/%3E%3Ccircle cx='92.3' cy='9.2' r='0.4' opacity='0.12'/%3E%3Ccircle cx='176.1' cy='46.4' r='1.1' opacity='0.14'/%3E%3Ccircle cx='103.5' cy='106.4' r='0.5' opacity='0.08'/%3E%3Ccircle cx='168.2' cy='14.5' r='1.3' opacity='0.10'/%3E%3Ccircle cx='186.3' cy='244.5' r='1.1' opacity='0.09'/%3E%3Ccircle cx='197.4' cy='177.3' r='1.2' opacity='0.14'/%3E%3Ccircle cx='162.2' cy='89.1' r='1.1' opacity='0.06'/%3E%3Ccircle cx='56.4' cy='44.2' r='0.5' opacity='0.10'/%3E%3Ccircle cx='186.2' cy='94.2' r='1' opacity='0.12'/%3E%3Ccircle cx='91.4' cy='244.2' r='0.8' opacity='0.06'/%3E%3Ccircle cx='16' cy='29.9' r='0.6' opacity='0.13'/%3E%3Ccircle cx='168.8' cy='87.6' r='0.9' opacity='0.08'/%3E%3Ccircle cx='223.3' cy='136.6' r='0.6' opacity='0.15'/%3E%3Ccircle cx='213.7' cy='69.6' r='1.2' opacity='0.14'/%3E%3Ccircle cx='10.7' cy='32.7' r='0.9' opacity='0.08'/%3E%3Ccircle cx='247.2' cy='46.6' r='0.7' opacity='0.13'/%3E%3Ccircle cx='143.9' cy='3.7' r='0.6' opacity='0.12'/%3E%3Ccircle cx='249.8' cy='33.2' r='0.7' opacity='0.10'/%3E%3Ccircle cx='209.4' cy='68.9' r='1.2' opacity='0.10'/%3E%3Ccircle cx='128.4' cy='62.3' r='1.3' opacity='0.05'/%3E%3Ccircle cx='233.6' cy='90.5' r='0.7' opacity='0.06'/%3E%3Ccircle cx='14.1' cy='13.3' r='1.3' opacity='0.16'/%3E%3Ccircle cx='248.8' cy='218.3' r='0.8' opacity='0.16'/%3E%3Ccircle cx='61.6' cy='19.8' r='0.4' opacity='0.07'/%3E%3Ccircle cx='208.6' cy='137.4' r='1' opacity='0.11'/%3E%3Ccircle cx='163.6' cy='135.8' r='1.2' opacity='0.11'/%3E%3Ccircle cx='120.6' cy='94.5' r='1.1' opacity='0.10'/%3E%3Ccircle cx='60.6' cy='187.7' r='0.5' opacity='0.08'/%3E%3Ccircle cx='65.4' cy='80.7' r='1' opacity='0.12'/%3E%3Ccircle cx='220.4' cy='240.1' r='1' opacity='0.11'/%3E%3Ccircle cx='157.9' cy='190.7' r='0.8' opacity='0.08'/%3E%3Ccircle cx='93' cy='209' r='0.8' opacity='0.05'/%3E%3Ccircle cx='90.4' cy='242.7' r='0.6' opacity='0.16'/%3E%3Ccircle cx='179.3' cy='219.1' r='0.9' opacity='0.05'/%3E%3Ccircle cx='71.3' cy='91.6' r='0.9' opacity='0.15'/%3E%3C/g%3E%3Cg fill='none' stroke='%239A7552' stroke-width='.8'%3E%3Cpath d='M228.5 216.9q2.9 6.1 6.4 9' opacity='.1'/%3E%3Cpath d='M108.8 106.8q-4.9 2.9 -10.8 2.1' opacity='.1'/%3E%3Cpath d='M170.1 64.8q1.1 6.9 2.3 10.7' opacity='.1'/%3E%3Cpath d='M92.4 72.8q-5 1.6 -11 -0.8' opacity='.1'/%3E%3Cpath d='M158.6 112.1q-1 6.9 -2.3 10.8' opacity='.1'/%3E%3Cpath d='M14.3 172.8q3.9 5.1 8.6 6.9' opacity='.1'/%3E%3Cpath d='M4.6 23q0.2 -3 0.5 -11' opacity='.1'/%3E%3Cpath d='M193.7 233.8q3.5 5.6 7.7 7.9' opacity='.1'/%3E%3Cpath d='M84.6 105.6q2.6 6.3 5.7 9.4' opacity='.1'/%3E%3Cpath d='M246.5 99.7q-5 1.5 -11 -1' opacity='.1'/%3E%3Cpath d='M91 140.9q4.5 4.2 9.9 4.9' opacity='.1'/%3E%3Cpath d='M27.9 48.1q2 6.6 4.5 10' opacity='.1'/%3E%3Cpath d='M247.5 62.2q-5 1.9 -11 -0.3' opacity='.1'/%3E%3Cpath d='M8.6 120.9q-2.1 -2.5 -4.7 -10' opacity='.1'/%3E%3Cpath d='M88.9 241.1q4.5 -0.1 10 -4.6' opacity='.1'/%3E%3Cpath d='M58.3 52.1q5 2.1 11 0.1' opacity='.1'/%3E%3C/g%3E%3C/svg%3E\");background-size:480px 480px,260px 260px}.wrap{max-width:560px;margin:40px auto;padding:0 16px}.bar{height:14px;margin:0 8px 22px;background:url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='240' height='14'%3E%3Cg fill='none' stroke-linecap='round'%3E%3Cpath d='M-6 3q15-2.6 30 0t30 0 30 0 30 0 30 0 30 0 30 0 30 0 30 0' stroke='%23E8473B' stroke-width='2.1' stroke-dasharray='40 2 60 1.4'/%3E%3Cpath d='M-6 5.1q15-2.8000000000000003 30 0t30 0 30 0 30 0 30 0 30 0 30 0 30 0 30 0' stroke='%23F5902A' stroke-width='2.1' stroke-dasharray='47 2 55 1.4'/%3E%3Cpath d='M-6 7.2q15-3 30 0t30 0 30 0 30 0 30 0 30 0 30 0 30 0 30 0' stroke='%23F2B61F' stroke-width='2.1' stroke-dasharray='54 2 50 1.4'/%3E%3Cpath d='M-6 9.3q15-3.2 30 0t30 0 30 0 30 0 30 0 30 0 30 0 30 0 30 0' stroke='%235DB548' stroke-width='2.1' stroke-dasharray='61 2 45 1.4'/%3E%3Cpath d='M-6 11.4q15-3.4000000000000004 30 0t30 0 30 0 30 0 30 0 30 0 30 0 30 0 30 0' stroke='%2345A3E6' stroke-width='2.1' stroke-dasharray='68 2 40 1.4'/%3E%3C/g%3E%3C/svg%3E\") left center/240px 14px repeat-x}.card{position:relative;background:#FFFDF8;border:2.5px solid #3B2A1F;border-radius:18px;box-shadow:4px 5px 0 rgba(59,42,31,.16);padding:22px 96px 18px 22px;line-height:1.8}.card::after{content:\"\";position:absolute;right:10px;top:12px;width:74px;height:78px;background:url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='12 14 96 100'%3E%3Cdefs%3E%3Cpattern id='tooth' width='9' height='9' patternUnits='userSpaceOnUse'%3E%3Ccircle cx='1.5' cy='2' r='.6' fill='%23fff'/%3E%3Ccircle cx='6' cy='1' r='.45' fill='%23fff'/%3E%3Ccircle cx='4.2' cy='5.6' r='.65' fill='%23fff'/%3E%3Ccircle cx='8' cy='7.4' r='.5' fill='%23fff'/%3E%3Ccircle cx='1' cy='7.8' r='.4' fill='%23fff'/%3E%3C/pattern%3E%3Cpattern id='gingham' width='5' height='5' patternUnits='userSpaceOnUse'%3E%3Crect width='5' height='2.2' fill='%23fff' opacity='.45'/%3E%3Crect width='2.2' height='5' fill='%23fff' opacity='.45'/%3E%3C/pattern%3E%3C/defs%3E%3Cg%3E%3Cellipse cx='60' cy='108' rx='22' ry='3.6' fill='%233B2A1F' opacity='.12'/%3E%3Cpath d='M47 100l-2 5M51 100v6M55 100l2 5M65 100l-2 5M69 100v6M73 100l2 5' stroke='%23F5902A' stroke-width='2.6' stroke-linecap='round'/%3E%3Cpath d='M37 42L32 24L49 35Z' fill='%2362B3EE' stroke='%233B2A1F' stroke-width='1.9' stroke-linejoin='round'/%3E%3Cpath d='M83 42L88 24L71 35Z' fill='%2362B3EE' stroke='%233B2A1F' stroke-width='1.9' stroke-linejoin='round'/%3E%3CclipPath id='hob'%3E%3Cpath d='M90 66C90 70 89 74 88 77C87 81 85 84 83 87C80 90 78 92 75 94C72 96 69 98 65 99C62 99 58 99 55 99C51 98 48 97 45 95C42 93 39 90 37 87C35 85 33 81 32 77C31 74 30 70 30 66C30 62 32 58 33 55C34 51 36 48 38 45C41 42 43 40 46 38C49 36 52 34 55 34C58 33 62 33 65 33C68 34 71 35 74 37C77 39 80 42 82 45C84 47 86 51 88 55C89 58 90 62 90 66Z'/%3E%3C/clipPath%3E%3Cpath d='M90 66C90 70 89 74 88 77C87 81 85 84 83 87C80 90 78 92 75 94C72 96 69 98 65 99C62 99 58 99 55 99C51 98 48 97 45 95C42 93 39 90 37 87C35 85 33 81 32 77C31 74 30 70 30 66C30 62 32 58 33 55C34 51 36 48 38 45C41 42 43 40 46 38C49 36 52 34 55 34C58 33 62 33 65 33C68 34 71 35 74 37C77 39 80 42 82 45C84 47 86 51 88 55C89 58 90 62 90 66Z' fill='%23D7ECFD'/%3E%3Cg clip-path='url(%23hob)'%3E%3Cpath d='M56 33l-22 15-1 6 31-21 1 4-34 24 0 5 42-31 0 5-43 30 5 1 44-31 1 4-47 33 2 4 49-35 2 3-50 36 4 2 44-31 3 1-47 34 8 0 39-28 3 3-39 28 2 4 37-27-1 7-31 22 10-2 16-11' fill='none' stroke='%2362B3EE' stroke-width='3' stroke-linecap='round' stroke-linejoin='round' opacity='0.85'/%3E%3Cpath d='M82 48l-21-11-8 2 33 17-1 6-35-18-8 2 43 23-4 5-40-20-1 6 37 19-5 5-31-17-1 6 29 16-7 3-21-11' fill='none' stroke='%232F78BF' stroke-width='1.4' stroke-linecap='round' opacity='.55'/%3E%3Cpath d='M90 66C90 70 89 74 88 77C87 81 85 84 83 87C80 90 78 92 75 94C72 96 69 98 65 99C62 99 58 99 55 99C51 98 48 97 45 95C42 93 39 90 37 87C35 85 33 81 32 77C31 74 30 70 30 66C30 62 32 58 33 55C34 51 36 48 38 45C41 42 43 40 46 38C49 36 52 34 55 34C58 33 62 33 65 33C68 34 71 35 74 37C77 39 80 42 82 45C84 47 86 51 88 55C89 58 90 62 90 66Z' fill='url(%23tooth)' opacity='.55'/%3E%3C/g%3E%3Cpath d='M90 66C90 70 89 74 88 77C87 81 85 84 83 87C80 90 78 92 75 94C72 96 69 98 65 99C62 99 58 99 55 99C51 98 48 97 45 95C42 93 39 90 37 87C35 85 33 81 32 77C31 74 30 70 30 66C30 62 32 58 33 55C34 51 36 48 38 45C41 42 43 40 46 38C49 36 52 34 55 34C58 33 62 33 65 33C68 34 71 35 74 37C77 39 80 42 82 45C84 47 86 51 88 55C89 58 90 62 90 66Z' fill='none' style='stroke:%233B2A1F' stroke-width='2.2' stroke-linejoin='round'/%3E%3Cpath d='M45 95C43 94 39 90 37 87C35 84 33 81 32 77C31 74 31 70 31 67C31 63 32 59 33 55C34 51 36 47 38 44C40 42 43 40 46 38C49 36 52 34 55 33C58 32 62 33 65 33C69 34 71 35 74 37C77 38 80 41 82 44C85 47 86 51 87 55C88 59 90 62 90 66C90 69 89 74 88 77C86 81 85 84 83 87C81 90 77 92 74 94C72 96 69 98 66 99C62 100 59 100 55 100C51 99 47 98 44 96C41 94 39 91 37 88C35 85 33 79 32 77' fill='none' style='stroke:%233B2A1F' stroke-width='1' stroke-linecap='round' opacity='.5'/%3E%3Cpath d='M88 50l-1 4-1 0 2 0 3 3-2 4-1 0 2 0 2 4-2 4-2 0 2 0 1 4-2 4-3 0 2 0 1 3' fill='none' stroke='%232F78BF' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round' opacity='.9'/%3E%3Cpath d='M35 80l-3 0-2-3 1-4 2 0-2 0-3-4 2-4 2 0-1 0-2-4 2-3 2 0-1 0-1-4 2-4 3 0' fill='none' stroke='%232F78BF' stroke-width='1.5' stroke-linecap='round' opacity='.9'/%3E%3Cellipse cx='60' cy='83' rx='17' ry='16' fill='%23FFF5DE' stroke='%233B2A1F' stroke-width='1.4'/%3E%3Cpath d='M51 78l2 2.4 2-2.4M58 78l2 2.4 2-2.4M65 78l2 2.4 2-2.4M54.5 85l2 2.4 2-2.4M61.5 85l2 2.4 2-2.4M58 92l2 2.4 2-2.4' stroke='%23D9A86C' stroke-width='1.4' fill='none' stroke-linecap='round' stroke-linejoin='round'/%3E%3Ccircle cx='46.5' cy='57' r='10' fill='%23fff'/%3E%3Ccircle cx='73' cy='56.5' r='11.6' fill='%23fff'/%3E%3Cg style='opacity:1'%3E%3Cellipse cx='47' cy='58' rx='3' ry='4' fill='%233B2A1F'/%3E%3Ccircle cx='48' cy='57' r='1' fill='%23fff'/%3E%3Cellipse cx='73' cy='57.5' rx='3' ry='4' fill='%233B2A1F'/%3E%3Ccircle cx='74' cy='56' r='1' fill='%23fff'/%3E%3C/g%3E%3Cg style='opacity:0'%3E%3Cpath d='M44 59Q47 54 50 59' fill='none' stroke='%233B2A1F' stroke-width='2.3' stroke-linecap='round'/%3E%3Cpath d='M69 59Q73 53 77 59' fill='none' stroke='%233B2A1F' stroke-width='2.3' stroke-linecap='round'/%3E%3C/g%3E%3Cg style='opacity:0'%3E%3Cpath d='M44 57Q47 61 50 57' fill='none' stroke='%233B2A1F' stroke-width='2.1' stroke-linecap='round'/%3E%3Cpath d='M69 57Q73 61 77 57' fill='none' stroke='%233B2A1F' stroke-width='2.1' stroke-linecap='round'/%3E%3C/g%3E%3Ccircle cx='46.5' cy='57' r='10' fill='none' stroke='%23E8473B' stroke-width='2.8'/%3E%3Ccircle cx='73' cy='56.5' r='11.6' fill='none' stroke='%23E8473B' stroke-width='2.8'/%3E%3Ccircle cx='46.5' cy='57' r='11.6' fill='none' stroke='%233B2A1F' stroke-width='.9' opacity='.55'/%3E%3Ccircle cx='73' cy='56.5' r='13.2' fill='none' stroke='%233B2A1F' stroke-width='.9' opacity='.55'/%3E%3Cpath d='M56.6 55.4q2.8-3 4.8 0' stroke='%23E8473B' stroke-width='2.4' fill='none' stroke-linecap='round'/%3E%3Cpath d='M67 49l2.5-2.5' stroke='%23fff' stroke-width='1.6' stroke-linecap='round'/%3E%3Cpath d='M56.4 66.4L60 72.4 63.6 66.4Q60 64.4 56.4 66.4Z' fill='%23F5902A' stroke='%233B2A1F' stroke-width='1.5' stroke-linejoin='round'/%3E%3Cpath d='M37 69l-2 3 1 1 3-5 2 1-3 5 2 0 3-4' fill='none' stroke='%23FF8FB1' stroke-width='1.25' stroke-linecap='round' opacity='.9'/%3E%3Cpath d='M79 68l-2 3 1 1 4-4 1 0-3 5 2 0 3-4 1 2-1 1' fill='none' stroke='%23FF8FB1' stroke-width='1.25' stroke-linecap='round' opacity='.9'/%3E%3Cg style='opacity:1'%3E%3Cpath d='M32 60C24 70 26 84 36 88C36 78 36 68 32 60Z' fill='%2362B3EE' stroke='%233B2A1F' stroke-width='1.8' stroke-linejoin='round'/%3E%3Cpath d='M32 60C24 70 26 84 36 88C36 78 36 68 32 60Z' fill='url(%23tooth)' opacity='.5'/%3E%3Cpath d='M88 60C96 70 94 84 84 88C84 78 84 68 88 60Z' fill='%2362B3EE' stroke='%233B2A1F' stroke-width='1.8' stroke-linejoin='round'/%3E%3Cpath d='M88 60C96 70 94 84 84 88C84 78 84 68 88 60Z' fill='url(%23tooth)' opacity='.5'/%3E%3C/g%3E%3Cg style='opacity:0'%3E%3Cpath d='M32 60C24 70 26 84 36 88C36 78 36 68 32 60Z' fill='%2362B3EE' stroke='%233B2A1F' stroke-width='1.8' stroke-linejoin='round'/%3E%3Cpath d='M32 60C24 70 26 84 36 88C36 78 36 68 32 60Z' fill='url(%23tooth)' opacity='.5'/%3E%3Cpath d='M88 62C98 56 104 44 100 36C94 42 90 50 88 62Z' fill='%2362B3EE' stroke='%233B2A1F' stroke-width='1.8' stroke-linejoin='round'/%3E%3Cpath d='M88 62C98 56 104 44 100 36C94 42 90 50 88 62Z' fill='url(%23tooth)' opacity='.5'/%3E%3Cpath d='M106 32q3 2 2 6M110 36q2 2 1 5' stroke='%233B2A1F' stroke-width='1.6' fill='none' stroke-linecap='round'/%3E%3C/g%3E%3Cg style='opacity:0'%3E%3Cpath d='M32 62C22 56 16 44 20 36C26 42 30 50 32 62Z' fill='%2362B3EE' stroke='%233B2A1F' stroke-width='1.8' stroke-linejoin='round'/%3E%3Cpath d='M32 62C22 56 16 44 20 36C26 42 30 50 32 62Z' fill='url(%23tooth)' opacity='.5'/%3E%3Cpath d='M88 62C98 56 104 44 100 36C94 42 90 50 88 62Z' fill='%2362B3EE' stroke='%233B2A1F' stroke-width='1.8' stroke-linejoin='round'/%3E%3Cpath d='M88 62C98 56 104 44 100 36C94 42 90 50 88 62Z' fill='url(%23tooth)' opacity='.5'/%3E%3C/g%3E%3Cg style='opacity:0'%3E%3Cpath d='M32 60C24 70 26 84 36 88C36 78 36 68 32 60Z' fill='%2362B3EE' stroke='%233B2A1F' stroke-width='1.8' stroke-linejoin='round'/%3E%3Cpath d='M32 60C24 70 26 84 36 88C36 78 36 68 32 60Z' fill='url(%23tooth)' opacity='.5'/%3E%3Cpath d='M93 93L84 104' stroke='%233B2A1F' stroke-width='6.4' stroke-linecap='round'/%3E%3Cpath d='M93 93L84 104' stroke='%23A9733F' stroke-width='3.6' stroke-linecap='round'/%3E%3Ccircle cx='99' cy='86' r='8.6' fill='%23E8F6FF' stroke='%233B2A1F' stroke-width='2.4'/%3E%3Cpath d='M95 82q2-2 5-2' stroke='%23fff' stroke-width='2' stroke-linecap='round' fill='none'/%3E%3Cpath d='M88 64C96 70 96 80 88 86C86 78 86 70 88 64Z' fill='%2362B3EE' stroke='%233B2A1F' stroke-width='1.8' stroke-linejoin='round'/%3E%3Cpath d='M88 64C96 70 96 80 88 86C86 78 86 70 88 64Z' fill='url(%23tooth)' opacity='.5'/%3E%3C/g%3E%3Cg style='opacity:0' transform='translate(34 24) rotate(-7)'%3E%3Cpath d='M0 18 C12 9 32 8 46 15 C42 2 24 -8 6 -8 C-2 -8 -8 -4 -10 0 C-4 2 -1 10 0 18Z' fill='%238EA2F2' stroke='%233B2A1F' stroke-width='1.9' stroke-linejoin='round'/%3E%3Cpath d='M8 13 C12 4 10 -2 6 -6M20 10.5 C22 2 18 -4 14 -7M32 10.5 C32 4 28 -2 24 -6' stroke='%23fff' stroke-width='2.6' stroke-linecap='round' opacity='.75' fill='none'/%3E%3Cpath d='M-2 19 C14 9 32 9 48 16' stroke='%23fff' stroke-width='5' stroke-linecap='round' fill='none'/%3E%3Cpath d='M-2 19 C14 9 32 9 48 16' stroke='%233B2A1F' stroke-width='1.4' stroke-linecap='round' fill='none' opacity='.6'/%3E%3Ccircle cx='-10' cy='0' r='5.2' fill='%23FFF7E0' stroke='%233B2A1F' stroke-width='1.7'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E\") center/contain no-repeat}h2{font-family:\"Hachi Maru Pop\",\"Zen Maru Gothic\",sans-serif;font-weight:400;font-size:22px;margin:0 0 8px}p{margin:0 0 8px;text-wrap:pretty;word-break:keep-all;overflow-wrap:anywhere}.m{font-weight:700}.s{color:#5A4434;font-size:15px;margin:0}.k{word-break:normal;line-break:strict}ul.k{margin:0 0 12px;padding-left:1.2em}ul.k li{margin:0 0 6px}@media (max-width:420px){.card{padding-right:22px;padding-top:84px}.card::after{left:50%;right:auto;margin-left:-37px;top:6px}}</style>" +
      '<body><div class="wrap"><div class="bar" aria-hidden="true"></div><div class="card">' +
      '<h2>開けませんでした</h2>' +
      (err && err.items
        ? '<p class="m k">' + html_(err.lead || msg) + '</p><ul class="k">' + err.items.map(function (it) {
            return '<li><b>' + html_(it.head) + '</b><br>' + html_(it.text) + '</li>';
          }).join('') + '</ul>'
        : '<p class="m">' + html_(msg) + '</p>') +
      '<p class="s' + (err && err.items ? ' k' : '') + '">' + html_(hint) + '</p></div></div></body>';
    return HtmlService.createHtmlOutput(html).setTitle(APP_NAME).setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }

  return { app: app, boot: boot, error: error, output: output, url: url, publicFacilities: publicFacilities };
})();

/** 印刷画面 */
var Print = {
  page: function (p) {
    var ctx = Auth.context();
    var data = { mode: p.mode || 'sheet', url: Page.url(), papers: PAPERS };
    // 園の控え（保護者向けの書類に確認印と確認コードをつける。WS-A）
    if (p.mode === 'archive') { data.mode = 'sheet'; data.archive = true; }
    if (p.id) {
      // 確認した版を印刷（?version=N：確認した版のシートの内容と確認印。WS-A）。開くたびに封印を確かめる（Records.get）
      var rec = p.version ? Records.version({ id: p.id, version: p.version }, ctx).record : Records.get({ id: p.id }, ctx);
      rec.template = Object.assign({}, rec.template, { fields: (rec.template.fields || []).concat(rec.orphans || []) });
      data.record = rec;
      data.facility = Records.facilityOf(rec.facilityId);   // 本部の書類は法人の名前（見直し1）
      data.className = Records.className(rec.classId);
      data.printStyle = (DOC_TYPES[rec.docType] || {}).printStyle || 'form';
      data.docLabel = (DOC_TYPES[rec.docType] || {}).label;
      data.template = rec.template;
      data.canSaveBoxes = !rec.template.builtin && (rec.template.facilityId === 'ALL' ? ctx.can.manageCorp : ctx.can.manageTemplates);
      Logs.op(ctx, '印刷画面を開く', rec.id, rec.title + '（' + data.mode + '）', rec.facilityId);
    } else if (p.template) {
      var tpl = Templates.get({ id: p.template }, ctx);
      data.template = tpl;
      data.mode = 'test';
      data.facility = Db.get('facilities', tpl.facilityId) || {};
      data.canSaveBoxes = !!tpl.canEdit;
    } else {
      throw new AppError('印刷するものが指定されていません。');
    }
    var t = HtmlService.createTemplateFromFile('print');
    t.dataJson = U.safeJsonForHtml(data, (ctx && ctx.email) || '');
    return Page.output(t, '印刷 - ' + APP_NAME);
  }
};

/** 管理者の設定 */
var AppSettings = (function () {
  function get(p, ctx) {
    Auth.assert(ctx.can.settings, '設定を変えられるのは管理者です。');
    try { Models.migrate(ctx); } catch (e) { console.warn('AIの設定の移行: ' + e); }
    var s = Settings.all();
    var out = { values: {}, defs: SETTING_DEFS, ai: Models.catalog(), dbUrl: '', folderUrl: '', appUrl: Page.url() };
    SETTING_DEFS.forEach(function (d) { out.values[d[0]] = s[d[0]]; });
    // 確認の流れは、いま効いている値を出す（v6への更新の前は、前の版の approveFlow から。Approval.routeSetting。見直し1・G4）
    Object.keys(DOC_TYPES).forEach(function (k) { out.values['approveRoute.' + k] = Approval.routeSetting(k); });
    try { out.dbUrl = Db.ss().getUrl(); } catch (e) { /* なし */ }
    try { out.folderUrl = Folders.root().getUrl(); } catch (e2) { /* なし */ }
    out.checklist = checklistAll();
    out.aiPolicyDefault = AI_POLICY_DEFAULT;
    out.aiMaskOffPolicy = AI_MASK_OFF_POLICY;   // WS-C：名前の置き換えをオフにしたときに、ルールのはじめに出る文（「AIに送るもの」の見本）
    // 運用（spec 1.6）：動作の点検の最後の結果・v6への更新の進み具合・更新中か（画面のカードは WS-B が作る）
    out.selfTest = SelfTest.last();
    out.migration = Setup.migrationState();
    out.maintenance = Setup.maintenance(true);
    out.mail = Notify.status();   // WS-A：設定の「メール」のカード（今日あと何通送れるか）
    // WS-B：休園日のカードの「今年の祝日を入れる」（U.jpHolidays。今年と来年）・今までの共有を調べたか・
    // 確認したあとにアプリの外で内容が変わった書類の数（WS-A が Setup.banner('integrity', { at, count }) で印を付ける。まだなければ null）
    var y = Number(U.today().slice(0, 4));
    out.holidays = [y, y + 1].map(function (yy) { return { year: yy, list: U.jpHolidays(yy) }; });
    out.shareScan = (function () { try { return Shares.scanState(); } catch (e) { return null; } })();
    out.integrity = integrityFlag();
    return out;
  }

  /** 確認したあとに、アプリの外で内容が変わった書類（印。WS-A が付ける）→ { at, count } / null */
  function integrityFlag() {
    var b = {};
    try { b = Setup.banners(); } catch (e) { b = {}; }
    var f = b.integrity;
    if (!f || typeof f !== 'object' || !(Number(f.count) > 0)) return null;
    return { at: U.str(f.at), count: Number(f.count) };
  }

  /** モデルの指定（'会社:モデル'）が正しいか */
  function checkModelValue(fk, v) {
    var sel = Models.parse(v);
    if (!sel) throw new AppError('モデルの指定が正しくありません（' + U.truncate(v, 60) + '）。');
    var f = Models.feature(fk);
    var m = Models.info(sel.provider, sel.model);
    if (!Models.capable(f, m)) throw new AppError('「' + f.label + '」には、' + (m.label || sel.model) + ' は使えません（' + (fk === 'transcribe' ? '音声を読めるモデル' : f.needs.length ? '写真・PDFを読めるモデル' : '文章のモデル') + 'を選んでください）。');
    return Models.format(sel.provider, sel.model);
  }

  function save(p, ctx) {
    Auth.assert(ctx.can.settings, '設定を変えられるのは管理者です。');
    var before = {}, after = {};
    var values = p.values || {};
    // 先にすべての値を確かめてそろえる（1つでも書き方がちがえば、何も保存しない。WS-B）
    var norm = {};
    SETTING_DEFS.forEach(function (d) {
      var k = d[0];
      if (values[k] === undefined) return;
      var v = U.str(values[k]);
      if (/^model\./.test(k)) v = checkModelValue(k.slice(6), v.trim());
      else if (k === 'aiDepth') v = ['fast', 'auto', 'deep'].indexOf(v.trim()) >= 0 ? v.trim() : 'auto';
      else if (B_SETTING_CHECK[k]) v = B_SETTING_CHECK[k](v, d[2]);
      norm[k] = v;
    });
    SETTING_DEFS.forEach(function (d) {
      var k = d[0];
      if (norm[k] === undefined) return;
      var v = norm[k];
      // 確認の流れ：まだ設定のシートにないときは、画面に出した値（いま効いている値）と比べ、保存したら書いておく（見直し1・G4）
      var route = /^approveRoute\./.test(k);
      var cur = route ? Approval.routeSetting(k.slice('approveRoute.'.length)) : Settings.get(k);
      if (U.str(v) !== U.str(cur) || (/^model\./.test(k) && Settings.stored(k) === undefined)) {
        before[k] = cur;
        after[k] = v;
        Settings.set(k, v);
        if (/^model\./.test(k)) Models.clearIssue(k.slice(6));
      } else if (route && Settings.stored(k) === undefined) Settings.set(k, v); // 変わっていないので、変更の記録には書かない
    });
    if (Object.keys(after).length) Logs.op(ctx, '設定を変更', '設定', JSON.stringify({ before: before, after: after }));
    var revalidated = afterSaveB(p, ctx, after);
    var res = get(p, ctx);
    if (revalidated) res.revalidated = revalidated;
    return res;
  }

  /**
   * 設定を保存したあと（WS-B）：保育者が見られる範囲（staffView）を変えたら、ドライブの共有を見直す（spec 1.4。ロックの外で20秒まで）。
   * 「残す共有」（keepShares）から消した人の残す共有（kept）は、すぐ見直す（理由のない共有は外し、ある共有はふつうの期限に戻す）。
   * p.confirm === 'accounts'：進み具合の「1人1アカウント」を、管理者が確かめた印（ACCOUNTS_CHECKED）
   */
  function afterSaveB(p, ctx, after) {
    var out = null;
    var add = function (r) {
      if (!r) return;
      out = out || { checked: 0, revoked: 0, remaining: 0, failed: 0 };
      ['checked', 'revoked', 'remaining', 'failed'].forEach(function (k) { out[k] += Number(r[k]) || 0; });
    };
    if (after.staffView !== undefined) {
      try { add(Shares.revalidateAll('保育者が見られる範囲の変更', { ctx: ctx, by: ctx.email, budgetMs: Shares.STEP_MS })); } catch (e) { console.error('共有の見直し: ' + e); }
    }
    if (after.keepShares !== undefined) {
      try { CacheService.getScriptCache().remove('db-sharing'); } catch (e2) { /* なし */ }
      try { add(Shares.releaseKept({ ctx: ctx, by: ctx.email, budgetMs: Shares.STEP_MS })); } catch (e3) { console.error('残す共有の見直し: ' + e3); }
    }
    // 外せなかった共有の知らせ（画面はシートで出す。見直し2・G2）
    if (out) out.failedText = Shares.failedText(out.failed);
    if (p.confirm === 'accounts') {
      Props.set('ACCOUNTS_CHECKED', JSON.stringify({ at: U.now(), by: ctx.email }));
      Logs.op(ctx, '1人1アカウントを確かめた', '設定', '共有アカウント ' + sharedAccounts() + '件');
    }
    return out;
  }

  /** 見える範囲・ドライブの共有・休園日の設定の値をそろえる（WS-B） */
  var B_SETTING_CHECK = {
    staffView: function (v) { return U.str(v).trim() === 'facility' ? 'facility' : 'class'; },
    hqEdit: function (v) { return U.bool(U.str(v).trim()) ? 'TRUE' : 'FALSE'; },
    shareNoCopy: function (v) { return U.bool(U.str(v).trim()) ? 'TRUE' : 'FALSE'; },
    shareDays: function (v, def) { return dayCount(v, def); },
    docShareDays: function (v, def) { return dayCount(v, def); },
    auditExportDays: function (v, def) { return dayCount(v, def); },
    memoKeepDays: function (v, def) { return dayCount(v, def); },
    closedDates: function (v) { return closedDatesValue(v); },
    keepShares: function (v) { return keepSharesValue(v); }
  };
  /**
   * 休園日：1行に1日（2026-12-29・2026/12/29・2026年12月29日。うしろにメモを書いてよい）。日付の読めない行があれば、どの行かを伝えて保存しない。
   * 日付は 2026-12-29 の形にそろえ、日付の順に並べる（同じ日は1つに）
   */
  function closedDatesValue(v) {
    var re = /^\s*(\d{4})\s*[-\/.年]\s*(\d{1,2})\s*[-\/.月]\s*(\d{1,2})\s*日?\s*(.*)$/;
    var seen = {}, rows = [], bad = [];
    U.str(v).replace(/[０-９／－]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); }).split(/\r?\n/).forEach(function (line, i) {
      if (!line.trim()) return;
      var m = re.exec(line);
      var iso = m ? m[1] + '-' + (m[2].length < 2 ? '0' : '') + m[2] + '-' + (m[3].length < 2 ? '0' : '') + m[3] : '';
      if (!m || !U.dateUtc(iso) || U.dateUtc(iso).toISOString().slice(0, 10) !== iso) { bad.push((i + 1) + '行目「' + U.truncate(line.trim(), 20) + '」'); return; }
      if (seen[iso]) return;
      seen[iso] = true;
      rows.push({ iso: iso, note: U.truncate(m[4].trim(), 30) });
    });
    if (bad.length) throw new AppError('休園日に、日付の読めない行があります（' + bad.slice(0, 3).join('・') + '）。1行に1日、2026-12-29 のように書いてください。');
    if (rows.length > 400) throw new AppError('休園日が多すぎます（400日まで）。過ぎた年の分を消してください。');
    rows.sort(function (a, b) { return a.iso < b.iso ? -1 : (a.iso > b.iso ? 1 : 0); });
    return rows.map(function (r) { return r.iso + (r.note ? ' ' + r.note : ''); }).join('\n');
  }
  /** 残す共有：メールアドレス（1行に1人・カンマ区切りも）。小文字にそろえる。メールアドレスでない行があれば保存しない */
  function keepSharesValue(v) {
    var out = [], bad = [];
    U.str(v).split(/[\s,、，]+/).forEach(function (t) {
      t = t.trim().toLowerCase();
      if (!t) return;
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(t)) { bad.push(t); return; }
      if (out.indexOf(t) < 0) out.push(t);
    });
    if (bad.length) throw new AppError('「残す共有」に、メールアドレスでないものがあります（' + U.truncate(bad.slice(0, 3).join('、'), 60) + '）。');
    return out.join('\n');
  }
  function dayCount(v, def) {
    var n = parseInt(U.str(v).replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); }), 10);
    if (!(n > 0)) n = Number(def) || 7;
    return String(Math.min(365, Math.max(1, n)));
  }

  /** APIキーの登録・差し替え・削除（スクリプトのプロパティに保存。記録には末尾4文字だけ） */
  function setKey(p, ctx) {
    Auth.assert(ctx.can.settings, 'APIキーを設定できるのは管理者です。');
    var prov = AI_PROVIDERS[p.provider || 'openai'];
    if (!prov) throw new AppError('AIの会社の指定が正しくありません。');
    var key = U.str(p.key).replace(/^\s+|\s+$/g, '');
    if (!key) {
      Props.del(prov.prop);
      Logs.op(ctx, prov.label + 'のAPIキーを削除', '設定', 'スクリプトのプロパティ ' + prov.prop);
      return get(p, ctx);
    }
    if (/\s/.test(key) || !prov.keyRe.test(key)) {
      throw new AppError(prov.label + 'のAPIキーの形が正しくないようです（' + prov.keyHint + 'です）。形がちがうキーを使う場合は、Apps Script の「プロジェクトの設定」→「スクリプト プロパティ」に ' + prov.prop + ' という名前で直接入れてください。');
    }
    var had = !!Props.get(prov.prop);
    Props.set(prov.prop, key);
    Logs.op(ctx, prov.label + 'のAPIキーを' + (had ? '差し替え' : '登録'), '設定', 'スクリプトのプロパティ ' + prov.prop + '・末尾 ' + key.slice(-4));
    return get(p, ctx);
  }

  /**
   * 接続を試す：キーのある会社ごとに、いま選ばれているモデルで短い返事をもらう（安く・速く）。
   * 文字起こしのモデルは、音声を送らずに「使えるか」だけ確かめる。
   */
  function test(p, ctx) {
    Auth.assert(ctx.can.settings);
    var groups = {};
    AI_FEATURES.forEach(function (f) {
      var rt = Models.route(f.key);
      if (!Ai.hasKey(rt.provider)) return;
      var k = rt.provider + ':' + rt.model + (f.key === 'transcribe' ? ':tr' : '');
      if (!groups[k]) groups[k] = { provider: rt.provider, model: rt.model, transcribe: f.key === 'transcribe', features: [] };
      groups[k].features.push(f.label + (rt.switched ? '（キーがないため' + AI_PROVIDERS[rt.provider].short + 'のおすすめ）' : ''));
    });
    Object.keys(AI_PROVIDERS).forEach(function (pv) {
      var used = Object.keys(groups).some(function (k) { return groups[k].provider === pv; });
      if (Ai.hasKey(pv) && !used) {
        var id = Models.recommended('refine', pv);
        groups[pv + ':' + id] = { provider: pv, model: id, features: ['（キーの確認）'] };
      }
    });
    var results = Object.keys(groups).map(function (k) {
      var g = groups[k];
      var t0 = Date.now();
      var row = { provider: g.provider, providerLabel: AI_PROVIDERS[g.provider].label, model: g.model, features: g.features, transcribe: !!g.transcribe };
      try {
        if (g.transcribe) {
          Ai.checkModel(g.provider, g.model);
          row.text = '使えます（音声は送っていません）';
        } else {
          // 決まった文だけを送る（名前は入らない）。利用記録の送り方は「接続テスト」
          var res = Ai.chat([{ role: 'user', content: '「接続できました」とだけ返してください。' }],
            { feature: 'test', model: g.provider + ':' + g.model, level: 0, maxTokens: 2000, send: { unmasked: 'connection-test', facilityIds: [] } });
          row.text = U.truncate(res.text.trim(), 60);
          row.servedBy = res.model;
          Logs.ai(ctx, { feature: '接続テスト', instruction: '接続テスト（' + g.features.join('・') + '）', input: '', output: res.text, res: res });
        }
        row.ok = true;
      } catch (e) {
        row.ok = false;
        row.error = e.message;
        row.code = e.code;
        if (!g.transcribe) Logs.ai(ctx, { feature: '接続テスト', instruction: '接続テスト（' + g.features.join('・') + '）', input: '', err: e, provider: g.provider, model: g.model });
      }
      row.ms = Date.now() - t0;
      return row;
    });
    if (!results.length) throw new AppError('APIキーがまだ登録されていません。先にキーを登録してください。', 'NO_KEY');
    return { results: results };
  }

  /** 最新のモデル一覧を取得（キーのある会社ごと）。取得した一覧はスクリプトのプロパティに保存（秘密ではない） */
  function refreshModels(p, ctx) {
    Auth.assert(ctx.can.settings);
    var out = {};
    var any = false;
    Object.keys(AI_PROVIDERS).forEach(function (pv) {
      if (!Ai.hasKey(pv)) return;
      any = true;
      try {
        var r = Ai.listModels(pv);
        Models.saveFetched(pv, { at: U.now(), ids: r.ids, extra: r.extra });
        out[pv] = { ok: true, count: r.ids.length, extra: r.extra };
      } catch (e) {
        var prev = Models.fetched(pv) || {};
        prev.error = e.message;
        try { Models.saveFetched(pv, prev); } catch (e2) { /* なし */ }
        out[pv] = { ok: false, error: e.message };
      }
    });
    if (!any) throw new AppError('APIキーがまだ登録されていません。先にキーを登録してください。', 'NO_KEY');
    Logs.op(ctx, 'AIのモデル一覧を取得', '設定', JSON.stringify(out));
    var res = get(p, ctx);
    res.refreshed = out;
    return res;
  }

  /** 導入の進み具合 */
  function checklist() {
    var facs = Db.all('facilities').filter(function (f) { return !f.deleted; });
    var users = Db.all('users').filter(function (u) { return !u.deleted; });
    return [
      { key: 'key', label: 'AIのAPIキーを登録する（GPT か Gemini）', done: Ai.hasKey(), route: '/settings' },
      { key: 'facility', label: '園を登録する', done: facs.length > 0, route: '/master/facilities' },
      { key: 'class', label: 'クラスを登録する', done: Db.all('classes').filter(function (c) { return !c.deleted; }).length > 0, route: '/master/classes' },
      { key: 'users', label: '職員を登録する（園長・主任・保育者）', done: users.length > 1, route: '/master/users' },
      { key: 'template', label: '書式を確認する（今の用紙に合わせる）', done: Db.all('templates').filter(function (t) { return !t.deleted && t.facilityId !== 'ALL'; }).length > 0, route: '/templates' },
      { key: 'auditor', label: '利用記録を確認する人を指名する', done: users.some(function (u) { return u.auditor && Auth.roleKey(u.role) !== 'admin'; }), route: '/master/users' }
    ].concat(Approval.checklist());   // WS-A：確認する人がいない園・書類（spec 1.1-4）
  }

  /** 共有アカウント（クラスのiPadなど）の数 */
  function sharedAccounts() {
    return Db.all('users').filter(function (u) { return !u.deleted && U.bool(u.shared); }).length;
  }

  /**
   * 導入の進み具合に、v6 の項目を足したもの（WS-B。spec 3.2）：毎晩の自動処理・データのスプレッドシートの共有・今までの共有を調べた・
   * 1人1アカウント（共有アカウント n件）・更新の準備（v6）・動作の点検
   */
  function checklistAll() {
    var list = checklist();
    var safe = function (fn, fb) { try { return fn(); } catch (e) { return fb; } };
    var job = safe(function () { return Jobs.status({}, null, true); }, { installed: false, stale: true });
    var db = safe(function () { return Shares.dbSharing(); }, { ok: false });
    var scan = safe(function () { return Shares.scanState(); }, null);
    var scanned = !!(scan && scan.confirmedAt);
    var migrated = safe(function () { return Setup.migrated(); }, false);
    var st = safe(function () { return SelfTest.last(); }, null);
    var shared = safe(sharedAccounts, 0);
    return list.concat([
      { key: 'jobs', label: '毎晩の自動処理を始める（ドライブの共有の期限・片づけ）', done: !!job.installed && !job.stale, route: '/settings' },
      { key: 'dbShare', label: 'データのスプレッドシートを、持ち主のほかに共有しない', done: !!db.ok, route: '/shares' },
      { key: 'shareScan', label: '今までの共有を調べて、いらない共有を外す', done: scanned, route: '/shares' },
      { key: 'accounts', label: '1人1アカウントにする（共有アカウント ' + shared + '件）', done: !!Props.get('ACCOUNTS_CHECKED'), route: '/master/users' },
      { key: 'v6', label: '更新の準備（v6）：v6への更新と、今までの共有を調べる', done: !!migrated && scanned, route: '/settings' },
      { key: 'selfTest', label: '動作の点検をする', done: !!(st && st.ok), route: '/settings' }
    ]);
  }

  /**
   * 管理者のホームに出すお知らせ（Setup.banners の印から。WS-B）→ [{ key, text, route }]。
   * 管理者が「わかった」を押したものは、その人の表示設定（prefs.banners[key] = 印の日時）に残して出さない（印が新しくなったらまた出す）
   */
  function banners(ctx) {
    var b = {};
    try { b = Setup.banners(); } catch (e) { b = {}; }
    var seen = (ctx.prefs && ctx.prefs.banners) || {};
    var out = [];
    var stamp = function (v) { return typeof v === 'object' && v ? U.str(v.at) : U.str(v); };
    if (b.staffView) {
      out.push({ key: 'staffView', at: stamp(b.staffView), route: '/settings',
        text: '保育者が見られる記録が『担当クラスの書類と園全体の書類』になりました。設定で変えられます。' });
    }
    if (b.auditorCleared) {
      var names = (b.auditorCleared && b.auditorCleared.names) || [];
      out.push({ key: 'auditorCleared', at: stamp(b.auditorCleared), route: '/master/users',
        text: '主任・保育者の「利用記録の確認」を外しました（' + names.length + '人：' + names.slice(0, 5).join('、') + (names.length > 5 ? ' ほか' : '') +
          '）。利用記録の確認は、園長・本部・管理者だけに任せられます。' });
    }
    // 本部の人の担当する園（v6への更新で印。いまも所属する園が担当する園の外の人だけを出し、直したら出さない。見直し1・G2）
    if (b.hqScope) {
      var hq = [];
      try {
        var hqEm = (b.hqScope && b.hqScope.emails) || [];
        hqEm.forEach(function (em) { var u = Db.get('users', em); if (u && Access.hqOwnOutside(u)) hq.push(U.str(u.name || u.email)); });
      } catch (e) { hq = []; }
      if (hq.length) {
        out.push({ key: 'hqScope', at: stamp(b.hqScope), route: '/master/users', level: 'warn',
          text: '本部の人の担当する園を確かめてください（' + hq.length + '人：' + hq.slice(0, 5).join('、') + (hq.length > 5 ? ' ほか' : '') +
            '）。前の版では『所属する園』も見られましたが、v6では『担当する園』だけです。' });
      }
    }
    // 更新の準備（v6）：v6への更新と、今までの共有を調べることが終わるまで（消せないお知らせ。spec 4.3）
    var migrated = false, scanned = false;
    try { migrated = Setup.migrated(); } catch (e) { migrated = false; }
    try { var sc = Shares.scanState(); scanned = !!(sc && sc.confirmedAt); } catch (e) { scanned = false; }
    if (!migrated || !scanned) {
      var left = [];
      if (!migrated) left.push('v6への更新（スプレッドシートのメニュー「ほいくAI」→「v6への更新を始める」）');
      if (!scanned) left.push('今までの共有を調べる（「ドライブの共有」の画面）');
      out.push({ key: 'v6prep', at: '', route: scanned ? '/settings' : '/shares', sticky: true, level: 'warn',
        // 「v6への更新：終わっています」（動作の点検のカード）と食いちがって見えないように、更新が終わっているときはそう書く
        text: (migrated ? 'v6への更新は終わっています。更新の準備（v6）で、のこり1つ：' : '更新の準備（v6）がまだ終わっていません。のこり：') + left.join('・') + '。' });
    }
    // 確認したあとに、アプリの外で内容が変わった書類（WS-A が印を付ける。数があるあいだは消せない）
    var ig = integrityFlag();
    // 画面では、見られる記録に数があれば js_review（WS-A）のお知らせ（一覧を見る）だけを出す（js_admin の AdminBanners.list）
    if (ig) out.push({ key: 'integrity', at: ig.at, route: '/review/integrity', sticky: true, level: 'danger',
      text: '確認したあとに、アプリの外で内容が変わった書類があります（' + ig.count + '件）。' });
    // 毎晩の自動処理が止まっているとき（消せないお知らせ。画面はホームを出したあとで jobs.status { sweep: true } を呼ぶ）
    var job = null;
    try { job = Jobs.banner(); } catch (e) { job = null; }
    if (job) out.push(job);
    return out.filter(function (x) { return x.sticky || !seen[x.key] || U.str(seen[x.key]) < x.at; });
  }

  return { get: get, save: save, setKey: setKey, test: test, refreshModels: refreshModels, checklist: checklist, checklistAll: checklistAll, banners: banners };
})();

var GS_V_Code = '6.0.0';
