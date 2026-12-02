/**
 * 画面の流れの確認 — 担当：WS-D（spec 6.5 Navigation / Drafts / Timeouts / Duplicates, clock, version banner, maintenance banner / Feedback / Lockout）
 *  1〜6 ホーム・書類をつくる・メニュー・使い方・1枚ガイド・こまったこと
 *  7〜8 書きかけ（読み込み直し・保存で消える・電波がない・72時間と共有アカウントの12時間・ほかの人・メニューから消す）
 *  9 同じ日誌（records.find）  10 開いたまま日付が変わる（/__clock）  11 時間切れ（delayApi('records.save', 50秒)・AI はやり直さない）
 *  12 切れた保存のやり直し  13 新しい版・更新中・ログイン切れ  14 今日の引き継ぎ  15 利用が止められた
 * WS-E の保存の強さ（saveId）・WS-B の引き継ぎ（handover.*）がまだのサーバーでは、その確かめだけを書き出して飛ばします。
 * 保存の時間切れは本当に45秒待つので、このファイルは数分かかります。
 */
'use strict';
module.exports = async function (t) {
  const { errors, shot, nav, waitIdle, noOverflow, devices } = t;
  const phone = devices['iPhone 13'];
  const pc = { viewport: { width: 1280, height: 900 } };
  const err = (m) => errors.push('[nav] ' + m);
  const TYPES = ['diary', 'incident', 'weekly', 'monthly', 'notice', 'newsletter', 'event', 'minutes', 'custom'];
  const title = (page) => page.locator('#page-title').innerText();
  /** 書類をつくるのカード（よく作る書類ではなく、まとまりの中のもの） */
  const card = (page, key) => page.locator(`.mk-sec[data-group] [data-make="${key}"]`).first();
  const toastText = async (page) => { await page.waitForSelector('#toast:not([hidden])', { timeout: 4000 }); return page.locator('#toast').innerText(); };
  /** わざと通信を切った区間で、ブラウザが出す知らせ（Failed to load resource: net::ERR_…）は失敗に数えない（from：区間のはじめの errors の数） */
  const dropNetErrors = (from) => { for (let i = errors.length - 1; i >= from; i--) if (/Failed to load resource: net::ERR_(INTERNET_DISCONNECTED|CONNECTION_RESET|FAILED)/.test(errors[i])) errors.splice(i, 1); };
  const call = (page, action, payload) => page.evaluate(([a, p]) => call(a, p).then(r => ({ ok: true, r }), e => ({ ok: false, code: e.code, msg: e.message })), [action, payload || {}]);

  /* ---------- 1. 準備：主任が園の独自の書式（保健日誌）を作る ---------- */
  {
    const { ctx, page } = await t.open('leader', pc);
    const r = await call(page, 'templates.save', { template: { docType: 'custom', facilityId: (await page.evaluate(() => user().facilityId)), name: '保健日誌', fields: [{ key: 'subject', label: '件名', type: 'text', required: true }, { key: 'body', label: '内容', type: 'textarea' }] } });
    if (!r.ok) err('書式を作れない: ' + r.msg);
    await ctx.close();
  }

  /* ---------- 2. 保育者（スマホ）：下のメニュー5つ・ホームの「書類をつくる」・ハブのすべての書類 ---------- */
  {
    const { ctx, page } = await t.open('staff', phone);
    await noOverflow(page, 'phone_home_smoke', [390, 360]);
    await shot(page, 'phone_home_smoke', { widths: [360] });
    // 下のメニュー：ホーム／つくる／AIに相談／さがす／メニュー、どれも 44px 以上（390px と 360px）
    for (const w of [390, 360]) {
      await page.setViewportSize({ width: w, height: 844 });
      await page.waitForTimeout(150);
      const tabs = await page.$$eval('.bottomnav button', bs => bs.map(b => { const r = b.getBoundingClientRect(); return { t: b.innerText.trim(), w: r.width, h: r.height, p: b.dataset.path }; }));
      const labels = tabs.map(x => x.t).join('/');
      if (labels !== 'ホーム/つくる/AIに相談/さがす/メニュー') err('下のメニューの並び（' + w + 'px）: ' + labels);
      tabs.forEach(x => { if (x.w < 44 || x.h < 44) err('下のメニューが 44px より小さい（' + w + 'px）: ' + JSON.stringify(x)); });
    }
    await page.setViewportSize(phone.viewport);
    // ホームの最初のタイルは「書類をつくる」
    const first = await page.locator('#view .tile').first().getAttribute('data-path');
    if (first !== '/make') err('ホームの最初のタイルが「書類をつくる」でない: ' + first);
    // 「つくる」→ 書類をつくる
    await page.click('.bottomnav button[data-path="/make"]');
    await page.waitForSelector('.mk-grid');
    await waitIdle(page);
    if ((await title(page)) !== '書類をつくる') err('「つくる」で書類をつくるが開かない: ' + (await title(page)));
    const on = await page.locator('.bottomnav button.on').getAttribute('data-path');
    if (on !== '/make') err('下のメニューで「つくる」に印がない: ' + on);
    // まとまり（毎日の記録・計画・保護者へ・行事・会議・園の書式・まよったら）。本部の書類は出ない
    const groups = await page.$$eval('.mk-sec[data-group]', ss => ss.map(s => s.dataset.group));
    if (groups.join(',') !== 'daily,plan,parents,events,forms,unsure') err('まとまりの並び: ' + groups.join(','));
    const top = await page.$$eval('.mk-top [data-make]', bs => bs.map(b => b.dataset.make));
    if (!top.length || top.length > 4 || top[0] !== 'diary') err('よく作る書類: ' + top.join(','));
    // 札：「下書き n」「前回 m/d」（お試しデータの先生は、週案の下書きと日誌がある）
    const badges = await page.locator('.mk-sec[data-group="plan"] [data-make="weekly"] .mk-badges').innerText().catch(() => '');
    if (!/下書き 1/.test(badges) || !/前回 \d+\/\d+/.test(badges)) err('週案のカードの札: ' + badges);
    // 独自の書式は自分の名前のカードで
    const tplKey = await page.$$eval('.mk-sec[data-group="forms"] [data-make^="custom:"]', bs => bs.map(b => ({ k: b.dataset.make, t: b.querySelector('.t').innerText })));
    const hoken = tplKey.find(x => x.t === '保健日誌');
    if (!hoken) err('独自の書式（保健日誌）のカードがない: ' + JSON.stringify(tplKey));
    if (tplKey.some(x => /法人標準/.test(x.t))) err('「その他の書類（法人標準）」が「その他の書類」と2枚になっている');
    await shot(page, 'phone_make_hub', { widths: [390, 360] });
    // どの種類も作れて、押すと「〇〇をつくる」が開く
    const blocked = await page.$$eval('.mk-card.blocked', bs => bs.map(b => b.dataset.make));
    if (blocked.length) err('保育者に灰色のカード: ' + blocked.join(','));
    for (const k of TYPES) {
      const label = await card(page, k).locator('.t').innerText();
      await card(page, k).click();
      await page.waitForSelector('#mk-fields');
      await waitIdle(page);
      const tt = await title(page);
      if (tt !== label.replace(/\s/g, '') + 'をつくる') err(k + ' のカードで開いた画面: ' + tt + '（' + label + '）');
      await nav(page, '/make');
      await page.waitForSelector('.mk-grid');
    }
    if (hoken) {
      await card(page, hoken.k).click();
      await page.waitForSelector('#mk-fields');
      await waitIdle(page);
      const tt = await title(page);
      const tid = await page.evaluate(() => E.templateId);
      if (tt !== '保健日誌をつくる' || 'custom:' + tid !== hoken.k) err('保健日誌のカードで開いた画面: ' + tt + ' ' + tid);
      if (!(await page.locator('[data-key="subject"]').count())) err('保健日誌の項目（件名）が出ない');
      await nav(page, '/make');
    }
    // 「まよったら」は AIに相談へ
    await card(page, 'consult').click();
    await page.waitForTimeout(500);
    if (!/^\/consult/.test(await page.evaluate(() => S.route))) err('「まよったら」が AIに相談を開かない');

    // メニュー：つくる・こまったとき（使い方・1枚ガイド・こまったこと・ほしいこと）
    await page.click('.bottomnav button[data-path="/menu"]');
    await page.waitForSelector('.menu-group');
    const menu = await page.locator('#view').innerText();
    ['書類をつくる', '保育日誌', 'ヒヤリハット', 'AIに相談', '使い方', '保育者のための1枚ガイド', 'こまったこと・ほしいこと'].forEach(x => { if (menu.indexOf(x) < 0) err('メニューに「' + x + '」がない'); });
    if (menu.indexOf('園長・主任のための1枚ガイド') >= 0) err('保育者のメニューに園長・主任のガイドが出た');
    if (/^\s*週案\s*$/m.test(menu)) err('メニューの「つくる」に週案が残っている（書類をつくるにまとめる）');
    await shot(page, 'phone_menu');

    // AIに相談の「書類にする」にも月案（すべての種類が同じまとまりで出る）
    await nav(page, '/consult/new');
    await page.waitForSelector('#cs-text');
    await page.fill('#cs-text', '来月の月案で、寒さの中でも体を動かして遊ぶねらいを考えたい');
    await page.click('#cs-send');
    await page.waitForSelector('.msg.assistant [data-doc]', { timeout: 20000 });
    await page.locator('.msg.assistant [data-doc]').last().click();
    await page.waitForSelector('.modal [data-make]');
    const docKeys = await page.$$eval('.modal [data-make]', bs => bs.map(b => b.dataset.make));
    TYPES.forEach(k => { if (docKeys.indexOf(k) < 0) err('相談の「書類にする」に ' + k + ' がない: ' + docKeys.join(',')); });
    await shot(page, 'phone_consult_to_document');
    await page.locator('.modal [data-make="monthly"]').click();
    await page.waitForSelector('#mk-fields');
    await waitIdle(page);
    if ((await title(page)) !== '月案をつくる') err('相談から月案が開かない: ' + (await title(page)));
    const refs = await page.evaluate(() => (E.extraRefs || []).map(r => r.title));
    if (refs.indexOf('AIへの相談の答え') < 0) err('相談の答えが書類の材料に入らない: ' + JSON.stringify(refs));
    await page.evaluate(() => { S.dirty = false; });

    // ホームの並びを変えても「書類をつくる」は最初（/prefs では「いつも出ます」のチェックが動かせない）
    const r = await call(page, 'prefs.save', { prefs: { home: ['records', 'diary', 'help'] } });
    if (!r.ok) err('並びを保存できない: ' + r.msg);
    await page.evaluate(p => { S.boot.user.prefs = p; }, r.r);
    await nav(page, '/');
    const tiles = await page.$$eval('#view .tile', ts => ts.map(x => x.dataset.path));
    if (tiles[0] !== '/make' || tiles.slice(1).join(',') !== '/records,/make/diary,/help') err('並びを変えたホームのタイル: ' + tiles.join(','));
    await nav(page, '/prefs');
    const fixed = await page.locator('.pf-fixed').innerText();
    const chk = await page.locator('.pf-always input').evaluate(i => ({ c: i.checked, d: i.disabled }));
    if (!/書類をつくる/.test(fixed) || !/いつも出ます/.test(fixed) || !chk.c || !chk.d) err('ホームの並びの「書類をつくる」: ' + fixed + JSON.stringify(chk));
    await shot(page, 'phone_prefs_make_fixed');
    await ctx.close();
  }

  /* ---------- 3. PC：サイドメニューの「つくる」と、書類をつくる ---------- */
  {
    const { ctx, page } = await t.open('leader', pc);
    const side = await page.$$eval('.side-group', gs => gs.map(g => ({ g: g.querySelector('span').innerText, items: Array.from(g.querySelectorAll('.side-link span:not(.badge)')).map(s => s.innerText) })));
    const make = side.find(x => x.g === 'つくる');
    if (!make || make.items.join('/') !== 'ホーム/書類をつくる/保育日誌/ヒヤリハット/AIに相談') err('サイドメニューの「つくる」: ' + JSON.stringify(make));
    await nav(page, '/make/diary');
    const marked = await page.$$eval('.side-link.on', bs => bs.map(b => b.dataset.path));
    if (marked.join(',') !== '/make/diary') err('日誌の画面で印のつくメニュー: ' + marked.join(','));
    await page.evaluate(() => { S.dirty = false; });
    await nav(page, '/make');
    await page.waitForSelector('.mk-grid');
    await shot(page, 'pc_make_hub');
    await ctx.close();
  }

  /* ---------- 4. 作れない人：本部（hqEdit オフ）・IT担当の管理者・担当クラスのない看護師 ---------- */
  {
    const { ctx, page } = await t.open('hq', pc);
    await nav(page, '/make');
    await page.waitForSelector('.mk-grid');
    for (const k of TYPES) {
      const c = card(page, k);
      const cls = await c.getAttribute('class');
      const why = await c.locator('.mk-why').innerText().catch(() => '');
      if (!/blocked/.test(cls || '') || why.replace(/\s/g, '') !== '本部の方は、園の書類は見ることだけできます') err('本部の ' + k + ' のカード: ' + cls + ' ' + why);
    }
    for (const k of ['hq:minutes', 'hq:notice', 'hq:custom']) {
      if (/blocked/.test((await card(page, k).getAttribute('class')) || '')) err('本部の書類が灰色: ' + k);
    }
    const order = await page.$$eval('.mk-sec[data-group]', ss => ss.map(s => s.dataset.group));
    if (order[0] !== 'hq') err('本部の人には「本部の書類」を先に: ' + order.join(','));
    if (!/本部の方は、園の書類は見ることだけできます/.test(await page.locator('.mk-note').innerText().catch(() => ''))) err('本部の人に上の説明がない');
    await shot(page, 'pc_make_hub_hq_readonly');
    // 灰色のカード（aria-disabled）を押すと理由が出る（画面は変わらない）
    await card(page, 'diary').click({ force: true });
    if (!/見ることだけできます/.test(await toastText(page))) err('灰色のカードを押しても理由が出ない');
    if ((await page.evaluate(() => S.route)) !== '/make') err('灰色のカードで画面が変わった');
    // 本部の書類は、本部（ALL）の場所で開く
    await card(page, 'hq:minutes').click();
    await page.waitForSelector('#mk-fields');
    const fac = await page.evaluate(() => ({ f: E.facilityId, sel: (document.getElementById('mk-fac') || {}).value }));
    if (fac.f !== 'ALL' || fac.sel !== 'ALL') err('本部の会議の記録が本部の場所で開かない: ' + JSON.stringify(fac));
    await page.evaluate(() => { S.dirty = false; });
    // メニュー：本部の人には日誌・ヒヤリハットを出さない。園長・主任のガイドは出る
    const sideItems = await page.$$eval('.side-link', bs => bs.map(b => b.innerText.trim()));
    if (sideItems.indexOf('保育日誌') >= 0) err('本部の人のメニューに保育日誌（作れない）');
    if (sideItems.indexOf('園長・主任のための1枚ガイド') < 0) err('本部の人のメニューに園長・主任のガイドがない');
    await ctx.close();
  }
  {
    const { ctx, page } = await t.open('itAdmin', pc);
    await nav(page, '/make');
    await page.waitForSelector('.mk-grid');
    const whys = await page.$$eval('.mk-card.blocked .mk-why', ws => ws.map(w => w.innerText.replace(/\s/g, '')));
    const all = await page.$$eval('.mk-card[data-make]:not([data-make="consult"])', bs => bs.length);
    if (!whys.length || whys.length !== all || whys.some(w => w !== '記録を扱う担当範囲がありません')) err('IT担当の管理者のカード: ' + whys.length + '/' + all + ' ' + whys.slice(0, 2).join(','));
    // 記録を見られる園がない（WS-B の boot.user.access）ので、今日の引き継ぎの入口も出さない（押すと断られる入口を出さない）
    const side = await page.$$eval('.side-link', bs => bs.map(b => b.innerText.trim()));
    if (side.indexOf('今日の引き継ぎ') >= 0) err('IT担当の管理者のメニューに「今日の引き継ぎ」（記録を見られる園がない）');
    await nav(page, '/handover');
    if (await page.locator('#view .notice.danger').count()) err('IT担当の管理者の /handover が赤いエラー: ' + (await page.locator('#view').innerText()).slice(0, 120));
    await ctx.close();
  }
  {
    const { ctx, page } = await t.open('staffNurse', phone);
    await nav(page, '/make');
    await page.waitForSelector('.mk-grid');
    for (const k of ['diary', 'weekly', 'monthly']) {
      const why = await card(page, k).locator('.mk-why').innerText().catch(() => '');
      if (why.replace(/\s/g, '') !== 'クラスの書類は、担当クラスがある人が作ります') err('看護師の ' + k + ': ' + why);
    }
    for (const k of ['incident', 'notice', 'minutes', 'custom']) {
      if (/blocked/.test((await card(page, k).getAttribute('class')) || '')) err('看護師の ' + k + ' が灰色');
    }
    const top = await page.$$eval('.mk-top [data-make]', bs => bs.map(b => b.dataset.make));
    if (top.some(k => ['diary', 'weekly', 'monthly'].indexOf(k) >= 0) || top.length !== 4) err('看護師のよく作る書類: ' + top.join(','));
    await shot(page, 'phone_make_hub_nurse');
    const tiles = await page.evaluate(() => { go('/', { force: true }); return new Promise(r => setTimeout(() => r(Array.from(document.querySelectorAll('#view .tile')).map(x => x.dataset.path)), 900)); });
    if (tiles.indexOf('/make/diary') >= 0) err('看護師のホームに日誌のタイル（作れない）');
    await ctx.close();
  }

  /* ---------- 5. 使い方と1枚ガイド（A4・1枚） ---------- */
  {
    const { ctx, page } = await t.open('director', pc);
    await nav(page, '/help');
    const help = await page.locator('#view').innerText();
    ['確かめること（要確認）と『いまは分からない』', '提出・差し戻し・再確認待ち', '直す（確認をやり直す）と、直す理由', '保存する と AIで要約して保存', '文字だけ読む と AIで読む',
      '録音・話して入力で、どこに声が送られるか', '見える範囲（担当クラスと園全体）', '今日の引き継ぎ', '共有のiPadで書くとき（記入者）', '書きかけが端末に残るしくみと、消し方',
      '確認印は1件ずつ・版に押す', '確認中のまま提出された項目', '不在のあいだ確認を任せる', '確認した版を印刷', '用紙合わせ（かんたん）'].forEach(x => { if (help.indexOf(x) < 0) err('使い方に「' + x + '」がない'); });
    await shot(page, 'pc_help');
    for (const who of ['staff', 'leader']) {
      await nav(page, '/guide/' + who);
      await page.waitForSelector('.guide-sheet');
      await page.waitForTimeout(400);
      const n = await page.$$eval('.gs-topic', x => x.length);
      if (n !== (who === 'staff' ? 10 : 8)) err('1枚ガイド（' + who + '）の話題の数: ' + n);
      if (who === 'staff') await shot(page, 'pc_guide_staff');
      await page.emulateMedia({ media: 'print' });
      const fit = await page.evaluate(() => { const g = document.querySelector('.gs-grid'), s = document.querySelector('.guide-sheet'); return { g: g.scrollHeight - g.clientHeight, s: s.scrollHeight - s.clientHeight }; });
      if (fit.g > 1 || fit.s > 1) err('1枚ガイド（' + who + '）が紙からはみ出す: ' + JSON.stringify(fit));
      const pdf = t.pdfMediaBox(await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true }));
      if (!pdf.singleA4) err('1枚ガイド（' + who + '）が A4・1枚にならない: ' + JSON.stringify({ pages: pdf.pages, boxes: pdf.boxes.slice(0, 2) }));
      await page.emulateMedia({ media: 'screen' });
    }
    await ctx.close();
  }
  {
    const { ctx, page } = await t.open('staff', phone);
    await nav(page, '/guide/staff');
    await page.waitForSelector('.guide-sheet');
    await shot(page, 'phone_guide_staff', { widths: [390, 360] });
    await ctx.close();
  }

  /* ---------- 6. こまったこと・ほしいこと（画面の下・メニューから。保存は WS-B の feedback.add） ---------- */
  {
    const { ctx, page } = await t.open('staff', phone);
    await nav(page, '/make');
    await page.waitForSelector('.mk-grid');
    const foot = await page.evaluate(() => { const v = document.getElementById('view'); return v.lastElementChild && v.lastElementChild.id; });
    if (foot !== 'view-foot') err('画面のいちばん下に「こまったこと・ほしいこと」がない: ' + foot);
    await page.click('#view-foot [data-feedback]');
    await page.waitForSelector('#fb-text');
    const label = await page.locator('.modal').innerText();
    if (label.indexOf('この画面の場所を一緒に送る（書いた内容は送りません）') < 0) err('こまったことのシートにチェックの文がない');
    if (!(await page.locator('#fb-where').isChecked())) err('「この画面の場所を一緒に送る」がはじめから入っていない');
    await page.fill('#fb-text', '日誌の出欠を毎日同じように書くのが手間です');
    await shot(page, 'phone_feedback');
    const ready = (await call(page, 'feedback.list', {})).code !== 'NOT_READY' || (await call(page, 'feedback.add', {})).code !== 'NOT_READY';
    // WS-B を取りこんだあと（spec 7.6 の D × B）：意見の保存は使えるはず
    if (!ready) err('feedback.add が NOT_READY のまま（WS-B の意見の保存を取りこんだあと）');
    await page.click('#fb-send');
    const msg = await toastText(page);
    if (!ready) {
      console.log('    （feedback.add はまだ NOT_READY：送ったあとの一覧の確認は WS-B を取りこんでから。いまは「準備中」と出て、書いた文が残ること）');
      if (!/準備中/.test(msg)) err('NOT_READY のときの知らせ: ' + msg);
      if ((await page.inputValue('#fb-text')) === '') err('送れなかったのに、書いた文が消えた');
    } else {
      if (msg.indexOf('ありがとうございます。本部に届きました。') < 0) err('送ったあとの知らせ: ' + msg);
      await ctx.close();
      const a = await t.open('admin', pc);
      const res = await call(a.page, 'feedback.list', {});
      const items = res.ok ? (Array.isArray(res.r) ? res.r : (res.r.items || [])) : [];
      const it = items.find(x => x.text === '日誌の出欠を毎日同じように書くのが手間です');
      if (!it || it.route !== '/make') err('本部の一覧に、場所つきで出ない: ' + JSON.stringify(it || res).slice(0, 200));
      const hasPage = await a.page.evaluate(() => !!match('/feedback') && match('/feedback').r.pattern === '/feedback');
      if (!hasPage) err('管理者の「職員からの声」（/feedback）の画面がない（WS-B）');
      if (hasPage) {
        await nav(a.page, '/feedback');
        const fbView = await a.page.locator('#view').innerText();
        if (fbView.indexOf('日誌の出欠を毎日同じように書くのが手間です') < 0) err('/feedback に送った声が出ない');
        // 送った画面の場所も一緒に出る（spec 6.5：the admin /feedback lists it with the route）
        else if (!/画面 \/make/.test(fbView)) err('/feedback に送った画面の場所（/make）が出ない: ' + fbView.slice(0, 200));
      }
      await a.ctx.close();
    }
    if (!ready) await ctx.close();
  }

  /* ---------- 準備：WS-E の保存の強さ（自分の前の保存 prevSaveId だけなら、古い版でも別保存にしない）がサーバーにあるか ----------
     同じ内容のやり直しは、前の版のサーバーでも「変わっていない」になるので別保存はできない。
     返事が届かなかったあとに書き足して保存するときは WS-E の prevSaveId が要るので、取りこむ前はその確かめだけを飛ばす */
  const idem = await (async () => {
    await t.server.reset();
    const { ctx, page } = await t.open('staff', pc);
    const fid = await page.evaluate(() => user().facilityId);
    const c = s => ({ date: '2026-01-05', kind: '職員会議', agenda: '保存の強さ', summary: s });
    const a = await call(page, 'records.save', { docType: 'minutes', facilityId: fid, content: c('1') });
    const v = a.r.version;
    const b1 = await call(page, 'records.save', { id: a.r.id, docType: 'minutes', facilityId: fid, baseVersion: v, saveId: 'sv-probe-000001', content: c('2') });
    const b2 = await call(page, 'records.save', { id: a.r.id, docType: 'minutes', facilityId: fid, baseVersion: v, saveId: 'sv-probe-000002', prevSaveId: 'sv-probe-000001', content: c('3') });
    await ctx.close();
    const ok = b1.ok && b2.ok && b2.r.id === a.r.id && !b2.r.conflict;
    if (!ok) console.log('    （WS-E の保存の強さ（prevSaveId）はまだ：返事が切れたあとに書き足した保存が別保存にならないことは、取りこんでから確かめる）');
    return ok;
  })();

  /* ---------- 7. 書きかけ（spec 4.4・N2）：読み込み直しても戻せる・保存したら消える・電波がないとき・ほかの人には出さない ---------- */
  {
    await t.server.reset();
    const { ctx, page } = await t.open('staff', phone);
    await nav(page, '/make/incident');
    await page.waitForSelector('#mk-fields');
    await page.fill('[data-key="situation"]', 'すべり台の階段で足をすべらせそうになった（書きかけ）');
    await page.waitForTimeout(2000); // 入力が止まって1.5秒で、この端末に残る
    let keys = await draftKeys(page);
    if (keys.length !== 1 || keys[0].indexOf('hoiku-draft:' + t.U.staff + ':new:incident:') !== 0) err('書きかけが端末に残らない: ' + JSON.stringify(keys));
    // 読み込み直す（タブが閉じた・電池が切れた）→ 同じ書類を開くと「書きかけを戻す」
    await page.reload();
    await page.waitForSelector('#mk-fields');
    await waitIdle(page);
    const card = await page.locator('#sp-draft').innerText().catch(() => '');
    if (!/この端末に、保存していない書きかけがあります（\d{2}\/\d{2} \d{2}:\d{2}）/.test(card) || !/書きかけを戻す/.test(card) || !/すてる/.test(card)) err('書きかけを戻すカード: ' + card);
    const top = await page.evaluate(() => { const c = document.getElementById('sp-draft'), m = document.querySelector('#view > .make'); return !!c && !!m && !!(c.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING); });
    if (!top) err('書きかけのカードが書類の画面の上にない');
    await shot(page, 'phone_draft_restore', { widths: [390, 360] });
    await page.click('#sp-draft [data-dr="restore"]');
    await page.waitForTimeout(300);
    if (!/書きかけ/.test(await page.inputValue('[data-key="situation"]'))) err('書きかけが戻らない');
    if (await page.locator('#sp-draft').count()) err('戻したのにカードが残っている');
    // 保存したら、端末の書きかけは消え、下に「保存しました 13:24」が残る
    await page.click('#ac-save');
    await waitIdle(page);
    keys = await draftKeys(page);
    if (keys.length) err('保存したのに書きかけが残っている: ' + JSON.stringify(keys));
    const st = await page.locator('#mk-actions #sp-state').innerText().catch(() => '');
    if (!/^保存しました \d{2}:\d{2}$/.test(st)) err('「保存しました 13:24」が出ない: ' + st);
    await page.waitForTimeout(2800); // お知らせ（toast）が消えてから
    await shot(page, 'phone_saved_state');
    const recId = await page.evaluate(() => E.rec.id);

    // 電波がない：保存できない → 端末に残り「もう一度保存する」
    await page.fill('[data-key="response"]', 'すぐに体を支え、けががないことを確かめた');
    const offline = r => r.abort('internetdisconnected');
    const e0 = errors.length;
    await page.route('**/__run', offline);
    await page.click('#ac-save');
    await page.waitForSelector('.modal .save-fail', { timeout: 20000 });
    const fail = await page.locator('.modal .save-fail').innerText();
    if (fail.replace(/\s/g, '') !== '保存できませんでした（電波が弱いようです）。書いた内容はこの端末に残っています。電波のよい場所で、もう一度『保存』を押してください。') err('電波がないときの知らせ: ' + fail);
    keys = await draftKeys(page);
    if (keys.indexOf('hoiku-draft:' + t.U.staff + ':' + recId) < 0) err('保存できなかった内容が端末に残っていない: ' + JSON.stringify(keys));
    await shot(page, 'phone_save_network', { widths: [390, 360] });
    await page.unroute('**/__run', offline);
    dropNetErrors(e0);
    await page.click('.modal button:has-text("もう一度保存する")');
    await waitIdle(page);
    const saved = await call(page, 'records.get', { id: recId });
    if (!saved.ok || !/けががないことを確かめた/.test((saved.r.content || {}).response || '')) err('「もう一度保存する」で保存されない');
    if ((await draftKeys(page)).length) err('保存できたのに書きかけが残っている');

    // 72時間までは残る：13時間前の書きかけも、保育者には出る（共有アカウントは12時間。下の 8.）
    await plantDraft(page, t.U.staff, 'new:incident:ck-old-000001', { docType: 'incident', content: { situation: '13時間前の書きかけ' } }, 13);
    await nav(page, '/make/incident');
    await page.waitForSelector('#mk-fields');
    await page.waitForTimeout(300);
    if (!(await page.locator('#sp-draft').count())) err('13時間前の書きかけが、保育者に出ない（72時間まで残る）');
    await page.click('#sp-draft [data-dr="drop"]');
    if ((await draftKeys(page)).length) err('「すてる」で書きかけが消えない');

    // ほかの人の書きかけは出さない（同じ端末で、ちがうアカウントに切りかえる）
    await page.fill('[data-key="situation"]', '先生 一郎の書きかけ');
    await page.waitForTimeout(2000);
    const mineKeys = await draftKeys(page);
    await page.goto(`${t.BASE}/exec?as=${encodeURIComponent(t.U.staffAll)}`);
    await page.waitForSelector('#view .tile');
    await nav(page, '/make/incident');
    await page.waitForSelector('#mk-fields');
    await page.waitForTimeout(300);
    if (await page.locator('#sp-draft').count()) err('ほかの人（先生 一郎）の書きかけが出た');
    const after = await draftKeys(page);
    if (!mineKeys.length || mineKeys.some(k => after.indexOf(k) < 0)) err('ほかの人が開いたら、先生 一郎の書きかけが消えた');
    await ctx.close();
  }

  /* ---------- 8. 共有アカウント（クラスのiPad）：書きかけは12時間・「この端末の書きかけを消す」 ---------- */
  {
    const { ctx, page } = await t.open('ipadUsagi', phone);
    if (!(await page.evaluate(() => !!user().shared))) {
      console.log('    （boot の user.shared は WS-B が足す：取りこむまでは、画面の中で共有アカウントにして確かめる）');
      await page.evaluate(() => { S.boot.user.shared = true; Shell.renderSide(); });
    }
    const ttl = await page.evaluate(() => Draft.ttl());
    if (ttl !== 12 * 3600 * 1000) err('共有アカウントの書きかけの期限が12時間でない: ' + ttl);
    await plantDraft(page, t.U.ipadUsagi, 'new:incident:ck-old-000002', { docType: 'incident', content: { situation: '13時間前' } }, 13);
    await nav(page, '/make/incident');
    await page.waitForSelector('#mk-fields');
    await page.waitForTimeout(300);
    if (await page.locator('#sp-draft').count()) err('共有アカウントで、12時間より前の書きかけが出た');
    if ((await draftKeys(page)).length) err('共有アカウントの期限切れの書きかけが消えていない');
    await page.fill('[data-key="situation"]', 'iPad で書いた書きかけ');
    await page.waitForTimeout(2000);
    if ((await draftKeys(page)).length !== 1) err('共有アカウントで書きかけが残らない');
    await page.evaluate(() => { S.dirty = false; });
    await nav(page, '/menu');
    const menu = await page.locator('#view').innerText();
    if (menu.indexOf('この端末の書きかけを消す') < 0) err('共有アカウントのメニューに「この端末の書きかけを消す」がない');
    await shot(page, 'phone_menu_shared');
    await page.click('[data-nav="drafts"]');
    await page.waitForSelector('.modal');
    await page.locator('.modal button:has-text("消す")').last().click();
    if (!/この端末の書きかけを消しました/.test(await toastText(page))) err('書きかけを消したお知らせがない');
    if ((await draftKeys(page)).length) err('「この端末の書きかけを消す」で消えない');
    await ctx.close();
    const s = await t.open('staff', phone);
    await nav(s.page, '/menu');
    if ((await s.page.locator('#view').innerText()).indexOf('この端末の書きかけを消す') >= 0) err('ひとりのアカウントのメニューに「この端末の書きかけを消す」');
    await s.ctx.close();
  }

  /* ---------- 9. 同じ日誌がもうあるとき（N3：records.find） ---------- */
  {
    await t.server.reset();
    const A = await t.open('staffAll', pc);
    const info = await A.page.evaluate(() => ({ fid: user().facilityId, usagi: (S.boot.classes.find(c => c.name === 'うさぎ組') || {}).id, today: todayIso() }));
    const made = await call(A.page, 'records.save', { docType: 'diary', facilityId: info.fid, classId: info.usagi, content: { date: info.today, activities: '先に作った日誌' } });
    if (!made.ok) err('先に作る日誌が作れない: ' + made.msg);
    await A.ctx.close();
    const { ctx, page } = await t.open('staff', phone);
    await nav(page, '/make/diary');
    await page.waitForSelector('.modal .find-msg', { timeout: 10000 });
    const md = info.today.slice(5, 7) + '/' + info.today.slice(8, 10);
    const msg = await page.locator('.modal .find-msg').innerText();
    if (msg.replace(/\s/g, '') !== ('うさぎ組の ' + md + ' の日誌は、高橋 みどりさんがもう作っています').replace(/\s/g, '')) err('同じ日誌の知らせ: ' + msg);
    const btns = await page.$$eval('.modal [data-find]', bs => bs.map(b => b.innerText.trim()));
    if (btns.join('/') !== '別に新しく作る/その日誌を開く') err('同じ日誌のボタン: ' + btns.join('/'));
    await shot(page, 'phone_find_duplicate', { widths: [390, 360] });
    await page.click('.modal [data-find="new"]');
    await page.waitForSelector('.modal', { state: 'detached' });
    if ((await page.evaluate(() => S.route)) !== '/make/diary') err('「別に新しく作る」で画面が変わった');
    await page.waitForTimeout(400);
    if (await page.locator('.modal .find-msg').count()) err('「別に新しく作る」のあとに、また聞かれた');
    await nav(page, '/make/diary');
    await page.waitForSelector('.modal .find-msg', { timeout: 10000 });
    await page.click('.modal [data-find="open"]');
    await page.waitForSelector('[data-key="activities"]');
    await waitIdle(page);
    if ((await page.evaluate(() => S.route)) !== '/record/' + (made.r || {}).id) err('「その日誌を開く」で、その日誌が開かない');
    await ctx.close();
  }

  /* ---------- 10. 開いたまま日付が変わる（N4。サーバーの時計 /__clock で） ---------- */
  {
    await t.server.reset();
    const real = await t.server.clock();
    const jst = ms => new Date(ms + 9 * 3600 * 1000).toISOString().slice(0, 10);
    const day1 = jst(real.nowMs);
    const d2 = new Date(day1 + 'T00:00:00Z'); d2.setUTCDate(d2.getUTCDate() + 1);
    const day2 = d2.toISOString().slice(0, 10);
    try {
      await t.server.clock({ set: day1 + 'T23:58:00+09:00' });
      const { ctx, page } = await t.open('staff', phone);
      await nav(page, '/make/diary');
      await page.waitForSelector('[data-key="date"]');
      await waitIdle(page);
      if ((await page.inputValue('[data-key="date"]')) !== day1) err('日付が変わる前の日誌の日付: ' + (await page.inputValue('[data-key="date"]')));
      await page.fill('[data-key="activities"]', '夜おそくに書きはじめた日誌');
      await t.server.clock({ set: day2 + 'T00:05:00+09:00' });
      await page.evaluate(() => Shell.refreshCounts()); // サーバーの時刻を知る（ホームの件数の nowMs）
      await page.waitForSelector('.modal .day-msg', { timeout: 8000 });
      const want = '日付が変わりました。今日（' + Number(day2.slice(5, 7)) + '/' + Number(day2.slice(8, 10)) + '）の日誌にしますか？';
      const got = await page.locator('.modal .day-msg').innerText();
      if (got.replace(/\s/g, '') !== want) err('日付が変わったときの知らせ: ' + got);
      const b = await page.$$eval('.modal [data-i]', bs => bs.map(x => x.innerText.trim()));
      if (b.join('/') !== 'このまま/今日にする') err('日付が変わったときのボタン: ' + b.join('/'));
      await shot(page, 'phone_day_change', { widths: [390, 360] });
      await page.locator('.modal button:has-text("今日にする")').click();
      await page.waitForTimeout(300);
      if ((await page.inputValue('[data-key="date"]')) !== day2) err('「今日にする」で日付が変わらない: ' + (await page.inputValue('[data-key="date"]')));
      if (!/夜おそく/.test(await page.inputValue('[data-key="activities"]'))) err('「今日にする」で書いた内容が消えた');
      await page.evaluate(() => { S.dirty = false; });
      await nav(page, '/');
      await page.waitForSelector('.hello-meta');
      const meta = await page.locator('.hello-meta').innerText();
      if (meta.indexOf(Number(day2.slice(5, 7)) + '月' + Number(day2.slice(8, 10)) + '日') < 0) err('ホームの日付が新しい日にならない: ' + meta);
      await nav(page, '/make/diary');
      await page.waitForSelector('[data-key="date"]');
      if ((await page.inputValue('[data-key="date"]')) !== day2) err('新しく開いた日誌が新しい日にならない');
      await page.evaluate(() => { S.dirty = false; });
      await ctx.close();
    } finally { await t.server.clock({ reset: 1 }); }
  }

  /* ---------- 11. 時間切れ（spec 5.6・N5） ---------- */
  {
    await t.server.reset();
    const { ctx, page } = await t.open('staff', phone);
    // 待つ時間の表：読む30秒・保存45秒・確認45秒・AI150秒・書き出しと手続き330秒
    const tbl = await page.evaluate(() => ({ t: Object.assign({}, CALL_TIMEOUTS), k: ['records.get', 'records.list', 'records.save', 'records.status', 'records.reopen', 'ai.draft', 'consult.send', 'export.bulk', 'master.transition', 'templates.save'].map(callKind) }));
    if (tbl.t.read !== 30000 || tbl.t.save !== 45000 || tbl.t.status !== 45000 || tbl.t.ai !== 150000 || tbl.t.long !== 330000) err('待つ時間の表: ' + JSON.stringify(tbl.t));
    if (tbl.k.join(',') !== 'read,read,save,status,status,ai,ai,long,long,write') err('操作の種類: ' + tbl.k.join(','));
    // 保存の返事が50秒来ない → 45秒で「保存できたか確かめています…」（同じ saveId で1回やり直す）→ 読み直して「保存できた」
    const fid = await page.evaluate(() => user().facilityId);
    const made = await call(page, 'records.save', { docType: 'minutes', facilityId: fid, content: { date: '2026-01-06', kind: '職員会議', agenda: '時間切れ', summary: 'はじめ' } });
    const id = made.r.id;
    await nav(page, '/record/' + id);
    await page.waitForSelector('[data-key="decisions"]');
    await page.fill('[data-key="decisions"]', '50秒待ってから保存できた');
    const countOf = async () => { const r = await call(page, 'records.list', { docType: 'minutes' }); return r.ok ? r.r.items.filter(x => x.id === id || x.conflictOf === id).length : -1; };
    const before = await countOf();
    let saves = 0;
    const undo = await t.delayApi(page, 'records.save', 50000);
    const counter = r => { try { const b = r.request().postDataJSON(); if (b && b.args && b.args[0] === 'records.save') saves++; } catch (e) { /* なし */ } return r.fallback(); };
    await page.route('**/__run', counter);
    const t0 = Date.now();
    await page.click('#ac-save');
    await page.waitForFunction(() => /保存できたか確かめています/.test(document.getElementById('overlay-msg').textContent) && !document.getElementById('overlay').hidden, null, { timeout: 60000 });
    const at = Math.round((Date.now() - t0) / 1000);
    if (at < 40 || at > 55) err('「保存できたか確かめています…」が45秒ごろに出ない: ' + at + '秒');
    await shot(page, 'phone_save_checking');
    await page.waitForFunction(() => document.getElementById('overlay').hidden, null, { timeout: 70000 });
    if (await page.locator('.modal .save-fail').count()) err('時間切れのあと、保存できていたのに「保存できませんでした」が出た');
    const st = await page.locator('#mk-actions #sp-state').innerText().catch(() => '');
    if (!/^保存しました \d{2}:\d{2}$/.test(st)) err('時間切れのあと「保存しました」が出ない: ' + st);
    if (!/50秒待って/.test(await page.inputValue('[data-key="decisions"]'))) err('時間切れのあとの内容');
    if (saves !== 2) err('保存を送った回数（1回目と、同じ saveId のやり直し1回）: ' + saves);
    // 遅れて届く2回目（同じ saveId）を待ってから：記録は1つのまま（別保存ができない）
    await page.waitForTimeout(Math.max(0, 100000 - (Date.now() - t0)));
    await page.unroute('**/__run', counter);
    await undo();
    const after = await countOf();
    if (after !== before) err('時間切れのやり直しで記録がふえた: ' + before + ' → ' + after);
    if ((await draftKeys(page)).length) err('保存できたのに書きかけが残っている（時間切れのあと）');

    // AI は自動でやり直さない（150秒の代わりに3秒にして確かめる：待つ時間の表は上で確かめた）
    await nav(page, '/make/incident');
    await page.waitForSelector('#mk-input');
    await page.evaluate(() => { CALL_TIMEOUTS.ai = 3000; });
    let ai = 0;
    const undoAi = await t.delayApi(page, 'ai.draft', 6000);
    const aiCount = r => { try { const b = r.request().postDataJSON(); if (b && b.args && b.args[0] === 'ai.draft') ai++; } catch (e) { /* なし */ } return r.fallback(); };
    await page.route('**/__run', aiCount);
    await page.fill('#mk-input', '園庭で転びそうになった子がいた。けがはなし');
    await page.click('#mk-draft');
    await page.waitForSelector('.modal .tmo-msg', { timeout: 10000 });
    const tm = await page.locator('.modal .tmo-msg').innerText();
    if (tm.replace(/\s/g, '') !== '時間がかかっています。少し待ってから、もう一度開いて結果を確かめてください。') err('AIの時間切れの知らせ: ' + tm);
    await shot(page, 'phone_ai_timeout');
    await page.waitForTimeout(6000);
    if (ai !== 1) err('AIの下書きが自動でやり直された: ' + ai + '回');
    await page.unroute('**/__run', aiCount);
    await undoAi();
    await page.evaluate(() => { CALL_TIMEOUTS.ai = 150000; S.dirty = false; });
    await ctx.close();
  }

  /* ---------- 12. 返事が切れた保存（サーバーには届いた）：同じ内容のやり直しも、書き足しての保存も、別保存にならない ---------- */
  {
    await t.server.reset();
    const { ctx, page } = await t.open('staff', phone);
    const fid = await page.evaluate(() => user().facilityId);
    const made = await call(page, 'records.save', { docType: 'minutes', facilityId: fid, content: { date: '2026-01-07', kind: '職員会議', agenda: '切れた保存', summary: 'はじめ' } });
    const id = made.r.id;
    const cutSaves = async (n) => {
      // サーバーが保存したあとで、返事だけを n 回（1回目・やり直し・読み直し）切る
      let cut = 0;
      const cutter = async r => {
        let b = null; try { b = r.request().postDataJSON(); } catch (e) { b = null; }
        if (cut < n && b && b.args && (b.args[0] === 'records.save' || b.args[0] === 'records.get')) { cut++; await r.fetch().catch(() => null); return r.abort('connectionreset'); }
        return r.fallback();
      };
      const e0 = errors.length;
      await page.route('**/__run', cutter);
      await page.click('#ac-save');
      await page.waitForSelector('.modal .save-fail', { timeout: 20000 });
      await page.unroute('**/__run', cutter);
      dropNetErrors(e0);
    };
    const state = () => page.evaluate(() => ({ id: E.rec && E.rec.id, copy: (E.rec && E.rec.conflictOf) || '', conflict: !!document.querySelector('.modal .conflict-msg') }));
    await nav(page, '/record/' + id);
    await page.waitForSelector('[data-key="decisions"]');
    // a. 同じ内容で「もう一度保存する」（同じ saveId）
    await page.fill('[data-key="decisions"]', 'サーバーには届いたが、返事が切れた');
    await cutSaves(3);
    await page.click('.modal button:has-text("もう一度保存する")');
    await waitIdle(page);
    await page.waitForTimeout(500);
    let st = await state();
    if (st.conflict || st.id !== id || st.copy) err('返事が切れた保存を同じ内容でやり直したら、別保存になった: ' + JSON.stringify(st));
    // b. 返事が切れたあとに書き足して保存（新しい saveId と、前の保存 prevSaveId）
    await page.fill('[data-key="decisions"]', '返事が切れたあとに書き足した（1）');
    await cutSaves(3);
    await page.click('.modal button:has-text("とじる")');
    await page.fill('[data-key="decisions"]', '返事が切れたあとに書き足した（2）');
    await page.click('#ac-save');
    await waitIdle(page);
    await page.waitForTimeout(500);
    st = await state();
    if (idem && (st.conflict || st.id !== id || st.copy)) err('返事が切れたあとに書き足して保存したら、別保存になった: ' + JSON.stringify(st));
    const saved = await call(page, 'records.get', { id });
    if (idem && !/（2）/.test((saved.r.content || {}).decisions || '')) err('書き足した内容が元の記録に入らない');
    await page.evaluate(() => { S.dirty = false; });
    await ctx.close();
  }

  /* ---------- 13. 新しい版・更新中・ログイン切れ ---------- */
  {
    await t.server.reset();
    const { ctx, page } = await t.open('staff', phone);
    // 返事の版（v）が開いたときとちがう → 「新しい版になりました」を1回だけ
    const bump = async r => {
      const res = await r.fetch();
      const j = await res.json();
      try { const inner = JSON.parse(j.result); inner.v = '9.9.9'; j.result = JSON.stringify(inner); } catch (e) { /* そのまま */ }
      return r.fulfill({ response: res, json: j });
    };
    await page.route('**/__run', bump);
    await page.evaluate(() => Shell.refreshCounts());
    await page.evaluate(() => Shell.refreshCounts());
    await page.waitForSelector('#bn-ver');
    await page.waitForTimeout(300);
    const n = await page.locator('#app-banners .app-banner').count();
    const vt = await page.locator('#bn-ver').innerText();
    if (n !== 1 || vt.indexOf('新しい版になりました。保存してから『開き直す』を押してください。') < 0 || vt.indexOf('開き直す') < 0) err('新しい版の知らせ: ' + n + '件 ' + vt);
    await shot(page, 'phone_new_version', { widths: [390, 360] });
    await page.unroute('**/__run', bump);
    // 古い画面が知らない操作を呼んだ → OLD_CLIENT（知らせは同じ帯のまま、ふえない）
    const old = await call(page, 'records.oldAction', {});
    if (old.code !== 'OLD_CLIENT') err('知らない操作が OLD_CLIENT にならない: ' + JSON.stringify(old));
    if ((await page.locator('#app-banners .app-banner').count()) !== 1) err('新しい版の知らせが2回出た');
    await ctx.close();
  }
  {
    // 更新中（MAINTENANCE）：帯と進み具合。保存はやり直さず、書きかけは端末に残る。終われば帯が消えて保存できる
    await t.server.reset();
    await t.server.set({ props: { MAINTENANCE: JSON.stringify({ since: '', by: '', step: 'records', label: 'v6への更新', job: 'migrate', done: 120, total: 400 }) } });
    const { ctx, page } = await t.open('staff', phone);
    try {
      await page.waitForSelector('#bn-maint');
      const mt = await page.locator('#bn-maint').innerText();
      if (mt.replace(/\s/g, '').indexOf('アプリを更新しています（数分）。読むことはできます。書いている内容は、この端末に残ります。') < 0 || mt.indexOf('30%（120 / 400）') < 0) err('更新中の帯: ' + mt);
      await shot(page, 'phone_maintenance_banner', { widths: [390, 360] });
      await nav(page, '/make/incident');
      await page.waitForSelector('#mk-fields');
      await page.fill('[data-key="situation"]', '更新中に書いた内容');
      let saves = 0;
      const counter = r => { try { const b = r.request().postDataJSON(); if (b && b.args && b.args[0] === 'records.save') saves++; } catch (e) { /* なし */ } return r.fallback(); };
      await page.route('**/__run', counter);
      await page.click('#ac-save');
      await page.waitForSelector('.modal .save-fail', { timeout: 15000 });
      const mm = await page.locator('.modal .save-fail').innerText();
      if (mm.indexOf('アプリを更新しています（数分）') < 0 || mm.indexOf('この端末に残ります') < 0) err('更新中に保存したときの知らせ: ' + mm);
      if (saves !== 1) err('更新中の保存をやり直した: ' + saves + '回');
      if ((await draftKeys(page)).length !== 1) err('更新中に保存しようとした内容が端末に残っていない');
      await shot(page, 'phone_maintenance_save');
      await page.unroute('**/__run', counter);
      await page.click('.modal button:has-text("わかりました")');
      await t.server.set({ props: { MAINTENANCE: null } });
      await page.evaluate(() => Maint.poll());
      await page.waitForSelector('#bn-maint', { state: 'detached', timeout: 5000 });
      await page.click('#ac-save');
      await waitIdle(page);
      if (!(await page.evaluate(() => !!(E.rec && E.rec.id)))) err('更新が終わっても保存できない');
      if ((await draftKeys(page)).length) err('更新のあとに保存したのに書きかけが残っている');
    } finally { await t.server.set({ props: { MAINTENANCE: null } }); }
    await ctx.close();
  }
  {
    // ログインが切れた：いまの内容を端末に残し、「開き直す」で同じ画面から続きを書ける
    await t.server.reset();
    const { ctx, page } = await t.open('staff', phone);
    await nav(page, '/make/incident');
    await page.waitForSelector('#mk-fields');
    await page.fill('[data-key="situation"]', 'ログインが切れる前に書いた');
    const expire = r => {
      let b = null; try { b = r.request().postDataJSON(); } catch (e) { b = null; }
      if (b && b.args && b.args[0] === 'records.save') return r.fulfill({ json: { error: 'Authorization is required to perform that action.' } });
      return r.fallback();
    };
    await page.route('**/__run', expire);
    await page.click('#ac-save');
    await page.waitForSelector('.modal .auth-msg', { timeout: 10000 });
    const am = await page.locator('.modal .auth-msg').innerText();
    if (am.replace(/\s/g, '') !== 'ログインが切れました。いまの内容はこの端末に一時保存しました。『開き直す』を押すと続きから書けます。') err('ログインが切れたときの知らせ: ' + am);
    if ((await draftKeys(page)).length !== 1) err('ログインが切れたとき、内容が端末に残っていない');
    if (!(await page.locator('#bn-auth').count())) err('ログインが切れた帯がない');
    await shot(page, 'phone_login_expired');
    await page.unroute('**/__run', expire);
    await Promise.all([page.waitForNavigation({ timeout: 15000 }), page.locator('.modal button:has-text("開き直す")').click()]);
    await page.waitForSelector('#mk-fields', { timeout: 15000 });
    await waitIdle(page);
    if ((await page.evaluate(() => S.route)) !== '/make/incident') err('開き直したら、同じ画面に戻らない: ' + (await page.evaluate(() => S.route)));
    await page.waitForSelector('#sp-draft [data-dr="restore"]', { timeout: 5000 });
    await page.click('#sp-draft [data-dr="restore"]');
    await page.waitForTimeout(300);
    if ((await page.inputValue('[data-key="situation"]')) !== 'ログインが切れる前に書いた') err('開き直したあと、書いた内容が戻らない');
    await page.evaluate(() => { S.dirty = false; });
    await ctx.close();
  }

  /* ---------- 14. 今日の引き継ぎ（V2 の画面。サーバーは WS-B） ---------- */
  {
    await t.server.reset();
    const { ctx, page } = await t.open('staff', phone);
    const ready = (await call(page, 'handover.list', {})).code !== 'NOT_READY';
    // WS-B を取りこんだあと（spec 7.6 の「引き継ぎの e2e（D × B）」）：引き継ぎのサーバーは使えるはず
    if (!ready) err('handover.list が NOT_READY のまま（WS-B の引き継ぎを取りこんだあと）');
    const homeCard = page.locator('.today-item[data-path="/handover"]');
    if (!(await homeCard.count())) err('ホームに「今日の引き継ぎ」がない');
    await homeCard.click();
    await page.waitForSelector('#hv-list .item, #hv-list .empty:not(:has(.spinner))', { timeout: 10000 });
    if ((await title(page)) !== '今日の引き継ぎ') err('「今日の引き継ぎ」が開かない: ' + (await title(page)));
    if (!ready) {
      console.log('    （handover.list はまだ NOT_READY：引き継ぎの中身・月曜の「前の保育日」の確かめは WS-B を取りこんでから。いまは「まだありません」と書くシート）');
      const v = await page.locator('#hv-list').innerText();
      if (v.indexOf('今日の引き継ぎはまだありません') < 0) err('引き継ぎがないときの文: ' + v);
      await shot(page, 'phone_handover_empty', { widths: [390, 360] });
    }
    await page.click('#hv-write');
    await page.waitForSelector('.modal #hv-text');
    const parts = await page.evaluate(() => ({ cls: document.querySelector('.modal #hv-class') && document.querySelector('.modal #hv-class').selectedOptions[0].textContent, mic: !!document.querySelector('.modal #hv-mic'), save: !!document.querySelector('.modal #hv-save'),
      micMarked: !!document.querySelector('.modal #hv-mic[data-mic]') }));
    // 話して入力のボタンは WS-C の声の入力の決まり（data-mic・押したボタンを Voice に渡す）にそろえる
    if (parts.cls !== 'うさぎ組' || !parts.mic || !parts.save || !parts.micMarked) err('引き継ぎを書くシート: ' + JSON.stringify(parts));
    const micH = await page.locator('.modal #hv-mic').evaluate(b => b.getBoundingClientRect().height);
    if (micH < 56) err('引き継ぎの話して入力のボタンが小さい: ' + micH);
    await page.fill('.modal #hv-text', 'はなちゃん、午後から少し鼻水。お迎えのときに伝えてください');
    await shot(page, 'phone_handover_write', { widths: [390, 360] });
    await page.click('.modal #hv-save');
    const msg = await toastText(page);
    if (!ready) {
      if (!/準備中/.test(msg)) err('引き継ぎが NOT_READY のときの知らせ: ' + msg);
      if ((await page.inputValue('.modal #hv-text')) === '') err('残せなかったのに、書いた文が消えた');
      await page.click('.modal [data-close]');
    } else {
      if (msg.indexOf('引き継ぎを残しました。') < 0) err('引き継ぎを残したお知らせ: ' + msg);
      await page.waitForSelector('#hv-list .hv-item');
      const list = await page.locator('#hv-list').innerText();
      if (!/うさぎ組（先生 一郎・\d{2}:\d{2}）/.test(list) || list.indexOf('お迎えのときに伝えてください') < 0) err('残した引き継ぎが出ない: ' + list.slice(0, 200));
      await shot(page, 'phone_handover', { widths: [390, 360] });
      await nav(page, '/');
      await page.waitForTimeout(800);
      const hc = await page.locator('.today-item[data-path="/handover"]').innerText();
      if (!/今日の引き継ぎ \d+件/.test(hc)) err('ホームの「今日の引き継ぎ n件」: ' + hc);
      // 月曜日：前の保育日（金曜など）の日誌の「連絡・引き継ぎ」が出る
      const real = await t.server.clock();
      const jd = new Date(real.nowMs + 9 * 3600 * 1000); jd.setUTCHours(0, 0, 0, 0);
      jd.setUTCDate(jd.getUTCDate() + (((8 - jd.getUTCDay()) % 7) || 7));
      const monday = jd.toISOString().slice(0, 10);
      try {
        await t.server.clock({ set: monday + 'T09:00:00+09:00' });
        const h = await call(page, 'handover.list', {});
        const prev = h.ok ? h.r.prevDay : '';
        const info = await page.evaluate(() => ({ fid: user().facilityId, usagi: (S.boot.classes.find(c => c.name === 'うさぎ組') || {}).id }));
        await call(page, 'records.save', { docType: 'diary', facilityId: info.fid, classId: info.usagi, content: { date: prev, activities: '前の保育日', contact: '前の保育日の引き継ぎ：かばんの名札を確かめる' } });
        await page.reload();
        await page.waitForSelector('#view .tile');
        await nav(page, '/handover');
        await page.waitForSelector('#hv-list .hv-item', { timeout: 10000 });
        const pd = new Date(prev + 'T00:00:00Z');
        const want = '前の保育日（' + (pd.getUTCMonth() + 1) + '/' + pd.getUTCDate() + ' ' + '日月火水木金土'[pd.getUTCDay()] + '）からの引き継ぎ';
        const v = await page.locator('#hv-list').innerText();
        if (v.indexOf(want) < 0 || v.indexOf('かばんの名札を確かめる') < 0) err('月曜の引き継ぎ（' + want + '）: ' + v.slice(0, 200));
        if (!(await page.locator('#hv-write').count())) err('月曜の引き継ぎに「引き継ぎを書く」がない');
        await shot(page, 'phone_handover_monday', { widths: [390, 360] });
      } finally { await t.server.clock({ reset: 1 }); }
    }
    await ctx.close();
  }

  /* ---------- 15. 利用が止められた（開いたまま）：画面を空にし、シートを閉じ、書きかけを消して、止まった画面に ---------- */
  {
    await t.server.reset();
    const { ctx, page } = await t.open('staff', phone);
    await nav(page, '/make/incident');
    await page.waitForSelector('#mk-fields');
    await page.fill('[data-key="situation"]', '止められる前の書きかけ');
    await page.waitForTimeout(2000);
    await plantDraft(page, 'someone-else@example-hoiku.jp', 'new:diary:ck-other-000001', { docType: 'diary', content: { activities: 'ほかの人' } }, 1);
    if ((await draftKeys(page)).length !== 2) err('止める前の書きかけの準備');
    await page.click('#view-foot [data-feedback]');
    await page.waitForSelector('#fb-text');
    const A = await t.open('admin', pc);
    // 利用の停止は WS-B の職員の手続き（master.transition stop）で（spec 7.6 の D × B：止めたら書きかけも消える）
    const tr = await call(A.page, 'master.transition', { email: t.U.staff, kind: 'stop', note: 'e2e' });
    if (!tr.ok) err('職員の手続き（利用を止める）ができない: ' + (tr.msg || JSON.stringify(tr).slice(0, 160)));
    await A.ctx.close();
    await page.evaluate(() => { Shell.refreshCounts(); });
    await page.waitForSelector('text=利用が止められています', { timeout: 10000 });
    const st = await page.evaluate(() => ({
      view: !!document.getElementById('view'), modals: document.querySelectorAll('.modal').length, nav: !!document.querySelector('.bottomnav'),
      keys: Object.keys(localStorage).filter(k => k.indexOf('hoiku-draft:') === 0), cache: Object.keys(S.cache || {}).length, rec: typeof E !== 'undefined' && !!E.rec
    }));
    if (st.view || st.modals || st.nav) err('止められたのに画面・シートが残っている: ' + JSON.stringify(st));
    if (st.keys.some(k => k.indexOf('hoiku-draft:' + t.U.staff + ':') === 0)) err('止められた人の書きかけが端末に残っている');
    if (!st.keys.some(k => k.indexOf('hoiku-draft:someone-else@') === 0)) err('ほかの人の書きかけまで消えた');
    if (st.cache) err('止められたのに読みこんだものが残っている');
    const after = await page.evaluate(() => call('home.counts').then(() => 'ok', e => e.code));
    if (after !== 'STOPPED') err('止められたあとも呼べる: ' + after);
    await shot(page, 'phone_stopped_lockout', { widths: [390, 360] });
    await ctx.close();
  }
  return finish();

  /** この端末の書きかけのキー（hoiku-draft:*） */
  async function draftKeys(page) { return page.evaluate(() => Object.keys(localStorage).filter(k => k.indexOf('hoiku-draft:') === 0).sort()); }
  /** 書きかけを直接置く（hoursAgo 時間前に書いたことにする） */
  async function plantDraft(page, email, id, data, hoursAgo) {
    await page.evaluate(([email, id, data, h]) => {
      const d = Object.assign({ v: 1, facilityId: user().facilityId, classId: '', templateId: '', input: '', baseVersion: '', clientKey: id.split(':')[2] || '', prevSaveId: '' }, data, { at: Clock.now() - h * 3600 * 1000 });
      localStorage.setItem('hoiku-draft:' + email + ':' + id, JSON.stringify(d));
    }, [email, id, data, hoursAgo]);
  }

  /** 返事を遅らせる道具（delayApi）が効くこと */
  async function finish() {
    await t.server.reset(); // 上の 15. で止めた保育者を元に戻す
    const { ctx, page } = await t.open('staff', phone);
    const undo = await t.delayApi(page, 'records.list', 1200);
    const ms = await page.evaluate(async () => { const s = Date.now(); await call('records.list', {}); return Date.now() - s; });
    await undo();
    if (ms < 1100) err('delayApi で返事が遅くならない: ' + ms + 'ms');
    await ctx.close();
  }
};
