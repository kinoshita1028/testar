/**
 * 確認（承認）の画面の確認 — 担当：WS-A（spec 6.5 Approval）
 * 始める前に、サーバーはお試しデータを入れた直後に戻っています。t の道具は dev/e2e.js の説明を見てください。
 *
 * 流れ
 *  1. 先生（スマホ）：AIで日誌 → 要確認の印・「確かめること」→ 提出 → 確かめのシート（phone_diary_check_gate）
 *     →「いまは分からない」（phone_gate_pending）→ 確かめた → ぜんぶ確かめた（phone_diary_checks_resolved）→ 提出できる
 *  2. 主任（タブレット）：確認待ちの一覧 → 確認中の項目を確かめて確認 →「次の書類へ」（tablet_review_next）
 *  3. 園長：主任が途中で確認したヒヤリハットの確認の流れ（tablet_review_route_strip）
 *  4. 先生：確認済みの日誌（tablet_approved_locked）。主任：直す理由がいる・2つの直し方（tablet_reopen_reason）
 *     → 自分で直す → 再確認待ち → 園長が見る「前に確認した版から変わったところ」（tablet_recheck_diff）
 *  5. 確認しているあいだに直された（CHANGED）・開いているあいだに確認された（REOPEN_REQUIRED）・ヒヤリハットの第一報
 *  6. 週案：計画の確認のあと、振り返りと「実際・変更」だけ書ける（phone_weekly_review_stage）
 *  7. 印刷（どれも A4 の1枚）：下書きの透かし・確認コード・再確認待ちの透かし・保護者向けの手紙（コードなし）・園の控え・確認した版
 *  8. 設定の「確認の流れ」「メール」・書式の確認の流れと振り返りで書く項目
 *  9. 不在のあいだの代理（tablet_away_delegate。away を保存する入口は WS-B の master.user awayOnly。ないときは飛ばす）
 */
'use strict';
module.exports = async function (t) {
  const phone = t.devices['iPhone 13'];
  const tablet = t.devices['iPad (gen 7)'];
  const st = await t.server.state();
  const R = st.seed.R;
  const err = (m) => t.errors.push('[approval] ' + m);
  const api = (page, action, p) => page.evaluate(([a, q]) => call(a, q), [action, p || {}]);
  const text = async (page, sel) => ((await page.locator(sel).first().textContent().catch(() => '')) || '').replace(/\s+/g, ' ');
  const toast = (page) => page.evaluate(() => { const x = document.getElementById('toast'); return x && !x.hidden ? x.textContent : ''; });
  const idle = (page) => t.waitIdle(page);
  const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  /** 印刷の画面を開いて、PDF が A4 の1枚かを確かめ、スクリーンショットを撮る */
  async function printShot(ctx, query, name, checks) {
    const pr = await ctx.newPage();
    pr.on('pageerror', e => err('[print] ' + e.message));
    await pr.setViewportSize({ width: 1100, height: 1000 });
    await pr.goto(`${t.BASE}/exec?page=print&${query}`);
    await pr.waitForSelector('#pages .sheet, #pages .page', { timeout: 10000 });
    await pr.waitForTimeout(500);
    const body = await pr.evaluate(() => document.body.innerText);
    const wm = await pr.evaluate(() => { const w = document.querySelector('.wm'); return w ? w.textContent : ''; });
    await pr.emulateMedia({ media: 'print' });
    const box = t.pdfMediaBox(await pr.pdf({ preferCSSPageSize: true }));
    if (!box.singleA4) err(`${name}: A4 の1枚になっていない ${JSON.stringify({ pages: box.pages, a4: box.a4 })}`);
    await pr.emulateMedia({ media: 'screen' });
    await t.shot(pr, name);
    if (checks) checks(body, wm);
    await pr.close();
  }

  /* ---------- 1. 先生：AIで日誌 → 提出の前の確かめ ---------- */
  let diaryId = '';
  {
    const { ctx, page } = await t.open('staff', phone);
    await t.nav(page, '/make/diary');
    await page.waitForSelector('#mk-input');
    await page.fill('#mk-input', '園庭で砂遊び。はなちゃんがスコップで山を作れた。欠席は1名。午睡はよく眠れた');
    await page.click('#mk-draft');
    await idle(page);
    await page.waitForSelector('.filled-ai');
    await page.waitForTimeout(500);
    // 要確認の印：オレンジの枠と「要確認」の札・見出しの「要確認 1か所」・「確かめること（2）」
    if (!(await page.locator('.fbox.mk-ring [data-key="attendance"]').count())) err('要確認の印のある項目にオレンジの枠がない');
    const chip = await text(page, '#rv-markchip');
    if (!/要確認 1か所/.test(chip)) err('見出しに「要確認 1か所」が出ない: ' + chip);
    const card = await text(page, '.rv-checks');
    if (!/確かめること（2）/.test(card) || !/『出欠』に「要確認」があります/.test(card) || !/AIからの確認：欠席の理由/.test(card)) err('「確かめること」のカードがちがう: ' + card.slice(0, 160));
    await page.click('#rv-markchip');
    await page.waitForTimeout(300);
    const focused = await page.evaluate(() => document.activeElement && document.activeElement.dataset.key);
    if (focused !== 'attendance') err('「要確認 1か所」を押しても、その項目へ行かない: ' + focused);
    // 提出する → 下書きとして保存 → 確かめのシート（このまま提出する、はない）
    await page.click('#ac-submit');
    await idle(page);
    await page.waitForSelector('.modal .gate-sheet', { timeout: 8000 });
    diaryId = await page.evaluate(() => E.rec.id);
    const sheet = await text(page, '.modal .gate-sheet');
    if (!/『出欠』に「要確認」が残っています/.test(sheet) || !/AIからの確認：欠席の理由/.test(sheet)) err('確かめのシートの文がちがう: ' + sheet.slice(0, 160));
    if (/このまま提出/.test(sheet)) err('確かめのシートに「このまま提出する」がある');
    if ((await page.locator('.modal .gate-sheet button').count()) !== 4) err('確かめのシートのボタンの数がちがう（この項目へ・いまは分からない・確かめた・閉じる）');
    if ((await api(page, 'records.get', { id: diaryId })).status !== 'draft') err('確かめが残っているのに提出された');
    await t.shot(page, 'phone_diary_check_gate', { widths: [390, 360] });
    // 「いまは分からない」→ 理由 →（確認中：受診結果待ち）
    await page.click('.modal .gate-sheet [data-pend]');
    await page.waitForSelector('#pr-in');
    await page.fill('#pr-in', '受診結果待ち');
    await t.shot(page, 'phone_gate_pending', { widths: [390, 360] });
    await page.click('#pr-ok');
    await idle(page);
    await page.waitForSelector('.modal .gate-sheet [data-done]', { timeout: 8000 });
    const att = await page.inputValue('[data-key="attendance"]');
    if (!/（確認中：受診結果待ち）/.test(att)) err('「いまは分からない」で（確認中：理由）にならない: ' + att);
    await page.click('.modal .gate-sheet [data-done]');
    await idle(page);
    await page.waitForTimeout(500);
    if (await page.locator('.modal .gate-sheet').count()) err('ぜんぶ確かめたのに、確かめのシートがまた出た');
    const card2 = await text(page, '.rv-checks');
    if (!/ぜんぶ確かめました/.test(card2) || !/確認中：『出欠』（受診結果待ち）/.test(card2) || !/先生 一郎/.test(card2)) err('確かめたあとのカードがちがう: ' + card2.slice(0, 200));
    if (!(await page.locator('.fbox.mk-pend [data-key="attendance"]').count())) err('確認中の項目に青い枠がない');
    await t.shot(page, 'phone_diary_checks_resolved', { widths: [390, 360] });
    await page.click('#ac-submit');
    await idle(page);
    await page.waitForSelector('.celebrate[role="dialog"]', { timeout: 6000 });
    const cel = await text(page, '.celebrate');
    if (!/確認する人：/.test(cel) || !/主任 美香さん/.test(cel)) err('提出のお祝いに確認する人の名前が出ない: ' + cel.slice(0, 120));
    await page.click('.celebrate button:has-text("とじる")');
    await page.waitForSelector('.chip.submitted');
    const st2 = await api(page, 'records.get', { id: diaryId });
    if (st2.status !== 'submitted' || !(st2.pending || []).length) err('確認中のまま提出できていない: ' + st2.status);
    await ctx.close();
  }

  /* ---------- 2. 主任：確認待ちの一覧 → 確認中の項目 → 確認 → 次の書類へ ---------- */
  {
    const { ctx, page } = await t.open('leader', tablet);
    await t.nav(page, '/review');
    await page.waitForSelector('.rv-row');
    const rows = await page.locator('.rv-row').count();
    const mine = await text(page, `.rv-row[data-id="${diaryId}"]`);
    if (!/今日提出/.test(mine) || !/要確認 0/.test(mine) || !/確認中 1/.test(mine) || !/確認待ち/.test(mine)) err('確認待ちの一覧の行に、提出の日・段・要確認・確認中が出ない: ' + mine.slice(0, 200));
    await t.shot(page, 'tablet_review_list_rows', { widths: [390, 360] });
    await page.locator(`.rv-row[data-id="${diaryId}"]`).click();
    await idle(page);
    await page.waitForSelector('#ap-ok');
    const panel = await text(page, '.rv-panel');
    if (!/確認中のまま提出された項目：出欠（受診結果待ち）/.test(panel)) err('確認する人の欄に、確認中の項目が出ない: ' + panel.slice(0, 120));
    // 確認中の項目があることを確かめないと、確認できない
    await page.click('#ap-ok');
    await page.waitForTimeout(300);
    if (!(await page.isVisible('#ap-err'))) err('確認中の項目のチェックなしで確認できてしまう');
    await page.check('#ap-ack');
    await page.click('#ap-ok');
    await idle(page);
    await page.waitForSelector('#rv-next', { timeout: 8000 });
    const nextText = await text(page, '#rv-next');
    if (nextText.indexOf('次の書類へ（のこり' + (rows - 1) + '件）') < 0) err('「次の書類へ（のこり n件）」の数がちがう: ' + nextText + ' / 一覧 ' + rows);
    const t1 = await toast(page);
    if (!/確認しました/.test(t1)) err('確認したお知らせが出ない: ' + t1);
    const done = await api(page, 'records.get', { id: diaryId });
    const ent = (done.timeline || []).filter(x => x.type === 'approve').pop();
    if (done.status !== 'approved' || !ent) err('確認されていない: ' + done.status);
    await t.shot(page, 'tablet_review_next', { widths: [390, 360] });
    await page.click('#rv-next');
    await idle(page);
    await page.waitForSelector('#mk-head .doc-head');
    if ((await page.evaluate(() => E.rec.id)) === diaryId) err('「次の書類へ」で次の記録が開かない');
    await ctx.close();
  }

  /* ---------- 3. 主任が途中で確認したヒヤリハット → 園長の画面の確認の流れ ---------- */
  {
    const L = await t.open('leader', tablet);
    const inc = (await api(L.page, 'records.review')).items.find(x => x.docType === 'incident');
    if (!inc) err('主任の確認待ちにヒヤリハットがない');
    else {
      await api(L.page, 'records.status', { id: inc.id, action: 'approve', version: inc.version, comment: '' });
      const D = await t.open('director', tablet);
      await t.nav(D.page, '/record/' + inc.id);
      await D.page.waitForSelector('.route-strip');
      const strip = await text(D.page, '.route-strip');
      if (!/提出/.test(strip) || !/主任 美香/.test(strip) || !/園長（まだ）/.test(strip) || !(await D.page.locator('.route-strip .rs.done .rs-mark').count())) err('確認の流れの表示がちがう: ' + strip);
      if (!(await D.page.isVisible('#ap-ok'))) err('園長に確認のボタンが出ない');
      await t.shot(D.page, 'tablet_review_route_strip', { widths: [390, 360] });
      await D.ctx.close();
    }
    await L.ctx.close();
  }

  /* ---------- 4. 確認済み（固定）・直す理由・2つの直し方・前に確認した版から変わったところ ---------- */
  let recheckId = '', approvedVersion = 0;
  {
    const S1 = await t.open('staff', tablet);
    await t.nav(S1.page, '/record/' + R.R1);
    await S1.page.waitForSelector('.rv-locked');
    const lock = await text(S1.page, '.rv-locked');
    if (!/確認済みの書類です（\d{2}\/\d{2} 主任 美香さん）。内容は固定されています。/.test(lock)) err('確認済みの書類のお知らせがちがう: ' + lock);
    if (!/確認コード [0-9A-F]{4}-[0-9A-F]{4}/.test(lock)) err('確認済みの書類に確認コードが出ない: ' + lock);
    if (!(await S1.page.locator('#mk-fields textarea[disabled]').count()) || await S1.page.locator('#mk-fields textarea:not([disabled])').count()) err('確認済みの書類の項目が書ける');
    if (!(await S1.page.isVisible('#ac-reopen'))) err('作った先生に「直す（確認をやり直す）」が出ない（日誌は作った人も直せる）');
    if (await S1.page.locator('#ac-save').count()) err('確認済みの書類に「保存」がある');
    await t.shot(S1.page, 'tablet_approved_locked', { widths: [390, 360] });
    await S1.page.click('#ac-reopen');
    await S1.page.waitForSelector('.reopen-sheet');
    const sheet = await text(S1.page, '.reopen-sheet');
    if (!/直すと確認印が外れて「下書き」に戻ります/.test(sheet)) err('作った人の「直す」の説明がちがう: ' + sheet.slice(0, 120));
    await S1.page.click('.modal [data-close]');
    await S1.ctx.close();

    // 主任（確認した人）：理由がいる。2つの直し方
    const L = await t.open('leader', tablet);
    await t.nav(L.page, '/record/' + R.R1);
    await L.page.click('#ac-reopen');
    await L.page.waitForSelector('.reopen-sheet [data-mode="self"]');
    if (!(await L.page.locator('.reopen-sheet [data-mode="return"]').count())) err('確認する人の「直す」に「作成した人に直してもらう」がない');
    await L.page.click('.reopen-sheet [data-mode="self"]');
    await L.page.waitForTimeout(200);
    if (!(await L.page.isVisible('#ro-err'))) err('理由なしで直せてしまう（理由を4文字以上で…が出ない）');
    if ((await api(L.page, 'records.get', { id: R.R1 })).status !== 'approved') err('理由なしで状態が変わった');
    await t.shot(L.page, 'tablet_reopen_reason', { widths: [390, 360] });
    await L.page.fill('#ro-reason', '欠席の人数のまちがい');
    await L.page.click('.reopen-sheet [data-mode="self"]');
    await idle(L.page);
    await L.page.waitForSelector('.chip.recheck');
    await L.page.fill('[data-key="attendance"]', '在籍12名／出席10名／欠席2名');
    await L.page.click('#ac-save');
    await idle(L.page);
    const t2 = await toast(L.page);
    if (!/提出中の書類を直しました/.test(t2)) err('再確認待ちの書類を直したお知らせが出ない: ' + t2);
    recheckId = R.R1;
    const rec = await api(L.page, 'records.get', { id: R.R1 });
    approvedVersion = rec.approvedVersion;
    if (rec.status !== 'recheck' || !rec.previous) err('自分で直すで再確認待ちにならない: ' + rec.status);
    // もう1件（主任が確認した先生の日誌）：作成した人に直してもらう（差し戻す）
    const other = (await api(L.page, 'records.list', { docType: 'diary', status: 'approved', limit: 50 })).items.find(x => x.id !== R.R1 && x.id !== diaryId && x.createdByName === '先生 一郎');
    if (!other) err('差し戻しで直す日誌が見つからない');
    else {
      await t.nav(L.page, '/record/' + other.id);
      await L.page.click('#ac-reopen');
      await L.page.waitForSelector('.reopen-sheet [data-mode="return"]');
      await L.page.fill('#ro-reason', '活動の内容を足してください');
      await L.page.click('.reopen-sheet [data-mode="return"]');
      await idle(L.page);
      await L.page.waitForSelector('.chip.returned');
      const ret = await text(L.page, '#mk-head .notice.danger');
      if (!/差し戻されました/.test(ret) || !/活動の内容を足してください/.test(ret)) err('作成した人に直してもらうで差し戻しにならない: ' + ret);
    }
    await L.ctx.close();

    // 園長：再確認待ち → 前に確認した版から変わったところ
    const D = await t.open('director', tablet);
    await t.nav(D.page, '/record/' + R.R1);
    await D.page.waitForSelector('.rv-diff');
    const diff = await text(D.page, '.rv-diff');
    if (diff.indexOf('前に確認した版（版' + approvedVersion + '）から変わったところ（1か所）') < 0 || !/訂正の理由：欠席の人数のまちがい/.test(diff) || !/出席10名/.test(diff)) err('前に確認した版から変わったところがちがう: ' + diff.slice(0, 200));
    await t.shot(D.page, 'tablet_recheck_diff', { widths: [390, 360] });
    await D.page.click('#rv-prev');
    await D.page.waitForSelector('.modal .rv-version');
    const prev = await text(D.page, '.modal');
    if (!/確認コード/.test(prev) || /出席10名/.test(prev)) err('前の版をぜんぶ見るの内容がちがう: ' + prev.slice(0, 160));
    await D.page.click('.modal [data-close]');
    await D.ctx.close();
  }

  /* ---------- 5. 確認しているあいだに直された・開いているあいだに確認された・第一報 ---------- */
  {
    const S1 = await t.open('staff', phone);
    const L = await t.open('leader', tablet);
    const waiting = (await api(L.page, 'records.review')).items.filter(x => x.docType === 'diary' && !x.recheck);
    if (waiting.length < 2) err('確認待ちの日誌が足りない: ' + waiting.length);
    else {
      const a = waiting[0], b = waiting[1];
      // 主任が開いているあいだに、先生が直す →「この内容で確認しました」は CHANGED（直された項目に色）
      await t.nav(L.page, '/record/' + a.id);
      await L.page.waitForSelector('#ap-ok');
      const cur = await api(S1.page, 'records.get', { id: a.id });
      await api(S1.page, 'records.save', { id: a.id, docType: 'diary', baseVersion: cur.version, content: Object.assign({}, cur.content, { reflection: '先生があとから直した反省' }) });
      await L.page.click('#ap-ok');
      await idle(L.page);
      await L.page.waitForSelector('#rv-hl-note', { timeout: 8000 });
      if (!(await L.page.locator('.fbox.rv-hl[data-fbox="reflection"]').count())) err('直された項目に色がつかない');
      if ((await api(L.page, 'records.get', { id: a.id })).status === 'approved') err('直されたのに確認された（開いた版でない）');
      await t.shot(L.page, 'tablet_changed_highlight', { widths: [390] });

      // 先生が書いているあいだに、主任が確認した → 先生の保存は「開いているあいだに確認されました」（書いた文は残る）
      await t.nav(S1.page, '/record/' + b.id);
      await S1.page.waitForSelector('[data-key="reflection"]');
      await S1.page.fill('[data-key="reflection"]', '書いているあいだの文（消えてはいけない）');
      const bv = await api(L.page, 'records.get', { id: b.id });
      await api(L.page, 'records.status', { id: b.id, action: 'approve', version: bv.version, comment: '' });
      await S1.page.click('#ac-save');
      await idle(S1.page);
      await S1.page.waitForSelector('.reopen-sheet', { timeout: 8000 });
      const m = await text(S1.page, '.modal');
      if (!/開いているあいだに 主任 美香さんが確認しました。直すと確認印が外れ、もう一度確認が必要になります。/.test(m)) err('開いているあいだに確認されたときの文がちがう: ' + m.slice(0, 160));
      if (!/書いているあいだの文/.test(await S1.page.inputValue('[data-key="reflection"]'))) err('開いているあいだに確認されたとき、書いた文が消えた');
      await t.shot(S1.page, 'phone_approved_while_editing', { widths: [390, 360] });
      await S1.page.fill('#ro-reason', '反省を書き足すため');
      await S1.page.click('.reopen-sheet [data-mode]');
      await idle(S1.page);
      await S1.page.waitForTimeout(600);
      const after = await api(S1.page, 'records.get', { id: b.id });
      if (after.status !== 'draft' || !/書いているあいだの文/.test(after.content.reflection)) err('直す理由を書いたあと、書いた文で保存されていない: ' + after.status + ' ' + after.content.reflection);
    }
    // ヒヤリハット：受診が必要なけがの第一報（最初の保存で、園長・主任にメール）
    const before = (await t.server.state()).mails.length;
    await t.nav(S1.page, '/make/incident');
    await S1.page.waitForSelector('[data-key="level"]');
    await S1.page.selectOption('[data-key="level"]', '受診が必要なけが');
    await S1.page.selectOption('[data-key="place"]', { index: 1 });
    await S1.page.click('#ac-save');
    await idle(S1.page);
    await S1.page.waitForTimeout(300);
    const t3 = await toast(S1.page);
    if (!/園長・主任にメールで第一報を送りました。口頭でもすぐ伝えてください。/.test(t3)) err('第一報のお知らせが出ない: ' + t3);
    const mails = (await t.server.state()).mails.slice(before);
    if (!mails.length || !mails.every(x => /第一報/.test(x.subject))) err('第一報のメールが送られていない: ' + JSON.stringify(mails.map(x => x.subject)));
    if (!(await S1.page.isVisible('#rv-alert'))) err('ヒヤリハットの下書きに「園長・主任に知らせる（第一報）」がない');
    await t.shot(S1.page, 'phone_incident_first_report', { widths: [390, 360] });
    await S1.ctx.close();
    await L.ctx.close();
  }

  /* ---------- 6. 週案：計画の確認のあと（振り返りと「実際・変更」だけ書ける） ---------- */
  {
    const S1 = await t.open('staff', phone);
    try { await api(S1.page, 'records.status', { id: R.R6, action: 'submit' }); } catch (e) { err('週案の計画を提出できない: ' + (e && e.message)); }
    const L = await t.open('leader', tablet);
    const lv = await api(L.page, 'records.get', { id: R.R6 });
    await api(L.page, 'records.status', { id: R.R6, action: 'approve', version: lv.version, comment: '' });
    await L.ctx.close();
    await t.nav(S1.page, '/record/' + R.R6);
    await S1.page.waitForSelector('.stage-chip');
    const chips = await text(S1.page, '.rv-top');
    if (!/計画：確認済み/.test(chips) || !/振り返り：下書き/.test(chips)) err('週案の「計画：確認済み」「振り返り：下書き」の札がない: ' + chips.slice(0, 120));
    if (!(await S1.page.locator('[data-key="aim"][disabled]').count())) err('計画の確認のあと、ねらいが書けてしまう');
    const actual = S1.page.locator('[data-table="days"] tbody tr').nth(2).locator('[data-col="actual"]');
    if (!(await actual.count()) || await actual.isDisabled()) err('計画の確認のあと、「実際・変更」の列が書けない');
    else await actual.fill('雨のため室内で製作に変更');
    if (!/雨や体調で変えたことは/.test(await text(S1.page, '#mk-fields'))) err('「実際・変更」の説明が出ない');
    if (!/週の終わりに：評価・反省を書いて『振り返りを提出する』/.test(await text(S1.page, '#mk-head'))) err('週の終わりのカードがない');
    if (!/振り返りを提出する/.test(await text(S1.page, '#ac-submit'))) err('「振り返りを提出する」のボタンがない');
    await S1.page.click('#ac-save');
    await idle(S1.page);
    const after = await api(S1.page, 'records.get', { id: R.R6 });
    if (after.stage !== 'review' || !((after.stamps.rows || [])[0] || {}).done) err('「実際・変更」だけ書いたのに、計画の確認印が外れた: ' + after.stage);
    await S1.page.waitForTimeout(400);
    await t.shot(S1.page, 'phone_weekly_review_stage', { widths: [390, 360] });
    await S1.ctx.close();
  }

  /* ---------- 7. 印刷（どれも A4 の1枚） ---------- */
  {
    const { ctx, page } = await t.open('director', { viewport: { width: 1100, height: 900 } });
    const today = await page.evaluate(() => todayIso());
    const S1 = await t.open('staff', phone);
    // 下書きの日誌：透かし「下書き」・まだ確認されていない書類です・要確認の色と画面だけの知らせ
    const draft = await api(S1.page, 'records.save', { docType: 'diary', facilityId: st.seed.f1, classId: st.seed.usagi, content: { date: addDays(today, -1), weather: '晴れ', attendance: '在籍12名／出席12名', activities: '園庭あそび（要確認：時間）', children: 'みんなで鬼ごっこ。（確認中：受診結果待ち）', support: '見守った', health: '特になし', reflection: 'よく遊んだ' } });
    await printShot(ctx, `id=${draft.id}&mode=sheet`, 'print_diary_sheet_draft_watermark', (body, wm) => {
      if (wm !== '下書き' || !/まだ確認されていない書類です/.test(body)) err('下書きの印刷に透かし・「まだ確認されていない書類です」がない: ' + wm);
      if (!/要確認が残っています/.test(body)) err('印刷の画面に「要確認が残っています」が出ない');
    });
    // 確認済みの日誌：版・確認コード、透かしなし
    const finalDiary = (await api(page, 'records.list', { docType: 'diary', status: 'approved', limit: 50 })).items.find(x => x.stamps && x.stamps.final);
    if (!finalDiary) err('確認済みの日誌がない');
    else await printShot(ctx, `id=${finalDiary.id}&mode=sheet`, 'print_diary_sheet_final_code', (body, wm) => {
      if (!/版\d+・確認コード [0-9A-F]{4}-[0-9A-F]{4}/.test(body)) err('確認済みの印刷に「版・確認コード」がない');
      if (wm) err('確認済みの印刷に透かしがある: ' + wm);
    });
    // 再確認待ち：透かし「確認前」／確認した版：帯「いまの版は訂正中」と確認コード
    await printShot(ctx, `id=${recheckId}&mode=sheet`, 'print_recheck_watermark', (body, wm) => {
      if (wm !== '確認前' || /確認コード/.test(body)) err('再確認待ちの印刷に「確認前」の透かしがない、または確認コードが出ている');
    });
    await printShot(ctx, `id=${recheckId}&mode=sheet&version=${approvedVersion}`, 'print_approved_version_during_recheck', (body) => {
      if (body.indexOf('版' + approvedVersion + '（確認済み）・いまの版は訂正中') < 0 || !/確認コード/.test(body)) err('確認した版の印刷に帯・確認コードがない');
    });
    // 保護者向けのお知らせ（園長の確認）：手紙の形は確認印・確認コードなし。園の控えはあり
    const notice = await api(S1.page, 'records.save', { docType: 'notice', facilityId: st.seed.f1, content: { date: today, audience: '保護者の皆さま', subject: '芋ほり遠足のお知らせ', body: '来週金曜日に芋ほり遠足に行きます。汚れてもよい服でお越しください。', contact: '園まで' } });
    await api(S1.page, 'records.status', { id: notice.id, action: 'submit' });
    const nv = await api(page, 'records.get', { id: notice.id });
    await api(page, 'records.status', { id: notice.id, action: 'approve', version: nv.version, comment: '' });
    await printShot(ctx, `id=${notice.id}&mode=sheet`, 'print_notice_letter_final', (body, wm) => {
      if (/確認コード/.test(body) || wm) err('保護者向けの手紙に確認コードか透かしが出ている');
      if (!/芋ほり遠足/.test(body)) err('保護者向けの手紙の内容が出ない');
    });
    await printShot(ctx, `id=${notice.id}&mode=archive`, 'print_notice_archive', (body) => {
      if (!/園の控え（確認印つき）/.test(body) || !/確認コード [0-9A-F]{4}-[0-9A-F]{4}/.test(body)) err('園の控えに確認印・確認コードがない');
    });
    await S1.ctx.close();
    await ctx.close();
  }

  /* ---------- 8. 設定の「確認の流れ」「メール」・書式の確認の流れと振り返りで書く項目 ---------- */
  {
    const { ctx, page } = await t.open('admin', { viewport: { width: 1280, height: 900 } });
    await t.nav(page, '/settings');
    await page.waitForSelector('#st-route');
    const card = await text(page, '#st-route');
    if (!/確認する人がいない園・書類/.test(card) || !/ひまわりこども園/.test(card)) err('確認の流れのカードに、確認する人がいない園が出ない: ' + card.slice(0, 200));
    if (await page.locator('#st-flow').count()) err('使わなくなった「確認の完了」（approveFlow）がまだある');
    await page.selectOption('#st-route [data-route="diary"]', 'both');
    await page.click('#st-route-save');
    await idle(page);
    await page.waitForSelector('#st-route');
    if ((await page.inputValue('#st-route [data-route="diary"]')) !== 'both') err('確認の流れが保存されない');
    await page.click('#st-route-reset');
    if ((await page.inputValue('#st-route [data-route="diary"]')) !== 'any') err('おすすめに戻すで日誌が「どちらか」に戻らない');
    if ((await page.inputValue('#st-route [data-route="incident"]')) !== 'director') err('おすすめに戻すでヒヤリハットが「園長」にならない');
    await page.click('#st-route-save');
    await idle(page);
    await page.waitForSelector('#st-route');
    await page.locator('#st-route').scrollIntoViewIfNeeded();
    await t.shot(page, 'pc_settings_approval_route', { widths: [390, 360] });
    const mail = await text(page, '#st-mail');
    if (!/今日あと \d+通 送れます/.test(mail) || !/差し戻したら、作成した人に知らせる/.test(mail)) err('メールのカードがちがう: ' + mail.slice(0, 160));
    // 書式：独自の書式の確認の流れ・週案の振り返りで書く項目
    const custom = await api(page, 'templates.save', { template: { docType: 'custom', facilityId: st.seed.f1, name: '保健日誌', fields: [{ key: 'subject', label: '件名', type: 'text', required: true }, { key: 'body', label: '内容', type: 'textarea' }], print: {} } });
    await t.nav(page, '/template/' + custom.id);
    await page.waitForSelector('#te-route');
    await page.selectOption('#te-route', 'director');
    await page.click('#te-save');
    await idle(page);
    if ((await api(page, 'templates.get', { id: custom.id })).route !== 'director') err('書式の確認の流れが保存されない');
    await t.shot(page, 'pc_template_route', { widths: [390] });
    const weekly = await api(page, 'templates.duplicate', { id: 'builtin-weekly', facilityId: st.seed.f1 }).catch(() => null);
    if (!weekly || !weekly.id) err('週案の書式を複製できない');
    else {
      await t.nav(page, '/template/' + weekly.id);
      await page.waitForSelector('.field-list');
      const note = await text(page, '#te-body');
      if (!/振り返りで書く項目/.test(note) || !/評価・反省/.test(note) || !/実際・変更/.test(note)) err('週案の書式に「振り返りで書く項目」が出ない: ' + note.slice(0, 160));
      await t.shot(page, 'pc_template_review_fields', { widths: [390] });
    }
    await ctx.close();
  }

  /* ---------- 9. 不在のあいだの代理（園長 → 主任）。away を保存する入口（WS-B の master.user awayOnly）があるときだけ ---------- */
  {
    const D = await t.open('director', tablet);
    const today = await D.page.evaluate(() => todayIso());
    let res = null;
    try { res = await api(D.page, 'master.user', { awayOnly: true, item: { email: t.U.director, away: [{ to: t.U.leader, from: today, until: today, reason: '研修' }] } }); } catch (e) { res = null; }
    await D.ctx.close();
    if (!res || !Array.isArray(res.away)) {
      console.log('（tablet_away_delegate：不在のあいだ確認を任せる入口（master.user awayOnly）がまだないので飛ばします）');
    } else {
      const S1 = await t.open('staff', phone);
      const n = await api(S1.page, 'records.save', { docType: 'notice', facilityId: st.seed.f1, content: { date: today, audience: '保護者の皆さま', subject: '園だより配布のお知らせ', body: '今月の園だよりを配ります。', contact: '園まで' } });
      await api(S1.page, 'records.status', { id: n.id, action: 'submit' });
      await S1.ctx.close();
      const L = await t.open('leader', tablet);
      await t.nav(L.page, '/record/' + n.id);
      await L.page.waitForSelector('#ap-ok');
      await L.page.click('#ap-ok');
      await idle(L.page);
      await L.page.waitForSelector('.chip.approved');
      const stamps = await text(L.page, '.stamp-row');
      if (!/園長代理/.test(stamps)) err('代わりに確認した印に「園長代理」が出ない: ' + stamps);
      await t.shot(L.page, 'tablet_away_delegate', { widths: [390, 360] });
      await L.ctx.close();
    }
  }
};
