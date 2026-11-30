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

function include_(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}
