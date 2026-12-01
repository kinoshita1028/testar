/**
 * AIに送るもの・声の入力の画面の確認 — 担当：WS-C（spec 6.5 AI sending）
 * openFrame('staff', 機器, { mode: 'strict' | 'sites', hash: '/make/diary' }) で、Apps Script・Google サイトと同じ iframe の中で開けます。
 * マイクは偽物の機器（--no-fake-media で止める）。t.media.grant(ctx) で許可。
 */
'use strict';
module.exports = async function (t) {
  const { ctx, page, frame } = await t.openFrame('staff', t.devices['iPhone 13'], { mode: 'strict', hash: '/make/diary' });
  await frame.waitForSelector('#mk-input', { timeout: 15000 });
  const env = await frame.evaluate(() => {
    let depth = 0, w = window;
    while (w !== w.parent && depth < 5) { depth++; w = w.parent; }
    const fp = document.featurePolicy || document.permissionsPolicy;
    return { depth, mic: fp && fp.allowsFeature ? fp.allowsFeature('microphone') : null };
  });
  if (env.depth !== 2) t.errors.push('[ai-send] Apps Script のまねの iframe が2重になっていない: ' + JSON.stringify(env));
  if (env.mic === true) t.errors.push('[ai-send] iframe の中でマイクが許可されている（本物の Apps Script ではない形）');
  await t.shot(page, 'phone_frame_strict_smoke', { widths: [390] });
  await ctx.close();
};
