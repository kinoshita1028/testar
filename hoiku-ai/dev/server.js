/**
 * 開発用サーバー：モックの上で実際の画面を動かす
 *   node dev/server.js  →  http://localhost:8787/exec
 *   ?as=sensei@example-hoiku.jp のように付けると、その職員として開けます
 */
'use strict';
const http = require('http');
const { URL } = require('url');
const { seed, USERS } = require('./seed');

const PORT = Number(process.env.PORT) || 8787;
const { g } = seed({ urlBase: `http://localhost:${PORT}/exec` });

const SHIM = `<script>
(function(){
  function runner(succ, fail) {
    return new Proxy({}, { get: function(_, name) {
      if (name === 'withSuccessHandler') return function(f){ return runner(f, fail); };
      if (name === 'withFailureHandler') return function(f){ return runner(succ, f); };
      return function() {
        var args = Array.prototype.slice.call(arguments);
        fetch('/__run', { method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({ fn: name, args: args }) })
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
  const userEmail = cookieUser(req);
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
    u.searchParams.forEach((v, k) => { p[k] = v; });
    try {
      const out = g.context.doGet({ parameter: p });
      const html = out.getContent().replace('<head>', '<head>' + SHIM);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    } catch (e) {
      console.error(e);
      res.writeHead(500); res.end(String(e.stack || e));
    }
    return;
  }
  if (u.pathname === '/__state') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ mails: g.state.mails, aiCalls: g.state.aiCalls.length, users: USERS }));
    return;
  }
  res.writeHead(404); res.end('not found');
});
server.listen(PORT, () => console.log(`ほいくAI dev: http://localhost:${PORT}/exec  (users: ${Object.values(USERS).join(', ')})`));
