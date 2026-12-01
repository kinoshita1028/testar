/**
 * 画面の流れのテスト — 担当：WS-D（spec 6.3：records.find・counts.mine・引き継ぎの形・意見）
 *
 * このファイルは、お試しデータを入れた直後の状態から始まります。
 * 時計：g.state.now = '2026-12-07T09:00:00+09:00' のように入れると、サーバーの「今日」が変わる（null で元に戻る）
 */
'use strict';
module.exports = function (t) {
  const { test, assert, g, USERS, usagi, throwsCode } = t;

  test('今の入口：records.find は {}、ホームの件数の形はそのまま、意見はまだ使えない（引き継ぎは WS-B が作った）', () => {
    g.as(USERS.staff);
    assert.deepStrictEqual(g.api('records.find', { docType: 'diary', classId: usagi, date: '2026-12-01' }), {});
    const c = g.api('home.counts', {});
    ['todayDiary', 'review', 'drafts', 'returned', 'mySubmittedThisMonth', 'handover'].forEach(k => assert(k in c, k + ' がない'));
    ['feedback.add'].forEach(a => throwsCode(() => g.api(a, {}), 'NOT_READY'));
  });

  test('時計（道具）：g.state.now でサーバーの今日が変わる', () => {
    g.state.now = '2026-12-07T09:00:00+09:00';
    try {
      assert.strictEqual(g.context.U.today(), '2026-12-07');
      g.as(USERS.staff);
      const b = g.api('boot', {});
      assert.strictEqual(new Date(b.nowMs).toISOString(), '2026-12-07T00:00:00.000Z');
    } finally { g.state.now = null; }
  });
};
