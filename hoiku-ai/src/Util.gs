/**
 * ほいくAI — 共通の道具
 */

/**
 * 利用者にそのまま見せてよいエラー
 * detail：画面が続きの案内に使う情報（例：まだ確かめていない項目の一覧）。api() がそのまま画面に返す
 */
function AppError(message, code, detail) {
  this.name = 'AppError';
  this.message = message;
  this.code = code || 'ERROR';
  if (detail !== undefined) this.detail = detail;
  this.stack = (new Error(message)).stack;
}
AppError.prototype = Object.create(Error.prototype);
AppError.prototype.constructor = AppError;

var U = {
  tz: function () {
    try { return Session.getScriptTimeZone() || 'Asia/Tokyo'; } catch (e) { return 'Asia/Tokyo'; }
  },
  now: function () {
    return Utilities.formatDate(new Date(), U.tz(), "yyyy-MM-dd'T'HH:mm:ss");
  },
  today: function () {
    return Utilities.formatDate(new Date(), U.tz(), 'yyyy-MM-dd');
  },
  month: function (d) {
    return Utilities.formatDate(d || new Date(), U.tz(), 'yyyy-MM');
  },
  id: function (prefix) {
    var stamp = Utilities.formatDate(new Date(), U.tz(), 'yyMMdd');
    return prefix + '-' + stamp + '-' + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
  },
  str: function (v) {
    return v === null || v === undefined ? '' : String(v);
  },
  truncate: function (s, n) {
    s = U.str(s);
    return s.length > n ? s.slice(0, n) + '…' : s;
  },
  parseJson: function (s, fallback) {
    if (s === null || s === undefined || s === '') return fallback;
    if (typeof s !== 'string') return s;
    try { return JSON.parse(s); } catch (e) { return fallback; }
  },
  /** AIの返答から JSON 部分を取り出す */
  extractJson: function (text) {
    var t = U.str(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
    try { return JSON.parse(t); } catch (e) { /* 続けて探す */ }
    var a = t.indexOf('{'), b = t.lastIndexOf('}');
    if (a >= 0 && b > a) {
      try { return JSON.parse(t.slice(a, b + 1)); } catch (e2) { /* fallthrough */ }
    }
    throw new AppError('AIの返答をうまく読み取れませんでした。もう一度お試しください。', 'AI_PARSE');
  },
  /**
   * data URL を分ける（'data:audio/webm;codecs=opus;base64,....' のような付け足しのある形も読める）
   * 返り値：{ mime: 'audio/webm', params: ';codecs=opus', data: 'base64の部分' } または null
   */
  dataUrl: function (s) {
    var m = /^data:([^,;]*)((?:;[^,;]*)*?);base64,([\s\S]*)$/.exec(U.str(s));
    if (!m) return null;
    return { mime: (m[1] || 'application/octet-stream').trim().toLowerCase(), params: m[2] || '', data: m[3].replace(/\s+/g, '') };
  },
  bool: function (v) {
    return v === true || v === 'TRUE' || v === 'true' || v === 1 || v === '1' || v === 'はい';
  },
  list: function (v) {
    if (Array.isArray(v)) return v.filter(function (x) { return x !== '' && x !== null && x !== undefined; });
    return U.str(v).split(/[,、\s]+/).filter(String);
  },
  /** 'yyyy-MM-dd' → UTC の Date（曜日計算用） */
  dateUtc: function (iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(U.str(iso));
    if (!m) return null;
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  },
  isoUtc: function (d) {
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
  },
  addDays: function (iso, n) {
    var d = U.dateUtc(iso);
    if (!d) return '';
    d.setUTCDate(d.getUTCDate() + n);
    return U.isoUtc(d);
  },
  weekStart: function (iso) {
    var d = U.dateUtc(iso);
    if (!d) return '';
    var dow = (d.getUTCDay() + 6) % 7; // 月曜=0
    d.setUTCDate(d.getUTCDate() - dow);
    return U.isoUtc(d);
  },
  dateJa: function (iso, withDow) {
    var d = U.dateUtc(iso);
    if (!d) return U.str(iso);
    var s = d.getUTCFullYear() + '年' + (d.getUTCMonth() + 1) + '月' + d.getUTCDate() + '日';
    if (withDow !== false) s += '（' + '日月火水木金土'.charAt(d.getUTCDay()) + '）';
    return s;
  },
  md: function (iso) {
    var d = U.dateUtc(iso);
    return d ? (d.getUTCMonth() + 1) + '/' + d.getUTCDate() : U.str(iso);
  },
  /** 年度（4月はじまり） */
  fiscalYear: function (iso) {
    var d = U.dateUtc(iso) || U.dateUtc(U.today());
    return d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  },
  /** 期間内の月（yyyy-MM）を列挙 */
  monthsBetween: function (fromIso, toIso) {
    var a = U.dateUtc(fromIso), b = U.dateUtc(toIso);
    if (!a || !b) return [];
    var out = [];
    var y = a.getUTCFullYear(), m = a.getUTCMonth();
    while (y < b.getUTCFullYear() || (y === b.getUTCFullYear() && m <= b.getUTCMonth())) {
      out.push(y + '-' + (m < 9 ? '0' : '') + (m + 1));
      m++; if (m > 11) { m = 0; y++; }
      if (out.length > 60) break;
    }
    return out;
  },
  /**
   * 画面に送る JSON（api の返事・印刷画面のデータ）：記録の形（id・docType・createdBy）のものは、作った人のメールアドレス（createdBy）を
   * 送らず、自分が作ったものか（mine）だけにする（spec 6.4.2・7.6：画面に送るものにメールアドレスを入れない。確認の段の人は
   * 作った人でもあるため）。サーバーの中の値は変えない（JSON にするときだけ）。email：見る人のメールアドレス
   */
  publicJson: function (obj, email) {
    var me = U.str(email).trim().toLowerCase();
    return JSON.stringify(obj, function (k, v) {
      if (v && typeof v === 'object' && !Array.isArray(v) && v.docType !== undefined && v.id !== undefined && v.createdBy !== undefined) {
        var o = {};
        Object.keys(v).forEach(function (x) { if (x !== 'createdBy') o[x] = v[x]; });
        if (o.mine === undefined) o.mine = !!me && U.str(v.createdBy).trim().toLowerCase() === me;
        return o;
      }
      return v;
    });
  },
  safeJsonForHtml: function (obj, email) {
    return (email !== undefined ? U.publicJson(obj, email) : JSON.stringify(obj)).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  },
  pick: function (obj, keys) {
    var o = {};
    keys.forEach(function (k) { if (obj && obj[k] !== undefined) o[k] = obj[k]; });
    return o;
  },
  /** 値を比較用の文字列にそろえる */
  norm: function (v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
  },
  /**
   * 指紋・封印に使う、いつも同じ形の JSON（spec 1.1-6）
   * ・オブジェクトのキーは、どの深さでも並べかえる（文字コードの順）
   * ・文字はキーも値も NFC にそろえる（「が」と「か＋゛」を同じにする）
   * ・数は JSON と同じ書き方（スプレッドシートから読んだ値のまま）。undefined のキーは JSON と同じく入れない
   */
  canonicalJson: function (v) {
    var nfc = function (s) { return typeof s.normalize === 'function' ? s.normalize('NFC') : s; };
    var walk = function (x) {
      if (x === null || x === undefined || typeof x === 'function') return 'null';
      if (typeof x === 'string') return JSON.stringify(nfc(x));
      if (typeof x === 'number') return isFinite(x) ? JSON.stringify(x) : 'null';
      if (typeof x === 'boolean') return x ? 'true' : 'false';
      if (x instanceof Date) return JSON.stringify(x.toISOString());
      if (Array.isArray(x)) return '[' + x.map(walk).join(',') + ']';
      var keys = Object.keys(x).filter(function (k) { return x[k] !== undefined && typeof x[k] !== 'function'; });
      var pairs = keys.map(function (k) { return [nfc(k), x[k]]; });
      pairs.sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
      return '{' + pairs.map(function (p) { return JSON.stringify(p[0]) + ':' + walk(p[1]); }).join(',') + '}';
    };
    return walk(v);
  },
  /** バイト列（Apps Script は -128〜127 の数）を 16進の文字に */
  hex: function (bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i++) {
      var b = bytes[i] < 0 ? bytes[i] + 256 : bytes[i];
      out += (b < 16 ? '0' : '') + b.toString(16);
    }
    return out;
  },
  /** SHA-256（UTF-8）の16進 */
  sha256Hex: function (text) {
    return U.hex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, U.str(text), Utilities.Charset.UTF_8));
  },
  /** HMAC-SHA-256（UTF-8）の16進 */
  hmacHex: function (text, key) {
    return U.hex(Utilities.computeHmacSha256Signature(U.str(text), U.str(key), Utilities.Charset.UTF_8));
  },
  /** 日本時間の今日（'yyyy-MM-dd'）。nowMs を渡すとその時刻の日付（画面の時計との比べっこ用） */
  jstToday: function (nowMs) {
    var ms = typeof nowMs === 'number' && isFinite(nowMs) ? nowMs : Date.now();
    return U.isoUtc(new Date(ms + 9 * 3600 * 1000));
  },
  /** まだ作っていない機能（後のストリームが中身を作る） */
  notReady: function () {
    throw new AppError(ERROR_TEXT.NOT_READY, 'NOT_READY');
  },
  /**
   * 日本の祝日（国民の祝日に関する法律。今の決まり：2020年以降の形）→ [{ date: 'yyyy-MM-dd', name }]（日付の順）。
   * 振替休日（日曜の祝日の次の平日）と、祝日にはさまれた日（国民の休日）も入れる。春分・秋分は計算（2099年まで）。
   * 「今日の引き継ぎ」の前の保育日と、設定の「休園日」に祝日を入れるボタンで使う（WS-B）
   */
  jpHolidays: function (year) {
    var y = Number(year);
    if (!(y >= 2000 && y <= 2099)) return [];
    var p2 = function (n) { return (n < 10 ? '0' : '') + n; };
    var ds = function (m, d) { return y + '-' + p2(m) + '-' + p2(d); };
    var dow = function (iso) { return U.dateUtc(iso).getUTCDay(); };
    /** その月の n 番目の月曜日 */
    var monday = function (m, n) {
      var first = U.dateUtc(ds(m, 1)).getUTCDay();
      return ds(m, 1 + ((8 - first) % 7) + (n - 1) * 7);
    };
    var k = y - 1980, leap = Math.floor(k / 4);
    var list = [
      [ds(1, 1), '元日'], [monday(1, 2), '成人の日'], [ds(2, 11), '建国記念の日'], [ds(2, 23), '天皇誕生日'],
      [ds(3, Math.floor(20.8431 + 0.242194 * k - leap)), '春分の日'], [ds(4, 29), '昭和の日'],
      [ds(5, 3), '憲法記念日'], [ds(5, 4), 'みどりの日'], [ds(5, 5), 'こどもの日'], [monday(7, 3), '海の日'],
      [ds(8, 11), '山の日'], [monday(9, 3), '敬老の日'], [ds(9, Math.floor(23.2488 + 0.242194 * k - leap)), '秋分の日'],
      [monday(10, 2), 'スポーツの日'], [ds(11, 3), '文化の日'], [ds(11, 23), '勤労感謝の日']
    ];
    var set = {};
    list.forEach(function (h) { set[h[0]] = h[1]; });
    var extra = [];
    // 国民の休日：前の日と次の日が祝日の日（日曜と祝日を除く）
    list.forEach(function (h) {
      var mid = U.addDays(h[0], 1), next = U.addDays(h[0], 2);
      if (set[next] && !set[mid] && dow(mid) !== 0) { set[mid] = '国民の休日'; extra.push([mid, '国民の休日']); }
    });
    // 振替休日：日曜の祝日のあと、いちばん近い祝日でない日
    list.forEach(function (h) {
      if (dow(h[0]) !== 0) return;
      var d = U.addDays(h[0], 1);
      while (set[d]) d = U.addDays(d, 1);
      set[d] = '振替休日';
      extra.push([d, '振替休日']);
    });
    return list.concat(extra).filter(function (h) { return h[0].slice(0, 4) === String(y); })
      .sort(function (a, b) { return a[0] < b[0] ? -1 : 1; })
      .map(function (h) { return { date: h[0], name: h[1] }; });
  }
};

var Props = {
  get: function (k) { return PropertiesService.getScriptProperties().getProperty(k); },
  set: function (k, v) { PropertiesService.getScriptProperties().setProperty(k, v); },
  del: function (k) { PropertiesService.getScriptProperties().deleteProperty(k); }
};

/**
 * 画面の部品（index.html がこの順に読み込むファイル）。
 * tags：ファイルの中で開いて閉じているはずのタグ。mark：最後の行の目印（HOIKU_PARTS.push('名前')）と、
 * 同じ行のファイルの版（(window.HOIKU_PV = window.HOIKU_PV || {}).名前 = '6.0.0'）があるはずのもの。
 * soft：タグがこわれていても止めずに知らせるだけのもの
 */
var APP_PARTS = [
  { name: 'styles', tags: ['style'] },
  { name: 'js_core', tags: ['script'], mark: true },
  { name: 'js_input', tags: ['script'], mark: true },
  { name: 'js_export', tags: ['style', 'script'], mark: true },
  { name: 'js_home', tags: ['script'], mark: true },
  { name: 'js_editor', tags: ['script'], mark: true },
  { name: 'js_review', tags: ['script'], mark: true },
  { name: 'js_savepath', tags: ['script'], mark: true },
  { name: 'js_consult', tags: ['script'], mark: true },
  { name: 'js_manage', tags: ['script'], mark: true },
  { name: 'js_admin', tags: ['script'], mark: true },
  // 絵は、ページのいちばん最後に置く。途中で切れても、あとに巻きこむものがない（絵が欠けるだけ）ので、止めずに知らせる
  { name: 'sprite', tags: ['svg'], soft: true }
];

/**
 * 画面の部品を読み込む・確かめる。
 * Apps Script エディタへの貼り付けで最後の行（</script> など）が欠けると、ブラウザは次のファイルまで
 * ひと続きに読んでしまい、関係のない画面まで動かなくなります。開く前に確かめて、どのファイルかを伝えます。
 *  - 止める（fatal）：ファイルがない・読み込めない・タグが閉じていない・中身がない（ページがこわれて、ほかの画面まで巻きこむもの）
 *  - 知らせるだけ（warn）：最後の行の目印がない・2回ある・ファイルの版がアプリの版（APP_VERSION）とちがう
 *    （ブラウザ側の確かめで、実際に動かない画面があれば伝えます）
 */
var Parts = (function () {
  var cache = {};
  function reset() { cache = {}; }
  function read(name) {
    if (!Object.prototype.hasOwnProperty.call(cache, name)) cache[name] = HtmlService.createHtmlOutputFromFile(name).getContent();
    return cache[name];
  }
  function countRe(text, re) { var m = text.match(re); return m ? m.length : 0; }
  /** 最後の行の目印（空白や引用符・セミコロンのちがいは気にしない） */
  function markRe(name) {
    return new RegExp('HOIKU_PARTS\\s*\\|\\|\\s*\\[\\s*\\]\\s*\\)\\s*\\.push\\(\\s*([\'"])' + name + '\\1\\s*\\)', 'g');
  }
  /** 最後の行のファイルの版（(window.HOIKU_PV = window.HOIKU_PV || {}).名前 = '6.0.0'）。見つからなければ '' */
  function versionOf(text, name) {
    var m = new RegExp('HOIKU_PV\\s*\\|\\|\\s*\\{\\s*\\}\\s*\\)\\s*\\.' + name + '\\s*=\\s*([\'"])([^\'"\\n]*)\\1').exec(text);
    return m ? m[2] : '';
  }
  /** アプリの版（Config.gs の APP_VERSION） */
  function appVersion() {
    return typeof APP_VERSION !== 'undefined' ? String(APP_VERSION) : '';
  }
  /**
   * ブラウザと同じ読み方で、タグの開き・閉じをたどる。<script>・<style> の中身は（コメントの中の文字も）タグとして読まない。
   * → { seen: {タグ: 数}, unclosed: 'タグ名' | '<!--', tail: 最後に閉じたあとの文字 }
   */
  function scan(text, tags) {
    var low = text.toLowerCase(), pos = 0, lastEnd = 0, seen = {};
    var openRe = new RegExp('<(' + tags.join('|') + ')(?=[\\s>/])', 'g');
    for (;;) {
      openRe.lastIndex = pos;
      var m = openRe.exec(low);
      var cm = low.indexOf('<!--', pos);
      if (cm >= 0 && (!m || cm < m.index)) { // HTML のコメントは飛ばす
        var ce = low.indexOf('-->', cm + 4);
        if (ce < 0) return { seen: seen, unclosed: '<!--' };
        pos = ce + 3;
        continue;
      }
      if (!m) break;
      var t = m[1];
      seen[t] = (seen[t] || 0) + 1;
      var gt = low.indexOf('>', m.index);
      if (gt < 0) return { seen: seen, unclosed: t };
      var end = -1;
      if (t === 'svg') { // svg の中はタグが続く。入れ子を数えて、対になる </svg> を探す
        var depth = 1, re = /<(\/?)svg(?=[\s>\/])/g;
        re.lastIndex = gt + 1;
        var x;
        while (depth && (x = re.exec(low))) { depth += x[1] ? -1 : 1; if (!depth) end = x.index; }
      } else { // script・style は、最初の </script>・</style> で終わる（ブラウザと同じ）
        var cr = new RegExp('</' + t + '(?=[\\s/>])', 'g');
        cr.lastIndex = gt + 1;
        var c = cr.exec(low);
        end = c ? c.index : -1;
      }
      var endGt = end >= 0 ? low.indexOf('>', end) : -1;
      if (endGt < 0) return { seen: seen, unclosed: t };
      pos = lastEnd = endGt + 1;
    }
    return { seen: seen, tail: text.slice(lastEnd) };
  }
  /** 1つのファイルの問題（{ level: 'fatal' | 'warn', code, text } か null） */
  function problemOf(part) {
    var text;
    try { text = String(read(part.name) || ''); } catch (e) {
      var m = String(e && e.message || e);
      if (/No HTML file named|not found|見つかりません/i.test(m)) {
        return { level: 'fatal', code: 'nofile', text: 'ファイルがありません（Apps Script に「' + part.name + '」という名前の HTML ファイルを作ってください。名前に .html は付けません）' };
      }
      return { level: 'fatal', code: 'read', text: 'ファイルを読み込めませんでした（' + m + '）。配布されたファイルの中身を、最初の行から最後の行まで貼り付け直してください' };
    }
    var lv = part.soft ? 'warn' : 'fatal';
    var r = scan(text, part.tags);
    if (r.unclosed === '<!--') return { level: lv, code: 'cut', text: '最後まで入っていません（<!-- のコメントが閉じていません）' };
    if (r.unclosed) return { level: lv, code: 'cut', text: '最後まで入っていません（最後の </' + r.unclosed + '> がありません）' };
    for (var i = 0; i < part.tags.length; i++) {
      if (!r.seen[part.tags[i]]) return { level: lv, code: 'empty', text: '中身が入っていないか、ちがうファイルの中身になっています（<' + part.tags[i] + '> がありません）' };
    }
    // 閉じたあとに残った文字（Apps Script のひな形の </body></html> と空白・コメントはかまわない）
    var rest = String(r.tail || '').replace(/<!--[\s\S]*?-->/g, '').replace(/<\/(body|html)\s*>/gi, '').replace(/[\s﻿]+/g, '');
    if (rest) return { level: 'warn', code: 'tail', text: '最後の </' + part.tags[part.tags.length - 1] + '> のあとに、よけいな文字が入っています（「' + rest.slice(0, 30) + '」）。そのままでは画面に文字として出ることがあります' };
    if (part.mark) {
      var marks = countRe(text, markRe(part.name));
      if (marks > 1) return { level: 'warn', code: 'dup', text: '中身が2回以上貼り付けられています（1回分にしてください）' };
      if (!marks) return { level: 'warn', code: 'mark', text: '最後の行の近くにある目印「HOIKU_PARTS…push(\'' + part.name + '\')」が見つかりません。前の版の中身か、ちがうファイルの中身かもしれません' };
      // 版がまざると、ファイルどうしの呼び出しが合わなくなる（動いていても、あとで思わぬところで止まる）
      var ver = versionOf(text, part.name), want = appVersion();
      if (want && ver !== want) {
        return { level: 'warn', code: 'ver', text: (ver ? 'このファイルの版は ' + ver + ' です' : 'このファイルには版の目印がありません（' + want + ' より前の版です）') +
          '。アプリの版（' + want + '）とちがうので、画面が正しく動かないことがあります。配布されたファイルをすべて同じ版にそろえて貼り付け直してください' };
      }
    }
    return null;
  }
  /**
   * 組み立てたページ（index.html に部品を入れたもの）を確かめる。index.html 自体が途中で切れると、
   * そこから先の部品が入らず、起動の処理もなくなって真っ白になるため
   */
  function pageProblem(html) {
    html = String(html || '');
    var lost = [];
    if (html.indexOf('window.hoikuBoot = function') < 0) lost.push('起動の処理');
    APP_PARTS.forEach(function (p) {
      if (!p.mark) return;
      if (countRe(html, markRe(p.name))) return;
      // 部品のファイルに目印がない（前の版など）ときは、index.html のせいではない
      var own = '';
      try { own = String(read(p.name) || ''); } catch (e) { return; }
      if (countRe(own, markRe(p.name))) lost.push(p.name);
    });
    var out = { fatal: null, warn: null };
    if (lost.length) {
      out.fatal = { name: 'index', problem: '最後まで入っていないか、前の版の中身です（' + lost.join('・') + ' を読み込むところがありません）' };
      return out;
    }
    // 最後の方（絵の読み込み）だけが欠けたときは、絵が出ないだけなので知らせるにとどめる
    var sprite = '';
    try { sprite = String(read('sprite') || ''); } catch (e) { sprite = ''; }
    if (sprite.indexOf('hoiku-sprite') >= 0 && html.indexOf('hoiku-sprite') < 0) {
      out.warn = { name: 'index', code: 'cut', problem: '最後の方が欠けています（絵を読み込むところがありません）。最後の行（</html>）まで貼り付け直してください' };
    }
    return out;
  }
  /** すべての部品を確かめる → { fatal: [{name, problem}], warn: [{name, problem}] } */
  function check() {
    var out = { fatal: [], warn: [] };
    APP_PARTS.forEach(function (p) {
      var r = problemOf(p);
      if (r) out[r.level].push({ name: p.name, problem: r.text, code: r.code });
    });
    return out;
  }
  /** 画面に出すエラー（開けないとき） */
  function error(bad) {
    var e = new AppError('アプリのファイルが正しく入っていません。\n' + bad.map(function (b) {
      return '・' + b.name + '.html … ' + b.problem;
    }).join('\n'), 'PARTS');
    e.lead = 'アプリのファイルが正しく入っていません。';
    e.items = bad.map(function (b) { return { head: b.name + '.html', text: b.problem }; });
    e.hint = '管理者でない方は、この画面を管理者にお知らせください。\n' +
      '管理者の方へ：Apps Script エディタで上のファイルを開き、配布されたファイルの中身を最初の行から最後の行まで、すべて選んで貼り付け直してください。' +
      'そのあと「デプロイ」→「デプロイを管理」→ 編集（鉛筆）→ バージョン「新バージョン」→「デプロイ」で更新します。';
    return e;
  }
  /** ブラウザ側で確かめる部品（スクリプトの入ったもの） */
  function scriptNames() { return APP_PARTS.filter(function (p) { return p.mark; }).map(function (p) { return p.name; }); }
  return { reset: reset, read: read, check: check, error: error, scriptNames: scriptNames, problemOf: problemOf, pageProblem: pageProblem, versionOf: versionOf };
})();

function include_(name) {
  return Parts.read(name);
}

var GS_V_Util = '6.0.0';
