/**
 * AIに送るもののテスト — 担当：WS-C（spec 6.4.7）
 *
 * このファイルは、お試しデータを入れた直後の状態から始まります。
 * t.aiMark() / t.aiBodiesSince(n)：AIの会社に送った文章とファイル（{ provider, model, kind, text, files: [{ mime, name, size, sha256 }] }）。
 * 偽物のAI（dev/fake-ai.js）：日誌の出欠と週案・行事の表に要確認の印、ai.refine は【要確認】、state.fake.draft で下書きの答えを差しかえ。
 * ドライブの OCR：g.state.driveOcrText（文字・関数。'' で読めないPDF）
 */
'use strict';
module.exports = function (t) {
  const { test, assert, g, USERS, f1, usagi, aiMark, aiBodiesSince } = t;

  test('送ったものの記録（道具）：下書きでAIに送った文章が残り、園児の名前は入っていない', () => {
    g.as(USERS.staff);
    const n = aiMark();
    const res = g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, date: '2026-11-30', input: '山田はなちゃんが砂場で山を作った。' });
    const sent = aiBodiesSince(n);
    assert.strictEqual(sent.length, 1);
    assert(/砂場/.test(sent[0].text) && !/山田|はな/.test(sent[0].text), sent[0].text.slice(-200));
    assert.strictEqual(res.fields.attendance, '在籍12名／出席11名／欠席1名（要確認：欠席の理由）', '偽物のAIの出欠');
  });

  test('ドライブの OCR（道具）：写真・PDF は文字になり、HEIC は変換できない。読めない PDF も再現できる', () => {
    const media = require('../fixtures/media');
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
};
