#!/usr/bin/env node
/**
 * dev/build-demo.js — demo/demo.html（1 ファイルで動くデモ）を作る
 *
 *   node dev/build-demo.js [--out demo/demo.html]
 *
 * 親ページ：上部の小さなデモ用ツールバー（表示ユーザーの切替・初期状態に戻す・送信メール）
 *          ＋ GAS エミュレーターと gas/コード.gs をこのページの中で実行（データはメモリのみ・再読み込みで初期化）
 * iframe  ：gas/Index.html に rpc-shim を差し込んだもの（srcdoc）。google.script.run は親ページのエミュレーターへ
 *
 * 外部リソースは Google Fonts のスタイルシートだけ。埋め込むスクリプトは「</script」などを無害化している。
 */
'use strict';

if (!process.env.TZ) process.env.TZ = 'Asia/Tokyo';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Shim = require('./rpc-shim.js');
const { createGasEnvironment } = require('./gas-emulator.js');
const GasLoader = require('./load-gas.js');

const ROOT = path.resolve(__dirname, '..');
const CODE_PATH = path.join(ROOT, 'gas', 'コード.gs');
const INDEX_PATH = path.join(ROOT, 'gas', 'Index.html');
const FILES = {
  emulator: path.join(__dirname, 'gas-emulator.js'),
  loader: path.join(__dirname, 'load-gas.js'),
  shim: path.join(__dirname, 'rpc-shim.js')
};

function fail(msg) {
  console.error('[build-demo] ' + msg);
  process.exit(1);
}

/* ---------- 引数 ---------- */
let outPath = path.join(ROOT, 'demo', 'demo.html');
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--out' || argv[i] === '-o') outPath = path.resolve(argv[++i]);
  else if (argv[i].startsWith('--out=')) outPath = path.resolve(argv[i].slice(6));
  else if (argv[i] === '--help' || argv[i] === '-h') { console.log('使い方: node dev/build-demo.js [--out demo/demo.html]'); process.exit(0); }
  else fail('不明なオプション: ' + argv[i]);
}

if (!fs.existsSync(CODE_PATH)) fail('gas/コード.gs が見つかりません: ' + CODE_PATH);
if (!fs.existsSync(INDEX_PATH)) fail('gas/Index.html が見つかりません: ' + INDEX_PATH);

const GAS_SOURCE = fs.readFileSync(CODE_PATH, 'utf8');
const INDEX_HTML = fs.readFileSync(INDEX_PATH, 'utf8');
const SRC = {
  emulator: fs.readFileSync(FILES.emulator, 'utf8'),
  loader: fs.readFileSync(FILES.loader, 'utf8'),
  shim: fs.readFileSync(FILES.shim, 'utf8')
};

/* ---------- 事前確認：Node 上で同じ手順（読み込み → 園長登録 → サンプル投入）が通るか ---------- */
let preflight;
(function () {
  const env = createGasEnvironment({ timeZone: 'Asia/Tokyo', webAppUrl: 'https://example.invalid/demo', quiet: true, files: { Index: INDEX_HTML } });
  let project;
  try {
    project = GasLoader.loadGasProject(env, GAS_SOURCE, { fileName: 'コード.gs' });
  } catch (e) {
    fail('gas/コード.gs を評価できません:\n' + (e && e.stack || e));
  }
  let info;
  try {
    info = GasLoader.prepareDevWorld(env, project, { seed: true });
  } catch (e) {
    fail('デモの準備（園長メールの登録）に失敗しました:\n' + (e && e.stack || e));
  }
  if (!info.seeded) fail('サンプルデータを投入できません: ' + info.warnings.join(' / '));
  env.setActiveUser(GasLoader.DEV_ADMIN);
  const snap = project.getBootstrap();
  const bad = Shim.findIllegalValue(snap, 'result');
  if (bad) fail('getBootstrap の戻り値に GAS で返せない値があります: ' + bad.kind + ' @ ' + bad.path);
  preflight = { notices: snap.notices.length, responses: snap.responses.length, nurseries: info.nurseries };
})();

/* ---------- ページ ---------- */

const ICON = {
  reset: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M12 5V2L8 6l4 4V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"/></svg>',
  mail: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4-8 5-8-5V6l8 5 8-5v2z"/></svg>',
  person: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>',
  close: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>'
};

const personaOptions = (() => {
  let h = '<option value="' + GasLoader.DEV_ADMIN + '">本部管理者</option><optgroup label="各園長">';
  preflight.nurseries.forEach((n) => {
    h += '<option value="' + n.email + '">' + n.name.replace(/[&<>"]/g, '') + ' 園長</option>';
  });
  h += '</optgroup><option value="' + GasLoader.DEV_GUEST + '">未登録（閲覧のみ）</option>';
  return h;
})();

const CSS = `
:root{
  --primary:#0b57d0;--on-primary:#fff;--primary-container:#d3e3fd;--on-primary-container:#041e49;
  --surface:#fff;--surface-low:#f8fafd;--surface-container:#f0f4f9;--surface-high:#e9eef6;
  --on-surface:#1f1f1f;--on-surface-variant:#444746;--outline:#747775;--outline-variant:#c4c7c5;
  --tertiary-container:#c4eed0;--on-tertiary-container:#072711;
  --scrim:rgb(0 0 0 / .32);
  color-scheme:light;
}
@media (prefers-color-scheme: dark){
  :root:not([data-theme="light"]){
    --primary:#a8c7fa;--on-primary:#062e6f;--primary-container:#0842a0;--on-primary-container:#d3e3fd;
    --surface:#1e1f20;--surface-low:#131314;--surface-container:#282a2c;--surface-high:#333537;
    --on-surface:#e3e3e3;--on-surface-variant:#c4c7c5;--outline:#8e918f;--outline-variant:#444746;
    --tertiary-container:#0f5223;--on-tertiary-container:#c4eed0;
    color-scheme:dark;
  }
}
:root[data-theme="dark"]{
  --primary:#a8c7fa;--on-primary:#062e6f;--primary-container:#0842a0;--on-primary-container:#d3e3fd;
  --surface:#1e1f20;--surface-low:#131314;--surface-container:#282a2c;--surface-high:#333537;
  --on-surface:#e3e3e3;--on-surface-variant:#c4c7c5;--outline:#8e918f;--outline-variant:#444746;
  --tertiary-container:#0f5223;--on-tertiary-container:#c4eed0;
  color-scheme:dark;
}
*{box-sizing:border-box}
html,body{height:100%;margin:0}
body{display:flex;flex-direction:column;height:100vh;height:100dvh;overflow:hidden;background:var(--surface-low);color:var(--on-surface);
  font:13px/1.4 "Google Sans Text","Google Sans","Noto Sans JP",Roboto,"Hiragino Sans","Yu Gothic UI",sans-serif}
.demo-bar{flex:none;display:flex;align-items:center;gap:10px;min-height:44px;padding:4px 12px;background:var(--surface-container);
  border-bottom:1px solid var(--outline-variant);white-space:nowrap}
.badge{flex:none;font-weight:700;font-size:11px;letter-spacing:.08em;color:var(--on-tertiary-container);background:var(--tertiary-container);
  border-radius:8px;padding:3px 8px}
.name{flex:none;font-weight:500;color:var(--on-surface-variant)}
.persona{display:flex;align-items:center;gap:6px;min-width:0;color:var(--on-surface)}
.persona svg{flex:none;color:var(--on-surface-variant)}
.persona select{min-width:0;max-width:17rem;height:32px;font:inherit;color:var(--on-surface);background:var(--surface);
  border:1px solid var(--outline);border-radius:8px;padding:0 28px 0 10px;appearance:none;-webkit-appearance:none;cursor:pointer;
  background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);
  background-position:calc(100% - 15px) 14px,calc(100% - 10px) 14px;background-size:5px 5px;background-repeat:no-repeat}
.persona select:hover{border-color:var(--on-surface)}
.spacer{flex:1 1 auto;min-width:4px}
.note{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;color:var(--on-surface-variant);font-size:12px}
.btn{flex:none;display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 14px;border-radius:999px;font:inherit;font-weight:500;
  cursor:pointer;border:1px solid transparent;background:transparent;color:var(--primary);transition:background-color .15s cubic-bezier(.2,0,0,1)}
.btn:hover{background:color-mix(in srgb,var(--primary) 8%,transparent)}
.btn:active{background:color-mix(in srgb,var(--primary) 12%,transparent)}
.btn.outlined{border-color:var(--outline);}
.count{min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:var(--primary);color:var(--on-primary);font-size:11px;
  line-height:18px;text-align:center}
.count[data-zero]{background:var(--surface-high);color:var(--on-surface-variant)}
:focus-visible{outline:2px solid var(--primary);outline-offset:2px}
iframe#app{flex:1 1 auto;display:block;width:100%;min-height:0;border:0;background:var(--surface)}
.toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#303030;color:#f2f2f2;border-radius:8px;padding:10px 16px;
  box-shadow:0 2px 8px rgb(0 0 0/.3);opacity:0;pointer-events:none;transition:opacity .2s cubic-bezier(.2,0,0,1);z-index:10}
.toast.show{opacity:1}
dialog{width:min(44rem,calc(100vw - 32px));max-height:min(80dvh,46rem);padding:0;border:0;border-radius:28px;background:var(--surface);
  color:var(--on-surface);box-shadow:0 8px 28px rgb(0 0 0/.28)}
dialog::backdrop{background:var(--scrim)}
.dlg{display:flex;flex-direction:column;max-height:min(80dvh,46rem)}
.dlg header{display:flex;align-items:center;gap:8px;padding:18px 16px 10px 24px}
.dlg h2{flex:1;margin:0;font-size:18px;font-weight:500}
.dlg .sub{padding:0 24px 8px;color:var(--on-surface-variant);font-size:12px}
.dlg .list{overflow:auto;padding:0 16px 20px}
.icon-btn{display:inline-grid;place-items:center;width:40px;height:40px;border:0;border-radius:999px;background:transparent;color:var(--on-surface-variant);cursor:pointer}
.icon-btn:hover{background:color-mix(in srgb,var(--on-surface) 8%,transparent)}
details.mail{border:1px solid var(--outline-variant);border-radius:12px;margin:0 0 8px;background:var(--surface-low)}
details.mail summary{cursor:pointer;list-style:none;padding:10px 14px;display:grid;gap:2px}
details.mail summary::-webkit-details-marker{display:none}
details.mail b{font-weight:500}
details.mail .meta{color:var(--on-surface-variant);font-size:12px;overflow:hidden;text-overflow:ellipsis}
details.mail pre{margin:0;padding:0 14px 12px;white-space:pre-wrap;word-break:break-word;font:12px/1.6 "Noto Sans JP",sans-serif;color:var(--on-surface)}
.empty{padding:24px 8px;text-align:center;color:var(--on-surface-variant)}
.boot-error{margin:24px;padding:16px;border-radius:12px;background:#f9dedc;color:#410e0b;white-space:pre-wrap}
@media (max-width:820px){.note{display:none}}
@media (max-width:560px){.name,.btn .label,.persona .lbl{display:none}.demo-bar{gap:6px;padding:4px 8px}.btn{padding:0 10px}.persona select{max-width:52vw}}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
`;

const BODY = `
<header class="demo-bar" role="toolbar" aria-label="デモの操作">
  <span class="badge">デモ</span>
  <span class="name">本部掲示板 v2</span>
  <label class="persona" for="persona">${ICON.person}<span class="lbl">デモ表示：</span>
    <select id="persona" aria-label="デモ表示（だれとして表示するか）">${personaOptions}</select>
  </label>
  <span class="spacer"></span>
  <span class="note" title="このデモはブラウザの中の模擬環境で動いています。メールは実際には送信されず、データは再読み込みで初期状態に戻ります。">ブラウザ内の模擬環境（メールは送信されません・再読み込みで初期化）</span>
  <button type="button" class="btn" id="mails" aria-label="送信されたメールを見る">${ICON.mail}<span class="label">送信メール</span><span class="count" id="mail-count" data-zero>0</span></button>
  <button type="button" class="btn outlined" id="reset" aria-label="初期状態に戻す" title="データを初期状態（サンプルデータ）に戻します">${ICON.reset}<span class="label">初期状態に戻す</span></button>
</header>
<iframe id="app" title="本部掲示板（デモ）"></iframe>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<dialog id="mail-dialog" aria-labelledby="mail-title">
  <div class="dlg">
    <header><h2 id="mail-title">送信されたメール</h2><button type="button" class="icon-btn" id="mail-close" aria-label="閉じる">${ICON.close}</button></header>
    <div class="sub">デモでは実際には送信されません。公開時の通知やリマインドで送られる内容を確認できます。</div>
    <div class="list" id="mail-list"></div>
  </div>
</dialog>`;

/** 親ページで動かすデモ本体 */
const MAIN = `
(function () {
  'use strict';
  var GAS_SOURCE = ${Shim.jsonForScript(GAS_SOURCE)};
  var INDEX_HTML = ${Shim.jsonForScript(INDEX_HTML)};
  var SHIM_SOURCE = ${Shim.jsonForScript(SRC.shim)};
  var ADMIN = ${Shim.jsonForScript(GasLoader.DEV_ADMIN)};
  var DEV_PARAMS = ['as', 'devbar', 'latency'];

  var frame = document.getElementById('app');
  var select = document.getElementById('persona');
  var mailCount = document.getElementById('mail-count');
  var toastEl = document.getElementById('toast');
  var env = null, project = null, persona = ADMIN, toastTimer = null;

  function webAppUrl() {
    try {
      if (/^https?:$/.test(location.protocol)) return location.href.split('#')[0].split('?')[0];
    } catch (e) { /* 無視 */ }
    return '#';
  }
  function params() {
    var q = {};
    try { q = GasRpcShim.parseQuery(location.search); } catch (e) { q = {}; }
    DEV_PARAMS.forEach(function (k) { delete q[k]; });
    return q;
  }
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 2400);
  }
  function updateMailCount() {
    var n = env ? env.mail.length : 0;
    mailCount.textContent = String(n);
    if (n) mailCount.removeAttribute('data-zero'); else mailCount.setAttribute('data-zero', '');
  }

  function boot() {
    env = GasEmulator.createGasEnvironment({
      timeZone: 'Asia/Tokyo', webAppUrl: webAppUrl(), quiet: true, files: { Index: INDEX_HTML },
      onMail: function () { setTimeout(updateMailCount, 0); },
      onConsole: function (e) { if (e.level === 'error' && window.console) console.error('[GAS console.error]', e.message); }
    });
    project = GasLoader.loadGasProject(env, GAS_SOURCE, { fileName: 'コード.gs' });
    var info = GasLoader.prepareDevWorld(env, project, { seed: true });
    info.warnings.forEach(function (w) { if (window.console) console.warn('[demo] ' + w); });
    updateMailCount();
  }

  /** iframe の google.script.run からの呼び出し（GAS と同じく、呼び出しごとに 1 回の実行） */
  window.__GAS_BACKEND__ = function (fn, args) {
    return new Promise(function (resolve, reject) {
      try {
        resolve(project.$invoke(String(fn), GasRpcShim.jsonClone(args || []), persona));
      } catch (e) {
        if (e && e.name && e.name !== 'Error' && window.console) console.error('[demo] ' + fn + ':', e);
        reject(e);
      }
    });
  };
  // iframe から親を直接参照できない環境（別オリジン扱い）では postMessage で受ける
  GasRpcShim.serveBackendOverPostMessage(window, window.__GAS_BACKEND__);

  function pageHtml() {
    var html = INDEX_HTML;
    try {
      var q = params(), p1 = {};
      Object.keys(q).forEach(function (k) { p1[k] = q[k][0]; });
      var out = project.$invoke('doGet', [{ parameter: p1, parameters: q, queryString: '', contextPath: '', contentLength: -1 }], persona);
      if (out && typeof out.getContent === 'function') html = out.getContent();
    } catch (e) { if (window.console) console.warn('[demo] doGet:', e); }
    var cfg = { latency: [150, 400], location: params() };
    var head = '\\x3Cscript>window.__GAS_SHIM_CONFIG__ = ' + GasRpcShim.jsonForScript(cfg) + ';\\x3C/script>' +
      '\\x3Cscript>' + GasRpcShim.scriptSafe(SHIM_SOURCE) + '\\x3C/script>';
    return GasRpcShim.injectHtml(html, { head: head });
  }

  function render() {
    frame.srcdoc = pageHtml();
  }

  function showError(e) {
    var msg = 'デモを起動できませんでした。\\n' + (e && e.message ? e.message : String(e));
    frame.srcdoc = '<!DOCTYPE html><meta charset="utf-8"><body style="font-family:sans-serif"><div style="margin:24px;padding:16px;border-radius:12px;background:#f9dedc;color:#410e0b;white-space:pre-wrap">' +
      msg.replace(/[&<>]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]; }) + '</div></body>';
  }

  // 表示ユーザー（?as= で初期値を指定可）
  try {
    var asParam = GasRpcShim.parseQuery(location.search).as;
    if (asParam && Array.prototype.some.call(select.options, function (o) { return o.value === asParam[0]; })) persona = asParam[0];
  } catch (e) { /* 無視 */ }
  select.value = persona;
  select.addEventListener('change', function () {
    persona = select.value;
    render();
    toast(select.options[select.selectedIndex].text + ' として表示しています');
  });

  document.getElementById('reset').addEventListener('click', function () {
    try {
      env.reset();
      GasLoader.prepareDevWorld(env, project, { seed: true });
      updateMailCount();
      render();
      toast('初期状態に戻しました');
    } catch (e) { showError(e); }
  });

  // 送信メール
  var dlg = document.getElementById('mail-dialog');
  var list = document.getElementById('mail-list');
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function fmtTime(iso) {
    try { return new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)); }
    catch (e) { return iso; }
  }
  document.getElementById('mails').addEventListener('click', function () {
    var mails = env ? env.mail.slice().reverse() : [];
    list.innerHTML = mails.length ? mails.map(function (m, i) {
      return '<details class="mail"' + (i === 0 ? ' open' : '') + '><summary><b>' + esc(m.subject) + '</b><span class="meta">宛先：' + esc(m.to) +
        ' ・ ' + esc(fmtTime(m.at)) + '</span></summary><pre>' + esc(m.body) + '</pre></details>';
    }).join('') : '<div class="empty">まだメールは送信されていません。<br>本部管理者で「公開時にメールで通知」をオンにして連絡を公開するか、リマインドを送ると、ここに表示されます。</div>';
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
  });
  document.getElementById('mail-close').addEventListener('click', function () { if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); });
  dlg.addEventListener('click', function (ev) { if (ev.target === dlg && dlg.close) dlg.close(); });

  try {
    boot();
    render();
  } catch (e) {
    if (window.console) console.error(e);
    showError(e);
  }
})();`;

function scriptTag(code) {
  return '<script>\n' + Shim.scriptSafe(code) + '\n<\/script>';
}

const html = `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>本部掲示板 デモ</title>
<meta name="description" content="社会福祉法人 真人舎「本部掲示板 v2」のデモ。本部管理者・各園長・未登録ユーザーの表示を切り替えて操作を試せます（ブラウザ内の模擬環境）。">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;500;700&display=swap">
<style>${CSS}</style>
</head>
<body>${BODY}
${scriptTag(SRC.emulator)}
${scriptTag(SRC.loader)}
<script>window.__GAS_SHIM_NO_AUTOINSTALL__ = true;<\/script>
${scriptTag(SRC.shim)}
${scriptTag(MAIN)}
</body>
</html>
`;

/* ---------- 書き出し前の検査：スクリプトが途中で切れていないか・構文が正しいか ---------- */
(function verify() {
  const opens = (html.match(/<script\b/gi) || []).length;
  const closes = (html.match(/<\/script\s*>/gi) || []).length;
  if (opens !== closes) fail('script タグの数が合いません（開始 ' + opens + '・終了 ' + closes + '）。埋め込みの無害化に失敗しています。');
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m, n = 0;
  while ((m = re.exec(html))) {
    n++;
    try { new vm.Script(m[1], { filename: 'demo-script-' + n + '.js' }); } catch (e) { fail('埋め込んだスクリプト ' + n + ' の構文エラー: ' + e.message); }
  }
  if (n !== opens) fail('script タグの解析に失敗しました。');
  if (/<link[^>]+href="(?!https:\/\/fonts\.(googleapis|gstatic)\.com)/i.test(html)) fail('Google Fonts 以外の外部リソースがあります。');
  if (/<script[^>]+src=/i.test(html)) fail('外部スクリプトがあります。');
})();

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, html, 'utf8');
const kb = (Buffer.byteLength(html) / 1024).toFixed(0);
console.log('[build-demo] ' + path.relative(process.cwd(), outPath) + ' を作成しました（' + kb + ' KB）');
console.log('             サンプル：連絡 ' + preflight.notices + ' 件・報告 ' + preflight.responses + ' 件・園 ' + preflight.nurseries.length + ' 園');
