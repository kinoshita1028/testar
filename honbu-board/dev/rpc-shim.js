/**
 * rpc-shim.js — ブラウザで google.script.run / google.script.url / google.script.host を再現する
 * （dev/server.js と demo/demo.html 用。本番の GAS では使わない）
 *
 * ページに読み込むと、window.__GAS_SHIM_CONFIG__ の設定で自動的に組み込まれる
 * （window.__GAS_SHIM_NO_AUTOINSTALL__ = true なら組み込まない）。
 *
 *   window.__GAS_SHIM_CONFIG__ = {
 *     latency: [150, 400],      // 応答までの遅延（ミリ秒、範囲）。0 で遅延なし
 *     backend: fn,              // (fnName, args) => Promise<戻り値>。省略時は window.__GAS_BACKEND__、
 *                               // それも無ければ parent.__GAS_BACKEND__、それも使えなければ postMessage で親に依頼
 *     location: {notice: '…'}   // google.script.url.getLocation の parameter（省略時はページの URL から）
 *   };
 *
 * GAS と同じ規則を確認する：
 *  - 引数に Date・関数・クラスのインスタンス・配列内の undefined があれば、呼び出し時に例外
 *    （"Failed due to illegal value in property: …"）
 *  - サーバー関数の戻り値に同じものがあれば、失敗ハンドラーに渡し、コンソールに目立つエラーを出す
 *  - 引数と戻り値は JSON で複製する（参照は共有しない）
 *  - 成功・失敗ハンドラーは必ず非同期で呼ぶ（150〜400ms の遅延つき）
 *  - 末尾が「_」の関数は google.script.run から呼べない（undefined）
 *
 * Node からは require して、findIllegalValue / injectHtml / scriptSafe などの補助関数を使える。
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root && (typeof root === 'object' || typeof root === 'function')) {
    root.GasRpcShim = api;
    var w = typeof window !== 'undefined' ? window : null;
    if (w && w.document && !w.__GAS_SHIM_NO_AUTOINSTALL__) api.install(w, w.__GAS_SHIM_CONFIG__ || {});
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var DEV_PARAMS = ['as', 'devbar', 'latency'];

  /* ===================================================================
   * google.script.run で送受信できない値の検出
   * =================================================================== */

  function pathKey(path, key) {
    return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? path + '.' + key : path + '[' + JSON.stringify(key) + ']';
  }

  /**
   * GAS で送れない値を探す（見つかったら {path, kind}、無ければ null）。
   * 別の realm（iframe）のオブジェクトでも正しく判定する（instanceof を使わない）。
   */
  function findIllegalValue(value, rootLabel) {
    var seen = [];
    function walk(v, path, inArray) {
      if (v === null) return null;
      var t = typeof v;
      if (t === 'string' || t === 'boolean') return null;
      if (t === 'number') return null;
      if (t === 'undefined') return inArray ? { path: path, kind: 'undefined（配列の要素）' } : null;
      if (t === 'function') return { path: path, kind: '関数' };
      if (t === 'symbol' || t === 'bigint') return { path: path, kind: t };
      var tag = Object.prototype.toString.call(v);
      if (tag === '[object Date]') return { path: path, kind: 'Date' };
      if (seen.indexOf(v) >= 0) return { path: path, kind: '循環参照' };
      if (Array.isArray(v)) {
        seen.push(v);
        for (var i = 0; i < v.length; i++) {
          var r = walk(v[i], path + '[' + i + ']', true);
          if (r) return r;
        }
        seen.pop();
        return null;
      }
      var proto = Object.getPrototypeOf(v);
      var plain = proto === null || Object.getPrototypeOf(proto) === null;
      if (!plain) {
        var name = '';
        try { name = proto && proto.constructor && proto.constructor.name; } catch (e) { name = ''; }
        return { path: path, kind: 'クラスのインスタンス（' + (name || tag.slice(8, -1)) + '）' };
      }
      seen.push(v);
      var keys = Object.keys(v);
      for (var k = 0; k < keys.length; k++) {
        var r2 = walk(v[keys[k]], pathKey(path, keys[k]), false);
        if (r2) return r2;
      }
      seen.pop();
      return null;
    }
    return walk(value, rootLabel || 'value', false);
  }

  /** 戻り値に問題があったときのメッセージ */
  function illegalResultMessage(fnName, info) {
    return 'google.script.run.' + fnName + ' の戻り値に、GAS では返せない値（' + info.kind + '）が含まれています: ' + info.path +
      '。本番の Apps Script ではこの呼び出しは失敗します（Date は ISO 文字列などに変換してください）。';
  }

  /** 引数に問題があったときのメッセージ（GAS の文言＋説明） */
  function illegalArgMessage(fnName, info) {
    return 'Failed due to illegal value in property: ' + info.path.replace(/^args/, '') +
      '（google.script.run.' + fnName + ' の引数に、GAS では送れない値（' + info.kind + '）が含まれています）';
  }

  function jsonClone(v) {
    if (v === undefined) return undefined;
    return JSON.parse(JSON.stringify(v));
  }

  /* ===================================================================
   * HTML への埋め込み補助（server.js / build-demo.js 用）
   * =================================================================== */

  /** script 要素の中に安全に置ける JS にする（閉じタグと HTML コメント開始を無害化） */
  function scriptSafe(code) {
    return String(code).replace(/<\/(script)/gi, '<\\/$1').replace(/\x3C!--/g, '<\\x21--');
  }

  /** script 要素の中に置ける JSON（文字列内の「<」をすべて \u003c に置き換える） */
  function jsonForScript(value) {
    return JSON.stringify(value).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, function (c) {
      return c === '\u2028' ? '\\u2028' : '\\u2029';
    });
  }

  /**
   * HTML に断片を差し込む。head は <meta charset> の直後（無ければ <head> の直後）、bodyEnd は </body> の直前。
   */
  function injectHtml(html, parts) {
    parts = parts || {};
    var head = parts.head || '', bodyEnd = parts.bodyEnd || '';
    var out = String(html);
    if (head) {
      var hm = /<head(\s[^>]*)?>/i.exec(out);
      var at = -1;
      if (hm) {
        at = hm.index + hm[0].length;
        var cm = /<meta\s+charset\s*=\s*["']?[\w-]+["']?\s*\/?>/i.exec(out.slice(at));
        if (cm && cm.index < 600) at = at + cm.index + cm[0].length;
      } else {
        var htm = /<html(\s[^>]*)?>/i.exec(out);
        at = htm ? htm.index + htm[0].length : 0;
      }
      out = out.slice(0, at) + head + out.slice(at);
    }
    if (bodyEnd) {
      var idx = out.toLowerCase().lastIndexOf('</body>');
      out = idx >= 0 ? out.slice(0, idx) + bodyEnd + out.slice(idx) : out + bodyEnd;
    }
    return out;
  }

  /** '150-400' / 300 / [150, 400] → [min, max] */
  function parseLatency(v) {
    if (Array.isArray(v)) return [Math.max(0, +v[0] || 0), Math.max(0, +(v.length > 1 ? v[1] : v[0]) || 0)];
    if (typeof v === 'number') return [Math.max(0, v), Math.max(0, v)];
    if (typeof v === 'string' && v.trim()) {
      var m = /^\s*(\d+)\s*(?:[-~〜,]\s*(\d+))?\s*$/.exec(v);
      if (m) return [+m[1], m[2] !== undefined ? +m[2] : +m[1]];
    }
    return [150, 400];
  }

  function parseQuery(search) {
    var out = {};
    var s = String(search || '').replace(/^\?/, '');
    if (!s) return out;
    s.split('&').forEach(function (pair) {
      if (!pair) return;
      var i = pair.indexOf('=');
      var k = decodeURIComponent((i >= 0 ? pair.slice(0, i) : pair).replace(/\+/g, ' '));
      var v = i >= 0 ? decodeURIComponent(pair.slice(i + 1).replace(/\+/g, ' ')) : '';
      (out[k] = out[k] || []).push(v);
    });
    return out;
  }

  /* ===================================================================
   * 親ページ側：postMessage で iframe からの呼び出しを受ける（cross-origin でも動くように）
   * =================================================================== */

  function serveBackendOverPostMessage(win, backend) {
    win.addEventListener('message', function (ev) {
      var d = ev.data;
      if (!d || d.__gasRpc !== 'request' || !ev.source) return;
      var reply = function (msg) {
        try { ev.source.postMessage(msg, '*'); } catch (e) { /* フレームが無くなった */ }
      };
      Promise.resolve().then(function () {
        return backend(String(d.fn), jsonClone(d.args || []));
      }).then(function (value) {
        var bad = findIllegalValue(value, 'result');
        if (bad) throw new Error(illegalResultMessage(d.fn, bad));
        reply({ __gasRpc: 'response', id: d.id, ok: true, value: jsonClone(value) });
      }, function (err) {
        throw err;
      }).catch(function (err) {
        reply({ __gasRpc: 'response', id: d.id, ok: false, error: String(err && err.message || err) });
      });
    });
  }

  /* ===================================================================
   * iframe／ページ側：google.script を組み込む
   * =================================================================== */

  function install(win, cfg) {
    cfg = cfg || {};
    var state = {
      latency: parseLatency(cfg.latency === undefined ? [150, 400] : cfg.latency),
      pending: 0,
      calls: [],
      locationOverride: null,
      hash: '',
      waiters: []
    };
    var con = win.console || { log: function () {}, error: function () {}, warn: function () {} };

    /* ---------- バックエンドの解決 ---------- */
    var pmSeq = 0, pmPending = {}, pmListening = false;
    function postMessageBackend(fn, args) {
      if (!pmListening) {
        pmListening = true;
        win.addEventListener('message', function (ev) {
          var d = ev.data;
          if (!d || d.__gasRpc !== 'response' || !pmPending[d.id]) return;
          var p = pmPending[d.id];
          delete pmPending[d.id];
          if (d.ok) p.resolve(d.value); else p.reject(new Error(d.error));
        });
      }
      return new Promise(function (resolve, reject) {
        var id = ++pmSeq;
        pmPending[id] = { resolve: resolve, reject: reject };
        win.parent.postMessage({ __gasRpc: 'request', id: id, fn: fn, args: args }, '*');
      });
    }
    function resolveBackend() {
      if (typeof cfg.backend === 'function') return cfg.backend;
      if (typeof win.__GAS_BACKEND__ === 'function') return win.__GAS_BACKEND__;
      var hasParent = false;
      try { hasParent = !!win.parent && win.parent !== win; } catch (e) { hasParent = false; }
      if (hasParent) {
        try {
          var pb = win.parent.__GAS_BACKEND__;
          if (typeof pb === 'function') return function (fn, args) { return pb(fn, args); };
        } catch (e) { /* cross-origin → postMessage */ }
        return postMessageBackend;
      }
      return null;
    }

    function delay(ms) {
      return new Promise(function (r) { setTimeout(r, Math.max(0, ms)); });
    }
    function pickLatency() {
      var lo = state.latency[0], hi = Math.max(state.latency[0], state.latency[1]);
      return lo + Math.random() * (hi - lo);
    }
    function settle() {
      state.pending--;
      if (state.pending <= 0) {
        state.pending = 0;
        var ws = state.waiters.splice(0);
        ws.forEach(function (w) { try { w(); } catch (e) { /* 無視 */ } });
      }
    }

    /** フォーム要素は GAS と同じく {name: value} に変換（ファイルは未対応） */
    function convertForm(arg) {
      var isForm = false;
      try { isForm = !!arg && typeof arg === 'object' && String(arg.tagName).toUpperCase() === 'FORM' && arg.elements; } catch (e) { isForm = false; }
      if (!isForm) return arg;
      var out = {};
      Array.prototype.forEach.call(arg.elements, function (el) {
        if (!el.name || el.disabled) return;
        if (el.type === 'file') throw new Error('[rpc-shim] フォームのファイル入力は未対応です（FileReader で base64 にして送ってください）。');
        if ((el.type === 'checkbox' || el.type === 'radio') && !el.checked) return;
        if (Object.prototype.hasOwnProperty.call(out, el.name)) {
          out[el.name] = [].concat(out[el.name], el.value);
        } else out[el.name] = el.value;
      });
      return out;
    }

    function invoke(fnName, rawArgs, opts) {
      // 1) 引数の検査（GAS と同じく同期的に例外）
      var args = rawArgs.map(convertForm);
      for (var i = 0; i < args.length; i++) {
        var bad = findIllegalValue(args[i], 'args[' + i + ']');
        if (bad) {
          var msg = illegalArgMessage(fnName, bad);
          con.error('[rpc-shim] ' + msg);
          throw new Error(msg);
        }
      }
      var payload = jsonClone(args);
      var backend = resolveBackend();
      var total = pickLatency();
      var started = Date.now();
      var rec = { fn: fnName, at: new Date().toISOString(), ms: null, ok: null };
      state.calls.push(rec);
      if (state.calls.length > 200) state.calls.shift();
      state.pending++;

      delay(total * 0.4).then(function () {
        if (!backend) throw new Error('google.script.run のつなぎ先がありません（dev/server.js か demo から開いてください）。');
        return backend(fnName, payload);
      }).then(function (raw) {
        // 2) 戻り値の検査（複製する前の値を調べる）
        var badR = findIllegalValue(raw, 'result');
        if (badR) {
          var m2 = illegalResultMessage(fnName, badR);
          con.error('%c[rpc-shim] ' + m2, 'color:#fff;background:#b3261e;padding:2px 6px;border-radius:4px;font-weight:bold');
          var e2 = new Error(m2);
          e2.__illegal = true;
          throw e2;
        }
        return jsonClone(raw);
      }).then(function (value) {
        return delay(total - (Date.now() - started)).then(function () {
          rec.ms = Date.now() - started;
          rec.ok = true;
          settle();
          if (typeof opts.success === 'function') {
            // 成功ハンドラー内の例外は失敗ハンドラーに渡さない（GAS と同じ。未処理の例外になる）
            setTimeout(function () { opts.success(value, opts.userObject); }, 0);
          }
        });
      }, function (err) {
        var message = String(err && err.message !== undefined ? err.message : err);
        return delay(total - (Date.now() - started)).then(function () {
          rec.ms = Date.now() - started;
          rec.ok = false;
          rec.error = message;
          settle();
          var e = new Error(message);
          if (typeof opts.failure === 'function') {
            setTimeout(function () { opts.failure(e, opts.userObject); }, 0);
          } else {
            con.error('[rpc-shim] google.script.run.' + fnName + ' が失敗しました（失敗ハンドラーなし）: ' + message);
          }
        });
      });
      return undefined;
    }

    var NOT_METHODS = { then: 1, toJSON: 1, constructor: 1, valueOf: 1, toString: 1, inspect: 1, nodeType: 1, $$typeof: 1, asymmetricMatch: 1 };

    function makeRunner(opts) {
      var target = {
        withSuccessHandler: function (fn) { return makeRunner(Object.assign({}, opts, { success: fn })); },
        withFailureHandler: function (fn) { return makeRunner(Object.assign({}, opts, { failure: fn })); },
        withUserObject: function (obj) { return makeRunner(Object.assign({}, opts, { userObject: obj })); }
      };
      return new Proxy(target, {
        get: function (t, prop) {
          if (Object.prototype.hasOwnProperty.call(t, prop)) return t[prop];
          if (typeof prop !== 'string' || NOT_METHODS[prop] || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(prop)) return undefined;
          if (/_$/.test(prop)) return undefined;   // 末尾「_」の関数はクライアントから見えない（GAS と同じ）
          return function () { return invoke(prop, Array.prototype.slice.call(arguments), opts); };
        },
        has: function (t, prop) {
          return Object.prototype.hasOwnProperty.call(t, prop) || (typeof prop === 'string' && !/_$/.test(prop) && !NOT_METHODS[prop]);
        }
      });
    }

    /* ---------- google.script.url ---------- */
    function currentParams() {
      if (state.locationOverride) return state.locationOverride;
      if (cfg.location && typeof cfg.location === 'object') {
        var o = {};
        Object.keys(cfg.location).forEach(function (k) { o[k] = [].concat(cfg.location[k]).map(String); });
        return o;
      }
      var search = '';
      try {
        search = win.location.search || '';
        if (!search && /^about:/.test(win.location.href) && win.parent && win.parent !== win) search = win.parent.location.search || '';
      } catch (e) { /* 親が別オリジン */ }
      var q = parseQuery(search);
      DEV_PARAMS.forEach(function (k) { delete q[k]; });
      return q;
    }
    function locationObject() {
      var params = currentParams();
      var parameter = {}, parameters = {};
      Object.keys(params).forEach(function (k) {
        parameter[k] = params[k][0];
        parameters[k] = params[k].slice();
      });
      var hash = state.hash;
      if (!hash) { try { hash = (win.location.hash || '').replace(/^#/, ''); } catch (e) { hash = ''; } }
      return { hash: hash, parameter: parameter, parameters: parameters };
    }

    /* ---------- google.script.history ---------- */
    var changeHandler = null;
    function historyUpdate(kind, stateObj, params, hash) {
      var p = {};
      if (params && typeof params === 'object') Object.keys(params).forEach(function (k) { p[k] = [].concat(params[k]).map(String); });
      state.locationOverride = p;
      state.hash = hash ? String(hash) : '';
      try {
        if (!/^about:/.test(win.location.href)) {
          var keep = parseQuery(win.location.search);
          var qs = [];
          DEV_PARAMS.forEach(function (k) { if (keep[k]) keep[k].forEach(function (v) { qs.push(encodeURIComponent(k) + '=' + encodeURIComponent(v)); }); });
          Object.keys(p).forEach(function (k) { p[k].forEach(function (v) { qs.push(encodeURIComponent(k) + '=' + encodeURIComponent(v)); }); });
          var url = win.location.pathname + (qs.length ? '?' + qs.join('&') : '') + (state.hash ? '#' + state.hash : '');
          win.history[kind === 'push' ? 'pushState' : 'replaceState']({ gas: stateObj === undefined ? null : stateObj, params: p, hash: state.hash }, '', url);
        }
      } catch (e) { /* srcdoc などでは URL を変えられない */ }
    }

    var google = win.google = win.google || {};
    google.script = {
      run: makeRunner({}),
      url: {
        getLocation: function (cb) {
          var loc = locationObject();
          setTimeout(function () { if (typeof cb === 'function') cb(loc); }, 0);
        }
      },
      host: {
        origin: (function () { try { return win.location.origin; } catch (e) { return ''; } })(),
        close: function () { con.log('[rpc-shim] google.script.host.close()'); },
        setHeight: function () {},
        setWidth: function () {},
        editor: { focus: function () {} }
      },
      history: {
        push: function (s, params, hash) { historyUpdate('push', s, params, hash); },
        replace: function (s, params, hash) { historyUpdate('replace', s, params, hash); },
        setChangeHandler: function (fn) {
          changeHandler = fn;
          try {
            win.addEventListener('popstate', function (ev) {
              var st = ev.state || {};
              state.locationOverride = st.params || null;
              state.hash = st.hash || '';
              if (typeof changeHandler === 'function') changeHandler({ state: st.gas === undefined ? null : st.gas, location: locationObject() });
            });
          } catch (e) { /* 無視 */ }
        }
      }
    };

    /* ---------- テスト・デバッグ用 ---------- */
    win.__GAS_SHIM__ = {
      config: state,
      calls: state.calls,
      get pending() { return state.pending; },
      /** 進行中の呼び出しがなくなったら解決する（E2E で待つのに使う） */
      idle: function () {
        return new Promise(function (r) { if (state.pending <= 0) r(); else state.waiters.push(r); });
      },
      setLatency: function (v) { state.latency = parseLatency(v); }
    };
    return win.__GAS_SHIM__;
  }

  return {
    install: install,
    findIllegalValue: findIllegalValue,
    illegalResultMessage: illegalResultMessage,
    illegalArgMessage: illegalArgMessage,
    jsonClone: jsonClone,
    scriptSafe: scriptSafe,
    jsonForScript: jsonForScript,
    injectHtml: injectHtml,
    parseLatency: parseLatency,
    parseQuery: parseQuery,
    serveBackendOverPostMessage: serveBackendOverPostMessage,
    DEV_PARAMS: DEV_PARAMS
  };
});
