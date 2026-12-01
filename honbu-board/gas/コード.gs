/**
 * 本部掲示板 v2 — サーバー（Google Apps Script / V8）
 * 社会福祉法人 真人舎　本部 → 各園（10園）への連絡・依頼・提出物の掲示板。
 *
 * 仕様は SPEC.md（契約）に従う。
 *  - 公開関数（google.script.run から呼べる）: getBootstrap, getArchive, respond, uploadFile, saveNotice,
 *    setNoticeStatus, deleteNotice, reviewResponse, sendReminder, saveSettings,
 *    exportResponses, loadSampleData, clearSampleData
 *  - エディタ/トリガー用: doGet, setup, dailyReminder, installDailyReminder, removeDailyReminder
 *  - 末尾が "_" の関数は内部用（クライアントからは呼べない）
 *
 * デプロイ：実行ユーザー＝自分（shinjinsha.jp の Workspace アカウント）／アクセス＝shinjinsha.jp 内の全員
 * 役割（管理者・園長・閲覧者）はリクエストごとにサーバー側でメールアドレスから判定する。
 */

/* =====================================================================
 * 1. 定数
 * ===================================================================== */

var APP_VERSION = '2.0.0';
var TZ = 'Asia/Tokyo';

/**
 * コードで固定の管理者（設定画面からは削除できない）
 * ※ gmail.com のアドレスは法人外のため、setup() などで Drive・スプレッドシートを共有しない（ALLOWED_EMAIL_DOMAINS 参照）。
 *   本番で不要なら、引き渡し前に法人と確認のうえ削除すること。
 */
var BOOTSTRAP_ADMINS = Object.freeze([
  'tjn.n.kinoshita@gmail.com',
  'master@shinjinsha.jp',     // 旧版は "shinjunsha.jp" の誤記だった
  'jimu1@shinjinsha.jp'
]);

/**
 * 園長・追加の管理者として登録できるメールのドメイン（Web アプリのアクセスは「shinjinsha.jp 内の全員」なので、
 * それ以外のアドレスはログインできず、メール・Drive 共有の漏えい先になるだけ）。空配列なら制限しない。
 */
var ALLOWED_EMAIL_DOMAINS = Object.freeze(['shinjinsha.jp']);

/** スクリプトプロパティのキー */
var PROP = Object.freeze({
  DB_ID: 'DB_ID',
  ROOT_FOLDER_ID: 'ROOT_FOLDER_ID',
  ATTACH_FOLDER_ID: 'ATTACH_FOLDER_ID',
  UPLOAD_FOLDER_ID: 'UPLOAD_FOLDER_ID',
  EXPORT_FOLDER_ID: 'EXPORT_FOLDER_ID',
  DB_GEN: 'DB_GEN',                         // 書き込みごとに変わる世代トークン（キャッシュ整合用）
  LAST_DAILY_REMINDER: 'LAST_DAILY_REMINDER', // 自動リマインドの二重送信防止（yyyy-MM-dd）
  SETUP_VERSION: 'SETUP_VERSION',           // 初期設定を済ませたスキーマの版（一致すれば初期設定を省く）
  APP_OWNER: 'APP_OWNER'                    // Web アプリを実行しているアカウント（トリガーの持ち主の確認用）
});

/** スキーマを変えたら上げる（runSetup_ を1回だけ走らせ、足りない列・設定を追加する） */
var SETUP_VERSION = '2.0.0-s3';

/** Drive / スプレッドシートの名前 */
var NAMES = Object.freeze({
  DB: '本部掲示板 データ',
  ROOT: '本部掲示板',
  ATTACH: '本部添付',
  UPLOAD: '提出ファイル',
  EXPORT: '書き出し'
});

/** シート名 */
var SHEET = Object.freeze({
  NOTICES: '連絡',
  RESPONSES: '報告',
  NURSERIES: '園',
  SETTINGS: '設定',
  LOGS: '履歴'
});

/**
 * 列定義（ヘッダー名で列を探す。管理者が列を並べ替えても動く）
 * type: str | date('yyyy-MM-dd') | time('HH:mm') | iso | int | bool | json
 */
var SCHEMA = {};
SCHEMA[SHEET.NOTICES] = [
  { name: 'id', type: 'str', width: 130 },
  { name: 'status', type: 'str', width: 80 },
  { name: 'title', type: 'str', width: 280 },
  { name: 'body', type: 'str', width: 360 },
  { name: 'category', type: 'str', width: 110 },
  { name: 'importance', type: 'str', width: 80 },
  { name: 'responseType', type: 'str', width: 90 },
  { name: 'fields', type: 'json', width: 200 },
  { name: 'targets', type: 'json', width: 140 },
  { name: 'deadline', type: 'date', width: 95 },
  { name: 'deadlineTime', type: 'time', width: 70 },
  { name: 'attachments', type: 'json', width: 200 },
  { name: 'pinned', type: 'bool', width: 60 },
  { name: 'shareResponses', type: 'bool', width: 60 },
  { name: 'memo', type: 'str', width: 200 },
  { name: 'createdAt', type: 'iso', width: 170 },
  { name: 'createdBy', type: 'str', width: 170 },
  { name: 'updatedAt', type: 'iso', width: 170 },
  { name: 'updatedBy', type: 'str', width: 170 },
  { name: 'publishedAt', type: 'iso', width: 170 },
  { name: 'version', type: 'int', width: 60 },
  { name: 'lastRemindedAt', type: 'iso', width: 170 },
  { name: 'sample', type: 'bool', width: 60 }
];
SCHEMA[SHEET.RESPONSES] = [
  { name: 'noticeId', type: 'str', width: 130 },
  { name: 'nurseryId', type: 'str', width: 70 },
  { name: 'state', type: 'str', width: 90 },
  { name: 'comment', type: 'str', width: 260 },
  { name: 'answers', type: 'json', width: 260 },
  { name: 'files', type: 'json', width: 200 },
  { name: 'late', type: 'bool', width: 60 },
  { name: 'reviewed', type: 'bool', width: 60 },
  { name: 'reviewedAt', type: 'iso', width: 170 },
  { name: 'reviewedBy', type: 'str', width: 170 },
  { name: 'returnReason', type: 'str', width: 200 },
  { name: 'doneAt', type: 'iso', width: 170 },
  { name: 'updatedAt', type: 'iso', width: 170 },
  { name: 'updatedBy', type: 'str', width: 170 },
  { name: 'proxy', type: 'bool', width: 60 },
  { name: 'version', type: 'int', width: 60 },
  { name: 'lastRequestId', type: 'str', width: 120 },
  { name: 'submittedAt', type: 'iso', width: 170 }   // 最初に提出（完了）した日時。期限後かどうかの判定に使う
];
SCHEMA[SHEET.NURSERIES] = [
  { name: 'id', type: 'str', width: 60 },
  { name: 'order', type: 'int', width: 60 },
  { name: 'name', type: 'str', width: 200 },
  { name: 'short', type: 'str', width: 100 },
  { name: 'mark', type: 'str', width: 70 },
  { name: 'color', type: 'str', width: 80 },
  { name: 'emails', type: 'str', width: 320 },
  { name: 'active', type: 'bool', width: 60 },
  { name: 'addedAt', type: 'iso', width: 170 }       // 設定画面で追加した日時（空＝最初からある園）
];
SCHEMA[SHEET.SETTINGS] = [
  { name: 'key', type: 'str', width: 160 },
  { name: 'value', type: 'str', width: 420 },
  { name: '説明', type: 'str', width: 360 }
];
SCHEMA[SHEET.LOGS] = [
  { name: 'at', type: 'iso', width: 170 },
  { name: 'actor', type: 'str', width: 200 },
  { name: 'role', type: 'str', width: 70 },
  { name: 'action', type: 'str', width: 130 },
  { name: 'noticeId', type: 'str', width: 130 },
  { name: 'nurseryId', type: 'str', width: 70 },
  { name: 'detail', type: 'str', width: 480 }
];

/** 園の初期データ（§3） */
var DEFAULT_NURSERIES = Object.freeze([
  { id: 'n01', order: 1, name: '東江こども園', short: '東江', mark: '東江', color: 'blue' },
  { id: 'n02', order: 2, name: '今尾コスモスこども園', short: 'コスモス', mark: 'コス', color: 'pink' },
  { id: 'n03', order: 3, name: 'かわせみこども園', short: 'かわせみ', mark: 'かわ', color: 'teal' },
  { id: 'n04', order: 4, name: 'はなみずきこども園', short: 'はなみずき', mark: 'はな', color: 'amber' },
  { id: 'n05', order: 5, name: 'もちのきこども園', short: 'もちのき', mark: 'もち', color: 'green' },
  { id: 'n06', order: 6, name: 'さくら保育園', short: 'さくら', mark: 'さく', color: 'red' },
  { id: 'n07', order: 7, name: 'あおば保育園', short: 'あおば', mark: 'あお', color: 'emerald' },
  { id: 'n08', order: 8, name: '東郷あやめこども園', short: '東郷', mark: 'あやめ', color: 'purple' },
  { id: 'n09', order: 9, name: '東山ガーデニアこども園', short: '東山', mark: 'ガーデ', color: 'slate' },
  { id: 'n10', order: 10, name: '沓掛けやき保育園', short: '沓掛', mark: 'けやき', color: 'olive' }
]);

var PALETTE = Object.freeze(['blue', 'pink', 'teal', 'amber', 'green', 'red', 'emerald', 'purple', 'slate', 'olive', 'indigo', 'orange']);

/** 設定シートの初期値（§4.4） */
var DEFAULT_SETTINGS = Object.freeze([
  { key: 'admins', value: '', note: '管理者のメールアドレス（カンマ区切り。コードで固定の管理者に追加されます）' },
  { key: 'boardTitle', value: '本部掲示板', note: '画面のタイトル' },
  { key: 'orgName', value: '社会福祉法人 真人舎', note: '法人名' },
  { key: 'portalUrl', value: 'https://sites.google.com/shinjinsha.jp/encho/ホーム', note: '園長ポータルのURL（メールのリンクに使用）' },
  { key: 'webAppUrl', value: '', note: 'Web アプリのURL（https://script.google.com/…/exec）。メールの「掲示板で開く」などのリンクに使用。空なら自動で判定' },
  { key: 'allowNurserySelect', value: 'FALSE', note: 'TRUE にすると、未登録のアカウントでも園を選んで報告できます' },
  { key: 'categories', value: '周知,依頼,提出物,調査・アンケート,研修,安全・衛生,行事,事務', note: 'カテゴリ（カンマ区切り）' },
  { key: 'notifyDefault', value: 'TRUE', note: '「公開時にメールで通知」の初期値' },
  { key: 'autoRemind', value: 'FALSE', note: 'TRUE にすると毎日、期限が近い・過ぎた連絡を各園にメールでお知らせします' },
  { key: 'remindHour', value: '8', note: '自動リマインドの送信時刻（0〜23時）' },
  { key: 'maxFileMb', value: '10', note: 'アップロードできるファイルの最大サイズ（MB）' }
]);

var ENUM = Object.freeze({
  status: ['draft', 'published', 'archived'],
  importance: ['normal', 'important', 'urgent'],
  responseType: ['none', 'ack', 'task', 'submit'],
  fieldType: ['text', 'textarea', 'number', 'date', 'select', 'radio', 'checkbox', 'file'],
  state: ['pending', 'in_progress', 'done', 'returned'],
  attachmentKind: ['file', 'link']
});

var LIMIT = Object.freeze({
  title: 120, body: 5000, memo: 1000, category: 30, comment: 1000,
  fields: 20, fieldLabel: 100, fieldOptions: 30, fieldOption: 100, fieldHelp: 200,
  answerText: 500, answerTextarea: 3000,
  attachments: 10, attachmentName: 200, url: 2000,
  returnReason: 300, reminderMessage: 500, logDetail: 500, logsInSnapshot: 300,
  filesPerField: 5, fileName: 120,
  nurseryName: 40, nurseryShort: 8, nurseryMark: 3, emailsPerNursery: 20, admins: 50,
  categories: 30, boardTitle: 40, orgName: 60, portalUrl: 500,
  cellJson: 49000,            // JSON を入れるセルの上限（スプレッドシートの1セルは 50,000 文字まで）
  archivePage: 200            // getArchive の1回の最大件数
});

var RE = Object.freeze({
  noticeId: /^nt_[0-9a-f]{12}$/,
  nurseryId: /^n[0-9a-z_]{1,23}$/,
  fieldId: /^[a-z0-9_]{1,24}$/,
  fileId: /^[A-Za-z0-9_-]{1,128}$/,
  requestId: /^[A-Za-z0-9_.:-]{1,64}$/,
  date: /^(\d{4})-(\d{2})-(\d{2})$/,
  time: /^([01]\d|2[0-3]):([0-5]\d)$/,
  // ASCII のみ（全角英数字は normEmail_ で半角にしてから検査する）
  email: /^(?=[\x21-\x7e]+$)[^\s@,;:<>()\[\]"'\\]+@[^\s@,;:<>()\[\]"'\\]+\.[^\s@,;:<>()\[\]"'\\]+$/,
  // Web アプリの本番 URL（/dev は編集者しか開けないので不可）
  webAppUrl: /^https:\/\/script\.google\.com\/(?:a\/macros\/[^\/?#]+\/|a\/[^\/?#]+\/macros\/|macros\/)s\/[A-Za-z0-9_-]+\/exec$/,
  mime: /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,63}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,99}$/
});

/** アップロードを拒否する拡張子・MIME（§5.4）。実行形式・スクリプト・ショートカット・ディスクイメージ・HTML など */
var BLOCKED_EXT = Object.freeze(['exe', 'bat', 'cmd', 'js', 'vbs', 'scr', 'msi', 'ps1', 'sh', 'com', 'jar', 'wsf', 'hta', 'lnk', 'jse', 'vbe',
  'pif', 'cpl', 'msc', 'reg', 'dll', 'iso', 'img', 'vhd', 'vhdx', 'url', 'appref-ms', 'scf', 'inf', 'msp', 'psm1', 'vbscript',
  'gadget', 'application', 'html', 'htm', 'xhtml', 'svg', 'mht', 'mhtml', 'chm', 'ws', 'wsc', 'wsh', 'msh', 'settingcontent-ms']);
var BLOCKED_MIME = Object.freeze(['application/x-msdownload', 'application/x-msdos-program', 'application/x-sh', 'application/x-bat',
  'text/html', 'application/xhtml+xml', 'image/svg+xml', 'application/hta', 'application/x-ms-shortcut']);

var MAX_FILES_PER_FIELD = 5;
var MAX_FILE_MB = 20;                // google.script.run で base64 を1回で送れる現実的な上限（設定 maxFileMb の最大）
var ARCHIVE_DAYS = 180;              // アーカイブ後これより古い（動きのない）連絡はスナップショットに含めない（getArchive で取得）
var CACHE_TTL = 300;                 // スナップショットキャッシュ（秒）
var CACHE_CHUNK_CHARS = 30000;       // 1チャンクの文字数（UTF-8 で最大 ~90KB）
var CACHE_MAX_CHARS = 3000000;       // これを超える場合はキャッシュしない
var UPLOAD_TOKEN_TTL = 21600;        // アップロード確認トークン（6時間）
var LOCK_WAIT_MS = 20000;

var MSG = Object.freeze({
  busy: 'ただいま混み合っています。数秒後にもう一度お試しください。',
  badInput: '入力内容の形式が正しくありません。画面を更新してからもう一度お試しください。',
  adminOnly: 'この操作は本部（管理者）のみ行えます。',
  noticeNotFound: 'この連絡が見つかりません。削除されたか、まだ公開されていない可能性があります。画面を更新してください。',
  noticeClosed: 'この連絡は受付を終了しています。',
  conflict: '他の人がこの連絡を先に更新しました。右上の更新ボタン（⟳）で最新の状態にしてから、もう一度お試しください。'
});

var RESPONSE_TYPE_LABEL = Object.freeze({
  none: 'お知らせ（報告不要）', ack: '確認のみ', task: '対応して完了報告', submit: '提出・回答'
});
var IMPORTANCE_LABEL = Object.freeze({ normal: '通常', important: '重要', urgent: '至急' });
var WEEKDAY_JA = ['日', '月', '火', '水', '木', '金', '土'];

/* =====================================================================
 * 2. 実行ごとの状態（GAS は呼び出しごとに新しい実行だが、ローカル検証環境では
 *    グローバルが残るため、公開関数の先頭で必ず beginRequest_() でリセットする）
 * ===================================================================== */

var STATE_ = { db: null, ss: null, ids: null, props: null, allProps: null, user: null, lockDepth: 0, rows: null };

function beginRequest_() {
  STATE_.db = null;
  STATE_.ss = null;
  STATE_.ids = null;
  STATE_.props = null;
  STATE_.allProps = null;
  STATE_.user = null;
  STATE_.rows = null;   // ロック内で読んだ行番号の索引（キャッシュには入れない）
  // lockDepth は withLock_ が管理するので触らない
}

/* =====================================================================
 * 3. 汎用ユーティリティ
 * ===================================================================== */

function isDate_(v) {
  return Object.prototype.toString.call(v) === '[object Date]';
}

function isPlainObject_(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v) || isDate_(v)) return false;
  var proto = Object.getPrototypeOf(v);
  return proto === null || proto === Object.prototype || Object.getPrototypeOf(proto) === null;
}

function has_(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function nowIso_() {
  return new Date().toISOString();
}

function fmt_(date, pattern) {
  return Utilities.formatDate(date, TZ, pattern);
}

/** 今日（JST）'yyyy-MM-dd' */
function todayJst_() {
  return fmt_(new Date(), 'yyyy-MM-dd');
}

/** 今日から n 日後（JST）'yyyy-MM-dd' */
function addDaysJst_(n) {
  return fmt_(new Date(new Date().getTime() + n * 86400000), 'yyyy-MM-dd');
}

/** n 分前の ISO 文字列 */
function minutesAgoIso_(minutes) {
  return new Date(new Date().getTime() - minutes * 60000).toISOString();
}

/** 'yyyy-MM-dd' が実在する日付か */
function isValidDate_(s) {
  var m = RE.date.exec(String(s));
  if (!m) return false;
  var y = +m[1], mo = +m[2], d = +m[3];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  var dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/**
 * 期限の瞬間（ミリ秒）。deadline + deadlineTime を JST として解釈。
 * 時刻なしは「その日の終わり」＝ 23:59:59.999 JST（画面の表示と同じ）。期限なしは null。
 */
function deadlineMs_(deadline, deadlineTime) {
  if (!deadline || !isValidDate_(deadline)) return null;
  var d = RE.date.exec(deadline);
  var t = RE.time.exec(deadlineTime || '');
  if (!t) return Date.UTC(+d[1], +d[2] - 1, +d[3], 23 - 9, 59, 59, 999);
  return Date.UTC(+d[1], +d[2] - 1, +d[3], +t[1] - 9, +t[2], 0, 0);
}

/** 日時（ISO）が期限後か */
function isLate_(notice, doneAtIso) {
  var ms = deadlineMs_(notice.deadline, notice.deadlineTime);
  if (ms === null || !doneAtIso) return false;
  var done = new Date(doneAtIso).getTime();
  return isFinite(done) && done > ms;
}

/**
 * 報告が「期限後」か（保存しておいた値ではなく、いまの期限から毎回求める）。
 * 最初に提出した日時（submittedAt）で判定するので、期限の延長・訂正はすぐ反映され、
 * 差し戻し後の再提出や「報告を修正」で期限後に変わることはない。
 */
function lateOf_(notice, r) {
  if (!r || r.state !== 'done' || notice.responseType === 'none') return false;
  return isLate_(notice, r.submittedAt || r.doneAt);
}

/** 'yyyy-MM-dd' → '12月2日(水)' */
function jpDate_(ymd) {
  var m = RE.date.exec(ymd || '');
  if (!m) return '';
  var dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return (+m[2]) + '月' + (+m[3]) + '日(' + WEEKDAY_JA[dt.getUTCDay()] + ')';
}

/** 期限の表示文字列 '12月2日(水) 17:00 まで' / '期限なし' */
function deadlineText_(notice) {
  if (!notice.deadline) return '期限なし';
  return jpDate_(notice.deadline) + (notice.deadlineTime ? ' ' + notice.deadlineTime : '') + ' まで';
}

/** ISO → 'M/d HH:mm'（JST） */
function shortDateTime_(iso) {
  if (!iso) return '';
  var d = new Date(iso);
  if (!isFinite(d.getTime())) return '';
  return fmt_(d, 'M/d HH:mm');
}

/** HTML エスケープ（メール本文用） */
function escapeHtml_(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** 文字数（サロゲートペアを1文字として数える） */
function charLen_(s) {
  return Array.from(String(s)).length;
}

function truncate_(s, max) {
  var arr = Array.from(String(s === null || s === undefined ? '' : s));
  return arr.length > max ? arr.slice(0, max - 1).join('') + '…' : arr.join('');
}

/** 全角数字・記号を半角に */
function toHalfWidthNumber_(s) {
  return String(s).replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
    .replace(/[．]/g, '.').replace(/[－ー−]/g, '-').replace(/[,，]/g, '').trim();
}

/** カンマ・読点・改行区切りのリスト → 配列（空要素除去・重複除去） */
function splitList_(s) {
  var out = [];
  String(s === null || s === undefined ? '' : s).split(/[,、，\n\r;；]+/).forEach(function (x) {
    var v = x.trim();
    if (v && out.indexOf(v) < 0) out.push(v);
  });
  return out;
}

/**
 * メールアドレスの正規化：全角英数字・＠・．を半角に（NFKC）、前後の空白・末尾のドットを除き、小文字に。
 * Session.getActiveUser().getEmail() と必ず同じ形で比べられるようにする。
 */
function normEmail_(s) {
  var v = String(s === null || s === undefined ? '' : s);
  try { v = v.normalize('NFKC'); } catch (e) { /* normalize が無い環境ではそのまま */ }
  return v.trim().replace(/\.+$/, '').toLowerCase();
}

/** 法人のドメイン（ALLOWED_EMAIL_DOMAINS）のアドレスか */
function isOrgEmail_(email) {
  if (!ALLOWED_EMAIL_DOMAINS.length) return true;
  var domain = String(email || '').split('@')[1] || '';
  return ALLOWED_EMAIL_DOMAINS.indexOf(domain) >= 0;
}

/** 許可されたドメインの説明（エラーメッセージ用） */
function orgDomainText_() {
  return ALLOWED_EMAIL_DOMAINS.join('・');
}

/**
 * メールアドレスのリスト（文字列 or 配列）を正規化。不正なもの・法人外のドメインは除外
 * （シートを直接編集して法人外のアドレスを入れても、メールや共有の宛先にしない）
 */
function emailList_(v) {
  var arr = Array.isArray(v) ? v : splitList_(v);
  var out = [];
  arr.forEach(function (x) {
    var e = normEmail_(x);
    if (e && RE.email.test(e) && isOrgEmail_(e) && out.indexOf(e) < 0) out.push(e);
  });
  return out;
}

function newId_(prefix, len) {
  return prefix + Utilities.getUuid().replace(/-/g, '').toLowerCase().slice(0, len);
}

/** 出力の最終防御：Date → ISO、配列内 undefined → null、関数・undefined プロパティ除去 */
function deepSanitize_(obj) {
  return JSON.parse(JSON.stringify(obj, function (key, value) {
    if (typeof value === 'number' && !isFinite(value)) return null;
    if (typeof value === 'function') return undefined;
    return value;
  }));
}

function userError_(msg) {
  return new Error(msg);
}

/* =====================================================================
 * 4. 入力検証ヘルパー（すべての公開関数で使用）
 * ===================================================================== */

/** プレーンオブジェクトで、許可されたキーだけを持つことを確認 */
function requireKeys_(p, allowed, label) {
  if (!isPlainObject_(p)) throw userError_((label ? label + 'の' : '') + MSG.badInput);
  Object.keys(p).forEach(function (k) {
    if (allowed.indexOf(k) < 0) throw userError_('許可されていない入力項目があります（' + String(k).slice(0, 40) + '）。');
  });
  return p;
}

/**
 * 文字列の検証。opts: {max, required, trim(既定 true), allowNumber, def}
 */
function vStr_(v, label, opts) {
  opts = opts || {};
  if (v === undefined || v === null) v = has_(opts, 'def') ? opts.def : '';
  if (typeof v === 'number' && opts.allowNumber && isFinite(v)) v = String(v);
  if (typeof v !== 'string') throw userError_(label + 'の形式が正しくありません。');
  if (opts.trim !== false) v = v.trim();
  // 制御文字（改行・タブ以外）を除去
  v = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  if (opts.required && !v) throw userError_(label + 'を入力してください。');
  if (opts.max && charLen_(v) > opts.max) throw userError_(label + 'は' + opts.max + '文字以内で入力してください。');
  return v;
}

function vBool_(v, label, def) {
  if (v === undefined || v === null) {
    if (def === undefined) throw userError_(label + 'の指定がありません。');
    return def;
  }
  if (typeof v !== 'boolean') throw userError_(label + 'の形式が正しくありません。');
  return v;
}

function vEnum_(v, list, label) {
  if (typeof v !== 'string' || list.indexOf(v) < 0) throw userError_(label + 'の指定が正しくありません。');
  return v;
}

function vInt_(v, label, min, max) {
  var n = typeof v === 'string' && /^-?\d+$/.test(v.trim()) ? parseInt(v, 10) : v;
  if (typeof n !== 'number' || !isFinite(n) || Math.floor(n) !== n) throw userError_(label + 'は整数で指定してください。');
  if (n < min || n > max) throw userError_(label + 'は' + min + '〜' + max + 'の範囲で指定してください。');
  return n;
}

function vNoticeId_(v) {
  if (typeof v !== 'string' || !RE.noticeId.test(v)) throw userError_('連絡の指定が正しくありません。画面を更新してください。');
  return v;
}

function vNurseryId_(v) {
  if (typeof v !== 'string' || !RE.nurseryId.test(v)) throw userError_('園の指定が正しくありません。');
  return v;
}

function vVersion_(v) {
  if (typeof v === 'string' && /^\d+$/.test(v)) v = parseInt(v, 10);
  if (typeof v !== 'number' || !isFinite(v) || v < 0 || Math.floor(v) !== v) throw userError_('版番号（version）の指定が正しくありません。画面を更新してください。');
  return v;
}

function vDate_(v, label) {
  v = vStr_(v, label, { max: 10 });
  if (v && !isValidDate_(v)) throw userError_(label + 'の日付が正しくありません。');
  return v;
}

function vTime_(v, label) {
  v = vStr_(v, label, { max: 5 });
  if (v && !RE.time.test(v)) throw userError_(label + 'の時刻が正しくありません（例 17:00）。');
  return v;
}

function vHttpsUrl_(v, label, required) {
  v = vStr_(v, label, { max: LIMIT.url, required: required });
  if (v && !/^https:\/\/[^\s<>"']+$/i.test(v)) throw userError_(label + 'は https:// で始まるURLを指定してください。');
  return v;
}

/* =====================================================================
 * 5. シートのセル正規化（読み込み時に型を必ずそろえる）
 * ===================================================================== */

/** セルを文字列化（Date は ISO、数値は文字列、真偽値は 'TRUE'/'FALSE'） */
function cellToString_(v) {
  if (v === null || v === undefined) return '';
  if (isDate_(v)) return isFinite(v.getTime()) ? v.toISOString() : '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') return isFinite(v) ? String(v) : '';
  var s = String(v);
  // 数式回避のため先頭に付けたアポストロフィを外す
  if (s.charAt(0) === "'" && s.charAt(1) === '=') s = s.slice(1);
  return s;
}

function cellToBool_(v, def) {
  if (v === true || v === false) return v;
  if (typeof v === 'number') return v !== 0;
  var s = cellToString_(v).trim().toLowerCase();
  if (s === '') return def;
  return s === 'true' || s === '1' || s === 'yes' || s === 'はい' || s === '○';
}

function cellToInt_(v, def) {
  if (typeof v === 'number' && isFinite(v)) return Math.floor(v);
  var s = cellToString_(v).trim();
  if (/^-?\d+(\.\d+)?$/.test(s)) return Math.floor(parseFloat(s));
  return def;
}

function cellToDate_(v) {
  if (isDate_(v)) return isFinite(v.getTime()) ? fmt_(v, 'yyyy-MM-dd') : '';
  var s = cellToString_(v).trim();
  if (!s) return '';
  var m = /^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/.exec(s);
  if (!m) return '';
  var out = m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  return isValidDate_(out) ? out : '';
}

function cellToTime_(v) {
  if (isDate_(v)) return isFinite(v.getTime()) ? fmt_(v, 'HH:mm') : '';
  if (typeof v === 'number' && isFinite(v) && v >= 0 && v < 1) {
    // シリアル値（1日=1）の時刻
    var mins = Math.round(v * 1440);
    return ('0' + Math.floor(mins / 60)).slice(-2) + ':' + ('0' + (mins % 60)).slice(-2);
  }
  var s = cellToString_(v).trim();
  var m = /^(\d{1,2}):(\d{2})/.exec(s);
  if (!m) return '';
  var out = ('0' + m[1]).slice(-2) + ':' + m[2];
  return RE.time.test(out) ? out : '';
}

function cellToIso_(v) {
  if (isDate_(v)) return isFinite(v.getTime()) ? v.toISOString() : '';
  var s = cellToString_(v).trim();
  if (!s) return '';
  var t = new Date(s).getTime();
  return isFinite(t) ? new Date(t).toISOString() : '';
}

function cellToJson_(v, def) {
  var s = cellToString_(v).trim();
  if (!s) return def;
  try {
    var parsed = JSON.parse(s);
    if (Array.isArray(def)) return Array.isArray(parsed) ? parsed : def;
    if (isPlainObject_(def)) return isPlainObject_(parsed) ? parsed : def;
    return parsed;
  } catch (e) {
    return def;
  }
}

/** 列定義に従ってセルを正規化 */
function normCell_(col, v) {
  switch (col.type) {
    case 'bool': return cellToBool_(v, col.name === 'active');
    case 'int': return cellToInt_(v, col.name === 'version' ? 1 : 0);
    case 'date': return cellToDate_(v);
    case 'time': return cellToTime_(v);
    case 'iso': return cellToIso_(v);
    case 'json': return cellToJson_(v, col.name === 'answers' ? {} : []);
    default: return cellToString_(v);
  }
}

/** 値 → 書き込み用セル値 */
function toCell_(col, v) {
  switch (col.type) {
    case 'bool': return v === true;
    case 'int': return String(typeof v === 'number' && isFinite(v) ? Math.floor(v) : 0);
    case 'json':
      var json = JSON.stringify(v === undefined ? null : v);
      // スプレッドシートの1セルは 50,000 文字まで。超えると英語のエラーになるため、書き込む前に止める
      if (json.length > LIMIT.cellJson) {
        throw userError_('入力内容が長すぎて保存できません。文章を短くするか、ファイルにして添付・提出してください。');
      }
      return json;
    default:
      var s = v === null || v === undefined ? '' : String(v);
      // 「=」で始まる文字列は数式として解釈されないようにする
      if (s.charAt(0) === '=') s = "'" + s;
      return s;
  }
}

/** シート用：ユーザー入力由来の値を数式化させない（書き出し用） */
function safeCellText_(v) {
  var s = v === null || v === undefined ? '' : String(v);
  return s.charAt(0) === '=' ? "'" + s : s;
}

/* =====================================================================
 * 6. ロック
 * ===================================================================== */

/** スクリプトロック内で fn を実行（入れ子呼び出し可） */
function withLock_(fn) {
  if (STATE_.lockDepth > 0) return fn();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) throw userError_(MSG.busy);
  STATE_.lockDepth++;
  try {
    return fn();
  } finally {
    STATE_.lockDepth--;
    // ロック内で読んだ行番号は、ロックを離すと他の実行が行を動かすかもしれないので捨てる
    STATE_.rows = null;
    // スプレッドシートへの書き込みはまとめて遅れて反映されるため、ロックを離す前に確定させる
    // （次にロックを取った実行が古い行数を見て、履歴の行を上書きしないように）
    try { SpreadsheetApp.flush(); } catch (e) { /* 無視 */ }
    try { lock.releaseLock(); } catch (e) { /* 無視 */ }
  }
}

/**
 * 書き込みの後の「記録」（履歴・最終送信日時など）用：ロックが混み合っていたら記録をあきらめて続ける。
 * メールの送信やファイルの作成など、取り消せない処理が終わった後に使う（利用者にエラーを見せて再実行させないため）。
 * @return {boolean} 記録できたか
 */
function withLockBestEffort_(fn) {
  try {
    withLock_(fn);
    return true;
  } catch (e) {
    if (e && e.message === MSG.busy) return false;
    throw e;
  }
}

/* =====================================================================
 * 7. 初期設定（スプレッドシート・フォルダ・ヘッダー・初期データ）
 * ===================================================================== */

function props_() {
  if (!STATE_.props) STATE_.props = PropertiesService.getScriptProperties();
  return STATE_.props;
}

function scriptCache_() {
  try { return CacheService.getScriptCache(); } catch (e) { return null; }
}

/**
 * 初回利用時に自動でデータ保存先を用意する。2回目以降は ID を返すだけ。
 * @return {{dbId, rootId, attachId, uploadId, exportId}}
 */
function ensureSetup_() {
  if (STATE_.ids) return STATE_.ids;
  var all = props_().getProperties() || {};
  STATE_.allProps = all;
  var ids = idsFromProps_(all);
  // 保存先がそろい、いまのスキーマで初期設定済みなら何もしない（足りない列・シートは headerOf_ / sheet_ が都度補う）
  if (ids && all[PROP.SETUP_VERSION] === SETUP_VERSION) {
    STATE_.ids = ids;
    return ids;
  }
  return withLock_(function () {
    // 待っている間に他の実行が初期設定を済ませていれば、やり直さない（朝の同時アクセスで何度も走らせない）
    var again = props_().getProperties() || {};
    var ids1 = idsFromProps_(again);
    if (ids1 && again[PROP.SETUP_VERSION] === SETUP_VERSION) {
      STATE_.ids = ids1;
      return ids1;
    }
    var ids2 = runSetup_();
    STATE_.ids = ids2;
    return ids2;
  });
}

function idsFromProps_(all) {
  var ids = {
    dbId: all[PROP.DB_ID] || '',
    rootId: all[PROP.ROOT_FOLDER_ID] || '',
    attachId: all[PROP.ATTACH_FOLDER_ID] || '',
    uploadId: all[PROP.UPLOAD_FOLDER_ID] || '',
    exportId: all[PROP.EXPORT_FOLDER_ID] || ''
  };
  return ids.dbId && ids.rootId && ids.attachId && ids.uploadId && ids.exportId ? ids : null;
}

/** 実際の初期設定処理（ロック内で呼ぶ） */
function runSetup_() {
  var props = props_();
  var all = props.getProperties() || {};

  // --- フォルダ ---
  var root = folderByIdOrNull_(all[PROP.ROOT_FOLDER_ID]);
  var rootCreated = false;
  if (!root) { root = DriveApp.createFolder(NAMES.ROOT); rootCreated = true; }
  var attach = folderByIdOrNull_(all[PROP.ATTACH_FOLDER_ID]) || childFolder_(root, NAMES.ATTACH);
  var upload = folderByIdOrNull_(all[PROP.UPLOAD_FOLDER_ID]) || childFolder_(root, NAMES.UPLOAD);
  var exp = folderByIdOrNull_(all[PROP.EXPORT_FOLDER_ID]) || childFolder_(root, NAMES.EXPORT);

  // --- スプレッドシート ---
  var ss = null;
  var created = false;
  if (all[PROP.DB_ID]) {
    try {
      ss = SpreadsheetApp.openById(all[PROP.DB_ID]);
    } catch (e) {
      throw userError_('データのスプレッドシートを開けません（スクリプトプロパティ DB_ID を確認してください）。');
    }
  } else {
    ss = SpreadsheetApp.create(NAMES.DB);
    created = true;
    try { DriveApp.getFileById(ss.getId()).moveTo(root); } catch (e) {
      try { root.addFile(DriveApp.getFileById(ss.getId())); } catch (e2) { /* 移動できなくても動作に支障なし */ }
    }
  }
  STATE_.ss = ss;

  // --- シート・ヘッダー ---
  Object.keys(SCHEMA).forEach(function (name) { ensureSheet_(ss, name); });

  // 新規作成時の既定シート（「シート1」など）を削除
  if (created) {
    ss.getSheets().forEach(function (sh) {
      if (!SCHEMA[sh.getName()] && ss.getSheets().length > 1) {
        try { if (sh.getLastRow() === 0) ss.deleteSheet(sh); } catch (e) { /* 無視 */ }
      }
    });
  }

  // --- 初期データ ---
  seedNurseries_(ss);
  seedSettings_(ss);

  var values = {};
  values[PROP.DB_ID] = ss.getId();
  values[PROP.ROOT_FOLDER_ID] = root.getId();
  values[PROP.ATTACH_FOLDER_ID] = attach.getId();
  values[PROP.UPLOAD_FOLDER_ID] = upload.getId();
  values[PROP.EXPORT_FOLDER_ID] = exp.getId();
  values[PROP.SETUP_VERSION] = SETUP_VERSION;
  props.setProperties(values);

  // 初めて作ったときは、コードで固定の管理者（法人内のアドレスだけ）と共有しておく
  // （setup() を実行し忘れても、本部が書き出し・データのスプレッドシートを開けるように）
  if (rootCreated) {
    shareWithAdmins_(root, ss, BOOTSTRAP_ADMINS.map(normEmail_));
  }
  return {
    dbId: values[PROP.DB_ID], rootId: values[PROP.ROOT_FOLDER_ID], attachId: values[PROP.ATTACH_FOLDER_ID],
    uploadId: values[PROP.UPLOAD_FOLDER_ID], exportId: values[PROP.EXPORT_FOLDER_ID]
  };
}

/**
 * ルートフォルダ（中の DB・提出ファイル・書き出しも引き継ぐ）とスプレッドシートを管理者と共有（編集者）する。
 * 法人外のアドレスとデプロイした本人には共有しない。1件ずつ try/catch。
 * @return {{shared: string[], failed: string[], external: string[]}}
 */
function shareWithAdmins_(root, ss, emails) {
  var owner = effectiveEmail_();
  var out = { shared: [], failed: [], external: [] };
  (emails || []).forEach(function (a) {
    a = normEmail_(a);
    if (!a || a === owner) return;
    if (!isOrgEmail_(a)) { out.external.push(a); return; }
    var ok = true;
    try { if (root) root.addEditor(a); } catch (e) { ok = false; }
    try { if (ss) ss.addEditor(a); } catch (e) { ok = false; }
    (ok ? out.shared : out.failed).push(a);
  });
  return out;
}

/**
 * 管理者から外した人の Drive・スプレッドシートの編集権を外す（デプロイした本人・コードで固定の管理者は外さない）。
 * @return {{removed: string[], failed: string[]}}
 */
function unshareWithAdmins_(root, ss, emails) {
  var owner = effectiveEmail_();
  var boot = BOOTSTRAP_ADMINS.map(normEmail_);
  var out = { removed: [], failed: [] };
  (emails || []).forEach(function (a) {
    a = normEmail_(a);
    if (!a || a === owner || boot.indexOf(a) >= 0) return;
    var ok = true;
    try { if (root) root.removeEditor(a); } catch (e) { ok = false; }
    try { if (ss) ss.removeEditor(a); } catch (e) { ok = false; }
    (ok ? out.removed : out.failed).push(a);
  });
  return out;
}

function folderByIdOrNull_(id) {
  if (!id) return null;
  try {
    var f = DriveApp.getFolderById(id);
    try { if (f.isTrashed && f.isTrashed()) return null; } catch (e) { /* 無視 */ }
    return f;
  } catch (e) {
    return null;
  }
}

/** 親フォルダ内の同名フォルダを取得、なければ作成 */
function childFolder_(parent, name) {
  var it = parent.getFoldersByName(name);
  if (it.hasNext()) return it.next();
  return parent.createFolder(name);
}

/** シートを用意し、足りないヘッダーを右端に追加。書式（固定・太字・文字列書式・列幅）も設定 */
function ensureSheet_(ss, name) {
  var schema = SCHEMA[name];
  var sh = ss.getSheetByName(name);
  var isNew = false;
  if (!sh) {
    sh = ss.insertSheet(name);
    isNew = true;
  }
  var lastCol = sh.getLastColumn();
  var header = lastCol > 0 ? sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return cellToString_(h).trim(); }) : [];
  // 末尾の空ヘッダーを詰める
  while (header.length && header[header.length - 1] === '') header.pop();
  var missing = schema.filter(function (c) { return header.indexOf(c.name) < 0; });
  if (missing.length) {
    var start = header.length + 1;
    ensureSheetSize_(sh, 1, start + missing.length - 1);
    sh.getRange(1, start, 1, missing.length).setValues([missing.map(function (c) { return c.name; })]);
    header = header.concat(missing.map(function (c) { return c.name; }));
  }
  var maxRows = Math.max(sh.getMaxRows(), 2);
  try {
    sh.getRange(1, 1, 1, header.length).setFontWeight('bold');
    if (sh.getFrozenRows() !== 1) sh.setFrozenRows(1);
  } catch (e) { /* 無視 */ }
  // 新規シート、または追加した列にだけ書式を設定（既存列は管理者の設定を尊重）
  var targets = isNew ? schema : missing;
  targets.forEach(function (c) {
    var idx = header.indexOf(c.name) + 1;
    if (idx < 1) return;
    try {
      if (c.type !== 'bool') sh.getRange(1, idx, maxRows, 1).setNumberFormat('@');
      if (c.width) sh.setColumnWidth(idx, c.width);
    } catch (e) { /* 無視 */ }
  });
  return sh;
}

function seedNurseries_(ss) {
  var sh = ss.getSheetByName(SHEET.NURSERIES);
  if (sh.getLastRow() > 1) return;
  var rows = DEFAULT_NURSERIES.map(function (n) {
    return { id: n.id, order: n.order, name: n.name, short: n.short, mark: n.mark, color: n.color, emails: '', active: true };
  });
  appendObjects_(sh, SHEET.NURSERIES, rows);
}

function seedSettings_(ss) {
  var sh = ss.getSheetByName(SHEET.SETTINGS);
  var table = readTableRaw_(sh, SHEET.SETTINGS);
  var have = {};
  table.rows.forEach(function (r) { have[r.obj.key] = true; });
  var rows = DEFAULT_SETTINGS.filter(function (d) { return !have[d.key]; }).map(function (d) {
    return { key: d.key, value: d.value, '説明': d.note };
  });
  if (rows.length) appendObjects_(sh, SHEET.SETTINGS, rows);
}

/* =====================================================================
 * 8. シート入出力（ヘッダー名で列を特定）
 * ===================================================================== */

function spreadsheet_() {
  if (STATE_.ss) return STATE_.ss;
  var ids = ensureSetup_();
  if (!STATE_.ss) STATE_.ss = SpreadsheetApp.openById(ids.dbId);
  return STATE_.ss;
}

function sheet_(name) {
  var ss = spreadsheet_();
  var sh = ss.getSheetByName(name);
  if (!sh) sh = withLock_(function () { return ensureSheet_(ss, name); });
  return sh;
}

function schemaMap_(name) {
  var map = {};
  SCHEMA[name].forEach(function (c) { map[c.name] = c; });
  return map;
}

/** ヘッダー行を読む。必要な列が欠けていれば（ロック内で）追加してから返す */
function headerOf_(sh, name, ensure) {
  var lastCol = sh.getLastColumn();
  var header = lastCol > 0 ? sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return cellToString_(h).trim(); }) : [];
  while (header.length && header[header.length - 1] === '') header.pop();
  if (ensure) {
    var missing = SCHEMA[name].some(function (c) { return header.indexOf(c.name) < 0; });
    if (missing) {
      withLock_(function () { ensureSheet_(spreadsheet_(), name); });
      return headerOf_(sh, name, false);
    }
  }
  return header;
}

/**
 * シート全体を読み、行ごとに列定義で正規化したオブジェクトを返す。
 * @return {{header: string[], rows: {rowNum:number, obj:Object, raw:Array}[]}}
 */
function readTableRaw_(sh, name) {
  var schema = SCHEMA[name];
  var lastRow = sh.getLastRow();
  var lastCol = sh.getLastColumn();
  if (lastRow < 1 || lastCol < 1) return { header: [], rows: [] };
  var values = sh.getRange(1, 1, lastRow, lastCol).getValues();
  var header = values[0].map(function (h) { return cellToString_(h).trim(); });
  var idx = {};
  header.forEach(function (h, i) { if (h && !has_(idx, h)) idx[h] = i; });
  var rows = [];
  for (var r = 1; r < values.length; r++) {
    var raw = values[r];
    var empty = true;
    for (var k = 0; k < raw.length; k++) {
      if (raw[k] !== '' && raw[k] !== null && raw[k] !== undefined) { empty = false; break; }
    }
    if (empty) continue;
    var obj = {};
    schema.forEach(function (c) {
      obj[c.name] = normCell_(c, has_(idx, c.name) ? raw[idx[c.name]] : '');
    });
    rows.push({ rowNum: r + 1, obj: obj, raw: raw });
  }
  return { header: header, rows: rows };
}

/** オブジェクト → 行配列（既存行の未知の列はそのまま残す） */
function rowFromObj_(header, name, obj, rawRow) {
  var map = schemaMap_(name);
  var arr = [];
  for (var i = 0; i < header.length; i++) {
    arr.push(rawRow && i < rawRow.length ? rawRow[i] : '');
  }
  header.forEach(function (h, i) {
    var col = map[h];
    if (col && has_(obj, col.name)) arr[i] = toCell_(col, obj[col.name]);
  });
  return arr;
}

/** 文字列列（真偽値以外の既知列）に書式 '@' を設定してから書き込む */
function applyTextFormat_(sh, header, name, startRow, numRows) {
  var map = schemaMap_(name);
  var runStart = -1;
  for (var i = 0; i <= header.length; i++) {
    var col = i < header.length ? map[header[i]] : null;
    var isText = !!(col && col.type !== 'bool');
    if (isText && runStart < 0) runStart = i;
    if (!isText && runStart >= 0) {
      try { sh.getRange(startRow, runStart + 1, numRows, i - runStart).setNumberFormat('@'); } catch (e) { /* 無視 */ }
      runStart = -1;
    }
  }
}

function appendObjects_(sh, name, objs) {
  if (!objs.length) return;
  var header = headerOf_(sh, name, true);
  var rows = objs.map(function (o) { return rowFromObj_(header, name, o, null); });
  var start = Math.max(sh.getLastRow(), 1) + 1;
  // getRange はシートの行数（既定 1000 行）を超えると例外になるため、足りない行を先に追加する
  ensureSheetSize_(sh, start + rows.length - 1, header.length);
  applyTextFormat_(sh, header, name, start, rows.length);
  sh.getRange(start, 1, rows.length, header.length).setValues(rows);
}

/** シートの最大行数・最大列数が足りなければ末尾に追加する（getRange の範囲外エラー防止） */
function ensureSheetSize_(sh, needRows, needCols) {
  var maxRows = sh.getMaxRows();
  if (needRows > maxRows) {
    // 余裕をもって追加（追加した行は直前の行の書式 '@' を引き継ぐ）
    sh.insertRowsAfter(maxRows, Math.max(needRows - maxRows, 100));
  }
  if (needCols) {
    var maxCols = sh.getMaxColumns();
    if (needCols > maxCols) sh.insertColumnsAfter(maxCols, needCols - maxCols);
  }
}

/** 既存行を更新（obj に含まれる列だけ書き換える） */
function updateRow_(sh, name, rowNum, obj, rawRow) {
  var header = headerOf_(sh, name, true);
  var row = rowFromObj_(header, name, obj, rawRow);
  applyTextFormat_(sh, header, name, rowNum, 1);
  sh.getRange(rowNum, 1, 1, header.length).setValues([row]);
}

/** 行番号の配列を下から削除（連続する行はまとめて削除） */
function deleteRowNums_(sh, rowNums) {
  if (!rowNums.length) return;
  var nums = rowNums.slice().sort(function (a, b) { return b - a; });
  // 「固定されていない行をすべて削除」はできないため、必要なら空行を1行足しておく
  var maxRows = sh.getMaxRows();
  if (maxRows - nums.length < 2) {
    try { sh.insertRowsAfter(maxRows, 1); } catch (e) { /* 無視 */ }
  }
  var i = 0;
  while (i < nums.length) {
    var end = nums[i];
    var start = end;
    var j = i + 1;
    while (j < nums.length && nums[j] === start - 1) { start = nums[j]; j++; }
    if (end === start) sh.deleteRow(start); else sh.deleteRows(start, end - start + 1);
    i = j;
  }
}

/* =====================================================================
 * 9. データの読み込み（キャッシュ付き）と整形
 * ===================================================================== */

/**
 * データベース全体を読み込む。
 * opts.fresh=true でキャッシュを使わずシートから読む（読んだ結果はキャッシュに入れる）。
 * キャッシュは書き込みごとに更新される世代トークン（DB_GEN）で整合をとる。
 */
function loadDb_(opts) {
  opts = opts || {};
  if (!opts.fresh && STATE_.db) return STATE_.db;
  ensureSetup_();
  var gen = props_().getProperty(PROP.DB_GEN) || '0';
  var data = opts.fresh ? null : readDbCache_(gen);
  if (!data) {
    data = readDbFromSheets_();
    writeDbCache_(gen, data);
  }
  data.settings = parseSettings_(data.settingsRaw);
  STATE_.db = data;
  return data;
}

function readDbFromSheets_() {
  var notices = [], responses = [], nurseries = [], settingsRaw = {};
  // ロック内で読んだときだけ、行番号と元の行を覚えておく（書き込み時にシートを読み直さないため）。
  // ロックを離すと他の実行が行を動かすかもしれないので、withLock_ が捨てる。キャッシュには入れない。
  var index = STATE_.lockDepth > 0 ? { notices: {}, responses: {} } : null;
  var seen = {};
  readTableRaw_(sheet_(SHEET.NOTICES), SHEET.NOTICES).rows.forEach(function (r) {
    var n = cleanNotice_(r.obj);
    if (n && !seen[n.id]) {
      seen[n.id] = true;
      notices.push(n);
      if (index) index.notices[n.id] = { rowNum: r.rowNum, raw: r.raw };
    }
  });
  var seenR = {};
  readTableRaw_(sheet_(SHEET.RESPONSES), SHEET.RESPONSES).rows.forEach(function (r) {
    var x = cleanResponse_(r.obj);
    if (!x) return;
    var k = x.noticeId + '|' + x.nurseryId;
    if (seenR[k]) return;
    seenR[k] = true;
    responses.push(x);
    if (index) index.responses[k] = { rowNum: r.rowNum, raw: r.raw };
  });
  STATE_.rows = index;
  var seenN = {};
  readTableRaw_(sheet_(SHEET.NURSERIES), SHEET.NURSERIES).rows.forEach(function (r) {
    var x = cleanNursery_(r.obj);
    if (x && !seenN[x.id]) { seenN[x.id] = true; nurseries.push(x); }
  });
  nurseries.sort(function (a, b) { return a.order - b.order || (a.id < b.id ? -1 : 1); });
  readTableRaw_(sheet_(SHEET.SETTINGS), SHEET.SETTINGS).rows.forEach(function (r) {
    var key = String(r.obj.key || '').trim();
    if (key && !has_(settingsRaw, key)) settingsRaw[key] = String(r.obj.value || '');
  });
  return {
    notices: notices,
    responses: responses,
    nurseries: nurseries,
    settingsRaw: settingsRaw,
    logs: readRecentLogs_(LIMIT.logsInSnapshot)
  };
}

/** 履歴シートの末尾から最大 n 件（新しい順） */
function readRecentLogs_(n) {
  var sh = sheet_(SHEET.LOGS);
  var lastRow = sh.getLastRow();
  var lastCol = sh.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return [];
  var header = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return cellToString_(h).trim(); });
  var count = Math.min(n, lastRow - 1);
  var values = sh.getRange(lastRow - count + 1, 1, count, lastCol).getValues();
  var idx = {};
  header.forEach(function (h, i) { if (h && !has_(idx, h)) idx[h] = i; });
  var logs = [];
  values.forEach(function (raw) {
    var o = {};
    SCHEMA[SHEET.LOGS].forEach(function (c) { o[c.name] = normCell_(c, has_(idx, c.name) ? raw[idx[c.name]] : ''); });
    if (!o.at && !o.action) return;
    logs.push({
      at: o.at, actor: o.actor, role: o.role, action: o.action,
      noticeId: o.noticeId, nurseryId: o.nurseryId, detail: truncate_(o.detail, LIMIT.logDetail)
    });
  });
  logs.sort(function (a, b) { return a.at < b.at ? 1 : a.at > b.at ? -1 : 0; });
  return logs;
}

/* ---------- キャッシュ（分割保存） ---------- */

function readDbCache_(gen) {
  var cache = scriptCache_();
  if (!cache) return null;
  try {
    var metaRaw = cache.get('dbc_meta');
    if (!metaRaw) return null;
    var meta = JSON.parse(metaRaw);
    if (!meta || meta.gen !== gen || !(meta.n > 0) || !meta.key) return null;
    var keys = [];
    for (var i = 0; i < meta.n; i++) keys.push('dbc_' + meta.key + '_' + i);
    var got = cache.getAll(keys) || {};
    var parts = [];
    for (var j = 0; j < keys.length; j++) {
      if (typeof got[keys[j]] !== 'string') return null;   // 欠けていればシートから読む
      parts.push(got[keys[j]]);
    }
    var data = JSON.parse(parts.join(''));
    if (!data || !Array.isArray(data.notices) || !Array.isArray(data.responses) || !Array.isArray(data.nurseries)) return null;
    return data;
  } catch (e) {
    return null;
  }
}

function writeDbCache_(gen, data) {
  var cache = scriptCache_();
  if (!cache) return;
  try {
    // 古いアーカイブ（ARCHIVE_DAYS より前から動きのない連絡）はキャッシュに入れない。
    // 画面のスナップショットにも出さないため、年数がたってもキャッシュの大きさが増え続けない（getArchive は常にシートから読む）
    var cold = coldNoticeIds_(data);
    var coldN = Object.keys(cold).length;
    var json = JSON.stringify({
      notices: coldN ? data.notices.filter(function (x) { return !cold[x.id]; }) : data.notices,
      responses: coldN ? data.responses.filter(function (x) { return !cold[x.noticeId]; }) : data.responses,
      nurseries: data.nurseries,
      settingsRaw: data.settingsRaw, logs: data.logs,
      coldCount: (data.coldCount || 0) + coldN,
      pruned: true
    });
    if (json.length > CACHE_MAX_CHARS) return;
    var key = Utilities.getUuid().replace(/-/g, '').slice(0, 10);
    var chunks = {};
    var n = 0;
    var i = 0;
    while (i < json.length) {
      // サロゲートペア（絵文字・𠮷 など）の途中で分けない（分けると文字化けする）
      var end = Math.min(i + CACHE_CHUNK_CHARS, json.length);
      if (end < json.length) {
        var c = json.charCodeAt(end - 1);
        if (c >= 0xD800 && c <= 0xDBFF) end--;
      }
      chunks['dbc_' + key + '_' + n] = json.slice(i, end);
      n++;
      i = end;
    }
    var prevRaw = cache.get('dbc_meta');
    cache.putAll(chunks, CACHE_TTL);
    cache.put('dbc_meta', JSON.stringify({ gen: gen, n: n, key: key }), CACHE_TTL);
    // 以前のチャンクを片付ける（残っても TTL で消える）
    var prev = prevRaw ? JSON.parse(prevRaw) : null;
    if (prev && prev.key && prev.key !== key && prev.n > 0) {
      var old = [];
      for (var j = 0; j < prev.n; j++) old.push('dbc_' + prev.key + '_' + j);
      cache.removeAll(old);
    }
  } catch (e) {
    // キャッシュに入らなくても動作には影響しない
  }
}

/** 書き込みのたびに呼ぶ：キャッシュ無効化＋世代トークン更新 */
function invalidate_() {
  STATE_.db = null;
  STATE_.rows = null;
  try { props_().setProperty(PROP.DB_GEN, Utilities.getUuid()); } catch (e) { /* 無視 */ }
  var cache = scriptCache_();
  if (cache) {
    try {
      var metaRaw = cache.get('dbc_meta');
      cache.remove('dbc_meta');
      var meta = metaRaw ? JSON.parse(metaRaw) : null;
      if (meta && meta.key && meta.n > 0) {
        var keys = [];
        for (var i = 0; i < meta.n; i++) keys.push('dbc_' + meta.key + '_' + i);
        cache.removeAll(keys);
      }
    } catch (e) { /* 無視（TTL で消える） */ }
  }
}

/* ---------- アーカイブ（古い連絡はスナップショットに含めない） ---------- */

function maxIso_(a, b) {
  a = a || ''; b = b || '';
  return b > a ? b : a;
}

/** 古いアーカイブの境目（この日時より前から動きのないアーカイブは「古い」） */
function archiveCutoffIso_() {
  return new Date(new Date().getTime() - ARCHIVE_DAYS * 86400000).toISOString();
}

/** 連絡ごとの最後の動き（連絡の作成・更新・公開・リマインド、報告の更新・本部確認）の ISO 日時 */
function noticeActivity_(db) {
  var act = {};
  db.notices.forEach(function (n) {
    act[n.id] = maxIso_(maxIso_(maxIso_(n.updatedAt, n.publishedAt), n.createdAt), n.lastRemindedAt);
  });
  db.responses.forEach(function (r) {
    if (has_(act, r.noticeId)) act[r.noticeId] = maxIso_(maxIso_(act[r.noticeId], r.updatedAt), r.reviewedAt);
  });
  return act;
}

/** 古いアーカイブの連絡 ID の集合（{id: true}） */
function coldNoticeIds_(db) {
  var out = {};
  if (!db || !db.notices || !db.notices.some(function (n) { return n.status === 'archived'; })) return out;
  var act = noticeActivity_(db);
  var cutoff = archiveCutoffIso_();
  db.notices.forEach(function (n) {
    if (n.status === 'archived' && act[n.id] < cutoff) out[n.id] = true;
  });
  return out;
}

/* ---------- 行 → ドメインオブジェクト（すべて明示的に組み立てる） ---------- */

function cleanField_(f) {
  if (!isPlainObject_(f)) return null;
  var id = String(f.id || '');
  var type = String(f.type || '');
  if (!RE.fieldId.test(id) || ENUM.fieldType.indexOf(type) < 0) return null;
  var needsOptions = type === 'select' || type === 'radio' || type === 'checkbox';
  var options = [];
  if (needsOptions && Array.isArray(f.options)) {
    f.options.forEach(function (o) {
      if (typeof o === 'number') o = String(o);
      if (typeof o === 'string' && o.trim() && options.indexOf(o.trim()) < 0 && options.length < LIMIT.fieldOptions) options.push(truncate_(o.trim(), LIMIT.fieldOption));
    });
  }
  return {
    id: id,
    type: type,
    label: truncate_(String(f.label || ''), LIMIT.fieldLabel),
    required: f.required === true || f.required === 'true' || f.required === 'TRUE',
    options: options,
    help: truncate_(String(f.help || ''), LIMIT.fieldHelp)
  };
}

function cleanFields_(arr) {
  var out = [], ids = {};
  (Array.isArray(arr) ? arr : []).forEach(function (f) {
    var c = cleanField_(f);
    if (c && !ids[c.id] && out.length < LIMIT.fields) { ids[c.id] = true; out.push(c); }
  });
  return out;
}

function cleanAttachment_(a) {
  if (!isPlainObject_(a)) return null;
  var kind = ENUM.attachmentKind.indexOf(a.kind) >= 0 ? a.kind : 'link';
  var url = String(a.url || '');
  if (!/^https:\/\//i.test(url)) return null;
  var o = { kind: kind, name: truncate_(String(a.name || url), LIMIT.attachmentName), url: url };
  if (typeof a.mime === 'string' && a.mime) o.mime = a.mime.slice(0, 100);
  if (typeof a.fileId === 'string' && RE.fileId.test(a.fileId)) o.fileId = a.fileId;
  if (typeof a.size === 'number' && isFinite(a.size) && a.size >= 0) o.size = Math.floor(a.size);
  return o;
}

function cleanFile_(f, fieldId) {
  if (!isPlainObject_(f)) return null;
  var fileId = String(f.fileId || '');
  if (!RE.fileId.test(fileId)) return null;
  var url = String(f.url || '');
  var o = {
    fileId: fileId,
    name: truncate_(String(f.name || 'ファイル'), 200),
    url: /^https?:\/\//i.test(url) ? url : '',
    mime: typeof f.mime === 'string' ? f.mime.slice(0, 100) : '',
    size: typeof f.size === 'number' && isFinite(f.size) && f.size >= 0 ? Math.floor(f.size) : 0
  };
  var fid = fieldId || f.fieldId;
  if (typeof fid === 'string' && RE.fieldId.test(fid)) o.fieldId = fid;
  return o;
}

function cleanFiles_(arr) {
  var out = [];
  (Array.isArray(arr) ? arr : []).forEach(function (f) {
    var c = cleanFile_(f);
    if (c) out.push(c);
  });
  return out;
}

function cleanAnswers_(ans) {
  var out = {};
  if (!isPlainObject_(ans)) return out;
  Object.keys(ans).forEach(function (k) {
    if (!RE.fieldId.test(k)) return;
    var v = ans[k];
    if (typeof v === 'string') out[k] = v;
    else if (typeof v === 'number' && isFinite(v)) out[k] = String(v);
    else if (Array.isArray(v)) {
      var arr = [];
      v.forEach(function (x) {
        if (typeof x === 'string') arr.push(x);
        else if (isPlainObject_(x)) { var f = cleanFile_(x, k); if (f) arr.push(f); }
      });
      out[k] = arr;
    }
  });
  return out;
}

function cleanNotice_(o) {
  var id = String(o.id || '').trim();
  if (!RE.noticeId.test(id)) return null;
  var targets = [];
  (Array.isArray(o.targets) ? o.targets : []).forEach(function (t) {
    t = String(t);
    if (RE.nurseryId.test(t) && targets.indexOf(t) < 0) targets.push(t);
  });
  var attachments = [];
  (Array.isArray(o.attachments) ? o.attachments : []).forEach(function (a) {
    var c = cleanAttachment_(a);
    if (c && attachments.length < LIMIT.attachments) attachments.push(c);
  });
  var responseType = ENUM.responseType.indexOf(o.responseType) >= 0 ? o.responseType : 'none';
  return {
    id: id,
    status: ENUM.status.indexOf(o.status) >= 0 ? o.status : 'draft',
    title: String(o.title || ''),
    body: String(o.body || ''),
    category: String(o.category || ''),
    importance: ENUM.importance.indexOf(o.importance) >= 0 ? o.importance : 'normal',
    responseType: responseType,
    fields: responseType === 'submit' ? cleanFields_(o.fields) : [],
    targets: targets,
    deadline: o.deadline || '',
    deadlineTime: o.deadline ? (o.deadlineTime || '') : '',
    attachments: attachments,
    pinned: o.pinned === true,
    shareResponses: o.shareResponses === true,
    memo: String(o.memo || ''),
    createdAt: o.createdAt || '',
    createdBy: String(o.createdBy || ''),
    updatedAt: o.updatedAt || '',
    updatedBy: String(o.updatedBy || ''),
    publishedAt: o.publishedAt || '',
    version: Math.max(1, o.version || 1),
    lastRemindedAt: o.lastRemindedAt || '',
    sample: o.sample === true
  };
}

function cleanResponse_(o) {
  var noticeId = String(o.noticeId || '').trim();
  var nurseryId = String(o.nurseryId || '').trim();
  if (!RE.noticeId.test(noticeId) || !RE.nurseryId.test(nurseryId)) return null;
  return {
    noticeId: noticeId,
    nurseryId: nurseryId,
    state: ENUM.state.indexOf(o.state) >= 0 ? o.state : 'pending',
    comment: String(o.comment || ''),
    answers: cleanAnswers_(o.answers),
    files: cleanFiles_(o.files),
    late: o.late === true,
    reviewed: o.reviewed === true,
    reviewedAt: o.reviewedAt || '',
    reviewedBy: String(o.reviewedBy || ''),
    returnReason: String(o.returnReason || ''),
    doneAt: o.doneAt || '',
    updatedAt: o.updatedAt || '',
    updatedBy: String(o.updatedBy || ''),
    proxy: o.proxy === true,
    version: Math.max(1, o.version || 1),
    lastRequestId: String(o.lastRequestId || ''),
    submittedAt: o.submittedAt || ''
  };
}

function cleanNursery_(o) {
  var id = String(o.id || '').trim();
  if (!RE.nurseryId.test(id)) return null;
  var name = String(o.name || '').trim() || id;
  return {
    id: id,
    order: typeof o.order === 'number' && isFinite(o.order) ? o.order : 0,
    name: name,
    short: String(o.short || '').trim() || truncate_(name, LIMIT.nurseryShort),
    mark: String(o.mark || '').trim() || Array.from(name).slice(0, 2).join(''),
    color: PALETTE.indexOf(String(o.color || '').trim()) >= 0 ? String(o.color).trim() : 'slate',
    emails: emailList_(o.emails),
    active: o.active !== false,
    addedAt: o.addedAt || ''
  };
}

/** 設定シートの生の値 → 型付きの設定 */
function parseSettings_(raw) {
  raw = raw || {};
  var def = {};
  DEFAULT_SETTINGS.forEach(function (d) { def[d.key] = d.value; });
  function get(k) { return has_(raw, k) ? String(raw[k]).trim() : def[k]; }
  var categories = splitList_(get('categories'));
  if (!categories.length) categories = splitList_(def.categories);
  var hour = cellToInt_(get('remindHour'), 8);
  var mb = parseFloat(get('maxFileMb'));
  return {
    admins: emailList_(get('admins')),
    boardTitle: get('boardTitle') || def.boardTitle,
    orgName: get('orgName'),
    portalUrl: /^https:\/\//i.test(get('portalUrl')) ? get('portalUrl') : '',
    webAppUrl: RE.webAppUrl.test(get('webAppUrl') || '') ? get('webAppUrl') : '',
    allowNurserySelect: cellToBool_(get('allowNurserySelect'), false),
    categories: categories,
    notifyDefault: cellToBool_(get('notifyDefault'), true),
    autoRemind: cellToBool_(get('autoRemind'), false),
    remindHour: hour >= 0 && hour <= 23 ? hour : 8,
    maxFileMb: isFinite(mb) && mb > 0 ? Math.min(MAX_FILE_MB, mb) : 10
  };
}

/* =====================================================================
 * 10. 認証・権限（§2）
 * ===================================================================== */

function activeEmail_() {
  try { return normEmail_(Session.getActiveUser().getEmail()); } catch (e) { return ''; }
}

function effectiveEmail_() {
  try { return normEmail_(Session.getEffectiveUser().getEmail()); } catch (e) { return ''; }
}

function allAdminEmails_(settings) {
  var out = BOOTSTRAP_ADMINS.map(normEmail_);
  (settings.admins || []).forEach(function (e) { if (out.indexOf(e) < 0) out.push(e); });
  return out;
}

/**
 * 呼び出したユーザーの役割を判定。
 * @return {{email, role, nurseryId, canSelectNursery, displayName}}
 */
function resolveUser_(db) {
  var email = activeEmail_();
  var isAdmin = !!email && allAdminEmails_(db.settings).indexOf(email) >= 0;
  var nursery = null;
  if (email) {
    for (var i = 0; i < db.nurseries.length; i++) {
      var n = db.nurseries[i];
      if (n.active && n.emails.indexOf(email) >= 0) { nursery = n; break; }
    }
  }
  var role = isAdmin ? 'admin' : nursery ? 'director' : 'viewer';
  var displayName;
  if (role === 'admin') displayName = '本部（' + email.split('@')[0] + '）';
  else if (role === 'director') displayName = nursery.name;
  else displayName = 'ゲスト';
  return {
    email: email,
    role: role,
    nurseryId: nursery ? nursery.id : null,
    canSelectNursery: role === 'viewer' && db.settings.allowNurserySelect === true,
    displayName: displayName
  };
}

function currentUser_(db) {
  return resolveUser_(db || loadDb_());
}

function requireAdmin_(db) {
  var user = currentUser_(db);
  if (user.role !== 'admin') throw userError_(MSG.adminOnly);
  return user;
}

/** エディタ・トリガー用関数の権限確認（管理者のみ。トリガー実行時はインストールした管理者として動く） */
function requireAdminForEditorFn_() {
  var db = loadDb_();
  return requireAdmin_(db).email;
}

/**
 * 園に対して報告できるか（§5.3）。できなければ例外。
 * @param {Object} user resolveUser_ の結果
 * @param {Object} nursery 園（findNursery_ の結果。emails を含む）
 * @return {boolean} proxy（管理者が他園の代理で操作する場合 true）
 */
function authorizeForNursery_(user, nursery) {
  var nurseryId = nursery.id;
  if (user.role === 'admin') return user.nurseryId !== nurseryId;
  if (user.role === 'director') {
    if (user.nurseryId !== nurseryId) throw userError_('自園以外の報告はできません。');
    return false;
  }
  if (!user.canSelectNursery) {
    throw userError_('このアカウントは園長として登録されていないため、報告できません。本部に園長のメールアドレスの登録を依頼してください。');
  }
  // 「園を選んで報告」は園長のアドレスが未登録の園のための一時的な運用。登録済みの園の報告を他人が上書きできないようにする
  if (nursery.emails && nursery.emails.length) {
    throw userError_('この園は園長のアカウントが登録されています。園長のアカウントから報告してください。');
  }
  return false;
}

/** 未登録アカウントが「園を選んで報告」できる園か（園長のアドレスが未登録の有効な園） */
function isSelectableNursery_(nursery) {
  return !!nursery && nursery.active && !(nursery.emails && nursery.emails.length);
}

/**
 * メールや「大きな画面で開く」に使う Web アプリの URL。
 * 1) 設定 webAppUrl（…/exec） 2) ScriptApp の URL が本番（/exec）のとき 3) それ以外は ''。
 * ScriptApp.getService().getUrl() は開発版（/dev）の URL を返すことがあり、/dev は編集者しか開けないため使わない。
 * （script.google.com 以外の URL はローカル検証環境のもの）
 */
function appUrl_(settings) {
  if (settings && settings.webAppUrl && RE.webAppUrl.test(settings.webAppUrl)) return settings.webAppUrl;
  var u = '';
  try { u = String(ScriptApp.getService().getUrl() || ''); } catch (e) { u = ''; }
  u = u.replace(/[?#].*$/, '');
  if (/^https:\/\/script\.google\.com\//i.test(u)) return RE.webAppUrl.test(u) ? u : '';
  return /^https?:\/\/[^\s<>"']+$/i.test(u) ? u : '';
}

/* =====================================================================
 * 11. 参照ヘルパー
 * ===================================================================== */

function findNotice_(db, id) {
  for (var i = 0; i < db.notices.length; i++) if (db.notices[i].id === id) return db.notices[i];
  return null;
}

function findNursery_(db, id) {
  for (var i = 0; i < db.nurseries.length; i++) if (db.nurseries[i].id === id) return db.nurseries[i];
  return null;
}

function findResponse_(db, noticeId, nurseryId) {
  for (var i = 0; i < db.responses.length; i++) {
    var r = db.responses[i];
    if (r.noticeId === noticeId && r.nurseryId === nurseryId) return r;
  }
  return null;
}

function activeNurseries_(db) {
  return db.nurseries.filter(function (n) { return n.active; });
}

/**
 * 実際の対象園（[] は有効な全園。無効な園は除く）。園の並び順で返す。
 * 「全園」の連絡には、その連絡の公開（未公開なら作成）より後に追加した園は含めない
 * （新しい園に過去の連絡が「未対応」「期限切れ」として並ばないように）。園を明示して選んだ場合は含める。
 */
function effectiveTargetIds_(db, notice) {
  var active = activeNurseries_(db);
  if (!notice.targets || !notice.targets.length) {
    var since = notice.publishedAt || notice.createdAt || '';
    return active.filter(function (n) { return !(since && n.addedAt && n.addedAt > since); }).map(function (n) { return n.id; });
  }
  return active.filter(function (n) { return notice.targets.indexOf(n.id) >= 0; }).map(function (n) { return n.id; });
}

function stateOf_(db, noticeId, nurseryId) {
  var r = findResponse_(db, noticeId, nurseryId);
  return r ? r.state : 'pending';
}

function stateLabel_(notice, state, r) {
  var t = notice.responseType;
  if (state === 'done') {
    var base = t === 'ack' ? '確認済み' : t === 'submit' ? '提出済み' : '完了';
    return base + (r && lateOf_(notice, r) ? '（期限後）' : '') + (r && r.reviewed ? '・本部確認済み' : '');
  }
  if (state === 'in_progress') return '対応中';
  if (state === 'returned') return '差し戻し';
  return t === 'ack' ? '未確認' : t === 'submit' ? '未提出' : '未対応';
}

/* =====================================================================
 * 12. スナップショット（§5.1）— 表示権限の境界。ここで情報を絞り込む
 * ===================================================================== */

function buildSnapshot_(db, user) {
  var isAdmin = user.role === 'admin';
  var settings = db.settings;
  var webAppUrl = appUrl_(settings);

  // --- 連絡（非管理者は公開中・アーカイブのみ。下書きは渡さない。古いアーカイブは getArchive で） ---
  var cold = coldNoticeIds_(db);
  var coldCount = (db.coldCount || 0) + Object.keys(cold).length;
  var visible = db.notices.filter(function (n) {
    return !cold[n.id] && (isAdmin || n.status === 'published' || n.status === 'archived');
  });
  visible.sort(function (a, b) {
    var ka = a.publishedAt || a.createdAt, kb = b.publishedAt || b.createdAt;
    return ka < kb ? 1 : ka > kb ? -1 : 0;
  });
  var out = noticesAndResponsesOut_(db, user, visible);

  var snap = {
    appVersion: APP_VERSION,
    today: todayJst_(),
    now: nowIso_(),
    user: {
      email: user.email || '',
      role: user.role,
      nurseryId: user.nurseryId || null,
      canSelectNursery: user.canSelectNursery === true,
      displayName: user.displayName
    },
    settings: {
      boardTitle: settings.boardTitle,
      orgName: settings.orgName,
      portalUrl: settings.portalUrl,
      webAppUrl: webAppUrl,
      allowNurserySelect: settings.allowNurserySelect === true,
      categories: settings.categories.slice(),
      maxFileMb: settings.maxFileMb,
      maxFiles: MAX_FILES_PER_FIELD
    },
    nurseries: activeNurseries_(db).map(function (n) {
      var x = { id: n.id, name: n.name, short: n.short, mark: n.mark, color: n.color, order: n.order, addedAt: n.addedAt || '' };
      // 「園を選んで報告」できる園（園長のアドレスが未登録の園）。選べる人にだけ渡す
      if (user.canSelectNursery) x.selectable = isSelectableNursery_(n);
      return x;
    }),
    notices: out.notices,
    responses: out.responses,
    archive: { hidden: coldCount, days: ARCHIVE_DAYS }
  };

  if (isAdmin) snap.admin = adminBlock_(db);
  return deepSanitize_(snap);
}

/**
 * 連絡と、その報告を表示範囲で絞り込んで出力用にする（buildSnapshot_ と getArchive で共通）
 * @param {Object[]} notices 見せてよい連絡
 */
function noticesAndResponsesOut_(db, user, notices) {
  var isAdmin = user.role === 'admin';
  var noticeById = {};
  var outN = notices.map(function (n) {
    noticeById[n.id] = n;
    return noticeOut_(n, isAdmin);
  });
  // --- 報告（内容は 管理者・自園・shareResponses の場合のみ） ---
  // 非管理者には有効な園の報告だけ（無効な園は一覧に出ないため）
  var known = {};
  db.nurseries.forEach(function (n) { if (isAdmin || n.active) known[n.id] = true; });
  var outR = [];
  db.responses.forEach(function (r) {
    var n = noticeById[r.noticeId];
    if (!n || !known[r.nurseryId]) return;
    outR.push(responseOut_(r, n, user));
  });
  return { notices: outN, responses: outR };
}

function noticeOut_(n, isAdmin) {
  var o = {
    id: n.id,
    status: n.status,
    title: n.title,
    body: n.body,
    category: n.category,
    importance: n.importance,
    responseType: n.responseType,
    fields: n.fields.map(function (f) {
      return { id: f.id, type: f.type, label: f.label, required: f.required, options: f.options.slice(), help: f.help };
    }),
    targets: n.targets.slice(),
    deadline: n.deadline,
    deadlineTime: n.deadlineTime,
    attachments: n.attachments.map(function (a) {
      var x = { kind: a.kind, name: a.name, url: a.url };
      if (a.mime) x.mime = a.mime;
      if (a.fileId) x.fileId = a.fileId;
      if (typeof a.size === 'number') x.size = a.size;
      return x;
    }),
    pinned: n.pinned,
    shareResponses: n.shareResponses,
    createdAt: n.createdAt,
    updatedAt: n.updatedAt,
    publishedAt: n.publishedAt,
    version: n.version,
    sample: n.sample
  };
  if (isAdmin) {
    o.memo = n.memo;
    o.createdBy = n.createdBy;
    o.updatedBy = n.updatedBy;
    o.lastRemindedAt = n.lastRemindedAt;
  }
  return o;
}

function responseOut_(r, notice, user) {
  var isAdmin = user.role === 'admin';
  var own = !!user.nurseryId && user.nurseryId === r.nurseryId;
  // 「回答内容を全園に公開」は園（園長）向け。法人内の未登録アカウント（viewer）には内容を渡さない
  var canSeeContent = isAdmin || own || (notice.shareResponses === true && user.role === 'director');
  var o = {
    noticeId: r.noticeId,
    nurseryId: r.nurseryId,
    state: r.state,
    late: lateOf_(notice, r),
    reviewed: r.reviewed,
    doneAt: r.doneAt,
    updatedAt: r.updatedAt,
    proxy: r.proxy,
    version: r.version
  };
  if (canSeeContent) {
    o.comment = r.comment;
    o.answers = answersOut_(r.answers);
    o.files = r.files.map(fileOut_);
    o.returnReason = r.returnReason;
  }
  if (isAdmin) {
    o.updatedBy = r.updatedBy;
    o.reviewedAt = r.reviewedAt;
    o.reviewedBy = r.reviewedBy;
  }
  return o;
}

function fileOut_(f) {
  var x = { fileId: f.fileId, name: f.name, url: f.url, mime: f.mime, size: f.size };
  if (f.fieldId) x.fieldId = f.fieldId;
  return x;
}

function answersOut_(ans) {
  var out = {};
  Object.keys(ans || {}).forEach(function (k) {
    var v = ans[k];
    if (typeof v === 'string') out[k] = v;
    else if (Array.isArray(v)) {
      out[k] = v.map(function (x) { return typeof x === 'string' ? x : fileOut_(x); });
    }
  });
  return out;
}

function adminBlock_(db) {
  var s = db.settings;
  var ids = ensureSetup_();
  var triggerInstalled = false;
  try {
    triggerInstalled = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'dailyReminder'; });
  } catch (e) { triggerInstalled = false; }
  var quota = -1;   // 取得できない場合は -1
  try { quota = MailApp.getRemainingDailyQuota(); } catch (e) { quota = -1; }
  return {
    admins: s.admins.slice(),
    bootstrapAdmins: BOOTSTRAP_ADMINS.slice(),
    nurseries: db.nurseries.map(function (n) {
      return {
        id: n.id, name: n.name, short: n.short, mark: n.mark, color: n.color, order: n.order,
        emails: n.emails.slice(), active: n.active, addedAt: n.addedAt || ''
      };
    }),
    settings: {
      admins: s.admins.slice(),
      boardTitle: s.boardTitle,
      orgName: s.orgName,
      portalUrl: s.portalUrl,
      webAppUrl: s.webAppUrl,
      allowNurserySelect: s.allowNurserySelect,
      categories: s.categories.slice(),
      notifyDefault: s.notifyDefault,
      autoRemind: s.autoRemind,
      remindHour: s.remindHour,
      maxFileMb: s.maxFileMb
    },
    system: {
      dbUrl: 'https://docs.google.com/spreadsheets/d/' + ids.dbId + '/edit',
      folderUrl: 'https://drive.google.com/drive/folders/' + ids.rootId,
      triggerInstalled: triggerInstalled,
      mailQuota: typeof quota === 'number' && isFinite(quota) ? quota : -1,
      allowedEmailDomains: ALLOWED_EMAIL_DOMAINS.slice(),
      maxFileMbLimit: MAX_FILE_MB
    },
    logs: db.logs.slice(0, LIMIT.logsInSnapshot).map(function (l) {
      return { at: l.at, actor: l.actor, role: l.role, action: l.action, noticeId: l.noticeId, nurseryId: l.nurseryId, detail: l.detail };
    })
  };
}

/** 書き込み後のスナップショット：シートから読み直して作る */
function freshSnapshot_() {
  STATE_.db = null;
  var db = loadDb_({ fresh: true });
  return buildSnapshot_(db, resolveUser_(db));
}

/* =====================================================================
 * 13. 履歴（§4.5）
 * ===================================================================== */

/** 履歴を1行追加（ロック内で呼ぶ）。書いた行を返す（失敗したら null） */
function appendLog_(user, action, noticeId, nurseryId, detail) {
  var entry = {
    at: nowIso_(),
    actor: user ? (user.email || '（メール不明）') : 'system',
    role: user ? user.role : 'system',
    action: action,
    noticeId: noticeId || '',
    nurseryId: nurseryId || '',
    detail: truncate_(detail || '', LIMIT.logDetail)
  };
  try {
    appendObjects_(sheet_(SHEET.LOGS), SHEET.LOGS, [entry]);
    return entry;
  } catch (e) {
    try { console.error('履歴の書き込みに失敗: ' + e); } catch (e2) { /* 無視 */ }
    return null;
  }
}

/* =====================================================================
 * 14. Web アプリの入口
 * ===================================================================== */

function doGet(e) {
  beginRequest_();
  var title = '本部掲示板';
  try { title = loadDb_().settings.boardTitle || title; } catch (err) { /* 初期設定前などはタイトル既定値 */ }
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle(title)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/* =====================================================================
 * 15. 公開 API：読み込み
 * ===================================================================== */

/**
 * 画面表示に必要なデータ一式（§5.1）。
 * @param {{fresh?: boolean}=} opts
 */
function getBootstrap(opts) {
  beginRequest_();
  var fresh = false;
  if (opts !== undefined && opts !== null) {
    requireKeys_(opts, ['fresh']);
    fresh = vBool_(opts.fresh, 'fresh', false);
  }
  var db = loadDb_({ fresh: fresh });
  rememberAppOwner_();
  return buildSnapshot_(db, resolveUser_(db));
}

/**
 * Web アプリを実行しているアカウント（デプロイした人）を覚えておく。
 * エディタから installDailyReminder を別の人が実行すると、Web アプリから見えないトリガーができて
 * 自動リマインドが二重に送られるため、その確認に使う。
 */
function rememberAppOwner_() {
  try {
    var me = effectiveEmail_();
    if (!me) return;
    var cur = STATE_.allProps ? STATE_.allProps[PROP.APP_OWNER] : props_().getProperty(PROP.APP_OWNER);
    if (cur !== me) props_().setProperty(PROP.APP_OWNER, me);
  } catch (e) { /* 無視 */ }
}

/**
 * 古いアーカイブの連絡（スナップショットに含めていないもの）を、新しい順に取得する。
 * @param {{offset?: number, limit?: number}=} p
 * @return {{notices: Notice[], responses: Response[], total: number, nextOffset: number|null}}
 */
function getArchive(p) {
  beginRequest_();
  var offset = 0, limit = 50;
  if (p !== undefined && p !== null) {
    requireKeys_(p, ['offset', 'limit']);
    if (p.offset !== undefined && p.offset !== null) offset = vInt_(p.offset, '開始位置', 0, 1000000);
    if (p.limit !== undefined && p.limit !== null) limit = vInt_(p.limit, '件数', 1, LIMIT.archivePage);
  }
  var db = loadDb_({ fresh: true });
  var user = resolveUser_(db);
  var cold = coldNoticeIds_(db);
  var act = noticeActivity_(db);
  var list = db.notices.filter(function (n) { return cold[n.id]; });
  list.sort(function (a, b) {
    return act[a.id] < act[b.id] ? 1 : act[a.id] > act[b.id] ? -1 : (a.id < b.id ? -1 : 1);
  });
  var page = list.slice(offset, offset + limit);
  var out = noticesAndResponsesOut_(db, user, page);
  var next = offset + page.length;
  return deepSanitize_({
    notices: out.notices,
    responses: out.responses,
    total: list.length,
    nextOffset: next < list.length ? next : null
  });
}

/* =====================================================================
 * 16. 公開 API：報告（§5.3）
 * ===================================================================== */

/**
 * 園の報告（確認・対応中・完了・提出・取り消し）。
 * @param {{noticeId, nurseryId, action:'progress'|'done'|'withdraw', comment?, answers?, requestId}} p
 */
function respond(p) {
  beginRequest_();
  requireKeys_(p, ['noticeId', 'nurseryId', 'action', 'comment', 'answers', 'requestId']);
  var noticeId = vNoticeId_(p.noticeId);
  var nurseryId = vNurseryId_(p.nurseryId);
  var action = vEnum_(p.action, ['progress', 'done', 'withdraw'], '操作');
  var hasComment = p.comment !== undefined && p.comment !== null;
  var comment = hasComment ? vStr_(p.comment, 'コメント', { max: LIMIT.comment }) : '';
  var hasAnswers = p.answers !== undefined && p.answers !== null;
  if (hasAnswers && !isPlainObject_(p.answers)) throw userError_('回答の形式が正しくありません。');
  var requestId = '';
  if (p.requestId !== undefined && p.requestId !== null && p.requestId !== '') {
    if (typeof p.requestId !== 'string' || !RE.requestId.test(p.requestId)) throw userError_('リクエストIDの形式が正しくありません。');
    requestId = p.requestId;
  }

  var result = withLock_(function () {
    var db = loadDb_({ fresh: true });
    var user = resolveUser_(db);
    var notice = findNotice_(db, noticeId);
    if (!notice || notice.status === 'draft') throw userError_(MSG.noticeNotFound);
    if (notice.status === 'archived') throw userError_(MSG.noticeClosed);
    if (notice.responseType === 'none') throw userError_('この連絡は報告不要のお知らせです。');
    var nursery = findNursery_(db, nurseryId);
    if (!nursery || !nursery.active) throw userError_('園の指定が正しくありません。');
    if (effectiveTargetIds_(db, notice).indexOf(nurseryId) < 0) throw userError_(nursery.name + 'はこの連絡の対象ではありません。');
    var proxy = authorizeForNursery_(user, nursery);

    var existing = findResponse_(db, noticeId, nurseryId);
    // 冪等性：同じ requestId の再送は何もしない
    if (requestId && existing && existing.lastRequestId === requestId) {
      return { state: existing.state, changed: false };
    }
    if (action === 'progress' && notice.responseType === 'ack') {
      throw userError_('この連絡は「確認のみ」のため、「対応中」にはできません。');
    }
    if (action === 'withdraw' && !existing) {
      return { state: 'pending', changed: false };
    }

    var now = nowIso_();
    var cur = existing || {
      noticeId: noticeId, nurseryId: nurseryId, state: 'pending', comment: '', answers: {}, files: [],
      late: false, reviewed: false, reviewedAt: '', reviewedBy: '', returnReason: '', doneAt: '',
      updatedAt: '', updatedBy: '', proxy: false, version: 0, lastRequestId: '', submittedAt: ''
    };
    var next = {
      state: cur.state,
      comment: hasComment ? comment : cur.comment,
      answers: cur.answers,
      files: cur.files,
      late: cur.late,
      reviewed: cur.reviewed,
      reviewedAt: cur.reviewedAt,
      reviewedBy: cur.reviewedBy,
      returnReason: cur.returnReason,
      doneAt: cur.doneAt,
      updatedAt: now,
      updatedBy: user.email || '（メール不明）',
      proxy: proxy,
      version: (cur.version || 0) + 1,
      lastRequestId: requestId,
      // 以前の版で保存した行には submittedAt が無いので、提出済み・差し戻しの行は doneAt（そのときの提出日時）で補う
      submittedAt: cur.submittedAt || ((cur.state === 'done' || cur.state === 'returned') ? cur.doneAt : '') || ''
    };

    // 提出フォームの回答（submit のみ。他の種類では回答は保存しない）
    if (notice.responseType === 'submit' && hasAnswers) {
      var checked = validateAnswers_(notice, p.answers, {
        requireAll: action === 'done', existingFiles: cur.files, noticeId: noticeId, nurseryId: nurseryId
      });
      next.answers = checked.answers;
      next.files = checked.files;
    } else if (notice.responseType === 'submit' && action === 'done') {
      // 回答が送られていない場合は既存の回答で必須チェック
      var stored = {};
      notice.fields.forEach(function (f) { if (has_(cur.answers, f.id)) stored[f.id] = cur.answers[f.id]; });
      var again = validateAnswers_(notice, stored, {
        requireAll: true, existingFiles: cur.files, noticeId: noticeId, nurseryId: nurseryId
      });
      next.answers = again.answers;
      next.files = again.files;
    }

    // submittedAt（最初に提出した日時）は「期限後」の判定に使う。
    // 対応中への切り替え・報告の修正・差し戻し後の再提出では変えず、取り消し（未対応に戻す）でだけ消す
    var detailAction;
    if (action === 'progress') {
      next.state = 'in_progress';
      next.doneAt = '';
      next.reviewed = false;
      next.reviewedAt = '';
      next.reviewedBy = '';
      detailAction = '対応中にしました';
    } else if (action === 'done' && notice.responseType === 'ack' && cur.state === 'done') {
      // 「確認のみ」で確認済みの再送：完了時刻・本部確認はそのまま
      next.state = 'done';
      if (!next.submittedAt) next.submittedAt = cur.doneAt || now;
      detailAction = '確認しました（再送）';
    } else if (action === 'done') {
      next.state = 'done';
      next.doneAt = now;
      if (!next.submittedAt) next.submittedAt = now;
      next.returnReason = '';
      next.reviewed = false;
      next.reviewedAt = '';
      next.reviewedBy = '';
      detailAction = notice.responseType === 'ack' ? '確認しました' : notice.responseType === 'submit' ? '提出しました' : '完了を報告しました';
      if (notice.responseType !== 'ack' && cur.state === 'returned') detailAction = notice.responseType === 'submit' ? '再提出しました' : '完了を報告しました（差し戻し後）';
      else if (notice.responseType !== 'ack' && cur.state === 'done') detailAction = '報告を修正しました';
      if (lateOf_(notice, next)) detailAction += '（期限後）';
    } else {
      next.state = 'pending';
      next.doneAt = '';
      next.submittedAt = '';
      next.returnReason = '';   // 差し戻し理由も消す（未提出の行に「差し戻し：…」が残らないように）
      next.reviewed = false;
      next.reviewedAt = '';
      next.reviewedBy = '';
      detailAction = '報告を取り消しました';
    }
    // 互換のため late 列にも書いておく（表示・書き出しは lateOf_ で毎回求める）
    next.late = lateOf_(notice, next);

    var sh = sheet_(SHEET.RESPONSES);
    var row = responseRow_(sh, noticeId, nurseryId);
    var obj = Object.assign({ noticeId: noticeId, nurseryId: nurseryId }, next);
    if (row) updateRow_(sh, SHEET.RESPONSES, row.rowNum, obj, row.raw);
    else appendObjects_(sh, SHEET.RESPONSES, [obj]);

    var detail = '「' + truncate_(notice.title, 60) + '」' + nursery.name + '：' + detailAction +
      (proxy ? '（本部が代理で操作）' : '') + (next.comment && action !== 'withdraw' && hasComment ? ' コメント：' + truncate_(next.comment, 120) : '');
    // 提出から外したファイル（差し替え前のファイルなど）は、書き込み後にゴミ箱へ。
    // 「園を選んで報告」の未登録アカウントは前の提出内容が見えないまま出し直すことがあるため、ゴミ箱には移さない（本部が戻せるように）
    var keep = {};
    (next.files || []).forEach(function (f) { keep[f.fileId] = true; });
    var dropped = user.role === 'viewer' ? [] : (cur.files || []).filter(function (f) { return !keep[f.fileId]; }).map(function (f) { return f.fileId; });
    appendLog_(user, 'response.' + action, noticeId, nurseryId, detail);
    invalidate_();
    return { state: next.state, changed: true, dropped: dropped };
  });
  if (result.dropped && result.dropped.length) trashResponseFiles_(result.dropped, noticeId);
  return { result: { state: result.state }, snapshot: freshSnapshot_() };
}

/**
 * 提出から外れたファイルをゴミ箱へ（30日間は Drive のゴミ箱から戻せる）。
 * 念のため、提出ファイル/<noticeId>/ フォルダの中のファイルだけを対象にする。
 * @return {number} ゴミ箱に移した件数
 */
function trashResponseFiles_(fileIds, noticeId) {
  var n = 0;
  var folderId = '';
  try {
    var it = DriveApp.getFolderById(ensureSetup_().uploadId).getFoldersByName(noticeId);
    if (it.hasNext()) folderId = it.next().getId();
  } catch (e) { folderId = ''; }
  if (!folderId) return 0;
  fileIds.forEach(function (fid) {
    try {
      var f = DriveApp.getFileById(fid);
      var parents = f.getParents();
      var inFolder = false;
      while (parents.hasNext()) { if (parents.next().getId() === folderId) { inFolder = true; break; } }
      if (inFolder) { f.setTrashed(true); n++; }
    } catch (e) { /* 既に削除済みなど */ }
  });
  return n;
}

/** ロック内で読んだ行の索引から (noticeId, nurseryId) の行を得る（無ければシートを読んで探す） */
function responseRow_(sh, noticeId, nurseryId) {
  var k = noticeId + '|' + nurseryId;
  if (STATE_.rows && STATE_.lockDepth > 0 && has_(STATE_.rows.responses, k)) return STATE_.rows.responses[k];
  return findResponseRow_(sh, noticeId, nurseryId);
}

/** ロック内で読んだ行の索引から連絡の行を得る（無ければシートを読んで探す） */
function noticeRow_(sh, id) {
  if (STATE_.rows && STATE_.lockDepth > 0 && has_(STATE_.rows.notices, id)) return STATE_.rows.notices[id];
  return findNoticeRow_(sh, id);
}

/** 報告シートから (noticeId, nurseryId) の行を探す */
function findResponseRow_(sh, noticeId, nurseryId) {
  var t = readTableRaw_(sh, SHEET.RESPONSES);
  for (var i = 0; i < t.rows.length; i++) {
    var o = t.rows[i].obj;
    if (String(o.noticeId).trim() === noticeId && String(o.nurseryId).trim() === nurseryId) return t.rows[i];
  }
  return null;
}

/**
 * 提出フォームの回答を検証・整形する。
 * opts: {requireAll, existingFiles, noticeId, nurseryId}
 * @return {{answers: Object, files: Object[]}}
 */
function validateAnswers_(notice, answers, opts) {
  var fields = notice.fields;
  var byId = {};
  fields.forEach(function (f) { byId[f.id] = f; });
  Object.keys(answers || {}).forEach(function (k) {
    if (!has_(byId, k)) throw userError_('フォームにない回答項目が含まれています。画面を更新してからもう一度お試しください。');
  });
  var existingById = {};
  (opts.existingFiles || []).forEach(function (f) { existingById[f.fileId] = f; });
  var cache = scriptCache_();

  var out = {};
  var files = [];
  fields.forEach(function (f) {
    var v = answers ? answers[f.id] : undefined;
    var label = '「' + f.label + '」';
    var value;
    switch (f.type) {
      case 'text':
      case 'textarea':
        value = vStr_(v, label, { max: f.type === 'text' ? LIMIT.answerText : LIMIT.answerTextarea, allowNumber: true, trim: true });
        break;
      case 'number':
        if (v === undefined || v === null || v === '') { value = ''; break; }
        if (typeof v === 'number') {
          if (!isFinite(v)) throw userError_(label + 'には数字を入力してください。');
          value = String(v);
        } else if (typeof v === 'string') {
          value = toHalfWidthNumber_(v);
          if (value !== '' && !/^-?\d{1,12}(\.\d{1,6})?$/.test(value)) throw userError_(label + 'には数字を入力してください。');
        } else {
          throw userError_(label + 'の形式が正しくありません。');
        }
        break;
      case 'date':
        value = vDate_(v, label);
        break;
      case 'select':
      case 'radio':
        value = vStr_(v, label, { max: LIMIT.fieldOption });
        if (value && f.options.indexOf(value) < 0) throw userError_(label + 'の選択肢が正しくありません。');
        break;
      case 'checkbox':
        if (v === undefined || v === null || v === '') v = [];
        if (!Array.isArray(v)) throw userError_(label + 'の形式が正しくありません。');
        var picked = {};
        v.forEach(function (x) {
          if (typeof x !== 'string' || f.options.indexOf(x) < 0) throw userError_(label + 'の選択肢が正しくありません。');
          picked[x] = true;
        });
        value = f.options.filter(function (o) { return picked[o]; });
        break;
      case 'file':
        if (v === undefined || v === null || v === '') v = [];
        if (!Array.isArray(v)) throw userError_(label + 'の形式が正しくありません。');
        if (v.length > MAX_FILES_PER_FIELD) throw userError_(label + 'に添付できるファイルは' + MAX_FILES_PER_FIELD + '件までです。');
        var seen = {};
        value = [];
        v.forEach(function (x) {
          requireKeys_(x, ['fileId', 'name', 'url', 'mime', 'size', 'fieldId'], label);
          var fileId = x.fileId;
          if (typeof fileId !== 'string' || !RE.fileId.test(fileId)) throw userError_(label + 'のファイル指定が正しくありません。');
          if (seen[fileId]) return;
          seen[fileId] = true;
          var meta = verifiedFile_(cache, fileId, opts.noticeId, opts.nurseryId, existingById);
          if (!meta) throw userError_(label + 'のファイルを確認できません。お手数ですが、もう一度アップロードしてください。');
          var fo = { fileId: fileId, name: meta.name, url: meta.url, mime: meta.mime, size: meta.size, fieldId: f.id };
          value.push(fo);
          files.push(fo);
        });
        break;
      default:
        value = '';
    }
    if (opts.requireAll && f.required) {
      var empty = Array.isArray(value) ? value.length === 0 : value === '';
      if (empty) {
        var verb = f.type === 'file' ? 'を添付してください。' : (f.type === 'select' || f.type === 'radio' || f.type === 'checkbox') ? 'を選択してください。' : 'を入力してください。';
        throw userError_(label + verb);
      }
    }
    out[f.id] = value;
  });
  return { answers: out, files: files };
}

/**
 * アップロード確認トークン、既存の提出ファイル、または Drive に記録した持ち主情報から、ファイル情報を得る。
 * トークン（キャッシュ）はベストエフォートで消えることがあり、6時間で期限も切れるため、
 * 消えていたら Drive のファイルの説明（uploadFile が書いた {p, n, u}）と保存先フォルダで確かめる。
 */
function verifiedFile_(cache, fileId, noticeId, nurseryId, existingById) {
  if (cache) {
    try {
      var raw = cache.get('upl_' + fileId);
      if (raw) {
        var t = JSON.parse(raw);
        if (t && t.purpose === 'response' && t.noticeId === noticeId && t.nurseryId === nurseryId) {
          return { name: String(t.name || ''), url: String(t.url || ''), mime: String(t.mime || ''), size: Number(t.size) || 0 };
        }
      }
    } catch (e) { /* 無視 */ }
  }
  var ex = existingById[fileId];
  if (ex) return { name: ex.name, url: ex.url, mime: ex.mime, size: ex.size };
  return verifiedFileFromDrive_(fileId, noticeId, nurseryId);
}

/** Drive のファイルの説明と保存先（提出ファイル/<noticeId>/）で、この連絡・この園のために上げたファイルか確かめる */
function verifiedFileFromDrive_(fileId, noticeId, nurseryId) {
  try {
    var f = DriveApp.getFileById(fileId);
    if (f.isTrashed && f.isTrashed()) return null;
    var d = JSON.parse(String(f.getDescription() || '') || 'null');
    if (!d || d.p !== 'response' || d.n !== noticeId || d.u !== nurseryId) return null;
    var it = DriveApp.getFolderById(ensureSetup_().uploadId).getFoldersByName(noticeId);
    if (!it.hasNext()) return null;
    var folderId = it.next().getId();
    var parents = f.getParents();
    var inFolder = false;
    while (parents.hasNext()) { if (parents.next().getId() === folderId) { inFolder = true; break; } }
    if (!inFolder) return null;
    var size = 0;
    try { size = Number(f.getSize()) || 0; } catch (e) { size = 0; }
    return { name: String(f.getName() || ''), url: String(f.getUrl() || ''), mime: String(f.getMimeType() || ''), size: size };
  } catch (e) {
    return null;
  }
}

/* =====================================================================
 * 17. 公開 API：ファイルのアップロード（§5.4）
 * ===================================================================== */

/**
 * @param {{purpose:'response'|'attachment', noticeId?, nurseryId?, name, mime, data}} p
 * @return {{file:{fileId,name,url,mime,size}}}
 */
function uploadFile(p) {
  beginRequest_();
  requireKeys_(p, ['purpose', 'noticeId', 'nurseryId', 'name', 'mime', 'data']);
  var purpose = vEnum_(p.purpose, ['response', 'attachment'], '用途');
  // 権限の確認はキャッシュ経由のデータで十分（書き込みのたびに世代が変わる。提出時に respond が改めて確認する）
  var db = loadDb_();
  var user = resolveUser_(db);
  var settings = db.settings;
  var notice = null, nursery = null;

  if (purpose === 'attachment') {
    if (user.role !== 'admin') throw userError_(MSG.adminOnly);
    if (p.noticeId !== undefined && p.noticeId !== null && p.noticeId !== '') vNoticeId_(p.noticeId);
    if (p.nurseryId !== undefined && p.nurseryId !== null && p.nurseryId !== '') throw userError_('添付ファイルに園の指定は不要です。');
  } else {
    var noticeId = vNoticeId_(p.noticeId);
    var nurseryId = vNurseryId_(p.nurseryId);
    notice = findNotice_(db, noticeId);
    if (!notice && db.pruned) {
      // キャッシュには古いアーカイブが入っていないため、念のためシートから読み直す
      db = loadDb_({ fresh: true });
      user = resolveUser_(db);
      settings = db.settings;
      notice = findNotice_(db, noticeId);
    }
    if (!notice || notice.status === 'draft') throw userError_(MSG.noticeNotFound);
    if (notice.status === 'archived') throw userError_(MSG.noticeClosed);
    if (notice.responseType !== 'submit' || !notice.fields.some(function (f) { return f.type === 'file'; })) {
      throw userError_('この連絡ではファイルを提出できません。');
    }
    nursery = findNursery_(db, nurseryId);
    if (!nursery || !nursery.active) throw userError_('園の指定が正しくありません。');
    if (effectiveTargetIds_(db, notice).indexOf(nurseryId) < 0) throw userError_(nursery.name + 'はこの連絡の対象ではありません。');
    authorizeForNursery_(user, nursery);
  }

  // --- ファイル名・種類 ---
  var name = sanitizeFileName_(vStr_(p.name, 'ファイル名', { max: 500, required: true }));
  var mime = typeof p.mime === 'string' && RE.mime.test(p.mime.trim()) ? p.mime.trim().toLowerCase() : 'application/octet-stream';
  if (typeof p.mime !== 'string' && p.mime !== undefined && p.mime !== null) throw userError_('ファイルの種類の形式が正しくありません。');
  var ext = (/\.([A-Za-z0-9-]+)$/.exec(name) || [])[1];
  if ((ext && BLOCKED_EXT.indexOf(ext.toLowerCase()) >= 0) || BLOCKED_MIME.indexOf(mime) >= 0) {
    throw userError_('この種類のファイル（' + (ext ? '.' + ext : mime) + '）はアップロードできません。PDF・Word・Excel・画像などにしてください。');
  }

  // --- 本体（base64） ---
  if (typeof p.data !== 'string' || !p.data) throw userError_('ファイルの内容がありません。');
  var maxBytes = Math.floor(settings.maxFileMb * 1024 * 1024);
  var data = p.data.replace(/^data:[^,]{0,200},/, '');
  if (data.length > Math.ceil(maxBytes / 3) * 4 + 1024) throw userError_('ファイルが大きすぎます（' + settings.maxFileMb + 'MB まで）。大きなファイルは Google ドライブに置き、共有リンクをコメント欄に貼ってください。');
  // ブラウザの readAsDataURL は標準の base64 を返すので、ふつうは1回の検査で済む（大きな文字列を何度も複製しない）
  if (!/^[A-Za-z0-9+\/]*={0,2}$/.test(data)) {
    data = data.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');   // 改行入り・URL セーフ形式も受け付ける
    if (!/^[A-Za-z0-9+\/]*={0,2}$/.test(data)) throw userError_('ファイルの読み込みに失敗しました。もう一度お試しください。');
  }
  var bytes;
  try { bytes = Utilities.base64Decode(data); } catch (e) { throw userError_('ファイルの読み込みに失敗しました。もう一度お試しください。'); }
  if (!bytes || !bytes.length) throw userError_('空のファイルはアップロードできません。');
  if (bytes.length > maxBytes) throw userError_('ファイルが大きすぎます（' + settings.maxFileMb + 'MB まで）。大きなファイルは Google ドライブに置き、共有リンクをコメント欄に貼ってください。');

  // --- 保存先 ---
  var ids = ensureSetup_();
  var folder, fileName;
  if (purpose === 'attachment') {
    folder = DriveApp.getFolderById(ids.attachId);
    fileName = name;
  } else {
    folder = withLock_(function () { return childFolder_(DriveApp.getFolderById(ids.uploadId), notice.id); });
    fileName = sanitizeFileName_(nursery.short + '_' + fmt_(new Date(), 'yyyyMMdd-HHmm') + '_' + name);
  }
  var blob = Utilities.newBlob(bytes, mime, fileName);
  var file = folder.createFile(blob);
  // 提出ファイルは「どの連絡・どの園のためのものか」を Drive にも記録（確認トークンが消えても提出に使えるように）
  if (purpose === 'response') {
    try { file.setDescription(JSON.stringify({ p: 'response', n: notice.id, u: nursery.id })); } catch (e) { /* 無視 */ }
  }
  var shared = setDomainSharing_(file);

  var out = {
    fileId: String(file.getId()),
    name: fileName,
    url: String(file.getUrl() || ''),
    mime: mime,
    size: bytes.length
  };
  var cache = scriptCache_();
  if (cache) {
    try {
      cache.put('upl_' + out.fileId, JSON.stringify({
        purpose: purpose, noticeId: notice ? notice.id : '', nurseryId: nursery ? nursery.id : '',
        name: out.name, url: out.url, mime: out.mime, size: out.size
      }), UPLOAD_TOKEN_TTL);
    } catch (e) { /* 無視 */ }
  }
  // shared=false：法人内リンク共有を設定できなかった（園長が開けない可能性がある）
  return deepSanitize_({ file: out, shared: shared });
}

/**
 * 「法人内でリンクを知っている人が閲覧可」に設定（失敗したら1回だけやり直す）。
 * @return {boolean} 設定できたか（できなくてもアップロード自体は続ける）
 */
function setDomainSharing_(file) {
  for (var i = 0; i < 2; i++) {
    try {
      file.setSharing(DriveApp.Access.DOMAIN_WITH_LINK, DriveApp.Permission.VIEW);
      return true;
    } catch (e) {
      if (i === 1) {
        try { console.error('ファイルの共有設定に失敗（' + file.getId() + '）: ' + e); } catch (e2) { /* 無視 */ }
      }
    }
  }
  return false;
}

/** ファイル名から使えない文字を除き、120文字以内にする（拡張子は残す） */
function sanitizeFileName_(name) {
  var s = String(name || '').replace(/[\/\\:*?"<>|\u0000-\u001F\u007F]/g, '')
    // 見た目と拡張子をずらす文字（右から左への書き換え・ゼロ幅文字など）を除く
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g, '')
    .replace(/\s+/g, ' ').trim();
  s = s.replace(/^\.+/, '');
  // 末尾のドット・空白は Windows で保存すると消えるため（invoice.exe. → invoice.exe）、先に取り除いてから拡張子を確かめる
  s = s.replace(/[.\s]+$/, '');
  if (!s) s = 'ファイル';
  var arr = Array.from(s);
  if (arr.length <= LIMIT.fileName) return s;
  var m = /(\.[A-Za-z0-9]{1,10})$/.exec(s);
  var ext = m ? m[1] : '';
  return Array.from(s.slice(0, s.length - ext.length)).slice(0, LIMIT.fileName - ext.length).join('') + ext;
}

/* =====================================================================
 * 18. 公開 API：連絡の作成・編集（管理者）
 * ===================================================================== */

/**
 * 連絡を保存（新規・更新）。notify=true かつ公開なら対象園へメール。
 * @return {{result:{id:string, mailed:number}, snapshot}}
 */
function saveNotice(p) {
  beginRequest_();
  requireKeys_(p, ['id', 'version', 'title', 'body', 'category', 'importance', 'responseType', 'fields', 'targets',
    'deadline', 'deadlineTime', 'attachments', 'pinned', 'shareResponses', 'memo', 'status', 'notify']);
  requireAdmin_(loadDb_());

  // --- 入力検証（データに依存しないもの） ---
  var id = '';
  var version = null;
  if (p.id !== undefined && p.id !== null && p.id !== '') {
    id = vNoticeId_(p.id);
    version = vVersion_(p.version);
  }
  var input = {
    title: vStr_(p.title, 'タイトル', { max: LIMIT.title, required: true }),
    body: vStr_(p.body, '本文', { max: LIMIT.body, trim: false }).replace(/^\s*\n/, '').replace(/\s+$/, ''),
    category: vStr_(p.category, 'カテゴリ', { max: LIMIT.category }),
    importance: vEnum_(p.importance === undefined ? 'normal' : p.importance, ENUM.importance, '重要度'),
    responseType: vEnum_(p.responseType, ENUM.responseType, '応答方法'),
    deadline: vDate_(p.deadline, '期限'),
    deadlineTime: vTime_(p.deadlineTime, '期限の時刻'),
    pinned: vBool_(p.pinned, 'ピン留め', false),
    shareResponses: vBool_(p.shareResponses, '回答内容の公開', false),
    memo: vStr_(p.memo, '管理メモ', { max: LIMIT.memo, trim: false }).replace(/\s+$/, ''),
    status: vEnum_(p.status, ['draft', 'published'], '公開状態')
  };
  if (input.deadlineTime && !input.deadline) throw userError_('期限の時刻を指定する場合は、期限の日付も指定してください。');
  input.fields = validateFieldsInput_(p.fields, input.responseType);
  input.attachments = validateAttachmentsInput_(p.attachments);
  var targetsIn = validateTargetsInput_(p.targets);
  var notify = vBool_(p.notify, 'メール通知', false);

  var saved = withLock_(function () {
    var db = loadDb_({ fresh: true });
    var user = requireAdmin_(db);
    var old = id ? findNotice_(db, id) : null;
    if (id && !old) throw userError_(MSG.noticeNotFound);
    if (old && old.version !== version) throw userError_(MSG.conflict);

    if (!input.category) throw userError_('カテゴリを選択してください。');
    if (db.settings.categories.indexOf(input.category) < 0 && !(old && old.category === input.category)) {
      throw userError_('カテゴリ「' + input.category + '」は設定にありません。');
    }
    targetsIn.forEach(function (t) {
      if (!findNursery_(db, t)) throw userError_('対象園の指定に、存在しない園が含まれています。');
    });
    var draftNotice = { targets: targetsIn };
    if (input.responseType !== 'none' && input.status === 'published' && !effectiveTargetIds_(db, draftNotice).length) {
      throw userError_('対象の園（有効な園）を1つ以上選んでください。');
    }

    var now = nowIso_();
    var newId = id;
    if (!newId) {
      do { newId = newId_('nt_', 12); } while (findNotice_(db, newId));
    }
    var notice = {
      id: newId,
      status: input.status,
      title: input.title,
      body: input.body,
      category: input.category,
      importance: input.importance,
      responseType: input.responseType,
      fields: input.fields,
      targets: targetsIn,
      deadline: input.deadline,
      deadlineTime: input.deadline ? input.deadlineTime : '',
      attachments: input.attachments,
      pinned: input.pinned,
      shareResponses: input.shareResponses,
      memo: input.memo,
      createdAt: old ? old.createdAt : now,
      createdBy: old ? old.createdBy : user.email,
      updatedAt: now,
      updatedBy: user.email,
      publishedAt: old && old.publishedAt ? old.publishedAt : (input.status === 'published' ? now : ''),
      version: old ? old.version + 1 : 1,
      lastRemindedAt: old ? old.lastRemindedAt : '',
      sample: old ? old.sample : false
    };

    var sh = sheet_(SHEET.NOTICES);
    if (old) {
      var row = noticeRow_(sh, newId);
      if (!row) throw userError_(MSG.noticeNotFound);
      updateRow_(sh, SHEET.NOTICES, row.rowNum, notice, row.raw);
    } else {
      appendObjects_(sh, SHEET.NOTICES, [notice]);
    }

    var action, what;
    if (!old) { action = 'notice.create'; what = input.status === 'published' ? '作成して公開しました' : '下書きを作成しました'; }
    else if (old.status === 'archived' && input.status === 'published') { action = 'notice.publish'; what = '編集して再公開しました（受付を再開）'; }
    else if (old.status !== 'published' && input.status === 'published') { action = 'notice.publish'; what = '編集して公開しました'; }
    else if (old.status === 'published' && input.status === 'draft') { action = 'notice.draft'; what = '編集して下書きに戻しました'; }
    else if (old.status === 'archived' && input.status === 'draft') { action = 'notice.draft'; what = 'アーカイブから下書きに戻して編集しました'; }
    else { action = 'notice.update'; what = '編集しました'; }
    var changed = old ? noticeChanges_(db, old, notice) : '';
    appendLog_(user, action, newId, '', '「' + truncate_(notice.title, 80) + '」を' + what +
      '（' + RESPONSE_TYPE_LABEL[notice.responseType] + '・' + deadlineText_(notice) + '）' + (changed ? ' 変更：' + changed : ''));
    invalidate_();
    // 一度でも公開した連絡を通知するときは「更新」のお知らせにする（「新しい連絡」と誤解させない）
    return { notice: notice, user: user, action: action, wasPublished: !!(old && old.publishedAt) };
  });

  // 書き込み後のデータを読み直し、メール送信とスナップショットに使う
  STATE_.db = null;
  var after = loadDb_({ fresh: true });
  var mailed = 0;
  if (notify && saved.notice.status === 'published') {
    var kind = saved.wasPublished ? 'update' : 'publish';
    var target = findNotice_(after, saved.notice.id) || saved.notice;
    var res = sendNoticeMails_(after, target, kind, '', null);
    mailed = res.sent.length;
    // 通知メールの結果も履歴に残す（メールは送信済みなので、記録できなくても成功として返す）
    var entry = null;
    withLockBestEffort_(function () {
      entry = appendLog_(saved.user, saved.action, saved.notice.id, '', '「' + truncate_(saved.notice.title, 60) + '」の' +
        (kind === 'update' ? '更新の' : '') + '通知メール：' + mailResultText_(after, res));
      invalidate_();
    });
    if (entry) after.logs = [entry].concat(after.logs || []);   // 読み直さずにスナップショットへ反映
  }
  return { result: { id: saved.notice.id, mailed: mailed }, snapshot: buildSnapshot_(after, resolveUser_(after)) };
}

/** メール送信結果の説明（履歴用）「送信 3園（東江・…）／送信できず 2園（沓掛：メール未登録、…）」 */
function mailResultText_(db, res) {
  var REASON = { noEmail: 'メール未登録', quota: '送信上限', failed: '送信失敗' };
  var t = '送信 ' + res.sent.length + '園' + (res.sent.length ? '（' + nurseryNames_(db, res.sent) + '）' : '');
  if (res.skipped.length) {
    t += '／送信できず ' + res.skipped.length + '園（' + res.skipped.map(function (id) {
      var n = findNursery_(db, id);
      return (n ? n.short : id) + '：' + (REASON[(res.reasons || {})[id]] || 'メール未登録など');
    }).join('、') + '）';
  }
  return t;
}

/** 連絡の編集で変わった点（履歴用） */
function noticeChanges_(db, old, n) {
  var parts = [];
  function dl(x) { return x.deadline ? jpDate_(x.deadline) + (x.deadlineTime ? ' ' + x.deadlineTime : '') : 'なし'; }
  function tg(x) { return x.targets && x.targets.length ? nurseryNames_(db, x.targets) : '全園'; }
  if (old.title !== n.title) parts.push('タイトル');
  if (old.body !== n.body) parts.push('本文');
  if (dl(old) !== dl(n)) parts.push('期限 ' + dl(old) + '→' + dl(n));
  if (JSON.stringify(old.targets) !== JSON.stringify(n.targets)) parts.push('対象 ' + tg(old) + '→' + tg(n));
  if (old.responseType !== n.responseType) parts.push('応答方法 ' + RESPONSE_TYPE_LABEL[old.responseType] + '→' + RESPONSE_TYPE_LABEL[n.responseType]);
  if (JSON.stringify(old.fields) !== JSON.stringify(n.fields)) {
    parts.push(old.fields.length !== n.fields.length ? 'フォーム項目 ' + old.fields.length + '→' + n.fields.length + '個' : 'フォーム項目の内容');
  }
  if (old.importance !== n.importance) parts.push('重要度 ' + IMPORTANCE_LABEL[old.importance] + '→' + IMPORTANCE_LABEL[n.importance]);
  if (old.category !== n.category) parts.push('カテゴリ');
  if (JSON.stringify(old.attachments) !== JSON.stringify(n.attachments)) parts.push('添付');
  if (old.shareResponses !== n.shareResponses) parts.push('回答の公開 ' + (n.shareResponses ? 'する' : 'しない'));
  if (old.pinned !== n.pinned) parts.push('ピン留め ' + (n.pinned ? 'する' : 'しない'));
  if (old.memo !== n.memo) parts.push('管理メモ');
  return truncate_(parts.join('、'), 300);
}

function validateFieldsInput_(arr, responseType) {
  if (arr === undefined || arr === null) arr = [];
  if (!Array.isArray(arr)) throw userError_('提出フォームの形式が正しくありません。');
  if (responseType !== 'submit') return [];
  if (arr.length > LIMIT.fields) throw userError_('提出フォームの項目は' + LIMIT.fields + '個までです。');
  var ids = {};
  return arr.map(function (f, i) {
    var no = '提出フォームの' + (i + 1) + '番目の項目';
    requireKeys_(f, ['id', 'type', 'label', 'required', 'options', 'help'], no);
    if (typeof f.id !== 'string' || !RE.fieldId.test(f.id)) throw userError_(no + 'のIDが正しくありません（半角英小文字・数字・_ で24文字以内）。');
    if (ids[f.id]) throw userError_(no + 'のIDが重複しています。');
    ids[f.id] = true;
    var type = vEnum_(f.type, ENUM.fieldType, no + 'の種類');
    var label = vStr_(f.label, no + 'の名前', { max: LIMIT.fieldLabel, required: true });
    var options = [];
    var choice = type === 'select' || type === 'radio' || type === 'checkbox';
    if (choice) {
      if (!Array.isArray(f.options)) throw userError_('「' + label + '」の選択肢を入力してください。');
      f.options.forEach(function (o) {
        var v = vStr_(o, '「' + label + '」の選択肢', { max: LIMIT.fieldOption, allowNumber: true });
        if (!v) return;
        if (options.indexOf(v) >= 0) throw userError_('「' + label + '」の選択肢「' + v + '」が重複しています。');
        options.push(v);
      });
      if (!options.length) throw userError_('「' + label + '」の選択肢を1つ以上入力してください。');
      if (options.length > LIMIT.fieldOptions) throw userError_('「' + label + '」の選択肢は' + LIMIT.fieldOptions + '個までです。');
    } else if (f.options !== undefined && f.options !== null && !Array.isArray(f.options)) {
      throw userError_('「' + label + '」の選択肢の形式が正しくありません。');
    }
    return {
      id: f.id,
      type: type,
      label: label,
      required: vBool_(f.required, '「' + label + '」の必須', false),
      options: options,
      help: vStr_(f.help, '「' + label + '」の説明', { max: LIMIT.fieldHelp })
    };
  });
}

function validateAttachmentsInput_(arr) {
  if (arr === undefined || arr === null) return [];
  if (!Array.isArray(arr)) throw userError_('添付の形式が正しくありません。');
  if (arr.length > LIMIT.attachments) throw userError_('添付は' + LIMIT.attachments + '件までです。');
  return arr.map(function (a, i) {
    var no = (i + 1) + '番目の添付';
    requireKeys_(a, ['kind', 'name', 'url', 'mime', 'fileId', 'size'], no);
    var o = {
      kind: vEnum_(a.kind, ENUM.attachmentKind, no + 'の種類'),
      name: vStr_(a.name, no + 'の名前', { max: LIMIT.attachmentName, required: true }),
      url: vHttpsUrl_(a.url, no + 'のURL', true)
    };
    if (a.mime !== undefined && a.mime !== null && a.mime !== '') o.mime = vStr_(a.mime, no + 'の種類', { max: 100 });
    if (a.fileId !== undefined && a.fileId !== null && a.fileId !== '') {
      if (typeof a.fileId !== 'string' || !RE.fileId.test(a.fileId)) throw userError_(no + 'のファイルIDが正しくありません。');
      o.fileId = a.fileId;
    }
    if (a.size !== undefined && a.size !== null) {
      if (typeof a.size !== 'number' || !isFinite(a.size) || a.size < 0) throw userError_(no + 'のサイズが正しくありません。');
      o.size = Math.floor(a.size);
    }
    return o;
  });
}

function validateTargetsInput_(arr) {
  if (arr === undefined || arr === null) return [];
  if (!Array.isArray(arr) || arr.length > 200) throw userError_('対象園の形式が正しくありません。');
  var out = [];
  arr.forEach(function (t) {
    vNurseryId_(t);
    if (out.indexOf(t) < 0) out.push(t);
  });
  return out;
}

/** 連絡シートから id の行を探す */
function findNoticeRow_(sh, id) {
  var t = readTableRaw_(sh, SHEET.NOTICES);
  for (var i = 0; i < t.rows.length; i++) {
    if (String(t.rows[i].obj.id).trim() === id) return t.rows[i];
  }
  return null;
}

/**
 * 公開状態の変更（下書き・公開・アーカイブ）
 * @param {{id, version, status}} p
 */
function setNoticeStatus(p) {
  beginRequest_();
  requireKeys_(p, ['id', 'version', 'status']);
  requireAdmin_(loadDb_());
  var id = vNoticeId_(p.id);
  var version = vVersion_(p.version);
  var status = vEnum_(p.status, ENUM.status, '公開状態');

  withLock_(function () {
    var db = loadDb_({ fresh: true });
    var user = requireAdmin_(db);
    var old = findNotice_(db, id);
    if (!old) throw userError_(MSG.noticeNotFound);
    if (old.version !== version) throw userError_(MSG.conflict);
    if (old.status === status) return;
    if (status === 'published' && old.responseType !== 'none' && !effectiveTargetIds_(db, old).length) {
      throw userError_('対象の園（有効な園）がないため公開できません。');
    }
    var now = nowIso_();
    var sh = sheet_(SHEET.NOTICES);
    var row = noticeRow_(sh, id);
    if (!row) throw userError_(MSG.noticeNotFound);
    updateRow_(sh, SHEET.NOTICES, row.rowNum, {
      status: status,
      version: old.version + 1,
      updatedAt: now,
      updatedBy: user.email,
      publishedAt: old.publishedAt || (status === 'published' ? now : '')
    }, row.raw);
    var label = { draft: '下書きに戻しました', published: '公開しました', archived: 'アーカイブしました（受付終了）' }[status];
    if (old.status === 'archived' && status === 'published') label = '再公開しました（受付を再開）';
    if (old.status === 'archived' && status === 'draft') label = 'アーカイブから下書きに戻しました';
    if (status === 'archived') {
      var returned = db.responses.filter(function (r) { return r.noticeId === id && r.state === 'returned'; }).length;
      if (returned) label += '。差し戻し中の園が ' + returned + '園あります（再提出できなくなります）';
    }
    var action = { draft: 'notice.draft', published: 'notice.publish', archived: 'notice.archive' }[status];
    appendLog_(user, action, id, '', '「' + truncate_(old.title, 80) + '」を' + label);
    invalidate_();
  });
  return { result: {}, snapshot: freshSnapshot_() };
}

/**
 * 連絡の削除（その連絡の報告もすべて削除）
 * @param {{id, version}} p
 */
function deleteNotice(p) {
  beginRequest_();
  requireKeys_(p, ['id', 'version']);
  requireAdmin_(loadDb_());
  var id = vNoticeId_(p.id);
  var version = vVersion_(p.version);

  withLock_(function () {
    var db = loadDb_({ fresh: true });
    var user = requireAdmin_(db);
    var old = findNotice_(db, id);
    if (!old) throw userError_(MSG.noticeNotFound);
    if (old.version !== version) throw userError_(MSG.conflict);
    var n = deleteNoticesAndResponses_([id]);
    appendLog_(user, 'notice.delete', id, '', '「' + truncate_(old.title, 80) + '」を削除しました（報告 ' + n.responses + '件も削除' +
      (n.trashed ? '・提出ファイルと添付 ' + n.trashed + '件をゴミ箱へ移動' : '') + '）');
    invalidate_();
  });
  return { result: {}, snapshot: freshSnapshot_() };
}

/**
 * 指定した連絡の行と、その報告の行を削除（ロック内で呼ぶ）。
 * 提出ファイル/<noticeId>/ フォルダ（提出済み・差し替え前・提出しなかったファイル）と、
 * ほかの連絡が使っていない本部添付もゴミ箱へ移す（30日間は Drive のゴミ箱から戻せる）。
 */
function deleteNoticesAndResponses_(ids) {
  var set = {};
  ids.forEach(function (x) { set[x] = true; });
  var shN = sheet_(SHEET.NOTICES);
  var tN = readTableRaw_(shN, SHEET.NOTICES);
  var nRows = [], dropAttach = {}, keepAttach = {};
  tN.rows.forEach(function (r) {
    var nid = String(r.obj.id).trim();
    var atts = Array.isArray(r.obj.attachments) ? r.obj.attachments : [];
    atts.forEach(function (a) {
      if (!a || typeof a.fileId !== 'string' || !RE.fileId.test(a.fileId)) return;
      if (set[nid]) dropAttach[a.fileId] = true; else keepAttach[a.fileId] = true;   // 複製した連絡は同じ添付を使う
    });
    if (set[nid]) nRows.push(r.rowNum);
  });
  deleteRowNums_(shN, nRows);
  var shR = sheet_(SHEET.RESPONSES);
  var rRows = readTableRaw_(shR, SHEET.RESPONSES).rows.filter(function (r) { return set[String(r.obj.noticeId).trim()]; })
    .map(function (r) { return r.rowNum; });
  deleteRowNums_(shR, rRows);
  STATE_.rows = null;

  var trashed = 0;
  var ids2 = null;
  try { ids2 = ensureSetup_(); } catch (e) { ids2 = null; }
  if (ids2) {
    ids.forEach(function (nid) {
      try {
        var it = DriveApp.getFolderById(ids2.uploadId).getFoldersByName(nid);
        while (it.hasNext()) {
          var folder = it.next();
          var files = folder.getFiles ? folder.getFiles() : null;
          while (files && files.hasNext()) { files.next(); trashed++; }
          folder.setTrashed(true);
        }
      } catch (e) { /* 無視（既に削除済みなど） */ }
    });
    Object.keys(dropAttach).forEach(function (fid) {
      if (keepAttach[fid]) return;
      try {
        var f = DriveApp.getFileById(fid);
        if (f.isTrashed && f.isTrashed()) return;
        // 本部添付フォルダの中のファイルだけ（管理者が別のファイルの ID を指定していても消さない）
        var parents = f.getParents();
        var inFolder = false;
        while (parents.hasNext()) { if (parents.next().getId() === ids2.attachId) { inFolder = true; break; } }
        if (inFolder) { f.setTrashed(true); trashed++; }
      } catch (e) { /* 無視 */ }
    });
  }
  return { notices: nRows.length, responses: rRows.length, trashed: trashed };
}

/* =====================================================================
 * 19. 公開 API：報告の確認・差し戻し（管理者）
 * ===================================================================== */

/**
 * @param {{noticeId, nurseryId, action:'approve'|'unapprove'|'return', reason?, version?, notify?}} p
 *   version: 本部が画面で見ていた報告の版（違えば、園がその後に内容を変えたのでエラー）
 *   notify:  差し戻しを園にメールで知らせる（既定 true）
 */
function reviewResponse(p) {
  beginRequest_();
  requireKeys_(p, ['noticeId', 'nurseryId', 'action', 'reason', 'version', 'notify']);
  requireAdmin_(loadDb_());
  var noticeId = vNoticeId_(p.noticeId);
  var nurseryId = vNurseryId_(p.nurseryId);
  var action = vEnum_(p.action, ['approve', 'unapprove', 'return'], '操作');
  var reason = vStr_(p.reason, '差し戻しの理由', { max: LIMIT.returnReason, required: action === 'return' });
  var expected = p.version === undefined || p.version === null ? null : vVersion_(p.version);
  var notify = vBool_(p.notify, 'メール通知', true);

  var res = withLock_(function () {
    var db = loadDb_({ fresh: true });
    var user = requireAdmin_(db);
    var notice = findNotice_(db, noticeId);
    if (!notice) throw userError_(MSG.noticeNotFound);
    var nursery = findNursery_(db, nurseryId);
    if (!nursery) throw userError_('園の指定が正しくありません。');
    var r = findResponse_(db, noticeId, nurseryId);
    var sh = sheet_(SHEET.RESPONSES);
    var row = r ? responseRow_(sh, noticeId, nurseryId) : null;
    if (!r || !row) throw userError_(nursery.name + 'はまだ報告していません。');
    // 本部が見ていた内容のあとに園が再提出・修正していたら、見ていない内容を承認・差し戻ししない
    if (expected !== null && r.version !== expected) {
      throw userError_(nursery.name + 'が内容を更新しました。右上の更新ボタン（⟳）で最新の内容を表示してから、もう一度確認してください。');
    }
    var now = nowIso_();
    var upd = { version: r.version + 1 };
    var detail;
    var mail = null;
    if (action === 'approve') {
      if (r.state !== 'done') throw userError_('完了・提出済みの報告だけ「本部確認済み」にできます。');
      upd.reviewed = true; upd.reviewedAt = now; upd.reviewedBy = user.email;
      detail = '本部確認済みにしました';
    } else if (action === 'unapprove') {
      if (!r.reviewed) return { changed: false };   // もともと未確認なら何もしない（版・履歴も変えない）
      upd.reviewed = false; upd.reviewedAt = ''; upd.reviewedBy = '';
      detail = '本部確認を取り消しました';
    } else {
      // 差し戻しは受付中（公開中）の連絡だけ。受付終了後に差し戻すと、園は再提出できないまま「差し戻し」が残る
      if (notice.status !== 'published') {
        throw userError_('受付を終了した（または非公開の）連絡は差し戻せません。差し戻す場合は先に再公開してください。');
      }
      if (r.state === 'pending') throw userError_(nursery.name + 'はまだ報告していません。');
      if (!nursery.active || effectiveTargetIds_(db, notice).indexOf(nurseryId) < 0) {
        throw userError_(nursery.name + 'はこの連絡の対象ではないため、差し戻せません。');
      }
      upd.state = 'returned'; upd.returnReason = reason;
      upd.reviewed = false; upd.reviewedAt = now; upd.reviewedBy = user.email;
      // 状態が変わるので更新日時も進める（園の画面の「差し戻し 12/1 09:15」は差し戻した日時を示す）
      upd.updatedAt = now; upd.updatedBy = user.email;
      detail = '差し戻しました（理由：' + truncate_(reason, 150) + '）';
    }
    updateRow_(sh, SHEET.RESPONSES, row.rowNum, upd, row.raw);
    // 差し戻しは園にメールでも知らせる（毎朝のまとめは期限の近い連絡だけのため、気づかれないことがある）
    if (action === 'return' && notify) {
      mail = sendNoticeMails_(db, notice, 'return', reason, [nurseryId]);
      detail += mail.sent.length ? '（メールで通知しました）'
        : (mail.reasons[nurseryId] === 'noEmail' ? '（メール未登録のため通知していません）' : '（メールを送れませんでした）');
    }
    appendLog_(user, 'response.' + action, noticeId, nurseryId, '「' + truncate_(notice.title, 60) + '」' + nursery.name + '：' + detail);
    invalidate_();
    return { changed: true, mailed: mail ? mail.sent.length : 0 };
  });
  var result = {};
  if (action === 'return') result.mailed = res.mailed || 0;
  return { result: result, snapshot: freshSnapshot_() };
}

/** 複数行をまとめて更新（ヘッダーは1回だけ読む。連続した行は1回の setValues で書く） */
function updateRowsBatch_(sh, name, updates) {
  if (!updates.length) return;
  var header = headerOf_(sh, name, true);
  var list = updates.slice().sort(function (a, b) { return a.rowNum - b.rowNum; });
  var i = 0;
  while (i < list.length) {
    var j = i;
    while (j + 1 < list.length && list[j + 1].rowNum === list[j].rowNum + 1) j++;
    var rows = [];
    for (var k = i; k <= j; k++) rows.push(rowFromObj_(header, name, list[k].obj, list[k].raw));
    applyTextFormat_(sh, header, name, list[i].rowNum, rows.length);
    sh.getRange(list[i].rowNum, 1, rows.length, header.length).setValues(rows);
    i = j + 1;
  }
}

/* =====================================================================
 * 20. メール（§5.5）
 * ===================================================================== */

function noticeLink_(db, notice) {
  var base = appUrl_(db.settings);
  return base ? base + '?notice=' + encodeURIComponent(notice.id) : '';
}

function remainingQuota_() {
  try { return MailApp.getRemainingDailyQuota(); } catch (e) { return 0; }
}

/** メールで園にお願いすること（応答方法の名前ではなく、押すボタンまで書く） */
var MAIL_ASK = Object.freeze({
  none: 'ご対応は不要です（お知らせのみ）',
  ack: '内容をご確認のうえ、掲示板の「確認しました」ボタンを押してください',
  task: '対応が済みましたら、掲示板の「完了を報告」ボタンを押してください',
  submit: '掲示板のフォームに入力し、「提出する」ボタンを押してください'
});

/**
 * 連絡のお知らせ／更新／リマインド／差し戻しのメール文面
 * kind: 'publish' | 'update' | 'remind' | 'return'
 * message: remind のときは本部からのメッセージ、return のときは差し戻しの理由
 */
function buildNoticeMail_(db, notice, nursery, kind, message) {
  var s = db.settings;
  var link = noticeLink_(db, notice);
  var urgent = notice.importance === 'urgent' ? '【至急】' : '';
  var subject, lead;
  if (kind === 'remind') {
    subject = '【本部掲示板・リマインド】' + notice.title;
    lead = '以下の連絡について、まだ報告が完了していません。お手数ですが、ご対応をお願いします。';
  } else if (kind === 'update') {
    subject = '【本部掲示板・更新】' + urgent + notice.title;
    lead = '以下の連絡の内容が更新されました（期限など）。変更点をご確認ください。';
  } else if (kind === 'return') {
    subject = '【本部掲示板・差し戻し】' + notice.title;
    lead = '本部から報告が差し戻されました。理由をご確認のうえ、内容を直して、もう一度ご報告ください。';
  } else {
    subject = '【本部掲示板】' + urgent + notice.title;
    lead = '本部から新しい連絡が届きました。内容をご確認ください。';
  }
  var note = '';
  if (kind === 'update' && notice.responseType !== 'none' && stateOf_(db, notice.id, nursery.id) === 'done') {
    note = '※すでに報告済みの園は、内容に変更がなければ、あらためてのご対応は不要です。';
  }
  var msgLabel = kind === 'return' ? '差し戻しの理由' : '本部からのメッセージ';
  var ask = kind === 'return'
    ? '掲示板で内容を直し、もう一度「' + (notice.responseType === 'submit' ? '提出する' : notice.responseType === 'ack' ? '確認しました' : '完了を報告') + '」ボタンを押してください'
    : MAIL_ASK[notice.responseType];
  var truncated = charLen_(notice.body) > 300;
  var excerpt = truncate_(notice.body, 300);
  var lines = [
    nursery.name + ' 園長様',
    '',
    lead,
    ''
  ];
  if (message) lines.push('【' + msgLabel + '】', message, '');
  lines.push('■ 連絡：' + notice.title);
  if (notice.importance !== 'normal') lines.push('■ 重要度：' + IMPORTANCE_LABEL[notice.importance]);
  lines.push('■ 期限：' + (notice.deadline ? deadlineText_(notice) : 'なし'));
  lines.push('■ お願いしたいこと：' + ask);
  if (excerpt) lines.push(truncated ? '■ 内容（はじめの部分）：' : '■ 内容：', excerpt + (truncated ? '（続きは掲示板でご覧ください）' : ''));
  if (note) lines.push('', note);
  lines.push('');
  if (link) lines.push('▼ 掲示板で開く', link);
  if (s.portalUrl) lines.push('▼ 園長ポータル', s.portalUrl);
  lines.push('', '--', (s.orgName ? s.orgName + ' ' : '') + '本部', '※このメールは「' + s.boardTitle + '」から自動送信しています。');
  var body = lines.join('\n');

  var h = [];
  h.push('<div style="font-family:\'Noto Sans JP\',\'Hiragino Sans\',\'Yu Gothic\',sans-serif;font-size:14px;line-height:1.7;color:#1f1f1f;max-width:640px">');
  h.push('<p>' + escapeHtml_(nursery.name) + ' 園長様</p>');
  h.push('<p>' + escapeHtml_(lead) + '</p>');
  if (message) {
    h.push('<div style="background:#fff4e5;border-left:4px solid #8a4a00;padding:8px 12px;margin:12px 0;white-space:pre-wrap">' +
      '<b>' + escapeHtml_(msgLabel) + '</b><br>' + escapeHtml_(message) + '</div>');
  }
  h.push('<div style="border:1px solid #c4c7c5;border-radius:12px;padding:12px 16px;margin:12px 0">');
  if (notice.importance === 'urgent') h.push('<span style="background:#f9dedc;color:#410e0b;border-radius:8px;padding:2px 8px;font-size:12px;font-weight:bold">至急</span> ');
  else if (notice.importance === 'important') h.push('<span style="background:#ffe0b2;color:#2d1600;border-radius:8px;padding:2px 8px;font-size:12px;font-weight:bold">重要</span> ');
  h.push('<div style="font-size:18px;font-weight:bold;margin:4px 0 8px">' + escapeHtml_(notice.title) + '</div>');
  h.push('<div>期限：<b>' + escapeHtml_(notice.deadline ? deadlineText_(notice) : 'なし') + '</b></div>');
  h.push('<div>お願いしたいこと：<b>' + escapeHtml_(ask) + '</b></div>');
  if (excerpt) {
    h.push('<div style="white-space:pre-wrap;color:#444746;margin-top:8px">' + escapeHtml_(excerpt) +
      (truncated ? '<br><span style="color:#747775">（続きは掲示板でご覧ください）</span>' : '') + '</div>');
  }
  h.push('</div>');
  if (note) h.push('<p style="color:#444746">' + escapeHtml_(note) + '</p>');
  if (link) {
    h.push('<p><a href="' + escapeHtml_(link) + '" style="display:inline-block;background:#0b57d0;color:#fff;text-decoration:none;border-radius:20px;padding:8px 20px">掲示板で開く</a></p>');
  }
  if (s.portalUrl) h.push('<p><a href="' + escapeHtml_(s.portalUrl) + '">園長ポータルを開く</a></p>');
  h.push('<p style="color:#747775;font-size:12px">' + escapeHtml_((s.orgName ? s.orgName + ' ' : '') + '本部') +
    '<br>※このメールは「' + escapeHtml_(s.boardTitle) + '」から自動送信しています。</p>');
  h.push('</div>');
  return { subject: subject, body: body, htmlBody: h.join('') };
}

/**
 * 対象園にメールを送る（園ごとに1通。宛先＝その園の登録メール全員）
 * @return {{sent: string[], skipped: string[], reasons: Object<string,string>}} 園ID。reasons[id] = 'noEmail'|'quota'|'failed'
 */
function sendNoticeMails_(db, notice, kind, message, nurseryIds) {
  var ids = nurseryIds || effectiveTargetIds_(db, notice);
  var sent = [], skipped = [], reasons = {};
  ids.forEach(function (id) {
    var nursery = findNursery_(db, id);
    if (!nursery || !nursery.emails.length) { skipped.push(id); reasons[id] = 'noEmail'; return; }
    if (remainingQuota_() < nursery.emails.length) { skipped.push(id); reasons[id] = 'quota'; return; }
    try {
      var m = buildNoticeMail_(db, notice, nursery, kind, message);
      MailApp.sendEmail({
        to: nursery.emails.join(','),
        subject: m.subject,
        body: m.body,
        htmlBody: m.htmlBody,
        name: db.settings.boardTitle || '本部掲示板'
      });
      sent.push(id);
    } catch (e) {
      try { console.error('メール送信に失敗（' + id + '）: ' + e); } catch (e2) { /* 無視 */ }
      skipped.push(id);
      reasons[id] = 'failed';
    }
  });
  return { sent: sent, skipped: skipped, reasons: reasons };
}

function nurseryNames_(db, ids) {
  return ids.map(function (id) { var n = findNursery_(db, id); return n ? n.short : id; }).join('・');
}

/* =====================================================================
 * 21. 公開 API：リマインド（管理者）
 * ===================================================================== */

/**
 * @param {{noticeId, nurseryIds?: string[], message?: string}} p
 * @return {{result:{sent:string[], skipped:string[]}, snapshot}}
 */
function sendReminder(p) {
  beginRequest_();
  requireKeys_(p, ['noticeId', 'nurseryIds', 'message']);
  requireAdmin_(loadDb_());
  var noticeId = vNoticeId_(p.noticeId);
  var message = vStr_(p.message, 'メッセージ', { max: LIMIT.reminderMessage });
  var requested = null;
  if (p.nurseryIds !== undefined && p.nurseryIds !== null) requested = validateTargetsInput_(p.nurseryIds);

  var db = loadDb_({ fresh: true });
  var user = requireAdmin_(db);
  var notice = findNotice_(db, noticeId);
  if (!notice || notice.status === 'draft') throw userError_(MSG.noticeNotFound);
  if (notice.status !== 'published') throw userError_('公開中の連絡だけリマインドできます。');
  if (notice.responseType === 'none') throw userError_('報告不要のお知らせはリマインドできません。');
  var targets = effectiveTargetIds_(db, notice);
  var ids;
  if (requested) {
    requested.forEach(function (id) {
      if (targets.indexOf(id) < 0) throw userError_('対象外の園が含まれています。');
    });
    ids = targets.filter(function (id) { return requested.indexOf(id) >= 0; });
  } else {
    ids = targets.filter(function (id) { return stateOf_(db, noticeId, id) !== 'done'; });
  }

  // 二重送信の防止：同じ連絡・同じ園へのリマインドを短い間に繰り返さない
  // （記録の書き込みが混雑で失敗しても、メールは送信済み。押し直しで全園にもう一度届かないように）
  var cache = scriptCache_();
  var dedupeKey = 'remind_' + noticeId + '_' + ids.join('.');
  if (ids.length && cache) {
    var recent = null;
    try { recent = cache.get(dedupeKey); } catch (e) { recent = null; }
    if (recent) throw userError_('このリマインドは送信したばかりです。1分ほど待ってからお試しください。');
  }

  var res = ids.length ? sendNoticeMails_(db, notice, 'remind', message, ids) : { sent: [], skipped: [], reasons: {} };
  if (res.sent.length && cache) { try { cache.put(dedupeKey, '1', 60); } catch (e) { /* 無視 */ } }

  if (ids.length) {
    // メールは送信済みなので、記録（最終リマインド日時・履歴）は混雑していたらあきらめて成功として返す
    withLockBestEffort_(function () {
      if (res.sent.length) {
        var sh = sheet_(SHEET.NOTICES);
        var row = findNoticeRow_(sh, noticeId);
        if (row) updateRow_(sh, SHEET.NOTICES, row.rowNum, { lastRemindedAt: nowIso_() }, row.raw);   // 版番号は変えない
      }
      var detail = '「' + truncate_(notice.title, 60) + '」のリマインド：' + mailResultText_(db, res) +
        (message ? ' メッセージ：' + truncate_(message, 100) : '');
      appendLog_(user, 'remind.send', noticeId, '', detail);
      invalidate_();
    });
  }
  return { result: { sent: res.sent, skipped: res.skipped }, snapshot: freshSnapshot_() };
}

/* =====================================================================
 * 22. 公開 API：設定（管理者）
 * ===================================================================== */

/**
 * @param {{settings?:Object, nurseries?:Object[], admins?:string[]}} p
 */
function saveSettings(p) {
  beginRequest_();
  requireKeys_(p, ['settings', 'nurseries', 'admins']);
  requireAdmin_(loadDb_());

  // --- 動作設定 ---
  var s = null;
  if (p.settings !== undefined && p.settings !== null) {
    var si = requireKeys_(p.settings, ['boardTitle', 'orgName', 'portalUrl', 'webAppUrl', 'allowNurserySelect', 'categories',
      'notifyDefault', 'autoRemind', 'remindHour', 'maxFileMb'], '設定');
    s = {};
    if (has_(si, 'boardTitle')) s.boardTitle = vStr_(si.boardTitle, 'タイトル', { max: LIMIT.boardTitle, required: true });
    if (has_(si, 'orgName')) s.orgName = vStr_(si.orgName, '法人名', { max: LIMIT.orgName });
    if (has_(si, 'portalUrl')) s.portalUrl = vHttpsUrl_(si.portalUrl, '園長ポータルのURL', false);
    if (has_(si, 'webAppUrl')) {
      var wu = vStr_(si.webAppUrl, 'ウェブアプリのURL', { max: LIMIT.url }).replace(/[?#].*$/, '');
      if (wu && !RE.webAppUrl.test(wu)) {
        throw userError_('ウェブアプリのURLは「https://script.google.com/…/exec」の形で入力してください（「デプロイを管理」に表示される URL。末尾が /dev の URL は使えません）。');
      }
      s.webAppUrl = wu;
    }
    if (has_(si, 'allowNurserySelect')) s.allowNurserySelect = vBool_(si.allowNurserySelect, '未登録アカウントの報告', false);
    if (has_(si, 'notifyDefault')) s.notifyDefault = vBool_(si.notifyDefault, 'メール通知の初期値', true);
    if (has_(si, 'autoRemind')) s.autoRemind = vBool_(si.autoRemind, '自動リマインド', false);
    if (has_(si, 'remindHour')) s.remindHour = vInt_(si.remindHour, 'リマインドの時刻', 0, 23);
    if (has_(si, 'maxFileMb')) s.maxFileMb = vInt_(si.maxFileMb, 'ファイルの最大サイズ（MB）', 1, MAX_FILE_MB);
    if (has_(si, 'categories')) {
      var cats = Array.isArray(si.categories) ? si.categories : typeof si.categories === 'string' ? splitList_(si.categories) : null;
      if (!cats) throw userError_('カテゴリの形式が正しくありません。');
      var outCats = [];
      cats.forEach(function (c) {
        var v = vStr_(c, 'カテゴリ', { max: LIMIT.category });
        if (!v) return;
        if (/[,、，]/.test(v)) throw userError_('カテゴリ名にカンマは使えません（' + v + '）。');
        if (outCats.indexOf(v) >= 0) throw userError_('カテゴリ「' + v + '」が重複しています。');
        outCats.push(v);
      });
      if (!outCats.length) throw userError_('カテゴリを1つ以上設定してください。');
      if (outCats.length > LIMIT.categories) throw userError_('カテゴリは' + LIMIT.categories + '個までです。');
      s.categories = outCats;
    }
  }

  // --- 園 ---
  var nurseriesIn = null;
  if (p.nurseries !== undefined && p.nurseries !== null) {
    if (!Array.isArray(p.nurseries) || p.nurseries.length > 50) throw userError_('園の設定の形式が正しくありません。');
    var seenIds = {};
    var seenEmails = {};
    nurseriesIn = p.nurseries.map(function (n, i) {
      var no = (i + 1) + '番目の園';
      requireKeys_(n, ['id', 'name', 'short', 'mark', 'color', 'emails', 'active', 'order'], no);
      var id = '';
      if (n.id !== undefined && n.id !== null && n.id !== '') {
        id = vNurseryId_(n.id);
        if (seenIds[id]) throw userError_('園のIDが重複しています（' + id + '）。');
        seenIds[id] = true;
      }
      var name = vStr_(n.name, no + 'の名前', { max: LIMIT.nurseryName, required: true });
      var label = '「' + name + '」';
      var emailsRaw = n.emails === undefined || n.emails === null ? [] : n.emails;
      var list = Array.isArray(emailsRaw) ? emailsRaw : typeof emailsRaw === 'string' ? splitList_(emailsRaw.replace(/\s+/g, '\n')) : null;
      if (!list) throw userError_(label + 'のメールアドレスの形式が正しくありません。');
      var emails = [];
      list.forEach(function (e) {
        if (typeof e !== 'string') throw userError_(label + 'のメールアドレスの形式が正しくありません。');
        var v = normEmail_(e);
        if (!v) return;
        if (!RE.email.test(v)) throw userError_(label + 'のメールアドレス「' + truncate_(v, 60) + '」の形式が正しくありません。');
        if (!isOrgEmail_(v)) {
          throw userError_(label + 'のメールアドレス「' + truncate_(v, 60) + '」は ' + orgDomainText_() + ' のアドレスではありません。' + orgDomainText_() + ' のメールアドレスを入力してください。');
        }
        if (emails.indexOf(v) < 0) emails.push(v);
      });
      if (emails.length > LIMIT.emailsPerNursery) throw userError_(label + 'のメールアドレスは' + LIMIT.emailsPerNursery + '件までです。');
      emails.forEach(function (e) {
        if (seenEmails[e]) throw userError_('メールアドレス「' + e + '」が複数の園（' + seenEmails[e] + '・' + name + '）に登録されています。');
        seenEmails[e] = name;
      });
      return {
        id: id,
        name: name,
        short: vStr_(n.short, label + 'の略称', { max: LIMIT.nurseryShort, required: true }),
        mark: vStr_(n.mark, label + 'のマーク', { max: LIMIT.nurseryMark, required: true }),
        color: vEnum_(n.color, PALETTE.slice(), label + 'の色'),
        emails: emails,
        active: vBool_(n.active, label + 'の有効', true),
        order: n.order === undefined || n.order === null ? i + 1 : vInt_(n.order, label + 'の並び順', -9999, 9999)
      };
    });
  }

  // --- 管理者 ---
  var adminsIn = null;
  if (p.admins !== undefined && p.admins !== null) {
    if (!Array.isArray(p.admins) || p.admins.length > LIMIT.admins * 2) throw userError_('管理者の形式が正しくありません。');
    var boot = BOOTSTRAP_ADMINS.map(normEmail_);
    adminsIn = [];
    p.admins.forEach(function (e) {
      if (typeof e !== 'string') throw userError_('管理者のメールアドレスの形式が正しくありません。');
      var v = normEmail_(e);
      if (!v) return;
      if (!RE.email.test(v)) throw userError_('管理者のメールアドレス「' + truncate_(v, 60) + '」の形式が正しくありません。');
      if (boot.indexOf(v) >= 0) return;   // コードで固定の管理者は設定に保存しない
      if (!isOrgEmail_(v)) {
        throw userError_('管理者のメールアドレス「' + truncate_(v, 60) + '」は ' + orgDomainText_() + ' のアドレスではありません。' + orgDomainText_() + ' のメールアドレスを入力してください。');
      }
      if (adminsIn.indexOf(v) < 0) adminsIn.push(v);
    });
    if (adminsIn.length > LIMIT.admins) throw userError_('管理者は' + LIMIT.admins + '名までです。');
  }

  var triggerNote = '', triggerFailed = false;
  withLock_(function () {
    var db = loadDb_({ fresh: true });
    var user = requireAdmin_(db);
    var changes = [];
    var adminDiff = { added: [], removed: [] };

    // 自分が管理者でなくなる変更は保存しない（ロックアウト防止）
    if (adminsIn) {
      var after = BOOTSTRAP_ADMINS.map(normEmail_).concat(adminsIn);
      if (after.indexOf(user.email) < 0) {
        throw userError_('この変更を保存すると、あなた（' + user.email + '）が管理者でなくなります。自分のメールアドレスは管理者に残してください。');
      }
    }

    // --- 園 ---
    if (nurseriesIn) {
      var existingById = {};
      db.nurseries.forEach(function (n) { existingById[n.id] = n; });
      // 送られなかった既存の園はそのまま。メール重複は既存の園とも確認する
      var finalList = db.nurseries.filter(function (n) {
        return !nurseriesIn.some(function (x) { return x.id === n.id; });
      }).concat(nurseriesIn);
      var emailOwner = {};
      finalList.forEach(function (n, idx) {
        var key = n.id || ('#' + idx);
        n.emails.forEach(function (e) {
          if (emailOwner[e] && emailOwner[e] !== key) throw userError_('メールアドレス「' + e + '」が複数の園に登録されています。');
          emailOwner[e] = key;
        });
      });
      if (!finalList.some(function (n) { return n.active; })) throw userError_('有効な園を1つ以上残してください。');
      nurseriesIn.forEach(function (n) {
        if (n.id && !existingById[n.id]) throw userError_('園「' + n.name + '」が見つかりません。画面を更新してください。');
      });

      var sh = sheet_(SHEET.NURSERIES);
      var table = readTableRaw_(sh, SHEET.NURSERIES);
      var rowById = {};
      table.rows.forEach(function (r) { var k = String(r.obj.id).trim(); if (!rowById[k]) rowById[k] = r; });
      var maxNum = 0;
      db.nurseries.forEach(function (n) { var m = /^n(\d+)$/.exec(n.id); if (m) maxNum = Math.max(maxNum, +m[1]); });
      var updates = [], appends = [];
      var addedAt = nowIso_();
      nurseriesIn.forEach(function (n) {
        var obj = { name: n.name, short: n.short, mark: n.mark, color: n.color, emails: n.emails.join(','), active: n.active, order: n.order };
        if (n.id && rowById[n.id]) {
          obj.id = n.id;
          updates.push({ rowNum: rowById[n.id].rowNum, obj: obj, raw: rowById[n.id].raw });
        } else {
          maxNum++;
          obj.id = 'n' + (maxNum < 10 ? '0' : '') + maxNum;
          // 追加した日時：これより前に公開した「全園」の連絡の対象にはしない
          obj.addedAt = addedAt;
          appends.push(obj);
        }
      });
      updateRowsBatch_(sh, SHEET.NURSERIES, updates);
      appendObjects_(sh, SHEET.NURSERIES, appends);
      // 履歴には実際に変わった園と項目だけを書く（送られた全園を「変更」と書かない）
      var changedN = [];
      nurseriesIn.forEach(function (n) {
        var old = n.id ? existingById[n.id] : null;
        if (!old) return;
        var parts = [];
        if (old.name !== n.name) parts.push('名前');
        if (old.short !== n.short || old.mark !== n.mark) parts.push('略称・マーク');
        if (old.color !== n.color) parts.push('色');
        var oldE = old.emails || [];
        var addE = n.emails.filter(function (e) { return oldE.indexOf(e) < 0; });
        var delE = oldE.filter(function (e) { return n.emails.indexOf(e) < 0; });
        if (addE.length || delE.length) {
          parts.push('園長のメールアドレス' + (addE.length ? ' 追加 ' + addE.join(' ') : '') + (delE.length ? ' 削除 ' + delE.join(' ') : ''));
        }
        if (old.active !== n.active) parts.push(n.active ? '有効にした' : '無効にした');
        if (Number(old.order) !== Number(n.order)) parts.push('並び順');
        if (parts.length) changedN.push(n.name + '（' + parts.join('・') + '）');
      });
      if (appends.length) changedN.push('新しい園 ' + appends.length + '園');
      if (changedN.length) changes.push('園：' + truncate_(changedN.join('、'), 320));
    }

    // --- 設定シート ---
    var kv = {};
    if (s) {
      Object.keys(s).forEach(function (k) {
        var v = s[k];
        kv[k] = typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : Array.isArray(v) ? v.join(',') : String(v);
      });
      var SETTING_LABEL = {
        boardTitle: '掲示板の名前', orgName: '法人名', portalUrl: '園長ポータルのURL', webAppUrl: 'ウェブアプリのURL', allowNurserySelect: '未登録アカウントの園選択',
        categories: 'カテゴリ', notifyDefault: '公開時のメール通知（既定）', autoRemind: '自動リマインド', remindHour: 'リマインドの時刻',
        maxFileMb: 'ファイルの上限サイズ'
      };
      var changedS = Object.keys(s).filter(function (k) {
        var before = db.settings[k];
        return JSON.stringify(Array.isArray(before) ? before : before === undefined ? null : before) !== JSON.stringify(s[k]);
      }).map(function (k) { return SETTING_LABEL[k] || k; });
      if (changedS.length) changes.push('動作設定：' + changedS.join('・'));
    }
    if (adminsIn) {
      kv.admins = adminsIn.join(',');
      var beforeA = db.settings.admins || [];
      adminDiff.added = adminsIn.filter(function (e) { return beforeA.indexOf(e) < 0; });
      adminDiff.removed = beforeA.filter(function (e) { return adminsIn.indexOf(e) < 0; });
      // 誰が管理者になった・外れたかを残す（監査用）
      if (adminDiff.added.length || adminDiff.removed.length) {
        changes.push('管理者' + (adminDiff.added.length ? '：追加 ' + adminDiff.added.join(' ') : '') +
          (adminDiff.removed.length ? (adminDiff.added.length ? '／' : '：') + '削除 ' + adminDiff.removed.join(' ') : ''));
      }
    }
    if (Object.keys(kv).length) {
      var shS = sheet_(SHEET.SETTINGS);
      var tS = readTableRaw_(shS, SHEET.SETTINGS);
      var rowByKey = {};
      tS.rows.forEach(function (r) { var k = String(r.obj.key).trim(); if (k && !rowByKey[k]) rowByKey[k] = r; });
      var notes = {};
      DEFAULT_SETTINGS.forEach(function (d) { notes[d.key] = d.note; });
      var upd = [], add = [];
      Object.keys(kv).forEach(function (k) {
        if (rowByKey[k]) upd.push({ rowNum: rowByKey[k].rowNum, obj: { value: kv[k] }, raw: rowByKey[k].raw });
        else add.push({ key: k, value: kv[k], '説明': notes[k] || '' });
      });
      updateRowsBatch_(shS, SHEET.SETTINGS, upd);
      appendObjects_(shS, SHEET.SETTINGS, add);
    }

    // --- 自動リマインドのトリガー ---
    if (s && (has_(s, 'autoRemind') || has_(s, 'remindHour'))) {
      var auto = has_(s, 'autoRemind') ? s.autoRemind : db.settings.autoRemind;
      var hour = has_(s, 'remindHour') ? s.remindHour : db.settings.remindHour;
      try {
        if (auto) {
          var changedAuto = !db.settings.autoRemind || hour !== db.settings.remindHour || !isTriggerInstalled_();
          if (changedAuto) { installTrigger_(hour); triggerNote = '自動リマインドを毎日' + hour + '時に設定しました'; }
        } else if (isTriggerInstalled_()) {
          removeTriggers_();
          triggerNote = '自動リマインドを停止しました';
        }
      } catch (e) {
        triggerNote = '自動リマインドの自動送信の設定に失敗しました（' + truncate_(String(e && e.message || e), 80) + '）';
        triggerFailed = true;
        // 設定の保存自体は成功させるが、実行ログ（Stackdriver）には必ず残す
        try { console.error(triggerNote); } catch (e2) { /* 無視 */ }
      }
    }

    // 管理者の追加・削除に合わせて、データのフォルダ（DB・提出ファイル・書き出しを含む）の編集権を付け外しする
    var driveNote = syncAdminDriveAccess_(adminDiff);

    appendLog_(user, 'settings.save', '', '', '設定を保存しました：' + (changes.join('、') || '変更なし') +
      (driveNote ? '。Drive の共有：' + driveNote : '') + (triggerNote ? '。' + triggerNote : ''));
    invalidate_();
  });

  var result = {};
  if (triggerFailed) result.warning = '設定を保存しましたが、自動リマインドを開始できませんでした。しばらくしてから、もう一度「変更を保存」を押してください。';
  return { result: result, snapshot: freshSnapshot_() };
}

/**
 * 追加した管理者にデータのフォルダの編集権を付け、外した管理者から外す（法人外のアドレスには付けない）。
 * @return {string} 履歴用の説明（何もしなければ ''）
 */
function syncAdminDriveAccess_(diff) {
  if (!diff || (!diff.added.length && !diff.removed.length)) return '';
  var ids = ensureSetup_();
  var root = null, ss = null;
  try { root = DriveApp.getFolderById(ids.rootId); } catch (e) { root = null; }
  try { ss = SpreadsheetApp.openById(ids.dbId); } catch (e) { ss = null; }
  var a = shareWithAdmins_(root, ss, diff.added);
  var r = unshareWithAdmins_(root, ss, diff.removed);
  var parts = [];
  if (a.shared.length) parts.push('追加 ' + a.shared.join(' '));
  if (r.removed.length) parts.push('解除 ' + r.removed.join(' '));
  if (a.failed.length || r.failed.length) parts.push('失敗 ' + a.failed.concat(r.failed).join(' '));
  return parts.join('／');
}

/* =====================================================================
 * 23. 公開 API：書き出し（管理者）
 * ===================================================================== */

/**
 * 回答をスプレッドシートに書き出す（書き出しフォルダに新規作成）
 * @param {{noticeId}} p
 * @return {{result:{url:string}, snapshot}}
 */
function exportResponses(p) {
  beginRequest_();
  requireKeys_(p, ['noticeId']);
  requireAdmin_(loadDb_());
  var noticeId = vNoticeId_(p.noticeId);
  var db = loadDb_({ fresh: true });
  var user = requireAdmin_(db);
  var notice = findNotice_(db, noticeId);
  if (!notice) throw userError_(MSG.noticeNotFound);

  var fields = notice.fields;
  var FIXED = 6;   // 園, 状態, 完了日時, 期限後, 本部確認, コメント
  var header = ['園', '状態', '完了日時', '期限後', '本部確認', 'コメント']
    .concat(fields.map(function (f) { return f.label || f.id; }))
    .concat(['ファイル(URLs)']);
  var rows = [header];
  effectiveTargetIds_(db, notice).forEach(function (id) {
    var n = findNursery_(db, id);
    var r = findResponse_(db, noticeId, id);
    var state = r ? r.state : 'pending';
    // 回答・ファイルは提出済み（done）の行だけ。対応中の下書き・取り消した回答は書き出さない（集計に混ざらないように）
    var submitted = !!r && state === 'done';
    var row = [
      n ? n.name : id,
      notice.responseType === 'none' ? '報告不要' : stateLabel_(notice, state, null),
      r && r.doneAt && (state === 'done' || state === 'returned') ? fmt_(new Date(r.doneAt), 'yyyy/MM/dd HH:mm') : '',
      r && lateOf_(notice, r) ? '期限後' : '',
      r && r.reviewed ? '本部確認済み' : (state === 'returned' ? '差し戻し：' + (r ? r.returnReason : '') : ''),
      r ? r.comment : ''
    ];
    fields.forEach(function (f) {
      var v = submitted && r.answers ? r.answers[f.id] : '';
      if (Array.isArray(v)) {
        row.push(v.map(function (x) { return typeof x === 'string' ? x : x.name; }).join(f.type === 'file' ? '\n' : '、'));
      } else if (f.type === 'number' && v !== undefined && v !== null && v !== '' && isFinite(Number(v))) {
        row.push(Number(v));   // 数値の項目は数値で（SUM で合計できるように）
      } else {
        row.push(v === undefined || v === null ? '' : String(v));
      }
    });
    row.push(submitted ? r.files.map(function (f) { return f.url; }).filter(String).join('\n') : '');
    rows.push(row.map(function (v) { return typeof v === 'number' ? v : safeCellText_(v); }));
  });

  var ids = ensureSetup_();
  var name = '回答_' + truncate_(notice.title.replace(/[\/\\:*?"<>|]/g, ''), 60) + '_' + fmt_(new Date(), 'yyyyMMdd-HHmm');
  var out = SpreadsheetApp.create(name);
  var sh = out.getSheets()[0];
  try { sh.setName('回答'); } catch (e) { /* 無視 */ }
  // 新しいシートは既定で 26 列しかないため、項目が多いフォームでは列を先に追加する
  ensureSheetSize_(sh, rows.length, header.length);
  var range = sh.getRange(1, 1, rows.length, header.length);
  // 文字列の列は書式なしテキスト（日付・数字に勝手に変わらないように）、数値の項目の列は数値の書式
  range.setNumberFormat('@');
  fields.forEach(function (f, i) {
    if (f.type !== 'number' || rows.length < 2) return;
    try { sh.getRange(2, FIXED + i + 1, rows.length - 1, 1).setNumberFormat('0.######'); } catch (e) { /* 無視 */ }
  });
  range.setValues(rows);
  try {
    sh.getRange(1, 1, 1, header.length).setFontWeight('bold').setBackground('#e9eef6');
    sh.setFrozenRows(1);
    sh.setColumnWidth(1, 180);
    for (var c = 2; c <= header.length; c++) sh.setColumnWidth(c, c === 6 || c > 6 ? 200 : 110);
    range.setWrap(true);
  } catch (e) { /* 書式の失敗は無視 */ }
  try {
    DriveApp.getFileById(out.getId()).moveTo(DriveApp.getFolderById(ids.exportId));
  } catch (e) {
    try { DriveApp.getFolderById(ids.exportId).addFile(DriveApp.getFileById(out.getId())); } catch (e2) { /* 無視 */ }
  }
  var url = String(out.getUrl() || '');
  // 書き出した本人が開けるように（データのフォルダを共有されていない管理者のため）
  ensureAdminCanOpen_(user.email);

  // 書き出しは作成済みなので、履歴の記録は混雑していたらあきらめて URL を返す（押し直しで重複して作らせない）
  withLockBestEffort_(function () {
    appendLog_(user, 'export', noticeId, '', '「' + truncate_(notice.title, 80) + '」の回答をスプレッドシートに書き出しました（' + (rows.length - 1) + '園）');
    invalidate_();
  });
  return { result: { url: url }, snapshot: freshSnapshot_() };
}

/**
 * 管理者がデータのフォルダ（書き出し・DB を含む）を開けるように、まだ共有されていなければ編集者に追加する。
 * デプロイした本人・法人外のアドレスには何もしない。
 */
function ensureAdminCanOpen_(email) {
  email = normEmail_(email);
  if (!email || email === effectiveEmail_() || !isOrgEmail_(email)) return;
  try {
    var root = DriveApp.getFolderById(ensureSetup_().rootId);
    var has = root.getEditors().some(function (u) { return normEmail_(u.getEmail()) === email; });
    if (!has) root.addEditor(email);
  } catch (e) { /* 共有できなくても書き出し自体は成功 */ }
}

/* =====================================================================
 * 24. 自動リマインド（トリガー）
 * ===================================================================== */

function isTriggerInstalled_() {
  return ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'dailyReminder'; });
}

function removeTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'dailyReminder') ScriptApp.deleteTrigger(t);
  });
}

function installTrigger_(hour) {
  removeTriggers_();
  ScriptApp.newTrigger('dailyReminder').timeBased().atHour(hour).everyDays(1).inTimezone(TZ).create();
}

/** エディタ用：自動リマインドのトリガーを設定（設定シートの remindHour 時） */
function installDailyReminder() {
  beginRequest_();
  requireAdminForEditorFn_();
  // トリガーは作った人のものになり、Web アプリ（デプロイした人として動く）からは見えない。
  // 別の人が作ると設定画面に「停止中」と出て、オンにしたときに二重に送られるため、デプロイした人に限る
  var owner = '';
  try { owner = normEmail_(props_().getProperty(PROP.APP_OWNER) || ''); } catch (e) { owner = ''; }
  var me = effectiveEmail_();
  if (owner && me && owner !== me) {
    throw userError_('自動リマインドは、Web アプリをデプロイしたアカウント（' + owner + '）で設定してください。' +
      '掲示板の「設定」タブの「自動リマインド」をオンにしても設定できます。');
  }
  var hour = loadDb_({ fresh: true }).settings.remindHour;
  withLock_(function () { installTrigger_(hour); });
  return '自動リマインドを毎日 ' + hour + ' 時に設定しました。';
}

/** エディタ用：自動リマインドのトリガーを削除 */
function removeDailyReminder() {
  beginRequest_();
  requireAdminForEditorFn_();
  withLock_(function () { removeTriggers_(); });
  return '自動リマインドを停止しました。';
}

/** トリガーから呼ばれたか（イベントの triggerUid が実在するトリガーと一致するか） */
function isTriggerEvent_(e) {
  if (!e || typeof e !== 'object' || !e.triggerUid) return false;
  try {
    return ScriptApp.getProjectTriggers().some(function (t) {
      return t.getHandlerFunction() === 'dailyReminder' && t.getUniqueId && String(t.getUniqueId()) === String(e.triggerUid);
    });
  } catch (err) {
    return false;
  }
}

/**
 * 毎日の自動リマインド（トリガーの実行対象）。
 * autoRemind が TRUE のとき、各園の「差し戻し中」と「期限3日以内または期限切れで未完了」の連絡を1通にまとめて送る。
 */
function dailyReminder(e) {
  beginRequest_();
  var byTrigger = isTriggerEvent_(e);
  if (!byTrigger) requireAdminForEditorFn_();
  var db = loadDb_({ fresh: true });
  if (!db.settings.autoRemind) return { sent: 0, reason: '自動リマインドは無効です。' };
  var today = todayJst_();
  var props = props_();
  if (byTrigger) {
    // 送る前に「今日の分」をロックの中で確保する（トリガーが重複していても二重に送らない）
    var claimed = withLock_(function () {
      if (props.getProperty(PROP.LAST_DAILY_REMINDER) === today) return false;
      props.setProperty(PROP.LAST_DAILY_REMINDER, today);
      return true;
    });
    if (!claimed) return { sent: 0, reason: '本日は送信済みです。' };
  }
  var limit = addDaysJst_(3);
  var nowMs = new Date().getTime();
  var published = db.notices.filter(function (n) { return n.status === 'published' && n.responseType !== 'none'; });
  published.sort(function (a, b) {
    var x = deadlineMs_(a.deadline, a.deadlineTime), y = deadlineMs_(b.deadline, b.deadlineTime);
    return (x === null ? 8.64e15 : x) - (y === null ? 8.64e15 : y);
  });
  var link = appUrl_(db.settings);
  var sentTo = [], noEmail = [], quota = [], failed = [];
  activeNurseries_(db).forEach(function (nursery) {
    var returned = [], due = [];
    published.forEach(function (n) {
      if (effectiveTargetIds_(db, n).indexOf(nursery.id) < 0) return;
      var st = stateOf_(db, n.id, nursery.id);
      if (st === 'returned') returned.push(n);   // 差し戻しは期限に関係なく必ず知らせる
      else if (st !== 'done' && n.deadline && n.deadline <= limit) due.push(n);
    });
    var items = returned.concat(due);
    if (!items.length) return;
    if (!nursery.emails.length) { noEmail.push(nursery.id); return; }
    if (remainingQuota_() < nursery.emails.length) { quota.push(nursery.id); return; }
    var kinds = [];
    if (returned.length) kinds.push('差し戻し');
    if (due.length) kinds.push('期限が近い／過ぎたもの');
    var leadText = '未完了の連絡が ' + items.length + ' 件あります（' + kinds.join('・') + '）。';
    var lines = [nursery.name + ' 園長様', '', leadText, ''];
    var h = ['<div style="font-family:\'Noto Sans JP\',\'Hiragino Sans\',sans-serif;font-size:14px;line-height:1.7;color:#1f1f1f;max-width:640px">',
      '<p>' + escapeHtml_(nursery.name) + ' 園長様</p>',
      '<p>' + escapeHtml_(leadText) + '</p><ul>'];
    items.forEach(function (n) {
      var isReturned = returned.indexOf(n) >= 0;
      var dl = deadlineMs_(n.deadline, n.deadlineTime);
      var overdue = dl !== null && dl < nowMs;
      var tag = isReturned ? '【差し戻し】' : overdue ? '【期限切れ】' : '';
      var st = stateLabel_(n, stateOf_(db, n.id, nursery.id), null);
      var url = link ? link + '?notice=' + encodeURIComponent(n.id) : '';
      var dtext = n.deadline ? deadlineText_(n) : '期限なし';
      lines.push('・' + tag + n.title + '（' + dtext + '／' + st + '）' + (url ? '\n  ' + url : ''));
      h.push('<li style="margin-bottom:6px">' + (tag ? '<b style="color:#b3261e">' + tag + '</b>' : '') +
        (url ? '<a href="' + escapeHtml_(url) + '">' + escapeHtml_(n.title) + '</a>' : escapeHtml_(n.title)) +
        '<br><span style="color:#444746">' + escapeHtml_(dtext + '／' + st) + '</span></li>');
    });
    h.push('</ul>');
    lines.push('', 'お手数ですが、ご対応をお願いします。', '');
    h.push('<p>お手数ですが、ご対応をお願いします。</p>');
    if (link) { lines.push('▼ 掲示板で開く', link); h.push('<p><a href="' + escapeHtml_(link) + '">掲示板で開く</a></p>'); }
    if (db.settings.portalUrl) { lines.push('▼ 園長ポータル', db.settings.portalUrl); h.push('<p><a href="' + escapeHtml_(db.settings.portalUrl) + '">園長ポータルを開く</a></p>'); }
    lines.push('', '--', (db.settings.orgName ? db.settings.orgName + ' ' : '') + '本部', '※このメールは「' + db.settings.boardTitle + '」から毎日自動送信しています。');
    h.push('<p style="color:#747775;font-size:12px">' + escapeHtml_((db.settings.orgName ? db.settings.orgName + ' ' : '') + '本部') +
      '<br>※このメールは「' + escapeHtml_(db.settings.boardTitle) + '」から毎日自動送信しています。</p></div>');
    try {
      MailApp.sendEmail({
        to: nursery.emails.join(','),
        subject: '【本部掲示板】未完了の連絡のお知らせ（' + items.length + '件・' + kinds.join('・') + '）',
        body: lines.join('\n'),
        htmlBody: h.join(''),
        name: db.settings.boardTitle || '本部掲示板'
      });
      sentTo.push(nursery.id);
    } catch (err) {
      try { console.error('自動リマインドの送信に失敗（' + nursery.id + '）: ' + err); } catch (e2) { /* 無視 */ }
      failed.push(nursery.id);
    }
  });
  // 送れなかった園も含めて記録する（朝のリマインドが届かなかったことに本部が気づけるように）
  var skipped = noEmail.concat(quota, failed);
  if (sentTo.length || skipped.length) {
    var reasons = {};
    noEmail.forEach(function (id) { reasons[id] = 'noEmail'; });
    quota.forEach(function (id) { reasons[id] = 'quota'; });
    failed.forEach(function (id) { reasons[id] = 'failed'; });
    withLockBestEffort_(function () {
      appendLog_(null, 'remind.send', '', '', '自動リマインド：' + mailResultText_(db, { sent: sentTo, skipped: skipped, reasons: reasons }));
      invalidate_();
    });
  }
  return { sent: sentTo.length, skipped: skipped.length };
}

/* =====================================================================
 * 25. 初期設定（エディタから一度実行）
 * ===================================================================== */

/**
 * デプロイしたアカウントでエディタから実行：データ保存先を作成し、
 * ルートフォルダとスプレッドシートを管理者全員と共有（編集者）する。
 */
function setup() {
  beginRequest_();
  var email = activeEmail_();
  var owner = effectiveEmail_();
  var isOwner = !!email && email === owner;
  // 先に権限を確認（loadDb_ は必要なら自動で初期設定する）
  if (!isOwner && resolveUser_(loadDb_()).role !== 'admin') throw userError_(MSG.adminOnly);
  // ヘッダー・初期データ・フォルダを改めて点検
  var ids = withLock_(function () {
    var x = runSetup_();
    STATE_.ids = x;
    return x;
  });
  invalidate_();
  var db = loadDb_({ fresh: true });

  var root = DriveApp.getFolderById(ids.rootId);
  var ss = SpreadsheetApp.openById(ids.dbId);
  // 法人外のアドレス（gmail.com など）には、提出ファイル・DB を含むフォルダを共有しない
  var res = shareWithAdmins_(root, ss, allAdminEmails_(db.settings));
  var msg = '初期設定が完了しました。\nスプレッドシート: ' + ss.getUrl() + '\nフォルダ: ' + root.getUrl() +
    (res.shared.length ? '\n共有した管理者: ' + res.shared.join(', ') : '') +
    (res.failed.length ? '\n共有できなかった管理者: ' + res.failed.join(', ') : '') +
    (res.external.length ? '\n法人外のアドレスのため共有しなかった管理者: ' + res.external.join(', ') : '');
  try { Logger.log(msg); } catch (e) { /* 無視 */ }
  return msg;
}

/* =====================================================================
 * 26. サンプルデータ（§5.6）
 * ===================================================================== */

var SAMPLE_FILES_PROP = 'SAMPLE_FILE_IDS';

/** サンプルの連絡・報告を投入（本番の連絡が1件もないときだけ） */
function loadSampleData() {
  beginRequest_();
  requireAdmin_(loadDb_());
  withLock_(function () {
    var db = loadDb_({ fresh: true });
    var user = requireAdmin_(db);
    if (db.notices.some(function (n) { return !n.sample; })) {
      throw userError_('サンプルデータは、サンプル以外の連絡が1件もないときだけ投入できます。');
    }
    if (!activeNurseries_(db).length) throw userError_('有効な園がないため、サンプルデータを投入できません。');
    var old = db.notices.filter(function (n) { return n.sample; }).map(function (n) { return n.id; });
    if (old.length) {
      deleteNoticesAndResponses_(old);
      trashSampleFiles_();
    }
    var built = buildSampleData_(db, user);
    appendObjects_(sheet_(SHEET.NOTICES), SHEET.NOTICES, built.notices);
    appendObjects_(sheet_(SHEET.RESPONSES), SHEET.RESPONSES, built.responses);
    appendLog_(user, 'sample.load', '', '', 'サンプルデータを投入しました（連絡 ' + built.notices.length + '件・報告 ' + built.responses.length + '件）');
    invalidate_();
  });
  return { result: {}, snapshot: freshSnapshot_() };
}

/** サンプルの連絡（sample=TRUE）とその報告を削除 */
function clearSampleData() {
  beginRequest_();
  requireAdmin_(loadDb_());
  withLock_(function () {
    var db = loadDb_({ fresh: true });
    var user = requireAdmin_(db);
    var ids = db.notices.filter(function (n) { return n.sample; }).map(function (n) { return n.id; });
    var res = ids.length ? deleteNoticesAndResponses_(ids) : { notices: 0, responses: 0 };
    var trashed = trashSampleFiles_();
    appendLog_(user, 'sample.clear', '', '', 'サンプルデータを削除しました（連絡 ' + res.notices + '件・報告 ' + res.responses + '件' +
      (trashed ? '・サンプルのファイル ' + trashed + '件' : '') + '）');
    invalidate_();
  });
  return { result: {}, snapshot: freshSnapshot_() };
}

function trashSampleFiles_() {
  var props = props_();
  var raw = props.getProperty(SAMPLE_FILES_PROP);
  if (!raw) return 0;
  var n = 0;
  var list = [];
  try { list = JSON.parse(raw) || []; } catch (e) { list = []; }
  list.forEach(function (id) {
    try { DriveApp.getFileById(id).setTrashed(true); n++; } catch (e) { /* 既に削除済みなど */ }
  });
  props.deleteProperty(SAMPLE_FILES_PROP);
  return n;
}

/** サンプル用の小さなファイルを Drive に作る（失敗したら null） */
function createSampleFile_(folder, name, mime, text, createdIds) {
  try {
    var blob = Utilities.newBlob(text, mime, name);
    var file = folder.createFile(blob);
    try { file.setSharing(DriveApp.Access.DOMAIN_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) { /* 無視 */ }
    var id = String(file.getId());
    createdIds.push(id);
    var size = 0;
    try { size = blob.getBytes().length; } catch (e) { size = text.length; }
    return { fileId: id, name: name, url: String(file.getUrl() || ''), mime: mime, size: size };
  } catch (e) {
    return null;
  }
}

/** サンプルの連絡定義（園番号 1〜10 は園の並び順） */
function sampleDefs_() {
  var D = 1440;
  var YESNO3 = ['できている', '一部できていない', 'できていない'];
  return [
    {
      title: '避難訓練（地震・火災想定）の実施報告の提出', category: '安全・衛生', importance: 'urgent', type: 'submit',
      due: -2, age: 12, pend: [3, 6, 8, 10], reviewed: [1, 4], fileFor: 1, attachForm: true,
      memo: '期限超過の園には明日午前中に電話で確認する。',
      body: '今月分の避難訓練について、実施日・参加人数（園児／職員）・避難完了までの所要時間・気づいた点を報告してください。\n' +
        '実施報告書（園内様式）がある場合は添付してください。\n実施していない園は、実施予定日をコメント欄に記入のうえ「一時保存」してください。',
      links: [{ kind: 'link', name: 'こども家庭庁 ホームページ', url: 'https://www.cfa.go.jp/' }],
      fields: [
        { id: 'date', type: 'date', label: '実施日', required: true, options: [], help: '' },
        { id: 'scenario', type: 'radio', label: '想定', required: true, options: ['地震', '火災', '不審者', '風水害', 'その他'], help: '' },
        { id: 'children', type: 'number', label: '参加園児数', required: true, options: [], help: '当日出席していた園児の人数' },
        { id: 'staff', type: 'number', label: '参加職員数', required: true, options: [], help: '' },
        { id: 'duration', type: 'text', label: '避難完了までの所要時間', required: true, options: [], help: '例：3分20秒' },
        { id: 'notes', type: 'textarea', label: '気づいた点・改善点', required: false, options: [], help: '' },
        { id: 'report', type: 'file', label: '実施報告書（任意）', required: false, options: [], help: 'PDF・Word・写真など' }
      ],
      answers: function (k) {
        var notes = ['0歳児クラスの避難車への移動に時間がかかった。', '放送が園庭まで聞こえにくかったため、ハンドマイクを準備する。',
          '特になし。全員落ち着いて避難できた。', '新任職員の役割分担を事前に再確認する。'];
        return {
          date: addDaysJst_(-(4 + (k % 5))), scenario: k % 2 ? '地震' : '火災', children: String(58 + k * 7), staff: String(11 + k),
          duration: (2 + (k % 3)) + '分' + ((k * 13) % 60) + '秒', notes: notes[k % notes.length], report: []
        };
      },
      special: {
        2: { state: 'done', late: true, comment: '報告が遅くなり申し訳ありません。' },
        3: { state: 'in_progress', comment: '来週火曜に実施予定です。', answers: { scenario: '地震' }, ago: D + 200 },
        8: { state: 'returned', reason: '所要時間の記入がありません。追記のうえ再提出してください。', ago: 2 * D,
          answers: { date: addDaysJst_(-6), scenario: '火災', children: '74', staff: '15', duration: '', notes: '' } }
      }
    },
    {
      title: '感染症（インフルエンザ・感染性胃腸炎）発生状況の週報', category: '提出物', importance: 'important', type: 'submit',
      due: 0, time: '17:00', age: 3, pend: [3, 5, 8], reviewed: [],
      body: '今週の欠席者数と、インフルエンザ・感染性胃腸炎などの発生状況を報告してください。\n発生がない場合も「0」と入力して提出をお願いします。',
      fields: [
        { id: 'absent', type: 'number', label: '今週の欠席者数（延べ）', required: true, options: [], help: '' },
        { id: 'flu', type: 'number', label: 'インフルエンザ', required: true, options: [], help: '診断を受けた人数' },
        { id: 'gastro', type: 'number', label: '感染性胃腸炎', required: true, options: [], help: '診断を受けた人数' },
        { id: 'other', type: 'textarea', label: 'その他の感染症・特記事項', required: false, options: [], help: '発生がない場合は「なし」' }
      ],
      answers: function (k) {
        return { absent: String(3 + (k % 6)), flu: String(k % 3 === 0 ? 1 : 0), gastro: '0', other: k % 4 === 0 ? 'RSウイルス 1名（0歳児）' : 'なし' };
      },
      special: { 5: { state: 'in_progress', comment: '集計中です。午後に提出します。', answers: { absent: '5' }, ago: 180 } }
    },
    {
      title: '職員健康診断の受診日程の回答', category: '事務', importance: 'important', type: 'submit',
      due: 1, age: 9, pend: [3, 4, 6, 9, 10], reviewed: [1],
      memo: '健診機関への日程確定連絡が明後日のため、回答がない園には今日中に催促する。',
      body: '定期健康診断の受診希望日（第1〜第3希望）を、園ごとにとりまとめて回答してください。\n受診中の保育体制（代替職員の要否）も併せて回答してください。',
      fields: [
        { id: 'first', type: 'date', label: '第1希望日', required: true, options: [], help: '' },
        { id: 'second', type: 'date', label: '第2希望日', required: false, options: [], help: '' },
        { id: 'third', type: 'date', label: '第3希望日', required: false, options: [], help: '' },
        { id: 'substitute', type: 'radio', label: '代替職員', required: true, options: ['必要', '不要'], help: '' },
        { id: 'memo', type: 'textarea', label: '備考', required: false, options: [], help: '' }
      ],
      answers: function (k) {
        return { first: addDaysJst_(14 + (k % 4)), second: addDaysJst_(18 + (k % 3)), third: '', substitute: k % 3 === 0 ? '必要' : '不要', memo: '' };
      },
      special: { 4: { state: 'in_progress', comment: '職員の勤務表を調整中です。', ago: D + 30 } }
    },
    {
      title: 'ヒヤリハット報告（先月分）の提出', category: '提出物', importance: 'normal', type: 'submit',
      due: 2, age: 8, pend: [1, 3, 8], reviewed: [2], fileFor: 2, fileField: 'report',
      body: '先月に発生したヒヤリハット・事故の件数と主な内容を報告してください。件数が0件の園も、その旨を報告してください。\n報告書がある場合は添付してください。',
      fields: [
        { id: 'nearmiss', type: 'number', label: 'ヒヤリハット件数', required: true, options: [], help: '' },
        { id: 'accident', type: 'number', label: '事故件数', required: true, options: [], help: '受診を伴うもの' },
        { id: 'summary', type: 'textarea', label: '主な内容', required: false, options: [], help: '園児の氏名は書かないでください' },
        { id: 'report', type: 'file', label: '報告書', required: false, options: [], help: '0件の場合は添付不要です' }
      ],
      answers: function (k) {
        var n = k % 4;
        return { nearmiss: String(n), accident: k === 7 ? '1' : '0', summary: n ? '園庭の遊具付近での転倒（けがなし）など ' + n + '件。' : 'なし', report: [] };
      },
      special: { 3: { state: 'returned', reason: '事故件数の記入漏れがあります。確認のうえ再提出をお願いします。', ago: D + 60,
        answers: { nearmiss: '2', accident: '', summary: '午睡中の見守りに関するもの' } } }
    },
    {
      title: '全体研修（アレルギー対応と緊急時の対応）の出欠回答', category: '研修', importance: 'important', type: 'submit',
      due: 4, age: 10, pend: [2, 4, 6, 8, 9], reviewed: [],
      memo: '園長会で参加率を共有する。',
      body: '全体研修「アレルギー対応と緊急時の対応（エピペン）」の参加人数を回答してください。各園1名以上の参加をお願いします。\n欠席者は、後日の動画視聴または別日程で受講してください。',
      fields: [
        { id: 'count', type: 'number', label: '参加人数', required: true, options: [], help: '' },
        { id: 'roles', type: 'checkbox', label: '参加者の職種', required: false, options: ['保育士・保育教諭', '看護師', '栄養士・調理員', '事務員', 'その他'], help: '' },
        { id: 'absence', type: 'select', label: '欠席者の受講方法', required: true, options: ['後日の動画視聴', '別日程の研修', '該当なし'], help: '' },
        { id: 'question', type: 'textarea', label: '講師への質問（任意）', required: false, options: [], help: '' }
      ],
      answers: function (k) {
        var roles = k % 2 ? ['保育士・保育教諭', '看護師'] : ['保育士・保育教諭', '栄養士・調理員'];
        return { count: String(1 + (k % 3)), roles: roles, absence: k % 3 === 0 ? '該当なし' : '後日の動画視聴', question: k === 1 ? '食物アレルギーの誤食時、救急要請の判断基準を確認したいです。' : '' };
      },
      special: { 4: { state: 'in_progress', comment: '出席者を調整中です。木曜までに回答します。', ago: D + 30 } }
    },
    {
      title: '保育料の口座振替データの確認', category: '事務', importance: 'normal', type: 'task',
      due: 3, age: 6, pend: [6], reviewed: [1, 2, 3],
      body: '今月分の口座振替データの内訳を確認し、誤りや変更がある場合はコメント欄に記入してください。\n確認が済んだら「完了を報告」を押してください。',
      comment: function (k) { return k === 3 ? '1件、口座変更の届出がありました。書類は本日郵送します。' : '確認しました。変更はありません。'; }
    },
    {
      title: '防災備品の在庫確認と不足品の申請', category: '安全・衛生', importance: 'important', type: 'task',
      due: 6, age: 7, pend: [3, 4, 7, 10], reviewed: [], proxy: [2],
      body: '非常用ライト・備蓄水・簡易トイレ・救急セットの在庫を確認し、不足品がある場合は品名と数量をコメント欄に記入してください。\n使用期限が3か月以内のものも併せて報告してください。',
      comment: function (k) {
        return ['', '簡易トイレが10回分不足しています。申請をお願いします。', '電話で報告を受け、本部が代理で入力（不足なし）。', '', '',
          '備蓄水（2L）6本の使用期限が来年2月です。', '', '', '救急セットの消毒液を2本補充希望です。', '', ''][k] || '不足品はありません。';
      },
      special: { 3: { state: 'in_progress', comment: '在庫を数えています。明日中に報告します。', ago: 400 } }
    },
    {
      title: '児童票・保育経過記録の点検', category: '事務', importance: 'normal', type: 'task',
      due: 5, age: 5, pend: [8, 9, 10], reviewed: [],
      body: '今月分の児童票・保育経過記録に記入漏れがないか、園内で点検してください。点検後、記入漏れの有無を報告してください。',
      comment: function (k) { return k % 3 === 0 ? '記入漏れ2件を修正しました。' : '記入漏れはありませんでした。'; }
    },
    {
      title: '給食献立・アレルギー代替食の確認（自園調理の園）', category: '依頼', importance: 'normal', type: 'ack',
      due: 7, age: 4, pend: [5, 8], reviewed: [], targets: [1, 2, 3, 4, 5, 6, 8, 9],
      body: '来月の給食献立を確認し、アレルギー対応が必要な園児の代替食の有無を各園で確認してください。\n対象は自園調理の園です。確認が済んだら「確認しました」を押してください。'
    },
    {
      title: '個人情報の取扱いチェックリストの回答', category: '調査・アンケート', importance: 'important', type: 'submit',
      due: 12, age: 2, pend: [2, 3, 6, 7, 8, 9, 10], reviewed: [],
      memo: '回答が進んでいないため、来週の園長会で再度周知する。',
      body: '年1回の個人情報取扱いチェックリスト（書類の保管・持ち出し・廃棄・端末の管理）に園長が回答してください。\n結果は本部で集約し、改善が必要な項目は個別に連絡します。',
      fields: [
        { id: 'storage', type: 'radio', label: '書類の施錠保管', required: true, options: YESNO3, help: '' },
        { id: 'carryout', type: 'radio', label: '持ち出し時の記録', required: true, options: YESNO3, help: '' },
        { id: 'disposal', type: 'radio', label: '廃棄時のシュレッダー処理', required: true, options: YESNO3, help: '' },
        { id: 'device', type: 'radio', label: '端末のパスワード設定', required: true, options: YESNO3, help: '' },
        { id: 'improve', type: 'textarea', label: '改善が必要な点', required: false, options: [], help: '' }
      ],
      answers: function (k) {
        return { storage: 'できている', carryout: k % 2 ? 'できている' : '一部できていない', disposal: 'できている', device: 'できている',
          improve: k % 2 ? '' : '持ち出し記録簿の記入が徹底できていないため、職員会議で周知します。' };
      },
      special: { 2: { state: 'in_progress', answers: { storage: 'できている', carryout: 'できている' }, ago: 300 } }
    },
    {
      title: 'ストレスチェック実施の周知確認', category: '依頼', importance: 'normal', type: 'ack',
      due: 10, age: 3, pend: [1, 5, 8], reviewed: [],
      body: '職員向けストレスチェックの実施期間と受検方法について、全職員に周知してください。周知が済んだら「確認しました」を押してください。'
    },
    {
      title: '来年度 行事用備品（テント・音響機材）の貸出希望', category: '行事', importance: 'normal', type: 'submit',
      due: 9, age: 6, pend: [], reviewed: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], share: true,
      memo: '全園回答済み。貸出表に反映する。',
      body: '来年度の行事で本部備品（テント・音響機材・大型テーブル）の貸出を希望する場合は、希望する備品と使用予定日を回答してください。\n回答内容は全園に公開し、日程が重なる場合は園同士で調整をお願いします。',
      fields: [
        { id: 'wish', type: 'radio', label: '貸出の希望', required: true, options: ['希望する', '希望しない'], help: '' },
        { id: 'items', type: 'checkbox', label: '希望する備品', required: false, options: ['テント', '音響機材', '大型テーブル', '長机・椅子'], help: '' },
        { id: 'day', type: 'date', label: '使用予定日', required: false, options: [], help: '' },
        { id: 'note', type: 'text', label: '備考', required: false, options: [], help: '' }
      ],
      answers: function (k) {
        if (k % 3 === 0) return { wish: '希望しない', items: [], day: '', note: '' };
        return { wish: '希望する', items: k % 2 ? ['テント', '音響機材'] : ['大型テーブル'], day: addDaysJst_(120 + k * 3), note: k === 1 ? '運動会で使用' : '' };
      }
    },
    {
      title: '年末年始の開園・閉園日程の確認', category: '周知', importance: 'normal', type: 'task',
      due: 16, age: 1, pend: [1, 6, 9], reviewed: [],
      body: '12/29〜1/3の開園・閉園日程と、延長・一時保育の受入有無を確認してください。変更がある場合はコメント欄に記入して完了を報告してください。',
      comment: function (k) { return k === 2 ? '12/28は午前保育とします。' : ''; }
    },
    {
      title: '冬季休業期間中の本部連絡窓口について', category: '周知', importance: 'normal', type: 'none',
      due: null, age: 2, pend: [], pinned: true,
      body: '冬季休業期間中（12/29〜1/3）は、本部事務所が閉所となります。\n緊急の連絡は、本部緊急連絡用の携帯電話までお願いします（番号は園長会資料をご確認ください）。\n※この連絡は確認ボタンの操作は不要です。'
    },
    {
      title: '来年度 入園説明会の日程調整', category: '行事', importance: 'normal', type: 'submit', status: 'draft',
      due: 20, age: 0.05, pend: [],
      memo: '園長会で確認してから公開する。',
      body: '来年度の入園説明会の開催希望日（第1〜第2希望）を回答してください。会場（園内／別会場）の希望があれば併せて回答してください。',
      fields: [
        { id: 'first', type: 'date', label: '第1希望日', required: true, options: [], help: '' },
        { id: 'second', type: 'date', label: '第2希望日', required: false, options: [], help: '' },
        { id: 'venue', type: 'radio', label: '会場', required: true, options: ['園内', '別会場（本部会議室）'], help: '' }
      ]
    },
    {
      title: '夏季保育の振り返りアンケート', category: '調査・アンケート', importance: 'normal', type: 'submit', status: 'archived',
      due: -45, age: 60, pend: [9], reviewed: [1, 2, 3, 4, 5],
      body: '夏季保育（プール・水遊び）の実施状況について振り返りを回答してください。',
      fields: [
        { id: 'rating', type: 'radio', label: '全体の評価', required: true, options: ['とても良かった', '良かった', '普通', '改善が必要'], help: '' },
        { id: 'comment', type: 'textarea', label: '良かった点・改善点', required: false, options: [], help: '' }
      ],
      answers: function (k) {
        return { rating: ['とても良かった', '良かった', '良かった', '普通'][k % 4], comment: k % 2 ? '監視当番表を作ったことで役割が明確になった。' : '熱中症対策として活動時間を短縮した。' };
      },
      special: { 6: { state: 'done', late: true } }
    }
  ];
}

/** サンプルデータを組み立てる（ロック内で呼ぶ） */
function buildSampleData_(db, user) {
  var D = 1440;
  var nowMs = new Date().getTime();
  var nurs = activeNurseries_(db);
  function nid(k) { return nurs[k - 1] ? nurs[k - 1].id : null; }
  var ids = ensureSetup_();
  var createdFiles = [];
  var notices = [];
  var responses = [];

  sampleDefs_().forEach(function (d, idx) {
    var id;
    do { id = newId_('nt_', 12); } while (notices.some(function (n) { return n.id === id; }) || findNotice_(db, id));
    var createdAt = minutesAgoIso_(Math.round(d.age * D));
    var status = d.status || 'published';
    var notice = {
      id: id,
      status: status,
      title: d.title,
      body: d.body,
      category: db.settings.categories.indexOf(d.category) >= 0 ? d.category : (db.settings.categories[0] || d.category),
      importance: d.importance,
      responseType: d.type,
      fields: d.type === 'submit' ? cleanFields_(d.fields || []) : [],
      targets: (d.targets || []).map(nid).filter(function (x) { return !!x; }),
      deadline: d.due === null || d.due === undefined ? '' : addDaysJst_(d.due),
      deadlineTime: d.due === null || d.due === undefined ? '' : (d.time || ''),
      attachments: (d.links || []).slice(),
      pinned: d.pinned === true,
      shareResponses: d.share === true,
      memo: d.memo || '',
      createdAt: createdAt,
      createdBy: user.email,
      updatedAt: createdAt,
      updatedBy: user.email,
      publishedAt: status === 'draft' ? '' : createdAt,
      version: 1,
      lastRemindedAt: idx === 0 ? minutesAgoIso_(D - 90) : '',
      sample: true
    };

    // 本部添付（様式ファイル）
    if (d.attachForm) {
      var form = createSampleFile_(DriveApp.getFolderById(ids.attachId), '避難訓練_実施報告様式（サンプル）.csv', 'text/csv',
        '項目,記入欄\n実施日,\n想定（地震・火災など）,\n参加園児数,\n参加職員数,\n避難完了までの所要時間,\n気づいた点,\n', createdFiles);
      if (form) notice.attachments.push({ kind: 'file', name: form.name, url: form.url, mime: form.mime, fileId: form.fileId, size: form.size });
    }
    notices.push(notice);
    if (status === 'draft' || d.type === 'none') return;

    var targetIds = notice.targets.length ? notice.targets : nurs.map(function (n) { return n.id; });
    var dlMs = deadlineMs_(notice.deadline, notice.deadlineTime);
    var special = d.special || {};

    for (var k = 1; k <= nurs.length; k++) {
      var nurseryId = nid(k);
      if (!nurseryId || targetIds.indexOf(nurseryId) < 0) continue;
      var sp = special[k] || null;
      var pending = (d.pend || []).indexOf(k) >= 0;
      if (pending && !sp) continue;
      var state = sp ? sp.state : 'done';

      // 完了時刻：作成後〜現在。期限が過ぎている連絡は期限内に収める（sp.late のときだけ期限後）
      var hi = Math.max(20, Math.round(d.age * D) - 60);
      var lo = 30;
      if (dlMs !== null && dlMs < nowMs) lo = Math.max(lo, Math.ceil((nowMs - dlMs) / 60000) + 60);
      if (lo >= hi) lo = Math.max(10, hi - 60);
      var ago = Math.round(lo + ((k * 37 + idx * 11) % 97) / 97 * (hi - lo));
      if (sp && sp.late && dlMs !== null) ago = Math.max(5, Math.floor((nowMs - dlMs) / 60000) - 600);
      if (sp && sp.ago) ago = sp.ago;
      var at = minutesAgoIso_(ago);

      var answers = {};
      if (d.type === 'submit') {
        if (sp && sp.answers) answers = sp.answers;
        else if (typeof d.answers === 'function') answers = d.answers(k);
        // フォームの全項目をそろえる
        var full = {};
        notice.fields.forEach(function (f) {
          var v = answers[f.id];
          if (v === undefined) v = f.type === 'checkbox' || f.type === 'file' ? [] : '';
          full[f.id] = v;
        });
        answers = full;
      }
      var comment = sp && sp.comment !== undefined ? sp.comment : (typeof d.comment === 'function' ? d.comment(k) : '');
      var files = [];
      if (d.type === 'submit' && d.fileFor === k && state === 'done') {
        var fieldId = d.fileField || 'report';
        var folder = null;
        try { folder = childFolder_(DriveApp.getFolderById(ids.uploadId), notice.id); } catch (e) { folder = null; }
        var short = nurs[k - 1].short;
        var f = folder ? createSampleFile_(folder, short + '_' + fmt_(new Date(nowMs - ago * 60000), 'yyyyMMdd-HHmm') + '_報告書（サンプル）.txt', 'text/plain',
          notice.title + '\n' + nurs[k - 1].name + '\n\n（これはサンプルデータのファイルです）\n', createdFiles) : null;
        if (f) {
          var fo = { fileId: f.fileId, name: f.name, url: f.url, mime: f.mime, size: f.size, fieldId: fieldId };
          answers[fieldId] = [fo];
          files.push(fo);
        }
      }
      var reviewed = state === 'done' && (d.reviewed || []).indexOf(k) >= 0;
      var proxy = (d.proxy || []).indexOf(k) >= 0;
      var isDoneLike = state === 'done' || state === 'returned';
      var reviewedAtIso = reviewed || state === 'returned' ? new Date(Math.min(nowMs - 60000, new Date(at).getTime() + 180 * 60000)).toISOString() : '';
      responses.push({
        noticeId: notice.id,
        nurseryId: nurseryId,
        state: state,
        comment: comment || '',
        answers: answers,
        files: files,
        late: state === 'done' ? isLate_(notice, at) : false,
        reviewed: reviewed,
        reviewedAt: reviewedAtIso,
        reviewedBy: reviewed || state === 'returned' ? user.email : '',
        returnReason: state === 'returned' ? (sp.reason || '') : '',
        doneAt: isDoneLike ? at : '',
        submittedAt: isDoneLike ? at : '',
        updatedAt: state === 'returned' ? reviewedAtIso : at,   // 差し戻しは本部が差し戻した日時
        updatedBy: state === 'returned' || proxy ? user.email : '（サンプル）' + nurs[k - 1].short,
        proxy: proxy,
        version: 1,
        lastRequestId: ''
      });
    }
  });

  if (createdFiles.length) {
    var prev = [];
    try { prev = JSON.parse(props_().getProperty(SAMPLE_FILES_PROP) || '[]') || []; } catch (e) { prev = []; }
    props_().setProperty(SAMPLE_FILES_PROP, JSON.stringify(prev.concat(createdFiles)));
  }
  return { notices: notices, responses: responses };
}
