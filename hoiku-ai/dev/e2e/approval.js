/**
 * 確認（承認）の画面の確認 — 担当：WS-A（spec 6.5 Approval）
 * 始める前に、サーバーはお試しデータを入れた直後に戻っています。t の道具は dev/e2e.js の説明を見てください。
 */
'use strict';
module.exports = async function (t) {
  const { ctx, page } = await t.open('leader', t.devices['iPad (gen 7)']);
  await t.nav(page, '/review');
  await page.waitForSelector('#view .item, #view .empty');
  await t.shot(page, 'tablet_review_smoke', { widths: [390] });
  await ctx.close();
};
