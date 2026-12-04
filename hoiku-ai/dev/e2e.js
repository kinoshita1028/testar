/**
 * 画面の自動確認（Playwright）
 *   node dev/server.js を起動してから  node dev/e2e.js [出力フォルダ] [--only main,nav,…] [--no-fake-media] [--fake-audio <wav>]
 *
 *   main          … このファイルの今までの流れ（先生・主任・本部・管理者・同時に直す・部品の欠け）
 *   dev/e2e/*.js  … 流れ（WS-A〜E）ごとの確認。どれも module.exports = async function (t) { … }。始める前にサーバーをお試しデータの直後に戻す
 *   --only        … 動かすもの（main・approval・access・ai-send・nav・doctypes をカンマ区切りで）
 *   マイク・カメラは偽物の機器（Chromium の fake device）。--fake-audio で声の WAV を流せる（なければ dev/fixtures/voice.wav）
 *
 * t（流れごとのファイルに渡すもの）
 *   browser, devices, BASE, OUT, U（職員のメールアドレス）, errors（ここに足すと失敗になる）
 *   open(who, device) / openFrame(who, device, { mode: 'strict'|'sites', hash, query }) → { ctx, page, frame }
 *   shot(page, name, { widths }) … スクリーンショット。そのときの幅と 390px で横にはみ出していないかも確かめる（widths で 360 なども）
 *   nav(page, path), waitIdle(page), noOverflow(page, name, widths), pdfMediaBox(buffer), delayApi(page, action, ms) → 元に戻す関数
 *   server.state() / server.set({…}) / server.reset() / server.clock({ set|add|reset })（dev/server.js の /__state・/__clock）
 *   media.grant(ctx) … マイク・カメラを許可する
 */
'use strict';
const { chromium, devices } = require('playwright');
const path = require('path');
const fs = require('fs');
const { USERS } = require('./seed');

const argv = process.argv.slice(2);
const valueOf = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
const positional = argv.filter((a, i) => !/^--/.test(a) && ['--only', '--fake-audio'].indexOf(argv[i - 1]) < 0);
const BASE = 'http://localhost:' + (process.env.PORT || 8787);
const OUT = positional[0] || path.join(__dirname, 'shots');
const ONLY = valueOf('--only') ? valueOf('--only').split(',').map(x => x.trim()).filter(Boolean) : null;
const FAKE_MEDIA = argv.indexOf('--no-fake-media') < 0;
const FAKE_AUDIO = valueOf('--fake-audio') || (fs.existsSync(path.join(__dirname, 'fixtures', 'voice.wav')) ? path.join(__dirname, 'fixtures', 'voice.wav') : '');
fs.mkdirSync(OUT, { recursive: true });
const U = Object.assign({}, USERS, { newbie: 'new@example-hoiku.jp' });
const errors = [];
let step = 0;

async function newContext(browser, who, ctxOpts) {
  const ctx = await browser.newContext(Object.assign({ locale: 'ja-JP', timezoneId: 'Asia/Tokyo' }, ctxOpts || {}));
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`[${who}] pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`[${who}] console: ${m.text()}`); });
  page.on('dialog', d => d.accept());
  return { ctx, page };
}
async function open(browser, who, ctxOpts) {
  const { ctx, page } = await newContext(browser, who, ctxOpts);
  await page.goto(`${BASE}/exec?as=${encodeURIComponent(U[who] || who)}`);
  await page.waitForSelector('#view .tile, #view .card, .content .card', { timeout: 15000 });
  return { ctx, page };
}
/** Apps Script（strict：2重の iframe）や Google サイト（sites：3重）の中でアプリを開く。frame はアプリの iframe */
async function openFrame(browser, who, ctxOpts, o) {
  o = o || {};
  const { ctx, page } = await newContext(browser, who, ctxOpts);
  await ctx.addCookies([{ name: 'as', value: encodeURIComponent(U[who] || who), url: BASE }]);
  const q = new URLSearchParams(Object.assign({ mode: o.mode || 'strict' }, o.query || {}, o.hash ? { hash: o.hash } : {}));
  await page.goto(`${BASE}/__frame?${q.toString()}`);
  let frame = null;
  for (let i = 0; i < 100 && !frame; i++) { frame = page.frame({ name: 'userHtmlFrame' }); if (!frame) await page.waitForTimeout(100); }
  if (!frame) throw new Error('アプリの iframe が見つからない');
  await frame.waitForSelector('#view .tile, #view .card, .content .card, #mk-input', { timeout: 15000 });
  return { ctx, page, frame };
}
/** 横にはみ出していないか（幅を変えて確かめ、元の大きさに戻す）→ { 幅: はみ出した px } */
async function noOverflow(page, name, widths) {
  widths = widths || [390];
  const vp = page.viewportSize();
  const out = {};
  for (const w of widths) {
    if (!vp || vp.width !== w) await page.setViewportSize({ width: w, height: vp ? vp.height : 844 });
    await page.waitForTimeout(150);
    out[w] = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (out[w] > 1) errors.push(`横にはみ出している（${w}px で ${out[w]}px）: ${name}`);
  }
  if (vp && page.viewportSize().width !== vp.width) { await page.setViewportSize(vp); await page.waitForTimeout(150); }
  return out;
}
/**
 * スクリーンショット。そのときの幅ではみ出していないかと、o.widths（ふだんは 390）の幅でもはみ出していないかを確かめる。
 * 印刷（print_〜）は紙の幅なので確かめない。o.widths = [] でそのときの幅だけ
 * 画面の出だしの動き（.content > * のぴょんと出る pop-in など）の途中を写さないよう、写すときだけ動きを終わらせる
 * （Playwright の animations: 'disabled'。終わりのある動きは最後の形に、くり返す動きははじめの形で写し、写したあとはまた動く。使う人の画面は変えない）
 */
async function shot(page, name, o) {
  o = o || {};
  step++;
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (over > 1 && !/^print/.test(name)) errors.push(`横にはみ出している（${over}px）: ${name}`);
  const file = path.join(OUT, String(step).padStart(2, '0') + '_' + name + '.png');
  await page.screenshot({ path: file, fullPage: true, animations: 'disabled' });
  console.log('📸', path.basename(file));
  const widths = o.widths || [390];
  if (!/^print/.test(name) && widths.length) await noOverflow(page, name, widths);
}
/** PDF の中のページ数と用紙の大きさ（MediaBox、pt）。A4 は 595.28 × 841.89 */
function pdfMediaBox(buf) {
  const s = Buffer.isBuffer(buf) ? buf.toString('latin1') : String(buf);
  const pages = (s.match(/\/Type\s*\/Page(?![a-zA-Z])/g) || []).length;
  const boxes = [];
  const re = /\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/g;
  let m;
  while ((m = re.exec(s))) boxes.push([m[1], m[2], m[3], m[4]].map(Number));
  const isA4 = b => Math.abs((b[2] - b[0]) - 595.28) < 2 && Math.abs((b[3] - b[1]) - 841.89) < 2;
  return { pages, boxes, a4: boxes.length > 0 && boxes.every(isA4), singleA4: pages === 1 && boxes.length > 0 && boxes.every(isA4) };
}
/** その操作（api の action）のサーバーへの呼び出しを ms だけ遅らせる（時間切れの確かめ）。→ 元に戻す関数 */
async function delayApi(page, action, ms) {
  const handler = async (route) => {
    let body = null;
    try { body = route.request().postDataJSON(); } catch (e) { body = null; }
    if (body && body.fn === 'api' && body.args && body.args[0] === action) await new Promise(r => setTimeout(r, ms));
    await route.continue();
  };
  await page.route('**/__run', handler);
  return () => page.unroute('**/__run', handler);
}
/** dev/server.js のテスト用の入口 */
const server = {
  state: async () => (await fetch(BASE + '/__state')).json(),
  set: async (o) => {
    const r = await (await fetch(BASE + '/__state', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(o || {}) })).json();
    if (r.error) throw new Error('/__state: ' + r.error);
    return r;
  },
  reset: async () => server.set({ reset: true }),
  clock: async (q) => (await fetch(BASE + '/__clock' + (q ? '?' + new URLSearchParams(q).toString() : ''))).json()
};
const media = { grant: (ctx) => ctx.grantPermissions(['microphone', 'camera'], { origin: BASE }) };
async function waitIdle(page) {
  await page.waitForFunction(() => document.getElementById('overlay').hidden, null, { timeout: 20000 });
  await page.waitForTimeout(150);
}
/**
 * 提出の前の確かめ（WS-A。spec 4.1-6）：「提出の前に、ここだけ確かめてください」が出たら、
 * AIからの確認は「確かめた」、要確認は「いまは分からない」（確認中：受診結果待ち）にする。出ていなければ何もしない → 出たか
 */
async function passGate(page) {
  let shown = false;
  for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(400);
    const sheet = page.locator('.modal .gate-sheet');
    if (!(await sheet.count())) return shown;
    shown = true;
    const done = sheet.locator('[data-done]').first(), pend = sheet.locator('[data-pend]').first();
    if (await done.count()) { await done.click(); await waitIdle(page); continue; }
    if (await pend.count()) { await pend.click(); await page.fill('#pr-in', '受診結果待ち'); await page.click('#pr-ok'); await waitIdle(page); continue; }
    errors.push('提出の前の確かめに、必須の空欄が残っている: ' + (await sheet.textContent()).slice(0, 120));
    await page.click('.modal [data-close]');
    return shown;
  }
  return shown;
}
async function nav(page, label) {
  await page.evaluate(p => go(p, { force: true }), label);
  await page.waitForTimeout(300);
  await waitIdle(page);
}

/** 今までの流れ（main） */
async function mainFlow(browser) {
  const phone = devices['iPhone 13'];
  {
    /* 1. 先生（スマホ）：ホーム → 日誌を話して作る → 提出 */
    let { ctx, page } = await open(browser, 'staff', phone);
    await shot(page, 'phone_staff_home');
    /* 画面の部品がすべて動き、どれも同じ版（アプリの版）であること */
    const parts = await page.evaluate(() => ({ miss: hoikuMissingParts(), odd: hoikuOddVersions(), n: Object.keys(window.HOIKU_PV || {}).length }));
    if (parts.miss.length || parts.odd.length || parts.n < 10) errors.push('画面の部品がそろっていない・版がまざっている: ' + JSON.stringify(parts));
    await page.click('.tile[data-path="/make/diary"]');
    await page.waitForSelector('#mk-input');
    await page.waitForTimeout(400);
    await shot(page, 'phone_diary_empty');
    if (!(await page.locator('.input-panel .pii-note [data-policy]').count())) errors.push('日誌の入力パネルに個人情報の注意書きがない');
    await page.click('.input-panel .pii-note [data-policy]');
    await page.waitForSelector('.modal .policy-text');
    const pol = await page.textContent('.modal .policy-text');
    if (!/個人を特定できる情報/.test(pol) || !/OpenAI/.test(pol)) errors.push('AIの利用ルールが表示されない: ' + pol.slice(0, 80));
    await shot(page, 'phone_ai_policy');
    await page.click('.modal button:has-text("わかりました")');
    await page.waitForSelector('.modal', { state: 'detached' });
    await page.fill('#mk-input', '今日は天気がよくて園庭で砂遊び。はなちゃんが初めてスコップで山を作れて「みて！」と嬉しそうだった。そうくんは友だちと順番にブランコを使えた。欠席は1名で発熱。午睡はみんなよく眠れた');
    await page.click('#mk-draft');
    await waitIdle(page);
    await page.waitForSelector('.filled-ai');
    await shot(page, 'phone_diary_ai_filled');
    const allText = await page.evaluate(() => JSON.stringify(Editor.read()));
    if (!/はな/.test(allText) || /\[(子ども|職員)\d/.test(allText)) errors.push('名前の置き換えが元に戻っていない: ' + allText.slice(0, 200));
    await page.click('#ac-submit');
    await waitIdle(page);
    // v6：要確認・AIからの確認が残っていると「提出の前に、ここだけ確かめてください」（このまま提出する、はない）
    if (!(await passGate(page))) errors.push('AIの下書きの要確認があるのに、提出の前の確かめが出ない');
    await page.click('#ac-submit');
    await waitIdle(page);
    /* 提出のお祝い：ダイアログが出て、「とじる」で記録に戻れる */
    await page.waitForSelector('.celebrate[role="dialog"][aria-modal="true"]', { timeout: 5000 });
    const cel = await page.evaluate(() => ({ title: (document.getElementById('cel-t') || {}).textContent, focus: document.activeElement && document.activeElement.textContent, live: document.getElementById('live').textContent }));
    if (cel.title !== '提出しました！' || !/ホームへもどる/.test(cel.focus || '')) errors.push('提出のお祝いの表示・フォーカスがおかしい: ' + JSON.stringify(cel));
    await page.waitForTimeout(900);
    await shot(page, 'phone_diary_celebrate');
    await page.click('.celebrate button:has-text("とじる")');
    await page.waitForSelector('.celebrate', { state: 'detached', timeout: 3000 });
    await page.waitForSelector('.chip.submitted');
    await shot(page, 'phone_diary_submitted');
    const diaryUrl = page.url();
    const diaryId = await page.evaluate(() => E.rec.id);

    /* 1b. 編集して保存 → 変更の記録から1項目だけ戻す */
    await page.fill('[data-key="reflection"]', 'まちがえて書き換えた内容');
    await page.click('#ac-save');
    await waitIdle(page);
    await page.click('#ac-more');
    await page.click('.modal [data-a="history"]');
    await waitIdle(page);
    await page.waitForSelector('.modal [data-restore]');
    await page.locator('.modal input[data-k="c.reflection"]').first().check();
    await shot(page, 'phone_history_restore');
    await page.locator('.modal [data-restore]').first().click();
    await page.locator('.modal button:has-text("元に戻す")').last().click();
    await waitIdle(page);
    await page.waitForTimeout(500);
    const refl = await page.inputValue('[data-key="reflection"]');
    if (/まちがえて/.test(refl)) errors.push('項目の復元ができていない: ' + refl);

    /* 1c. 保護者への連絡（コピー・やさしい日本語） */
    await nav(page, '/make/notice');
    await page.fill('#mk-input', '来週金曜に芋ほり遠足。汚れてもいい服と軍手とタオルを持ってきてほしい。雨なら翌週に延期');
    await page.click('#mk-draft');
    await waitIdle(page);
    await page.click('#nx-easy');
    await waitIdle(page);
    await shot(page, 'phone_notice_easy_japanese');
    await page.click('.modal [data-close]');

    /* 1d. AIに相談（続けてやり取り） */
    await nav(page, '/consult');
    await shot(page, 'phone_consult_top');
    await page.click('.starter >> nth=0');
    await page.waitForSelector('#cs-text');
    if (!(await page.locator('#view .pii-note').count())) errors.push('相談の入力欄に個人情報の注意書きがない');
    await page.click('#cs-send');
    await page.waitForSelector('.msg.assistant .msg-tools', { timeout: 15000 });
    await page.fill('#cs-text', '保護者にはどう伝えたらいい？');
    await page.click('#cs-send');
    await page.waitForFunction(() => document.querySelectorAll('.msg.assistant .msg-tools').length >= 2, null, { timeout: 15000 });
    await shot(page, 'phone_consult_chat');

    /* 1e. ヒヤリハット */
    await nav(page, '/make/incident');
    await page.fill('#mk-input', '10時半ごろ園庭で2歳の子がすべり台の階段で足をすべらせそうになった。近くの保育士が支えてけがはなし。階段が朝露でぬれていた');
    await page.click('#mk-draft');
    await waitIdle(page);
    await page.click('#ac-submit');
    await waitIdle(page);
    if (await passGate(page)) { await page.click('#ac-submit'); await waitIdle(page); }
    await page.waitForSelector('.celebrate', { timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.waitForSelector('.celebrate', { state: 'detached', timeout: 3000 });
    await page.waitForSelector('.chip.submitted');
    await shot(page, 'phone_incident_submitted');

    /* 1e2. 印刷・保存（iPhone）：PDF はドライブのリンクで開けて、「ファイルに保存」の案内が出る */
    await page.click('#ac-print');
    await page.waitForSelector('.modal [data-fmt="pdf"]');
    await shot(page, 'phone_print_menu');
    await page.click('.modal [data-fmt="pdf"]');
    await waitIdle(page);
    await page.waitForSelector('.modal [data-out="open"]', { timeout: 15000 });
    const phoneOut = await page.evaluate(() => {
      const m = document.querySelector('.modal');
      const open = m.querySelector('[data-out="open"]');
      return { href: open.getAttribute('href'), target: open.getAttribute('target'), hint: m.textContent, primary: open.classList.contains('btn-primary') };
    });
    if (!/drive\.google\.com/.test(phoneOut.href || '') || phoneOut.target !== '_blank' || !phoneOut.primary) errors.push('iPhone でドライブのリンクが出ていない: ' + JSON.stringify(phoneOut).slice(0, 200));
    if (!/ファイルに保存/.test(phoneOut.hint)) errors.push('iPhone の保存のしかたの案内がない');
    await shot(page, 'phone_pdf_fallback');
    await page.click('.modal [data-close]');

    /* 1f. 印刷画面（書類として・枠に合わせて・貼り付け） */
    const pr = await ctx.newPage();
    pr.on('pageerror', e => errors.push('[print] ' + e.message));
    await pr.setViewportSize({ width: 1100, height: 900 });
    for (const mode of ['sheet', 'form', 'paste']) {
      await pr.goto(`${BASE}/exec?page=print&id=${diaryId}&mode=${mode}`);
      await pr.waitForTimeout(600);
      await shot(pr, 'print_diary_' + mode);
    }
    await ctx.close();

    /* 2. 主任（タブレット）：確認・承認、週案（先週の日誌から） */
    ({ ctx, page } = await open(browser, 'leader', devices['iPad (gen 7)']));
    await shot(page, 'tablet_leader_home');
    await nav(page, '/review');
    await shot(page, 'tablet_review_list');
    await page.locator('.item').first().click();
    await page.waitForSelector('#ap-ok');
    await waitIdle(page);
    // 確認する人の欄は内容のあと（読む前に確認のボタンが出ない。WS-A fix1）。下のボタンの「確認する」でそこへ移る
    const order = await page.evaluate(() => document.getElementById('ap-ok').getBoundingClientRect().top > document.getElementById('mk-fields').getBoundingClientRect().top);
    if (!order) errors.push('確認のボタンが内容より上にある（読む前に押せてしまう）');
    if (!(await page.isVisible('#ac-approve'))) errors.push('下のボタンに「確認する」がない');
    await shot(page, 'tablet_review_open');
    await page.fill('#ap-comment', 'よく見ています。');
    await page.click('#ap-ok');
    await waitIdle(page);
    await page.waitForSelector('.stamp');
    await shot(page, 'tablet_approved');
    // うさぎ組の今週の週案はお試しデータ（R6）にあるので、ぱんだ組で作る（同じ週の2つ目は「別保存」になる。WS-E）
    await page.evaluate(() => { S.query = { classId: (S.boot.classes.find(c => c.name === 'ぱんだ組') || {}).id }; });
    await nav(page, '/make/weekly');
    await page.selectOption('#mk-class', { label: 'ぱんだ組（3歳児）' });
    await page.waitForTimeout(800);
    await page.fill('#mk-input', '来週は発表会の練習が中心。先週は友だちとの関わりが増えたので、ごっこ遊びを広げたい');
    await page.click('#mk-draft');
    await waitIdle(page);
    await shot(page, 'tablet_weekly_ai');
    await page.click('#ac-save');
    await waitIdle(page);
    const weeklyId = await page.evaluate(() => E.rec.id);
    const pr2 = await ctx.newPage();
    pr2.on('pageerror', e => errors.push('[print2] ' + e.message));
    await pr2.setViewportSize({ width: 1300, height: 950 });
    await pr2.goto(`${BASE}/exec?page=print&id=${weeklyId}&mode=form`);
    await pr2.waitForTimeout(600);
    await shot(pr2, 'print_weekly_form');
    await pr2.click('[data-on="0"]');
    await pr2.waitForTimeout(300);
    await shot(pr2, 'print_weekly_form_frames');

    /* 2b. 書式の登録：用紙の写真から読み取る → 印刷の枠 */
    await nav(page, '/templates');
    await shot(page, 'tablet_templates');
    await page.locator('[data-dup]').first().click();
    await waitIdle(page);
    await page.waitForSelector('#te-name');
    await page.click('[data-tab="ai"]');
    await page.fill('#ai-text', '上にねらい、真ん中に曜日の表、下に反省欄がある週案簿');
    await page.click('#ai-go');
    await waitIdle(page);
    await page.click('#ai-use');
    await page.waitForSelector('#pp-paperbox .pbox');
    await page.locator('#pp-paperbox .pbox').first().click();
    await shot(page, 'tablet_template_boxes');
    await page.click('#te-save');
    await waitIdle(page);
    await ctx.close();

    /* 3. 本部・経営（PC）：園の状況、利用記録の確認 */
    ({ ctx, page } = await open(browser, 'hq', { viewport: { width: 1440, height: 900 } }));
    await shot(page, 'pc_hq_home');
    await nav(page, '/dashboard');
    await page.waitForSelector('.stat-grid');
    await page.waitForSelector('#db-ai, #db-incidents .empty');
    await shot(page, 'pc_dashboard');
    await nav(page, '/records');
    await page.waitForSelector('#rf-list button.item');
    await page.click('#rf-pick');
    await page.locator('#rf-list [data-pick]').nth(0).check();
    await page.locator('#rf-list [data-pick]').nth(1).check();
    await shot(page, 'pc_records_pick');
    await page.click('#rf-go');
    await page.waitForSelector('.modal #ob-go');
    const dlPdf = page.waitForEvent('download', { timeout: 15000 });
    await page.click('#ob-go');
    const pdfFile = await dlPdf.catch(e => null);
    if (!pdfFile || !/_2件\.pdf$/.test(pdfFile.suggestedFilename())) errors.push('まとめたPDFがダウンロードされない: ' + (pdfFile && pdfFile.suggestedFilename()));
    else {
      const head = fs.readFileSync(await pdfFile.path()).toString('utf8', 0, 8);
      if (!/^%PDF/.test(head)) errors.push('ダウンロードしたファイルがPDFではない: ' + head);
    }
    await page.waitForSelector('.modal [data-out="save"]');
    await shot(page, 'pc_bulk_done');
    await page.click('.modal [data-close]');
    await page.click('#rf-pick');
    await page.click('#rf-table');
    await page.waitForSelector('.modal #ol-go');
    await page.click('.modal .out-fmt [data-f="csv"]');
    const dlCsv = page.waitForEvent('download', { timeout: 15000 });
    await page.click('#ol-go');
    const csvFile = await dlCsv.catch(e => null);
    if (!csvFile || !/^\d{4}-\d{2}-\d{2}_記録の一覧_.*\.csv$/.test(csvFile.suggestedFilename())) errors.push('一覧のCSVがダウンロードされない: ' + (csvFile && csvFile.suggestedFilename()));
    await page.click('.modal [data-close]');
    await page.click('#rf-bundle');
    await page.waitForSelector('.modal #op-go');
    await shot(page, 'pc_bundle_presets');
    await page.click('.modal [data-close]');
    await nav(page, '/audit');
    await page.waitForSelector('#au-list table');
    await shot(page, 'pc_audit_ai');
    await page.locator('#au-list tr.click').first().click();
    await waitIdle(page);
    await page.waitForSelector('.modal');
    await shot(page, 'pc_audit_detail');
    await page.click('.modal [data-close]');
    await ctx.close();

    /* 4. 管理者（PC）：設定、職員 */
    ({ ctx, page } = await open(browser, 'admin', { viewport: { width: 1280, height: 860 } }));
    await nav(page, '/settings');
    await page.waitForSelector('#st-models select[data-model="draft"]');
    await shot(page, 'pc_settings');
    const lastCard = await page.evaluate(() => { const c = Array.from(document.querySelectorAll('#view > .card')); return c.length ? c[c.length - 1].id : ''; });
    if (lastCard !== 'st-policy-card') errors.push('AIの利用ルールのカードが設定の最後にない: ' + lastCard);
    await page.fill('#st-policy', '法人のルール（テスト）：氏名は入力しない。');
    await page.click('#st-policy-save');
    await waitIdle(page);
    await page.evaluate(() => { const b = document.querySelector('#toast'); if (b) b.hidden = true; });
    await page.click('#st-policy-reset');
    await page.click('.modal button:has-text("戻す")');
    await waitIdle(page);
    const polVal = await page.inputValue('#st-policy');
    if (!/個人を特定できる情報/.test(polVal)) errors.push('AIの利用ルールを初期の文章に戻せない');
    await page.locator('#st-policy-card').scrollIntoViewIfNeeded();
    await shot(page, 'pc_settings_ai_policy');
    /* 4a. AIのつなぎ先・機能ごとのモデル：GPT と Gemini を選べ、注意が出て、保存・接続の確認・一覧の取得ができる */
    const groups = await page.$$eval('#st-m-draft optgroup', gs => gs.map(g => g.label));
    if (!groups.includes('GPT（OpenAI）') || !groups.includes('Gemini（Google）')) errors.push('モデルの選択に会社ごとのまとまりがない: ' + groups.join(','));
    const trOpts = await page.$$eval('#st-m-transcribe option', os => os.map(o => o.value));
    if (trOpts.some(v => v === 'openai:gpt-6.2-sol') || !trOpts.includes('openai:gpt-transcribe') || !trOpts.includes('gemini:gemini-3.8-flash')) errors.push('文字起こしに使えないモデルが出ている: ' + trOpts.join(','));
    const recLabel = await page.$eval('#st-m-draft option:checked', o => o.textContent);
    if (!/おすすめ/.test(recLabel) || !/最新/.test(recLabel)) errors.push('おすすめ・最新の印がない: ' + recLabel);
    await page.selectOption('#st-m-refine', 'openai:gpt-5-mini');
    const w = await page.textContent('#st-w-refine');
    if (!/12月11日に提供が終わります/.test(w)) errors.push('終了が近いモデルの注意が出ない: ' + w);
    await page.click('[data-allto="gemini"]');
    const drafted = await page.inputValue('#st-m-draft');
    if (drafted !== 'gemini:gemini-3.8-flash') errors.push('すべて Gemini のおすすめにならない: ' + drafted);
    await page.click('#st-models-save');
    await waitIdle(page);
    await page.waitForSelector('#st-m-draft');
    if (await page.inputValue('#st-m-draft') !== 'gemini:gemini-3.8-flash') errors.push('モデルが保存されていない');
    await page.click('#st-test');
    await waitIdle(page);
    await page.waitForSelector('#st-test-out .ai-test li');
    const testText = await page.textContent('#st-test-out');
    if (!/すべてつながりました/.test(testText) || !/Gemini/.test(testText)) errors.push('接続を試すの結果がおかしい: ' + testText.slice(0, 200));
    await shot(page, 'pc_settings_ai_test');
    await page.click('#st-list');
    await waitIdle(page);
    await page.waitForSelector('#st-m-draft optgroup[label="GPT：一覧から取得（未確認）"]', { state: 'attached' });
    await page.click('#st-models-rec');
    await page.click('[data-allto="openai"]');
    await page.click('#st-models-save');
    await waitIdle(page);
    await ctx.close();
    ({ ctx, page } = await open(browser, 'admin', devices['iPhone SE']));
    await nav(page, '/settings');
    await page.waitForSelector('#st-models select[data-model="draft"]');
    await page.locator('#st-ai').screenshot({ path: path.join(OUT, String(++step).padStart(2, '0') + '_phone_settings_ai_keys.png') });
    await page.locator('#st-models').screenshot({ path: path.join(OUT, String(++step).padStart(2, '0') + '_phone_settings_ai_models.png') });
    await shot(page, 'phone_settings');
    await ctx.close();
    ({ ctx, page } = await open(browser, 'admin', { viewport: { width: 1280, height: 860 } }));
    await nav(page, '/master/users');
    await shot(page, 'pc_master_users');
    /* 職員の変更：今までの項目と、v6 の新しい項目（そのままの入力欄） */
    await page.locator('#ms-body [data-e]').first().click();
    await page.waitForSelector('.modal #mu-ok');
    const muIds = await page.$$eval('.modal [id^="mu-"]', xs => xs.map(x => x.id));
    for (const id of ['mu-email', 'mu-name', 'mu-role', 'mu-fac', 'mu-status', 'mu-title', 'mu-shared', 'mu-left', 'mu-scope', 'mu-aud', 'mu-audscope', 'mu-approve']) {
      if (muIds.indexOf(id) < 0) errors.push('職員の画面に項目がない: ' + id);
    }
    await page.locator('.modal #mu-approve').scrollIntoViewIfNeeded();
    await shot(page, 'pc_user_editor');
    await page.click('.modal [data-close]');
    await ctx.close();

    /* 4b. 同じ記録を2人が同時に直す：あとから保存した方は「別保存」になる */
    const A = await open(browser, 'staff', phone);
    const B = await open(browser, 'leader', { viewport: { width: 1280, height: 860 } });
    const recId = await A.page.evaluate(async () => (await call('records.save', { docType: 'minutes', facilityId: user().facilityId, content: { date: todayIso(), kind: '職員会議', agenda: '発表会の役割分担', summary: 'はじめの内容', decisions: 'まだ決まっていない' } })).id);
    await nav(A.page, '/record/' + recId);
    await nav(B.page, '/record/' + recId);
    await A.page.waitForSelector('[data-key="decisions"]');
    await B.page.waitForSelector('[data-key="decisions"]');
    await B.page.fill('[data-key="decisions"]', '主任：衣装は各クラスで用意する');
    await B.page.click('#ac-save');
    await waitIdle(B.page);
    await A.page.fill('[data-key="decisions"]', '先生：衣装は保護者にお願いする');
    await A.page.click('#ac-save');
    await waitIdle(A.page);
    await A.page.waitForSelector('.modal:has-text("ほかの人が先に保存していました")', { timeout: 8000 });
    const cfText = await A.page.textContent('.modal');
    if (!/主任 美香さん/.test(cfText)) errors.push('だれが先に保存したかが出ない: ' + cfText.slice(0, 120));
    await shot(A.page, 'phone_conflict_saved_as_copy');
    const copyId = await A.page.evaluate(() => E.rec.id);
    if (copyId === recId) errors.push('別保存になっていない（上書きされた）');
    const copyTitle = await A.page.evaluate(() => E.rec.title);
    if (!/（先生 一郎の別保存 \d{2}\/\d{2} \d{2}:\d{2}）$/.test(copyTitle)) errors.push('別保存のタイトルがちがう: ' + copyTitle);
    const origNow = await B.page.evaluate(async id => (await call('records.get', { id })).content.decisions, recId);
    if (!/主任/.test(origNow)) errors.push('元の記録が上書きされた: ' + origNow);
    await A.page.click('.modal [data-cf="copy"]');
    await A.page.waitForSelector('.modal', { state: 'detached' });
    await A.page.waitForSelector('#cf-cmp');
    await shot(A.page, 'phone_conflict_copy_record');
    // 一覧に「別保存」の札
    await nav(A.page, '/records');
    await A.page.waitForSelector('.item .chip.copy', { timeout: 8000 });
    await shot(A.page, 'phone_conflict_list_tag');
    // 見くらべる → 元の記録に反映
    await nav(A.page, '/record/' + copyId);
    await A.page.click('#cf-cmp');
    await waitIdle(A.page);
    await A.page.waitForSelector('.modal .cmp-row');
    const cmp = await A.page.textContent('.modal');
    if (!/決まったこと/.test(cmp) || !/保護者にお願い/.test(cmp) || !/各クラスで用意/.test(cmp)) errors.push('見くらべる画面にちがいが出ない: ' + cmp.slice(0, 160));
    await shot(A.page, 'phone_conflict_compare');
    await B.page.setViewportSize({ width: 1280, height: 860 });
    await nav(B.page, '/record/' + copyId);
    await B.page.click('#cf-cmp');
    await waitIdle(B.page);
    await B.page.waitForSelector('.modal .cmp-row');
    await shot(B.page, 'pc_conflict_compare');
    await B.page.click('.modal [data-cf="keep"]');
    await A.page.click('.modal [data-cf="apply"]');
    await A.page.click('.modal button:has-text("反映する") >> nth=-1');
    await waitIdle(A.page);
    await A.page.waitForFunction(id => typeof E !== 'undefined' && E.rec && E.rec.id === id && !!document.querySelector('[data-key="decisions"]'), recId, { timeout: 8000 });
    const applied = await A.page.inputValue('[data-key="decisions"]');
    if (!/保護者にお願い/.test(applied)) errors.push('元の記録に反映されていない: ' + applied);
    await shot(A.page, 'phone_conflict_applied');
    await A.ctx.close();
    await B.ctx.close();

    /* 4c. 書式を2人が同時に直す */
    const TA = await open(browser, 'leader', { viewport: { width: 1280, height: 860 } });
    const TB = await open(browser, 'director', { viewport: { width: 1280, height: 860 } });
    const tplId = await TA.page.evaluate(async () => (await call('templates.save', { template: { docType: 'custom', facilityId: user().facilityId, name: 'いっしょに直す書式', fields: [] } })).id);
    await nav(TA.page, '/template/' + tplId);
    await nav(TB.page, '/template/' + tplId);
    await TB.page.fill('#te-name', 'いっしょに直す書式（園長）');
    await TB.page.click('#te-save');
    await waitIdle(TB.page);
    await TA.page.fill('#te-name', 'いっしょに直す書式（主任）');
    await TA.page.click('#te-save');
    await waitIdle(TA.page);
    await TA.page.waitForSelector('.modal:has-text("ほかの人が先に保存していました")', { timeout: 8000 });
    const tName = await TA.page.evaluate(() => T.tpl.name);
    if (tName !== 'いっしょに直す書式（主任）（別保存）') errors.push('書式の別保存の名前がちがう: ' + tName);
    await shot(TA.page, 'pc_template_conflict');
    await TA.ctx.close();
    await TB.ctx.close();

    /* 5. まだ登録されていない人 */
    ({ ctx, page } = await open(browser, 'newbie', phone));
    await shot(page, 'phone_register');
    if (await page.locator('#rg-role option[value="hq"], #rg-role option[value="admin"]').count()) errors.push('申請の画面で本部・経営を選べてしまう');
    await page.fill('#rg-name', '新人 ゆき');
    await page.selectOption('#rg-fac', { index: 1 });
    await page.click('#rg-send');
    await waitIdle(page);
    await shot(page, 'phone_register_done');
    await ctx.close();

    /* 6. 画面の部品が欠けたとき（Apps Script への貼り付けで最後の行が欠けたなど）：黙ってホームに戻らず、ファイル名を伝える */
    const broken = async (who, change, dev) => {
      const c = await browser.newContext(Object.assign({ locale: 'ja-JP', timezoneId: 'Asia/Tokyo' }, dev || {}));
      await c.addCookies([{ name: 'as', value: encodeURIComponent(U[who]), url: BASE }]);
      await c.route(/\/exec(\?.*)?$/, async r => {
        const res = await r.fetch();
        const body = change(await res.text());
        await r.fulfill({ response: res, body });
      });
      const pg = await c.newPage();
      const pageErrors = [];
      pg.on('pageerror', e => pageErrors.push(e.message));
      await pg.goto(`${BASE}/exec`);
      await pg.waitForTimeout(1200);
      return { c, pg, pageErrors };
    };
    // A. js_consult だけが動かない（同じ名前の宣言がある）→ 管理者には、ファイル名と直し方
    {
      const { c, pg, pageErrors } = await broken('admin', b => b.replace('/* ===== AIに相談（続けてやり取りできる） ===== */', '/* ===== AIに相談（続けてやり取りできる） ===== */\nconst S = 1;'), phone);
      if (!pageErrors.some(m => /already been declared/.test(m))) errors.push('部品A: こわしたつもりがエラーにならない: ' + pageErrors.join(' / '));
      const t = await pg.locator('.modal').innerText().catch(() => '');
      if (!/アプリの一部が読み込めませんでした/.test(t) || !/js_consult\.html/.test(t) || !/最初の行から最後の行まで/.test(t) || !/already been declared/.test(t)) errors.push('部品A: 管理者への知らせが足りない: ' + t);
      if (/js_manage/.test(t)) errors.push('部品A: 動いている js_manage まで欠けていると出た');
      await shot(pg, 'phone_parts_missing_alert');
      await pg.keyboard.press('Escape');
      await pg.locator('.modal [data-i]').first().click().catch(() => {});
      await pg.evaluate(() => go('/consult', { force: true }));
      await pg.waitForTimeout(400);
      const v = await pg.locator('#view').innerText();
      if (!/この画面を開けませんでした/.test(v) || !/AIに相談/.test(v)) errors.push('部品A: 開けない画面で理由が出ずに別の画面になった: ' + v.slice(0, 120));
      await shot(pg, 'phone_parts_missing_page');
      await pg.evaluate(() => go('/templates', { force: true }));
      await pg.waitForTimeout(600);
      if ((await pg.locator('#page-title').innerText()) !== '書式の登録') errors.push('部品A: 動いている画面（書式の登録）まで開けない');
      await c.close();
    }
    // B. js_consult の最後の </script> が欠けた → js_consult と js_manage の両方が止まる。保育者には「管理者に知らせて」
    {
      const { c, pg } = await broken('staff', b => b.replace(/(push\('js_consult'\);[^\n]*\n)<\/script>/, '$1'));
      const t = await pg.locator('.modal').innerText().catch(() => '');
      if (!/js_consult\.html/.test(t) || !/js_manage\.html/.test(t) || !/管理者に/.test(t)) errors.push('部品B: 2つの部品が欠けたことが伝わらない: ' + t);
      if (/最初の行から最後の行まで/.test(t)) errors.push('部品B: 保育者に管理者向けの直し方が出た');
      await c.close();
    }
    // C. 土台（js_core）が動かない → 飾りなしでも、ファイル名（js_core だけ）を伝える。文法エラーでも、途中で止まっても
    for (const [label, change] of [
      ['文法エラー', b => b.replace("'use strict';\nconst S = {", "'use strict';\nconst App = 1;\nconst S = {")],
      ['途中で止まる', b => b.replace("'use strict';\nconst S = {", "'use strict';\nnull.boom_core;\nconst S = {")]
    ]) {
      const { c, pg } = await broken('admin', change, phone);
      const t = await pg.locator('#app').innerText().catch(() => '');
      if (!/アプリの一部が読み込めませんでした（js_core）/.test(t) || !/まず js_core を直してください/.test(t)) errors.push('部品C（' + label + '）: 土台が動かないときの知らせが出ない: ' + t);
      const over = await pg.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (over > 0) errors.push('部品C: 横にはみ出す ' + over);
      if (label === '途中で止まる') await shot(pg, 'phone_parts_core_fallback');
      await c.close();
    }
    // D. 最後のファイル（js_admin）の </script> が欠けても、起動と知らせは動く
    {
      const { c, pg } = await broken('admin', b => b.replace(/(push\('js_admin'\);[^\n]*\n)<\/script>/, '$1'));
      const t = await pg.locator('.modal').innerText().catch(() => '');
      if (!/js_admin\.html/.test(t)) errors.push('部品D: 最後のファイルの閉じ忘れで、知らせが出ない: ' + t);
      if (!(await pg.locator('#page-title').count())) errors.push('部品D: 画面の骨組みが出ない');
      await c.close();
    }
    // E. js_export が動かない → ホームは英語のエラーではなく理由を出し、押しても同じになる「ホームに戻る」は出さない
    {
      const { c, pg } = await broken('staff', b => b.replace("/* ===== 印刷・保存：PDF", "null.boom_export;\n/* ===== 印刷・保存：PDF"));
      await pg.keyboard.press('Escape');
      await pg.locator('.modal [data-i]').first().click().catch(() => {});
      await pg.waitForTimeout(300);
      const v = await pg.locator('#view').innerText();
      if (!/この画面を開けませんでした/.test(v) || !/js_export\.html/.test(v) || /is not defined/.test(v)) errors.push('部品E: ホームで理由が出ない: ' + v.slice(0, 160));
      if (await pg.locator('#view .card button', { hasText: 'ホームに戻る' }).count()) errors.push('部品E: ホームで「ホームに戻る」が出ている');
      await c.close();
    }
    // G. 絵（sprite）がどこで切れても、画面は真っ白にならない（ページの最後にあるため）
    for (const r of [0.15, 0.5, 0.55]) {
      const { c, pg } = await broken('staff', b => {
        const i = b.indexOf('<svg id="hoiku-sprite"'), j = b.indexOf('</svg>', b.lastIndexOf('</symbol>'));
        return i < 0 || j < 0 ? b : b.slice(0, i + Math.floor((j - i) * r)) + '\n</body></html>';
      }, phone);
      const tiles = await pg.locator('#view .tile').count();
      if (!tiles) errors.push('部品G: 絵が ' + r + ' で切れたら、ホームが出ない');
      if (r === 0.5) await shot(pg, 'phone_sprite_cut_home');
      await c.close();
    }
    // F. サーバーが見つけた「気になるところ」（2回貼ったなど）は、管理者にだけ知らせる
    for (const who of ['admin', 'staff']) {
      const { c, pg } = await broken(who, b => b.replace('window.HOIKU_WARN = [];', 'window.HOIKU_WARN = [{"name":"js_consult","problem":"中身が2回以上貼り付けられています（1回分にしてください）"}];'));
      const t = await pg.locator('.modal').innerText().catch(() => '');
      if (who === 'admin' && (!/アプリのファイルを確かめてください/.test(t) || !/js_consult\.html/.test(t) || !/2回以上/.test(t))) errors.push('部品F: 管理者に注意が出ない: ' + t);
      if (who === 'staff' && t) errors.push('部品F: 保育者に管理者向けの注意が出た: ' + t);
      await c.close();
    }
  }
}

(async () => {
  // 日本語のファイル名でダウンロードできるように（UTF-8 のロケールで起動）。マイク・カメラは偽物の機器
  const args = FAKE_MEDIA ? ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'].concat(FAKE_AUDIO ? ['--use-file-for-fake-audio-capture=' + FAKE_AUDIO] : []) : [];
  const browser = await chromium.launch({ args, env: Object.assign({}, process.env, { LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' }) });
  const dir = path.join(__dirname, 'e2e');
  const files = fs.readdirSync(dir).filter(f => /\.js$/.test(f)).sort().filter(f => !ONLY || ONLY.indexOf(f.replace(/\.js$/, '')) >= 0);
  if (ONLY) ONLY.filter(n => n !== 'main' && files.indexOf(n + '.js') < 0).forEach(n => errors.push('--only ' + n + '：dev/e2e/' + n + '.js がありません'));
  const t = {
    browser, devices, BASE, OUT, U, errors, server, media, FAKE_MEDIA,
    open: (who, dev) => open(browser, who, dev),
    openFrame: (who, dev, o) => openFrame(browser, who, dev, o),
    shot, nav, waitIdle, noOverflow, pdfMediaBox, delayApi
  };
  try {
    if (!ONLY || ONLY.indexOf('main') >= 0) {
      await server.reset();
      try { await mainFlow(browser); } catch (e) { errors.push('TEST FAILED: ' + (e.stack || e)); }
    }
    for (const f of files) {
      const name = f.replace(/\.js$/, '');
      console.log('— e2e/' + f);
      await server.reset();
      try { await require(path.join(dir, f))(Object.assign({ name }, t)); } catch (e) { errors.push('[' + name + '] TEST FAILED: ' + (e.stack || e)); }
    }
  } finally {
    await browser.close();
  }
  console.log('\n=== errors (' + errors.length + ') ===');
  errors.forEach(e => console.log(e));
  process.exit(errors.length ? 1 : 0);
})();
