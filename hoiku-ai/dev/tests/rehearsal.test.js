/**
 * 移行の練習と速さ — 統合のとき（spec 7.6-4・1.6・6.4.11 の速さ）
 *
 * 1) v6への更新の練習：前の版（v5）のデータ（dev/fixtures/v5-snapshot.json に、本物に近い数の記録・職員・前の版の共有を足したもの）を、
 *    本番と同じ区切り（Setup.runMaintenance・1回のロック3秒・1回の実行4分・続きは migrateStep のトリガー）で更新する。
 *    途中で2回、実行が6分の上限で切られたことにする（区切りのまん中：確認した版を足した直後／記録の行を書いて記録の内容を書く前）。
 *    → すべての行を確かめる（Approval.migrate・Access.migrate・RecordSave.backfill）・切れなかった更新と同じ結果
 *    → もう一度（何も変わらない）→ 元に戻す → 前の版の動き（前の版で確認・直す・作る）→ もう一度更新 → もう一度（何も変わらない）
 * 2) 速さ：seedBulk(20000, 60000) で、よく使う操作の読み書きの数と、ロックの中の読み方・時間（シートの時間の見積もり sheetCost）
 *
 * シートの時間の見積もり（g.state.sheetCost）：1回の呼び出し 60ms ＋ 読むセル 0.005ms・書くセル 0.02ms（本物の Apps Script に近い値）。
 */
'use strict';
const crypto = require('crypto');
const { createGas } = require('../gas-mock');

module.exports = function (t) {
  const { test, assert, g, USERS, f1, usagi, fullDiary, seedBulk } = t;
  const SHEET_COST = { callMs: 60, readCellMs: 0.005, writeCellMs: 0.02 };
  const START = '2026-12-02T20:00:00+09:00';
  const KEY = JSON.stringify({ id: 'k20261202', key: 'a1'.repeat(32) });
  const MIN = 60 * 1000;
  const SAKURA = 'F-v5-sakura', HIMAWARI = 'F-v5-himawari';
  const K = { usagi: 'K-v5-usagi', risu: 'K-v5-risu', momo: 'K-v5-momo' };
  const P = {
    sensei: { email: USERS.staff, name: '先生 一郎', role: 'staff', roleLabel: '保育者' },
    sensei2: { email: USERS.staff2, name: '保育 さくら', role: 'staff', roleLabel: '保育者' },
    shunin: { email: USERS.leader, name: '主任 美香', role: 'leader', roleLabel: '主任' },
    encho: { email: USERS.director, name: '園長 花子', role: 'director', roleLabel: '園長' },
    admin: { email: USERS.admin, name: '管理 次郎', role: 'admin', roleLabel: '管理者' },
    keiei: { email: USERS.hq, name: '経営 三郎', role: 'hq', roleLabel: '本部・経営' }
  };
  const quiet = (fn) => {
    const a = console.log, b = console.error, w = console.warn;
    console.log = console.error = console.warn = () => {};
    try { return fn(); } finally { console.log = a; console.error = b; console.warn = w; }
  };
  const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
  const canon = (v) => {
    if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
    return JSON.stringify(v === undefined ? null : v);
  };

  /* ---------- 前の版（v5）のデータ ---------- */

  /**
   * v5 のシート（fixture ＋ 足した行）と、行ごとの「こうなるはず」を作る。
   * 足すもの：作った人だけ・作った人＋管理者・2人・差し戻しのあと・削除・別保存・振り返りのある週案・本部の確認、
   * たくさんの日誌（nBulk 件。うさぎ組・りす組・もも組 × 日付。確認の形を8通りに）、利用記録を確認できる保育者・担当範囲のある管理者。
   * files：{ 記録ID: PDFのURL }（前の版の共有）
   */
  function v5Sheets(nBulk, files) {
    const S = JSON.parse(JSON.stringify(require('../fixtures/v5-snapshot.json').sheets));
    const R = S['記録'], B = S['記録の内容'], U5 = S['職員'];
    const head = R[0], col = (k) => { const i = head.indexOf(k); if (i < 0) throw new Error('列がない: ' + k); return i; };
    const base = R.find(r => r[0] === 'R-v5-legacy');
    const baseBody = JSON.parse(B.find(r => r[0] === 'R-v5-legacy')[1]);
    const weeklyBody = JSON.parse(B.find(r => r[0] === 'R-v5-weekly')[1]);
    const appr = (who, at, type) => Object.assign({ type: type || 'approve' }, { role: P[who].role, roleLabel: P[who].roleLabel, name: P[who].name, email: P[who].email, at, comment: type === 'return' ? '書き足してください' : '' });
    const add = (o) => {
      const r = base.slice();
      const set = (k, v) => { r[col(k)] = v; };
      set('記録ID', o.id); set('園ID', o.fid || SAKURA); set('クラスID', o.cls === undefined ? K.usagi : o.cls);
      set('書類の種類', o.docType || 'diary'); set('日付', o.date); set('タイトル', o.date.slice(5).replace('-', '/') + ' ' + (o.docType === 'weekly' ? '週案' : '保育日誌'));
      set('状態', o.status); set('確認・差し戻し', JSON.stringify(o.approvals || []));
      set('作成者', P[o.by].email); set('作成者名', P[o.by].name);
      const created = o.date + 'T17:00:00', content = o.contentAt || created;
      set('作成日時', created); set('更新者', P[o.by].email); set('更新日時', content); set('削除', o.deleted ? 'TRUE' : 'FALSE');
      set('版', o.version || 1); set('提出日時', o.status === 'draft' ? '' : o.date + 'T17:10:00');
      set('内容の更新者', P[o.by].email); set('内容の更新日時', content); set('別保存の元の記録ID', o.copyOf || '');
      set('PDF', (files && files[o.id]) || '');
      R.push(r);
      const body = o.docType === 'weekly' ? Object.assign({}, weeklyBody, { weekStart: o.date }, o.body || {}) : Object.assign({}, baseBody, { date: o.date, children: o.id + ' の子どもの姿' }, o.body || {});
      B.push([o.id, JSON.stringify(body)]);
    };
    // fixture の行の PDF
    R.slice(1).forEach(r => { if (files && files[r[0]]) r[col('PDF')] = files[r[0]]; });
    // 名前のある行
    add({ id: 'R-v5-self-leader', cls: K.risu, date: '2026-10-12', by: 'shunin', status: 'approved', approvals: [appr('shunin', '2026-10-12T18:00:00')] });
    add({ id: 'R-v5-creator-admin', cls: K.risu, date: '2026-10-13', by: 'shunin', status: 'approved', approvals: [appr('shunin', '2026-10-13T18:00:00'), appr('admin', '2026-10-13T18:30:00')] });
    add({ id: 'R-v5-two', date: '2026-10-14', by: 'sensei', status: 'approved', approvals: [appr('shunin', '2026-10-14T18:00:00'), appr('encho', '2026-10-14T18:30:00')] });
    add({ id: 'R-v5-after-return', date: '2026-10-15', by: 'sensei', status: 'approved', approvals: [appr('encho', '2026-10-15T18:00:00', 'return'), appr('shunin', '2026-10-15T18:20:00')] });
    add({ id: 'R-v5-deleted', date: '2026-10-16', by: 'sensei', status: 'approved', deleted: true, approvals: [appr('shunin', '2026-10-16T18:00:00')] });
    add({ id: 'R-v5-copy', date: '2026-10-01', by: 'shunin', status: 'draft', copyOf: 'R-v5-legacy' });
    add({ id: 'R-v5-weekly-review', docType: 'weekly', date: '2026-10-12', by: 'sensei', status: 'approved', approvals: [appr('encho', '2026-10-17T18:00:00')], body: { reflection: '秋の自然にたくさんふれた。' } });
    add({ id: 'R-v5-hq', fid: HIMAWARI, cls: K.momo, date: '2026-10-16', by: 'sensei2', status: 'approved', approvals: [appr('keiei', '2026-10-16T18:00:00')] });
    // たくさんの日誌（クラス × 日付で1件ずつ）
    for (let i = 0; i < nBulk; i++) {
      const cls = ['usagi', 'risu', 'momo'][i % 3];
      const date = addDays('2025-04-01', Math.floor(i / 3));
      const by = cls === 'usagi' ? 'sensei' : cls === 'risu' ? 'shunin' : 'sensei2';
      const at = date + 'T18:00:00';
      const shape = Math.floor(i / 3) % 8;
      const o = { id: 'R-v5-b' + String(i + 1).padStart(5, '0'), fid: cls === 'momo' ? HIMAWARI : SAKURA, cls: K[cls], date, by };
      if (cls === 'momo') {
        // ひまわりこども園には主任・園長の職員がいないので、本部の確認・確認待ち・下書きだけ
        Object.assign(o, [{ status: 'approved', approvals: [appr('keiei', at)] }, { status: 'submitted' }, { status: 'draft' }, { status: 'approved', approvals: [appr('admin', at)] }][shape % 4]);
      } else if (shape === 0) Object.assign(o, { status: 'approved', approvals: [appr('encho', at)] });
      else if (shape === 1) Object.assign(o, { status: 'approved', approvals: [appr('shunin', at)] });    // りす組は主任が作った（自分で確認）
      else if (shape === 2) Object.assign(o, { status: 'approved', approvals: [appr('admin', at)] });
      else if (shape === 3) Object.assign(o, { status: 'approved', approvals: [appr('encho', at)], version: 2, contentAt: date + 'T19:00:00' });
      else if (shape === 4) Object.assign(o, { status: 'submitted' });
      else if (shape === 5) Object.assign(o, { status: 'draft' });
      else if (shape === 6) Object.assign(o, { status: 'returned', approvals: [appr('encho', at, 'return')] });
      else Object.assign(o, { status: 'approved', approvals: [appr('shunin', at), appr('encho', date + 'T18:30:00')] });
      add(o);
    }
    // 職員：利用記録を確認できる保育者（→ 外す）・担当範囲のある管理者（→ そのまま）
    const uh = U5[0];
    const urow = (o) => uh.map(k => o[k] !== undefined ? o[k] : '');
    U5.push(urow({ 'メールアドレス': 'hoiku3@example-hoiku.jp', '氏名': '保育 三子', '所属園ID': SAKURA, '役割': '保育者', '担当クラスID': K.usagi, '利用記録を確認できる': 'TRUE', '利用記録を確認できる園（園ID / *）': SAKURA, '状態': '利用中', '表示設定': '{}', '削除': 'FALSE', '登録日時': '2026-04-01T09:00:00', '更新日時': '2026-04-01T09:00:00', '更新者': USERS.admin }));
    U5.push(urow({ 'メールアドレス': 'kanri2@example-hoiku.jp', '氏名': '管理 四郎', '所属園ID': '', '役割': '管理者', '担当する園（本部用・園IDをカンマ区切り / * はすべて）': SAKURA, '利用記録を確認できる': 'TRUE', '利用記録を確認できる園（園ID / *）': SAKURA, '状態': '利用中', '表示設定': '{}', '削除': 'FALSE', '登録日時': '2026-04-01T09:00:00', '更新日時': '2026-04-01T09:00:00', '更新者': USERS.admin }));
    return S;
  }

  /** v5 の記録の行から、更新のあと「こうなるはず」（実装を使わずに、spec 2.7-4 の決まりで） */
  function expectOf(S) {
    const R = S['記録'], head = R[0], c = (k) => head.indexOf(k);
    const roles = {};
    S['職員'].slice(1).forEach(u => { roles[u[0]] = u[3]; });
    const out = {};
    R.slice(1).forEach(r => {
      const id = r[c('記録ID')], status = r[c('状態')], deleted = r[c('削除')] === 'TRUE';
      const approvals = JSON.parse(r[c('確認・差し戻し')] || '[]'), creator = r[c('作成者')];
      const docType = r[c('書類の種類')], cls = r[c('クラスID')], copy = !!r[c('別保存の元の記録ID')];
      const e = { status, cycle: null, sealed: false, why: '', counting: [] };
      e.slotKey = deleted || copy || docType === 'incident' ? '' : docType + '|' + cls + '|' + r[c('日付')];
      if (!deleted && (status === 'submitted' || status === 'recheck')) e.cycle = 1;
      if (!deleted && status === 'approved') {
        let from = 0;
        approvals.forEach((a, i) => { if (a.type === 'return') from = i + 1; });
        const counting = approvals.slice(from).filter(a => a.type === 'approve' && a.email !== creator && a.role !== 'admin' && roles[a.email] !== '管理者');
        const last = counting[counting.length - 1];
        if (!counting.length) Object.assign(e, { status: 'recheck', cycle: 1, why: '確認のやり直しが必要（自分で確認していたため）' });
        else if (last.at < r[c('内容の更新日時')]) Object.assign(e, { status: 'recheck', cycle: 1, why: '確認のやり直しが必要（確認のあとに内容が直されていたため）' });
        else Object.assign(e, { sealed: true, cycle: 0, counting: counting.map(a => a.name) });
        // 計画と振り返りの書類：振り返りが空なら計画の段階の確認済み（final ではない）
        if (e.sealed && docType === 'weekly') e.stage = /reflection/.test(id) || id === 'R-v5-weekly-review' ? 'review' : 'plan';
      }
      out[id] = e;
    });
    return out;
  }

  /** v5 のデータの法人を作る（初期設定のあと、シートを v5 のものに入れかえる）。鍵は同じものを置く（2つの法人の結果をくらべるため） */
  function v5Gas(nBulk, makeFiles) {
    const h = createGas({ owner: USERS.admin });
    h.as(USERS.admin);
    quiet(() => h.call('setup'));
    h.state.now = START;
    const files = makeFiles ? makeFiles(h) : {};
    const S = v5Sheets(nBulk, files);
    t.loadSheets(h, S);
    ['MIGRATED_V6', 'V6_BANNERS'].forEach(k => { delete h.state.props[k]; });
    h.state.props.INTEGRITY_KEY = KEY;
    h.state.props.OWNER_EMAIL = USERS.admin;
    h.context.Setup.dropTriggers();
    h.state.sheetCost = SHEET_COST;
    return { h, S, files, expect: expectOf(S) };
  }

  const asMenu = (h, fn) => h.withContext({ call: 'menu', user: USERS.admin }, () => { h.state.uiResponses = [{ button: 'YES' }]; return fn(); });

  /**
   * 1回の実行（メニューかトリガー）。cut があれば、cut(ev) が true になった書きこみの直後に、実行が6分の上限で切られたことにする
   * （そのときのシート・プロパティ・トリガーに戻し、時計を実行のはじめから6分後に）→ { cut, spent, locks }
   */
  function execute(h, fn, cut) {
    let snap = null;
    if (cut) h.state.onWrite = [ev => { if (!snap && cut(ev)) snap = h.snapshot(); }];
    h.resetIo();   // ロックの記録は実行ごとに（写すときに軽く）
    const t0 = h.now(), from = 0;
    try { quiet(fn); } finally { h.state.onWrite = []; }
    const spent = h.now() - t0;
    const locks = h.state.lockLog.slice(from).filter(l => !l.busy);
    if (!snap) return { cut: false, spent, locks };
    // 切れた実行の中で写したので、どこから動かしたか（トリガー・メニュー）も写っている。実行の外（Webアプリ）に戻す
    const who = { callContext: h.state.callContext, effectiveUser: h.state.effectiveUser, user: h.state.user, uiResponses: h.state.uiResponses };
    h.restore(snap);
    Object.assign(h.state, who);
    h.state.onWrite = [];
    h.state.now = t0 + 6 * MIN;
    return { cut: true, spent, locks };
  }

  /** 更新が終わるまで、続きのトリガー（migrateStep）を時間どおりに動かす。cuts：[cut(ev) | null, …]（実行ごと）→ 実行の記録 */
  function runAll(h, cuts) {
    const runs = [];
    let guard = 0;
    while (h.state.props.MAINTENANCE && guard++ < 60) {
      const due = h.state.triggers.filter(x => x.handler === 'migrateStep' && !x.fired);
      assert.strictEqual(due.length, 1, '続きのトリガーが1つでない: ' + JSON.stringify(h.state.triggers.map(x => [x.handler, x.dueAt, x.fired])));
      h.state.now = Math.max(h.now(), due[0].dueAt) + 1000;
      const cut = cuts && cuts.length ? cuts.shift() : null;
      runs.push(execute(h, () => {
        const res = h.runTriggers({ handler: 'migrateStep' });
        assert(res.length === 1 && res[0].ok, JSON.stringify(res));
      }, cut));
    }
    assert(!h.state.props.MAINTENANCE, '更新が終わらない');
    return runs;
  }

  /** 1回の実行の時間とロック：実行は6分より短く（4分＋1区切り）、1回のロックは3秒まで */
  function assertBudget(runs, label) {
    runs.filter(r => !r.cut).forEach((r, i) => {
      assert(r.spent < 5 * MIN, label + ' の ' + (i + 1) + ' 回目の実行が ' + Math.round(r.spent / 1000) + ' 秒（6分の上限に近い）');
    });
    runs.forEach(r => r.locks.forEach(l => assert(l.heldMs <= 3000, label + '：ロックを ' + l.heldMs + ' ミリ秒持っていた')));
  }

  const sheetText = (h, name) => { const s = h.db().getSheetByName(name); return s ? JSON.stringify(s.data.filter(r => r && r.some(v => v !== '' && v !== null && v !== undefined))) : ''; };
  const partNames = (h, base) => h.db().getSheets().map(s => s.name).filter(n => n === base || n.indexOf(base + '_') === 0).sort();
  const dump = (h) => ['記録', '記録の内容', '職員', '設定'].concat(partNames(h, '確認した版')).map(n => n + '\n' + sheetText(h, n)).join('\n');
  const historyOf = (h) => {
    const C = h.context;
    C.Db.reset();
    return C.Db.parts('history').reduce((a, p) => a.concat(C.Db.all('history', C.Db.partName('history', p))), []);
  };
  const snapshotsOf = (h) => {
    const C = h.context;
    C.Db.reset();
    return C.Db.parts('approvedVersions').reduce((a, p) => a.concat(C.Db.all('approvedVersions', C.Db.partName('approvedVersions', p))), []);
  };

  /** すべての行を確かめる（Approval.migrate・RecordSave.backfill・Access.migrate の約束） */
  function checkRows(h, expect, label) {
    const C = h.context;
    C.Db.reset(); C.Settings.reset();
    const recs = C.Db.all('records'), bodies = {};
    C.Db.all('bodies').forEach(b => { bodies[b.id] = b; });
    assert.strictEqual(recs.length, Object.keys(expect).length, label + '：記録の数');
    const snaps = snapshotsOf(h), snapCount = {};
    snaps.forEach(s => { const k = s.recordId + '|' + s.version + '|' + s.stage; snapCount[k] = (snapCount[k] || 0) + 1; });
    const hist = historyOf(h).filter(x => /^確認のやり直しが必要/.test(x.action));
    const histCount = {};
    hist.forEach(x => { histCount[x.entityId] = (histCount[x.entityId] || 0) + 1; });
    let sealed = 0, rechecked = 0;
    recs.forEach(r => {
      const e = expect[r.id], b = bodies[r.id], where = label + '：' + r.id;
      assert(e, where + ' は知らない記録');
      assert.strictEqual(r.schemaV, 6, where + ' の schemaV');
      assert.strictEqual(r.status, e.status, where + ' の状態');
      assert.strictEqual(String(r.slotKey || ''), e.slotKey, where + ' の書類の枠');
      if (e.cycle !== null) assert.strictEqual(Number(r.cycle), e.cycle, where + ' の提出の回');
      // 記録の内容：内容の版・指紋（RecordSave.backfill）
      assert.strictEqual(Number(b.bodyVersion), Number(r.version), where + ' の内容の版');
      assert.strictEqual(b.contentHash, crypto.createHash('sha256').update(C.U.canonicalJson(b.content), 'utf8').digest('hex'), where + ' の内容の指紋');
      if (e.sealed) {
        sealed++;
        assert.strictEqual(r.sealState, 'ok', where + ' の封印の状態');
        assert.strictEqual(Number(r.approvedVersion), Number(r.version), where + ' の確認した版');
        assert.strictEqual(C.Approval.verify(r, b).state, 'ok', where + ' の封印が合わない');
        const st = C.Approval.stamps(r, b);
        assert.strictEqual(String(r.stage || ''), e.stage || '', where + ' の段階');
        if (e.stage === 'plan') {
          assert.strictEqual(st.final, false, where + ' の計画の段階が final');
          assert(C.Approval.planSealOf(b), where + ' に計画の確認がない');
        } else {
          assert.strictEqual(st.final, true, where + ' の確認印が final でない');
          assert.strictEqual(st.code, r.approvedCode, where + ' の確認コード');
        }
        e.counting.forEach(n => assert(String(r.approvedBy).indexOf(n) >= 0, where + ' の確認した人に ' + n + ' がない: ' + r.approvedBy));
        assert(!/管理 次郎/.test(r.approvedBy), where + ' の確認した人に管理者がいる');
        const k = r.id + '|' + r.version + '|' + r.stage;
        assert.strictEqual(snapCount[k], 1, where + ' の確認した版の行の数: ' + snapCount[k]);
        const row = snaps.find(s => s.recordId === r.id);
        assert.strictEqual(C.Approval.verifyRow(row), 'ok', where + ' の確認した版の行の封印');
        assert(/^V-v6-/.test(row.id), where + ' の確認した版の行のID');
      } else {
        assert(!snaps.some(s => s.recordId === r.id), where + ' に確認した版の行がある');
      }
      if (e.why) {
        rechecked++;
        assert.strictEqual(histCount[r.id], 1, where + ' の「確認のやり直しが必要」の数: ' + histCount[r.id]);
        assert.strictEqual(hist.find(x => x.entityId === r.id).action, e.why, where + ' の理由');
        assert.strictEqual(C.Approval.stamps(r, b).final, false, where + ' が final');
      } else assert(!histCount[r.id], where + ' に「確認のやり直しが必要」がある');
    });
    assert(sealed > 100 && rechecked > 100, label + '：封印 ' + sealed + '・再確認待ち ' + rechecked);
    // 職員（Access.migrate）
    const users = {};
    C.Db.all('users').forEach(u => { users[u.email] = u; });
    assert.strictEqual(users[USERS.admin].scope, '*', '担当範囲が空欄の管理者が * にならない');
    assert.strictEqual(users['kanri2@example-hoiku.jp'].scope, SAKURA, '担当範囲のある管理者が変わった');
    assert.strictEqual(users['kanri2@example-hoiku.jp'].auditor, true, '管理者の利用記録の確認が外れた');
    assert.strictEqual(users[USERS.hq].auditor, true, '本部の利用記録の確認が外れた');
    [USERS.leader, 'hoiku3@example-hoiku.jp'].forEach(e => {
      assert.strictEqual(users[e].auditor, false, e + ' の利用記録の確認が外れていない');
      assert.strictEqual(String(users[e].auditScope || ''), '', e + ' の利用記録の範囲');
    });
    const names = JSON.parse(JSON.stringify((C.Setup.banners().auditorCleared || {}).names || []));
    assert.deepStrictEqual(names.slice().sort(), ['主任 美香（主任）', '保育 三子（保育者）'].sort(), '管理者へのお知らせ: ' + JSON.stringify(names));
    // 設定
    assert.strictEqual(C.Settings.stored('approveRoute.diary'), 'any');
    assert.strictEqual(C.Settings.stored('approveRoute.incident'), 'director');
    assert.strictEqual(C.Settings.stored('staffView'), 'class');
    assert.strictEqual(C.Settings.stored('approveFlow'), 'any');
    return { sealed, rechecked };
  }

  /* ---------- 前の版（v5）の画面がすること（v5 の Records.setStatus・save と同じ書き方。v6 の列は読んだまま残す） ---------- */
  function v5Write(h) {
    const C = h.context;
    const sh = () => h.db().getSheetByName('記録');
    const bsh = () => h.db().getSheetByName('記録の内容');
    const col = (s, k) => s.data[0].indexOf(k);
    const rowOf = (s, id) => s.data.findIndex((r, i) => i > 0 && r && r[0] === id);
    const now = () => C.U.now();
    return {
      approve(id, who) {
        const s = sh(), r = rowOf(s, id);
        const list = JSON.parse(s.data[r][col(s, '確認・差し戻し')] || '[]').filter(a => !(a.email === P[who].email && a.type === 'approve'));
        list.push({ type: 'approve', role: P[who].role, roleLabel: P[who].roleLabel, name: P[who].name, email: P[who].email, at: now(), comment: '' });
        s.data[r][col(s, '確認・差し戻し')] = JSON.stringify(list);
        s.data[r][col(s, '状態')] = 'approved';
        s.data[r][col(s, '更新日時')] = now(); s.data[r][col(s, '更新者')] = P[who].email;
        C.Db.reset();
      },
      edit(id, who, patch) {
        const s = sh(), r = rowOf(s, id), b = bsh(), br = rowOf(b, id);
        const content = Object.assign(JSON.parse(b.data[br][col(b, '内容')]), patch);
        b.data[br][col(b, '内容')] = JSON.stringify(content);
        s.data[r][col(s, '版')] = Number(s.data[r][col(s, '版')]) + 1;
        s.data[r][col(s, '内容の更新者')] = P[who].email; s.data[r][col(s, '内容の更新日時')] = now();
        s.data[r][col(s, '更新者')] = P[who].email; s.data[r][col(s, '更新日時')] = now();
        C.Db.reset();
      },
      create(id, who, cls, date, status) {
        const s = sh(), b = bsh();
        const row = s.data[rowOf(s, 'R-v5-legacy')].slice(0, s.data[0].length).map(() => '');
        const set = (k, v) => { row[col(s, k)] = v; };
        set('記録ID', id); set('園ID', SAKURA); set('クラスID', cls); set('書類の種類', 'diary'); set('書式ID', ''); set('日付', date);
        set('タイトル', date.slice(5).replace('-', '/') + ' 保育日誌'); set('概要', ''); set('集計用', '{}'); set('状態', status); set('確認・差し戻し', '[]');
        set('作成者', P[who].email); set('作成者名', P[who].name); set('作成日時', now()); set('更新者', P[who].email); set('更新日時', now());
        set('削除', 'FALSE'); set('版', 1); set('提出日時', now()); set('内容の更新者', P[who].email); set('内容の更新日時', now()); set('別保存の元の記録ID', '');
        s.data.push(row);
        const brow = b.data[0].map(() => '');
        brow[col(b, '記録ID')] = id;
        brow[col(b, '内容')] = JSON.stringify(fullDiary({ date }));
        b.data.push(brow);
        C.Db.reset();
      }
    };
  }

  /* ===================================================================== */

  test('v6への更新の練習（spec 7.6-4）：v5 のデータ → 本番と同じ区切りで更新（途中で2回、6分の上限で切れる）→ すべての行を確かめる → もう一度（変わらない）→ 元に戻す → 前の版の動き → もう一度更新', () => {
    const N = 6600;
    // 前の版の共有：前の版で自動で保管した PDF（さくら保育園のフォルダ）を、人に直接共有していた
    const makeFiles = (h) => {
      const C = h.context;
      const folder = C.Folders.get(['書類', 'さくら保育園']);
      const mk = (name) => folder.createFile(name, 'pdf', 'application/pdf');
      const f1 = mk('10_01 保育日誌 うさぎ組.pdf'), f2 = mk('10_14 保育日誌 うさぎ組.pdf');
      const opt = { sendNotificationEmail: false };
      C.Drive.Permissions.create({ role: 'reader', type: 'user', emailAddress: USERS.staff }, f1.getId(), opt);       // うさぎ組の担任 → 残す
      C.Drive.Permissions.create({ role: 'reader', type: 'user', emailAddress: USERS.staff2 }, f1.getId(), opt);      // ほかの園の人 → 外す
      C.Drive.Permissions.create({ role: 'reader', type: 'user', emailAddress: 'hogosha@example-hoiku.jp' }, f1.getId(), opt);   // 職員でない人 → 外す
      C.Drive.Permissions.create({ role: 'writer', type: 'user', emailAddress: USERS.leader }, f2.getId(), opt);      // 主任 → 残す
      return { 'R-v5-legacy': f1.getUrl(), 'R-v5-two': f2.getUrl() };
    };
    const W = v5Gas(N, makeFiles);
    const h = W.h, C = h.context;
    const sharesBefore = JSON.stringify(Object.keys(W.files).map(id => t.fileIdOf(W.files[id])).map(fid => h.drive.shares(fid)));

    // 切れなかった更新（くらべる相手）：同じデータ・同じ鍵・同じ時計
    const ref = v5Gas(N, null);
    // 同じ URL の文字（ドライブのファイルはなくてよい。更新はドライブにさわらない）
    const refRec = ref.h.db().getSheetByName('記録');
    const pdfCol = refRec.data[0].indexOf('PDF');
    refRec.data.forEach((r, i) => { if (i > 0 && W.files[r[0]]) r[pdfCol] = W.files[r[0]]; });
    ref.h.context.Db.reset();
    const refRuns = [execute(ref.h, () => asMenu(ref.h, () => ref.h.call('menuMigrateV6')))].concat(runAll(ref.h));
    assertBudget(refRuns, '切れなかった更新');
    assert(refRuns.length >= 2, '続きのトリガー（migrateStep）を使っていない: ' + refRuns.length);

    // 1回目の実行（メニュー）：記録の手順の2つめ以降の区切りのまん中（確認した版を1行足した直後）で切れる
    const cur = () => C.Setup.migrationState() || {};
    const cutMid = (ev) => ev.inLock && ev.table === 'approvedVersions' && ev.op === 'insert' && cur().step === 3 && cur().open && cur().open.from > 0;
    const first = execute(h, () => asMenu(h, () => h.call('menuMigrateV6')), cutMid);
    assert(first.cut, '1回目の実行が切れていない');
    // 切れたあと：アプリは「読むだけ」のまま（書きかけは端末に残る）・見守りのトリガーが1つ（7分後）
    assert(h.state.props.MAINTENANCE, '切れたのに更新中の印がない');
    const open = cur().open;
    assert(open && open.step === 3 && open.from > 0, '切れた区切りが残っていない: ' + JSON.stringify(cur()));
    assert.strictEqual(h.state.triggers.filter(x => x.handler === 'migrateStep' && !x.fired).length, 1, '見守りのトリガーがない');
    h.as(USERS.staff);
    t.throwsCode(() => h.api('records.save', { docType: 'diary', facilityId: SAKURA, classId: K.usagi, content: fullDiary({ date: '2026-11-30' }) }), 'MAINTENANCE');
    const list0 = h.api('records.list', { limit: 5, from: '2020-01-01' });
    assert(list0.total > 100, '更新中に一覧が読めない');
    // 途中：まだの確認済みは前の決まりの印（final:false・「更新中」）、済んだ確認済みは final:true
    C.Db.reset();
    const half = C.Db.all('records').filter(r => r.status === 'approved' && !r.deleted);
    const doneRow = half.find(r => r.schemaV === 6 && r.sealState === 'ok'), todoRow = half.find(r => r.schemaV !== 6 && r.schemaV !== 5);
    assert(doneRow && todoRow, '途中の行がない');
    assert.strictEqual(C.Approval.stamps(doneRow, C.Db.get('bodies', doneRow.id)).final, true);
    const st = C.Approval.stamps(todoRow, C.Db.get('bodies', todoRow.id));
    assert.strictEqual(st.final, false);
    assert.strictEqual(st.note, '更新中のため確認コードはまだありません');

    // 続き（見守りのトリガーから）。2回目の実行は、記録の行を書いて記録の内容を書く前に切れる
    const cutTorn = (ev) => ev.inLock && ev.table === 'records' && ev.op === 'update' && cur().step === 3 && cur().open && cur().open.from > open.from;
    const runs = runAll(h, [cutTorn]);
    assert(runs[0].cut, '2回目の実行が切れていない');
    assertBudget([first].concat(runs), '切れた更新');
    assert(runs.length >= 2, '続きの実行が少ない: ' + runs.length);
    assert.deepStrictEqual(h.state.triggers.filter(x => x.handler === 'migrateStep'), [], '続きのトリガーが残っている');
    assert(C.Setup.migrated(), '更新が終わっていない');

    // 切れなかった更新と同じ結果（記録・記録の内容・職員・設定・確認した版。変更履歴は時刻のほか同じ）
    assert.strictEqual(dump(h), dump(ref.h), '途中で切れた更新の結果が、切れなかった更新とちがう');
    const hk = (list) => list.map(x => x.id + '|' + x.entityId + '|' + x.action).sort().join('\n');
    assert.strictEqual(hk(historyOf(h)), hk(historyOf(ref.h)), '変更履歴がちがう（二重に足した？）');

    // すべての行を確かめる
    const counts = checkRows(h, W.expect, '更新のあと');

    // 前の版の共有：更新はさわらない。「今までの共有を調べる」がまだ（進み具合）→ 調べるだけ → 外す
    assert.strictEqual(JSON.stringify(Object.keys(W.files).map(id => t.fileIdOf(W.files[id])).map(fid => h.drive.shares(fid))), sharesBefore, '更新で共有が変わった');
    h.as(USERS.admin);
    const cl = h.api('settings.get', {}).checklist.find(c => c.key === 'shareScan');
    assert(cl && !cl.done, '「今までの共有を調べる」が済んだことになっている');
    const dry = quiet(() => h.api('shares.scan', { dryRun: true }));
    const key = (x) => x.fileName + '|' + x.email;
    const revoke = dry.toRevoke.map(key).filter(k => /保育日誌/.test(k)).sort();
    assert.deepStrictEqual(revoke, ['10_01 保育日誌 うさぎ組.pdf|' + USERS.staff2, '10_01 保育日誌 うさぎ組.pdf|hogosha@example-hoiku.jp'].sort(), JSON.stringify(dry.toRevoke));
    const keep = dry.toKeep.map(key).filter(k => /保育日誌/.test(k)).sort();
    assert.deepStrictEqual(keep, ['10_01 保育日誌 うさぎ組.pdf|' + USERS.staff, '10_14 保育日誌 うさぎ組.pdf|' + USERS.leader].sort(), JSON.stringify(dry.toKeep));
    quiet(() => h.api('shares.scan', { confirm: true }));
    const after = h.drive.shares(t.fileIdOf(W.files['R-v5-legacy'])).map(x => x.email);
    assert(after.indexOf(USERS.staff) >= 0 && after.indexOf(USERS.staff2) < 0 && after.indexOf('hogosha@example-hoiku.jp') < 0, JSON.stringify(after));
    assert(h.api('settings.get', {}).checklist.find(c => c.key === 'shareScan').done, '調べたあとも「まだ」');

    // v6 の動き（役割ごと）：担任はうさぎ組と園全体の書類だけ・りす組の日誌は「見つからない」・ほかの園は見えない
    h.as(USERS.staff);
    const mine = h.api('records.list', { limit: 999, from: '2020-01-01' });
    assert(mine.total > 100 && mine.items.every(x => x.facilityId === SAKURA && (!x.classId || x.classId === K.usagi)), '担任に見える記録: ' + JSON.stringify(mine.items.filter(x => x.classId && x.classId !== K.usagi).slice(0, 2)));
    t.throwsCode(() => h.api('records.get', { id: 'R-v5-draft' }), 'NOT_FOUND');
    t.throwsCode(() => h.api('records.get', { id: 'R-v5-hq' }), 'NOT_FOUND');
    assert.strictEqual(h.api('records.get', { id: 'R-v5-legacy' }).stamps.final, true);
    // 管理者（担当範囲が空欄 → *）は両方の園、本部も両方
    h.as(USERS.admin);
    const all = h.api('records.list', { limit: 5, from: '2020-01-01' }).total;
    h.as(USERS.hq);
    assert.strictEqual(h.api('records.list', { limit: 5, from: '2020-01-01' }).total, all);
    h.as(USERS.staff2);
    assert(h.api('records.list', { limit: 999, from: '2020-01-01' }).items.every(x => x.facilityId === HIMAWARI), 'ほかの園の記録が見える');
    // 再確認待ちを園長が確かめる → 確認コードつき
    h.as(USERS.director);
    const rv = h.api('records.review', {});
    const recheckItem = (rv.items || []).find(x => x.id === 'R-v5-admin-only');
    assert(recheckItem, '再確認待ちが確認待ちの一覧にない');
    const rc = h.api('records.get', { id: 'R-v5-admin-only' });
    assert.strictEqual(rc.status, 'recheck');
    const ok = h.api('records.status', { id: rc.id, action: 'approve', version: rc.version });
    assert.strictEqual(ok.status, 'approved');
    assert.strictEqual(h.api('records.get', { id: rc.id }).stamps.final, true);

    // もう一度：何も変わらない
    const once = dump(h);
    const again = execute(h, () => asMenu(h, () => C.Setup.migrateV6()));
    assert.strictEqual(dump(h), once, 'もう一度動かしたら変わった');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(C.Setup.migrationState().changed)), { keys: 0, settings: 0, users: 0, records: 0, protect: 0 });
    assertBudget([again], 'もう一度の更新');

    // 元に戻す（本番と同じ区切り）：再確認待ちは確認待ちに・データの版は「元に戻した」（5）・前の版の列はそのまま
    const unRuns = [execute(h, () => asMenu(h, () => h.call('menuUnmigrateV6')))].concat(runAll(h));
    assertBudget(unRuns, '元に戻す');
    C.Db.reset(); C.Settings.reset();
    const v5Status = ['draft', 'submitted', 'returned', 'approved'];
    const back = C.Db.all('records');
    back.forEach(r => {
      assert(v5Status.indexOf(r.status) >= 0, r.id + ' の状態が前の版にない: ' + r.status);
      assert.strictEqual(r.schemaV, 5, r.id + ' のデータの版');
    });
    assert.strictEqual(C.Settings.stored('approveFlow'), 'any');
    assert(!C.Setup.migrated());
    // 前の版の動き：前の版の列（見出しの順も）はそのまま。状態は再確認待ちだったものだけ確認待ち
    const v5 = W.S['記録'], v5head = v5[0], now5 = h.db().getSheetByName('記録').data;
    assert.deepStrictEqual(now5[0].slice(0, v5head.length), v5head, '前の版の見出しが変わった');
    const byId = {};
    now5.slice(1).forEach(r => { byId[r[0]] = r; });
    v5.slice(1).forEach(row => {
      v5head.forEach((k, i) => {
        let want = String(row[i]);
        if (k === '状態' && W.expect[row[0]].status === 'recheck') want = 'submitted';
        if (row[0] === 'R-v5-admin-only' && ['状態', '確認・差し戻し', '更新日時', '更新者'].indexOf(k) >= 0) return;   // v6 で園長が確認した
        assert.strictEqual(String(byId[row[0]][i]), want, row[0] + ' の「' + k + '」');
      });
      JSON.parse(byId[row[0]][v5head.indexOf('確認・差し戻し')]).forEach(a => ['type', 'role', 'roleLabel', 'name', 'email', 'at'].forEach(k => assert(a[k] !== undefined, row[0] + ' の確認の記録に ' + k + ' がない')));
    });
    // 元に戻したあと、v6 の画面がまだ開いていても「アプリの外で変わった」にしない（前の決まりの印・final:false）
    h.as(USERS.director);
    const lg = h.api('records.get', { id: 'R-v5-legacy' });
    assert.strictEqual(lg.integrity, 'ok');
    assert.strictEqual(lg.stamps.final, false);

    // 前の版に戻していたあいだに：再確認待ちだった日誌を主任が確認・確認済みの日誌を主任が直す・新しい日誌を作って確認・
    // v6 で確認した日誌を園長が直す・確認待ちを差し戻す
    const v5w = v5Write(h);
    h.state.now = h.now() + 86400000;
    v5w.approve('R-v5-admin-self', 'shunin');
    v5w.edit('R-v5-legacy', 'shunin', { reflection: '前の版で直した反省。' });
    v5w.create('R-v5-during', 'sensei', K.usagi, '2026-12-03', 'submitted');
    h.state.now = h.now() + 60000;
    v5w.approve('R-v5-during', 'shunin');
    v5w.edit('R-v5-admin-only', 'encho', { health: '前の版で書き足した。' });
    const sub = Object.keys(W.expect).find(id => W.expect[id].status === 'submitted' && /^R-v5-b/.test(id));

    // もう一度更新（元に戻したあと）：前の版で確認したものは前の決まりで封印・直したものは再確認待ち・ほかは変わらない
    const sealBefore = {};
    C.Db.reset();
    C.Db.all('records').forEach(r => { sealBefore[r.id] = r.approvedCode; });
    const reRuns = [execute(h, () => asMenu(h, () => h.call('menuMigrateV6')))].concat(runAll(h));
    assertBudget(reRuns, 'もう一度の更新（元に戻したあと）');
    assert(C.Setup.migrated());
    C.Db.reset();
    const get = (id) => C.Db.get('records', id), body = (id) => C.Db.get('bodies', id);
    const sealedOk = (id) => {
      const r = get(id), b = body(id);
      assert.strictEqual(r.status, 'approved', id + ' の状態');
      assert.strictEqual(C.Approval.verify(r, b).state, 'ok', id + ' の封印');
      assert.strictEqual(C.Approval.stamps(r, b).final, true, id + ' の確認印');
    };
    sealedOk('R-v5-admin-self');
    assert(/主任 美香/.test(get('R-v5-admin-self').approvedBy) && !/管理 次郎/.test(get('R-v5-admin-self').approvedBy), get('R-v5-admin-self').approvedBy);
    sealedOk('R-v5-during');
    assert.strictEqual(get('R-v5-legacy').status, 'recheck');
    assert.strictEqual(get('R-v5-admin-only').status, 'recheck');
    const reWhy = (id) => historyOf(h).filter(x => x.entityId === id && /^確認のやり直しが必要/.test(x.action)).map(x => x.action);
    assert.deepStrictEqual(reWhy('R-v5-legacy'), ['確認のやり直しが必要（確認のあとに内容が直されていたため）']);
    assert.deepStrictEqual(reWhy('R-v5-admin-only'), ['確認のやり直しが必要（自分で確認していたため）', '確認のやり直しが必要（前の版に戻していたあいだに確認・内容が変わったため）']);
    assert(get('R-v5-admin-only').cycle > 1, '前の提出の回の確認を数えてしまう: ' + get('R-v5-admin-only').cycle);
    // 変えていない確認済みは、同じ確認コードのまま
    let same = 0;
    Object.keys(W.expect).forEach(id => {
      if (!W.expect[id].sealed || id === 'R-v5-legacy') return;
      const r = get(id);
      if (r.deleted) return;
      assert.strictEqual(r.approvedCode, sealBefore[id], id + ' の確認コードが変わった');
      assert.strictEqual(C.Approval.verify(r, body(id)).state, 'ok', id + ' の封印');
      same++;
    });
    assert(same > 100, same);
    assert.strictEqual(get(sub).status, 'submitted');
    // 「アプリの外で変わった」は1件もない（お知らせも出ない）
    assert.strictEqual(JSON.stringify(C.Db.all('records').filter(r => r.sealState === 'changed').map(r => r.id)), '[]', '「アプリの外で変わった」がある');
    h.as(USERS.director);
    ['R-v5-admin-self', 'R-v5-two', 'R-v5-weekly-review', 'R-v5-legacy'].forEach(id => assert.strictEqual(h.api('records.get', { id }).integrity, 'ok', id));
    assert(!C.Setup.banners().integrity, '封印のお知らせが出た');
    // もう一度：何も変わらない
    const once2 = dump(h);
    execute(h, () => asMenu(h, () => C.Setup.migrateV6()));
    assert.strictEqual(dump(h), once2, '元に戻したあとの更新を、もう一度動かしたら変わった');
    assert(counts.sealed > 0);
  });

  /* ===================================================================== */

  test('速さの決まり（spec 1.6・6.4.11）：記録2万件・変更履歴6万行・台帳1万行。よく使う操作の読み書きの数・ロック・時間（シートの時間の見積もりつき）', () => {
    g.state.now = '2026-12-02T08:30:00+09:00';
    seedBulk(20000, 60000);
    const C = g.context;
    // 台帳（ドライブの共有）：外した・期限の切れた・なくなった行が1万行と、保育者2（ほかの園）への有効な共有 300件（ドライブのファイルつき）
    g.as(USERS.admin);
    const led = [];
    for (let i = 0; i < 10000; i++) {
      led.push({ id: 'SB-' + i, fileId: 'file-bulk-' + (i % 3000), fileName: 'まとめ' + i + '.pdf', kind: ['pdf', 'temp', 'doc', 'legacy'][i % 4], recordId: 'RB-' + String((i % 20000) + 1).padStart(6, '0'),
        facilityId: f1, email: ['a', 'b', 'c', 'd'][i % 4] + '@example-hoiku.jp', role: 'reader', permissionId: 'p' + i, grantedAt: '2026-10-01T10:00:00', grantedBy: USERS.admin,
        reason: 'たくさんの台帳', expiresAt: '2026-11-01T10:00:00', driveExpiry: false, lastUsedAt: '', state: ['revoked', 'expired', 'gone', 'revoked'][i % 4] });
    }
    for (let i = 0; i < 300; i++) {
      const f = C.DriveApp.createFile('保育者2_' + i + '.pdf', 'x', 'application/pdf');
      C.Drive.Permissions.create({ role: 'reader', type: 'user', emailAddress: USERS.staff2 }, f.getId(), { sendNotificationEmail: false });
      led.push({ id: 'SA-' + i, fileId: f.getId(), fileName: f.getName(), kind: 'pdf', recordId: 'RB-' + String(i * 10 + 8).padStart(6, '0'), facilityId: t.f2, email: USERS.staff2,
        role: 'reader', permissionId: 'q' + i, grantedAt: '2026-11-20T10:00:00', grantedBy: USERS.admin, reason: 'たくさんの台帳', expiresAt: i % 3 === 0 ? '2026-11-25T10:00:00' : '2026-12-30T10:00:00',
        driveExpiry: false, lastUsedAt: '', state: 'active' });
    }
    C.Db.insertMany('shares', led);
    g.api('jobs.install', {});
    g.state.sheetCost = SHEET_COST;
    g.state.driveCallMs = 250;
    const big = ['記録', '記録の内容', '変更履歴'];
    const isBig = (sheet) => big.some(b => sheet === b || sheet.indexOf(b + '_') === 0);
    const bodyRows = C.Db.count('bodies'), bodyWidth = C.Db.header('bodies', C.Db.sheet('bodies')).width;
    let t0 = 0;
    const run = (who, action, payload) => {
      g.as(who); C.Db.reset(); C.Settings.reset(); C.Auth.reset(); g.resetIo();
      t0 = g.now();
      const res = g.api(action, payload);
      return { res, spent: g.now() - t0, locks: g.state.lockLog.filter(l => !l.busy) };
    };
    const label = (who, action) => action + '（' + who.split('@')[0] + '）';
    try {
      // 一覧・件数・確認待ち・起動・引き継ぎ：記録をまるごと読むのは1回まで・変更履歴は読まない・記録の内容はまるごと読まない・10秒まで
      [
        [USERS.staff, 'boot', {}], [USERS.leader, 'boot', {}], [USERS.director, 'boot', {}], [USERS.admin, 'boot', {}],
        [USERS.staff, 'home.counts', {}], [USERS.leader, 'home.counts', {}], [USERS.director, 'home.counts', {}], [USERS.admin, 'home.counts', {}],
        [USERS.staff, 'records.list', { limit: 50 }], [USERS.director, 'records.list', { limit: 50, status: 'submitted' }], [USERS.hq, 'records.list', { limit: 50, from: '2020-01-01' }],
        [USERS.leader, 'records.review', {}], [USERS.director, 'records.review', {}],
        [USERS.staff, 'handover.list', {}], [USERS.director, 'handover.list', {}],
        [USERS.admin, 'shares.list', {}]
      ].forEach(([who, action, payload]) => {
        const r = run(who, action, payload), L = label(who, action);
        const rec = g.io('記録'), body = g.io('記録の内容');
        assert(rec.fullReads <= 1, L + ' が記録を ' + rec.fullReads + ' 回まるごと読んだ');
        if (action === 'shares.list') assert.strictEqual(rec.reads, 0, L + ' が記録を読んだ');
        else assert(rec.fullReads + rec.rowReads >= 1, L + ' が記録を読んでいない');
        assert.strictEqual(g.io('変更履歴').reads, 0, L + ' が変更履歴を読んだ');
        // 記録の内容：一覧・件数は読まない。引き継ぎは、その日の日誌の行だけ（ID の列 ＋ 200行まで。まるごとは読まない）
        if (action === 'handover.list') {
          assert(body.rowReads <= 200 && body.cellsRead <= bodyRows + 200 * bodyWidth, L + ' が記録の内容を ' + body.cellsRead + ' セル読んだ（まるごとは ' + bodyRows * bodyWidth + '）');
        }
        else assert.strictEqual(body.reads, 0, L + ' が記録の内容を読んだ');
        if (action === 'shares.list') assert(g.io('ドライブの共有').fullReads <= 1);
        r.locks.forEach(l => assert(l.heldMs <= 1500 && !l.reads.some(x => isBig(x.sheet) && x.kind === 'full'), L + ' のロック: ' + l.heldMs));
        assert(r.spent <= 10000, L + ' が ' + Math.round(r.spent) + ' ミリ秒');
        if (action === 'records.list') assert(r.res.total > 1000, L + ' の件数: ' + r.res.total);
        if (action === 'handover.list') assert(r.res.items.length > 0, L + ' に引き継ぎがない');
      });
      // 1件を開く：記録の行は2回まで・記録の内容は1行・変更履歴は読まない・3秒まで
      const sub = C.Db.all('records').find(r => r.status === 'submitted' && r.facilityId === f1 && r.docType === 'diary');
      const op = run(USERS.director, 'records.get', { id: sub.id });
      const getRec = g.io('記録'), getBody = g.io('記録の内容');
      assert(getRec.fullReads === 0 && getRec.rowReads <= 2, '開く（記録）: ' + JSON.stringify(getRec));
      assert(getBody.fullReads === 0 && getBody.rowReads === 1, '開く（記録の内容）: ' + JSON.stringify(getBody));
      assert.strictEqual(g.io('変更履歴').reads, 0);
      assert(op.spent <= 3000, '開くのに ' + Math.round(op.spent) + ' ミリ秒');
      /** 書く操作：ロックの中でシートをまるごと読まない（職員・書式・クラスもロックの前に）・ロックは1.5秒まで・行を書くのは maxRows まで・5秒まで */
      const writeBudget = (r, L, maxRows) => {
        assert(r.locks.length >= 1, L + ' がロックを取っていない');
        r.locks.forEach(l => {
          assert.deepStrictEqual(l.reads.filter(x => x.kind === 'full').map(x => x.sheet), [], L + ' がロックの中でシートをまるごと読んだ');
          assert(l.heldMs <= 1500, L + ' がロックを ' + Math.round(l.heldMs) + ' ミリ秒持っていた');
        });
        assert(r.locks.some(l => l.reads.some(x => isBig(x.sheet))), L + ' がロックの中で記録を読み直していない');
        assert(g.io().rowWrites <= maxRows, L + ' が ' + g.io().rowWrites + ' 行書いた');
        assert.strictEqual(g.io('変更履歴').fullReads, 0, L + ' が変更履歴をまるごと読んだ');
        assert(r.spent <= 5000, L + ' が ' + Math.round(r.spent) + ' ミリ秒');
      };
      // 確認（園長）：版を見て確認する
      writeBudget(run(USERS.director, 'records.status', { id: sub.id, action: 'approve', version: op.res.version }), '確認', 6);
      assert.strictEqual(C.Db.get('records', sub.id).status, 'approved');
      // 今ある下書きの保存・新しい日誌の保存・保存してそのまま提出
      g.as(USERS.staff);
      const cur = g.api('records.get', { id: 'RB-000005' });
      assert.strictEqual(cur.status, 'draft');
      writeBudget(run(USERS.staff, 'records.save', { id: cur.id, docType: cur.docType, baseVersion: cur.version, content: Object.assign({}, cur.content, { children: '2万件のなかで直した' }) }), '保存', 6);
      writeBudget(run(USERS.staff, 'records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary({ date: '2026-11-14' }) }), '新しい保存', 6);
      writeBudget(run(USERS.staff, 'records.save', { docType: 'diary', facilityId: f1, classId: usagi, submit: true, content: fullDiary({ date: '2026-11-15' }) }), '保存して提出', 10);
      // 職員の手続き（止める）：ドライブはロックの外・ロックは3秒まで・共有を外すのは20秒まで（のこりは shares.step）
      const logFrom = g.state.driveLog.length;
      const tr = run(USERS.admin, 'master.transition', { email: USERS.staff2, kind: 'stop', note: '休職' });
      assert(tr.res.revoked > 0 && tr.res.remaining > 0, JSON.stringify(tr.res));
      assert(tr.spent <= 25000, '止める手続きが ' + Math.round(tr.spent) + ' ミリ秒');
      tr.locks.forEach(l => assert(l.heldMs <= 3000, '止める手続きのロック: ' + l.heldMs));
      assert(g.state.driveLog.slice(logFrom).every(x => !x.inLock), 'ロックの中でドライブを呼んだ');
      assert.strictEqual(g.io('変更履歴').fullReads, 0);
      assert(g.io('記録').fullReads <= 1, '止める手続きが記録を何回もまるごと読んだ');
      let left = tr.res.remaining, steps = 0;
      while (left > 0 && steps++ < 10) {
        const st = run(USERS.admin, 'shares.step', { email: USERS.staff2 });
        assert(st.res.done > 0 && st.res.remaining < left, JSON.stringify(st.res));
        assert(st.spent <= 22000, '共有を外す続きが ' + Math.round(st.spent) + ' ミリ秒');
        st.locks.forEach(l => assert(l.heldMs <= 3000, '共有を外す続きのロック: ' + l.heldMs));
        assert.strictEqual(g.io('記録').fullReads + g.io('変更履歴').reads, 0, '共有を外す続きが記録・変更履歴を読んだ');
        left = st.res.remaining;
      }
      assert.strictEqual(left, 0);
      // 毎晩の自動処理：1回の実行の時間（Jobs.RUN_MS）の中で、どの手順も飛ばさない・ロックは3秒まで・記録は1回まで
      g.state.now = '2026-12-03T02:10:00+09:00';
      C.Db.reset(); g.resetIo();
      t0 = g.now();
      const nres = quiet(() => g.runTriggers({ all: true, handler: 'jobsNightly' }));
      const spent = g.now() - t0;
      assert(nres.length === 1 && nres[0].ok, JSON.stringify(nres));
      const js = JSON.parse(g.state.props.JOB_STATUS);
      assert(js.ok, JSON.stringify(js.errors));
      Object.keys(js.steps).forEach(k => assert(!js.steps[k].skipped, '毎晩の自動処理の「' + js.steps[k].label + '」を時間切れで飛ばした'));
      assert(spent <= C.Jobs.RUN_MS + 30000, '毎晩の自動処理が ' + Math.round(spent / 1000) + ' 秒');
      g.state.lockLog.filter(l => !l.busy).forEach(l => assert(l.heldMs <= 3000, '毎晩の自動処理のロック: ' + l.heldMs));
      assert(g.io('記録').fullReads <= 1 && g.io('変更履歴').reads === 0, '毎晩の自動処理の読み方: ' + JSON.stringify([g.io('記録'), g.io('変更履歴')]));
    } finally { g.state.sheetCost = null; g.state.driveCallMs = 0; g.state.now = null; }
    t.fresh();
  });
};
