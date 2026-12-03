/**
 * 見える範囲・共有・職員の画面の確認 — 担当：WS-B（spec 6.5 Access）
 * 始める前に、サーバーはお試しデータを入れた直後に戻っています。
 *   phone_staff_records_scope・phone_handover_monday（引き継ぎの画面は WS-D。月曜に金曜の引き継ぎと「引き継ぎを書く」）・
 *   pc_admin_home_banners・pc_admin_shares・pc_shares_inventory_dryrun・phone_shares_list・pc_user_editor_v6・pc_user_move_dialog・
 *   pc_access_preview・phone_away_editor・phone_user_stop_dialog（共有を外す進み具合も）・phone_user_stop_failed（外すあいだに外せなかった）・pc_users_unsplit（空白のない職員の名前）・pc_class_promotes・pc_settings_visibility・
 *   pc_trial_measures・pc_feedback_list・pc_shares_scan_unfinished（調べるのが1回で終わらないとき）・phone_access_preview（スマホはカード）
 */
'use strict';
const path = require('path');

module.exports = async function (t) {
  const st = await t.server.state();
  const R = st.seed.R;
  const U = t.U;
  const err = (m) => t.errors.push('[access] ' + m);
  const pc = { viewport: { width: 1280, height: 860 } };
  const phone = t.devices['iPhone 13'];
  /** 画面の中から api を呼ぶ（エラーは { __error, code, message } で返す） */
  const api = (page, action, payload) => page.evaluate(async ([a, p]) => {
    try { return await call(a, p); } catch (e) { return { __error: true, code: e.code, message: e.message }; }
  }, [action, payload || {}]);
  /** お知らせ（トースト）の文を待つ */
  const toast = async (page, re, label) => {
    try {
      await page.waitForFunction(r => { const el = document.querySelector('#toast'); return el && !el.hidden && new RegExp(r).test(el.textContent); }, re.source, { timeout: 15000 });
      return await page.textContent('#toast');
    } catch (e) {
      const now = await page.evaluate(() => { const el = document.querySelector('#toast'); return el ? (el.hidden ? '(隠れている)' : el.textContent) : '(なし)'; });
      err(label + '：お知らせが出ない（' + re + '）。いま：' + now);
      return '';
    }
  };
  const topModal = (page) => page.locator('.modal').last();
  const elShot = async (page, sel, name) => {
    try { await page.locator(sel).first().screenshot({ path: path.join(t.OUT, name + '.png') }); } catch (e) { err(name + ' の部分のスクリーンショットを撮れない: ' + e.message); }
  };

  /* 1. 保育者（スマホ）：担当クラスの書類と園全体の書類だけ。りす組（R2）・ほかの園（R5）は出ない・開けない */
  {
    const { ctx, page } = await t.open('staff', phone);
    await t.nav(page, '/records');
    await page.waitForSelector('#view .item, #view .empty');
    const ids = await page.evaluate(() => Array.from(document.querySelectorAll('#view [data-id]')).map(x => x.getAttribute('data-id')));
    if (!ids.length) err('記録の一覧が空');
    if (ids.indexOf(R.R5) >= 0) err('ほかの園の記録（R5）が一覧に出ている');
    if (ids.indexOf(R.R2) >= 0) err('担当していないクラスの日誌（R2 りす組）が一覧に出ている');
    if (ids.indexOf(R.R1) < 0) err('自分のクラスの日誌（R1）が一覧にない');
    if (ids.indexOf(R.R4) < 0) err('園全体の書類（R4 会議の記録）が一覧にない');
    const r2 = await api(page, 'records.get', { id: R.R2 });
    if (!r2.__error || r2.code !== 'NOT_FOUND') err('担当していないクラスの日誌（R2）を開けてしまう: ' + JSON.stringify(r2).slice(0, 120));
    await t.shot(page, 'phone_staff_records_scope', { widths: [390, 360] });

    /* 2. 月曜日の「今日の引き継ぎ」：前の保育日は金曜日（12/7 月 → 12/4 金） */
    await t.server.clock({ set: '2026-12-07T09:00:00+09:00' });
    const saved = await api(page, 'records.save', { docType: 'diary', facilityId: st.seed.f1, classId: st.seed.usagi, content: { date: '2026-12-04', contact: '金曜日：Aちゃんは午後に37.4℃。おうちの方に伝えました。' } });
    if (saved.__error) err('金曜日の日誌を保存できない: ' + saved.message);
    const ho = await api(page, 'handover.list', {});
    if (ho.__error) err('handover.list: ' + ho.message);
    else {
      if (ho.prevDay !== '2026-12-04') err('月曜日の前の保育日が金曜日にならない: ' + ho.prevDay);
      if (!(ho.items || []).some(x => /37\.4/.test(x.text || ''))) err('金曜日の日誌の引き継ぎが出ない: ' + JSON.stringify(ho.items).slice(0, 200));
    }
    // 引き継ぎの画面（WS-D）で、月曜日に金曜日の引き継ぎと「引き継ぎを書く」が出る（spec 7.6 の D × B。画面がなければまちがい）
    const hasScreen = await page.evaluate(() => ROUTES.some(r => r.pattern === '/handover'));
    if (!hasScreen) err('引き継ぎの画面（/handover）がない（WS-D）');
    else {
      await t.nav(page, '/handover');
      await page.waitForSelector('#hv-list .hv-item', { timeout: 10000 }).catch(() => null);
      const txt = await page.textContent('#view');
      if (!/37\.4/.test(txt)) err('引き継ぎの画面に金曜日の引き継ぎが出ない');
      if (!/前の保育日（12\/4 金）からの引き継ぎ/.test(txt)) err('引き継ぎの画面に「前の保育日（12/4 金）」が出ない: ' + txt.slice(0, 200));
      if (!(await page.locator('#hv-write').count())) err('引き継ぎの画面に「引き継ぎを書く」がない');
      await t.shot(page, 'phone_handover_monday', { widths: [390, 360] });
    }
    await t.server.clock({ reset: 1 });
    // 職員からの声（あとで管理者の /feedback と試行のようすに出る）
    const fb = await api(page, 'feedback.add', { text: '週案の「実際・変更」をスマホで書くと、表がせまくて書きにくいです。', route: '/make/weekly', device: 'iPhone 13' });
    if (fb.__error) err('feedback.add: ' + fb.message);
    await ctx.close();
  }

  /* 3. 共有を用意する：主任が保管したPDFを開く（台帳つき）＋ 台帳の外の共有（ほかの園の保育者・同じ園の主任・リンク） */
  let pdfId = '';
  {
    const { ctx, page } = await t.open('leader', pc);
    for (const id of [R.R1, R.R3, R.R4, R.R7]) {
      const r = await api(page, 'export.record', { id, format: 'drive' });
      if (r.__error) { err('PDFを保管できない（' + id + '）: ' + r.message); continue; }
      if (id === R.R1) { const m = /\/d\/([^/?]+)|[?&]id=([^&]+)/.exec(r.url || ''); pdfId = m ? (m[1] || m[2]) : ''; }
      const o = await api(page, 'export.open', { id, kind: 'pdf' });
      if (o.__error) err('保管したPDFを開けない（' + id + '）: ' + o.message);
    }
    await ctx.close();
    if (!pdfId) err('保管したPDFのファイルIDが分からない');
    else await t.server.set({ drivePerms: [{ fileId: pdfId, email: U.staff2, role: 'reader' }, { fileId: pdfId, email: U.leader2, role: 'reader' }, { fileId: pdfId, link: true }] });
  }

  /* 4. 管理者のホーム：更新の準備（v6）などのお知らせ。「わかった」で消える（v6 への更新が付ける印を入れておく） */
  await t.server.set({ props: { V6_BANNERS: JSON.stringify({ staffView: '2026-12-01 10:00:00', auditorCleared: { at: '2026-12-01 10:00:00', names: ['主任 美香'] }, integrity: { at: '2026-12-01 10:00:00', count: 2 } }) } });
  {
    const { ctx, page } = await t.open('admin', pc);
    await page.waitForSelector('#adm-banners', { timeout: 8000 }).catch(() => err('管理者のホームにお知らせ（#adm-banners）がない'));
    const txt = await page.textContent('#adm-banners').catch(() => '');
    if (!/更新の準備（v6）/.test(txt)) err('「更新の準備（v6）」のお知らせがない: ' + String(txt).slice(0, 160));
    if (!/保育者が見られる記録が『担当クラスの書類と園全体の書類』になりました/.test(txt)) err('見える範囲が変わったお知らせがない');
    if (!/利用記録の確認」を外しました（1人：主任 美香）/.test(txt)) err('利用記録の確認を外したお知らせがない');
    if (!/確認したあとに、アプリの外で内容が変わった書類があります（2件）/.test(txt)) err('アプリの外で変わった書類のお知らせがない');
    await t.shot(page, 'pc_admin_home_banners');
    const ok = page.locator('#adm-banners [data-bkey="staffView"] [data-bok]');
    if (!(await ok.count())) err('見える範囲のお知らせに「わかった」がない');
    else {
      const key = await ok.evaluate(b => b.closest('[data-bkey]').dataset.bkey);
      await ok.click();
      await page.waitForTimeout(600);
      const again = await t.open('admin', pc);
      const keys2 = await again.page.$$eval('#adm-banners [data-bkey]', xs => xs.map(x => x.dataset.bkey)).catch(() => []);
      if (keys2.indexOf(key) >= 0) err('「わかった」を押したお知らせが、開き直すとまた出る: ' + key);
      await again.ctx.close();
    }

    /* 5. ドライブの共有（PC）：札・一覧・今までの共有を調べる（まだ外さない）→ この内容で共有を外す */
    await t.nav(page, '/shares');
    await page.waitForSelector('.sh-stats');
    const chips = await page.textContent('.sh-stats');
    for (const w of ['開けるようになっている共有', '止めた職員に残っている共有', '期限切れを待つ共有', 'フォルダの共有（報告だけ）', '最後の点検']) if (chips.indexOf(w) < 0) err('ドライブの共有の札がない: ' + w);
    if (!(await page.$('#sh-list [data-revoke]'))) err('ドライブの共有の一覧に「共有を外す」がない');
    if (!/アプリでは回収できません/.test(await page.textContent('#view'))) err('ドライブの共有の画面に、回収できないものの注意がない');
    await t.shot(page, 'pc_admin_shares');
    // とても大きなドライブ：1回の押しで終わらないときは「まだ途中です」と出し、もう一度押すと続きから（ドライブを1回6秒にして、呼ぶのは1回だけ）
    await t.server.set({ driveCallMs: 6000 });
    await page.evaluate(() => { Shares_SCAN_CALLS = 1; });
    await page.click('#sh-dry');
    await t.waitIdle(page);
    try {
      await page.waitForSelector('#sh-scan-more', { timeout: 15000 });
      const more = await page.textContent('#sh-scan-more');
      if (!/まだ途中です。もう一度押して続けてください。/.test(more)) err('終わらなかったときの文がちがう: ' + more);
      if (await page.$('#sh-go')) err('調べ終わっていないのに「この内容で共有を外す」が出ている');
      await elShot(page, '#sh-scan-card', 'pc_shares_scan_unfinished');
    } catch (e) { err('調べるのが1回で終わらないとき「まだ途中です」が出ない'); }
    await t.server.set({ driveCallMs: 0 });
    await page.evaluate(() => { Shares_SCAN_CALLS = 50; });
    if (await page.$('#sh-more')) { await page.click('#sh-more'); await t.waitIdle(page); }
    await page.waitForSelector('#sh-dry-result', { timeout: 15000 });
    const dry = await page.textContent('#sh-dry-result');
    // 「残す」の一覧は開いていて、開け閉めの印が見える
    const keepOpen = await page.$$eval('#sh-scan-out details', ds => ds.filter(d => /^残す/.test(d.querySelector('summary').textContent.trim()))
      .map(d => ({ open: d.open, mark: getComputedStyle(d.querySelector('summary'), '::before').content })));
    if (!keepOpen.length) err('調べた結果に「残す」の一覧がない');
    else if (!keepOpen[0].open || !/▶/.test(keepOpen[0].mark)) err('「残す」の一覧が閉じている・開け閉めの印がない: ' + JSON.stringify(keepOpen));
    const m = /外す予定 (\d+)件・残す (\d+)件/.exec(dry);
    if (!m) err('調べた結果に「外す予定 n件・残す n件」がない: ' + dry);
    else if (Number(m[1]) < 2 || Number(m[2]) < 1) err('外す予定（ほかの園の保育者・リンク）・残す（同じ園の主任）の数がちがう: ' + dry);
    if (!/まだ何も外していません/.test(dry)) err('調べるだけのときに「まだ何も外していません」がない');
    await page.locator('#sh-dry-result').scrollIntoViewIfNeeded();
    await t.shot(page, 'pc_shares_inventory_dryrun');
    await page.click('#sh-go');
    await topModal(page).locator('button', { hasText: '共有を外す' }).click();
    await t.waitIdle(page);
    await toast(page, /今までの共有を調べ終わりました。外した共有 \d+件/, '今までの共有を外す');
    await page.waitForSelector('.sh-scan-done', { timeout: 10000 }).catch(() => err('外したあとに「今までの共有は…調べて」の行が出ない'));
    const after = await api(page, 'shares.list', { email: U.staff2, state: '' });
    if (after.__error || !after.items.some(x => x.state === 'revoked')) err('ほかの園の保育者への共有が外れていない: ' + JSON.stringify(after).slice(0, 200));
    // 1行の「共有を外す」
    const rowBtn = page.locator('#sh-list [data-revoke]').first();
    if (await rowBtn.count()) {
      await rowBtn.click();
      await topModal(page).locator('button', { hasText: '共有を外す' }).click();
      await t.waitIdle(page);
      await toast(page, /共有を外しました/, '1行の共有を外す');
    } else err('今までの共有を外したあと、一覧に開ける共有がない');
    await ctx.close();
  }

  /* 6. ドライブの共有（スマホ）：一覧がはみ出さない */
  {
    const { ctx, page } = await t.open('admin', phone);
    await t.nav(page, '/shares');
    await page.waitForSelector('.sh-stats');
    await page.selectOption('#sh-state', '');
    await t.waitIdle(page);
    await page.waitForSelector('#sh-list .sh-row');
    await t.shot(page, 'phone_shares_list', { widths: [390, 360] });
    await ctx.close();
  }

  /* 7. 職員の画面（管理者・PC）：v6 の項目・異動の確かめ・この人に見える範囲 */
  {
    const { ctx, page } = await t.open('admin', pc);
    await t.nav(page, '/master/users');
    // 導入の準備「1人1アカウントにする」：職員の一覧で確かめて押すと、済みになる
    if (!(await page.$('#ms-accounts #ms-acc-ok'))) err('職員の一覧に「確かめた（1人1アカウントになっている）」がない');
    else {
      if (!/いま共有アカウントは \d+件です/.test(await page.textContent('#ms-accounts'))) err('1人1アカウントの案内に、共有アカウントの数がない');
      await page.click('#ms-acc-ok');
      await t.waitIdle(page);
      await toast(page, /「1人1アカウントにする」を済みにしました/, '1人1アカウント');
      if (await page.isVisible('#ms-accounts')) err('押したあとも、1人1アカウントの案内が出ている');
      const sg = await api(page, 'settings.get', {});
      const acc = (sg.checklist || []).find(x => x.key === 'accounts');
      if (!acc || !acc.done) err('「1人1アカウントにする」が済みにならない: ' + JSON.stringify(acc));
      const lab = (sg.checklist || []).find(x => x.key === 'selfTest');
      if (!lab || lab.label !== '動作の点検をする') err('動作の点検の項目の名前: ' + JSON.stringify(lab));
    }
    await page.click(`#ms-body [data-e="${U.staffAll}"]`);
    await page.waitForSelector('.modal #mu-ok');
    const m1 = await topModal(page).locator('.modal-body').textContent();
    for (const w of ['すべてのクラス（フリー・延長保育・看護師など）', '役職の呼び名', '共有アカウント（クラスのiPadなど）', '契約の終わりの日（パート・派遣）', '確認できる園（代理で確認するとき）', '異動する', '利用を止める（休職など）', '退職する', 'この人に見える範囲を見る']) {
      if (m1.indexOf(w) < 0) err('職員の画面に「' + w + '」がない');
    }
    if (!(await page.isChecked('.modal [data-cls="*"]'))) err('「すべてのクラス」の先生なのに、すべてのクラスにチェックがない');
    await page.check('.modal #mu-shared');
    if (await page.isHidden('.modal #mu-shared-note')) err('共有アカウントの注意が出ない');
    const note = await page.textContent('.modal #mu-shared-note');
    if (!/共有アカウントでは、だれが書いたかを毎回えらびます。確認（承認）はできません。/.test(note)) err('共有アカウントの注意の文がちがう: ' + note);
    await page.uncheck('.modal #mu-shared');
    await t.shot(page, 'pc_user_editor_v6');
    // 保存していない変更があるときは、手続きの前に知らせる（「やめる」なら手続きの画面を開かず、入力はそのまま）
    const nameBefore = await page.inputValue('.modal #mu-name');
    await page.fill('.modal #mu-name', nameBefore + '（改）');
    await page.click('.modal [data-tr="stop"]');
    try {
      await page.waitForFunction(() => /保存していない変更があります/.test((Array.from(document.querySelectorAll('.modal')).pop() || {}).textContent || ''), null, { timeout: 5000 });
      await topModal(page).locator('button', { hasText: 'やめる' }).click();
      if (await page.$('.modal #tr-ok')) err('「やめる」なのに手続きの画面が開いた');
      if ((await page.inputValue('.modal #mu-name')) !== nameBefore + '（改）') err('「やめる」のあと、入力が消えた');
    } catch (e) { err('保存していない変更があるのに、手続きの前に知らせない'); }
    await page.fill('.modal #mu-name', nameBefore);
    // 異動する：先に何が起きるかを見せる
    await page.click('.modal [data-tr="move"]');
    await page.waitForSelector('.modal #tr-fac');
    await page.selectOption('.modal #tr-fac', st.seed.f2);
    await page.waitForSelector('.modal .tr-prev li', { timeout: 10000 });
    const prev = await page.textContent('.modal .tr-prev');
    if (!/の記録は見られなくなります（記録はアプリに残ります）/.test(prev)) err('異動の確かめに「…の記録は見られなくなります」がない: ' + prev);
    if (!/ドライブで共有しているファイル/.test(prev)) err('異動の確かめに、ドライブの共有の文がない: ' + prev);
    if (await page.isDisabled('.modal #tr-ok')) err('異動の確かめのあとも「異動する」が押せない');
    await t.shot(page, 'pc_user_move_dialog');
    await topModal(page).locator('[data-close]').last().click();
    await topModal(page).locator('[data-close]').last().click();
    // この人に見える範囲（保育者）
    await page.click(`#ms-body [data-e="${U.staff}"]`);
    await page.waitForSelector('.modal #mu-preview');
    await page.click('.modal #mu-preview');
    await t.waitIdle(page);
    await page.waitForSelector('.modal .ap-tbl', { timeout: 10000 });
    const ap = await topModal(page).locator('.modal-body').textContent();
    if (!/書類の種類/.test(ap) || !/見られる範囲/.test(ap) || !/件数/.test(ap)) err('見える範囲の表の見出しがない');
    if (!/見られない記録の例/.test(ap)) err('「見られない記録の例」がない');
    if (!/りす組/.test(ap)) err('見られない記録の例に、りす組の記録が出ない: ' + ap.slice(0, 300));
    // 見られるわけの札（担当クラス・園全体の書類・進級 など）
    const whys = await page.$$eval('.modal .ap-wide .ap-why', xs => xs.map(x => x.textContent));
    ['担当クラス', '園全体の書類', '進級（前の年度）'].forEach(w => { if (whys.indexOf(w) < 0) err('見える範囲に「' + w + '」の札がない: ' + whys.join(',')); });
    await t.shot(page, 'pc_access_preview');
    await topModal(page).locator('[data-close]').last().click();
    await topModal(page).locator('[data-close]').last().click();
    // 姓と名の間に空白がない職員の名前（「田中美香」）：職員の画面で知らせ、氏名の欄に空白の案内（見直し2・G2。前は園児の画面だけ）
    if (await page.$('#ms-unsplit')) err('空白のない職員の名前がないのに、知らせが出ている');
    const tanaka = 'tanaka-e2e@example-hoiku.jp';
    const nu = await api(page, 'master.user', { item: { email: tanaka, name: '田中美香', role: 'staff', facilityId: st.seed.f1 } });
    if (nu.__error) err('職員を足せない: ' + nu.message);
    else {
      await t.nav(page, '/master/users');
      const un = await page.waitForSelector('#ms-unsplit', { timeout: 8000 }).then(() => page.textContent('#ms-unsplit')).catch(() => '');
      if (!/姓と名の間に空白がない名前があります（1人：田中美香）/.test(un)) err('職員の画面に、空白のない名前の知らせがない: ' + un);
      else if (!/「田中先生」「美香先生」/.test(un) || !/例：田中 美香/.test(un)) err('職員の知らせの例が職員の名前になっていない: ' + un);
      await page.click(`#ms-body [data-e="${tanaka}"]`);
      await page.waitForSelector('.modal #mu-name');
      const lab = await page.textContent('label[for="mu-name"]');
      if (!/姓と名の間に空白/.test(lab) || (await page.getAttribute('.modal #mu-name', 'placeholder')) !== '例：田中 美香') err('氏名の欄に空白の案内がない: ' + lab);
      await topModal(page).locator('[data-close]').last().click();
      await page.locator('#ms-unsplit').scrollIntoViewIfNeeded();
      await t.shot(page, 'pc_users_unsplit', { widths: [390, 360] });
      const del = await api(page, 'master.delete', { kind: 'users', id: tanaka });
      if (del.__error) err('足した職員を消せない: ' + del.message);
    }
    await ctx.close();
  }

  /* 8. 園長（スマホ）：自分を開いても園長のまま・不在のあいだ確認を任せる・主任の利用を止める（共有を外す進み具合） */
  {
    const { ctx, page } = await t.open('director', phone);
    // 自分を開いても、役割は園長のまま（保育者・主任しか選べずに下がっていた不具合）
    await t.nav(page, '/master/users');
    await page.click(`#ms-body [data-e="${U.director}"]`);
    await page.waitForSelector('.modal #mu-role');
    const opts = await page.$$eval('.modal #mu-role option', os => os.map(o => o.value));
    if (opts.join(',') !== 'director' || !(await page.isDisabled('.modal #mu-role'))) err('園長が自分を開くと役割が選べてしまう: ' + opts.join(','));
    await page.click('.modal #mu-ok');
    await t.waitIdle(page);
    await toast(page, /保存しました/, '園長が自分を保存');
    const me = await api(page, 'master.load', {});
    const meRow = (me.users || []).find(u => u.email === U.director);
    if (!meRow || meRow.role !== 'director') err('園長が自分を保存したら役割が変わった: ' + (meRow && meRow.role));
    // この人に見える範囲（スマホ）：表ではなく書類の種類ごとのカード。件数が横にすべらせずに見える
    await t.nav(page, '/master/users');
    await page.click(`#ms-body [data-e="${U.staff}"]`);
    await page.waitForSelector('.modal #mu-preview');
    await page.click('.modal #mu-preview');
    await t.waitIdle(page);
    try {
      await page.waitForSelector('.modal .ap-cards li', { state: 'visible', timeout: 10000 });
      if (await page.isVisible('.modal .ap-wide')) err('スマホなのに、この人に見える範囲が表で出ている');
      const n = page.locator('.modal .ap-cards .ap-c-n').first();
      const nb = await n.boundingBox();
      if (!/見る \d+/.test(await n.textContent())) err('見える範囲のカードに「見る n」がない');
      if (!nb || nb.x + nb.width > 390) err('見える範囲のカードの件数が画面の外にある: ' + JSON.stringify(nb));
      if (!(await page.locator('.modal .ap-cards .ap-why').count())) err('スマホの見える範囲のカードに、見られるわけの札がない');
      await t.shot(page, 'phone_access_preview', { widths: [390, 360] });
    } catch (e) { err('スマホの「この人に見える範囲」がカードで出ない: ' + e.message); }
    await topModal(page).locator('[data-close]').last().click();
    await topModal(page).locator('[data-close]').last().click();
    // 自分の契約の終わりの日は変えられない（入れられない）
    await page.click(`#ms-body [data-e="${U.director}"]`);
    await page.waitForSelector('.modal #mu-left');
    if (!(await page.isDisabled('.modal #mu-left'))) err('園長が自分の契約の終わりの日を変えられる');
    await topModal(page).locator('[data-close]').last().click();
    // ほかの人の契約の終わりの日にも、過ぎた日は入れられない（保存せずに知らせる。もう辞めた人は「退職する」）
    await page.click(`#ms-body [data-e="${U.leader}"]`);
    await page.waitForSelector('.modal #mu-left');
    if (!(await page.getAttribute('.modal #mu-left', 'min'))) err('園長の画面の契約の終わりの日に、今日より前を選べないしるし（min）がない');
    await page.fill('.modal #mu-left', '2020-01-01');
    await page.click('.modal #mu-ok');
    await toast(page, /過ぎた日は入れられません/, '過ぎた契約の終わりの日');
    const lrow = ((await api(page, 'master.load', {})).users || []).find(u => u.email === U.leader);
    if (!lrow || String(lrow.leftAt || '')) err('過ぎた契約の終わりの日が保存された: ' + (lrow && lrow.leftAt));
    await topModal(page).locator('[data-close]').last().click();
    // 不在のあいだ確認を任せる（自分の分）
    await t.nav(page, '/master');
    await page.waitForSelector('#ms-away');
    await page.click('#ms-away');
    await page.waitForSelector('.modal #aw-to');
    const eligible = await page.$$eval('.modal #aw-to option', os => os.map(o => o.value).filter(Boolean));
    if (eligible.indexOf(U.leader2) < 0) err('任せる人に同じ園の主任がいない: ' + eligible.join(','));
    if (eligible.indexOf(U.staff) >= 0 || eligible.indexOf(U.ipadUsagi) >= 0 || eligible.indexOf(U.director3) >= 0) err('任せられない人（保育者・共有アカウント・ほかの園の園長）が選べる: ' + eligible.join(','));
    // 任せる人を選んだまま（まだ足していない）×で閉じようとしても聞く（見直し3・G3）
    await page.selectOption('.modal #aw-to', U.leader2);
    const awQ = async (label, re) => {
      await page.waitForFunction(() => document.querySelectorAll('.modal').length === 2, null, { timeout: 5000 }).catch(() => null);
      const n = await page.locator('.modal').count();
      const h = n > 1 ? await topModal(page).locator('h2').textContent() : '';
      if (n !== 2 || !re.test(h)) err(label + '：閉じる前に聞かない（シート ' + n + ' 枚・' + h + '）');
      return n === 2;
    };
    await topModal(page).locator('.modal-head [data-close]').click();
    if (await awQ('任せる人を選んで足していないまま×', /任せる期間を足さないで閉じますか/)) await topModal(page).locator('button', { hasText: 'もどる' }).click();
    await page.fill('.modal #aw-reason', '研修');
    await page.click('.modal #aw-add');
    await page.waitForSelector('.modal .away-item');
    // 保存する前は「いま任せています」と出さない（足しただけで任せたと思って閉じないように）。一覧のすぐ下に「保存」
    const awAdded = await page.textContent('.modal .away-list');
    if (/いま任せています/.test(awAdded) || !/まだ保存していません/.test(awAdded)) err('保存していない任せる期間に「いま任せています」と出る／「まだ保存していません」がない: ' + awAdded);
    const awSave = await page.locator('.modal .away-unsaved [data-aw-save]').boundingBox().catch(() => null);
    const vh = page.viewportSize().height;
    if (!awSave || awSave.y < 0 || awSave.y + awSave.height > vh) err('足した期間のすぐ下に「保存」が見えない: ' + JSON.stringify(awSave) + ' / ' + vh);
    await page.locator('.modal .away-item').first().scrollIntoViewIfNeeded();
    await t.shot(page, 'phone_away_editor', { widths: [390, 360] });
    // ×・やめる：保存しないで閉じるかを聞く。「もどる」でシートに残る
    await topModal(page).locator('.modal-head [data-close]').click();
    if (await awQ('任せる期間を足して×', /任せる期間を保存しないで閉じますか/)) {
      await t.shot(page, 'phone_away_close_ask', { widths: [] });
      await topModal(page).locator('button', { hasText: 'もどる' }).click();
    }
    await topModal(page).locator('.btn-row [data-close]').click();
    if (await awQ('任せる期間を足してやめる', /任せる期間を保存しないで閉じますか/)) await topModal(page).locator('button', { hasText: 'もどる' }).click();
    if ((await page.locator('.modal .away-item').count()) !== 1) err('「もどる」のあと、足した期間が残っていない');
    await page.click('.modal [data-aw-save]');
    await t.waitIdle(page);
    await toast(page, /不在のあいだの任せを保存しました/, '不在のあいだの任せ');
    // 保存したあとは「いま任せています」。取り消す → 保存していないあいだは線を引いて残し、Esc で閉じる前に聞く。保存しないで閉じると、任せは続く
    await page.waitForFunction(() => !document.querySelector('.modal'), null, { timeout: 5000 }).catch(() => err('保存したのに、任せるシートが閉じない'));
    await page.click('#ms-away');
    await page.waitForSelector('.modal .away-item [data-aw-del]');
    if (!/いま任せています/.test(await page.textContent('.modal .away-list'))) err('保存した任せる期間に「いま任せています」が出ない');
    await page.click('.modal [data-aw-del]');
    const awDel = await page.textContent('.modal .away-list');
    if (/いま任せている期間はありません/.test(awDel) || !/保存すると取り消します/.test(awDel) || !(await page.$('.modal [data-aw-undo]'))) err('取り消して保存していない任せが「ありません」と出る／「保存すると取り消します」「もどす」がない: ' + awDel);
    await page.keyboard.press('Escape');
    if (await awQ('取り消してEsc', /任せる期間を保存しないで閉じますか/)) await topModal(page).locator('button', { hasText: '保存しないで閉じる' }).click();
    const meAway = ((await api(page, 'master.load', {})).users || []).find(u => u.email === U.director);
    if (!meAway || !(Array.isArray(meAway.away) ? meAway.away : []).some(a => a && a.to === U.leader2 && !a.ended)) err('取り消して保存しないで閉じたのに、任せが消えた: ' + JSON.stringify(meAway && meAway.away));
    if (await page.locator('.modal').count()) await page.keyboard.press('Escape');
    // 職員の変更（主任の不在）：足した期間は、やめる・「変更の記録」で閉じる前に聞く。保存しないで閉じると、保存されない
    await t.nav(page, '/master/users');
    await page.click(`#ms-body [data-e="${U.leader}"]`);
    await page.waitForSelector('.modal #mu-away-field #aw-to');
    await page.selectOption('.modal #mu-away-field #aw-to', U.director);
    await page.click('.modal #mu-away-field #aw-add');
    await page.waitForSelector('.modal #mu-away-field .away-item');
    await topModal(page).locator('.btn-row [data-close]').last().click();
    if (await awQ('職員の変更で任せる期間を足してやめる', /任せる期間を保存しないで閉じますか/)) await topModal(page).locator('button', { hasText: 'もどる' }).click();
    await page.click('.modal #mu-hist');
    if (await awQ('職員の変更で任せる期間を足して「変更の記録」', /任せる期間を保存しないで閉じますか/)) await topModal(page).locator('button', { hasText: '保存しないで閉じる' }).click();
    await page.waitForFunction(() => /変更の記録/.test((document.querySelector('.modal h2') || {}).textContent || ''), null, { timeout: 8000 }).catch(() => err('保存しないで閉じたあと、変更の記録が開かない'));
    while (await page.locator('.modal').count()) await topModal(page).locator('.modal-head [data-close]').click();
    const ldAway = ((await api(page, 'master.load', {})).users || []).find(u => u.email === U.leader);
    if (ldAway && (Array.isArray(ldAway.away) ? ldAway.away : []).some(a => a && !a.ended)) err('職員の変更で保存しないで閉じた任せが保存された: ' + JSON.stringify(ldAway.away));
    // 利用を止める（主任。共有が4件ある）。ドライブを呼ぶたびに8秒（モックの時計）かかるようにして、20秒では外しきれないようにする
    await t.server.set({ driveCallMs: 8000 });
    await t.nav(page, '/master/users');
    // スマホの職員の一覧は1人ずつのカード（横にすべらせなくても「変更」に届く）
    await page.waitForSelector('#ms-body .mu-cards .mu-card');
    if (await page.$('#ms-body .mu-table')) err('スマホなのに職員の表が出ている（カードにならない）');
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (over > 1) err('職員の一覧が横にはみ出している: ' + over + 'px');
    const cardBtn = await page.locator(`#ms-body .mu-cards [data-e="${U.leader}"]`).boundingBox();
    if (!cardBtn || cardBtn.x + cardBtn.width > 390) err('カードの「変更」が画面の外にある');
    await t.shot(page, 'phone_user_cards', { widths: [390, 360] });
    await page.click(`#ms-body .mu-cards [data-e="${U.leader}"]`);
    await page.waitForSelector('.modal [data-tr="stop"]');
    // 園長は異動先の園を選べないので、「異動する」を出さず、本部・管理者が行うと知らせる
    if (await page.$('.modal [data-tr="move"]')) err('園長に「異動する」が出ている（異動先を選べない）');
    if (!/ほかの園への異動は、本部・管理者が行います。/.test(await topModal(page).locator('.modal-body').textContent())) err('園長の画面に、異動は本部・管理者が行う知らせがない');
    await page.click('.modal [data-tr="stop"]');
    await page.waitForSelector('.modal .tr-prev li', { timeout: 10000 });
    const sp = await page.textContent('.modal .tr-prev');
    if (!/利用を止めると、この人に共有していたドライブのファイル（\d+件）も見られなくなります。/.test(sp)) err('利用を止める確かめの文がちがう: ' + sp);
    await t.shot(page, 'phone_user_stop_dialog', { widths: [390, 360] });
    const undo = await t.delayApi(page, 'shares.step', 1200);
    await page.click('.modal #tr-ok');
    let sawProgress = '';
    try {
      await page.waitForFunction(() => /ドライブの共有を外しています（\d+件中 \d+件）/.test((document.querySelector('#overlay-msg') || {}).textContent || '') && !document.getElementById('overlay').hidden, null, { timeout: 30000 });
      sawProgress = await page.textContent('#overlay-msg');
      await t.shot(page, 'phone_user_stop_progress', { widths: [] });
    } catch (e) { err('「ドライブの共有を外しています（n件中 m件）」が出ない'); }
    const tt = await toast(page, /利用を止めました。共有していたファイル \d+件の共有を外しました。/, '利用を止めた');
    await undo();
    await t.server.set({ driveCallMs: 0 });
    if (sawProgress && tt) console.log('   ' + sawProgress + ' → ' + tt);
    const left = await api(page, 'master.load', {});
    const lr = (left.users || []).find(u => u.email === U.leader);
    if (!lr || lr.status !== 'stopped') err('主任の利用が止まっていない: ' + (lr && lr.status));
    await ctx.close();
  }

  /* 8b. 管理者（スマホ）：利用を止めたあと、のこりの共有を外すあいだにドライブが外せなかった → 消える知らせでなく、外せなかった数のシート（見直し2・G2） */
  {
    // すべてのクラスの保育者が、保管したPDFを3つ開く（共有が3件）
    const S8 = await t.open('staffAll', pc);
    for (const id of [R.R1, R.R3, R.R4]) {
      const o = await api(S8.page, 'export.open', { id, kind: 'pdf' });
      if (o.__error) err('すべてのクラスの保育者が保管したPDFを開けない（' + id + '）: ' + o.message);
    }
    await S8.ctx.close();
    const { ctx, page } = await t.open('admin', phone);
    // ドライブを呼ぶたびに25秒（モックの時計）：止める手続きの20秒では1件も外せず、shares.step は1回に1件ずつ外す
    await t.server.set({ driveCallMs: 25000 });
    // 画面が続けて呼ぶ1回めの shares.step のときだけ、ドライブが外せないエラーを返す（受けついだ共有など）
    let steps = 0;
    const failFirstStep = async (route) => {
      let b = null;
      try { b = route.request().postDataJSON(); } catch (e) { b = null; }
      if (b && b.fn === 'api' && b.args && b.args[0] === 'shares.step' && ++steps === 1) {
        await t.server.set({ driveRemoveFail: 1, driveRemoveFailMsg: 'The permission cannot be deleted because it is inherited (cannotDeletePermission)' });
      }
      await route.continue();
    };
    await page.route('**/__run', failFirstStep);
    try {
      await t.nav(page, '/master/users');
      await page.waitForSelector(`#ms-body [data-e="${U.staffAll}"]`);
      await page.click(`#ms-body [data-e="${U.staffAll}"]`);
      await page.waitForSelector('.modal [data-tr="stop"]');
      await page.click('.modal [data-tr="stop"]');
      await page.waitForSelector('.modal .tr-prev li', { timeout: 10000 });
      await page.click('.modal #tr-ok');
      const title = 'ドライブの共有を外せなかったものがあります';
      const sheet = await page.waitForFunction(tt => [...document.querySelectorAll('.modal')].some(m => (m.textContent || '').indexOf(tt) >= 0), title, { timeout: 30000 }).then(() => true).catch(() => false);
      if (steps < 1) err('止めたあとに、のこりの共有を shares.step で外していない（準備がちがう）');
      if (!sheet) {
        const now = await page.evaluate(() => { const el = document.querySelector('#toast'); return el && !el.hidden ? el.textContent : '(なし)'; });
        err('のこりの共有を外すあいだに外せなかったのに、シートが出ない（知らせ：' + now + '）');
      } else {
        const txt = await page.textContent('.modal .tr-failed');
        if (!/ドライブの共有を外せなかったものが 1件あります/.test(txt)) err('外せなかった数（1件）がシートに出ない: ' + txt);
        if (!/利用を止めました。共有していたファイル 2件の共有を外しました。/.test(txt)) err('外せた数（2件）がシートに出ない: ' + txt);
        if (/外せなかったものが 0件|0件の共有を外しました/.test(txt)) err('0件の知らせが出ている: ' + txt);
        await t.shot(page, 'phone_user_stop_failed', { widths: [390, 360] });
        if (!(await page.locator('.modal button', { hasText: 'ドライブの共有を開く' }).count())) err('外せなかったシートに「ドライブの共有を開く」がない');
      }
    } finally {
      await page.unroute('**/__run', failFirstStep);
      await t.server.set({ driveCallMs: 0, driveRemoveFail: 0, driveRemoveFailMsg: '' });
    }
    await ctx.close();
  }

  /* 9. 園長（PC）：クラスの進級先・園の保育日 */
  {
    const { ctx, page } = await t.open('director', pc);
    await t.nav(page, '/master/classes');
    await page.click(`#ms-body [data-e="${st.seed.hiyoko}"]`);
    await page.waitForSelector('.modal #me-promotes');
    if (!(await page.isChecked(`.modal [data-pt="${st.seed.usagi}"]`))) err('ひよこ組の進級先（うさぎ組）にチェックがない');
    await t.shot(page, 'pc_class_promotes');
    await topModal(page).locator('[data-close]').last().click();
    await t.nav(page, '/master/facilities');
    await page.click(`#ms-body [data-e="${st.seed.f1}"]`);
    await page.waitForSelector('.modal #me-open');
    await page.check('.modal [data-od="土"]');
    await page.click('.modal #me-ok');
    await t.waitIdle(page);
    await page.waitForFunction(() => /保育日：月・火・水・木・金・土/.test(document.querySelector('#ms-body').textContent), null, { timeout: 8000 })
      .catch(() => err('園の保育日（土曜日）が一覧に出ない'));
    // 独自の書式の「この書式の書類を見られる人」（spec 1.2・2.4）：書式の画面で「担当クラスの書類」を選んで保存できる。
    // 担当クラスのない看護師の「書類をつくる」では、その書式は灰色（理由つき）
    const cls = await api(page, 'templates.save', { template: { docType: 'custom', facilityId: st.seed.f1, name: 'クラスの連絡ノート', fields: [{ key: 'body', label: '内容', type: 'textarea' }], print: {} } });
    if (cls.__error) err('独自の書式を作れない: ' + cls.message);
    else {
      await t.nav(page, '/template/' + cls.id);
      await page.waitForSelector('#te-view');
      if ((await page.inputValue('#te-view')) !== 'facility') err('新しい独自の書式の見られる人が「園全体の書類」になっていない');
      await page.selectOption('#te-view', 'class');
      await page.locator('#te-view').scrollIntoViewIfNeeded();
      await t.shot(page, 'pc_template_view', { widths: [390, 360] });
      await page.click('#te-save');
      await t.waitIdle(page);
      const saved = await api(page, 'templates.get', { id: cls.id });
      if (saved.view !== 'class') err('書式の「この書式の書類を見られる人」が保存されない: ' + saved.view);
      const N = await t.open('staffNurse', phone);
      await t.nav(N.page, '/make');
      await N.page.waitForSelector(`[data-make="custom:${cls.id}"]`, { timeout: 10000 }).catch(() => null);
      const card = N.page.locator(`[data-make="custom:${cls.id}"]`);
      if (!(await card.count())) err('看護師の「書類をつくる」に、担当クラスの書類の書式が出ない（灰色で出るはず）');
      else if (!/担当クラスがある人が作ります/.test(await card.innerText())) err('担当クラスのない看護師に、担当クラスの書類の書式が灰色で出ない: ' + (await card.innerText()));
      await N.ctx.close();
    }
    await ctx.close();
  }

  /* 10. 管理者の設定：見える範囲・ドライブの共有（毎晩の自動処理）・休園日・動作の点検 */
  {
    const { ctx, page } = await t.open('admin', pc);
    await t.nav(page, '/settings');
    await page.waitForSelector('#st-vis');
    if (!(await page.$('#st-integrity'))) err('設定に、アプリの外で内容が変わった書類のお知らせがない');
    const vis = await page.textContent('#st-vis');
    for (const w of ['担当クラスの書類と、園全体の書類（おすすめ）', '同じ園のすべての記録（今までと同じ）', '延長保育やフリーの先生は、職員の画面で『すべてのクラス』を選んでください。前の年度・前のクラスの記録は、担任だった期間の分だけ見られます。', '本部・経営の人が園の記録を直せる']) {
      if (vis.indexOf(w) < 0) err('見える範囲のカードに「' + w + '」がない');
    }
    await page.locator('#st-vis').scrollIntoViewIfNeeded();
    await t.shot(page, 'pc_settings_visibility');
    await elShot(page, '#st-vis', 'pc_settings_visibility_card');
    await page.check('#st-vis input[value="facility"]');
    await page.click('#st-vis-save');
    await t.waitIdle(page);
    await toast(page, /見える範囲を保存しました/, '見える範囲（園全体）');
    await page.check('#st-vis input[value="class"]');
    await page.click('#st-vis-save');
    await topModal(page).locator('button', { hasText: 'せまくする' }).click();
    await t.waitIdle(page);
    await toast(page, /見える範囲を保存しました/, '見える範囲（担当クラス）');
    // ドライブの共有：毎晩の自動処理の状態と、始める
    await page.waitForSelector('#st-jobs .notice', { timeout: 10000 });
    if (!/毎晩の自動処理/.test(await page.textContent('#st-jobs'))) err('毎晩の自動処理の状態が出ない');
    await page.click('#jb-install');
    await t.waitIdle(page);
    await toast(page, /毎晩の自動処理を始めました/, '毎晩の自動処理を始める');
    if (/まだ始めていません/.test(await page.textContent('#st-jobs'))) err('始めたのに「まだ始めていません」のまま');
    // 残す共有：消す人がいるときは、先に何が起きるかを知らせる（フォルダとデータのスプレッドシートの共有は外さない）
    await page.fill('#st-keep', 'backup@example-hoiku.jp');
    await page.click('#st-shares-save');
    await t.waitIdle(page);
    await toast(page, /共有の設定を保存しました/, '残す共有を足す');
    await page.fill('#st-keep', '');
    await page.click('#st-shares-save');
    try {
      await page.waitForFunction(() => /「残す共有」から外しますか？/.test((Array.from(document.querySelectorAll('.modal')).pop() || {}).textContent || ''), null, { timeout: 5000 });
      const cm = await topModal(page).textContent();
      if (!/backup@example-hoiku\.jp/.test(cm) || !/フォルダとデータのスプレッドシートの共有は外しません/.test(cm)) err('残す共有から外す確かめの文がちがう: ' + cm.slice(0, 200));
      await topModal(page).locator('button', { hasText: '外す' }).last().click();
      await t.waitIdle(page);
      await toast(page, /共有の設定を保存しました/, '残す共有から外す');
    } catch (e) { err('残す共有から人を消すとき、確かめが出ない'); }
    await page.locator('#st-shares').scrollIntoViewIfNeeded();
    await elShot(page, '#st-shares', 'pc_settings_shares_card');
    // 導入の準備の項目は、押せる大きさ（44px）で、中の名前（selfTest など）を出さない
    const ckH = await page.$$eval('.checklist li .btn', bs => bs.map(b => Math.round(b.getBoundingClientRect().height)));
    if (ckH.some(h => h < 44)) err('導入の準備の項目のボタンが 44px より低い: ' + ckH.join(','));
    if (/selfTest/.test(await page.textContent('.checklist').catch(() => ''))) err('導入の準備に「selfTest」の名前が出ている');
    // 休園日：今年の祝日を入れる → 保存（日付の順にそろう）
    await page.click('#st-holidays');
    const cd = await page.inputValue('#st-closed-in');
    if (!/^\d{4}-\d{2}-\d{2} \S+/m.test(cd)) err('今年度の祝日が入らない: ' + cd.slice(0, 80));
    const today = await page.evaluate(() => todayIso());
    if (cd.split('\n').some(l => l.slice(0, 10) < today)) err('過ぎた祝日まで入った: ' + cd.slice(0, 80));
    await page.click('#st-closed-save');
    await t.waitIdle(page);
    await toast(page, /休園日を保存しました/, '休園日');
    // 動作の点検（まだ点検していない）
    if (!/動作の点検（最後の結果）/.test(await page.textContent('#st-selftest'))) err('動作の点検のカードがない');
    await page.locator('#st-closed').scrollIntoViewIfNeeded();
    await elShot(page, '#st-closed', 'pc_settings_closed_card');
    await elShot(page, '#st-selftest', 'pc_settings_selftest_card');
    await ctx.close();
  }
  {
    const { ctx, page } = await t.open('admin', phone);
    await t.nav(page, '/settings');
    await page.waitForSelector('#st-selftest');
    await t.noOverflow(page, 'phone_settings_b', [390, 360]);
    await ctx.close();
  }
  // スマホの職員の一覧：「1人1アカウントにする」の案内とボタンが、はば 360px でも画面の中におさまる（済みの印を消して出す）
  await t.server.set({ props: { ACCOUNTS_CHECKED: null } });
  {
    const { ctx, page } = await t.open('admin', Object.assign({}, phone, { viewport: { width: 360, height: 780 } }));
    await t.nav(page, '/master/users');
    try {
      await page.waitForSelector('#ms-accounts #ms-acc-ok', { timeout: 8000 });
      const edge = await page.$$eval('#ms-accounts, #ms-accounts .small, #ms-acc-ok', els => Math.max.apply(null, els.map(e => e.getBoundingClientRect().right)));
      if (edge > 360) err('はば 360px で「1人1アカウントにする」の案内が画面の外にはみ出す（右はし ' + Math.round(edge) + 'px）');
      await page.locator('#ms-accounts').scrollIntoViewIfNeeded();
      await t.shot(page, 'phone_users_accounts', { widths: [390, 360] });
    } catch (e) { err('スマホの職員の一覧に「1人1アカウントにする」の案内が出ない: ' + e.message); }
    await ctx.close();
  }

  /* 11. 試行のようす・職員からの声（管理者・本部） */
  {
    const { ctx, page } = await t.open('admin', pc);
    await t.nav(page, '/dashboard');
    await page.waitForSelector('#db-trial', { timeout: 8000 }).catch(() => err('園の状況に「試行のようす」の入口がない'));
    // 保存の混み合い：次の保存が、ほかの保存が終わるのを7秒待った（spec 5.6。操作記録に「保存の順番を長く待った」→ 試行のようす）
    await t.server.set({ lockWaitMs: 7000 });
    // （書きこみのある操作で。設定の保存は、同じ値なら書かないのでロックを取らない）
    const lw = await api(page, 'feedback.add', { text: '保存に少し時間がかかったことがあります。', route: '/trial', device: 'PC' });
    if (lw.__error) err('ロックを待った保存ができない: ' + lw.message);
    await t.server.set({ lockWaitMs: 0 });
    await t.nav(page, '/trial');
    await page.waitForSelector('.trial-grid .stat', { timeout: 10000 });
    const tr = await page.textContent('#tr-out');
    for (const w of ['書きはじめから提出まで（中央値', '提出から確認まで', '差し戻し', '確かめた要確認', 'AIの使われ方（機能ごと）', '職員からの声 2件']) if (tr.indexOf(w) < 0) err('試行のようすに「' + w + '」がない');
    const lk = await page.textContent('.trial-lock').catch(() => '');
    if (!/保存の混み合い/.test(lk) || !/5秒より長く待った保存 1回/.test(lk) || !/いちばん長くて 7秒/.test(lk)) err('試行のようすに保存の混み合いが出ない: ' + lk);
    await t.shot(page, 'pc_trial_measures');
    await page.click('#tr-out [data-path="/feedback"]');
    await t.waitIdle(page);
    await page.waitForSelector('.fb-item');
    const fbt = await page.textContent('#fb-list');
    if (!/表がせまくて書きにくい/.test(fbt) || !/\/make\/weekly/.test(fbt)) err('職員からの声の一覧に、送った文と画面が出ない: ' + fbt.slice(0, 200));
    await t.shot(page, 'pc_feedback_list');
    await page.click('.fb-item [data-mark="done"]');
    await t.waitIdle(page);
    await toast(page, /「対応した」にしました/, '職員からの声を対応した');
    await ctx.close();
  }
  {
    const { ctx, page } = await t.open('hqF1', phone);
    await t.nav(page, '/trial');
    await page.waitForSelector('.trial-grid .stat', { timeout: 10000 });
    // 書類の種類の名前は「…」で切らずに折り返す
    const cut = await page.$$eval('.trial-bars .bar-row .lbl', xs => xs.filter(x => x.scrollWidth > x.clientWidth + 1).map(x => x.textContent));
    if (cut.length) err('試行のようすの棒グラフの名前が切れている: ' + cut.join(','));
    await t.shot(page, 'phone_trial_measures_hq', { widths: [390, 360] });
    await ctx.close();
  }

  /* 12. 担当する園が決まっていない本部の人：ホームに「担当する園が決まっていません。…」 */
  {
    const adm = await t.open('admin', pc);
    const r = await api(adm.page, 'master.user', { item: { email: U.hqF1, name: '岡田 誠', role: 'hq', facilityId: '', scope: '' } });
    if (r.__error) err('本部の人の担当範囲を空にできない: ' + r.message);
    await adm.ctx.close();
    const { ctx, page } = await t.open('hqF1', phone);
    const txt = await page.textContent('#adm-banners').catch(() => '');
    if (!/担当する園が決まっていません。管理者に担当範囲を設定してもらってください。/.test(txt)) err('担当する園のない本部の人に、知らせが出ない: ' + txt);
    await t.shot(page, 'phone_hq_no_scope', { widths: [390, 360] });
    await ctx.close();
  }
};
