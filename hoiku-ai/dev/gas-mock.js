/**
 * ほいくAI 開発用：Google Apps Script のサービスを手元で再現する簡易モック
 * （本番では使いません。画面の確認・自動テスト用です）
 *
 * テストから動きを変えられるもの（g.state.*）
 *   now            … 今の時刻（ミリ秒・ISO の文字・Date）。U.now / U.today / Date.now / new Date() がこれに従う。
 *                    入れたあとに Utilities.sleep などで進んだ分（clock）だけ先に進む。null で本物の時計に戻る
 *   clock          … 待った時間（Utilities.sleep・AIの時間切れのふり）。時計をこの分だけ進める
 *   lockBusy       … n にすると、次の n 回はロックが取れない（tryLock は false、waitLock はエラー。待った時間だけ clock が進む）
 *   onLock         … [fn, …]。ロックを取る直前に1つずつ呼ぶ（ほかの人がその間に保存した、を再現する）。fn({ n, kind })
 *   lockWaitMs     … n にすると、次にロックが取れたとき、取れるまで n ミリ秒待ったことにする（時計 clock が進む。1回だけで 0 に戻る。
 *                    ロックを長く待ったことの操作記録の確かめ用）
 *   lockLog        … ロックの記録 [{ kind, at, heldMs, busy, ioBefore, io, reads }]（ロックの中で読んだ範囲は reads）
 *   io             … シートの読み書きの数（g.resetIo() で 0 に。g.io('記録') で表ごとの合計）
 *   sheetCost      … { callMs, readCellMs, writeCellMs } にすると、シートを読む・書く・探すたびに、その時間だけ時計（clock）が進む
 *                    （1回の呼び出し callMs ＋ セルの数 × readCellMs / writeCellMs。探す TextFinder は読むの1/4）。
 *                    毎晩の自動処理・v6への更新の区切り・ロックの長さを、本物に近い時間で確かめるため。null（ふだん）は進まない
 *   failAfter      … { table, op: 'insert'|'update'|'any', skip } この表に書いた直後に1回だけエラーにする（保存の途中で止まった、の再現）
 *   onWrite        … [fn, …]。シートのデータ行に書くたびに呼ぶ fn({ sheet, table, row, rows, op, inLock })
 *   mailQuota      … メールの残り回数（宛先の数だけ減る）。0 で「今日はもう送れない」
 *   mailFail       … true か文字にすると、メールの送信がエラーになる
 *   noReply        … 'ok'（noReply が使える）/ 'ignore'（Workspace でないので使われない）/ 'fail'（エラー）
 *   triggers       … ScriptApp で作ったトリガー（g.runTriggers() で期限の来たものを動かす）
 *   cache          … CacheService の中身
 *   effectiveUser  … スクリプトを動かしているアカウント（空なら owner）
 *   callContext    … 'webapp'（Webアプリ：持ち主として動く）/ 'menu'（スプレッドシートのメニュー：押した人として動く）/ 'trigger'
 *   uiResponses    … メニューから動かしたときの prompt への答え [{ button: 'OK', text }]
 *   ui             … メニューから動かしたときに出した alert・prompt の記録
 * ドライブの動き（共有・OCR・期限つき共有を断る など）は dev/gas-mock-drive.js の説明を見てください。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const { createFakeAi } = require('./fake-ai');

const { createDriveDocs, strict } = require('./gas-mock-drive');
const API = require('./gas-api.json');

const SRC = path.join(__dirname, '..', 'src');
const methodsOf = (ns, name) => { const d = API[ns][name]; return new Set(d.methods.concat(d.props)); };
const strictEnum = (kind, values) => {
  const o = {};
  values.forEach(v => { o[v] = { __enum: kind, name: v, toString: () => v }; });
  return strict(kind, values, o);
};

/** 表の名前（records など）→ シートの名前（記録。月・年ごとのシートは「記録_2026」のように続く） */
function sheetMatches(sheetName, base) {
  return sheetName === base || sheetName.indexOf(base + '_') === 0;
}

function newIoCounter() {
  return { reads: 0, cellsRead: 0, fullReads: 0, rowReads: 0, headerReads: 0, writes: 0, rowWrites: 0, cellsWritten: 0, finds: 0 };
}
function newIo() { return Object.assign(newIoCounter(), { sheets: {} }); }

/** 配列・ふつうのオブジェクトだけを深くコピー（Date・Buffer・Proxy・関数はそのまま） */
function cloneData(v) {
  if (Array.isArray(v)) return v.map(cloneData);
  if (v && typeof v === 'object') {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return v;
    const o = {};
    Object.keys(v).forEach(k => { o[k] = cloneData(v[k]); });
    return o;
  }
  return v;
}

function createGas(opts) {
  opts = opts || {};
  const state = {
    user: opts.owner, owner: opts.owner, props: {}, userProps: {}, mails: [], files: {}, urlBase: opts.urlBase || 'http://localhost:8787/exec',
    aiCalls: [], aiSent: [], clock: 0, lockBusy: 0, lockWaitMs: 0, onLock: [], lockLog: [], io: newIo(), failAfter: null, onWrite: [], sheetCost: null,
    mailQuota: 100, mailFail: null, noReply: 'ok', triggers: [], cache: { script: {}, user: {} },
    effectiveUser: null, callContext: 'webapp', uiResponses: [], ui: []
  };

  /* ---------- 時計（g.state.now） ---------- */
  const realNow = Date.now;
  const time = { base: null, clockAt: 0 };
  Object.defineProperty(state, '__time', { value: time, enumerable: false });
  Object.defineProperty(state, 'now', {
    enumerable: true, configurable: true,
    get() { return time.base; },
    set(v) { time.base = v === undefined || v === '' ? null : v; time.clockAt = state.clock || 0; }
  });
  const toMs = (v) => {
    if (typeof v === 'number') return v;
    if (v instanceof Date) return v.getTime();
    const t = Date.parse(String(v));
    if (isNaN(t)) throw new Error('g.state.now を日時として読めません: ' + v);
    return t;
  };
  /** モックの「今」（ミリ秒） */
  function nowMs() {
    if (time.base === null) return realNow() + (state.clock || 0);
    return toMs(time.base) + ((state.clock || 0) - time.clockAt);
  }

  /* ---------- 読み書きの数（g.state.io） ---------- */
  const lock = { held: false, depth: 0, entry: null, kind: '' };
  Object.defineProperty(state, '__lock', { value: lock, enumerable: false });
  /** シートの呼び出しにかかる時間（state.sheetCost があるときだけ、時計を進める） */
  function sheetTime(cells, kind) {
    const c = state.sheetCost;
    if (!c) return;
    const per = kind === 'write' ? Number(c.writeCellMs) || 0 : kind === 'find' ? (Number(c.readCellMs) || 0) / 4 : Number(c.readCellMs) || 0;
    state.clock = (state.clock || 0) + (Number(c.callMs) || 0) + cells * per;
  }
  function countIo(sheetName, field, n) {
    const io = state.io;
    const s = io.sheets[sheetName] = io.sheets[sheetName] || newIoCounter();
    io[field] += n; s[field] += n;
  }
  function tableOf(sheetName) {
    const T = context && context.TABLES;
    if (!T) return '';
    const hit = Object.keys(T).filter(k => sheetMatches(sheetName, T[k].sheet)).sort((a, b) => T[b].sheet.length - T[a].sheet.length)[0];
    return hit || '';
  }
  function sheetOfTable(table) {
    const T = context && context.TABLES;
    if (!T || !T[table]) throw new Error('g.state.failAfter: 表の名前がちがいます（' + table + '）。records・bodies などの名前で');
    return T[table].sheet;
  }

  /* ---------- Spreadsheet ---------- */
  class Range {
    constructor(sheet, r, c, nr, nc) { Object.assign(this, { sheet, r, c, nr: nr || 1, nc: nc || 1 }); }
    raw() {
      const out = [];
      for (let i = 0; i < this.nr; i++) {
        const row = this.sheet.data[this.r - 1 + i] || [];
        const o = [];
        for (let j = 0; j < this.nc; j++) { const v = row[this.c - 1 + j]; o.push(v === undefined || v === null ? '' : v); }
        out.push(o);
      }
      return out;
    }
    getValues() {
      const name = this.sheet.name;
      const last = this.sheet.getLastRow();
      countIo(name, 'reads', 1);
      countIo(name, 'cellsRead', this.nr * this.nc);
      sheetTime(this.nr * this.nc, 'read');
      let kind = 'rows';
      if (this.r === 1 && this.nr === 1) { countIo(name, 'headerReads', 1); kind = 'header'; }
      else if (this.nr > 1 && this.r <= 2 && this.r + this.nr - 1 >= last) { countIo(name, 'fullReads', 1); kind = 'full'; }
      else countIo(name, 'rowReads', this.nr);
      if (lock.held && lock.entry) lock.entry.reads.push({ sheet: name, row: this.r, rows: this.nr, col: this.c, cols: this.nc, kind });
      return this.raw();
    }
    setValues(v) {
      if (v.length !== this.nr || v[0].length !== this.nc) throw new Error(`setValues size mismatch ${v.length}x${v[0].length} vs ${this.nr}x${this.nc}`);
      const lastBefore = this.sheet.getLastRow();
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
      afterWrite(this.sheet, this.r, this.nr, this.nc, lastBefore);
      return this;
    }
    setValue(v) { return this.setValues([[v]]); }
    getValue() { return this.getValues()[0][0]; }
    /** 見えている形の文字（本物はいつも文字） */
    getDisplayValues() { return this.getValues().map(r => r.map(v => (v === undefined || v === null ? '' : String(v)))); }
    getRow() { return this.r; }
    getColumn() { return this.c; }
    getNumRows() { return this.nr; }
    getNumColumns() { return this.nc; }
    setNumberFormat() { return this; }
    setFontWeight() { return this; }
    setBackground() { return this; }
    setFontSize() { return this; }
    createTextFinder(text) {
      const self = this;
      let entire = false, mcase = false;
      const find = () => {
        countIo(self.sheet.name, 'finds', 1);
        sheetTime(self.nr * self.nc, 'find');
        const out = [];
        const vals = self.raw();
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
  /** データ行に書いたあと：数える・onWrite・failAfter（保存の途中で止まった） */
  function afterWrite(sheet, r, nr, nc, lastBefore) {
    const name = sheet.name;
    sheetTime(nr * nc, 'write');
    countIo(name, 'writes', 1);
    countIo(name, 'cellsWritten', nr * nc);
    if (r === 1 && nr === 1) return;   // 見出しの行
    countIo(name, 'rowWrites', nr);
    const op = r > lastBefore ? 'insert' : 'update';
    const table = tableOf(name);
    (state.onWrite || []).forEach(fn => fn({ sheet: name, table, row: r, rows: nr, op, inLock: lock.held }));
    const fa = state.failAfter;
    if (fa && sheetMatches(name, sheetOfTable(fa.table)) && (!fa.op || fa.op === 'any' || fa.op === op)) {
      if (fa.skip > 0) { fa.skip--; return; }
      state.failAfter = null;
      throw new Error('Exceeded maximum execution time（テスト：' + fa.table + ' の' + (op === 'insert' ? '追加' : '書きかえ') + 'のあとで止めました）');
    }
  }
  class Sheet {
    constructor(name) { this.name = name; this.data = []; this.maxRows = 1000; this.maxCols = 26; }
    getName() { return this.name; }
    getLastRow() { for (let i = this.data.length - 1; i >= 0; i--) if ((this.data[i] || []).some(v => v !== '' && v !== undefined && v !== null)) return i + 1; return 0; }
    getLastColumn() { let m = 0; this.data.forEach(r => { (r || []).forEach((v, j) => { if (v !== '' && v !== undefined && v !== null) m = Math.max(m, j + 1); }); }); return m; }
    getMaxRows() { return this.maxRows; }
    getMaxColumns() { return this.maxCols; }
    /** 値の入っている範囲（空のシートは A1 だけ。本物と同じ） */
    getDataRange() { return new Range(this, 1, 1, Math.max(1, this.getLastRow()), Math.max(1, this.getLastColumn())); }
    getRange(r, c, nr, nc) {
      if (typeof r === 'string') return new Range(this, 1, 1, 1, 1);
      if (r < 1 || c < 1) throw new Error('bad range');
      if (c - 1 + (nc || 1) > this.maxCols) throw new Error('column out of range ' + (c - 1 + (nc || 1)) + ' > ' + this.maxCols);
      return new Range(this, r, c, nr, nc);
    }
    insertRowsAfter(a, n) { this.maxRows += n; return this; }
    insertColumnsAfter(a, n) { this.maxCols += n; return this; }
    setFrozenRows() { return this; }
    // シートの保護（WS-A：警告だけの保護。spec 2.7-5）
    protect() {
      const pr = { desc: '', warningOnly: false };
      const o = {
        setDescription(d) { pr.desc = String(d); return o; }, getDescription() { return pr.desc; },
        setWarningOnly(w) { pr.warningOnly = !!w; return o; }, isWarningOnly() { return pr.warningOnly; },
        remove() { this_.protections = this_.protections.filter(x => x !== o); }
      };
      const this_ = this;
      this.protections = (this.protections || []).concat([o]);
      return o;
    }
    getProtections(type) { return String(type) === 'SHEET' ? (this.protections || []).slice() : []; }
    setTabColor() { return this; }
    setColumnWidth() { return this; }
    clear() { this.data = []; return this; }
    appendRow(row) {
      const lastBefore = this.getLastRow();
      const r = lastBefore + 1;
      this.data[r - 1] = row.slice();
      if (r > this.maxRows) this.maxRows = r;
      afterWrite(this, r, 1, row.length, lastBefore);
      return this;
    }
  }
  class Spreadsheet {
    constructor(name) { this.id = 'ss_' + crypto.randomUUID().slice(0, 8); this.name = name; this.sheets = [new Sheet('シート1')]; spreadsheets[this.id] = this; dd.registerSpreadsheet(this); }
    getId() { return this.id; }
    getUrl() { return 'https://docs.google.com/spreadsheets/d/' + this.id; }
    getName() { return this.name; }
    getSheetByName(n) { return this.sheets.find(s => s.name === n) || null; }
    getSheets() { return this.sheets.slice(); }
    insertSheet(n, idx) { const s = new Sheet(n); if (idx === 0) this.sheets.unshift(s); else this.sheets.push(s); return s; }
    deleteSheet(s) { this.sheets = this.sheets.filter(x => x !== s); }
  }
  const spreadsheets = {};

  /* ---------- メニューから動かしたときの画面（SpreadsheetApp.getUi） ---------- */
  const BaseEnums = { Button: strictEnum('Button', API.BaseEnums.Button), ButtonSet: strictEnum('ButtonSet', API.BaseEnums.ButtonSet) };
  function uiApi() {
    const menu = (name) => {
      const m = strict('Menu', methodsOf('Base', 'Menu'), {
        addItem(caption, fn) { (state.menus = state.menus || {})[name] = ((state.menus || {})[name] || []).concat([{ caption, fn }]); return m; },
        addSeparator() { return m; }, addSubMenu() { return m; }, addToUi() { return undefined; }
      });
      return m;
    };
    return strict('Ui', methodsOf('Base', 'Ui'), {
      alert(a, b, c) {
        const title = b === undefined || (b && b.__enum) ? '' : a, prompt = b === undefined || (b && b.__enum) ? a : b;
        state.ui.push({ kind: 'alert', title, prompt: String(prompt) });
        const next = state.uiResponses.shift();
        return BaseEnums.Button[(next && next.button) || 'OK'];
      },
      prompt(a, b, c) {
        const title = b === undefined || (b && b.__enum) ? '' : a, prompt = b === undefined || (b && b.__enum) ? a : b;
        state.ui.push({ kind: 'prompt', title, prompt: String(prompt) });
        const next = state.uiResponses.shift() || { button: 'CANCEL', text: '' };
        return strict('PromptResponse', methodsOf('Base', 'PromptResponse'), {
          getResponseText: () => String(next.text || ''), getSelectedButton: () => BaseEnums.Button[next.button || 'OK']
        });
      },
      createMenu: (name) => menu(name),
      createAddonMenu: () => menu('addon'),
      Button: BaseEnums.Button, ButtonSet: BaseEnums.ButtonSet
    });
  }
  const SpreadsheetApp = {
    openById(id) { const s = spreadsheets[id]; if (!s) throw new Error('no spreadsheet ' + id); return s; },
    // スプレッドシートのメニューから動かしたときだけ、そのスプレッドシート（データの保存先）が「開いているもの」になる
    getActiveSpreadsheet() { return state.callContext === 'menu' || state.boundWebApp ? (spreadsheets[state.containerId || state.props.DB_ID] || null) : null; },   // boundWebApp：スプレッドシートに付いたスクリプトの Webアプリ（本物はそのスプレッドシートを返す）
    create(name) { return new Spreadsheet(name); },
    flush() {},
    ProtectionType: { SHEET: 'SHEET', RANGE: 'RANGE' },
    getUi() {
      if (state.callContext !== 'menu') throw new Error('Cannot call SpreadsheetApp.getUi() from this context.');
      return uiApi();
    }
  };

  /* ---------- Properties ---------- */
  function propsApi(store) {
    const p = strict('Properties', methodsOf('Properties', 'Properties'), {
      getProperty: k => (Object.prototype.hasOwnProperty.call(store(), k) ? store()[k] : null),
      setProperty(k, v) {
        const s = String(v);
        // 本物の上限：1つの値は 9KB まで
        if (Buffer.byteLength(String(k) + s, 'utf8') > 9 * 1024) throw new Error('Argument too large: value');
        store()[k] = s;
        return p;
      },
      deleteProperty(k) { delete store()[k]; return p; },
      getProperties: () => Object.assign({}, store()),
      setProperties(o, deleteAllOthers) {
        if (deleteAllOthers) Object.keys(store()).forEach(k => { delete store()[k]; });
        Object.keys(o || {}).forEach(k => p.setProperty(k, o[k]));
        return p;
      },
      deleteAllProperties() { Object.keys(store()).forEach(k => { delete store()[k]; }); return p; },
      getKeys: () => Object.keys(store())
    });
    return p;
  }
  const PropertiesService = strict('PropertiesService', methodsOf('Properties', 'PropertiesService'), {
    getScriptProperties: () => propsApi(() => state.props),
    getUserProperties: () => propsApi(() => { const k = activeEmail() || '_'; state.userProps[k] = state.userProps[k] || {}; return state.userProps[k]; }),
    getDocumentProperties: () => null
  });

  /* ---------- Session（だれとして動いているか） ---------- */
  function activeEmail() { return state.callContext === 'trigger' ? '' : (state.user || ''); }
  function effectiveEmail() {
    if (state.callContext === 'menu') return state.effectiveUser || state.user || '';
    return state.effectiveUser || state.owner || '';
  }
  const userApi = (email) => strict('User', methodsOf('Base', 'User'), { getEmail: () => email || '', getUserLoginId: () => email || '' });
  const Session = strict('Session', methodsOf('Base', 'Session'), {
    getActiveUser: () => userApi(activeEmail()),
    getEffectiveUser: () => userApi(effectiveEmail()),
    getUser: () => userApi(activeEmail()),
    getScriptTimeZone: () => 'Asia/Tokyo',
    getTimeZone: () => 'Asia/Tokyo',
    getActiveUserLocale: () => 'ja',
    getTemporaryActiveUserKey: () => (activeEmail() ? crypto.createHash('sha256').update(activeEmail()).digest('base64').slice(0, 24) : '')
  });

  /* ---------- ロック（g.state.lockBusy・onLock・lockLog） ---------- */
  function ioCopy() { return cloneData(state.io); }
  function makeLock(kind) {
    let mine = false;
    const acquire = (timeoutMs, how) => {
      if (mine) return true;
      if (lock.held) { lock.depth++; mine = true; return true; }   // 同じ実行の中でもう持っている
      if (state.lockBusy > 0) {
        state.lockBusy--;
        state.clock = (state.clock || 0) + (Number(timeoutMs) || 0);   // 待った時間だけ時計が進む
        state.lockLog.push({ kind, at: nowMs(), busy: true, waitedMs: Number(timeoutMs) || 0 });
        if (how === 'wait') throw new Error('Lock timeout: another process was holding the lock for too long.');
        return false;
      }
      // ロックを待っているあいだに、ほかの人が書いた（onLock）
      if (state.onLock && state.onLock.length) {
        const fn = state.onLock.shift();
        if (typeof fn === 'function') outside(() => fn({ n: state.lockLog.length + 1, kind }));
      }
      // ほかの人の保存が終わるのを待った（lockWaitMs。1回だけ）
      if (Number(state.lockWaitMs) > 0) { state.clock = (state.clock || 0) + Number(state.lockWaitMs); state.lockWaitMs = 0; }
      lock.held = true; lock.depth = 1; lock.kind = kind; mine = true;
      lock.entry = { kind, at: nowMs(), heldMs: 0, busy: false, ioBefore: ioCopy(), reads: [] };
      state.lockLog.push(lock.entry);
      return true;
    };
    return strict('Lock', methodsOf('Lock', 'Lock'), {
      tryLock: (ms) => acquire(ms, 'try'),
      waitLock: (ms) => { acquire(ms, 'wait'); },
      hasLock: () => mine,
      releaseLock() {
        if (!mine) return;
        mine = false;
        if (--lock.depth > 0) return;
        const e = lock.entry;
        lock.held = false; lock.entry = null;
        if (e) {
          e.heldMs = nowMs() - e.at;
          const after = state.io, before = e.ioBefore, d = newIo();
          Object.keys(newIoCounter()).forEach(k => { d[k] = after[k] - before[k]; });
          Object.keys(after.sheets).forEach(n => {
            const a = after.sheets[n], b = before.sheets[n] || newIoCounter(), x = newIoCounter();
            Object.keys(x).forEach(k => { x[k] = a[k] - b[k]; });
            if (Object.keys(x).some(k => x[k])) d.sheets[n] = x;
          });
          e.io = d;
        }
      }
    });
  }
  const LockService = strict('LockService', methodsOf('Lock', 'LockService'), {
    getScriptLock: () => makeLock('script'),
    getUserLock: () => makeLock('user'),
    getDocumentLock: () => null
  });
  /** 別の人の実行のふり（だれとして・どこから動いているかを、終わったら元に戻す） */
  function outside(fn) {
    const keep = { user: state.user, callContext: state.callContext, effectiveUser: state.effectiveUser };
    try { return fn(); } finally { Object.assign(state, keep); }
  }

  /* ---------- ドライブ・ドキュメント・Blob・Utilities（本物にあるメソッドだけ。dev/gas-mock-drive.js） ---------- */
  // newSpreadsheet：Excel をスプレッドシートに変換したとき（Drive.Files.create）に、SpreadsheetApp.openById で開けるスプレッドシートを作る
  const dd = createDriveDocs(state, { now: nowMs, inLock: () => lock.held, newSpreadsheet: (name) => new Spreadsheet(name) });
  const { Utilities, DriveApp, DocumentApp, Drive, MimeType } = dd;

  /* ---------- AI（OpenAI・Gemini）のふりをする：dev/fake-ai.js ---------- */
  const fakeAi = createFakeAi(state, dd.newBlob);
  /** HTTPResponse（本物と同じ名前のメソッド） */
  function response(code, buf, type) {
    return {
      getResponseCode: () => code, getContentText: () => buf.toString('utf8'), getContent: () => Array.from(buf).map(x => (x > 127 ? x - 256 : x)),
      getBlob: () => dd.newBlob(buf, type, null), getHeaders: () => ({ 'Content-Type': type }), getAllHeaders: () => ({ 'Content-Type': type })
    };
  }
  const UrlFetchApp = {
    fetch(url, o) {
      const ai = fakeAi.fetch(url, o || {});
      if (ai) return ai;
      const ex = /drive\/v3\/files\/.*\/export/.test(url) ? dd.driveExport(url, o) : null;
      if (ex) return response(ex.code, ex.body, ex.type || 'application/json');
      return response(404, Buffer.from(JSON.stringify({ error: { message: 'not mocked' } }), 'utf8'), 'application/json');
    }
  };

  /* ---------- メール（g.state.mailQuota・mailFail・noReply） ---------- */
  const MailApp = strict('MailApp', methodsOf('Mail', 'MailApp'), {
    sendEmail(a, b, c, d) {
      const o = a && typeof a === 'object' ? Object.assign({}, a) : Object.assign({ to: a, subject: b, body: c }, d || {});
      const rcpt = ['to', 'cc', 'bcc'].map(k => String(o[k] || '')).join(',').split(',').map(s => s.trim()).filter(Boolean);
      if (!rcpt.length) throw new Error('Failed to send email: no recipient');
      if (state.mailFail) throw new Error(typeof state.mailFail === 'string' ? state.mailFail : 'Service unavailable: Mail');
      if (state.mailQuota < rcpt.length) throw new Error('Service invoked too many times for one day: email.');
      if (o.noReply && state.noReply === 'fail') throw new Error('noReply は Google Workspace のアカウントでだけ使えます（テスト）');
      if (o.noReply && state.noReply === 'ignore') o.noReply = false;
      state.mailQuota -= rcpt.length;
      o.at = nowMs();
      state.mails.push(o);
    },
    getRemainingDailyQuota: () => state.mailQuota
  });

  /* ---------- トリガー（g.state.triggers） ---------- */
  const ScriptEnums = {};
  Object.keys(API.ScriptEnums).forEach(k => { ScriptEnums[k] = strictEnum(k, API.ScriptEnums[k]); });
  ScriptEnums.WeekDay = strictEnum('WeekDay', ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY']);
  let trigSeq = 0;
  function triggerApi(t) {
    return strict('Trigger', methodsOf('Script', 'Trigger'), {
      getUniqueId: () => t.id, getHandlerFunction: () => t.handler,
      getEventType: () => ScriptEnums.EventType.CLOCK, getTriggerSource: () => ScriptEnums.TriggerSource.CLOCK, getTriggerSourceId: () => null
    });
  }
  function ownTriggers() { const me = effectiveEmail(); return state.triggers.filter(t => t.owner === me); }
  function clockBuilder(spec) {
    const cb = strict('ClockTriggerBuilder', methodsOf('Script', 'ClockTriggerBuilder'), {
      after(ms) { if (!(ms >= 0)) throw new Error('Invalid argument: durationMilliseconds'); spec.after = ms; return cb; },
      at(date) { spec.atMs = date.getTime(); return cb; },
      atHour(h) { if (!(h >= 0 && h <= 23)) throw new Error('Invalid argument: hour'); spec.atHour = h; return cb; },
      nearMinute(m) { spec.nearMinute = m; return cb; },
      everyDays(n) { spec.everyDays = n; return cb; },
      everyHours(n) { if ([1, 2, 4, 6, 8, 12].indexOf(n) < 0) throw new Error('Invalid argument: hours（1, 2, 4, 6, 8, 12 のどれか）'); spec.everyHours = n; return cb; },
      everyMinutes(n) { if ([1, 5, 10, 15, 30].indexOf(n) < 0) throw new Error('Invalid argument: minutes（1, 5, 10, 15, 30 のどれか）'); spec.everyMinutes = n; return cb; },
      everyWeeks(n) { spec.everyWeeks = n; return cb; },
      onWeekDay(d) { spec.weekDay = String(d); return cb; },
      onMonthDay(d) { spec.monthDay = d; return cb; },
      inTimezone(tz) { spec.tz = tz; return cb; },
      create() {
        const once = spec.after !== undefined || spec.atMs !== undefined;
        const every = ['everyDays', 'everyHours', 'everyMinutes', 'everyWeeks'].some(k => spec[k] !== undefined);
        if (once === every) throw new Error('時刻のトリガーには「1回だけ（after / at）」か「くり返し（everyDays など）」のどちらか1つを指定します（モック）');
        if (spec.atHour !== undefined && !(spec.everyDays || spec.everyWeeks)) throw new Error('atHour は everyDays / everyWeeks と一緒に使います（モック）');
        if (ownTriggers().length >= 20) throw new Error('This script has too many triggers. Triggers must be deleted from the script before more can be added.');
        const t = Object.assign({ id: 'trig_' + (++trigSeq), owner: effectiveEmail(), createdAt: nowMs(), fired: 0 }, spec);
        t.dueAt = spec.after !== undefined ? t.createdAt + spec.after : (spec.atMs !== undefined ? spec.atMs : null);
        state.triggers.push(t);
        return triggerApi(t);
      }
    });
    return cb;
  }
  const ScriptApp = strict('ScriptApp', methodsOf('Script', 'ScriptApp'), Object.assign({
    getService: () => strict('Service', methodsOf('Script', 'Service'), { getUrl: () => state.urlBase, isEnabled: () => true, disable: () => {} }),
    getOAuthToken: () => 'mock-token',
    getScriptId: () => 'mock-script-id',
    getProjectKey: () => 'mock-project-key',
    newTrigger(fn) {
      if (typeof fn !== 'string' || !fn) throw new Error('Invalid argument: functionName');
      const spec = { handler: fn };
      return strict('TriggerBuilder', methodsOf('Script', 'TriggerBuilder'), { timeBased: () => { spec.type = 'CLOCK'; return clockBuilder(spec); } });
    },
    getProjectTriggers: () => ownTriggers().map(triggerApi),
    getUserTriggers: () => ownTriggers().map(triggerApi),
    deleteTrigger(tr) {
      const id = tr && typeof tr.getUniqueId === 'function' ? tr.getUniqueId() : '';
      const i = state.triggers.findIndex(t => t.id === id);
      if (i < 0) throw new Error('Invalid argument: trigger（モック：見つからないトリガー）');
      state.triggers.splice(i, 1);
    },
    getAuthorizationInfo: () => strict('AuthorizationInfo', methodsOf('Script', 'AuthorizationInfo'), {
      getAuthorizationStatus: () => ScriptEnums.AuthorizationStatus[state.authRequired ? 'REQUIRED' : 'NOT_REQUIRED'],
      getAuthorizationUrl: () => (state.authRequired ? 'https://script.google.com/macros/auth?mock=1' : null),
      getAuthorizedScopes: () => []
    }),
    invalidateAuth: () => {}, requireAllScopes: () => {}, requireScopes: () => {}
  }, ScriptEnums));

  /* ---------- キャッシュ ---------- */
  function cacheApi(scope) {
    const store = () => {
      if (scope === 'script') return state.cache.script;
      const k = activeEmail() || '_';
      state.cache.user[k] = state.cache.user[k] || {};
      return state.cache.user[k];
    };
    const key = (k) => { k = String(k); if (k.length > 250) throw new Error('Argument too large: key'); return k; };
    const live = (k) => { const e = store()[k]; if (!e) return null; if (e.exp <= nowMs()) { delete store()[k]; return null; } return e.v; };
    const put = (k, v, ttl) => {
      v = String(v);
      if (Buffer.byteLength(v, 'utf8') > 100 * 1024) throw new Error('Argument too large: value');
      const sec = Math.min(ttl === undefined ? 600 : Number(ttl), 21600);
      store()[key(k)] = { v, exp: nowMs() + sec * 1000 };
    };
    return strict('Cache', methodsOf('Cache', 'Cache'), {
      get: (k) => live(key(k)),
      getAll: (keys) => { const o = {}; keys.forEach(k => { const v = live(key(k)); if (v !== null) o[k] = v; }); return o; },
      put, putAll: (vals, ttl) => { Object.keys(vals).forEach(k => put(k, vals[k], ttl)); },
      remove: (k) => { delete store()[key(k)]; }, removeAll: (keys) => { keys.forEach(k => { delete store()[key(k)]; }); }
    });
  }
  const CacheService = strict('CacheService', methodsOf('Cache', 'CacheService'), {
    getScriptCache: () => cacheApi('script'), getUserCache: () => cacheApi('user'), getDocumentCache: () => null
  });

  /* ---------- HtmlService（テンプレートの <?= ?> を処理） ---------- */
  // state.htmlOverride[名前] に文字を入れると、その HTML ファイルの中身を差しかえる（null はファイルがない扱い）。貼り付けミスの再現用
  function readHtml(name) {
    const ov = state.htmlOverride || {};
    if (Object.prototype.hasOwnProperty.call(ov, name)) {
      if (ov[name] === null) throw new Error('No HTML file named ' + name + ' was found.');
      if (ov[name] instanceof Error) throw ov[name];
      return ov[name];
    }
    if (!fs.existsSync(path.join(SRC, name + '.html'))) throw new Error('No HTML file named ' + name + ' was found.');
    return fs.readFileSync(path.join(SRC, name + '.html'), 'utf8');
  }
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
    MailApp, ScriptApp, HtmlService, MimeType, CacheService,
    __esc: s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  };
  context = vm.createContext(sandbox);
  // 時計：Date.now()・new Date() はモックの「今」（g.state.now と、Utilities.sleep などで進めた時間 g.state.clock）
  sandbox.__nowMs = nowMs;
  vm.runInContext(`(function () {
    var R = Date;
    function D() {
      if (!(this instanceof D)) return new R(__nowMs()).toString();
      var a = Array.prototype.slice.call(arguments);
      var d = a.length ? new (Function.prototype.bind.apply(R, [null].concat(a)))() : new R(__nowMs());
      Object.setPrototypeOf(d, D.prototype);
      return d;
    }
    D.prototype = Object.create(R.prototype, { constructor: { value: D, writable: true, configurable: true } });
    D.now = function () { return __nowMs(); };
    D.UTC = R.UTC; D.parse = R.parse;
    Date = D;
  })()`, context);
  const files = fs.readdirSync(SRC).filter(f => f.endsWith('.gs')).sort();
  files.forEach(f => vm.runInContext(fs.readFileSync(path.join(SRC, f), 'utf8'), context, { filename: f }));

  /* ---------- そのときの全部（シート・ドライブ・状態）を写して、あとで戻す ---------- */
  function snapshot() {
    const keys = Object.keys(state).filter(k => k !== 'files' && k !== 'now');
    const st = {};
    keys.forEach(k => { st[k] = cloneData(state[k]); });
    return {
      spreadsheets: Object.keys(spreadsheets).map(id => ({
        id, ss: spreadsheets[id], name: spreadsheets[id].name,
        sheets: spreadsheets[id].sheets.map(sh => ({ sh, name: sh.name, data: sh.data.map(r => (r ? r.slice() : r)), maxRows: sh.maxRows, maxCols: sh.maxCols }))
      })),
      drive: dd.snapshot(),
      state: st,
      time: { base: time.base, clockAt: time.clockAt }
    };
  }
  function restore(snap) {
    const keepIds = {};
    snap.spreadsheets.forEach(s => {
      keepIds[s.id] = true;
      spreadsheets[s.id] = s.ss;
      s.ss.name = s.name;
      s.ss.sheets = s.sheets.map(x => { x.sh.name = x.name; x.sh.data = x.data.map(r => (r ? r.slice() : r)); x.sh.maxRows = x.maxRows; x.sh.maxCols = x.maxCols; return x.sh; });
    });
    Object.keys(spreadsheets).forEach(id => { if (!keepIds[id]) delete spreadsheets[id]; });
    dd.restore(snap.drive);
    Object.keys(state).forEach(k => { if (k !== 'files' && k !== 'now' && !(k in snap.state)) delete state[k]; });
    Object.keys(snap.state).forEach(k => { state[k] = cloneData(snap.state[k]); });
    time.base = snap.time.base; time.clockAt = snap.time.clockAt;
    lock.held = false; lock.depth = 0; lock.entry = null;
    ['Db', 'Auth', 'Settings', 'Models', 'Ai', 'Parts'].forEach(n => { try { if (context[n] && context[n].reset) context[n].reset(); } catch (e) { /* なし */ } });
  }

  return {
    state, context, files,
    as(email) { state.user = email; return this; },
    call(fn, ...args) { return context[fn](...args); },
    api(action, payload) {
      const r = JSON.parse(context.api(action, payload || {}));
      if (!r.ok) { const e = new Error(r.error); e.code = r.code; e.detail = r.detail; throw e; }
      return r.data;
    },
    db() { return spreadsheets[state.props.DB_ID]; },
    /** モックの「今」（ミリ秒） */
    now: nowMs,
    /** 読み書きの数を 0 に戻す */
    resetIo() { state.io = newIo(); state.lockLog = []; },
    /** 表（シートの名前。月・年ごとのシートも合わせる）ごとの読み書きの数。名前なしは全体 */
    io(sheet) {
      if (!sheet) return Object.assign({}, state.io, { sheets: undefined });
      const out = newIoCounter();
      Object.keys(state.io.sheets).filter(n => sheetMatches(n, sheet)).forEach(n => Object.keys(out).forEach(k => { out[k] += state.io.sheets[n][k]; }));
      return out;
    },
    /**
     * どこから動かすかを変えて fn を実行し、終わったら戻す。
     * { call: 'webapp'|'menu'|'trigger', user, effectiveUser }（メニュー：押した人として動く。トリガー：作った人として動き、開いている人はいない）
     */
    withContext(o, fn) {
      return outside(() => {
        if (o.call) state.callContext = o.call;
        if (o.user !== undefined) state.user = o.user;
        if (o.effectiveUser !== undefined) state.effectiveUser = o.effectiveUser;
        return fn();
      });
    },
    /**
     * 期限の来た1回だけのトリガー（after / at）を動かす。{ all: true } なら、くり返しのトリガーも1回ずつ動かす。
     * 動かしたトリガーの結果 [{ id, handler, ok, error }] を返す
     */
    runTriggers(o) {
      o = o || {};
      const due = state.triggers.filter(t => (!o.handler || t.handler === o.handler) &&
        (t.dueAt !== null ? (!t.fired && t.dueAt <= nowMs()) : !!o.all));
      return due.map(t => outside(() => {
        state.callContext = 'trigger'; state.effectiveUser = t.owner; state.user = '';
        t.fired++;
        try { context[t.handler]({ triggerUid: t.id, authMode: ScriptEnums.AuthMode.FULL }); return { id: t.id, handler: t.handler, ok: true }; }
        catch (e) { return { id: t.id, handler: t.handler, ok: false, error: String(e && e.message || e) }; }
      }));
    },
    snapshot, restore,
    /** 保存されたものすべて（スプレッドシート・ドライブのファイル・メール）を文字にする（キーが漏れていないかの確認用） */
    storedText() {
      const parts = [];
      Object.keys(spreadsheets).forEach(id => spreadsheets[id].sheets.forEach(sh => parts.push(sh.name + JSON.stringify(sh.data))));
      Object.keys(state.files).forEach(id => {
        const f = state.files[id];
        parts.push(f.name);
        if (f.description) parts.push(f.description);
        if (f.blob && f.blob.__bytes) parts.push(f.blob.__bytes.toString('utf8'));
        if (f.doc) parts.push(dd.docText(f.doc));
        if (f.ocrText) parts.push(f.ocrText);
      });
      parts.push(JSON.stringify(state.mails));
      return parts.join('\n');
    },
    drive: dd
  };
}

module.exports = { createGas, cloneData };
