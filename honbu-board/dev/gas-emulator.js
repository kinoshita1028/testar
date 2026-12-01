/**
 * gas-emulator.js — Google Apps Script のローカル・エミュレーター（開発・テスト専用）
 *
 * Node（18 以上）とブラウザの両方で動く（isomorphic）。トップレベルで Node の組み込み
 * モジュールを require しない。読み込むと globalThis.GasEmulator と module.exports に公開する。
 *
 *   const env = GasEmulator.createGasEnvironment({ timeZone: 'Asia/Tokyo', webAppUrl: 'http://localhost:8787/' });
 *   env.setActiveUser('director-n01@shinjinsha.jp');
 *   // env.globals を GAS のグローバル（SpreadsheetApp, DriveApp, …）として使う（dev/load-gas.js 参照）
 *
 * 本物の GAS の「ハマりどころ」をできるだけ再現して、サーバー側のバグを手元で見つけるのが目的：
 *  - シートの値の型変換：書式が '@'（書式なしテキスト）でないセルに文字列を書くと、
 *    '2026-12-01' → Date、'12' → 12、'TRUE' → true、'17:00' → Date(1899-12-30 17:00)、'=…' → 数式 に変わる
 *  - getRange の範囲外（既定 1000 行 × 26 列）は例外。行が増えるのは appendRow / insertRows* だけ
 *  - setValues の行数・列数の不一致は例外。1 セル 50,000 文字まで
 *  - CacheService：値は 100KB まで、有効期限は最大 6 時間（21600 秒）
 *  - PropertiesService：値は 9KB まで、合計 500KB まで
 *  - 時刻のトリガーは作成したユーザー（実行ユーザー）ごと、1 ユーザー 20 個まで
 *  - MailApp：1 日の送信上限（既定 1500 宛先）
 *  - LockService：1 スレッドなので tryLock は常に成功（setLockBusy(true) で混雑を再現できる）
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root && (typeof root === 'object' || typeof root === 'function')) root.GasEmulator = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var VERSION = '1.0.0';

  /* ===================================================================
   * 定数（GAS / Google スプレッドシートの上限）
   * =================================================================== */
  var DEFAULT_ROWS = 1000;
  var DEFAULT_COLS = 26;
  var CELL_CHAR_LIMIT = 50000;
  var WORKBOOK_CELL_LIMIT = 10000000;
  var CACHE_VALUE_LIMIT = 100 * 1024;
  var CACHE_KEY_LIMIT = 250;
  var CACHE_MAX_TTL = 21600;
  var CACHE_DEFAULT_TTL = 600;
  var PROP_VALUE_LIMIT = 9 * 1024;
  var PROP_TOTAL_LIMIT = 500 * 1024;
  var MAX_TRIGGERS_PER_USER = 20;
  var DEFAULT_MAIL_QUOTA = 1500;
  var SPREADSHEET_MIME = 'application/vnd.google-apps.spreadsheet';
  var FOLDER_MIME = 'application/vnd.google-apps.folder';

  /* ===================================================================
   * 汎用
   * =================================================================== */

  /** GAS の組み込みサービスが投げる例外（String(e) が "Exception: …" になる） */
  function gasError(msg) {
    var e = new Error(msg);
    e.name = 'Exception';
    return e;
  }

  function javaTypeName(v) {
    if (v === null) return 'null';
    if (v === undefined) return 'undefined';
    if (typeof v === 'string') return 'String';
    if (typeof v === 'number') return 'number';
    if (typeof v === 'boolean') return 'Boolean';
    if (isDate(v)) return 'Date';
    if (Array.isArray(v)) return Array.isArray(v[0]) ? 'Object[][]' : 'Object[]';
    if (typeof v === 'function') return 'Function';
    return 'Object';
  }

  /** 「引数の型がメソッドの定義と合わない」例外（GAS と同じ文言） */
  function sigError(method, args) {
    var names = Array.prototype.map.call(args || [], javaTypeName).join(',');
    return gasError('The parameters (' + names + ") don't match the method signature for " + method + '.');
  }

  function isDate(v) {
    return Object.prototype.toString.call(v) === '[object Date]';
  }

  function isPlainObject(v) {
    if (v === null || typeof v !== 'object' || Array.isArray(v) || isDate(v)) return false;
    var proto = Object.getPrototypeOf(v);
    return proto === null || Object.getPrototypeOf(proto) === null;
  }

  function hasOwn(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k);
  }

  function getCrypto() {
    var g = typeof globalThis !== 'undefined' ? globalThis : null;
    return g && g.crypto && typeof g.crypto.getRandomValues === 'function' ? g.crypto : null;
  }

  var ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

  function randomString(n, chars) {
    chars = chars || ID_CHARS;
    var out = '';
    var c = getCrypto();
    if (c) {
      var buf = new Uint8Array(n);
      c.getRandomValues(buf);
      for (var i = 0; i < n; i++) out += chars.charAt(buf[i] % chars.length);
    } else {
      for (var j = 0; j < n; j++) out += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return out;
  }

  function uuid() {
    var c = getCrypto();
    if (c && typeof c.randomUUID === 'function') {
      try { return c.randomUUID(); } catch (e) { /* 非セキュアコンテキストなど */ }
    }
    var h = randomString(32, '0123456789abcdef').split('');
    h[12] = '4';
    h[16] = '89ab'.charAt(parseInt(h[16], 16) % 4);
    var s = h.join('');
    return s.slice(0, 8) + '-' + s.slice(8, 12) + '-' + s.slice(12, 16) + '-' + s.slice(16, 20) + '-' + s.slice(20);
  }

  function driveId() { return '1' + randomString(32); }
  function sheetsId() { return '1' + randomString(43); }

  /* ---------- UTF-8 ---------- */

  function utf8Encode(str) {
    str = String(str);
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var cp = str.codePointAt(i);
      if (cp > 0xffff) i++;
      if (cp < 0x80) out.push(cp);
      else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
      else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    }
    return Uint8Array.from(out);
  }

  function utf8Decode(bytes) {
    var u8 = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes, function (b) { return b & 255; });
    if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(u8);
    var out = '';
    for (var i = 0; i < u8.length;) {
      var b = u8[i++], cp;
      if (b < 0x80) cp = b;
      else if (b < 0xe0) cp = ((b & 31) << 6) | (u8[i++] & 63);
      else if (b < 0xf0) cp = ((b & 15) << 12) | ((u8[i++] & 63) << 6) | (u8[i++] & 63);
      else cp = ((b & 7) << 18) | ((u8[i++] & 63) << 12) | ((u8[i++] & 63) << 6) | (u8[i++] & 63);
      out += String.fromCodePoint(cp);
    }
    return out;
  }

  /** UTF-8 のバイト数（文字列を作らずに数える） */
  function utf8Length(str) {
    str = String(str);
    var n = 0;
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        var d = str.charCodeAt(i + 1);
        if (d >= 0xdc00 && d <= 0xdfff) { n += 4; i++; } else n += 3;
      } else n += 3;
    }
    return n;
  }

  /** GAS の Byte[]（-128〜127 の数値の配列）→ Uint8Array */
  function toU8(data) {
    if (data instanceof Uint8Array) return new Uint8Array(data);
    var u8 = new Uint8Array(data.length);
    for (var i = 0; i < data.length; i++) {
      var v = Number(data[i]);
      if (!isFinite(v)) throw gasError('Invalid argument: bytes');
      u8[i] = v & 255;
    }
    return u8;
  }

  /** Uint8Array → GAS の Byte[]（符号付き、JS の配列） */
  function toSignedArray(u8) {
    var out = new Array(u8.length);
    for (var i = 0; i < u8.length; i++) out[i] = u8[i] > 127 ? u8[i] - 256 : u8[i];
    return out;
  }

  /* ---------- base64 ---------- */

  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var B64_LOOKUP = (function () {
    var t = new Int16Array(128);
    for (var i = 0; i < 128; i++) t[i] = -1;
    for (var j = 0; j < B64.length; j++) t[B64.charCodeAt(j)] = j;
    return t;
  })();

  function b64Encode(u8, webSafe) {
    var parts = [];
    var chunk = '';
    var i = 0, n;
    for (; i + 2 < u8.length; i += 3) {
      n = (u8[i] << 16) | (u8[i + 1] << 8) | u8[i + 2];
      chunk += B64.charAt((n >>> 18) & 63) + B64.charAt((n >>> 12) & 63) + B64.charAt((n >>> 6) & 63) + B64.charAt(n & 63);
      if (chunk.length >= 8192) { parts.push(chunk); chunk = ''; }
    }
    var rem = u8.length - i;
    if (rem === 1) {
      n = u8[i] << 16;
      chunk += B64.charAt((n >>> 18) & 63) + B64.charAt((n >>> 12) & 63) + '==';
    } else if (rem === 2) {
      n = (u8[i] << 16) | (u8[i + 1] << 8);
      chunk += B64.charAt((n >>> 18) & 63) + B64.charAt((n >>> 12) & 63) + B64.charAt((n >>> 6) & 63) + '=';
    }
    parts.push(chunk);
    var out = parts.join('');
    return webSafe ? out.replace(/\+/g, '-').replace(/\//g, '_') : out;
  }

  function b64Decode(str, webSafe) {
    var s = String(str).replace(/[\r\n\t ]+/g, '');
    if (webSafe) s = s.replace(/-/g, '+').replace(/_/g, '/');
    if (!/^[A-Za-z0-9+\/]*={0,2}$/.test(s)) throw gasError('Could not decode string.');
    s = s.replace(/=+$/, '');
    if (s.length % 4 === 1) throw gasError('Could not decode string.');
    var outLen = Math.floor(s.length * 3 / 4);
    var u8 = new Uint8Array(outLen);
    var o = 0, buf = 0, bits = 0;
    for (var i = 0; i < s.length; i++) {
      buf = (buf << 6) | B64_LOOKUP[s.charCodeAt(i)];
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        u8[o++] = (buf >> bits) & 255;
      }
    }
    return u8;
  }

  /* ---------- SHA-256（ブラウザでも computeDigest / HMAC を使えるように） ---------- */

  var SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function sha256(u8) {
    var len = u8.length;
    var withPad = ((len + 9 + 63) >> 6) << 6;
    var m = new Uint8Array(withPad);
    m.set(u8);
    m[len] = 0x80;
    var bitLen = len * 8;
    m[withPad - 4] = (bitLen >>> 24) & 255;
    m[withPad - 3] = (bitLen >>> 16) & 255;
    m[withPad - 2] = (bitLen >>> 8) & 255;
    m[withPad - 1] = bitLen & 255;
    m[withPad - 5] = Math.floor(len / 0x20000000) & 255;
    var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var w = new Int32Array(64);
    for (var off = 0; off < withPad; off += 64) {
      for (var i = 0; i < 16; i++) {
        w[i] = (m[off + i * 4] << 24) | (m[off + i * 4 + 1] << 16) | (m[off + i * 4 + 2] << 8) | m[off + i * 4 + 3];
      }
      for (i = 16; i < 64; i++) {
        var a0 = w[i - 15], a1 = w[i - 2];
        var s0 = ((a0 >>> 7) | (a0 << 25)) ^ ((a0 >>> 18) | (a0 << 14)) ^ (a0 >>> 3);
        var s1 = ((a1 >>> 17) | (a1 << 15)) ^ ((a1 >>> 19) | (a1 << 13)) ^ (a1 >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (i = 0; i < 64; i++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var ch = (e & f) ^ (~e & g);
        var t1 = (hh + S1 + ch + SHA256_K[i] + w[i]) | 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) | 0;
        hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
      h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
    }
    var out = new Uint8Array(32);
    for (i = 0; i < 8; i++) {
      out[i * 4] = (h[i] >>> 24) & 255; out[i * 4 + 1] = (h[i] >>> 16) & 255;
      out[i * 4 + 2] = (h[i] >>> 8) & 255; out[i * 4 + 3] = h[i] & 255;
    }
    return out;
  }

  function hmacSha256(keyU8, msgU8) {
    var key = keyU8.length > 64 ? sha256(keyU8) : keyU8;
    var k = new Uint8Array(64);
    k.set(key);
    var ipad = new Uint8Array(64 + msgU8.length), opad = new Uint8Array(64 + 32);
    for (var i = 0; i < 64; i++) { ipad[i] = k[i] ^ 0x36; opad[i] = k[i] ^ 0x5c; }
    ipad.set(msgU8, 64);
    opad.set(sha256(ipad), 64);
    return sha256(opad);
  }

  /** Node の crypto があれば使う（トップレベルでは require しない） */
  function nodeCrypto() {
    try {
      if (typeof process === 'object' && process && process.versions && process.versions.node && typeof require === 'function') {
        return require('crypto');
      }
    } catch (e) { /* ブラウザ */ }
    return null;
  }

  /* ===================================================================
   * タイムゾーン・日付書式（Intl で正しく計算する）
   * =================================================================== */

  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  var dtfCache = Object.create(null);
  var tzValidCache = Object.create(null);

  function getDtf(tz) {
    var f = dtfCache[tz];
    if (!f) {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23', era: 'short', year: 'numeric', month: 'numeric', day: 'numeric',
        hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short'
      });
      dtfCache[tz] = f;
    }
    return f;
  }

  function isValidIanaTz(tz) {
    if (hasOwn(tzValidCache, tz)) return tzValidCache[tz];
    var ok = false;
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); ok = true; } catch (e) { ok = false; }
    tzValidCache[tz] = ok;
    return ok;
  }

  /**
   * GAS（Java）のタイムゾーン ID を解決する。
   * Java は未知の ID を黙って GMT として扱うので、それに合わせる（unknown フラグを立てる）。
   */
  function resolveTz(tz) {
    var s = String(tz === null || tz === undefined ? '' : tz).trim();
    var m = /^(?:GMT|UTC)([+-])(\d{1,2})(?::?(\d{2}))?$/i.exec(s);
    if (m) return { fixed: (m[1] === '-' ? -1 : 1) * (parseInt(m[2], 10) * 60 + parseInt(m[3] || '0', 10)), id: s };
    if (/^(GMT|UTC|Z|Etc\/UTC|Etc\/GMT)$/i.test(s)) return { fixed: 0, id: 'GMT' };
    if (s === 'JST') return { iana: 'Asia/Tokyo', id: 'JST' };
    if (s && isValidIanaTz(s)) return { iana: s, id: s };
    return { fixed: 0, id: 'GMT', unknown: true };
  }

  function utcMs(y, mo, d, h, mi, s, ms) {
    var dt = new Date(0);
    dt.setUTCFullYear(y, mo - 1, d);
    dt.setUTCHours(h || 0, mi || 0, s || 0, ms || 0);
    return dt.getTime();
  }

  /** 指定タイムゾーンでの日時の各部分とオフセット（分） */
  function zonedParts(ms, tzr) {
    var millis = ((ms % 1000) + 1000) % 1000;
    if (tzr.fixed !== undefined) {
      var d = new Date(ms + tzr.fixed * 60000);
      return {
        year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(),
        minute: d.getUTCMinutes(), second: d.getUTCSeconds(), millis: millis, weekday: d.getUTCDay(), offset: tzr.fixed
      };
    }
    var parts = getDtf(tzr.iana).formatToParts(new Date(ms));
    var o = {};
    for (var i = 0; i < parts.length; i++) o[parts[i].type] = parts[i].value;
    var year = parseInt(o.year, 10);
    if (o.era && /^B/i.test(o.era)) year = 1 - year;
    var hour = parseInt(o.hour, 10);
    if (hour === 24) hour = 0;
    var res = {
      year: year, month: parseInt(o.month, 10), day: parseInt(o.day, 10), hour: hour,
      minute: parseInt(o.minute, 10), second: parseInt(o.second, 10), millis: millis, weekday: WD[o.weekday]
    };
    res.offset = Math.round((utcMs(res.year, res.month, res.day, res.hour, res.minute, res.second, 0) - (ms - millis)) / 60000);
    return res;
  }

  /** タイムゾーンの壁時計時刻 → エポックミリ秒 */
  function zonedToMs(y, mo, d, h, mi, s, tzr) {
    var guess = utcMs(y, mo, d, h, mi, s, 0);
    var off = zonedParts(guess, tzr).offset;
    var t = guess - off * 60000;
    var off2 = zonedParts(t, tzr).offset;
    if (off2 !== off) t = guess - off2 * 60000;
    return t;
  }

  function pad(n, w) {
    var neg = n < 0;
    var s = String(Math.abs(n));
    while (s.length < w) s = '0' + s;
    return (neg ? '-' : '') + s;
  }

  function dayOfYear(p) {
    return Math.round((utcMs(p.year, p.month, p.day) - utcMs(p.year, 1, 1)) / 86400000) + 1;
  }

  function tzShortName(tzr, p, long) {
    if (tzr.iana === 'Asia/Tokyo') return long ? 'Japan Standard Time' : 'JST';
    if (tzr.fixed !== undefined) {
      if (tzr.fixed === 0) return long ? 'Greenwich Mean Time' : 'GMT';
      var a = Math.abs(tzr.fixed);
      return 'GMT' + (tzr.fixed < 0 ? '-' : '+') + pad(Math.floor(a / 60), 2) + ':' + pad(a % 60, 2);
    }
    try {
      var f = new Intl.DateTimeFormat('en-US', { timeZone: tzr.iana, timeZoneName: long ? 'long' : 'short' });
      var parts = f.formatToParts(new Date(utcMs(p.year, p.month, p.day, p.hour, p.minute, p.second) - p.offset * 60000));
      for (var i = 0; i < parts.length; i++) if (parts[i].type === 'timeZoneName') return parts[i].value;
    } catch (e) { /* 無視 */ }
    return tzr.id;
  }

  function offsetString(off, colon, hoursOnly) {
    var sign = off < 0 ? '-' : '+';
    var a = Math.abs(off);
    var hh = pad(Math.floor(a / 60), 2), mm = pad(a % 60, 2);
    if (hoursOnly) return sign + hh;
    return sign + hh + (colon ? ':' : '') + mm;
  }

  function formatField(ch, n, p, tzr) {
    switch (ch) {
      case 'G': return p.year > 0 ? 'AD' : 'BC';
      case 'y':
      case 'Y':
        if (n === 2) return pad(((p.year % 100) + 100) % 100, 2);
        return pad(p.year, n);
      case 'M':
      case 'L':
        if (n >= 4) return MONTHS[p.month - 1];
        if (n === 3) return MONTHS[p.month - 1].slice(0, 3);
        return pad(p.month, n);
      case 'd': return pad(p.day, n);
      case 'D': return pad(dayOfYear(p), n);
      case 'E': return n >= 4 ? DAYS[p.weekday] : DAYS[p.weekday].slice(0, 3);
      case 'u': return pad(p.weekday === 0 ? 7 : p.weekday, n);
      case 'F': return pad(Math.floor((p.day - 1) / 7) + 1, n);
      case 'w': {
        var jan1 = new Date(utcMs(p.year, 1, 1)).getUTCDay();
        return pad(Math.floor((dayOfYear(p) - 1 + jan1) / 7) + 1, n);
      }
      case 'W': {
        var first = new Date(utcMs(p.year, p.month, 1)).getUTCDay();
        return pad(Math.floor((p.day - 1 + first) / 7) + 1, n);
      }
      case 'a': return p.hour < 12 ? 'AM' : 'PM';
      case 'H': return pad(p.hour, n);
      case 'k': return pad(p.hour === 0 ? 24 : p.hour, n);
      case 'K': return pad(p.hour % 12, n);
      case 'h': return pad(p.hour % 12 === 0 ? 12 : p.hour % 12, n);
      case 'm': return pad(p.minute, n);
      case 's': return pad(p.second, n);
      case 'S': return pad(p.millis, n);
      case 'z': return tzShortName(tzr, p, n >= 4);
      case 'Z': return offsetString(p.offset, false, false);
      case 'X':
        if (p.offset === 0) return 'Z';
        return n === 1 ? offsetString(p.offset, false, true) : n === 2 ? offsetString(p.offset, false, false) : offsetString(p.offset, true, false);
      default:
        throw gasError("Illegal pattern character '" + ch + "'");
    }
  }

  /** Java の SimpleDateFormat 互換の書式化（GAS の Utilities.formatDate と同じ） */
  function formatDateImpl(ms, tz, pattern) {
    var tzr = typeof tz === 'object' && tz ? tz : resolveTz(tz);
    var p = zonedParts(ms, tzr);
    var out = '';
    var i = 0;
    while (i < pattern.length) {
      var ch = pattern.charAt(i);
      if (ch === "'") {
        if (pattern.charAt(i + 1) === "'") { out += "'"; i += 2; continue; }
        var j = i + 1, lit = '';
        while (j < pattern.length) {
          if (pattern.charAt(j) === "'") {
            if (pattern.charAt(j + 1) === "'") { lit += "'"; j += 2; continue; }
            break;
          }
          lit += pattern.charAt(j);
          j++;
        }
        if (j >= pattern.length) throw gasError('Unterminated quote');
        out += lit;
        i = j + 1;
        continue;
      }
      if (/[A-Za-z]/.test(ch)) {
        var n = 1;
        while (pattern.charAt(i + n) === ch) n++;
        out += formatField(ch, n, p, tzr);
        i += n;
        continue;
      }
      out += ch;
      i++;
    }
    return out;
  }

  /** Utilities.parseDate の簡易版（y M d H h m s S a と区切り文字・引用） */
  function parseDateImpl(str, tz, pattern) {
    var tzr = resolveTz(tz);
    var re = '^';
    var groups = [];
    var i = 0;
    while (i < pattern.length) {
      var ch = pattern.charAt(i);
      if (ch === "'") {
        var j = i + 1, lit = '';
        while (j < pattern.length && pattern.charAt(j) !== "'") { lit += pattern.charAt(j); j++; }
        re += lit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        i = j + 1;
        continue;
      }
      if (/[A-Za-z]/.test(ch)) {
        var n = 1;
        while (pattern.charAt(i + n) === ch) n++;
        if ('yMdHhmsSak'.indexOf(ch) < 0) throw gasError("Illegal pattern character '" + ch + "'");
        if (ch === 'M' && n >= 3) {
          re += '([A-Za-z]+)';
        } else if (ch === 'a') {
          re += '(AM|PM|am|pm)';
        } else {
          re += '(\\d{1,' + Math.max(n, ch === 'y' ? 4 : ch === 'S' ? 3 : 2) + '})';
        }
        groups.push(ch);
        i += n;
        continue;
      }
      re += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      i++;
    }
    var m = new RegExp(re).exec(String(str).trim());
    if (!m) throw gasError('Unparseable date: "' + str + '"');
    var v = { y: 1970, M: 1, d: 1, H: 0, m: 0, s: 0, S: 0, pm: null };
    groups.forEach(function (g, k) {
      var raw = m[k + 1];
      if (g === 'M' && !/^\d+$/.test(raw)) {
        var idx = MONTHS.findIndex(function (x) { return x.toLowerCase().indexOf(raw.toLowerCase()) === 0; });
        if (idx < 0) throw gasError('Unparseable date: "' + str + '"');
        v.M = idx + 1;
      } else if (g === 'a') v.pm = /pm/i.test(raw);
      else if (g === 'h' || g === 'k') v.H = parseInt(raw, 10);
      else v[g] = parseInt(raw, 10);
    });
    if (v.pm !== null) v.H = (v.H % 12) + (v.pm ? 12 : 0);
    if (v.y < 100 && /yy(?!y)/.test(pattern)) v.y += 2000;
    return new Date(zonedToMs(v.y, v.M, v.d, v.H, v.m, v.s, tzr) + v.S);
  }

  /* ===================================================================
   * Blob
   * =================================================================== */

  function GasBlob(u8, contentType, name) {
    this._b = u8 || new Uint8Array(0);
    this._type = contentType || null;
    this._name = name || null;
  }
  GasBlob.prototype.getBytes = function () { return toSignedArray(this._b); };
  GasBlob.prototype.setBytes = function (data) { this._b = toU8(data); return this; };
  GasBlob.prototype.getDataAsString = function () { return utf8Decode(this._b); };
  GasBlob.prototype.setDataFromString = function (s) { this._b = utf8Encode(String(s)); return this; };
  GasBlob.prototype.getContentType = function () { return this._type; };
  GasBlob.prototype.setContentType = function (t) { this._type = t === null || t === undefined ? null : String(t); return this; };
  GasBlob.prototype.setContentTypeFromExtension = function () {
    var ext = (/\.([A-Za-z0-9]+)$/.exec(this._name || '') || [])[1];
    var map = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', txt: 'text/plain', csv: 'text/csv', html: 'text/html', json: 'application/json' };
    this._type = ext && map[ext.toLowerCase()] ? map[ext.toLowerCase()] : this._type;
    return this;
  };
  GasBlob.prototype.getName = function () { return this._name; };
  GasBlob.prototype.setName = function (n) { this._name = n === null || n === undefined ? null : String(n); return this; };
  GasBlob.prototype.copyBlob = function () { return new GasBlob(new Uint8Array(this._b), this._type, this._name); };
  GasBlob.prototype.getBlob = function () { return this; };
  GasBlob.prototype.getAllBlobs = function () { return [this]; };
  GasBlob.prototype.isGoogleType = function () { return false; };
  GasBlob.prototype.getAs = function (type) {
    if (type === this._type) return this.copyBlob();
    throw gasError('Converting from ' + this._type + ' to ' + type + ' is not supported.');
  };
  GasBlob.prototype.toString = function () { return 'Blob'; };

  function makeBlob(data, contentType, name) {
    var u8;
    if (data === undefined || data === null) u8 = new Uint8Array(0);
    else if (typeof data === 'string') u8 = utf8Encode(data);
    else if (data instanceof GasBlob) u8 = new Uint8Array(data._b);
    else if (data instanceof Uint8Array || Array.isArray(data)) u8 = toU8(data);
    else throw sigError('Utilities.newBlob', arguments);
    return new GasBlob(u8, contentType, name);
  }

  /** Byte[] / 文字列 / Blob → Uint8Array */
  function bytesOf(data, method, args) {
    if (typeof data === 'string') return utf8Encode(data);
    if (data instanceof GasBlob) return new Uint8Array(data._b);
    if (data instanceof Uint8Array || Array.isArray(data)) return toU8(data);
    throw sigError(method, args);
  }

  /* ===================================================================
   * 反復子（DriveApp の FileIterator / FolderIterator）
   * =================================================================== */

  function makeIterator(list) {
    var i = 0;
    return {
      hasNext: function () { return i < list.length; },
      next: function () {
        if (i >= list.length) throw gasError('Cannot retrieve the next object: iterator has reached the end.');
        return list[i++];
      },
      getContinuationToken: function () { return 'tok_' + i; }
    };
  }

  /* ===================================================================
   * Proxy でどんなメソッドも自分を返す（書式設定・入力規則ビルダーなどの no-op チェーン）
   * =================================================================== */

  function chainStub(name, finals) {
    finals = finals || {};
    var target = function () {};
    var proxy = new Proxy(target, {
      get: function (t, prop) {
        if (prop === 'toString') return function () { return name; };
        if (typeof prop === 'symbol' || prop === 'then') return undefined;
        if (hasOwn(finals, prop)) return finals[prop];
        return function () { return proxy; };
      }
    });
    return proxy;
  }

  /* ===================================================================
   * スプレッドシート
   * =================================================================== */

  /** セル内部表現：日付 */
  function DateCell(ms) { this.ms = ms; }
  /** セル内部表現：数式（結果は評価しない） */
  function FormulaCell(f) { this.f = f; }

  function colToNum(letters) {
    var n = 0;
    for (var i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
    return n;
  }

  function numToCol(n) {
    var s = '';
    while (n > 0) {
      var m = (n - 1) % 26;
      s = String.fromCharCode(65 + m) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function isTextFormat(f) {
    return f === '@';
  }

  function daysInMonth(y, m) {
    return new Date(utcMs(y, m + 1, 0)).getUTCDate();
  }

  /** 「Java の toString」風の文字列（オブジェクトをそのままセルに書いたときの GAS の挙動） */
  function javaString(v) {
    if (v === null || v === undefined) return 'null';
    if (typeof v === 'number') return Math.floor(v) === v && isFinite(v) ? v + '.0' : String(v);
    if (Array.isArray(v)) return '[' + v.map(javaString).join(', ') + ']';
    if (isDate(v)) return v.toString();
    if (typeof v === 'object') return '{' + Object.keys(v).map(function (k) { return k + '=' + javaString(v[k]); }).join(', ') + '}';
    return String(v);
  }

  function Spreadsheets(env) {
    this.env = env;
    this.byId = Object.create(null);
    this.sheetSeq = 1000;
  }

  /* ---------------- Spreadsheet ---------------- */

  function Spreadsheet(env, id, name, rows, cols) {
    this._env = env;
    this._id = id;
    this._name = name;
    this._sheets = [];
    this._editors = [];
    this._viewers = [];
    this._tz = env.timeZone;
    this._sheetSeq = 0;
    this._insertSheetModel('シート1', 0, rows || DEFAULT_ROWS, cols || DEFAULT_COLS);
  }

  Spreadsheet.prototype._insertSheetModel = function (name, index, rows, cols) {
    this._checkCellLimit(rows * cols);
    var sh = new Sheet(this._env, this, name, rows, cols, this._sheetSeq === 0 ? 0 : 100000 + Math.floor(Math.random() * 2000000000));
    this._sheetSeq++;
    if (index === undefined || index === null || index > this._sheets.length) index = this._sheets.length;
    this._sheets.splice(index, 0, sh);
    return sh;
  };
  Spreadsheet.prototype._cellCount = function () {
    var n = 0;
    for (var i = 0; i < this._sheets.length; i++) n += this._sheets[i]._nRows * this._sheets[i]._nCols;
    return n;
  };
  Spreadsheet.prototype._checkCellLimit = function (adding) {
    if (this._sheets && this._cellCount() + adding > WORKBOOK_CELL_LIMIT) {
      throw gasError('This action would increase the number of cells in the workbook above the limit of 10000000 cells.');
    }
  };
  Spreadsheet.prototype._noteWrite = function (sheetName, op) {
    this._env._noteSheetWrite(this._id, sheetName, op);
  };
  Spreadsheet.prototype.getId = function () { return this._id; };
  Spreadsheet.prototype.getName = function () { return this._name; };
  Spreadsheet.prototype.rename = function (n) { this._name = String(n); return this; };
  Spreadsheet.prototype.setName = Spreadsheet.prototype.rename;
  Spreadsheet.prototype.getUrl = function () { return 'https://docs.google.com/spreadsheets/d/' + this._id + '/edit'; };
  Spreadsheet.prototype.getSheets = function () { return this._sheets.slice(); };
  Spreadsheet.prototype.getNumSheets = function () { return this._sheets.length; };
  Spreadsheet.prototype.getSheetByName = function (name) {
    for (var i = 0; i < this._sheets.length; i++) if (this._sheets[i]._name === name) return this._sheets[i];
    return null;
  };
  Spreadsheet.prototype.getSheetById = function (id) {
    for (var i = 0; i < this._sheets.length; i++) if (this._sheets[i]._sheetId === id) return this._sheets[i];
    return null;
  };
  Spreadsheet.prototype.insertSheet = function (a, b) {
    var name = null, index = null;
    if (typeof a === 'string') { name = a; if (typeof b === 'number') index = b; }
    else if (typeof a === 'number') index = a;
    else if (a !== undefined && a !== null && typeof a !== 'object') throw sigError('SpreadsheetApp.Spreadsheet.insertSheet', arguments);
    if (name === null) {
      var k = this._sheets.length + 1;
      while (this.getSheetByName('シート' + k)) k++;
      name = 'シート' + k;
    }
    if (!name.trim()) throw gasError('Sheet name cannot be empty.');
    if (this.getSheetByName(name)) throw gasError('A sheet with the name "' + name + '" already exists. Please enter another name.');
    this._noteWrite(name, 'insertSheet');
    return this._insertSheetModel(name, index, DEFAULT_ROWS, DEFAULT_COLS);
  };
  Spreadsheet.prototype.deleteSheet = function (sheet) {
    var i = this._sheets.indexOf(sheet);
    if (i < 0) throw gasError('Sheet not found');
    if (this._sheets.length <= 1) throw gasError("You can't remove all the sheets in a document.");
    this._noteWrite(sheet._name, 'deleteSheet');
    this._sheets.splice(i, 1);
  };
  Spreadsheet.prototype.getActiveSheet = function () { return this._sheets[0] || null; };
  Spreadsheet.prototype.setActiveSheet = function (sh) {
    var i = this._sheets.indexOf(sh);
    if (i > 0) { this._sheets.splice(i, 1); this._sheets.unshift(sh); }
    return sh;
  };
  Spreadsheet.prototype.getRange = function (a1) {
    if (typeof a1 !== 'string') throw sigError('SpreadsheetApp.Spreadsheet.getRange', arguments);
    var idx = a1.lastIndexOf('!');
    var sheet = this._sheets[0];
    var ref = a1;
    if (idx >= 0) {
      var sname = a1.slice(0, idx).replace(/^'(.*)'$/, '$1').replace(/''/g, "'");
      sheet = this.getSheetByName(sname);
      if (!sheet) throw gasError('Range not found');
      ref = a1.slice(idx + 1);
    }
    return sheet.getRange(ref);
  };
  Spreadsheet.prototype.getRangeByName = function () { return null; };
  Spreadsheet.prototype.getDataRange = function () { return this._sheets[0].getDataRange(); };
  Spreadsheet.prototype.getSpreadsheetTimeZone = function () { return this._tz; };
  Spreadsheet.prototype.setSpreadsheetTimeZone = function (tz) { this._tz = String(tz); };
  Spreadsheet.prototype.getSpreadsheetLocale = function () { return 'ja_JP'; };
  Spreadsheet.prototype.setSpreadsheetLocale = function () {};
  Spreadsheet.prototype.addEditor = function (e) {
    var email = userEmailArg(e, 'SpreadsheetApp.Spreadsheet.addEditor', arguments);
    if (this._editors.indexOf(email) < 0) this._editors.push(email);
    return this;
  };
  Spreadsheet.prototype.addEditors = function (list) {
    if (!Array.isArray(list)) throw sigError('SpreadsheetApp.Spreadsheet.addEditors', arguments);
    var self = this;
    list.forEach(function (e) { self.addEditor(e); });
    return this;
  };
  Spreadsheet.prototype.removeEditor = function (e) {
    var email = userEmailArg(e, 'SpreadsheetApp.Spreadsheet.removeEditor', arguments);
    this._editors = this._editors.filter(function (x) { return x !== email; });
    return this;
  };
  Spreadsheet.prototype.getEditors = function () { return this._editors.map(makeUser); };
  Spreadsheet.prototype.addViewer = function (e) {
    var email = userEmailArg(e, 'SpreadsheetApp.Spreadsheet.addViewer', arguments);
    if (this._viewers.indexOf(email) < 0) this._viewers.push(email);
    return this;
  };
  Spreadsheet.prototype.addViewers = function (list) {
    var self = this;
    (list || []).forEach(function (e) { self.addViewer(e); });
    return this;
  };
  Spreadsheet.prototype.getViewers = function () { return this._viewers.map(makeUser); };
  Spreadsheet.prototype.getOwner = function () { return makeUser(this._env._driveOwnerOf(this._id)); };
  Spreadsheet.prototype.toast = function () {};
  Spreadsheet.prototype.getFormUrl = function () { return null; };
  Spreadsheet.prototype.toString = function () { return 'Spreadsheet'; };

  /* ---------------- Sheet ---------------- */

  function Sheet(env, ss, name, rows, cols, sheetId) {
    this._env = env;
    this._ss = ss;
    this._name = name;
    this._sheetId = sheetId;
    this._nRows = rows;
    this._nCols = cols;
    this._rows = new Array(rows);
    for (var i = 0; i < rows; i++) this._rows[i] = null;
    this._frozenRows = 0;
    this._frozenCols = 0;
    this._colWidths = {};
    this._hidden = false;
  }

  /** 行オブジェクト（v: 値, f: 表示形式, w: 太字） */
  Sheet.prototype._row = function (r0, create) {
    var o = this._rows[r0];
    if (!o && create) { o = { v: [], f: [], w: [] }; this._rows[r0] = o; }
    return o;
  };
  Sheet.prototype._get = function (r0, c0) {
    var o = this._rows[r0];
    return o ? o.v[c0] : undefined;
  };
  Sheet.prototype._fmt = function (r0, c0) {
    var o = this._rows[r0];
    return o ? o.f[c0] : undefined;
  };
  Sheet.prototype._noteWrite = function (op) { this._ss._noteWrite(this._name, op); };
  Sheet.prototype._tzr = function () { return resolveTz(this._ss._tz); };

  /** ユーザーが入力したのと同じように値を変換する（書式 '@' 以外のセル） */
  Sheet.prototype._coerce = function (value, fmt) {
    if (value === null || value === undefined) return undefined;
    if (isDate(value)) {
      var t = value.getTime();
      if (!isFinite(t)) {
        this._env._warn('シートに Invalid Date が書き込まれました（空のセルになります）。');
        return undefined;
      }
      return new DateCell(t);
    }
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return isFinite(value) ? value : '#NUM!';
    if (typeof value === 'string') {
      if (value.length > CELL_CHAR_LIMIT) {
        throw gasError('Your input contains more than the maximum of ' + CELL_CHAR_LIMIT + ' characters in a single cell.');
      }
      if (value === '') return undefined;
      if (isTextFormat(fmt)) return value;
      if (value.charAt(0) === "'") return value.length > 1 ? value.slice(1) : undefined;
      if (value.charAt(0) === '=' && value.length > 1) {
        this._env._warn('「=」で始まる文字列が数式として保存されました（' + this._name + '）: ' + value.slice(0, 60));
        return new FormulaCell(value);
      }
      var parsed = parseUserEntered(value, this._tzr());
      if (parsed !== null) return parsed;
      // 「- 未提出」「+α」のように + / - で始まる文字は数式として解釈され、エラー（#ERROR!）になる
      if (/^[+-]./.test(value)) {
        this._env._warn('「+」「-」で始まる文字列が数式として解釈されました（' + this._name + '）: ' + value.slice(0, 60));
        return new FormulaCell(value);
      }
      return value;
    }
    if (typeof value === 'function') return undefined;
    var s = javaString(value);
    this._env._warn('シートにオブジェクト／配列がそのまま書き込まれました（JSON.stringify し忘れ？）: ' + s.slice(0, 80));
    if (s.length > CELL_CHAR_LIMIT) {
      throw gasError('Your input contains more than the maximum of ' + CELL_CHAR_LIMIT + ' characters in a single cell.');
    }
    return s;
  };

  /** 内部表現 → getValues() で返す値 */
  function cellOut(v) {
    if (v === undefined || v === null) return '';
    if (v instanceof DateCell) return new Date(v.ms);
    if (v instanceof FormulaCell) return '#ERROR!';
    return v;
  }

  function cellDisplay(v, tzr) {
    if (v === undefined || v === null) return '';
    if (v instanceof DateCell) {
      var p = zonedParts(v.ms, tzr);
      if (p.year === 1899 && p.month === 12 && p.day === 30) return formatDateImpl(v.ms, tzr, 'H:mm:ss');
      if (p.hour === 0 && p.minute === 0 && p.second === 0) return formatDateImpl(v.ms, tzr, 'yyyy/MM/dd');
      return formatDateImpl(v.ms, tzr, 'yyyy/MM/dd H:mm:ss');
    }
    if (v instanceof FormulaCell) return '#ERROR!';
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    return String(v);
  }

  /**
   * スプレッドシート（日本語ロケール）が文字列をどう解釈するか。null は「文字列のまま」。
   */
  function parseUserEntered(raw, tzr) {
    var s = raw.trim();
    if (!s) return null;
    if (/^(true|false)$/i.test(s)) return s.toLowerCase() === 'true';
    // 数値（桁区切り・指数・符号つき）
    if (/^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(s) || /^[+-]?\.\d+$/.test(s)) {
      var num = Number(s.replace(/,/g, ''));
      if (isFinite(num)) return num;
    }
    // パーセント
    var pm = /^([+-]?\d+(?:\.\d+)?)%$/.exec(s);
    if (pm) return Number(pm[1]) / 100;
    // 日付（年が先頭）・日時
    var m = /^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s) ||
      /^(\d{4})年(\d{1,2})月(\d{1,2})日(?:\s*(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
    if (m) {
      var y = +m[1], mo = +m[2], d = +m[3];
      var h = m[4] ? +m[4] : 0, mi = m[5] ? +m[5] : 0, sec = m[6] ? +m[6] : 0;
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo) && h < 24 && mi < 60 && sec < 60) {
        return new DateCell(zonedToMs(y, mo, d, h, mi, sec, tzr));
      }
      return null;
    }
    // 月/日（今年として解釈）
    var md = /^(\d{1,2})\/(\d{1,2})$/.exec(s);
    if (md) {
      var yy = zonedParts(Date.now(), tzr).year;
      if (+md[1] >= 1 && +md[1] <= 12 && +md[2] >= 1 && +md[2] <= daysInMonth(yy, +md[1])) {
        return new DateCell(zonedToMs(yy, +md[1], +md[2], 0, 0, 0, tzr));
      }
      return null;
    }
    // 時刻のみ → 1899-12-30 の日時
    var tm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
    if (tm && +tm[1] < 24 && +tm[2] < 60 && (!tm[3] || +tm[3] < 60)) {
      return new DateCell(zonedToMs(1899, 12, 30, +tm[1], +tm[2], tm[3] ? +tm[3] : 0, tzr));
    }
    return null;
  }

  Sheet.prototype._lastRow = function () {
    for (var r = this._nRows - 1; r >= 0; r--) {
      var o = this._rows[r];
      if (!o) continue;
      for (var c = 0; c < o.v.length; c++) if (o.v[c] !== undefined) return r + 1;
    }
    return 0;
  };
  Sheet.prototype._lastCol = function () {
    var max = 0;
    for (var r = 0; r < this._nRows; r++) {
      var o = this._rows[r];
      if (!o) continue;
      for (var c = o.v.length - 1; c >= max; c--) {
        if (o.v[c] !== undefined) { max = c + 1; break; }
      }
    }
    return max;
  };

  function toInt(v) {
    return v < 0 ? Math.ceil(v) : Math.floor(v);
  }

  Sheet.prototype._checkBounds = function (r, c, nr, nc) {
    if (r < 1) throw gasError('The starting row of the range is too small.');
    if (c < 1) throw gasError('The starting column of the range is too small.');
    if (nr < 1) throw gasError('The number of rows in the range must be at least 1.');
    if (nc < 1) throw gasError('The number of columns in the range must be at least 1.');
    if (r + nr - 1 > this._nRows || c + nc - 1 > this._nCols) {
      throw gasError('The coordinates of the range are outside the dimensions of the sheet.');
    }
  };

  Sheet.prototype._parseA1 = function (a1) {
    var s = String(a1).replace(/\$/g, '').trim().toUpperCase();
    var parts = s.split(':');
    if (!s || parts.length > 2) throw gasError('Range not found');
    function ref(p) {
      var m = /^([A-Z]*)(\d*)$/.exec(p);
      if (!m || (!m[1] && !m[2])) throw gasError('Range not found');
      return { col: m[1] ? colToNum(m[1]) : null, row: m[2] ? parseInt(m[2], 10) : null };
    }
    var a = ref(parts[0]);
    var b = parts.length === 2 ? ref(parts[1]) : a;
    if (parts.length === 1 && (a.col === null || a.row === null)) throw gasError('Range not found');
    var r1 = a.row === null ? 1 : a.row, c1 = a.col === null ? 1 : a.col;
    var r2 = b.row === null ? this._nRows : b.row, c2 = b.col === null ? this._nCols : b.col;
    if (a.row === null && b.row !== null) r1 = 1;
    var rr = Math.min(r1, r2), cc = Math.min(c1, c2);
    return [rr, cc, Math.abs(r2 - r1) + 1, Math.abs(c2 - c1) + 1];
  };

  Sheet.prototype.getRange = function (a, b, c, d) {
    var r, col, nr = 1, nc = 1;
    if (arguments.length === 1 && typeof a === 'string') {
      var p = this._parseA1(a);
      r = p[0]; col = p[1]; nr = p[2]; nc = p[3];
    } else {
      for (var i = 0; i < arguments.length; i++) {
        if (typeof arguments[i] !== 'number' || isNaN(arguments[i])) throw sigError('SpreadsheetApp.Sheet.getRange', arguments);
      }
      if (arguments.length < 2 || arguments.length > 4) throw sigError('SpreadsheetApp.Sheet.getRange', arguments);
      r = toInt(a); col = toInt(b);
      if (arguments.length >= 3) nr = toInt(c);
      if (arguments.length >= 4) nc = toInt(d);
    }
    this._checkBounds(r, col, nr, nc);
    return new Range(this, r, col, nr, nc);
  };
  Sheet.prototype.getRangeList = function (list) {
    var self = this;
    var ranges = (list || []).map(function (a1) { return self.getRange(a1); });
    return chainStub('RangeList', { getRanges: function () { return ranges; } });
  };
  Sheet.prototype.getDataRange = function () {
    return new Range(this, 1, 1, Math.max(this._lastRow(), 1), Math.max(this._lastCol(), 1));
  };
  Sheet.prototype.getSheetValues = function (r, c, nr, nc) {
    if (nr === -1) nr = this._lastRow() - r + 1;
    if (nc === -1) nc = this._lastCol() - c + 1;
    return this.getRange(r, c, nr, nc).getValues();
  };
  Sheet.prototype.getName = function () { return this._name; };
  Sheet.prototype.setName = function (name) {
    if (typeof name !== 'string') throw sigError('SpreadsheetApp.Sheet.setName', arguments);
    if (!name.trim()) throw gasError('Sheet name cannot be empty.');
    var other = this._ss.getSheetByName(name);
    if (other && other !== this) throw gasError('A sheet with the name "' + name + '" already exists. Please enter another name.');
    this._noteWrite('setName');
    this._name = name;
    return this;
  };
  Sheet.prototype.getSheetId = function () { return this._sheetId; };
  Sheet.prototype.getIndex = function () { return this._ss._sheets.indexOf(this) + 1; };
  Sheet.prototype.getParent = function () { return this._ss; };
  Sheet.prototype.getLastRow = function () { return this._lastRow(); };
  Sheet.prototype.getLastColumn = function () { return this._lastCol(); };
  Sheet.prototype.getMaxRows = function () { return this._nRows; };
  Sheet.prototype.getMaxColumns = function () { return this._nCols; };
  Sheet.prototype.getFrozenRows = function () { return this._frozenRows; };
  Sheet.prototype.getFrozenColumns = function () { return this._frozenCols; };
  Sheet.prototype.setFrozenRows = function (n) {
    if (typeof n !== 'number' || n < 0) throw sigError('SpreadsheetApp.Sheet.setFrozenRows', arguments);
    if (n >= this._nRows) throw gasError("Sorry, it's not possible to freeze all the rows.");
    this._frozenRows = toInt(n);
    return this;
  };
  Sheet.prototype.setFrozenColumns = function (n) {
    if (typeof n !== 'number' || n < 0) throw sigError('SpreadsheetApp.Sheet.setFrozenColumns', arguments);
    if (n >= this._nCols) throw gasError("Sorry, it's not possible to freeze all the columns.");
    this._frozenCols = toInt(n);
    return this;
  };

  /** 行を挿入（at0 = 0 始まりの挿入位置）。書式は inheritFrom0 の行から引き継ぐ（スプレッドシートと同じ） */
  Sheet.prototype._insertRows = function (at0, count, inheritFrom0) {
    this._ss._checkCellLimit(count * this._nCols);
    var src = inheritFrom0 !== null && inheritFrom0 >= 0 ? this._rows[inheritFrom0] : null;
    var add = [];
    for (var i = 0; i < count; i++) {
      add.push(src && (src.f.length || src.w.length) ? { v: [], f: src.f.slice(), w: src.w.slice() } : null);
    }
    Array.prototype.splice.apply(this._rows, [at0, 0].concat(add));
    this._nRows += count;
  };
  Sheet.prototype._insertCols = function (at0, count, inheritFrom0) {
    this._ss._checkCellLimit(count * this._nRows);
    for (var r = 0; r < this._nRows; r++) {
      var o = this._rows[r];
      if (!o) continue;
      var f = inheritFrom0 !== null && inheritFrom0 >= 0 ? o.f[inheritFrom0] : undefined;
      var w = inheritFrom0 !== null && inheritFrom0 >= 0 ? o.w[inheritFrom0] : undefined;
      var vs = [], fs = [], ws = [];
      for (var i = 0; i < count; i++) { vs.push(undefined); fs.push(f); ws.push(w); }
      if (o.v.length > at0) Array.prototype.splice.apply(o.v, [at0, 0].concat(vs));
      if (o.f.length > at0 || f !== undefined) { while (o.f.length < at0) o.f.push(undefined); Array.prototype.splice.apply(o.f, [at0, 0].concat(fs)); }
      if (o.w.length > at0 || w !== undefined) { while (o.w.length < at0) o.w.push(undefined); Array.prototype.splice.apply(o.w, [at0, 0].concat(ws)); }
    }
    this._nCols += count;
  };

  Sheet.prototype.appendRow = function (rowContents) {
    if (!Array.isArray(rowContents)) throw sigError('SpreadsheetApp.Sheet.appendRow', arguments);
    if (!rowContents.length) throw gasError('The number of columns in the data does not match the number of columns in the range.');
    var r0 = this._lastRow();
    var self = this;
    // 先に変換して検証（途中で例外になっても何も書き込まない）。新しい行は最終行の書式を引き継ぐ
    var fmtRow = r0 < this._nRows ? r0 : this._nRows - 1;
    var vals = rowContents.map(function (v, c) { return self._coerce(v, self._fmt(fmtRow, Math.min(c, self._nCols - 1))); });
    this._noteWrite('appendRow');
    if (r0 >= this._nRows) this._insertRows(this._nRows, 1, this._nRows - 1);
    if (rowContents.length > this._nCols) this._insertCols(this._nCols, rowContents.length - this._nCols, this._nCols - 1);
    var o = this._row(r0, true);
    vals.forEach(function (v, c) { o.v[c] = v; });
    return this;
  };
  Sheet.prototype.insertRowsAfter = function (after, howMany) {
    if (typeof after !== 'number' || typeof howMany !== 'number') throw sigError('SpreadsheetApp.Sheet.insertRowsAfter', arguments);
    after = toInt(after); howMany = toInt(howMany);
    if (after < 1 || after > this._nRows) throw gasError('Those rows are out of bounds.');
    if (howMany < 1) throw gasError('The number of rows must be at least 1.');
    this._noteWrite('insertRowsAfter');
    this._insertRows(after, howMany, after - 1);
    return this;
  };
  Sheet.prototype.insertRowAfter = function (after) { return this.insertRowsAfter(after, 1); };
  Sheet.prototype.insertRowsBefore = function (before, howMany) {
    if (typeof before !== 'number' || typeof howMany !== 'number') throw sigError('SpreadsheetApp.Sheet.insertRowsBefore', arguments);
    before = toInt(before); howMany = toInt(howMany);
    if (before < 1 || before > this._nRows) throw gasError('Those rows are out of bounds.');
    if (howMany < 1) throw gasError('The number of rows must be at least 1.');
    this._noteWrite('insertRowsBefore');
    this._insertRows(before - 1, howMany, before - 1);
    return this;
  };
  Sheet.prototype.insertRowBefore = function (before) { return this.insertRowsBefore(before, 1); };
  Sheet.prototype.insertRows = function (rowIndex, numRows) {
    return this.insertRowsBefore(rowIndex, numRows === undefined ? 1 : numRows);
  };
  Sheet.prototype.deleteRows = function (start, howMany) {
    if (typeof start !== 'number' || typeof howMany !== 'number') throw sigError('SpreadsheetApp.Sheet.deleteRows', arguments);
    start = toInt(start); howMany = toInt(howMany);
    if (howMany < 1) throw gasError('The number of rows to delete must be at least 1.');
    if (start < 1 || start + howMany - 1 > this._nRows) throw gasError('Those rows are out of bounds.');
    var nonFrozenLeft = (this._nRows - howMany) - this._frozenRows;
    if (nonFrozenLeft < 1) throw gasError('Sorry, it is not possible to delete all non-frozen rows.');
    this._noteWrite('deleteRows');
    this._rows.splice(start - 1, howMany);
    this._nRows -= howMany;
  };
  Sheet.prototype.deleteRow = function (row) {
    if (typeof row !== 'number') throw sigError('SpreadsheetApp.Sheet.deleteRow', arguments);
    this.deleteRows(row, 1);
    return this;
  };
  Sheet.prototype.insertColumnsAfter = function (after, howMany) {
    if (typeof after !== 'number' || typeof howMany !== 'number') throw sigError('SpreadsheetApp.Sheet.insertColumnsAfter', arguments);
    after = toInt(after); howMany = toInt(howMany);
    if (after < 1 || after > this._nCols) throw gasError('Those columns are out of bounds.');
    this._noteWrite('insertColumnsAfter');
    this._insertCols(after, howMany, after - 1);
    return this;
  };
  Sheet.prototype.insertColumnAfter = function (after) { return this.insertColumnsAfter(after, 1); };
  Sheet.prototype.insertColumnsBefore = function (before, howMany) {
    if (typeof before !== 'number' || typeof howMany !== 'number') throw sigError('SpreadsheetApp.Sheet.insertColumnsBefore', arguments);
    before = toInt(before); howMany = toInt(howMany);
    if (before < 1 || before > this._nCols) throw gasError('Those columns are out of bounds.');
    this._noteWrite('insertColumnsBefore');
    this._insertCols(before - 1, howMany, before - 1);
    return this;
  };
  Sheet.prototype.insertColumnBefore = function (before) { return this.insertColumnsBefore(before, 1); };
  Sheet.prototype.insertColumns = function (colIndex, numCols) {
    return this.insertColumnsBefore(colIndex, numCols === undefined ? 1 : numCols);
  };
  Sheet.prototype.deleteColumns = function (start, howMany) {
    if (typeof start !== 'number' || typeof howMany !== 'number') throw sigError('SpreadsheetApp.Sheet.deleteColumns', arguments);
    start = toInt(start); howMany = toInt(howMany);
    if (howMany < 1 || start < 1 || start + howMany - 1 > this._nCols) throw gasError('Those columns are out of bounds.');
    if (this._nCols - howMany - this._frozenCols < 1) throw gasError('Sorry, it is not possible to delete all non-frozen columns.');
    this._noteWrite('deleteColumns');
    for (var r = 0; r < this._nRows; r++) {
      var o = this._rows[r];
      if (!o) continue;
      o.v.splice(start - 1, howMany);
      o.f.splice(start - 1, howMany);
      o.w.splice(start - 1, howMany);
    }
    this._nCols -= howMany;
  };
  Sheet.prototype.deleteColumn = function (col) {
    if (typeof col !== 'number') throw sigError('SpreadsheetApp.Sheet.deleteColumn', arguments);
    this.deleteColumns(col, 1);
    return this;
  };
  Sheet.prototype.clear = function (options) {
    this._noteWrite('clear');
    var contentsOnly = options && options.contentsOnly;
    var formatOnly = options && options.formatOnly;
    for (var r = 0; r < this._nRows; r++) {
      var o = this._rows[r];
      if (!o) continue;
      if (!formatOnly) o.v = [];
      if (!contentsOnly) { o.f = []; o.w = []; }
    }
    return this;
  };
  Sheet.prototype.clearContents = function () { return this.clear({ contentsOnly: true }); };
  Sheet.prototype.clearFormats = function () { return this.clear({ formatOnly: true }); };
  Sheet.prototype.setColumnWidth = function (col, width) {
    if (typeof col !== 'number' || typeof width !== 'number') throw sigError('SpreadsheetApp.Sheet.setColumnWidth', arguments);
    if (col < 1 || col > this._nCols) throw gasError('Those columns are out of bounds.');
    this._colWidths[col] = width;
    return this;
  };
  Sheet.prototype.setColumnWidths = function (start, num, width) {
    for (var c = start; c < start + num; c++) this.setColumnWidth(c, width);
    return this;
  };
  Sheet.prototype.getColumnWidth = function (col) { return this._colWidths[col] || 100; };
  Sheet.prototype.setRowHeight = function () { return this; };
  Sheet.prototype.setRowHeights = function () { return this; };
  Sheet.prototype.autoResizeColumn = function () { return this; };
  Sheet.prototype.autoResizeColumns = function () { return this; };
  Sheet.prototype.autoResizeRows = function () { return this; };
  Sheet.prototype.hideColumns = function () { return this; };
  Sheet.prototype.hideColumn = function () { return this; };
  Sheet.prototype.showColumns = function () { return this; };
  Sheet.prototype.hideRows = function () { return this; };
  Sheet.prototype.showRows = function () { return this; };
  Sheet.prototype.hideSheet = function () { this._hidden = true; return this; };
  Sheet.prototype.showSheet = function () { this._hidden = false; return this; };
  Sheet.prototype.isSheetHidden = function () { return this._hidden; };
  Sheet.prototype.activate = function () { return this; };
  Sheet.prototype.setTabColor = function () { return this; };
  Sheet.prototype.protect = function () { return chainStub('Protection'); };
  Sheet.prototype.getFilter = function () { return null; };
  Sheet.prototype.sort = function (col, ascending) {
    var start = this._frozenRows;
    var last = this._lastRow();
    if (last <= start) return this;
    this._noteWrite('sort');
    var seg = this._rows.slice(start, last);
    var asc = ascending !== false;
    seg.sort(function (a, b) {
      var x = a ? cellOut(a.v[col - 1]) : '', y = b ? cellOut(b.v[col - 1]) : '';
      if (isDate(x)) x = x.getTime();
      if (isDate(y)) y = y.getTime();
      if (x === y) return 0;
      if (x === '') return 1;
      if (y === '') return -1;
      return (x < y ? -1 : 1) * (asc ? 1 : -1);
    });
    Array.prototype.splice.apply(this._rows, [start, seg.length].concat(seg));
    return this;
  };
  Sheet.prototype.toString = function () { return 'Sheet'; };

  /* ---------------- Range ---------------- */

  function Range(sheet, r, c, nr, nc) {
    this._sheet = sheet;
    this._r = r;
    this._c = c;
    this._nr = nr;
    this._nc = nc;
  }

  Range.prototype._each = function (fn) {
    for (var i = 0; i < this._nr; i++) for (var j = 0; j < this._nc; j++) fn(this._r - 1 + i, this._c - 1 + j, i, j);
  };
  Range.prototype._check2d = function (values, method, args) {
    if (!Array.isArray(values)) throw sigError(method, args);
    if (values.length !== this._nr) {
      throw gasError('The number of rows in the data does not match the number of rows in the range. The data has ' +
        values.length + ' but the range has ' + this._nr + '.');
    }
    for (var i = 0; i < values.length; i++) {
      if (!Array.isArray(values[i])) throw sigError(method, args);
      if (values[i].length !== this._nc) {
        throw gasError('The number of columns in the data does not match the number of columns in the range. The data has ' +
          values[i].length + ' but the range has ' + this._nc + '.');
      }
    }
  };
  Range.prototype.getValues = function () {
    var out = [];
    for (var i = 0; i < this._nr; i++) {
      var row = [];
      for (var j = 0; j < this._nc; j++) row.push(cellOut(this._sheet._get(this._r - 1 + i, this._c - 1 + j)));
      out.push(row);
    }
    return out;
  };
  Range.prototype.getValue = function () { return cellOut(this._sheet._get(this._r - 1, this._c - 1)); };
  Range.prototype.getDisplayValues = function () {
    var tzr = this._sheet._tzr();
    var out = [];
    for (var i = 0; i < this._nr; i++) {
      var row = [];
      for (var j = 0; j < this._nc; j++) row.push(cellDisplay(this._sheet._get(this._r - 1 + i, this._c - 1 + j), tzr));
      out.push(row);
    }
    return out;
  };
  Range.prototype.getDisplayValue = function () { return cellDisplay(this._sheet._get(this._r - 1, this._c - 1), this._sheet._tzr()); };
  Range.prototype.getFormulas = function () {
    var out = [];
    for (var i = 0; i < this._nr; i++) {
      var row = [];
      for (var j = 0; j < this._nc; j++) {
        var v = this._sheet._get(this._r - 1 + i, this._c - 1 + j);
        row.push(v instanceof FormulaCell ? v.f : '');
      }
      out.push(row);
    }
    return out;
  };
  Range.prototype.getFormula = function () { return this.getFormulas()[0][0]; };
  Range.prototype.setValues = function (values) {
    this._check2d(values, 'SpreadsheetApp.Range.setValues', arguments);
    var sh = this._sheet;
    var conv = [];
    for (var i = 0; i < this._nr; i++) {
      var row = [];
      for (var j = 0; j < this._nc; j++) row.push(sh._coerce(values[i][j], sh._fmt(this._r - 1 + i, this._c - 1 + j)));
      conv.push(row);
    }
    sh._noteWrite('setValues');
    for (i = 0; i < this._nr; i++) {
      var o = sh._row(this._r - 1 + i, true);
      for (j = 0; j < this._nc; j++) o.v[this._c - 1 + j] = conv[i][j];
    }
    return this;
  };
  Range.prototype.setValue = function (value) {
    var sh = this._sheet;
    var conv = [];
    this._each(function (r0, c0) { conv.push(sh._coerce(value, sh._fmt(r0, c0))); });
    sh._noteWrite('setValue');
    var k = 0;
    this._each(function (r0, c0) { sh._row(r0, true).v[c0] = conv[k++]; });
    return this;
  };
  Range.prototype.setFormula = function (f) {
    var sh = this._sheet;
    sh._noteWrite('setFormula');
    this._each(function (r0, c0) { sh._row(r0, true).v[c0] = f ? new FormulaCell(String(f)) : undefined; });
    return this;
  };
  Range.prototype.setFormulas = function (formulas) {
    this._check2d(formulas, 'SpreadsheetApp.Range.setFormulas', arguments);
    var sh = this._sheet;
    sh._noteWrite('setFormulas');
    this._each(function (r0, c0, i, j) { sh._row(r0, true).v[c0] = formulas[i][j] ? new FormulaCell(String(formulas[i][j])) : undefined; });
    return this;
  };
  Range.prototype.clearContent = function () {
    var sh = this._sheet;
    sh._noteWrite('clearContent');
    this._each(function (r0, c0) { var o = sh._row(r0, false); if (o) o.v[c0] = undefined; });
    return this;
  };
  Range.prototype.clearFormat = function () {
    var sh = this._sheet;
    this._each(function (r0, c0) { var o = sh._row(r0, false); if (o) { o.f[c0] = undefined; o.w[c0] = undefined; } });
    return this;
  };
  Range.prototype.clear = function (options) {
    if (!(options && options.formatOnly)) this.clearContent();
    if (!(options && options.contentsOnly)) this.clearFormat();
    return this;
  };
  Range.prototype.setNumberFormat = function (fmt) {
    if (typeof fmt !== 'string') throw sigError('SpreadsheetApp.Range.setNumberFormat', arguments);
    var sh = this._sheet;
    this._each(function (r0, c0) { sh._row(r0, true).f[c0] = fmt; });
    return this;
  };
  Range.prototype.setNumberFormats = function (fmts) {
    this._check2d(fmts, 'SpreadsheetApp.Range.setNumberFormats', arguments);
    var sh = this._sheet;
    this._each(function (r0, c0, i, j) { sh._row(r0, true).f[c0] = String(fmts[i][j]); });
    return this;
  };
  Range.prototype.getNumberFormat = function () {
    var f = this._sheet._fmt(this._r - 1, this._c - 1);
    return f === undefined ? 'General' : f;
  };
  Range.prototype.getNumberFormats = function () {
    var out = [];
    for (var i = 0; i < this._nr; i++) {
      var row = [];
      for (var j = 0; j < this._nc; j++) {
        var f = this._sheet._fmt(this._r - 1 + i, this._c - 1 + j);
        row.push(f === undefined ? 'General' : f);
      }
      out.push(row);
    }
    return out;
  };
  Range.prototype.setFontWeight = function (w) {
    var sh = this._sheet;
    var v = w === null ? undefined : String(w);
    this._each(function (r0, c0) { sh._row(r0, true).w[c0] = v; });
    return this;
  };
  Range.prototype.setFontWeights = function (ws) {
    this._check2d(ws, 'SpreadsheetApp.Range.setFontWeights', arguments);
    var sh = this._sheet;
    this._each(function (r0, c0, i, j) { sh._row(r0, true).w[c0] = ws[i][j] === null ? undefined : String(ws[i][j]); });
    return this;
  };
  Range.prototype.getFontWeight = function () {
    var o = this._sheet._row(this._r - 1, false);
    return (o && o.w[this._c - 1]) || 'normal';
  };
  Range.prototype.isBlank = function () {
    var sh = this._sheet, blank = true;
    this._each(function (r0, c0) { if (sh._get(r0, c0) !== undefined) blank = false; });
    return blank;
  };
  Range.prototype.getRow = function () { return this._r; };
  Range.prototype.getRowIndex = function () { return this._r; };
  Range.prototype.getColumn = function () { return this._c; };
  Range.prototype.getNumRows = function () { return this._nr; };
  Range.prototype.getNumColumns = function () { return this._nc; };
  Range.prototype.getHeight = function () { return this._nr; };
  Range.prototype.getWidth = function () { return this._nc; };
  Range.prototype.getLastRow = function () { return this._r + this._nr - 1; };
  Range.prototype.getLastColumn = function () { return this._c + this._nc - 1; };
  Range.prototype.getSheet = function () { return this._sheet; };
  Range.prototype.getA1Notation = function () {
    var a = numToCol(this._c) + this._r;
    if (this._nr === 1 && this._nc === 1) return a;
    return a + ':' + numToCol(this._c + this._nc - 1) + (this._r + this._nr - 1);
  };
  Range.prototype.offset = function (ro, co, nr, nc) {
    return this._sheet.getRange(this._r + ro, this._c + co, nr === undefined ? this._nr : nr, nc === undefined ? this._nc : nc);
  };
  Range.prototype.getCell = function (r, c) {
    if (r < 1 || c < 1 || r > this._nr || c > this._nc) throw gasError('The coordinates of the range are outside the dimensions of the sheet.');
    return new Range(this._sheet, this._r + r - 1, this._c + c - 1, 1, 1);
  };
  Range.prototype.activate = function () { return this; };
  Range.prototype.toString = function () { return 'Range'; };
  // 見た目だけの設定（記録しない。チェーン可能）
  ['setFontColor', 'setFontColors', 'setFontColorObject', 'setBackground', 'setBackgrounds', 'setBackgroundRGB', 'setBackgroundColor',
    'setWrap', 'setWraps', 'setWrapStrategy', 'setWrapStrategies', 'setHorizontalAlignment', 'setHorizontalAlignments',
    'setVerticalAlignment', 'setVerticalAlignments', 'setFontSize', 'setFontSizes', 'setFontFamily', 'setFontFamilies',
    'setFontStyle', 'setFontStyles', 'setFontLine', 'setFontLines', 'setBorder', 'setNote', 'setNotes', 'clearNote',
    'setDataValidation', 'setDataValidations', 'clearDataValidations', 'setTextRotation', 'setShowHyperlink',
    'setTextStyle', 'setTextStyles', 'setTextDirection', 'merge', 'mergeAcross', 'mergeVertically', 'breakApart',
    'insertCheckboxes', 'removeCheckboxes', 'createFilter', 'trimWhitespace'].forEach(function (name) {
    if (!Range.prototype[name]) Range.prototype[name] = function () { return this; };
  });
  Range.prototype.protect = function () { return chainStub('Protection'); };

  /* ---------------- SpreadsheetApp ---------------- */

  function makeSpreadsheetApp(env) {
    function openById(id) {
      if (typeof id !== 'string') throw sigError('SpreadsheetApp.openById', arguments);
      var ss = env._spreadsheets[id];
      if (!ss) throw gasError('Unexpected error while getting the method or property openById on object SpreadsheetApp.');
      return ss;
    }
    return {
      create: function (name, rows, cols) {
        if (typeof name !== 'string') throw sigError('SpreadsheetApp.create', arguments);
        if (rows !== undefined && (typeof rows !== 'number' || rows < 1)) throw sigError('SpreadsheetApp.create', arguments);
        if (cols !== undefined && (typeof cols !== 'number' || cols < 1)) throw sigError('SpreadsheetApp.create', arguments);
        var id = sheetsId();
        var ss = new Spreadsheet(env, id, name, rows ? toInt(rows) : DEFAULT_ROWS, cols ? toInt(cols) : DEFAULT_COLS);
        env._spreadsheets[id] = ss;
        env._drive._registerSpreadsheet(ss);
        env.stats.spreadsheetsCreated++;
        return ss;
      },
      openById: openById,
      openByUrl: function (url) {
        if (typeof url !== 'string') throw sigError('SpreadsheetApp.openByUrl', arguments);
        var m = /\/d\/([A-Za-z0-9_-]+)/.exec(url);
        if (!m || !env._spreadsheets[m[1]]) throw gasError('Unexpected error while getting the method or property openByUrl on object SpreadsheetApp.');
        return env._spreadsheets[m[1]];
      },
      open: function (file) {
        if (!file || typeof file.getId !== 'function') throw sigError('SpreadsheetApp.open', arguments);
        return openById(file.getId());
      },
      getActive: function () { return env._activeSpreadsheetId ? env._spreadsheets[env._activeSpreadsheetId] || null : null; },
      getActiveSpreadsheet: function () { return env._activeSpreadsheetId ? env._spreadsheets[env._activeSpreadsheetId] || null : null; },
      getActiveSheet: function () { var ss = this.getActiveSpreadsheet(); return ss ? ss.getActiveSheet() : null; },
      getActiveRange: function () { return null; },
      setActiveSpreadsheet: function (ss) { env._activeSpreadsheetId = ss ? ss.getId() : null; },
      getUi: function () { throw gasError('Cannot call SpreadsheetApp.getUi() from this context.'); },
      flush: function () {},
      newDataValidation: function () { return chainStub('DataValidationBuilder', { build: function () { return chainStub('DataValidation'); } }); },
      newConditionalFormatRule: function () { return chainStub('ConditionalFormatRuleBuilder', { build: function () { return chainStub('ConditionalFormatRule'); } }); },
      newRichTextValue: function () { return chainStub('RichTextValueBuilder', { build: function () { return chainStub('RichTextValue'); } }); },
      newTextStyle: function () { return chainStub('TextStyleBuilder', { build: function () { return chainStub('TextStyle'); } }); },
      WrapStrategy: Object.freeze({ WRAP: 'WRAP', OVERFLOW: 'OVERFLOW', CLIP: 'CLIP' }),
      BorderStyle: Object.freeze({ DOTTED: 'DOTTED', DASHED: 'DASHED', SOLID: 'SOLID', SOLID_MEDIUM: 'SOLID_MEDIUM', SOLID_THICK: 'SOLID_THICK', DOUBLE: 'DOUBLE' }),
      ProtectionType: Object.freeze({ RANGE: 'RANGE', SHEET: 'SHEET' }),
      Dimension: Object.freeze({ COLUMNS: 'COLUMNS', ROWS: 'ROWS' }),
      Direction: Object.freeze({ UP: 'UP', DOWN: 'DOWN', PREVIOUS: 'PREVIOUS', NEXT: 'NEXT' }),
      DataValidationCriteria: chainStub('DataValidationCriteria'),
      toString: function () { return 'SpreadsheetApp'; }
    };
  }

  /* ===================================================================
   * Drive
   * =================================================================== */

  var DRIVE_ACCESS = Object.freeze({ ANYONE: 'ANYONE', ANYONE_WITH_LINK: 'ANYONE_WITH_LINK', DOMAIN: 'DOMAIN', DOMAIN_WITH_LINK: 'DOMAIN_WITH_LINK', PRIVATE: 'PRIVATE' });
  var DRIVE_PERMISSION = Object.freeze({ VIEW: 'VIEW', EDIT: 'EDIT', COMMENT: 'COMMENT', OWNER: 'OWNER', ORGANIZER: 'ORGANIZER', FILE_ORGANIZER: 'FILE_ORGANIZER', NONE: 'NONE' });

  function DriveStore(env) {
    this.env = env;
    this.items = Object.create(null);
    var now = Date.now();
    this.rootId = '0A' + randomString(17);
    this.items[this.rootId] = {
      id: this.rootId, kind: 'folder', name: 'マイドライブ', parents: [], trashed: false, created: now, updated: now,
      mime: FOLDER_MIME, bytes: null, editors: [], viewers: [], access: 'PRIVATE', permission: 'EDIT', description: '',
      owner: env._effectiveEmail, starred: false
    };
  }
  DriveStore.prototype._newItem = function (kind, name, parentId, extra) {
    var now = Date.now();
    var item = {
      id: kind === 'spreadsheet' ? extra.id : driveId(),
      kind: kind === 'spreadsheet' ? 'file' : kind,
      name: String(name), parents: [parentId || this.rootId], trashed: false, created: now, updated: now,
      mime: kind === 'folder' ? FOLDER_MIME : (extra && extra.mime) || 'application/octet-stream',
      bytes: (extra && extra.bytes) || null, editors: [], viewers: [], access: 'PRIVATE', permission: 'EDIT',
      description: '', owner: this.env._effectiveEmail, starred: false, spreadsheetId: (extra && extra.spreadsheetId) || null
    };
    this.items[item.id] = item;
    return item;
  };
  DriveStore.prototype._registerSpreadsheet = function (ss) {
    this._newItem('spreadsheet', ss.getName(), this.rootId, { id: ss.getId(), mime: SPREADSHEET_MIME, spreadsheetId: ss.getId() });
  };
  DriveStore.prototype._get = function (id, kind) {
    var it = typeof id === 'string' ? this.items[id] : null;
    if (!it || (kind && it.kind !== kind)) {
      throw gasError('No item with the given ID could be found, or you do not have permission to access it.');
    }
    return it;
  };
  DriveStore.prototype._children = function (folderId, kind) {
    var out = [];
    for (var id in this.items) {
      var it = this.items[id];
      if (it.kind === kind && !it.trashed && it.parents.indexOf(folderId) >= 0) out.push(it);
    }
    return out;
  };
  DriveStore.prototype._wrap = function (it) {
    return it.kind === 'folder' ? new DriveFolder(this, it) : new DriveFile(this, it);
  };

  function userEmailArg(e, method, args) {
    if (typeof e === 'string') return e.trim().toLowerCase();
    if (e && typeof e.getEmail === 'function') return String(e.getEmail()).trim().toLowerCase();
    throw sigError(method, args);
  }

  function makeUser(email) {
    return {
      getEmail: function () { return email || ''; },
      getUsername: function () { return email || ''; },
      getUserLoginId: function () { return email || ''; },
      getName: function () { return (email || '').split('@')[0]; },
      getDomain: function () { return (email || '').split('@')[1] || ''; },
      toString: function () { return email || ''; }
    };
  }

  function sharingMethods(proto, kindLabel) {
    proto.getId = function () { return this._it.id; };
    proto.getName = function () {
      if (this._it.spreadsheetId) {
        var ss = this._store.env._spreadsheets[this._it.spreadsheetId];
        if (ss) return ss.getName();
      }
      return this._it.name;
    };
    proto.setName = function (n) {
      if (typeof n !== 'string') throw sigError('DriveApp.' + kindLabel + '.setName', arguments);
      this._it.name = n;
      if (this._it.spreadsheetId) {
        var ss = this._store.env._spreadsheets[this._it.spreadsheetId];
        if (ss) ss.rename(n);
      }
      this._touch();
      return this;
    };
    proto._touch = function () { this._it.updated = Date.now(); };
    proto.getDescription = function () { return this._it.description || null; };
    proto.setDescription = function (d) { this._it.description = String(d); this._touch(); return this; };
    proto.getDateCreated = function () { return new Date(this._it.created); };
    proto.getLastUpdated = function () { return new Date(this._it.updated); };
    proto.getOwner = function () { return makeUser(this._it.owner); };
    proto.getParents = function () {
      var s = this._store;
      return makeIterator(this._it.parents.filter(function (p) { return s.items[p]; }).map(function (p) { return new DriveFolder(s, s.items[p]); }));
    };
    proto.isTrashed = function () { return this._it.trashed; };
    proto.setTrashed = function (t) {
      if (typeof t !== 'boolean') throw sigError('DriveApp.' + kindLabel + '.setTrashed', arguments);
      this._it.trashed = t;
      this._touch();
      return this;
    };
    proto.isStarred = function () { return this._it.starred; };
    proto.setStarred = function (s) { this._it.starred = !!s; return this; };
    proto.addEditor = function (e) {
      var email = userEmailArg(e, 'DriveApp.' + kindLabel + '.addEditor', arguments);
      if (this._it.editors.indexOf(email) < 0) this._it.editors.push(email);
      if (this._it.spreadsheetId) {
        var ss = this._store.env._spreadsheets[this._it.spreadsheetId];
        if (ss && ss._editors.indexOf(email) < 0) ss._editors.push(email);
      }
      return this;
    };
    proto.addEditors = function (list) {
      if (!Array.isArray(list)) throw sigError('DriveApp.' + kindLabel + '.addEditors', arguments);
      var self = this;
      list.forEach(function (e) { self.addEditor(e); });
      return this;
    };
    proto.removeEditor = function (e) {
      var email = userEmailArg(e, 'DriveApp.' + kindLabel + '.removeEditor', arguments);
      this._it.editors = this._it.editors.filter(function (x) { return x !== email; });
      return this;
    };
    proto.getEditors = function () {
      var list = this._it.editors.slice();
      if (this._it.spreadsheetId) {
        var ss = this._store.env._spreadsheets[this._it.spreadsheetId];
        if (ss) ss._editors.forEach(function (x) { if (list.indexOf(x) < 0) list.push(x); });
      }
      return list.map(makeUser);
    };
    proto.addViewer = function (e) {
      var email = userEmailArg(e, 'DriveApp.' + kindLabel + '.addViewer', arguments);
      if (this._it.viewers.indexOf(email) < 0) this._it.viewers.push(email);
      return this;
    };
    proto.addViewers = function (list) {
      var self = this;
      (list || []).forEach(function (e) { self.addViewer(e); });
      return this;
    };
    proto.removeViewer = function (e) {
      var email = userEmailArg(e, 'DriveApp.' + kindLabel + '.removeViewer', arguments);
      this._it.viewers = this._it.viewers.filter(function (x) { return x !== email; });
      return this;
    };
    proto.getViewers = function () { return this._it.viewers.map(makeUser); };
    proto.setSharing = function (access, permission) {
      var okA = false, okP = false, k;
      for (k in DRIVE_ACCESS) if (DRIVE_ACCESS[k] === access) okA = true;
      for (k in DRIVE_PERMISSION) if (DRIVE_PERMISSION[k] === permission) okP = true;
      if (!okA || !okP) throw sigError('DriveApp.' + kindLabel + '.setSharing', arguments);
      if (this._store.env._sharingFails) throw gasError('Access denied: DriveApp.');
      this._it.access = access;
      this._it.permission = permission;
      return this;
    };
    proto.getSharingAccess = function () { return this._it.access; };
    proto.getSharingPermission = function () { return this._it.permission; };
    proto.moveTo = function (dest) {
      if (!dest || !(dest instanceof DriveFolder)) throw sigError('DriveApp.' + kindLabel + '.moveTo', arguments);
      this._it.parents = [dest._it.id];
      this._touch();
      return this;
    };
  }

  function DriveFolder(store, it) { this._store = store; this._it = it; }
  sharingMethods(DriveFolder.prototype, 'Folder');
  DriveFolder.prototype.getUrl = function () { return 'https://drive.google.com/drive/folders/' + this._it.id; };
  DriveFolder.prototype.getSize = function () { return 0; };
  DriveFolder.prototype.createFolder = function (name) {
    if (typeof name !== 'string') throw sigError('DriveApp.Folder.createFolder', arguments);
    return new DriveFolder(this._store, this._store._newItem('folder', name, this._it.id));
  };
  DriveFolder.prototype.createFile = function (a, content, mimeType) {
    var it;
    if (a instanceof GasBlob) {
      it = this._store._newItem('file', a.getName() || '無題', this._it.id, { mime: a.getContentType() || 'application/octet-stream', bytes: new Uint8Array(a._b) });
    } else if (typeof a === 'string' && arguments.length >= 2) {
      it = this._store._newItem('file', a, this._it.id, { mime: mimeType || 'text/plain', bytes: utf8Encode(String(content)) });
    } else if (a && typeof a.getBlob === 'function') {
      return this.createFile(a.getBlob());
    } else {
      throw sigError('DriveApp.Folder.createFile', arguments);
    }
    this._store.env.stats.filesCreated++;
    return new DriveFile(this._store, it);
  };
  DriveFolder.prototype.getFiles = function () {
    var s = this._store;
    return makeIterator(s._children(this._it.id, 'file').map(function (x) { return new DriveFile(s, x); }));
  };
  DriveFolder.prototype.getFolders = function () {
    var s = this._store;
    return makeIterator(s._children(this._it.id, 'folder').map(function (x) { return new DriveFolder(s, x); }));
  };
  DriveFolder.prototype.getFilesByName = function (name) {
    var s = this._store;
    return makeIterator(s._children(this._it.id, 'file').filter(function (x) { return new DriveFile(s, x).getName() === name; })
      .map(function (x) { return new DriveFile(s, x); }));
  };
  DriveFolder.prototype.getFoldersByName = function (name) {
    var s = this._store;
    return makeIterator(s._children(this._it.id, 'folder').filter(function (x) { return x.name === name; })
      .map(function (x) { return new DriveFolder(s, x); }));
  };
  DriveFolder.prototype.getFilesByType = function (mime) {
    var s = this._store;
    return makeIterator(s._children(this._it.id, 'file').filter(function (x) { return x.mime === mime; })
      .map(function (x) { return new DriveFile(s, x); }));
  };
  DriveFolder.prototype.addFile = function (file) {
    if (!(file instanceof DriveFile)) throw sigError('DriveApp.Folder.addFile', arguments);
    if (file._it.parents.indexOf(this._it.id) < 0) file._it.parents.push(this._it.id);
    return this;
  };
  DriveFolder.prototype.removeFile = function (file) {
    if (!(file instanceof DriveFile)) throw sigError('DriveApp.Folder.removeFile', arguments);
    var id = this._it.id;
    file._it.parents = file._it.parents.filter(function (p) { return p !== id; });
    return this;
  };
  DriveFolder.prototype.addFolder = function (folder) {
    if (!(folder instanceof DriveFolder)) throw sigError('DriveApp.Folder.addFolder', arguments);
    if (folder._it.parents.indexOf(this._it.id) < 0) folder._it.parents.push(this._it.id);
    return this;
  };
  DriveFolder.prototype.removeFolder = function (folder) {
    var id = this._it.id;
    folder._it.parents = folder._it.parents.filter(function (p) { return p !== id; });
    return this;
  };
  DriveFolder.prototype.searchFiles = function () { throw gasError('[gas-emulator] Folder.searchFiles は未対応です。'); };
  DriveFolder.prototype.searchFolders = function () { throw gasError('[gas-emulator] Folder.searchFolders は未対応です。'); };
  DriveFolder.prototype.toString = function () { return this.getName(); };

  function DriveFile(store, it) { this._store = store; this._it = it; }
  sharingMethods(DriveFile.prototype, 'File');
  DriveFile.prototype.getUrl = function () {
    if (this._it.spreadsheetId) return 'https://docs.google.com/spreadsheets/d/' + this._it.id + '/edit?usp=drivesdk';
    return 'https://drive.google.com/file/d/' + this._it.id + '/view';
  };
  DriveFile.prototype.getDownloadUrl = function () {
    return this._it.spreadsheetId ? null : 'https://drive.google.com/uc?id=' + this._it.id + '&export=download';
  };
  DriveFile.prototype.getMimeType = function () { return this._it.mime; };
  DriveFile.prototype.getSize = function () { return this._it.bytes ? this._it.bytes.length : 0; };
  DriveFile.prototype.getBlob = function () {
    if (this._it.spreadsheetId) throw gasError('[gas-emulator] スプレッドシートの getBlob は未対応です。');
    return new GasBlob(new Uint8Array(this._it.bytes || []), this._it.mime, this._it.name);
  };
  DriveFile.prototype.getAs = function (type) { return this.getBlob().getAs(type); };
  DriveFile.prototype.setContent = function (s) {
    this._it.bytes = utf8Encode(String(s));
    this._touch();
    return this;
  };
  DriveFile.prototype.makeCopy = function (name, dest) {
    if (name instanceof DriveFolder) { dest = name; name = undefined; }
    var copyName = typeof name === 'string' ? name : 'Copy of ' + this.getName();
    var parent = dest ? dest._it.id : this._it.parents[0];
    var it = this._store._newItem('file', copyName, parent, { mime: this._it.mime, bytes: this._it.bytes ? new Uint8Array(this._it.bytes) : null });
    return new DriveFile(this._store, it);
  };
  DriveFile.prototype.toString = function () { return this.getName(); };

  function makeDriveApp(env) {
    var s = function () { return env._drive; };
    function filesWhere(pred) {
      var out = [];
      for (var id in s().items) {
        var it = s().items[id];
        if (it.kind === 'file' && !it.trashed && pred(it)) out.push(new DriveFile(s(), it));
      }
      return makeIterator(out);
    }
    function foldersWhere(pred) {
      var out = [];
      for (var id in s().items) {
        var it = s().items[id];
        if (it.kind === 'folder' && !it.trashed && it.id !== s().rootId && pred(it)) out.push(new DriveFolder(s(), it));
      }
      return makeIterator(out);
    }
    return {
      Access: DRIVE_ACCESS,
      Permission: DRIVE_PERMISSION,
      getRootFolder: function () { return new DriveFolder(s(), s().items[s().rootId]); },
      createFolder: function (name) {
        if (typeof name !== 'string') throw sigError('DriveApp.createFolder', arguments);
        return new DriveFolder(s(), s()._newItem('folder', name, s().rootId));
      },
      createFile: function () {
        var root = new DriveFolder(s(), s().items[s().rootId]);
        return root.createFile.apply(root, arguments);
      },
      getFolderById: function (id) {
        if (typeof id !== 'string') throw sigError('DriveApp.getFolderById', arguments);
        return new DriveFolder(s(), s()._get(id, 'folder'));
      },
      getFileById: function (id) {
        if (typeof id !== 'string') throw sigError('DriveApp.getFileById', arguments);
        return new DriveFile(s(), s()._get(id, 'file'));
      },
      getFiles: function () { return filesWhere(function () { return true; }); },
      getFolders: function () { return foldersWhere(function () { return true; }); },
      getFilesByName: function (name) { return filesWhere(function (it) { return new DriveFile(s(), it).getName() === name; }); },
      getFoldersByName: function (name) { return foldersWhere(function (it) { return it.name === name; }); },
      getFilesByType: function (mime) { return filesWhere(function (it) { return it.mime === mime; }); },
      getTrashedFiles: function () {
        var out = [];
        for (var id in s().items) if (s().items[id].kind === 'file' && s().items[id].trashed) out.push(new DriveFile(s(), s().items[id]));
        return makeIterator(out);
      },
      searchFiles: function () { throw gasError('[gas-emulator] DriveApp.searchFiles は未対応です。'); },
      searchFolders: function () { throw gasError('[gas-emulator] DriveApp.searchFolders は未対応です。'); },
      getStorageUsed: function () { return 0; },
      getStorageLimit: function () { return 15 * 1024 * 1024 * 1024; },
      toString: function () { return 'DriveApp'; }
    };
  }

  /* ===================================================================
   * PropertiesService
   * =================================================================== */

  function PropStore() { this.obj = Object.create(null); }

  function makeProperties(store) {
    function check(key, value, method, args) {
      if (typeof key !== 'string' || !key) throw sigError(method, args);
      var v = String(value);
      if (utf8Length(v) > PROP_VALUE_LIMIT) throw gasError('Argument too large: value');
      return v;
    }
    function totalWith(changes, deleteOthers) {
      var total = 0, k;
      var base = deleteOthers ? {} : store.obj;
      var merged = Object.create(null);
      for (k in base) merged[k] = base[k];
      for (k in changes) merged[k] = changes[k];
      for (k in merged) total += utf8Length(k) + utf8Length(merged[k]);
      return total;
    }
    var api = {
      getProperty: function (key) {
        if (typeof key !== 'string') throw sigError('PropertiesService.Properties.getProperty', arguments);
        return hasOwn(store.obj, key) ? store.obj[key] : null;
      },
      setProperty: function (key, value) {
        var v = check(key, value, 'PropertiesService.Properties.setProperty', arguments);
        var ch = {};
        ch[key] = v;
        if (totalWith(ch, false) > PROP_TOTAL_LIMIT) throw gasError('You have exceeded the property storage quota. Please remove some properties and try again.');
        store.obj[key] = v;
        return api;
      },
      setProperties: function (props, deleteAllOthers) {
        if (!props || typeof props !== 'object') throw sigError('PropertiesService.Properties.setProperties', arguments);
        var ch = {};
        for (var k in props) if (hasOwn(props, k)) ch[k] = check(k, props[k], 'PropertiesService.Properties.setProperties', arguments);
        if (totalWith(ch, !!deleteAllOthers) > PROP_TOTAL_LIMIT) throw gasError('You have exceeded the property storage quota. Please remove some properties and try again.');
        if (deleteAllOthers) store.obj = Object.create(null);
        for (k in ch) store.obj[k] = ch[k];
        return api;
      },
      getProperties: function () {
        var out = {};
        for (var k in store.obj) out[k] = store.obj[k];
        return out;
      },
      getKeys: function () { return Object.keys(store.obj); },
      deleteProperty: function (key) {
        if (typeof key !== 'string') throw sigError('PropertiesService.Properties.deleteProperty', arguments);
        delete store.obj[key];
        return api;
      },
      deleteAllProperties: function () { store.obj = Object.create(null); return api; },
      toString: function () { return 'Properties'; }
    };
    return api;
  }

  /* ===================================================================
   * CacheService
   * =================================================================== */

  function CacheStore(env) { this.env = env; this.map = Object.create(null); }
  CacheStore.prototype._live = function (key) {
    var e = this.map[key];
    if (!e) return null;
    if (e.exp <= this.env._now()) { delete this.map[key]; return null; }
    if (this.env._cacheEvictRate > 0 && Math.random() < this.env._cacheEvictRate) { delete this.map[key]; return null; }
    return e;
  };

  function makeCache(store) {
    function checkKey(key, method, args) {
      if (typeof key !== 'string') throw sigError(method, args);
      if (key.length > CACHE_KEY_LIMIT) throw gasError('Argument too large: key');
    }
    function checkTtl(ttl, method, args) {
      if (ttl === undefined || ttl === null) return CACHE_DEFAULT_TTL;
      if (typeof ttl !== 'number' || !isFinite(ttl)) throw sigError(method, args);
      if (ttl < 1) throw gasError('Invalid argument: expirationInSeconds');
      if (ttl > CACHE_MAX_TTL) throw gasError('Argument too large: expirationInSeconds');
      return toInt(ttl);
    }
    function checkValue(value) {
      if (value !== null && typeof value === 'object') store.env._warn('CacheService に文字列以外の値が渡されました（' + Object.prototype.toString.call(value) + '）。');
      var v = String(value);
      if (utf8Length(v) > CACHE_VALUE_LIMIT) throw gasError('Argument too large: value');
      return v;
    }
    var api = {
      get: function (key) {
        checkKey(key, 'CacheService.Cache.get', arguments);
        var e = store._live(key);
        store.env.stats.cacheGets++;
        if (e) store.env.stats.cacheHits++;
        return e ? e.value : null;
      },
      getAll: function (keys) {
        if (!Array.isArray(keys)) throw sigError('CacheService.Cache.getAll', arguments);
        var out = {};
        keys.forEach(function (k) {
          checkKey(k, 'CacheService.Cache.getAll', [keys]);
          var e = store._live(k);
          if (e) out[k] = e.value;
        });
        return out;
      },
      put: function (key, value, ttl) {
        checkKey(key, 'CacheService.Cache.put', arguments);
        var t = checkTtl(ttl, 'CacheService.Cache.put', arguments);
        var v = checkValue(value);
        store.map[key] = { value: v, exp: store.env._now() + t * 1000, ttl: t };
        store.env.stats.cachePuts++;
        if (utf8Length(v) > store.env.stats.cacheMaxValueBytes) store.env.stats.cacheMaxValueBytes = utf8Length(v);
      },
      putAll: function (values, ttl) {
        if (!values || typeof values !== 'object') throw sigError('CacheService.Cache.putAll', arguments);
        var t = checkTtl(ttl, 'CacheService.Cache.putAll', arguments);
        var conv = {};
        Object.keys(values).forEach(function (k) {
          checkKey(k, 'CacheService.Cache.putAll', arguments);
          conv[k] = checkValue(values[k]);
        });
        Object.keys(conv).forEach(function (k) {
          store.map[k] = { value: conv[k], exp: store.env._now() + t * 1000, ttl: t };
          store.env.stats.cachePuts++;
          if (utf8Length(conv[k]) > store.env.stats.cacheMaxValueBytes) store.env.stats.cacheMaxValueBytes = utf8Length(conv[k]);
        });
      },
      remove: function (key) {
        checkKey(key, 'CacheService.Cache.remove', arguments);
        delete store.map[key];
      },
      removeAll: function (keys) {
        if (!Array.isArray(keys)) throw sigError('CacheService.Cache.removeAll', arguments);
        keys.forEach(function (k) { delete store.map[k]; });
      },
      toString: function () { return 'Cache'; }
    };
    return api;
  }

  /* ===================================================================
   * LockService
   * =================================================================== */

  function Lock(env, kind, key) {
    this._env = env;
    this._kind = kind;
    this._key = key;
    this._has = false;
  }
  Lock.prototype.tryLock = function (timeoutInMillis) {
    if (typeof timeoutInMillis !== 'number' || !isFinite(timeoutInMillis)) throw sigError('LockService.Lock.tryLock', arguments);
    if (this._has) return true;
    if (this._env._lockBusy) { this._env.stats.lockTimeouts++; return false; }
    this._has = true;
    this._env._heldLocks.push(this);
    this._env.stats.lockAcquisitions++;
    return true;
  };
  Lock.prototype.waitLock = function (timeoutInMillis) {
    if (typeof timeoutInMillis !== 'number' || !isFinite(timeoutInMillis)) throw sigError('LockService.Lock.waitLock', arguments);
    if (!this.tryLock(timeoutInMillis)) throw gasError('Lock timeout: another process was holding the lock for too long.');
  };
  Lock.prototype.releaseLock = function () {
    this._has = false;
    var held = this._env._heldLocks;
    var i = held.indexOf(this);
    if (i >= 0) held.splice(i, 1);
  };
  Lock.prototype.hasLock = function () { return this._has; };
  Lock.prototype.toString = function () { return 'Lock'; };

  /* ===================================================================
   * HtmlService / ContentService
   * =================================================================== */

  var XFRAME = Object.freeze({ ALLOWALL: 'ALLOWALL', DEFAULT: 'DEFAULT' });
  var SANDBOX = Object.freeze({ IFRAME: 'IFRAME', NATIVE: 'NATIVE', EMULATED: 'EMULATED' });
  var META_ALLOWED = ['viewport', 'apple-mobile-web-app-capable', 'mobile-web-app-capable', 'apple-mobile-web-app-title', 'google-site-verification'];

  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function HtmlOutput(content) {
    this._content = content || '';
    this._title = '';
    this._meta = [];
    this._xFrameOptionsMode = XFRAME.DEFAULT;
    this._sandboxMode = SANDBOX.IFRAME;
    this._faviconUrl = null;
    this._width = null;
    this._height = null;
  }
  HtmlOutput.prototype.setTitle = function (t) {
    if (typeof t !== 'string') throw sigError('HtmlService.HtmlOutput.setTitle', arguments);
    this._title = t;
    return this;
  };
  HtmlOutput.prototype.getTitle = function () { return this._title; };
  HtmlOutput.prototype.addMetaTag = function (name, content) {
    if (typeof name !== 'string' || typeof content !== 'string') throw sigError('HtmlService.HtmlOutput.addMetaTag', arguments);
    if (META_ALLOWED.indexOf(name) < 0) throw gasError('Meta tag name ' + name + ' is not allowed.');
    this._meta.push({ name: name, content: content });
    return this;
  };
  HtmlOutput.prototype.getMetaTags = function () {
    return this._meta.map(function (m) {
      return { getName: function () { return m.name; }, getContent: function () { return m.content; } };
    });
  };
  HtmlOutput.prototype.setXFrameOptionsMode = function (mode) {
    if (mode !== XFRAME.ALLOWALL && mode !== XFRAME.DEFAULT) throw sigError('HtmlService.HtmlOutput.setXFrameOptionsMode', arguments);
    this._xFrameOptionsMode = mode;
    return this;
  };
  HtmlOutput.prototype.setSandboxMode = function (mode) { this._sandboxMode = mode; return this; };
  HtmlOutput.prototype.getSandboxMode = function () { return this._sandboxMode; };
  HtmlOutput.prototype.setFaviconUrl = function (url) { this._faviconUrl = String(url); return this; };
  HtmlOutput.prototype.getFaviconUrl = function () { return this._faviconUrl; };
  HtmlOutput.prototype.setWidth = function (w) { this._width = w; return this; };
  HtmlOutput.prototype.setHeight = function (h) { this._height = h; return this; };
  HtmlOutput.prototype.getWidth = function () { return this._width; };
  HtmlOutput.prototype.getHeight = function () { return this._height; };
  HtmlOutput.prototype.getContent = function () { return this._content; };
  HtmlOutput.prototype.setContent = function (c) { this._content = String(c); return this; };
  HtmlOutput.prototype.append = function (c) { this._content += String(c); return this; };
  HtmlOutput.prototype.appendUntrusted = function (c) { this._content += escapeHtml(c); return this; };
  HtmlOutput.prototype.clear = function () { this._content = ''; return this; };
  HtmlOutput.prototype.getBlob = function () { return makeBlob(this._content, 'text/html', (this._title || 'output') + '.html'); };
  HtmlOutput.prototype.getAs = function (type) { return this.getBlob().getAs(type); };
  HtmlOutput.prototype.toString = function () { return 'HtmlOutput'; };

  function compileTemplate(src) {
    var code = 'var __o = [];\n';
    var re = /<\?(!?=)?([\s\S]*?)\?>/g;
    var last = 0, m;
    while ((m = re.exec(src))) {
      code += '__o.push(' + JSON.stringify(src.slice(last, m.index)) + ');\n';
      var expr = m[2].trim().replace(/;+\s*$/, '');
      if (m[1] === '=') code += '__o.push(__esc(' + expr + '));\n';
      else if (m[1] === '!=') code += '__o.push(String(' + expr + '));\n';
      else code += m[2] + '\n';
      last = re.lastIndex;
    }
    code += '__o.push(' + JSON.stringify(src.slice(last)) + ');\nreturn __o.join("");';
    // テンプレート変数は with で見せる（GAS と同じ）。new Function の本体は非 strict なので with が使える
    // eslint-disable-next-line no-new-func
    return { code: code, fn: new Function('__vars', '__esc', 'with (__vars) {\n' + code + '\n}') };
  }

  function HtmlTemplate(src) {
    Object.defineProperty(this, '_src', { value: src, enumerable: false });
  }
  HtmlTemplate.prototype.evaluate = function () {
    var vars = {};
    var self = this;
    Object.keys(this).forEach(function (k) { vars[k] = self[k]; });
    var t = compileTemplate(this._src);
    return new HtmlOutput(t.fn(vars, function (v) { return escapeHtml(v === undefined || v === null ? '' : v); }));
  };
  HtmlTemplate.prototype.getRawContent = function () { return this._src; };
  HtmlTemplate.prototype.getCode = function () { return compileTemplate(this._src).code; };
  HtmlTemplate.prototype.getCodeWithComments = HtmlTemplate.prototype.getCode;

  function makeHtmlService(env) {
    function readFile(name) {
      if (typeof name !== 'string') throw sigError('HtmlService.createHtmlOutputFromFile', [name]);
      var candidates = [name, name + '.html', name.replace(/\.html$/, '')];
      var opts = env.options;
      for (var i = 0; i < candidates.length; i++) {
        var n = candidates[i];
        if (opts.files && hasOwn(opts.files, n) && typeof opts.files[n] === 'string') return opts.files[n];
        if (typeof opts.readFile === 'function') {
          var c = opts.readFile(n);
          if (typeof c === 'string') return c;
        }
      }
      throw gasError('No HTML file named ' + name + ' was found.');
    }
    return {
      XFrameOptionsMode: XFRAME,
      SandboxMode: SANDBOX,
      createHtmlOutput: function (c) {
        if (c !== undefined && typeof c !== 'string' && !(c instanceof GasBlob)) throw sigError('HtmlService.createHtmlOutput', arguments);
        return new HtmlOutput(c instanceof GasBlob ? c.getDataAsString() : c || '');
      },
      createHtmlOutputFromFile: function (name) { return new HtmlOutput(readFile(name)); },
      createTemplate: function (src) {
        if (typeof src !== 'string' && !(src instanceof GasBlob)) throw sigError('HtmlService.createTemplate', arguments);
        return new HtmlTemplate(src instanceof GasBlob ? src.getDataAsString() : src);
      },
      createTemplateFromFile: function (name) { return new HtmlTemplate(readFile(name)); },
      getUserAgent: function () { return 'Mozilla/5.0 (gas-emulator)'; },
      toString: function () { return 'HtmlService'; }
    };
  }

  function makeContentService() {
    var MIME = Object.freeze({ ATOM: 'ATOM', CSV: 'CSV', ICAL: 'ICAL', JAVASCRIPT: 'JAVASCRIPT', JSON: 'JSON', RSS: 'RSS', TEXT: 'TEXT', VCARD: 'VCARD', XML: 'XML' });
    function TextOutput(c) { this._c = c || ''; this._m = MIME.TEXT; this._file = null; }
    TextOutput.prototype.getContent = function () { return this._c; };
    TextOutput.prototype.setContent = function (c) { this._c = String(c); return this; };
    TextOutput.prototype.append = function (c) { this._c += String(c); return this; };
    TextOutput.prototype.clear = function () { this._c = ''; return this; };
    TextOutput.prototype.setMimeType = function (m) { this._m = m; return this; };
    TextOutput.prototype.getMimeType = function () { return this._m; };
    TextOutput.prototype.downloadAsFile = function (f) { this._file = f; return this; };
    TextOutput.prototype.getFileName = function () { return this._file; };
    return {
      MimeType: MIME,
      createTextOutput: function (c) { return new TextOutput(c === undefined ? '' : String(c)); },
      toString: function () { return 'ContentService'; }
    };
  }

  /* ===================================================================
   * MailApp / GmailApp
   * =================================================================== */

  var EMAIL_RE = /^[^\s@<>(),;:"\[\]]+@[^\s@<>(),;:"\[\]]+\.[^\s@<>(),;:"\[\]]+$/;

  function splitRecipients(s) {
    if (s === undefined || s === null || s === '') return [];
    return String(s).split(',').map(function (x) {
      x = x.trim();
      var m = /<([^>]+)>\s*$/.exec(x);
      return (m ? m[1] : x).trim();
    }).filter(function (x) { return x !== ''; });
  }

  function makeMail(env, serviceName) {
    function send(args) {
      var msg;
      var a = Array.prototype.slice.call(args);
      if (a.length === 1 && a[0] && typeof a[0] === 'object') {
        msg = Object.assign({}, a[0]);
      } else if (a.length === 4 && typeof a[3] === 'string' && serviceName === 'MailApp') {
        msg = { to: a[0], replyTo: a[1], subject: a[2], body: a[3] };
      } else if (a.length >= 3 && typeof a[0] === 'string') {
        msg = Object.assign({}, a[3] || {}, { to: a[0], subject: a[1], body: a[2] });
      } else {
        throw sigError(serviceName + '.sendEmail', args);
      }
      var to = splitRecipients(msg.to), cc = splitRecipients(msg.cc), bcc = splitRecipients(msg.bcc);
      var all = to.concat(cc, bcc);
      if (!all.length) throw gasError('Failed to send email: no recipient');
      all.forEach(function (addr) {
        if (!EMAIL_RE.test(addr)) throw gasError('Invalid email: ' + addr);
      });
      if (typeof msg.subject !== 'string') throw gasError('Invalid argument: subject');
      if (msg.subject.length > 250) throw gasError('Argument too large: subject');
      var failing = all.filter(function (addr) { return env._failMail.indexOf(addr.toLowerCase()) >= 0; });
      if (failing.length) throw gasError('Failed to send email: ' + failing[0]);
      if (env._mailUsed + all.length > env._mailQuota) throw gasError('Service invoked too many times for one day: email.');
      env._mailUsed += all.length;
      var rec = {
        service: serviceName,
        from: env._effectiveEmail,
        to: to.join(', '),
        cc: cc.join(', '),
        bcc: bcc.join(', '),
        recipients: all,
        replyTo: msg.replyTo || '',
        name: msg.name || '',
        subject: msg.subject,
        body: msg.body === undefined || msg.body === null ? '' : String(msg.body),
        htmlBody: msg.htmlBody === undefined || msg.htmlBody === null ? '' : String(msg.htmlBody),
        noReply: !!msg.noReply,
        attachments: (msg.attachments || []).map(function (b) { return b && typeof b.getName === 'function' ? b.getName() : String(b); }),
        at: new Date().toISOString(),
        execution: env._execution ? env._execution.fn : null
      };
      env.mail.push(rec);
      if (typeof env.options.onMail === 'function') {
        try { env.options.onMail(rec); } catch (e) { /* 無視 */ }
      }
    }
    var api = {
      sendEmail: function () { send(arguments); },
      getRemainingDailyQuota: function () { return Math.max(0, env._mailQuota - env._mailUsed); },
      toString: function () { return serviceName; }
    };
    if (serviceName === 'GmailApp') {
      api.getAliases = function () { return []; };
      api.createDraft = function () { throw gasError('[gas-emulator] GmailApp.createDraft は未対応です。'); };
      delete api.getRemainingDailyQuota;
    }
    return api;
  }

  /* ===================================================================
   * ScriptApp（トリガー・Web アプリ URL）
   * =================================================================== */

  var EVENT_TYPE = Object.freeze({ CLOCK: 'CLOCK', ON_OPEN: 'ON_OPEN', ON_EDIT: 'ON_EDIT', ON_FORM_SUBMIT: 'ON_FORM_SUBMIT', ON_CHANGE: 'ON_CHANGE', ON_EVENT_UPDATED: 'ON_EVENT_UPDATED' });
  var TRIGGER_SOURCE = Object.freeze({ SPREADSHEETS: 'SPREADSHEETS', CLOCK: 'CLOCK', FORMS: 'FORMS', DOCUMENTS: 'DOCUMENTS', CALENDAR: 'CALENDAR' });
  var AUTH_MODE = Object.freeze({ NONE: 'NONE', CUSTOM_FUNCTION: 'CUSTOM_FUNCTION', LIMITED: 'LIMITED', FULL: 'FULL' });
  var WEEKDAY = Object.freeze({ MONDAY: 'MONDAY', TUESDAY: 'TUESDAY', WEDNESDAY: 'WEDNESDAY', THURSDAY: 'THURSDAY', FRIDAY: 'FRIDAY', SATURDAY: 'SATURDAY', SUNDAY: 'SUNDAY' });

  function makeTrigger(rec) {
    return {
      getHandlerFunction: function () { return rec.handler; },
      getUniqueId: function () { return rec.uid; },
      getEventType: function () { return rec.eventType; },
      getTriggerSource: function () { return rec.source; },
      getTriggerSourceId: function () { return rec.sourceId || null; },
      toString: function () { return 'Trigger'; },
      _rec: rec
    };
  }

  function makeScriptApp(env) {
    function createTrigger(rec) {
      var mine = env._triggers.filter(function (t) { return t.owner === env._effectiveEmail; });
      if (mine.length >= MAX_TRIGGERS_PER_USER) {
        throw gasError('This script has too many triggers. Triggers must be deleted from the script before more can be added.');
      }
      rec.uid = String(Math.floor(1e9 + Math.random() * 8.9e9));
      rec.owner = env._effectiveEmail;
      rec.createdAt = new Date().toISOString();
      env._triggers.push(rec);
      return makeTrigger(rec);
    }
    function clockBuilder(handler) {
      var cfg = { kind: 'clock' };
      var b = {
        atHour: function (h) {
          if (typeof h !== 'number') throw sigError('ScriptApp.ClockTriggerBuilder.atHour', arguments);
          if (toInt(h) !== h || h < 0 || h > 23) throw gasError('Invalid argument: hour');
          cfg.atHour = h; return b;
        },
        nearMinute: function (m) {
          if (typeof m !== 'number') throw sigError('ScriptApp.ClockTriggerBuilder.nearMinute', arguments);
          if (m < 0 || m > 59) throw gasError('Invalid argument: minute');
          cfg.nearMinute = m; return b;
        },
        everyDays: function (n) {
          if (typeof n !== 'number') throw sigError('ScriptApp.ClockTriggerBuilder.everyDays', arguments);
          if (n < 1) throw gasError('Invalid argument: days');
          cfg.everyDays = n; return b;
        },
        everyHours: function (n) {
          if (typeof n !== 'number') throw sigError('ScriptApp.ClockTriggerBuilder.everyHours', arguments);
          if ([1, 2, 4, 6, 8, 12].indexOf(n) < 0) throw gasError('Invalid argument: hours');
          cfg.everyHours = n; return b;
        },
        everyMinutes: function (n) {
          if (typeof n !== 'number') throw sigError('ScriptApp.ClockTriggerBuilder.everyMinutes', arguments);
          if ([1, 5, 10, 15, 30].indexOf(n) < 0) throw gasError('Invalid argument: minutes');
          cfg.everyMinutes = n; return b;
        },
        everyWeeks: function (n) { cfg.everyWeeks = n; return b; },
        onWeekDay: function (d) { cfg.onWeekDay = d; return b; },
        onMonthDay: function (d) { cfg.onMonthDay = d; return b; },
        inTimezone: function (tz) {
          if (typeof tz !== 'string' || resolveTz(tz).unknown) throw gasError('Invalid argument: timezone');
          cfg.timeZone = tz; return b;
        },
        at: function (date) {
          if (!isDate(date)) throw sigError('ScriptApp.ClockTriggerBuilder.at', arguments);
          cfg.at = date.toISOString(); return b;
        },
        atDate: function (y, m, d) { cfg.atDate = [y, m, d]; return b; },
        after: function (ms) { cfg.after = ms; return b; },
        create: function () {
          if (!cfg.everyDays && !cfg.everyHours && !cfg.everyMinutes && !cfg.everyWeeks && !cfg.at && !cfg.after && !cfg.atDate) {
            throw gasError('Clock triggers must have a schedule (everyDays, everyHours, at, after など).');
          }
          return createTrigger({ handler: handler, eventType: EVENT_TYPE.CLOCK, source: TRIGGER_SOURCE.CLOCK, config: cfg });
        }
      };
      return b;
    }
    return {
      EventType: EVENT_TYPE,
      TriggerSource: TRIGGER_SOURCE,
      AuthMode: AUTH_MODE,
      WeekDay: WEEKDAY,
      AuthorizationStatus: Object.freeze({ REQUIRED: 'REQUIRED', NOT_REQUIRED: 'NOT_REQUIRED' }),
      getService: function () {
        return {
          getUrl: function () { return env.options.webAppUrl || null; },
          isEnabled: function () { return true; },
          enable: function () {},
          disable: function () {},
          toString: function () { return 'Service'; }
        };
      },
      getScriptId: function () { return env.scriptId; },
      getOAuthToken: function () { return 'ya29.gas-emulator-token'; },
      getIdentityToken: function () { return null; },
      invalidateAuth: function () {},
      getAuthorizationInfo: function () {
        return {
          getAuthorizationStatus: function () { return 'NOT_REQUIRED'; },
          getAuthorizationUrl: function () { return null; }
        };
      },
      newTrigger: function (handler) {
        if (typeof handler !== 'string' || !handler) throw sigError('ScriptApp.newTrigger', arguments);
        return {
          timeBased: function () { return clockBuilder(handler); },
          forSpreadsheet: function (ss) {
            var id = ss && typeof ss.getId === 'function' ? ss.getId() : String(ss);
            var mk = function (type) {
              return { create: function () { return createTrigger({ handler: handler, eventType: type, source: TRIGGER_SOURCE.SPREADSHEETS, sourceId: id, config: {} }); } };
            };
            return { onOpen: function () { return mk(EVENT_TYPE.ON_OPEN); }, onEdit: function () { return mk(EVENT_TYPE.ON_EDIT); },
              onChange: function () { return mk(EVENT_TYPE.ON_CHANGE); }, onFormSubmit: function () { return mk(EVENT_TYPE.ON_FORM_SUBMIT); } };
          }
        };
      },
      // 時刻トリガーは「作成したユーザー」のものだけが見える（本物の GAS と同じ）
      getProjectTriggers: function () {
        return env._triggers.filter(function (t) { return t.owner === env._effectiveEmail; }).map(makeTrigger);
      },
      getUserTriggers: function () {
        return env._triggers.filter(function (t) { return t.owner === env._effectiveEmail; }).map(makeTrigger);
      },
      deleteTrigger: function (trigger) {
        if (!trigger || typeof trigger.getUniqueId !== 'function') throw sigError('ScriptApp.deleteTrigger', arguments);
        var uid = trigger.getUniqueId();
        env._triggers = env._triggers.filter(function (t) { return t.uid !== uid; });
      },
      toString: function () { return 'ScriptApp'; }
    };
  }

  /* ===================================================================
   * Utilities
   * =================================================================== */

  function makeUtilities(env) {
    var DIGEST = Object.freeze({ MD2: 'MD2', MD5: 'MD5', SHA_1: 'SHA_1', SHA_256: 'SHA_256', SHA_384: 'SHA_384', SHA_512: 'SHA_512' });
    var MAC = Object.freeze({ HMAC_MD5: 'HMAC_MD5', HMAC_SHA_1: 'HMAC_SHA_1', HMAC_SHA_256: 'HMAC_SHA_256', HMAC_SHA_384: 'HMAC_SHA_384', HMAC_SHA_512: 'HMAC_SHA_512' });
    var NODE_DIGEST = { MD2: null, MD5: 'md5', SHA_1: 'sha1', SHA_256: 'sha256', SHA_384: 'sha384', SHA_512: 'sha512' };

    function digest(alg, u8) {
      var nc = nodeCrypto();
      if (nc && NODE_DIGEST[alg]) return new Uint8Array(nc.createHash(NODE_DIGEST[alg]).update(u8).digest());
      if (alg === 'SHA_256') return sha256(u8);
      throw gasError('[gas-emulator] この環境では ' + alg + ' の computeDigest に未対応です。');
    }

    return {
      DigestAlgorithm: DIGEST,
      MacAlgorithm: MAC,
      Charset: Object.freeze({ US_ASCII: 'US_ASCII', UTF_8: 'UTF_8' }),
      formatDate: function (date, timeZone, format) {
        if (arguments.length !== 3 || !isDate(date) || typeof timeZone !== 'string' || typeof format !== 'string') {
          throw sigError('Utilities.formatDate', arguments);
        }
        var t = date.getTime();
        if (!isFinite(t)) throw gasError('Invalid argument: date');
        var tzr = resolveTz(timeZone);
        if (tzr.unknown && timeZone) env._warn('Utilities.formatDate: 不明なタイムゾーン "' + timeZone + '" は GMT として扱われます（Java と同じ）。');
        return formatDateImpl(t, tzr, format);
      },
      parseDate: function (s, timeZone, format) {
        if (typeof s !== 'string' || typeof timeZone !== 'string' || typeof format !== 'string') throw sigError('Utilities.parseDate', arguments);
        return parseDateImpl(s, timeZone, format);
      },
      formatString: function (template) {
        var args = Array.prototype.slice.call(arguments, 1);
        var i = 0;
        return String(template).replace(/%(%|(\d+\$)?([-+ 0]*)(\d+)?(?:\.(\d+))?([sdifxXoeEgG]))/g, function (all, pct, pos, flags, width, prec, conv) {
          if (pct === '%') return '%';
          var v = args[i++];
          var out;
          switch (conv) {
            case 'd': case 'i': out = String(toInt(Number(v))); break;
            case 'f': out = Number(v).toFixed(prec === undefined ? 6 : +prec); break;
            case 'x': out = (toInt(Number(v)) >>> 0).toString(16); break;
            case 'X': out = (toInt(Number(v)) >>> 0).toString(16).toUpperCase(); break;
            case 'o': out = (toInt(Number(v)) >>> 0).toString(8); break;
            case 'e': case 'E': out = Number(v).toExponential(prec === undefined ? 6 : +prec); if (conv === 'E') out = out.toUpperCase(); break;
            default: out = String(v);
          }
          if (width && out.length < +width) {
            var padChar = flags && flags.indexOf('0') >= 0 && conv !== 's' ? '0' : ' ';
            while (out.length < +width) out = flags && flags.indexOf('-') >= 0 ? out + ' ' : padChar + out;
          }
          return out;
        });
      },
      getUuid: function () { return uuid(); },
      sleep: function (ms) {
        if (typeof ms !== 'number') throw sigError('Utilities.sleep', arguments);
        if (ms > 300000) throw gasError('Argument too large: milliseconds');
        env.stats.sleptMs += ms;
      },
      newBlob: function (data, contentType, name) { return makeBlob.apply(null, arguments); },
      base64Encode: function (data) { return b64Encode(bytesOf(data, 'Utilities.base64Encode', arguments), false); },
      base64EncodeWebSafe: function (data) { return b64Encode(bytesOf(data, 'Utilities.base64EncodeWebSafe', arguments), true); },
      base64Decode: function (encoded) {
        if (typeof encoded !== 'string') throw sigError('Utilities.base64Decode', arguments);
        return toSignedArray(b64Decode(encoded, false));
      },
      base64DecodeWebSafe: function (encoded) {
        if (typeof encoded !== 'string') throw sigError('Utilities.base64DecodeWebSafe', arguments);
        return toSignedArray(b64Decode(encoded, true));
      },
      computeDigest: function (algorithm, value) {
        if (!hasOwn(DIGEST, algorithm)) throw sigError('Utilities.computeDigest', arguments);
        return toSignedArray(digest(algorithm, bytesOf(value, 'Utilities.computeDigest', arguments)));
      },
      computeHmacSha256Signature: function (value, key) {
        var v = bytesOf(value, 'Utilities.computeHmacSha256Signature', arguments);
        var k = bytesOf(key, 'Utilities.computeHmacSha256Signature', arguments);
        var nc = nodeCrypto();
        if (nc) return toSignedArray(new Uint8Array(nc.createHmac('sha256', k).update(v).digest()));
        return toSignedArray(hmacSha256(k, v));
      },
      computeHmacSignature: function (algorithm, value, key) {
        if (algorithm !== 'HMAC_SHA_256') {
          var nc = nodeCrypto();
          var map = { HMAC_MD5: 'md5', HMAC_SHA_1: 'sha1', HMAC_SHA_384: 'sha384', HMAC_SHA_512: 'sha512' };
          if (!nc || !map[algorithm]) throw gasError('[gas-emulator] この環境では ' + algorithm + ' に未対応です。');
          return toSignedArray(new Uint8Array(nc.createHmac(map[algorithm], bytesOf(key)).update(bytesOf(value)).digest()));
        }
        return this.computeHmacSha256Signature(value, key);
      },
      parseCsv: function (csv, delimiter) {
        var d = delimiter || ',';
        var rows = [], row = [], field = '', q = false;
        var s = String(csv);
        for (var i = 0; i < s.length; i++) {
          var ch = s.charAt(i);
          if (q) {
            if (ch === '"') { if (s.charAt(i + 1) === '"') { field += '"'; i++; } else q = false; }
            else field += ch;
          } else if (ch === '"') q = true;
          else if (ch === d) { row.push(field); field = ''; }
          else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && s.charAt(i + 1) === '\n') i++;
            row.push(field); rows.push(row); row = []; field = '';
          } else field += ch;
        }
        if (field !== '' || row.length) { row.push(field); rows.push(row); }
        return rows;
      },
      jsonStringify: function (o) { return JSON.stringify(o); },
      jsonParse: function (s) { return JSON.parse(s); },
      zip: function () { throw gasError('[gas-emulator] Utilities.zip は未対応です。'); },
      unzip: function () { throw gasError('[gas-emulator] Utilities.unzip は未対応です。'); },
      toString: function () { return 'Utilities'; }
    };
  }

  /* ===================================================================
   * Logger / console
   * =================================================================== */

  function fmtLogArgs(args) {
    if (!args.length) return '';
    var first = args[0];
    var rest = Array.prototype.slice.call(args, 1);
    var s = typeof first === 'string' ? first : stringifyForLog(first);
    if (typeof first === 'string' && rest.length && /%[sdifoOj]/.test(first)) {
      s = first.replace(/%([sdifoOj%])/g, function (m, c) {
        if (c === '%') return '%';
        if (!rest.length) return m;
        var v = rest.shift();
        return c === 'd' || c === 'i' ? String(toInt(Number(v))) : c === 'f' ? String(Number(v)) : stringifyForLog(v);
      });
    }
    if (rest.length) s += ' ' + rest.map(stringifyForLog).join(' ');
    return s;
  }

  function stringifyForLog(v) {
    if (typeof v === 'string') return v;
    if (v instanceof Error) return (v.name || 'Error') + ': ' + v.message;
    if (isDate(v)) return v.toString();
    try { return JSON.stringify(v); } catch (e) { return String(v); }
  }

  function makeConsole(env) {
    function rec(level, args) {
      var entry = { level: level, message: fmtLogArgs(args), at: new Date().toISOString(), execution: env._execution ? env._execution.fn : null };
      env.consoleLog.push(entry);
      if (env.consoleLog.length > 5000) env.consoleLog.splice(0, env.consoleLog.length - 5000);
      if (typeof env.options.onConsole === 'function') {
        try { env.options.onConsole(entry); } catch (e) { /* 無視 */ }
      }
      if (!env.options.quiet && typeof console !== 'undefined') {
        var c = console[level === 'debug' ? 'log' : level] || console.log;
        c.call(console, '[GAS ' + level + ']', entry.message);
      }
    }
    var timers = {};
    return {
      log: function () { rec('log', arguments); },
      info: function () { rec('info', arguments); },
      warn: function () { rec('warn', arguments); },
      error: function () { rec('error', arguments); },
      debug: function () { rec('debug', arguments); },
      time: function (l) { timers[l || 'default'] = Date.now(); },
      timeEnd: function (l) {
        var k = l || 'default';
        if (timers[k]) rec('log', [k + ': ' + (Date.now() - timers[k]) + 'ms']);
        delete timers[k];
      },
      toString: function () { return 'console'; }
    };
  }

  function makeLogger(env) {
    var api = {
      log: function () {
        var msg = fmtLogArgs(arguments);
        env.loggerLog.push(msg);
        if (!env.options.quiet && typeof console !== 'undefined') console.log('[Logger]', msg);
        return api;
      },
      getLog: function () { return env.loggerLog.join('\n'); },
      clear: function () { env.loggerLog.length = 0; },
      toString: function () { return 'Logger'; }
    };
    return api;
  }

  /* ===================================================================
   * 環境の組み立て
   * =================================================================== */

  /**
   * @param {{
   *   timeZone?: string,            // スクリプトのタイムゾーン（既定 Asia/Tokyo）
   *   webAppUrl?: string,           // ScriptApp.getService().getUrl() の値
   *   activeUser?: string,          // Session.getActiveUser() の初期値
   *   effectiveUser?: string,       // Session.getEffectiveUser()（デプロイした人。既定 jimu1@shinjinsha.jp）
   *   files?: Object<string,string>,// HtmlService 用のファイル（'Index' → HTML）
   *   readFile?: function(name):string|null, // ファイルを都度読む場合
   *   mailQuota?: number,           // MailApp の 1 日の上限（宛先数。既定 1500）
   *   containerBound?: boolean,     // true ならドキュメント用の Properties/Cache/Lock を返す（既定 false → null）
   *   quiet?: boolean,              // true ならスクリプトの console / Logger を端末に出さない（記録はする）
   *   onConsole?: function(entry), onMail?: function(rec)
   * }} opts
   */
  function createGasEnvironment(opts) {
    opts = Object.assign({}, opts || {});
    var env = {
      options: opts,
      timeZone: opts.timeZone || 'Asia/Tokyo',
      scriptId: opts.scriptId || '1' + randomString(56),
      mail: [],
      consoleLog: [],
      loggerLog: [],
      warnings: [],
      stats: null,
      globals: null,
      _activeEmail: opts.activeUser || '',
      _effectiveEmail: opts.effectiveUser || 'jimu1@shinjinsha.jp',
      _clockOffset: 0,
      _lockBusy: false,
      _sharingFails: false,
      _cacheEvictRate: 0,
      _failMail: [],
      _mailQuota: typeof opts.mailQuota === 'number' ? opts.mailQuota : DEFAULT_MAIL_QUOTA,
      _execution: null,
      _execDepth: 0
    };

    function initState() {
      env._spreadsheets = Object.create(null);
      env._activeSpreadsheetId = null;
      env._drive = new DriveStore(env);
      env._props = { script: new PropStore(), user: Object.create(null), document: new PropStore() };
      env._caches = { script: new CacheStore(env), user: Object.create(null), document: new CacheStore(env) };
      env._triggers = [];
      env._heldLocks = [];
      env._mailUsed = 0;
      env.mail.length = 0;
      env.consoleLog.length = 0;
      env.loggerLog.length = 0;
      env.warnings.length = 0;
      env.stats = {
        executions: 0, unlockedWrites: [], sheetWrites: 0, lockAcquisitions: 0, lockTimeouts: 0,
        cacheGets: 0, cacheHits: 0, cachePuts: 0, cacheMaxValueBytes: 0, spreadsheetsCreated: 0, filesCreated: 0, sleptMs: 0
      };
    }

    env._now = function () { return Date.now() + env._clockOffset; };
    env._warn = function (msg) {
      var w = { message: msg, at: new Date().toISOString(), execution: env._execution ? env._execution.fn : null };
      env.warnings.push(w);
      if (env.warnings.length > 1000) env.warnings.splice(0, env.warnings.length - 1000);
      if (!opts.quiet && typeof console !== 'undefined') console.warn('[gas-emulator] ' + msg);
    };
    env._scriptLockHeld = function () {
      return env._heldLocks.some(function (l) { return l._kind === 'script'; });
    };
    env._noteSheetWrite = function (ssId, sheetName, op) {
      env.stats.sheetWrites++;
      if (!env._scriptLockHeld()) {
        env.stats.unlockedWrites.push({ spreadsheetId: ssId, sheet: sheetName, op: op, fn: env._execution ? env._execution.fn : null });
        if (env.stats.unlockedWrites.length > 2000) env.stats.unlockedWrites.shift();
      }
    };
    env._driveOwnerOf = function (id) {
      var it = env._drive.items[id];
      return it ? it.owner : env._effectiveEmail;
    };

    function userKey() { return (env._activeEmail || '').toLowerCase() || '(anonymous)'; }

    var globals = {
      SpreadsheetApp: makeSpreadsheetApp(env),
      DriveApp: makeDriveApp(env),
      PropertiesService: {
        getScriptProperties: function () { return makeProperties(env._props.script); },
        getUserProperties: function () {
          var k = userKey();
          if (!env._props.user[k]) env._props.user[k] = new PropStore();
          return makeProperties(env._props.user[k]);
        },
        getDocumentProperties: function () { return opts.containerBound ? makeProperties(env._props.document) : null; },
        toString: function () { return 'PropertiesService'; }
      },
      CacheService: {
        getScriptCache: function () { return makeCache(env._caches.script); },
        getUserCache: function () {
          var k = userKey();
          if (!env._caches.user[k]) env._caches.user[k] = new CacheStore(env);
          return makeCache(env._caches.user[k]);
        },
        getDocumentCache: function () { return opts.containerBound ? makeCache(env._caches.document) : null; },
        toString: function () { return 'CacheService'; }
      },
      LockService: {
        getScriptLock: function () { return new Lock(env, 'script', 'script'); },
        getUserLock: function () { return new Lock(env, 'user', userKey()); },
        getDocumentLock: function () { return opts.containerBound ? new Lock(env, 'document', 'document') : null; },
        toString: function () { return 'LockService'; }
      },
      Utilities: makeUtilities(env),
      Session: {
        getActiveUser: function () { return makeUser(env._activeEmail); },
        getEffectiveUser: function () { return makeUser(env._effectiveEmail); },
        getScriptTimeZone: function () { return env.timeZone; },
        getActiveUserLocale: function () { return 'ja'; },
        getTemporaryActiveUserKey: function () {
          return env._activeEmail ? b64Encode(sha256(utf8Encode('tmpkey:' + env._activeEmail)), true).slice(0, 43) : '';
        },
        toString: function () { return 'Session'; }
      },
      MailApp: makeMail(env, 'MailApp'),
      GmailApp: makeMail(env, 'GmailApp'),
      ScriptApp: makeScriptApp(env),
      HtmlService: makeHtmlService(env),
      ContentService: makeContentService(),
      Logger: makeLogger(env),
      console: makeConsole(env),
      UrlFetchApp: {
        fetch: function () { throw gasError('[gas-emulator] UrlFetchApp はローカル検証環境では使えません。'); },
        fetchAll: function () { throw gasError('[gas-emulator] UrlFetchApp はローカル検証環境では使えません。'); },
        toString: function () { return 'UrlFetchApp'; }
      },
      Browser: {
        msgBox: function () { throw gasError('Cannot call Browser.msgBox() from this context.'); },
        inputBox: function () { throw gasError('Cannot call Browser.inputBox() from this context.'); },
        toString: function () { return 'Browser'; }
      }
    };

    initState();
    env.globals = globals;

    /* ---------- 公開ヘルパー ---------- */

    /** Session.getActiveUser().getEmail() の値を切り替える（'' = 取得できない利用者） */
    env.setActiveUser = function (email) { env._activeEmail = email === null || email === undefined ? '' : String(email); };
    env.getActiveUser = function () { return env._activeEmail; };
    /** Session.getEffectiveUser()（デプロイした人／トリガーの所有者） */
    env.setEffectiveUser = function (email) { env._effectiveEmail = String(email || ''); };
    env.getEffectiveUser = function () { return env._effectiveEmail; };
    /** すべてのデータ（シート・Drive・プロパティ・キャッシュ・メール・トリガー）を初期化 */
    env.reset = function () { initState(); };
    /** true にすると LockService が混雑（tryLock=false / waitLock は例外） */
    env.setLockBusy = function (b) { env._lockBusy = !!b; };
    env.setMailQuota = function (n) { env._mailQuota = Number(n) || 0; env._mailUsed = 0; };
    /** このアドレスを含むメールは送信失敗にする（宛先ごとの try/catch の確認用） */
    env.setFailingMailAddresses = function (list) { env._failMail = (list || []).map(function (x) { return String(x).toLowerCase(); }); };
    /** true にすると File/Folder.setSharing が例外（ドメイン共有できないアカウントの再現） */
    env.setSharingFails = function (b) { env._sharingFails = !!b; };
    /** CacheService の取得ごとに、この確率で値が消えている（ベストエフォートの再現） */
    env.setCacheEvictionRate = function (p) { env._cacheEvictRate = Math.max(0, Math.min(1, Number(p) || 0)); };
    /** キャッシュの時計を進める（有効期限の確認用。Date そのものは変えない） */
    env.advanceCacheClock = function (ms) { env._clockOffset += Number(ms) || 0; };
    /** すべてのキャッシュを消す */
    env.clearCaches = function () {
      env._caches = { script: new CacheStore(env), user: Object.create(null), document: new CacheStore(env) };
    };
    /** キャッシュの中身を調べる（kind: 'script' | 'user' | 'document'） */
    env.inspectCache = function (kind, key) {
      var store = kind === 'user' ? env._caches.user[userKey()] : env._caches[kind || 'script'];
      if (!store) return null;
      var e = store.map[key];
      if (!e || e.exp <= env._now()) return null;
      return { value: e.value, ttl: e.ttl, expiresAt: new Date(e.exp).toISOString(), bytes: utf8Length(e.value) };
    };
    env.cacheKeys = function (kind) {
      var store = env._caches[kind || 'script'];
      return store ? Object.keys(store.map).filter(function (k) { return store.map[k].exp > env._now(); }) : [];
    };
    env.getScriptProperties = function () { return makeProperties(env._props.script).getProperties(); };
    env.openSpreadsheet = function (id) { return env._spreadsheets[id] || null; };
    env.spreadsheetIds = function () { return Object.keys(env._spreadsheets); };
    env.triggers = function () {
      return env._triggers.map(function (t) {
        return { uid: t.uid, handler: t.handler, owner: t.owner, eventType: t.eventType, config: Object.assign({}, t.config), trigger: makeTrigger(t) };
      });
    };
    /** トリガー実行時のイベントオブジェクト（time-driven） */
    env.triggerEvent = function (uid) {
      var t = env._triggers.filter(function (x) { return x.uid === uid || x.handler === uid; })[0];
      if (!t) return null;
      var p = zonedParts(Date.now(), resolveTz(env.timeZone));
      return {
        authMode: AUTH_MODE.FULL, triggerUid: t.uid, year: p.year, month: p.month, 'day-of-month': p.day,
        'day-of-week': p.weekday === 0 ? 7 : p.weekday, 'week-of-year': 1, hour: p.hour, minute: p.minute, second: p.second, timezone: 'UTC'
      };
    };
    /** Drive の中身を調べる */
    env.drive = {
      list: function () {
        return Object.keys(env._drive.items).map(function (id) {
          var it = env._drive.items[id];
          return {
            id: it.id, kind: it.kind, name: env._drive._wrap(it).getName(), mime: it.mime, parents: it.parents.slice(),
            trashed: it.trashed, size: it.bytes ? it.bytes.length : 0, access: it.access, permission: it.permission,
            editors: it.editors.slice(), owner: it.owner
          };
        });
      },
      get: function (id) { var it = env._drive.items[id]; return it ? env._drive._wrap(it) : null; },
      path: function (id) {
        var names = [];
        var it = env._drive.items[id];
        var guard = 0;
        while (it && guard++ < 50) {
          names.unshift(env._drive._wrap(it).getName());
          it = it.parents.length ? env._drive.items[it.parents[0]] : null;
        }
        return names.join('/');
      },
      readText: function (id) { var it = env._drive.items[id]; return it && it.bytes ? utf8Decode(it.bytes) : null; },
      readBytes: function (id) { var it = env._drive.items[id]; return it && it.bytes ? new Uint8Array(it.bytes) : null; },
      rootId: function () { return env._drive.rootId; }
    };

    /* ---------- 実行（1 回の google.script.run 呼び出し）の区切り ---------- */
    env.beginExecution = function (fnName) {
      env._execDepth++;
      if (env._execDepth === 1) env._execution = { fn: fnName, start: Date.now() };
    };
    env.endExecution = function () {
      env._execDepth = Math.max(0, env._execDepth - 1);
      if (env._execDepth === 0) {
        // 実行が終わるとロックは自動的に解放される（GAS と同じ）
        env._heldLocks.forEach(function (l) { l._has = false; });
        env._heldLocks = [];
        env._execution = null;
        env.stats.executions++;
      }
    };
    env.isScriptLockHeld = function () { return env._scriptLockHeld(); };

    return env;
  }

  return {
    VERSION: VERSION,
    createGasEnvironment: createGasEnvironment,
    // テスト・ツール用に内部の純粋関数も公開
    formatDate: function (date, tz, pattern) { return formatDateImpl(date.getTime(), tz, pattern); },
    parseUserEntered: function (s, tz) {
      var v = parseUserEntered(String(s), resolveTz(tz || 'Asia/Tokyo'));
      return v instanceof DateCell ? new Date(v.ms) : v;
    },
    base64Encode: function (u8) { return b64Encode(toU8(u8), false); },
    base64Decode: function (s) { return b64Decode(s, false); },
    utf8Length: utf8Length,
    sha256Hex: function (s) {
      return Array.prototype.map.call(sha256(utf8Encode(s)), function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join('');
    },
    LIMITS: Object.freeze({
      DEFAULT_ROWS: DEFAULT_ROWS, DEFAULT_COLS: DEFAULT_COLS, CELL_CHAR_LIMIT: CELL_CHAR_LIMIT, CACHE_VALUE_LIMIT: CACHE_VALUE_LIMIT,
      CACHE_MAX_TTL: CACHE_MAX_TTL, PROP_VALUE_LIMIT: PROP_VALUE_LIMIT, PROP_TOTAL_LIMIT: PROP_TOTAL_LIMIT, MAX_TRIGGERS_PER_USER: MAX_TRIGGERS_PER_USER
    })
  };
});
