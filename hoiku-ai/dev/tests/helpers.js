/**
 * サーバーのテストの道具（dev/test-server.js と dev/tests/*.test.js で使う）
 *
 *   fullDiary(over)              全部の項目を書いた日誌の内容（提出できるもの）。over で上書き（date も）
 *   fullContent(docType, over, { plan })  書類の種類ごとに、全部の項目を書いた内容。plan: true なら「振り返りで書く項目」は空
 *   asUser(who, fn)              その人として動かす（who は USERS のキーかメールアドレス）。fn があれば終わったら元の人に戻す
 *   snapshotState() / restoreState(snap)  シート・ドライブ・メール・状態をまるごと写す／戻す（snap を省くと最後に写したもの）
 *   sweepHandlers(email, payloads, marker, { skip })
 *                                すべての操作（Handlers_）をその人で1つずつ動かし、返事・AIに送ったもの・メールに marker が出ないかを見る。
 *                                操作ごとに写して戻すので、順番で結果が変わらない。payloads[操作] か payloads['*'] を送る
 *                                → [{ action, payload, code, error, leaks: ['response'|'ai'|'mail'] }]
 *   peekShares(urlOrId)          ドライブのファイルを見られる人の一覧（持ち主・受けつぎ・リンクも）
 *   aiMark() / aiBodiesSince(n)  AIの会社に送った文章とファイル（state.aiSent）の、n 番目からあと
 *   seedBulk(nRecords, nHistory) 記録・記録の内容・変更履歴に、たくさんの行を直接書く（速さのテスト用）
 *   loadSheets(gas, sheets)      シートの中身をまるごと入れかえる（{ シート名: [見出し, 行…] }。dev/fixtures/v5-snapshot.json の sheets など）
 *   throwsCode(fn, code) / tryCode(fn)
 */
'use strict';
const assert = require('assert');
const { cloneData } = require('../gas-mock');

function throwsCode(fn, code) {
  try { fn(); } catch (e) { assert.strictEqual(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return e; }
  assert.fail('expected error ' + code);
}
function tryCode(fn) { try { fn(); return 'OK'; } catch (e) { return e.code || 'ERROR'; } }

/** URL（/d/〜・?id=〜）か、ファイルのID */
function fileIdOf(urlOrId) {
  const s = String(urlOrId || '');
  const m = /\/d\/([^/?]+)|[?&]id=([^&]+)|\/folders\/([^/?]+)/.exec(s);
  return m ? (m[1] || m[2] || m[3]) : s;
}

/** シートの中身をまるごと入れかえる（ないシートは作る）。gas は createGas の返り値（setup のあと） */
function loadSheets(gas, sheets) {
  const ss = gas.db();
  Object.keys(sheets).forEach(name => {
    const rows = sheets[name];
    const sh = ss.getSheetByName(name) || ss.insertSheet(name);
    sh.data = rows.map(r => r.slice());
    sh.maxRows = Math.max(1000, rows.length + 100);
    sh.maxCols = Math.max(26, rows.reduce((m, r) => Math.max(m, r.length), 0) + 5);
  });
  ['Db', 'Settings', 'Auth'].forEach(n => gas.context[n].reset());
}

function makeHelpers(s) {
  const g = s.g, USERS = s.USERS;
  const C = () => g.context;
  const today = () => C().U.today();

  function fullContent(docType, over, opt) {
    opt = opt || {};
    const def = C().DOC_TYPES[docType];
    if (!def) throw new Error('書類の種類がちがいます: ' + docType);
    const date = (over && (over.date || over.weekStart || over.issueDate)) || today();
    const c = {};
    def.fields.forEach(f => {
      if (opt.plan && f.stage === 'review') { c[f.key] = f.type === 'table' ? [] : ''; return; }
      if (f.type === 'date') c[f.key] = date;
      else if (f.type === 'datetime') c[f.key] = date + 'T10:15';
      else if (f.type === 'month') c[f.key] = date.slice(0, 7);
      else if (f.type === 'time') c[f.key] = '10:15';
      else if (f.type === 'number') c[f.key] = '3';
      else if (f.type === 'select') c[f.key] = f.options[0];
      else if (f.type === 'table') {
        c[f.key] = (f.rows || ['1', '2']).map((r, j) => {
          const o = f.rows ? { row: r } : {};
          f.columns.forEach(col => { o[col.key] = opt.plan && col.stage === 'review' ? '' : col.label + (j + 1) + 'の内容'; });
          return o;
        });
      } else c[f.key] = f.label + 'の内容です。';
    });
    if (docType === 'diary') Object.assign(c, { attendance: '在籍12名／出席11名／欠席1名（発熱）', health: '特になし' });
    return Object.assign(c, over || {});
  }
  const fullDiary = (over) => fullContent('diary', over);

  function emailOf(who) { return USERS[who] || who; }
  function asUser(who, fn) {
    const email = emailOf(who);
    if (!fn) { g.as(email); return g; }
    const keep = g.state.user;
    g.as(email);
    try { return fn(g); } finally { g.as(keep); }
  }

  const stack = [];
  function snapshotState() { const snap = g.snapshot(); stack.push(snap); return snap; }
  function restoreState(snap) {
    const s0 = snap || stack.pop();
    if (!s0) throw new Error('restoreState: 写したものがありません');
    if (snap) { const i = stack.lastIndexOf(snap); if (i >= 0) stack.splice(i, 1); }
    g.restore(s0);
  }

  function sweepHandlers(asEmail, payloads, marker, opt) {
    opt = opt || {};
    payloads = payloads || {};
    const markers = [].concat(marker).filter(Boolean).map(String);
    const names = Object.keys(C().Handlers_()).filter(a => (opt.skip || []).indexOf(a) < 0);
    const base = g.snapshot();
    const keepUser = g.state.user;
    const out = [];
    try {
      names.forEach(action => {
        const list = payloads[action] !== undefined ? [].concat(payloads[action]) : [payloads['*'] || {}];
        list.forEach(payload => {
          g.restore(base);
          const aiFrom = g.state.aiSent.length, mailFrom = g.state.mails.length;
          g.as(emailOf(asEmail));
          let data, code = 'OK', error = '';
          try { data = g.api(action, cloneData(payload)); } catch (e) { code = e.code || 'ERROR'; error = String(e.message || e); }
          const texts = {
            response: JSON.stringify(data === undefined ? null : data) + '\n' + error,
            ai: JSON.stringify(g.state.aiSent.slice(aiFrom)),
            mail: JSON.stringify(g.state.mails.slice(mailFrom))
          };
          const leaks = Object.keys(texts).filter(k => markers.some(m => texts[k].indexOf(m) >= 0));
          out.push({ action, payload, code, error, leaks });
        });
      });
    } finally { g.restore(base); g.as(keepUser); }
    return out;
  }

  function peekShares(urlOrId) { return g.drive.shares(fileIdOf(urlOrId)) || []; }
  function aiMark() { return g.state.aiSent.length; }
  function aiBodiesSince(n) { return g.state.aiSent.slice(n || 0); }

  /**
   * 速さのテスト用に、記録（records）・記録の内容（bodies）・今年の変更履歴（history）へ行を直接書く。
   * 中身は f1・f2 の日誌・週案・ヒヤリハット・会議の記録・保護者への連絡を、この2年に散らしたもの。→ { ids, records, history }
   */
  function seedBulk(nRecords, nHistory) {
    const X = C();
    X.Db.reset();
    const enc = (table, h, obj) => {
      const d = X.TABLES[table], row = new Array(h.width).fill('');
      d.cols.forEach(c => {
        if (obj[c[0]] === undefined) return;
        const v = obj[c[0]];
        row[h.map[c[0]]] = c[2] === 'json' ? JSON.stringify(v) : c[2] === 'bool' ? (v ? 'TRUE' : 'FALSE') : v;
      });
      return row;
    };
    const append = (sheet, rows) => {
      const start = sheet.getLastRow();
      rows.forEach((r, i) => { sheet.data[start + i] = r; });
      if (sheet.maxRows < start + rows.length + 10) sheet.maxRows = start + rows.length + 500;
    };
    const facs = [s.f1, s.f2];
    const classes = X.Db.all('classes').filter(c => !c.deleted);
    const types = ['diary', 'diary', 'diary', 'diary', 'diary', 'diary', 'weekly', 'incident', 'minutes', 'notice'];
    const statuses = ['approved', 'approved', 'approved', 'approved', 'approved', 'approved', 'submitted', 'submitted', 'draft', 'returned'];
    const authors = [USERS.staff, USERS.leader, USERS.staff2];
    const base = Date.parse(today() + 'T00:00:00Z');
    const recSheet = X.Db.sheet('records'), bodySheet = X.Db.sheet('bodies');
    const hr = X.Db.header('records', recSheet), hb = X.Db.header('bodies', bodySheet);
    const recRows = [], bodyRows = [], ids = [];
    for (let i = 0; i < nRecords; i++) {
      const id = 'RB-' + String(i + 1).padStart(6, '0');
      const fid = facs[i % 10 < 7 ? 0 : 1];
      const docType = types[i % types.length];
      const perClass = X.DOC_TYPES[docType].perClass;
      const cls = perClass ? classes.filter(c => c.facilityId === fid)[i % 2] : null;
      const date = new Date(base - (i % 730) * 86400000).toISOString().slice(0, 10);
      const status = statuses[(i * 7) % statuses.length];
      const author = fid === s.f2 ? USERS.staff2 : authors[i % 2];
      const at = date + 'T17:00:00';
      ids.push(id);
      recRows.push(enc('records', hr, {
        id, facilityId: fid, classId: cls ? cls.id : '', docType, templateId: '', date, title: date + ' ' + X.DOC_TYPES[docType].label + (cls ? ' ' + cls.name : ''),
        summary: 'たくさんの記録 ' + (i + 1), facets: {}, status, approvals: status === 'approved' ? [{ type: 'approve', role: 'leader', roleLabel: '主任', name: '主任 美香', email: USERS.leader, at, comment: '' }] : [],
        createdBy: author, createdByName: '作成 者', createdAt: at, updatedBy: author, updatedAt: at, deleted: false, version: 1,
        submittedAt: status === 'draft' ? '' : at, contentBy: author, contentAt: at, conflictOf: '',
        // シートに直接書いた行（封印がない）。v6への更新のあとなので、確認済みは「アプリの外で変わった」と分かっている扱い（WS-A。spec 1.1-8）
        sealState: status === 'approved' ? 'changed' : ''
      }));
      bodyRows.push(enc('bodies', hb, { id, content: docType === 'diary' ? fullDiary({ date, children: '記録 ' + (i + 1) + ' の子どもの姿' }) : { date, body: '記録 ' + (i + 1) } }));
    }
    append(recSheet, recRows);
    append(bodySheet, bodyRows);
    const histName = X.Db.partName('history', today().slice(0, 4));
    const histSheet = X.Db.sheet('history', histName, true);
    const hh = X.Db.header('history', histSheet);
    const histRows = [];
    for (let j = 0; j < nHistory; j++) {
      const rid = ids.length ? ids[j % ids.length] : 'R-none';
      histRows.push(enc('history', hh, {
        id: 'HB-' + String(j + 1).padStart(6, '0'), at: today() + 'T09:00:00', email: USERS.staff, name: '先生 一郎', entity: 'records', entityId: rid,
        facilityId: s.f1, action: '更新', fields: 'c.children', before: { 'c.children': 'まえ' }, after: { 'c.children': 'あと' }
      }));
    }
    append(histSheet, histRows);
    X.Db.reset();
    return { ids, records: nRecords, history: nHistory };
  }

  return {
    assert, throwsCode, tryCode, fileIdOf, fullDiary, fullContent, asUser, snapshotState, restoreState,
    sweepHandlers, peekShares, aiMark, aiBodiesSince, seedBulk, loadSheets
  };
}

module.exports = { makeHelpers, throwsCode, tryCode, fileIdOf, loadSheets };
