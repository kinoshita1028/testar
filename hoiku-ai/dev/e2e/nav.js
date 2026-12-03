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
  /** 横取りした呼び出しの [操作の名前, payload]（api 以外は null） */
  const argsOf = r => { try { const b = r.request().postDataJSON(); return b && b.args ? b.args : null; } catch (e) { return null; } };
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
    // 本部の書類の場所の名前は、見る人に合わせる（会議の記録は本部と各園の園長・主任が見る。WS-B の Access）。「すべての園で共有」と言わない
    const allLabel = await page.evaluate(() => { const o = document.querySelector('#mk-fac option[value="ALL"]'); return o ? o.textContent : ''; });
    if (allLabel !== '本部（本部と各園の園長・主任が見る）') err('本部の書類の場所の名前: ' + allLabel);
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
      if (mt.replace(/\s/g, '').indexOf('アプリを更新しています（数分）。読むことはできます。書類の画面で書いている内容は、この端末に残ります。引き継ぎなどは、更新が終わってから残してください。') < 0 || mt.indexOf('30%（120 / 400）') < 0) err('更新中の帯: ' + mt);
      await shot(page, 'phone_maintenance_banner', { widths: [390, 360] });
      // 引き継ぎは端末に残らない：「この端末に残ります」とは言わず、シートを閉じずに終わってから押すように伝える（書いた文はシートに残る。見直し1・G4）
      await nav(page, '/handover');
      await page.waitForSelector('#hv-write');
      await page.click('#hv-write');
      await page.waitForSelector('#hv-text');
      await page.fill('#hv-text', '更新中に書いた引き継ぎ');
      await page.click('#hv-save');
      await page.waitForSelector('#toast:not([hidden])', { timeout: 8000 });
      const ht = await page.locator('#toast').innerText();
      if (ht.indexOf('この引き継ぎは、まだ残っていません') < 0 || ht.indexOf('この端末に残ります') >= 0) err('更新中に引き継ぎを残そうとしたときの知らせ: ' + ht);
      if ((await page.inputValue('#hv-text')) !== '更新中に書いた引き継ぎ') err('更新中に残せなかった引き継ぎの文が消えた');
      await shot(page, 'phone_maintenance_handover', { widths: [390, 360] });
      await page.evaluate(() => { const m = document.querySelector('.modal'); if (m) m.remove(); });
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
  /* ---------- 15b. 閉じているあいだに利用が止められた：開き直すと、止まった画面と一緒に、この人の書きかけを消す（見直し1・G4） ---------- */
  {
    await t.server.reset();
    const { ctx, page } = await t.open('staff', phone);
    await plantDraft(page, t.U.staff, 'new:incident:ck-closed-000001', { docType: 'incident', content: { situation: '閉じているあいだに止められた人の書きかけ' } }, 1);
    await plantDraft(page, 'someone-else@example-hoiku.jp', 'new:diary:ck-other-000002', { docType: 'diary', content: { activities: 'ほかの人' } }, 1);
    const A = await t.open('admin', pc);
    const tr = await call(A.page, 'master.transition', { email: t.U.staff, kind: 'stop', note: 'e2e' });
    if (!tr.ok) err('職員の手続き（利用を止める）ができない（15b）: ' + (tr.msg || JSON.stringify(tr).slice(0, 160)));
    await A.ctx.close();
    await page.reload();
    await page.waitForSelector('text=利用が止められています', { timeout: 15000 });
    const keys = await draftKeys(page);
    if (keys.some(k => k.indexOf('hoiku-draft:' + t.U.staff + ':') === 0)) err('閉じているあいだに止められた人の書きかけが、開き直しても端末に残っている: ' + JSON.stringify(keys));
    if (!keys.some(k => k.indexOf('hoiku-draft:someone-else@') === 0)) err('開き直したとき、ほかの人の書きかけまで消えた');
    await ctx.close();
  }
  /* ---------- 16. 保存がうまくいかないときの言い方と、確かめ方（WS-D の見直し） ----------
     2つのGoogleアカウント（PERMISSION_DENIED）・混んでいる（BUSY）・BUSY のやり直しの返事が切れた・
     読み直しで同じアカウントのほかの端末の保存とまちがえない・共有のiPadの「同じ日誌」・開き直すが上の画面を変えられない・更新中の確かめ */
  {
    await t.server.reset();
    const { ctx, page } = await t.open('staff', phone);
    const fid = await page.evaluate(() => user().facilityId);
    const ver = await page.evaluate(() => (S.boot.app || {}).version);
    const made = await call(page, 'records.save', { docType: 'minutes', facilityId: fid, content: { date: '2026-01-08', kind: '職員会議', agenda: '保存の言い方', summary: 'はじめ' } });
    const id = made.r.id;
    const isSave = r => { const a = argsOf(r); return !!(a && a[0] === 'records.save'); };
    const appErr = (code, error) => ({ json: { result: JSON.stringify({ ok: false, code, error, detail: null, v: ver }) } });
    const loadingTexts = () => page.evaluate(() => {
      window.__lt = [];
      if (!UI.__ltWrapped) { const o = UI.loadingText; UI.loadingText = function (m) { (window.__lt = window.__lt || []).push(m); return o.apply(UI, arguments); }; UI.__ltWrapped = true; }
    });
    const savedState = async () => (await page.locator('#mk-actions #sp-state').innerText().catch(() => ''));
    await nav(page, '/record/' + id);
    await page.waitForSelector('[data-key="decisions"]');

    // a. 2つのGoogleアカウント：「電波が弱い」と言わず、開き方を伝える。書いた内容は端末に残る。やり直さない
    await page.fill('[data-key="decisions"]', 'アカウントが2つ');
    let tries = 0;
    const denied = r => { if (!isSave(r)) return r.fallback(); tries++; return r.fulfill({ json: { error: "We're sorry, a server error occurred while reading from storage. Error code PERMISSION_DENIED." } }); };
    await page.route('**/__run', denied);
    await page.click('#ac-save');
    await page.waitForSelector('.modal .save-accounts', { timeout: 10000 });
    const am = await page.locator('.modal .save-accounts').innerText();
    if (!/ほかのGoogleアカウントでもログインしている/.test(am) || /電波/.test(am) || !/この端末に残っています/.test(am)) err('2つのアカウントのときの知らせ: ' + am);
    if (tries !== 1) err('2つのアカウントのとき、保存を黙ってやり直した: ' + tries + '回');
    if ((await draftKeys(page)).length !== 1) err('2つのアカウントで保存できないとき、内容が端末に残っていない');
    await shot(page, 'phone_save_accounts', { widths: [390, 360] });
    await page.unroute('**/__run', denied);
    await page.click('.modal button:has-text("わかりました")');
    // 保存のほかの操作（読みこみ）でも、同じ言い方（電波とは言わない）
    const deniedAll = r => r.fulfill({ json: { error: 'ScriptError: We\'re sorry, a server error occurred while reading from storage. Error code PERMISSION_DENIED.' } });
    await page.route('**/__run', deniedAll);
    const lr = await call(page, 'records.list', {});
    await page.unroute('**/__run', deniedAll);
    if (lr.code !== 'ACCOUNTS' || /電波/.test(lr.msg || '')) err('読みこみの PERMISSION_DENIED: ' + JSON.stringify(lr));

    // b. 混んでいる（BUSY）が続く：1回だけ黙ってやり直し、だめなら「混み合っています」（電波とは言わない）。「もう一度保存する」で保存できる
    await loadingTexts();
    let n = 0;
    const busy = r => { if (!isSave(r)) return r.fallback(); n++; return r.fulfill(appErr('BUSY', 'ほかの人が保存中です。少し待ってからもう一度お試しください。')); };
    await page.route('**/__run', busy);
    await page.fill('[data-key="decisions"]', '混んでいるときに書いた');
    await page.click('#ac-save');
    await page.waitForSelector('.modal .save-busy', { timeout: 10000 });
    const bm = await page.locator('.modal .save-busy').innerText();
    if (!/混み合っています/.test(bm) || /電波/.test(bm) || !/この端末に残っています/.test(bm)) err('混んでいるときの知らせ: ' + bm);
    if (n !== 2) err('混んでいるときのやり直しは1回だけ: ' + n + '回送った');
    if (!(await page.evaluate(() => (window.__lt || []).some(m => /ほかの人の保存が終わるのを待っています/.test(m))))) err('混んでいるときに「ほかの人の保存が終わるのを待っています…」が出ない');
    await shot(page, 'phone_save_busy');
    await page.unroute('**/__run', busy);
    await page.click('.modal button:has-text("もう一度保存する")');
    await waitIdle(page);
    await page.waitForTimeout(300);
    if (await page.locator('.modal .save-fail').count()) err('混んでいたあとの「もう一度保存する」で保存できない');
    if (!/^保存しました/.test(await savedState())) err('混んでいたあとに保存しても「保存しました」が出ない');

    // c. BUSY のやり直しの返事が切れた（サーバーには届いた）：「保存できたか確かめています…」で同じ saveId をもう1回・読み直して、保存できていた
    await loadingTexts();
    let k = 0;
    const busyThenCut = async r => {
      if (!isSave(r)) return r.fallback();
      k++;
      if (k === 1) return r.fulfill(appErr('BUSY', 'ほかの人が保存中です。少し待ってからもう一度お試しください。'));
      await r.fetch().catch(() => null); // サーバーには届く
      return r.abort('connectionreset');  // 返事だけが切れる
    };
    let e0 = errors.length;
    await page.route('**/__run', busyThenCut);
    await page.fill('[data-key="decisions"]', '混んでいて返事が切れたけれど、保存できていた');
    await page.click('#ac-save');
    await waitIdle(page);
    await page.waitForTimeout(500);
    await page.unroute('**/__run', busyThenCut);
    dropNetErrors(e0);
    const lt = await page.evaluate(() => window.__lt || []);
    if (k !== 3) err('BUSY → 返事が切れた → 同じ saveId でもう1回、の回数: ' + k);
    if (!lt.some(m => /保存できたか確かめています/.test(m))) err('BUSY のやり直しの返事が切れたときに「保存できたか確かめています…」が出ない: ' + lt.join('/'));
    if (await page.locator('.modal .save-fail').count()) err('保存できていたのに「保存できませんでした」が出た（BUSY のあと）: ' + (await page.locator('.modal .save-fail').innerText()));
    if (!/^保存しました/.test(await savedState())) err('BUSY のあと読み直して、保存できたことにならない');
    if ((await draftKeys(page)).length) err('保存できていたのに書きかけが残っている（BUSY のあと）');
    const got = await call(page, 'records.get', { id });
    if (!/保存できていた/.test((got.r.content || {}).decisions || '')) err('BUSY のあとの内容が記録に入っていない');

    // d. 読み直し：返事が来ないあいだに、同じアカウントのほかの端末が保存した → この保存とまちがえない（書いた内容と書きかけを残す）
    const B = await t.open('staff', pc);
    const cur = await call(B.page, 'records.get', { id });
    const other = await call(B.page, 'records.save', { id, docType: 'minutes', baseVersion: cur.r.version, saveId: 'sv-other-device-000001', content: Object.assign({}, cur.r.content, { decisions: 'ほかの端末で保存した' }) });
    if (!other.ok) err('ほかの端末の保存ができない: ' + other.msg);
    await B.ctx.close();
    const lost = r => isSave(r) ? r.abort('connectionreset') : r.fallback(); // この端末の保存はサーバーに届かない
    e0 = errors.length;
    await page.route('**/__run', lost);
    await page.fill('[data-key="decisions"]', 'この端末で書いた大事な内容');
    await page.click('#ac-save');
    await page.waitForSelector('.modal .save-fail', { timeout: 20000 });
    await page.unroute('**/__run', lost);
    dropNetErrors(e0);
    if ((await page.inputValue('[data-key="decisions"]')) !== 'この端末で書いた大事な内容') err('読み直しで、ほかの端末の保存を自分の保存とまちがえて、書いた内容を置きかえた');
    if ((await draftKeys(page)).length !== 1) err('読み直しのあと、この端末の書きかけが消えた（ほかの端末の保存とまちがえた）');
    await page.click('.modal button:has-text("とじる")');
    await page.evaluate(() => { S.dirty = false; });
    await ctx.close();
  }
  {
    // e. 共有のiPad：同じアカウントで別の先生が書いた日誌は、記入者の名前で「…さんがもう作っています」（「あなた」と言わない）
    await t.server.reset();
    const { ctx, page } = await t.open('ipadUsagi', phone);
    const info = await page.evaluate(() => ({ fid: user().facilityId, cls: (user().classIds || [])[0] || (S.boot.classes.find(c => c.name === 'うさぎ組') || {}).id, today: todayIso(), shared: !!user().shared }));
    if (!info.shared) err('クラスのiPadが共有アカウントになっていない');
    const made = await call(page, 'records.save', { docType: 'diary', facilityId: info.fid, classId: info.cls, writerName: '先生 二郎', content: { date: info.today, activities: 'iPad で先に作った日誌' } });
    if (!made.ok) err('iPad で日誌を作れない: ' + made.msg);
    await nav(page, '/make/diary');
    await page.waitForSelector('.modal .find-msg', { timeout: 10000 });
    const fm = (await page.locator('.modal .find-msg').innerText()).replace(/\s/g, '');
    if (fm.indexOf('先生二郎さんがもう作っています') < 0 || fm.indexOf('あなた') >= 0) err('共有のiPadの同じ日誌の知らせ: ' + fm);
    await shot(page, 'phone_find_duplicate_shared');
    await page.click('.modal [data-find="new"]');
    // 記入者が分からない（共有アカウントの名前だけ）ときも「あなた」と言わない
    const t2 = await page.evaluate(() => SavePath.findText({ mine: true, byName: user().name, classId: user().classIds[0], docType: 'diary', date: todayIso() }, todayIso()));
    if (/あなた/.test(t2) || !/この共有アカウントでもう作られています/.test(t2)) err('記入者のない共有アカウントの日誌: ' + t2);
    await page.evaluate(() => { S.dirty = false; });
    await ctx.close();
    // ひとりのアカウントの自分の日誌は「あなた」
    const S2 = await t.open('staff', phone);
    const t3 = await S2.page.evaluate(() => SavePath.findText({ mine: true, byName: user().name, classId: (user().classIds || [])[0], docType: 'diary', date: todayIso() }, todayIso()));
    if (!/あなたがもう作っています/.test(t3)) err('自分の日誌の知らせ: ' + t3);

    // f. 「開き直す」：上の画面を変えられない（Googleサイトの埋め込みで window.open('_top') が null）→ 新しいタブで開き、そう知らせる
    const opened = await S2.page.evaluate(() => {
      const calls = []; const o = window.open;
      window.open = (u, target) => { calls.push({ u: String(u), target }); return target === '_top' ? null : {}; };
      try { App.reopen(); } finally { window.open = o; }
      return calls;
    });
    if (opened.map(c => c.target).join(',') !== '_top,_blank' || !/reopen=/.test((opened[1] || {}).u || '')) err('開き直すが上の画面を変えられないとき: ' + JSON.stringify(opened));
    if (!/新しいタブで開き直しました/.test(await toastText(S2.page))) err('新しいタブで開き直したお知らせがない');

    // g. 更新中の確かめ：軽い app.status で（boot は呼ばない）、間をだんだんあける。見ていない画面では確かめない。戻ったらすぐ1回
    await t.server.set({ props: { MAINTENANCE: JSON.stringify({ since: '', by: '', step: 'records', label: 'v6への更新', job: 'migrate', done: 10, total: 100 }) } });
    try {
      const calls = [];
      const watch = r => { const a = argsOf(r); if (a) calls.push({ a: a[0], at: Date.now() }); return r.fallback(); };
      await S2.page.route('**/__run', watch);
      await S2.page.evaluate(() => { Maint.FIRST = 400; Maint.MAX = 1200; Maint._wait = 0; Maint.show({ done: 10, total: 100 }); });
      await S2.page.waitForTimeout(3300);
      const polls = calls.filter(c => c.a === 'app.status');
      if (calls.some(c => c.a === 'boot')) err('更新中の確かめで boot を呼んだ');
      if (polls.length < 3) err('更新中の確かめが続かない: ' + polls.length + '回');
      const gaps = polls.slice(1).map((c, i) => c.at - polls[i].at);
      if (gaps.length >= 2 && !(gaps[1] > gaps[0])) err('更新中の確かめの間があいていかない: ' + gaps.join(','));
      // 見ていない画面（ほかのタブ）では確かめない
      await S2.page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); });
      calls.length = 0;
      await S2.page.waitForTimeout(2600);
      if (calls.some(c => c.a === 'app.status')) err('見ていない画面でも更新中の確かめを呼んだ: ' + calls.length + '回');
      // 画面に戻ったら、すぐに1回確かめる（更新が終わっていれば帯が消える）
      await t.server.set({ props: { MAINTENANCE: null } });
      await S2.page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange')); });
      await S2.page.waitForSelector('#bn-maint', { state: 'detached', timeout: 5000 });
      if (!calls.some(c => c.a === 'app.status')) err('画面に戻ったときに更新が終わったかを確かめない');
      if (!/アプリの更新が終わりました/.test(await toastText(S2.page))) err('更新が終わったお知らせがない');
      await S2.page.unroute('**/__run', watch);
    } finally {
      await t.server.set({ props: { MAINTENANCE: null } });
      await S2.page.evaluate(() => { try { delete document.hidden; } catch (e) { /* なし */ } Maint.FIRST = 60000; Maint.MAX = 300000; Maint.stop(); });
    }
    await S2.ctx.close();
  }
  /* ---------- 17. 一日の流れで見つけたところ（統合のとき）：見える範囲の一言・園の状況から記録へ・本部の引き継ぎ ---------- */
  {
    await t.server.reset();
    // 保育者：記録をさがすに「担当クラスの書類と、園全体の書類が出ます。」（spec 4.1-12）。スマホで1件目が1画面目に見える
    const S1 = await t.open('staff', phone);
    await nav(S1.page, '/records');
    await S1.page.waitForSelector('#rf-list .item, #rf-list .empty');
    const note = await S1.page.locator('#rf-list .rf-scope').first().innerText().catch(() => '');
    if (note.indexOf('担当クラスの書類と、園全体の書類が出ます。') < 0) err('記録をさがすに見える範囲の一言がない: ' + note);
    for (const w of [390, 360]) {
      await S1.page.setViewportSize({ width: w, height: 664 });
      await S1.page.waitForTimeout(200);
      const top = await S1.page.evaluate(() => { const it = document.querySelector('#rf-list .item'); return it ? it.getBoundingClientRect().top : 9999; });
      if (top > 600) err('記録をさがす（' + w + 'px）：1件目が1画面目に入らない（上から ' + Math.round(top) + 'px）');
    }
    await shot(S1.page, 'phone_records_scope_note', { widths: [390, 360] });
    await S1.ctx.close();
    // 園長：園の状況の「確認待ちの書類を見る」で、確認待ちの記録の一覧へ
    const D = await t.open('director', phone);
    await nav(D.page, '/dashboard');
    await D.page.waitForSelector('#db-overview .stat');
    const go1 = D.page.locator('#db-overview [data-recs="submitted"]');
    if (!(await go1.count())) err('園の状況に「確認待ちの書類を見る」がない');
    else {
      await go1.click();
      await D.page.waitForSelector('#rf-list .item, #rf-list .empty');
      await waitIdle(D.page);
      const st = await D.page.evaluate(() => ({ route: S.route, status: (document.getElementById('rf-status') || {}).value, period: (document.getElementById('rf-period') || {}).value, chips: Array.from(document.querySelectorAll('#rf-list .item .chip')).map(c => c.textContent.trim()) }));
      if (st.route !== '/records' || st.status !== 'submitted' || st.period !== 'all') err('「確認待ちの書類を見る」の行き先: ' + JSON.stringify(st));
      if (!st.chips.length || st.chips.some(c => /下書き|確認済み/.test(c))) err('「確認待ちの書類を見る」で確認待ちでない書類が出た: ' + st.chips.join(','));
    }
    await D.ctx.close();
    // 本部（hqEdit オフ）：引き継ぎは見るだけ、とその理由
    const H = await t.open('hq', phone);
    await nav(H.page, '/handover');
    await H.page.waitForSelector('#hv-list');
    if (await H.page.locator('#hv-write').count()) err('本部（見るだけ）に「引き継ぎを書く」が出た');
    if (!/見ることだけできます/.test(await H.page.locator('#view .hv-ro').innerText().catch(() => ''))) err('本部の引き継ぎの画面に「見ることだけ」の説明がない');
    // 本部：園ごとの「記録を見る」で、その園の記録の一覧へ
    await nav(H.page, '/dashboard');
    await H.page.waitForSelector('#db-overview .stat');
    const fb = H.page.locator('#db-overview [data-fac]').first();
    if (!(await fb.count())) err('本部の園の状況に、園ごとの「記録を見る」がない');
    else {
      const fid = await fb.getAttribute('data-fac');
      await fb.click();
      await H.page.waitForSelector('#rf-list .item, #rf-list .empty');
      const sel = await H.page.evaluate(() => (document.getElementById('rf-fac') || {}).value);
      if (sel !== fid) err('園ごとの「記録を見る」で、その園が選ばれていない: ' + sel + ' / ' + fid);
    }
    await H.ctx.close();
  }

  /* ---------- 18. 使いやすさの見直し（見直し1・G3） ----------
   * ux-2 AIの下書き→保存のあと、10秒ごとの見張りが「話した内容」を書きかけとまちがえない（開き直してもカードが出ない）
   * ux-4 ホームは1回目に開いたときから新しい件数（差し戻し・引き継ぎ）  ux-5 引き継ぎのシートは外側を押しても消えず、閉じる前に聞く
   * ux-6 保育者の日誌のクラスは担当クラスだけ・担当クラスのない人には理由  ux-7 管理者のお知らせ・導入の準備は済ませたら消える
   * ux-8 下のメニューの印（確認・承認から開いた書類はホーム）  ux-11 見える範囲の使い方は法人の設定どおり */
  {
    await t.server.reset();
    const St = await t.open('staff', phone);
    const page = St.page;
    // ux-6：日誌のクラスは担当クラス（うさぎ組）だけ
    await nav(page, '/make/diary');
    await page.waitForSelector('#mk-input');
    await page.waitForTimeout(600);
    if (await page.locator('.modal [data-find="new"]').count()) { await page.click('.modal [data-find="new"]'); await page.waitForTimeout(200); }
    const opts = await page.$$eval('#mk-class option', os => os.filter(o => o.value).map(o => o.textContent.trim()));
    if (opts.length !== 1 || !/^うさぎ組/.test(opts[0])) err('保育者の日誌のクラスに、担当していないクラスが出る: ' + opts.join('・'));
    // ux-2：AIで下書き → 下書き保存 → 10秒ごとの見張り（SavePath.flush）を呼んでも、書きかけを残さない
    await page.fill('#mk-input', '園庭で砂遊び。はなちゃんがスコップで山を作れた。欠席は1名。午睡はよく眠れた');
    await page.click('#mk-draft');
    await waitIdle(page);
    await page.waitForSelector('.filled-ai', { timeout: 15000 }).catch(() => err('AIの下書きが入らない'));
    await page.click('#ac-save');
    await waitIdle(page);
    const recId = await page.evaluate(() => E.rec && E.rec.id);
    const kept = await page.evaluate(() => SavePath.flush());
    const dk = await draftKeys(page);
    if (kept !== null || dk.length) err('保存したあとに、話した内容だけで書きかけが残る（' + JSON.stringify(kept) + '）: ' + JSON.stringify(dk));
    await nav(page, '/');
    await nav(page, '/record/' + recId);
    await page.waitForSelector('#mk-fields');
    await page.waitForTimeout(400);
    if (await page.locator('#sp-draft').count()) err('保存した日誌を開き直すと「保存していない書きかけがあります」が出る: ' + (await page.locator('#sp-draft').innerText()));
    // ux-4：主任が差し戻した → 保育者がホームを1回開くだけで「差し戻し 1件」
    const L = await t.open('leader', pc);
    const ret = await L.page.evaluate(async () => {
      const q = await call('records.review', {});
      const it = (q.items || []).find(x => x.docType === 'diary');
      if (!it) return { ok: false };
      const rec = await call('records.get', { id: it.id });
      const out = await call('records.status', { id: it.id, action: 'return', comment: '健康の欄を書き足してください', version: rec.version });
      return { ok: out.status === 'returned' };
    });
    if (!ret.ok) err('差し戻しの準備ができない');
    const fid = await page.evaluate(() => user().facilityId);
    await call(L.page, 'handover.add', { facilityId: fid, classId: '', text: '園全体：午後の避難訓練は中止です' });
    await nav(page, '/');
    const fresh1 = await page.waitForFunction(() => {
      const s = document.querySelector('.today-strip');
      return !!s && /差し戻し 1件/.test(s.innerText) && /今日の引き継ぎ \d+件/.test(s.innerText);
    }, null, { timeout: 6000 }).then(() => true, () => false);
    if (!fresh1) err('ホームを1回開いても、差し戻し・引き継ぎの件数が前のまま: ' + (await page.locator('.today-strip').innerText().catch(() => '')));
    // ux-8：下のメニューの印（ホームから開いた引き継ぎ・使い方はメニュー・さがすから開いた書類はさがす）
    const onTab = () => page.evaluate(() => { const b = document.querySelector('.bottomnav button.on'); return b ? b.dataset.path : ''; });
    await nav(page, '/handover');
    if ((await onTab()) !== '/') err('今日の引き継ぎで「ホーム」に印がない: ' + (await onTab()));
    // ux-5：引き継ぎのシートは、外側（暗いところ）を押しても閉じない。書いたあとに × を押すと聞く
    await page.waitForSelector('#hv-write');
    await page.click('#hv-write');
    await page.waitForSelector('.modal #hv-text');
    await page.fill('.modal #hv-text', 'うさぎ組：はなちゃん午後から鼻水。お迎えのときに伝えてください');
    await page.evaluate(() => document.querySelector('.modal').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await page.waitForTimeout(300);
    if (!(await page.locator('.modal #hv-text').count()) || !/鼻水/.test(await page.inputValue('.modal #hv-text').catch(() => ''))) err('引き継ぎのシートの外側を押すと、書いた引き継ぎが消える');
    await page.click('.modal .modal-head [data-close]');
    const askShown = await page.waitForSelector('.modal:has-text("書いた引き継ぎを消しますか？")', { timeout: 3000 }).then(() => true, () => false);
    if (!askShown) err('書いた引き継ぎを × で閉じるとき、聞かない');
    else {
      await shot(page, 'phone_handover_close_ask', { widths: [390, 360] });
      await page.click('.modal button:has-text("書きつづける")');
      await page.waitForTimeout(200);
      if (!/鼻水/.test(await page.inputValue('.modal #hv-text').catch(() => ''))) err('「書きつづける」で、書いた引き継ぎが消えた');
      await page.click('.modal button[data-close]:has-text("やめる")');
      await page.waitForSelector('.modal:has-text("書いた引き継ぎを消しますか？")', { timeout: 3000 });
      await page.click('.modal button:has-text("消して閉じる")');
      await page.waitForTimeout(300);
      if (await page.locator('.modal').count()) err('「消して閉じる」でシートが閉じない');
    }
    await nav(page, '/help');
    if ((await onTab()) !== '/menu') err('使い方で「メニュー」に印がない: ' + (await onTab()));
    await nav(page, '/records');
    await page.waitForSelector('#rf-list .item[data-id]');
    await page.locator('#rf-list .item[data-id]').first().click();
    await page.waitForSelector('#mk-fields');
    await waitIdle(page);
    if ((await onTab()) !== '/records') err('記録をさがすから開いた書類で「さがす」に印がない: ' + (await onTab()));
    await L.ctx.close();
    // ux-8：主任が確認・承認から開いた書類は「ホーム」（さがすではない）
    const L2 = await t.open('leader', phone);
    await nav(L2.page, '/review');
    if ((await L2.page.evaluate(() => (document.querySelector('.bottomnav button.on') || {}).dataset)).path !== '/') err('確認・承認で「ホーム」に印がない');
    await L2.page.waitForSelector('.rv-row');
    await L2.page.locator('.rv-row').first().click();
    await L2.page.waitForSelector('#mk-fields');
    await waitIdle(L2.page);
    const lt = await L2.page.evaluate(() => { const b = document.querySelector('.bottomnav button.on'); return b ? b.dataset.path : ''; });
    if (lt !== '/') err('確認・承認から開いた書類で、下のメニューの印が「ホーム」でない: ' + lt);
    await L2.ctx.close();
    // ux-6：担当クラスのない看護師が日誌を開くと、書く前に理由（書いてから保存で断られない）
    const N = await t.open('staffNurse', phone);
    await nav(N.page, '/make/diary');
    const why = await N.page.locator('.mk-noclass').innerText().catch(() => '');
    if (!/担当クラス/.test(why) || (await N.page.locator('#mk-fields').count())) err('担当クラスのない人に、日誌の画面が出る（理由が出ない）: ' + why.slice(0, 80));
    await shot(N.page, 'phone_make_noclass', { widths: [390, 360] });
    await N.ctx.close();
    // ux-7：管理者のお知らせ・導入の準備は、毎晩の自動処理を始めたら、ホームを1回開くだけで消える
    const A = await t.open('admin', phone);
    const home0 = await A.page.locator('#view').innerText();
    if (!/毎晩の自動処理がまだ始まっていません/.test(home0)) err('準備：毎晩の自動処理のお知らせが出ていない');
    await nav(A.page, '/settings');
    const inst = await call(A.page, 'jobs.install', {});
    if (!inst.ok) err('毎晩の自動処理を始められない: ' + inst.msg);
    await nav(A.page, '/');
    const gone = await A.page.waitForFunction(() => {
      const v = document.getElementById('view').innerText;
      return !/毎晩の自動処理がまだ始まっていません/.test(v) && !/まだ：\s*毎晩の自動処理を始める/.test(v);
    }, null, { timeout: 6000 }).then(() => true, () => false);
    if (!gone) err('毎晩の自動処理を始めたのに、ホームのお知らせ・導入の準備が「まだ」のまま');
    // ux-11：「同じ園のすべての記録」の設定では、使い方・1枚ガイドの見える範囲もそう書く
    const sv = await call(A.page, 'settings.save', { values: { staffView: 'facility' } });
    if (!sv.ok) err('見える範囲を変えられない: ' + sv.msg);
    await A.ctx.close();
    await page.goto(`${t.BASE}/exec?as=${encodeURIComponent(t.U.staff)}`); // 開き直す（設定は起動のときに読む）
    await page.waitForSelector('#view .tile');
    await nav(page, '/help');
    const scope = await page.locator('#h-scope').innerText().catch(() => '');
    if (!/同じ園のすべての記録/.test(scope) || /りす組\s*見られない/.test(scope) || /見る権限がありません/.test(scope)) err('「同じ園のすべての記録」の設定なのに、使い方の見える範囲が担当クラスだけと書く: ' + scope.slice(0, 160));
    await nav(page, '/guide/staff');
    const sheet = await page.locator('.guide-sheet').innerText().catch(() => '');
    if (!/同じ園のすべての記録/.test(sheet)) err('1枚ガイドの見える範囲が設定とちがう');
    await St.ctx.close();
  }

  /* ---------- 19. 使いやすさの見直し（見直し2・G3） ----------
   * G3-r2-2 書く欄のあるシートは、どれも外側（暗いところ）を押しても閉じず、書いたあとは ×・やめる・Esc で閉じる前に聞く：
   *         資料を登録・資料の変更（園長・スマホ）、職員を足す（管理者・PC）、AIでまとめて登録（読み取った表）。
   *         文を選ぼうとしてシートの外で離しても閉じない（資料を見るシート）。書く欄のないシートは今までどおり外側で閉じる
   * G3-r2-1 共有のiPadの「引き継ぎを書く」：書類の画面と同じ「記入者（だれが書きましたか）」（必須・職員の名前・ほかの人）。
   *         選ばずに「残す」→ 送らずに欄を赤くして知らせる。選んだ名前で残り、書いた名前は次から選べる */
  {
    await t.server.reset();
    const sheets = (page) => page.locator('.modal').count();
    /** 暗いところ（シートの外）が、その点にあるか */
    const onBackdrop = (page, x, y) => page.evaluate(([x, y]) => { const el = document.elementFromPoint(x, y); return !!el && el.classList.contains('modal'); }, [x, y]);
    const askTitle = async (page) => (await page.locator('.modal').count()) > 1 ? (await page.locator('.modal').last().locator('h2').innerText()) : '';
    /** 知らせ（#toast）に re の文が出るのを待つ（前の知らせが残っていても、まちがえない） */
    const waitToast = (page, re) => page.waitForFunction(src => { const el = document.getElementById('toast'); return !!el && !el.hidden && new RegExp(src).test(el.innerText); }, re.source, { timeout: 6000 }).then(() => true, () => false);
    // 園長（スマホ 390）：資料を登録
    const D = await t.open('director', phone);
    let page = D.page;
    await nav(page, '/materials');
    await page.click('#mt-add');
    await page.waitForSelector('.modal #me-title');
    if (!(await onBackdrop(page, 195, 30))) err('資料を登録：シートの上に暗いところがない（たしかめられない）');
    // 書く前：外側を押しても閉じない（書く欄のあるシート）。× はすぐ閉じる（聞かない）
    await page.touchscreen.tap(195, 30);
    await page.waitForTimeout(250);
    if ((await sheets(page)) !== 1) err('資料を登録：書く前に外側を押すと閉じる（書く欄のあるシートは閉じない）');
    else {
      await page.click('.modal .modal-head [data-close]');
      await page.waitForTimeout(250);
      if (await sheets(page)) err('資料を登録：何も書いていないのに、× で閉じるときに聞く: ' + (await askTitle(page)));
    }
    // 書いたあと：外側をさわっても閉じず、文が残る
    await page.click('#mt-add');
    await page.waitForSelector('.modal #me-title');
    await page.fill('.modal #me-title', '散歩のきまり（見直し2）');
    await page.fill('.modal #me-text', '公園では、帽子をかぶる。道路では2列で歩く。保育者は前と後ろにつく。');
    await page.touchscreen.tap(195, 30);
    await page.waitForTimeout(300);
    const kept = (await sheets(page)) === 1 ? await page.inputValue('.modal #me-text').catch(() => '') : '';
    if (!/2列で歩く/.test(kept)) err('資料を登録：書いたあとに外側をさわると、シートが閉じて書いた文が消える');
    if (!(await sheets(page))) { await page.click('#mt-add'); await page.waitForSelector('.modal #me-text'); await page.fill('.modal #me-text', '公園では、帽子をかぶる。道路では2列で歩く。'); }
    // × → 聞く →「書きつづける」で文が残る → Esc → 聞く →「消して閉じる」で閉じる
    await page.click('.modal .modal-head [data-close]');
    const asked = await page.waitForSelector('.modal:has-text("書いた内容を消しますか？")', { timeout: 3000 }).then(() => true, () => false);
    if (!asked) err('資料を登録：書いたあとに × で閉じるとき、聞かない');
    else {
      await shot(page, 'phone_material_close_ask', { widths: [390, 360] });
      await page.click('.modal button:has-text("書きつづける")');
      await page.waitForTimeout(200);
      if (!/2列で歩く/.test(await page.inputValue('.modal #me-text').catch(() => ''))) err('資料を登録：「書きつづける」で文が消えた');
      await page.keyboard.press('Escape');
      await page.waitForSelector('.modal:has-text("書いた内容を消しますか？")', { timeout: 3000 }).catch(() => err('資料を登録：Esc で閉じるとき、聞かない'));
      await page.click('.modal button:has-text("消して閉じる")');
      await page.waitForTimeout(300);
      if (await sheets(page)) err('資料を登録：「消して閉じる」で閉じない');
    }
    // 保存する（AIは呼ばない）→ 資料の変更で書き足して Esc →「書きかえた内容を消しますか？」（前に保存した内容はそのまま）
    await page.click('#mt-add');
    await page.waitForSelector('.modal #me-title');
    await page.fill('.modal #me-title', '散歩のきまり（見直し2）');
    await page.fill('.modal #me-text', '公園では、帽子をかぶる。道路では2列で歩く。');
    await page.click('.modal #me-ok');
    await waitIdle(page);
    await page.waitForSelector('#mt-list [data-id]');
    await page.locator('#mt-list [data-id]').filter({ hasText: '散歩のきまり（見直し2）' }).first().click();
    await page.waitForSelector('.modal #mo-edit');
    await page.click('.modal #mo-edit');
    await page.waitForSelector('.modal #me-text');
    await page.focus('.modal #me-text');
    await page.keyboard.press('Control+End');
    await page.keyboard.type('雨の日は室内。');
    await page.touchscreen.tap(195, 30);
    await page.waitForTimeout(250);
    if ((await sheets(page)) !== 1) err('資料の変更：書き足したあとに外側をさわると閉じる');
    if (await sheets(page)) await page.keyboard.press('Escape');
    const ask2 = await page.waitForSelector('.modal:has-text("書きかえた内容を消しますか？")', { timeout: 3000 }).then(() => true, () => false);
    if (!ask2) err('資料の変更：書き足したあとに Esc で閉じるとき「書きかえた内容を消しますか？」と聞かない');
    else {
      const body = await page.locator('.modal').last().innerText();
      if (!/前に保存した内容は、そのままです/.test(body)) err('資料の変更の聞き方に「前に保存した内容は、そのまま」がない: ' + body.slice(0, 120));
      await page.click('.modal button:has-text("消して閉じる")');
      await page.waitForTimeout(300);
    }
    await D.ctx.close();

    // 園長（PC）：資料を見るシート（書く欄なし）で、文を選ぼうとしてシートの外で離しても閉じない。外側を押せば今までどおり閉じる
    const DP = await t.open('director', pc);
    page = DP.page;
    await nav(page, '/materials');
    await page.waitForSelector('#mt-list [data-id]');
    await page.locator('#mt-list [data-id]').filter({ hasText: '散歩のきまり（見直し2）' }).first().click();
    await page.waitForSelector('.modal .prewrap');
    const tb = await page.locator('.modal .prewrap').boundingBox();
    if (!(await onBackdrop(page, 8, 8))) err('資料を見る：左上が暗いところでない（たしかめられない）');
    await page.mouse.move(tb.x + 20, tb.y + 10);
    await page.mouse.down();
    await page.mouse.move(tb.x + tb.width / 2, tb.y + 12, { steps: 4 });
    await page.mouse.move(8, 8, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(250);
    if ((await sheets(page)) !== 1) err('資料を見る：文を選んでシートの外で離すと、シートが閉じる');
    if (!(await sheets(page))) { await page.locator('#mt-list [data-id]').filter({ hasText: '散歩のきまり（見直し2）' }).first().click(); await page.waitForSelector('.modal .prewrap'); }
    await page.mouse.click(8, 8);
    await page.waitForTimeout(250);
    if (await sheets(page)) err('資料を見る（書く欄なし）：外側を押しても閉じない');
    // 資料を登録（PC）：本文を選んで外で離しても閉じない
    await page.click('#mt-add');
    await page.waitForSelector('.modal #me-text');
    await page.fill('.modal #me-text', 'プールの前に、体温と体調を確かめる。');
    const ab = await page.locator('.modal #me-text').boundingBox();
    await page.mouse.move(ab.x + 10, ab.y + 10);
    await page.mouse.down();
    await page.mouse.move(8, 8, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(250);
    if ((await sheets(page)) !== 1 || !/体温/.test(await page.inputValue('.modal #me-text').catch(() => ''))) err('資料を登録：本文を選んでシートの外で離すと、書いた文が消える');
    await page.evaluate(() => { document.querySelectorAll('.modal').forEach(m => m.remove()); });
    // AIでまとめて登録（園児）：読み取った表があるときは、外側で閉じず、× で「読み取った表を消しますか？」
    await nav(page, '/master/children');
    await page.click('#ms-ai');
    await page.waitForSelector('.modal #ai-src');
    await page.fill('.modal #ai-src', '山田 はな はなちゃん うさぎ組');
    await page.click('.modal #ai-run');
    await page.waitForSelector('.modal button:has-text("送って読み取る")');
    await page.click('.modal button:has-text("送って読み取る")');
    await waitIdle(page);
    const gotTable = await page.waitForSelector('.modal #ai-prev table', { timeout: 15000 }).then(() => true, () => false);
    if (!gotTable) err('AIでまとめて登録：読み取った表が出ない');
    else {
      await page.mouse.click(8, 8);
      await page.waitForTimeout(250);
      if (!(await page.locator('.modal #ai-prev table').count())) err('AIでまとめて登録：外側を押すと、読み取った表が消える（もう一度AIに送らないと戻らない）');
      if (await sheets(page)) await page.click('.modal .modal-head [data-close]');
      const ask3 = await page.waitForSelector('.modal:has-text("読み取った表を消しますか？")', { timeout: 3000 }).then(() => true, () => false);
      if (!ask3) err('AIでまとめて登録：読み取った表があるのに、× で閉じるとき聞かない');
      else {
        if (!/名簿をまたAIに送ります/.test(await page.locator('.modal').last().innerText())) err('AIでまとめて登録：閉じると名簿をまたAIに送ることを言わない');
        await page.click('.modal button:has-text("書きつづける")');
        await page.waitForTimeout(200);
        if (!(await page.locator('.modal #ai-prev table').count())) err('AIでまとめて登録：「書きつづける」で表が消えた');
      }
    }
    await DP.ctx.close();

    // 管理者（PC）：職員を足す。2つ書いて外側を押しても閉じない。× で聞く
    const A = await t.open('admin', pc);
    page = A.page;
    await nav(page, '/master/users');
    await page.click('#ms-add');
    await page.waitForSelector('.modal #mu-ok');
    await page.fill('.modal #mu-name', '新人 さくら');
    await page.fill('.modal #mu-email', 'sakura-new@example-hoiku.jp');
    await page.mouse.click(8, 8);
    await page.waitForTimeout(250);
    if ((await sheets(page)) !== 1 || (await page.inputValue('.modal #mu-name').catch(() => '')) !== '新人 さくら') err('職員を足す：書いたあとに外側を押すと、シートが閉じて書いた内容が消える');
    if (!(await sheets(page))) { await page.click('#ms-add'); await page.waitForSelector('.modal #mu-ok'); await page.fill('.modal #mu-name', '新人 さくら'); }
    await page.click('.modal .modal-head [data-close]');
    if (!(await page.waitForSelector('.modal:has-text("書いた内容を消しますか？")', { timeout: 3000 }).then(() => true, () => false))) err('職員を足す：書いたあとに × で閉じるとき、聞かない');
    else { await page.click('.modal button:has-text("消して閉じる")'); await page.waitForTimeout(250); if (await sheets(page)) err('職員を足す：「消して閉じる」で閉じない'); }
    await A.ctx.close();

    // 共有のiPad（うさぎ組）：引き継ぎの記入者
    const I = await t.open('ipadUsagi', phone);
    page = I.page;
    await nav(page, '/handover');
    await page.waitForSelector('#hv-write');
    await page.click('#hv-write');
    await page.waitForSelector('.modal #hv-text');
    const wf = await page.evaluate(() => {
      const box = document.querySelector('.modal [data-fbox="__writer"]');
      const sel = document.getElementById('hv-writer-sel');
      return { box: !!box, label: box ? box.querySelector('label').textContent.trim() : '', req: !!(box && box.querySelector('.chip.req')), opts: sel ? Array.from(sel.options).map(o => o.textContent.trim()) : [] };
    });
    if (!wf.box || wf.label !== '記入者（だれが書きましたか）' || !wf.req) err('共有のiPadの引き継ぎに、書類の画面と同じ「記入者（だれが書きましたか）」（必須）がない: ' + JSON.stringify(wf));
    if (wf.opts.indexOf('先生 一郎') < 0 || !/ほかの人（名前を書く）/.test(wf.opts.join('|'))) err('引き継ぎの記入者に、職員の名前・ほかの人がない: ' + wf.opts.join('|'));
    const sent = [];
    await page.route('**/__run', r => { const a = argsOf(r); if (a && a[0] === 'handover.add') sent.push(a[1]); return r.fallback(); });
    await page.fill('.modal #hv-text', 'うさぎ組：はなちゃん、午後から少し鼻水。お迎えのときに伝えてください');
    await page.click('.modal #hv-save');
    const told = await waitToast(page, /記入者（だれが書きましたか）を選んでください/);
    await page.waitForTimeout(200);
    if (sent.length) err('記入者を選ばずに「残す」を押すと、サーバーに送って断られる（送る前に止めない）');
    if (!told) err('記入者を選ばずに「残す」の知らせ: ' + (await page.locator('#toast').innerText().catch(() => '')));
    if (!(await page.locator('.modal [data-fbox="__writer"].missing').count())) err('記入者を選ばずに「残す」を押しても、記入者の欄に印が付かない');
    if (!/鼻水/.test(await page.inputValue('.modal #hv-text').catch(() => ''))) err('記入者を選ばずに「残す」を押すと、書いた引き継ぎが消える');
    await shot(page, 'phone_handover_writer_missing', { widths: [390, 360] });
    await page.selectOption('.modal #hv-writer-sel', '先生 一郎');
    if (await page.locator('.modal [data-fbox="__writer"].missing').count()) err('記入者を選んでも、赤い枠が消えない');
    await page.click('.modal #hv-save');
    const done1 = await waitToast(page, /引き継ぎを残しました/);
    await page.waitForFunction(() => !document.querySelector('.modal'), null, { timeout: 5000 }).catch(() => {});
    if (!done1 || (sent[0] || {}).writerName !== '先生 一郎') err('記入者を選んで「残す」で残らない: ' + JSON.stringify(sent[0] || {}));
    await page.waitForFunction(() => /うさぎ組（先生 一郎・/.test((document.getElementById('hv-list') || {}).innerText || ''), null, { timeout: 5000 })
      .catch(() => err('残した引き継ぎが「うさぎ組（先生 一郎・…）」で並ばない'));
    // ほかの人（名前を書く）→ 次に開いたときは「この端末で前に書いた名前」から選べる
    await page.click('#hv-write');
    await page.waitForSelector('.modal #hv-writer-sel');
    await page.fill('.modal #hv-text', '園全体：午後の避難訓練は15時から');
    await page.selectOption('.modal #hv-writer-sel', '__other__');
    await page.fill('.modal #hv-writer-name', '応援 みどり');
    // 登録されていない名前の注意：引き継ぎは確認（承認）しないので、確認のときのわけは出さない（見直し3・G3）
    const unk = (await page.isVisible('.modal #hv-writer-unknown')) ? await page.textContent('.modal #hv-writer-unknown') : '';
    if (!/同じ人が別の名前で残らないように、職員は上の一覧から選んでください/.test(unk) || /確認/.test(unk)) err('引き継ぎの登録されていない名前の注意が、引き継ぎに合っていない: ' + unk);
    await page.click('.modal #hv-save');
    await page.waitForFunction(() => !document.querySelector('.modal'), null, { timeout: 5000 }).catch(() => err('「ほかの人（名前を書く）」で残すと、シートが閉じない'));
    if ((sent[1] || {}).writerName !== '応援 みどり') err('「ほかの人（名前を書く）」の名前で残らない: ' + JSON.stringify(sent[1] || {}));
    await page.click('#hv-write');
    await page.waitForSelector('.modal #hv-writer-sel');
    const remembered = await page.$$eval('.modal #hv-writer-sel optgroup', gs => gs.map(g => g.label + ':' + Array.from(g.querySelectorAll('option')).map(o => o.value).join(',')));
    if (!remembered.some(x => /^この端末で前に書いた名前:.*応援 みどり/.test(x))) err('書いた名前が、次の引き継ぎの記入者で選べない: ' + remembered.join(' / '));
    await shot(page, 'phone_handover_writer', { widths: [390, 360] });
    await page.click('.modal .modal-head [data-close]');
    await I.ctx.close();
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
