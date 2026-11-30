/**
 * ほいくAI 開発用：Google Apps Script のサービスを手元で再現する簡易モック
 * （本番では使いません。画面の確認・自動テスト用です）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const { createFakeAi } = require('./fake-ai');

const SRC = path.join(__dirname, '..', 'src');

function createGas(opts) {
  opts = opts || {};
  const state = { user: opts.owner, owner: opts.owner, props: {}, mails: [], files: {}, urlBase: opts.urlBase || 'http://localhost:8787/exec', aiCalls: [] };

  /* ---------- Spreadsheet ---------- */
  class Range {
    constructor(sheet, r, c, nr, nc) { Object.assign(this, { sheet, r, c, nr: nr || 1, nc: nc || 1 }); }
    getValues() {
      const out = [];
      for (let i = 0; i < this.nr; i++) {
        const row = this.sheet.data[this.r - 1 + i] || [];
        const o = [];
        for (let j = 0; j < this.nc; j++) { const v = row[this.c - 1 + j]; o.push(v === undefined || v === null ? '' : v); }
        out.push(o);
      }
      return out;
    }
    setValues(v) {
      if (v.length !== this.nr || v[0].length !== this.nc) throw new Error(`setValues size mismatch ${v.length}x${v[0].length} vs ${this.nr}x${this.nc}`);
      for (let i = 0; i < this.nr; i++) {
        const ri = this.r - 1 + i;
        if (ri + 1 > this.sheet.maxRows) throw new Error('row out of range ' + (ri + 1) + ' > ' + this.sheet.maxRows);
        this.sheet.data[ri] = this.sheet.data[ri] || [];
        for (let j = 0; j < this.nc; j++) {
          let val = v[i][j];
          if (typeof val === 'string' && val.charAt(0) === "'") val = val.slice(1);
          if (typeof val === 'string' && val.length > 50000) throw new Error('cell too long');
          this.sheet.data[ri][this.c - 1 + j] = val;
        }
      }
      return this;
    }
    setValue(v) { return this.setValues([[v]]); }
    getValue() { return this.getValues()[0][0]; }
    getRow() { return this.r; }
    setNumberFormat() { return this; }
    setFontWeight() { return this; }
    setBackground() { return this; }
    setFontSize() { return this; }
    createTextFinder(text) {
      const self = this;
      let entire = false, mcase = false;
      const find = () => {
        const out = [];
        const vals = self.getValues();
        const t = mcase ? String(text) : String(text).toLowerCase();
        for (let i = 0; i < vals.length; i++) for (let j = 0; j < vals[i].length; j++) {
          let s = String(vals[i][j]);
          if (!mcase) s = s.toLowerCase();
          if (entire ? s === t : s.indexOf(t) >= 0) out.push(new Range(self.sheet, self.r + i, self.c + j));
        }
        return out;
      };
      const f = {
        matchEntireCell(b) { entire = b; return f; }, matchCase(b) { mcase = b; return f; },
        findNext() { return find()[0] || null; }, findAll() { return find(); }
      };
      return f;
    }
  }
  class Sheet {
    constructor(name) { this.name = name; this.data = []; this.maxRows = 1000; this.maxCols = 26; }
    getName() { return this.name; }
    getLastRow() { for (let i = this.data.length - 1; i >= 0; i--) if ((this.data[i] || []).some(v => v !== '' && v !== undefined && v !== null)) return i + 1; return 0; }
    getLastColumn() { let m = 0; this.data.forEach(r => { (r || []).forEach((v, j) => { if (v !== '' && v !== undefined && v !== null) m = Math.max(m, j + 1); }); }); return m; }
    getMaxRows() { return this.maxRows; }
    getMaxColumns() { return this.maxCols; }
    getRange(r, c, nr, nc) {
      if (typeof r === 'string') return new Range(this, 1, 1, 1, 1);
      if (r < 1 || c < 1) throw new Error('bad range');
      if (c - 1 + (nc || 1) > this.maxCols) throw new Error('column out of range ' + (c - 1 + (nc || 1)) + ' > ' + this.maxCols);
      return new Range(this, r, c, nr, nc);
    }
    insertRowsAfter(a, n) { this.maxRows += n; return this; }
    insertColumnsAfter(a, n) { this.maxCols += n; return this; }
    setFrozenRows() { return this; }
    setTabColor() { return this; }
    setColumnWidth() { return this; }
    clear() { this.data = []; return this; }
    appendRow(row) { const r = this.getLastRow() + 1; this.data[r - 1] = row.slice(); return this; }
  }
  class Spreadsheet {
    constructor(name) { this.id = 'ss_' + crypto.randomUUID().slice(0, 8); this.name = name; this.sheets = [new Sheet('シート1')]; spreadsheets[this.id] = this; }
    getId() { return this.id; }
    getUrl() { return 'https://docs.google.com/spreadsheets/d/' + this.id; }
    getName() { return this.name; }
    getSheetByName(n) { return this.sheets.find(s => s.name === n) || null; }
    getSheets() { return this.sheets.slice(); }
    insertSheet(n, idx) { const s = new Sheet(n); if (idx === 0) this.sheets.unshift(s); else this.sheets.push(s); return s; }
    deleteSheet(s) { this.sheets = this.sheets.filter(x => x !== s); }
  }
  const spreadsheets = {};
  const SpreadsheetApp = {
    openById(id) { const s = spreadsheets[id]; if (!s) throw new Error('no spreadsheet ' + id); return s; },
    getActiveSpreadsheet() { return null; },
    create(name) { return new Spreadsheet(name); },
    getUi() { throw new Error('no ui'); }
  };

  /* ---------- Properties / Lock / Session ---------- */
  const PropertiesService = {
    getScriptProperties() {
      return {
        getProperty: k => (k in state.props ? state.props[k] : null), setProperty: (k, v) => { state.props[k] = String(v); },
        deleteProperty: k => { delete state.props[k]; }, getProperties: () => Object.assign({}, state.props)
      };
    }
  };
  const LockService = { getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {} }) };
  const Session = {
    getActiveUser: () => ({ getEmail: () => state.user || '' }),
    getEffectiveUser: () => ({ getEmail: () => state.owner }),
    getScriptTimeZone: () => 'Asia/Tokyo'
  };

  /* ---------- Utilities ---------- */
  class Blob {
    constructor(bytes, type, name) { this.bytes = Buffer.from(bytes); this.type = type || 'application/octet-stream'; this.name = name || 'blob'; }
    getBytes() { return Array.from(this.bytes); }
    getDataAsString() { return this.bytes.toString('utf8'); }
    getContentType() { return this.type; }
    getName() { return this.name; }
    setName(n) { this.name = n; return this; }
    getAs(t) { return new Blob(this.bytes, t, this.name); }
  }
  const pad = n => String(n).padStart(2, '0');
  const Utilities = {
    formatDate(d, tz, fmt) {
      const t = new Date(d.getTime() + 9 * 3600 * 1000);
      const map = { yyyy: t.getUTCFullYear(), yy: String(t.getUTCFullYear()).slice(2), MM: pad(t.getUTCMonth() + 1), dd: pad(t.getUTCDate()), HH: pad(t.getUTCHours()), mm: pad(t.getUTCMinutes()), ss: pad(t.getUTCSeconds()) };
      return fmt.replace(/'([^']*)'|yyyy|yy|MM|dd|HH|mm|ss/g, (m, lit) => lit !== undefined ? lit : map[m]);
    },
    getUuid: () => crypto.randomUUID(),
    base64Decode: s => Array.from(Buffer.from(s, 'base64')),
    base64Encode: b => Buffer.from(b).toString('base64'),
    newBlob: (data, type, name) => new Blob(typeof data === 'string' ? Buffer.from(data, 'utf8') : data, type, name),
    sleep: (ms) => { state.slept = (state.slept || 0) + (ms || 0); }
  };

  /* ---------- AI（OpenAI・Gemini）のふりをする：dev/fake-ai.js ---------- */
  const fakeAi = createFakeAi(state, Blob);
  const UrlFetchApp = {
    fetch(url, o) {
      const ai = fakeAi.fetch(url, o || {});
      if (ai) return ai;
      if (/drive\/v3\/files\/.*\/export/.test(url)) {
        const body = '（テスト）ドライブで変換した文字です。年間行事予定：4月 入園式、7月 夏祭り、10月 運動会';
        return { getResponseCode: () => 200, getContentText: () => body, getHeaders: () => ({}), getAllHeaders: () => ({}) };
      }
      const t = JSON.stringify({ error: { message: 'not mocked' } });
      return { getResponseCode: () => 404, getContentText: () => t, getHeaders: () => ({}), getAllHeaders: () => ({}) };
    }
  };

  /* ---------- Drive / Docs / Mail / Script ---------- */
  let fileSeq = 0;
  function mkFile(name, blob) {
    const id = 'file_' + (++fileSeq);
    const f = { id, name, blob, trashed: false,
      getId: () => id, getUrl: () => 'https://drive.google.com/file/d/' + id, getName: () => name, getBlob: () => blob || new Blob(Buffer.from(''), 'text/plain', name),
      setTrashed: (b) => { f.trashed = b; }, addEditor: () => {}, addViewer: () => {}, moveTo: () => f,
      getAs: (t) => new Blob(Buffer.from('%PDF-mock'), t, name) };
    state.files[id] = f;
    return f;
  }
  function mkFolder(name) {
    const children = {};
    const f = mkFile(name);
    Object.assign(f, {
      getFoldersByName: (n) => { const c = children[n]; let used = false; return { hasNext: () => !!c && !used, next: () => { used = true; return c; } }; },
      createFolder: (n) => (children[n] = mkFolder(n)),
      createFile: (blob) => mkFile(blob.getName(), blob),
      addFile: () => f
    });
    return f;
  }
  const DriveApp = {
    createFolder: n => mkFolder(n),
    getFolderById: id => { const f = state.files[id]; if (!f) throw new Error('no folder'); return f; },
    getFileById: id => state.files[id] || mkFile('unknown'),
    getRootFolder: () => ({ removeFile: () => {} })
  };
  const chain = () => new Proxy(function () {}, { get: (t, k) => (k === 'then' ? undefined : chain()), apply: () => chain() });
  const DocumentApp = {
    create: (name) => { const f = mkFile(name); return { getId: () => f.id, getUrl: () => 'https://docs.google.com/document/d/' + f.id, getBody: () => chain(), saveAndClose: () => {} }; },
    HorizontalAlignment: {}, ParagraphHeading: {}
  };
  const Drive = {
    Files: { create: (res, blob) => { const f = mkFile(res.name, blob); return { id: f.id }; } },
    Permissions: { create: () => ({}) }
  };
  const MailApp = { sendEmail: (o) => { state.mails.push(o); } };
  const ScriptApp = { getService: () => ({ getUrl: () => state.urlBase }), getOAuthToken: () => 'mock-token' };

  /* ---------- HtmlService（テンプレートの <?= ?> を処理） ---------- */
  function readHtml(name) { return fs.readFileSync(path.join(SRC, name + '.html'), 'utf8'); }
  class HtmlOutput {
    constructor(html) { this.html = html; this.title = ''; }
    getContent() { return this.html; }
    setTitle(t) { this.title = t; return this; }
    addMetaTag() { return this; }
    setXFrameOptionsMode() { return this; }
    setFaviconUrl() { return this; }
  }
  let context;
  function compileTemplate(src) {
    let code = 'var __o = [];\n';
    const re = /<\?(!=|=)?([\s\S]*?)\?>/g;
    let last = 0, m;
    while ((m = re.exec(src))) {
      code += '__o.push(' + JSON.stringify(src.slice(last, m.index)) + ');\n';
      if (m[1] === '!=') code += '__o.push(String(' + m[2] + '));\n';
      else if (m[1] === '=') code += '__o.push(__esc(String(' + m[2] + ')));\n';
      else code += m[2] + '\n';
      last = re.lastIndex;
    }
    code += '__o.push(' + JSON.stringify(src.slice(last)) + ');\nreturn __o.join("");';
    return code;
  }
  const HtmlService = {
    XFrameOptionsMode: { ALLOWALL: 'ALLOWALL', DEFAULT: 'DEFAULT' },
    createHtmlOutput: (h) => new HtmlOutput(h || ''),
    createHtmlOutputFromFile: (name) => new HtmlOutput(readHtml(name)),
    createTemplateFromFile(name) {
      const src = readHtml(name);
      const t = {
        evaluate() {
          const vars = {};
          Object.keys(t).forEach(k => { if (k !== 'evaluate') vars[k] = t[k]; });
          context.__tplVars = vars;
          const fn = vm.runInContext('(function(){ with (__tplVars) { ' + compileTemplate(src) + ' } })', context);
          return new HtmlOutput(fn());
        }
      };
      return t;
    }
  };

  const sandbox = {
    console, SpreadsheetApp, PropertiesService, LockService, Session, Utilities, UrlFetchApp, DriveApp, DocumentApp, Drive,
    MailApp, ScriptApp, HtmlService, MimeType: {},
    __esc: s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  };
  context = vm.createContext(sandbox);
  const files = fs.readdirSync(SRC).filter(f => f.endsWith('.gs')).sort();
  files.forEach(f => vm.runInContext(fs.readFileSync(path.join(SRC, f), 'utf8'), context, { filename: f }));

  return {
    state, context, files,
    as(email) { state.user = email; return this; },
    call(fn, ...args) { return context[fn](...args); },
    api(action, payload) {
      const r = JSON.parse(context.api(action, payload || {}));
      if (!r.ok) { const e = new Error(r.error); e.code = r.code; throw e; }
      return r.data;
    },
    db() { return spreadsheets[state.props.DB_ID]; },
    /** 保存されたものすべて（スプレッドシート・ドライブのファイル・メール）を文字にする（キーが漏れていないかの確認用） */
    storedText() {
      const parts = [];
      Object.keys(spreadsheets).forEach(id => spreadsheets[id].sheets.forEach(sh => parts.push(sh.name + JSON.stringify(sh.data))));
      Object.keys(state.files).forEach(id => { const f = state.files[id]; parts.push(f.name); if (f.blob && f.blob.bytes) parts.push(f.blob.bytes.toString('utf8')); });
      parts.push(JSON.stringify(state.mails));
      return parts.join('\n');
    }
  };
}

module.exports = { createGas };
