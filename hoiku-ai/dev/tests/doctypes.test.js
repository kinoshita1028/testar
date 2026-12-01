/**
 * 書類の種類ぜんぶのテスト — 担当：WS-E（spec 6.4.9 書類ぜんぶ、6.4.10 保存の強さ）
 *
 * このファイルは、お試しデータを入れた直後の状態から始まります。
 * t.fullContent(docType, over, { plan })：全部の項目を書いた内容。dev/fixtures/doc-types.js：書類ごとの「ほんものらしい」値
 */
'use strict';
const FIX = require('../fixtures/doc-types');

module.exports = function (t) {
  const { test, assert, g, USERS, f1, usagi, fullContent } = t;

  test('どの書類も、全部の項目を書いて保存・提出でき、書いた値がそのまま戻る', () => {
    const types = Object.keys(g.context.DOC_TYPES);
    assert.deepStrictEqual(types.slice().sort(), Object.keys(FIX.byType).sort(), 'dev/fixtures/doc-types.js に足りない種類がある');
    g.as(USERS.leader);
    types.forEach(docType => {
      const perClass = g.context.DOC_TYPES[docType].perClass;
      const content = fullContent(docType, FIX.byType[docType]);
      const r = g.api('records.save', { docType, facilityId: f1, classId: perClass ? usagi : '', submit: true, content });
      assert.strictEqual(r.status, 'submitted', docType);
      Object.keys(FIX.byType[docType]).forEach(k => assert.deepStrictEqual(r.content[k], FIX.byType[docType][k], docType + '.' + k));
    });
  });
};
