/**
 * 書類の種類ぜんぶのテスト — 担当：WS-E（spec 6.4.9 書類ぜんぶ、6.4.10 保存の強さ）
 *
 * このファイルは、お試しデータを入れた直後の状態から始まります（どのテストも t.fresh() から）。
 * t.fullContent(docType, over, { plan })：全部の項目を書いた内容。dev/fixtures/doc-types.js：書類ごとの「ほんものらしい」値と coverage
 *
 * 印刷画面は、サーバーが作ったページ（doGet page=print）の中の script を、そのまま小さな DOM のまねの上で動かして、
 * 描いた文字（#pages・#paste-list）を確かめます（ブラウザでの見た目は dev/e2e/doctypes.js）。
 * 確認（承認）・確認印・メールの決まりは WS-A のテストです。WS-A を取りこむと動くテストは、名前に「（WS-A のあと）」と書いています。
 */
'use strict';
const vm = require('vm');
const FIX = require('../fixtures/doc-types');

module.exports = function (t) {
  const { test, assert, g, USERS, f1, usagi, panda, fresh, throwsCode } = t;
  const C = () => g.context;
  const b64 = s => Buffer.from(s, 'base64').toString('utf8');
  const TYPES = ['diary', 'weekly', 'monthly', 'notice', 'newsletter', 'event', 'incident', 'minutes', 'custom'];
  const as = (who) => g.as(USERS[who] || who);
  const save = (who, p) => { as(who); return g.api('records.save', p); };
  const rows = (name) => { const sh = g.db().getSheetByName(name); return sh ? sh.getLastRow() : 0; };
  const histRows = () => g.db().getSheets().filter(x => /^変更履歴/.test(x.getName())).reduce((n, x) => n + x.getLastRow(), 0);
  let seq = 0;
  const uid = (p) => p + '-' + Date.now().toString(36) + '-' + (++seq);

  /* ---------- 印刷画面（print.html）を、サーバーが作ったページのまま動かす ---------- */
  function plain(html) {
    return String(html || '').replace(/<\/?(span|b|br)\b[^>]*>/g, m => (/^<br/.test(m) ? '\n' : ''))
      .replace(/<[^>]+>/g, '\n').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  }
  function printPage(id, mode, who, extra) {
    if (who) as(who);
    const html = g.call('doGet', { parameter: Object.assign({ page: 'print', id, mode }, extra || {}) }).getContent();
    const dm = /<script>window\.DATA = ([\s\S]*?);<\/script>/.exec(html);
    assert(dm, '印刷画面のデータがない：' + html.slice(0, 200));
    const rest = html.slice(dm.index + dm[0].length);
    const sm = /<script>([\s\S]*?)<\/script>/.exec(rest);
    const els = {};
    const el = (id) => els[id] || (els[id] = { id, innerHTML: '', textContent: '', style: {}, dataset: {}, classList: { add() {}, remove() {} }, querySelector: () => null, querySelectorAll: () => [] });
    const document = {
      querySelector: s => (/^#[\w-]+$/.test(s) ? el(s.slice(1)) : null),
      querySelectorAll: () => [],
      getElementById: id => el(id),
      createElement: () => el('tmp' + Object.keys(els).length)
    };
    const DATA = JSON.parse(dm[1]);
    // addEventListener：WS-A の印刷画面は、戻るボタンで出た古い印刷画面を読み直す（pageshow）
    vm.runInNewContext(sm[1], { window: { DATA, print() {}, addEventListener() {} }, document, console, alert() {} });
    return { text: plain(el('pages').innerHTML), html: el('pages').innerHTML, pasteHtml: el('paste-list').innerHTML, data: DATA };
  }
  function exportText(id, format) {
    const r = g.api('export.record', { id, format });
    if (format === 'gdoc') {
      return g.drive.docText(g.drive.peek(t.fileIdOf(r.url)).doc);
    }
    return b64(r.data);
  }
  function csvText(docType) {
    return b64(g.api('export.list', { format: 'csv', docType, from: '2000-01-01' }).data);
  }
  const folderPath = (id) => {
    const out = [];
    let f = g.drive.peek(id);
    while (f && f.parents && f.parents.length) { f = g.drive.peek(f.parents[0]); if (f && f.id !== 'root_folder') out.unshift(f.name); }
    return out;
  };

  /** 書類の種類ごとに作る人とクラス（クラスの書類はお試しデータのないぱんだ組。担当クラスが「すべて」の保育者） */
  const plan = (docType) => (C().DOC_TYPES[docType].perClass ? { who: 'staffAll', classId: panda } : { who: 'leader', classId: '' });
  function makeCustomTemplate() {
    as('leader');
    return g.api('templates.save', { template: Object.assign({ facilityId: f1 }, JSON.parse(JSON.stringify(FIX.customTemplate))) });
  }
  /** 法人標準の書式（初期設定で作る「〜（法人標準）」）。園の書式を作ると園のいつもの書式が変わるので、はっきり選ぶ */
  function corpTemplate(docType) {
    as('leader');
    return g.api('templates.list', { docType }).find(x => x.facilityId === 'ALL');
  }

  test('書類ぜんぶ：作る → 直して保存 → 開く → 一覧 → 印刷（書類・切り貼り・用紙）→ PDF・Word・ドキュメント → CSV に、書いた値がすべて出る（9種類と独自の書式）', () => {
    fresh();
    assert.deepStrictEqual(Object.keys(C().DOC_TYPES).sort(), TYPES.slice().sort(), 'DOC_TYPES の種類が変わった（このテストと dev/fixtures/doc-types.js を合わせる）');
    assert.deepStrictEqual(Object.keys(FIX.byType).sort(), TYPES.slice().sort(), 'dev/fixtures/doc-types.js に足りない種類がある');
    const corp = corpTemplate('custom');
    const tpl = makeCustomTemplate();
    const cases = TYPES.map(docType => ({ docType, values: FIX.byType[docType], templateId: docType === 'custom' ? corp.id : undefined }))
      .concat([{ docType: 'custom', values: FIX.customContent, templateId: tpl.id, label: 'custom（避難訓練の記録）' }]);
    cases.forEach(cs => {
      const { docType, values } = cs;
      const name = cs.label || docType;
      const pl = plan(docType);
      // 作る（文章の項目を1つ空に）→ 全部の値で保存し直す
      const firstKey = Object.keys(values).find(k => typeof values[k] === 'string' && !/date|weekStart|month|occurredAt|issueDate/i.test(k));
      const first = Object.assign({}, values, { [firstKey]: '' });
      const made = save(pl.who, { docType, facilityId: f1, classId: pl.classId, templateId: cs.templateId, content: first, saveId: uid('s'), clientKey: uid('k') });
      assert(!made.conflict, name + ' が別保存になった');
      assert.strictEqual(made.version, 1, name);
      const saved = save(pl.who, { id: made.id, docType, baseVersion: made.version, templateId: cs.templateId, content: values, saveId: uid('s') });
      assert.strictEqual(saved.id, made.id, name + ' が別の記録になった');
      assert.strictEqual(saved.version, 2, name + ' の版');
      // 開く：書いた値がそのまま。書式にない項目は入らない
      const got = g.api('records.get', { id: made.id });
      Object.keys(values).forEach(k => assert.deepStrictEqual(got.content[k], values[k], name + '.' + k));
      assert.deepStrictEqual(Object.keys(got.content).filter(k => !got.template.fields.some(f => f.key === k)), [], name + ' に書式にない項目が入った');
      // 一覧
      assert(g.api('records.list', { docType, from: '2000-01-01' }).items.some(r => r.id === made.id), name + ' が一覧にない');
      const letter = C().DOC_TYPES[docType].printStyle === 'letter';
      const omit = letter ? (FIX.OMIT.letter[docType] || []) : [];
      const fields = got.template.fields;
      const miss = (text, opt) => FIX.coverage(text, docType, values, fields, Object.assign({ omit }, opt || {}));
      // 印刷：書類として（A4）
      assert.deepStrictEqual(miss(printPage(made.id, 'sheet').text), [], name + ' の印刷（書類）に出ていない値');
      // 印刷：枠ごとに切り取って貼る（はじめにチェックが付くのは、書いてある文章・表の項目。日付・選ぶ項目は一覧にだけ出る）
      const paste = printPage(made.id, 'paste');
      const typed = fields.filter(f => ['date', 'datetime', 'month', 'select'].indexOf(f.type) >= 0).map(f => f.key);
      assert.deepStrictEqual(miss(paste.text, { omit: omit.concat(typed) }), [], name + ' の印刷（切り貼り）に出ていない値');
      fields.forEach(f => assert(paste.pasteHtml.indexOf('data-ps="' + f.key + '"') >= 0, name + ' の切り貼りの一覧に ' + f.label + ' がない'));
      // 印刷：用紙の枠に合わせて（枠のある書式だけ。枠のある項目が出る）
      const boxes = ((got.template.print || {}).boxes || []).filter(b => b.row === null || b.row === undefined).map(b => b.field);
      if (boxes.length) assert.deepStrictEqual(miss(printPage(made.id, 'form').text, { only: boxes }), [], name + ' の印刷（用紙）に出ていない値');
      // PDF・Word・Googleドキュメント
      ['pdf', 'docx', 'gdoc'].forEach(fmt => assert.deepStrictEqual(miss(exportText(made.id, fmt)), [], name + ' の ' + fmt + ' に出ていない値'));
      // CSV（書類の種類を選んだ一覧）
      assert.deepStrictEqual(FIX.coverage(csvText(docType), docType, values, fields), [], name + ' の CSV に出ていない値');
    });
  });

  /**
   * 書類ぜんぶ（spec 6.4.9 のつづき）：提出 → 確認 → 確認済み。WS-A を取りこんだあとは、さらに
   * 提出の前の確かめ（readiness）・計画と振り返りの2段・確認印と確認コード（園の中の書類だけ。保護者向けの手紙には出さない）・
   * 開き直すと印が外れる・独自の書式の流れ（園長）も確かめる。WS-A の前（いまの決まり）は、提出と確認済みまで
   */
  const withA = () => !/WS-A fills this in/.test(String(C().RecordLife.reopen));
  const APPROVERS = ['leader', 'director', 'leader2', 'director2', 'hqBoss'];
  /** 確認できる人をさがして、開いた版で確認する（確認中の項目があっても ackPending）。stage まで済むか、確認できる人がいなくなるまで */
  function approveUntil(id, isDone) {
    for (let i = 0; i < 8; i++) {
      let did = false;
      for (const who of APPROVERS) {
        as(who);
        const r = g.api('records.get', { id });
        if (isDone(r)) return r;
        if (r.canApprove) { g.api('records.status', { id, action: 'approve', version: r.version, ackPending: true }); did = true; break; }
      }
      if (!did) break;
    }
    as('director');
    return g.api('records.get', { id });
  }

  test('書類ぜんぶ：提出 → 確認 → 確認済み（9種類と独自の書式）。WS-A のあとは、確かめ・2段・確認印と確認コード（保護者向けには出さない）・開き直しで印が外れる・独自の書式の流れ', () => {
    fresh();
    const A = withA();
    const corp = corpTemplate('custom');
    const tpl = makeCustomTemplate();
    if (A) {
      // 独自の書式の流れを「園長」に（WS-A：書式ごとの確認の流れ）
      as('leader');
      const cur = g.api('templates.get', { id: tpl.id });
      g.api('templates.save', { template: Object.assign({}, cur, { route: 'director' }) });
    }
    // spec 6.4.9 の 6：どの書類も確認できる人がいる（さくら保育園で、確認する人がいない書類がない）
    if (A) {
      C().Db.reset();
      const cov = C().Approval.coverage(f1);
      assert.deepStrictEqual(Array.from(cov).map(x => x.docType + '/' + x.creator), [], '確認する人がいない書類');
    }
    const cases = TYPES.map(docType => ({ docType, values: FIX.byType[docType], templateId: docType === 'custom' ? corp.id : undefined }))
      .concat([{ docType: 'custom', values: FIX.customContent, templateId: tpl.id, label: 'custom（避難訓練の記録・園長の流れ）', route: 'director' }]);
    cases.forEach(cs => {
      const { docType, values } = cs;
      const name = cs.label || docType;
      const dt = C().DOC_TYPES[docType];
      const letter = dt.printStyle === 'letter';
      // 保護者に渡す書類（WS-A の Approval.stamps の parents：保護者への連絡・園だより）は、確認印・確認コードを出さない
      const parents = dt.audience === 'parents';
      // 作るのは保育者（全部のクラスの担当）。確認するのは主任・園長（作った人は確認できない）
      const made = save('staffAll', { docType, facilityId: f1, classId: dt.perClass ? panda : '', templateId: cs.templateId, content: values, saveId: uid('s') });
      assert(!made.conflict, name + ' が別保存になった');
      if (A) {
        assert(made.readiness && made.readiness.ok, name + ' の確かめが通らない：' + JSON.stringify(made.readiness));
        assert(made.stamps && made.stamps.watermark, name + ' の下書きに透かしがない');
        assert.strictEqual(printPage(made.id, 'sheet', 'staffAll').data.record.stamps.final, false);
      }
      as('staffAll');
      const sub = g.api('records.status', { id: made.id, action: 'submit' });
      assert(C().STATUS_WAITING.indexOf(sub.status) >= 0, name + ' が提出できない：' + sub.status);
      if (A) {
        // 二重の提出は already（状態も版も変わらない）
        const again = g.api('records.status', { id: made.id, action: 'submit' });
        assert(again.already && again.version === sub.version, name + ' の2回目の提出');
      }
      // 確認：2段の書類は計画の確認のあと、振り返りを出してもう一度
      const final = (r) => (A ? !!(r.stamps && r.stamps.final) : r.status === 'approved');
      let fin = approveUntil(made.id, r => final(r) || (A && dt.stages && r.status === 'approved' && r.stage === 'plan'));
      if (A && dt.stages && !final(fin)) {
        assert.strictEqual(fin.stage, 'plan', name);
        assert.strictEqual(fin.stamps.final, false, name + ' の計画の確認が final になった');
        as('staffAll');
        const rv = g.api('records.status', { id: made.id, action: 'submit' });
        assert.strictEqual(rv.stage, 'review', name + ' の振り返りの提出');
        fin = approveUntil(made.id, final);
      }
      assert(final(fin), name + ' が確認済みにならない：' + fin.status);
      // 確認した人が、書類（Word）に出る（WS-A のあとは、保護者向けの手紙には出さない）
      const approvers = A ? (fin.stamps.items || []).map(a => a.name) : (fin.approvals || []).filter(a => a.type === 'approve').map(a => a.name);
      assert(approvers.length, name + ' の確認した人がいない');
      if (cs.route === 'director' && A) assert((fin.stamps.items || []).some(a => /園長/.test(a.label || '')), name + ' の流れ（園長）で、園長が確認していない');
      as('staffAll');
      const docx = exportText(made.id, 'docx');
      if (!A) { assert(letter || approvers.every(n => docx.indexOf(n) >= 0), name + ' の Word に確認した人がない'); return; }
      const sheet = printPage(made.id, 'sheet', 'staffAll');
      if (parents) {
        assert(docx.indexOf('確認コード') < 0 && docx.indexOf('確認：') < 0, name + '（保護者向け）の Word に確認印・確認コード');
        assert(sheet.text.indexOf('確認コード') < 0, name + '（保護者向け）の印刷に確認コード');
      } else {
        assert(fin.stamps.code && docx.indexOf(fin.stamps.code) >= 0, name + ' の Word に確認コードがない');
        assert(sheet.text.indexOf(fin.stamps.code) >= 0, name + ' の印刷に確認コードがない');
        approvers.forEach(n => assert(docx.indexOf(n) >= 0, name + ' の Word に ' + n + ' がない'));
      }
      // 開き直す（理由つき）→ 確認印が外れる
      let reopened = null;
      for (const who of ['staffAll'].concat(APPROVERS)) {
        as(who);
        const r = g.api('records.get', { id: made.id });
        if (!r.canReopen) continue;
        reopened = g.api('records.reopen', { id: made.id, reason: '日付のまちがいを直すため', mode: r.reopenModes[0] }).record;
        break;
      }
      assert(reopened, name + ' を開き直せる人がいない');
      assert.strictEqual(reopened.stamps.final, false, name + ' を開き直しても確認印が残った');
      as('staffAll');
      assert(exportText(made.id, 'docx').indexOf(fin.stamps.code) < 0, name + ' を開き直しても Word に確認コードが残った');
    });
  });

  test('週案：週のはじめを月曜日にそろえ（adjusted と知らせる文）、日付は 2026-11-30。印刷は「11月30日（月）〜12月5日（土）」、空の「実際・変更」の列は計画のときは出さない', () => {
    fresh();
    const content = Object.assign({}, FIX.byType.weekly, { weekStart: '2026-12-02', days: FIX.byType.weekly.days.map(r => Object.assign({}, r, { actual: '' })) });
    const r = save('staffAll', { docType: 'weekly', facilityId: f1, classId: panda, content });
    assert.strictEqual(r.content.weekStart, '2026-11-30');
    assert.strictEqual(r.date, '2026-11-30');
    assert.deepStrictEqual(r.adjusted, { weekStart: '2026-11-30', from: '2026-12-02', message: '週のはじめを月曜日（11/30）にそろえました' });
    assert(/11\/30〜の週案/.test(r.title), r.title);
    const sheet = printPage(r.id, 'sheet');
    assert(sheet.text.indexOf('11月30日（月）〜12月5日（土）') >= 0, '週の期間：' + sheet.text.slice(0, 300));
    assert(sheet.text.indexOf('実際・変更') < 0, '計画のときに、空の「実際・変更」の列が出ている');
    // 書いてあれば出る
    const r2 = save('staffAll', { id: r.id, docType: 'weekly', baseVersion: r.version, content: Object.assign({}, r.content, { days: FIX.byType.weekly.days }) });
    assert(!r2.adjusted, 'そろえていないのに adjusted が付いた');
    const sheet2 = printPage(r.id, 'sheet');
    assert(sheet2.text.indexOf('実際・変更') >= 0 && sheet2.text.indexOf('雨のため室内に変更') >= 0);
    // 月曜日から始まる書式でないとき（日曜日から）は、そろえない。期間は表の行の数だけ
    as('leader');
    const sun = g.api('templates.save', { template: { docType: 'weekly', facilityId: f1, name: '日曜はじまりの週案', fields: C().DOC_TYPES.weekly.fields.map(f => (f.key === 'days' ? Object.assign({}, f, { rows: ['日', '月', '火', '水', '木', '金', '土'] }) : f)) } });
    const r3 = save('staffAll', { docType: 'weekly', facilityId: f1, classId: panda, templateId: sun.id, content: Object.assign({}, content, { weekStart: '2026-12-06' }) });
    assert.strictEqual(r3.content.weekStart, '2026-12-06');
    assert(!r3.adjusted);
    assert(printPage(r3.id, 'sheet').text.indexOf('12月6日（日）〜12月12日（土）') >= 0, '7日の週の期間');
    // 日曜はじまりの週（12/6〜12/12）は、月曜はじまりの 11/30 の週の書類ではない（書類の枠は書式の週のはじめの曜日から）
    assert(!r3.conflict, '日曜はじまりの週案が、前の週（11/30）の週案の別保存になった');
    assert.strictEqual(C().Db.get('records', r3.id).slotKey, 'weekly|' + panda + '|2026-12-06');
    // 同じ日曜はじまりの週のほかの日（12/8）で作ると、同じ週の週案なので別保存
    const r4 = save('leader', { docType: 'weekly', facilityId: f1, classId: panda, templateId: sun.id, content: Object.assign({}, content, { weekStart: '2026-12-08' }) });
    assert(r4.conflict && r4.conflict.reason === 'sameDay' && r4.conflictOf === r3.id, '同じ日曜はじまりの週の週案が2つできた');
    // 月曜はじまりの 12/7 の週は、日曜はじまりの 12/6 の週とは別の書類（園の書式が日曜はじまりだけだと、それがいつもの書式になるので、月曜はじまりの書式も作る）
    as('leader');
    const mon = g.api('templates.save', { template: { docType: 'weekly', facilityId: f1, name: '月曜はじまりの週案', fields: C().DOC_TYPES.weekly.fields } });
    const r5 = save('staffAll', { docType: 'weekly', facilityId: f1, classId: panda, templateId: mon.id, content: Object.assign({}, content, { weekStart: '2026-12-07' }) });
    assert(!r5.conflict, '月曜はじまりの 12/7 の週案が、日曜はじまりの 12/6 の週の別保存になった');
    assert.strictEqual(C().Db.get('records', r5.id).slotKey, 'weekly|' + panda + '|2026-12-07');
    assert.strictEqual(C().RecordSave.weekAnchor(sun), 0);
    assert.strictEqual(C().RecordSave.weekAnchor(mon), 1);
    assert.strictEqual(C().RecordSave.weekAnchor({ fields: [] }), 1);
    assert.strictEqual(C().RecordSave.slotDate('weekly', '2026-12-08', 0), '2026-12-06');
    assert.strictEqual(C().RecordSave.slotDate('weekly', '2026-12-06', 1), '2026-11-30');
  });

  test('日付・日時・月の形をそろえて保存する（読めない値は消さずにそのまま）。月案の月は 2026-12', () => {
    fresh();
    const m = save('staffAll', { docType: 'monthly', facilityId: f1, classId: panda, content: Object.assign({}, FIX.byType.monthly, { month: '2026年12月' }) });
    assert.strictEqual(m.content.month, '2026-12');
    assert.strictEqual(m.date, '2026-12-01');
    const m2 = save('staffAll', { id: m.id, docType: 'monthly', baseVersion: m.version, content: Object.assign({}, m.content, { month: '２０２６／１２' }) });
    assert.strictEqual(m2.content.month, '2026-12');
    const inc = (occurredAt) => save('leader', { docType: 'incident', facilityId: f1, content: Object.assign({}, FIX.byType.incident, { occurredAt }) }).content.occurredAt;
    assert.strictEqual(inc('2026/12/2 10時40分'), '2026-12-02T10:40');
    assert.strictEqual(inc('2026-12-02 10:40'), '2026-12-02T10:40');
    assert.strictEqual(inc('2026-12-02T10:40:00'), '2026-12-02T10:40');
    assert.strictEqual(inc('2026年12月2日（水）10時半'), '2026-12-02T10:30');
    assert.strictEqual(inc('10時半ごろ（要確認）'), '10時半ごろ（要確認）', '読めない値を消した');
    const d = save('leader', { docType: 'notice', facilityId: f1, content: Object.assign({}, FIX.byType.notice, { date: '2026/12/3' }) });
    assert.strictEqual(d.content.date, '2026-12-03');
    assert.strictEqual(d.date, '2026-12-03');
  });

  test('開いているあいだに書式から項目が外された：書いた文は「今の書式にない項目」として残り、外した項目の名前で出る（いつも使う書式が変わったときも）', () => {
    fresh();
    as('leader');
    const base = C().DOC_TYPES.diary.fields.map(f => Object.assign({}, f));
    const tpl = g.api('templates.save', { template: { docType: 'diary', facilityId: f1, name: 'さくらの日誌', isDefault: true, fields: base.concat([{ key: 'napnote', label: '午睡チェックのメモ', type: 'textarea' }]) } });
    // 先生が画面を開いたあと（書式に「午睡チェックのメモ」がある）、主任がその項目を外す
    const cur = g.api('templates.get', { id: tpl.id });
    const t2 = g.api('templates.save', { template: Object.assign({}, cur, { fields: cur.fields.filter(f => f.key !== 'napnote') }) });
    assert(!t2.fields.some(f => f.key === 'napnote'));
    assert.deepStrictEqual(g.api('templates.get', { id: tpl.id }).retiredFields, [{ key: 'napnote', label: '午睡チェックのメモ' }]);
    const typed = '13:05 うつぶせ→仰向けに直した。13:10 呼吸よし。';
    const r = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, templateId: tpl.id, content: Object.assign(t.fullDiary({ date: '2026-05-11' }), { napnote: typed }) });
    assert.strictEqual(r.content.napnote, typed, '書いた文が消えた');
    const o = (r.orphans || []).find(f => f.key === 'napnote');
    assert(o && o.label === '（今の書式にない項目）午睡チェックのメモ', JSON.stringify(r.orphans));
    // 今ある記録の、まだ書いていなかった項目に書いた文も残る
    const r2 = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, templateId: tpl.id, content: t.fullDiary({ date: '2026-05-12' }) });
    const r3 = save('staff', { id: r2.id, docType: 'diary', baseVersion: r2.version, templateId: tpl.id, content: Object.assign({}, r2.content, { napnote: '14:00 起床' }) });
    assert.strictEqual(r3.content.napnote, '14:00 起床');
    // 「この項目を消す」（dropOrphans）なら消える
    const r4 = save('staff', { id: r3.id, docType: 'diary', baseVersion: r3.version, templateId: tpl.id, content: Object.assign({}, r3.content), dropOrphans: [{ key: 'napnote' }] });
    assert(!('napnote' in r4.content), JSON.stringify(Object.keys(r4.content)));
    // 開いたときの書式が消された（いつも使う書式が変わった）ときも、その書式の項目に書いた文は残す
    as('leader');
    const t3 = g.api('templates.save', { template: { docType: 'diary', facilityId: f1, name: '新しい日誌', isDefault: true, fields: base.concat([{ key: 'sleepnote', label: '睡眠のメモ', type: 'textarea' }]) } });
    g.api('templates.save', { template: Object.assign({}, g.api('templates.get', { id: t3.id }), { isDefault: true }) });
    g.api('templates.delete', { id: t3.id });
    const r5 = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, templateId: t3.id, content: Object.assign(t.fullDiary({ date: '2026-05-13' }), { sleepnote: 'よく眠れた', junk: 'x' }) });
    assert.strictEqual(r5.content.sleepnote, 'よく眠れた', '消された書式の項目の文が消えた');
    assert(!('junk' in r5.content), 'どの書式にもない項目を保存した');
  });

  test('画面が標準の書式（builtin）のあいだに、主任が園で初めての書式を標準の項目（今日のねらい・連絡・引き継ぎ）を外して作っても、書いた文は「今の書式にない項目」として残る（見直し2・G4）', () => {
    fresh();
    // 法人の標準の日誌の書式が消されていて、先生の画面は標準の書式（builtin-diary）
    C().Db.all('templates').filter(x => x.docType === 'diary').forEach(x => C().Db.update('templates', x.id, { deleted: true }));
    const opened = C().Templates.resolve('diary', f1, '', null);
    assert.strictEqual(opened.id, 'builtin-diary');
    const make = (name, off) => {
      as('leader');
      return g.api('templates.save', { template: { docType: 'diary', facilityId: f1, name, isDefault: true, fields: C().DOC_TYPES.diary.fields.filter(f => off.indexOf(f.key) < 0).map(f => Object.assign({}, f)) } });
    };
    const aim = '友だちと一緒に遊ぶ楽しさを味わう';
    const contact = 'はなちゃん：午睡前に必ず水分。お迎えは祖母（14:30）。';
    const tpl = make('さくらの日誌', ['aim', 'contact']);
    assert.deepStrictEqual(tpl.retiredFields, []);
    // 新しい記録
    const r = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, templateId: 'builtin-diary', content: Object.assign(t.fullDiary({ date: '2026-05-18' }), { aim, contact, junk: 'x' }) });
    assert.strictEqual(r.template.id, tpl.id);
    assert.strictEqual(r.content.aim, aim, '今日のねらいの文が消えた');
    assert.strictEqual(r.content.contact, contact, '連絡・引き継ぎの文が消えた');
    assert(!('junk' in r.content), 'どの書式にもない項目を保存した');
    const labels = (r.orphans || []).map(f => f.label).sort();
    assert.deepStrictEqual(labels, ['（今の書式にない項目）今日のねらい', '（今の書式にない項目）連絡・引き継ぎ'].sort());
    // 今ある記録（標準の書式で作った記録）の、まだ書いていなかった項目に書いた文も残る
    as('leader'); g.api('templates.delete', { id: tpl.id });
    const r2 = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, templateId: 'builtin-diary', content: Object.assign(t.fullDiary({ date: '2026-05-19' }), { aim: '' }) });
    assert.strictEqual(C().Db.get('records', r2.id).templateId, '');
    make('さくらの日誌2', ['aim']);
    const r3 = save('staff', { id: r2.id, docType: 'diary', baseVersion: r2.version, templateId: 'builtin-diary', content: Object.assign({}, r2.content, { aim }) });
    assert.strictEqual(r3.content.aim, aim, '今ある記録の今日のねらいの文が消えた');
    // 書式を送らない保存（どの書式で開いたか分からない）も、標準の項目の文は捨てない
    const r4 = save('staff', { id: r3.id, docType: 'diary', baseVersion: r3.version, content: Object.assign({}, r3.content, { aim: aim + '（追記）' }) });
    assert.strictEqual(r4.content.aim, aim + '（追記）');
    // 「この項目を消す」なら消える
    const r5 = save('staff', { id: r4.id, docType: 'diary', baseVersion: r4.version, templateId: 'builtin-diary', content: Object.assign({}, r4.content), dropOrphans: [{ key: 'aim' }] });
    assert(!('aim' in r5.content), JSON.stringify(Object.keys(r5.content)));
  });

  test('書きかけを戻したら書式が変わっていた：記録を前に保存したときの標準の書式・書きかけの書式（openedTemplateIds。消された書式も）の項目に書いた文は、画面が今の書式を送っても残す（見直し3・G4）', () => {
    fresh();
    C().Db.all('templates').filter(x => x.docType === 'diary').forEach(x => C().Db.update('templates', x.id, { deleted: true }));
    const make = (name, off, extra) => {
      as('leader');
      return g.api('templates.save', { template: { docType: 'diary', facilityId: f1, name, isDefault: true, fields: C().DOC_TYPES.diary.fields.filter(f => off.indexOf(f.key) < 0).map(f => Object.assign({}, f)).concat(extra || []) } });
    };
    const contact = 'はなちゃん：午後から鼻水。お迎えは祖母（14:30）、伝えてください';
    // 1. 標準の書式で保存した今ある記録（記録の書式は ''）。園で初めての書式（連絡・引き継ぎなし）ができたあと、画面はその書式で開き、
    //    戻した書きかけの「連絡・引き継ぎ」の文を、今の書式（T）を送って保存する
    const r = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, templateId: 'builtin-diary', content: t.fullDiary({ date: '2026-05-25', contact: '' }) });
    assert.strictEqual(C().Db.get('records', r.id).templateId, '');
    assert(!r.content.contact);
    const tpl = make('さくらの日誌', ['contact']);
    const r2 = save('staff', { id: r.id, docType: 'diary', baseVersion: r.version, templateId: tpl.id, content: Object.assign({}, r.content, { contact, junk: 'x' }) });
    assert.strictEqual(r2.template.id, tpl.id);
    assert.strictEqual(r2.content.contact, contact, '標準の書式で保存した記録の「連絡・引き継ぎ」に戻した文が消えた');
    assert(!('junk' in r2.content), 'どの書式にもない項目を保存した');
    assert((r2.orphans || []).some(f => f.label === '（今の書式にない項目）連絡・引き継ぎ'), JSON.stringify(r2.orphans));
    // 2. 新しい記録の書きかけ：書式 T1（午睡のメモ・今日のねらいあり）で書いた。主任が T2（どちらもない）を作って T1 を消した。
    //    画面は T2 で開き、書きかけの書式 T1 を openedTemplateIds で送る
    const T1 = make('さくらの日誌（旧）', [], [{ key: 'napnote', label: '午睡のメモ', type: 'textarea' }]);
    const T2 = make('さくらの日誌（新）', ['aim', 'contact']);
    as('leader'); g.api('templates.delete', { id: T1.id });
    const aim = '友だちと一緒に遊ぶ楽しさを味わう';
    const body = () => Object.assign(t.fullDiary({ date: '2026-05-26' }), { aim, napnote: '13:05 仰向けに直した', junk: 'x' });
    const n1 = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, templateId: T2.id, openedTemplateIds: [T1.id], content: body() });
    assert.strictEqual(n1.template.id, T2.id, '新しい記録が消された書式で保存された');
    assert.strictEqual(n1.content.aim, aim, '書きかけの書式の今日のねらいの文が消えた');
    assert.strictEqual(n1.content.napnote, '13:05 仰向けに直した', '消された書式の項目（午睡のメモ）の文が消えた');
    assert(!('junk' in n1.content), 'どの書式にもない項目を保存した');
    // 書きかけの書式を送らない（前の版の画面）と、今の書式にない文は残らない（今までの決まり。画面はそれを「記録に入りませんでした」と知らせる）
    const n2 = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, templateId: T2.id, content: Object.assign(body(), { date: '2026-05-27' }) });
    assert(!('napnote' in n2.content) && !('aim' in n2.content), JSON.stringify(Object.keys(n2.content)));
    // ほかの種類の書式を送っても、その書式の項目は残さない（その種類の標準の項目だけ）
    as('leader');
    const wk = g.api('templates.save', { template: { docType: 'weekly', facilityId: f1, name: '週案（メモつき）', isDefault: false, fields: C().DOC_TYPES.weekly.fields.map(f => Object.assign({}, f)).concat([{ key: 'wknote', label: '週のメモ', type: 'textarea' }]) } });
    const n3 = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, templateId: T2.id, openedTemplateIds: [wk.id], content: Object.assign(t.fullDiary({ date: '2026-05-28' }), { wknote: 'x', aim }) });
    assert(!('wknote' in n3.content), 'ほかの種類の書式の項目を残した');
    assert.strictEqual(n3.content.aim, aim);
    // 「この項目を消す」なら消える
    const n4 = save('staff', { id: n1.id, docType: 'diary', baseVersion: n1.version, templateId: T2.id, openedTemplateIds: [T1.id], content: Object.assign({}, n1.content), dropOrphans: [{ key: 'napnote' }] });
    assert(!('napnote' in n4.content), JSON.stringify(Object.keys(n4.content)));
  });

  test('会議・研修の記録：書式にない項目（issueDate）は保存しない。前から保存されていた項目は残り、変更の記録の名前は「（今の書式にない項目）issueDate」。本部（ALL）にも作れる', () => {
    fresh();
    const r = save('leader', { docType: 'minutes', facilityId: f1, content: Object.assign({ issueDate: '2026-12-02', extra: 'x' }, FIX.byType.minutes) });
    assert(!('issueDate' in r.content) && !('extra' in r.content), JSON.stringify(Object.keys(r.content)));
    // 前の版で保存された項目（書式にない）は、画面が送らなくても消さない
    C().Db.reset();
    C().Db.update('bodies', r.id, { content: Object.assign({}, r.content, { issueDate: '2026-12-01' }) });
    const r2 = save('leader', { id: r.id, docType: 'minutes', baseVersion: r.version, content: Object.assign({}, FIX.byType.minutes, { decisions: '前日の準備は全員で行う。（追記）' }) });
    assert.strictEqual(r2.content.issueDate, '2026-12-01', '前から保存されていた項目が消えた');
    const h = g.api('history.list', { entity: 'records', id: r.id });
    const labels = [].concat.apply([], h.map(x => x.items.map(i => i.label)));
    assert(labels.length && labels.every(l => l.indexOf('c.') !== 0), labels.join(','));
    assert.strictEqual(C().Records.labelOf('c.issueDate', r2.template), '（今の書式にない項目）issueDate');
    assert.strictEqual(C().Records.labelOf('c.decisions', r2.template), '決まったこと');
    // 本部（ALL）の会議の記録（本部の書類を作れる人。作れるかの決まりは WS-B）
    C().Db.reset(); C().Auth.reset();
    as('hq');
    const ctx = C().Auth.build(C().Db.get('users', USERS.hq));
    ['facilities', 'readFacilities', 'recordScope'].forEach(k => { if (ctx[k] && ctx[k].indexOf('ALL') < 0) ctx[k].push('ALL'); });
    const all = C().RecordSave.create({ docType: 'minutes', facilityId: 'ALL', content: Object.assign({ issueDate: '2026-12-02' }, FIX.byType.minutes) }, ctx);
    const row = C().Db.get('records', all.id);
    const body = C().Db.get('bodies', all.id);
    assert.strictEqual(row.facilityId, 'ALL');
    assert(!('issueDate' in body.content));
    assert.strictEqual(row.title, '12/2 職員会議の記録');
    C().Db.reset(); C().Auth.reset();
  });

  test('その他の書類：件名がタイトル。件名のない書式は「12/2 避難訓練の記録」（法人標準の書式は「12/2 その他の書類」）。CSV の見出しに書式ごとの項目と「書式」。ドライブは「その他の書類／書式の名前」', () => {
    fresh();
    const tpl = makeCustomTemplate();
    const a = save('leader', { docType: 'custom', facilityId: f1, templateId: tpl.id, content: FIX.customContent });
    assert.strictEqual(a.title, '12月の避難訓練');
    const b = save('leader', { docType: 'custom', facilityId: f1, templateId: tpl.id, content: Object.assign({}, FIX.customContent, { subject: '' }) });
    assert.strictEqual(b.title, '12/2 避難訓練の記録');
    // 法人標準の書式（件名あり）の記録も同じ一覧に
    const c = save('leader', { docType: 'custom', facilityId: f1, templateId: corpTemplate('custom').id, content: FIX.byType.custom });
    assert.strictEqual(c.title, '園の連絡');
    // 件名のない、法人標準の書式の記録（前の版から）は「12/2 その他の書類」（「（法人標準）」はタイトルに出さない）
    const d = save('leader', { docType: 'custom', facilityId: f1, templateId: corpTemplate('custom').id, content: { date: '2026-12-02', body: '件名なし' } });
    assert.strictEqual(d.title, '12/2 その他の書類');
    const csv = csvText('custom');
    const head = csv.slice(1).split('\r\n')[0].split(',');
    ['訓練の種類', '避難にかかった時間', '書式', '件名', '内容'].forEach(h => assert(head.indexOf(h) >= 0, h + ' が見出しにない：' + head.join(',')));
    assert.strictEqual(head.filter(h => h === '件名').length, 1, '同じ項目が2列になった');
    assert(csv.indexOf('避難訓練の記録') >= 0 && csv.indexOf('地震') >= 0 && csv.indexOf('3分20秒') >= 0);
    // 書式でしぼる
    const only = b64(g.api('export.list', { format: 'csv', docType: 'custom', templateId: tpl.id, from: '2000-01-01' }).data);
    assert(only.indexOf('園の連絡') < 0 && only.indexOf('12月の避難訓練') >= 0);
    // ドライブの保管先
    const dr = g.api('export.record', { id: a.id, format: 'drive' });
    const fid = /\/d\/([^/]+)/.exec(dr.url)[1];
    assert.deepStrictEqual(folderPath(fid).slice(-2), ['その他の書類', '避難訓練の記録'], folderPath(fid).join('/'));
    const dr2 = g.api('export.record', { id: c.id, format: 'drive' });
    assert.strictEqual(folderPath(/\/d\/([^/]+)/.exec(dr2.url)[1]).slice(-1)[0], 'その他の書類', '標準の書式は書式ごとに分けない');
  });

  test('園だより：「各クラスの様子」の列の名前・キーを変えた書式でも、印刷にクラスごとの欄が出る', () => {
    fresh();
    as('leader');
    const fields = C().DOC_TYPES.newsletter.fields.map(f => (f.key === 'classes' ? Object.assign({}, f, { columns: FIX.newsletterRenamedColumns }) : f));
    const tpl = g.api('templates.save', { template: { docType: 'newsletter', facilityId: f1, name: '列を変えた園だより', fields } });
    const r = save('leader', { docType: 'newsletter', facilityId: f1, templateId: tpl.id, content: Object.assign({}, FIX.byType.newsletter, { classes: FIX.newsletterRenamedClasses }) });
    assert.deepStrictEqual(r.content.classes, FIX.newsletterRenamedClasses);
    const text = printPage(r.id, 'sheet').text;
    FIX.newsletterRenamedClasses.forEach(x => assert(text.indexOf(x.c1) >= 0 && text.indexOf(x.c2) >= 0, x.c1 + ' の欄がない'));
  });

  test('ヒヤリハット：記入者は Word に出る・空なら書いた人。切り取って貼る一覧に場所・種類・けがの程度（はじめはチェックなし）', () => {
    fresh();
    const r = save('leader', { docType: 'incident', facilityId: f1, content: FIX.byType.incident });
    const docx = exportText(r.id, 'docx');
    assert(docx.indexOf('記入者') >= 0 && docx.indexOf('先生 一郎') >= 0, '記入者が Word に出ていない');
    const r2 = save('leader', { docType: 'incident', facilityId: f1, content: Object.assign({}, FIX.byType.incident, { reporter: '' }) });
    assert.strictEqual(r2.content.reporter, '主任 美香', '空の記入者に書いた人が入っていない');
    const p = printPage(r.id, 'paste');
    ['place', 'category', 'level'].forEach(k => {
      const m = new RegExp('<input type="checkbox" data-ps="' + k + '"([^>]*)>').exec(p.pasteHtml);
      assert(m, k + ' が切り貼りの一覧にない');
      assert(!/checked/.test(m[1]), k + ' にはじめからチェックが付いている');
    });
    ['場所', '種類', 'けがの程度'].forEach(l => assert(p.pasteHtml.indexOf(l) >= 0, l));
  });

  test('共有の端末：記入者がないと保存できない（WRITER_REQUIRED）。記入者があると記録に残り、印刷に「記入：…」', () => {
    fresh();
    as('ipadUsagi');
    const content = t.fullDiary({ date: '2026-09-15' });
    const before = rows('記録');
    const e = throwsCode(() => g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content }), 'WRITER_REQUIRED');
    assert(/記入者/.test(e.message));
    assert.strictEqual(rows('記録'), before, '断ったのに記録が増えた');
    const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content, writerName: '先生 一郎' });
    assert.strictEqual(r.writerName, '先生 一郎');
    assert(printPage(r.id, 'sheet').text.indexOf('記入：先生 一郎') >= 0, '印刷に記入者が出ていない');
    // 共有でない人は記入者なしで保存できる
    assert(save('staff', { docType: 'notice', facilityId: f1, content: FIX.byType.notice }).id);
  });

  test('行事の書類：振り返り・当日の変更は、計画のときに書いても消えずに保存され、印刷に出る', () => {
    fresh();
    const r = save('leader', { docType: 'event', facilityId: f1, content: Object.assign({}, FIX.byType.event, { review: '', changes: '' }) });
    assert.strictEqual(r.content.review, '');
    const r2 = save('leader', { id: r.id, docType: 'event', baseVersion: r.version, content: FIX.byType.event });
    assert.strictEqual(r2.content.changes, FIX.byType.event.changes);
    assert.strictEqual(r2.content.review, FIX.byType.event.review);
    const text = printPage(r.id, 'sheet').text;
    assert(text.indexOf('当日の変更') >= 0 && text.indexOf(FIX.byType.event.changes) >= 0);
  });

  /* ===== 6.4.10 保存の強さ ===== */

  test('保存の強さ：同じ saveId のくり返しは今の記録を返す（版・変更の記録・記録の数は増えない。開いた版が古くても別保存にしない）', () => {
    fresh();
    const s1 = uid('s');
    const r = save('staff', { docType: 'notice', facilityId: f1, content: FIX.byType.notice, saveId: uid('s') });
    const p = { id: r.id, docType: 'notice', baseVersion: r.version, content: Object.assign({}, r.content, { body: '本文を直した' }), saveId: s1 };
    const a = g.api('records.save', p);
    assert.strictEqual(a.version, 2);
    const nRec = rows('記録'), nHist = histRows();
    const again = g.api('records.save', p);   // 返事が届かなかったときの、同じ saveId でのやり直し
    assert.strictEqual(again.id, r.id);
    assert.strictEqual(again.version, 2);
    assert(!again.conflict);
    assert.strictEqual(rows('記録'), nRec);
    assert.strictEqual(histRows(), nHist, 'くり返しで変更の記録が増えた');
    // 内容を変えて同じ saveId（ふつうはない・画面の不具合）：上書きしないが、届いた文もなくさない（ふつうの保存として扱い、
    // 開いた版が古いので別保存に。統合のときの見直し：前は「くり返し」として届いた文をすてていた）
    const odd = g.api('records.save', Object.assign({}, p, { content: Object.assign({}, p.content, { body: 'ちがう本文' }) }));
    assert(odd.conflict && odd.id !== r.id && odd.content.body === 'ちがう本文', '同じ saveId でちがう内容が届いたときに、届いた文をすてた: ' + JSON.stringify([odd.id, odd.conflict, odd.content.body]));
    as('staff');
    assert.strictEqual(g.api('records.get', { id: r.id }).content.body, '本文を直した', '元の記録を上書きした');
    // ほかの人の同じ saveId は、くり返しとみなさない
    as('leader');
    const other = g.api('records.save', Object.assign({}, p, { baseVersion: 2, content: Object.assign({}, p.content, { body: '主任が直した' }) }));
    assert.strictEqual(other.version, 3);
  });

  test('保存の強さ：開いた版が古くても、間の版が自分の前の保存（prevSaveId）だけなら別保存にしない。ほかの人が直していたら別保存', () => {
    fresh();
    const r = save('staff', { docType: 'notice', facilityId: f1, content: FIX.byType.notice, saveId: uid('s') });
    const s1 = uid('s'), s2 = uid('s'), s3 = uid('s');
    // 1回目の保存は届いたが、返事が届かなかった（画面は版1のまま）
    g.api('records.save', { id: r.id, docType: 'notice', baseVersion: 1, content: Object.assign({}, r.content, { body: '1回目' }), saveId: s1 });
    const b = g.api('records.save', { id: r.id, docType: 'notice', baseVersion: 1, content: Object.assign({}, r.content, { body: '2回目' }), saveId: s2, prevSaveId: s1 });
    assert(!b.conflict, '自分の前の保存なのに別保存になった');
    assert.strictEqual(b.id, r.id);
    assert.strictEqual(b.version, 3);
    assert.strictEqual(b.content.body, '2回目');
    // 主任が直したあと、古い版のまま自分の前の保存をつなげても、別保存にする
    as('leader');
    g.api('records.save', { id: r.id, docType: 'notice', baseVersion: 3, content: Object.assign({}, b.content, { body: '主任' }), saveId: uid('s') });
    as('staff');
    const c = g.api('records.save', { id: r.id, docType: 'notice', baseVersion: 3, content: Object.assign({}, b.content, { body: '3回目' }), saveId: s3, prevSaveId: s2 });
    assert(c.conflict && c.conflict.originalId === r.id, '別保存になっていない');
    // ほかの人が prevSaveId をまねても、つながらない
    as('leader');
    const d = g.api('records.save', { id: r.id, docType: 'notice', baseVersion: 1, content: Object.assign({}, b.content, { body: 'まね' }), saveId: uid('s'), prevSaveId: s2 });
    assert(d.conflict, 'ほかの人の前の保存でつながった');
  });

  test('保存の強さ：別保存になった保存をもう一度送っても、別保存は1つ（同じ別保存を返す）', () => {
    fresh();
    const r = save('staff', { docType: 'notice', facilityId: f1, content: FIX.byType.notice });
    save('leader', { id: r.id, docType: 'notice', baseVersion: 1, content: Object.assign({}, r.content, { body: '主任' }) });
    as('staff');
    const p = { id: r.id, docType: 'notice', baseVersion: 1, content: Object.assign({}, r.content, { body: '先生' }), saveId: uid('s') };
    const a = g.api('records.save', p);
    assert(a.conflict && a.id !== r.id);
    const n = rows('記録');
    const b = g.api('records.save', p);
    assert.strictEqual(b.id, a.id, '2つ目の別保存ができた');
    assert(b.conflict && b.conflict.originalId === r.id);
    assert.strictEqual(rows('記録'), n);
  });

  test('保存の強さ：新しい記録の作り直し（clientKey）は、48時間のあいだ同じ記録への保存。こえたら新しい記録', () => {
    fresh();
    const key = uid('k');
    const s1 = uid('s');
    const p = { docType: 'notice', facilityId: f1, content: FIX.byType.notice, clientKey: key, saveId: s1 };
    const a = save('staff', p);
    const n = rows('記録');
    const again = g.api('records.save', p);   // 同じ saveId のやり直し
    assert.strictEqual(again.id, a.id);
    assert.strictEqual(again.version, 1);
    assert(again.retried);
    assert.strictEqual(rows('記録'), n, '作り直しで記録が増えた');
    // 返事が届かないまま、書き足して保存（新しい saveId・同じ clientKey）
    const more = g.api('records.save', Object.assign({}, p, { saveId: uid('s'), prevSaveId: s1, content: Object.assign({}, p.content, { body: '書き足した' }) }));
    assert.strictEqual(more.id, a.id);
    assert.strictEqual(more.version, 2);
    assert.strictEqual(more.content.body, '書き足した');
    assert.strictEqual(rows('記録'), n);
    // ほかの人の clientKey は使わない
    const other = save('leader', Object.assign({}, p, { saveId: uid('s') }));
    assert.notStrictEqual(other.id, a.id);
    // 48時間をこえたら、新しい記録
    try {
      g.state.now = Date.now() + 49 * 3600 * 1000;
      const late = save('staff', Object.assign({}, p, { saveId: uid('s') }));
      assert.notStrictEqual(late.id, a.id);
    } finally { g.state.now = null; }
    // 削除した記録には戻らない
    as('staff');
    const k2 = uid('k');
    const x = g.api('records.save', { docType: 'notice', facilityId: f1, content: FIX.byType.notice, clientKey: k2 });
    g.api('records.delete', { id: x.id });
    const y = g.api('records.save', { docType: 'notice', facilityId: f1, content: FIX.byType.notice, clientKey: k2 });
    assert.notStrictEqual(y.id, x.id);
  });

  test('保存の強さ：同じクラス・同じ日の日誌（週案は同じ週・月案は同じ月）の元の記録は1つ。2つ目は別保存（sameDay）で、提出は COPY', () => {
    fresh();
    const date = '2026-09-10';
    const a = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date }) });
    assert(!a.conflict);
    assert.strictEqual(C().Db.get('records', a.id).slotKey, 'diary|' + usagi + '|' + date);
    const n = rows('記録');
    const b = save('staffAll', { docType: 'diary', facilityId: f1, classId: usagi, submit: true, content: t.fullDiary({ date, children: '2人目の内容' }) });
    assert.notStrictEqual(b.id, a.id);
    assert.strictEqual(b.conflictOf, a.id);
    assert.strictEqual(b.status, 'draft', '別保存が提出された');
    assert.strictEqual(b.conflict.reason, 'sameDay');
    assert.strictEqual(b.conflict.originalId, a.id);
    assert.strictEqual(b.conflict.className, 'うさぎ組');
    assert.strictEqual(b.conflict.savedBy, '先生 一郎');
    assert.strictEqual(b.duplicateOf, a.id);
    assert(/（高橋 みどりの別保存 /.test(b.title), b.title);
    assert.strictEqual(b.content.children, '2人目の内容');
    assert.strictEqual(rows('記録'), n + 1);
    assert.strictEqual(C().Db.get('records', b.id).slotKey, '', '別保存が書類の枠を持った');
    assert(g.api('history.list', { entity: 'records', id: a.id }).some(x => x.action === '別保存'));
    // 別保存は提出できない（COPY）
    const e = throwsCode(() => g.api('records.status', { id: b.id, action: 'submit' }), 'COPY');
    assert.strictEqual(e.detail.originalId, a.id);
    // 週案（同じ週のほかの日）・月案（同じ月）
    const w1 = save('staffAll', { docType: 'weekly', facilityId: f1, classId: panda, content: FIX.byType.weekly });
    const w2 = save('staffAll', { docType: 'weekly', facilityId: f1, classId: panda, content: Object.assign({}, FIX.byType.weekly, { weekStart: '2026-12-03' }) });
    assert(w2.conflict && w2.conflict.reason === 'sameDay' && w2.conflictOf === w1.id, '同じ週の週案が2つできた');
    const m1 = save('staffAll', { docType: 'monthly', facilityId: f1, classId: panda, content: FIX.byType.monthly });
    const m2 = save('staffAll', { docType: 'monthly', facilityId: f1, classId: panda, content: Object.assign({}, FIX.byType.monthly, { month: '2026/12' }) });
    assert(m2.conflict && m2.conflictOf === m1.id, '同じ月の月案が2つできた');
    // ほかのクラス・ほかの日は別の元の記録
    assert(!save('staffAll', { docType: 'diary', facilityId: f1, classId: panda, content: t.fullDiary({ date }) }).conflict);
    assert(!save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-11' }) }).conflict);
    // 元の記録を削除したら、次に作る記録が元の記録になる。そのあと前の別保存は、新しい元の記録の別保存（提出は COPY。同じ日の日誌が2つ提出されない）
    as('staff');
    g.api('records.delete', { id: a.id });
    const c = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date, children: '作り直し' }) });
    assert(!c.conflict, '削除した記録が枠をふさいでいる');
    assert.strictEqual(c.conflictOf, '');
    as('staffAll');
    const e2 = throwsCode(() => g.api('records.status', { id: b.id, action: 'submit' }), 'COPY');
    assert.strictEqual(e2.detail.originalId, c.id);
    assert.strictEqual(g.api('records.get', { id: b.id }).conflictOf, c.id);
    // 作り直し（clientKey）で別保存になった保存をもう一度送っても、別保存は1つで、知らせもそのまま
    const q = { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date, children: 'もう1人' }), clientKey: uid('k'), saveId: uid('s') };
    const d1 = save('staffAll', q);
    const n2 = rows('記録');
    const d2 = g.api('records.save', q);
    assert.strictEqual(d2.id, d1.id);
    assert.strictEqual(rows('記録'), n2);
    assert(d2.conflict && d2.conflict.reason === 'sameDay' && d2.conflict.originalId === c.id);
  });

  test('保存の強さ：同じ日の元の記録が見られない人には、タイトルや作った人を返さない（sameDay の知らせを短くする）', () => {
    fresh();
    const date = '2026-09-12';
    const a = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date, children: 'ひみつのしるしZ9' }) });
    const keep = C().Access.canView;
    let b;
    try {
      // 見られる範囲の決まりは WS-B。ここでは元の記録だけ見られないことにする（呼ばれたときに Access.canView を使うかを確かめる）
      C().Access.canView = (ctx, rec) => (rec && rec.id === a.id ? false : keep(ctx, rec));
      b = save('staffAll', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date }) });
    } finally { C().Access.canView = keep; }
    // 記録の行では a の別保存。画面には元の記録の ID も返さない（別保存であることだけ。WS-B と合わせた RecordRead.maskCopy）
    assert.strictEqual(C().Db.get('records', b.id).conflictOf, a.id);
    assert(b.conflictOf && b.conflictOf !== a.id, '見られない元の記録の ID が返った：' + b.conflictOf);
    assert.strictEqual(b.originalHidden, true);
    assert.deepStrictEqual(Object.keys(b.conflict).sort(), ['copyId', 'reason']);
    assert.strictEqual(b.conflict.reason, 'sameDay');
    assert(!b.duplicateOf);
    assert(JSON.stringify(b.conflict).indexOf('先生 一郎') < 0 && JSON.stringify(b).indexOf('ひみつのしるしZ9') < 0, '見られない記録の中身・作った人が返った');
  });

  test('保存の強さ：同じ日の書類・作り直しは TextFinder で探す（ロックの中でシートをまるごと読まない）', () => {
    fresh();
    const date = '2026-09-13';
    save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date }) });
    as('staffAll');
    const k = uid('k');
    g.resetIo();
    g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date }), clientKey: k, saveId: uid('s') });
    g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date }), clientKey: k, saveId: uid('s') });
    const locks = g.state.lockLog.filter(l => !l.busy);
    assert(locks.length >= 2);
    const full = [].concat.apply([], locks.map(l => l.reads || [])).filter(r => r.kind === 'full');
    assert.deepStrictEqual(full, [], 'ロックの中でシートをまるごと読んだ：' + JSON.stringify(full));
    assert(g.io('記録').finds >= 2, 'TextFinder を使っていない');
  });

  /* ----- 書類の枠は、記録を書くたびに決め直す（日付・クラスを変えた保存・元に戻す・別保存の反映・削除から戻す。spec 5.6） ----- */
  const slotOf = (id) => C().Db.get('records', id).slotKey;
  const originals = (key) => Array.from(C().RecordSave.findRows('slotKey', key).filter(r => !r.deleted && !r.conflictOf).map(r => r.id));
  const dkey = (cls, date) => 'diary|' + cls + '|' + date;

  test('保存の強さ：日付・クラスを変えて、もう日誌のある日に移す保存は、その日誌の別保存（sameDay）。開いていた記録はそのまま。空いている日には枠ごと移る', () => {
    fresh();
    const a = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-01', children: '1日の内容' }) });
    const b = save('staffAll', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-02', children: '2日の内容' }) });
    assert(!a.conflict && !b.conflict);
    // 先生が 9/1 の日誌の日付を 9/2 に変えて保存 → 9/2 の日誌（高橋さん）の別保存。9/1 の日誌は変わらない
    as('staff');
    const sid = uid('s');
    const p = { id: a.id, docType: 'diary', baseVersion: a.version, content: Object.assign({}, a.content, { date: '2026-09-02', children: '日付を変えた' }), saveId: sid };
    const n = rows('記録');
    const m = g.api('records.save', p);
    assert.notStrictEqual(m.id, a.id, '9/2 に日誌が2つできた');
    assert.strictEqual(m.conflictOf, b.id);
    assert.strictEqual(m.conflict.reason, 'sameDay');
    assert.strictEqual(m.conflict.originalId, b.id);
    assert.strictEqual(m.conflict.fromId, a.id);
    assert.strictEqual(m.conflict.fromTitle, a.title);
    assert.strictEqual(m.content.children, '日付を変えた');
    assert.strictEqual(m.conflictReason, 'sameDay');
    assert.deepStrictEqual(originals(dkey(usagi, '2026-09-02')), [b.id], '9/2 の元の記録が2つ');
    const a2 = g.api('records.get', { id: a.id });
    assert.deepStrictEqual([a2.date, a2.version, a2.content.children, slotOf(a.id)], ['2026-09-01', 1, '1日の内容', dkey(usagi, '2026-09-01')], '開いていた記録が変わった');
    assert.strictEqual(rows('記録'), n + 1);
    // 返事が届かなかったときのやり直し（同じ saveId）：別保存は1つ
    const again = g.api('records.save', p);
    assert.strictEqual(again.id, m.id);
    assert(again.conflict && again.conflict.originalId === b.id && again.conflict.fromId === a.id);
    assert.strictEqual(rows('記録'), n + 1, 'やり直しで別保存が2つできた');
    // 別保存は提出できない（COPY）。高橋さんの日誌は 9/2 のまま
    throwsCode(() => g.api('records.status', { id: m.id, action: 'submit' }), 'COPY');
    // クラスを変えて、もう日誌のあるクラスに移すときも同じ（ぱんだ組 9/2 → うさぎ組 9/2）
    const pd = save('staffAll', { docType: 'diary', facilityId: f1, classId: panda, content: t.fullDiary({ date: '2026-09-02' }) });
    const mv = g.api('records.save', { id: pd.id, docType: 'diary', classId: usagi, baseVersion: pd.version, content: pd.content, saveId: uid('s') });
    assert(mv.conflict && mv.conflict.reason === 'sameDay' && mv.conflictOf === b.id, 'クラスを変えて同じ日の日誌が2つできた');
    assert.strictEqual(g.api('records.get', { id: pd.id }).classId, panda);
    assert.deepStrictEqual(originals(dkey(usagi, '2026-09-02')), [b.id]);
    // 空いている日（9/3）に移す：ふつうに保存され、枠も移る。もとの日（9/1）は空き、新しい日誌が元の記録になる
    as('staff');
    const mv3 = g.api('records.save', { id: a.id, docType: 'diary', baseVersion: a.version, content: Object.assign({}, a.content, { date: '2026-09-03' }), saveId: uid('s') });
    assert(!mv3.conflict && mv3.id === a.id);
    assert.strictEqual(slotOf(a.id), dkey(usagi, '2026-09-03'));
    const c = save('staffAll', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-01' }) });
    assert(!c.conflict, '空いた日に日誌が作れない');
    const d = save('staffAll', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-03' }) });
    assert(d.conflict && d.conflictOf === a.id, '移った先の日を守っていない');
    // 週案（ほかの週に移す）
    const w1 = save('staffAll', { docType: 'weekly', facilityId: f1, classId: panda, content: FIX.byType.weekly });
    const w2 = save('staffAll', { docType: 'weekly', facilityId: f1, classId: panda, content: Object.assign({}, FIX.byType.weekly, { weekStart: '2026-12-07' }) });
    assert(!w2.conflict);
    const wm = g.api('records.save', { id: w2.id, docType: 'weekly', baseVersion: w2.version, content: Object.assign({}, w2.content, { weekStart: '2026-12-02' }), saveId: uid('s') });
    assert(wm.conflict && wm.conflictOf === w1.id, '同じ週の週案が2つできた');
  });

  test('保存の強さ：元に戻す・別保存の反映・削除から戻すでも書類の枠を決め直す。ほかの元の記録がある日には SLOT_TAKEN（何も変えない）', () => {
    fresh();
    // 元に戻す：9/1 → 9/2 に直した日誌を、変更の記録から 9/1 に戻すと、枠も 9/1 に戻る（古い枠が残らない）
    const x = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-01' }) });
    const x2 = save('staff', { id: x.id, docType: 'diary', baseVersion: x.version, content: Object.assign({}, x.content, { date: '2026-09-02' }) });
    assert.strictEqual(slotOf(x.id), dkey(usagi, '2026-09-02'));
    const h = g.api('history.list', { entity: 'records', id: x.id }).find(e => e.action === '更新');
    g.api('history.restore', { historyId: h.id, part: h.part, keys: ['c.date', 'date'] });
    const x3 = g.api('records.get', { id: x.id });
    assert.strictEqual(x3.date, '2026-09-01');
    assert.strictEqual(slotOf(x.id), dkey(usagi, '2026-09-01'), '戻したのに枠が 9/2 のまま');
    assert(!save('staffAll', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-02' }) }).conflict, '9/2 が空かない');
    const y = save('staffAll', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-01' }) });
    assert(y.conflict && y.conflictOf === x.id, '9/1 を守っていない');
    // もう一度 9/2 に戻そうとすると、9/2 には高橋さんの日誌がある → SLOT_TAKEN。何も変わらない
    as('staff');
    const h2 = g.api('history.list', { entity: 'records', id: x.id }).find(e => e.action === '復元');
    const nH = histRows();
    const e = throwsCode(() => g.api('history.restore', { historyId: h2.id, part: h2.part, keys: ['c.date', 'date'] }), 'SLOT_TAKEN');
    assert(e.message.indexOf('9/2のうさぎ組の日誌は、高橋 みどりさんがもう作っています') === 0 && /日付・クラスは元に戻せません/.test(e.message), e.message);
    assert.strictEqual(g.api('records.get', { id: x.id }).date, '2026-09-01');
    assert.strictEqual(histRows(), nH, '断ったのに変更の記録が増えた');
    assert(x2.version);

    // 別保存の反映：9/6 の別保存を 9/5 の元の記録に反映すると、枠も 9/6 に。9/6 にほかの日誌があれば SLOT_TAKEN
    const o = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-05' }) });
    save('staff', { id: o.id, docType: 'diary', baseVersion: o.version, content: Object.assign({}, o.content, { children: '先生が直した' }) });
    as('leader');
    const cp = g.api('records.save', { id: o.id, docType: 'diary', baseVersion: 1, content: Object.assign({}, o.content, { date: '2026-09-06' }) });
    assert(cp.conflict && cp.conflictOf === o.id && cp.conflictReason === 'version', '古い版の保存が別保存にならない');
    assert.strictEqual(slotOf(cp.id), '');
    const applied = g.api('records.applyCopy', { id: cp.id, originalVersion: 2 });
    assert.strictEqual(applied.date, '2026-09-06');
    assert.strictEqual(slotOf(o.id), dkey(usagi, '2026-09-06'), '反映したのに枠が 9/5 のまま');
    assert(!save('staffAll', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-05' }) }).conflict, '9/5 が空かない');
    // 9/7 の別保存を、9/7 にほかの日誌がある日に反映しようとする → SLOT_TAKEN
    const s7 = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-07' }) });
    as('leader');
    const cp2 = g.api('records.save', { id: o.id, docType: 'diary', baseVersion: 1, content: Object.assign({}, applied.content, { date: '2026-09-07' }) });
    assert(cp2.conflict && cp2.conflictOf === o.id);
    const e2 = throwsCode(() => g.api('records.applyCopy', { id: cp2.id, originalVersion: applied.version }), 'SLOT_TAKEN');
    assert(/9\/7のうさぎ組の日誌は、先生 一郎さんがもう作っています/.test(e2.message) && /反映できません/.test(e2.message), e2.message);
    assert.strictEqual(g.api('records.get', { id: o.id }).date, '2026-09-06');
    assert.deepStrictEqual(originals(dkey(usagi, '2026-09-07')), [s7.id]);

    // 削除から戻す：削除しているあいだに同じ日の日誌が作られていたら SLOT_TAKEN（削除したまま）。そちらを削除すれば戻せる
    as('staff');
    const dz = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-08' }) });
    g.api('records.delete', { id: dz.id });
    const nw = save('staffAll', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-08' }) });
    assert(!nw.conflict);
    as('staff');
    const e3 = throwsCode(() => g.api('trash.restore', { entity: 'records', id: dz.id }), 'SLOT_TAKEN');
    assert(/9\/8のうさぎ組の日誌は/.test(e3.message) && /この記録は戻せません/.test(e3.message), e3.message);
    assert.strictEqual(C().Db.get('records', dz.id).deleted, true, '断ったのに戻った');
    as('staffAll');
    g.api('records.delete', { id: nw.id });
    as('staff');
    const back = g.api('trash.restore', { entity: 'records', id: dz.id });
    assert.strictEqual((back.record || back).deleted, false);
    assert.strictEqual(slotOf(dz.id), dkey(usagi, '2026-09-08'));
    assert.deepStrictEqual(originals(dkey(usagi, '2026-09-08')), [dz.id]);

    // 開いているあいだに削除された日誌へ保存：その日にほかの日誌ができていたら、新しい元の記録ではなく、その日誌の別保存
    const dl = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-09' }) });
    as('leader');
    g.api('records.delete', { id: dl.id });
    const other = save('staffAll', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-09', children: '作り直した' }) });
    as('staff');
    const late = g.api('records.save', { id: dl.id, docType: 'diary', baseVersion: dl.version, content: Object.assign({}, dl.content, { children: '削除に気づかず書いた' }) });
    assert(late.conflict && late.conflict.reason === 'sameDay' && late.conflictOf === other.id, '削除された日誌への保存で、同じ日の日誌が2つできた');
    assert.strictEqual(late.content.children, '削除に気づかず書いた');
    assert.deepStrictEqual(originals(dkey(usagi, '2026-09-09')), [other.id]);
  });

  test('保存の強さ：日付（月）が空・読めない日誌・月案は書類の枠を持たず（今日・今月の枠をふさがない）、dateWarning で選び直しをたのむ', () => {
    fresh();
    const odd = save('staffAll', { docType: 'monthly', facilityId: f1, classId: panda, content: Object.assign({}, FIX.byType.monthly, { month: '来年1月' }) });
    assert.strictEqual(odd.content.month, '来年1月', '読めない値を消した');
    assert.strictEqual(slotOf(odd.id), '');
    assert(/「.*」が読めませんでした/.test(odd.dateWarning || ''), odd.dateWarning);
    const real = save('staffAll', { docType: 'monthly', facilityId: f1, classId: panda, content: FIX.byType.monthly });
    assert(!real.conflict, '読めない月の月案が、今月の枠をふさいだ');
    assert(!real.dateWarning);
    // 日付が空の日誌は、今日の枠をふさがない
    const today = C().U.today();
    const empty = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '' }) });
    assert.strictEqual(slotOf(empty.id), '');
    assert(/が空です/.test(empty.dateWarning || ''), empty.dateWarning);
    const td = save('staffAll', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: today }) });
    assert(!td.conflict, '日付が空の日誌が、今日の枠をふさいだ');
    // あとから日付を入れると、枠を持つ（今日はもうあるので、別保存）
    as('staff');
    const fix = g.api('records.save', { id: empty.id, docType: 'diary', baseVersion: empty.version, content: Object.assign({}, empty.content, { date: today }) });
    assert(fix.conflict && fix.conflictOf === td.id);
    // ない日（2月31日）も読めない日付
    assert.strictEqual(C().RecordSave.contentDay('diary', { date: '2026-02-31' }), '');
    assert.strictEqual(C().RecordSave.contentDay('monthly', { month: '2026-12' }), '2026-12-01');
    assert.strictEqual(C().RecordSave.contentDay('incident', { occurredAt: '2026-12-02T10:40' }), '2026-12-02');
  });

  test('別保存のわけ（conflictReason）：同じ日は sameDay・古い版は version。元の記録が見られない人には originalHidden（「元の記録を開く」を出さない）', () => {
    fresh();
    const a = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-21' }) });
    const b = save('staffAll', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-21' }) });
    assert.strictEqual(b.conflictReason, 'sameDay');
    assert.strictEqual(b.originalHidden, false);
    assert.strictEqual(C().Db.get('records', b.id).conflictReason, 'sameDay');
    save('leader', { id: a.id, docType: 'diary', baseVersion: 1, content: Object.assign({}, a.content, { children: '主任' }) });
    const v = save('staff', { id: a.id, docType: 'diary', baseVersion: 1, content: Object.assign({}, a.content, { children: '先生' }) });
    assert.strictEqual(v.conflictReason, 'version');
    assert.strictEqual(g.api('records.get', { id: a.id }).conflictReason, undefined, '元の記録に別保存のわけが付いた');
    // 元の記録が見られない人
    const keep = C().Access.canView;
    let got;
    try {
      C().Access.canView = (ctx, rec) => (rec && rec.id === a.id ? false : keep(ctx, rec));
      as('staffAll');
      got = g.api('records.get', { id: b.id });
    } finally { C().Access.canView = keep; }
    assert.strictEqual(got.originalHidden, true);
    // 元の記録を削除すると originalDeleted（このまま提出できる）
    as('staff');
    g.api('records.delete', { id: a.id });
    as('staffAll');
    const del = g.api('records.get', { id: b.id });
    assert.deepStrictEqual([del.originalDeleted, del.originalHidden], [true, true]);
  });

  test('元の記録が削除された別保存は、提出すると元の記録になり書類の枠を引きつぐ。2つ目の別保存はその記録の別保存（COPY）', () => {
    fresh();
    const a = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-22' }) });
    const b1 = save('staffAll', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-22', children: '1つ目の別保存' }) });
    const b2 = save('leader', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-22', children: '2つ目の別保存' }) });
    assert(b1.conflictOf === a.id && b2.conflictOf === a.id);
    as('staffAll');
    throwsCode(() => g.api('records.status', { id: b1.id, action: 'submit' }), 'COPY');
    as('staff');
    g.api('records.delete', { id: a.id });
    // 1つ目：提出できて、元の記録になる（枠を持つ・別保存の印が消える・変更の記録に残る）
    as('staffAll');
    const s1 = g.api('records.status', { id: b1.id, action: 'submit' });
    assert(C().STATUS_WAITING.indexOf(s1.status) >= 0, s1.status);
    assert.strictEqual(s1.conflictOf, '');
    assert.strictEqual(slotOf(b1.id), dkey(usagi, '2026-09-22'));
    assert.deepStrictEqual(originals(dkey(usagi, '2026-09-22')), [b1.id]);
    assert(g.api('history.list', { entity: 'records', id: b1.id }).some(h => h.action === '元の記録に'), '変更の記録がない');
    // 2つ目：提出できない（いまの元の記録 b1 の別保存になる）
    as('leader');
    const e = throwsCode(() => g.api('records.status', { id: b2.id, action: 'submit' }), 'COPY');
    assert.strictEqual(e.detail.originalId, b1.id);
    const r2 = g.api('records.get', { id: b2.id });
    assert.deepStrictEqual([r2.conflictOf, r2.conflictReason, r2.originalDeleted, r2.status], [b1.id, 'sameDay', false, 'draft']);
    // 新しく作る同じ日の日誌も、b1 の別保存
    const c = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-22' }) });
    assert(c.conflict && c.conflictOf === b1.id);
    // 削除した元の記録は、もう戻せない（同じ日の日誌がある）
    as('staff');
    throwsCode(() => g.api('trash.restore', { entity: 'records', id: a.id }), 'SLOT_TAKEN');
  });

  test('同じ日の別保存の日付を空いている日に直すと、別保存ではなくその日の書類になり提出できる。もう書類のある日に直すと、その書類の別保存（spec 5.6）', () => {
    fresh();
    const O = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-01', children: 'A先生の9/1の記録' }) });
    const cp = save('staffAll', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-01', children: 'B先生の9/2の記録' }) });
    assert(cp.conflict && cp.conflict.reason === 'sameDay' && cp.conflictOf === O.id);
    // 空いている日（9/2）に直して保存 → 同じ記録のまま、別保存ではなくなる（枠は 9/2・変更の記録に残る・知らせる）
    const n = rows('記録');
    const moved = g.api('records.save', { id: cp.id, docType: 'diary', baseVersion: cp.version, content: Object.assign({}, cp.content, { date: '2026-09-02' }), saveId: uid('s') });
    assert.strictEqual(moved.id, cp.id);
    assert(!moved.conflict, '空いている日に直したのに別保存の知らせが出た');
    assert.strictEqual(moved.conflictOf, '');
    assert.strictEqual(C().Db.get('records', cp.id).conflictReason, '');
    assert.strictEqual(slotOf(cp.id), dkey(usagi, '2026-09-02'));
    assert(moved.slotMoved && /別保存ではなく、9\/2のうさぎ組の日誌になりました/.test(moved.slotMoved.message), JSON.stringify(moved.slotMoved));
    assert.strictEqual(rows('記録'), n, '記録が増えた');
    assert(g.api('history.list', { entity: 'records', id: cp.id }).some(h => h.action === '元の記録に'), '変更の記録がない');
    // 提出できる（COPY にならない）。9/1 の元の記録はそのまま
    const sub = g.api('records.status', { id: cp.id, action: 'submit' });
    assert(C().STATUS_WAITING.indexOf(sub.status) >= 0, sub.status);
    const o2 = g.api('records.get', { id: O.id });
    assert.deepStrictEqual([o2.date, o2.content.children, o2.version], ['2026-09-01', 'A先生の9/1の記録', 1]);
    assert.deepStrictEqual(originals(dkey(usagi, '2026-09-01')), [O.id]);
    assert.deepStrictEqual(originals(dkey(usagi, '2026-09-02')), [cp.id]);
    // 反映はもうできない（別保存ではない）。主任が反映しても 9/1 の日誌は動かない
    as('leader');
    throwsCode(() => g.api('records.applyCopy', { id: cp.id, originalVersion: o2.version }), 'NOT_FOUND');
    assert.strictEqual(g.api('records.get', { id: O.id }).date, '2026-09-01');

    // もう書類のある日（9/3）に直す → その日の書類の別保存（見くらべる・反映の相手もそちら）。もとの日（9/1）にもどすと、9/1 の書類の別保存
    const O3 = save('leader', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-03' }) });
    const cp2 = save('staffAll', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-01', children: '2つ目' }) });
    assert.strictEqual(cp2.conflictOf, O.id);
    const to3 = g.api('records.save', { id: cp2.id, docType: 'diary', baseVersion: cp2.version, content: Object.assign({}, cp2.content, { date: '2026-09-03' }) });
    assert.strictEqual(to3.id, cp2.id);
    assert.strictEqual(to3.conflictOf, O3.id);
    assert(to3.conflict && to3.conflict.reason === 'sameDay' && to3.conflict.originalId === O3.id, JSON.stringify(to3.conflict));
    assert.strictEqual(to3.duplicateOf, O3.id);
    assert.strictEqual(slotOf(cp2.id), '');
    assert(g.api('history.list', { entity: 'records', id: O3.id }).some(h => h.action === '別保存'), '9/3 の書類に別保存の記録がない');
    const e = throwsCode(() => g.api('records.status', { id: cp2.id, action: 'submit' }), 'COPY');
    assert.strictEqual(e.detail.originalId, O3.id);
    const back = g.api('records.save', { id: cp2.id, docType: 'diary', baseVersion: to3.version, content: Object.assign({}, to3.content, { date: '2026-09-01' }) });
    assert.strictEqual(back.conflictOf, O.id);
    // 同じ日のまま（中身だけ直す）は別保存のまま。日付が空・読めないときも別保存のまま（9/1 の書類のかわりにはならない）
    const same = g.api('records.save', { id: cp2.id, docType: 'diary', baseVersion: back.version, content: Object.assign({}, back.content, { children: '直した' }) });
    assert(same.conflictOf === O.id && !same.slotMoved);
    const blank = g.api('records.save', { id: cp2.id, docType: 'diary', baseVersion: same.version, content: Object.assign({}, same.content, { date: '' }) });
    assert.strictEqual(blank.conflictOf, O.id);
    // 日付が空の別保存は、元の記録に反映しない（反映すると 9/1 の書類が枠をなくす）。画面は copyMoved で「反映する」を出さない
    as('leader');
    assert.strictEqual(g.api('records.get', { id: cp2.id }).copyMoved, true);
    const e2 = throwsCode(() => g.api('records.applyCopy', { id: cp2.id, originalVersion: 1 }), 'COPY_MOVED');
    assert(/日付かクラスがちがうため、反映できません/.test(e2.message), e2.message);
    assert.deepStrictEqual(originals(dkey(usagi, '2026-09-01')), [O.id]);
    assert.strictEqual(g.api('records.get', { id: O.id }).version, 1);
    // 同じ日の別保存（日付も同じ）なら、今までどおり反映できる
    as('staffAll');
    const ok = g.api('records.save', { id: cp2.id, docType: 'diary', baseVersion: blank.version, content: Object.assign({}, blank.content, { date: '2026-09-01' }) });
    as('leader');
    assert.strictEqual(g.api('records.get', { id: cp2.id }).copyMoved, false);
    const applied = g.api('records.applyCopy', { id: ok.id, originalVersion: 1 });
    assert.deepStrictEqual([applied.id, applied.date, applied.content.children], [O.id, '2026-09-01', '直した']);
  });

  test('前の版で日付を移したままの同じ日の別保存：反映は COPY_MOVED（元の記録は動かない）。提出すると、空いている日ならその日の書類になる', () => {
    fresh();
    const O = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-01', children: 'A先生' }) });
    const cp = save('staffAll', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-01', children: 'B先生' }) });
    // 前の版（このしくみの前）で、日付だけ 9/4 に移っていた別保存を作る（記録の行と内容を直接書きかえる）
    const body = C().Db.get('bodies', cp.id);
    C().Db.update('bodies', cp.id, { content: Object.assign({}, body.content, { date: '2026-09-04' }) });
    C().Db.update('records', cp.id, { date: '2026-09-04' });
    as('leader');
    const got = g.api('records.get', { id: cp.id });
    assert.deepStrictEqual([got.conflictOf, got.copyMoved], [O.id, true]);
    throwsCode(() => g.api('records.applyCopy', { id: cp.id, originalVersion: 1 }), 'COPY_MOVED');
    const o = g.api('records.get', { id: O.id });
    assert.deepStrictEqual([o.date, o.content.children, o.version], ['2026-09-01', 'A先生', 1], '元の記録が動いた');
    assert.strictEqual(C().Db.get('records', cp.id).deleted, false);
    // 書いた人が提出 → 9/4 は空いているので、9/4 の書類になって提出できる
    as('staffAll');
    const s = g.api('records.status', { id: cp.id, action: 'submit' });
    assert(C().STATUS_WAITING.indexOf(s.status) >= 0, s.status);
    assert.strictEqual(s.conflictOf, '');
    assert.strictEqual(slotOf(cp.id), dkey(usagi, '2026-09-04'));
    // 9/5 に移っていた別保存で、9/5 にほかの書類があれば、その書類の別保存にして COPY
    const O5 = save('leader', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-05' }) });
    const cp5 = save('staffAll', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-01', children: 'C' }) });
    const b5 = C().Db.get('bodies', cp5.id);
    C().Db.update('bodies', cp5.id, { content: Object.assign({}, b5.content, { date: '2026-09-05' }) });
    const e = throwsCode(() => g.api('records.status', { id: cp5.id, action: 'submit' }), 'COPY');
    assert.strictEqual(e.detail.originalId, O5.id);
    assert.strictEqual(C().Db.get('records', cp5.id).conflictOf, O5.id);
    assert.deepStrictEqual(originals(dkey(usagi, '2026-09-05')), [O5.id]);
  });

  test('保存の強さ：同じ saveId でも、1回目の保存で作った記録でなければ返さない（ちがう記録・ちがう内容の saveId のくり返しは、内容をなくさずにふつうに保存）', () => {
    fresh();
    const sid = uid('sv');
    // 古い版の保存に、ほかの記録（X）の saveId が付いてきた（画面の不具合・送り直し）→ X を返さず、Y の別保存にする
    const X = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, saveId: sid, content: t.fullDiary({ date: '2026-08-05' }) });
    const Y = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-08-06' }) });
    save('leader', { id: Y.id, docType: 'diary', baseVersion: 1, content: Object.assign({}, Y.content, { children: '主任' }) });
    const r = save('staff', { id: Y.id, docType: 'diary', baseVersion: 1, saveId: sid, content: Object.assign({}, Y.content, { children: '先生が直した' }) });
    assert.notStrictEqual(r.id, X.id, 'ほかの記録が返った（書いた内容がどこにも残らない）');
    assert(r.conflict && r.conflictOf === Y.id && r.content.children === '先生が直した', JSON.stringify({ id: r.id, c: r.conflict }));
    // そのやり直し（同じ saveId・同じ内容）は、その別保存を返す（別保存は1つ）
    const n = rows('記録');
    const again = save('staff', { id: Y.id, docType: 'diary', baseVersion: 1, saveId: sid, content: Object.assign({}, Y.content, { children: '先生が直した' }) });
    assert.strictEqual(again.id, r.id);
    assert.strictEqual(rows('記録'), n);
    // 同じ saveId で、ちがう内容（画面の不具合）→ 前の別保存は返さず、内容を別保存に残す
    const odd = save('staff', { id: Y.id, docType: 'diary', baseVersion: 1, saveId: sid, content: Object.assign({}, Y.content, { children: 'もう一度ちがう文' }) });
    assert(odd.id !== r.id && odd.conflictOf === Y.id && odd.content.children === 'もう一度ちがう文');

    // 削除された記録への保存：削除のあとに作った、ほかの記録の saveId では、その記録を返さない
    const D = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-08-07' }) });
    as('leader');
    g.api('records.delete', { id: D.id });
    const sid2 = uid('sv');
    const N = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, saveId: sid2, content: t.fullDiary({ date: '2026-08-08', children: 'べつの日誌' }) });
    const late = save('staff', { id: D.id, docType: 'diary', baseVersion: D.version, saveId: sid2, content: Object.assign({}, D.content, { children: '削除に気づかず書いた' }) });
    assert.notStrictEqual(late.id, N.id, '削除のあとに作ったほかの記録が返った');
    assert.strictEqual(late.content.children, '削除に気づかず書いた');
    assert.strictEqual(g.api('records.get', { id: N.id }).content.children, 'べつの日誌');
    // 削除された記録への保存のやり直し（同じ saveId・同じ内容）は、1回目に作った記録を返す
    const sid3 = uid('sv');
    const D2 = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-08-10' }) });
    as('leader');
    g.api('records.delete', { id: D2.id });
    const q = { id: D2.id, docType: 'diary', baseVersion: D2.version, saveId: sid3, content: Object.assign({}, D2.content, { children: '1回目' }) };
    const first = save('staff', q);
    assert(first.id !== D2.id && first.conflict && first.conflict.originalDeleted);
    const m = rows('記録');
    const retry = save('staff', q);
    assert.strictEqual(retry.id, first.id);
    assert(retry.conflict && retry.conflict.originalDeleted);
    assert.strictEqual(rows('記録'), m, 'やり直しで記録が増えた');
  });

  test('記録の行に書くところ：RecordSave.gs は insertNew だけ（ほかは RecordLife.mutate の tx。静的な確かめ recordsWrite と同じ見方）', () => {
    const SC = require('../tools/static-checks');
    const res = SC.run();
    const mine = (res.found.recordsWrite || []).filter(k => /^RecordSave\.gs:/.test(k));
    assert.deepStrictEqual(mine, ['RecordSave.gs:insertNew']);
    // 別保存の提出（assertNotCopy）は、mutate の tx を受け取って tx.saveRecord で書く（ロックの中で読み直した記録に）
    assert.strictEqual(C().RecordSave.assertNotCopy.length, 3);
  });

  test('変更の記録が長いため一部だけのとき：その項目は元に戻せない（HISTORY_SHRUNK・restorable:false）。表の内容はこわれない', () => {
    fresh();
    // 改行の多い文：内容（JSON）は上限に入るが、変更の記録（内容の JSON をもう一度 JSON にする）では上限をこえる
    const longText = ('あ\n').repeat(2100);
    const days = FIX.byType.weekly.days.map(r => Object.assign({}, r, { activity: longText }));
    const w = save('staffAll', { docType: 'weekly', facilityId: f1, classId: panda, content: Object.assign({}, FIX.byType.weekly, { days }) });
    const days2 = days.map(r => Object.assign({}, r, { activity: '書きかえた' }));
    save('staffAll', { id: w.id, docType: 'weekly', baseVersion: w.version, content: Object.assign({}, w.content, { days: days2, aim: '書きかえたねらい' }) });
    const h = g.api('history.list', { entity: 'records', id: w.id }).find(e => e.action === '更新');
    const item = h.items.find(i => i.key === 'c.days');
    assert(item && C().History.isShrunk(item.before), '変更前が一部だけになっていない（テストの前提）');
    assert.strictEqual(item.restorable, false);
    assert.strictEqual(item.shrunk, true);
    assert.strictEqual(h.items.find(i => i.key === 'c.aim').restorable, true);
    const nH = histRows();
    const e = throwsCode(() => g.api('history.restore', { historyId: h.id, part: h.part, keys: ['c.days', 'c.aim'] }), 'HISTORY_SHRUNK');
    assert(/一部しか残っていません。元に戻せません。ほかの項目は、この項目を外すと元に戻せます/.test(e.message), e.message);
    assert.deepStrictEqual(e.detail.keys, ['c.days']);
    assert.strictEqual(histRows(), nH);
    const now = g.api('records.get', { id: w.id });
    assert(Array.isArray(now.content.days) && now.content.days.every(r => r.activity === '書きかえた'), '表がこわれた');
    // 短い項目は戻せる
    g.api('history.restore', { historyId: h.id, part: h.part, keys: ['c.aim'] });
    assert.strictEqual(g.api('records.get', { id: w.id }).content.aim, FIX.byType.weekly.aim);
  });

  test('共有の端末の記入者は、PDF・Word・ドキュメントの見出し（記入：…）と一覧の「作成者」（記入者（端末））に出る', () => {
    fresh();
    as('ipadUsagi');
    const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-25' }), writerName: '山田 花子' });
    ['pdf', 'docx', 'gdoc'].forEach(fmt => {
      as('ipadUsagi');
      const text = exportText(r.id, fmt);
      assert(text.indexOf('記入：山田 花子') >= 0, fmt + ' に記入者が出ていない');
      assert(text.indexOf('作成：うさぎ組 iPad') < 0, fmt + ' に端末の名前だけが出ている');
    });
    as('ipadUsagi');
    const csv = csvText('diary');
    assert(csv.indexOf('山田 花子（うさぎ組 iPad）') >= 0, 'CSV の作成者に記入者がない');
    // 共有でない人は今までどおり（記入：作った人）
    const s = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-26' }) });
    assert(exportText(s.id, 'docx').indexOf('記入：先生 一郎') >= 0);
  });

  test('大きさ：44,000字の項目は保存できる。60,000字は TOO_LONG（いちばん長い項目と字数）で何も書かない。変更の記録が長すぎるときは一部だけ記録', () => {
    fresh();
    const big = 'あ'.repeat(44000);
    const ok = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-08-01', children: big }) });
    assert.strictEqual(g.api('records.get', { id: ok.id }).content.children, big);
    const counts = () => [rows('記録'), rows('記録の内容'), histRows()].join('/');
    const before = counts();
    const e = throwsCode(() => save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-08-02', children: 'い'.repeat(60000) }) }), 'TOO_LONG');
    assert.deepStrictEqual(Object.assign({}, e.detail, { over: 0 }), { field: '子どもの姿', key: 'children', chars: 60000, over: 0 });
    assert(e.detail.over > 15000 && e.detail.over % 100 === 0, 'へらす字数：' + e.detail.over);
    assert(e.message.indexOf('『子どもの姿』（60,000字）') >= 0 && e.message.indexOf('約4万5千字') >= 0, e.message);
    assert(e.message.indexOf('あと約' + e.detail.over.toLocaleString('en-US') + '字へらして') >= 0, e.message);
    // 改行の多い文（4万4千字・改行1万1千か所）：字数は上限より少なく見えるので、改行は2字に数えることと、へらす字数を伝える
    const e3 = throwsCode(() => save('staff', { docType: 'notice', facilityId: f1, content: Object.assign({}, FIX.byType.notice, { body: 'あいう\n'.repeat(11000) }) }), 'TOO_LONG');
    assert(/改行と「"」は2字に数えます/.test(e3.message) && e3.message.indexOf('（44,000字）') >= 0, e3.message);
    assert(e3.detail.over >= 10000 && e3.detail.over <= 11000, 'へらす字数：' + e3.detail.over);
    assert.strictEqual(counts(), before, 'TOO_LONG なのに何か書いた');
    // 直すときも同じ（書く前に断る）
    const e2 = throwsCode(() => save('staff', { id: ok.id, docType: 'diary', baseVersion: ok.version, content: Object.assign({}, ok.content, { support: 'う'.repeat(50000) }) }), 'TOO_LONG');
    assert.strictEqual(e2.detail.key, 'support');
    assert.strictEqual(counts(), before);
    assert.strictEqual(g.api('records.get', { id: ok.id }).version, ok.version);
    // 表の中の「\」は、変更の記録では2重に長くなる：内容は入るが、変更の記録は一部だけ（印つき）
    const cell = '\\'.repeat(20000);
    const tbl = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-08-03', individual: [{ child: 'Aちゃん', note: cell }] }) });
    assert.strictEqual(g.api('records.get', { id: tbl.id }).content.individual[0].note, cell, '内容が切れた');
    const h = g.api('history.list', { entity: 'records', id: tbl.id })[0];
    const item = h.items.find(i => i.key === 'c.individual');
    assert(item && /…（長いため一部だけ記録）$/.test(item.after), '変更の記録に印がない');
    const longest = Math.max.apply(null, g.db().getSheets().filter(x => /^変更履歴/.test(x.getName()))
      .map(sh => Math.max.apply(null, sh.data.map(r => Math.max.apply(null, (r || ['']).map(v => String(v || '').length))))));
    assert(longest <= C().History.BUDGET, '変更の記録のセルが長すぎる：' + longest);
  });

  test('変更の記録を短くする（History.shrink）：いちばん長い値から切って印を付け、上限に入る。短いものはそのまま', () => {
    const H = C().History;
    const small = { a: 'x', b: 'y' };
    assert.strictEqual(H.shrink(small), small);
    const o = { a: 'a'.repeat(30000), b: 'b'.repeat(30000), c: 'みじかい' };
    const s = H.shrink(o, 45000);
    assert(JSON.stringify(s).length <= 45000);
    assert.strictEqual(s.c, 'みじかい');
    assert(H.isShrunk(s.a) || H.isShrunk(s.b));
    assert(!H.isShrunk(o.a), '元のものを変えた');
    const q = H.shrink({ t: '"'.repeat(40000) }, 1000);
    assert(JSON.stringify(q).length <= 1000 && H.isShrunk(q.t));
  });

  test('動作の点検（RecordSave.selfCheck）：列があり、TextFinder で書類の枠を探せる。大きさの上限がセルに入る', () => {
    fresh();
    save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-09-20' }) });
    const items = C().RecordSave.selfCheck();
    assert(items.length >= 3);
    items.forEach(i => assert(i.ok && !i.warn, i.label + '：' + i.detail));
    assert(/探せました/.test(items.find(i => i.key === 'recordSave.textFinder').detail));
  });

  test('用紙合わせ（かんたん）：印刷の枠の保存で倍率の補正（0.95〜1.05）と位置の調整を保存し、位置合わせのテストに10cmの線・まん中の十字・倍率', () => {
    fresh();
    as('leader');
    const tpl = g.api('templates.save', { template: { docType: 'diary', facilityId: f1, name: '用紙合わせの日誌', fields: C().DOC_TYPES.diary.fields,
      print: { paper: 'A4', boxes: [{ field: 'children', x: 20, y: 40, w: 120, h: 50 }] } } });
    const saved = g.api('templates.boxes', { id: tpl.id, version: tpl.version, scale: 1.004, offsetX: -1.5, offsetY: 2 });
    assert.strictEqual(saved.id, tpl.id, '別保存になった');
    assert.deepStrictEqual([saved.print.scale, saved.print.offsetX, saved.print.offsetY, saved.print.boxes.length], [1.004, -1.5, 2, 1]);
    assert.strictEqual(g.api('templates.boxes', { id: tpl.id, version: saved.version, scale: 1.2 }).print.scale, 1.05, '1.05 より大きい');
    const again = g.api('templates.get', { id: tpl.id });
    assert.strictEqual(again.print.scale, 1.05);
    assert.strictEqual(again.print.offsetX, -1.5, '倍率だけの保存で位置の調整が消えた');
    const last = g.api('templates.boxes', { id: tpl.id, version: again.version, scale: 0.996 });
    // 位置合わせのテスト（印刷画面 mode=test）：10cmの線（100mm）と目もり・ことば、まん中の十字。枠には位置の調整と倍率の補正をかける
    const pg = printPage(undefined, 'test', 'leader', { template: tpl.id });
    assert.strictEqual(pg.data.template.print.scale, last.print.scale);
    const html = pg.html;
    assert(/ここが10cmになっていれば倍率100%/.test(html), '10cmの線のことばがない');
    assert((html.match(/class="ruler-bar"[^>]*width="100mm"/g) || []).length === 1 && /data-ruler="v"[^>]*height="100mm"/.test(html), '横と縦の100mmの線がない');
    assert((html.match(/<line /g) || []).length >= 202, '1mmごとの目もりがない');
    assert(/class="cross center"/.test(html), 'まん中の十字がない');
    assert(/class="fit-layer" style="transform:translate\(-1\.5mm, 2mm\) scale\(0\.996\)"/.test(html), '枠に位置の調整と倍率がかからない：' + (/fit-layer[^>]*/.exec(html) || [''])[0]);
  });

  test('メールの決まり（WS-A のあと）：差し戻しは理由を書かない（notifyIncludeComment のときだけ書く）・流れの人にだけ・送れる数が0でも止まらない・書いた文は入れない', () => {
    if (!withA()) { console.log('    （WS-A を取りこむと動きます：メールの決まり）'); return; }
    fresh();
    const secret = '内緒のしるしM5';
    const mails = (n) => g.state.mails.slice(n);
    const bodyText = (m) => [m.subject, m.body, m.htmlBody].filter(Boolean).join('\n');
    const setting = (values) => { as('admin'); g.api('settings.save', { values }); };
    // 提出のメールは、WS-A では設定 notifySubmit（はじめはオフ）。ここでは提出のメールの決まりを確かめるのでオンにする
    setting({ notifySubmit: 'TRUE' });
    // 差し戻し：作った人に、理由なしで
    let n = g.state.mails.length;
    const d = save('staffAll', { docType: 'diary', facilityId: f1, classId: panda, submit: true, content: t.fullDiary({ date: '2026-10-01', children: secret }) });
    const sentSubmit = mails(n);
    assert(sentSubmit.length, '提出のメールがない');
    as('leader');
    n = g.state.mails.length;
    // 差し戻しは開いた版にだけ（WS-A：version を渡す）
    g.api('records.status', { id: d.id, action: 'return', comment: '理由の文コメントZ3', version: g.api('records.get', { id: d.id }).version });
    const ret = mails(n);
    assert(ret.length === 1 && [].concat(ret[0].to).join(',').indexOf(USERS.staffAll) >= 0, '差し戻しのメール：' + JSON.stringify(ret.map(m => m.to)));
    assert(bodyText(ret[0]).indexOf('理由の文コメントZ3') < 0, '理由がメールに入った（notifyIncludeComment は FALSE）');
    // notifyIncludeComment のときは理由も
    setting({ notifyIncludeComment: 'TRUE' });
    as('staffAll');
    g.api('records.status', { id: d.id, action: 'submit' });
    as('leader');
    n = g.state.mails.length;
    g.api('records.status', { id: d.id, action: 'return', comment: '理由の文コメントZ4', version: g.api('records.get', { id: d.id }).version });
    assert(mails(n).some(m => bodyText(m).indexOf('理由の文コメントZ4') >= 0), 'notifyIncludeComment なのに理由がない');
    setting({ notifyIncludeComment: 'FALSE' });
    // 流れ（園長）の独自の書式：提出のメールは園長の段の人にだけ
    const tpl = makeCustomTemplate();
    as('leader');
    g.api('templates.save', { template: Object.assign({}, g.api('templates.get', { id: tpl.id }), { route: 'director' }) });
    n = g.state.mails.length;
    save('staffAll', { docType: 'custom', facilityId: f1, templateId: tpl.id, submit: true, content: Object.assign({}, FIX.customContent, { body: secret }) });
    const to = [].concat.apply([], mails(n).map(m => [].concat(m.to))).join(',').split(',').filter(Boolean);
    const dirs = [USERS.director, USERS.director2];
    // WS-A の園長の流れは「園長が確認したら完了（主任は途中で確認できます）」（spec 1.1）。知らせるのは、その流れの段の人（主任・園長）だけで、
    // 園長にはかならず届く。流れにいない人（保育者・本部・管理者）には送らない
    const inRoute = dirs.concat([USERS.leader, USERS.leader2]);
    assert(to.length && to.every(e => inRoute.indexOf(e) >= 0), '園長の流れの段にいない人に送った：' + to.join(','));
    assert(dirs.every(e => to.indexOf(e) >= 0), '園長の流れなのに園長に送っていない：' + to.join(','));
    // 送れる数が0：提出は止まらない
    const keep = g.state.mailQuota;
    try {
      g.state.mailQuota = 0;
      const q = save('staffAll', { docType: 'notice', facilityId: f1, submit: true, content: Object.assign({}, FIX.byType.notice, { body: secret }) });
      assert(C().STATUS_WAITING.indexOf(q.status) >= 0, '送れないときに提出が止まった');
    } finally { g.state.mailQuota = keep; }
    // どのメールにも、書いた文は入らない
    assert(g.state.mails.every(m => bodyText(m).indexOf(secret) < 0), 'メールに書いた文が入った');
  });

  test('二重の提出：メールは1通（WS-A のあと）', () => {
    if (/WS-A fills this in/.test(String(C().RecordLife.reopen))) { console.log('    （WS-A を取りこむと動きます：提出のくり返しは already）'); return; }
    fresh();
    const before = g.state.mails.length;
    const r = save('staff', { docType: 'incident', facilityId: f1, submit: true, content: FIX.byType.incident, saveId: uid('s') });
    as('staff');
    const again = g.api('records.status', { id: r.id, action: 'submit' });
    assert(again.already, '2回目の提出が already にならない');
    const to = {};
    g.state.mails.slice(before).forEach(m => { const k = [].concat(m.to).join(','); to[k] = (to[k] || 0) + 1; });
    // 提出のメールは届いている（0通で「1通ずつ」にならないように）。どの人にも1通だけ
    assert(Object.keys(to).length >= 1, '提出のメールが届いていない');
    assert(Object.keys(to).every(k => to[k] === 1), JSON.stringify(to));
    // 日誌（notifySubmit をオン）：同じ saveId の「保存して提出」のやり直しと、2回目の提出でも、確認する人に1通ずつ
    as('admin');
    g.api('settings.save', { values: { notifySubmit: 'TRUE' } });
    const m0 = g.state.mails.length;
    const sid = uid('s');
    const p = { docType: 'diary', facilityId: f1, classId: panda, submit: true, saveId: sid, clientKey: uid('ck'), content: Object.assign({}, FIX.byType.diary, { date: '2026-09-20' }) };
    const d1 = save('staffAll', p);
    const d2 = save('staffAll', p);                       // 返事が届かなかったときの、同じ saveId のやり直し
    assert.strictEqual(d2.id, d1.id);
    assert(g.api('records.status', { id: d1.id, action: 'submit' }).already, '2回目の提出が already にならない');
    const per = {};
    g.state.mails.slice(m0).forEach(m => { [].concat(m.to).join(',').split(',').filter(Boolean).forEach(e => { per[e] = (per[e] || 0) + 1; }); });
    assert(Object.keys(per).length >= 1 && Object.keys(per).every(e => per[e] === 1), '日誌の二重の提出のメール：' + JSON.stringify(per));
  });

  /* ---------- 統合のときの見直し（WS-E の残り） ---------- */

  test('日時の項目に日付だけ（2026/12/01）を書いたヒヤリハット：書類の日付はその日（今日にしない）', () => {
    fresh();
    const r = save('leader', { docType: 'incident', facilityId: f1, content: Object.assign({}, FIX.byType.incident, { occurredAt: '2026/12/01' }) });
    assert.strictEqual(r.content.occurredAt, '2026/12/01', '書いた値を消した');
    assert.strictEqual(r.date, '2026-12-01');
  });

  test('変更の記録から戻して大きさの上限をこえる：書く前に、どの項目かを言って断る（何も書かない）', () => {
    fresh();
    const long = 'あ'.repeat(30000);
    let r = save('staffAll', { docType: 'diary', facilityId: f1, classId: panda, content: Object.assign({}, FIX.byType.diary, { date: '2026-09-09', children: long }) });
    r = save('staffAll', { id: r.id, docType: 'diary', baseVersion: r.version, content: Object.assign({}, r.content, { children: '短くした' }) });
    r = save('staffAll', { id: r.id, docType: 'diary', baseVersion: r.version, content: Object.assign({}, r.content, { activities: long }) });
    const h = g.api('history.list', { entity: 'records', id: r.id }).find(x => x.items.some(i => i.key === 'c.children' && String(i.after) === '短くした'));
    assert(h, '変更の記録がない');
    const e = throwsCode(() => g.api('history.restore', { historyId: h.id, part: h.part, keys: ['c.children'] }), 'TOO_LONG');
    assert(e.detail && e.detail.field, 'どの項目かが分からない: ' + JSON.stringify(e.detail));
    assert.strictEqual(g.api('records.get', { id: r.id }).version, r.version, '断ったのに版が上がった');
  });

  test('共有の端末（クラスのiPad）で書いた変更の記録には、記入者の名前も残る', () => {
    fresh();
    const r = save('ipadUsagi', { docType: 'diary', facilityId: f1, classId: usagi, writerName: '山田 花子', content: Object.assign({}, FIX.byType.diary, { date: '2026-09-10' }) });
    save('ipadUsagi', { id: r.id, docType: 'diary', baseVersion: r.version, writerName: '佐藤 次郎', content: Object.assign({}, r.content, { children: '佐藤が書き足した' }) });
    as('leader');
    const names = g.api('history.list', { entity: 'records', id: r.id }).map(x => x.name);
    assert(names.some(n => /（山田 花子）/.test(n)) && names.some(n => /（佐藤 次郎）/.test(n)), JSON.stringify(names));
  });

  test('同じ日の書類の別保存：元の記録が削除され、その日にほかの元の記録ができたら「このまま提出できます」と言わない（otherOriginal）', () => {
    fresh();
    const d = '2026-09-11';
    const o = save('staffAll', { docType: 'diary', facilityId: f1, classId: panda, content: Object.assign({}, FIX.byType.diary, { date: d }) });
    const c1 = save('leader', { docType: 'diary', facilityId: f1, classId: panda, content: Object.assign({}, FIX.byType.diary, { date: d, children: 'c1' }) });
    const c2 = save('leader', { docType: 'diary', facilityId: f1, classId: panda, content: Object.assign({}, FIX.byType.diary, { date: d, children: 'c2' }) });
    assert(c1.conflictOf === o.id && c2.conflictOf === o.id, '準備：別保存になっていない');
    as('staffAll');
    g.api('records.delete', { id: o.id });
    as('leader');
    g.api('records.status', { id: c1.id, action: 'submit' });   // c1 が元の記録になる
    const got = g.api('records.get', { id: c2.id });
    assert.strictEqual(got.otherOriginal, true, JSON.stringify({ deleted: got.originalDeleted, other: got.otherOriginal }));
    // 日付が空の同じ日の書類の別保存は copyNoDate
    const c3 = save('leader', { docType: 'diary', facilityId: f1, classId: panda, content: Object.assign({}, FIX.byType.diary, { date: d, children: 'c3' }) });
    const c3b = save('leader', { id: c3.id, docType: 'diary', baseVersion: c3.version, content: Object.assign({}, c3.content, { date: '' }) });
    assert.strictEqual(g.api('records.get', { id: c3b.id }).copyNoDate, true);
  });
  test('共有の端末で書いた記録をあとで主任が直した：記入者はそのまま、印刷・書き出しは「記入：山田 花子・直し：主任 美香」（主任の文を記入者の文に見せない）', () => {
    fresh();
    const r = save('ipadUsagi', { docType: 'diary', facilityId: f1, classId: usagi, writerName: '山田 花子', content: Object.assign({}, FIX.byType.diary, { date: '2026-09-12' }) });
    assert.deepStrictEqual(r.writerFix, [], '直す前から「直し」がある');
    const led = save('leader', { id: r.id, docType: 'diary', baseVersion: r.version, content: Object.assign({}, r.content, { children: '主任が書き直した子どもの姿' }) });
    assert.strictEqual(led.writerName, '山田 花子', '主任が直したら記入者が消えた');
    assert.deepStrictEqual(led.writerFix, ['主任 美香']);
    const pr = printPage(r.id, 'sheet', 'leader');
    assert(/記入：山田 花子・直し：主任 美香/.test(pr.text), '印刷に「直し」が出ない：' + pr.text.slice(0, 300));
    assert(/記入：山田 花子・直し：主任 美香/.test(exportText(r.id, 'docx')), 'Word に「直し」が出ない');
    assert(/山田 花子（うさぎ組 iPad）・直し：主任 美香/.test(csvText('diary')), '一覧の作成者の列に「直し」が出ない');
    // iPad でまた別の人が書いても、主任が直したことは残る（記入者は新しい人）。変更の記録には、だれがどこを直したかが残る
    const again = save('ipadUsagi', { id: r.id, docType: 'diary', baseVersion: led.version, writerName: '佐藤 次郎', content: Object.assign({}, led.content, { activities: '佐藤が書き足した' }) });
    assert.strictEqual(again.writerName, '佐藤 次郎');
    assert.deepStrictEqual(again.writerFix, ['主任 美香'], 'iPad で書き足したら「直し」が消えた');
    as('leader');
    const names = g.api('history.list', { entity: 'records', id: r.id }).map(x => x.name);
    assert(names.some(n => /主任 美香/.test(n)) && names.some(n => /（佐藤 次郎）/.test(n)), JSON.stringify(names));
    // 共有の端末で書いていない記録は「直し」を出さない（作った人の名前だけ）
    const plain0 = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: Object.assign({}, FIX.byType.diary, { date: '2026-09-13' }) });
    const plain1 = save('leader', { id: plain0.id, docType: 'diary', baseVersion: plain0.version, content: Object.assign({}, plain0.content, { children: '主任が直した' }) });
    assert.deepStrictEqual(plain1.writerFix, []);
    assert(!/直し：/.test(printPage(plain0.id, 'sheet', 'leader').text), '共有の端末でない記録に「直し」が出た');
  });

  test('別保存を元の記録に反映するときも、大きさの上限を書く前に確かめる（どの項目かを言って断り、元の記録は変えない）', () => {
    fresh();
    const d = '2026-09-14';
    const o = save('staffAll', { docType: 'diary', facilityId: f1, classId: panda, content: Object.assign({}, FIX.byType.diary, { date: d }) });
    const cp = save('leader', { docType: 'diary', facilityId: f1, classId: panda, content: Object.assign({}, FIX.byType.diary, { date: d, children: '主任の別保存' }) });
    assert.strictEqual(cp.conflictOf, o.id, '準備：同じ日の書類の別保存にならない');
    // 前の版で作った大きな別保存（今の上限の前に保存されたもの）：シートの上では約4万6千字
    const X = C();
    X.Db.update('bodies', cp.id, { content: Object.assign({}, cp.content, { children: 'あ'.repeat(46000) }) });
    X.Db.reset();
    as('leader');
    const e = throwsCode(() => g.api('records.applyCopy', { id: cp.id, originalVersion: o.version }), 'TOO_LONG');
    assert(e.detail && e.detail.key === 'children' && e.detail.field, 'どの項目かが分からない: ' + JSON.stringify(e.detail));
    as('staffAll');
    const after = g.api('records.get', { id: o.id });
    assert.strictEqual(after.version, o.version, '断ったのに元の記録の版が上がった');
    assert.strictEqual(after.content.children, o.content.children, '断ったのに元の記録を書きかえた');
  });

  /* ---------- 見直し1（G1・doctypes-1）：書式を変えても、表に書いた文を落とさない・ずらさない ---------- */

  /** さくら保育園の週案の書式（標準の写し）を作って、いつもの書式にする */
  function weeklyTemplate(name, notDefault) {
    as('leader');
    const b = g.api('templates.get', { id: 'builtin-weekly' });
    return g.api('templates.save', { template: { docType: 'weekly', facilityId: f1, name: name || 'さくら週案', fields: JSON.parse(JSON.stringify(b.fields)), print: b.print, isDefault: !notDefault } });
  }
  function setRows(tpl, key, rows) {
    as('leader');
    const fields = JSON.parse(JSON.stringify(tpl.fields));
    fields.find(f => f.key === key).rows = rows;
    return g.api('templates.save', { template: Object.assign({}, tpl, { fields }) });
  }
  const dayText = (rows) => rows.map(x => x.row + ':' + (x.activity || '')).join('|');

  test('書式の日ごとの行を変えても（月〜土→月〜金→日〜土）、書いた文は消えず・ちがう曜日にずれない：画面・印刷・Word・CSV に「今の書式にない行」として出て、保存しても残る', () => {
    fresh();
    let tpl = weeklyTemplate();
    const days = '月火水木金土'.split('').map(r => ({ row: r, activity: r + '曜：' + (r === '土' ? '土曜保育（合同）で絵本の読み聞かせ' : '劇あそび'), note: '' }));
    const r = save('staffAll', { docType: 'weekly', facilityId: f1, classId: panda, templateId: tpl.id, content: { weekStart: '2026-11-16', aim: 'ねらい', contents: '内容', environment: '環境', support: '援助', days, reflection: '' } });
    // 土曜の行をなくす（園の用紙が月〜金）
    tpl = setRows(tpl, 'days', ['月', '火', '水', '木', '金']);
    as('staffAll');
    let rec = g.api('records.get', { id: r.id });
    assert.strictEqual(dayText(rec.content.days), '月:月曜：劇あそび|火:火曜：劇あそび|水:水曜：劇あそび|木:木曜：劇あそび|金:金曜：劇あそび|土:土曜：土曜保育（合同）で絵本の読み聞かせ', '画面に渡す行');
    let pr = printPage(r.id, 'sheet', 'staffAll');
    assert(/（今の書式にない行）土/.test(pr.text) && /土曜保育（合同）/.test(pr.text), '印刷に土曜の文が出ない：' + pr.text.slice(0, 400));
    assert(/土曜保育（合同）/.test(exportText(r.id, 'docx')), 'Word に土曜の文が出ない');
    assert(/（今の書式にない行）土：土曜：土曜保育（合同）/.test(csvText('weekly')), 'CSV に土曜の文が出ない');
    // そのまま保存しても、土曜の文は消えない
    let sv = save('staffAll', { id: r.id, docType: 'weekly', baseVersion: rec.version, content: Object.assign({}, rec.content, { aim: 'ねらい（直した）' }) });
    assert(/土:土曜：土曜保育（合同）/.test(dayText(C().Db.get('bodies', r.id).content.days)), '保存したら土曜の文が消えた');
    // 画面が今の書式の行だけを送ってきても（前の画面・AIの下書き）、前から保存されていた行は残る
    sv = save('staffAll', { id: r.id, docType: 'weekly', baseVersion: sv.version, content: Object.assign({}, sv.content, { days: sv.content.days.slice(0, 5) }) });
    assert(/土:土曜：土曜保育（合同）/.test(dayText(C().Db.get('bodies', r.id).content.days)), '今の書式の行だけ送ったら土曜の文が消えた');
    // 日曜から始まる書式にする：月曜の文は月曜の行のまま（上からの順番でずらさない）
    tpl = setRows(tpl, 'days', ['日', '月', '火', '水', '木', '金', '土']);
    as('staffAll');
    rec = g.api('records.get', { id: r.id });
    assert.strictEqual(rec.content.days[0].row, '日');
    assert.strictEqual(rec.content.days[0].activity || '', '', '日曜の行に月曜の文が入った');
    assert.strictEqual(rec.content.days[1].activity, '月曜：劇あそび');
    pr = printPage(r.id, 'sheet', 'staffAll');
    assert(!/（今の書式にない行）/.test(pr.text), '書式に土曜が戻ったのに「今の書式にない行」と出た');
    save('staffAll', { id: r.id, docType: 'weekly', baseVersion: sv.version, content: rec.content });
    const stored = C().Db.get('bodies', r.id).content.days;
    assert.strictEqual(dayText(stored), '日:|月:月曜：劇あそび|火:火曜：劇あそび|水:水曜：劇あそび|木:木曜：劇あそび|金:金曜：劇あそび|土:土曜：土曜保育（合同）で絵本の読み聞かせ');
    // 用紙の枠（行の番号は書式の行）：「月」の枠には月曜の文
    as('leader');
    const t2 = g.api('templates.get', { id: tpl.id });
    t2.print.boxes = [{ field: 'days', row: 1, col: 'activity', x: 10, y: 10, w: 60, h: 20 }];
    g.api('templates.save', { template: t2 });
    pr = printPage(r.id, 'form', 'staffAll');
    assert(/月曜：劇あそび/.test(pr.text) && !/火曜/.test(pr.text), '用紙の「月」の枠に月曜の文が出ない：' + pr.text.slice(0, 300));
  });

  test('書式の表の列の名前を変えても・列を消しても、書いた文は消えない（名前を変えた列は前のキーのまま。消した列は「（今の書式にない列）担当」と出て、消すと決めたときだけ消える）', () => {
    fresh();
    as('leader');
    const b = g.api('templates.get', { id: 'builtin-minutes' });
    let tpl = g.api('templates.save', { template: { docType: 'minutes', facilityId: f1, name: 'さくら会議録', fields: JSON.parse(JSON.stringify(b.fields)), print: b.print, isDefault: true } });
    const content = { date: '2026-11-20', kind: '職員会議', attendees: '全員', agenda: '発表会', summary: '話し合った', decisions: '決めた',
      todo: [{ task: '会場の飾りつけ', owner: 'ぱんだ組', due: '12/11' }, { task: 'プログラム印刷', owner: '主任', due: '12/9' }], next: '' };
    const r = save('leader2', { docType: 'minutes', facilityId: f1, templateId: tpl.id, content });
    // 「担当」の列を消す（書式の登録で列の行を消した）
    const fields = JSON.parse(JSON.stringify(tpl.fields));
    const todo = fields.find(f => f.key === 'todo');
    todo.columns = todo.columns.filter(c => c.key !== 'owner');
    as('leader');
    tpl = g.api('templates.save', { template: Object.assign({}, tpl, { fields }) });
    assert((tpl.fields.find(f => f.key === 'todo').retired || []).some(c => c.key === 'owner' && c.label === '担当'), '消した列の名前を書式に残していない');
    const pr = printPage(r.id, 'sheet', 'leader2');
    assert(/（今の書式にない列）担当/.test(pr.text) && /ぱんだ組/.test(pr.text), '印刷に消した列の文が出ない：' + pr.text.slice(0, 500));
    as('leader2');
    assert(/ぱんだ組/.test(exportText(r.id, 'docx')), 'Word に消した列の文が出ない');
    assert(/（今の書式にない列）担当 ぱんだ組/.test(csvText('minutes')), 'CSV に消した列の文が出ない');
    let rec = g.api('records.get', { id: r.id });
    let sv = save('leader2', { id: r.id, docType: 'minutes', baseVersion: rec.version, content: Object.assign({}, rec.content, { next: '12月の会議' }) });
    const owners = () => JSON.stringify(C().Db.get('bodies', r.id).content.todo.map(x => x.owner || ''));
    assert.strictEqual(owners(), '["ぱんだ組","主任"]', '保存したら消した列の文が消えた');
    // 画面が列を送ってこなくても（行の数が同じ）、前の値は残る
    sv = save('leader2', { id: r.id, docType: 'minutes', baseVersion: sv.version, content: Object.assign({}, sv.content, { todo: [{ task: '会場の飾りつけ', due: '12/11' }, { task: 'プログラム印刷', due: '12/9' }] }) });
    assert.strictEqual(owners(), '["ぱんだ組","主任"]', '列を送らなかったら消えた');
    // 「この列を消す」（dropOrphans）を押して保存したときだけ消える
    sv = save('leader2', { id: r.id, docType: 'minutes', baseVersion: sv.version, content: sv.content, dropOrphans: [{ key: 'todo', col: 'owner' }] });
    assert.strictEqual(owners(), '["",""]', '「この列を消す」で消えない');
    assert(g.api('history.list', { entity: 'records', id: r.id }).length >= 3, '消したことが変更の記録に残らない');
  });

  test('計画が確認済みの週案：書式の行が変わっても（日〜土に・項目を足した）、振り返りはそのまま書けて REOPEN_REQUIRED にならず、計画の確認の封印もこわれない', () => {
    fresh();
    let tpl = weeklyTemplate();
    const days = '月火水木金土'.split('').map(r => ({ row: r, activity: r + '曜：劇', note: '準備', actual: '' }));
    const r = save('staffAll', { docType: 'weekly', facilityId: f1, classId: panda, templateId: tpl.id, content: { weekStart: '2026-11-16', aim: 'ねらい', contents: '内容', environment: '環境', support: '援助', expected: '姿', family: '連携', days, reflection: '' } });
    as('staffAll'); g.api('records.status', { id: r.id, action: 'submit' });
    as('leader'); let rec = g.api('records.get', { id: r.id });
    g.api('records.status', { id: r.id, action: 'approve', version: rec.version });
    const fields = JSON.parse(JSON.stringify(tpl.fields));
    fields.find(f => f.key === 'days').rows = ['日', '月', '火', '水', '木', '金'];
    fields.push({ key: 'memo1', label: '新しい欄', type: 'textarea' });
    as('leader');
    tpl = g.api('templates.save', { template: Object.assign({}, tpl, { fields }) });
    as('staffAll');
    rec = g.api('records.get', { id: r.id });
    assert.strictEqual(rec.planLocked, true);
    const c = JSON.parse(JSON.stringify(rec.content));
    c.days.forEach(d => { if (d.row !== '日') d.actual = d.row + '：予定どおり'; });
    c.reflection = '役になりきる姿が増えた。';
    const sv = save('staffAll', { id: r.id, docType: 'weekly', baseVersion: rec.version, content: c });
    assert(sv.version > rec.version, '振り返りが保存されない');
    rec = g.api('records.get', { id: r.id });
    assert.strictEqual(rec.integrity, 'ok', '書式が変わったあとの振り返りの保存で、計画の封印がこわれた');
    const stored = C().Db.get('bodies', r.id).content;
    assert(/土:土曜：劇/.test(dayText(stored.days)) && stored.days.find(x => x.row === '土').actual === '土：予定どおり', '今の書式にない土曜の行の振り返り');
    // 計画になかった行（日）に振り返りを書く → 計画を直してから（文は消さずに断る）。
    // 見直し2・G1：前は REOPEN_REQUIRED（PLAN_LOCKED「振り返りはそのまま書けます」）で、書いたのに断られた理由が分からなかった。
    // 今は PLAN_ROW で「『日』の行は、確認した計画にありません」と行を言う。画面は records.get の planRows で、その行の欄を書けなくする
    assert.deepStrictEqual(rec.planRows.days, ['月', '火', '水', '木', '金', '土'], '確認した計画の行');
    const c2 = JSON.parse(JSON.stringify(rec.content));
    c2.days.find(x => x.row === '日').actual = '日曜も登園';
    const e2 = throwsCode(() => save('staffAll', { id: r.id, docType: 'weekly', baseVersion: rec.version, content: c2 }), 'PLAN_ROW');
    assert(/「日」の行は、確認した計画にありません/.test(e2.message) && !/そのまま書けます。$/.test(e2.message), e2.message);
    assert.deepStrictEqual(e2.detail.rows, ['日']);
    as('staffAll'); g.api('records.status', { id: r.id, action: 'submit' });
    as('leader'); rec = g.api('records.get', { id: r.id });
    g.api('records.status', { id: r.id, action: 'approve', version: rec.version });
    rec = g.api('records.get', { id: r.id });
    assert.strictEqual(rec.status, 'approved');
    assert.strictEqual(rec.integrity, 'ok');
    assert.strictEqual(rec.stamps.final, true);
  });

  test('確認した版を印刷・書き出しするときも「記入：山田 花子・直し：主任 美香」（確認したときの「直し」の名前を、確認した版の行に残す。見直し1）', () => {
    fresh();
    const r = save('ipadUsagi', { docType: 'diary', facilityId: f1, classId: usagi, writerName: '山田 花子', content: Object.assign({}, FIX.byType.diary, { date: '2026-09-15' }) });
    const led = save('leader', { id: r.id, docType: 'diary', baseVersion: r.version, content: Object.assign({}, r.content, { children: '主任が書き直した子どもの姿' }) });
    as('ipadUsagi'); g.api('records.status', { id: r.id, action: 'submit' });
    as('director'); g.api('records.status', { id: r.id, action: 'approve', version: g.api('records.get', { id: r.id }).version });
    const av = g.api('records.get', { id: r.id }).approvedVersion;
    // 訂正中（確認する人が直す）にしてから、確認した版を印刷する
    g.api('records.reopen', { id: r.id, reason: '天気のまちがい', mode: 'self' });
    const vr = g.api('records.version', { id: r.id, version: av });
    assert.deepStrictEqual(vr.record.writerFix, ['主任 美香'], '確認した版に「直し」の名前がない');
    const pr = printPage(r.id, 'sheet', 'director', { version: String(av) });
    assert(/記入：山田 花子・直し：主任 美香/.test(pr.text), '確認した版の印刷に「直し」が出ない：' + pr.text.slice(0, 300));
    const docx = b64(g.api('export.record', { id: r.id, format: 'docx', version: av }).data);
    assert(/記入：山田 花子・直し：主任 美香/.test(docx), '確認した版の Word に「直し」が出ない');
    assert(led.version > r.version);
  });

  test('切り貼りの「この大きさを書式に保存」は、切り貼りの大きさだけを保存する（用紙の枠をふやさない・変えない。見直し1）', () => {
    fresh();
    let tpl = weeklyTemplate();
    as('leader');
    const t0 = g.api('templates.get', { id: tpl.id });
    t0.print.boxes = [{ field: 'aim', x: 30, y: 40, w: 100, h: 20 }];
    tpl = g.api('templates.save', { template: t0 });
    const before = JSON.stringify(tpl.print.boxes);
    const r = save('staffAll', { docType: 'weekly', facilityId: f1, classId: panda, templateId: tpl.id, content: { weekStart: '2026-11-16', aim: 'ねらい', contents: '内容', expected: '予想される姿', family: '家庭との連携' } });
    as('leader');
    const saved = g.api('templates.boxes', { id: tpl.id, version: tpl.version, paste: { expected: { w: 120, h: 40 }, aim: { w: 90, h: 25 } } });
    assert.strictEqual(JSON.stringify(saved.print.boxes), before, '切り貼りの大きさを保存したら、用紙の枠が変わった');
    assert.deepStrictEqual(saved.print.paste.expected, { w: 120, h: 40 });
    // 切り貼りの一覧の大きさは、保存した大きさ。用紙の枠に合わせて印刷するときの枠は、ねらいの1つだけ
    const pp = printPage(r.id, 'paste', 'leader');
    assert(/data-pw="expected" value="120"/.test(pp.pasteHtml) && /data-ph="expected" value="40"/.test(pp.pasteHtml), pp.pasteHtml.slice(0, 400));
    const pf = printPage(r.id, 'form', 'leader');
    assert.strictEqual((pf.html.match(/class="fbox /g) || []).length, 1, '用紙の枠がふえた：' + pf.html.slice(0, 300));
    assert(!/予想される姿/.test(pf.text), '用紙の枠のない項目が、用紙の上に出た');
  });

  test('下書き・確認前を「用紙の枠に合わせて」「切り取って貼る」で印刷しても、透かしだけの紙がふえない（透かしは紙の前に置く。見直し1）', () => {
    fresh();
    const r = save('staffAll', { docType: 'diary', facilityId: f1, classId: panda, content: Object.assign({}, FIX.byType.diary, { date: '2026-09-20' }) });
    as('leader');
    const tpl = g.api('templates.save', { template: { docType: 'diary', facilityId: f1, name: '用紙の日誌', isDefault: false, fields: g.api('templates.get', { id: 'builtin-diary' }).fields,
      print: { paper: 'A4', orientation: 'portrait', boxes: [{ field: 'children', x: 20, y: 30, w: 150, h: 40 }] } } });
    const sv = save('staffAll', { id: r.id, docType: 'diary', templateId: tpl.id, baseVersion: r.version, content: r.content });
    assert(sv.version);
    ['form', 'paste'].forEach(mode => {
      const p = printPage(r.id, mode, 'staffAll');
      const wm = p.html.indexOf('class="wm"'), page = p.html.indexOf('class="page"');
      assert(wm >= 0 && page > wm, mode + '：透かしが紙のうしろにある（透かしだけの紙が1枚ふえる）');
      assert(!/<\/div><div class="wm"/.test(p.html.slice(p.html.lastIndexOf('class="page"'))), mode + '：最後の紙のあとに透かし');
    });
  });

  test('日曜から始まる週案簿（行が日〜土）：週のはじめを日曜日にそろえ（「週のはじめを日曜日（11/29）にそろえました」）、印刷の期間も日曜から（見直し1）', () => {
    fresh();
    let tpl = weeklyTemplate('日曜はじまりの週案', true);
    tpl = setRows(tpl, 'days', ['日', '月', '火', '水', '木', '金', '土']);
    const r = save('staffAll', { docType: 'weekly', facilityId: f1, classId: panda, templateId: tpl.id, content: { weekStart: '2026-12-02', aim: 'ねらい' } });
    assert.strictEqual(r.content.weekStart, '2026-11-29', '日曜日にそろえていない');
    assert(r.adjusted && r.adjusted.message === '週のはじめを日曜日（11/29）にそろえました', JSON.stringify(r.adjusted));
    assert.strictEqual(C().Db.get('records', r.id).slotKey, 'weekly|' + panda + '|2026-11-29');
    const pr = printPage(r.id, 'sheet', 'staffAll');
    assert(/11月29日（日）〜12月5日（土）/.test(pr.text), pr.text.slice(0, 300));
    // 月曜から始まる書式は今までどおり月曜日
    weeklyTemplate('月曜はじまりの週案');
    const m = save('staffAll', { docType: 'weekly', facilityId: f1, classId: panda, content: { weekStart: '2026-12-09', aim: 'ねらい' } });
    assert.strictEqual(m.content.weekStart, '2026-12-07');
    assert(/週のはじめを月曜日（12\/7）にそろえました/.test(m.adjusted.message), m.adjusted.message);
    // 書式の曜日をあとから変えても、書いてある週は勝手に動かさない（週のはじめの日を変えたときだけそろえる）
    const tpl2 = setRows(tpl, 'days', ['月', '火', '水', '木', '金', '土']);
    const again = save('staffAll', { id: r.id, docType: 'weekly', baseVersion: r.version, content: Object.assign({}, r.content, { aim: 'ねらい（直した）' }) });
    assert.strictEqual(again.content.weekStart, '2026-11-29', '書式を変えただけで週が動いた');
    assert(!again.adjusted, JSON.stringify(again.adjusted));
    assert(tpl2.id === tpl.id);
  });

  test('本部の書類（法人全体のお知らせ）の印刷・書き出しの差出人は法人の名前（見直し1：前は差出人が空）', () => {
    fresh();
    const corp = C().Settings.get('corpName');
    assert(corp, '準備：法人の名前がない');
    as('hq');
    const r = g.api('records.save', { docType: 'notice', facilityId: 'ALL', content: { kind: 'お知らせ', audience: '保護者の皆さま', date: '2026-12-01', subject: '年末年始の休園について', body: '12月29日から1月3日まで休園します。' } });
    const pr = printPage(r.id, 'sheet', 'hq');
    assert.strictEqual(pr.data.facility.name, corp);
    assert(pr.text.indexOf(corp) >= 0, '印刷に法人の名前がない：' + pr.text.slice(0, 200));
    assert(!/園長/.test(pr.text.split('年末年始')[0]), '本部の書類に園長の行');
    assert(exportText(r.id, 'docx').indexOf(corp) >= 0, 'Word に法人の名前がない');
  });

  test('保護者への連絡の「確認した版を印刷」：手紙に「版1（確認済み）・いまの版は訂正中」を書かない（園の控えには出す。見直し1）', () => {
    fresh();
    const content = { kind: 'お知らせ', audience: 'うさぎ組の保護者の皆さま', date: '2026-12-01', subject: '発表会のお知らせ', body: '12月12日に発表会を行います。', deadline: '12月10日', contact: 'さくら保育園' };
    const r = save('leader', { docType: 'notice', facilityId: f1, content });
    as('leader'); g.api('records.status', { id: r.id, action: 'submit' });
    as('director');
    g.api('records.status', { id: r.id, action: 'approve', version: g.api('records.get', { id: r.id }).version });
    g.api('records.reopen', { id: r.id, reason: '日付のまちがいを直す', mode: 'self' });
    const letter = printPage(r.id, 'sheet', 'director', { version: '1' });
    assert(!/いまの版は訂正中/.test(letter.text), '保護者への手紙に版の知らせ：' + letter.text.slice(0, 200));
    const arch = printPage(r.id, 'archive', 'director', { version: '1' });
    assert(/版1（確認済み）・いまの版は訂正中/.test(arch.text), '園の控えに版の知らせがない');
    as('director');
    assert(!/いまの版は訂正中/.test(b64(g.api('export.record', { id: r.id, format: 'docx', version: 1 }).data)), 'Word の手紙に版の知らせ');
  });

  test('「要確認」の印：保護者への連絡の締切・お問い合わせ、園だよりのごあいさつ・ひとことも、印刷でオレンジの印にする（見直し1）', () => {
    fresh();
    const n = save('leader', { docType: 'notice', facilityId: f1, content: { kind: 'お知らせ', audience: '保護者の皆さま', date: '2026-12-01', subject: '件名', body: '本文',
      deadline: '（要確認：日にち）', contact: '担当（要確認：電話番号）' } });
    const np = printPage(n.id, 'sheet', 'leader');
    assert.strictEqual((np.html.match(/class="mark-check"/g) || []).length, 2, np.html.slice(0, 600));
    const nl = save('leader', { docType: 'newsletter', facilityId: f1, content: { issueDate: '2026-12-01', title: 'えんだより', greeting: 'ごあいさつ（要確認：行事名）', closing: 'ひとこと（要確認：日付）' } });
    const lp = printPage(nl.id, 'sheet', 'leader');
    assert.strictEqual((lp.html.match(/class="mark-check"/g) || []).length, 2, lp.html.slice(0, 600));
  });
};
