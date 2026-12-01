/**
 * load-gas.js — GAS のソース（gas/コード.gs）をエミュレーターのグローバルで評価し、
 * トップレベルの関数を呼び出せるオブジェクトにする（Node とブラウザの両方で動く）。
 *
 *   const project = GasLoader.loadGasProject(env, sourceText, { fileName: 'コード.gs' });
 *   env.setActiveUser('tjn.n.kinoshita@gmail.com');
 *   const snap = project.getBootstrap();
 *
 * 本物の GAS と同じく「呼び出し 1 回 = 実行 1 回」：既定（isolate: true）では呼び出しのたびに
 * ソースのトップレベルを評価し直すので、グローバル変数は呼び出しをまたいで残らない。
 * （グローバル変数にデータを貯めてしまうバグを手元で見つけられる。データはエミュレーター側に残る）
 *
 * Node では `loadGasProject(env, '/path/to/gas')` のようにディレクトリやファイルのパスも渡せる
 * （*.gs を読み込む。ファイル名が日本語「コード.gs」でもよい）。fs はその時だけ遅延読み込みする。
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root && (typeof root === 'object' || typeof root === 'function')) root.GasLoader = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
  var RESERVED = ['arguments', 'eval', 'undefined', 'NaN', 'Infinity'];

  /** トップレベルの関数名（行頭の function 宣言）を集める */
  function scanFunctionNames(src) {
    var re = /^function\s+([A-Za-z0-9_$]+)/gm;
    var out = [], m;
    while ((m = re.exec(src))) if (out.indexOf(m[1]) < 0) out.push(m[1]);
    return out;
  }

  /** トップレベルの var / let / const / class の名前 */
  function scanConstantNames(src) {
    var re = /^(var|let|const|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm;
    var out = [], lexical = [], m;
    while ((m = re.exec(src))) {
      if (out.indexOf(m[2]) < 0) out.push(m[2]);
      if (m[1] !== 'var' && lexical.indexOf(m[2]) < 0) lexical.push(m[2]);
    }
    return { all: out, lexical: lexical };
  }

  function isNode() {
    return typeof process === 'object' && process && process.versions && !!process.versions.node && typeof require === 'function';
  }

  /** 関数本体をコンパイル。Node では vm.compileFunction（行番号とファイル名が正しく出る） */
  function compileFactory(params, body, fileName) {
    if (isNode()) {
      var vm = null;
      try { vm = require('vm'); } catch (e) { vm = null; }
      if (vm && typeof vm.compileFunction === 'function') {
        return vm.compileFunction(body, params, { filename: fileName });
      }
    }
    // eslint-disable-next-line no-new-func
    return new Function(params.join(','), body + '\n//# sourceURL=' + encodeURI(fileName));
  }

  /** Node でパスが渡されたとき、*.gs を読み込む */
  function readSourcesFromPath(p) {
    var fs = require('fs');
    var path = require('path');
    var st = fs.statSync(p);
    if (st.isFile()) return [{ name: path.basename(p), source: fs.readFileSync(p, 'utf8') }];
    var names = fs.readdirSync(p).filter(function (n) { return /\.(gs|js)$/.test(n); });
    names.sort(function (a, b) {
      // GAS エディタの既定ファイル（コード.gs / Code.gs）を先頭に
      var pa = /^(コード|Code)\.gs$/.test(a) ? 0 : 1, pb = /^(コード|Code)\.gs$/.test(b) ? 0 : 1;
      return pa - pb || (a < b ? -1 : a > b ? 1 : 0);
    });
    if (!names.length) throw new Error('GAS のソース（*.gs）が見つかりません: ' + p);
    return names.map(function (n) { return { name: n, source: fs.readFileSync(path.join(p, n), 'utf8') }; });
  }

  function normalizeSources(input, opts) {
    if (Array.isArray(input)) {
      return input.map(function (x, i) {
        return typeof x === 'string' ? { name: 'file' + (i + 1) + '.gs', source: x } : { name: x.name || 'file' + (i + 1) + '.gs', source: String(x.source) };
      });
    }
    if (input && typeof input === 'object' && typeof input.source === 'string') {
      return [{ name: input.name || opts.fileName || 'コード.gs', source: input.source }];
    }
    if (typeof input === 'string') {
      var looksLikePath = input.length < 1024 && input.indexOf('\n') < 0 && !/\bfunction\b/.test(input);
      if (looksLikePath) {
        if (!isNode()) throw new Error('ブラウザではソースの文字列を渡してください（パスは読めません）: ' + input);
        return readSourcesFromPath(input);
      }
      return [{ name: opts.fileName || 'コード.gs', source: input }];
    }
    throw new Error('loadGasProject: ソース（文字列）、パス、または {name, source} の配列を渡してください。');
  }

  /**
   * GAS プロジェクトを読み込む。
   * @param {object} env  createGasEnvironment() の戻り値（env.globals を使う）
   * @param {string|Array|{source:string}} input  ソース文字列、Node ならパス、または [{name, source}]
   * @param {{fileName?: string, isolate?: boolean}} opts
   * @return {object} { 関数名: 呼び出し可能な関数 } ＋ 補助（$functionNames, $publicFunctionNames, $constants, $invoke, …）
   */
  function loadGasProject(env, input, opts) {
    opts = opts || {};
    if (!env || !env.globals) throw new Error('loadGasProject: 1 番目の引数に createGasEnvironment() の戻り値を渡してください。');
    var files = normalizeSources(input, opts);
    var src = files.map(function (f) { return f.source; }).join('\n;\n');
    var fileName = files.length === 1 ? files[0].name : files.map(function (f) { return f.name; }).join('+');

    var fnNames = scanFunctionNames(src);
    var consts = scanConstantNames(src);
    var params = Object.keys(env.globals).filter(function (n) {
      return IDENT.test(n) && RESERVED.indexOf(n) < 0 && consts.lexical.indexOf(n) < 0;
    });

    var ret = '\n;\nreturn {\n  functions: {\n' +
      fnNames.map(function (n) { return '    ' + JSON.stringify(n) + ': (typeof ' + n + " === 'function' ? " + n + ' : undefined)'; }).join(',\n') +
      '\n  },\n  constants: {\n' +
      consts.all.filter(function (n) { return fnNames.indexOf(n) < 0; })
        .map(function (n) { return '    get ' + n + '() { return ' + n + '; }'; }).join(',\n') +
      '\n  }\n};';

    var factory = compileFactory(params, src + ret, fileName);
    var isolate = opts.isolate !== false;
    var shared = null;

    function instantiate() {
      var args = params.map(function (n) { return env.globals[n]; });
      return factory.apply(undefined, args);
    }
    function instance() {
      if (!isolate) {
        if (!shared) shared = instantiate();
        return shared;
      }
      return instantiate();
    }

    var project = {};
    fnNames.forEach(function (name) {
      project[name] = function () {
        var args = Array.prototype.slice.call(arguments);
        if (typeof env.beginExecution === 'function') env.beginExecution(name);
        try {
          var inst = instance();
          var fn = inst.functions[name];
          if (typeof fn !== 'function') throw new Error('Script function not found: ' + name);
          return fn.apply(undefined, args);
        } finally {
          if (typeof env.endExecution === 'function') env.endExecution();
        }
      };
    });

    var inspect = null;
    function hidden(k, v) { Object.defineProperty(project, k, { value: v, enumerable: false }); }
    hidden('$functionNames', fnNames.slice());
    hidden('$publicFunctionNames', fnNames.filter(function (n) { return !/_$/.test(n); }));
    hidden('$fileName', fileName);
    hidden('$source', src);
    hidden('$env', env);
    /** 定数（var/const）の値。点検用に 1 回だけ評価した実行のものを返す */
    Object.defineProperty(project, '$constants', {
      enumerable: false,
      get: function () {
        if (!inspect) inspect = instantiate();
        var out = {};
        consts.all.forEach(function (n) {
          if (fnNames.indexOf(n) >= 0) return;
          try { out[n] = inspect.constants[n]; } catch (e) { /* 未定義（TDZ など） */ }
        });
        return out;
      }
    });
    /**
     * google.script.run と同じ規則で関数を呼ぶ：末尾が「_」の関数や存在しない関数は呼べない。
     * as を指定すると Session.getActiveUser() をその人にしてから呼ぶ。
     */
    hidden('$invoke', function (name, args, as) {
      if (typeof name !== 'string' || !IDENT.test(name) || /_$/.test(name) || typeof project[name] !== 'function') {
        throw new Error('Script function not found: ' + name);
      }
      if (as !== undefined && typeof env.setActiveUser === 'function') env.setActiveUser(as);
      return project[name].apply(undefined, Array.isArray(args) ? args : []);
    });
    return project;
  }

  /* ===================================================================
   * 開発用の「世界」の準備（dev/server.js と demo で共通）
   * =================================================================== */

  var DEV_ADMIN = 'tjn.n.kinoshita@gmail.com';
  var DEV_GUEST = 'guest@shinjinsha.jp';

  function directorEmail(nurseryId) {
    return 'director-' + nurseryId + '@shinjinsha.jp';
  }

  /**
   * 各園に園長のメール（director-nXX@shinjinsha.jp）を登録し、必要ならサンプルデータを入れる。
   * saveSettings（本番と同じ経路）で登録する。
   * @return {{nurseries: Array<{id,name,short,email}>, seeded: boolean, warnings: string[]}}
   */
  function prepareDevWorld(env, project, opts) {
    opts = opts || {};
    var admin = opts.admin || DEV_ADMIN;
    var warnings = [];
    var prev = env.getActiveUser ? env.getActiveUser() : '';
    env.setActiveUser(admin);
    try {
      var snap = project.getBootstrap({ fresh: true });
      if (!snap || !snap.admin) throw new Error('管理者として getBootstrap できません（' + admin + '）。');
      var a = snap.admin;
      var s = a.settings || {};
      var settings = {
        boardTitle: s.boardTitle, orgName: s.orgName, portalUrl: s.portalUrl,
        allowNurserySelect: opts.allowNurserySelect === undefined ? s.allowNurserySelect : !!opts.allowNurserySelect,
        categories: s.categories, notifyDefault: s.notifyDefault, autoRemind: s.autoRemind,
        remindHour: s.remindHour, maxFileMb: s.maxFileMb
      };
      Object.keys(settings).forEach(function (k) { if (settings[k] === undefined) delete settings[k]; });
      var nurseries = (a.nurseries || []).map(function (n) {
        var emails = (n.emails || []).slice();
        var e = directorEmail(n.id);
        if (emails.indexOf(e) < 0) emails.push(e);
        return { id: n.id, name: n.name, short: n.short, mark: n.mark, color: n.color, emails: emails, active: n.active, order: n.order };
      });
      project.saveSettings({ settings: settings, nurseries: nurseries, admins: (a.admins || []).slice() });
      var seeded = false;
      if (opts.seed) {
        try {
          project.loadSampleData();
          seeded = true;
        } catch (e) {
          warnings.push('サンプルデータを投入できませんでした: ' + (e && e.message || e));
        }
      }
      return {
        nurseries: nurseries.filter(function (n) { return n.active !== false; })
          .map(function (n) { return { id: n.id, name: n.name, short: n.short, email: directorEmail(n.id) }; }),
        seeded: seeded,
        warnings: warnings
      };
    } finally {
      env.setActiveUser(prev);
    }
  }

  /** ペルソナ（表示ユーザー）の一覧 */
  function devPersonas(nurseries) {
    var list = [{ email: DEV_ADMIN, label: '本部管理者', group: 'admin' }];
    (nurseries || []).forEach(function (n) {
      list.push({ email: n.email || directorEmail(n.id), label: n.name + ' 園長', group: 'director', nurseryId: n.id });
    });
    list.push({ email: DEV_GUEST, label: '未登録ユーザー', group: 'viewer' });
    return list;
  }

  return {
    loadGasProject: loadGasProject,
    loadGasSource: function (env, source, opts) { return loadGasProject(env, { source: String(source), name: (opts && opts.fileName) || 'コード.gs' }, opts); },
    scanFunctionNames: scanFunctionNames,
    scanConstantNames: function (src) { return scanConstantNames(src).all; },
    prepareDevWorld: prepareDevWorld,
    devPersonas: devPersonas,
    directorEmail: directorEmail,
    DEV_ADMIN: DEV_ADMIN,
    DEV_GUEST: DEV_GUEST
  };
});
