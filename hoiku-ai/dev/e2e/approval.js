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
 *  9. 不在のあいだの代理（tablet_away_delegate）：園長が WS-B の「クラス・職員」→「不在のあいだ確認を任せる」で主任に任せて保存
 *     → 主任が代わりに確認すると印は「園長代理」。ホームの「…が園長の確認を代わりにします」
 * 10. ホーム：直された書類（phone_home_edited → 一覧）・管理者の「アプリの外で内容が変わった書類」・クラスと職員の「確認する人がいない書類があります」
 * 11. 確認の流れを途中で変えた：前の流れの段の確認は数えない（phone_route_changed・phone_route_changed_creator）、
 *     今の流れの段がもうそろっている確認待ちは「確認済みにする」（tablet_route_ready）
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
    if (!/確認中のまま提出できます/.test(card2)) err('提出の前の確認中の見出しがちがう: ' + card2.slice(0, 200));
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
    // 提出したあとの作った人には、提出の案内ではなく「伝わっています」（見直し1・G3）
    const head2 = await text(page, '.rv-checks .rv-pend-head');
    if (!/確認中の項目は、確認する人に伝わっています/.test(head2) || /提出できます/.test(head2)) err('提出したあとの確認中の見出し: ' + head2);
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
    // 行が描かれてから撮る（読みこみ・動きの途中で撮ると、件数だけで行が写らないことがある）
    await page.waitForFunction(() => {
      const rows = Array.from(document.querySelectorAll('.rv-row'));
      return rows.length > 0 && document.getElementById('overlay').hidden && rows.every(x => x.getBoundingClientRect().height > 40 && getComputedStyle(x).opacity === '1' && getComputedStyle(x).visibility === 'visible');
    }, null, { timeout: 8000 }).catch(() => err('確認待ちの一覧の行が見えるようにならない'));
    await page.waitForTimeout(400);
    await t.shot(page, 'tablet_review_list_rows', { widths: [390, 360] });
    await page.locator(`.rv-row[data-id="${diaryId}"]`).click();
    await idle(page);
    await page.waitForSelector('#ap-ok');
    // 確認する人の欄は内容のあと（読む前に確認のボタンが出ない）。下のボタンの「確認する」でそこへ
    const order = await page.evaluate(() => {
      const f = document.getElementById('mk-fields'), p = document.getElementById('rv-panel-box');
      return f && p ? ((f.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING) ? 'after' : 'before') : 'none';
    });
    if (order !== 'after') err('確認する人の欄が内容のあとにない: ' + order);
    if (await page.locator('#mk-head #ap-ok').count()) err('見出しの中に確認のボタンがある');
    if (!(await page.isVisible('#ac-approve'))) err('下のボタンに「確認する」がない');
    const panel = await text(page, '.rv-panel');
    if (!/確認中のまま提出された項目：出欠（受診結果待ち）/.test(panel)) err('確認する人の欄に、確認中の項目が出ない: ' + panel.slice(0, 120));
    // 確認する人の「確かめること」のカードにも、書く人への「提出できます」を出さない（見直し1・G3）
    const headL = await text(page, '.rv-checks .rv-pend-head');
    if (!/確認中のまま提出された項目です/.test(headL) || /提出できます/.test(headL)) err('確認する人のカードの確認中の見出し: ' + headL);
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
      // スマホ：はじめの画面に確認のボタン（この内容で確認しました）は出ない。下の「確認する」で確認する人の欄へ
      const P = await t.open('director', phone);
      await t.nav(P.page, '/record/' + inc.id);
      await P.page.waitForSelector('#ac-approve');
      const firstView = await P.page.evaluate(() => { const b = document.getElementById('ap-ok'); return b ? b.getBoundingClientRect().top < window.innerHeight : false; });
      if (firstView) err('スマホのはじめの画面に「この内容で確認しました」が出ている（内容を読む前）');
      await P.page.click('#ac-approve');
      await P.page.waitForTimeout(700);
      // コメントの欄と「この内容で確認しました」が、上の帯・下のボタンの帯に隠れずに見えている（その場所でいちばん上にある）
      const inView = await P.page.evaluate(() => ['ap-comment', 'ap-ok'].every(id => {
        const b = document.getElementById(id), r = b ? b.getBoundingClientRect() : null;
        if (!r || r.bottom <= 0 || r.top >= window.innerHeight) return false;
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 20));
        return !!hit && (hit === b || b.contains(hit));
      }));
      if (!inView) err('「確認する」を押しても確認する人の欄へ移らない');
      await t.shot(P.page, 'phone_approve_panel_below', { widths: [390, 360] });
      await P.ctx.close();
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
    // 見直し3・G1：再確認待ちの書類は「再確認待ちの書類を直しました」（前は「提出中の書類を直しました」と出ていた）
    if (!/再確認待ちの書類を直しました/.test(t2) || /提出中の書類/.test(t2)) err('再確認待ちの書類を直したお知らせが出ない: ' + t2);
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
      // 主任が開いているあいだに、先生が直す →「差し戻す」も「この内容で確認しました」も CHANGED（直された項目に色）。
      // 書いた差し戻しの理由は、画面をかき直しても消えない
      await t.nav(L.page, '/record/' + a.id);
      await L.page.waitForSelector('#ap-ok');
      const cur = await api(S1.page, 'records.get', { id: a.id });
      await api(S1.page, 'records.save', { id: a.id, docType: 'diary', baseVersion: cur.version, content: Object.assign({}, cur.content, { reflection: '先生があとから直した反省' }) });
      await L.page.fill('#ap-comment', '健康の欄を足してください（消えないコメント）');
      await L.page.click('#ap-ret');
      await idle(L.page);
      await L.page.waitForSelector('#rv-hl-note', { timeout: 8000 });
      if ((await L.page.inputValue('#ap-comment')) !== '健康の欄を足してください（消えないコメント）') err('内容が直されたとき、書いた差し戻しの理由が消えた');
      if ((await api(L.page, 'records.get', { id: a.id })).status !== 'submitted') err('直されたのに差し戻された（開いた版でない）');
      if (!(await L.page.locator('.fbox.rv-hl[data-fbox="reflection"]').count())) err('直された項目に色がつかない');
      await t.shot(L.page, 'tablet_changed_highlight', { widths: [390] });
      // 先生がもう一度直した → 「この内容で確認しました」も CHANGED（確認されない）
      const cur2 = await api(S1.page, 'records.get', { id: a.id });
      await api(S1.page, 'records.save', { id: a.id, docType: 'diary', baseVersion: cur2.version, content: Object.assign({}, cur2.content, { reflection: '先生がもう一度直した反省' }) });
      await L.page.click('#ap-ok');
      await idle(L.page);
      await L.page.waitForSelector('#rv-hl-note', { timeout: 8000 });
      if ((await api(L.page, 'records.get', { id: a.id })).status === 'approved') err('直されたのに確認された（開いた版でない）');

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

      // 先生が書いているあいだに、主任が内容も直して確認した（修正して確認）→ 文に「内容も直しています」。
      // 直す理由を書いて保存すると、先生の内容は別保存になり、主任の直しは上書きされない（見直し1・G4）
      await t.nav(S1.page, '/record/' + a.id);
      await S1.page.waitForSelector('[data-key="health"]');
      await S1.page.fill('[data-key="health"]', '先生が書いた健康の欄（別保存に残る）');
      const av = await api(L.page, 'records.get', { id: a.id });
      const led = await api(L.page, 'records.save', { id: a.id, docType: 'diary', baseVersion: av.version, content: Object.assign({}, av.content, { children: '【主任が訂正】子どもの姿' }) });
      await api(L.page, 'records.status', { id: a.id, action: 'approve', version: led.version, comment: '' });
      await S1.page.click('#ac-save');
      await idle(S1.page);
      await S1.page.waitForSelector('.reopen-sheet', { timeout: 8000 });
      const m2 = await text(S1.page, '.modal');
      if (!/開いているあいだに 主任 美香さんが内容も直して確認しました。直すと確認印が外れ/.test(m2) || !/「別保存」になり/.test(m2)) err('内容も直して確認されたときの文がちがう: ' + m2.slice(0, 220));
      await t.shot(S1.page, 'phone_approved_edited_while_editing', { widths: [390, 360] });
      await S1.page.fill('#ro-reason', '健康の欄を書き足すため');
      await S1.page.click('.reopen-sheet [data-mode]');
      await idle(S1.page);
      // 別保存のお知らせ（見くらべる・元の記録・別保存）が出る
      try { await S1.page.waitForSelector('.modal [data-cf="copy"]', { timeout: 8000 }); } catch (e) { err('内容も直して確認されたあとの保存で、別保存のお知らせが出ない'); }
      await t.shot(S1.page, 'phone_approved_edited_copy', { widths: [390] });
      if (await S1.page.locator('.modal [data-cf="copy"]').count()) { await S1.page.click('.modal [data-cf="copy"]'); await idle(S1.page); }
      const orig = await api(S1.page, 'records.get', { id: a.id });
      if (!/主任が訂正/.test(orig.content.children)) err('開いているあいだに主任が直した内容が、先生の保存で消えた: ' + orig.content.children);
      if (/先生が書いた健康の欄/.test(orig.content.health || '')) err('主任が直した記録に、先生の古い画面の内容がそのまま入った（別保存にならない）');
      const copies = (await api(S1.page, 'records.list', { docType: 'diary' })).items.filter(x => x.conflictOf === a.id);
      if (!copies.length) err('先生の内容の別保存ができていない');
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
    // 開いているあいだに主任が保存していた → 「受診が必要なけが」の保存は別保存。それでも第一報は送り、別保存のお知らせの上に知らせる
    {
      const today = await S1.page.evaluate(() => todayIso());
      const inc = await api(S1.page, 'records.save', { docType: 'incident', facilityId: st.seed.f1, classId: st.seed.usagi, content: { occurredAt: today + 'T09:40', level: '軽いけが（園内で手当て）', situation: '園庭で転んだ' } });
      await t.nav(S1.page, '/record/' + inc.id);
      await S1.page.waitForSelector('[data-key="level"]');
      const lv = await api(L.page, 'records.get', { id: inc.id });
      await api(L.page, 'records.save', { id: inc.id, docType: 'incident', baseVersion: lv.version, content: Object.assign({}, lv.content, { response: '主任が先に書いた手当て' }) });
      const m0 = (await t.server.state()).mails.length;
      await S1.page.selectOption('[data-key="level"]', '受診が必要なけが');
      await S1.page.click('#ac-save');
      await idle(S1.page);
      await S1.page.waitForTimeout(500);
      if (!/ほかの人が先に保存していました/.test(await text(S1.page, '.modal'))) err('別保存のお知らせが出ない');
      const tc = await toast(S1.page);
      if (!/第一報を送りました/.test(tc)) err('別保存になったとき、第一報のお知らせが出ない: ' + tc);
      const mc = (await t.server.state()).mails.slice(m0);
      if (!mc.length || !mc.every(x => /^【至急】受診が必要なけがの第一報/.test(x.subject))) err('別保存になったとき【至急】の第一報が送られない: ' + JSON.stringify(mc.map(x => x.subject)));
      await S1.page.keyboard.press('Escape');
    }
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
    // 週のはじめ：振り返りの空欄は「週の終わりに」のお知らせで伝え、赤い「確かめること」には出さない
    if (/評価・反省[^』]*』がまだ書かれていません/.test(await text(S1.page, '#rv-checks'))) err('計画の確認のすぐあとに、振り返りの空欄が「確かめること」に出た');
    // スマホ：「計画は確認済みです」の文は横いっぱい（ひよこで細くならない）
    const ratio = await S1.page.evaluate(() => { const n = document.querySelector('.rv-plannote'); const d = n && n.querySelector(':scope > div'); return n && d ? d.getBoundingClientRect().width / n.getBoundingClientRect().width : 0; });
    if (ratio < 0.74) err('「計画は確認済みです」の文が細い（' + Math.round(ratio * 100) + '%）');
    await t.shot(S1.page, 'phone_weekly_review_stage', { widths: [390, 360] });
    // 『振り返りを提出する』を押すと、評価・反省がまだのことを知らせ、「確かめること」にも出す
    await S1.page.click('#ac-submit');
    await S1.page.waitForSelector('.gate-sheet', { timeout: 8000 }).catch(() => err('振り返りを提出するで、確かめのシートが出ない'));
    if (!/評価・反省/.test(await text(S1.page, '.gate-sheet'))) err('確かめのシートに評価・反省がない');
    await S1.page.keyboard.press('Escape');
    await S1.page.waitForTimeout(300);
    if (!/評価・反省[^』]*』がまだ書かれていません/.test(await text(S1.page, '#rv-checks'))) err('『振り返りを提出する』のあと、評価・反省が「確かめること」に出ない');
    // 見直し3・G1：開いたときにもう計画が確認済みだった週案で、計画の部分（ねらい）を変えて保存した（画面の鍵を外したつもりで試す）：
    // 「開いているあいだに確認されました」とは言わず、計画が確認済みであることと「計画を直す」を出す
    await S1.page.evaluate(() => { const a = document.querySelector('[data-key="aim"]'); if (a) a.disabled = false; });
    await S1.page.fill('[data-key="aim"]', 'ねらいを変えた（計画の部分）');
    await S1.page.click('#ac-save');
    await S1.page.waitForSelector('.modal:has-text("計画")', { timeout: 8000 }).catch(() => err('計画の部分を変えて保存しても、何も聞かれない'));
    const pm = await text(S1.page, '.modal');
    if (/開いているあいだに/.test(pm) || !/計画は確認済みです/.test(pm) || !/計画は .*確認済みです。ねらい・内容など計画の部分/.test(pm)) err('開く前に確認された計画なのに「開いているあいだに確認されました」と出る: ' + pm.slice(0, 200));
    if (await S1.page.locator('.modal .reopen-sheet').count() && !(await S1.page.locator('.modal .reopen-sheet [data-mode]:has-text("計画を直す")').count())) err('計画が確認済みのときのボタンが「計画を直す」になっていない');
    await t.shot(S1.page, 'phone_weekly_plan_change_asked', { widths: [390, 360] });
    await S1.page.locator('.modal button:has-text("やめる"), .modal button:has-text("とじる")').last().click();
    await S1.page.waitForTimeout(300);
    if ((await api(S1.page, 'records.get', { id: R.R6 })).content.aim === 'ねらいを変えた（計画の部分）') err('やめたのに計画の部分が保存された');
    await S1.ctx.close();
  }

  /* ---------- 6b. 保存していない直しがあるとき：確認・取り消し・計画を直すで、直した文をなくさない・古い版に印を押さない ---------- */
  {
    const S1 = await t.open('staff', phone);
    const today = await S1.page.evaluate(() => todayIso());
    const mk = (date, extra) => api(S1.page, 'records.save', Object.assign({ docType: 'diary', facilityId: st.seed.f1, classId: st.seed.usagi, submit: true, content: { date, weather: '晴れ', attendance: '在籍12名／欠席2名', aim: 'ねらい', activities: '活動', children: '砂場で山を作った', support: '見守った', health: '特になし', reflection: 'よく遊んだ' } }, extra || {}));
    const a = await mk(addDays(today, -40));
    const L = await t.open('leader', tablet);
    await t.nav(L.page, '/record/' + a.id);
    await L.page.waitForSelector('#ap-ok');
    // 主任が欠席の人数を直して、保存せずに「この内容で確認しました」→ 聞かれる（保存して確認／直したところを消す／やめる）
    await L.page.fill('[data-key="attendance"]', '在籍12名／欠席3名（主任が直した）');
    await L.page.click('#ac-approve');
    await L.page.waitForTimeout(300);
    await L.page.click('#ap-ok');
    await L.page.waitForSelector('.modal .dirty-choice', { timeout: 6000 });
    const dc = await text(L.page, '.modal');
    if (!/直したところが、まだ保存されていません/.test(dc) || !/修正して確認/.test(dc)) err('保存していない直しのときの文がちがう: ' + dc.slice(0, 160));
    if ((await api(L.page, 'records.get', { id: a.id })).status !== 'submitted') err('聞く前に確認された');
    await t.shot(L.page, 'tablet_approve_unsaved_edit', { widths: [390, 360] });
    // やめる → 何も起きない（直した文は画面に残る）
    await L.page.click('.modal .dirty-choice [data-close]');
    await L.page.waitForTimeout(200);
    if (!/欠席3名/.test(await L.page.inputValue('[data-key="attendance"]'))) err('「やめる」で直した文が消えた');
    // 保存して確認 → 直した版に「修正して確認」
    await L.page.click('#ap-ok');
    await L.page.waitForSelector('.modal .dirty-choice #dc-save', { timeout: 6000 });
    await L.page.click('.modal .dirty-choice #dc-save');
    await idle(L.page);
    await L.page.waitForSelector('.chip.approved', { timeout: 8000 });
    const done = await api(L.page, 'records.get', { id: a.id });
    if (done.status !== 'approved' || !/欠席3名/.test(done.content.attendance)) err('保存して確認したのに、直した内容で確認されていない: ' + done.status + ' ' + done.content.attendance);
    if (!((done.stamps.items || [])[0] || {}).edited) err('直して確認したのに「修正して確認」にならない');
    if (!/欠席3名/.test(await L.page.inputValue('[data-key="attendance"]').catch(() => '') || await text(L.page, '#mk-fields'))) err('確認したあと、画面の直した文が消えた');
    // 先生が開くと「直された」のお知らせが消える（10. のホームの数に入れないため）
    if (!(await api(S1.page, 'records.get', { id: a.id })).editedByApprover) err('直して確認したのに、作った先生に「直された」が出ない');
    // 差し戻しで「直したところを消す」：保存されている版で差し戻し、直した文は消える（はっきり選んだときだけ）
    const b = await mk(addDays(today, -41));
    await t.nav(L.page, '/record/' + b.id);
    await L.page.waitForSelector('#ap-ret');
    await L.page.fill('[data-key="children"]', '主任のメモ（保存しない）');
    await L.page.fill('#ap-comment', '健康の欄を足してください');
    await L.page.click('#ap-ret');
    await L.page.waitForSelector('.modal .dirty-choice #dc-discard', { timeout: 6000 });
    await L.page.click('.modal .dirty-choice #dc-discard');
    await idle(L.page);
    const rb = await api(L.page, 'records.get', { id: b.id });
    if (rb.status !== 'returned' || /主任のメモ/.test(rb.content.children)) err('「直したところを消す」で差し戻せない: ' + rb.status);
    await L.ctx.close();
    // 先生：提出中の書類を直して、保存せずに「提出を取り消す」→ 直した文を保存してから下書きに
    const c = await mk(addDays(today, -42));
    await t.nav(S1.page, '/record/' + c.id);
    await S1.page.waitForSelector('#ac-withdraw');
    await S1.page.fill('[data-key="reflection"]', '取り消す前に書き足した反省');
    await S1.page.click('#ac-withdraw');
    await idle(S1.page);
    await S1.page.waitForTimeout(300);
    const rc = await api(S1.page, 'records.get', { id: c.id });
    if (rc.status !== 'draft' || !/取り消す前に書き足した反省/.test(rc.content.reflection)) err('提出を取り消すとき、書き足した文が保存されていない: ' + rc.status + ' ' + rc.content.reflection);
    if (!/取り消す前に書き足した反省/.test(await S1.page.inputValue('[data-key="reflection"]'))) err('提出を取り消したあと、画面の文が消えた');
    // 週案（6. のあと：振り返りの下書き）：評価・反省を書いて、保存せずに「計画を直す」→ 書いた文を保存してから計画の段階へ
    await t.nav(S1.page, '/record/' + R.R6);
    await S1.page.waitForSelector('#rv-plan-reopen');
    await S1.page.fill('[data-key="reflection"]', '計画を直す前に書いた評価・反省（なくさない）');
    await S1.page.click('#rv-plan-reopen');
    await S1.page.waitForSelector('#ro-reason');
    await S1.page.fill('#ro-reason', 'ねらいの書きまちがい');
    await S1.page.click('.reopen-sheet [data-mode]');
    await idle(S1.page);
    await S1.page.waitForTimeout(400);
    const rw = await api(S1.page, 'records.get', { id: R.R6 });
    if (rw.stage !== 'plan' || !/計画を直す前に書いた評価・反省/.test(rw.content.reflection || '')) err('計画を直す前に書いた評価・反省が保存されていない: ' + rw.stage + ' ' + rw.content.reflection);
    if (!/計画を直す前に書いた評価・反省/.test(await S1.page.inputValue('[data-key="reflection"]').catch(() => ''))) err('計画を直したあと、画面の評価・反省が消えた');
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

  /* ---------- 9. 不在のあいだの代理（園長 → 主任）。園長が WS-B の「不在のあいだ確認を任せる」（クラス・職員の画面）で保存する ---------- */
  {
    const D = await t.open('director', tablet);
    const today = await D.page.evaluate(() => todayIso());
    await t.nav(D.page, '/master/users');
    const btn = await D.page.waitForSelector('#ms-away', { timeout: 8000 }).catch(() => null);
    let res = null;
    if (!btn) err('園長の「クラス・職員」に「不在のあいだ確認を任せる」がない（WS-B）');
    else {
      await btn.click();
      await D.page.waitForSelector('.modal #aw-to');
      await D.page.fill('.modal #aw-from', today);
      await D.page.fill('.modal #aw-until', today);
      await D.page.selectOption('.modal #aw-to', t.U.leader);
      await D.page.fill('.modal #aw-reason', '研修');
      await D.page.click('.modal #aw-add');
      await D.page.click('.modal #aw-save');
      await idle(D.page);
      const tt = await toast(D.page);
      if (!/不在のあいだの任せを保存しました/.test(tt)) err('不在のあいだの任せを保存したお知らせが出ない: ' + tt);
      res = (await api(D.page, 'master.load')).users.find(u => u.email === t.U.director);
    }
    await D.ctx.close();
    const saved = res && (Array.isArray(res.away) ? res.away : []).some(a => a && a.to === t.U.leader && a.from === today);
    if (!saved) {
      err('不在のあいだ確認を任せる（画面から master.user awayOnly）が保存されていない: ' + JSON.stringify(res && res.away).slice(0, 160));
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
      // ホーム：「12/3 は 主任 美香さんが園長の確認を代わりにします」
      await t.nav(L.page, '/');
      await L.page.waitForSelector('.rv-away', { timeout: 8000 }).catch(() => null);
      const away = await text(L.page, '.rv-away');
      if (!/主任 美香さんが園長の確認を代わりにします/.test(away)) err('ホームに不在のあいだの代わりのお知らせが出ない: ' + away);
      else await t.shot(L.page, 'tablet_home_away_notice', { widths: [390, 360] });
      await L.ctx.close();
    }
  }

  /* ---------- 10. ホーム：直された書類・アプリの外で変わった書類（管理者）・確認する人がいない書類（クラスと職員） ---------- */
  {
    // 主任が先生の日誌を直して確認 → 先生のホームに「直された書類 1件」→ 一覧 → 開くと消える
    const L = await t.open('leader', tablet);
    const target = (await api(L.page, 'records.review')).items.find(x => x.docType === 'diary' && x.createdByName === '先生 一郎');
    if (!target) err('主任が直して確認する先生の日誌がない');
    else {
      const cur = await api(L.page, 'records.get', { id: target.id });
      const saved = await api(L.page, 'records.save', { id: target.id, docType: 'diary', baseVersion: cur.version, content: Object.assign({}, cur.content, { health: '主任が足した健康のこと' }) });
      await api(L.page, 'records.status', { id: target.id, action: 'approve', version: saved.version, comment: '' });
      const S1 = await t.open('staff', phone);
      await t.nav(S1.page, '/');
      await S1.page.waitForSelector('.today-item');
      const item = S1.page.locator('.today-item', { hasText: '直された書類' }).first();
      if (!(await item.count())) err('先生のホームに「直された書類」が出ない');
      else {
        if (!/直された書類 1件/.test(await item.textContent())) err('直された書類の数がちがう: ' + (await item.textContent()));
        await t.shot(S1.page, 'phone_home_edited', { widths: [390, 360] });
        await item.click();
        await idle(S1.page);
        await S1.page.waitForSelector('.rv-list');
        const list = await text(S1.page, '.rv-list');
        if (list.indexOf(target.title) < 0) err('直された書類の一覧に、その日誌がない: ' + list.slice(0, 160));
        await t.shot(S1.page, 'phone_edited_list', { widths: [390, 360] });
        await S1.page.locator(`.rv-list [data-id="${target.id}"]`).click();
        await idle(S1.page);
        await S1.page.waitForSelector('#mk-head .doc-head');
        const head = await text(S1.page, '#mk-head');
        if (!/確認する人が内容を直して確認しました/.test(head)) err('直された書類を開いても、直されたことのお知らせが出ない');
        if (((await api(S1.page, 'records.review', { kind: 'edited' })).items || []).length) err('開いたあとも直された書類に残る');
      }
      await S1.ctx.close();
    }
    await L.ctx.close();

    // 管理者：アプリの外で内容が変わった書類のお知らせ（数は画面の表示だけを確かめる。見つけ方はサーバーのテスト）
    const A = await t.open('admin', { viewport: { width: 1280, height: 860 } });
    // サーバーの件数（home.counts）が「2件」と返すようにする。ホームは開くたびに件数を読み直して描き直すので
    // （見直し1・G3）、画面の中の S.boot.counts だけを書きかえると、読み直した本当の件数（0件）で消える
    const intTwo = async r => {
      let b = null;
      try { b = r.request().postDataJSON(); } catch (e) { b = null; }
      if (!(b && b.fn === 'api' && b.args && b.args[0] === 'home.counts')) return r.continue();
      const res = await r.fetch();
      const j = await res.json();
      try { const inner = JSON.parse(j.result); if (inner.ok && inner.data) inner.data.integrity = 2; j.result = JSON.stringify(inner); } catch (e) { /* そのまま */ }
      return r.fulfill({ response: res, json: j });
    };
    await A.page.route('**/__run', intTwo);
    await A.page.evaluate(() => { S.boot.counts = Object.assign({}, S.boot.counts, { integrity: 2 }); render('/'); });
    await A.page.waitForSelector('#rv-home-int', { timeout: 8000 }).catch(() => null);
    await idle(A.page);
    await A.page.waitForTimeout(600); // 読み直した件数で描き直しても、お知らせが残ること
    const note = await text(A.page, '#rv-home-int');
    if (!/確認したあとに、アプリの外で内容が変わった書類があります（2件）/.test(note)) err('管理者のホームに、アプリの外で変わった書類のお知らせが出ない: ' + note);
    else {
      await A.page.waitForTimeout(900);   // ホームの出てくる動きが終わるまで
      await t.shot(A.page, 'pc_admin_integrity_notice', { widths: [390, 360] });
      await A.page.click('#rv-home-int [data-rvgo]');
      await idle(A.page);
      await A.page.waitForSelector('.rv-list');
      if (!/アプリの外（スプレッドシート）で内容が変わった書類です/.test(await text(A.page, '#view'))) err('アプリの外で変わった書類の一覧が開かない');
    }
    await A.page.unroute('**/__run', intTwo);
    // クラスと職員：確認する人がいない書類のある園
    await t.nav(A.page, '/master/facilities');
    await A.page.waitForSelector('.rv-cov', { timeout: 8000 }).catch(() => null);
    const cov = await text(A.page, '.rv-cov');
    if (!/確認する人がいない書類があります/.test(cov)) err('クラスと職員の画面に「確認する人がいない書類があります」が出ない: ' + cov);
    if (!(await A.page.locator('.rv-covchip').count())) err('園の一覧に「確認する人がいない書類があります」の札がない');
    await t.shot(A.page, 'pc_master_coverage', { widths: [390, 360] });
    await A.ctx.close();
  }

  /* ---------- 11. 確認の流れを途中で変えた：前の流れの段の確認は数えない（phone_route_changed）・段がそろっていれば「確認済みにする」（tablet_route_ready） ---------- */
  {
    const A = await t.open('admin', { viewport: { width: 1280, height: 860 } });
    const route = (v) => api(A.page, 'settings.save', { values: { 'approveRoute.notice': v } });
    const today = await A.page.evaluate(() => todayIso());
    const S1 = await t.open('staff', phone);
    const newNotice = async (subject) => {
      const n = await api(S1.page, 'records.save', { docType: 'notice', facilityId: st.seed.f1, content: { date: today, audience: '保護者の皆さま', subject, body: '持ち物のお知らせです。', contact: '園まで' } });
      await api(S1.page, 'records.status', { id: n.id, action: 'submit' });
      return n.id;
    };
    // 園長の流れで主任が途中の確認 → 「どちらか」に変える → 主任の確認は数えない。主任がもう一度確認する
    // （9. で園長が今日は主任 美香に任せているので、途中の確認は乳児主任 小林 ゆりがする。園長の段は副園長と園長代理の主任 美香）
    await route('director');
    const n1 = await newNotice('遠足の持ち物（流れの変更）');
    const L = await t.open('leader2', phone);
    const g1 = await api(L.page, 'records.get', { id: n1 });
    await api(L.page, 'records.status', { id: n1, action: 'approve', version: g1.version });
    await route('any');
    await t.nav(S1.page, '/record/' + n1);
    await S1.page.waitForSelector('.rv-route-changed', { timeout: 8000 }).catch(() => null);
    const sv = await text(S1.page, '.rv-route-changed');
    if (!/確認の流れが変わりました/.test(sv) || !/小林 ゆり/.test(sv)) err('作った人に、流れが変わって前の確認を数えないことが出ない: ' + sv);
    if (/小林 ゆり/.test(await text(S1.page, '.stamp-row'))) err('数えない確認を確認印に出した: ' + (await text(S1.page, '.stamp-row')));
    await t.shot(S1.page, 'phone_route_changed_creator', { widths: [390, 360] });
    await t.nav(L.page, '/record/' + n1);
    await L.page.waitForSelector('.rv-route-changed', { timeout: 8000 }).catch(() => null);
    const lv = await text(L.page, '.rv-route-changed');
    if (!/あなたも、今の流れでもう一度確認してください/.test(lv)) err('前に確認した主任に「もう一度確認してください」が出ない: ' + lv);
    if (!(await L.page.locator('#ac-approve').count())) err('前に確認した主任に「確認する」が出ない');
    await t.shot(L.page, 'phone_route_changed', { widths: [390, 360] });
    await L.page.click('#ap-ok');
    await idle(L.page);
    await L.page.waitForSelector('.chip.approved', { timeout: 8000 }).catch(() => null);
    const st1 = await text(L.page, '.stamp-row');
    if ((st1.match(/小林 ゆり/g) || []).length !== 1) err('もう一度確認したあとの確認印が1つでない: ' + st1);
    await L.ctx.close();
    // 両方の流れで副園長が園長の段を確認 → 「園長」に変える → 段はそろっている。副園長が開くと「確認済みにする」（確認印は足さない）
    await route('both');
    const n2 = await newNotice('参観日のお知らせ（流れの変更）');
    const D2 = await t.open('director2', tablet);
    const g2 = await api(D2.page, 'records.get', { id: n2 });
    await api(D2.page, 'records.status', { id: n2, action: 'approve', version: g2.version });
    await route('director');
    await t.nav(D2.page, '/record/' + n2);
    await D2.page.waitForSelector('.rv-route-ready', { timeout: 8000 }).catch(() => null);
    if (!/確認の段はそろっています/.test(await text(D2.page, '.rv-route-ready'))) err('段がそろっている確認待ちのお知らせが出ない');
    const okText = await text(D2.page, '#ap-ok');
    if (!/確認済みにする/.test(okText)) err('「確認済みにする」のボタンにならない: ' + okText);
    await t.shot(D2.page, 'tablet_route_ready', { widths: [390, 360] });
    await D2.page.click('#ap-ok');
    await idle(D2.page);
    await D2.page.waitForSelector('.chip.approved', { timeout: 8000 }).catch(() => null);
    const st2 = await text(D2.page, '.stamp-row');
    if ((st2.match(/副園長 中村 和子/g) || []).length !== 1 || /主任/.test(st2)) err('確認済みにしたあとの確認印がちがう（副園長の1つだけのはず）: ' + st2);
    await D2.ctx.close();
    await route('director');
    await S1.ctx.close();
    await A.ctx.close();
  }

  /* ---------- 12. 直した人は確認できない設定（見直し2・G1）：ただ1人の確認する人（こすもす保育園の園長）が提出のあとに直す ----------
   * 保存の前に「保存すると確認できる人がいなくなります」と言う（phone_strict_edit_dirty）。保存のあとは、管理者に知らせたことを本当のとおりに言う。
   * 管理者のホームと「確認する人がいない書類」の一覧に出る（phone_admin_noapprover_home・phone_admin_noapprover_list）。設定の「確認の流れ」にも件数。
   * 見直し3・G1：確認済みの書類の「自分で直す」（phone_strict_reopen_self）と「保存して差し戻す」（phone_strict_return_dirty）でも、先に知らせる */
  {
    const A = await t.open('admin', phone);
    await api(A.page, 'settings.save', { values: { approverEdit: 'strict' } });
    const staff3 = 'kosumosu-sensei@example-hoiku.jp';
    await api(A.page, 'master.user', { item: { email: staff3, name: '山本 さき', role: 'staff', facilityId: st.seed.f3, classIds: st.seed.hoshi } });
    const S3 = await t.open(staff3, phone);
    const today = await S3.page.evaluate(() => todayIso());
    const rec = await api(S3.page, 'records.save', { docType: 'diary', facilityId: st.seed.f3, classId: st.seed.hoshi, submit: true,
      content: { date: addDays(today, -5), weather: '晴れ', attendance: '在籍9名／欠席1名', aim: 'ねらい', activities: '活動', children: '砂場で山を作った', support: '見守った', health: '特になし', reflection: 'よく遊んだ' } });
    if (rec.status !== 'submitted') err('こすもす保育園の日誌が提出されない: ' + rec.status);
    await S3.ctx.close();
    const D3 = await t.open('director3', phone);
    await t.nav(D3.page, '/record/' + rec.id);
    await D3.page.waitForSelector('#ap-ok');
    await D3.page.fill('[data-key="children"]', '砂場で山を作った（園長が直した）');
    await D3.page.click('#ac-approve');
    await D3.page.waitForTimeout(300);
    await D3.page.click('#ap-ok');
    await D3.page.waitForSelector('.modal .dirty-choice', { timeout: 6000 });
    const dc = await text(D3.page, '.modal');
    if (!/直した人はその書類を確認できません/.test(dc) || !/確認できる人がいなくなります/.test(dc) || !/保存する（確認待ちのまま）/.test(dc) || /確認はほかの人/.test(dc) || /保存して確認する/.test(dc)) err('直した人は確認できない設定で、保存の前の文がちがう: ' + dc.slice(0, 220));
    await t.shot(D3.page, 'phone_strict_edit_dirty', { widths: [390, 360] });
    const m0 = (await t.server.state()).mails.length;
    await D3.page.click('.modal .dirty-choice #dc-save');
    await idle(D3.page);
    await D3.page.waitForSelector('.modal:has-text("保存しました")', { timeout: 8000 }).catch(() => null);
    const al = await text(D3.page, '.modal');
    if (!/確認できる人がいません/.test(al) || !/管理者にメールで知らせました/.test(al) || /ほかの人が確認します/.test(al)) err('直して保存したあとの文がちがう（管理者に知らせたかどうか）: ' + al.slice(0, 200));
    await t.shot(D3.page, 'phone_strict_edit_saved', { widths: [390, 360] });
    const mails = (await t.server.state()).mails.slice(m0);
    if (!mails.some(x => x.to === st.users.admin && /確認する人がいない書類があります（確認する人が直したため）/.test(x.subject))) err('直して確認する人がいなくなったのに、管理者にメールが行かない: ' + JSON.stringify(mails.map(x => x.to + ' ' + x.subject)));
    // ふつうの「保存」でも「確認する人は、直したあとの内容を確認します」とは言わない
    await D3.page.locator('.modal:has-text("保存しました") button').last().click().catch(() => {});
    await D3.page.waitForTimeout(300);
    await D3.page.fill('[data-key="health"]', '特になし（園長がもう一度直した）');
    await D3.page.click('#ac-save');
    await idle(D3.page);
    await D3.page.waitForFunction(() => { const x = document.getElementById('toast'); return x && !x.hidden && /提出中の書類を直しました/.test(x.textContent); }, null, { timeout: 6000 }).catch(() => null);
    const ts = await toast(D3.page);
    if (!/確認できる人がいません/.test(ts) || /直したあとの内容を確認します/.test(ts)) err('確認する人がいない書類を保存したときのお知らせがちがう: ' + ts);
    // 見直し3・G1：確認済みの書類を「直す」：ただ1人の園長には、自分で直すと確認できる人がいなくなることを選ぶ前に言い、
    // 「作成した人に直してもらう」をすすめる（前は何も言わず、再確認待ちにしたあと「内容を確かめてから確認してください」と出た）
    const S3b = await t.open(staff3, phone);
    const mkK = (d) => api(S3b.page, 'records.save', { docType: 'diary', facilityId: st.seed.f3, classId: st.seed.hoshi, submit: true,
      content: { date: addDays(today, d), weather: '晴れ', attendance: '在籍9名／欠席1名', aim: 'ねらい', activities: '活動', children: '園庭で鬼ごっこ', support: '見守った', health: '特になし', reflection: 'よく遊んだ' } });
    const rec2 = await mkK(-63);
    const rec3 = await mkK(-64);
    await S3b.ctx.close();
    const v2 = await api(D3.page, 'records.get', { id: rec2.id });
    await api(D3.page, 'records.status', { id: rec2.id, action: 'approve', version: v2.version, comment: '' });
    await t.nav(D3.page, '/record/' + rec2.id);
    await D3.page.waitForSelector('#ac-reopen');
    await D3.page.click('#ac-reopen');
    await D3.page.waitForSelector('.reopen-sheet [data-mode="self"]');
    const rsh = await text(D3.page, '.reopen-sheet');
    if (!/直した人はその書類を確認できません/.test(rsh) || !/あなたが直すと、この書類を確認できる人がいなくなります/.test(rsh) || !/おすすめ/.test(rsh)) err('直した人は確認できない設定で、ただ1人の園長の「自分で直す」に知らせがない: ' + rsh.slice(0, 260));
    const order = await D3.page.evaluate(() => [...document.querySelectorAll('.reopen-sheet [data-mode]')].map(b => b.dataset.mode + (b.classList.contains('btn-primary') ? '*' : '')).join(','));
    if (order !== 'return*,self') err('確認できる人がいなくなるのに「作成した人に直してもらう」をすすめていない: ' + order);
    await t.shot(D3.page, 'phone_strict_reopen_self', { widths: [390, 360] });
    await D3.page.fill('#ro-reason', '欠席の人数のまちがい');
    await D3.page.click('.reopen-sheet [data-mode="self"]');
    await idle(D3.page);
    await D3.page.waitForSelector('.chip.recheck', { timeout: 8000 }).catch(() => err('自分で直すで再確認待ちにならない'));
    await D3.page.waitForFunction(() => { const x = document.getElementById('toast'); return x && !x.hidden && /再確認待ち/.test(x.textContent); }, null, { timeout: 6000 }).catch(() => null);
    const tr = await toast(D3.page);
    if (/内容を確かめてから確認してください/.test(tr) || !/確認できる人がいなくなります/.test(tr)) err('自分で直したあとのお知らせが「確認してください」のまま: ' + tr);
    // 保存して差し戻す：確認待ちの書類を直して差し戻すと、出し直したあとも直した人は確認できない。それを先に言う
    await t.nav(D3.page, '/record/' + rec3.id);
    await D3.page.waitForSelector('#ap-ret');
    await D3.page.fill('[data-key="children"]', '園庭で鬼ごっこ（園長が直した）');
    await D3.page.fill('#ap-comment', '欠席の理由を足してください');
    await D3.page.click('#ap-ret');
    await D3.page.waitForSelector('.modal .dirty-choice', { timeout: 6000 });
    const rd = await text(D3.page, '.modal');
    if (!/直した人はその書類を確認できません/.test(rd) || !/出し直したあと、この書類を確認できる人がいなくなります/.test(rd)) err('直した人は確認できない設定で、「保存して差し戻す」の前の文に知らせがない: ' + rd.slice(0, 260));
    await t.shot(D3.page, 'phone_strict_return_dirty', { widths: [390, 360] });
    await D3.page.click('.modal .dirty-choice [data-close]');
    await D3.page.waitForTimeout(200);
    if ((await api(D3.page, 'records.get', { id: rec3.id })).status !== 'submitted') err('「やめる」で差し戻された');
    await D3.ctx.close();
    // 管理者：ホーム → 一覧 → 設定の「確認の流れ」
    await t.nav(A.page, '/');
    await A.page.waitForSelector('#rv-home-noap', { timeout: 8000 }).catch(() => null);
    const hn = await text(A.page, '#rv-home-noap');
    if (!/確認する人がいない書類があります（\d+件）/.test(hn)) err('管理者のホームに「確認する人がいない書類」が出ない: ' + hn);
    else {
      await A.page.waitForTimeout(900);
      await t.shot(A.page, 'phone_admin_noapprover_home', { widths: [390, 360] });
      await A.page.click('#rv-home-noap [data-rvgo]');
      await idle(A.page);
      await A.page.waitForSelector('.rv-list');
      const lt = await text(A.page, '#view');
      if (lt.indexOf(rec.title) < 0 || !/確認する人が直したため/.test(lt)) err('「確認する人がいない書類」の一覧に、その日誌と理由が出ない: ' + lt.slice(0, 240));
      await t.shot(A.page, 'phone_admin_noapprover_list', { widths: [390, 360] });
    }
    await t.nav(A.page, '/settings');
    await A.page.waitForSelector('.rt-stuck', { timeout: 8000 }).catch(() => null);
    if (!/確認する人がいない書類が \d+件あります/.test(await text(A.page, '.rt-stuck'))) err('設定の「確認の流れ」に、確認する人がいない書類の件数が出ない');
    await api(A.page, 'settings.save', { values: { approverEdit: 'notice' } });
    await A.ctx.close();
  }
};
