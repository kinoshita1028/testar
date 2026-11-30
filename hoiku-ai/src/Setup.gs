/**
 * ほいくAI — 初期設定（法人ごとに1回）
 *
 * 使い方（どちらか）
 *  A. 配布されたスプレッドシートをコピー →「ほいくAI」メニュー →「初期設定を行う」
 *  B. Apps Script エディタで setup を選んで実行
 *
 * やること：データ用のシートを作る／ドライブにフォルダを作る／法人共通の標準書式を登録／
 *           実行した人を「管理者」として登録
 */

function onOpen() {
  try {
    SpreadsheetApp.getUi().createMenu(APP_NAME)
      .addItem('初期設定を行う', 'setup')
      .addItem('AIのAPIキーを設定する（GPT・Gemini）', 'menuSetApiKey')
      .addItem('アプリのURLを表示する', 'menuShowUrl')
      .addSeparator()
      .addItem('お試し用のデータを入れる', 'setupSampleData')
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
    if (!existing[d[0]]) Db.insert('settings', { key: d[0], value: d[2], note: d[1] });
  });
  Settings.reset();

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

  var msg = '初期設定が終わりました。\n\n次に：\n1. Apps Script の「デプロイ」→「新しいデプロイ」→ 種類「ウェブアプリ」で公開します\n' +
    '   （実行するユーザー：自分／アクセスできるユーザー：組織内の全員）\n2. 公開したURLを開き、「アプリの設定」でAIのAPIキー（GPT か Gemini）と園を登録します\n3. Googleサイトに「埋め込む」→「URL」で貼り付けます';
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { console.log(msg); }
  return msg;
}

function guardOwner_() {
  // Webアプリ経由では呼べないように：管理者または未設定のときだけ
  var active = '';
  try { active = Session.getActiveUser().getEmail(); } catch (e) { active = ''; }
  var me = Session.getEffectiveUser().getEmail();
  if (active && me && active.toLowerCase() !== me.toLowerCase()) {
    var u = null;
    try { u = Db.get('users', active.toLowerCase()); } catch (e2) { u = null; }
    if (!u || Auth.roleKey(u.role) !== 'admin') throw new AppError('初期設定はスクリプトの持ち主（管理者）だけが実行できます。');
  }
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
