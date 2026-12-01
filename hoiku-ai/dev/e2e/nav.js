/**
 * 画面の流れ（ホーム・書類をつくる・メニュー・使い方・1枚ガイド・こまったこと）の確認 — 担当：WS-D（spec 6.5 Navigation / Feedback）
 * delayApi(page, 'records.save', 50000) で、その操作の返事を遅らせられます（元に戻す関数が返る）。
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
      if (hasPage) {
        await nav(a.page, '/feedback');
        if ((await a.page.locator('#view').innerText()).indexOf('日誌の出欠を毎日同じように書くのが手間です') < 0) err('/feedback に送った声が出ない');
      }
      await a.ctx.close();
      return finish();
    }
    await ctx.close();
  }
  return finish();

  /** 返事を遅らせる道具（delayApi）が効くこと */
  async function finish() {
    const { ctx, page } = await t.open('staff', phone);
    const undo = await t.delayApi(page, 'records.list', 1200);
    const ms = await page.evaluate(async () => { const s = Date.now(); await call('records.list', {}); return Date.now() - s; });
    await undo();
    if (ms < 1100) err('delayApi で返事が遅くならない: ' + ms + 'ms');
    await ctx.close();
  }
};
