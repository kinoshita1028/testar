/**
 * ほいくAI — 初期設定（法人ごとに1回）
 *
 * 使い方（どちらか）
 *  A. 配布されたスプレッドシートをコピー →「ほいくAI」メニュー →「初期設定を行う」
 *  B. Apps Script エディタで setup を選んで実行
 *
 * やること：データ用のシートを作る／ドライブにフォルダを作る／法人共通の標準書式を登録／
 *           実行した人を「管理者」として登録／アプリの持ち主（OWNER_EMAIL）と確認の封印の鍵（INTEGRITY_KEY）を用意
 *
 * このファイルの後半は「v6 への更新」です（Setup.migrateV6 / unmigrateV6 と、少しずつ進めるしくみ Setup.runMaintenance）。
 */

function onOpen() {
  try {
    SpreadsheetApp.getUi().createMenu(APP_NAME)
      .addItem('初期設定を行う', 'setup')
      .addItem('AIのAPIキーを設定する（GPT・Gemini）', 'menuSetApiKey')
      .addItem('アプリのURLを表示する', 'menuShowUrl')
      .addSeparator()
      .addItem('お試し用のデータを入れる', 'setupSampleData')
      .addSeparator()
      .addItem('v6への更新を始める', 'menuMigrateV6')
      .addItem('v6の更新を元に戻す', 'menuUnmigrateV6')
      .addItem('動作の点検', 'selfTest')
      .addItem('毎晩の自動処理を始める', 'menuJobsInstall')
      .addToUi();
  } catch (e) { /* エディタから実行した場合など */ }
}

function setup() {
  var me = Session.getEffectiveUser().getEmail();
  guardOwner_();
  var ss = null;
  try { ss = SpreadsheetApp.getActiveSpreadsheet(); } catch (e) { ss = null; }
  if (!Props.get('DB_ID')) {
    if (!ss) ss = SpreadsheetApp.create(APP_NAME + '（データ）');
    Props.set('DB_ID', ss.getId());
  }
  Db.reset();
  var db = Db.ss();

  // シートを作る（足りない列は自動で追加）
  Object.keys(TABLES).forEach(function (t) {
    var d = TABLES[t];
    var name = d.part ? Db.partName(t, d.part === 'month' ? U.month() : U.today().slice(0, 4)) : d.sheet;
    Db.header(t, Db.sheet(t, name, true));
  });
  ['記録の内容', '相談の内容'].forEach(function (n) {
    var s = db.getSheetByName(n);
    if (s) s.setTabColor('#cccccc');
  });
  var first = db.getSheetByName('シート1') || db.getSheetByName('Sheet1');
  if (first && first.getLastRow() === 0 && db.getSheets().length > 1) db.deleteSheet(first);
  writeGuideSheet_(db);

  // 設定の初期値
  var existing = {};
  Db.all('settings').forEach(function (r) { existing[r.key] = true; });
  // AIのモデルは、前の版の設定（モデルが1つ）があれば機能ごとの設定に移してから、足りないものを初期値で入れる
  Settings.reset();
  try { Models.migrate(null); } catch (e) { console.warn('AIの設定の移行: ' + e); }
  Db.all('settings').forEach(function (r) { existing[r.key] = true; });
  SETTING_DEFS.forEach(function (d) {
    if (existing[d[0]]) return;
    // 確認の流れは、前の版の approveFlow が director なら、すべての書類を「園長」にする（v6への更新と同じ決まり）
    var v = d[0].indexOf('approveRoute.') === 0 ? Setup.routeDefault(d[0].slice('approveRoute.'.length)) : d[2];
    Db.insert('settings', { key: d[0], value: v, note: d[1] });
  });
  Settings.reset();
  // アプリの持ち主（毎晩の自動処理・更新のトリガーを持つ人）と、確認の封印の鍵（スクリプトのプロパティ。どこにも表示しない）
  Setup.ensureKeys();

  // 法人共通の標準書式
  var tpls = Db.all('templates');
  Object.keys(DOC_TYPES).forEach(function (k) {
    if (tpls.some(function (t) { return t.facilityId === 'ALL' && t.docType === k && !t.deleted; })) return;
    var b = Templates.builtin(k);
    Db.insert('templates', {
      id: U.id('T'), facilityId: 'ALL', docType: k, name: DOC_TYPES[k].label + '（法人標準）', fields: b.fields, print: b.print,
      isDefault: true, note: '法人の標準書式です。各園は「書式の登録」で自分の園の用紙に合わせた書式を作れます。',
      version: 1, deleted: false, updatedAt: U.now(), updatedBy: me
    });
  });

  // 管理者の登録
  if (!Db.get('users', me)) {
    Db.insert('users', {
      email: me.toLowerCase(), name: '管理者', facilityId: '', role: ROLE_DEFS.admin.label, classIds: '', scope: '*',
      auditor: true, auditScope: '*', status: USER_STATUS.active, deleted: false, createdAt: U.now(), updatedAt: U.now(), updatedBy: me
    });
  }
  Folders.root();
  // 記録がまだない（新しく始める法人）なら、v6への更新もここで済ませる（行はすべて v6 のコードが作るので、
  // 更新中の印（MIGRATED_V6）を「終わった」にしておかないと、確認済みの書類がいつまでも「更新中」に見える。spec 1.6）。
  // 記録がある（前の版のデータ・本番の写し）ときは、メニューの「v6への更新を始める」から
  if (!Setup.migrationState() && Db.count('records') === 0) {
    try { Setup.migrateV6(); } catch (e) { console.warn('v6への更新（初期設定）: ' + e); }
  }

  var msg = '初期設定が終わりました。\n\n次に：\n1. Apps Script の「デプロイ」→「新しいデプロイ」→ 種類「ウェブアプリ」で公開します\n' +
    '   （実行するユーザー：自分／アクセスできるユーザー：組織内の全員）\n2. 公開したURLを開き、「アプリの設定」でAIのAPIキー（GPT か Gemini）と園を登録します\n3. Googleサイトに「埋め込む」→「URL」で貼り付けます';
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { console.log(msg); }
  return msg;
}

/**
 * 初期設定・更新・点検の入口の確かめ（Webアプリの画面から google.script.run で呼ばれても、持ち主・管理者でなければ断る）。
 *  - 動かしている人（getActiveUser）が分かるとき：スクリプトの持ち主か、職員の表で「管理者」（利用中）の人だけ
 *  - 分からないとき（空。Workspace の設定やアカウントの種類によっては、持ち主がメニューから動かしても空になる）：
 *    1. このスクリプトのトリガーから動いたとき（e.triggerUid が今あるトリガーのもの）
 *    2. はじめての導入で、アプリの持ち主（OWNER_EMAIL）がまだ決まっていないとき（初期設定を動かせるように）
 *    3. 動かしているアカウント（getEffectiveUser）がアプリの持ち主で、スプレッドシートのメニューから動かしたとき。
 *       メニューかどうかは SpreadsheetApp.getUi() が使えるかで見分ける（Webアプリの画面・トリガー・エディタからは使えない）。
 *       開いているスプレッドシート（getActiveSpreadsheet）では見分けない：スプレッドシートに付いたスクリプトの Webアプリでも、
 *       そのスプレッドシートが返るため。Webアプリは DOMAIN 公開（appsscript.json）なので、画面から呼ばれたときは、ふつうは開いている人が
 *       分かり、上の「分かるとき」の決まりで確かめます
 * e：トリガーから呼ばれたときのイベント（migrateStep など）。ほかの入口は渡さない
 */
function guardOwner_(e) {
  var deny = function () { return new AppError('初期設定・更新・点検は、スクリプトの持ち主（管理者）だけが実行できます。', 'FORBIDDEN'); };
  var active = '';
  try { active = U.str(Session.getActiveUser().getEmail()).toLowerCase(); } catch (e1) { active = ''; }
  var me = '';
  try { me = U.str(Session.getEffectiveUser().getEmail()).toLowerCase(); } catch (e2) { me = ''; }
  if (!active) {
    if (fromOwnTrigger_(e)) return;
    var owner = '';
    try { owner = U.str(Props.get('OWNER_EMAIL')).trim().toLowerCase(); } catch (e4) { owner = ''; }
    if (!owner) return;
    var menu = false;
    try { menu = !!SpreadsheetApp.getUi(); } catch (e5) { menu = false; }
    if (me && me === owner && menu) return;
    throw deny();
  }
  if (me && active === me) return;
  var u = null;
  try { u = Db.get('users', active); } catch (e3) { u = null; }
  if (!u || u.deleted || Auth.roleKey(u.role) !== 'admin' || Auth.statusKey(u.status) !== 'active') throw deny();
}

/** このスクリプトのトリガーから動いたか（イベントの triggerUid が、今あるトリガーのどれかと同じ。画面から作った値では通らない） */
function fromOwnTrigger_(e) {
  var uid = e && typeof e === 'object' ? U.str(e.triggerUid) : '';
  if (!uid) return false;
  try {
    return ScriptApp.getProjectTriggers().some(function (t) { return U.str(t.getUniqueId()) === uid; });
  } catch (err) { return false; }
}

function writeGuideSheet_(db) {
  var s = db.getSheetByName('はじめに') || db.insertSheet('はじめに', 0);
  s.clear();
  var rows = [
    [APP_NAME + ' のデータ'],
    ['このスプレッドシートは、アプリのデータベースです。職員には共有しないでください（アプリ経由で権限に応じて表示されます）。'],
    ['1行目の見出しの名前は変えないでください。列の並び替え・列の追加は問題ありません。'],
    ['日々の登録や変更はアプリの画面から行ってください。画面から行うと、変更の記録が残り、項目ごとに元に戻せます。'],
    ['「役割」は 保育者／主任／園長／本部・経営／管理者 のいずれか。「状態」は 利用中／申請中／停止 のいずれかです。'],
    ['「AI利用記録」「操作記録」は月ごと、「変更履歴」は年ごとにシートが増えます。'],
    ['AIのAPIキーはこのシートではなく、スクリプトのプロパティ（OPENAI_API_KEY / GEMINI_API_KEY）に保存されます。アプリの「アプリの設定」か、Apps Script の「プロジェクトの設定」→「スクリプト プロパティ」で設定します。'],
    ['「設定」シートの model.〜 の行は、機能ごとに使うAIのモデルです（「会社:モデル名」の形。アプリの「アプリの設定」→「機能ごとのモデル」で選ぶのがおすすめです）。']
  ];
  s.getRange(1, 1, rows.length, 1).setValues(rows);
  s.getRange(1, 1).setFontSize(14).setFontWeight('bold');
  s.setColumnWidth(1, 900);
}

/** メニューから：どちらの会社のキーかを選んで、形を確かめてからスクリプトのプロパティに保存 */
function menuSetApiKey() {
  guardOwner_();
  var ui = SpreadsheetApp.getUi();
  var ids = Object.keys(AI_PROVIDERS);
  var list = ids.map(function (p, i) {
    var d = AI_PROVIDERS[p];
    var k = Props.get(d.prop);
    return (i + 1) + '：' + d.label + (k ? '（設定済み・末尾 ' + k.slice(-4) + '）' : '（まだ）');
  }).join('\n');
  var a = ui.prompt('どちらのAPIキーを設定しますか？', list + '\n\n番号を入れてください。', ui.ButtonSet.OK_CANCEL);
  if (a.getSelectedButton() !== ui.Button.OK) return;
  var n = parseInt(String(a.getResponseText()).replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); }), 10);
  var p = ids[n - 1];
  if (!p) { ui.alert('1 か 2 を入れてください。'); return; }
  var d = AI_PROVIDERS[p];
  var r = ui.prompt(d.label + 'のAPIキー', d.keyHint + 'のキーを貼り付けてください（空欄でOKを押すと削除します）。\n保存先：スクリプトのプロパティ ' + d.prop, ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var key = String(r.getResponseText()).replace(/^\s+|\s+$/g, '');
  var me = Session.getEffectiveUser().getEmail();
  if (!key) {
    Props.del(d.prop);
    Logs.op({ email: me, name: '管理者' }, d.label + 'のAPIキーを削除', '設定', 'メニューから');
    ui.alert(d.label + 'のAPIキーを削除しました。');
    return;
  }
  if (/\s/.test(key) || !d.keyRe.test(key)) {
    ui.alert('キーの形が正しくないようです（' + d.keyHint + 'です）。保存しませんでした。\n形がちがうキーを使う場合は、Apps Script の「プロジェクトの設定」→「スクリプト プロパティ」に ' + d.prop + ' という名前で直接入れてください。');
    return;
  }
  Props.set(d.prop, key);
  Logs.op({ email: me, name: '管理者' }, d.label + 'のAPIキーを登録', '設定', 'メニューから・末尾 ' + key.slice(-4));
  ui.alert(d.label + 'のAPIキーを保存しました（末尾 ' + key.slice(-4) + '）。アプリの「アプリの設定」→「接続を試す」で確かめてください。');
}

function menuShowUrl() {
  var url = '';
  try { url = ScriptApp.getService().getUrl(); } catch (e) { url = ''; }
  var msg = url ? 'アプリのURL：\n' + url + '\n\nGoogleサイトでは「挿入」→「埋め込む」→「URLで埋め込む」に貼り付けます。'
    : 'まだウェブアプリとして公開されていません。Apps Script の「デプロイ」→「新しいデプロイ」から公開してください。';
  try { SpreadsheetApp.getUi().alert(msg); } catch (e2) { console.log(msg); }
}

/** お試し用のデータ（園・クラス・園児）。本番前の練習用です。 */
function setupSampleData() {
  guardOwner_();
  var me = Session.getEffectiveUser().getEmail().toLowerCase();
  if (Db.all('facilities').some(function (f) { return f.name === 'さくら保育園（お試し）'; })) return 'すでに入っています';
  var fid = U.id('F');
  Db.insert('facilities', {
    id: fid, name: 'さくら保育園（お試し）', kind: '保育園', address: '', tel: '', director: '',
    policy: '一人ひとりの「やってみたい」を大切にし、遊びの中で育ちを支える。', order: 1, active: true, deleted: false, updatedAt: U.now(), updatedBy: me
  });
  var classes = [['ひよこ組', '0歳児', 6], ['りす組', '1歳児', 12], ['うさぎ組', '2歳児', 12], ['ぱんだ組', '3歳児', 18], ['きりん組', '4歳児', 20], ['ぞう組', '5歳児', 20]];
  classes.forEach(function (c, i) {
    Db.insert('classes', { id: U.id('K'), facilityId: fid, name: c[0], age: c[1], teachers: '', count: c[2], order: i + 1, active: true, deleted: false, updatedAt: U.now(), updatedBy: me });
  });
  var u = Db.get('users', me);
  if (u && !u.facilityId) Db.update('users', me, { facilityId: fid });
  return 'お試し用の園とクラスを登録しました。';
}

/* =====================================================================
 * v6 への更新（spec 1.6・2.7）
 *  - 更新のあいだは「更新中」（スクリプトのプロパティ MAINTENANCE = { since, by, step, done, total }）。
 *    api() は書く操作を MAINTENANCE で断り、読む操作だけ通す（Code.gs の MAINTENANCE_OPEN）。
 *  - 少しずつ進める：1回のロックは3秒まで（約200行）。ロックを外すたびに、待っている保存に先をゆずる。
 *  - どこまで進んだか（MIGRATED_V6）を残し、1分後の1回だけのトリガー（migrateStep）で続きを進める。
 *    メニューからもう一度押しても、続きから進む。何回動かしても同じ結果になる（2回目は何も変わらない）。
 *  - 画面を開いたとき（boot）には動かさない。
 * ===================================================================== */

/** メニュー「v6への更新を始める」 */
function menuMigrateV6() {
  guardOwner_();
  var ui = SpreadsheetApp.getUi();
  var cur = Setup.migrationState();
  var q;
  if (cur && cur.state === 'running') q = '「' + Setup.jobLabel(cur.job) + '」が途中です。続きを今すぐ進めますか？';
  else if (cur && cur.state === 'stopped' && cur.job === 'migrate') q = 'v6への更新は、エラーが続いたため止まっています。\nエラー：' + U.str(cur.lastError) + '\n\n原因を直したら、止まったところから続けますか？';
  else if (Setup.migrated()) q = 'v6への更新は ' + U.str(cur.doneAt).slice(0, 16).replace('T', ' ') + ' に終わっています。\nもう一度確かめますか？（終わっているところは変わりません）';
  else {
    q = 'v6への更新を始めます。\n\n' +
      '・更新のあいだ（記録の数によって数分〜）、アプリは「読むだけ」になります。書類の画面で書いている内容は、それぞれの端末に残ります（引き継ぎなどは、終わってから残してもらいます）。\n' +
      '・1分ごとに自動で続きを進めます。このスプレッドシートは閉じてかまいません。\n' +
      '・先に「動作の点検」をして、すべて「よい」になっていることを確かめてください。\n\n始めますか？';
  }
  if (ui.alert('v6への更新', q, ui.ButtonSet.YES_NO) !== ui.Button.YES) return null;
  var r;
  try { r = Setup.migrateV6(); } catch (e) { ui.alert('v6への更新', U.str(e && e.message || e), ui.ButtonSet.OK); return null; }
  ui.alert('v6への更新', Setup.resultText(r), ui.ButtonSet.OK);
  return r;
}

/** メニュー「v6の更新を元に戻す」（前の版 v5 に戻すときだけ） */
function menuUnmigrateV6() {
  guardOwner_();
  var ui = SpreadsheetApp.getUi();
  var q = 'v6の更新を元に戻します（前の版 v5 に戻すときだけ使います）。\n\n' +
    '・「再確認待ち」の書類は「確認待ち」に戻ります。\n' +
    '・確認の完了は、すべての書類の確認の流れが「園長」なら「園長が確認したら完了」、それ以外は「主任か園長が確認したら完了」になります。\n' +
    '・v6 で足した列はそのまま残ります（前の版は使いません）。\n' +
    '・毎晩の自動処理（v6）を止めます（もう一度 v6 に更新したら、また始めてください）。\n' +
    Setup.corpRecordsNote() +
    '・終わったら、前の版のファイルを貼り付けて、デプロイを更新してください。\n\n元に戻しますか？';
  if (ui.alert('v6の更新を元に戻す', q, ui.ButtonSet.YES_NO) !== ui.Button.YES) return null;
  var r;
  try { r = Setup.unmigrateV6(); } catch (e) { ui.alert('v6の更新を元に戻す', U.str(e && e.message || e), ui.ButtonSet.OK); return null; }
  ui.alert('v6の更新を元に戻す', Setup.resultText(r), ui.ButtonSet.OK);
  return r;
}

/** 1回だけのトリガーから：途中の更新（v6への更新・元に戻す）の続きを進める（spec 3.3 の内部の入口） */
function migrateStep_() {
  var cur = Setup.migrationState();
  if (!cur || cur.state !== 'running') { Setup.dropTriggers(); return { state: 'idle' }; }
  return cur.job === 'unmigrate' ? Setup.unmigrateV6() : Setup.migrateV6();
}

/**
 * トリガーが呼ぶ名前。Apps Script は名前が「_」で終わる関数をエディタの一覧やトリガーから見つけられないことがあるため、
 * 「_」のない名前から呼ぶ（Webアプリの画面から直接は呼べないように、持ち主・管理者かを確かめる）
 */
function migrateStep(e) {
  guardOwner_(e);
  return migrateStep_();
}

var Setup = {
  /** 1回のロックで処理する行の上限と時間（ほかの人の保存を待たせないように。spec 1.6：3秒まで・約200行） */
  BATCH_ROWS: 200,
  BATCH_MS: 2500,
  /** 1回の実行で進める時間（Apps Script の上限 6 分より短く）。のこりは NEXT_MS 後のトリガーで */
  RUN_MS: 4 * 60 * 1000,
  NEXT_MS: 60 * 1000,
  /**
   * 見守りのトリガー：実行を始めるときに、この時間のあとに続きを動かすトリガーを先に作っておく。
   * 6分の上限で実行が途中で切られても（そのときは最後の片づけが動かない）、7分後に続きから進む。
   * ふつうに終われば、消して NEXT_MS 後のトリガーに作り直す
   */
  WATCHDOG_MS: 7 * 60 * 1000,
  /** v6 の更新を元に戻した記録の印（データの版）。もう一度更新するときに、前の版に戻していたあいだの確認・変更を確かめ直す */
  ROLLED_BACK_V: 5,
  /** ロックを外したあと、待っている保存に先をゆずる時間 */
  PAUSE_MS: 200,
  /** 続きを進めるトリガーの関数の名前 */
  TRIGGER: 'migrateStep',
  /** どこまで進んだかを残すスクリプトのプロパティ */
  CURSOR: 'MIGRATED_V6',
  JOBS: { migrate: 'v6への更新', unmigrate: 'v6の更新を元に戻す' },

  jobLabel: function (job) { return Setup.JOBS[job] || U.str(job); },

  /** 更新のときの「だれが」（操作記録・変更履歴に残す名前） */
  ctx: function () {
    var me = '';
    try { me = Session.getEffectiveUser().getEmail(); } catch (e) { me = ''; }
    return { email: U.str(me).toLowerCase(), name: 'v6への更新（自動）', role: 'admin', roleLabel: '管理者', facilityId: '本部', facilities: [], classIds: [], can: {} };
  },

  /**
   * 更新中か → { since, by, step, label, job, done, total } / null。
   * forClient=true なら、画面に渡してよいものだけ（メールアドレスを除く）
   */
  maintenance: function (forClient) {
    var v = Setup.maintenanceRaw();
    if (!v) return null;
    var m = U.parseJson(v, null);
    // 手で「1」などを入れたときも「更新中」として扱う
    if (!m || typeof m !== 'object') m = { since: '', by: '', step: '', label: '', job: '', done: 0, total: 0 };
    if (!forClient) return m;
    return { since: U.str(m.since), step: U.str(m.step), label: U.str(m.label), done: Number(m.done) || 0, total: Number(m.total) || 0 };
  },

  /** 更新中の印をキャッシュに覚えておく秒数（api() のたびにスクリプトのプロパティを読まないように。WS-B） */
  MAINT_CACHE_S: 20,
  MAINT_CACHE_KEY: 'maintenance-v1',

  /**
   * MAINTENANCE の中身（文字。なければ ''）。20秒キャッシュに覚える（更新の手順が付け外しするときは setMaintenance がキャッシュも書きかえる）。
   * スクリプトのプロパティを手で書きかえたときは、20秒以内に効く
   */
  maintenanceRaw: function () {
    var cache = null;
    try {
      cache = CacheService.getScriptCache();
      var c = cache.get(Setup.MAINT_CACHE_KEY);
      if (c !== null && c !== undefined) return c === '-' ? '' : c;
    } catch (e) { cache = null; }
    var v = U.str(Props.get('MAINTENANCE'));
    try { if (cache) cache.put(Setup.MAINT_CACHE_KEY, v || '-', Setup.MAINT_CACHE_S); } catch (e2) { /* なし */ }
    return v;
  },

  /** MAINTENANCE を付ける（obj）・外す（null）。キャッシュも同じに */
  setMaintenance: function (obj) {
    var v = obj ? JSON.stringify(obj) : '';
    if (v) Props.set('MAINTENANCE', v); else Props.del('MAINTENANCE');
    try { CacheService.getScriptCache().put(Setup.MAINT_CACHE_KEY, v || '-', Setup.MAINT_CACHE_S); } catch (e) { /* なし */ }
  },

  /** どこまで進んだか（MIGRATED_V6）→ { job, state: 'running'|'done'|'stopped', step, from, startedAt, doneAt, changed, … } / null */
  migrationState: function () {
    var c = U.parseJson(Props.get(Setup.CURSOR), null);
    return c && typeof c === 'object' ? c : null;
  },

  /** v6 への更新が終わっているか */
  migrated: function () {
    var c = Setup.migrationState();
    return !!c && c.job === 'migrate' && c.state === 'done';
  },

  /** 確認の封印の鍵 { id, key }（スクリプトのプロパティ INTEGRITY_KEY）。画面・記録・書き出しには決して出さない */
  integrityKey: function () {
    var k = U.parseJson(Props.get('INTEGRITY_KEY'), null);
    return k && typeof k === 'object' && k.id && k.key ? k : null;
  },

  /** 鍵（INTEGRITY_KEY）とアプリの持ち主（OWNER_EMAIL）がなければ作る → 作った数 */
  ensureKeys: function () {
    var n = 0;
    if (!Setup.integrityKey()) {
      var id = 'k' + U.today().replace(/-/g, '');
      var key = U.sha256Hex(Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid() + Date.now());
      Props.set('INTEGRITY_KEY', JSON.stringify({ id: id, key: key }));
      n++;
    }
    if (!Props.get('OWNER_EMAIL')) {
      var me = Setup.ctx().email;
      if (me) { Props.set('OWNER_EMAIL', me); n++; }
    }
    return n;
  },

  /** 管理者のホームに1回だけ出すお知らせの印（スクリプトのプロパティ V6_BANNERS。表示は画面の側） */
  banner: function (key, value) {
    var b = Setup.banners();
    b[key] = value === undefined ? U.now() : value;
    Props.set('V6_BANNERS', JSON.stringify(b));
  },
  banners: function () {
    var b = U.parseJson(Props.get('V6_BANNERS'), null);
    return b && typeof b === 'object' ? b : {};
  },

  /** 確認の流れ（approveRoute.〜）がまだ決まっていないときの値：前の版の approveFlow が director ならすべて「園長」、ほかは標準 */
  routeDefault: function (docType) {
    if (U.str(Settings.get('approveFlow')) === 'director') return 'director';
    var def = SETTING_DEFS.filter(function (d) { return d[0] === 'approveRoute.' + docType; })[0];
    return def ? def[2] : 'any';
  },

  /* ---------- 手順の組み立て ---------- */

  /** v6 への更新の手順（spec 2.7）。呼ばれたときに組み立てる（ほかのファイルの関数は呼ばれたときに参照する） */
  v6Steps: function () {
    return [
      { key: 'keys', label: '確認の封印の鍵とアプリの持ち主', once: function () { return Setup.ensureKeys(); } },
      { key: 'settings', label: '設定（確認の流れ・見られる範囲）', tables: ['settings'], once: function () { return Setup.migrateSettings(); } },
      Setup.rowStep('users', 'users', '職員（担当範囲・利用記録の確認）', function (u, tx) { return Access.migrate(u, tx); }),
      // 記録は1行ずつ、確認のしるし（Approval.migrate）→ v6 の列（RecordSave.backfill。最後に schemaV=6）の順に。
      // schemaV が 6 でない行は、まだ更新していない行（確認印は前の決まりで出し、final:false）
      Setup.rowStep('records', 'records', '記録（確認のしるし・v6 の列）', [
        function (rec, tx) { return Approval.migrate(rec, tx); },
        function (rec, tx) { return RecordSave.backfill(rec, tx); }
      ], { bodies: true }),
      // WS-A：シートの保護（警告だけ。spec 2.7-5）。手でシートを書きかえようとした人に、先に注意を出す
      { key: 'protect', label: 'シートの保護（書きかえる前の注意）', once: function () { return Setup.protectSheets(); } }
    ];
  },

  /** 保護（警告だけ）をかけるシート：記録・記録の内容・確認した版・変更履歴・AI利用記録・操作記録（年・月ごとのシートも） */
  PROTECT: ['記録', '記録の内容', '確認した版', '変更履歴', 'AI利用記録', '操作記録'],

  /**
   * 警告だけの保護をかける（まだかかっていないシートだけ）→ かけた数。
   * 新しい年・月のシートは、次に「v6への更新」を動かしたとき（何回動かしてもよい）にかかる
   */
  protectSheets: function () {
    var n = 0;
    var ss = Db.ss();
    ss.getSheets().forEach(function (sh) {
      var name = sh.getName();
      var hit = Setup.PROTECT.some(function (b) { return name === b || name.indexOf(b + '_') === 0; });
      if (!hit) return;
      try {
        if (sh.getProtections(SpreadsheetApp.ProtectionType.SHEET).length) return;
        sh.protect().setDescription('ほいくAI：アプリが書くシートです。直すときはアプリから（ここで書きかえると、確認印が外れることがあります）').setWarningOnly(true);
        n++;
      } catch (e) { console.warn('シートの保護をかけられませんでした（' + name + '）: ' + e); }
    });
    return n;
  },

  /** v6 の更新を元に戻す手順（spec 1.6）。v6 で足した列は残す（前の版は使わない） */
  unmigrateSteps: function () {
    return [
      Setup.rowStep('records', 'records', '記録（再確認待ち → 確認待ち）', [
        function (rec) { return rec.status === 'recheck' ? { status: 'submitted' } : null; },
        function (rec, tx) { return Approval.unmigrate(rec, tx); },
        // データの版を「元に戻した」（5）に。前の版は読まない列。もう一度 v6 に更新するとき、前の版のあいだに確認・直した記録を
        // 確かめ直す（Approval.migrate）。そのままだと、前の版での確認や直しが「アプリの外で変わった」に見えてしまう
        function (rec) { return Number(rec.schemaV) >= 6 ? { schemaV: Setup.ROLLED_BACK_V } : null; }
      ]),
      { key: 'settings', label: '設定（確認の完了 approveFlow）', tables: ['settings'], once: function () { return Setup.unmigrateSettings(); } },
      // 毎晩の自動処理（v6 の Jobs）を止める。トリガーは保存した最新のコードを動かすので、前の版を選んで戻しても v6 の処理が動き続け、
      // 前の版のファイルを貼り付けて戻すと「jobsNightly が見つからない」で毎晩失敗する（見直し1・G4）。もう一度更新したら README 3-7 の手順6で始め直す
      { key: 'jobs', label: '毎晩の自動処理を止める', once: function () { return Jobs.stopForRollback(); } }
    ];
  },

  /** 設定：確認の流れ（approveRoute.〜）と、保育者が見られる範囲（staffView）。spec 2.7-2 */
  migrateSettings: function () {
    Settings.reset();
    var n = 0;
    Object.keys(DOC_TYPES).forEach(function (k) {
      var key = 'approveRoute.' + k;
      if (Settings.stored(key) === undefined) { Settings.set(key, Setup.routeDefault(k)); n++; }
    });
    // approveFlow は消さない（元に戻すときに使う）
    if (Settings.stored('staffView') === undefined) {
      Settings.set('staffView', 'class');
      Setup.banner('staffView');
      n++;
    }
    return n;
  },

  /** 元に戻す：approveFlow を approveRoute.〜 から（すべて director なら director、ほかは any） */
  unmigrateSettings: function () {
    Settings.reset();
    var all = Object.keys(DOC_TYPES).every(function (k) { return U.str(Settings.get('approveRoute.' + k)) === 'director'; });
    var v = all ? 'director' : 'any';
    if (U.str(Settings.stored('approveFlow')) === v) return 0;
    Settings.set('approveFlow', v);
    return 1;
  },

  /**
   * 表を1行ずつ進める手順を作る。fns は1つか配列で、どれも fn(row, tx) → その行に書く patch か null。
   * 配列なら順に呼び、あとの関数には前の関数の patch を当てた行を渡す。
   *   tx.ctx        … 更新のときの「だれが」（操作記録・変更履歴用）
   *   tx.body()     … opts.bodies のとき、その記録の「記録の内容」の行（saveBody の分を当てたもの。なければ null）
   *   tx.saveBody(p) … 「記録の内容」の行に書く patch
   *   tx.banner(k, v) … 管理者に1回だけ出すお知らせの印（Setup.banner）
   *   tx.rerun      … この区切りは、前の実行が途中で切れた（6分の上限・エラー）区切りのやり直し
   *   tx.has(table, id, sheetName) … やり直しのときだけ、ほかの表にその ID の行がもうあるか（ID の列を区切りごとに1回だけ読む）。
   *                   ふだんは false（読まない）
   * ロックの中で呼ばれる。ほかの表に行を足すとき（変更履歴・確認した版など）は Db.insert をそのまま使ってよい（同じロックの中）。
   * 足す行は決まった ID にして、やり直しのときは tx.has で二重に足さないようにする。
   * 今の値と同じ patch は書かない（何回動かしても同じ結果）。
   * 書く順：ほかの表の行（関数の中で足す）→ この表の行（記録の schemaV=6 が「この行は済んだ」の印）→ 記録の内容。
   * 済んだ印のない行は、次の実行でもう一度当てられる。済んだ印を書いたあと記録の内容の前で切れた行は、
   * やり直しのときに行の関数が記録の内容を書き直す（Approval.migrate の封印・RecordSave.backfill の版と指紋）
   */
  rowStep: function (key, table, label, fns, opts) {
    opts = opts || {};
    fns = [].concat(fns);
    return {
      key: key, label: label, tables: opts.bodies ? [table, 'bodies'] : [table],
      total: function () { return Db.count(table); },
      run: function (from, max, until, info) {
        var idKey = TABLES[table].key;
        var ctx = Setup.ctx();
        var b = Db.slice(table, from, max);
        var bodies = opts.bodies ? Db.rowsById('bodies', b.rows.map(function (it) { return it.obj[idKey]; })) : {};
        var extra = Setup.rerunTx(!!(info && info.rerun));
        var writes = [], bodyWrites = [], changed = 0, n = 0;
        for (var i = 0; i < b.rows.length; i++) {
          if (n > 0 && Date.now() > until) break;
          n++;
          var it = b.rows[i];
          var id = it.obj[idKey];
          if (id === '' || id === null || id === undefined) continue;
          var body = opts.bodies ? bodies[String(id)] || null : null;
          var r = Setup.applyRow(table, it, body, fns, ctx, extra);
          if (r.patch) writes.push({ row: it.row, raw: it.raw, patch: r.patch });
          if (r.bodyPatch) bodyWrites.push({ row: body.row, raw: body.raw, patch: r.bodyPatch });
          if (r.patch || r.bodyPatch) changed++;
        }
        Db.writeRows(table, writes);
        Db.writeRows('bodies', bodyWrites);
        return { next: from + n, total: b.total, changed: changed };
      }
    };
  },

  /** やり直しの区切りの tx.rerun・tx.has（ID の列は表・シートごとに1回だけ読む） */
  rerunTx: function (rerun) {
    var seen = {};
    return {
      rerun: rerun,
      has: function (table, id, sheetName) {
        if (!rerun) return false;
        var d = TABLES[table];
        var name = sheetName || d.sheet;
        if (!seen[name]) {
          seen[name] = {};
          var s = Db.sheet(table, name, false);
          if (s) Db.columns(table, [d.key], name).forEach(function (r) { seen[name][String(r[d.key])] = true; });
        }
        return !!seen[name][String(id)];
      }
    };
  },

  /** 1行に手順の関数を当てる → { patch, bodyPatch }（今の値とちがう項目だけ。なければ null） */
  applyRow: function (table, it, body, fns, ctx, extra) {
    var patch = {}, bodyPatch = {};
    var merge = function (to, p) { Object.keys(p || {}).forEach(function (k) { if (p[k] !== undefined) to[k] = p[k]; }); return to; };
    var tx = {
      ctx: ctx,
      body: function () { return body ? merge(merge({}, body.obj), bodyPatch) : null; },
      saveBody: function (p) { if (!body) return false; merge(bodyPatch, p); return true; },
      banner: function (k, v) { Setup.banner(k, v); },
      rerun: !!(extra && extra.rerun),
      has: function (t, id, sheetName) { return extra ? extra.has(t, id, sheetName) : false; }
    };
    fns.forEach(function (fn) {
      var p = fn(merge(merge({}, it.obj), patch), tx);
      if (p && typeof p === 'object') merge(patch, p);
    });
    return { patch: Db.diff(table, it.obj, patch), bodyPatch: body ? Db.diff('bodies', body.obj, bodyPatch) : null };
  },

  /* ---------- 少しずつ進めるしくみ ---------- */

  /**
   * 更新の手順を、少しずつ進める（spec 1.6）。続きがあれば NEXT_MS 後の1回だけのトリガーで、また呼ばれる。
   *  steps：[{ key, label, tables（ロックの中で読み直す表）, total() → 数, run(from, max, until) → { next, total, changed } }]
   *         1回で終わる手順は { key, label, tables, once() → 変えた数 }
   *  opts ：{ job: 'migrate' | 'unmigrate', label }
   * → { job, label, state: 'done' | 'running' | 'waiting' | 'stopped', done, total, step, scheduled, changed, error }
   */
  runMaintenance: function (steps, opts) {
    opts = opts || {};
    var job = opts.job || 'maintenance';
    var label = opts.label || Setup.jobLabel(job);
    var started = Date.now();
    Db.reset(); Settings.reset();
    var ctx = Setup.ctx();
    var cur = Setup.migrationState();
    // 元に戻す（unmigrate）は、いつでも始められる（途中の更新より優先）
    if (cur && cur.state === 'running' && cur.job !== job && job !== 'unmigrate') {
      throw new AppError('「' + Setup.jobLabel(cur.job) + '」が途中です。終わるのを待ってから始めてください。');
    }
    if (cur && cur.state === 'stopped' && cur.job === job) {
      cur.state = 'running'; cur.errors = 0;   // 止まったところから続ける
    } else if (!cur || cur.state !== 'running' || cur.job !== job) {
      // 元に戻した（unmigrate）あとの更新：前の版に戻していたあいだの確認・直しを確かめ直す（Approval.rolledBack_）
      var afterRollback = job === 'migrate' && !!cur && (cur.job === 'unmigrate' || (cur.job === 'migrate' && !!cur.afterRollback && cur.state !== 'done'));
      cur = { job: job, state: 'running', step: 0, from: 0, startedAt: U.now(), by: ctx.email, errors: 0, changed: {} };
      if (afterRollback) cur.afterRollback = true;
      Logs.op(ctx, label + 'を始めました', '更新', '手順：' + steps.map(function (s) { return s.label; }).join('・'));
    }
    cur.changed = cur.changed || {};
    var totals = steps.map(function (s) {
      if (s.once) return 1;
      try { return Math.max(Number(s.total()) || 0, 0); } catch (e) { return 0; }
    });
    var progress = function () {
      var done = 0, total = 0;
      totals.forEach(function (t, i) { total += t; if (i < cur.step) done += t; });
      if (cur.step < steps.length) done += Math.min(cur.from, totals[cur.step]);
      return { since: cur.startedAt, by: cur.by, job: job, label: label, step: cur.step < steps.length ? steps[cur.step].label : '', done: done, total: total };
    };
    var save = function (maint) {
      Props.set(Setup.CURSOR, JSON.stringify(cur));
      if (maint) Setup.setMaintenance(progress());
    };
    var result = function (state, extra) {
      var p = progress();
      return Object.assign({ job: job, label: label, state: state, done: p.done, total: p.total, step: p.step, changed: cur.changed }, extra || {});
    };
    Setup.dropTriggers();
    // 見守りのトリガー（6分の上限で切られても、7分後に続きから進む。ふつうに終われば下で作り直す）
    Setup.schedule(Setup.WATCHDOG_MS);
    save(true);

    var batches = 0, stop = '';
    while (cur.step < steps.length) {
      if (batches > 0 && Date.now() - started > Setup.RUN_MS) break;
      var st = steps[cur.step];
      var r;
      // 始める区切りを残しておく（cur.open）。前の実行が同じ区切りの途中で切れていたら「やり直し」（行の関数が二重に足さない）
      var rerun = !!(cur.open && cur.open.step === cur.step && cur.open.from === cur.from);
      if (!st.once) { cur.open = { step: cur.step, from: cur.from }; save(false); }
      try {
        r = Db.withLock(function () {
          if (st.once) return { next: 1, total: 1, changed: Number(st.once()) || 0 };
          return st.run(cur.from, Setup.BATCH_ROWS, Date.now() + Setup.BATCH_MS, { rerun: rerun });
        }, st.tables || []);
      } catch (e) {
        if (e && e.code === 'BUSY') { delete cur.open; stop = 'waiting'; break; }   // ほかの人が保存中（まだ何も書いていない）。1分後に続ける
        cur.errors = (Number(cur.errors) || 0) + 1;
        cur.lastError = U.truncate(U.str(e && e.message || e), 300);
        console.error(label + '（' + st.label + '）: ' + (e && e.stack || e));
        if (cur.errors >= 3) {
          // くり返しエラーになるときは止めて、アプリをふだんどおり使えるようにする（メニューからまた始めると、ここから続ける）
          cur.state = 'stopped';
          Props.set(Setup.CURSOR, JSON.stringify(cur));
          Setup.setMaintenance(null);
          Setup.dropTriggers();
          Logs.op(ctx, label + 'が止まりました', '更新', '手順：' + st.label + '・エラー：' + cur.lastError);
          return result('stopped', { error: cur.lastError });
        }
        stop = 'error';
        break;
      }
      batches++;
      cur.errors = 0;
      delete cur.open;
      cur.changed[st.key] = (Number(cur.changed[st.key]) || 0) + (Number(r.changed) || 0);
      var total = st.once ? 1 : Math.max(Number(r.total) || 0, 0);
      totals[cur.step] = total;
      if (r.next >= total) { cur.step++; cur.from = 0; }
      else cur.from = Math.max(Number(r.next) || 0, cur.from + 1);
      save(true);
      if (cur.step < steps.length) Utilities.sleep(Setup.PAUSE_MS);
    }

    if (cur.step >= steps.length) {
      cur.state = 'done';
      cur.doneAt = U.now();
      cur.step = steps.length; cur.from = 0;
      delete cur.lastError;
      delete cur.open;
      Props.set(Setup.CURSOR, JSON.stringify(cur));
      Setup.setMaintenance(null);
      Setup.dropTriggers();
      Logs.op(ctx, label + 'が終わりました', '更新', '変えたもの：' + JSON.stringify(cur.changed));
      return result('done');
    }
    save(true);
    Setup.dropTriggers();   // 見守りのトリガーを、1分後のトリガーに作り直す
    var scheduled = Setup.schedule();
    return result(stop === 'waiting' ? 'waiting' : 'running', { scheduled: scheduled, error: stop === 'error' ? cur.lastError : '' });
  },

  /** 続きを ms（省くと NEXT_MS）後に1回だけ動かす（作れなかったら false） */
  schedule: function (ms) {
    try {
      ScriptApp.newTrigger(Setup.TRIGGER).timeBased().after(Number(ms) || Setup.NEXT_MS).create();
      return true;
    } catch (e) {
      console.warn('続きのトリガーを作れませんでした: ' + e);
      return false;
    }
  },

  /** 続きのトリガーを消す（動いたあとのものも残るので、毎回消してから作り直す） */
  dropTriggers: function () {
    try {
      ScriptApp.getProjectTriggers().forEach(function (t) {
        if (t.getHandlerFunction() === Setup.TRIGGER) ScriptApp.deleteTrigger(t);
      });
    } catch (e) { console.warn('トリガーを確かめられませんでした: ' + e); }
  },

  /** v6 への更新（spec 2.7）。始めるときも、続きを進めるときも、これを呼ぶ */
  migrateV6: function () {
    return Setup.runMaintenance(Setup.v6Steps(), { job: 'migrate', label: Setup.JOBS.migrate });
  },

  /** v6 の更新を元に戻す（spec 1.6）。staging で練習してから本番で */
  unmigrateV6: function () {
    return Setup.runMaintenance(Setup.unmigrateSteps(), { job: 'unmigrate', label: Setup.JOBS.unmigrate });
  },

  /**
   * v6 で作った本部の書類（園ID が ALL：会議・研修の記録など）の数。前の版（v5）では、管理者もふくめて、だれも開けない
   * （もう一度 v6 にすると戻る）。元に戻す前の確かめで知らせる（数だけ。記録の中身は読まない・返さない。見直し1・G4）
   */
  corpRecords: function () {
    var n = 0;
    try { Db.all('records').forEach(function (r) { if (!r.deleted && U.str(r.facilityId) === 'ALL') n++; }); } catch (e) { n = 0; }
    return n;
  },
  /** 元に戻す前の確かめの1行（本部の書類がなければ空） */
  corpRecordsNote: function () {
    var n = Setup.corpRecords();
    return n ? '・v6 で作った本部の書類（会議・研修の記録など ' + n + '件）は、前の版では開けません（管理者も）。もう一度 v6 にすると開けます。' +
      '要るものは、先に PDF に保存してください（「いいえ」でやめられます）。\n' : '';
  },

  /** 結果をメニューの知らせの文に */
  resultText: function (r) {
    if (!r) return '';
    var pct = r.total ? '（' + r.done + ' / ' + r.total + '）' : '';
    if (r.state === 'done') return r.label + 'が終わりました。アプリはふだんどおり使えます。';
    if (r.state === 'stopped') {
      return r.label + 'は、エラーが続いたため止めました' + pct + '。\nエラー：' + U.str(r.error) +
        '\n\nアプリはふだんどおり使えます。原因を直してから、もう一度メニューから始めてください（止まったところから続けます）。';
    }
    var t = r.label + 'を途中まで進めました' + pct + '。' +
      (r.state === 'waiting' ? 'ほかの人が保存中だったので、' : '') +
      '続きは1分ごとに自動で進みます。このスプレッドシートは閉じてかまいません。\n終わるまで、アプリは「読むだけ」になります。';
    if (r.error) t += '\n\n（エラーがありました：' + r.error + '。1分後にもう一度試します）';
    if (r.scheduled === false) {
      t += '\n\nただし、続きを自動で進める準備（トリガー）ができませんでした。Apps Script のエディタで authorize を実行して権限を許可してから、' +
        'メニューの「' + r.label + '」をもう一度押してください（続きから進みます）。';
    }
    return t;
  }
};

var GS_V_Setup = '6.0.0';
