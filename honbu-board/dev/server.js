#!/usr/bin/env node
/**
 * dev/server.js — 本部掲示板 v2 のローカル開発サーバー（依存パッケージなし）
 *
 *   node dev/server.js [--port 8787] [--seed] [--latency 150-400] [--allow-select] [--host 127.0.0.1] [--quiet]
 *
 *  GET  /?as=<email>&notice=<id>&view=<tab>  gas/Index.html（doGet 経由）に rpc-shim と開発用のペルソナ切替を差し込んで返す
 *  POST /rpc   {fn, args, as}                 エミュレーター上でサーバー関数を実行 → {ok:true, value} / {ok:false, error}
 *  GET  /__dev/state                          ペルソナ・メール件数・警告など（JSON）
 *  GET  /__dev/mails                          送信されたメール（JSON）／ /__dev/mail で一覧ページ
 *  POST /__dev/reset                          データを初期状態に戻す（--seed ならサンプルも再投入）
 *
 * データはすべてメモリ上（エミュレーター）にあり、サーバーを止めると消える。
 * gas/コード.gs を保存すると次の呼び出しから自動で読み直す（データはそのまま）。
 *
 * 他のスクリプトからは require('./dev/server.js').startServer({port: 0, seed: true, latency: 0}) で起動できる。
 */
'use strict';

if (!process.env.TZ) process.env.TZ = 'Asia/Tokyo';   // GAS のスクリプトのタイムゾーン（Date のローカル時刻）

const http = require('http');
const fs = require('fs');
const path = require('path');
const { createGasEnvironment } = require('./gas-emulator.js');
const GasLoader = require('./load-gas.js');
const Shim = require('./rpc-shim.js');

const ROOT = path.resolve(__dirname, '..');
const GAS_DIR = path.join(ROOT, 'gas');
const CODE_PATH = path.join(GAS_DIR, 'コード.gs');
const INDEX_PATH = path.join(GAS_DIR, 'Index.html');
const SHIM_PATH = path.join(__dirname, 'rpc-shim.js');
const BODY_LIMIT = 64 * 1024 * 1024;

/* ---------------------------------------------------------------------
 * 小物
 * --------------------------------------------------------------------- */

const C = process.stdout.isTTY ? { red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', cyan: '\x1b[36m', dim: '\x1b[2m', bold: '\x1b[1m', reset: '\x1b[0m' }
  : { red: '', green: '', yellow: '', cyan: '', dim: '', bold: '', reset: '' };

function hhmmss() {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

class DevError extends Error {}

function parseArgs(argv) {
  const o = { port: 8787, host: '127.0.0.1', seed: false, latency: [150, 400], allowSelect: false, quiet: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.indexOf('=');
    const key = eq > 0 ? a.slice(0, eq) : a;
    const val = () => (eq > 0 ? a.slice(eq + 1) : argv[++i]);
    switch (key) {
      case '--port': case '-p': o.port = parseInt(val(), 10); break;
      case '--host': o.host = String(val()); break;
      case '--seed': o.seed = true; break;
      case '--latency': o.latency = Shim.parseLatency(String(val())); break;
      case '--allow-select': o.allowSelect = true; break;
      case '--quiet': case '-q': o.quiet = true; break;
      case '--help': case '-h': o.help = true; break;
      default: throw new DevError('不明なオプション: ' + a + '（--help で使い方を表示）');
    }
  }
  if (!Number.isInteger(o.port) || o.port < 0 || o.port > 65535) throw new DevError('--port には 0〜65535 の数字を指定してください。');
  return o;
}

const HELP = `本部掲示板 v2 — ローカル開発サーバー

使い方:  node dev/server.js [オプション]

  --port <番号>      待ち受けるポート（既定 8787。0 なら空いている番号）
  --host <ホスト>    待ち受けるアドレス（既定 127.0.0.1）
  --seed             起動時にサンプルデータを投入（管理者の loadSampleData）
  --latency <ms>     google.script.run の応答遅延。例: 0 / 300 / 150-400（既定 150-400）
  --allow-select     設定「未登録アカウントでも園を選んで報告できる」を有効にして起動
  --quiet            呼び出しのログを出さない
`;

/* ---------------------------------------------------------------------
 * エミュレーター上の「世界」（データ＋サーバーコード）
 * --------------------------------------------------------------------- */

class DevWorld {
  constructor(opts) {
    this.opts = opts;
    this.log = opts.log || (() => {});
    this.codeMtime = 0;
    this.project = null;
    this.info = null;
    this.defaultAs = GasLoader.DEV_ADMIN;
    if (!fs.existsSync(CODE_PATH)) {
      throw new DevError('gas/コード.gs が見つかりません: ' + CODE_PATH + '\n  サーバー（コード.gs）の実装ができてから、もう一度実行してください。');
    }
    this.env = createGasEnvironment({
      timeZone: 'Asia/Tokyo',
      webAppUrl: opts.webAppUrl || 'http://localhost:8787/',
      quiet: true,
      readFile: (name) => {
        const file = path.join(GAS_DIR, /\.html$/.test(name) ? name : name + '.html');
        return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
      },
      onConsole: (e) => {
        if (e.level === 'error') this.log(C.red + '  [GAS console.error] ' + e.message + C.reset, true);
        else if (e.level === 'warn') this.log(C.yellow + '  [GAS console.warn] ' + e.message + C.reset);
        else this.log(C.dim + '  [GAS console.' + e.level + '] ' + e.message + C.reset);
      },
      onMail: (m) => {
        this.log(C.cyan + '  ✉ メール送信（模擬）→ ' + m.to + ' 「' + m.subject + '」' + C.reset);
      }
    });
    this.loadCode(true);
    this.setup();
  }

  loadCode(initial) {
    let src;
    try {
      src = fs.readFileSync(CODE_PATH, 'utf8');
    } catch (e) {
      throw new DevError('gas/コード.gs を読めません: ' + e.message);
    }
    const mtime = fs.statSync(CODE_PATH).mtimeMs;
    try {
      this.project = GasLoader.loadGasProject(this.env, src, { fileName: CODE_PATH });
      this.codeMtime = mtime;
      if (!initial) this.log(C.green + '[dev] gas/コード.gs の変更を読み込みました（データはそのまま）' + C.reset, true);
    } catch (e) {
      this.codeMtime = mtime;
      if (initial) throw new DevError('gas/コード.gs を評価できません:\n' + (e && e.stack || e));
      this.log(C.red + '[dev] gas/コード.gs の読み直しに失敗しました（以前のコードのまま動かします）:\n' + (e && e.stack || e) + C.reset, true);
    }
  }

  /** コード.gs が保存されていたら読み直す */
  maybeReload() {
    try {
      const m = fs.statSync(CODE_PATH).mtimeMs;
      if (m !== this.codeMtime) this.loadCode(false);
    } catch (e) { /* 一時的に消えている（保存中）など */ }
  }

  setup() {
    for (const fn of ['getBootstrap', 'saveSettings']) {
      if (typeof this.project[fn] !== 'function') {
        throw new DevError('gas/コード.gs に関数 ' + fn + ' がありません（SPEC §5 を参照）。');
      }
    }
    try {
      this.info = GasLoader.prepareDevWorld(this.env, this.project, { seed: this.opts.seed, allowNurserySelect: this.opts.allowSelect ? true : undefined });
      this.info.warnings.forEach((w) => this.log(C.yellow + '[dev] ' + w + C.reset, true));
    } catch (e) {
      // 園長メールの登録に失敗しても、サーバー自体は動かす（UI 側で原因を確認できるように）
      this.info = { nurseries: [], seeded: false, warnings: [String(e && e.message || e)] };
      this.log(C.red + '[dev] 園長メールの登録（saveSettings）に失敗しました: ' + (e && e.stack || e) + C.reset, true);
    }
  }

  reset() {
    this.env.reset();
    this.setup();
  }

  /** 現在の園の一覧からペルソナを作る */
  personas() {
    const prev = this.env.getActiveUser();
    let nurseries = this.info && this.info.nurseries ? this.info.nurseries : [];
    try {
      this.env.setActiveUser(GasLoader.DEV_ADMIN);
      const snap = this.project.getBootstrap();
      if (snap && snap.admin && Array.isArray(snap.admin.nurseries)) {
        nurseries = snap.admin.nurseries.filter((n) => n.active !== false).map((n) => {
          const emails = Array.isArray(n.emails) ? n.emails : [];
          const email = emails.find((e) => /^director-/.test(e)) || emails[0] || GasLoader.directorEmail(n.id);
          return { id: n.id, name: n.name, email };
        });
      }
    } catch (e) { /* 既定の一覧を使う */ }
    finally { this.env.setActiveUser(prev); }
    const list = GasLoader.devPersonas(nurseries);
    list.push({ email: '', label: 'メールアドレス取得不可（空）', group: 'viewer' });
    return list;
  }
}

/* ---------------------------------------------------------------------
 * ページ
 * --------------------------------------------------------------------- */

function readShim() {
  return fs.readFileSync(SHIM_PATH, 'utf8');
}

function devBarHtml(dev) {
  // 開発用のペルソナ切替（Shadow DOM でアプリの CSS と互いに干渉しない）
  const script = `
(function () {
  var cfg = window.__GAS_DEV__ || {};
  var host = document.createElement('div');
  host.id = '__gas_devbar';
  host.setAttribute('data-testid', 'dev-persona');
  host.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483000;';
  document.body.appendChild(host);
  var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
  var collapsed = false;
  try { collapsed = sessionStorage.getItem('gasDevbarCollapsed') === '1'; } catch (e) {}
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  var opts = '', grp = '';
  (cfg.personas || []).forEach(function (p) {
    var g = p.group === 'director' ? '各園長' : '';
    if (g !== grp) { if (grp) opts += '</optgroup>'; if (g) opts += '<optgroup label="' + g + '">'; grp = g; }
    opts += '<option value="' + esc(p.email) + '" title="' + esc(p.email || '（空）') + '"' + (p.email === cfg.as ? ' selected' : '') + '>' + esc(p.label) + '</option>';
  });
  if (grp) opts += '</optgroup>';
  root.innerHTML = '<style>' +
    ':host{all:initial}[hidden]{display:none!important}' +
    '.bar{display:flex;align-items:center;gap:6px;font:12px/1.2 system-ui,"Noto Sans JP",sans-serif;color:#fff;background:rgba(32,33,36,.92);' +
    'border-radius:999px;padding:4px 4px 4px 10px;box-shadow:0 2px 8px rgba(0,0,0,.3);opacity:.92}' +
    '.bar:hover{opacity:1}' +
    '.tag{font-weight:700;letter-spacing:.06em;color:#a8c7fa}' +
    'select{font:inherit;max-width:12rem;color:#1f1f1f;background:#fff;border:0;border-radius:999px;padding:3px 6px}' +
    'button,a{font:inherit;color:#fff;background:transparent;border:0;border-radius:999px;padding:4px 8px;cursor:pointer;text-decoration:none}' +
    'button:hover,a:hover{background:rgba(255,255,255,.14)}' +
    'button:focus-visible,select:focus-visible,a:focus-visible{outline:2px solid #a8c7fa;outline-offset:1px}' +
    '.pill{display:inline-block;background:#0b57d0;color:#fff;border-radius:999px;padding:6px 10px;font:700 12px system-ui,sans-serif;cursor:pointer;border:0;box-shadow:0 2px 8px rgba(0,0,0,.3)}' +
    '</style>' +
    '<div class="bar" part="bar" hidden>' +
    '<span class="tag" title="開発用（本番には表示されません）">DEV</span>' +
    '<label>表示ユーザー <select aria-label="表示ユーザー（ペルソナ）">' + opts + '</select></label>' +
    '<a class="mail" href="/__dev/mail" target="_blank" rel="noopener" title="送信されたメール（模擬）">✉ <span class="n">0</span></a>' +
    '<button class="reset" type="button" title="データを初期状態に戻す">↺ リセット</button>' +
    '<button class="hide" type="button" aria-label="小さくする" title="小さくする">×</button>' +
    '</div><button class="pill" type="button" hidden title="開発用ペルソナ切替を開く">DEV</button>';
  var bar = root.querySelector('.bar'), pill = root.querySelector('.pill');
  function show() { bar.hidden = collapsed; pill.hidden = !collapsed; }
  show();
  root.querySelector('.hide').onclick = function () { collapsed = true; try { sessionStorage.setItem('gasDevbarCollapsed', '1'); } catch (e) {} show(); };
  pill.onclick = function () { collapsed = false; try { sessionStorage.removeItem('gasDevbarCollapsed'); } catch (e) {} show(); };
  root.querySelector('select').onchange = function (ev) {
    var u = new URL(location.href);
    u.searchParams.set('as', ev.target.value);
    location.href = u.toString();
  };
  root.querySelector('.reset').onclick = function () {
    fetch('/__dev/reset', { method: 'POST' }).then(function () { location.reload(); });
  };
  var timer = null;
  function refresh() {
    clearTimeout(timer);
    timer = setTimeout(function () {
      fetch('/__dev/state').then(function (r) { return r.json(); }).then(function (s) {
        root.querySelector('.n').textContent = String(s.mailCount);
      }).catch(function () {});
    }, 150);
  }
  window.addEventListener('gas-dev-rpc', refresh);
  refresh();
})();`;
  return '<script>' + Shim.scriptSafe(script) + '<\/script>';
}

function buildPage(world, query, opts) {
  const firsts = {};
  Object.keys(query).forEach((k) => { firsts[k] = query[k][0]; });
  const as = query.as !== undefined ? query.as[0] : world.defaultAs;
  const latency = query.latency !== undefined ? Shim.parseLatency(query.latency[0]) : opts.latency;
  const showBar = !(query.devbar && /^(0|false|off|no)$/i.test(query.devbar[0]));

  let html = null;
  let title = '';
  let metas = [];
  world.maybeReload();
  try {
    if (typeof world.project.doGet === 'function') {
      const qs = Object.keys(query).filter((k) => Shim.DEV_PARAMS.indexOf(k) < 0)
        .map((k) => query[k].map((v) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&')).join('&');
      const params = {};
      const paramsAll = {};
      Object.keys(query).filter((k) => Shim.DEV_PARAMS.indexOf(k) < 0).forEach((k) => { params[k] = query[k][0]; paramsAll[k] = query[k].slice(); });
      const out = world.project.$invoke('doGet', [{ parameter: params, parameters: paramsAll, queryString: qs, contextPath: '', contentLength: -1 }], as);
      if (out && typeof out.getContent === 'function') {
        html = out.getContent();
        title = typeof out.getTitle === 'function' ? out.getTitle() : '';
        metas = typeof out.getMetaTags === 'function' ? out.getMetaTags().map((m) => ({ name: m.getName(), content: m.getContent() })) : [];
        if (out._xFrameOptionsMode !== 'ALLOWALL') {
          world.log(C.yellow + '[dev] doGet が XFrameOptionsMode.ALLOWALL を設定していません（Google サイトに埋め込めません）' + C.reset, true);
        }
      } else {
        world.log(C.yellow + '[dev] doGet が HtmlOutput を返しませんでした' + C.reset, true);
      }
    }
  } catch (e) {
    world.log(C.red + '[dev] doGet でエラー: ' + (e && e.stack || e) + C.reset, true);
  }
  if (html === null) {
    if (!fs.existsSync(INDEX_PATH)) {
      return '<!doctype html><meta charset="utf-8"><title>本部掲示板（開発）</title><body style="font-family:sans-serif;padding:2rem">' +
        '<h1>gas/Index.html がまだありません</h1><p>クライアント（Index.html）の実装ができてから再読み込みしてください。</p></body>';
    }
    html = fs.readFileSync(INDEX_PATH, 'utf8');
  }
  if (title) {
    if (/<title>[\s\S]*?<\/title>/i.test(html)) html = html.replace(/<title>[\s\S]*?<\/title>/i, '<title>' + escapeHtml(title) + '</title>');
    else html = Shim.injectHtml(html, { head: '<title>' + escapeHtml(title) + '</title>' });
  }
  metas.forEach((m) => {
    if (!new RegExp('<meta\\s+name=["\']' + m.name + '["\']', 'i').test(html)) {
      html = Shim.injectHtml(html, { head: '<meta name="' + escapeHtml(m.name) + '" content="' + escapeHtml(m.content) + '">' });
    }
  });

  const dev = { as, personas: world.personas(), seeded: !!(world.info && world.info.seeded) };
  const config = { latency };
  const backend = `
window.__GAS_SHIM_CONFIG__ = ${Shim.jsonForScript(config)};
window.__GAS_DEV__ = ${Shim.jsonForScript(dev)};
window.__GAS_BACKEND__ = function (fn, args) {
  return fetch('/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fn: fn, args: args, as: window.__GAS_DEV__.as }) })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      try { window.dispatchEvent(new Event('gas-dev-rpc')); } catch (e) {}
      if (res && res.ok) return res.value;
      throw new Error(res && res.error ? res.error : 'サーバーとの通信に失敗しました。');
    });
};`;
  const head = '<script>' + Shim.scriptSafe(backend) + '<\/script>\n<script>' + Shim.scriptSafe(readShim()) + '<\/script>\n';
  return Shim.injectHtml(html, { head, bodyEnd: showBar ? devBarHtml(dev) : '' });
}

function mailPage(world) {
  const rows = world.env.mail.slice().reverse().map((m, i) => `
<details${i === 0 ? ' open' : ''}><summary><b>${escapeHtml(m.subject)}</b><span>${escapeHtml(m.to)}</span><time>${escapeHtml(m.at)}</time></summary>
<pre>${escapeHtml(m.body)}</pre>${m.htmlBody ? '<div class="html">' + m.htmlBody.replace(/<\/?(script|iframe|object|embed)[^>]*>/gi, '') + '</div>' : ''}</details>`).join('');
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>送信メール（模擬）</title><style>
:root{color-scheme:light dark;--bg:#f8fafd;--fg:#1f1f1f;--card:#fff;--line:#c4c7c5;--muted:#444746}
@media (prefers-color-scheme:dark){:root{--bg:#131314;--fg:#e3e3e3;--card:#1e1f20;--line:#444746;--muted:#c4c7c5}}
body{margin:0;padding:16px;background:var(--bg);color:var(--fg);font:14px/1.6 system-ui,"Noto Sans JP",sans-serif}
h1{font-size:18px;margin:0 0 12px}details{background:var(--card);border:1px solid var(--line);border-radius:12px;margin:0 0 8px;padding:8px 12px}
summary{cursor:pointer;display:flex;flex-wrap:wrap;gap:4px 12px;align-items:baseline}summary span,summary time{color:var(--muted);font-size:12px}
pre{white-space:pre-wrap;word-break:break-word;font:13px/1.6 ui-monospace,monospace}.html{border-top:1px dashed var(--line);padding-top:8px;background:#fff;color:#1f1f1f;border-radius:8px;padding:8px}
</style></head><body><h1>送信されたメール（${world.env.mail.length} 件・実際には送信されません）</h1>${rows || '<p>まだメールは送信されていません。</p>'}</body></html>`;
}

/* ---------------------------------------------------------------------
 * HTTP サーバー
 * --------------------------------------------------------------------- */

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new DevError('リクエストが大きすぎます。'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res, status, type, body) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}

function sendJson(res, status, obj) {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(obj));
}

function handleRpc(world, opts, msg) {
  const fn = msg && msg.fn;
  const args = msg && msg.args !== undefined ? msg.args : [];
  const as = msg && typeof msg.as === 'string' ? msg.as : world.defaultAs;
  if (typeof fn !== 'string' || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(fn) || /_$/.test(fn)) {
    return { ok: false, error: 'Script function not found: ' + String(fn) };
  }
  if (!Array.isArray(args)) return { ok: false, error: 'args は配列で指定してください。' };
  world.maybeReload();
  if (world.project.$publicFunctionNames.indexOf(fn) < 0) return { ok: false, error: 'Script function not found: ' + fn };
  const t0 = Date.now();
  const who = as === '' ? '(メールなし)' : as;
  let value;
  try {
    value = world.project.$invoke(fn, Shim.jsonClone(args), as);
  } catch (e) {
    const name = e && e.name ? e.name : 'Error';
    const message = String(e && e.message !== undefined ? e.message : e);
    if (!opts.quiet) {
      world.log(C.yellow + '[rpc] ' + hhmmss() + ' ' + fn + ' ← ' + who + ' ✗ ' + (Date.now() - t0) + 'ms ' + message + C.reset);
      if (name !== 'Error') world.log(C.red + String(e && e.stack || e).split('\n').slice(0, 8).join('\n') + C.reset, true);
    }
    return { ok: false, error: message, name };
  }
  const bad = Shim.findIllegalValue(value, 'result');
  if (bad) {
    const m = Shim.illegalResultMessage(fn, bad);
    world.log(C.red + C.bold + '[rpc] ' + m + C.reset, true);
    return { ok: false, error: m, illegal: true };
  }
  if (!opts.quiet) world.log(C.dim + '[rpc] ' + hhmmss() + ' ' + fn + ' ← ' + who + ' ✓ ' + (Date.now() - t0) + 'ms' + C.reset);
  return value === undefined ? { ok: true } : { ok: true, value };
}

/**
 * サーバーを起動する。
 * @param {{port?:number, host?:string, seed?:boolean, latency?:any, allowSelect?:boolean, quiet?:boolean, log?:function}} options
 * @return {Promise<{url:string, port:number, server:http.Server, world:DevWorld, close:function():Promise}>}
 */
function startServer(options) {
  const opts = Object.assign({ port: 8787, host: '127.0.0.1', seed: false, latency: [150, 400], allowSelect: false, quiet: false }, options || {});
  opts.latency = Shim.parseLatency(opts.latency);
  const log = opts.log || ((line, important) => { if (!opts.quiet || important) console.log(line); });
  let world;
  try {
    world = new DevWorld({ seed: opts.seed, allowSelect: opts.allowSelect, log });
  } catch (e) {
    return Promise.reject(e);
  }

  const server = http.createServer(async (req, res) => {
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch (e) { return send(res, 400, 'text/plain; charset=utf-8', 'Bad Request'); }
    const p = url.pathname;
    try {
      if (req.method === 'GET' && (p === '/' || p === '/index.html' || p === '/exec' || p === '/dev')) {
        const query = Shim.parseQuery(url.search);
        return send(res, 200, 'text/html; charset=utf-8', buildPage(world, query, opts));
      }
      if (req.method === 'POST' && p === '/rpc') {
        let msg;
        try { msg = JSON.parse(await readBody(req, BODY_LIMIT)); } catch (e) {
          return sendJson(res, 400, { ok: false, error: e instanceof DevError ? e.message : 'リクエストの JSON が正しくありません。' });
        }
        return sendJson(res, 200, handleRpc(world, opts, msg));
      }
      if (req.method === 'GET' && p === '/__dev/state') {
        return sendJson(res, 200, {
          personas: world.personas(),
          seeded: !!(world.info && world.info.seeded),
          mailCount: world.env.mail.length,
          warnings: world.env.warnings.slice(-50),
          consoleErrors: world.env.consoleLog.filter((e) => e.level === 'error').slice(-50),
          stats: Object.assign({}, world.env.stats, { unlockedWrites: world.env.stats.unlockedWrites.length }),
          // データのスプレッドシート（DB_ID）への、スクリプトロックの外での書き込み（書き出し用の新しいスプレッドシートは対象外）
          unlockedDataWrites: (function () {
            let dbId = null;
            try { dbId = world.env.getScriptProperties().DB_ID; } catch (e) { dbId = null; }
            return world.env.stats.unlockedWrites.filter((x) => dbId && x.spreadsheetId === dbId && x.fn).map((x) => x.fn + ' → ' + x.sheet + '.' + x.op);
          })()
        });
      }
      if (req.method === 'GET' && p === '/__dev/mails') return sendJson(res, 200, world.env.mail);
      if (req.method === 'GET' && p === '/__dev/mail') return send(res, 200, 'text/html; charset=utf-8', mailPage(world));
      if (req.method === 'POST' && p === '/__dev/reset') {
        world.reset();
        log(C.green + '[dev] データを初期状態に戻しました' + (world.info && world.info.seeded ? '（サンプルデータ投入済み）' : '') + C.reset, true);
        return sendJson(res, 200, { ok: true, seeded: !!(world.info && world.info.seeded) });
      }
      if (req.method === 'GET' && p === '/__dev/rpc-shim.js') return send(res, 200, 'text/javascript; charset=utf-8', readShim());
      if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
      return send(res, 404, 'text/plain; charset=utf-8', 'Not Found');
    } catch (e) {
      log(C.red + '[dev] ' + (e && e.stack || e) + C.reset, true);
      return send(res, 500, 'text/plain; charset=utf-8', 'Internal Server Error: ' + (e && e.message || e));
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', (e) => {
      if (e && e.code === 'EADDRINUSE') reject(new DevError('ポート ' + opts.port + ' は使用中です。--port で別の番号を指定してください。'));
      else reject(e);
    });
    server.listen(opts.port, opts.host, () => {
      const port = server.address().port;
      const host = opts.host === '0.0.0.0' || opts.host === '127.0.0.1' || opts.host === '::' ? 'localhost' : opts.host;
      const url = 'http://' + host + ':' + port + '/';
      world.env.options.webAppUrl = url;   // ScriptApp.getService().getUrl()（メールのリンクもローカルを指す）
      resolve({
        url, port, server, world,
        close: () => new Promise((r) => server.close(() => r()))
      });
    });
  });
}

/* ---------------------------------------------------------------------
 * CLI
 * --------------------------------------------------------------------- */

if (require.main === module) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(String(e.message || e));
    process.exit(2);
  }
  if (opts.help) {
    console.log(HELP);
    process.exit(0);
  }
  startServer(opts).then((h) => {
    const personas = h.world.personas();
    const lat = opts.latency[0] === opts.latency[1] ? opts.latency[0] + 'ms' : opts.latency[0] + '〜' + opts.latency[1] + 'ms';
    console.log(C.bold + '本部掲示板 v2 — ローカル開発サーバー' + C.reset);
    console.log('  URL       ' + C.cyan + h.url + C.reset);
    console.log('  サンプル  ' + (h.world.info && h.world.info.seeded ? '投入済み' : 'なし（--seed で投入）'));
    console.log('  遅延      ' + lat + '（--latency で変更）');
    console.log('  ペルソナ  画面右下の DEV バー、または ?as=<メール> で切り替え');
    personas.forEach((p) => console.log('    ' + C.dim + (h.url + '?as=' + encodeURIComponent(p.email)).padEnd(64) + C.reset + ' ' + p.label));
    console.log('  メール    ' + h.url + '__dev/mail（送信は模擬）');
    console.log('  停止      Ctrl+C');
    const stop = () => { h.close().then(() => process.exit(0)); setTimeout(() => process.exit(0), 500).unref(); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  }).catch((e) => {
    console.error(C.red + '[dev] 起動できません: ' + (e instanceof DevError ? e.message : (e && e.stack || e)) + C.reset);
    process.exit(1);
  });
}

module.exports = { startServer, parseArgs, DevWorld, buildPage, handleRpc };
