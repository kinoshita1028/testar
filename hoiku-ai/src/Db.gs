/**
 * ほいくAI — データベース（Googleスプレッドシート）の読み書き
 *
 * - シートの1行目は日本語の見出し。列の並び替えや列の追加をしても動くよう、見出しで列を探します。
 * - アプリの版が上がって列が増えたときは、足りない見出しを右端に自動で追加します。
 * - 書き込みはロックをかけて、同時に保存しても行が混ざらないようにします。
 */
var Db = (function () {
  var CELL_LIMIT = 49000;
  var memo = { ss: null, headers: {}, tables: {} };

  function ss() {
    if (memo.ss) return memo.ss;
    var id = Props.get('DB_ID');
    if (id) {
      memo.ss = SpreadsheetApp.openById(id);
      return memo.ss;
    }
    var active = null;
    try { active = SpreadsheetApp.getActiveSpreadsheet(); } catch (e) { active = null; }
    if (active) { memo.ss = active; return active; }
    throw new AppError('データの保存先がまだありません。管理者が初期設定（setup）を実行してください。', 'NO_DB');
  }

  function def(table) {
    var d = TABLES[table];
    if (!d) throw new Error('unknown table: ' + table);
    return d;
  }

  function partName(table, partKey) {
    var d = def(table);
    if (!d.part) return d.sheet;
    return d.sheet + '_' + partKey;
  }

  function currentPart(table) {
    var d = def(table);
    if (d.part === 'month') return U.month();
    if (d.part === 'year') return U.today().slice(0, 4);
    return '';
  }

  function sheet(table, name, create) {
    var d = def(table);
    name = name || d.sheet;
    var s = ss().getSheetByName(name);
    if (!s && create !== false) s = createSheet(name, d);
    return s;
  }

  function createSheet(name, d) {
    var s = ss().insertSheet(name);
    var labels = d.cols.map(function (c) { return c[1]; });
    if (s.getMaxColumns() < labels.length) s.insertColumnsAfter(s.getMaxColumns(), labels.length - s.getMaxColumns());
    s.getRange(1, 1, s.getMaxRows(), labels.length).setNumberFormat('@');
    s.getRange(1, 1, 1, labels.length).setValues([labels]).setFontWeight('bold').setBackground('#e3f1ed');
    s.setFrozenRows(1);
    return s;
  }

  /** 見出しの位置を調べる（足りない列は追加） */
  function header(table, s) {
    var key = s.getName();
    if (memo.headers[key]) return memo.headers[key];
    var d = def(table);
    var lastCol = Math.max(s.getLastColumn(), 1);
    var row = s.getRange(1, 1, 1, lastCol).getValues()[0].map(function (v) { return String(v).trim(); });
    var used = 0;
    row.forEach(function (v, i) { if (v) used = i + 1; });
    var map = {};
    var missing = [];
    d.cols.forEach(function (c) {
      var i = row.indexOf(c[1]);
      if (i < 0) missing.push(c);
      else map[c[0]] = i;
    });
    if (missing.length) {
      var start = used;
      var needCols = start + missing.length;
      if (s.getMaxColumns() < needCols) s.insertColumnsAfter(s.getMaxColumns(), needCols - s.getMaxColumns());
      s.getRange(1, start + 1, 1, missing.length).setValues([missing.map(function (c) { return c[1]; })])
        .setFontWeight('bold').setBackground('#e3f1ed');
      s.getRange(2, start + 1, Math.max(s.getMaxRows() - 1, 1), missing.length).setNumberFormat('@');
      missing.forEach(function (c, j) { map[c[0]] = start + j; });
      used = needCols;
    }
    var width = 0;
    Object.keys(map).forEach(function (k) { width = Math.max(width, map[k] + 1); });
    var h = { map: map, width: Math.max(width, used) };
    memo.headers[key] = h;
    return h;
  }

  function colType(d, key) {
    for (var i = 0; i < d.cols.length; i++) if (d.cols[i][0] === key) return d.cols[i][2] || '';
    return '';
  }

  function decodeValue(v, type) {
    if (v instanceof Date) {
      var t = Utilities.formatDate(v, U.tz(), "yyyy-MM-dd'T'HH:mm:ss");
      v = /T00:00:00$/.test(t) ? t.slice(0, 10) : t;
    }
    if (type === 'json') return U.parseJson(v, v === '' ? null : v);
    if (type === 'bool') return U.bool(v);
    if (type === 'num') return v === '' || v === null ? null : Number(v);
    return v === null || v === undefined ? '' : String(v);
  }

  function encodeValue(v, type) {
    if (type === 'json') {
      if (v === null || v === undefined || v === '') return '';
      v = typeof v === 'string' ? v : JSON.stringify(v);
    } else if (type === 'bool') {
      return U.bool(v) ? 'TRUE' : 'FALSE';
    } else if (type === 'num') {
      return v === null || v === undefined || v === '' ? '' : Number(v);
    }
    v = v === null || v === undefined ? '' : String(v);
    if (v.length > CELL_LIMIT) {
      throw new AppError('内容が長すぎて保存できません（1項目あたり約4万9千字まで）。いくつかに分けてください。', 'TOO_LONG');
    }
    if (/^[=+@]/.test(v) || (/^-/.test(v) && !/^-?\d/.test(v))) v = "'" + v;
    return v;
  }

  function decodeRow(d, h, row) {
    var o = {};
    d.cols.forEach(function (c) {
      var i = h.map[c[0]];
      o[c[0]] = decodeValue(i === undefined ? '' : row[i], c[2]);
    });
    return o;
  }

  function encodeRow(d, h, obj, base) {
    var row = base ? base.slice() : [];
    while (row.length < h.width) row.push('');
    d.cols.forEach(function (c) {
      if (obj[c[0]] === undefined) return;
      row[h.map[c[0]]] = encodeValue(obj[c[0]], c[2]);
    });
    return row;
  }

  function ensureRows(s, extra) {
    var need = s.getLastRow() + (extra || 1);
    if (need > s.getMaxRows() - 5) {
      var add = Math.max(500, need - s.getMaxRows() + 50);
      s.insertRowsAfter(s.getMaxRows(), add);
      s.getRange(s.getMaxRows() - add + 1, 1, add, Math.max(s.getLastColumn(), 1)).setNumberFormat('@');
    }
  }

  var lockDepth = 0;
  /** ロックをかけて実行（すでにこの処理がロックを持っているときは、そのまま実行） */
  /**
   * ほかの人と同時に書かないように、ロックを取ってから fn を実行する
   * fresh：ロックを取ったあとに読み直す表（読んでから比べて書く処理で、ロックの前に読んだ古い内容を使わないように）
   * ロックを外す前に SpreadsheetApp.flush() で書き込みを確定させる（Apps Script は書き込みをまとめて後で送るため、
   * そのままだと次にロックを取った人が古い内容を読んでしまう）
   */
  function withLock(fn, fresh) {
    if (lockDepth > 0) return fn();
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(30000)) throw new AppError('ほかの人が保存中です。少し待ってからもう一度お試しください。', 'BUSY');
    lockDepth++;
    try {
      (fresh || []).forEach(forget);
      return fn();
    } finally {
      lockDepth--;
      try { SpreadsheetApp.flush(); } catch (e) { /* 確定できなくてもロックは外す */ }
      lock.releaseLock();
    }
  }

  /** その表の、この実行の中で覚えている内容を忘れる（月ごと・年ごとのシートも） */
  function forget(table) {
    var d = def(table);
    Object.keys(memo.tables).forEach(function (name) {
      if (name === d.sheet || name.indexOf(d.sheet + '_') === 0) delete memo.tables[name];
    });
  }

  /** シートの全行を読む（1回の処理の中では使い回す） */
  function all(table, sheetName) {
    var d = def(table);
    var name = sheetName || d.sheet;
    if (memo.tables[name]) return memo.tables[name];
    var s = sheet(table, name, !d.part);
    if (!s) return [];
    var h = header(table, s);
    var last = s.getLastRow();
    var out = [];
    if (last >= 2) {
      var values = s.getRange(2, 1, last - 1, h.width).getValues();
      for (var i = 0; i < values.length; i++) {
        var o = decodeRow(d, h, values[i]);
        if (o[d.key] === '' || o[d.key] === null) continue;
        o._row = i + 2;
        out.push(o);
      }
    }
    memo.tables[name] = out;
    return out;
  }

  function invalidate(name) {
    delete memo.tables[name];
  }

  /** キー（ID）で1行を探す */
  function findRow(table, id, sheetName) {
    var d = def(table);
    var s = sheet(table, sheetName || d.sheet, !d.part);
    if (!s) return null;
    var h = header(table, s);
    var last = s.getLastRow();
    if (last < 2 || id === '' || id === null || id === undefined) return null;
    var col = h.map[d.key] + 1;
    var cell = s.getRange(2, col, last - 1, 1).createTextFinder(String(id)).matchEntireCell(true).matchCase(false).findNext();
    if (!cell) return null;
    var r = cell.getRow();
    var values = s.getRange(r, 1, 1, h.width).getValues()[0];
    var o = decodeRow(d, h, values);
    o._row = r;
    return { sheet: s, header: h, row: r, raw: values, obj: o };
  }

  function get(table, id, sheetName) {
    var f = findRow(table, id, sheetName);
    return f ? f.obj : null;
  }

  /** 複数のIDをまとめて取得 */
  function getMany(table, ids) {
    var out = {};
    if (!ids || !ids.length) return out;
    if (ids.length > 25) {
      var want = {};
      ids.forEach(function (i) { want[i] = true; });
      all(table).forEach(function (o) { if (want[o[def(table).key]]) out[o[def(table).key]] = o; });
      return out;
    }
    ids.forEach(function (i) { var o = get(table, i); if (o) out[i] = o; });
    return out;
  }

  function insert(table, obj, sheetName) {
    var d = def(table);
    var name = sheetName || (d.part ? partName(table, currentPart(table)) : d.sheet);
    return withLock(function () {
      var s = sheet(table, name, true);
      var h = header(table, s);
      ensureRows(s, 1);
      var row = encodeRow(d, h, obj);
      var r = s.getLastRow() + 1;
      s.getRange(r, 1, 1, row.length).setValues([row]);
      invalidate(name);
      return obj;
    });
  }

  function update(table, id, patch, sheetName) {
    var d = def(table);
    return withLock(function () {
      var f = findRow(table, id, sheetName);
      if (!f) throw new AppError('対象のデータが見つかりませんでした。', 'NOT_FOUND');
      var before = f.obj;
      var row = encodeRow(d, f.header, patch, f.raw);
      f.sheet.getRange(f.row, 1, 1, row.length).setValues([row]);
      invalidate(f.sheet.getName());
      var after = {};
      Object.keys(before).forEach(function (k) { after[k] = before[k]; });
      Object.keys(patch).forEach(function (k) { after[k] = patch[k]; });
      return { before: before, after: after };
    });
  }

  /** キーがあれば更新、なければ追加 */
  function upsert(table, obj) {
    var d = def(table);
    var exists = findRow(table, obj[d.key]);
    if (exists) return update(table, obj[d.key], obj).after;
    return insert(table, obj);
  }

  /** 分割シート（月・年ごと）の一覧（新しい順） */
  function parts(table) {
    var d = def(table);
    var prefix = d.sheet + '_';
    return ss().getSheets().map(function (s) { return s.getName(); })
      .filter(function (n) { return n.indexOf(prefix) === 0; })
      .map(function (n) { return n.slice(prefix.length); })
      .sort().reverse();
  }

  /** 本文などの中から文字を探して、見つかった行のキーを返す */
  function search(table, text, column, sheetName) {
    var d = def(table);
    var s = sheet(table, sheetName || d.sheet, !d.part);
    if (!s || s.getLastRow() < 2 || !text) return [];
    var h = header(table, s);
    var col = h.map[column] + 1;
    var keyCol = h.map[d.key] + 1;
    var cells = s.getRange(2, col, s.getLastRow() - 1, 1).createTextFinder(String(text)).matchCase(false).findAll();
    if (!cells.length) return [];
    var rows = cells.map(function (c) { return c.getRow(); });
    var min = Math.min.apply(null, rows), max = Math.max.apply(null, rows);
    var keys = s.getRange(min, keyCol, max - min + 1, 1).getValues();
    return rows.map(function (r) { return String(keys[r - min][0]); });
  }

  /** ある列の値が一致する行をまとめて読む（相談の内容など） */
  function whereEquals(table, column, value, sheetName) {
    var d = def(table);
    var s = sheet(table, sheetName || d.sheet, !d.part);
    if (!s || s.getLastRow() < 2) return [];
    var h = header(table, s);
    var col = h.map[column] + 1;
    var cells = s.getRange(2, col, s.getLastRow() - 1, 1).createTextFinder(String(value)).matchEntireCell(true).findAll();
    if (!cells.length) return [];
    var rows = cells.map(function (c) { return c.getRow(); });
    var min = Math.min.apply(null, rows), max = Math.max.apply(null, rows);
    var values = s.getRange(min, 1, max - min + 1, h.width).getValues();
    var out = [];
    values.forEach(function (v, i) {
      var o = decodeRow(d, h, v);
      if (String(o[column]) === String(value)) { o._row = min + i; out.push(o); }
    });
    return out;
  }

  return {
    ss: ss, sheet: sheet, header: header, all: all, get: get, getMany: getMany, insert: insert, update: update,
    upsert: upsert, parts: parts, partName: partName, search: search, whereEquals: whereEquals,
    withLock: withLock, invalidate: invalidate, forget: forget, createSheet: createSheet, CELL_LIMIT: CELL_LIMIT,
    reset: function () { memo = { ss: null, headers: {}, tables: {} }; }
  };
})();

/** 設定（「設定」シート） */
var Settings = (function () {
  var cache = null, stored = null;
  function load() {
    if (cache) return cache;
    cache = {};
    stored = {};
    SETTING_DEFS.forEach(function (d) { cache[d[0]] = d[2]; });
    try {
      Db.all('settings').forEach(function (r) { if (r.key) { cache[r.key] = r.value; stored[r.key] = r.value; } });
    } catch (e) { /* 初期設定前 */ }
    return cache;
  }
  return {
    get: function (k) { return load()[k]; },
    bool: function (k) { return U.bool(load()[k]); },
    all: function () { return load(); },
    /** シートに実際に入っている値（なければ undefined。初期値は返さない） */
    stored: function (k) { load(); return stored[k]; },
    set: function (k, v, note) {
      var def = SETTING_DEFS.filter(function (d) { return d[0] === k; })[0];
      Db.upsert('settings', { key: k, value: U.str(v), note: note !== undefined ? note : (def ? def[1] : '') });
      load()[k] = U.str(v);
      stored[k] = U.str(v);
    },
    reset: function () { cache = null; stored = null; }
  };
})();
