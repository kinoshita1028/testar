/**
 * 開発用サーバー：モックの上で実際の画面を動かす
 *   node dev/server.js  →  http://localhost:8787/exec
 *   ?as=sensei@example-hoiku.jp のように付けると、その職員として開けます
 *
 * テスト用の入口（e2e から使う）
 *   /__frame?mode=strict&…  Apps Script と同じく2重の iframe（sandbox・マイクの許可なし）の中でアプリを開く。… はアプリの URL の引数（hash=/make/diary も）。
 *                           本物と同じく、中の iframe はちがう origin（127.0.0.1）から開く（同じ origin だとマイクが使えてしまうため）。
 *                           だれとして開くかは、Cookie ではなく ?__as= とヘッダー（x-hoiku-as）で渡す
 *   /__frame?mode=sites&…   Google サイトに埋めこんだ形（3重の iframe）
 *   /__clock                サーバーの時計。?set=2026-12-07T09:00:00%2B09:00 / ?set=ミリ秒 / ?add=ミリ秒 / ?reset=1。→ { nowMs, iso }
 *   /__state                GET：メール・AIに送ったもの・トリガー・お試しデータのID など
 *                           POST（JSON）：{ reset: true }（お試しデータを入れた直後に戻す）、mailQuota・mailFail・noReply・lockBusy・lockWaitMs（次の保存がロックを待った時間）・
 *                           driveRefuseExpiry・driveOcrText・driveCallMs・driveRemoveFail・driveRemoveFailMsg・authRequired、fake: { refineMarker, draft, geminiFreeTier, faults }、
 *                           props: { MAINTENANCE: '1', 消すものは null }（APIキーは読めない・変えられない）、
 *                           drivePerms: [{ fileId, email, role } | { fileId, link: true }]（ドライブに直接共有を足す。台帳には書かない。
 *                           「今までの共有を調べる」の画面の確かめ用。WS-B）
 */
'use strict';
const http = require('http');
const { URL } = require('url');
const { seed, USERS } = require('./seed');

const PORT = Number(process.env.PORT) || 8787;
const S = seed({ urlBase: `http://localhost:${PORT}/exec` });
const { g } = S;
const SEEDED = g.snapshot();
const SEED_INFO = { f1: S.f1, f2: S.f2, f3: S.f3, usagi: S.usagi, risu: S.risu, hiyoko: S.hiyoko, panda: S.panda, momo: S.momo, hoshi: S.hoshi, R: S.R };
const STATE_KEYS = ['mailQuota', 'mailFail', 'noReply', 'lockBusy', 'lockWaitMs', 'driveRefuseExpiry', 'driveOcrText', 'driveCallMs', 'driveRemoveFail', 'driveRemoveFailMsg', 'authRequired'];
const FAKE_KEYS = ['refineMarker', 'draft', 'geminiFreeTier', 'goneModels', 'faults'];
const KEY_PROP = /API_KEY|INTEGRITY|SECRET|TOKEN/i;

/** Apps Script の iframe のまね（sandbox は Apps Script の画面の iframe と同じ。allow がないのでマイク・カメラは使えない） */
const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-top-navigation-by-user-activation';
function framePage(title, src, name) {
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' + title + '</title>' +
    '<style>html,body{margin:0;height:100%;background:#fff}iframe{display:block;border:0;width:100%;height:100%}</style></head><body>' +
    '<iframe name="' + name + '" title="' + title + '" sandbox="' + SANDBOX + '" src="' + src.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"></iframe></body></html>';
}
function sendJson(res, obj, code) {
  res.writeHead(code || 200, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}
function clockInfo() { return { nowMs: g.now(), iso: new Date(g.now()).toISOString(), now: g.state.now }; }
function stateInfo() {
  const props = {};
  Object.keys(g.state.props).forEach(k => { if (!KEY_PROP.test(k)) props[k] = g.state.props[k]; });
  return {
    mails: g.state.mails, aiCalls: g.state.aiCalls.length, aiSent: g.state.aiSent.map(x => ({ provider: x.provider, model: x.model, kind: x.kind, chars: x.text.length, files: x.files })),
    triggers: g.state.triggers, users: USERS, seed: SEED_INFO, props, clock: clockInfo(),
    flags: STATE_KEYS.reduce((o, k) => { o[k] = g.state[k]; return o; }, {}), driveCalls: (g.state.driveLog || []).length
  };
}

const SHIM = `<script>
(function(){
  function runner(succ, fail) {
    return new Proxy({}, { get: function(_, name) {
      if (name === 'withSuccessHandler') return function(f){ return runner(f, fail); };
      if (name === 'withFailureHandler') return function(f){ return runner(succ, f); };
      return function() {
        var args = Array.prototype.slice.call(arguments);
        var h = {'content-type': 'application/json'};
        if (window.__HOIKU_AS) h['x-hoiku-as'] = window.__HOIKU_AS;
        fetch('/__run', { method: 'POST', headers: h, body: JSON.stringify({ fn: name, args: args }) })
          .then(function(r){ return r.json(); })
          .then(function(j){ if (j.error) { fail && fail(new Error(j.error)); } else { succ && succ(j.result); } })
          .catch(function(e){ fail && fail(e); });
      };
    }});
  }
  var changeHandler = null;
  window.google = { script: {
    run: runner(null, null),
    history: {
      push: function(state, params, hash){ history.pushState(state, '', location.pathname + location.search + (hash ? '#' + hash : '')); },
      replace: function(state, params, hash){ history.replaceState(state, '', location.pathname + location.search + (hash ? '#' + hash : '')); },
      setChangeHandler: function(fn){ changeHandler = fn; }
    },
    url: { getLocation: function(cb){ var p = {}; new URLSearchParams(location.search).forEach(function(v,k){ p[k] = v; }); cb({ hash: location.hash.slice(1), parameter: p }); } },
    host: { close: function(){} }
  }};
  window.addEventListener('popstate', function(e){ if (changeHandler) changeHandler({ state: e.state, location: { hash: location.hash.slice(1) } }); });
})();
</script>`;

function cookieUser(req) {
  if (req.headers['x-hoiku-as']) return String(req.headers['x-hoiku-as']);
  const m = /(?:^|;\s*)as=([^;]+)/.exec(req.headers.cookie || '');
  return m ? decodeURIComponent(m[1]) : USERS.staff;
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, `http://localhost:${PORT}`);
  if (u.searchParams.get('as')) {
    res.writeHead(302, { 'Set-Cookie': `as=${encodeURIComponent(u.searchParams.get('as'))}; Path=/`, Location: u.pathname + '?' + [...u.searchParams].filter(([k]) => k !== 'as').map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&') });
    res.end();
    return;
  }
  const userEmail = u.searchParams.get('__as') || cookieUser(req);
  if (req.method === 'POST' && u.pathname === '/__run') {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      try {
        const { fn, args } = JSON.parse(body);
        g.as(userEmail);
        if (typeof g.context[fn] !== 'function' || /_$/.test(fn)) throw new Error('Script function not found: ' + fn);
        const result = g.context[fn](...args);
        if (process.env.DEBUG_API) console.log('[api]', userEmail, fn, JSON.stringify(args).slice(0, 160), '=>', String(result).slice(0, 160));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ result }));
      } catch (e) {
        console.error(e);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: String(e.message || e) }));
      }
    });
    return;
  }
  if (u.pathname === '/exec' || u.pathname === '/') {
    g.as(userEmail);
    const p = {};
    u.searchParams.forEach((v, k) => { if (k !== '__as') p[k] = v; });
    try {
      const out = g.context.doGet({ parameter: p });
      const as = u.searchParams.get('__as') ? '<script>window.__HOIKU_AS = ' + JSON.stringify(userEmail) + ';</script>' : '';
      const html = out.getContent().replace('<head>', '<head>' + as + SHIM);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    } catch (e) {
      console.error(e);
      res.writeHead(500); res.end(String(e.stack || e));
    }
    return;
  }
  if (u.pathname === '/__state') {
    if (req.method !== 'POST') { sendJson(res, stateInfo()); return; }
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      try {
        const o = body ? JSON.parse(body) : {};
        if (o.reset) { g.restore(SEEDED); g.as(USERS.staff); }
        STATE_KEYS.forEach(k => { if (k in o) g.state[k] = o[k]; });
        Object.keys(o.fake || {}).forEach(k => { if (FAKE_KEYS.indexOf(k) >= 0) g.state.fake[k] = o.fake[k]; });
        Object.keys(o.props || {}).forEach(k => {
          if (KEY_PROP.test(k)) throw new Error(k + ' はここでは変えられません');
          if (o.props[k] === null) delete g.state.props[k]; else g.state.props[k] = String(o.props[k]);
        });
        // プロパティを変えたら、アプリが覚えている分（更新中の印など。CacheService）も忘れる（すぐ効くように）
        if (o.props && Object.keys(o.props).length) g.state.cache.script = {};
        // ドライブに直接共有を足す（台帳の外の共有。e2e の「今までの共有を調べる」用。WS-B）
        (Array.isArray(o.drivePerms) ? o.drivePerms : []).forEach(p => {
          const { Drive, DriveApp } = g.context;
          if (p.link) DriveApp.getFileById(p.fileId).setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
          else Drive.Permissions.create({ role: p.role || 'reader', type: 'user', emailAddress: p.email }, p.fileId, { sendNotificationEmail: false });
        });
        sendJson(res, stateInfo());
      } catch (e) { sendJson(res, { error: String(e.message || e) }, 400); }
    });
    return;
  }
  if (u.pathname === '/__clock') {
    try {
      const set = u.searchParams.get('set'), add = u.searchParams.get('add');
      if (u.searchParams.get('reset')) g.state.now = null;
      if (set) g.state.now = /^\d+$/.test(set) ? Number(set) : set;
      if (add) g.state.now = g.now() + Number(add);
      sendJson(res, clockInfo());
    } catch (e) { sendJson(res, { error: String(e.message || e) }, 400); }
    return;
  }
  if (u.pathname === '/__frame' || u.pathname === '/__frame/inner') {
    // 2重（Apps Script の外側の iframe → アプリの iframe）。sites はさらに外にもう1つ（Google サイトの埋めこみ）
    const mode = u.searchParams.get('mode') === 'sites' ? 'sites' : 'strict';
    const other = 'http://127.0.0.1:' + PORT;   // Apps Script の iframe（googleusercontent.com）のかわりの、ちがう origin
    const q = new URLSearchParams(u.searchParams);
    const hash = q.get('hash') || '';
    ['mode', 'hash', 'layer'].forEach(k => q.delete(k));
    q.set('__as', userEmail);
    const app = other + '/exec?' + q.toString() + (hash ? '#' + hash.replace(/^#/, '') : '');
    const layer = u.searchParams.get('layer') || (mode === 'sites' ? 'sites' : 'outer');
    const pass = new URLSearchParams(u.searchParams);
    pass.set('__as', userEmail);
    let html;
    if (layer === 'sites') { pass.set('layer', 'outer'); html = framePage('Google サイト（テスト）', '/__frame?' + pass.toString(), 'sites'); }
    else if (layer === 'outer') { pass.set('layer', 'inner'); html = framePage('ほいくAI（Apps Script の外側・テスト）', other + '/__frame?' + pass.toString(), 'sandboxFrame'); }
    else html = framePage('ほいくAI', app, 'userHtmlFrame');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
    return;
  }
  res.writeHead(404); res.end('not found');
});
server.listen(PORT, () => console.log(`ほいくAI dev: http://localhost:${PORT}/exec  (users: ${Object.values(USERS).join(', ')})`));
