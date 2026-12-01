/**
 * 画面の流れ（ホーム・書類をつくる・下書き・時間切れ）の確認 — 担当：WS-D（spec 6.5 Navigation / Drafts / Timeouts）
 * delayApi(page, 'records.save', 50000) で、その操作の返事を遅らせられます（元に戻す関数が返る）。
 */
'use strict';
module.exports = async function (t) {
  const { ctx, page } = await t.open('staff', t.devices['iPhone 13']);
  await t.noOverflow(page, 'phone_home_smoke', [390, 360]);
  await t.shot(page, 'phone_home_smoke', { widths: [360] });
  // 返事を遅らせる道具
  const undo = await t.delayApi(page, 'records.list', 1200);
  const ms = await page.evaluate(async () => { const s = Date.now(); await call('records.list', {}); return Date.now() - s; });
  await undo();
  if (ms < 1100) t.errors.push('[nav] delayApi で返事が遅くならない: ' + ms + 'ms');
  await ctx.close();
};
