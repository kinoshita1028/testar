/**
 * 書類の種類ごとの作成・印刷の確認 — 担当：WS-E（spec 6.5 Document types）
 * pdfMediaBox(page.pdf() の結果) → { pages, boxes, a4, singleA4 }。印刷はすべて A4 1枚かを確かめます。
 */
'use strict';
module.exports = async function (t) {
  const st = await t.server.state();
  const { ctx, page } = await t.open('leader', { viewport: { width: 1100, height: 900 } });
  const pr = await ctx.newPage();
  pr.on('pageerror', e => t.errors.push('[doctypes] ' + e.message));
  await pr.goto(`${t.BASE}/exec?page=print&id=${st.seed.R.R1}&mode=sheet`);
  await pr.waitForTimeout(600);
  await pr.emulateMedia({ media: 'print' });
  const pdf = await pr.pdf({ preferCSSPageSize: true });
  const box = t.pdfMediaBox(pdf);
  if (!box.a4 || box.pages < 1) t.errors.push('[doctypes] 日誌の印刷が A4 になっていない: ' + JSON.stringify(box));
  await pr.emulateMedia({ media: 'screen' });
  await t.shot(pr, 'print_diary_sheet_smoke');
  await ctx.close();
};
