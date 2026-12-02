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
    vm.runInNewContext(sm[1], { window: { DATA, print() {} }, document, console, alert() {} });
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
    // 内容を変えて同じ saveId（ふつうはない）でも、上書きしない
    const odd = g.api('records.save', Object.assign({}, p, { content: Object.assign({}, p.content, { body: 'ちがう本文' }) }));
    assert.strictEqual(odd.content.body, '本文を直した');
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
    // 元の記録を削除したら、次に作る記録が元の記録になる。そのあと別保存は提出できる（元の記録がない）
    as('staff');
    g.api('records.delete', { id: a.id });
    const c = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date, children: '作り直し' }) });
    assert(!c.conflict, '削除した記録が枠をふさいでいる');
    assert.strictEqual(c.conflictOf, '');
    as('staffAll');
    assert.strictEqual(g.api('records.status', { id: b.id, action: 'submit' }).status, 'submitted');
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
    assert.strictEqual(b.conflictOf, a.id);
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

  test('大きさ：44,000字の項目は保存できる。60,000字は TOO_LONG（いちばん長い項目と字数）で何も書かない。変更の記録が長すぎるときは一部だけ記録', () => {
    fresh();
    const big = 'あ'.repeat(44000);
    const ok = save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-08-01', children: big }) });
    assert.strictEqual(g.api('records.get', { id: ok.id }).content.children, big);
    const counts = () => [rows('記録'), rows('記録の内容'), histRows()].join('/');
    const before = counts();
    const e = throwsCode(() => save('staff', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-08-02', children: 'い'.repeat(60000) }) }), 'TOO_LONG');
    assert.deepStrictEqual(e.detail, { field: '子どもの姿', key: 'children', chars: 60000 });
    assert(e.message.indexOf('『子どもの姿』（60,000字）') >= 0 && e.message.indexOf('約4万5千字') >= 0, e.message);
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
    assert(Object.keys(to).every(k => to[k] === 1), JSON.stringify(to));
  });
};
