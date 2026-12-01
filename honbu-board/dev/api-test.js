#!/usr/bin/env node
/**
 * dev/api-test.js — サーバー API の仕様テスト（SPEC §0・§2・§4・§5）。依存パッケージなし。
 *
 *   node dev/api-test.js                 すべて実行
 *   node dev/api-test.js --filter 報告    グループ名に「報告」を含むグループだけ（グループ単位で実行。例: --filter "10."）
 *   node dev/api-test.js --bail          最初の失敗で止める
 *   node dev/api-test.js --verbose       失敗したときにスタックトレースも表示
 *
 * GAS エミュレーター（dev/gas-emulator.js）の上で gas/コード.gs を動かし、google.script.run と同じように
 * 「引数を JSON で複製 → 呼び出し → 戻り値に Date などが無いか検査 → JSON で複製」して確かめる。
 * テストは実装ではなく SPEC.md に合わせて書いている。失敗したら SPEC と実装のどちらが正しいかを確認すること。
 * 失敗が 1 件でもあれば終了コード 1。
 */
'use strict';

if (!process.env.TZ) process.env.TZ = 'Asia/Tokyo';   // GAS のスクリプトのタイムゾーン

const fs = require('fs');
const path = require('path');
const { createGasEnvironment } = require('./gas-emulator.js');
const { loadGasProject } = require('./load-gas.js');
const { findIllegalValue } = require('./rpc-shim.js');

const ROOT = path.resolve(__dirname, '..');
const CODE_PATH = path.join(ROOT, 'gas', 'コード.gs');
const INDEX_PATH = path.join(ROOT, 'gas', 'Index.html');
const WEB_APP_URL = 'https://script.google.com/a/macros/shinjinsha.jp/s/AKfycbTEST/exec';

/* =====================================================================
 * 引数・表示
 * ===================================================================== */

const argv = process.argv.slice(2);
const OPT = { filter: '', bail: false, verbose: false };
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--filter' || argv[i] === '-f') OPT.filter = argv[++i] || '';
  else if (argv[i].startsWith('--filter=')) OPT.filter = argv[i].slice(9);
  else if (argv[i] === '--bail') OPT.bail = true;
  else if (argv[i] === '--verbose' || argv[i] === '-v') OPT.verbose = true;
  else if (argv[i] === '--help' || argv[i] === '-h') {
    console.log('使い方: node dev/api-test.js [--filter <グループ名の一部>] [--bail] [--verbose]');
    process.exit(0);
  }
}

const TTY = process.stdout.isTTY;
const col = (code) => (s) => (TTY ? '\x1b[' + code + 'm' + s + '\x1b[0m' : s);
const green = col('32'), red = col('31'), dim = col('2'), bold = col('1'), yellow = col('33');

if (!fs.existsSync(CODE_PATH)) {
  console.error(red('gas/コード.gs が見つかりません: ' + CODE_PATH));
  console.error('サーバー（コード.gs）の実装ができてから、もう一度実行してください。');
  process.exit(1);
}
const SRC = fs.readFileSync(CODE_PATH, 'utf8');

/* =====================================================================
 * 小さなテストランナー
 * ===================================================================== */

class AssertionError extends Error {
  constructor(msg) { super(msg); this.name = 'AssertionError'; }
}
class SkipError extends Error {}

const results = [];
let currentGroup = '';
let groupFailed = false;
let stopAll = false;

function group(name, fn, always) {
  if (stopAll) return;
  if (OPT.filter && !always && name.indexOf(OPT.filter) < 0) return;
  currentGroup = name;
  groupFailed = false;
  groupPrinted = false;
  try {
    fn();
  } catch (e) {
    if (e instanceof SkipError) return;
    printGroupHeader();
    results.push({ ok: false, group: name, name: '（グループの準備）', error: e });
    console.log('  ' + red('✗ グループの準備でエラー') + '\n      ' + red('→ ' + errText(e)));
    if (OPT.verbose && e && e.stack) console.log(dim(indent(e.stack, 8)));
    if (OPT.bail) stopAll = true;
  }
}

let groupPrinted = false;
function printGroupHeader() {
  if (groupPrinted) return;
  groupPrinted = true;
  console.log('\n' + bold(currentGroup));
}

function test(name, fn) {
  if (stopAll) return;
  printGroupHeader();
  try {
    fn();
    results.push({ ok: true, group: currentGroup, name });
    console.log('  ' + green('✓') + ' ' + name);
  } catch (e) {
    if (e instanceof SkipError) {
      results.push({ ok: true, skipped: true, group: currentGroup, name });
      console.log('  ' + yellow('-') + ' ' + name + dim('（スキップ: ' + e.message + '）'));
      return;
    }
    groupFailed = true;
    results.push({ ok: false, group: currentGroup, name, error: e });
    console.log('  ' + red('✗ ' + name) + '\n      ' + red('→ ' + errText(e)));
    if (OPT.verbose && e && e.stack) console.log(dim(indent(e.stack, 8)));
    if (OPT.bail) stopAll = true;
  }
}

function skip(reason) { throw new SkipError(reason); }

function errText(e) {
  if (!e) return String(e);
  const name = e.name && e.name !== 'AssertionError' && e.name !== 'Error' ? e.name + ': ' : '';
  return name + String(e.message !== undefined ? e.message : e).split('\n').join('\n        ');
}

function indent(s, n) {
  return String(s).split('\n').map((l) => ' '.repeat(n) + l).join('\n');
}

/* ---------- アサーション ---------- */

function show(v) {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s.length > 300 ? s.slice(0, 300) + '…' : s;
  } catch (e) { return String(v); }
}
function ok(cond, msg) { if (!cond) throw new AssertionError(msg || '条件が成り立ちません'); }
function eq(actual, expected, msg) {
  if (actual !== expected) throw new AssertionError((msg ? msg + '：' : '') + '期待 ' + show(expected) + '、実際 ' + show(actual));
}
function deepEq(actual, expected, msg) {
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  if (a !== b) throw new AssertionError((msg ? msg + '：' : '') + '期待 ' + show(expected) + '、実際 ' + show(actual));
}
function sameSet(actual, expected, msg) {
  const a = (actual || []).slice().sort(), b = (expected || []).slice().sort();
  deepEq(a, b, msg);
}
function isIso(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(s) && isFinite(new Date(s).getTime());
}
function hasNoKeys(obj, keys, label) {
  keys.forEach((k) => ok(!Object.prototype.hasOwnProperty.call(obj, k), (label || '') + ' に「' + k + '」が含まれています（' + show(obj[k]) + '）'));
}

const JA = /[぀-ヿ㐀-鿿]/;
const CRASH_NAMES = ['TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'URIError', 'EvalError'];

/** 例外になることを確認（日本語のユーザー向けメッセージで、実行時エラーではないこと） */
function expectFail(run, pattern, label) {
  let err = null;
  try { run(); } catch (e) { err = e; }
  if (!err) throw new AssertionError((label || 'この呼び出し') + 'が例外になりませんでした');
  if (err instanceof AssertionError) throw err;
  const msg = String(err && err.message !== undefined ? err.message : err);
  if (!(err instanceof Error) && !(err && typeof err.message === 'string')) throw new AssertionError('Error ではない値が投げられました: ' + show(err));
  if (CRASH_NAMES.indexOf(err.name) >= 0) throw new AssertionError('入力の検証ではなく実行時エラーになりました（' + err.name + ': ' + msg + '）');
  if (err.name === 'Exception') throw new AssertionError('GAS サービスの例外がそのまま出ました（' + msg + '）');
  if (!JA.test(msg)) throw new AssertionError('エラーメッセージが日本語ではありません: ' + msg);
  if (pattern && !pattern.test(msg)) throw new AssertionError('エラーメッセージが想定と違います: 「' + msg + '」（期待: ' + pattern + '）');
  return err;
}

/* =====================================================================
 * 日付（JST）
 * ===================================================================== */

function jstDate(offsetDays) {
  return new Date(Date.now() + 9 * 3600000 + (offsetDays || 0) * 86400000).toISOString().slice(0, 10);
}
function jstMinutesNow() {
  const d = new Date(Date.now() + 9 * 3600000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

/* =====================================================================
 * SPEC の定数
 * ===================================================================== */

const ADMIN = 'tjn.n.kinoshita@gmail.com';
const BOOT_ADMINS = ['tjn.n.kinoshita@gmail.com', 'master@shinjinsha.jp', 'jimu1@shinjinsha.jp'];
const OWNER = 'jimu1@shinjinsha.jp';   // デプロイした人（Session.getEffectiveUser）
const GUEST = 'guest@shinjinsha.jp';
const D = (id) => 'director-' + id + '@shinjinsha.jp';
const NIDS = ['n01', 'n02', 'n03', 'n04', 'n05', 'n06', 'n07', 'n08', 'n09', 'n10'];

const PUBLIC_FUNCTIONS = ['getBootstrap', 'getArchive', 'respond', 'uploadFile', 'saveNotice', 'setNoticeStatus', 'deleteNotice',
  'reviewResponse', 'sendReminder', 'saveSettings', 'exportResponses', 'loadSampleData', 'clearSampleData'];
const EDITOR_FUNCTIONS = ['doGet', 'setup', 'dailyReminder', 'installDailyReminder', 'removeDailyReminder'];

const SPEC_COLUMNS = {
  '連絡': ['id', 'status', 'title', 'body', 'category', 'importance', 'responseType', 'fields', 'targets', 'deadline', 'deadlineTime',
    'attachments', 'pinned', 'shareResponses', 'memo', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy', 'publishedAt', 'version',
    'lastRemindedAt', 'sample'],
  '報告': ['noticeId', 'nurseryId', 'state', 'comment', 'answers', 'files', 'late', 'reviewed', 'reviewedAt', 'reviewedBy',
    'returnReason', 'doneAt', 'updatedAt', 'updatedBy', 'proxy', 'version', 'lastRequestId', 'submittedAt'],
  '園': ['id', 'order', 'name', 'short', 'mark', 'color', 'emails', 'active', 'addedAt'],
  '設定': ['key', 'value', '説明'],
  '履歴': ['at', 'actor', 'role', 'action', 'noticeId', 'nurseryId', 'detail']
};
const BOOL_COLUMNS = { '連絡': ['pinned', 'shareResponses', 'sample'], '報告': ['late', 'reviewed', 'proxy'], '園': ['active'], '設定': [], '履歴': [] };

const SPEC_NURSERIES = [
  ['n01', 1, '東江こども園', '東江', '東江', 'blue'],
  ['n02', 2, '今尾コスモスこども園', 'コスモス', 'コス', 'pink'],
  ['n03', 3, 'かわせみこども園', 'かわせみ', 'かわ', 'teal'],
  ['n04', 4, 'はなみずきこども園', 'はなみずき', 'はな', 'amber'],
  ['n05', 5, 'もちのきこども園', 'もちのき', 'もち', 'green'],
  ['n06', 6, 'さくら保育園', 'さくら', 'さく', 'red'],
  ['n07', 7, 'あおば保育園', 'あおば', 'あお', 'emerald'],
  ['n08', 8, '東郷あやめこども園', '東郷', 'あやめ', 'purple'],
  ['n09', 9, '東山ガーデニアこども園', '東山', 'ガーデ', 'slate'],
  ['n10', 10, '沓掛けやき保育園', '沓掛', 'けやき', 'olive']
];
const SPEC_CATEGORIES = ['周知', '依頼', '提出物', '調査・アンケート', '研修', '安全・衛生', '行事', '事務'];
const SPEC_SETTINGS = {
  admins: '', boardTitle: '本部掲示板', orgName: '社会福祉法人 真人舎', portalUrl: 'https://sites.google.com/shinjinsha.jp/encho/ホーム',
  webAppUrl: '', allowNurserySelect: 'FALSE', categories: SPEC_CATEGORIES.join(','), notifyDefault: 'TRUE', autoRemind: 'FALSE', remindHour: '8', maxFileMb: '10'
};
const BUSY_MESSAGE = 'ただいま混み合っています。数秒後にもう一度お試しください。';

/* =====================================================================
 * テスト用の「世界」（エミュレーター＋サーバーコード）
 * ===================================================================== */

const STATS = { calls: 0, checkedValues: 0, illegal: [] };
const WORLDS = [];
let reqSeq = 0;

function makeWorld(label) {
  const env = createGasEnvironment({
    timeZone: 'Asia/Tokyo',
    webAppUrl: WEB_APP_URL,
    effectiveUser: OWNER,
    quiet: true,
    readFile: (name) => {
      if (/^Index(\.html)?$/.test(name)) return fs.existsSync(INDEX_PATH) ? fs.readFileSync(INDEX_PATH, 'utf8') : '<!DOCTYPE html><html><head><title>t</title></head><body></body></html>';
      return null;
    }
  });
  const project = loadGasProject(env, SRC, { fileName: CODE_PATH });
  const w = { label, env, project, allowedConsoleErrors: 0, ignoredConsole: [] };
  WORLDS.push(w);

  /** google.script.run と同じように呼ぶ（引数・戻り値は JSON で複製。戻り値に Date などがあれば失敗） */
  w.call = (as, fn, ...args) => {
    if (typeof project[fn] !== 'function') throw new AssertionError('サーバー関数 ' + fn + ' がありません');
    env.setActiveUser(as);
    STATS.calls++;
    const raw = project[fn](...JSON.parse(JSON.stringify(args)));
    const bad = findIllegalValue(raw, 'result');
    STATS.checkedValues++;
    if (bad) {
      STATS.illegal.push(fn + ': ' + bad.kind + ' @ ' + bad.path);
      throw new AssertionError(fn + ' の戻り値に GAS で返せない値（' + bad.kind + '）があります: ' + bad.path);
    }
    return raw === undefined ? undefined : JSON.parse(JSON.stringify(raw));
  };
  w.fail = (as, fn, args, pattern) => expectFail(() => w.call(as, fn, ...(args || [])), pattern, fn);
  w.boot = (as, fresh) => (fresh ? w.call(as, 'getBootstrap', { fresh: true }) : w.call(as, 'getBootstrap'));
  w.admin = (fn, ...args) => w.call(ADMIN, fn, ...args);

  /** console.error が出ることが分かっている処理（メール送信失敗の確認など） */
  w.allowingConsoleErrors = (fn) => {
    const before = env.consoleLog.length;
    try { return fn(); } finally {
      env.consoleLog.slice(before).forEach((e) => { if (e.level === 'error') w.ignoredConsole.push(e); });
    }
  };

  /* ---------- データの直接点検 ---------- */
  w.props = () => env.getScriptProperties();
  w.db = () => {
    const id = w.props().DB_ID;
    const ss = id ? env.openSpreadsheet(id) : null;
    if (!ss) throw new AssertionError('データのスプレッドシート（DB_ID）がありません');
    return ss;
  };
  w.sheet = (name) => {
    const sh = w.db().getSheetByName(name);
    if (!sh) throw new AssertionError('シート「' + name + '」がありません');
    return sh;
  };
  w.header = (name) => {
    const sh = w.sheet(name);
    const lc = sh.getLastColumn();
    return lc ? sh.getRange(1, 1, 1, lc).getValues()[0].map((h) => String(h).trim()) : [];
  };
  w.table = (name) => {
    const sh = w.sheet(name);
    const lr = sh.getLastRow(), lc = sh.getLastColumn();
    if (lr < 1 || lc < 1) return { header: [], rows: [] };
    const values = sh.getRange(1, 1, lr, lc).getValues();
    const header = values[0].map((h) => String(h).trim());
    const rows = values.slice(1).filter((r) => r.some((v) => v !== '')).map((r) => {
      const o = {};
      header.forEach((h, i) => { if (h) o[h] = r[i]; });
      return o;
    });
    return { header, rows };
  };
  /** データの指紋（連絡・報告・園・設定の全セル） */
  w.fingerprint = () => ['連絡', '報告', '園', '設定'].map((n) => {
    const sh = w.sheet(n);
    return JSON.stringify(sh.getDataRange().getValues());
  }).join('|');
  w.logs = () => w.table('履歴').rows;
  w.hasLog = (action, pred) => w.logs().some((r) => String(r.action) === action && (!pred || pred(r)));
  w.mails = () => env.mail;

  /* ---------- よく使う操作 ---------- */
  w.registerDirectors = (o) => {
    o = o || {};
    const snap = w.boot(ADMIN, true);
    const p = settingsPayload(snap.admin);
    p.nurseries.forEach((n) => {
      if ((o.without || []).indexOf(n.id) >= 0) n.emails = [];
      else n.emails = [D(n.id)].concat((o.extra && o.extra[n.id]) || []);
    });
    if (o.allowNurserySelect !== undefined) p.settings.allowNurserySelect = o.allowNurserySelect;
    if (o.admins) p.admins = o.admins;
    return w.admin('saveSettings', p);
  };
  w.saveSettingsWith = (as, mutate) => {
    const snap = w.boot(ADMIN, true);
    const p = settingsPayload(snap.admin);
    mutate(p);
    return w.call(as, 'saveSettings', p);
  };
  w.notice = (over, as) => {
    const res = w.call(as || ADMIN, 'saveNotice', noticeInput(over));
    ok(res && res.result && typeof res.result.id === 'string', 'saveNotice の result.id がありません');
    return res.result.id;
  };
  w.respond = (as, noticeId, nurseryId, action, extra) => w.call(as, 'respond',
    Object.assign({ noticeId, nurseryId, action, requestId: 'req-' + (++reqSeq) }, extra || {}));
  w.upload = (as, noticeId, nurseryId, over) => w.call(as, 'uploadFile', Object.assign({
    purpose: 'response', noticeId, nurseryId, name: '報告書.pdf', mime: 'application/pdf', data: b64('%PDF-1.4 テスト用のファイル')
  }, over || {}));
  w.version = (id) => {
    const n = w.boot(ADMIN, true).notices.find((x) => x.id === id);
    if (!n) throw new AssertionError('連絡 ' + id + ' が管理者のスナップショットにありません');
    return n.version;
  };
  return w;
}

function settingsPayload(admin) {
  const s = admin.settings;
  return {
    settings: {
      boardTitle: s.boardTitle, orgName: s.orgName, portalUrl: s.portalUrl, webAppUrl: s.webAppUrl, allowNurserySelect: s.allowNurserySelect,
      categories: s.categories.slice(), notifyDefault: s.notifyDefault, autoRemind: s.autoRemind, remindHour: s.remindHour, maxFileMb: s.maxFileMb
    },
    nurseries: admin.nurseries.map((n) => ({
      id: n.id, name: n.name, short: n.short, mark: n.mark, color: n.color, emails: n.emails.slice(), active: n.active, order: n.order
    })),
    admins: admin.admins.slice()
  };
}

function noticeInput(over) {
  return Object.assign({
    title: 'テストの連絡', body: '本文です。', category: '周知', importance: 'normal', responseType: 'ack',
    fields: [], targets: [], deadline: jstDate(5), deadlineTime: '', attachments: [], pinned: false,
    shareResponses: false, memo: '', status: 'published', notify: false
  }, over || {});
}

function b64(s) { return Buffer.from(String(s), 'utf8').toString('base64'); }

const N = (snap, id) => snap.notices.find((n) => n.id === id);
const R = (snap, noticeId, nurseryId) => snap.responses.find((r) => r.noticeId === noticeId && r.nurseryId === nurseryId);

const FORM = [
  { id: 'name', type: 'text', label: '担当者名', required: true, options: [], help: '' },
  { id: 'count', type: 'number', label: '参加人数', required: true, options: [], help: '' },
  { id: 'day', type: 'date', label: '希望日', required: false, options: [], help: '' },
  { id: 'kind', type: 'radio', label: '区分', required: true, options: ['園児', '職員'], help: '' },
  { id: 'opts', type: 'checkbox', label: '備品', required: false, options: ['水', 'ライト', '毛布'], help: '' },
  { id: 'sel', type: 'select', label: '時間帯', required: false, options: ['午前', '午後'], help: '' },
  { id: 'memo', type: 'textarea', label: '備考', required: false, options: [], help: '自由記入' },
  { id: 'file', type: 'file', label: '添付', required: true, options: [], help: 'PDF など' }
];
function validAnswers(file) {
  return { name: '山田 花子', count: '12', day: jstDate(7), kind: '園児', opts: ['水', '毛布'], sel: '午前', memo: '特になし', file: file ? [file] : [] };
}

/* =====================================================================
 * 0. 読み込み・公開関数
 * ===================================================================== */

group('0. コードの読み込みと公開関数（§5）', () => {
  const w = makeWorld('load');
  test('SPEC §5.2 の公開関数がすべてある', () => {
    const missing = PUBLIC_FUNCTIONS.filter((f) => typeof w.project[f] !== 'function');
    eq(missing.length, 0, '足りない関数 ' + missing.join(', '));
  });
  test('エディタ用の関数（doGet・setup・dailyReminder・installDailyReminder・removeDailyReminder）がある', () => {
    const missing = EDITOR_FUNCTIONS.filter((f) => typeof w.project[f] !== 'function');
    eq(missing.length, 0, '足りない関数 ' + missing.join(', '));
  });
  test('それ以外のトップレベル関数は名前の末尾が「_」（google.script.run から呼べない）', () => {
    const extra = w.project.$publicFunctionNames.filter((f) => PUBLIC_FUNCTIONS.indexOf(f) < 0 && EDITOR_FUNCTIONS.indexOf(f) < 0);
    eq(extra.length, 0, '末尾が「_」でない内部関数 ' + extra.join(', '));
  });
  test('BOOTSTRAP_ADMINS が SPEC §2 と同じ', () => {
    const c = w.project.$constants.BOOTSTRAP_ADMINS;
    ok(Array.isArray(c), 'BOOTSTRAP_ADMINS が配列ではありません');
    deepEq(c.slice(), BOOT_ADMINS);
    ok(Object.isFrozen(c), 'Object.freeze されていません');
  });
  test('doGet：Index を返し、タイトル・viewport・ALLOWALL（Google サイト埋め込み）を設定', () => {
    w.env.setActiveUser(ADMIN);
    const out = w.project.doGet({ parameter: {}, parameters: {}, queryString: '', contextPath: '', contentLength: -1 });
    ok(out && typeof out.getContent === 'function', 'HtmlOutput を返していません');
    eq(out.getTitle(), '本部掲示板', 'タイトル（boardTitle）');
    const vp = out.getMetaTags().find((m) => m.getName() === 'viewport');
    ok(vp && /width=device-width/.test(vp.getContent()), 'viewport の meta がありません');
    eq(out._xFrameOptionsMode, 'ALLOWALL', 'XFrameOptionsMode');
  });
});

/* =====================================================================
 * 1. 初期設定（§4）
 * ===================================================================== */

group('1. 初期設定：保存先の自動作成（§4）', () => {
  const w = makeWorld('setup');
  let snap;
  test('最初の getBootstrap で保存先が自動作成され、ID がスクリプトプロパティに入る', () => {
    snap = w.boot(ADMIN);
    const p = w.props();
    ['DB_ID', 'ROOT_FOLDER_ID', 'ATTACH_FOLDER_ID', 'UPLOAD_FOLDER_ID', 'EXPORT_FOLDER_ID'].forEach((k) => ok(p[k], 'プロパティ ' + k + ' がありません'));
  });
  test('スプレッドシート「本部掲示板 データ」に 連絡・報告・園・設定・履歴 のシート', () => {
    const ss = w.db();
    eq(ss.getName(), '本部掲示板 データ', 'スプレッドシート名');
    const names = ss.getSheets().map((s) => s.getName());
    Object.keys(SPEC_COLUMNS).forEach((n) => ok(names.indexOf(n) >= 0, 'シート「' + n + '」がありません（' + names.join(', ') + '）'));
  });
  test('Drive に 本部掲示板/{本部添付, 提出ファイル, 書き出し}、スプレッドシートは 本部掲示板 フォルダ内', () => {
    const p = w.props();
    const dp = (id) => w.env.drive.path(id);
    ok(/(^|\/)本部掲示板$/.test(dp(p.ROOT_FOLDER_ID)), 'ルート: ' + dp(p.ROOT_FOLDER_ID));
    ok(/本部掲示板\/本部添付$/.test(dp(p.ATTACH_FOLDER_ID)), '本部添付: ' + dp(p.ATTACH_FOLDER_ID));
    ok(/本部掲示板\/提出ファイル$/.test(dp(p.UPLOAD_FOLDER_ID)), '提出ファイル: ' + dp(p.UPLOAD_FOLDER_ID));
    ok(/本部掲示板\/書き出し$/.test(dp(p.EXPORT_FOLDER_ID)), '書き出し: ' + dp(p.EXPORT_FOLDER_ID));
    ok(/本部掲示板\/本部掲示板 データ$/.test(dp(p.DB_ID)), 'スプレッドシート: ' + dp(p.DB_ID));
  });
  test('各シートの 1 行目は SPEC の見出し（新規作成時はこの順）・太字・1 行固定', () => {
    Object.keys(SPEC_COLUMNS).forEach((n) => {
      const h = w.header(n);
      deepEq(h.slice(0, SPEC_COLUMNS[n].length), SPEC_COLUMNS[n], '「' + n + '」の見出し');
      eq(w.sheet(n).getFrozenRows(), 1, '「' + n + '」の固定行');
      eq(w.sheet(n).getRange(1, 1).getFontWeight(), 'bold', '「' + n + '」の見出しの太字');
    });
  });
  test('文字列の列は書式「@」、真偽値の列は「@」以外（データ行・これから書く行とも）', () => {
    Object.keys(SPEC_COLUMNS).forEach((n) => {
      const sh = w.sheet(n);
      const h = w.header(n);
      const rows = [2, Math.min(sh.getMaxRows(), sh.getLastRow() + 1), Math.min(sh.getMaxRows(), 500)];
      h.forEach((name, i) => {
        if (SPEC_COLUMNS[n].indexOf(name) < 0) return;
        rows.forEach((r) => {
          const f = sh.getRange(r, i + 1).getNumberFormat();
          if (BOOL_COLUMNS[n].indexOf(name) >= 0) ok(f !== '@', '「' + n + '」の ' + name + '（真偽値）が「@」書式です（行 ' + r + '）');
          else eq(f, '@', '「' + n + '」の ' + name + ' の書式（行 ' + r + '）');
        });
      });
    });
  });
  test('園シートに §3 の 10 園（emails 空・active TRUE）', () => {
    const rows = w.table('園').rows;
    eq(rows.length, 10, '園の数');
    SPEC_NURSERIES.forEach(([id, order, name, short, mark, color]) => {
      const r = rows.find((x) => String(x.id) === id);
      ok(r, id + ' がありません');
      eq(Number(r.order), order, id + ' の order');
      eq(String(r.name), name, id + ' の name');
      eq(String(r.short), short, id + ' の short');
      eq(String(r.mark), mark, id + ' の mark');
      eq(String(r.color), color, id + ' の color');
      eq(String(r.emails), '', id + ' の emails');
      ok(r.active === true || String(r.active).toUpperCase() === 'TRUE', id + ' の active: ' + show(r.active));
    });
  });
  test('設定シートに §4.4 の既定値', () => {
    const map = {};
    w.table('設定').rows.forEach((r) => { map[String(r.key)] = r.value; });
    Object.keys(SPEC_SETTINGS).forEach((k) => {
      ok(Object.prototype.hasOwnProperty.call(map, k), '設定 ' + k + ' がありません');
      const v = typeof map[k] === 'boolean' ? (map[k] ? 'TRUE' : 'FALSE') : String(map[k]);
      eq(/^(true|false)$/i.test(v) ? v.toUpperCase() : v, SPEC_SETTINGS[k], '設定 ' + k);
    });
  });
  test('2 回目以降は作り直さない（同じ DB_ID・スプレッドシートは 1 つ）', () => {
    const id = w.props().DB_ID;
    w.boot(ADMIN, true);
    w.boot('director-n01@shinjinsha.jp');
    eq(w.props().DB_ID, id, 'DB_ID');
    const count = w.env.spreadsheetIds().filter((x) => w.env.openSpreadsheet(x).getName() === '本部掲示板 データ').length;
    eq(count, 1, '「本部掲示板 データ」の数');
  });
  test('setup()：デプロイした人が実行すると、フォルダとスプレッドシートを法人内（shinjinsha.jp）の管理者と共有（編集者）', () => {
    w.call(OWNER, 'setup');
    const p = w.props();
    const folderEditors = w.env.globals.DriveApp.getFolderById(p.ROOT_FOLDER_ID).getEditors().map((u) => u.getEmail());
    const ssEditors = w.env.globals.DriveApp.getFileById(p.DB_ID).getEditors().map((u) => u.getEmail());
    BOOT_ADMINS.filter((a) => a !== OWNER && /@shinjinsha\.jp$/.test(a)).forEach((a) => {
      ok(folderEditors.indexOf(a) >= 0, 'フォルダの編集者に ' + a + ' がいません（' + folderEditors.join(', ') + '）');
      ok(ssEditors.indexOf(a) >= 0, 'スプレッドシートの編集者に ' + a + ' がいません（' + ssEditors.join(', ') + '）');
    });
  });
  test('setup()：法人外のアドレス（gmail.com など）には、提出ファイル・DB を含むフォルダを共有しない（結果に明記）', () => {
    const msg = w.call(OWNER, 'setup');
    const p = w.props();
    const folderEditors = w.env.globals.DriveApp.getFolderById(p.ROOT_FOLDER_ID).getEditors().map((u) => u.getEmail());
    const ssEditors = w.env.globals.DriveApp.getFileById(p.DB_ID).getEditors().map((u) => u.getEmail());
    ok(!folderEditors.some((e) => !/@shinjinsha\.jp$/.test(e)), 'フォルダに法人外の編集者: ' + folderEditors.join(', '));
    ok(!ssEditors.some((e) => !/@shinjinsha\.jp$/.test(e)), 'スプレッドシートに法人外の編集者: ' + ssEditors.join(', '));
    ok(/法人外のアドレスのため共有しなかった管理者: tjn\.n\.kinoshita@gmail\.com/.test(msg), 'setup() の結果: ' + msg);
  });
  test('setup()：足りない列（管理者が消した列）を追加する', () => {
    const sh = w.sheet('連絡');
    const idx = w.header('連絡').indexOf('sample');
    ok(idx >= 0, 'sample 列がありません');
    sh.deleteColumn(idx + 1);
    ok(w.header('連絡').indexOf('sample') < 0, '列を消せていません');
    w.call(OWNER, 'setup');
    ok(w.header('連絡').indexOf('sample') >= 0, 'setup() 後も sample 列がありません');
  });
  test('setup() は管理者以外には実行できない', () => {
    w.registerDirectors();
    w.fail(D('n01'), 'setup', []);
    w.fail(GUEST, 'setup', []);
  });
});

/* =====================================================================
 * 2. スナップショットの形（§5.1）
 * ===================================================================== */

group('2. スナップショットの形（§5.1）', () => {
  const w = makeWorld('snapshot');
  w.registerDirectors();
  const sA = w.boot(ADMIN, true);
  const sD = w.boot(D('n01'), true);
  const sV = w.boot(GUEST, true);

  test('appVersion・today（JST の yyyy-MM-dd）・now（ISO）', () => {
    [sA, sD, sV].forEach((s) => {
      eq(s.appVersion, '2.0.0', 'appVersion');
      eq(s.today, jstDate(0), 'today');
      ok(isIso(s.now), 'now が ISO 文字列ではありません: ' + s.now);
      ok(Math.abs(new Date(s.now).getTime() - Date.now()) < 60000, 'now が現在時刻ではありません');
    });
  });
  test('user（管理者）：role admin・nurseryId null・表示名に「本部」', () => {
    deepEq(Object.keys(sA.user).sort(), ['canSelectNursery', 'displayName', 'email', 'nurseryId', 'role']);
    eq(sA.user.email, ADMIN);
    eq(sA.user.role, 'admin');
    eq(sA.user.nurseryId, null);
    eq(sA.user.canSelectNursery, false);
    ok(/本部/.test(sA.user.displayName), 'displayName: ' + sA.user.displayName);
  });
  test('settings：既定値・webAppUrl（ScriptApp）・maxFiles 5・型', () => {
    const s = sD.settings;
    eq(s.boardTitle, '本部掲示板');
    eq(s.orgName, '社会福祉法人 真人舎');
    eq(s.portalUrl, SPEC_SETTINGS.portalUrl);
    eq(s.webAppUrl, WEB_APP_URL, 'webAppUrl');
    eq(s.allowNurserySelect, false, 'allowNurserySelect');
    deepEq(s.categories, SPEC_CATEGORIES, 'categories');
    eq(s.maxFileMb, 10, 'maxFileMb');
    eq(s.maxFiles, 5, 'maxFiles');
  });
  test('nurseries：有効な園だけを order 順に・キーは {id,name,short,mark,color,order,addedAt}（メールを含まない）', () => {
    [sA, sD, sV].forEach((s) => {
      eq(s.nurseries.length, 10, '園の数');
      deepEq(s.nurseries.map((n) => n.id), NIDS, '並び順');
      s.nurseries.forEach((n) => deepEq(Object.keys(n).sort(), ['addedAt', 'color', 'id', 'mark', 'name', 'order', 'short'], n.id + ' のキー'));
      SPEC_NURSERIES.forEach(([id, order, name, short, mark, color], i) => {
        deepEq(s.nurseries[i], { id, name, short, mark, color, order, addedAt: '' }, id);
      });
    });
  });
  test('admin ブロックは管理者だけ', () => {
    ok(sA.admin, '管理者に admin がありません');
    ok(!('admin' in sD), '園長に admin があります');
    ok(!('admin' in sV), '未登録ユーザーに admin があります');
  });
  test('admin ブロックの中身（admins・bootstrapAdmins・全園とメール・設定の型・system・logs）', () => {
    const a = sA.admin;
    deepEq(a.admins, [], 'admins');
    deepEq(a.bootstrapAdmins, BOOT_ADMINS, 'bootstrapAdmins');
    eq(a.nurseries.length, 10, 'admin.nurseries');
    a.nurseries.forEach((n) => {
      ok(Array.isArray(n.emails), n.id + ' の emails が配列ではありません');
      deepEq(n.emails, [D(n.id)], n.id + ' の emails');
      eq(n.active, true, n.id + ' の active');
    });
    const s = a.settings;
    eq(s.allowNurserySelect, false, 'allowNurserySelect');
    eq(s.notifyDefault, true, 'notifyDefault');
    eq(s.autoRemind, false, 'autoRemind');
    eq(s.remindHour, 8, 'remindHour');
    eq(s.maxFileMb, 10, 'maxFileMb');
    deepEq(s.categories, SPEC_CATEGORIES, 'categories');
    eq(s.boardTitle, '本部掲示板', 'boardTitle');
    const p = w.props();
    ok(typeof a.system.dbUrl === 'string' && a.system.dbUrl.indexOf(p.DB_ID) >= 0, 'system.dbUrl: ' + a.system.dbUrl);
    ok(typeof a.system.folderUrl === 'string' && a.system.folderUrl.indexOf(p.ROOT_FOLDER_ID) >= 0, 'system.folderUrl: ' + a.system.folderUrl);
    eq(a.system.triggerInstalled, false, 'system.triggerInstalled');
    eq(typeof a.system.mailQuota, 'number', 'system.mailQuota の型');
    ok(Array.isArray(a.logs), 'logs が配列ではありません');
    ok(a.logs.length >= 1 && a.logs[0].action === 'settings.save', '最新の履歴が settings.save ではありません: ' + show(a.logs[0]));
    deepEq(Object.keys(a.logs[0]).sort(), ['action', 'actor', 'at', 'detail', 'noticeId', 'nurseryId', 'role'], 'Log のキー');
  });
  test('getBootstrap の引数：{fresh:true} は可・未知のキーはエラー', () => {
    ok(w.boot(D('n01'), true).user.role === 'director');
    w.fail(D('n01'), 'getBootstrap', [{ fresh: true, hack: 1 }]);
  });
});

/* =====================================================================
 * 3. 役割の判定（§2）
 * ===================================================================== */

group('3. 役割の判定（§2）', () => {
  const w = makeWorld('roles');
  w.registerDirectors({ extra: { n02: ['Encho.Two@ShinJinsha.JP'] } });

  test('コードの管理者 3 名は admin', () => {
    BOOT_ADMINS.forEach((a) => eq(w.boot(a).user.role, 'admin', a));
  });
  test('メールアドレスの大文字・前後の空白は区別しない', () => {
    eq(w.boot('  TJN.N.Kinoshita@GMAIL.com ').user.role, 'admin', '管理者');
    const u = w.boot('Director-N01@ShinJinsha.jp').user;
    eq(u.role, 'director', '園長');
    eq(u.nurseryId, 'n01', '園長の nurseryId');
  });
  test('園のメールに登録された人は director（nurseryId は自園・表示名は園名）', () => {
    const u = w.boot(D('n03')).user;
    eq(u.role, 'director');
    eq(u.nurseryId, 'n03');
    eq(u.displayName, 'かわせみこども園');
    eq(u.canSelectNursery, false);
  });
  test('設定に大文字で登録したメールも一致する', () => {
    const u = w.boot('encho.two@shinjinsha.jp').user;
    eq(u.role, 'director');
    eq(u.nurseryId, 'n02');
  });
  test('未登録の人は viewer（nurseryId null・canSelectNursery false・表示名「ゲスト」）', () => {
    const u = w.boot(GUEST).user;
    eq(u.role, 'viewer');
    eq(u.nurseryId, null);
    eq(u.canSelectNursery, false);
    eq(u.displayName, 'ゲスト');
    eq(u.email, GUEST);
  });
  test('メールアドレスを取得できない（空）人は viewer', () => {
    const u = w.boot('').user;
    eq(u.role, 'viewer');
    eq(u.email, '');
    eq(u.nurseryId, null);
  });
  test('設定の admins に追加した人は admin', () => {
    w.saveSettingsWith(ADMIN, (p) => { p.admins = ['boss@shinjinsha.jp']; });
    eq(w.boot('boss@shinjinsha.jp', true).user.role, 'admin');
  });
  test('管理者で、かつ園のメールにも登録されている人は admin・nurseryId はその園', () => {
    w.saveSettingsWith(ADMIN, (p) => { p.nurseries.find((n) => n.id === 'n05').emails.push('boss@shinjinsha.jp'); });
    const u = w.boot('boss@shinjinsha.jp', true).user;
    eq(u.role, 'admin');
    eq(u.nurseryId, 'n05');
  });
  test('allowNurserySelect=TRUE なら viewer だけ canSelectNursery=true', () => {
    w.saveSettingsWith(ADMIN, (p) => { p.settings.allowNurserySelect = true; });
    eq(w.boot(GUEST, true).user.canSelectNursery, true, 'viewer');
    eq(w.boot(GUEST).settings.allowNurserySelect, true, 'settings.allowNurserySelect');
    eq(w.boot(D('n01')).user.canSelectNursery, false, 'director');
    eq(w.boot(ADMIN).user.canSelectNursery, false, 'admin');
  });
});

/* =====================================================================
 * 4. 管理者専用の操作（§5.2）
 * ===================================================================== */

group('4. 管理者専用の操作は園長・未登録には実行できない（§5.2）', () => {
  const w = makeWorld('adminonly');
  w.registerDirectors();
  const id = w.notice({ responseType: 'submit', fields: FORM, title: '権限テスト' });
  const f = w.upload(D('n01'), id, 'n01').file;
  w.respond(D('n01'), id, 'n01', 'done', { answers: validAnswers(f) });
  const v = w.version(id);
  const snapA = w.boot(ADMIN, true);
  const cases = [
    ['saveNotice', [noticeInput({ title: '不正な作成' })]],
    ['saveNotice', [noticeInput({ id, version: v, title: '不正な更新' })]],
    ['setNoticeStatus', [{ id, version: v, status: 'archived' }]],
    ['deleteNotice', [{ id, version: v }]],
    ['reviewResponse', [{ noticeId: id, nurseryId: 'n01', action: 'approve' }]],
    ['sendReminder', [{ noticeId: id }]],
    ['saveSettings', [Object.assign(settingsPayload(snapA.admin), { admins: ['evil@shinjinsha.jp'] })]],
    ['exportResponses', [{ noticeId: id }]],
    ['loadSampleData', []],
    ['clearSampleData', []],
    ['uploadFile', [{ purpose: 'attachment', name: '様式.pdf', mime: 'application/pdf', data: b64('x') }]]
  ];
  [[D('n01'), '園長'], [GUEST, '未登録ユーザー'], ['', 'メールなし']].forEach(([as, label]) => {
    test(label + 'は ' + cases.length + ' 種類の管理者操作がすべてエラーになり、データも変わらない', () => {
      const fp = w.fingerprint();
      const mails = w.mails().length;
      const files = w.env.drive.list().length;
      cases.forEach(([fn, args]) => w.fail(as, fn, args));
      eq(w.fingerprint(), fp, 'データが変わりました');
      eq(w.mails().length, mails, 'メールが送られました');
      eq(w.env.drive.list().length, files, 'Drive にファイルが増えました');
    });
  });
  test('エディタ用の関数（setup・installDailyReminder・removeDailyReminder・dailyReminder）を園長が呼んでも何も起きない', () => {
    w.saveSettingsWith(ADMIN, (p) => { p.settings.autoRemind = true; });
    w.notice({ title: '期限切れの依頼', deadline: jstDate(-1) });
    const trig = w.env.triggers().length;
    const mails = w.mails().length;
    w.fail(D('n01'), 'setup', []);
    w.fail(D('n01'), 'installDailyReminder', []);
    w.fail(D('n01'), 'removeDailyReminder', []);
    eq(w.env.triggers().length, trig, 'トリガーの数が変わりました');
    [[], [{ triggerUid: '12345', authMode: 'FULL' }]].forEach((args) => {
      try { w.call(D('n01'), 'dailyReminder', ...args); } catch (e) { if (e instanceof AssertionError) throw e; }
    });
    eq(w.mails().length, mails, '園長の呼び出しでメールが送られました');
  });
});

/* =====================================================================
 * 5. 連絡の作成・編集（saveNotice）
 * ===================================================================== */

group('5. 連絡の作成・編集（saveNotice §4.1・§5.2）', () => {
  const w = makeWorld('notice');
  w.registerDirectors();
  let id, created;

  test('作成：id は nt_＋12 桁の 16 進・version 1・作成日時と公開日時（ISO）', () => {
    const res = w.admin('saveNotice', noticeInput({ title: '作成テスト', memo: '本部だけのメモ' }));
    ok(res.result && res.snapshot, '{result, snapshot} ではありません');
    id = res.result.id;
    ok(/^nt_[0-9a-f]{12}$/.test(id), 'id の形式: ' + id);
    eq(typeof res.result.mailed, 'number', 'result.mailed');
    created = N(res.snapshot, id);
    ok(created, 'snapshot に作成した連絡がありません');
    eq(created.version, 1, 'version');
    eq(created.status, 'published');
    ok(isIso(created.createdAt) && isIso(created.updatedAt) && isIso(created.publishedAt), '日時が ISO ではありません');
    eq(created.createdBy, ADMIN, 'createdBy');
    eq(created.memo, '本部だけのメモ');
    eq(created.sample, false, 'sample');
    eq(created.deadline, jstDate(5), 'deadline');
    deepEq(created.targets, [], 'targets');
  });
  test('下書き：publishedAt は空・園長には見えない', () => {
    const did = w.notice({ title: '下書きテスト', status: 'draft' });
    const n = N(w.boot(ADMIN), did);
    eq(n.status, 'draft');
    ok(!n.publishedAt, 'publishedAt: ' + n.publishedAt);
    ok(!N(w.boot(D('n01')), did), '園長に下書きが見えます');
    ok(!N(w.boot(GUEST), did), '未登録ユーザーに下書きが見えます');
  });
  test('更新：version が 1 増え、createdAt・createdBy は変わらない', () => {
    const res = w.call('master@shinjinsha.jp', 'saveNotice', noticeInput({ id, version: 1, title: '作成テスト（更新）' }));
    eq(res.result.id, id);
    const n = N(res.snapshot, id);
    eq(n.version, 2, 'version');
    eq(n.title, '作成テスト（更新）');
    eq(n.createdAt, created.createdAt, 'createdAt');
    eq(n.createdBy, ADMIN, 'createdBy');
    eq(n.updatedBy, 'master@shinjinsha.jp', 'updatedBy');
    ok(n.updatedAt >= created.updatedAt, 'updatedAt');
  });
  test('古い version での更新は競合エラー（データは変わらない）', () => {
    const fp = w.fingerprint();
    w.fail(ADMIN, 'saveNotice', [noticeInput({ id, version: 1, title: '古い版から' })]);
    eq(w.fingerprint(), fp, 'データが変わりました');
  });
  test('存在しない id の更新はエラー', () => {
    w.fail(ADMIN, 'saveNotice', [noticeInput({ id: 'nt_0123456789ab', version: 1 })]);
  });
  test('上限ちょうど（タイトル 120・本文 5000・メモ 1000 文字）は保存できる', () => {
    const nid = w.notice({ title: 'あ'.repeat(120), body: 'い'.repeat(5000), memo: 'う'.repeat(1000) });
    const n = N(w.boot(ADMIN), nid);
    eq(n.title.length, 120);
    eq(n.body.length, 5000);
    eq(n.memo.length, 1000);
  });

  test('上限ちょうどのフォーム（20 項目・選択肢 30 個）は保存できる', () => {
    const fields = Array.from({ length: 20 }, (_, i) => ({ id: 'f' + i, type: 'text', label: '項目' + i, required: false, options: [], help: '' }));
    fields[0] = { id: 'f0', type: 'checkbox', label: 'チェック', required: false, options: Array.from({ length: 30 }, (_, i) => '選択' + i), help: 'せ'.repeat(200) };
    const nid = w.notice({ responseType: 'submit', fields });
    const n = N(w.boot(ADMIN), nid);
    eq(n.fields.length, 20);
    eq(n.fields[0].options.length, 30);
  });

  const count = () => w.boot(ADMIN, true).notices.length;
  let before;
  test('タイトルが空・121 文字はエラー', () => {
    before = count();
    w.fail(ADMIN, 'saveNotice', [noticeInput({ title: '' })]);
    w.fail(ADMIN, 'saveNotice', [noticeInput({ title: '   ' })]);
    w.fail(ADMIN, 'saveNotice', [noticeInput({ title: 'あ'.repeat(121) })]);
  });
  test('本文 5001 文字・メモ 1001 文字はエラー', () => {
    w.fail(ADMIN, 'saveNotice', [noticeInput({ body: 'い'.repeat(5001) })]);
    w.fail(ADMIN, 'saveNotice', [noticeInput({ memo: 'う'.repeat(1001) })]);
  });
  test('カテゴリが設定にない・31 文字はエラー', () => {
    w.fail(ADMIN, 'saveNotice', [noticeInput({ category: '存在しないカテゴリ' })]);
    w.fail(ADMIN, 'saveNotice', [noticeInput({ category: 'か'.repeat(31) })]);
  });
  test('重要度・応答方法・公開状態の値が不正ならエラー（saveNotice で archived は不可）', () => {
    w.fail(ADMIN, 'saveNotice', [noticeInput({ importance: 'high' })]);
    w.fail(ADMIN, 'saveNotice', [noticeInput({ responseType: 'vote' })]);
    w.fail(ADMIN, 'saveNotice', [noticeInput({ status: 'archived' })]);
    w.fail(ADMIN, 'saveNotice', [noticeInput({ status: 'deleted' })]);
  });
  test('期限の日付・時刻の形式が不正ならエラー', () => {
    w.fail(ADMIN, 'saveNotice', [noticeInput({ deadline: '2026/12/01' })]);
    w.fail(ADMIN, 'saveNotice', [noticeInput({ deadline: '2026-02-30' })]);
    w.fail(ADMIN, 'saveNotice', [noticeInput({ deadline: jstDate(3), deadlineTime: '25:00' })]);
    w.fail(ADMIN, 'saveNotice', [noticeInput({ deadline: jstDate(3), deadlineTime: '9時' })]);
  });
  test('提出フォーム：21 項目・ID 不正・ID 重複・種類不正・名前 101 文字・選択肢 31 個／101 文字・説明 201 文字はエラー', () => {
    const fld = (o) => Object.assign({ id: 'a', type: 'text', label: '項目', required: false, options: [], help: '' }, o);
    const sub = (fields) => noticeInput({ responseType: 'submit', fields });
    w.fail(ADMIN, 'saveNotice', [sub(Array.from({ length: 21 }, (_, i) => fld({ id: 'f' + i })))]);
    w.fail(ADMIN, 'saveNotice', [sub([fld({ id: 'Bad-ID' })])]);
    w.fail(ADMIN, 'saveNotice', [sub([fld({ id: 'x'.repeat(25) })])]);
    w.fail(ADMIN, 'saveNotice', [sub([fld({ id: 'dup' }), fld({ id: 'dup' })])]);
    w.fail(ADMIN, 'saveNotice', [sub([fld({ type: 'password' })])]);
    w.fail(ADMIN, 'saveNotice', [sub([fld({ label: 'な'.repeat(101) })])]);
    w.fail(ADMIN, 'saveNotice', [sub([fld({ type: 'radio', options: Array.from({ length: 31 }, (_, i) => '選択' + i) })])]);
    w.fail(ADMIN, 'saveNotice', [sub([fld({ type: 'select', options: ['ち'.repeat(101)] })])]);
    w.fail(ADMIN, 'saveNotice', [sub([fld({ help: 'せ'.repeat(201) })])]);
  });
  test('添付：11 件・https 以外の URL（http・javascript:）・名前 201 文字はエラー', () => {
    const link = (o) => Object.assign({ kind: 'link', name: 'リンク', url: 'https://example.com/' }, o);
    w.fail(ADMIN, 'saveNotice', [noticeInput({ attachments: Array.from({ length: 11 }, () => link()) })]);
    w.fail(ADMIN, 'saveNotice', [noticeInput({ attachments: [link({ url: 'http://example.com/' })] })]);
    w.fail(ADMIN, 'saveNotice', [noticeInput({ attachments: [link({ url: 'javascript:alert(1)' })] })]);
    w.fail(ADMIN, 'saveNotice', [noticeInput({ attachments: [link({ name: 'め'.repeat(201) })] })]);
    w.fail(ADMIN, 'saveNotice', [noticeInput({ attachments: [link({ kind: 'script' })] })]);
  });
  test('対象園に存在しない園が含まれるとエラー', () => {
    w.fail(ADMIN, 'saveNotice', [noticeInput({ targets: ['n01', 'n99'] })]);
  });
  test('許可されていない項目（キー）があるとエラー', () => {
    w.fail(ADMIN, 'saveNotice', [Object.assign(noticeInput(), { createdBy: 'someone@else' })]);
    w.fail(ADMIN, 'saveNotice', [Object.assign(noticeInput(), { __proto_hack: 1 })]);
  });
  test('型が違う（タイトルがオブジェクト・pinned が文字列・fields が文字列・targets が文字列）とエラー', () => {
    w.fail(ADMIN, 'saveNotice', [noticeInput({ title: { a: 1 } })]);
    w.fail(ADMIN, 'saveNotice', [noticeInput({ pinned: 'yes' })]);
    w.fail(ADMIN, 'saveNotice', [noticeInput({ responseType: 'submit', fields: 'abc' })]);
    w.fail(ADMIN, 'saveNotice', [noticeInput({ targets: 'n01' })]);
  });
  test('引数が null・配列・文字列・なしでも実行時エラーにならず、日本語のエラー', () => {
    [[null], [[]], ['abc'], [42], []].forEach((args) => w.fail(ADMIN, 'saveNotice', args));
  });
  test('エラーになった保存では連絡が増えない', () => {
    eq(count(), before, '連絡の数');
  });
  test('履歴：notice.create・notice.update が記録される（actor・role・noticeId・detail 500 文字以内）', () => {
    ok(w.hasLog('notice.create', (r) => String(r.noticeId) === id && String(r.actor) === ADMIN && String(r.role) === 'admin'), 'notice.create がありません');
    ok(w.hasLog('notice.update', (r) => String(r.noticeId) === id && String(r.actor) === 'master@shinjinsha.jp'), 'notice.update がありません');
    w.logs().forEach((r) => ok(String(r.detail).length <= 500, 'detail が 500 文字を超えています'));
  });
});

/* =====================================================================
 * 6. 公開時のメール（§5.5）
 * ===================================================================== */

group('6. 公開時のメール（§5.5）', () => {
  const w = makeWorld('mail');
  w.registerDirectors({ without: ['n09', 'n10'], extra: { n01: ['vice-n01@shinjinsha.jp'] } });
  const body = 'Ａ'.repeat(300) + '【ここから先はメールに入らない】';
  let res, id;

  test('notify=true で公開：対象園ごとに 1 通（メールのない園には送らない）・mailed は送った件数', () => {
    const before = w.mails().length;
    res = w.admin('saveNotice', noticeInput({ title: '避難訓練の実施報告', body, notify: true, deadline: jstDate(3), deadlineTime: '17:00' }));
    id = res.result.id;
    const sent = w.mails().slice(before);
    eq(sent.length, 8, '送信数（メールのある 8 園）');
    eq(res.result.mailed, 8, 'result.mailed');
  });
  test('宛先はその園に登録されたメールすべて', () => {
    const m = w.mails().find((x) => x.recipients.indexOf(D('n01')) >= 0);
    ok(m, '東江こども園へのメールがありません');
    sameSet(m.recipients, [D('n01'), 'vice-n01@shinjinsha.jp'], '宛先');
    ok(!w.mails().some((x) => x.recipients.some((r) => /n09|n10/.test(r))), 'メールのない園に送っています');
  });
  test('件名は【本部掲示板】＋タイトル', () => {
    const m = w.mails().find((x) => x.recipients.indexOf(D('n02')) >= 0);
    eq(m.subject, '【本部掲示板】避難訓練の実施報告');
  });
  test('本文：タイトル・期限・応答方法・本文の先頭 300 文字・掲示板へのリンク（webAppUrl?notice=id）・ポータル URL', () => {
    const m = w.mails().find((x) => x.recipients.indexOf(D('n02')) >= 0);
    ok(m.body.indexOf('避難訓練の実施報告') >= 0, 'タイトルがありません');
    ok(/期限/.test(m.body), '「期限」がありません');
    ok(m.body.indexOf('■ お願いしたいこと：内容をご確認のうえ、掲示板の「確認しました」ボタンを押してください') >= 0, 'お願いしたいこと（確認しました ボタン）がありません');
    ok(m.body.indexOf('応答方法') < 0 && m.body.indexOf('確認のみ') < 0, '設定用の言葉（応答方法・確認のみ）が残っています');
    ok(m.body.indexOf('■ 連絡：避難訓練の実施報告') >= 0, '「■ 連絡：」がありません');
    ok(m.body.indexOf('（続きは掲示板でご覧ください）') >= 0, '300 文字で切ったときの案内がありません');
    ok(m.body.indexOf('Ａ'.repeat(299)) >= 0, '本文の先頭 300 文字がありません');   // 300 文字目が「…」になる実装も可
    ok(m.body.indexOf('【ここから先はメールに入らない】') < 0, '本文が 300 文字で切られていません');
    ok(m.body.indexOf(WEB_APP_URL + '?notice=' + id) >= 0, '掲示板へのリンクがありません');
    ok(m.body.indexOf(SPEC_SETTINGS.portalUrl) >= 0, 'ポータルの URL がありません');
    ok(m.htmlBody && m.htmlBody.indexOf('避難訓練の実施報告') >= 0, 'htmlBody がありません');
  });
  test('至急は件名が【本部掲示板】【至急】＋タイトル', () => {
    const before = w.mails().length;
    w.notice({ title: '至急の連絡', importance: 'urgent', notify: true, targets: ['n03'] });
    const m = w.mails().slice(before);
    eq(m.length, 1, '送信数');
    eq(m[0].subject, '【本部掲示板】【至急】至急の連絡');
  });
  test('対象園を絞ると、その園だけに送る', () => {
    const before = w.mails().length;
    const r = w.admin('saveNotice', noticeInput({ title: '2 園だけ', notify: true, targets: ['n04', 'n10'] }));
    const m = w.mails().slice(before);
    eq(m.length, 1, '送信数（n10 はメールなし）');
    deepEq(m[0].recipients, [D('n04')]);
    eq(r.result.mailed, 1, 'mailed');
  });
  test('notify=false や下書きでは送らない（下書きを公開に更新したときに送る）', () => {
    const before = w.mails().length;
    w.notice({ title: '通知なし', notify: false });
    const did = w.notice({ title: '下書き通知', notify: true, status: 'draft' });
    eq(w.mails().length, before, '送信されました');
    const r = w.admin('saveNotice', noticeInput({ id: did, version: 1, title: '下書き通知', notify: true, status: 'published' }));
    eq(r.result.mailed, 8, '公開時の mailed');
  });
  test('1 つの園への送信に失敗しても、ほかの園には送る（宛先ごとの try/catch）', () => {
    w.env.setFailingMailAddresses([D('n02')]);
    const before = w.mails().length;
    const r = w.allowingConsoleErrors(() => w.admin('saveNotice', noticeInput({ title: '一部失敗', notify: true })));
    w.env.setFailingMailAddresses([]);
    const m = w.mails().slice(before);
    eq(m.length, 7, '送信できた数');
    eq(r.result.mailed, 7, 'mailed');
  });
  test('1 日の送信上限に達していてもエラーにならず mailed=0', () => {
    w.env.setMailQuota(0);
    const r = w.allowingConsoleErrors(() => w.admin('saveNotice', noticeInput({ title: '上限', notify: true })));
    w.env.setMailQuota(1500);
    eq(r.result.mailed, 0, 'mailed');
  });
});

/* =====================================================================
 * 7. 公開状態・削除（setNoticeStatus・deleteNotice）
 * ===================================================================== */

group('7. 公開状態の変更と削除（setNoticeStatus・deleteNotice）', () => {
  const w = makeWorld('status');
  w.registerDirectors();
  const id = w.notice({ title: '状態テスト', status: 'draft' });

  test('下書き → 公開 → アーカイブ（version が 1 ずつ増え、snapshot を返す）', () => {
    let r = w.admin('setNoticeStatus', { id, version: 1, status: 'published' });
    ok(r.result && r.snapshot, '{result, snapshot} ではありません');
    eq(N(r.snapshot, id).status, 'published');
    eq(N(r.snapshot, id).version, 2);
    ok(isIso(N(r.snapshot, id).publishedAt), '公開で publishedAt が入っていません');
    w.respond(D('n01'), id, 'n01', 'done');
    r = w.admin('setNoticeStatus', { id, version: 2, status: 'archived' });
    eq(N(r.snapshot, id).status, 'archived');
    eq(N(r.snapshot, id).version, 3);
  });
  test('アーカイブした連絡も園長に見える（報告の状態も）', () => {
    const s = w.boot(D('n02'));
    eq(N(s, id).status, 'archived');
    eq(R(s, id, 'n01').state, 'done');
  });
  test('古い version・不正な状態はエラー', () => {
    w.fail(ADMIN, 'setNoticeStatus', [{ id, version: 1, status: 'published' }]);
    w.fail(ADMIN, 'setNoticeStatus', [{ id, version: 3, status: 'deleted' }]);
    w.fail(ADMIN, 'setNoticeStatus', [{ id: 'nt_ffffffffffff', version: 1, status: 'published' }]);
  });
  test('下書きに戻すと、園長のスナップショットから連絡も報告も消える', () => {
    w.admin('setNoticeStatus', { id, version: 3, status: 'draft' });
    const s = w.boot(D('n01'));
    ok(!N(s, id), '連絡が見えます');
    ok(!s.responses.some((r) => r.noticeId === id), '報告が見えます');
    ok(N(w.boot(ADMIN), id), '管理者には見えるはず');
  });
  test('deleteNotice：連絡と、その報告の行を削除する', () => {
    const v = w.version(id);
    const r = w.admin('deleteNotice', { id, version: v });
    ok(!N(r.snapshot, id), 'snapshot に残っています');
    ok(!w.table('連絡').rows.some((x) => String(x.id) === id), '連絡シートに残っています');
    ok(!w.table('報告').rows.some((x) => String(x.noticeId) === id), '報告シートに残っています');
  });
  test('deleteNotice：古い version・存在しない連絡はエラー', () => {
    const nid = w.notice({ title: '削除の競合' });
    w.admin('saveNotice', noticeInput({ id: nid, version: 1, title: '削除の競合（更新）' }));
    w.fail(ADMIN, 'deleteNotice', [{ id: nid, version: 1 }]);
    ok(N(w.boot(ADMIN, true), nid), '古い version で削除されました');
    w.fail(ADMIN, 'deleteNotice', [{ id: 'nt_ffffffffffff', version: 1 }]);
  });
  test('履歴：notice.publish・notice.archive・notice.draft・notice.delete', () => {
    ['notice.publish', 'notice.archive', 'notice.draft', 'notice.delete'].forEach((a) => ok(w.hasLog(a, (r) => String(r.noticeId) === id), a + ' がありません'));
  });
});

/* =====================================================================
 * 8. 報告：確認のみ（ack）と共通の規則（§5.3）
 * ===================================================================== */

group('8. 報告：確認のみ（ack）と共通の規則（§5.3）', () => {
  const w = makeWorld('ack');
  w.registerDirectors();
  const id = w.notice({ title: '確認のお願い', responseType: 'ack' });
  let first;

  test('園長が自園の「確認しました」→ done（doneAt・late=false・proxy=false・version）・{result:{state}, snapshot}', () => {
    const res = w.call(D('n01'), 'respond', { noticeId: id, nurseryId: 'n01', action: 'done', requestId: 'same-request-1' });
    deepEq(res.result, { state: 'done' }, 'result');
    first = R(res.snapshot, id, 'n01');
    ok(first, 'snapshot に報告がありません');
    eq(first.state, 'done');
    ok(isIso(first.doneAt), 'doneAt: ' + first.doneAt);
    eq(first.late, false, 'late');
    eq(first.proxy, false, 'proxy');
    eq(first.reviewed, false, 'reviewed');
    eq(typeof first.version, 'number', 'version の型');
  });
  test('同じ requestId の再送は何も変えない（冪等）', () => {
    const logs = w.logs().length;
    const res = w.call(D('n01'), 'respond', { noticeId: id, nurseryId: 'n01', action: 'withdraw', requestId: 'same-request-1' });
    ok(res.snapshot, 'snapshot がありません');
    const r = R(res.snapshot, id, 'n01');
    eq(r.state, 'done', '状態が変わりました');
    eq(r.version, first.version, 'version が変わりました');
    eq(r.updatedAt, first.updatedAt, 'updatedAt が変わりました');
    eq(w.logs().length, logs, '履歴が増えました');
  });
  test('「対応中」は確認のみ（ack）では使えない', () => {
    w.fail(D('n02'), 'respond', [{ noticeId: id, nurseryId: 'n02', action: 'progress', requestId: 'x1' }]);
  });
  test('取り消し（withdraw）→ pending・reviewed=false・version が増える', () => {
    const res = w.respond(D('n01'), id, 'n01', 'withdraw');
    eq(res.result.state, 'pending');
    const r = R(res.snapshot, id, 'n01');
    eq(r.state, 'pending');
    eq(r.reviewed, false);
    ok(r.version > first.version, 'version が増えていません');
  });
  test('他園の報告はできない（データは変わらない）', () => {
    const fp = w.fingerprint();
    w.fail(D('n01'), 'respond', [{ noticeId: id, nurseryId: 'n02', action: 'done', requestId: 'x2' }]);
    eq(w.fingerprint(), fp, 'データが変わりました');
  });
  test('対象外の園は報告できない（管理者の代理でも）', () => {
    const tid = w.notice({ title: '2 園だけ', targets: ['n01', 'n02'] });
    w.fail(D('n03'), 'respond', [{ noticeId: tid, nurseryId: 'n03', action: 'done', requestId: 'x3' }]);
    w.fail(ADMIN, 'respond', [{ noticeId: tid, nurseryId: 'n03', action: 'done', requestId: 'x4' }]);
    eq(w.respond(D('n02'), tid, 'n02', 'done').result.state, 'done');
  });
  test('未登録（viewer）は報告できない', () => {
    w.fail(GUEST, 'respond', [{ noticeId: id, nurseryId: 'n04', action: 'done', requestId: 'x5' }]);
    w.fail('', 'respond', [{ noticeId: id, nurseryId: 'n04', action: 'done', requestId: 'x6' }]);
  });
  test('管理者は代理で報告できる（proxy=true）', () => {
    const res = w.respond(ADMIN, id, 'n05', 'done');
    eq(res.result.state, 'done');
    eq(R(res.snapshot, id, 'n05').proxy, true, '管理者から見た proxy');
    eq(R(w.boot(D('n05')), id, 'n05').proxy, true, '園長から見た proxy');
  });
  test('アーカイブ済みは「この連絡は受付を終了しています。」', () => {
    const aid = w.notice({ title: 'アーカイブ' });
    w.admin('setNoticeStatus', { id: aid, version: 1, status: 'archived' });
    const e = w.fail(D('n01'), 'respond', [{ noticeId: aid, nurseryId: 'n01', action: 'done', requestId: 'x7' }]);
    ok(e.message.indexOf('この連絡は受付を終了しています。') >= 0, 'メッセージ: ' + e.message);
  });
  test('下書き・存在しない連絡は「見つからない」扱い（受付終了とは言わない）', () => {
    const did = w.notice({ title: '下書き', status: 'draft' });
    const e = w.fail(D('n01'), 'respond', [{ noticeId: did, nurseryId: 'n01', action: 'done', requestId: 'x8' }]);
    ok(e.message.indexOf('受付を終了') < 0, '下書きで「受付を終了」と表示: ' + e.message);
    w.fail(D('n01'), 'respond', [{ noticeId: 'nt_0123456789ab', nurseryId: 'n01', action: 'done', requestId: 'x9' }]);
  });
  test('お知らせのみ（none）には報告できない', () => {
    const nid = w.notice({ title: 'お知らせ', responseType: 'none', deadline: '' });
    w.fail(D('n01'), 'respond', [{ noticeId: nid, nurseryId: 'n01', action: 'done', requestId: 'x10' }]);
  });
  test('action・id の形式が不正ならエラー、引数が null でも実行時エラーにならない', () => {
    w.fail(D('n01'), 'respond', [{ noticeId: id, nurseryId: 'n01', action: 'approve', requestId: 'x11' }]);
    w.fail(D('n01'), 'respond', [{ noticeId: 'abc', nurseryId: 'n01', action: 'done', requestId: 'x12' }]);
    w.fail(D('n01'), 'respond', [{ noticeId: id, nurseryId: { $ne: 1 }, action: 'done', requestId: 'x13' }]);
    w.fail(D('n01'), 'respond', [null]);
    w.fail(D('n01'), 'respond', ['abc']);
    w.fail(D('n01'), 'respond', []);
  });
  test('対象 [] は「有効な全園」：無効にした園は報告できない', () => {
    w.saveSettingsWith(ADMIN, (p) => { p.nurseries.find((n) => n.id === 'n10').active = false; });
    w.fail(ADMIN, 'respond', [{ noticeId: id, nurseryId: 'n10', action: 'done', requestId: 'x14' }]);
    w.saveSettingsWith(ADMIN, (p) => { p.nurseries.find((n) => n.id === 'n10').active = true; });
  });
  test('allowNurserySelect=TRUE なら未登録でも、園長が未登録の園を選んで報告できる（proxy=false）', () => {
    w.saveSettingsWith(ADMIN, (p) => { p.settings.allowNurserySelect = true; p.nurseries.find((n) => n.id === 'n06').emails = []; });
    try {
      const res = w.respond(GUEST, id, 'n06', 'done');
      eq(res.result.state, 'done');
      eq(R(w.boot(ADMIN), id, 'n06').proxy, false, 'proxy');
    } finally {
      w.saveSettingsWith(ADMIN, (p) => { p.settings.allowNurserySelect = false; p.nurseries.find((n) => n.id === 'n06').emails = [D('n06')]; });
    }
  });
  test('allowNurserySelect=TRUE でも、園長が登録済みの園は未登録アカウントから報告・アップロードできない（上書き防止）', () => {
    const sid = w.notice({ title: '登録済みの園の上書き', responseType: 'submit', fields: FORM });
    const f = w.upload(D('n01'), sid, 'n01').file;
    w.respond(D('n01'), sid, 'n01', 'done', { answers: validAnswers(f) });
    w.admin('reviewResponse', { noticeId: sid, nurseryId: 'n01', action: 'approve' });
    w.saveSettingsWith(ADMIN, (p) => { p.settings.allowNurserySelect = true; p.nurseries.find((n) => n.id === 'n10').emails = []; });
    try {
      const fp = w.fingerprint();
      ['progress', 'withdraw', 'done'].forEach((action, i) => {
        w.fail(GUEST, 'respond', [{ noticeId: sid, nurseryId: 'n01', action, answers: action === 'withdraw' ? undefined : {}, requestId: 'ow-' + i }],
          /園長のアカウントが登録されています/);
      });
      w.fail(GUEST, 'uploadFile', [{ purpose: 'response', noticeId: sid, nurseryId: 'n01', name: 'a.pdf', mime: 'application/pdf', data: b64('x') }],
        /園長のアカウントが登録されています/);
      eq(w.fingerprint(), fp, 'データが変わりました');
      const r = R(w.boot(ADMIN, true), sid, 'n01');
      eq(r.state, 'done', '東江の状態');
      eq(r.reviewed, true, '本部確認');
      eq(r.answers.count, '12', '東江の回答');
      // 未登録の園（n10）は選べる・アップロードできる
      ok(w.upload(GUEST, sid, 'n10').file.fileId, '未登録の園へのアップロード');
      const sV = w.boot(GUEST, true);
      eq(sV.nurseries.find((n) => n.id === 'n10').selectable, true, 'n10 の selectable');
      eq(sV.nurseries.find((n) => n.id === 'n01').selectable, false, 'n01 の selectable');
      ok(!('selectable' in w.boot(D('n02'), true).nurseries[0]), '園長のスナップショットに selectable があります');
    } finally {
      w.saveSettingsWith(ADMIN, (p) => { p.settings.allowNurserySelect = false; p.nurseries.find((n) => n.id === 'n10').emails = [D('n10')]; });
    }
  });
  test('履歴：response.done・response.withdraw（actor・noticeId・nurseryId つき）', () => {
    ok(w.hasLog('response.done', (r) => String(r.noticeId) === id && String(r.nurseryId) === 'n01' && String(r.actor) === D('n01')), 'response.done がありません');
    ok(w.hasLog('response.withdraw', (r) => String(r.noticeId) === id && String(r.nurseryId) === 'n01'), 'response.withdraw がありません');
  });
});

/* =====================================================================
 * 9. 報告：対応して完了報告（task）
 * ===================================================================== */

group('9. 報告：対応して完了報告（task）', () => {
  const w = makeWorld('task');
  w.registerDirectors();
  const id = w.notice({ title: '備品の点検', responseType: 'task' });

  test('「対応中にする」（コメント付き）→ in_progress・コメントを保存', () => {
    const res = w.respond(D('n01'), id, 'n01', 'progress', { comment: '来週点検します' });
    eq(res.result.state, 'in_progress');
    const r = R(res.snapshot, id, 'n01');
    eq(r.state, 'in_progress');
    eq(r.comment, '来週点検します');
    ok(!r.doneAt, 'doneAt が入っています');
  });
  test('「完了を報告」（コメント付き）→ done', () => {
    const res = w.respond(D('n01'), id, 'n01', 'done', { comment: '点検しました。不足なし。' });
    const r = R(res.snapshot, id, 'n01');
    eq(r.state, 'done');
    eq(r.comment, '点検しました。不足なし。');
    ok(isIso(r.doneAt), 'doneAt');
  });
  test('コメントは 1000 文字まで（1001 文字はエラー）', () => {
    eq(w.respond(D('n02'), id, 'n02', 'progress', { comment: 'こ'.repeat(1000) }).result.state, 'in_progress');
    w.fail(D('n02'), 'respond', [{ noticeId: id, nurseryId: 'n02', action: 'done', comment: 'こ'.repeat(1001), requestId: 'c1' }]);
    w.fail(D('n02'), 'respond', [{ noticeId: id, nurseryId: 'n02', action: 'done', comment: { text: 'x' }, requestId: 'c2' }]);
  });
  test('取り消し（withdraw）してもコメントは下書きとして残る', () => {
    const res = w.respond(D('n01'), id, 'n01', 'withdraw');
    const r = R(res.snapshot, id, 'n01');
    eq(r.state, 'pending');
    eq(r.comment, '点検しました。不足なし。');
  });
  test('履歴：response.progress', () => {
    ok(w.hasLog('response.progress', (r) => String(r.noticeId) === id && String(r.nurseryId) === 'n01'), 'response.progress がありません');
  });
});

/* =====================================================================
 * 10. 報告：提出・回答（submit）
 * ===================================================================== */

group('10. 報告：提出・回答（submit）', () => {
  const w = makeWorld('submit');
  w.registerDirectors();
  const id = w.notice({ title: '研修の出欠', responseType: 'submit', fields: FORM });
  const other = w.notice({ title: '別の提出', responseType: 'submit', fields: FORM });
  let file;

  test('必須項目が空のままでは「提出する」（done）はエラー', () => {
    w.fail(D('n01'), 'respond', [{ noticeId: id, nurseryId: 'n01', action: 'done', answers: { name: '山田' }, requestId: 's1' }]);
    const a = validAnswers(null);
    w.fail(D('n01'), 'respond', [{ noticeId: id, nurseryId: 'n01', action: 'done', answers: a, requestId: 's2' }], null);
    a.name = '';
    w.fail(D('n01'), 'respond', [{ noticeId: id, nurseryId: 'n01', action: 'done', answers: a, requestId: 's3' }]);
  });
  test('「一時保存」（progress）は必須が空でも保存できる', () => {
    const res = w.respond(D('n01'), id, 'n01', 'progress', { answers: { name: '山田', count: '3' }, comment: '途中です' });
    eq(res.result.state, 'in_progress');
    const r = R(res.snapshot, id, 'n01');
    eq(r.answers.name, '山田');
    eq(r.answers.count, '3');
  });
  test('型の検査：数値・日付・選択肢（ラジオ・セレクト）・チェックボックス', () => {
    file = w.upload(D('n01'), id, 'n01').file;
    const bad = (patch) => w.fail(D('n01'), 'respond', [{ noticeId: id, nurseryId: 'n01', action: 'done', answers: Object.assign(validAnswers(file), patch), requestId: 'bad-' + (++reqSeq) }]);
    bad({ count: 'たくさん' });
    bad({ day: '2026/13/45' });
    bad({ day: 'あした' });
    bad({ kind: 'その他' });
    bad({ sel: '夜' });
    bad({ opts: ['水', 'お酒'] });
    bad({ opts: '水' });
  });
  test('フォームにない項目（キー）があるとエラー', () => {
    w.fail(D('n01'), 'respond', [{ noticeId: id, nurseryId: 'n01', action: 'done', answers: Object.assign(validAnswers(file), { hacker: 'x' }), requestId: 's4' }]);
  });
  test('アップロードしていないファイル（偽の fileId）では提出できない', () => {
    const forged = { fileId: '1forgedFileId0000000000000000000', name: 'x.pdf', url: 'https://drive.google.com/file/d/1forgedFileId0000000000000000000/view', mime: 'application/pdf', size: 10 };
    w.fail(D('n01'), 'respond', [{ noticeId: id, nurseryId: 'n01', action: 'done', answers: validAnswers(forged), requestId: 's5' }]);
  });
  test('他園・別の連絡のためにアップロードしたファイルは使えない', () => {
    const f2 = w.upload(D('n02'), id, 'n02').file;
    w.fail(D('n01'), 'respond', [{ noticeId: id, nurseryId: 'n01', action: 'done', answers: validAnswers(f2), requestId: 's6' }]);
    const f3 = w.upload(D('n01'), other, 'n01').file;
    w.fail(D('n01'), 'respond', [{ noticeId: id, nurseryId: 'n01', action: 'done', answers: validAnswers(f3), requestId: 's7' }]);
  });
  test('正しい回答とアップロードしたファイルで提出できる（answers・files に fieldId つきで記録）', () => {
    const res = w.respond(D('n01'), id, 'n01', 'done', { answers: validAnswers(file), comment: 'よろしくお願いします' });
    eq(res.result.state, 'done');
    const r = R(res.snapshot, id, 'n01');
    eq(r.state, 'done');
    eq(r.answers.name, '山田 花子');
    eq(r.answers.count, '12');
    eq(r.answers.day, jstDate(7));
    eq(r.answers.kind, '園児');
    deepEq(r.answers.opts, ['水', '毛布']);
    eq(r.answers.sel, '午前');
    ok(Array.isArray(r.answers.file) && r.answers.file.length === 1 && r.answers.file[0].fileId === file.fileId, 'answers.file: ' + show(r.answers.file));
    ok(Array.isArray(r.files) && r.files.some((x) => x.fileId === file.fileId && x.fieldId === 'file' && x.url === file.url), 'files: ' + show(r.files));
    eq(r.late, false);
  });
  test('本部が差し戻し → 再提出で returnReason が消え reviewed=false', () => {
    w.admin('reviewResponse', { noticeId: id, nurseryId: 'n01', action: 'approve' });
    w.admin('reviewResponse', { noticeId: id, nurseryId: 'n01', action: 'return', reason: '人数を確認してください' });
    eq(R(w.boot(D('n01')), id, 'n01').returnReason, '人数を確認してください');
    const res = w.respond(D('n01'), id, 'n01', 'done', { answers: Object.assign(validAnswers(file), { count: '13' }) });
    const r = R(res.snapshot, id, 'n01');
    eq(r.state, 'done');
    ok(!r.returnReason, 'returnReason が残っています: ' + r.returnReason);
    eq(r.reviewed, false, 'reviewed');
  });
  test('提出済みのファイルは、確認トークン（キャッシュ）が消えても再提出に使える', () => {
    w.env.clearCaches();
    const res = w.respond(D('n01'), id, 'n01', 'done', { answers: Object.assign(validAnswers(file), { count: '14' }) });
    eq(R(res.snapshot, id, 'n01').answers.count, '14');
  });
  test('期限後の提出は late=true、期限前は late=false', () => {
    const cases = [
      ['昨日まで', { deadline: jstDate(-1) }, true],
      ['今日 00:00 まで', { deadline: jstDate(0), deadlineTime: '00:00' }, true],
      ['明日まで', { deadline: jstDate(1) }, false],
      ['期限なし', { deadline: '' }, false]
    ];
    if (jstMinutesNow() < 23 * 60 + 58) cases.push(['今日まで（時刻なし＝23:59）', { deadline: jstDate(0) }, false]);
    cases.forEach(([label, over, late]) => {
      const nid = w.notice(Object.assign({ title: '期限 ' + label, responseType: 'ack' }, over));
      const r = R(w.respond(D('n03'), nid, 'n03', 'done').snapshot, nid, 'n03');
      eq(r.late, late, label + ' の late');
    });
  });
});

/* =====================================================================
 * 11. ファイルのアップロード（§5.4）
 * ===================================================================== */

group('11. ファイルのアップロード（uploadFile §5.4）', () => {
  const w = makeWorld('upload');
  w.registerDirectors();
  const id = w.notice({ title: '提出ファイル', responseType: 'submit', fields: FORM });
  let res;

  test('戻り値は {file:{fileId,name,url,mime,size}}（snapshot なし）・size はデコード後のバイト数', () => {
    const content = 'テスト用 PDF の中身';
    res = w.upload(D('n01'), id, 'n01', { data: b64(content) });
    ok(res.file, 'file がありません');
    ok(!('snapshot' in res), 'snapshot を返しています');
    deepEq(Object.keys(res.file).sort(), ['fileId', 'mime', 'name', 'size', 'url']);
    eq(res.file.size, Buffer.byteLength(content), 'size');
    eq(res.file.mime, 'application/pdf');
    ok(/^https:\/\//.test(res.file.url), 'url: ' + res.file.url);
  });
  test('Drive の 提出ファイル/<noticeId>/ に「<略称>_<yyyyMMdd-HHmm>_<名前>」で保存（中身もそのまま）', () => {
    const p = w.env.drive.path(res.file.fileId);
    ok(p.endsWith('本部掲示板/提出ファイル/' + id + '/' + w.env.drive.get(res.file.fileId).getName()), 'パス: ' + p);
    ok(/^東江_\d{8}-\d{4}_報告書\.pdf$/.test(w.env.drive.get(res.file.fileId).getName()), 'ファイル名: ' + w.env.drive.get(res.file.fileId).getName());
    eq(w.env.drive.readText(res.file.fileId), 'テスト用 PDF の中身', '中身');
  });
  test('共有設定は「ドメイン内でリンクを知っている人が閲覧可」', () => {
    const f = w.env.drive.list().find((x) => x.id === res.file.fileId);
    eq(f.access, 'DOMAIN_WITH_LINK');
    eq(f.permission, 'VIEW');
  });
  test('確認トークン upl_<fileId> をキャッシュに 6 時間（noticeId・nurseryId を含む）', () => {
    const c = w.env.inspectCache('script', 'upl_' + res.file.fileId);
    ok(c, 'キャッシュにトークンがありません');
    eq(c.ttl, 21600, 'TTL');
    const t = JSON.parse(c.value);
    eq(t.noticeId, id);
    eq(t.nurseryId, 'n01');
  });
  test('ファイル名の禁止文字（/\\:*?"<>|）を除き、長い名前は 120 文字以内に', () => {
    const r1 = w.upload(D('n01'), id, 'n01', { name: 'a/b\\c:d*e?f"g<h>i|j.pdf' });
    ok(!/[\/\\:*?"<>|]/.test(r1.file.name), 'name: ' + r1.file.name);
    ok(!/[\/\\:*?"<>|]/.test(w.env.drive.get(r1.file.fileId).getName()), 'Drive の名前: ' + w.env.drive.get(r1.file.fileId).getName());
    const r2 = w.upload(D('n01'), id, 'n01', { name: 'な'.repeat(300) + '.pdf' });
    const stored = w.env.drive.get(r2.file.fileId).getName();
    const original = stored.replace(/^東江_\d{8}-\d{4}_/, '');
    ok(Array.from(original).length <= 120, '元の名前の部分が 120 文字を超えています（' + Array.from(original).length + '）');
  });
  test('危険な種類（.exe .bat .cmd .js .vbs .scr .msi .ps1 .sh・application/x-msdownload）は拒否', () => {
    ['exe', 'bat', 'cmd', 'js', 'vbs', 'scr', 'msi', 'ps1', 'sh', 'EXE'].forEach((ext) => {
      w.fail(D('n01'), 'uploadFile', [{ purpose: 'response', noticeId: id, nurseryId: 'n01', name: 'a.' + ext, mime: 'application/octet-stream', data: b64('x') }]);
    });
    w.fail(D('n01'), 'uploadFile', [{ purpose: 'response', noticeId: id, nurseryId: 'n01', name: 'setup.pdf', mime: 'application/x-msdownload', data: b64('x') }]);
  });
  test('最大サイズ（maxFileMb）を超えるとエラー', () => {
    w.saveSettingsWith(ADMIN, (p) => { p.settings.maxFileMb = 1; });
    const ok1 = w.upload(D('n01'), id, 'n01', { data: Buffer.alloc(1024 * 1024, 65).toString('base64') });
    eq(ok1.file.size, 1024 * 1024, '1MB ちょうど');
    w.fail(D('n01'), 'uploadFile', [{ purpose: 'response', noticeId: id, nurseryId: 'n01', name: 'big.pdf', mime: 'application/pdf', data: Buffer.alloc(1024 * 1024 + 1, 65).toString('base64') }]);
    w.saveSettingsWith(ADMIN, (p) => { p.settings.maxFileMb = 10; });
  });
  test('他園の提出用・未登録ユーザーはアップロードできない', () => {
    w.fail(D('n01'), 'uploadFile', [{ purpose: 'response', noticeId: id, nurseryId: 'n02', name: 'a.pdf', mime: 'application/pdf', data: b64('x') }]);
    w.fail(GUEST, 'uploadFile', [{ purpose: 'response', noticeId: id, nurseryId: 'n02', name: 'a.pdf', mime: 'application/pdf', data: b64('x') }]);
  });
  test('管理者の添付（purpose: attachment）は 本部添付 フォルダに保存', () => {
    const r = w.admin('uploadFile', { purpose: 'attachment', name: '様式.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', data: b64('xlsx') });
    ok(/本部掲示板\/本部添付\//.test(w.env.drive.path(r.file.fileId)), 'パス: ' + w.env.drive.path(r.file.fileId));
  });
  test('アーカイブ済みの連絡にはアップロードできない', () => {
    w.admin('setNoticeStatus', { id, version: w.version(id), status: 'archived' });
    w.fail(D('n01'), 'uploadFile', [{ purpose: 'response', noticeId: id, nurseryId: 'n01', name: 'a.pdf', mime: 'application/pdf', data: b64('x') }]);
  });
  test('base64 が壊れている・空のデータはエラー', () => {
    const nid = w.notice({ title: 'base64', responseType: 'submit', fields: FORM });
    w.fail(D('n01'), 'uploadFile', [{ purpose: 'response', noticeId: nid, nurseryId: 'n01', name: 'a.pdf', mime: 'application/pdf', data: '!!!これは base64 ではない!!!' }]);
    w.fail(D('n01'), 'uploadFile', [{ purpose: 'response', noticeId: nid, nurseryId: 'n01', name: 'a.pdf', mime: 'application/pdf', data: '' }]);
  });
  test('ドメイン共有を設定できないアカウントでもアップロード自体は成功する', () => {
    const nid = w.notice({ title: '共有失敗', responseType: 'submit', fields: FORM });
    w.env.setSharingFails(true);
    try {
      const r = w.allowingConsoleErrors(() => w.upload(D('n01'), nid, 'n01'));
      ok(r.file && r.file.fileId, 'アップロードできませんでした');
    } finally { w.env.setSharingFails(false); }
  });
});

/* =====================================================================
 * 12. 表示範囲（§5.1：報告の内容は 本部・自園・shareResponses のときだけ）
 * ===================================================================== */

group('12. 表示範囲：報告の内容と管理者専用の項目（§5.1）', () => {
  const w = makeWorld('visibility');
  w.registerDirectors();
  const id = w.notice({ title: '非公開の回答', responseType: 'submit', fields: FORM, memo: '本部メモ：ひみつ', shareResponses: false });
  const sid = w.notice({ title: '公開の回答', responseType: 'task', shareResponses: true });
  const f = w.upload(D('n01'), id, 'n01').file;
  w.respond(D('n01'), id, 'n01', 'done', { answers: validAnswers(f), comment: '東江のひみつのコメント' });
  w.respond(D('n02'), id, 'n02', 'progress', { comment: 'コスモスのコメント', answers: { name: '鈴木' } });
  w.admin('reviewResponse', { noticeId: id, nurseryId: 'n02', action: 'return', reason: 'コスモスへの差し戻し理由' });
  w.respond(D('n01'), sid, 'n01', 'done', { comment: '公開コメント' });
  w.admin('reviewResponse', { noticeId: id, nurseryId: 'n01', action: 'approve' });
  const sA = w.boot(ADMIN, true), s1 = w.boot(D('n01')), s3 = w.boot(D('n03')), sV = w.boot(GUEST);
  const CONTENT = ['comment', 'answers', 'files', 'returnReason'];
  const ADMIN_ONLY_R = ['updatedBy', 'reviewedAt', 'reviewedBy'];

  test('他園の報告は状態だけ（comment・answers・files・returnReason を含まない）', () => {
    [s3, sV].forEach((s) => {
      const r = R(s, id, 'n01');
      ok(r, '他園の状態が見えません');
      eq(r.state, 'done');
      hasNoKeys(r, CONTENT, '他園の報告');
    });
    hasNoKeys(R(s1, id, 'n02'), CONTENT, '東江から見たコスモスの報告');
  });
  test('状態の項目（state・late・reviewed・doneAt・updatedAt・proxy・version）は全員に見える', () => {
    [s1, s3, sV].forEach((s) => {
      const r = R(s, id, 'n01');
      ['noticeId', 'nurseryId', 'state', 'late', 'reviewed', 'doneAt', 'updatedAt', 'proxy', 'version'].forEach((k) => ok(k in r, k + ' がありません'));
      eq(r.reviewed, true, 'reviewed');
    });
  });
  test('自園の報告は内容も見える', () => {
    const r = R(s1, id, 'n01');
    eq(r.comment, '東江のひみつのコメント');
    eq(r.answers.name, '山田 花子');
    ok(r.files.length === 1, 'files');
  });
  test('差し戻し理由は本人の園には見え、他園には見えない', () => {
    eq(R(w.boot(D('n02')), id, 'n02').returnReason, 'コスモスへの差し戻し理由');
    ok(JSON.stringify(s3).indexOf('コスモスへの差し戻し理由') < 0, '他園に差し戻し理由が見えます');
  });
  test('本部（管理者）は内容と updatedBy・reviewedAt・reviewedBy も見える', () => {
    const r = R(sA, id, 'n01');
    eq(r.comment, '東江のひみつのコメント');
    eq(r.updatedBy, D('n01'));
    ok(isIso(r.reviewedAt), 'reviewedAt');
    eq(r.reviewedBy, ADMIN);
    eq(R(sA, id, 'n02').returnReason, 'コスモスへの差し戻し理由');
  });
  test('園長・未登録には updatedBy・reviewedAt・reviewedBy を返さない', () => {
    [s1, s3, sV].forEach((s) => s.responses.forEach((r) => hasNoKeys(r, ADMIN_ONLY_R, '報告')));
  });
  test('shareResponses=TRUE の連絡は他園（園長）には内容も見える', () => {
    eq(R(s3, sid, 'n01').comment, '公開コメント');
  });
  test('shareResponses=TRUE でも、園長でない法人内のアカウント（viewer）には内容を返さない（「全園に公開」は園向け）', () => {
    hasNoKeys(R(sV, sid, 'n01'), CONTENT, '未登録アカウントから見た公開の報告');
    ok(JSON.stringify(sV).indexOf('公開コメント') < 0, '未登録アカウントに公開コメントが見えます');
  });
  test('連絡の memo・createdBy・updatedBy・lastRemindedAt は管理者だけ', () => {
    [s1, s3, sV].forEach((s) => s.notices.forEach((n) => hasNoKeys(n, ['memo', 'createdBy', 'updatedBy', 'lastRemindedAt'], '連絡')));
    eq(N(sA, id).memo, '本部メモ：ひみつ');
    ok('createdBy' in N(sA, id) && 'updatedBy' in N(sA, id) && 'lastRemindedAt' in N(sA, id), '管理者に管理用の項目がありません');
  });
  test('園長のスナップショットに、本部メモ・他人のメールアドレスが一切含まれない', () => {
    const json = JSON.stringify(s1);
    ok(json.indexOf('本部メモ：ひみつ') < 0, '本部メモが含まれています');
    ok(json.indexOf(ADMIN) < 0, '管理者のメールアドレスが含まれています');
    NIDS.filter((n) => n !== 'n01').forEach((n) => ok(json.indexOf(D(n)) < 0, D(n) + ' が含まれています'));
  });
  test('responses は見える連絡の分だけ（非管理者に下書きの連絡・その報告を返さない）', () => {
    w.admin('setNoticeStatus', { id: sid, version: w.version(sid), status: 'draft' });
    const s = w.boot(D('n03'));
    const visible = new Set(s.notices.map((n) => n.id));
    s.responses.forEach((r) => ok(visible.has(r.noticeId), '見えない連絡の報告があります: ' + r.noticeId));
    ok(!s.notices.some((n) => n.status === 'draft'), '下書きが含まれています');
    ok(!s.responses.some((r) => r.noticeId === sid), '下書きにした連絡の報告が含まれています');
  });
});

/* =====================================================================
 * 13. 本部確認・差し戻し（reviewResponse）
 * ===================================================================== */

group('13. 本部確認・差し戻し（reviewResponse）', () => {
  const w = makeWorld('review');
  w.registerDirectors();
  const id = w.notice({ title: '確認テスト', responseType: 'task' });
  w.respond(D('n01'), id, 'n01', 'done', { comment: '完了' });

  test('approve → reviewed=true・reviewedAt・reviewedBy', () => {
    const res = w.admin('reviewResponse', { noticeId: id, nurseryId: 'n01', action: 'approve' });
    ok(res.result && res.snapshot, '{result, snapshot} ではありません');
    const r = R(res.snapshot, id, 'n01');
    eq(r.reviewed, true);
    ok(isIso(r.reviewedAt), 'reviewedAt');
    eq(r.reviewedBy, ADMIN);
    eq(R(w.boot(D('n02')), id, 'n01').reviewed, true, '他園からも本部確認済みが見える');
  });
  test('unapprove → reviewed=false', () => {
    const r = R(w.admin('reviewResponse', { noticeId: id, nurseryId: 'n01', action: 'unapprove' }).snapshot, id, 'n01');
    eq(r.reviewed, false);
  });
  test('return は理由が必須・300 文字まで', () => {
    w.fail(ADMIN, 'reviewResponse', [{ noticeId: id, nurseryId: 'n01', action: 'return' }]);
    w.fail(ADMIN, 'reviewResponse', [{ noticeId: id, nurseryId: 'n01', action: 'return', reason: '' }]);
    w.fail(ADMIN, 'reviewResponse', [{ noticeId: id, nurseryId: 'n01', action: 'return', reason: 'り'.repeat(301) }]);
  });
  test('return → state=returned・returnReason（園長に見える）', () => {
    const res = w.admin('reviewResponse', { noticeId: id, nurseryId: 'n01', action: 'return', reason: 'り'.repeat(300) });
    const r = R(res.snapshot, id, 'n01');
    eq(r.state, 'returned');
    eq(r.returnReason, 'り'.repeat(300));
    eq(R(w.boot(D('n01')), id, 'n01').returnReason, 'り'.repeat(300));
  });
  test('差し戻し後に「完了を報告」すると returnReason が消え done に', () => {
    const r = R(w.respond(D('n01'), id, 'n01', 'done', { comment: '直しました' }).snapshot, id, 'n01');
    eq(r.state, 'done');
    ok(!r.returnReason, 'returnReason: ' + r.returnReason);
  });
  test('action が不正・存在しない連絡はエラー', () => {
    w.fail(ADMIN, 'reviewResponse', [{ noticeId: id, nurseryId: 'n01', action: 'delete' }]);
    w.fail(ADMIN, 'reviewResponse', [{ noticeId: 'nt_ffffffffffff', nurseryId: 'n01', action: 'approve' }]);
  });
  test('履歴：response.approve・response.unapprove・response.return', () => {
    ['response.approve', 'response.unapprove', 'response.return'].forEach((a) => ok(w.hasLog(a, (r) => String(r.noticeId) === id && String(r.nurseryId) === 'n01'), a + ' がありません'));
  });
});

/* =====================================================================
 * 14. リマインド（sendReminder）
 * ===================================================================== */

group('14. リマインド（sendReminder §5.5）', () => {
  const w = makeWorld('remind');
  w.registerDirectors({ without: ['n09', 'n10'] });
  const id = w.notice({ title: '健康診断の日程回答', responseType: 'ack' });
  ['n01', 'n02', 'n03'].forEach((n) => w.respond(D(n), id, n, 'done'));
  w.respond(ADMIN, id, 'n04', 'withdraw');

  test('既定は未完了の園へ：sent（メールあり）・skipped（メールなし）・完了済みの園は含まない', () => {
    const before = w.mails().length;
    const res = w.admin('sendReminder', { noticeId: id, message: '本日中にお願いします。' });
    ok(res.result && res.snapshot, '{result, snapshot} ではありません');
    sameSet(res.result.sent, ['n04', 'n05', 'n06', 'n07', 'n08'], 'sent');
    sameSet(res.result.skipped, ['n09', 'n10'], 'skipped');
    const m = w.mails().slice(before);
    eq(m.length, 5, '送信数');
    sameSet(m.map((x) => x.recipients.join(',')), ['n04', 'n05', 'n06', 'n07', 'n08'].map(D), '宛先');
  });
  test('件名は【本部掲示板・リマインド】＋タイトル、本文にメッセージ', () => {
    const m = w.mails()[w.mails().length - 1];
    eq(m.subject, '【本部掲示板・リマインド】健康診断の日程回答');
    ok(m.body.indexOf('本日中にお願いします。') >= 0, 'メッセージがありません');
    ok(m.body.indexOf(WEB_APP_URL + '?notice=' + id) >= 0, 'リンクがありません');
  });
  test('nurseryIds を指定すると、その園だけ', () => {
    const before = w.mails().length;
    const res = w.admin('sendReminder', { noticeId: id, nurseryIds: ['n06'] });
    deepEq(res.result.sent, ['n06']);
    eq(w.mails().length - before, 1);
  });
  test('message は 500 文字まで（501 文字はエラー）', () => {
    w.fail(ADMIN, 'sendReminder', [{ noticeId: id, message: 'め'.repeat(501) }]);
  });
  test('lastRemindedAt が更新される（管理者に見える）', () => {
    ok(isIso(N(w.boot(ADMIN, true), id).lastRemindedAt), 'lastRemindedAt: ' + N(w.boot(ADMIN), id).lastRemindedAt);
  });
  test('履歴：remind.send', () => {
    ok(w.hasLog('remind.send', (r) => String(r.noticeId) === id), 'remind.send がありません');
  });
});

/* =====================================================================
 * 15. 設定（saveSettings）
 * ===================================================================== */

group('15. 設定（saveSettings）', () => {
  const w = makeWorld('settings');
  w.registerDirectors();

  test('園長メール・園名の変更が反映される', () => {
    const res = w.saveSettingsWith(ADMIN, (p) => {
      const n = p.nurseries.find((x) => x.id === 'n03');
      n.name = 'かわせみ第二こども園';
      n.emails = ['new-n03@shinjinsha.jp'];
    });
    ok(res.result && res.snapshot, '{result, snapshot} ではありません');
    eq(res.snapshot.nurseries.find((n) => n.id === 'n03').name, 'かわせみ第二こども園');
    eq(w.boot('new-n03@shinjinsha.jp').user.nurseryId, 'n03');
    eq(w.boot(D('n03')).user.role, 'viewer', '外したメール');
  });
  test('自分を管理者から外す変更は保存できない（ロックアウト防止）', () => {
    w.saveSettingsWith(ADMIN, (p) => { p.admins = ['boss@shinjinsha.jp']; });
    const fp = w.fingerprint();
    w.fail('boss@shinjinsha.jp', 'saveSettings', [Object.assign(settingsPayload(w.boot(ADMIN, true).admin), { admins: [] })]);
    eq(w.fingerprint(), fp, 'データが変わりました');
    eq(w.boot('boss@shinjinsha.jp', true).user.role, 'admin', 'boss は管理者のまま');
  });
  test('コードの管理者は admins を空にしても管理者のまま', () => {
    w.saveSettingsWith(ADMIN, (p) => { p.admins = []; });
    eq(w.boot(ADMIN, true).user.role, 'admin');
    eq(w.boot('boss@shinjinsha.jp').user.role, 'viewer', '外した管理者');
    deepEq(w.boot(ADMIN).admin.bootstrapAdmins, BOOT_ADMINS);
  });
  test('園の検証：名前 41 文字・略称 9 文字・マーク 4 文字・色が不正・メールの形式が不正はエラー', () => {
    const bad = (mut) => {
      const p = settingsPayload(w.boot(ADMIN, true).admin);
      mut(p.nurseries.find((x) => x.id === 'n01'));
      w.fail(ADMIN, 'saveSettings', [p]);
    };
    bad((n) => { n.name = 'な'.repeat(41); });
    bad((n) => { n.short = 'た'.repeat(9); });
    bad((n) => { n.mark = 'まーくー'; });
    bad((n) => { n.color = 'gold'; });
    bad((n) => { n.emails = ['not-an-email']; });
  });
  test('動作設定の検証：remindHour 24・maxFileMb 0・許可されていない設定キーはエラー', () => {
    w.fail(ADMIN, 'saveSettings', [settingsPayload(w.boot(ADMIN).admin)].map((p) => { p.settings.remindHour = 24; return p; }));
    w.fail(ADMIN, 'saveSettings', [settingsPayload(w.boot(ADMIN).admin)].map((p) => { p.settings.maxFileMb = 0; return p; }));
    w.fail(ADMIN, 'saveSettings', [settingsPayload(w.boot(ADMIN).admin)].map((p) => { p.settings.secret = 'x'; return p; }));
  });
  test('タイトル・法人名・カテゴリ・allowNurserySelect の変更がスナップショットに反映（型も正しい）', () => {
    w.saveSettingsWith(ADMIN, (p) => {
      p.settings.boardTitle = '本部からのお知らせ';
      p.settings.orgName = '真人舎';
      p.settings.categories = ['周知', '提出物', '新カテゴリ'];
      p.settings.allowNurserySelect = true;
      p.settings.maxFileMb = 5;
    });
    const s = w.boot(D('n01'), true).settings;
    eq(s.boardTitle, '本部からのお知らせ');
    eq(s.orgName, '真人舎');
    deepEq(s.categories, ['周知', '提出物', '新カテゴリ']);
    eq(s.allowNurserySelect, true);
    eq(s.maxFileMb, 5);
    eq(w.boot(ADMIN).admin.settings.maxFileMb, 5);
    w.env.setActiveUser(ADMIN);
    eq(w.project.doGet({ parameter: {}, parameters: {} }).getTitle(), '本部からのお知らせ', 'doGet のタイトル');
    w.notice({ title: '新カテゴリの連絡', category: '新カテゴリ' });
  });
  test('園を無効にすると一覧（nurseries）から外れ、admin.nurseries には残る', () => {
    w.saveSettingsWith(ADMIN, (p) => { p.nurseries.find((x) => x.id === 'n10').active = false; });
    const s = w.boot(D('n01'), true);
    ok(!s.nurseries.some((n) => n.id === 'n10'), 'nurseries に残っています');
    const a = w.boot(ADMIN).admin.nurseries.find((n) => n.id === 'n10');
    ok(a && a.active === false, 'admin.nurseries: ' + show(a));
  });
  test('autoRemind=TRUE で毎日のトリガー（dailyReminder・remindHour 時）を設置、FALSE で削除', () => {
    w.saveSettingsWith(ADMIN, (p) => { p.settings.autoRemind = true; p.settings.remindHour = 6; });
    let t = w.env.triggers().filter((x) => x.handler === 'dailyReminder');
    const lastSave = w.logs().filter((r) => String(r.action) === 'settings.save').pop();
    eq(t.length, 1, 'トリガーの数（履歴: ' + (lastSave ? String(lastSave.detail).slice(-140) : 'なし') + '）');
    eq(t[0].config.atHour, 6, 'atHour');
    eq(w.boot(ADMIN, true).admin.system.triggerInstalled, true, 'system.triggerInstalled');
    w.saveSettingsWith(ADMIN, (p) => { p.settings.autoRemind = true; p.settings.remindHour = 7; });
    t = w.env.triggers().filter((x) => x.handler === 'dailyReminder');
    eq(t.length, 1, '時刻を変えた後のトリガーの数（重複しない）');
    eq(t[0].config.atHour, 7, '変更後の atHour');
    w.saveSettingsWith(ADMIN, (p) => { p.settings.autoRemind = false; });
    eq(w.env.triggers().filter((x) => x.handler === 'dailyReminder').length, 0, '削除後のトリガーの数');
    eq(w.boot(ADMIN, true).admin.system.triggerInstalled, false);
  });
  test('履歴：settings.save', () => {
    ok(w.hasLog('settings.save', (r) => String(r.actor) === ADMIN), 'settings.save がありません');
  });
});

/* =====================================================================
 * 16. 自動リマインド（dailyReminder）
 * ===================================================================== */

group('16. 自動リマインド（dailyReminder §5.5）', () => {
  const w = makeWorld('daily');
  w.registerDirectors({ without: ['n10'] });
  const near = w.notice({ title: '【近い】あと2日の依頼', deadline: jstDate(2) });
  const over = w.notice({ title: '【超過】昨日までの依頼', responseType: 'task', deadline: jstDate(-1) });
  const far = w.notice({ title: '【遠い】10日後の依頼', deadline: jstDate(10) });
  const none = w.notice({ title: '【期限なし】の依頼', deadline: '' });
  const draft = w.notice({ title: '【下書き】の依頼', deadline: jstDate(1), status: 'draft' });
  w.respond(D('n01'), near, 'n01', 'done');
  w.respond(D('n01'), over, 'n01', 'done');
  ['n02', 'n03', 'n04', 'n05', 'n06', 'n07', 'n08', 'n09'].forEach((n) => w.respond(D(n), over, n, 'progress'));

  test('autoRemind=FALSE なら送らない', () => {
    const before = w.mails().length;
    w.call(ADMIN, 'dailyReminder');
    eq(w.mails().length, before, '送信されました');
  });
  test('期限 3 日以内・期限切れで未完了の連絡を、園ごとに 1 通にまとめて送る', () => {
    w.saveSettingsWith(ADMIN, (p) => { p.settings.autoRemind = true; });
    const before = w.mails().length;
    w.call(ADMIN, 'dailyReminder');
    const m = w.mails().slice(before);
    const to = m.map((x) => x.recipients.join(','));
    sameSet(to, ['n02', 'n03', 'n04', 'n05', 'n06', 'n07', 'n08', 'n09'].map(D), '宛先（n01 は完了済み、n10 はメールなし）');
    const m2 = m.find((x) => x.recipients.indexOf(D('n02')) >= 0);
    ok(m2.body.indexOf('【近い】あと2日の依頼') >= 0, '期限が近い連絡がありません');
    ok(m2.body.indexOf('【超過】昨日までの依頼') >= 0, '期限切れの連絡がありません');
    ok(m2.body.indexOf('【遠い】10日後の依頼') < 0, '期限が遠い連絡が含まれています');
    ok(m2.body.indexOf('【期限なし】の依頼') < 0, '期限なしの連絡が含まれています');
    ok(m2.body.indexOf('【下書き】の依頼') < 0, '下書きが含まれています');
    void far; void none; void draft;
  });
});

/* =====================================================================
 * 17. 書き出し（exportResponses）
 * ===================================================================== */

group('17. 書き出し（exportResponses）', () => {
  const w = makeWorld('export');
  w.registerDirectors();
  const id = w.notice({ title: '研修の出欠', responseType: 'submit', fields: FORM });
  const f = w.upload(D('n01'), id, 'n01').file;
  w.respond(D('n01'), id, 'n01', 'done', { answers: validAnswers(f), comment: '東江のコメント' });
  w.respond(D('n02'), id, 'n02', 'progress', { comment: 'コスモスは確認中' });
  let res, values, ssId;

  test('書き出しフォルダに新しいスプレッドシートを作り、URL を返す', () => {
    res = w.admin('exportResponses', { noticeId: id });
    ok(res.result && typeof res.result.url === 'string', 'result.url がありません');
    ok(res.snapshot, 'snapshot がありません');
    const m = /\/d\/([A-Za-z0-9_-]+)/.exec(res.result.url);
    ok(m, 'URL の形式: ' + res.result.url);
    ssId = m[1];
    const ss = w.env.openSpreadsheet(ssId);
    ok(ss, 'スプレッドシートがありません');
    ok(ssId !== w.props().DB_ID, 'データのスプレッドシートを返しています');
    ok(/本部掲示板\/書き出し\//.test(w.env.drive.path(ssId)), '保存先: ' + w.env.drive.path(ssId));
    values = ss.getSheets()[0].getDataRange().getValues();
  });
  test('見出し：園, 状態, 完了日時, 期限後, 本部確認, コメント, 各項目の名前…, ファイル(URLs)', () => {
    deepEq(values[0], ['園', '状態', '完了日時', '期限後', '本部確認', 'コメント'].concat(FORM.map((x) => x.label)).concat(['ファイル(URLs)']));
  });
  test('対象園ごとに 1 行・回答・コメント・ファイルの URL が入る', () => {
    eq(values.length - 1, 10, '行数');
    const row = values.find((r) => r[0] === '東江こども園');
    ok(row, '東江こども園の行がありません');
    ok(row.indexOf('東江のコメント') >= 0, 'コメントがありません: ' + show(row));
    ok(row.indexOf('山田 花子') >= 0, '回答がありません');
    ok(String(row[row.length - 1]).indexOf(f.url) >= 0, 'ファイルの URL がありません: ' + row[row.length - 1]);
    const row2 = values.find((r) => r[0] === '今尾コスモスこども園');
    ok(row2 && row2.indexOf('コスモスは確認中') >= 0, 'コスモスの行: ' + show(row2));
  });
  test('20 項目のフォームでも書き出せる（27 列）', () => {
    const fields = Array.from({ length: 20 }, (_, i) => ({ id: 'q' + i, type: 'text', label: '質問' + (i + 1), required: false, options: [], help: '' }));
    const nid = w.notice({ title: '20 項目', responseType: 'submit', fields });
    const r = w.admin('exportResponses', { noticeId: nid });
    const sid = /\/d\/([A-Za-z0-9_-]+)/.exec(r.result.url)[1];
    const v = w.env.openSpreadsheet(sid).getSheets()[0].getDataRange().getValues();
    eq(v[0].length, 27, '列数');
    eq(v[0][26], 'ファイル(URLs)');
  });
  test('履歴：export', () => {
    ok(w.hasLog('export', (r) => String(r.noticeId) === id), 'export がありません');
  });
});

/* =====================================================================
 * 18. サンプルデータ（§5.6）
 * ===================================================================== */

group('18. サンプルデータ（loadSampleData・clearSampleData §5.6）', () => {
  const w = makeWorld('sample');
  w.registerDirectors();
  let snap, samples;

  test('投入：10〜16 件・すべて sample=TRUE', () => {
    const res = w.admin('loadSampleData');
    ok(res.result && res.snapshot, '{result, snapshot} ではありません');
    snap = w.boot(ADMIN, true);
    samples = snap.notices.filter((n) => n.sample === true);
    ok(samples.length >= 10 && samples.length <= 16, 'サンプルの件数: ' + samples.length);
    eq(samples.length, snap.notices.length, 'sample=TRUE でない連絡があります');
  });
  test('種類の混在：ack・task・submit・none／ピン留め・下書き・アーカイブ／至急・重要・通常', () => {
    ['ack', 'task', 'submit', 'none'].forEach((t) => ok(samples.some((n) => n.responseType === t), t + ' がありません'));
    ok(samples.some((n) => n.pinned), 'ピン留めがありません');
    ok(samples.some((n) => n.status === 'draft'), '下書きがありません');
    ok(samples.some((n) => n.status === 'archived'), 'アーカイブがありません');
    ['urgent', 'important', 'normal'].forEach((t) => ok(samples.some((n) => n.importance === t), t + ' がありません'));
  });
  test('提出フォームに number・date・radio・file の項目がある', () => {
    const types = new Set();
    samples.filter((n) => n.responseType === 'submit').forEach((n) => n.fields.forEach((f) => types.add(f.type)));
    ['number', 'date', 'radio', 'file'].forEach((t) => ok(types.has(t), t + ' の項目がありません'));
  });
  test('期限は今日の -2〜+20 日（yyyy-MM-dd。受付終了＝アーカイブの連絡は除く）', () => {
    samples.filter((n) => n.deadline && n.status !== 'archived').forEach((n) => {
      ok(/^\d{4}-\d{2}-\d{2}$/.test(n.deadline), n.title + ' の期限: ' + n.deadline);
      ok(n.deadline >= jstDate(-2) && n.deadline <= jstDate(20), n.title + ' の期限が範囲外: ' + n.deadline);
    });
    ok(samples.some((n) => n.deadline && n.deadline < jstDate(0)), '期限切れの連絡がありません');
  });
  test('報告の状態：完了（期限後を含む）・対応中・差し戻し（理由あり）・本部確認済み', () => {
    const rs = snap.responses;
    ok(rs.some((r) => r.state === 'done'), '完了がありません');
    ok(rs.some((r) => r.state === 'done' && r.late === true), '期限後の完了がありません');
    ok(rs.some((r) => r.state === 'in_progress'), '対応中がありません');
    ok(rs.some((r) => r.state === 'returned' && r.returnReason), '差し戻し（理由あり）がありません');
    ok(rs.some((r) => r.reviewed === true), '本部確認済みがありません');
  });
  test('報告は対象園・応答のある公開中/アーカイブの連絡だけ、状態と項目が矛盾しない', () => {
    const active = snap.nurseries.map((n) => n.id);
    snap.responses.forEach((r) => {
      const n = N(snap, r.noticeId);
      ok(n, '連絡のない報告: ' + r.noticeId);
      ok(n.status !== 'draft' && n.responseType !== 'none', '下書き／お知らせへの報告: ' + n.title);
      const targets = n.targets.length ? n.targets : active;
      ok(targets.indexOf(r.nurseryId) >= 0, '対象外の園の報告: ' + n.title + ' ' + r.nurseryId);
      ok(['pending', 'in_progress', 'done', 'returned'].indexOf(r.state) >= 0, 'state: ' + r.state);
      if (r.state === 'done') ok(isIso(r.doneAt), '完了なのに doneAt がありません: ' + n.title);
      if (r.late) eq(r.state, 'done', '期限後なのに完了ではない: ' + n.title);
      if (r.reviewed) eq(r.state, 'done', '本部確認済みなのに完了ではない: ' + n.title);
      if (r.state === 'returned') ok(r.returnReason, '差し戻しの理由がありません: ' + n.title);
    });
  });
  test('園長から見たサンプル：下書きは見えない', () => {
    const s = w.boot(D('n01'));
    ok(!s.notices.some((n) => n.status === 'draft'), '下書きが見えます');
    ok(s.notices.length === samples.filter((n) => n.status !== 'draft').length, '件数');
  });
  let realId;
  test('サンプル以外の連絡があると投入できない', () => {
    realId = w.notice({ title: '本番の連絡' });
    w.respond(D('n01'), realId, 'n01', 'done');
    w.fail(ADMIN, 'loadSampleData', []);
  });
  test('削除：サンプルの連絡と報告だけが消える（本番の連絡と報告は残る）', () => {
    const res = w.admin('clearSampleData');
    ok(res.result && res.snapshot, '{result, snapshot} ではありません');
    const s = w.boot(ADMIN, true);
    deepEq(s.notices.map((n) => n.id), [realId], '残った連絡');
    ok(s.responses.every((r) => r.noticeId === realId), 'サンプルの報告が残っています');
    eq(R(s, realId, 'n01').state, 'done', '本番の報告');
    ok(!w.table('報告').rows.some((r) => String(r.noticeId) !== realId), '報告シートにサンプルの行が残っています');
  });
  test('履歴：sample.load・sample.clear', () => {
    ok(w.hasLog('sample.load'), 'sample.load がありません');
    ok(w.hasLog('sample.clear'), 'sample.clear がありません');
  });
});

/* =====================================================================
 * 19. シートの値の型（§0）・列の並べ替え（§4）
 * ===================================================================== */

group('19. シートの値の型変換と列の並べ替え（§0・§4）', () => {
  const w = makeWorld('coercion');
  w.registerDirectors();
  const id = w.notice({ title: '型のテスト', deadline: jstDate(3), deadlineTime: '17:00' });
  w.respond(D('n01'), id, 'n01', 'done');

  /** 書式「@」を外して値を書く（スプレッドシートを人が直接編集したときと同じ） */
  function setRaw(sheetName, match, column, value) {
    const sh = w.sheet(sheetName);
    const h = w.header(sheetName);
    const c = h.indexOf(column) + 1;
    ok(c > 0, '列 ' + column + ' がありません');
    const values = sh.getRange(1, 1, sh.getLastRow(), h.length).getValues();
    const r = values.findIndex((row, i) => i > 0 && match(row, h)) + 1;
    ok(r > 1, sheetName + ' に該当行がありません');
    sh.getRange(r, c).setNumberFormat('General').setValue(value);
    return sh.getRange(r, c).getValue();
  }
  const byId = (key, val) => (row, h) => String(row[h.indexOf(key)]) === val;
  let created;

  test('書式を外したセル（日付→Date・時刻→Date・数値・真偽値）も正しい型で返す', () => {
    created = N(w.boot(ADMIN, true), id).createdAt;
    ok(setRaw('連絡', byId('id', id), 'deadline', jstDate(4)) instanceof Date, 'エミュレーターが Date にしていません');
    ok(setRaw('連絡', byId('id', id), 'deadlineTime', '18:30') instanceof Date, '時刻が Date になっていません');
    setRaw('連絡', byId('id', id), 'createdAt', new Date(created));
    eq(setRaw('連絡', byId('id', id), 'version', '1'), 1, 'version が数値になっていません');
    eq(setRaw('連絡', byId('id', id), 'title', '12345'), 12345, 'title が数値になっていません');
    eq(setRaw('連絡', byId('id', id), 'pinned', 'TRUE'), true, 'pinned');
    w.env.clearCaches();
    const n = N(w.boot(D('n02'), true), id);
    eq(n.deadline, jstDate(4), 'deadline');
    eq(n.deadlineTime, '18:30', 'deadlineTime');
    eq(n.createdAt, created, 'createdAt');
    eq(n.version, 1, 'version');
    eq(n.title, '12345', 'title');
    eq(n.pinned, true, 'pinned');
  });
  test('報告・園・設定のシートでも同じ（doneAt=Date・late=文字列・order=数値・設定値=真偽値/数値）', () => {
    const doneAt = R(w.boot(ADMIN, true), id, 'n01').doneAt;
    setRaw('報告', byId('nurseryId', 'n01'), 'doneAt', new Date(doneAt));
    setRaw('報告', byId('nurseryId', 'n01'), 'version', '1');
    setRaw('報告', byId('nurseryId', 'n01'), 'late', 'FALSE');
    setRaw('園', byId('id', 'n03'), 'order', '3');
    setRaw('園', byId('id', 'n03'), 'active', 'TRUE');
    eq(setRaw('設定', byId('key', 'allowNurserySelect'), 'value', 'TRUE'), true, '設定値が真偽値になっていません');
    eq(setRaw('設定', byId('key', 'maxFileMb'), 'value', '7'), 7, '設定値が数値になっていません');
    setRaw('設定', byId('key', 'remindHour'), 'value', '9');
    w.env.clearCaches();
    const s = w.boot(ADMIN, true);
    const r = R(s, id, 'n01');
    eq(r.doneAt, doneAt, 'doneAt');
    eq(r.version, 1, 'version');
    eq(r.late, false, 'late');
    eq(s.nurseries.find((n) => n.id === 'n03').order, 3, 'order');
    eq(s.settings.allowNurserySelect, true, 'allowNurserySelect');
    eq(s.settings.maxFileMb, 7, 'maxFileMb');
    eq(s.admin.settings.remindHour, 9, 'remindHour');
  });
  test('型が変わったデータのままでも、報告（期限判定）と更新（version）ができる', () => {
    const r = R(w.respond(D('n02'), id, 'n02', 'done').snapshot, id, 'n02');
    eq(r.late, false, 'late');
    const res = w.admin('saveNotice', noticeInput({ id, version: 1, title: '型のテスト（更新）', deadline: jstDate(4), deadlineTime: '18:30' }));
    eq(N(res.snapshot, id).version, 2);
  });
  test('入力した文字列はそのまま保存・表示される（=・+・- で始まる文字、数字だけ、日付・時刻・TRUE 風の文字）', () => {
    const titles = ['=1+1', '+81 90 0000 0000', '- 箇条書き', '0123', '2026-12-01', '12:30', 'TRUE', '1,234'];
    const ids = titles.map((t) => w.notice({ title: t, body: t + '\n- 本文の箇条書き', memo: '=メモ', responseType: 'task' }));
    w.respond(D('n01'), ids[0], 'n01', 'done', { comment: '- 未提出の園があります' });
    w.env.clearCaches();
    const s = w.boot(ADMIN, true);
    titles.forEach((t, i) => {
      eq(N(s, ids[i]).title, t, 'タイトル');
      eq(N(s, ids[i]).body, t + '\n- 本文の箇条書き', '本文');
      eq(N(s, ids[i]).memo, '=メモ', 'メモ');
    });
    eq(R(s, ids[0], 'n01').comment, '- 未提出の園があります', 'コメント');
  });
  test('管理者が列を並べ替えても正しく読み書きできる（列は見出しの名前で探す）', () => {
    const sh = w.sheet('連絡');
    const h = w.header('連絡');
    const a = h.indexOf('title'), b = h.indexOf('body');
    const lr = sh.getLastRow();
    const range = sh.getRange(1, 1, lr, h.length);
    const values = range.getValues().map((row) => { const r = row.slice(); const t = r[a]; r[a] = r[b]; r[b] = t; return r; });
    range.setValues(values);
    w.env.clearCaches();
    const s = w.boot(ADMIN, true);
    eq(N(s, id).title, '型のテスト（更新）', '並べ替え後のタイトル');
    const v = N(s, id).version;
    w.admin('saveNotice', noticeInput({ id, version: v, title: '並べ替え後に更新', body: '並べ替え後の本文', deadline: jstDate(4) }));
    const t = w.table('連絡').rows.find((r) => String(r.id) === id);
    eq(String(t.title), '並べ替え後に更新', 'title 列（見出しで特定）');
    eq(String(t.body), '並べ替え後の本文', 'body 列');
  });
  test('管理者が独自の列を足しても動く', () => {
    const sh = w.sheet('連絡');
    const lc = sh.getLastColumn();
    sh.insertColumnsAfter(lc, 1);
    sh.getRange(1, lc + 1).setValue('本部メモ欄');
    sh.getRange(2, lc + 1).setValue('手書きのメモ');
    w.env.clearCaches();
    ok(N(w.boot(ADMIN, true), id), '連絡が読めません');
    const v = w.version(id);
    w.admin('saveNotice', noticeInput({ id, version: v, title: '独自列の後', deadline: jstDate(4) }));
    eq(N(w.boot(D('n01'), true), id).title, '独自列の後');
  });
});

/* =====================================================================
 * 20. キャッシュ（§4.6）
 * ===================================================================== */

group('20. キャッシュ（§4.6）', () => {
  const w = makeWorld('cache');
  w.registerDirectors();
  const id = w.notice({ title: 'キャッシュ 1' });
  const strip = (s) => JSON.stringify({ notices: s.notices, responses: s.responses, nurseries: s.nurseries, settings: s.settings, user: s.user });

  test('書き込みのたびにキャッシュが無効になる（キャッシュ経由の getBootstrap も最新）', () => {
    w.boot(D('n01'));
    w.boot(D('n01'));
    const id2 = w.notice({ title: 'キャッシュ 2' });
    ok(N(w.boot(D('n01')), id2), '新しい連絡が見えません');
    w.respond(D('n02'), id, 'n02', 'done');
    eq(R(w.boot(D('n01')), id, 'n02').state, 'done', '新しい報告が見えません');
    w.saveSettingsWith(ADMIN, (p) => { p.settings.boardTitle = 'キャッシュ確認'; });
    eq(w.boot(D('n01')).settings.boardTitle, 'キャッシュ確認', '設定');
  });
  test('シートを直接編集しても {fresh:true} なら最新', () => {
    w.boot(D('n01'));
    const sh = w.sheet('連絡');
    const h = w.header('連絡');
    const values = sh.getRange(1, 1, sh.getLastRow(), h.length).getValues();
    const r = values.findIndex((row) => String(row[h.indexOf('id')]) === id) + 1;
    sh.getRange(r, h.indexOf('title') + 1).setValue('シートで直接変更');
    eq(N(w.boot(D('n01'), true), id).title, 'シートで直接変更');
  });
  test('キャッシュの一部が消えても（チャンク欠け）正しく読める', () => {
    const fresh = strip(w.boot(D('n01'), true));
    w.env.setCacheEvictionRate(0.4);
    try {
      for (let i = 0; i < 15; i++) eq(strip(w.boot(D('n01'))), fresh, (i + 1) + ' 回目');
    } finally { w.env.setCacheEvictionRate(0); }
    w.env.clearCaches();
    eq(strip(w.boot(D('n01'))), fresh, 'キャッシュを全部消した後');
  });
  test('大きなデータ（本文 4000 文字 × 30 件）でも動き、キャッシュは 90KB 以下に分割・TTL 300 秒以下', () => {
    for (let i = 0; i < 30; i++) w.notice({ title: '大きな連絡 ' + i, body: ('長い本文です。' + i).repeat(500).slice(0, 4000) });
    const fresh = strip(w.boot(D('n01'), true));
    const cached = strip(w.boot(D('n01')));
    eq(cached, fresh, 'キャッシュから読んだ結果');
    eq(strip(w.boot(D('n01'))), fresh, '2 回目');
    const entries = w.env.cacheKeys('script').map((k) => w.env.inspectCache('script', k)).filter((e) => e && e.ttl <= 300);
    const total = entries.reduce((a, e) => a + e.bytes, 0);
    ok(total > 100 * 1024, 'スナップショットがキャッシュされていません（TTL 300 秒以下の値の合計 ' + total + ' バイト）');
    entries.forEach((e) => ok(e.bytes <= 90 * 1024, 'キャッシュの値が 90KB を超えています（' + e.bytes + ' バイト）'));
  });
});

/* =====================================================================
 * 21. 長期運用（シートの行数）
 * ===================================================================== */

group('21. 長期運用：シートが既定の 1000 行を超えても動く', () => {
  const w = makeWorld('growth');
  w.registerDirectors();

  /** シートを「長く使った状態」にする（行 2 から n 行を埋める） */
  function prefill(name, n, rowFn) {
    const sh = w.sheet(name);
    const h = w.header(name);
    const start = sh.getLastRow() + 1;
    const rows = [];
    for (let i = 0; i < n; i++) rows.push(h.map((col) => { const v = rowFn(i, col); return v === undefined ? '' : v; }));
    sh.getRange(start, 1, n, h.length).setValues(rows);
  }

  test('履歴が 1000 行を超えても記録され続ける（admin.logs は新しい順に最大 300 件）', () => {
    const sh = w.sheet('履歴');
    const room = sh.getMaxRows() - sh.getLastRow() - 1;
    prefill('履歴', room, (i, col) => ({ at: new Date(Date.now() - 86400000 * 30 + i * 1000).toISOString(), actor: 'old@shinjinsha.jp', role: 'admin', action: 'notice.update', detail: '過去の操作 ' + i })[col]);
    const id = w.notice({ title: '履歴の行数テスト' });
    ['n01', 'n02', 'n03'].forEach((n) => w.respond(D(n), id, n, 'done'));
    const logs = w.boot(ADMIN, true).admin.logs;
    eq(logs.length, 300, 'admin.logs の件数');
    eq(logs[0].action, 'response.done', '最新の履歴');
    eq(logs[0].nurseryId, 'n03', '最新の履歴の園');
    for (let i = 1; i < logs.length; i++) ok(logs[i - 1].at >= logs[i].at, 'admin.logs が新しい順ではありません');
    ok(sh.getLastRow() > 1000, '履歴シートの行数: ' + sh.getLastRow());
  });
  test('報告シートが 1000 行を超えても報告できる', () => {
    const sh = w.sheet('報告');
    const room = sh.getMaxRows() - sh.getLastRow() - 1;
    prefill('報告', room, (i, col) => ({
      noticeId: 'nt_' + (0x100000000000 + i).toString(16).slice(-12), nurseryId: 'n01', state: 'done', comment: '', answers: '{}', files: '[]',
      late: false, reviewed: false, proxy: false, version: '1', doneAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    })[col]);
    const id = w.notice({ title: '報告の行数テスト' });
    NIDS.forEach((n) => eq(w.respond(D(n), id, n, 'done').result.state, 'done', n));
    const s = w.boot(ADMIN, true);
    NIDS.forEach((n) => eq(R(s, id, n).state, 'done', n + ' の報告'));
    ok(sh.getLastRow() > 1000, '報告シートの行数: ' + sh.getLastRow());
  });
});

/* =====================================================================
 * 22. ロック（§5）
 * ===================================================================== */

group('22. ロック：混雑時のエラーとデータ保護（§5）', () => {
  const w = makeWorld('lock');
  w.registerDirectors();
  const id = w.notice({ title: 'ロックのテスト' });

  test('ロックを取れないときは「' + BUSY_MESSAGE + '」（データは変わらない）', () => {
    const fp = w.fingerprint();
    w.env.setLockBusy(true);
    try {
      const e = w.fail(D('n01'), 'respond', [{ noticeId: id, nurseryId: 'n01', action: 'done', requestId: 'busy-1' }]);
      eq(e.message, BUSY_MESSAGE, 'respond のメッセージ');
      const e2 = w.fail(ADMIN, 'saveNotice', [noticeInput({ title: '混雑中' })]);
      eq(e2.message, BUSY_MESSAGE, 'saveNotice のメッセージ');
    } finally { w.env.setLockBusy(false); }
    eq(w.fingerprint(), fp, 'データが変わりました');
    eq(w.respond(D('n01'), id, 'n01', 'done').result.state, 'done', '混雑が解消した後');
  });
});

/* =====================================================================
 * 23. 追加の安全性チェック（表示範囲・ロックアウト防止・ファイル確認・受付終了／下書き）
 *     グループ 8・10〜12・15 で扱っていない抜け道を、攻撃する側の視点で確かめる
 * ===================================================================== */

group('23. 追加の安全性チェック（表示範囲・ロックアウト防止・ファイル確認・受付終了／下書き）', () => {
  const w = makeWorld('security');
  w.registerDirectors();
  const CONTENT = ['comment', 'answers', 'files', 'returnReason'];
  const ADMIN_ONLY_R = ['updatedBy', 'reviewedAt', 'reviewedBy'];
  const SECRET_COMMENT = '東江だけのひみつの報告コメント';
  const id = w.notice({ title: '安全性：提出', responseType: 'submit', fields: FORM, memo: '安全性の本部メモ' });
  const tid = w.notice({ title: '安全性：完了報告', responseType: 'task' });
  const sid = w.notice({ title: '安全性：回答を公開', responseType: 'task', shareResponses: true });
  const f1 = w.upload(D('n01'), id, 'n01').file;
  w.respond(D('n01'), id, 'n01', 'done', { answers: validAnswers(f1), comment: SECRET_COMMENT });
  w.respond(D('n02'), tid, 'n02', 'progress', { comment: 'コスモスの途中経過' });
  w.respond(D('n01'), sid, 'n01', 'done', { comment: '全園に公開してよいコメント' });
  w.admin('reviewResponse', { noticeId: sid, nurseryId: 'n01', action: 'approve' });

  /* ---------- 表示範囲（§5.1） ---------- */

  test('表示範囲：更新系（respond）が返す snapshot も getBootstrap と同じく絞り込まれる', () => {
    const res = w.respond(D('n03'), tid, 'n03', 'done', { comment: 'かわせみの完了報告' });
    const s = res.snapshot;
    ok(!('admin' in s), 'admin ブロックがあります');
    hasNoKeys(R(s, id, 'n01'), CONTENT, '東江の報告（かわせみの respond の戻り値）');
    hasNoKeys(R(s, tid, 'n02'), CONTENT, 'コスモスの報告（かわせみの respond の戻り値）');
    s.responses.forEach((r) => hasNoKeys(r, ADMIN_ONLY_R, '報告'));
    s.notices.forEach((n) => hasNoKeys(n, ['memo', 'createdBy', 'updatedBy', 'lastRemindedAt'], '連絡'));
    const json = JSON.stringify(s);
    [SECRET_COMMENT, 'コスモスの途中経過', '安全性の本部メモ', f1.fileId, f1.url, ADMIN, D('n01')].forEach((x) => ok(json.indexOf(x) < 0, '「' + x + '」が含まれています'));
    eq(R(s, tid, 'n03').comment, 'かわせみの完了報告', '自園の内容は見える');
  });
  test('表示範囲：shareResponses=TRUE でも他園に updatedBy・reviewedAt・reviewedBy・メールアドレスは返さない', () => {
    const s3 = w.boot(D('n03'), true);
    const r = R(s3, sid, 'n01');
    eq(r.comment, '全園に公開してよいコメント', '公開された内容');
    eq(r.reviewed, true, 'reviewed');
    hasNoKeys(r, ADMIN_ONLY_R, '公開された報告');
    const json = JSON.stringify(s3);
    [ADMIN, D('n01')].forEach((x) => ok(json.indexOf(x) < 0, '「' + x + '」が含まれています'));
  });
  test('表示範囲：未登録ユーザーが園を選んで報告しても、その園の報告内容は返さない（自園ではない）', () => {
    // 「園を選んで報告」は園長が未登録の園だけ（もちのき を一時的に未登録にする）
    w.saveSettingsWith(ADMIN, (p) => { p.settings.allowNurserySelect = true; p.nurseries.find((n) => n.id === 'n05').emails = []; });
    try {
      const res = w.respond(GUEST, tid, 'n05', 'done', { comment: 'ゲストが書いたコメント' });
      eq(res.result.state, 'done');
      const r = R(res.snapshot, tid, 'n05');
      eq(r.state, 'done', '状態は見える');
      hasNoKeys(r, CONTENT, 'ゲストから見た もちのき の報告');
      hasNoKeys(R(res.snapshot, id, 'n01'), CONTENT, 'ゲストから見た東江の報告');
      ok(JSON.stringify(res.snapshot).indexOf(SECRET_COMMENT) < 0, '東江のコメントが見えます');
    } finally {
      w.saveSettingsWith(ADMIN, (p) => { p.settings.allowNurserySelect = false; p.nurseries.find((n) => n.id === 'n05').emails = [D('n05')]; });
    }
    eq(R(w.boot(D('n05'), true), tid, 'n05').comment, 'ゲストが書いたコメント', 'もちのきの園長には見える');
  });
  test('表示範囲：園を無効にすると、その園長は未登録扱いになり、自園だった報告の内容も見えない', () => {
    w.saveSettingsWith(ADMIN, (p) => { p.nurseries.find((x) => x.id === 'n02').active = false; });
    try {
      const s = w.boot(D('n02'), true);
      eq(s.user.role, 'viewer', '役割');
      eq(s.user.nurseryId, null, 'nurseryId');
      s.responses.filter((r) => r.nurseryId === 'n02').forEach((r) => hasNoKeys(r, CONTENT, '無効にした園の報告'));
      ok(JSON.stringify(s).indexOf('コスモスの途中経過') < 0, '無効にした園のコメントが見えます');
      w.fail(D('n02'), 'respond', [{ noticeId: tid, nurseryId: 'n02', action: 'done', requestId: 'sec-inactive' }]);
    } finally {
      w.saveSettingsWith(ADMIN, (p) => { p.nurseries.find((x) => x.id === 'n02').active = true; });
    }
    eq(R(w.boot(D('n02'), true), tid, 'n02').comment, 'コスモスの途中経過', '有効に戻すと自園の内容が見える');
  });
  test('表示範囲：下書きは ID を知っていても園長に見えず、エラーメッセージにもタイトルが出ない', () => {
    const title = '極秘：まだ公開しない下書きのタイトル';
    const did = w.notice({ title, status: 'draft', responseType: 'submit', fields: FORM, body: '極秘の本文' });
    const errs = [
      w.fail(D('n01'), 'respond', [{ noticeId: did, nurseryId: 'n01', action: 'done', requestId: 'sec-d1' }]),
      w.fail(D('n01'), 'respond', [{ noticeId: did, nurseryId: 'n01', action: 'withdraw', requestId: 'sec-d2' }]),
      w.fail(D('n01'), 'uploadFile', [{ purpose: 'response', noticeId: did, nurseryId: 'n01', name: 'a.pdf', mime: 'application/pdf', data: b64('x') }])
    ];
    errs.forEach((e) => {
      ok(e.message.indexOf('極秘') < 0, 'エラーに下書きの内容が出ています: ' + e.message);
      ok(e.message.indexOf('受付を終了') < 0, '下書きなのに「受付を終了」: ' + e.message);
    });
    const json = JSON.stringify(w.boot(D('n01'), true));
    ok(json.indexOf('極秘') < 0 && json.indexOf(did) < 0, '園長のスナップショットに下書きがあります');
  });

  /* ---------- ロックアウト防止（saveSettings） ---------- */

  test('ロックアウト防止：自分のメールを大文字・空白つきで残した場合は保存できる（同じ人として扱う）', () => {
    w.saveSettingsWith(ADMIN, (p) => { p.admins = ['boss@shinjinsha.jp', 'sub@shinjinsha.jp']; });
    const p = settingsPayload(w.boot('boss@shinjinsha.jp', true).admin);
    p.admins = ['  BOSS@ShinJinsha.JP  ', 'sub@shinjinsha.jp'];
    w.call('boss@shinjinsha.jp', 'saveSettings', p);
    const s = w.boot('boss@shinjinsha.jp', true);
    eq(s.user.role, 'admin', 'boss の役割');
    ok(s.admin.admins.indexOf('boss@shinjinsha.jp') >= 0, '管理者一覧（小文字で保存）: ' + show(s.admin.admins));
  });
  test('ロックアウト防止：自分以外の追加管理者は外せる', () => {
    const p = settingsPayload(w.boot('boss@shinjinsha.jp', true).admin);
    p.admins = ['boss@shinjinsha.jp'];
    w.call('boss@shinjinsha.jp', 'saveSettings', p);
    eq(w.boot('sub@shinjinsha.jp', true).user.role, 'viewer', '外された sub');
    eq(w.boot('boss@shinjinsha.jp', true).user.role, 'admin', 'boss');
  });
  test('ロックアウト防止：admins を送らない保存（動作設定だけ）では管理者一覧は変わらない', () => {
    w.call('boss@shinjinsha.jp', 'saveSettings', { settings: { boardTitle: '本部掲示板（部分保存）' } });
    const s = w.boot('boss@shinjinsha.jp', true);
    eq(s.user.role, 'admin', 'boss');
    deepEq(s.admin.admins, ['boss@shinjinsha.jp'], '管理者一覧');
    eq(s.settings.boardTitle, '本部掲示板（部分保存）');
    eq(s.admin.nurseries.filter((n) => n.emails.length).length, 10, '園のメールが消えました');
    w.saveSettingsWith(ADMIN, (x) => { x.settings.boardTitle = '本部掲示板'; });
  });
  test('ロックアウト防止：有効な園を 1 つも残さない変更は保存できない（データは変わらない）', () => {
    const fp = w.fingerprint();
    const p = settingsPayload(w.boot(ADMIN, true).admin);
    p.nurseries.forEach((n) => { n.active = false; });
    w.fail(ADMIN, 'saveSettings', [p]);
    eq(w.fingerprint(), fp, 'データが変わりました');
  });
  test('ロックアウト防止：同じメールアドレスを 2 つの園に登録できない（大文字・小文字の違いも同じ扱い）', () => {
    const fp = w.fingerprint();
    const bad = (a, b) => {
      const p = settingsPayload(w.boot(ADMIN, true).admin);
      p.nurseries.find((x) => x.id === 'n01').emails = [a];
      p.nurseries.find((x) => x.id === 'n02').emails = [b];
      w.fail(ADMIN, 'saveSettings', [p]);
    };
    bad('dup@shinjinsha.jp', 'dup@shinjinsha.jp');
    bad('Dup@ShinJinsha.jp', ' dup@shinjinsha.jp ');
    // 送らなかった既存の園（n03 のメール）とも重複を確認する
    const p = settingsPayload(w.boot(ADMIN, true).admin);
    p.nurseries = [Object.assign(p.nurseries.find((x) => x.id === 'n01'), { emails: [D('n03')] })];
    w.fail(ADMIN, 'saveSettings', [p]);
    eq(w.fingerprint(), fp, 'データが変わりました');
  });

  /* ---------- ファイルの確認トークン（§5.3・§5.4） ---------- */

  test('ファイル確認：名前・URL はサーバーの記録を使う（クライアントが送った名前・URL は無視）', () => {
    const f = w.upload(D('n04'), id, 'n04').file;
    const forged = Object.assign({}, f, { name: 'すり替え.exe', url: 'https://evil.example.com/steal', mime: 'text/html', size: 1 });
    const res = w.respond(D('n04'), id, 'n04', 'done', { answers: validAnswers(forged) });
    const r = R(res.snapshot, id, 'n04');
    eq(r.files.length, 1, 'files の件数');
    eq(r.files[0].url, f.url, '保存された URL');
    eq(r.files[0].name, f.name, '保存された名前');
    eq(r.answers.file[0].url, f.url, 'answers の URL');
    const json = JSON.stringify(w.boot(ADMIN, true)) + JSON.stringify(w.table('報告').rows);
    ok(json.indexOf('evil.example.com') < 0 && json.indexOf('すり替え') < 0, '偽の名前・URL が保存されました');
  });
  test('ファイル確認：本部の添付（purpose: attachment）として上げたファイルは提出に使えない（代理でも）', () => {
    const a = w.admin('uploadFile', { purpose: 'attachment', name: '様式.pdf', mime: 'application/pdf', data: b64('様式') }).file;
    const fp = w.fingerprint();
    w.fail(ADMIN, 'respond', [{ noticeId: id, nurseryId: 'n06', action: 'done', answers: validAnswers(a), requestId: 'sec-att1' }]);
    w.fail(D('n06'), 'respond', [{ noticeId: id, nurseryId: 'n06', action: 'done', answers: validAnswers(a), requestId: 'sec-att2' }]);
    w.fail(D('n06'), 'respond', [{ noticeId: id, nurseryId: 'n06', action: 'progress', answers: { file: [a] }, requestId: 'sec-att3' }]);
    eq(w.fingerprint(), fp, 'データが変わりました');
  });
  test('ファイル確認：管理者が代理で上げたファイルも、上げた園以外には使えない', () => {
    const f = w.upload(ADMIN, id, 'n06').file;
    w.fail(ADMIN, 'respond', [{ noticeId: id, nurseryId: 'n07', action: 'done', answers: validAnswers(f), requestId: 'sec-px1' }]);
    w.fail(D('n07'), 'respond', [{ noticeId: id, nurseryId: 'n07', action: 'done', answers: validAnswers(f), requestId: 'sec-px2' }]);
    eq(w.respond(D('n06'), id, 'n06', 'done', { answers: validAnswers(f) }).result.state, 'done', '上げた園（n06）では使える');
  });
  test('ファイル確認：確認トークン（キャッシュ）が切れても、上げた園・上げた連絡なら Drive の記録で確かめて提出できる', () => {
    const f = w.upload(D('n08'), id, 'n08').file;
    const f9 = w.upload(D('n09'), id, 'n09').file;
    w.env.advanceCacheClock(6 * 3600 * 1000 + 60 * 1000);
    ok(!w.env.inspectCache('script', 'upl_' + f.fileId), 'トークンが残っています');
    // ほかの園（n08 のファイルを n09 が使う）・別の連絡には使えない
    const fp = w.fingerprint();
    w.fail(D('n09'), 'respond', [{ noticeId: id, nurseryId: 'n09', action: 'done', answers: validAnswers(f), requestId: 'sec-exp0' }]);
    w.fail(ADMIN, 'respond', [{ noticeId: id, nurseryId: 'n07', action: 'progress', answers: { file: [f] }, requestId: 'sec-exp0b' }]);
    eq(w.fingerprint(), fp, 'データが変わりました');
    // 説明（持ち主の記録）を書き換えたファイルは使えない
    w.env.drive.get(f9.fileId).setDescription(JSON.stringify({ p: 'response', n: id, u: 'n08' }));
    w.fail(D('n09'), 'respond', [{ noticeId: id, nurseryId: 'n09', action: 'done', answers: validAnswers(f9), requestId: 'sec-exp1' }]);
    const r = R(w.respond(D('n08'), id, 'n08', 'done', { answers: validAnswers(f) }).snapshot, id, 'n08');
    eq(r.files.length, 1, '提出できたファイル');
    eq(r.files[0].url, f.url, 'URL は Drive の記録');
  });
  test('ファイル確認：他園の提出済みファイル（報告の行にあるファイル）は、トークンが消えても自園には使えない', () => {
    w.env.clearCaches();
    w.fail(D('n09'), 'respond', [{ noticeId: id, nurseryId: 'n09', action: 'done', answers: validAnswers(f1), requestId: 'sec-oth1' }]);
    w.fail(ADMIN, 'respond', [{ noticeId: id, nurseryId: 'n09', action: 'done', answers: validAnswers(f1), requestId: 'sec-oth2' }]);
    ok(!R(w.boot(ADMIN, true), id, 'n09'), 'n09 の報告ができています');
  });
  test('ファイル確認：1 つの項目に添付できるのは 5 件まで（6 件はエラー）', () => {
    const files = [];
    for (let i = 0; i < 6; i++) files.push(w.upload(D('n10'), id, 'n10', { name: 'ファイル' + i + '.pdf' }).file);
    const six = Object.assign(validAnswers(null), { file: files });
    w.fail(D('n10'), 'respond', [{ noticeId: id, nurseryId: 'n10', action: 'done', answers: six, requestId: 'sec-max6' }]);
    const five = Object.assign(validAnswers(null), { file: files.slice(0, 5) });
    const r = R(w.respond(D('n10'), id, 'n10', 'done', { answers: five }).snapshot, id, 'n10');
    eq(r.files.length, 5, '5 件は提出できる');
  });
  test('ファイル確認：応答方法が提出でない・ファイル項目がない・対象外の園にはアップロードできない（Drive にも保存しない）', () => {
    const noFile = w.notice({ title: 'ファイル項目なし', responseType: 'submit', fields: FORM.filter((f) => f.type !== 'file') });
    const only1 = w.notice({ title: '東江だけ', responseType: 'submit', fields: FORM, targets: ['n01'] });
    const before = w.env.drive.list().length;
    const up = (as, nid, n) => w.fail(as, 'uploadFile', [{ purpose: 'response', noticeId: nid, nurseryId: n, name: 'a.pdf', mime: 'application/pdf', data: b64('x') }]);
    up(D('n01'), tid, 'n01');
    up(D('n01'), noFile, 'n01');
    up(D('n02'), only1, 'n02');
    up(ADMIN, only1, 'n02');
    up(ADMIN, id, 'n99');
    eq(w.env.drive.list().length, before, 'Drive にファイルが増えました');
  });

  /* ---------- 受付終了（アーカイブ）・下書き（§5.3） ---------- */

  test('受付終了：アーカイブ後は取り消し・対応中・完了・管理者の代理もできない（データは変わらない）', () => {
    const aid = w.notice({ title: '安全性：アーカイブ', responseType: 'task' });
    w.respond(D('n01'), aid, 'n01', 'done', { comment: '完了しました' });
    w.admin('setNoticeStatus', { id: aid, version: w.version(aid), status: 'archived' });
    const fp = w.fingerprint();
    [
      [D('n01'), 'n01', 'withdraw'], [D('n01'), 'n01', 'progress'], [D('n01'), 'n01', 'done'],
      [D('n02'), 'n02', 'done'], [ADMIN, 'n02', 'done'], [ADMIN, 'n01', 'withdraw']
    ].forEach(([as, n, action], i) => {
      const e = w.fail(as, 'respond', [{ noticeId: aid, nurseryId: n, action, requestId: 'sec-arc-' + i }]);
      ok(e.message.indexOf('この連絡は受付を終了しています。') >= 0, action + ' のメッセージ: ' + e.message);
    });
    eq(w.fingerprint(), fp, 'データが変わりました');
    eq(R(w.boot(D('n03'), true), aid, 'n01').state, 'done', 'アーカイブ後も状態は全園に見える');
  });
  test('受付終了：アーカイブ・下書きの連絡には、同じ requestId の再送でも報告できない', () => {
    const aid = w.notice({ title: '安全性：再送', responseType: 'ack' });
    w.call(D('n01'), 'respond', { noticeId: aid, nurseryId: 'n01', action: 'done', requestId: 'sec-replay' });
    w.admin('setNoticeStatus', { id: aid, version: w.version(aid), status: 'archived' });
    w.fail(D('n01'), 'respond', [{ noticeId: aid, nurseryId: 'n01', action: 'withdraw', requestId: 'sec-replay' }], /受付を終了/);
    w.admin('setNoticeStatus', { id: aid, version: w.version(aid), status: 'draft' });
    w.fail(D('n01'), 'respond', [{ noticeId: aid, nurseryId: 'n01', action: 'withdraw', requestId: 'sec-replay' }]);
  });
  test('下書き：管理者の代理でも報告・アップロードできない（「見つからない」扱い）', () => {
    const did = w.notice({ title: '安全性：下書き', status: 'draft', responseType: 'submit', fields: FORM });
    const fp = w.fingerprint();
    const files = w.env.drive.list().length;
    const e = w.fail(ADMIN, 'respond', [{ noticeId: did, nurseryId: 'n01', action: 'progress', answers: { name: '代理' }, requestId: 'sec-dr1' }]);
    ok(e.message.indexOf('受付を終了') < 0, '下書きで「受付を終了」: ' + e.message);
    w.fail(ADMIN, 'uploadFile', [{ purpose: 'response', noticeId: did, nurseryId: 'n01', name: 'a.pdf', mime: 'application/pdf', data: b64('x') }]);
    eq(w.fingerprint(), fp, 'データが変わりました');
    eq(w.env.drive.list().length, files, 'Drive にファイルが増えました');
  });
  test('下書き：公開 → 下書きに戻すと報告できず、再公開すると以前の報告が残っている', () => {
    const pid = w.notice({ title: '安全性：下書きに戻す', responseType: 'task' });
    w.respond(D('n01'), pid, 'n01', 'done', { comment: '戻す前の報告' });
    w.admin('setNoticeStatus', { id: pid, version: w.version(pid), status: 'draft' });
    w.fail(D('n01'), 'respond', [{ noticeId: pid, nurseryId: 'n01', action: 'withdraw', requestId: 'sec-back1' }]);
    w.fail(D('n02'), 'respond', [{ noticeId: pid, nurseryId: 'n02', action: 'done', requestId: 'sec-back2' }]);
    w.admin('setNoticeStatus', { id: pid, version: w.version(pid), status: 'published' });
    const r = R(w.boot(D('n01'), true), pid, 'n01');
    eq(r.state, 'done', '再公開後の状態');
    eq(r.comment, '戻す前の報告', '再公開後のコメント');
    ok(!R(w.boot(ADMIN, true), pid, 'n02'), '下書きの間に n02 の報告ができています');
  });
  test('受付終了・下書きの連絡にはリマインドを送れない（メールも送らない）', () => {
    const rid = w.notice({ title: '安全性：リマインド', responseType: 'ack' });
    const mails = w.mails().length;
    w.admin('setNoticeStatus', { id: rid, version: w.version(rid), status: 'archived' });
    w.fail(ADMIN, 'sendReminder', [{ noticeId: rid }]);
    w.admin('setNoticeStatus', { id: rid, version: w.version(rid), status: 'draft' });
    w.fail(ADMIN, 'sendReminder', [{ noticeId: rid }]);
    eq(w.mails().length, mails, 'メールが送られました');
  });
});

/* =====================================================================
 * 25. レビュー指摘への対応（セキュリティ・GAS の実行環境・文言・サーバーの動作）
 * ===================================================================== */

/** シートの行を直接書き換える（管理者がスプレッドシートを編集した・時間がたった状態を作る） */
function editRows(w, name, pred, patch) {
  const sh = w.sheet(name);
  const lr = sh.getLastRow(), lc = sh.getLastColumn();
  const values = sh.getRange(1, 1, lr, lc).getValues();
  const header = values[0].map((h) => String(h).trim());
  let n = 0;
  for (let r = 1; r < values.length; r++) {
    const o = {};
    header.forEach((h, i) => { o[h] = values[r][i]; });
    if (!pred(o)) continue;
    Object.keys(patch).forEach((k) => {
      const c = header.indexOf(k);
      ok(c >= 0, '「' + name + '」に ' + k + ' 列がありません');
      sh.getRange(r + 1, c + 1).setValue(patch[k]);
    });
    n++;
  }
  ok(n > 0, '「' + name + '」に該当する行がありません');
  return n;
}
const daysAgoIso = (d) => new Date(Date.now() - d * 86400000).toISOString();
const lastLog = (w, action) => w.logs().filter((r) => String(r.action) === action).pop();
const rootFolder = (w) => w.env.globals.DriveApp.getFolderById(w.props().ROOT_FOLDER_ID);
const editorsOf = (item) => item.getEditors().map((u) => u.getEmail());

group('25. レビュー指摘への対応', () => {
  const w = makeWorld('review-fixes');
  w.registerDirectors();

  /* ---------- 未登録アカウントの「園を選んで報告」・回答の公開範囲 ---------- */
  // （グループ 8・12・23 に追加したテストで確認）

  /* ---------- Drive：削除した連絡・差し替えたファイル ---------- */

  test('deleteNotice：提出ファイル/<id>/ と、ほかの連絡が使っていない本部添付をゴミ箱へ（複製先が使う添付は残す）', () => {
    const a1 = w.admin('uploadFile', { purpose: 'attachment', name: '様式A.pdf', mime: 'application/pdf', data: b64('A') }).file;
    const a2 = w.admin('uploadFile', { purpose: 'attachment', name: '様式B.pdf', mime: 'application/pdf', data: b64('B') }).file;
    const att = (f) => ({ kind: 'file', name: f.name, url: f.url, mime: f.mime, fileId: f.fileId, size: f.size });
    const id = w.notice({ title: '削除する提出', responseType: 'submit', fields: FORM, attachments: [att(a1), att(a2)] });
    w.notice({ title: '複製した連絡', attachments: [att(a2)] });
    const f = w.upload(D('n01'), id, 'n01').file;
    w.respond(D('n01'), id, 'n01', 'done', { answers: validAnswers(f) });
    const orphan = w.upload(D('n02'), id, 'n02').file;   // アップロードしただけで提出しなかったファイル
    const folder = w.env.drive.list().find((x) => x.kind === 'folder' && x.name === id);
    ok(folder && !folder.trashed, '提出ファイルのフォルダがありません');
    w.admin('deleteNotice', { id, version: w.version(id) });
    const item = (fid) => w.env.drive.list().find((x) => x.id === fid);
    eq(item(folder.id).trashed, true, '提出ファイル/<id>/ フォルダ');
    eq(item(a1.fileId).trashed, true, '使われなくなった本部添付');
    eq(item(a2.fileId).trashed, false, '複製した連絡が使っている本部添付');
    ok(item(f.fileId) && item(orphan.fileId), 'ファイルの記録が消えています');
    ok(/ゴミ箱/.test(String(lastLog(w, 'notice.delete').detail)), '履歴: ' + lastLog(w, 'notice.delete').detail);
  });
  test('respond：「園を選んで報告」の未登録アカウントが出し直しても、前のファイルはゴミ箱に移さない（内容が見えないため）', () => {
    const id = w.notice({ title: '未登録の園の出し直し', responseType: 'submit', fields: FORM });
    w.saveSettingsWith(ADMIN, (p) => { p.settings.allowNurserySelect = true; p.nurseries.find((n) => n.id === 'n10').emails = []; });
    try {
      const f1 = w.upload(GUEST, id, 'n10').file;
      w.respond(GUEST, id, 'n10', 'done', { answers: validAnswers(f1) });
      const f2 = w.upload('staff2@shinjinsha.jp', id, 'n10').file;
      w.respond('staff2@shinjinsha.jp', id, 'n10', 'done', { answers: validAnswers(f2) });
      eq(w.env.drive.get(f1.fileId).isTrashed(), false, '前のファイル');
    } finally {
      w.saveSettingsWith(ADMIN, (p) => { p.settings.allowNurserySelect = false; p.nurseries.find((n) => n.id === 'n10').emails = [D('n10')]; });
    }
  });
  test('respond：提出から外したファイル（差し替え前のファイル）はゴミ箱へ、提出中のファイルは残す', () => {
    const id = w.notice({ title: '差し替え', responseType: 'submit', fields: FORM });
    const f1 = w.upload(D('n01'), id, 'n01', { name: '間違えたファイル.pdf' }).file;
    const f2 = w.upload(D('n01'), id, 'n01', { name: '正しいファイル.pdf' }).file;
    w.respond(D('n01'), id, 'n01', 'progress', { answers: { file: [f1] } });
    eq(w.env.drive.get(f1.fileId).isTrashed(), false, '一時保存中のファイル');
    w.respond(D('n01'), id, 'n01', 'done', { answers: validAnswers(f2) });
    eq(w.env.drive.get(f1.fileId).isTrashed(), true, '差し替え前のファイル');
    eq(w.env.drive.get(f2.fileId).isTrashed(), false, '提出中のファイル');
  });

  /* ---------- メールアドレス：法人のドメインだけ・全角の正規化 ---------- */

  test('saveSettings：shinjinsha.jp 以外の園長・管理者のアドレスはエラー（打ち間違い shinjunsha.jp・gmail.com）', () => {
    const fp = w.fingerprint();
    const e1 = expectFail(() => w.saveSettingsWith(ADMIN, (p) => { p.nurseries.find((n) => n.id === 'n01').emails = ['director-n01@shinjunsha.jp']; }),
      /shinjinsha\.jp のアドレスではありません/);
    ok(/東江こども園/.test(e1.message), 'どの園かが分かりません: ' + e1.message);
    expectFail(() => w.saveSettingsWith(ADMIN, (p) => { p.admins = ['someone@gmail.com']; }), /shinjinsha\.jp のアドレスではありません/);
    eq(w.fingerprint(), fp, 'データが変わりました');
  });
  test('メールアドレスの正規化：全角英数字・全角＠・末尾のドットを直して保存し、ログインと一致する', () => {
    w.saveSettingsWith(ADMIN, (p) => { p.nurseries.find((n) => n.id === 'n02').emails = ['ｋｉｍｕｒａ＠ｓｈｉｎｊｉｎｓｈａ．ｊｐ', 'Tanaka@ShinJinsha.jp.']; });
    deepEq(w.boot(ADMIN, true).admin.nurseries.find((n) => n.id === 'n02').emails, ['kimura@shinjinsha.jp', 'tanaka@shinjinsha.jp']);
    eq(w.boot('kimura@shinjinsha.jp', true).user.nurseryId, 'n02', 'kimura の園');
    eq(w.boot('tanaka@shinjinsha.jp').user.role, 'director', 'tanaka の役割');
    w.saveSettingsWith(ADMIN, (p) => { p.nurseries.find((n) => n.id === 'n02').emails = [D('n02')]; });
  });
  test('シートを直接編集して法人外のアドレスを入れても、メールの宛先にしない', () => {
    editRows(w, '園', (o) => String(o.id) === 'n03', { emails: D('n03') + ',leak@shinjunsha.jp' });
    deepEq(w.boot(ADMIN, true).admin.nurseries.find((n) => n.id === 'n03').emails, [D('n03')]);
    const before = w.mails().length;
    w.notice({ title: '宛先の確認', notify: true, targets: ['n03'] });
    const m = w.mails().slice(before);
    eq(m.length, 1, '送信数');
    deepEq(m[0].recipients, [D('n03')], '宛先');
  });

  /* ---------- アップロード：拒否する種類 ---------- */

  test('アップロード：末尾のドット・空白（a.exe.）や、追加した危険な種類（.msc .cpl .reg .iso .url .dll .pif .appref-ms .html .svg）は拒否', () => {
    const id = w.notice({ title: '危険なファイル', responseType: 'submit', fields: FORM });
    const before = w.env.drive.list().length;
    ['invoice.exe.', 'invoice.exe. .', 'invoice.exe .', 'a.msc', 'a.cpl', 'a.reg', 'a.iso', 'a.url', 'a.dll', 'a.pif', 'a.appref-ms',
      'a.html', 'a.HTM', 'a.svg', 'a.docm.lnk', 'report‮fdp.exe', 'x.exe​'].forEach((name) => {
      w.fail(D('n01'), 'uploadFile', [{ purpose: 'response', noticeId: id, nurseryId: 'n01', name, mime: 'application/pdf', data: b64('x') }],
        /アップロードできません/);
    });
    w.fail(D('n01'), 'uploadFile', [{ purpose: 'response', noticeId: id, nurseryId: 'n01', name: 'a.txt', mime: 'text/html', data: b64('<b>x</b>') }]);
    eq(w.env.drive.list().length, before, 'Drive にファイルが増えました');
    const r = w.upload(D('n01'), id, 'n01', { name: 'memo.pdf. ' });
    ok(/_memo\.pdf$/.test(r.file.name), '末尾のドットを除いた名前: ' + r.file.name);
  });
  test('アップロード：法人内の共有を設定できたか（shared）を返す（失敗したら false）', () => {
    const id = w.notice({ title: '共有の結果', responseType: 'submit', fields: FORM });
    eq(w.upload(D('n01'), id, 'n01').shared, true, 'shared');
    w.env.setSharingFails(true);
    try {
      const r = w.allowingConsoleErrors(() => w.upload(D('n01'), id, 'n01'));
      eq(r.shared, false, '共有できなかったときの shared');
      ok(r.file.fileId, 'アップロード自体は成功');
    } finally { w.env.setSharingFails(false); }
  });
  test('ファイルの上限（maxFileMb）は 20MB まで（21 はエラー。シートに 50 と書いても 20 として扱う）', () => {
    w.fail(ADMIN, 'saveSettings', [settingsPayload(w.boot(ADMIN, true).admin)].map((p) => { p.settings.maxFileMb = 21; return p; }), /1〜20/);
    w.saveSettingsWith(ADMIN, (p) => { p.settings.maxFileMb = 20; });
    eq(w.boot(D('n01'), true).settings.maxFileMb, 20);
    editRows(w, '設定', (o) => String(o.key) === 'maxFileMb', { value: '50' });
    eq(w.boot(D('n01'), true).settings.maxFileMb, 20, 'シートの 50');
    w.saveSettingsWith(ADMIN, (p) => { p.settings.maxFileMb = 10; });
  });

  /* ---------- 取り消せない処理の後のロック・ロックを離す前の確定 ---------- */

  test('sendReminder：記録のときにロックが混雑していても成功として返し、押し直しても二重に送らない', () => {
    const id = w.notice({ title: '混雑時のリマインド' });
    w.respond(D('n01'), id, 'n01', 'done');
    const before = w.mails().length;
    w.env.setLockBusy(true);
    let res;
    try { res = w.admin('sendReminder', { noticeId: id }); } finally { w.env.setLockBusy(false); }
    eq(res.result.sent.length, 9, 'sent');
    eq(w.mails().length - before, 9, '送信数');
    w.fail(ADMIN, 'sendReminder', [{ noticeId: id }], /送信したばかり/);
    eq(w.mails().length - before, 9, '押し直しで送られました');
    eq(w.admin('sendReminder', { noticeId: id, nurseryIds: ['n02'] }).result.sent.length, 1, '別の園へのリマインドは送れる');
  });
  test('exportResponses：履歴の記録でロックが混雑していても、作ったスプレッドシートの URL を返す', () => {
    const id = w.notice({ title: '混雑時の書き出し' });
    const count = w.env.spreadsheetIds().length;
    w.env.setLockBusy(true);
    let res;
    try { res = w.admin('exportResponses', { noticeId: id }); } finally { w.env.setLockBusy(false); }
    ok(/\/d\//.test(res.result.url), 'url: ' + res.result.url);
    eq(w.env.spreadsheetIds().length, count + 1, '作ったスプレッドシートの数');
  });
  test('withLock_：ロックを離す前に SpreadsheetApp.flush() で書き込みを確定する', () => {
    const SA = w.env.globals.SpreadsheetApp;
    const orig = SA.flush;
    const calls = [];
    SA.flush = function () { calls.push(w.env.isScriptLockHeld()); };
    try {
      const id = w.notice({ title: 'flush の確認' });
      calls.length = 0;
      w.respond(D('n04'), id, 'n04', 'done');
    } finally { SA.flush = orig; }
    ok(calls.length >= 1, 'flush が呼ばれていません');
    ok(calls.every((x) => x === true), 'ロックの外で flush しています');
  });

  /* ---------- Web アプリの URL（/dev のリンクを園長に送らない） ---------- */

  test('webAppUrl：ScriptApp が /dev の URL を返しても使わない（設定の …/exec を優先。不正な URL はエラー）', () => {
    const devUrl = 'https://script.google.com/a/macros/shinjinsha.jp/s/AKfycbTEST/dev';
    const prodUrl = 'https://script.google.com/a/macros/shinjinsha.jp/s/AKfycbPROD123/exec';
    const orig = w.env.options.webAppUrl;
    w.env.options.webAppUrl = devUrl;
    try {
      eq(w.boot(D('n01'), true).settings.webAppUrl, '', '/dev のときの webAppUrl');
      let before = w.mails().length;
      w.notice({ title: '/dev のとき', notify: true, targets: ['n01'] });
      let m = w.mails().slice(before)[0];
      ok(m.body.indexOf('script.google.com') < 0, '/dev のリンクがメールにあります');
      ok(m.body.indexOf(SPEC_SETTINGS.portalUrl) >= 0, 'ポータルのリンクがありません');
      w.fail(ADMIN, 'saveSettings', [{ settings: { webAppUrl: devUrl } }], /exec/);
      w.fail(ADMIN, 'saveSettings', [{ settings: { webAppUrl: 'http://example.com/exec' } }], /exec/);
      w.admin('saveSettings', { settings: { webAppUrl: prodUrl } });
      const s = w.boot(ADMIN, true);
      eq(s.settings.webAppUrl, prodUrl, 'snapshot の webAppUrl');
      eq(s.admin.settings.webAppUrl, prodUrl, 'admin.settings.webAppUrl');
      before = w.mails().length;
      const id = w.notice({ title: '設定の URL', notify: true, targets: ['n01'] });
      m = w.mails().slice(before)[0];
      ok(m.body.indexOf(prodUrl + '?notice=' + id) >= 0, 'メールのリンク: ' + m.body);
    } finally {
      w.env.options.webAppUrl = orig;
      w.admin('saveSettings', { settings: { webAppUrl: '' } });
    }
    eq(w.boot(D('n01'), true).settings.webAppUrl, WEB_APP_URL, '設定が空なら ScriptApp の …/exec');
  });

  /* ---------- 古いアーカイブ（スナップショットの大きさ） ---------- */

  test('古いアーカイブ（' + 180 + '日以上動きなし）はスナップショットに含めず、getArchive で取得できる（表示範囲も同じ）', () => {
    const id = w.notice({ title: '去年の連絡', responseType: 'task' });
    w.respond(D('n01'), id, 'n01', 'done', { comment: '東江の古いコメント' });
    w.respond(D('n02'), id, 'n02', 'done', { comment: 'コスモスの古いコメント' });
    w.admin('setNoticeStatus', { id, version: w.version(id), status: 'archived' });
    const old = daysAgoIso(200);
    editRows(w, '連絡', (o) => String(o.id) === id, { createdAt: old, updatedAt: old, publishedAt: old });
    editRows(w, '報告', (o) => String(o.noticeId) === id, { updatedAt: old, doneAt: old, submittedAt: old });
    const sA = w.boot(ADMIN, true), s1 = w.boot(D('n01'), true);
    ok(!N(sA, id) && !N(s1, id), 'スナップショットに古いアーカイブがあります');
    ok(!s1.responses.some((r) => r.noticeId === id), '古いアーカイブの報告があります');
    eq(sA.archive.hidden, 1, 'archive.hidden');
    eq(sA.archive.days, 180, 'archive.days');
    const a1 = w.call(D('n01'), 'getArchive', { limit: 10 });
    eq(a1.total, 1, 'total');
    eq(a1.nextOffset, null, 'nextOffset');
    eq(a1.notices[0].id, id);
    hasNoKeys(a1.notices[0], ['memo', 'createdBy'], '園長に返す連絡');
    eq(R(a1, id, 'n01').comment, '東江の古いコメント', '自園の内容');
    hasNoKeys(R(a1, id, 'n02'), ['comment', 'answers', 'files'], '他園の報告');
    eq(R(w.call(ADMIN, 'getArchive'), id, 'n02').comment, 'コスモスの古いコメント', '本部は内容も見える');
    w.fail(ADMIN, 'getArchive', [{ offset: -1 }]);
    w.fail(ADMIN, 'getArchive', [{ before: 'x' }]);
    // 本部が触ると（承認など）最近の動きになり、スナップショットに戻る
    const res = w.admin('reviewResponse', { noticeId: id, nurseryId: 'n02', action: 'approve' });
    ok(N(res.snapshot, id), '承認した後のスナップショットにありません');
    eq(res.snapshot.archive.hidden, 0, '承認した後の archive.hidden');
  });

  /* ---------- 管理者の Drive の共有 ---------- */

  test('saveSettings：追加した管理者にデータのフォルダ・DB を共有し、外した管理者からは外す（履歴に名前）', () => {
    w.saveSettingsWith(ADMIN, (p) => { p.admins = ['newboss@shinjinsha.jp']; });
    ok(editorsOf(rootFolder(w)).indexOf('newboss@shinjinsha.jp') >= 0, 'フォルダの編集者: ' + editorsOf(rootFolder(w)));
    ok(/追加 newboss@shinjinsha\.jp/.test(String(lastLog(w, 'settings.save').detail)), '履歴: ' + lastLog(w, 'settings.save').detail);
    w.saveSettingsWith(ADMIN, (p) => { p.admins = ['other@shinjinsha.jp']; });
    ok(editorsOf(rootFolder(w)).indexOf('newboss@shinjinsha.jp') < 0, '外した管理者がフォルダの編集者に残っています');
    ok(editorsOf(w.db()).indexOf('newboss@shinjinsha.jp') < 0, '外した管理者がスプレッドシートの編集者に残っています');
    const d = String(lastLog(w, 'settings.save').detail);
    ok(/追加 other@shinjinsha\.jp/.test(d) && /削除 newboss@shinjinsha\.jp/.test(d), '入れ替えの履歴: ' + d);
    BOOT_ADMINS.filter((a) => a !== OWNER && /@shinjinsha\.jp$/.test(a)).forEach((a) => ok(editorsOf(rootFolder(w)).indexOf(a) >= 0, a + ' が外されました'));
  });
  test('exportResponses：書き出した管理者がデータのフォルダを共有されていなければ共有する（URL を開けるように）', () => {
    rootFolder(w).removeEditor('other@shinjinsha.jp');
    const id = w.notice({ title: '書き出しの共有' });
    w.call('other@shinjinsha.jp', 'exportResponses', { noticeId: id });
    ok(editorsOf(rootFolder(w)).indexOf('other@shinjinsha.jp') >= 0, 'フォルダの編集者: ' + editorsOf(rootFolder(w)));
    w.saveSettingsWith(ADMIN, (p) => { p.admins = []; });
  });

  test('respond・reviewResponse：書き込む行はロック内で読んだ行番号を使い、報告シートを読み直さない（全体の読み込みは 2 回）', () => {
    const id = w.notice({ title: '読み込み回数', responseType: 'task' });
    w.respond(D('n09'), id, 'n09', 'done');
    const sh = w.sheet('報告');
    ok(w.db().getSheetByName('報告') === sh, 'シートのオブジェクトが毎回変わるため数えられません');
    const orig = sh.getRange;
    let full = 0;
    sh.getRange = function (r, c, nr) {
      if (r === 1 && c === 1 && typeof nr === 'number' && nr === sh.getLastRow() && nr > 1) full++;
      return orig.apply(this, arguments);
    };
    try {
      full = 0;
      w.respond(D('n09'), id, 'n09', 'done', { comment: '修正' });
      eq(full, 2, 'respond で報告シート全体を読んだ回数（ロック内の最新・書き込み後のスナップショット）');
      full = 0;
      w.admin('reviewResponse', { noticeId: id, nurseryId: 'n09', action: 'approve' });
      ok(full <= 3, 'reviewResponse で報告シート全体を読んだ回数: ' + full);
    } finally { sh.getRange = orig; }
    eq(R(w.boot(ADMIN, true), id, 'n09').reviewed, true, '正しい行に書けている');
    eq(R(w.boot(ADMIN), id, 'n09').comment, '修正');
  });

  /* ---------- 初期設定を毎回やり直さない ---------- */

  test('初期設定：済んでいれば、キャッシュが消えても読み込みでロックを取らない（版が変わったときだけやり直す）', () => {
    w.boot(ADMIN, true);
    w.env.clearCaches();
    const before = w.env.stats.lockAcquisitions;
    w.boot(D('n01'));
    w.boot(D('n02'));
    eq(w.env.stats.lockAcquisitions, before, 'ロックを取った回数');
    w.env.globals.PropertiesService.getScriptProperties().deleteProperty('SETUP_VERSION');
    w.boot(D('n01'));
    ok(w.env.stats.lockAcquisitions > before, '版が無いのに初期設定をしていません');
    ok(w.props().SETUP_VERSION, 'SETUP_VERSION が保存されていません');
  });

  /* ---------- セルの文字数・キャッシュの分割 ---------- */

  test('1 セル 50,000 文字を超える回答は、英語のエラーではなく日本語で止める（データは変わらない）', () => {
    const fields = Array.from({ length: 17 }, (_, i) => ({ id: 't' + i, type: 'textarea', label: '記述' + (i + 1), required: false, options: [], help: '' }));
    const id = w.notice({ title: '長い回答', responseType: 'submit', fields });
    const answers = {};
    fields.forEach((f) => { answers[f.id] = 'あ'.repeat(3000); });
    const fp = w.fingerprint();
    w.fail(D('n01'), 'respond', [{ noticeId: id, nurseryId: 'n01', action: 'progress', answers, requestId: 'long-1' }], /長すぎて保存できません/);
    eq(w.fingerprint(), fp, 'データが変わりました');
  });
  test('キャッシュの分割：サロゲートペア（𠮷 など）の途中で分けない（キャッシュ経由でも文字化けしない）', () => {
    const body = '𠮷'.repeat(4000);
    let split = false, meta = null, json = '';
    for (let k = 0; k < 12 && !split; k++) {
      w.notice({ title: 'サロゲート' + 'a'.repeat(k), body });
      w.boot(ADMIN, true);
      meta = JSON.parse(w.env.inspectCache('script', 'dbc_meta').value);
      const parts = [];
      for (let i = 0; i < meta.n; i++) parts.push(w.env.inspectCache('script', 'dbc_' + meta.key + '_' + i).value);
      json = parts.join('');
      for (let b = 30000; b < json.length; b += 30000) {
        const c = json.charCodeAt(b - 1);
        if (c >= 0xD800 && c <= 0xDBFF) split = true;   // 30000 文字ごとに切ると、ここでペアが分かれる
      }
    }
    ok(split, '分割の境目にサロゲートペアが来る状態を作れませんでした');
    for (let i = 0; i < meta.n; i++) {
      const v = w.env.inspectCache('script', 'dbc_' + meta.key + '_' + i).value;
      const last = v.charCodeAt(v.length - 1), first = v.charCodeAt(0);
      ok(!(last >= 0xD800 && last <= 0xDBFF), 'チャンク ' + i + ' の末尾がペアの前半です');
      ok(!(first >= 0xDC00 && first <= 0xDFFF), 'チャンク ' + i + ' の先頭がペアの後半です');
    }
    const s = w.boot(D('n01'));   // キャッシュから
    ok(s.notices.filter((n) => /^サロゲート/.test(n.title)).every((n) => n.body === body), 'キャッシュ経由の本文が変わっています');
  });

  /* ---------- 自動リマインド：二重送信・トリガーの持ち主・記録 ---------- */

  test('dailyReminder：同じ日にトリガーが 2 回動いても 1 回だけ送る（送る前に今日の分を確保）', () => {
    const id = w.notice({ title: '自動リマインドの重複', deadline: jstDate(1) });
    void id;
    w.saveSettingsWith(ADMIN, (p) => { p.settings.autoRemind = true; });
    try {
      const ev = w.env.triggerEvent('dailyReminder');
      ok(ev, 'トリガーがありません');
      const before = w.mails().length;
      const r1 = w.call('', 'dailyReminder', ev);
      const sent = w.mails().length - before;
      ok(r1.sent > 0 && sent > 0, '1 回目に送っていません');
      const r2 = w.call('', 'dailyReminder', ev);
      eq(w.mails().length - before, sent, '2 回目にも送りました');
      ok(/送信済み/.test(r2.reason || ''), '2 回目の結果: ' + show(r2));
    } finally {
      w.saveSettingsWith(ADMIN, (p) => { p.settings.autoRemind = false; });
    }
  });
  test('installDailyReminder：Web アプリをデプロイした人以外がエディタから実行すると断る（見えないトリガーで二重送信になるため）', () => {
    w.boot(ADMIN, true);   // Web アプリの実行で、デプロイした人（OWNER）を覚える
    eq(w.props().APP_OWNER, OWNER, 'APP_OWNER');
    w.env.setEffectiveUser('master@shinjinsha.jp');
    try {
      w.fail('master@shinjinsha.jp', 'installDailyReminder', [], /デプロイしたアカウント/);
      eq(w.env.triggers().filter((t) => t.owner === 'master@shinjinsha.jp').length, 0, 'トリガーができました');
    } finally { w.env.setEffectiveUser(OWNER); }
  });
  test('saveSettings：自動リマインドの設定に失敗したら result.warning で知らせる', () => {
    const SA = w.env.globals.ScriptApp;
    const extra = [];
    for (let i = 0; i < 20; i++) extra.push(SA.newTrigger('otherJob').timeBased().everyDays(1).create());
    try {
      const res = w.allowingConsoleErrors(() => w.saveSettingsWith(ADMIN, (p) => { p.settings.autoRemind = true; }));
      ok(res.result && /自動リマインドを開始できませんでした/.test(res.result.warning || ''), 'result: ' + show(res.result));
    } finally {
      extra.forEach((t) => SA.deleteTrigger(t));
      w.saveSettingsWith(ADMIN, (p) => { p.settings.autoRemind = false; });
    }
    eq(Object.keys(w.saveSettingsWith(ADMIN, () => {}).result).length, 0, '成功したときの result');
  });

  /* ---------- メールの文面 ---------- */

  test('公開済みの連絡の再通知は「更新」のメール（件名【本部掲示板・更新】・報告済みの園には対応不要の一言）', () => {
    const id = w.notice({ title: '人数報告', notify: false, deadline: '', body: '短い本文' });
    w.respond(D('n01'), id, 'n01', 'done');
    const before = w.mails().length;
    const r = w.admin('saveNotice', noticeInput({ id, version: w.version(id), title: '人数報告', notify: true, deadline: '', body: '短い本文' }));
    const m = w.mails().slice(before);
    eq(r.result.mailed, 10, 'mailed');
    m.forEach((x) => eq(x.subject, '【本部掲示板・更新】人数報告', '件名'));
    const m1 = m.find((x) => x.recipients.indexOf(D('n01')) >= 0), m2 = m.find((x) => x.recipients.indexOf(D('n02')) >= 0);
    ok(m1.body.indexOf('内容が更新されました') >= 0 && m1.body.indexOf('新しい連絡') < 0, 'リード文: ' + m1.body.split('\n')[2]);
    ok(m1.body.indexOf('すでに報告済みの園は') >= 0, '報告済みの園への一言がありません');
    ok(m2.body.indexOf('すでに報告済みの園は') < 0, '未報告の園に「報告済み」の一言があります');
    ok(m2.body.indexOf('■ 期限：なし') >= 0, '期限なしの書き方');
    ok(m2.body.indexOf('■ 内容：\n短い本文') >= 0 && m2.body.indexOf('続きは掲示板') < 0, '短い本文は「■ 内容：」（続きの案内なし）');
    ok(/通知メール：送信 10園/.test(String(lastLog(w, 'notice.update').detail)), '通知メールの履歴: ' + lastLog(w, 'notice.update').detail);
  });
  test('競合のメッセージは「右上の更新ボタン（⟳）」を案内する', () => {
    const id = w.notice({ title: '競合の文言' });
    w.admin('saveNotice', noticeInput({ id, version: 1, title: '競合の文言（1）' }));
    w.fail(ADMIN, 'saveNotice', [noticeInput({ id, version: 1, title: '競合の文言（2）' })], /更新ボタン（⟳）/);
  });

  /* ---------- 期限後（late）は毎回求める ---------- */

  test('期限後：期限を延ばす・直すと、すでにある報告の「期限後」も直る（全園から見て）', () => {
    const id = w.notice({ title: '期限の訂正', responseType: 'task', deadline: jstDate(-1) });
    w.respond(D('n01'), id, 'n01', 'done');
    eq(R(w.boot(D('n05'), true), id, 'n01').late, true, '延ばす前');
    w.admin('saveNotice', noticeInput({ id, version: w.version(id), title: '期限の訂正', responseType: 'task', deadline: jstDate(5) }));
    eq(R(w.boot(D('n05'), true), id, 'n01').late, false, '延ばした後（他園から）');
    eq(R(w.boot(ADMIN, true), id, 'n01').late, false, '延ばした後（本部）');
    ok(/期限 .+→.+/.test(String(lastLog(w, 'notice.update').detail)), '履歴に期限の変更: ' + lastLog(w, 'notice.update').detail);
  });
  test('期限後：期限内に出した報告は、期限後の差し戻し→再提出や「報告を修正」でも期限後にならない（取り消して出し直せば期限後）', () => {
    const id = w.notice({ title: '期限内の提出', responseType: 'task', deadline: jstDate(-1) });
    w.respond(D('n02'), id, 'n02', 'done', { comment: '期限内に出しました' });
    const before = daysAgoIso(3);
    editRows(w, '報告', (o) => String(o.noticeId) === id && String(o.nurseryId) === 'n02', { doneAt: before, submittedAt: before });
    eq(R(w.boot(D('n05'), true), id, 'n02').late, false, '期限内の提出');
    w.admin('reviewResponse', { noticeId: id, nurseryId: 'n02', action: 'return', reason: '記入漏れがあります' });
    w.respond(D('n02'), id, 'n02', 'done', { comment: '直しました' });
    let r = R(w.boot(D('n05'), true), id, 'n02');
    eq(r.state, 'done');
    eq(r.late, false, '差し戻し後の再提出');
    w.admin('reviewResponse', { noticeId: id, nurseryId: 'n02', action: 'approve' });
    r = R(w.respond(D('n02'), id, 'n02', 'done', { comment: '誤字を直しました' }).snapshot, id, 'n02');
    eq(r.late, false, '報告を修正');
    eq(r.reviewed, false, '内容を変えたので本部確認は外れる');
    w.respond(D('n02'), id, 'n02', 'withdraw');
    eq(R(w.respond(D('n02'), id, 'n02', 'done').snapshot, id, 'n02').late, true, '取り消して出し直した');
  });
  test('期限後：以前の版で保存した差し戻しの行（submittedAt なし）も、再提出で期限後にならない（doneAt で補う）', () => {
    const id = w.notice({ title: '以前の版の行', responseType: 'task', deadline: jstDate(-1) });
    w.respond(D('n08'), id, 'n08', 'done');
    w.admin('reviewResponse', { noticeId: id, nurseryId: 'n08', action: 'return', reason: '直してください' });
    const before = daysAgoIso(3);
    editRows(w, '報告', (o) => String(o.noticeId) === id && String(o.nurseryId) === 'n08', { doneAt: before, submittedAt: '' });
    eq(R(w.respond(D('n08'), id, 'n08', 'done').snapshot, id, 'n08').late, false, '再提出の late');
  });
  test('期限：時刻なしは 23:59:59.999（画面と同じ「その日の終わり」）', () => {
    eq(w.project.deadlineMs_('2026-12-01', ''), Date.UTC(2026, 11, 1, 14, 59, 59, 999), '時刻なし');
    eq(w.project.deadlineMs_('2026-12-01', '17:00'), Date.UTC(2026, 11, 1, 8, 0, 0, 0), '17:00');
  });

  /* ---------- 新しく追加した園 ---------- */

  test('新しく追加した園は、それより前に公開した「全園」の連絡の対象にならない（明示して選べば対象）', () => {
    const oldId = w.notice({ title: '追加前の全園の連絡', deadline: jstDate(-1) });
    w.saveSettingsWith(ADMIN, (p) => {
      p.nurseries.push({ id: '', name: '新しいこども園', short: '新園', mark: '新', color: 'indigo', emails: ['director-n11@shinjinsha.jp'], active: true, order: 11 });
    });
    const s = w.boot(ADMIN, true);
    const n11 = s.nurseries.find((n) => n.name === '新しいこども園');
    ok(n11 && isIso(n11.addedAt), '追加した園の addedAt: ' + show(n11));
    w.fail('director-n11@shinjinsha.jp', 'respond', [{ noticeId: oldId, nurseryId: n11.id, action: 'done', requestId: 'n11-old' }], /対象ではありません/);
    w.saveSettingsWith(ADMIN, (p) => { p.settings.autoRemind = true; });
    const before = w.mails().length;
    w.call(ADMIN, 'dailyReminder');
    ok(!w.mails().slice(before).some((m) => m.recipients.indexOf('director-n11@shinjinsha.jp') >= 0 && m.body.indexOf('追加前の全園の連絡') >= 0),
      '追加した園に、追加前の連絡のリマインドが届きました');
    w.saveSettingsWith(ADMIN, (p) => { p.settings.autoRemind = false; });
    const newId = w.notice({ title: '追加後の全園の連絡' });
    eq(w.respond('director-n11@shinjinsha.jp', newId, n11.id, 'done').result.state, 'done', '追加後の連絡');
    w.admin('saveNotice', noticeInput({ id: oldId, version: w.version(oldId), title: '追加前の全園の連絡', deadline: jstDate(-1), targets: NIDS.concat([n11.id]) }));
    eq(w.respond('director-n11@shinjinsha.jp', oldId, n11.id, 'done').result.state, 'done', '明示して選んだとき');
    w.saveSettingsWith(ADMIN, (p) => { p.nurseries.find((n) => n.id === n11.id).active = false; });
  });

  /* ---------- 差し戻し・承認 ---------- */

  test('差し戻し：受付終了（アーカイブ）後は差し戻せない・承認はできる・未確認の「承認を取り消す」は何もしない', () => {
    const id = w.notice({ title: '受付終了後の確認', responseType: 'task' });
    w.respond(D('n01'), id, 'n01', 'done');
    w.respond(D('n02'), id, 'n02', 'done');
    w.admin('setNoticeStatus', { id, version: w.version(id), status: 'archived' });
    const fp = w.fingerprint();
    w.fail(ADMIN, 'reviewResponse', [{ noticeId: id, nurseryId: 'n01', action: 'return', reason: '直してください' }], /差し戻せません/);
    eq(w.fingerprint(), fp, 'データが変わりました');
    eq(R(w.admin('reviewResponse', { noticeId: id, nurseryId: 'n02', action: 'approve' }).snapshot, id, 'n02').reviewed, true, '承認');
    const v = R(w.boot(ADMIN, true), id, 'n01').version;
    const logs = w.logs().length;
    w.admin('reviewResponse', { noticeId: id, nurseryId: 'n01', action: 'unapprove' });
    eq(R(w.boot(ADMIN, true), id, 'n01').version, v, '未確認の取り消しで version が変わりました');
    eq(w.logs().length, logs, '未確認の取り消しで履歴が増えました');
  });
  test('差し戻し：対象から外した園は差し戻せない', () => {
    const id = w.notice({ title: '対象の変更' , responseType: 'task' });
    w.respond(D('n03'), id, 'n03', 'done');
    w.admin('saveNotice', noticeInput({ id, version: w.version(id), title: '対象の変更', responseType: 'task', targets: ['n01'] }));
    w.fail(ADMIN, 'reviewResponse', [{ noticeId: id, nurseryId: 'n03', action: 'return', reason: '直して' }], /対象ではない/);
  });
  test('差し戻し：園にメールで知らせる（件名【本部掲示板・差し戻し】・理由・リンク。notify:false なら送らない）', () => {
    const id = w.notice({ title: '差し戻しの通知', responseType: 'submit', fields: FORM, deadline: jstDate(20) });
    const f = w.upload(D('n04'), id, 'n04').file;
    w.respond(D('n04'), id, 'n04', 'done', { answers: validAnswers(f) });
    let before = w.mails().length;
    const res = w.admin('reviewResponse', { noticeId: id, nurseryId: 'n04', action: 'return', reason: '参加人数を確認してください' });
    const m = w.mails().slice(before);
    eq(m.length, 1, '送信数');
    eq(res.result.mailed, 1, 'result.mailed');
    deepEq(m[0].recipients, [D('n04')]);
    eq(m[0].subject, '【本部掲示板・差し戻し】差し戻しの通知');
    ok(m[0].body.indexOf('参加人数を確認してください') >= 0, '理由がありません');
    ok(m[0].body.indexOf(WEB_APP_URL + '?notice=' + id) >= 0, 'リンクがありません');
    ok(/メールで通知しました/.test(String(lastLog(w, 'response.return').detail)), '履歴: ' + lastLog(w, 'response.return').detail);
    w.respond(D('n04'), id, 'n04', 'done', { answers: validAnswers(f) });
    before = w.mails().length;
    w.admin('reviewResponse', { noticeId: id, nurseryId: 'n04', action: 'return', reason: 'もう一度', notify: false });
    eq(w.mails().length, before, 'notify:false で送りました');
  });
  test('自動リマインド：差し戻し中の連絡は期限に関係なく【差し戻し】として先頭に入る（件名・結びの一言）', () => {
    w.saveSettingsWith(ADMIN, (p) => { p.settings.autoRemind = true; });
    try {
      const before = w.mails().length;
      w.call(ADMIN, 'dailyReminder');
      const m = w.mails().slice(before).find((x) => x.recipients.indexOf(D('n04')) >= 0);
      ok(m, 'n04 に送っていません');
      ok(m.body.indexOf('【差し戻し】差し戻しの通知') >= 0, '差し戻しの連絡がありません');
      ok(/^【本部掲示板】未完了の連絡のお知らせ（\d+件・差し戻し/.test(m.subject), '件名: ' + m.subject);
      ok(m.body.indexOf('お手数ですが、ご対応をお願いします。') >= 0, '結びの一言がありません');
      ok(m.body.indexOf('▼ 掲示板で開く') >= 0, 'リンクの見出し');
    } finally {
      w.saveSettingsWith(ADMIN, (p) => { p.settings.autoRemind = false; });
    }
  });
  test('承認・差し戻し：本部が見ていた版（version）と違えば断る（見ていない内容を承認しない）', () => {
    const id = w.notice({ title: '見ていない内容', responseType: 'task' });
    w.respond(D('n05'), id, 'n05', 'done', { comment: '10人' });
    const v1 = R(w.boot(ADMIN, true), id, 'n05').version;
    w.respond(D('n05'), id, 'n05', 'done', { comment: '99人' });
    w.fail(ADMIN, 'reviewResponse', [{ noticeId: id, nurseryId: 'n05', action: 'approve', version: v1 }], /内容を更新しました/);
    eq(R(w.boot(ADMIN, true), id, 'n05').reviewed, false, '承認されました');
    const v2 = R(w.boot(ADMIN, true), id, 'n05').version;
    eq(R(w.admin('reviewResponse', { noticeId: id, nurseryId: 'n05', action: 'approve', version: v2 }).snapshot, id, 'n05').reviewed, true);
  });
  test('取り消し（未対応に戻す）で差し戻し理由も消える', () => {
    const id = w.notice({ title: '差し戻し後の取り消し', responseType: 'task' });
    w.respond(D('n06'), id, 'n06', 'done');
    w.admin('reviewResponse', { noticeId: id, nurseryId: 'n06', action: 'return', reason: '人数が違います' });
    const r = R(w.respond(ADMIN, id, 'n06', 'withdraw').snapshot, id, 'n06');
    eq(r.state, 'pending');
    eq(r.returnReason, '', 'returnReason');
  });

  /* ---------- 書き出し ---------- */

  test('書き出し：数値の項目は数値（SUM で合計できる）・提出していない下書きの回答は書き出さない', () => {
    const id = w.notice({ title: '人数の集計', responseType: 'submit', fields: FORM });
    const f = w.upload(D('n01'), id, 'n01').file;
    w.respond(D('n01'), id, 'n01', 'done', { answers: validAnswers(f) });
    w.respond(D('n02'), id, 'n02', 'progress', { comment: '集計中です', answers: { name: '下書き', count: '5' } });
    const url = w.admin('exportResponses', { noticeId: id }).result.url;
    const sh = w.env.openSpreadsheet(/\/d\/([A-Za-z0-9_-]+)/.exec(url)[1]).getSheets()[0];
    const v = sh.getDataRange().getValues();
    const col = v[0].indexOf('参加人数');
    const r1 = v.find((r) => r[0] === '東江こども園'), r2 = v.find((r) => r[0] === '今尾コスモスこども園');
    eq(r1[col], 12, '東江の参加人数（数値）');
    ok(sh.getRange(2, col + 1).getNumberFormat() !== '@', '参加人数の列が文字列の書式です');
    eq(r2[col], '', '下書きの参加人数');
    ok(r2.indexOf('下書き') < 0, '下書きの回答が書き出されています');
    ok(r2.indexOf('集計中です') >= 0, 'コメントは書き出す');
  });

  /* ---------- 履歴 ---------- */

  test('履歴：園長のメールアドレスの追加・削除、アーカイブから下書きへの変更を記録する', () => {
    w.saveSettingsWith(ADMIN, (p) => { p.nurseries.find((n) => n.id === 'n07').emails = ['new-n07@shinjinsha.jp']; });
    const d = String(lastLog(w, 'settings.save').detail);
    ok(/追加 new-n07@shinjinsha\.jp/.test(d) && /削除 director-n07@shinjinsha\.jp/.test(d), '履歴: ' + d);
    w.saveSettingsWith(ADMIN, (p) => { p.nurseries.find((n) => n.id === 'n07').emails = [D('n07')]; });
    const id = w.notice({ title: 'アーカイブから戻す' });
    w.admin('setNoticeStatus', { id, version: w.version(id), status: 'archived' });
    w.admin('saveNotice', noticeInput({ id, version: w.version(id), title: 'アーカイブから戻す', status: 'draft' }));
    ok(w.hasLog('notice.draft', (r) => String(r.noticeId) === id && /アーカイブから下書き/.test(String(r.detail))), 'notice.draft がありません');
  });
  test('自動リマインド：送れなかった園（送信上限・メール未登録）も履歴に残す', () => {
    w.notice({ title: '送れないリマインド', deadline: jstDate(1) });
    w.saveSettingsWith(ADMIN, (p) => { p.settings.autoRemind = true; });
    w.env.setMailQuota(0);
    try {
      w.call(ADMIN, 'dailyReminder');
    } finally {
      w.env.setMailQuota(1500);
      w.saveSettingsWith(ADMIN, (p) => { p.settings.autoRemind = false; });
    }
    const d = String(lastLog(w, 'remind.send').detail);
    ok(/自動リマインド：送信 0園／送信できず \d+園（.*送信上限/.test(d), '履歴: ' + d);
  });
});

/* =====================================================================
 * 24. 全体のチェック
 * ===================================================================== */

group('24. 全体のチェック（すべてのテストを通して）', () => {
  test('google.script.run の戻り値に Date・関数・配列内の undefined などが一度も含まれない（' + STATS.checkedValues + ' 回の呼び出しを検査）', () => {
    ok(STATS.checkedValues > 0, '検査した呼び出しがありません');
    eq(STATS.illegal.length, 0, STATS.illegal.slice(0, 5).join(' / '));
  });
  test('データのスプレッドシートへの書き込みはすべてスクリプトロックの中', () => {
    const bad = [];
    WORLDS.forEach((w) => {
      const dbId = w.env.getScriptProperties().DB_ID;
      w.env.stats.unlockedWrites.filter((x) => x.spreadsheetId === dbId && x.fn).forEach((x) => bad.push(w.label + ': ' + x.fn + ' → ' + x.sheet + '.' + x.op));
    });
    const uniq = Array.from(new Set(bad));
    eq(uniq.length, 0, 'ロックの外での書き込み ' + uniq.slice(0, 8).join(' / '));
  });
  test('サーバーが console.error を出していない（握りつぶされた失敗がない）', () => {
    const errs = [];
    WORLDS.forEach((w) => w.env.consoleLog.forEach((e) => {
      if (e.level === 'error' && w.ignoredConsole.indexOf(e) < 0) errs.push(w.label + '（' + e.execution + '）: ' + e.message);
    }));
    const uniq = Array.from(new Set(errs));
    eq(uniq.length, 0, uniq.slice(0, 6).join('\n          '));
  });
  test('エミュレーターの警告がない（数式化・オブジェクトのまま書き込み・不明なタイムゾーンなど）', () => {
    const warns = [];
    WORLDS.forEach((w) => w.env.warnings.forEach((x) => warns.push(w.label + '（' + x.execution + '）: ' + x.message)));
    const uniq = Array.from(new Set(warns));
    eq(uniq.length, 0, uniq.slice(0, 6).join('\n          '));
  });
}, true);

/* =====================================================================
 * 結果
 * ===================================================================== */

const passed = results.filter((r) => r.ok && !r.skipped).length;
const skipped = results.filter((r) => r.skipped).length;
const failed = results.filter((r) => !r.ok);
console.log('\n' + '─'.repeat(60));
const summary = '結果: ' + results.length + ' 件中 ' + passed + ' 件成功' + (skipped ? '・' + skipped + ' 件スキップ' : '') + '・' + failed.length + ' 件失敗' +
  dim('（サーバー関数の呼び出し ' + STATS.calls + ' 回）');
console.log(failed.length ? red(summary) : green(summary));
if (failed.length) {
  console.log('\n失敗したテスト:');
  failed.forEach((f) => console.log('  ' + red('✗') + ' [' + f.group + '] ' + f.name + '\n      ' + dim(errText(f.error).split('\n')[0])));
}
process.exitCode = failed.length ? 1 : 0;
