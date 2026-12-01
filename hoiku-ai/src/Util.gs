/**
 * ほいくAI — 共通の道具
 */

/** 利用者にそのまま見せてよいエラー */
function AppError(message, code) {
  this.name = 'AppError';
  this.message = message;
  this.code = code || 'ERROR';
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
  safeJsonForHtml: function (obj) {
    return JSON.stringify(obj).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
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
  }
};

var Props = {
  get: function (k) { return PropertiesService.getScriptProperties().getProperty(k); },
  set: function (k, v) { PropertiesService.getScriptProperties().setProperty(k, v); },
  del: function (k) { PropertiesService.getScriptProperties().deleteProperty(k); }
};

/**
 * 画面の部品（index.html がこの順に読み込むファイル）。
 * tags：ファイルの中で開いて閉じているはずのタグ。mark：最後の行の目印（HOIKU_PARTS.push('名前')）があるはずのもの。
 * soft：タグがこわれていても止めずに知らせるだけのもの
 */
var APP_PARTS = [
  { name: 'styles', tags: ['style'] },
  { name: 'sprite', tags: ['svg'], soft: true }, // 絵だけなので、欠けても止めずに知らせる（あとの HTML はふつうに読める）
  { name: 'js_core', tags: ['script'], mark: true },
  { name: 'js_export', tags: ['style', 'script'], mark: true },
  { name: 'js_home', tags: ['script'], mark: true },
  { name: 'js_editor', tags: ['script'], mark: true },
  { name: 'js_consult', tags: ['script'], mark: true },
  { name: 'js_manage', tags: ['script'], mark: true },
  { name: 'js_admin', tags: ['script'], mark: true }
];

/**
 * 画面の部品を読み込む・確かめる。
 * Apps Script エディタへの貼り付けで最後の行（</script> など）が欠けると、ブラウザは次のファイルまで
 * ひと続きに読んでしまい、関係のない画面まで動かなくなります。開く前に確かめて、どのファイルかを伝えます。
 *  - 止める（fatal）：ファイルがない・読み込めない・タグが閉じていない・中身がない（ページがこわれて、ほかの画面まで巻きこむもの）
 *  - 知らせるだけ（warn）：最後の行の目印がない・2回ある（ブラウザ側の確かめで、実際に動かない画面があれば伝えます）
 */
var Parts = (function () {
  var cache = {};
  function reset() { cache = {}; }
  function read(name) {
    if (!Object.prototype.hasOwnProperty.call(cache, name)) cache[name] = HtmlService.createHtmlOutputFromFile(name).getContent();
    return cache[name];
  }
  function countRe(text, re) { var m = text.match(re); return m ? m.length : 0; }
  function lastRe(text, re) {
    var last = -1, m;
    re.lastIndex = 0;
    while ((m = re.exec(text))) last = m.index;
    return last;
  }
  /** 最後の行の目印（空白や引用符・セミコロンのちがいは気にしない） */
  function markRe(name) {
    return new RegExp('HOIKU_PARTS\\s*\\|\\|\\s*\\[\\s*\\]\\s*\\)\\s*\\.push\\(\\s*([\'"])' + name + '\\1\\s*\\)', 'g');
  }
  /** 1つのファイルの問題（{ level: 'fatal' | 'warn', text } か null） */
  function problemOf(part) {
    var text;
    try { text = String(read(part.name) || ''); } catch (e) {
      var m = String(e && e.message || e);
      if (/No HTML file named|not found|見つかりません/i.test(m)) {
        return { level: 'fatal', text: 'ファイルがありません（Apps Script に「' + part.name + '」という名前の HTML ファイルを作ってください。名前に .html は付けません）' };
      }
      return { level: 'fatal', text: 'ファイルを読み込めませんでした（' + m + '）。配布されたファイルの中身を、最初の行から最後の行まで貼り付け直してください' };
    }
    var lv = part.soft ? 'warn' : 'fatal';
    for (var i = 0; i < part.tags.length; i++) {
      var t = part.tags[i];
      var openRe = new RegExp('<' + t + '(?=[\\s>/])', 'gi'), closeRe = new RegExp('</' + t + '\\s*>', 'gi');
      var open = countRe(text, openRe), close = countRe(text, closeRe);
      if (!open) return { level: lv, text: '中身が入っていないか、ちがうファイルの中身になっています（<' + t + '> がありません）' };
      if (close < open || lastRe(text, closeRe) < lastRe(text, openRe)) {
        return { level: lv, text: '最後まで入っていません（最後の </' + t + '> がありません）' };
      }
    }
    if (part.mark) {
      var marks = countRe(text, markRe(part.name));
      if (marks > 1) return { level: 'warn', text: '中身が2回以上貼り付けられています（1回分にしてください）' };
      if (!marks) return { level: 'warn', text: '最後の行の近くにある目印「HOIKU_PARTS…push(\'' + part.name + '\')」が見つかりません。前の版の中身か、ちがうファイルの中身かもしれません' };
    }
    return null;
  }
  /** すべての部品を確かめる → { fatal: [{name, problem}], warn: [{name, problem}] } */
  function check() {
    var out = { fatal: [], warn: [] };
    APP_PARTS.forEach(function (p) {
      var r = problemOf(p);
      if (r) out[r.level].push({ name: p.name, problem: r.text });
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
  return { reset: reset, read: read, check: check, error: error, scriptNames: scriptNames, problemOf: problemOf };
})();

function include_(name) {
  return Parts.read(name);
}
