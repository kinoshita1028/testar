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

  /**
   * 読んだままの値を書き戻すとき（書きかえない列）も、「=」「+」「@」で始まる文字は数式にならないように「'」を付ける
   * （encodeValue と同じ決まり。シートに入るのは「'」のない文字のまま）
   */
  function keepRaw(v) {
    if (typeof v !== 'string') return v;
    return /^[=+@]/.test(v) || (/^-/.test(v) && !/^-?\d/.test(v)) ? "'" + v : v;
  }

  function encodeRow(d, h, obj, base) {
    var row = base ? base.map(keepRaw) : [];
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

  /*
   * ロックを長く待ったこと（spec 5.6「5秒より長い待ちは残す」・1.6「本番ではロックの待ちを記録して量る」）。
   * ロックは1つで、すべての園の保存が順番に並ぶ。本部が、園を足す前に混み具合を見られるように、操作記録に残す（試行のようす /trial にも出す）。
   * 操作記録が増えすぎないよう、行は10分に1行だけ。そのあいだの待ちは CacheService で数えておき、次の行にまとめて書く
   * （キャッシュが使えないときは毎回1行）。待ちきれなかった（BUSY）ときはロックを持っていないのでシートには書かず、数えるだけ
   * （次に長く待った行に入る）。残せなくても保存は止めない
   */
  var LOCK_WAIT_ACTION = '保存の順番を長く待った';
  var LOCK_WAIT_MS = 5000, LOCK_WAIT_ROW_S = 600, LOCK_WAIT_KEEP_S = 21600;
  var LOCK_WAIT_KEY = 'hoiku-lockwait', LOCK_WAIT_ROW_KEY = 'hoiku-lockwait-row';

  function lockSec(ms) { return Math.max(1, Math.round((Number(ms) || 0) / 1000)); }

  /** 操作記録の「内容」（数は lockWaitOf で読み戻す） */
  function lockWaitText(waitedMs, acc) {
    return 'ほかの保存が終わるのを ' + lockSec(waitedMs) + '秒 待ちました（前の行のあとに5秒より長く待った：' + acc.n + '回・いちばん長い：' +
      lockSec(acc.maxMs) + '秒・待ちきれず保存できなかった：' + acc.busy + '回）';
  }

  /** 操作記録の「保存の順番を長く待った」の行 → { count, maxSec, busy }（読めない行は1回として数える） */
  function lockWaitOf(row) {
    var d = String(row && row.detail || '');
    var num = function (re, dflt) { var m = re.exec(d); return m ? Number(m[1]) : dflt; };
    return { count: num(/長く待った：(\d+)回/, 1), maxSec: num(/いちばん長い：(\d+)秒/, num(/(\d+)秒 待ちました/, 0)), busy: num(/保存できなかった：(\d+)回/, 0) };
  }

  /** まだ行に書いていない待ち（10分のあいだにまとめているもの）→ { count, maxSec, busy }。試行のようすが今日の分に足す */
  function lockWaitPending() {
    try {
      var a = JSON.parse(CacheService.getScriptCache().get(LOCK_WAIT_KEY) || 'null');
      if (!a || typeof a !== 'object') return { count: 0, maxSec: 0, busy: 0 };
      return { count: Number(a.n) || 0, maxSec: Number(a.maxMs) ? lockSec(a.maxMs) : 0, busy: Number(a.busy) || 0 };
    } catch (e) { return { count: 0, maxSec: 0, busy: 0 }; }
  }

  function noteLockWait(waitedMs, busy) {
    try {
      var cache = null, acc = null;
      try { cache = CacheService.getScriptCache(); acc = JSON.parse(cache.get(LOCK_WAIT_KEY) || 'null'); } catch (e) { acc = null; }
      acc = acc && typeof acc === 'object' ? acc : {};
      acc = { n: Number(acc.n) || 0, maxMs: Number(acc.maxMs) || 0, busy: Number(acc.busy) || 0 };
      // いちばん長い待ちは、ロックが取れた待ちだけ（待ちきれなかったのは30秒で、数だけ数える）
      if (busy) acc.busy++;
      else { acc.n++; acc.maxMs = Math.max(acc.maxMs, Number(waitedMs) || 0); }
      var write = !busy;
      if (write && cache) { try { write = !cache.get(LOCK_WAIT_ROW_KEY); } catch (e2) { write = true; } }
      if (write) {
        Logs.op(null, LOCK_WAIT_ACTION, '', lockWaitText(waitedMs, acc), '本部');
        if (cache) { try { cache.put(LOCK_WAIT_ROW_KEY, '1', LOCK_WAIT_ROW_S); cache.remove(LOCK_WAIT_KEY); } catch (e3) { /* なし */ } }
      } else if (cache) {
        try { cache.put(LOCK_WAIT_KEY, JSON.stringify(acc), LOCK_WAIT_KEEP_S); } catch (e4) { /* なし */ }
      }
      if (busy) console.warn('ロックを ' + lockSec(waitedMs) + '秒待っても取れませんでした（BUSY）');
    } catch (e5) { /* 残せなくても保存は止めない */ }
  }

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
    var t0 = Date.now();
    if (!lock.tryLock(30000)) {
      noteLockWait(Date.now() - t0, true);
      throw new AppError('ほかの人が保存中です。少し待ってからもう一度お試しください。', 'BUSY');
    }
    var waited = Date.now() - t0;
    lockDepth++;
    try {
      (fresh || []).forEach(forget);
      if (waited > LOCK_WAIT_MS) noteLockWait(waited, false);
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

  /**
   * シートの全行のうち、keys の列だけを読む（利用記録の一覧など。大きな列（AIに送った内容など）を読まないように。WS-C の見直し）。
   * keys の列がある範囲（いちばん左からいちばん右まで）だけを1回で読む。覚えない（ほかの呼び出しは Db.all で全部の列を読む）。
   * 前に Db.all で読んであれば、それを使う → [{ keys の項目, _row }]
   */
  function columns(table, keys, sheetName) {
    var d = def(table);
    var name = sheetName || d.sheet;
    if (memo.tables[name]) return memo.tables[name];
    var s = sheet(table, name, !d.part);
    if (!s) return [];
    var h = header(table, s);
    var last = s.getLastRow();
    if (last < 2) return [];
    var want = (keys || []).concat([d.key]).filter(function (k, i, a) { return h.map[k] !== undefined && a.indexOf(k) === i; });
    var lo = Infinity, hi = -1;
    want.forEach(function (k) { lo = Math.min(lo, h.map[k]); hi = Math.max(hi, h.map[k]); });
    if (hi < 0) return [];
    var values = s.getRange(2, lo + 1, last - 1, hi - lo + 1).getValues();
    var out = [];
    for (var i = 0; i < values.length; i++) {
      var o = {};
      want.forEach(function (k) { o[k] = decodeValue(values[i][h.map[k] - lo], colType(d, k)); });
      if (o[d.key] === '' || o[d.key] === null) continue;
      o._row = i + 2;
      out.push(o);
    }
    return out;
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

  /**
   * 複数のIDをまとめて取得。この実行でもう読んだ表（Db.all）があれば、それを使う。
   * 3件より多いときは、IDの列を1回読んでから、その行だけを読む（rowsById）。表をまるごとは読まない
   * （記録の内容は1行が大きいので、2万件の表をまるごと読むと遅い。spec 1.6 の速さの決まり）
   */
  function getMany(table, ids) {
    var out = {};
    if (!ids || !ids.length) return out;
    var d = def(table);
    var want = {};
    ids.forEach(function (i) { want[String(i)] = true; });
    if (memo.tables[d.sheet]) {
      memo.tables[d.sheet].forEach(function (o) { if (want[String(o[d.key])]) out[o[d.key]] = o; });
      return out;
    }
    if (ids.length <= 3) {
      ids.forEach(function (i) { var o = get(table, i); if (o) out[i] = o; });
      return out;
    }
    var found = rowsById(table, ids);
    Object.keys(found).forEach(function (k) { out[k] = found[k].obj; });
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

  /**
   * 何行かをまとめて足す（1回の setValues で書く。1行ずつの insert より、シートを読む・書く回数がずっと少ない）。
   * 分割シートの表は、今の月・年のシートに書く → 足した行の数
   */
  function insertMany(table, objs, sheetName) {
    if (!objs || !objs.length) return 0;
    var d = def(table);
    var name = sheetName || (d.part ? partName(table, currentPart(table)) : d.sheet);
    return withLock(function () {
      var s = sheet(table, name, true);
      var h = header(table, s);
      ensureRows(s, objs.length);
      var rows = objs.map(function (o) { var r = encodeRow(d, h, o); while (r.length < h.width) r.push(''); return r.slice(0, h.width); });
      s.getRange(s.getLastRow() + 1, 1, rows.length, h.width).setValues(rows);
      invalidate(name);
      return rows.length;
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
    var rows = cells.map(function (c) { return c.getRow(); }).sort(function (a, b) { return a - b; });
    // 見つかった行のまとまりごとに読む（最初と最後のあいだの、ほかの行は読まない。spec 1.6「開く・保存は行だけ」）。
    // 近い行（あいだが8行まで）は1回で読む
    var runs = [];
    rows.forEach(function (r) {
      var last = runs[runs.length - 1];
      if (last && r - last.to <= 8) last.to = r;
      else runs.push({ from: r, to: r });
    });
    var out = [];
    runs.forEach(function (run) {
      var values = s.getRange(run.from, 1, run.to - run.from + 1, h.width).getValues();
      values.forEach(function (v, i) {
        var o = decodeRow(d, h, v);
        if (String(o[column]) === String(value)) { o._row = run.from + i; out.push(o); }
      });
    });
    return out;
  }

  /* ---------- 行の位置で少しずつ読み書きする（v6 への更新など、たくさんの行を区切って進める処理用。spec 1.6） ---------- */

  /** データの行の数（見出しを除く） */
  function count(table, sheetName) {
    var d = def(table);
    var s = sheet(table, sheetName || d.sheet, !d.part);
    return s ? Math.max(s.getLastRow() - 1, 0) : 0;
  }

  /**
   * 並び順で from 番目（0から）から最大 max 行を、1回で読む
   * → { total（データの行の数）, rows: [{ row（シートの行番号）, raw（シートの値そのまま）, obj（読んだ形） }] }
   */
  function slice(table, from, max, sheetName) {
    var d = def(table);
    var s = sheet(table, sheetName || d.sheet, !d.part);
    if (!s) return { total: 0, rows: [] };
    var h = header(table, s);
    var total = Math.max(s.getLastRow() - 1, 0);
    var n = Math.min(max, total - from);
    if (n <= 0) return { total: total, rows: [] };
    var values = s.getRange(2 + from, 1, n, h.width).getValues();
    return {
      total: total,
      rows: values.map(function (v, i) {
        var o = decodeRow(d, h, v);
        o._row = 2 + from + i;
        return { row: 2 + from + i, raw: v, obj: o };
      })
    };
  }

  /**
   * いくつかのIDの行を探して読む（IDの列だけを1回読んでから、続いている行はまとめて読む）
   * → { ID: { row, raw, obj } }
   */
  function rowsById(table, ids, sheetName) {
    var d = def(table);
    var out = {};
    var s = sheet(table, sheetName || d.sheet, !d.part);
    if (!s || !ids || !ids.length) return out;
    var h = header(table, s);
    var last = s.getLastRow();
    if (last < 2) return out;
    var want = {};
    ids.forEach(function (id) { if (id !== '' && id !== null && id !== undefined) want[String(id)] = true; });
    var keys = s.getRange(2, h.map[d.key] + 1, last - 1, 1).getValues();
    var rows = [];
    var at = {};
    keys.forEach(function (k, i) {
      var id = String(k[0]);
      if (want[id] && !at[id]) { at[id] = i + 2; rows.push(i + 2); }
    });
    rows.sort(function (a, b) { return a - b; });
    // 近い行（あいだが20行まで）は1回で読む
    var i = 0;
    while (i < rows.length) {
      var j = i;
      while (j + 1 < rows.length && rows[j + 1] - rows[j] <= 20) j++;
      var first = rows[i], n = rows[j] - first + 1;
      var values = s.getRange(first, 1, n, h.width).getValues();
      for (var k = i; k <= j; k++) {
        var v = values[rows[k] - first];
        var o = decodeRow(d, h, v);
        o._row = rows[k];
        out[String(o[d.key])] = { row: rows[k], raw: v, obj: o };
      }
      i = j + 1;
    }
    return out;
  }

  /**
   * 動作の点検：文字をシートに書いて読み戻す（Db と同じ書き方・読み方。一時的なシートを作って、終わったら消す）。
   * 1列目に書いたあと、2列目だけを書きかえる（1列目は読んだ値のまま書き戻す。Db.update と同じ）ので、
   * 「=」で始まる文字が数式にならないかも確かめられる。→ 読み戻した文字の配列
   */
  function roundTrip(texts) {
    var book = ss();
    var s = book.insertSheet('動作の点検_' + U.id('T'));
    try {
      var n = texts.length;
      var range = s.getRange(1, 1, n, 2);
      range.setNumberFormat('@');
      range.setValues(texts.map(function (t) { return [encodeValue(t, ''), 'a']; }));
      try { SpreadsheetApp.flush(); } catch (e) { /* なし */ }
      var raw = s.getRange(1, 1, n, 2).getValues();
      s.getRange(1, 1, n, 2).setValues(raw.map(function (r) { return [keepRaw(r[0]), 'b']; }));
      try { SpreadsheetApp.flush(); } catch (e2) { /* なし */ }
      return s.getRange(1, 1, n, 1).getValues().map(function (r) { return decodeValue(r[0], ''); });
    } finally {
      try { book.deleteSheet(s); } catch (e3) { console.warn('点検用のシートを消せませんでした: ' + e3); }
    }
  }

  /** patch のうち、今の値（obj）とちがう項目だけ（シートに書く形でくらべる）。同じなら null */
  function diff(table, obj, patch) {
    var d = def(table);
    var out = null;
    Object.keys(patch || {}).forEach(function (k) {
      if (k.charAt(0) === '_' || patch[k] === undefined) return;
      var t = colType(d, k);
      var a = obj ? obj[k] : undefined;
      var same;
      try { same = encodeValue(a === undefined ? '' : a, t) === encodeValue(patch[k], t); } catch (e) { same = false; }
      if (!same) { out = out || {}; out[k] = patch[k]; }
    });
    return out;
  }

  /**
   * slice・rowsById で読んだ行に patch を当てて書く（ほかの列は読んだ値のまま）。続いている行は1回でまとめて書く。
   * items：[{ row, raw, patch }]。ロックの中で呼びます
   */
  function writeRows(table, items, sheetName) {
    if (!items || !items.length) return 0;
    var d = def(table);
    var s = sheet(table, sheetName || d.sheet, !d.part);
    var h = header(table, s);
    var list = items.slice().sort(function (a, b) { return a.row - b.row; });
    var i = 0;
    while (i < list.length) {
      var j = i;
      while (j + 1 < list.length && list[j + 1].row === list[j].row + 1) j++;
      var block = [];
      for (var k = i; k <= j; k++) {
        var row = encodeRow(d, h, list[k].patch, list[k].raw);
        while (row.length < h.width) row.push('');
        block.push(row.slice(0, h.width));
      }
      s.getRange(list[i].row, 1, block.length, h.width).setValues(block);
      i = j + 1;
    }
    invalidate(s.getName());
    return list.length;
  }

  return {
    ss: ss, sheet: sheet, header: header, all: all, columns: columns, get: get, getMany: getMany, insert: insert, insertMany: insertMany, update: update,
    upsert: upsert, parts: parts, partName: partName, search: search, whereEquals: whereEquals,
    withLock: withLock, invalidate: invalidate, forget: forget, createSheet: createSheet, CELL_LIMIT: CELL_LIMIT,
    LOCK_WAIT_ACTION: LOCK_WAIT_ACTION, lockWaitOf: lockWaitOf, lockWaitPending: lockWaitPending,
    count: count, slice: slice, rowsById: rowsById, diff: diff, writeRows: writeRows, roundTrip: roundTrip,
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

var GS_V_Db = '6.0.0';
