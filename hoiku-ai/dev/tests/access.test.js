/**
 * 見える範囲のテスト — 担当：WS-B（spec 6.4.5 見える範囲の表、6.4.6 すり抜けの確かめ）
 *
 * このファイルは、お試しデータ（R1〜R8・USERS）を入れた直後の状態から始まります。
 * 使える道具：t.sweepHandlers（操作ごとに写して戻す）、t.snapshotState/restoreState、t.asUser、t.R、t.fresh ほか（dev/tests/helpers.js）
 */
'use strict';
module.exports = function (t) {
  const { test, assert, g, USERS, R, sweepHandlers, throwsCode } = t;

  test('ほかの園の人は、IDを指定しても f1 の記録を開けない（NOT_FOUND）', () => {
    g.as(USERS.staff2);
    [R.R1, R.R2, R.R3, R.R4, R.R6, R.R7].forEach(id => throwsCode(() => g.api('records.get', { id }), 'NOT_FOUND'));
    assert(g.api('records.list', {}).items.some(x => x.id === R.R5), 'f2 の人に R5 が見えない');
  });

  test('すり抜けの確かめ（道具）：f2 の人がすべての操作で R2 を指しても、R2 の中身も ID も出てこない', () => {
    const before = g.snapshot();
    const R2 = R.R2;
    const res = sweepHandlers(USERS.staff2, { '*': { id: R2, ids: [R2], recordId: R2, entity: 'records', entityId: R2, refs: [R2], facilityId: t.f1, kind: 'pdf', format: 'pdf' } }, ['ひみつのしるしQ7', R2]);
    assert.strictEqual(res.length, Object.keys(g.context.Handlers_()).length);
    const leaks = res.filter(r => r.leaks.length).map(r => r.action + ':' + r.leaks.join('/'));
    assert.deepStrictEqual(leaks, []);
    // 操作ごとに写して戻すので、全体も元のまま
    assert.strictEqual(JSON.stringify(g.snapshot().state.mails), JSON.stringify(before.state.mails));
  });
};
