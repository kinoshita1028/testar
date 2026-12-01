/**
 * 見える範囲・共有・職員の画面の確認 — 担当：WS-B（spec 6.5 Access）
 * 始める前に、サーバーはお試しデータを入れた直後に戻っています。
 */
'use strict';
module.exports = async function (t) {
  const { ctx, page } = await t.open('staff', t.devices['iPhone 13']);
  await t.nav(page, '/records');
  await page.waitForSelector('#view .item, #view .empty');
  const st = await t.server.state();
  // f2 の日誌（R5）は、さくら保育園の先生には出ない
  const ids = await page.evaluate(() => Array.from(document.querySelectorAll('#view [data-id]')).map(x => x.getAttribute('data-id')));
  if (!ids.length) t.errors.push('[access] 記録の一覧が空');
  if (ids.indexOf(st.seed.R.R5) >= 0) t.errors.push('[access] ほかの園の記録（R5）が一覧に出ている');
  await t.shot(page, 'phone_records_smoke', { widths: [390, 360] });
  await ctx.close();
};
