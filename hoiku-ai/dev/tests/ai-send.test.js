/**
 * AIに送るもののテスト — 担当：WS-C（spec 6.4.7・I1〜I4・I6）
 *
 * このファイルは、お試しデータを入れた直後の状態から始まります（テストごとに t.fresh() で戻す）。
 * t.aiMark() / t.aiBodiesSince(n)：AIの会社に送った文章とファイル（{ provider, model, kind, text, files: [{ mime, name, size, sha256 }] }）。
 * 偽物のAI（dev/fake-ai.js）：日誌の出欠と週案・行事の表に要確認の印、ai.refine は【要確認】、state.fake.draft で下書きの答えを差しかえ。
 * ドライブの OCR：g.state.driveOcrText（文字・関数。'' で読めないPDF）
 *
 * 確かめること（spec 6.4.7）
 *  ・send: の書き忘れ（静的・実行時の AI_SEND_UNDECLARED）、Ai.gs の外の Mask.apply / restore（静的）
 *  ・AIに送るものの表：機能ごとに、何が出ていったか・置き換えたか・送り方（consent）が記録されるか・名前が出ていないか
 *  ・名前が外に出ない（在籍していない子・止めた人・削除した人・前にいた人・本部の人も）、記号がまざらない（1回の呼び出しで1つの置き換え）
 *  ・園・クラスの名前は守る（stoplist）、項目の名前・書き方は置き換えない（Ai.trusted）
 *  ・名前の置き換えオフ、記録する園はサーバーで決める、資料・写真・PDF・録音・名簿の選び方とサーバーの確かめ、前の版の画面でもAIを呼ばない
 *  ・利用記録の sent / sentHash / files / refs.dropped、長いときはドライブに全文
 *  ・AIの答えを項目の形にそろえる（I6）、計画と振り返り（段階）に合わせた下書き
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');
const checks = require('../tools/static-checks');
const media = require('../fixtures/media');

module.exports = function (t) {
  const { test, assert, g, USERS, f1, f2, usagi, momo, R, aiMark, aiBodiesSince, throwsCode, fullDiary, fresh } = t;
  const X = () => g.context;
  const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
  const as = (who) => g.as(USERS[who] || who);
  const setS = (values) => { const keep = g.state.user; as('admin'); g.api('settings.save', { values }); g.as(keep); };
  /** AI利用記録（読みやすい形。月ごとのシートをつなげる） */
  const aiRows = () => { const C = X(); C.Db.reset(); return C.Db.parts('aiLog').slice().sort().reduce((a, p) => a.concat(C.Db.all('aiLog', C.Db.partName('aiLog', p))), []); };
  const lastAi = () => { const r = aiRows(); return r[r.length - 1]; };
  const opRows = () => { const C = X(); C.Db.reset(); return C.Db.parts('opLog').slice().sort().reduce((a, p) => a.concat(C.Db.all('opLog', C.Db.partName('opLog', p))), []); };
  const sentSince = (n) => aiBodiesSince(n).map(x => x.text).join('\n');
  const noNames = (text, names, where) => names.forEach(nm => assert(text.indexOf(nm) < 0, where + '：「' + nm + '」がAIに送られている：' + (text.match(new RegExp('.{0,30}' + nm + '.{0,30}')) || [''])[0]));
  const today = () => X().U.today();

  /** 置き換えの広い範囲の人（在籍していない子・削除した子・ほかの園の子・削除した人・止めた人・前にこの園にいた人） */
  function addPeople() {
    const C = X();
    C.Db.reset();
    C.Db.insert('children', { id: 'K-left', facilityId: f1, classId: usagi, name: 'ほしの りおと', kana: '', nickname: '', active: false, deleted: false });
    C.Db.insert('children', { id: 'K-del', facilityId: f1, classId: usagi, name: '消去 あおい', kana: '', nickname: '', active: true, deleted: true });
    C.Db.insert('children', { id: 'K-f2', facilityId: f2, classId: momo, name: '小川 ひなた', kana: 'おがわ ひなた', nickname: 'ひなちゃん', active: true, deleted: false });
    C.Db.insert('users', { email: 'gone@example-hoiku.jp', name: '退職 ふみか', facilityId: f1, role: '保育者', status: '利用中', deleted: true });
    C.Db.insert('users', { email: 'stop@example-hoiku.jp', name: '停止 ゆうこ', facilityId: f1, role: '保育者', status: '停止', deleted: false });
    C.Db.insert('users', { email: 'moved@example-hoiku.jp', name: '異動 まさお', facilityId: f2, role: '保育者', status: '利用中', deleted: false, pastFacilityIds: f1 });
    C.Db.reset();
  }
  const NAMES_TEXT = 'きょう、山田はなちゃんと鈴木そうたくんとほしの りおとくんと消去 あおいちゃんが砂場で遊んだ。先生 一郎先生、経営 三郎さん、退職 ふみかさん、停止 ゆうこさん、異動 まさおさんも見ていた。';
  const NAMES = ['山田', 'はなちゃん', 'そうた', 'りおと', 'あおい', '一郎', '三郎', 'ふみか', 'ゆうこ', 'まさお'];

  /* ---------- 1. send の宣言（静的・実行時） ---------- */
  test('send の宣言：すべての Ai.chat・Ai.transcribe に send: があり、Ai.gs の外に Mask.apply / restore がない（静的）。書き忘れは場所つきで見つかる', () => {
    const now = checks.run();
    assert(now.ok, now.problems.join('\n'));
    assert(checks.GUARDS.sendDeclared.enabled && checks.GUARDS.maskOutsideAi.enabled, 'WS-C の確かめが止まっている');
    assert.deepStrictEqual(now.found.sendDeclared, []);
    assert.deepStrictEqual(now.found.maskOutsideAi, []);
    const SRC = path.join(__dirname, '..', '..', 'src');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoiku-aisend-'));
    try {
      fs.readdirSync(SRC).forEach(f => fs.copyFileSync(path.join(SRC, f), path.join(dir, f)));
      const add = (f, find, put) => { const p = path.join(dir, f); const s = fs.readFileSync(p, 'utf8'); assert(s.indexOf(find) >= 0); fs.writeFileSync(p, s.replace(find, put)); };
      add('Consult.gs', 'var Consult', "function leak_(m) { return Ai.chat(m, { feature: 'consult' }); }\nfunction ear_(b) { return Ai.transcribe(b, {}); }\nvar Consult");
      add('Materials.gs', 'var Materials', "function mask_(s, m) { return Mask.restore(Mask.apply(s, m), m); }\nvar Materials");
      const r = checks.run({ src: dir });
      const has = (re) => assert(r.problems.some(p => re.test(p)), re + ' が見つからない:\n' + r.problems.join('\n'));
      has(/send: の書き忘れ：決まった場所の外です → Consult\.gs:leak_/);
      has(/send: の書き忘れ：決まった場所の外です → Consult\.gs:ear_/);
      has(/Ai\.gs の外の Mask\.apply\( \/ Mask\.restore\(：決まった場所の外です → Materials\.gs:mask_/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('send の宣言：send がない・知らない書き方・機能に合わない「置き換えなし」は、送る前に AI_SEND_UNDECLARED', () => {
    fresh();
    const C = X();
    const n = aiMark();
    throwsCode(() => C.Ai.chat([{ role: 'user', content: 'こんにちは' }], { feature: 'refine' }), 'AI_SEND_UNDECLARED');
    throwsCode(() => C.Ai.chat([{ role: 'user', content: 'こんにちは' }], { feature: 'refine', send: { unmasked: 'all' } }), 'AI_SEND_UNDECLARED');
    throwsCode(() => C.Ai.chat([{ role: 'user', content: '山田はな' }], { feature: 'draft', send: { unmasked: 'roster' } }), 'AI_SEND_UNDECLARED');
    throwsCode(() => C.Ai.chat([{ role: 'user', content: '山田はな' }], { feature: 'consult', send: { unmasked: 'connection-test' } }), 'AI_SEND_UNDECLARED');
    const blob = C.Utilities.newBlob(Array.from(media.bytes('voice.webm')), 'audio/webm', 'voice.webm');
    throwsCode(() => C.Ai.transcribe(blob, {}), 'AI_SEND_UNDECLARED');
    throwsCode(() => C.Ai.transcribe(blob, { send: { facilityIds: [f1] } }), 'NEEDS_CONSENT');
    // 写真を「選んだ」ことを書いていない呼び出しは送らない
    const e = throwsCode(() => C.Ai.chat([{ role: 'user', content: C.Ai.contentWithFiles('読んで', [{ dataUrl: media.dataUrl('photo.jpg'), name: 'a.jpg' }]) }], { feature: 'vision', send: { facilityIds: [f1] } }), 'NEEDS_CONSENT');
    assert.strictEqual(e.detail.kind, 'file');
    assert.strictEqual(aiBodiesSince(n).length, 0, '断ったのに送っている');
  });

  /* ---------- 2. AIに送るものの表（機能ごと） ---------- */
  test('AIに送るものの表：機能ごとに、送ったもの・名前の置き換え・送り方（consent）・ファイルの指紋が利用記録に残り、置き換える機能では名前が出ない', () => {
    fresh();
    addPeople();
    as('staff');
    const inc = g.api('records.save', { docType: 'incident', facilityId: f1, classId: usagi, content: { occurredAt: today() + 'T10:30', place: '園庭', category: '転倒・転落', level: 'ヒヤリハット（けがなし）', child: 'うさぎ組（2歳）', situation: NAMES_TEXT, response: '支えた。', cause: '段差', prevention: '見守り', parentContact: '伝えた。' } });
    assert(inc.id);
    const jpg = media.dataUrl('photo.jpg'), pdf = media.dataUrl('long.pdf');
    const rows = [
      { name: '下書き', who: 'staff', action: 'ai.draft', p: { docType: 'diary', facilityId: f1, classId: usagi, date: today(), input: NAMES_TEXT }, consent: 'masked-text', maskOn: true },
      { name: '整える', who: 'staff', action: 'ai.refine', p: { text: NAMES_TEXT, action: 'polish', facilityId: f1 }, consent: 'masked-text', maskOn: true },
      { name: '相談', who: 'staff', action: 'consult.send', p: { text: NAMES_TEXT }, consent: 'masked-text', maskOn: true },
      { name: '資料の要約', who: 'staff', action: 'materials.save', p: { item: { facilityId: f1, title: '散歩のきろく', text: NAMES_TEXT }, aiSummary: true }, consent: 'masked-text', maskOn: true },
      { name: 'ヒヤリハットの分析', who: 'director', action: 'dash.analyze', p: { from: '2020-01-01', to: '2099-12-31' }, consent: 'masked-text', maskOn: true },
      { name: '書式（説明の文）', who: 'leader', action: 'templates.ai', p: { docType: 'diary', facilityId: f1, text: NAMES_TEXT }, consent: 'masked-text', maskOn: true },
      { name: '写真をAIで読む', who: 'staff', action: 'ai.extract', p: { dataUrl: jpg, name: '山田はなの連絡帳.jpg', mode: 'ai', consent: true, purpose: NAMES_TEXT, facilityId: f1 }, consent: 'ai-file', maskOn: true, file: ['image', sha(media.bytes('photo.jpg'))] },
      { name: 'PDFをAIで読む', who: 'staff', action: 'ai.extract', p: { dataUrl: pdf, name: 'a.pdf', mode: 'ai', consent: true, facilityId: f1 }, consent: 'ai-file', maskOn: true, file: ['pdf', sha(media.bytes('long.pdf'))] },
      { name: '書式（用紙の写真）', who: 'leader', action: 'templates.ai', p: { docType: 'diary', facilityId: f1, consent: true, text: NAMES_TEXT, files: [{ dataUrl: jpg, name: 'form.jpg' }] }, consent: 'ai-file', maskOn: true, file: ['image', sha(media.bytes('photo.jpg'))] },
      { name: '録音の文字起こし', who: 'staff', action: 'ai.transcribe', p: { dataUrl: media.dataUrl('voice.webm'), consent: true, facilityId: f1 }, consent: 'audio', maskOn: false, file: ['audio', sha(media.bytes('voice.webm'))] },
      { name: '名簿の読み取り（置き換えなし）', who: 'director', action: 'master.ai', p: { kind: 'children', text: '山田 はな\n鈴木 そうた', facilityId: f1, consent: true }, consent: 'roster', maskOn: false, unmasked: ['山田 はな'] },
      { name: '接続テスト', who: 'admin', action: 'settings.test', p: {}, consent: 'test', maskOn: false }
    ];
    rows.forEach(row => {
      as(row.who);
      const before = aiRows().length, n = aiMark();
      g.api(row.action, JSON.parse(JSON.stringify(row.p)));
      const sent = aiBodiesSince(n);
      const logs = aiRows().slice(before);
      assert(sent.length >= 1 && logs.length >= 1, row.name + '：送っていない・記録がない');
      const log = logs[logs.length - 1];
      assert.strictEqual(log.consent, row.consent, row.name + ' の consent');
      assert.strictEqual(log.maskOn, row.maskOn, row.name + ' の maskOn');
      assert(/^[0-9a-f]{64}$/.test(log.sentHash) || (row.consent === 'audio' && log.sentHash === ''), row.name + ' の sentHash');
      assert.strictEqual(log.sentChars, String(log.sent).length, row.name + ' の sentChars');
      if (row.maskOn) noNames(sent.map(x => x.text).join('\n') + JSON.stringify(sent.map(x => x.files)), NAMES, row.name);
      if (row.maskOn) noNames(String(log.sent), NAMES, row.name + '（利用記録の sent）');
      if (row.unmasked) row.unmasked.forEach(nm => assert(sent[0].text.indexOf(nm) >= 0, row.name + '：名簿の名前がそのまま送られていない'));
      if (row.file) {
        assert.strictEqual(log.files.length, 1, row.name + ' のファイル');
        assert.deepStrictEqual([log.files[0].kind, log.files[0].sha256], row.file, row.name + ' のファイルの指紋');
        assert(log.files[0].bytes > 0);
        assert.strictEqual(sent[sent.length - 1].files[0].sha256, row.file[1], row.name + '：送ったファイルと記録の指紋がちがう');
      } else assert.strictEqual(JSON.stringify(log.files), '[]', row.name + ' にファイルの記録がある');
      if (row.consent === 'test') assert(logs.every(l => l.consent === 'test'), '接続テストの記録');
    });
    // 写真のファイル名（名前が入っていることがある）は、AIの会社には送らない（記録には残す）
    const photoLog = aiRows().filter(r => r.consent === 'ai-file' && r.files[0] && r.files[0].name === '山田はなの連絡帳.jpg');
    assert.strictEqual(photoLog.length, 1, 'ファイル名が記録にない');
  });

  /* ---------- 3. 名前が外に出ない・記号がまざらない ---------- */
  test('名前が外に出ない：下書き・整える・相談・資料・分析・書式の文で、子ども・職員・本部・在籍していない子・削除した人・止めた人・前にいた人の名前を送らず、答えでは元に戻る', () => {
    fresh();
    addPeople();
    as('staff');
    let n = aiMark();
    const d = g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, date: today(), input: NAMES_TEXT });
    noNames(sentSince(n), NAMES, '下書き');
    const all = JSON.stringify(d.fields);
    ['山田はな', '鈴木そうた', 'ほしの りおと', '先生 一郎', '経営 三郎', '退職 ふみか', '停止 ゆうこ', '異動 まさお', '消去 あおい'].forEach(nm => assert(all.indexOf(nm) >= 0, '下書きの答えで「' + nm + '」が戻っていない：' + all.slice(0, 300)));
    assert(!/\[(子ども|職員)\d+[a-z]*\]/.test(all), '記号が残っている');
    assert(d.masked >= 9 && d.maskOn === true);
    n = aiMark();
    const r = g.api('ai.refine', { text: NAMES_TEXT, action: 'polish', facilityId: f1 });
    noNames(sentSince(n), NAMES, '整える');
    assert(r.text.indexOf('山田はな') >= 0 && r.text.indexOf('異動 まさお') >= 0, r.text);
    n = aiMark();
    const c = g.api('consult.send', { text: '山田はなちゃんと退職 ふみかさんのこと' });
    noNames(sentSince(n), NAMES, '相談');
    assert(/山田はな/.test(c.messages[1].content) && /退職 ふみか/.test(c.messages[1].content), c.messages[1].content);
    // 続きの相談：前のやり取り（戻した名前が入っている）も置き換えて送る
    n = aiMark();
    g.api('consult.send', { threadId: c.threadId, text: 'つづき' });
    noNames(sentSince(n), NAMES, '相談の続き');
    n = aiMark();
    const m = g.api('materials.save', { item: { facilityId: f1, title: '散歩', text: NAMES_TEXT }, aiSummary: true });
    noNames(sentSince(n), NAMES, '資料の要約');
    assert(/山田はな/.test(m.summary) && m.summaryBy === 'ai', JSON.stringify(m));
    g.api('records.save', { docType: 'incident', facilityId: f1, classId: usagi, content: { occurredAt: today() + 'T09:00', place: '園庭', category: 'その他', level: 'ヒヤリハット（けがなし）', child: 'うさぎ組', situation: NAMES_TEXT, response: 'a', cause: 'b', prevention: 'c', parentContact: 'd' } });
    as('director');
    n = aiMark();
    g.api('dash.analyze', { from: '2020-01-01', to: '2099-12-31' });
    noNames(sentSince(n), NAMES, '分析');
    as('leader');
    n = aiMark();
    g.api('templates.ai', { docType: 'diary', facilityId: f1, text: NAMES_TEXT });
    noNames(sentSince(n), NAMES, '書式の文');
  });

  test('記号がまざらない：本部が f1 の下書きに f1 の子の記録と f2 の子の入力を入れても名前は出ず、答えではそれぞれ正しい子に戻る（相談も）', () => {
    fresh();
    addPeople();
    as('staff');
    const rec = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary({ date: '2026-11-20', children: '鈴木そうたくんが積み木を高く積んだ。' }) });
    as('hq');
    let refTok = '', inTok = '';
    g.state.fake.draft = (prompt, base) => {
      refTok = (/# 参考資料[\s\S]*?(\[子ども\d+[a-z]*\])/.exec(prompt) || [])[1] || '';
      inTok = (/# 保育者が話した・書いた内容\n[^\n]*?(\[子ども\d+[a-z]*\])/.exec(prompt) || [])[1] || '';
      return Object.assign({}, base, { fields: Object.assign({}, base.fields, { children: refTok + 'の積み木を、' + inTok + 'がそばで見ていた。' }) });
    };
    try {
      const n = aiMark();
      const d = g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, date: '2026-11-21', input: '小川ひなたちゃんがそばで見ていた。', refs: [{ kind: 'record', ids: [rec.id] }] });
      noNames(sentSince(n), ['鈴木', 'そうた', '小川', 'ひなた'], '本部の下書き');
      assert(refTok && inTok && refTok !== inTok, '記号が同じ：' + refTok + ' / ' + inTok);
      assert.strictEqual(d.fields.children, '鈴木そうたの積み木を、小川ひなたがそばで見ていた。');
    } finally { delete g.state.fake.draft; }
    const n2 = aiMark();
    const c = g.api('consult.send', { text: '鈴木そうたくんと小川ひなたちゃんがけんかした' });
    noNames(sentSince(n2), ['鈴木', 'そうた', '小川', 'ひなた'], '本部の相談');
    assert(/鈴木そうたくんと小川ひなたちゃん/.test(c.messages[1].content), c.messages[1].content);
  });

  test('園・クラスの名前は守る：子どもが「さくら」でも「さくら保育園のさくら組のさくらちゃん」は「さくらちゃん」だけを置き換え、項目の名前・書き方は変えない（Ai.trusted）', () => {
    fresh();
    const C = X();
    C.Db.reset();
    C.Db.insert('classes', { id: 'CL-sakura', facilityId: f1, name: 'さくら組', age: '4歳児', count: 20, order: 9, active: true, deleted: false });
    C.Db.insert('children', { id: 'K-sakura', facilityId: f1, classId: 'CL-sakura', name: 'さくら', kana: '', nickname: '', active: true, deleted: false });
    // 「ねらい」と呼ばれる子（項目の名前「今日のねらい」や書き方の文は置き換えない）
    C.Db.insert('children', { id: 'K-nerai', facilityId: f1, classId: usagi, name: '石田 ねらい', kana: '', nickname: '', active: true, deleted: false });
    C.Db.reset();
    const stop = C.Mask.stoplist([f1]);
    ['さくら保育園', 'さくら園', 'さくら組', 'うさぎ組', 'ひまわりこども園'].forEach(s => assert(stop.indexOf(s) >= 0, s + ' が守られていない'));
    as('staff');
    const n = aiMark();
    const d = g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, date: today(), input: 'さくら保育園のさくら組のさくらちゃんが、ねらいちゃんと遊んだ。' });
    const sent = sentSince(n);
    assert(/さくら保育園のさくら組の\[子ども\d+[a-z]*\]ちゃんが、\[子ども\d+[a-z]*\]ちゃんと遊んだ/.test(sent), sent.slice(-400));
    assert(sent.indexOf('さくらちゃん') < 0 && sent.indexOf('ねらいちゃん') < 0);
    // 決まった文・項目の名前・書き方はそのまま
    const dt = C.DOC_TYPES.diary;
    assert(sent.indexOf('- key: "aim" ／ 名前: 今日のねらい') >= 0, '項目の名前が置き換わった');
    assert(sent.indexOf(dt.guide) >= 0, '書き方の案内が置き換わった');
    assert(sent.indexOf(C.Generate.BASE_RULES) >= 0, '決まった指示が置き換わった');
    assert(sent.indexOf('園：さくら保育園（保育園）') >= 0, '園の名前が置き換わった');
    assert(/さくら保育園のさくら組のさくらちゃん/.test(JSON.stringify(d.fields)), '答えで戻っていない');
    // 整える：知っている欄の名前は置き換えない。知らない欄の名前（画面から来た文字）は置き換える
    let m = aiMark();
    g.api('ai.refine', { text: 'ねらいちゃんが笑った', action: 'polish', facilityId: f1, docType: 'diary', fieldLabel: '今日のねらい' });
    assert(sentSince(m).indexOf('「今日のねらい」の欄の') >= 0, sentSince(m));
    m = aiMark();
    g.api('ai.refine', { text: '笑った', action: 'polish', facilityId: f1, docType: 'diary', fieldLabel: 'ねらいちゃんのこと' });
    assert(sentSince(m).indexOf('ねらいちゃん') < 0, '画面から来た欄の名前を置き換えていない');
  });

  test('置き換えない部分の印（Ai.trusted）は、入力した文ではまねできない（印の文字は送る前に消え、名前は置き換わる）', () => {
    fresh();
    as('staff');
    const n = aiMark();
    const fake = '\uE000abcdef\uE001山田はなちゃん\uE002abcdef\uE003';
    g.api('ai.refine', { text: fake + 'が笑った', action: 'polish', facilityId: f1 });
    const sent = sentSince(n);
    assert(sent.indexOf('山田はな') < 0, '印をまねした文で名前が出た');
    assert(!/[\uE000-\uE003]/.test(sent), '印の文字がAIに送られた');
    const log = lastAi();
    assert(!/[\uE000-\uE003]/.test(log.sent), '印の文字が利用記録に残った');
  });

  test('名前が外に出ない（独自の書式）：書式の名前・選択肢・表の行・補足・書き方・欄の名前に書いた名前も置き換え、答えでは元に戻して選択肢・行に合わせる', () => {
    fresh();
    addPeople();
    as('director');
    const tpl = g.api('templates.save', { template: { docType: 'custom', facilityId: f1, name: '山田 はなの個別記録', fields: [
      { key: 'date', label: '日付', type: 'date' },
      { key: 'subject', label: '件名', type: 'text' },
      { key: 'tanto', label: '担当（先生 一郎か主任 美香）', type: 'select', options: ['先生 一郎', '主任 美香'] },
      { key: 'kids', label: '子どもごとの様子', type: 'table', rows: ['山田 はな', '鈴木 そうた'], columns: [{ key: 'c1', label: '様子' }] },
      { key: 'note', label: '山田 はなの様子', type: 'textarea', hint: 'はなちゃんはアレルギーあり', aiHint: '鈴木そうたくんと退職 ふみかさんのことも書く' }
    ] } });
    assert(tpl.id);
    as('staff');
    const n = aiMark();
    const d = g.api('ai.draft', { docType: 'custom', templateId: tpl.id, facilityId: f1, date: today(), input: '砂場で遊んだ。' });
    const sent = sentSince(n);
    noNames(sent, ['山田', 'はな', '鈴木', 'そうた', '一郎', '美香', 'ふみか'], '独自の書式の下書き');
    // 決まった言葉（項目の名前のうちアプリが決めたもの・形式の言葉）は置き換えない
    assert(sent.indexOf('- key: "date" ／ 名前: 日付 ／ 形式: 日付 YYYY-MM-DD') >= 0, '決まった言葉が置き換わった');
    assert(/key: "tanto"[^\n]*形式: 次のどれか1つ（\[職員\d+[a-z]*\]、\[職員\d+[a-z]*\]）/.test(sent), '選択肢が記号になっていない：' + (sent.match(/key: "tanto".*/) || [''])[0]);
    assert(/行は「\[子ども\d+[a-z]*\]・\[子ども\d+[a-z]*\]」の順で 2行/.test(sent), '表の行が記号になっていない');
    // 偽物のAIは記号のまま答える（選択肢は1つめ・表は行の見出し）→ 元の名前に戻して、選択肢・行に合わせる
    assert.strictEqual(d.fields.tanto, '先生 一郎', '選ぶ項目が元に戻らない：' + d.fields.tanto);
    assert.deepStrictEqual(d.fields.kids.map(r => r.row), ['山田 はな', '鈴木 そうた']);
    assert(d.fields.kids.every(r => r.c1), '表の行に答えが入らない：' + JSON.stringify(d.fields.kids));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(d.rawTyped)), {}, '戻した答えが選択肢に合わない');
    // 行の見出しが記号で、空白のちがう名前で戻っても（「鈴木そうた」）その行に入る
    g.state.fake.draft = (prompt, base) => {
      const toks = (/行は「(\[子ども\d+[a-z]*\])・(\[子ども\d+[a-z]*\])」/.exec(prompt) || []).slice(1);
      return Object.assign({}, base, { fields: Object.assign({}, base.fields, { kids: [{ row: toks[1], c1: 'B' }, { row: toks[0], c1: 'A' }] }) });
    };
    try {
      const d2 = g.api('ai.draft', { docType: 'custom', templateId: tpl.id, facilityId: f1, date: today(), input: '鈴木そうたくんが先に来た。' });
      assert.deepStrictEqual(d2.fields.kids.map(r => r.row + ':' + r.c1), ['山田 はな:A', '鈴木 そうた:B'], JSON.stringify(d2.fields.kids));
    } finally { delete g.state.fake.draft; }
    // 整える：独自の書式の欄の名前（園が書いた文）は置き換える。アプリが決めた欄の名前はそのまま
    let m = aiMark();
    g.api('ai.refine', { text: '笑った', action: 'polish', facilityId: f1, docType: 'custom', fieldLabel: '山田 はなの様子' });
    noNames(sentSince(m), ['山田', 'はな'], '整える（独自の欄の名前）');
    m = aiMark();
    g.api('ai.refine', { text: '笑った', action: 'polish', facilityId: f1, docType: 'diary', fieldLabel: '子どもの姿' });
    assert(sentSince(m).indexOf('「子どもの姿」の欄の') >= 0, sentSince(m).slice(0, 300));
  });

  test('下書きを画面に入れる（DraftMerge・js_input）：空いている項目だけ・振り返りの段階の表・形にできなかった形のある項目（もとの値は空にして prev に）', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'js_input.html'), 'utf8');
    const i = src.indexOf('const DraftMerge = {');
    const j = src.indexOf('\n};\n', i);
    assert(i >= 0 && j > i, 'js_input に DraftMerge がない');
    const D = new Function(src.slice(i, j + 3) + '\nreturn DraftMerge;')();
    const plan = (r, a, n, act) => ({ row: r, activity: a, note: n, actual: act });
    const cur = { weekStart: '2026-11-30', aim: '計画のねらい', reflection: '', days: [plan('月', '散歩', '帽子', ''), plan('火', '製作', 'のり', '雨で室内'), plan('水', '', '', '')] };
    const ai = { reflection: 'AIの振り返り', days: [plan('月', '散歩', '帽子', 'AIの実際月'), plan('火', '製作', 'のり', 'AIの実際火'), plan('水', 'AIの計画水', '', '')] };
    // 振り返りの段階・空いている項目だけ（ふだん）：表は捨てずに、空いている振り返りのマスに入れる。書いてあるマスは変えない
    let r = D.merge(cur, ai, { fillMode: 'empty', dk: 'weekStart', stage: 'review', typed: {}, rawTyped: {} });
    assert.strictEqual(r.next.reflection, 'AIの振り返り');
    assert.deepStrictEqual(r.next.days.map(x => x.actual), ['AIの実際月', '雨で室内', ''], '振り返りの列が入らない・書いた文が変わった');
    assert.strictEqual(r.next.days[2].activity, 'AIの計画水', '空いているマスに入らない');
    assert.strictEqual(r.next.aim, '計画のねらい');
    assert('days' in r.applied && 'reflection' in r.applied);
    // 全体を書き直す：AIが書いたマスは書きかえる。AIが空で返したマスで、いまの文を消さない
    r = D.merge(cur, { days: [plan('月', '', '', ''), plan('火', '製作', 'のり', 'AIの実際火')] }, { fillMode: 'all', stage: 'review' });
    assert.deepStrictEqual(r.next.days.slice(0, 2).map(x => x.activity + '/' + x.actual), ['散歩/', '製作/AIの実際火']);
    // 段階のない書類（v5 と同じ）：空いている項目だけなら、値のある表はそのまま
    r = D.merge(cur, ai, { fillMode: 'empty', dk: 'weekStart', stage: '', typed: {} });
    assert.strictEqual(r.next.days, cur.days);
    assert(!('days' in r.applied));
    // 形にできなかった日時：新しい報告の今の日時は残さず空に（必須の確かめで止まる）。もとの値は prev に
    const inc = { occurredAt: '2026-12-02T11:42', place: '園庭', situation: '' };
    r = D.merge(inc, { occurredAt: '', place: '', situation: 'すべり台で' }, { fillMode: 'empty', dk: 'occurredAt', typed: { occurredAt: true, place: true }, rawTyped: { occurredAt: '10時半ごろ' } });
    assert.strictEqual(r.next.occurredAt, '', 'まちがった日時が残った');
    assert.strictEqual(r.prev.occurredAt, '2026-12-02T11:42');
    assert.strictEqual(r.next.place, '園庭', 'AIが答えなかった選ぶ項目を消した');
    assert.strictEqual(r.next.situation, 'すべり台で');
    assert.deepStrictEqual(r.raw, { occurredAt: '10時半ごろ' }, '要確認の印をつける項目');
    // 空の欄なら prev はない
    r = D.merge({ occurredAt: '' }, { occurredAt: '' }, { typed: { occurredAt: true }, rawTyped: { occurredAt: '10時半ごろ' } });
    assert.deepStrictEqual(r.prev, {});
    assert.deepStrictEqual(r.raw, { occurredAt: '10時半ごろ' });
    // 「空いている項目だけ」で値のある形のある項目（日付の項目ではない）は、AIの答えをもともと使わない → 値も印もそのまま
    const inc2 = { occurredAt: '2026-12-02T11:42', foundAt: '11:50' };
    r = D.merge(inc2, { occurredAt: '', foundAt: '' }, { fillMode: 'empty', dk: 'occurredAt', typed: { occurredAt: true, foundAt: true }, rawTyped: { occurredAt: '10時半ごろ', foundAt: 'お昼ごろ' } });
    assert.strictEqual(r.next.foundAt, '11:50', '「空いている項目だけ」なのに書いてある時刻を消した');
    assert.deepStrictEqual(r.skipped, ['foundAt']);
    assert.deepStrictEqual(r.raw, { occurredAt: '10時半ごろ' }, '使わない答えに印をつけた');
    assert.strictEqual(r.next.occurredAt, '', '日付の項目は「空いている項目だけ」でもAIの答えで決める（形にできなければ空）');
    // 「全体を書き直す」なら、値のある項目も空にして印をつける
    r = D.merge(inc2, { occurredAt: '', foundAt: '' }, { fillMode: 'all', dk: 'occurredAt', typed: { occurredAt: true, foundAt: true }, rawTyped: { foundAt: 'お昼ごろ' } });
    assert(r.next.foundAt === '' && r.prev.foundAt === '11:50' && r.raw.foundAt === 'お昼ごろ' && r.skipped.length === 0, JSON.stringify(r));
    // ボタンの言葉
    const y = String(new Date().getFullYear());
    assert.strictEqual(D.label('datetime', y + '-12-02T11:42'), '12/2 11:42');
    assert.strictEqual(D.label('datetime', '2020-12-02T11:42'), '2020/12/2 11:42');
    assert.strictEqual(D.label('month', '2026-01'), '2026年1月');
    assert.strictEqual(D.label('time', '10:30'), '10:30');
  });

  test('計画が確認済みの記録にAIの下書きを入れる（DraftMerge の plan・見直し3・G1）：計画の項目・列と、確認した計画にない行（あとで書式に足した「土」）には入れない', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'js_input.html'), 'utf8');
    const i = src.indexOf('const DraftMerge = {');
    const j = src.indexOf('\n};\n', i);
    const D = new Function(src.slice(i, j + 3) + '\nreturn DraftMerge;')();
    const day = (r, a, act) => ({ row: r, activity: a, note: '準備', actual: act });
    const cur = { weekStart: '2026-11-16', aim: '計画のねらい', reflection: '', days: ['月', '火', '水', '木', '金', '土'].map(r => day(r, r + '曜：劇', '')) };
    // AIの答え：振り返りの列と評価・反省のほかに、計画の項目（ねらい）・計画の列（活動・行事）・計画にない「土」の行の実際も返した
    const ai = { aim: 'AIが書きかえたねらい', reflection: 'AIの評価・反省', days: ['月', '火', '水', '木', '金', '土'].map(r => day(r, 'AIの活動' + r, r === '土' ? '土曜保育は合同で絵本を読んだ' : 'AIの実際' + r)) };
    const plan = { fields: ['reflection'], cols: { days: ['actual'] }, rows: { days: ['月', '火', '水', '木', '金'] }, rowKey: s => String(s).replace(/曜日?$/, '') };
    let r = D.merge(cur, ai, { fillMode: 'all', stage: 'review', typed: {}, rawTyped: {}, plan });
    assert.strictEqual(r.next.aim, '計画のねらい', '計画の項目（ねらい）にAIの答えを入れた');
    assert(!('aim' in r.applied), '計画の項目を「AIが入れた」にした');
    assert.strictEqual(r.next.reflection, 'AIの評価・反省');
    assert.deepStrictEqual(r.next.days.map(x => x.activity), cur.days.map(x => x.activity), '計画の列（活動・行事）を書きかえた');
    assert.deepStrictEqual(r.next.days.map(x => x.row + ':' + x.actual), ['月:AIの実際月', '火:AIの実際火', '水:AIの実際水', '木:AIの実際木', '金:AIの実際金', '土:'], '確認した計画にない「土」の行に入れた、または振り返りの列が入らない');
    // 見出しのくらべ方（「土曜」→「土」）でも、計画にない行と分かる
    r = D.merge(cur, { days: [day('土曜', '', '書いた')] }, { fillMode: 'all', stage: 'review', plan });
    assert(!('days' in r.applied), '「土曜」の見出しの答えを計画にない行に入れた');
    // 月案（表のない計画）：計画の項目はどれも入れず、振り返りの項目だけ
    const m = D.merge({ month: '2026-11', aim: 'ねらい', events: '行事', reflection: '' }, { month: '2026-12', aim: 'AIのねらい', events: 'AIの行事', reflection: 'AIの反省' },
      { fillMode: 'all', dk: 'month', stage: 'review', typed: { month: true }, rawTyped: { month: '来月' }, plan: { fields: ['reflection'], cols: {}, rows: {} } });
    assert.deepStrictEqual([m.next.month, m.next.aim, m.next.events, m.next.reflection], ['2026-11', 'ねらい', '行事', 'AIの反省'], JSON.stringify(m.next));
    assert.deepStrictEqual(m.raw, {}, '計画の項目（年月）に「要確認」の印をつけた');
    // 計画の段階（plan があっても stage が review でない）・計画がまだ確認されていない記録（plan なし）は、今までどおり
    r = D.merge(cur, ai, { fillMode: 'all', stage: 'plan', plan });
    assert.strictEqual(r.next.aim, 'AIが書きかえたねらい');
    r = D.merge(cur, ai, { fillMode: 'all', stage: 'review' });
    assert.strictEqual(r.next.days[5].actual, '土曜保育は合同で絵本を読んだ');
    // 画面で使う：振り返りの段階でAIの下書きを入れるときに、計画が確認済みなら plan を渡す（Review.lockPlan と同じ決まり）
    assert(/plan = rec \? \{ fields: parts\.fields \|\| \[\], cols: parts\.cols \|\| \{\}, rows: rec\.planRows \|\| \{\}, rowKey: rowKeyOf \}/.test(src) && /DraftMerge\.merge\(current, res\.fields, \{[^}]*plan \}\)/.test(src), 'EditorInput.draft が計画の決まりを渡していない');
  });

  test('声の入力のわけ（Voice.explain・js_input）：service-not-allowed は「Siriと音声入力」、not-allowed は「許可しない」、埋め込みは「この開き方」', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'js_input.html'), 'utf8');
    const i = src.indexOf('  explain(err, pr) {');
    const j = src.indexOf('\n  },\n', i);
    assert(i >= 0 && j > i, 'js_input に Voice.explain がない');
    const ex = new Function('return {' + src.slice(i, j + 4) + '}.explain;')();
    assert.strictEqual(ex('service-not-allowed', { env: { ios: true } }).title, 'iPhoneの『Siriと音声入力』がオフかもしれません');
    assert.strictEqual(ex('not-allowed', { env: { ios: true }, policy: true }).key, 'denied');
    assert.strictEqual(ex('NotAllowedError', { env: {}, policy: false }).key, 'embed');
    assert.strictEqual(ex('NotFoundError', { env: {} }).key, 'nomic');
    assert.strictEqual(ex('network', { env: {} }).fallback, 'record');
  });

  test('実機の確かめの表（README 11-F）：Google サイトに埋め込んだページ（④）の話して入力は、画面のとおりの知らせ（「マイクが使えませんでした（埋め込みの画面か、マイクの許可）」「別のタブで開く」「おすすめ」）を確かめる。④を、ふつうのマイクの行（許可を聞かれて項目に入る）で確かめさせない（見直し2・G2）', () => {
    const readme = fs.readFileSync(path.join(__dirname, '..', '..', 'README.md'), 'utf8');
    const input = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'js_input.html'), 'utf8');
    const f = readme.slice(readme.indexOf('### 11-F.'));
    const row = (head) => (f.split('\n').find(l => l.indexOf('| ' + head + ' |') === 0) || '').split('|').map(x => x.trim());
    // 列：['', やること, こうなればよい, ①, ②, ③, ④, ⑤, ⑥, 確かめた人, '']
    assert.strictEqual(row('話して入力（項目のマイク）')[6], '—', '④（埋め込み）を、ふつうのマイクの行で確かめさせている');
    assert.strictEqual(row('録音（入力パネルの「録音」）')[6], '—', '④（埋め込み）を、ふつうの録音の行で確かめさせている');
    const emb = row('話して入力・録音（Google サイトに埋め込んだページで）');
    assert.strictEqual(emb[6], '□', '④の埋め込みの行がない');
    ['マイクが使えませんでした（埋め込みの画面か、マイクの許可）', '別のタブで開く'].forEach(w => {
      assert(emb[2].indexOf(w) >= 0, '④の行に「' + w + '」がない');
      assert(input.indexOf(w) >= 0, '画面（js_input）に「' + w + '」がない（表の文と画面がちがう）');
    });
    const ios = row('iPhone・iPad で、Google サイトのページから話して入力');
    assert(ios[2] && /おすすめ/.test(ios[2]) && ios[3] === '□' && ios[8] === '□', 'iPhone・iPad の埋め込みの行がない');
    assert(/<span class="chip">おすすめ<\/span>/.test(input), '画面に「おすすめ」の札がない');
    const xl = row('シートが3枚の Excel を資料・名簿に読み込む');
    assert(xl[2] && xl[2].indexOf('Excelの3枚のシートを、すべて読みました。') >= 0 && xl[7] === '□', 'Excel のすべてのシートの行がない');
  });

  /* ---------- 4. 名前の置き換えオフ ---------- */
  test('名前の置き換えオフ（maskNames=FALSE）：利用記録は maskOn:false、画面に印を出すための値と、利用ルールの「いまは、名前の置き換えをしない設定です」', () => {
    fresh();
    setS({ maskNames: 'FALSE' });
    as('staff');
    const boot = g.api('boot', {});
    assert.strictEqual(boot.settings.maskNames, false);
    assert(/いまは、名前の置き換えをしない設定です/.test(boot.settings.aiPolicy), boot.settings.aiPolicy.slice(0, 80));
    const n = aiMark();
    const d = g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, date: today(), input: '山田はなちゃんが笑った。' });
    assert(sentSince(n).indexOf('山田はな') >= 0, '置き換えオフなのに置き換えた');
    assert.strictEqual(d.maskOn, false);
    const log = lastAi();
    assert.strictEqual(log.maskOn, false);
    assert.strictEqual(log.consent, 'masked-text');
    assert.strictEqual(g.api('ai.refine', { text: 'はなちゃん', action: 'polish', facilityId: f1 }).maskOn, false);
    setS({ maskNames: 'TRUE' });
    as('staff');
    const b2 = g.api('boot', {});
    assert(b2.settings.maskNames === true && !/置き換えをしない設定/.test(b2.settings.aiPolicy));
    assert(/保存する と AIで要約して保存/.test(b2.settings.aiPolicy) && /文字だけ読む と AIで読む/.test(b2.settings.aiPolicy) && /録音・話して入力で、どこに声が送られるか/.test(b2.settings.aiPolicy), '利用ルールの2が、使い方のガイドと同じ言葉になっていない');
  });

  /* ---------- 5. 記録する園 ---------- */
  test('記録する園はサーバーで決める：扱えない園を送っても自分の園。本部はいくつもの園の分析を「本部」として facilityIds つきで残す', () => {
    fresh();
    as('staff');
    g.api('ai.refine', { text: '元気に遊んだ', action: 'polish', facilityId: f2 });
    assert.strictEqual(lastAi().facilityId, f1, '整える：ほかの園の名前で残った');
    g.api('ai.transcribe', { dataUrl: media.dataUrl('voice.webm'), consent: true, facilityId: f2 });
    assert.strictEqual(lastAi().facilityId, f1, '文字起こし：ほかの園の名前で残った');
    g.api('consult.send', { text: 'かみつきの相談', facilityId: f2 });
    assert.strictEqual(lastAi().facilityId, f1, '相談：ほかの園の名前で残った');
    g.api('ai.extract', { dataUrl: media.dataUrl('photo.jpg'), name: 'a.jpg', facilityId: f2 });
    const op = opRows().pop();
    assert(op.action === 'ファイルを読み込み' && op.facilityId === f1, JSON.stringify(op));
    as('hq');
    g.api('ai.refine', { text: '元気に遊んだ', action: 'polish', facilityId: f2 });
    assert.strictEqual(lastAi().facilityId, f2, '扱える園なら、その園');
    g.api('dash.analyze', { from: '2020-01-01', to: '2099-12-31' });
    const an = lastAi();
    assert.strictEqual(an.facilityId, '本部', 'いくつもの園の分析が本部になっていない');
    assert(an.facilityIds.split(',').indexOf(f1) >= 0 && an.facilityIds.split(',').indexOf(f2) >= 0, an.facilityIds);
    as('director');
    g.api('dash.analyze', { from: '2020-01-01', to: '2099-12-31' });
    assert.strictEqual(lastAi().facilityId, f1, '1つの園だけなら、その園');
    as('hq');
    g.api('materials.save', { item: { facilityId: 'ALL', title: '法人の方針', text: '法人の方針の本文です。' }, aiSummary: true });
    assert.strictEqual(lastAi().facilityId, '本部', '法人共通の資料は本部');
  });

  /* ---------- 6. 資料 ---------- */
  test('資料：「保存する」と前の版の画面（aiSummary なし・{ title, text } だけ）はAIを呼ばない。「AIで要約して保存」は置き換えて送り、失敗しても保存する', () => {
    fresh();
    as('staff');
    let n = aiMark();
    const a = g.api('materials.save', { item: { facilityId: f1, title: '保存だけ', text: NAMES_TEXT } });
    assert.strictEqual(aiBodiesSince(n).length, 0, '「保存する」でAIを呼んだ');
    assert.strictEqual(a.summary, X().U.truncate(NAMES_TEXT, 120));
    assert.strictEqual(a.summaryBy, 'text');
    const b = g.api('materials.save', { item: { facilityId: f1, title: '要約を書いた', text: '本文', summary: '手で書いた要約' } });
    assert(b.summary === '手で書いた要約' && b.summaryBy === 'user');
    const old = g.api('materials.save', { title: '前の版の画面', text: '前の版の画面から送った本文' });
    assert.strictEqual(aiBodiesSince(n).length, 0, '前の版の画面の保存でAIを呼んだ');
    assert(old.id && old.facilityId === f1 && old.summaryBy === 'text');
    // aiSummary が true でない値（'true' の文字など）は呼ばない
    g.api('materials.save', { item: { facilityId: f1, title: '文字の true', text: '本文' }, aiSummary: 'true' });
    assert.strictEqual(aiBodiesSince(n).length, 0);
    // 「AIで要約して保存」
    n = aiMark();
    const c = g.api('materials.save', { item: { facilityId: f1, title: 'AIで要約', text: NAMES_TEXT }, aiSummary: true });
    assert.strictEqual(aiBodiesSince(n).length, 1);
    noNames(sentSince(n), ['山田', 'はなちゃん', 'そうた', '一郎', '三郎'], '資料の要約');
    assert(c.summaryBy === 'ai' && /山田はな/.test(c.summary) && !c.summaryNote, JSON.stringify(c));
    // 要約はそのままで本文だけ直した（「要約はそのまま」）→ 作り方は ai のまま
    const c2 = g.api('materials.save', { item: { id: c.id, facilityId: f1, title: 'AIで要約', text: NAMES_TEXT + '追記。', summary: c.summary } });
    assert.strictEqual(c2.summaryBy, 'ai');
    // 失敗しても保存する
    g.state.fake.faults.push({ provider: 'openai', status: 401, body: { error: { message: 'Incorrect API key provided', type: 'invalid_request_error', code: 'invalid_api_key' } } });
    const d = g.api('materials.save', { item: { facilityId: f1, title: '要約に失敗', text: '本文のはじめ。' }, aiSummary: true });
    assert(d.id && d.summary === '本文のはじめ。' && d.summaryBy === 'text', JSON.stringify(d));
    assert.strictEqual(d.summaryNote, 'AIの要約ができなかったため、本文のはじめを要約にしました。');
    const fail = lastAi();
    assert(fail.ok === false && fail.consent === 'masked-text' && fail.sent, '失敗した要約の送ったものが残っていない');
    // 失敗しても、書いてあった要約（手で書いた）は消さない
    g.state.fake.faults.push({ provider: 'openai', status: 500, body: { error: { message: 'boom', type: 'server_error' } } }, { provider: 'openai', status: 500, body: { error: { message: 'boom', type: 'server_error' } } }, { provider: 'openai', status: 500, body: { error: { message: 'boom', type: 'server_error' } } });
    const k1 = g.api('materials.save', { item: { facilityId: f1, title: '手の要約', text: '本文のはじめ。つづき。', summary: '手で書いた大事な要約' }, aiSummary: true });
    assert(k1.summary === '手で書いた大事な要約' && k1.summaryBy === 'user', '失敗したら手で書いた要約が消えた：' + JSON.stringify(k1));
    assert.strictEqual(k1.summaryNote, 'AIの要約ができなかったため、要約は書いてあったものを残しました。');
    g.state.fake.faults.length = 0;
    // 更新で要約の欄を空にして「AIで要約して保存」→ 失敗：前の AI の要約を残す（本文のはじめにしない）
    g.state.fake.faults.push({ provider: 'openai', status: 401, body: { error: { message: 'Incorrect API key provided', type: 'invalid_request_error', code: 'invalid_api_key' } } });
    const k2 = g.api('materials.save', { item: { id: c.id, facilityId: f1, title: 'AIで要約', text: NAMES_TEXT + '追記。もう1つ。', summary: '' }, aiSummary: true });
    assert(k2.summary === c.summary && k2.summaryBy === 'ai', '前の AI の要約が消えた：' + JSON.stringify({ s: k2.summary, by: k2.summaryBy }));
    assert(/要約は書いてあったものを残しました/.test(k2.summaryNote), k2.summaryNote);
    g.state.fake.faults.length = 0;
    // 前の要約が本文のはじめ（summaryBy: text）なら、新しい本文のはじめにする
    const k3 = g.api('materials.save', { item: { id: a.id, facilityId: f1, title: '保存だけ', text: '新しい本文です。' }, aiSummary: true });
    assert.strictEqual(k3.summaryBy, 'ai', 'AIで要約できるのに要約しない');
    g.state.fake.faults.push({ provider: 'openai', status: 401, body: { error: { message: 'Incorrect API key provided', type: 'invalid_request_error', code: 'invalid_api_key' } } });
    const k4 = g.api('materials.save', { item: { id: b.id, facilityId: f1, title: '要約を書いた', text: 'ちがう本文。' }, aiSummary: true });
    assert(k4.summary === '手で書いた要約' && k4.summaryBy === 'user', '前の手の要約が消えた：' + JSON.stringify(k4));
    g.state.fake.faults.length = 0;
    // 法人の設定で止めているとき
    setS({ aiSummary: 'FALSE' });
    as('staff');
    n = aiMark();
    const e = g.api('materials.save', { item: { facilityId: f1, title: '止めている', text: '本文' }, aiSummary: true });
    assert.strictEqual(aiBodiesSince(n).length, 0);
    assert(e.id && /法人の設定で止められています/.test(e.summaryNote) && /本文のはじめを要約にしました/.test(e.summaryNote));
    assert.strictEqual(g.api('boot', {}).settings.aiSummary, false);
    const e2 = g.api('materials.save', { item: { facilityId: f1, title: '止めている（手の要約）', text: '本文', summary: '手で書いた要約2' }, aiSummary: true });
    assert(e2.summary === '手で書いた要約2' && e2.summaryBy === 'user' && /法人の設定で止められています。要約は書いてあったものを残しました/.test(e2.summaryNote), JSON.stringify(e2));
  });

  /* ---------- 7. 写真・PDF ---------- */
  test('写真・PDF：mode がない（前の版の画面）・drive はドライブの OCR（日本語）でAIに送らない。読めないPDFも AI に切りかえず weak。ai は選んだときだけ・設定で止められる', () => {
    fresh();
    as('staff');
    let n = aiMark();
    const a = g.api('ai.extract', { dataUrl: media.dataUrl('photo.jpg'), name: 'a.jpg', facilityId: f1 });
    assert.strictEqual(aiBodiesSince(n).length, 0, 'mode がないのにAIに送った');
    assert(a.method === 'ドライブで読み取り' && a.mode === 'drive' && !a.weak && /ドライブで変換した文字/.test(a.text), JSON.stringify(a));
    const ocr = g.drive.find(f => f.ocr);
    assert(ocr.length >= 1 && ocr.every(f => f.ocrLanguage === 'ja'), 'ドライブの OCR が日本語でない');
    g.state.driveOcrText = '';
    try {
      const b = g.api('ai.extract', { dataUrl: media.dataUrl('long.pdf'), name: 'long.pdf', mode: 'drive', facilityId: f1 });
      assert(b.weak === true && b.text === '' && b.method === 'ドライブで読み取り', JSON.stringify(b));
      g.state.driveOcrText = 'みじかい';
      assert.strictEqual(g.api('ai.extract', { dataUrl: media.dataUrl('photo.jpg'), name: 'a.jpg' }).weak, true, '20字より短いのに weak でない');
    } finally { delete g.state.driveOcrText; }
    // HEIC（ドライブで読めない）→ weak（AIには送らない）
    assert.strictEqual(g.api('ai.extract', { dataUrl: media.dataUrl('photo.heic'), name: 'a.heic' }).weak, true);
    assert.strictEqual(aiBodiesSince(n).length, 0, 'ドライブで読めないときに AI に送った');
    // ai：選んでいない・'true' の文字は NEEDS_CONSENT
    let e = throwsCode(() => g.api('ai.extract', { dataUrl: media.dataUrl('photo.jpg'), name: 'a.jpg', mode: 'ai' }), 'NEEDS_CONSENT');
    assert.strictEqual(e.detail.kind, 'file');
    throwsCode(() => g.api('ai.extract', { dataUrl: media.dataUrl('photo.jpg'), name: 'a.jpg', mode: 'ai', consent: 'true' }), 'NEEDS_CONSENT');
    assert.strictEqual(aiBodiesSince(n).length, 0);
    const c = g.api('ai.extract', { dataUrl: media.dataUrl('photo.jpg'), name: 'a.jpg', mode: 'ai', consent: true, facilityId: f1 });
    assert(c.method === 'AIで写真を読み取り' && /写真から読み取った文字/.test(c.text));
    assert.strictEqual(aiBodiesSince(n).length, 1);
    // 法人の設定 aiFiles=drive：ai は FILE_AI_OFF。用紙の写真から書式も同じ
    setS({ aiFiles: 'drive' });
    as('staff');
    n = aiMark();
    throwsCode(() => g.api('ai.extract', { dataUrl: media.dataUrl('photo.jpg'), name: 'a.jpg', mode: 'ai', consent: true }), 'FILE_AI_OFF');
    assert(g.api('ai.extract', { dataUrl: media.dataUrl('photo.jpg'), name: 'a.jpg' }).text, 'ドライブで読むのは使える');
    assert.strictEqual(g.api('boot', {}).settings.aiFiles, false);
    as('leader');
    throwsCode(() => g.api('templates.ai', { docType: 'diary', facilityId: f1, consent: true, files: [{ dataUrl: media.dataUrl('photo.jpg'), name: 'f.jpg' }] }), 'FILE_AI_OFF');
    assert(g.api('templates.ai', { docType: 'diary', facilityId: f1, text: '上にねらい' }).template, '文だけの書式の読み取りは使える');
    assert.strictEqual(aiBodiesSince(n).length, 1);
    setS({ aiFiles: 'ask' });
    as('leader');
    e = throwsCode(() => g.api('templates.ai', { docType: 'diary', facilityId: f1, files: [{ dataUrl: media.dataUrl('photo.jpg'), name: 'f.jpg' }] }), 'NEEDS_CONSENT');
    assert.strictEqual(e.detail.kind, 'file');
  });

  /* ---------- 8. 録音・名簿 ---------- */
  test('録音・名簿：録音は consent:true と useAudioAI、名簿は consent:true と aiRoster が要る（前の版の画面は断る。権限がなければ先に FORBIDDEN）', () => {
    fresh();
    as('staff');
    const n = aiMark();
    let e = throwsCode(() => g.api('ai.transcribe', { dataUrl: media.dataUrl('voice.webm'), facilityId: f1 }), 'NEEDS_CONSENT');
    assert.strictEqual(e.detail.kind, 'audio');
    throwsCode(() => g.api('ai.transcribe', { dataUrl: media.dataUrl('voice.webm'), consent: 'yes' }), 'NEEDS_CONSENT');
    assert.strictEqual(aiBodiesSince(n).length, 0);
    assert(g.api('ai.transcribe', { dataUrl: media.dataUrl('voice.webm'), consent: true }).text);
    const tr = lastAi();
    assert(tr.consent === 'audio' && tr.maskOn === false && tr.files[0].kind === 'audio' && tr.files[0].mime === 'audio/webm');
    setS({ useAudioAI: 'FALSE' });
    as('staff');
    throwsCode(() => g.api('ai.transcribe', { dataUrl: media.dataUrl('voice.webm'), consent: true }), 'AUDIO_OFF');
    setS({ useAudioAI: 'TRUE' });
    // 名簿
    as('staff');
    throwsCode(() => g.api('master.ai', { kind: 'children', text: '山田 はな', facilityId: f1, consent: true }), 'FORBIDDEN');
    as('director');
    const m = aiMark();
    e = throwsCode(() => g.api('master.ai', { kind: 'children', text: '山田 はな', facilityId: f1 }), 'NEEDS_CONSENT');
    assert.strictEqual(e.detail.kind, 'roster');
    assert.strictEqual(aiBodiesSince(m).length, 0);
    const rows = g.api('master.ai', { kind: 'children', text: '山田 はな', facilityId: f1, consent: true }).rows;
    assert(rows.length === 1 && /山田/.test(rows[0].name), JSON.stringify(rows));
    const ro = lastAi();
    assert(ro.consent === 'roster' && ro.maskOn === false && /山田 はな/.test(ro.sent), '名簿はそのまま送り、その記録が残る');
    setS({ aiRoster: 'FALSE' });
    as('director');
    throwsCode(() => g.api('master.ai', { kind: 'children', text: '山田 はな', facilityId: f1, consent: true }), 'ROSTER_AI_OFF');
    assert.strictEqual(g.api('boot', {}).settings.aiRoster, false);
    setS({ aiRoster: 'TRUE' });
  });

  test('録音の文字起こし：録音の中身の配列は1回だけ作る（getBytes() を何度も呼ばない。大きい録音で本物の Apps Script のメモリ・時間を使いすぎない）。指紋は送った録音と同じ', () => {
    fresh();
    as('staff');
    const C = X();
    const U0 = C.Utilities;
    const orig = U0.newBlob;
    let made = 0, reads = 0;
    U0.newBlob = function () {
      const b = orig.apply(this, arguments);
      made++;
      const gb = b.getBytes;
      // 数えるのはアプリ（.gs）からの呼び出しだけ（偽物のAI・UrlFetchApp のモックが送られた中身を読むのは数えない）
      b.getBytes = function () { if (/\.gs:\d+/.test(String(new Error().stack).split('\n')[2] || '')) reads++; return gb.apply(this, arguments); };
      return b;
    };
    const n = aiMark();
    try {
      ['openai', 'gemini'].forEach(pv => {
        if (pv === 'gemini') setS({ 'model.transcribe': C.Models.format('gemini', C.Models.recommended('transcribe', 'gemini')) });
        as('staff');
        made = 0; reads = 0;
        assert(g.api('ai.transcribe', { dataUrl: media.dataUrl('voice.webm'), consent: true, facilityId: f1 }).text);
        assert(made >= 1, pv + '：録音の Blob を作っていない');
        assert.strictEqual(reads, 0, pv + '：getBytes() を ' + reads + ' 回呼んだ（中身はもう持っている）');
        const log = lastAi();
        assert.strictEqual(log.files[0].sha256, sha(media.bytes('voice.webm')), pv + '：録音の指紋がちがう');
        assert.strictEqual(log.files[0].bytes, media.bytes('voice.webm').length);
      });
      const sent = aiBodiesSince(n);
      assert(sent.some(x => x.provider === 'gemini' && x.files.some(f => f.sha256 === sha(media.bytes('voice.webm')))), 'Gemini に送った録音がちがう');
    } finally { U0.newBlob = orig; }
  });

  test('マイクが使えなかった（ai.micFail）：操作ログには端末と開き方のようすだけ。声・文・URL・知らない値は残さない', () => {
    fresh();
    as('staff');
    const n = aiMark();
    const before = opRows().length;
    const r = g.api('ai.micFail', {
      kind: 'record', error: 'NotAllowedError<script>', policy: false, perm: 'denied', text: '山田 はなちゃんが…', url: 'https://example-hoiku.jp/secret',
      env: { ios: true, android: 'yes', desktop: false, inSites: true, embedded: true, frameDepth: 42, ua: 'Mozilla/5.0 秘密' }
    });
    assert.deepStrictEqual(r, { ok: true, logged: true });
    const rows = opRows().slice(before);
    assert.strictEqual(rows.length, 1, '1行だけ残す');
    const row = rows[0];
    assert(row.action === 'マイクが使えなかった' && row.target === '録音' && row.email === USERS.staff, JSON.stringify(row));
    const d = JSON.parse(row.detail);
    assert.deepStrictEqual(d, { kind: 'record', error: 'NotAllowedErrorscript', policy: false, perm: 'denied', ios: true, android: false, desktop: false, inSites: true, embedded: true, frameDepth: 9 });
    assert(!/山田|example-hoiku|Mozilla|秘密/.test(row.detail), row.detail);
    assert.strictEqual(aiBodiesSince(n).length, 0, 'AIには何も送らない');
    // 知らない種類・何もないときも、決まった形で残す
    g.api('ai.micFail', {});
    const d2 = JSON.parse(opRows().slice(-1)[0].detail);
    assert(d2.kind === 'other' && d2.perm === 'unknown' && d2.policy === null && d2.frameDepth === 0, JSON.stringify(d2));
  });

  test('マイクが使えなかった（ai.micFail）：同じ人・同じ種類は10分に1行だけ（50回呼んでも1行）。ほかの種類・ほかの人・10分あとは残す', () => {
    fresh();
    as('staff');
    const before = opRows().length;
    const results = [];
    for (let i = 0; i < 50; i++) results.push(g.api('ai.micFail', { kind: 'live', error: 'err' + i, env: { ios: true } }));
    assert.strictEqual(opRows().length - before, 1, '同じ種類が何行も残った');
    assert(results[0].logged === true && results.slice(1).every(r => r.ok === true && r.logged === false), JSON.stringify(results.slice(0, 3)));
    g.api('ai.micFail', { kind: 'record', error: 'NotAllowedError' });
    assert.strictEqual(opRows().length - before, 2, 'ほかの種類が残らない');
    as('staff2');
    g.api('ai.micFail', { kind: 'live', error: 'network' });
    assert.strictEqual(opRows().length - before, 3, 'ほかの人が残らない');
    as('staff');
    g.state.clock = (g.state.clock || 0) + 601 * 1000;
    assert.strictEqual(g.api('ai.micFail', { kind: 'live', error: 'network' }).logged, true, '10分たっても残らない');
    assert.strictEqual(opRows().length - before, 4);
  });

  test('「要確認」の印の表（spec 5.2）：画面の Markers（js_input）は表のとおりに見つけてそろえる。サーバーの Approval.scanMarkers があれば、同じ答え', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'js_input.html'), 'utf8');
    const i = src.indexOf('const Markers = {');
    const j = src.indexOf('\n};\n', i);
    assert(i >= 0 && j > i, 'js_input に Markers がない');
    const M = new Function(src.slice(i, j + 3) + '\nreturn Markers;')();
    const rows = [
      // [文, 見つける数（要確認）, 確認中の数, そろえたあと]
      ['欠席1名（要確認：欠席の理由）', 1, 0, '欠席1名（要確認：欠席の理由）'],
      ['熱（要確認）', 1, 0, '熱（要確認）'],
      ['熱(要確認)と(要確認:受診)', 2, 0, '熱（要確認）と（要確認：受診）'],
      ['【要確認】と【要確認：受診】', 2, 0, '（要確認）と（要確認：受診）'],
      ['※要確認 と ※要確認：時間', 2, 0, '※要確認 と ※要確認：時間'],
      ['要確認：時間。要確認:場所', 2, 0, '要確認：時間。要確認:場所'],
      ['要確認事項はありません。要確認の点もなし', 0, 0, '要確認事項はありません。要確認の点もなし'],
      ['受診（確認中：受診結果待ち）', 0, 1, '受診（確認中：受診結果待ち）']
    ];
    rows.forEach(([text, marks, pend, norm]) => {
      const found = M.scan(text);
      assert.strictEqual(found.filter(x => x.kind === 'marker').length, marks, text + ' → ' + JSON.stringify(found));
      assert.strictEqual(found.filter(x => x.kind === 'pending').length, pend, text);
      assert.strictEqual(M.normalize(text), norm, text);
    });
    assert.strictEqual(M.count({ a: '（要確認）', t: [{ row: '月', x: '【要確認】' }], p: '（確認中：待ち）' }), 2);
    // 画面とサーバーの答えをくらべる。サーバーの配列は GAS の vm の中で作られる（Node の配列と prototype がちがう）ので、
    // deepStrictEqual ではなく JSON の文字でくらべる（vm の中の配列でも通ることを、vm の中で動かした画面の Markers で確かめる）
    const same = (serverScan, serverNorm, who) => rows.forEach(([text]) => {
      const c = M.scan(text).map(x => x.kind + ':' + x.text);
      const sv = serverScan(text);
      assert.strictEqual(Object.getPrototypeOf(sv) === Array.prototype, false, who + '：vm の中の配列になっていない（くらべ方の確かめにならない）');
      const sx = Array.from(sv).map(x => (x.kind === 'pending' ? 'pending' : 'marker') + ':' + x.text);
      assert.strictEqual(JSON.stringify(c), JSON.stringify(sx), who + '：画面とサーバーで印の見つけ方がちがう：' + text);
      assert.strictEqual(M.normalize(text), serverNorm(text), who + '：画面とサーバーで印のそろえ方がちがう：' + text);
    });
    const inVm = vm.runInContext('(function () {\n' + src.slice(i, j + 3) + '\nreturn Markers;\n})()', g.context);
    same(inVm.scan, inVm.normalize, 'vm の中の Markers');
    // サーバー側（WS-A の Approval.scanMarkers）ができていれば、同じ文で同じ印を見つける（いまの土台では空の答え）
    const A = X().Approval;
    if (A.scanMarkers('（要確認）').length) same(A.scanMarkers, A.normalizeMarkers, 'Approval.scanMarkers');
  });

  test('前の版の画面（キャッシュに残った古い画面）からの呼び出しは、どれもAIの会社に何も送らない', () => {
    fresh();
    const calls = [
      ['staff', 'ai.extract', { dataUrl: media.dataUrl('photo.jpg'), name: 'a.jpg', purpose: '日誌の参考' }, 'OK'],
      ['staff', 'ai.extract', { dataUrl: media.dataUrl('long.pdf'), name: 'a.pdf' }, 'OK'],
      ['staff', 'materials.save', { item: { title: '資料', text: '山田はなちゃんの本文' } }, 'OK'],
      ['staff', 'ai.transcribe', { dataUrl: media.dataUrl('voice.webm'), facilityId: f1 }, 'NEEDS_CONSENT'],
      ['director', 'master.ai', { kind: 'children', text: '山田 はな', facilityId: f1, files: [{ dataUrl: media.dataUrl('photo.jpg'), name: '名簿.jpg' }] }, 'NEEDS_CONSENT'],
      ['leader', 'templates.ai', { docType: 'diary', facilityId: f1, files: [{ dataUrl: media.dataUrl('photo.jpg'), name: 'f.jpg' }] }, 'NEEDS_CONSENT']
    ];
    calls.forEach(([who, action, p, want]) => {
      as(who);
      const n = aiMark();
      assert.strictEqual(t.tryCode(() => g.api(action, p)), want, action);
      assert.strictEqual(aiBodiesSince(n).length, 0, action + ' でAIに送った');
    });
  });

  /* ---------- 9. 利用記録 ---------- */
  test('利用記録：sent（置き換えのあと）・sentHash・sentChars・refs（見られないため外した数）・facilityIds。失敗しても送ったものが残り、送る前の失敗は残さない', () => {
    fresh();
    as('staff');
    const n = aiMark();
    g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, date: today(), input: '山田はなちゃんが笑った。',
      refs: [{ kind: 'record', ids: [R.R1, R.R5, 'R-ない'] }, { kind: 'text', title: 'メモ', text: 'メモの文' }, { kind: 'material', ids: ['D-ない'] }] });
    const log = lastAi();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(log.refs)), { records: [R.R1, R.R5, 'R-ない'], materials: [], texts: 1, dropped: 3 });
    assert.strictEqual(log.sentHash, sha(Buffer.from(log.sent, 'utf8')));
    assert.strictEqual(log.sentChars, log.sent.length);
    assert(/\[子ども\d+[a-z]*\]ちゃんが笑った/.test(log.sent) && log.sent.indexOf('山田') < 0, '置き換えたあとの文が残っていない');
    assert(/山田はな/.test(log.input), 'input は使う人が書いたままの文（指名された人が確かめる）');
    assert.strictEqual(log.facilityIds, f1);
    assert(sentSince(n).indexOf('劇あそび') >= 0, '見られる記録（R1）は参考に入る');
    // AIの会社に届いたあとの失敗：送ったものが残る
    g.state.fake.faults.push({ provider: 'openai', status: 400, body: { error: { message: 'Invalid prompt: flagged', type: 'invalid_request_error', code: 'invalid_prompt' } } });
    throwsCode(() => g.api('ai.refine', { text: '山田はなちゃん', action: 'polish', facilityId: f1 }), 'AI_SAFETY');
    const failed = lastAi();
    assert(failed.ok === false && failed.consent === 'masked-text' && /\[子ども\d+[a-z]*\]/.test(failed.sent), JSON.stringify(failed).slice(0, 300));
    // 送る前の失敗（キーがない）：送ったものは残さない
    const keys = [g.state.props.OPENAI_API_KEY, g.state.props.GEMINI_API_KEY];
    delete g.state.props.OPENAI_API_KEY; delete g.state.props.GEMINI_API_KEY;
    try {
      throwsCode(() => g.api('ai.refine', { text: 'はな', action: 'polish', facilityId: f1 }), 'NO_KEY');
      const nokey = lastAi();
      assert(nokey.ok === false && !nokey.sent && !nokey.consent, '送っていないのに送ったものが残った');
    } finally { g.state.props.OPENAI_API_KEY = keys[0]; g.state.props.GEMINI_API_KEY = keys[1]; }
  });

  test('参考の記録と見える範囲（WS-B の Access とあわせて。spec 7.6）：同じ園でも担当でないクラス・ほかの園・本部の書類は送らず、refs.dropped に数える', () => {
    fresh();
    const draft = () => {
      as('staff');
      const n = aiMark();
      g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, date: today(), input: 'きょうのようす', refs: [{ kind: 'record', ids: [R.R1, R.R2, R.R5, R.R8] }] });
      return { sent: sentSince(n), log: lastAi() };
    };
    // 保育者（うさぎ組）は staffView＝class（初期）：りす組の R2・ほかの園の R5・本部の会議 R8 は見えない
    let r = draft();
    assert(r.sent.indexOf('役になりきって') >= 0, '見える記録（R1）が参考に入っていない');
    assert(r.sent.indexOf('ひみつのしるしQ7') < 0 && r.sent.indexOf('どろだんご') < 0 && r.sent.indexOf('職員研修') < 0, '見えない記録が AI に送られた');
    assert.strictEqual(r.log.refs.dropped, 3, JSON.stringify(r.log.refs));
    // 園のすべての記録を見られる設定（staffView＝facility）なら、りす組の R2 は参考に入り、外すのは2件
    setS({ staffView: 'facility' });
    try {
      r = draft();
      assert(r.sent.indexOf('ひみつのしるしQ7') >= 0, '見られるようになった R2 が参考に入らない');
      assert(r.sent.indexOf('どろだんご') < 0 && r.sent.indexOf('職員研修') < 0, '見えない記録が AI に送られた');
      assert.strictEqual(r.log.refs.dropped, 2, JSON.stringify(r.log.refs));
    } finally { setS({ staffView: 'class' }); }
  });

  test('利用記録：4万5千字をこえる下書きのプロンプトは、送ったもの（sent）をドライブの全文ファイルに残し、シートには先頭とリンク（Logs.fit）', () => {
    fresh();
    as('staff');
    const big = ('きょうは園庭で山田はなちゃんが砂遊びをした。'.repeat(2000)).slice(0, 46000);
    g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, date: today(), input: big });
    const log = lastAi();
    assert(log.sentChars > 45000, String(log.sentChars));
    assert(log.sent.length <= 45000 && /全文：/.test(log.sent), log.sent.slice(-120));
    const file = g.drive.find(f => /^sent_/.test(f.name)).pop();
    assert(file && file.blob, '全文のファイルがない');
    const full = Buffer.from(file.blob.getBytes().map(b => b & 255)).toString('utf8');
    assert.strictEqual(full.length, log.sentChars);
    assert.strictEqual(sha(Buffer.from(full, 'utf8')), log.sentHash, '指紋が全文とちがう');
    assert(full.indexOf('山田') < 0, '全文のファイルに名前が残った');
  });

  test('利用記録の確認（audit.detail）：送ったもの・送ったファイル・送り方の言葉を返す。前の版の行は sentKnown:false', () => {
    fresh();
    as('staff');
    g.api('ai.extract', { dataUrl: media.dataUrl('photo.jpg'), name: 'a.jpg', mode: 'ai', consent: true, facilityId: f1 });
    as('hq');
    const list = g.api('audit.search', { kind: 'ai', from: '2020-01-01', to: '2099-12-31', feature: '資料の読み取り' });
    const d = g.api('audit.detail', { kind: 'ai', id: list.items[0].id, part: list.items[0].part });
    assert(d.sentKnown === true && d.files.length === 1 && d.files[0].kind === 'image' && /写真・PDFをそのまま/.test(d.consentLabel), JSON.stringify(d).slice(0, 400));
    const C = X();
    C.Db.reset();
    const part = C.U.month();
    const id = 'AI-old-1';
    C.Db.insert('aiLog', { id, at: C.U.now(), email: USERS.staff, name: '先生 一郎', role: '保育者', facilityId: f1, feature: '前の版', instruction: 'x', input: 'y', output: 'z', ok: true }, C.Db.partName('aiLog', part));
    C.Db.reset();
    const old = g.api('audit.detail', { kind: 'ai', id, part });
    assert(old.sentKnown === false && Array.isArray(old.files) && old.files.length === 0);
  });

  test('利用記録の確認：いくつもの園にまたがる AI の利用（「本部」の行）は、その園がすべて確認できる園なら見られる（分析は f1・f2 の人に見え、3つの園の資料の要約は見えない）', () => {
    fresh();
    const K = 'kansa@example-hoiku.jp';
    as('admin');
    g.api('master.user', { item: { email: K, name: '監査 りつ', role: 'hq', facilityId: '', scope: f1 + ',' + f2, auditor: true, auditScope: f1 + ',' + f2 } });
    as('staff');
    g.api('records.save', { docType: 'incident', facilityId: f1, classId: usagi, content: { occurredAt: today() + 'T09:00', place: '園庭', category: 'その他', level: 'ヒヤリハット（けがなし）', child: 'うさぎ組', situation: 'a', response: 'a', cause: 'b', prevention: 'c', parentContact: 'd' } });
    as('staff2');
    g.api('records.save', { docType: 'incident', facilityId: f2, classId: momo, content: { occurredAt: today() + 'T09:00', place: '園庭', category: 'その他', level: 'ヒヤリハット（けがなし）', child: 'もも組', situation: 'a', response: 'a', cause: 'b', prevention: 'c', parentContact: 'd' } });
    as('hq');
    g.api('dash.analyze', { from: '2000-01-01', to: today() });
    g.api('materials.save', { item: { facilityId: 'ALL', category: 'その他', title: '法人の安全マニュアル', text: '山田はなちゃんの事例をもとにした手順。' }, aiSummary: true });
    const rows = aiRows().filter(r => r.facilityId === '本部');
    const an = rows.find(r => r.feature === 'ヒヤリハットの傾向分析'), mt = rows.find(r => r.feature === '資料の要約');
    assert(an && mt, '準備：本部の行がない ' + JSON.stringify(rows.map(r => [r.feature, r.facilityIds])));
    assert.deepStrictEqual(String(an.facilityIds).split(',').sort(), [f1, f2].sort());
    as(K);
    const list = g.api('audit.search', { kind: 'ai', from: '2020-01-01', to: '2099-12-31' });
    const feats = list.items.map(i => i.feature);
    assert(feats.indexOf('ヒヤリハットの傾向分析') >= 0, 'f1・f2 の分析が見えない：' + feats.join('/'));
    assert(feats.indexOf('資料の要約') < 0, '確認できない園（f3）を含む本部の行が見えた');
    const it = list.items.find(i => i.feature === 'ヒヤリハットの傾向分析');
    assert.strictEqual(g.api('audit.detail', { kind: 'ai', id: it.id, part: it.part }).feature, 'ヒヤリハットの傾向分析');
    throwsCode(() => g.api('audit.detail', { kind: 'ai', id: mt.id, part: X().U.month() }), 'FORBIDDEN');
    // すべてを確認できる人は両方
    as('hq');
    const all = g.api('audit.search', { kind: 'ai', from: '2020-01-01', to: '2099-12-31' }).items.map(i => i.feature);
    assert(all.indexOf('ヒヤリハットの傾向分析') >= 0 && all.indexOf('資料の要約') >= 0);
  });

  test('利用記録の大きさ：sent には使う人の文・項目の名前などを残し、長いアプリの決まった指示は〔アプリの決まった指示 N字・指紋〕の印だけにする（指紋で、送った決まった文とくらべられる）', () => {
    fresh();
    as('staff');
    const n = aiMark();
    g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, date: today(), input: '山田はなちゃんが笑った。' });
    const log = lastAi();
    const full = sentSince(n);
    assert(full.length > 1500, '準備：送った文が短い ' + full.length);
    assert(log.sent.length < full.length / 2, '利用記録の sent が小さくならない: ' + log.sent.length + ' / ' + full.length);
    assert.strictEqual(log.sentChars, log.sent.length);
    assert.strictEqual(log.sentHash, sha(Buffer.from(log.sent, 'utf8')));
    assert(/\[子ども\d+[a-z]*\]ちゃんが笑った/.test(log.sent) && log.sent.indexOf('山田') < 0, '置き換えたあとの使う人の文が残っていない');
    assert(/# 保育者が話した・書いた内容/.test(log.sent), '短い決まった文（見出し）は読めるように残す');
    const marks = Array.from(log.sent.matchAll(/〔アプリの決まった指示 (\d+)字・指紋 ([0-9a-f]{12})〕/g));
    assert(marks.length >= 1, '長い決まった指示が印になっていない: ' + log.sent.slice(0, 200));
    marks.forEach(m => {
      const len = Number(m[1]);
      let found = false;
      for (let i = 0; i + len <= full.length && !found; i++) if (sha(Buffer.from(full.substr(i, len), 'utf8')).slice(0, 12) === m[2]) found = true;
      assert(found, '印の指紋に合う決まった文が、AIの会社に送った文にない: ' + m[0]);
    });
    // 使う人が書いた長い文は、決まった指示に見えても印にしない（そのまま残す）
    const long = '# 書き方のポイント\n' + 'きょうは園庭でたくさん遊んだ。'.repeat(20);
    g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, date: today(), input: long });
    assert(lastAi().sent.indexOf('きょうは園庭でたくさん遊んだ。'.repeat(20)) >= 0, '使う人の長い文を印にした');
  });

  test('利用記録の確認（audit.search）の一覧は、一覧の列だけを読む（AIに送った内容などの大きな列は読まない。詳しくは audit.detail が1行だけ読む）', () => {
    fresh();
    as('staff');
    g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, date: today(), input: 'きょうの泥だんごづくり。' });
    const C = X();
    const orig = C.Db.all;
    let whole = 0;
    C.Db.all = function (table) { if (table === 'aiLog') whole++; return orig.apply(this, arguments); };
    try {
      as('hq');
      const list = g.api('audit.search', { kind: 'ai', from: '2020-01-01', to: '2099-12-31', q: '泥だんご' });
      assert(list.items.length === 1 && /泥だんご/.test(list.items[0].input), JSON.stringify(list.items.map(x => x.input)));
      assert.strictEqual(whole, 0, '一覧で AIの利用記録の全部の列を読んだ');
      // 数えるだけのところ（試行のようす・園の状況）も全部の列は読まない
      g.api('dash.trial', {});
      assert.strictEqual(whole, 0, '試行のようすで AIの利用記録の全部の列を読んだ');
      C.Db.reset();
      const rows = C.Db.columns('aiLog', ['id', 'feature'], C.Db.partName('aiLog', C.U.month()));
      assert(rows.length > 0 && rows.every(r => !('sent' in r) && !('input' in r) && r.id && r.feature), JSON.stringify(rows[0]));
      const d = g.api('audit.detail', { kind: 'ai', id: list.items[0].id, part: list.items[0].part });
      assert(/泥だんご/.test(d.sent) && d.sentKnown === true, '詳しくでは送った内容を返す');
    } finally { C.Db.all = orig; }
  });

  /* ---------- 10. 形のある項目（I6） ---------- */
  test('形のある項目（Generate.normalize）：日付・日時・年月・時刻・数字・選ぶ項目をそろえ、年は推し量らず、読めないときは空にする', () => {
    const N = X().Generate.normalize;
    const v = (type, value, base, extra) => { const r = N(Object.assign({ type, label: 'x' }, extra || {}), value, base); return r.ok ? r.value : '×' + r.raw; };
    const B = '2026-11-30';
    // 日付
    assert.strictEqual(v('date', '2026-12-01', B), '2026-12-01');
    assert.strictEqual(v('date', '2026/12/1', B), '2026-12-01');
    assert.strictEqual(v('date', '２０２６年１２月１日（火）', B), '2026-12-01');
    assert.strictEqual(v('date', '12月1日', B), '2026-12-01');
    assert.strictEqual(v('date', '1月5日', '2026-12-28'), '2027-01-05', '年末の「1月5日」は次の年');
    assert.strictEqual(v('date', '12月1日', '2027-01-03'), '2026-12-01', '年はじめの「12月1日」は前の年');
    assert.strictEqual(v('date', '今日', B), B);
    assert.strictEqual(v('date', '昨日', B), '2026-11-29');
    assert.strictEqual(v('date', '2026-02-30', B), '×2026-02-30');
    assert.strictEqual(v('date', '12月ごろ', B), '×12月ごろ');
    assert.strictEqual(v('date', '（要確認：日付）', B), '×（要確認：日付）');
    assert.strictEqual(v('date', '令和8年12月1日', B), '×令和8年12月1日', '知らない書き方から年を作らない');
    // 日時
    assert.strictEqual(v('datetime', '2026-12-01 10:30', B), '2026-12-01T10:30');
    assert.strictEqual(v('datetime', '2026-12-01T10:30:00', B), '2026-12-01T10:30');
    assert.strictEqual(v('datetime', '10時半', B), '2026-11-30T10:30');
    assert.strictEqual(v('datetime', '午後3時', B), '2026-11-30T15:00');
    assert.strictEqual(v('datetime', '12月1日 9時5分', B), '2026-12-01T09:05');
    assert.strictEqual(v('datetime', '10時半ごろ', B), '×10時半ごろ');
    assert.strictEqual(v('datetime', '2026-12-01', B), '×2026-12-01', '時刻を作らない');
    assert.strictEqual(v('datetime', '25:10', B), '×25:10');
    // 年月・時刻・数字
    assert.strictEqual(v('month', '2026-12', B), '2026-12');
    assert.strictEqual(v('month', '2026年1月', B), '2026-01');
    assert.strictEqual(v('month', '12月', B), '2026-12');
    assert.strictEqual(v('month', '1月', '2026-12-15'), '2027-01');
    assert.strictEqual(v('month', '13月', B), '×13月');
    assert.strictEqual(v('time', '10:30', B), '10:30');
    assert.strictEqual(v('time', '10時半', B), '10:30');
    assert.strictEqual(v('time', '１０：０５', B), '10:05');
    assert.strictEqual(v('time', 'お昼ごろ', B), '×お昼ごろ');
    assert.strictEqual(v('number', '１２名', B), '12');
    assert.strictEqual(v('number', '3.5', B), '3.5');
    assert.strictEqual(v('number', '1,200円', B), '1200');
    assert.strictEqual(v('number', '約12名', B), '×約12名');
    // 選ぶ項目
    const opts = { options: ['保育室', '園庭', '給食・おやつ中', 'その他'] };
    assert.strictEqual(v('select', '園庭', B, opts), '園庭');
    assert.strictEqual(v('select', '「園庭」', B, opts), '園庭');
    assert.strictEqual(v('select', '園庭の砂場', B, opts), '園庭');
    assert.strictEqual(v('select', '給食', B, opts), '給食・おやつ中');
    assert.strictEqual(v('select', 'プール', B, opts), '×プール', 'その他に変えない');
    assert.strictEqual(v('select', '給食・おやつ中に保育室で', B, opts), '×給食・おやつ中に保育室で', 'どちらとも言えるものは選ばない');
    // 打ち消しのある答えは、打ち消しのない選択肢にしない（「ありません」→「あり」にしない）。1字の答え・1字の選択肢で一部を合わせない
    const yn = { options: ['あり', 'なし'] };
    assert.strictEqual(v('select', 'ありません', B, yn), '×ありません', '「ありません」を「あり」にした');
    assert.strictEqual(v('select', 'ありませんでした', B, yn), '×ありませんでした');
    assert.strictEqual(v('select', 'なし', B, yn), 'なし');
    assert.strictEqual(v('select', 'けがはなし', B, yn), 'なし');
    assert.strictEqual(v('select', 'あり（すり傷）', B, yn), 'あり');
    assert.strictEqual(v('select', '有無', B, { options: ['有', '無'] }), '×有無');
    assert.strictEqual(v('select', 'し', B, yn), '×し', '1字の答えで一部を合わせた');
    const lv = { options: ['ヒヤリハット（けがなし）', '軽いけが（園内で手当て）', '受診が必要なけが'] };
    assert.strictEqual(v('select', 'けがなし', B, lv), 'ヒヤリハット（けがなし）', '打ち消しのある選択肢には合わせる');
    assert.strictEqual(v('select', '受診は必要ない', B, lv), '×受診は必要ない');
    // 空白のちがい（名前の置き換えから戻した「山田はな」と選択肢の「山田 はな」）
    assert.strictEqual(v('select', '先生一郎', B, { options: ['先生 一郎', '主任 美香'] }), '先生 一郎');
    // 文章の項目はそのまま
    assert.strictEqual(v('textarea', '（要確認：理由）がある文', B), '（要確認：理由）がある文');
  });

  test('形のある項目（下書き）：AIの日時は YYYY-MM-DDTHH:MM に。読めないときは空・確かめることに「…を日時にできませんでした（要確認）」・rawTyped。表は行の見出しで置く', () => {
    fresh();
    as('staff');
    g.state.fake.draft = { fields: { occurredAt: '2026-12-01 10:30', place: '園庭のすべり台', category: 'ころんだ' } };
    try {
      const d = g.api('ai.draft', { docType: 'incident', facilityId: f1, date: '2026-12-01', input: '10時半ごろ園庭で転びそうになった。' });
      assert.strictEqual(d.fields.occurredAt, '2026-12-01T10:30');
      assert.strictEqual(d.fields.place, '園庭');
      assert.strictEqual(d.fields.category, '', '選べない答えを「その他」にしない');
      assert.strictEqual(d.rawTyped.category, 'ころんだ');
      assert(d.missing[0] === '種類：AIの答え『ころんだ』を選べる答えのどれかにできませんでした（要確認）', d.missing.join(' / '));
      g.state.fake.draft = { fields: { occurredAt: '10時半ごろ（要確認）' } };
      const e = g.api('ai.draft', { docType: 'incident', facilityId: f1, date: '2026-12-01', input: '10時半ごろ園庭で転びそうになった。' });
      assert.strictEqual(e.fields.occurredAt, '');
      assert.strictEqual(e.rawTyped.occurredAt, '10時半ごろ（要確認）');
      assert(e.missing.indexOf('発生日時：AIの答え『10時半ごろ（要確認）』を日時にできませんでした（要確認）') >= 0, e.missing.join(' / '));
      // 「ごろ」「（要確認）」を外すと読める値は、画面のボタン用に返す（値には入れない）。選ぶ項目・外しても読めないものは返さない
      assert.deepStrictEqual(JSON.parse(JSON.stringify(e.suggestTyped)), { occurredAt: '2026-12-01T10:30' });
      assert.deepStrictEqual(JSON.parse(JSON.stringify(d.suggestTyped)), {}, '選ぶ項目に読みかえの案を出した');
      g.state.fake.draft = { fields: { occurredAt: 'お昼ごろ' } };
      const e2 = g.api('ai.draft', { docType: 'incident', facilityId: f1, date: '2026-12-01', input: 'お昼ごろ。' });
      assert(e2.fields.occurredAt === '' && e2.rawTyped.occurredAt === 'お昼ごろ' && !('occurredAt' in e2.suggestTyped), JSON.stringify(e2.suggestTyped));
      // AIが日時を返さなかったとき、日時の項目を日付だけで埋めない（時刻を作らない・日時の欄に入らない形にしない）
      g.state.fake.draft = (prompt, base) => { const f = Object.assign({}, base.fields); delete f.occurredAt; return Object.assign({}, base, { fields: f }); };
      const e3 = g.api('ai.draft', { docType: 'incident', facilityId: f1, date: '2026-12-01', input: '園庭で転びそうになった。' });
      assert(!e3.fields.occurredAt, '日時の項目を日付だけで埋めた：' + e3.fields.occurredAt);
      // 週案の表：「火」「水曜日」の答えは火・水の行へ（月は空）
      g.state.fake.draft = (prompt, base) => Object.assign({}, base, { fields: Object.assign({}, base.fields, { days: [{ row: '火', activity: 'A' }, { row: '水曜日', activity: 'B' }] }) });
      const w = g.api('ai.draft', { docType: 'weekly', facilityId: f1, classId: usagi, date: '2026-11-30', input: '来週の計画。' });
      assert.deepStrictEqual(w.fields.days.map(r => r.row + ':' + r.activity), ['月:', '火:A', '水:B', '木:', '金:', '土:']);
      // 見出しのない答えは上からの順番
      g.state.fake.draft = (prompt, base) => Object.assign({}, base, { fields: Object.assign({}, base.fields, { days: [{ activity: 'A' }, { activity: 'B' }] }) });
      const w2 = g.api('ai.draft', { docType: 'weekly', facilityId: f1, classId: usagi, date: '2026-11-30', input: '来週の計画。' });
      assert.deepStrictEqual(w2.fields.days.slice(0, 3).map(r => r.row + ':' + r.activity), ['月:A', '火:B', '水:']);
    } finally { delete g.state.fake.draft; }
  });

  test('形のある項目（AIへの書き方）：時刻は「形式: 時刻」、数字は「形式: 数字だけ」、形のある項目には「値に「要確認」を入れない」。決まった指示は「（要確認：○○）」の形', () => {
    fresh();
    as('leader');
    const tpl = g.api('templates.save', { template: { docType: 'custom', facilityId: f1, name: '検温の記録', fields: [
      { key: 'date', label: '日付', type: 'date' }, { key: 'subject', label: '件名', type: 'text' },
      { key: 'at', label: '測った時刻', type: 'time' }, { key: 'temp', label: '体温', type: 'number' }, { key: 'body', label: '内容', type: 'textarea' }
    ] } });
    as('staff');
    const n = aiMark();
    g.state.fake.draft = { fields: { at: '１０：０５', temp: '３６．５' } };
    try {
      const d = g.api('ai.draft', { docType: 'custom', templateId: tpl.id, facilityId: f1, date: '2026-12-01', input: '10時5分に測った。36.5度。' });
      const s = sentSince(n);
      assert(/key: "at"[^\n]*形式: 時刻 HH:MM[^\n]*値に「要確認」を入れない/.test(s), s.slice(0, 2000));
      assert(/key: "temp"[^\n]*形式: 数字だけ/.test(s));
      assert(!/key: "body"[^\n]*値に「要確認」を入れない/.test(s), '文章の項目にまで書いた');
      assert(/「（要確認：○○）」の形で書き/.test(s) && /日付・日時・時刻・年月・数字・選ぶ項目には「要確認」を書かない/.test(s));
      assert.strictEqual(d.fields.at, '10:05');
      assert.strictEqual(d.fields.temp, '36.5');
    } finally { delete g.state.fake.draft; }
    const guide = X().DOC_TYPES.incident.guide;
    assert(/（要確認：○○）/.test(guide), 'ヒヤリハットの書き方の案内の印の形');
  });

  /* ---------- 11. 計画と振り返り ---------- */
  test('計画と振り返り：計画の段階では振り返りの項目・列を頼まず答えにも入れない。振り返りの段階では振り返りだけ（計画の列は今の内容のまま）。段階のない日誌は今までどおり', () => {
    fresh();
    const C = X();
    as('staff');
    const answer = (prompt, base) => Object.assign({}, base, { fields: Object.assign({}, base.fields, {
      aim: 'AIのねらい', reflection: 'AIの振り返り',
      days: ['月', '火', '水', '木', '金', '土'].map(r => ({ row: r, activity: 'AIの活動' + r, note: 'AIの準備' + r, actual: 'AIの実際' + r }))
    }) });
    g.state.fake.draft = answer;
    // A が records.get に stage を出すまでの代わり（出していれば何もしない）
    const origGet = C.Records.get;
    C.Records.get = function (p, ctx) { const r = origGet.call(this, p, ctx); if (r.stage === undefined) { C.Db.reset(); r.stage = C.Db.get('records', p.id).stage; } return r; };
    try {
      let n = aiMark();
      const plan = g.api('ai.draft', { docType: 'weekly', facilityId: f1, classId: usagi, date: '2026-11-30', input: '来週は芋ほりの準備。' });
      let s = sentSince(n);
      assert(!/key: "reflection"/.test(s) && !/"actual"/.test(s), '計画の段階で振り返りを頼んだ：' + s.slice(0, 1500));
      assert(/key: "aim"/.test(s) && /"activity": 活動・行事/.test(s));
      assert(!('reflection' in plan.fields), '計画の段階の答えに振り返りが入った');
      assert(plan.fields.days.every(r => r.actual === '') && plan.fields.days[0].activity === 'AIの活動月');
      assert.strictEqual(plan.stage, 'plan');
      // 振り返りの段階（計画の確認が済んだ記録）
      const cur = g.api('records.get', { id: R.R6 }).content;
      C.Db.reset();
      C.Db.update('records', R.R6, { stage: 'review' });
      n = aiMark();
      const rev = g.api('ai.draft', { docType: 'weekly', facilityId: f1, classId: usagi, recordId: R.R6, date: cur.weekStart, input: '水曜は雨で室内あそびに変えた。', current: cur, fillMode: 'empty' });
      s = sentSince(n);
      assert(/key: "reflection"[^\n]*振り返りで書く（実際にあったこと）/.test(s) && /"actual": 実際・変更（振り返りで書く/.test(s), s.slice(0, 2000));
      assert(!/key: "aim"/.test(s) && !/"activity": 活動・行事/.test(s), '振り返りの段階で計画を頼んだ');
      assert(/計画の確認が済んでいます/.test(s));
      assert.strictEqual(rev.stage, 'review');
      assert.strictEqual(rev.fields.reflection, 'AIの振り返り');
      assert(!('aim' in rev.fields) && !('weekStart' in rev.fields), '計画の項目を答えに入れた');
      assert.deepStrictEqual(rev.fields.days.map(r => r.activity), cur.days.map(r => r.activity), '計画の列が変わった');
      assert.strictEqual(rev.fields.days[2].actual, 'AIの実際水');
      // 段階のない書類（日誌）は、評価・反省も今までどおり
      n = aiMark();
      const di = g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, date: '2026-11-30', input: '砂場で遊んだ。' });
      assert(/key: "reflection"/.test(sentSince(n)) && di.fields.reflection === 'AIの振り返り');
      assert.strictEqual(di.stage, '');
      // 見られない記録の id では下書きしない
      as('staff2');
      throwsCode(() => g.api('ai.draft', { docType: 'weekly', facilityId: f2, recordId: R.R6, input: 'x' }), 'NOT_FOUND');
    } finally { delete g.state.fake.draft; C.Records.get = origGet; }
  });

  test('計画と振り返り（WS-A の確認とあわせて）：計画を確認した直後（確認済み・stage はまだ plan）の週案も、AI には振り返りだけを頼む（画面の Review.stage と同じ）', () => {
    fresh();
    as('staff');
    const s = g.api('records.status', { id: R.R6, action: 'submit' });
    assert.strictEqual(s.status, 'submitted', JSON.stringify(s).slice(0, 300));
    as('leader');
    const ok = g.api('records.status', { id: R.R6, action: 'approve', version: g.api('records.get', { id: R.R6 }).version });
    assert.strictEqual(ok.status, 'approved');
    as('staff');
    const rec = g.api('records.get', { id: R.R6 });
    assert(rec.stage === 'plan' && rec.planLocked === true, JSON.stringify({ stage: rec.stage, planLocked: rec.planLocked }));
    const n = aiMark();
    const rev = g.api('ai.draft', { docType: 'weekly', facilityId: f1, classId: usagi, recordId: R.R6, date: rec.content.weekStart, input: '水曜は雨で室内あそびに変えた。', current: rec.content, fillMode: 'empty' });
    const sent = sentSince(n);
    assert.strictEqual(rev.stage, 'review');
    assert(/key: "reflection"/.test(sent) && /計画の確認が済んでいます/.test(sent), sent.slice(0, 1500));
    assert(!/key: "aim"/.test(sent) && !/"activity": 活動・行事/.test(sent), '計画を確認したあとで、計画の項目を頼んだ');
  });

  /* ---------- 道具（F0 のテストの道具が使えること） ---------- */
  test('送ったものの記録（道具）：下書きでAIに送った文章が残り、園児の名前は入っていない', () => {
    fresh();
    g.as(USERS.staff);
    const n = aiMark();
    const res = g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, date: '2026-11-30', input: '山田はなちゃんが砂場で山を作った。' });
    const sent = aiBodiesSince(n);
    assert.strictEqual(sent.length, 1);
    assert(/砂場/.test(sent[0].text) && !/山田|はなちゃん/.test(sent[0].text), sent[0].text.slice(-200));
    assert.strictEqual(res.fields.attendance, '在籍12名／出席11名／欠席1名（要確認：欠席の理由）', '偽物のAIの出欠');
  });

  test('ドライブの OCR（道具）：写真・PDF は文字になり、HEIC は変換できない。読めない PDF も再現できる', () => {
    const C = g.context;
    const blob = (name) => C.Utilities.newBlob(Array.from(media.bytes(name)), media.MIME[name], name);
    const DOC = 'application/vnd.google-apps.document';
    g.as(USERS.staff);
    assert(/ドライブで変換した文字/.test(C.Files.convertToText(blob('photo.jpg'), DOC)));
    g.state.driveOcrText = '';
    try { assert.strictEqual(C.Files.convertToText(blob('long.pdf'), DOC), ''); } finally { delete g.state.driveOcrText; }
    assert.throws(() => C.Files.convertToText(blob('photo.heic'), DOC), /not supported/);
    assert(g.state.driveLog.some(x => x.op === 'trash'), '作業用のドキュメントをゴミ箱に入れていない');
  });

  test('偽物のAI：文章を整えると、要確認の印が【要確認】の形で返る', () => {
    g.as(USERS.staff);
    const r = g.api('ai.refine', { text: '欠席1名（要確認：理由）。', action: 'polish', facilityId: f1 });
    assert(/【要確認：理由】/.test(r.text), r.text);
    g.state.fake.refineMarker = true;
    try { assert(/【要確認】$/.test(g.api('ai.refine', { text: '元気に遊んだ。', action: 'polish', facilityId: f1 }).text)); }
    finally { g.state.fake.refineMarker = false; }
  });

  /* ---------- 統合のときの見直し（WS-C の残り） ---------- */

  test('名前のいろいろな書き方も置き換える：名字＋くん・さん、カタカナ書き、職員の名前＋役職。戻すと書いたとおりの文になる', () => {
    fresh();
    const M = X().Mask;
    const m = M.build([f1]);
    const text = '山田くんと山田さん（はなちゃんのお母さん）、ハナちゃん、ヤマダハナ、美香主任、花子園長。さくら保育園のさくら組。';
    const sent = M.apply(text, m);
    ['山田', 'はな', 'ハナ', 'ヤマダ', '美香', '花子'].forEach(w => assert(sent.indexOf(w) < 0, w + ' が送る文に残った: ' + sent));
    assert(sent.indexOf('さくら保育園') >= 0 && sent.indexOf('さくら組') >= 0, '園・クラスの名前まで置き換えた: ' + sent);
    assert.strictEqual(M.restore(sent, m), text, '戻した文が書いた文とちがう');
  });

  /* ---------- 見直し1・G2：1文字の名前・空白のない名前・「・」の名前、書き方ごとの記号、共有アカウント ---------- */

  /** 1文字の名字・名前、空白のない名前、「・」で区切った名前の子と職員（よくある名前） */
  function addShortNames() {
    const C = X();
    C.Db.reset();
    const add = (id, name, kana, nickname) => C.Db.insert('children', { id, facilityId: f1, classId: usagi, name, kana, nickname: nickname || '', active: true, deleted: false });
    add('K-ren', '佐藤 蓮', 'さとう れん');
    add('K-aoi', '小池 葵', 'こいけ あおい');
    add('K-hayashi', '林 ひなた', 'はやし ひなた');
    add('K-nospace', '田村ゆうと', 'たむらゆうと');
    add('K-emma', 'スミス・エマ', 'すみす・えま');
    add('K-tsuki', '星野 月', 'ほしの つき');
    add('K-rin', '大野 りんか', 'おおの りんか', '凛');
    C.Db.insert('users', { email: 'mori@example-hoiku.jp', name: '森 ゆかり', facilityId: f1, role: '保育者', status: '利用中', deleted: false });
    C.Db.reset();
  }
  const SHORT_TEXT = '蓮くんと葵ちゃんが砂場で遊んだ。林くんは泣いていた。ゆうとくんも一緒。森先生が見守った。エマちゃんも来た。凛ちゃんは月ちゃんと手をつないだ。';
  const SHORT_SENT = ['蓮くん', '葵ちゃん', '林くん', 'ゆうとくん', '森先生', 'エマちゃん', '凛ちゃん', '月ちゃん'];

  test('名前が外に出ない（1文字・空白なし・「・」）：「蓮くん」「葵ちゃん」「林くん」「森先生」、空白のない「田村ゆうと」の「ゆうとくん」、「スミス・エマ」の「エマちゃん」、呼び名「凛」も、下書き・整える・相談・資料で送らず、答えでは元に戻る', () => {
    fresh();
    addShortNames();
    as('staff');
    let n = aiMark();
    const r = g.api('ai.refine', { text: SHORT_TEXT, action: 'polish', facilityId: f1 });
    noNames(sentSince(n), SHORT_SENT, '整える');
    assert(r.text.indexOf(SHORT_TEXT.replace(/。/g, '。\n').trim()) >= 0 || r.text.replace(/\n/g, '').indexOf(SHORT_TEXT) >= 0, '戻した文が書いた文とちがう：' + r.text);
    n = aiMark();
    const d = g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, date: today(), input: SHORT_TEXT });
    noNames(sentSince(n), SHORT_SENT, '下書き');
    const all = JSON.stringify(d.fields);
    ['蓮くん', '葵ちゃん', '林くん', 'ゆうとくん', '森先生', 'エマちゃん'].forEach(nm => assert(all.indexOf(nm) >= 0, '下書きの答えで「' + nm + '」が戻っていない：' + all.slice(0, 300)));
    n = aiMark();
    g.api('consult.send', { text: SHORT_TEXT });
    noNames(sentSince(n), SHORT_SENT, '相談');
    n = aiMark();
    g.api('materials.save', { item: { facilityId: f1, title: '砂場', text: SHORT_TEXT }, aiSummary: true });
    noNames(sentSince(n), SHORT_SENT, '資料の要約');
    // 呼び名・役職がつかない1文字（「蓮根」「森林」）、はっきりしない呼び名（「お月様」）は、ふつうの言葉として送る
    n = aiMark();
    g.api('ai.refine', { text: '給食に蓮根が出た。森林公園へ散歩。お月様がきれい。', action: 'polish', facilityId: f1 });
    const sent = sentSince(n);
    ['蓮根', '森林', 'お月様'].forEach(w => assert(sent.indexOf(w) >= 0, '名前でない言葉「' + w + '」まで置き換えた：' + sent.slice(-200)));
  });

  test('名前を名字と名前に分ける：空白・全角の空白・「・」で分け、空白がなくても漢字のあとのかな（「田村ゆうと」）で分ける。漢字だけで空白のない名前は分けられない（名簿の画面で知らせる）', () => {
    fresh();
    const C = X();
    C.Db.reset();
    C.Db.insert('children', { id: 'K-x1', facilityId: f1, classId: usagi, name: '山本　さき', kana: '', nickname: '', active: true, deleted: false });
    C.Db.insert('children', { id: 'K-x2', facilityId: f1, classId: usagi, name: '田村悠斗', kana: 'たむら ゆうと', nickname: '', active: true, deleted: false });
    C.Db.reset();
    const M = C.Mask;
    const m = M.build([f1]);
    const text = '山本 さきちゃん、さきちゃん、山本　さき、ゆうとくん、たむら ゆうと、田村悠斗。';
    const sent = M.apply(text, m);
    ['山本', 'さき', 'ゆうと', 'たむら', '田村悠斗'].forEach(w => assert(sent.indexOf(w) < 0, w + ' が送る文に残った: ' + sent));
    assert.strictEqual(M.restore(sent, m), text, '戻した文が書いた文とちがう');
    assert.strictEqual(M.unsplit('田村悠斗'), true, '漢字だけで空白のない名前は分けられない');
    ['田村ゆうと', '山田 はな', 'スミス・エマ', 'はな'].forEach(nm => assert.strictEqual(M.unsplit(nm), false, nm));
    // 名簿の画面・まとめて登録の表に、空白のない名前の知らせがある
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'js_manage.html'), 'utf8');
    assert(/姓と名の間に空白がない名前/.test(src), '園児の画面に空白のない名前の知らせがない');
  });

  test('職員の名前（下の名前）も子どもと同じ：3文字以上は呼び名・役職がつかなくても置き換える（「ゆかりが見守った」「ユカリ先生」）。2文字は役職がつくときだけ、名字だけも役職がつくときだけ。利用ルールの文のとおり（見直し2・G2）', () => {
    fresh();
    const C = X();
    C.Db.reset();
    C.Db.insert('users', { email: 'mori@example-hoiku.jp', name: '森 ゆかり', facilityId: f1, role: '保育者', status: '利用中', deleted: false });
    C.Db.insert('users', { email: 'ogawa@example-hoiku.jp', name: '小川 さくら', facilityId: f1, role: '保育者', status: '利用中', deleted: false });
    C.Db.insert('users', { email: 'kato@example-hoiku.jp', name: '加藤 恵美', facilityId: f1, role: '保育者', status: '利用中', deleted: false });
    C.Db.reset();
    as('staff');
    const text = 'ゆかりが見守った。さくらが歌った。ユカリ先生も来た。恵美先生と加藤先生が片づけた。';
    const n = aiMark();
    const r = g.api('ai.refine', { text, action: 'polish', facilityId: f1 });
    const sent = sentSince(n);
    const body = sent.slice(sent.lastIndexOf('---'));
    noNames(body, ['ゆかり', 'さくら', 'ユカリ', '恵美', '加藤'], '整える');
    assert.strictEqual(r.text.replace(/\n/g, '').replace(/（整えました）$/, ''), text, '戻した文が書いた文とちがう：' + r.text);
    // 2文字の名前・名字だけは、役職がつかないときは置き換えない（ふつうの言葉と見分けがつかないため）
    const n2 = aiMark();
    g.api('ai.refine', { text: '恵美が来た。加藤が来た。', action: 'polish', facilityId: f1 });
    const s2 = sentSince(n2);
    ['恵美が来た', '加藤が来た'].forEach(w => assert(s2.indexOf(w) >= 0, '2文字の名前・名字だけを、役職がないのに置き換えた：' + s2.slice(-120)));
    // 利用ルールの文（3文字以上の名前だけ）と同じ
    assert(/つかないとき（「はなが」）は、3文字以上の名前だけを置き換えます/.test(C.AI_POLICY_DEFAULT));
  });

  test('職員の名前も、姓と名の間に空白がないと職員の画面と「AIでまとめて登録」で知らせる（例は「田中先生」「田中 美香」）。氏名の欄に「姓と名の間に空白」（見直し2・G2）', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'js_manage.html'), 'utf8');
    assert(/rows\.filter\(u => !isOn\(u\.shared\) && nameUnsplit\(u\.name\)\)/.test(src), '職員の画面で空白のない名前を調べていない');
    assert(/unsplitText\(flat\.map\(u => u\.name\), true\)/.test(src), '職員の画面に空白のない名前の知らせがない');
    assert(/kind === 'children' \|\| kind === 'users' \? rows\.map\(r => r\.name\)\.filter\(nameUnsplit\)/.test(src), '「AIでまとめて登録」（職員）で知らせない');
    assert(/氏名（姓と名の間に空白）/.test(src), '氏名の欄に空白の案内がない');
  });

  test('名前の書き方ごとに記号を分ける：名前だけ・フルネーム・呼び名は、それぞれ書いたとおりに戻る（「はなちゃん」が「山田 はなちゃん」に、「山田 はな」が「はな」にならない）。同じ子だということは決まった指示に書く', () => {
    fresh();
    as('staff');
    let n = aiMark();
    let r = g.api('ai.refine', { text: 'はなちゃんが転んだ。対象児：山田 はな（2歳）。', action: 'polish', facilityId: f1 });
    assert(/はなちゃんが転んだ。/.test(r.text) && /対象児：山田 はな（2歳）/.test(r.text), '書いたとおりに戻らない：' + r.text);
    const sent = sentSince(n);
    const toks = Array.from(new Set(sent.match(/\[子ども\d+[a-z]*\]/g) || []));
    assert(toks.length >= 2, '書き方ごとに記号が分かれていない：' + toks.join(','));
    assert(/# 名前の記号について\n- \[子ども\d+[a-z]*\]・\[子ども\d+[a-z]*\]：同じ子の名前の、書き方のちがい/.test(sent), '同じ子だということを伝えていない：' + sent.slice(-400));
    assert(sent.indexOf('記号は、入力に書かれたとおりの記号のまま使ってください') >= 0);
    // 利用記録にも、送ったとおりに残る
    assert(lastAi().sent.indexOf('# 名前の記号について') >= 0, '利用記録に記号の読み方が残っていない');
    r = g.api('ai.refine', { text: 'そうくんと、鈴木そうたくんが遊んだ。ハナちゃんも。', action: 'polish', facilityId: f1 });
    assert(/そうくんと、鈴木そうたくんが遊んだ。/.test(r.text) && /ハナちゃんも/.test(r.text), r.text);
    // 1つの書き方だけなら、記号の読み方は書かない（いつもの指示を長くしない）
    n = aiMark();
    g.api('ai.refine', { text: 'はなちゃんが笑った。', action: 'polish', facilityId: f1 });
    assert(sentSince(n).indexOf('# 名前の記号について') < 0, '1つの書き方だけなのに記号の読み方を書いた');
    // 全員に配るおたより：参考の日誌にフルネームがあっても、「はなちゃん」と書いたところは「はなちゃん」のまま
    const rec = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary({ date: '2026-11-20', individual: [{ child: '山田 はな', note: '午睡前に少し泣いた' }] }) });
    const nl = g.api('ai.draft', { docType: 'newsletter', facilityId: f1, classId: usagi, date: today(), input: 'はなちゃんが発表会で初めて歌を歌いました。', refs: [{ kind: 'record', ids: [rec.id] }] });
    const allNl = JSON.stringify(nl.fields);
    assert(allNl.indexOf('はなちゃんが発表会') >= 0 && allNl.indexOf('山田 はなちゃん') < 0 && allNl.indexOf('山田はなちゃん') < 0, 'おたよりにフルネームが出た：' + allNl.slice(0, 300));
  });

  test('AIが形を変えた記号（［子ども１］・【子ども1】・[子ども 1]）も戻し、戻せない記号が残ったら tokensLeft（画面で「記号のまま残ったところがあります」）', () => {
    fresh();
    const M = X().Mask;
    const m = M.build([f1]);
    const sent = M.apply('山田はなちゃん', m);
    const tok = /\[子ども(\d+[a-z]*)\]/.exec(sent)[1];
    const wide = tok.replace(/[0-9a-z]/g, c => String.fromCharCode(c.charCodeAt(0) + 0xFEE0));
    ['［子ども' + wide + '］', '【子ども' + tok + '】', '[子ども ' + tok + ']', '[ 子ども' + tok + ' ]', '[子ども' + tok.toUpperCase() + ']'].forEach(t =>
      assert.strictEqual(M.restore(t + 'ちゃん', m), '山田はなちゃん', t + ' が戻らない'));
    assert.strictEqual(M.leftover('山田はなちゃん'), false);
    assert.strictEqual(M.leftover('[子ども99]ちゃん'), true);
    assert.strictEqual(M.leftover('［子ども９９］ちゃん'), true);
    as('staff');
    g.state.fake.draft = (prompt, base) => Object.assign({}, base, { fields: Object.assign({}, base.fields, { children: '[子ども99]ちゃんが笑った。' }) });
    try {
      const d = g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, date: today(), input: '山田はなちゃんが笑った。' });
      assert.strictEqual(d.tokensLeft, true, '記号が残ったのに知らせない');
    } finally { delete g.state.fake.draft; }
    const ok = g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, date: today(), input: '山田はなちゃんが笑った。' });
    assert.strictEqual(ok.tokensLeft, false);
    assert.strictEqual(g.api('ai.refine', { text: '山田はなちゃん', action: 'polish', facilityId: f1 }).tokensLeft, false);
    const core = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'js_core.html'), 'utf8');
    assert(/res\.data\.tokensLeft\) TokensLeft\.warn\(\)/.test(core) && /記号のまま残ったところがあります/.test(core), '画面で知らせていない');
  });

  test('Excel は、すべてのシートを読む（ドライブの CSV の書き出しは、はじめのシートだけ）：「【シート名】」ごとに入り、sheets・sheetsRead を返す。長すぎるときは sheetsCut', () => {
    fresh();
    as('staff');
    const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const url = 'data:' + XLSX + ';base64,' + Buffer.from('PK\u0003\u0004 年間指導計画（テスト）').toString('base64');
    g.state.driveSheets = [
      { name: '4月', rows: [['ねらい', '内容'], ['新しい環境に慣れる', '園庭で遊ぶ']] },
      { name: '5月', rows: [['ねらい', '内容'], ['友だちと遊ぶ', 'こいのぼり, 製作']] },
      { name: '6月', rows: [[''], ['ねらい', '内容'], ['水に親しむ', '"どろんこ"あそび']] }
    ];
    try {
      const n = aiMark();
      const r = g.api('ai.extract', { dataUrl: url, name: '年間指導計画.xlsx', facilityId: f1 });
      assert.strictEqual(aiBodiesSince(n).length, 0, 'Excel を読むのにAIに送った');
      assert.strictEqual(r.method, 'ドライブで変換');
      assert.strictEqual(r.sheets, 3, JSON.stringify(r));
      assert.strictEqual(r.sheetsRead, 3);
      assert(!r.sheetsCut);
      ['【4月】', '園庭で遊ぶ', '【5月】', '"こいのぼり, 製作"', '【6月】', '水に親しむ,"' + '""どろんこ""あそび"'].forEach(w =>
        assert(r.text.indexOf(w) >= 0, '「' + w + '」が読めていない：' + r.text));
      assert(r.text.indexOf('\n\n【5月】') > 0, 'シートの間があいていない');
      // 作業用のスプレッドシートはゴミ箱へ
      assert(g.drive.find(f => /^tmp_年間指導計画/.test(f.name)).every(f => f.trashed), '作業用のファイルが残った');
      // 1枚だけのときは「【シート名】」を書かない
      g.state.driveSheets = [{ name: 'シート1', rows: [['名前', 'クラス'], ['山田 はな', 'うさぎ組']] }];
      const one = g.api('ai.extract', { dataUrl: url, name: '名簿.xlsx', facilityId: f1 });
      assert.strictEqual(one.text, '名前,クラス\n山田 はな,うさぎ組');
      assert.strictEqual(one.sheets, 1);
      // 長すぎる：上限で止めて sheetsCut（何枚めまで読んだか）
      g.state.driveSheets = [{ name: 'A', rows: [['あ'.repeat(30)], ['い'.repeat(30)]] }, { name: 'B', rows: [['う'.repeat(30)]] }];
      const keep = X().Files.SHEET_MAX_CHARS;
      X().Files.SHEET_MAX_CHARS = 70;
      try {
        const cut = g.api('ai.extract', { dataUrl: url, name: '長い.xlsx', facilityId: f1 });
        assert(cut.sheetsCut === true && cut.sheets === 2 && cut.sheetsRead === 1, JSON.stringify(cut));
        assert(cut.text.indexOf('あああ') >= 0 && cut.text.indexOf('ううう') < 0, cut.text);
      } finally { X().Files.SHEET_MAX_CHARS = keep; }
    } finally { delete g.state.driveSheets; }
    // 画面：何枚のシートを読んだか・読み切れなかったことを知らせる
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'js_input.html'), 'utf8');
    assert(/sheetNote\(res\)/.test(src) && /枚のシートを、すべて読みました/.test(src) && /長いExcelです/.test(src), '画面がシートの数を知らせない');
  });

  test('共有アカウント（「うさぎ組 iPad」）は人ではない：「うさぎ組さん」を職員の記号にせず、クラスの名前のまま送る', () => {
    fresh();
    as('staff');
    const n = aiMark();
    const r = g.api('ai.refine', { text: 'うさぎ組さんは園庭でかけっこ。うさぎ組のみんなで歌った。', action: 'polish', facilityId: f1 });
    const sent = sentSince(n);
    assert(sent.indexOf('うさぎ組さんは園庭でかけっこ') >= 0, 'クラスの名前が職員の記号になった：' + sent.slice(-200));
    assert(!/\[職員\d+[a-z]*\]/.test(sent.slice(sent.lastIndexOf('---'))), '職員の記号がある');
    assert(/うさぎ組さんは園庭でかけっこ/.test(r.text));
  });

  test('名前の置き換えの速さ：子ども5000人（4園の本部）でも、3万字の文を数秒以内で置き換える（1つの大きな正規表現にしない）', () => {
    fresh();
    const D = X().Db;
    const ids = [f1, f2];
    const fam = ['佐藤', '鈴木', '高橋', '田中', '伊藤', '渡辺', '山本', '中村', '小林', '加藤', '吉田', '山口', '松本', '井上', '木村', '林', '斎藤', '清水'];
    const giv = ['はると', 'ゆうと', 'そうた', 'ひなた', 'めい', 'ゆい', 'さな', 'りこ', 'あおい', 'いつき', 'みお', 'こはる', 'れん', 'ゆな'];
    const rows = [];
    for (let i = 0; i < 5000; i++) {
      const f = fam[i % fam.length] + (i % 7 ? '' : '谷'), gv = giv[(i * 7) % giv.length] + (i % 5 ? '' : 'こ');
      rows.push({ id: 'C-perf-' + i, facilityId: ids[i % 2], name: f + ' ' + gv + i, kana: 'かな ' + gv + i, nickname: '', classId: '', active: i % 3 !== 0 });
    }
    D.insertMany('children', rows);
    D.reset();
    const M = X().Mask;
    const m = M.build(ids);
    assert(m.list.length > 20000, '準備：名前の書き方が少ない ' + m.list.length);
    const body = ('今日は園庭で' + rows[123].name.replace(' ', '') + 'ちゃんと' + fam[3] + 'くんが砂遊び。はなちゃんも一緒に、ごっこ遊びを楽しんだ。').repeat(400).slice(0, 30000);
    const t0 = Date.now();
    const sent = M.apply(body, m);
    const ms = Date.now() - t0;
    assert(ms < 3000, '置き換えに ' + ms + 'ms かかった');
    assert(sent.indexOf(rows[123].name.replace(' ', '')) < 0, '名前が残った');
    assert.strictEqual(M.restore(sent, m), body);
  });

  test('使い方（/help・1枚ガイド）と AIの利用ルールは同じ言葉（spec 4.5・N6）：保存する と AIで要約して保存・文字だけ読む と AIで読む・録音・話して入力で、どこに声が送られるか', () => {
    const home = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'js_home.html'), 'utf8');
    const policy = X().AI_POLICY_DEFAULT;
    ['material', 'extract', 'voice'].forEach(k => {
      const m = new RegExp('\\n  ' + k + ": \\{\\n    title: '([^']*)', icon: '[^']*',\\n    text: '([^']*)'").exec(home);
      assert(m, k + ' の説明が見つからない');
      assert(policy.indexOf('・' + m[1] + '：' + m[2]) >= 0, k + '：AIの利用ルールの文が、使い方の文とちがう\n使い方: ' + m[2]);
    });
  });

  test('写真・PDF：ドライブの読み取りそのものが失敗した（上限・一時的なエラー）ときは failed（「うまく読めなかった」と分け、AIで読むことをすすめない）', () => {
    fresh();
    g.as(USERS.staff);
    g.state.driveOcrText = () => { throw new Error('User rate limit exceeded'); };
    try {
      const r = g.api('ai.extract', { dataUrl: media.dataUrl('photo.jpg'), name: 'a.jpg', mode: 'drive' });
      assert(r.failed === true && !r.weak && r.text === '', JSON.stringify(r));
    } finally { delete g.state.driveOcrText; }
    const n = aiMark();
    // PDF はページ数も返す（spec 3.2 の pages）
    const pdf = g.api('ai.extract', { dataUrl: media.dataUrl('long.pdf'), name: 'long.pdf', mode: 'drive' });
    assert(!pdf.failed, JSON.stringify(pdf));
    assert.strictEqual(Number(pdf.pages), 40, 'PDF のページ数（40ページ）: ' + JSON.stringify(pdf));
    assert.strictEqual(aiBodiesSince(n).length, 0, 'ドライブで読むのに AI に送った');
  });
};
