/**
 * AIに送るもの・声の入力の画面の確認 — 担当：WS-C（spec 6.5 AI sending）
 * openFrame('staff', 機器, { mode: 'strict' | 'sites', hash: '/make/diary' }) で、Apps Script・Google サイトと同じ iframe の中で開けます。
 * マイクは偽物の機器（--no-fake-media で止める）。t.media.grant(ctx) で許可。
 *
 * 確かめること
 *  1 Apps Script の iframe（strict）：マイクが許されていないので「声で入力する」に理由と、使える方法（キーボードのマイク・録音ファイル）だけが出る。
 *    Google サイト（sites）では「別のタブで開く」も出る。操作ログ（ai.micFail）には端末のようすだけ
 *  2 写真・PDF の読み方（phone_extract_choice）：「文字だけ読む」はAIに送らない。写真は送る前に作り直され、EXIF（撮影場所）が消える。
 *    うまく読めないときの案内から「AIで読む」を選んだときだけ consent:true で送る。前回えらんだ読み方の印。Img.normalize（JPEG・2000px まで）。HEIC
 *  3 録音（偽物のマイク）：この端末ではじめてのときだけお知らせ。画面を消さない（wakeLock）。「あと1分」。画面が消えたら、そこまでを文字にする。20MB まで
 *  4 この画面で話す（Android）：前の文をくり返す結果を2回入れない。10秒に3回より多く止まったら、入力欄の下に次の手。
 *    iPhone の service-not-allowed（「Siriと音声入力」がオフ）は「許可しない」ではなく Siri の案内
 *  5 資料（phone_material_save_choice）：「保存する」はAIを呼ばない。「AIで要約して保存」だけが呼ぶ。本文を変えたら要約を直すか聞く
 *  6 相談の資料：読み方を選ぶ  7 形のある項目：「AIの読み取り：10時半ごろ」と要確認の印。もとの日時は空にし（必須の確かめで止まる）、
 *    「12/2 10:30 にする」「もとの値（…）にもどす」を押して決める  8 名簿：毎回確かめる（やめたら送らない）
 *  9 設定「AIに送るもの」（390px でも丸と文が同じ行）→ 名前の置き換えをオフ → AIのボタンに「名前の置き換え：オフ」（phone_mask_off_label）、利用ルールのはじめの文。
 *    利用記録の「AIに送ったもの」（「名前の置き換えのあと」は置き換えた記録だけ）
 *  2 の続き：大きい写真（作り直す前 15MB より大きい）は作り直してから大きさを見る。PDF は選んだ大きさで見る。
 *    法人が「AIで読む」を止めているときは、うまく読めなくても『AIで読む』をすすめない（phone_extract_weak_ai_off）。
 *    長いPDF（40ページ）は、はじめのほうだけ読めていることがあると知らせる（phone_extract_long_pdf）
 *  3 の続き：AIの会社が混んでいる（AI_BUSY）ときも録音を捨てずに「もう一度送る」（phone_record_retry_busy）
 *  1b 埋めこまれた画面で、マイクが許されているか調べられない（iPhone・iPad の Safari）：「別のタブで開く」を先に、
 *     失敗したら「埋め込みの画面か、マイクの許可」（「許可しない」だけにしない。phone_voice_sites_unknown）
 *  3b 録音の途中で「残す」（引き継ぎ）・「保存する」（資料）を押しても、話した分まで保存する。録音の途中でシートを閉じたら、
 *     文字にした文をコピーできるシートで出す（phone_voice_orphan）。ログインが切れて文字にできなかった録音は、
 *     この端末に保存でき、もう一度送れる（phone_record_keep_auth）
 *  9 の続き：「翻訳する…」の選択肢にも「名前の置き換え：オフ」（phone_mask_off_translate）
 */
'use strict';
const path = require('path');
const media = require('../fixtures/media');

module.exports = async function (t) {
  const { devices, server, errors } = t;
  const err = (m) => errors.push('[ai-send] ' + m);
  const phone = devices['iPhone 13'];
  const pixel = devices['Pixel 5'];
  const pc = { viewport: { width: 1280, height: 860 } };

  /** ページ（どの iframe からでも）のサーバー呼び出しを記録する → [{ action, payload }] */
  const watchApi = (page) => {
    const calls = [];
    page.on('request', r => {
      if (!/\/__run$/.test(r.url()) || r.method() !== 'POST') return;
      let b = null;
      try { b = r.postDataJSON(); } catch (e) { b = null; }
      if (b && b.fn === 'api' && b.args) calls.push({ action: b.args[0], payload: b.args[1] || {} });
    });
    return calls;
  };
  const aiCount = async () => (await server.state()).aiCalls;
  const closeModals = async (p) => { await p.evaluate(() => document.querySelectorAll('.modal').forEach(m => m.remove())); };
  const hideToast = async (p) => { await p.evaluate(() => { const b = document.querySelector('#toast'); if (b) b.hidden = true; }); };
  const toastText = async (p) => p.evaluate(() => { const b = document.querySelector('#toast'); return b && !b.hidden ? b.textContent : ''; });
  /**
   * 見えている画面だけのスクリーンショット（シート・下に固定した帯は、ページ全体の写真ではずれて写るため）。
   * そのときの幅と widths（ふだんは 390）で横にはみ出していないかも確かめる。ファイル名は ai-send_<番号>_<名前>.png
   */
  let vstep = 0;
  const vshot = async (page, name, widths) => {
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (over > 1) err('横にはみ出している（' + over + 'px）: ' + name);
    const file = path.join(t.OUT, 'ai-send_' + String(++vstep).padStart(2, '0') + '_' + name + '.png');
    await page.screenshot({ path: file });
    console.log('📸', path.basename(file));
    if (widths === undefined || widths.length) await t.noOverflow(page, name, widths || [390]);
  };
  /** 録音のあいだの wakeLock をまねて数える（ページを開く前に入れる） */
  const wakeLockStub = () => {
    window.__wl = { req: 0, rel: 0 };
    try {
      Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: { request: async () => { window.__wl.req++; return { release: async () => { window.__wl.rel++; } }; } }
      });
    } catch (e) { /* まねできないブラウザ */ }
  };

  /* ---------- 1. Apps Script の iframe（strict）と Google サイト（sites）：マイクの案内 ---------- */
  {
    const { ctx, page, frame } = await t.openFrame('staff', phone, { mode: 'strict', hash: '/make/diary' });
    const calls = watchApi(page);
    await frame.waitForSelector('#mk-input', { timeout: 15000 });
    const env = await frame.evaluate(() => {
      let depth = 0, w = window;
      while (w !== w.parent && depth < 5) { depth++; w = w.parent; }
      const fp = document.featurePolicy || document.permissionsPolicy;
      return { depth, mic: fp && fp.allowsFeature ? fp.allowsFeature('microphone') : null, voice: Voice.env() };
    });
    if (env.depth !== 2) err('Apps Script のまねの iframe が2重になっていない: ' + JSON.stringify(env));
    if (env.mic === true) err('iframe の中でマイクが許可されている（本物の Apps Script ではない形）');
    if (env.voice.embedded || env.voice.frameDepth !== 2 || !env.voice.ios) err('Voice.env が Apps Script の2重の iframe を「ほかに埋めこまれた」と見ている: ' + JSON.stringify(env.voice));
    await frame.click('#mk-mic');
    await frame.waitForSelector('.modal .voice-opts');
    const sheet = await frame.locator('.modal').innerText();
    const opts = await frame.$$eval('.modal [data-v]', xs => xs.map(x => x.dataset.v));
    if (!/この開き方（埋め込み）ではマイクが使えません/.test(sheet)) err('strict：マイクが使えないわけが出ない: ' + sheet.slice(0, 200));
    if (opts.join() !== 'C,D') err('strict：使える方法だけ（キーボードのマイク・録音ファイル）になっていない: ' + opts.join());
    if (!/キーボードの🎤/.test(sheet)) err('strict：iPhone のキーボードのマイクの場所が出ない');
    if (!/ボイスメモ → 共有 → “ファイル”に保存/.test(sheet)) err('strict：iPhone の録音ファイルの案内が出ない');
    await t.shot(page, 'phone_voice_strict_frame', { widths: [390] });
    // キーボードのマイク：入力欄にカーソルを置いて、場所を伝える（ダイアログにしない）
    await frame.click('.modal [data-v="C"]');
    await frame.waitForTimeout(200);
    const kb = await frame.evaluate(() => ({ focus: document.activeElement && document.activeElement.id, toast: document.querySelector('#toast').textContent, modal: !!document.querySelector('.modal') }));
    if (kb.focus !== 'mk-input' || !/キーボードの🎤/.test(kb.toast) || kb.modal) err('strict：キーボードのマイクを選んでも入力欄に戻らない: ' + JSON.stringify(kb));
    await frame.waitForTimeout(300);
    const mf = calls.filter(c => c.action === 'ai.micFail');
    if (mf.length !== 1 || mf[0].payload.kind !== 'probe' || mf[0].payload.policy !== false) err('strict：マイクが使えなかったことが操作ログに1回だけ残らない: ' + JSON.stringify(mf));
    if (mf.length && Object.keys(mf[0].payload.env || {}).sort().join() !== 'android,desktop,embedded,frameDepth,inSites,ios') err('strict：操作ログに端末のようす以外が入っている: ' + JSON.stringify(mf[0].payload));
    await ctx.close();
  }
  {
    const { ctx, page, frame } = await t.openFrame('staff', phone, { mode: 'sites', hash: '/make/diary' });
    await frame.waitForSelector('#mk-input', { timeout: 15000 });
    await frame.click('#mk-mic');
    await frame.waitForSelector('.modal .voice-opts');
    const opts = await frame.$$eval('.modal [data-v]', xs => xs.map(x => x.dataset.v));
    const tab = await frame.locator('.modal a[data-v="E"]').getAttribute('href').catch(() => '');
    if (opts.join() !== 'C,D,E' || !/\/exec/.test(tab || '')) err('sites：埋めこまれた画面で「別のタブで開く」が出ない: ' + opts.join() + ' ' + tab);
    await t.shot(page, 'phone_voice_sites_frame', { widths: [390] });
    await ctx.close();
  }

  /* ---------- 1b. 埋めこまれた画面で、マイクが許されているか調べられない（iPhone・iPad の Safari。見直し1・G2） ---------- */
  {
    const { ctx, page, frame } = await t.openFrame('staff', phone, { mode: 'sites', hash: '/make/diary' });
    await frame.waitForSelector('#mk-input', { timeout: 15000 });
    await frame.evaluate(() => {
      Voice._policy = null; // WebKit には featurePolicy・permissionsPolicy がない
      if (navigator.permissions) navigator.permissions.query = () => Promise.resolve({ state: 'prompt' });
      // iPhone の Safari と同じく、許されていない iframe のマイクは NotAllowedError（Chromium の「Permissions policy violation」のログは出さない）
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
      store.set('hoiku-audio-notice', '1');
    });
    await frame.click('#mk-mic');
    await frame.waitForSelector('.modal .voice-opts');
    const opts = await frame.$$eval('.modal [data-v]', xs => xs.map(x => x.dataset.v));
    const sheet = await frame.locator('.modal').innerText();
    if (opts[0] !== 'E' || opts.indexOf('B') < 0) err('埋めこまれていて調べられないとき、「別のタブで開く」が先に出ない: ' + opts.join());
    if (!/この埋めこまれた画面では使えないことがあります/.test(sheet)) err('埋めこまれていて調べられないとき、録音・この画面で話すに「使えないことがあります」がない');
    await t.shot(page, 'phone_voice_sites_unknown', { widths: [390] });
    await frame.click('.modal [data-v="B"]');
    await frame.waitForSelector('.voice-coach', { timeout: 8000 }).catch(() => null);
    const coach = (await frame.locator('.voice-coach').count()) ? await frame.locator('.voice-coach').innerText() : '';
    if (!/埋め込みの画面か、マイクの許可/.test(coach) || /『許可しない』になっています/.test(coach)) err('埋めこまれた画面でマイクが使えなかったとき、「許可しない」だけの案内になる: ' + coach.slice(0, 160));
    const first = (await frame.locator('.voice-coach .btn-row > *').count()) ? await frame.locator('.voice-coach .btn-row > *').first().innerText() : '';
    if (!/別のタブで開く/.test(first)) err('埋めこまれた画面の案内で「別のタブで開く」が先に出ない: ' + first);
    await frame.locator('.voice-coach').scrollIntoViewIfNeeded();
    await t.shot(page, 'phone_voice_sites_unknown_coach', { widths: [390] });
    await ctx.close();
  }

  /* ---------- 2. 写真・PDF の読み方（日誌の「写真・ファイル」） ---------- */
  {
    const { ctx, page } = await t.open('staff', phone);
    const calls = watchApi(page);
    await t.nav(page, '/make/diary');
    await page.waitForSelector('#mk-file');
    const pick = async (name, buf, mime) => {
      const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#mk-file')]);
      await fc.setFiles({ name, mimeType: mime, buffer: buf });
    };
    const ai0 = await aiCount();
    await pick('photo.jpg', media.bytes('photo.jpg'), 'image/jpeg');
    await page.waitForSelector('.modal [data-read="drive"]');
    const txt = await page.locator('.modal').innerText();
    ['この写真・PDFをどう読みますか', '文字だけ読む（AIに送らない）', '法人のGoogleドライブの中で文字を読み取ります。印刷された文字に向いています。',
      'AIで読む（手書きに強い）', '写真・PDFは、そのままAIの会社（GPT・Gemini）に送られます。名前の置き換えはされません。顔・名前・連絡先が写っていないか確かめてください。']
      .forEach(s => { if (txt.indexOf(s) < 0) err('読み方のシートに「' + s + '」がない'); });
    await vshot(page, 'phone_extract_choice', [390, 360]);
    await page.click('.modal [data-read="drive"]');
    await t.waitIdle(page);
    await page.waitForSelector('#mk-refs .ref-chip');
    const ex1 = calls.filter(c => c.action === 'ai.extract').pop();
    if (!ex1 || ex1.payload.mode !== 'drive' || ex1.payload.consent !== false) err('「文字だけ読む」で mode:drive・consent:false になっていない: ' + JSON.stringify(ex1 && { mode: ex1.payload.mode, consent: ex1.payload.consent }));
    if ((await aiCount()) !== ai0) err('「文字だけ読む」なのにAIの会社に送った');
    // 送る前に写真を作り直す：EXIF（撮影日時・GPS）が消え、JPEG になる
    const orig = media.bytes('photo.jpg');
    if (orig.indexOf(Buffer.from('Exif')) < 0) err('お試しの写真に EXIF がない（確かめられない）');
    if (ex1) {
      const sent = Buffer.from(String(ex1.payload.dataUrl).split(',')[1] || '', 'base64');
      if (!/^data:image\/jpeg;base64,/.test(ex1.payload.dataUrl) || sent[0] !== 0xFF || sent[1] !== 0xD8) err('作り直した写真が JPEG ではない');
      if (sent.indexOf(Buffer.from('Exif')) >= 0 || sent.indexOf(Buffer.from('GPS')) >= 0) err('送った写真に EXIF（撮影場所など）が残っている');
    }
    // Img.normalize：長い辺は 2000px まで・JPEG（品質 0.85）
    const nz = await page.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 3000; c.height = 1200;
      const g = c.getContext('2d'); g.fillStyle = '#e33'; g.fillRect(0, 0, 3000, 1200);
      const out = await Img.normalize(c.toDataURL('image/png'));
      const img = new Image();
      await new Promise(r => { img.onload = r; img.src = out; });
      return { head: out.slice(0, 23), w: img.naturalWidth, h: img.naturalHeight, q: Img.QUALITY };
    });
    if (nz.head !== 'data:image/jpeg;base64,' || nz.w !== 2000 || nz.h !== 800 || nz.q !== 0.85) err('Img.normalize が 2000px までの JPEG にしない: ' + JSON.stringify(nz));
    // HEIC は、この端末で読めないときは送らずに直し方を伝える
    await hideToast(page);
    await pick('photo.heic', media.bytes('photo.heic'), 'image/heic');
    await page.waitForTimeout(800);
    const heic = await toastText(page);
    if (!/HEIC/.test(heic) || (await page.locator('.modal').count())) err('読めない HEIC で直し方が出ない: ' + heic);
    await hideToast(page);
    // うまく読めない → 『AIで読む』をすすめる → 選んだときだけ consent:true で送る
    await server.set({ driveOcrText: '' });
    await pick('photo.jpg', media.bytes('photo.jpg'), 'image/jpeg');
    await page.waitForSelector('.modal [data-read="drive"]');
    if (!(await page.locator('.modal [data-read="drive"] .chip').count())) err('前回えらんだ読み方の印が出ない');
    await page.click('.modal [data-read="drive"]');
    await t.waitIdle(page);
    await page.waitForSelector('.modal [data-w="ai"]');
    const weak = await page.locator('.modal').innerText();
    if (!/文字をうまく読み取れませんでした。『AIで読む』を選ぶと読めることがあります。/.test(weak)) err('うまく読めないときの案内がない: ' + weak.slice(0, 120));
    await vshot(page, 'phone_extract_weak');
    if ((await aiCount()) !== ai0) err('うまく読めなかっただけで AI に送った');
    await page.click('.modal [data-w="ai"]');
    await t.waitIdle(page);
    await page.waitForTimeout(300);
    const ex2 = calls.filter(c => c.action === 'ai.extract').pop();
    if (!ex2 || ex2.payload.mode !== 'ai' || ex2.payload.consent !== true) err('「AIで読む」で mode:ai・consent:true になっていない');
    const st = await server.state();
    const last = st.aiSent[st.aiSent.length - 1] || {};
    if (st.aiCalls !== ai0 + 1 || !(last.files || []).some(f => f.mime === 'image/jpeg')) err('「AIで読む」で写真がAIの会社に1回だけ送られていない: ' + JSON.stringify(last.files));
    if (!(await page.locator('#mk-refs .ref-chip:has-text("AIで読んだ")').count())) err('AIで読んだ資料の印がない');
    await server.set({ driveOcrText: null });
    // 法人が「AIで読む」を止めているとき（aiFiles=drive）：うまく読めなくても『AIで読む』をすすめない（そのボタンもない。統合のときの見直し）
    await closeModals(page);
    await hideToast(page);
    await page.evaluate(() => { S.boot.settings.aiFiles = false; });
    await server.set({ driveOcrText: '' });
    await pick('photo.jpg', media.bytes('photo.jpg'), 'image/jpeg');
    await page.waitForSelector('.modal:has-text("うまく読み取れませんでした")', { timeout: 10000 }).catch(() => null);
    const weakOff = (await page.locator('.modal').count()) ? await page.locator('.modal').innerText() : '';
    if (!/うまく読み取れませんでした/.test(weakOff) || /AIで読み直しますか|『AIで読む』を選ぶと/.test(weakOff)) err('AIで読むを止めているのに、うまく読めないときに『AIで読む』をすすめた: ' + weakOff.slice(0, 160));
    if (!/AIで読むことは、法人の設定で止められています。/.test(weakOff)) err('AIで読むを止めているときの文がない: ' + weakOff.slice(0, 160));
    if (await page.locator('.modal [data-w="ai"]').count()) err('AIで読むを止めているのに『AIで読む』のボタンが出た');
    await vshot(page, 'phone_extract_weak_ai_off', [390, 360]);
    await closeModals(page);
    await server.set({ driveOcrText: null });
    // 長いPDF（40ページ）：ドライブの読み取りは、はじめのほうのページしか読めていないことがある、と押して閉じる知らせで伝える（spec 3.2 の pages）
    await hideToast(page);
    await pick('long.pdf', media.bytes('long.pdf'), 'application/pdf');
    await page.waitForSelector('.modal:has-text("長いPDFです")', { timeout: 10000 }).catch(() => null);
    const longPdf = (await page.locator('.modal').count()) ? await page.locator('.modal').innerText() : '';
    if (!/PDF（40ページ）を読みました/.test(longPdf) || !/はじめのほうのページしか読めていないことがあります/.test(longPdf)) err('長いPDFで、はじめのほうだけ読めていることがあると知らせない: ' + longPdf.slice(0, 160));
    if (!(await page.locator('#mk-refs .ref-chip:has-text("long.pdf")').count())) err('長いPDFの読めた文字が参考に入らない');
    await vshot(page, 'phone_extract_long_pdf', [390, 360]);
    await page.click('.modal button:has-text("OK")');
    await page.evaluate(() => { S.boot.settings.aiFiles = true; });
    // 大きい写真：作り直す前は 15MB より大きくても、作り直すと小さくなるので受けつける（読み方のシートが出る）
    await closeModals(page);
    await hideToast(page);
    const bigJpg = Buffer.concat([media.bytes('photo.jpg'), Buffer.alloc(16 * 1024 * 1024, 0)]);
    await pick('big-photo.jpg', bigJpg, 'image/jpeg');
    await page.waitForSelector('.modal [data-read="drive"]', { timeout: 15000 }).catch(() => null);
    if (!(await page.locator('.modal [data-read="drive"]').count())) err('16MB の写真を「大きすぎます」で断った（作り直すと小さくなる）: ' + (await toastText(page)));
    await closeModals(page);
    await hideToast(page);
    // PDF は選んだファイルの大きさで見る（15MB まで）
    const bigPdf = Buffer.concat([media.bytes('long.pdf'), Buffer.alloc(16 * 1024 * 1024, 32)]);
    await pick('big.pdf', bigPdf, 'application/pdf');
    await page.waitForTimeout(600);
    const pt = await toastText(page);
    if (!/大きすぎます（15MBまで）/.test(pt) || (await page.locator('.modal [data-read]').count())) err('16MB の PDF を断っていない: ' + pt);
    await hideToast(page);
    await ctx.close();
  }

  /* ---------- 3. 録音（偽物のマイク）：はじめてのお知らせは1回、画面を消さない、あと1分、画面が消えたら文字に ---------- */
  {
    const { ctx, page } = await t.open('staff', phone);
    await t.media.grant(ctx);
    await page.addInitScript(wakeLockStub);
    await page.reload();
    await page.waitForSelector('#view .tile, #view .card');
    const calls = watchApi(page);
    await t.nav(page, '/make/diary');
    await page.waitForSelector('#mk-mic');
    await page.click('#mk-mic');
    await page.waitForSelector('.modal .voice-opts');
    const opts = await page.$$eval('.modal [data-v]', xs => xs.map(x => x.dataset.v));
    const sheet = await page.locator('.modal').innerText();
    if (opts.indexOf('B') < 0 || opts.indexOf('C') < 0 || opts.indexOf('D') < 0 || opts.indexOf('E') >= 0) err('声で入力する：方法が正しく出ない: ' + opts.join());
    if (opts.indexOf('A') >= 0 && !/『この画面で話す』は、ブラウザの会社（Google・Apple）の音声認識を使います。/.test(sheet)) err('この画面で話すのお知らせがない');
    if (!/録音した声は、そのままAIの会社に送って文字にします（名前の置き換えはされません）。/.test(sheet)) err('録音の方法に、送り先のお知らせがない');
    await vshot(page, 'phone_voice_sheet', [390, 360]);
    await page.click('.modal [data-v="B"]');
    await page.waitForSelector('.modal:has-text("録音の文字起こしについて")');
    const notice = await page.locator('.modal').innerText();
    if (!/わかりました/.test(notice) || !/やめる/.test(notice)) err('録音のお知らせのボタンがない');
    await vshot(page, 'phone_record_notice');
    await page.click('.modal button:has-text("わかりました")');
    await page.waitForSelector('#recbar');
    await page.waitForTimeout(2600);
    const wl = await page.evaluate(() => window.__wl);
    if (!wl || wl.req < 1) err('録音のあいだ画面を消さない（wakeLock）を頼んでいない: ' + JSON.stringify(wl));
    await page.click('#rec-stop');
    await page.waitForFunction(() => !document.querySelector('#recbar'), null, { timeout: 5000 });
    await t.waitIdle(page);
    await page.waitForTimeout(400);
    const tr = calls.filter(c => c.action === 'ai.transcribe');
    if (tr.length !== 1 || tr[0].payload.consent !== true) err('録音を consent:true で1回だけ送っていない: ' + tr.length);
    const v1 = await page.inputValue('#mk-input');
    if (!/園庭で砂遊び/.test(v1)) err('録音の文字が入らない: ' + v1);
    const wl2 = await page.evaluate(() => window.__wl);
    if (!wl2 || wl2.rel < 1) err('録音を止めたあと wakeLock を外していない');
    // 2回目：覚えた方法（録音）ですぐ始まり、お知らせは出ない。「あと1分」と、画面が消えたらそこまでを文字に
    await page.evaluate(() => { Voice.MAX_SEC = 62; }); // のこり1分の表示を早く見るため（この画面だけ）
    await page.click('#mk-mic');
    await page.waitForSelector('#recbar');
    if (await page.locator('.modal').count()) err('2回目の録音でもお知らせ・シートが出た');
    await page.waitForTimeout(2600);
    if (!(await page.locator('#rec-left:visible').count())) err('のこり1分で「あと1分」が出ない');
    await vshot(page, 'phone_record_last_minute');
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForFunction(() => !document.querySelector('#recbar'), null, { timeout: 5000 });
    await t.waitIdle(page);
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(200);
    const tt = await toastText(page);
    if (!/画面が消えたので、そこまでを文字にしました/.test(tt)) err('画面が消えたときの知らせがない: ' + tt);
    if (calls.filter(c => c.action === 'ai.transcribe').length !== 2) err('画面が消えたときに、そこまでの録音を文字にしていない');
    // 録音ファイルは 20MB まで（大きいファイルは送らずに分け方を伝える）
    await hideToast(page);
    const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#mk-audio')]);
    await fc.setFiles({ name: 'long.m4a', mimeType: 'audio/mp4', buffer: Buffer.alloc(21 * 1024 * 1024, 1) });
    await page.waitForTimeout(600);
    const bt = await toastText(page);
    if (!/20MB/.test(bt) || !/長い録音は分けて読み込んでください/.test(bt)) err('大きい録音ファイルの案内がない: ' + bt);
    if (calls.filter(c => c.action === 'ai.transcribe').length !== 2) err('大きすぎる録音ファイルを送った');
    if ((await page.evaluate(() => store.get('hoiku-audio-notice'))) !== '1') err('録音のお知らせを見たことを、この端末に覚えていない');
    // AIの会社が混んでいる（503 が続いて AI_BUSY）：録音を捨てずに「もう一度送る」。少し待って送り直すと文字になる（統合のときの見直し）
    await hideToast(page);
    await server.set({ fake: { faults: [{ provider: 'openai', status: 503, body: { error: { message: 'The server is overloaded.', type: 'server_error' } }, times: 3 }] } });
    const before3 = await page.inputValue('#mk-input');
    await page.click('#mk-mic');
    await page.waitForSelector('#recbar');
    await page.waitForTimeout(1500);
    await page.click('#rec-stop');
    await page.waitForSelector('.modal:has-text("録音を文字にできませんでした")', { timeout: 20000 }).catch(() => null);
    const busy = (await page.locator('.modal').count()) ? await page.locator('.modal').innerText() : '';
    if (!/録音は、この画面を開いているあいだ残っています/.test(busy) || !/もう一度送る/.test(busy)) err('AIの会社が混んでいるときに、録音を残して「もう一度送る」を出さない: ' + busy.slice(0, 200));
    await vshot(page, 'phone_record_retry_busy');
    await server.set({ fake: { faults: [] } });
    const n3 = calls.filter(c => c.action === 'ai.transcribe').length;
    await page.click('.modal button:has-text("もう一度送る")');
    await t.waitIdle(page);
    await page.waitForTimeout(400);
    if (calls.filter(c => c.action === 'ai.transcribe').length !== n3 + 1) err('「もう一度送る」で録音を送り直していない');
    const after3 = await page.inputValue('#mk-input');
    if (after3 === before3 || !/園庭で砂遊び/.test(after3.slice(before3.length - 5))) err('「もう一度送る」で録音が文字にならない: ' + after3.slice(-60));
    await ctx.close();
  }

  /* ---------- 3b. 録音の途中で保存・閉じる・ログイン切れ（見直し1・G2） ---------- */
  {
    const { ctx, page } = await t.open('staff', phone);
    await t.media.grant(ctx);
    await page.evaluate(() => { store.set('hoiku-audio-notice', '1'); store.set('hoiku-voice-ok', 'record'); });
    const calls = watchApi(page);
    // 引き継ぎ：書いて、録音して、「止める」を押さずに「残す」→ 話した分まで残る
    await t.nav(page, '/handover');
    await page.waitForSelector('#hv-write');
    await page.click('#hv-write');
    await page.waitForSelector('.modal #hv-text');
    await page.fill('#hv-text', 'うさぎ組：');
    await page.click('#hv-mic');
    await page.waitForSelector('#recbar');
    await page.waitForTimeout(2600);
    await page.click('#hv-save');
    await t.waitIdle(page);
    await page.waitForTimeout(500);
    const add = calls.filter(c => c.action === 'handover.add').map(c => c.payload.text);
    if (add.length !== 1 || !/^うさぎ組：/.test(add[0] || '') || !/園庭で砂遊び/.test(add[0] || '')) err('録音の途中で「残す」を押すと、話した分が引き継ぎに入らない: ' + JSON.stringify(add));
    if (await page.locator('.modal #hv-text').count()) err('引き継ぎを残したのにシートが閉じない');
    if (!/引き継ぎを残しました/.test(await toastText(page))) err('引き継ぎを残した知らせがない: ' + (await toastText(page)));
    // 録音の途中でシートを閉じた：文字にした文はどこにも入らないので、「文字にしました」と言わずにコピーできるシートで出す
    await hideToast(page);
    await page.click('#hv-write');
    await page.waitForSelector('.modal #hv-text');
    await page.click('#hv-mic');
    await page.waitForSelector('#recbar');
    await page.waitForTimeout(2600);
    await page.click('.modal .modal-head [data-close]');
    await page.waitForSelector('.modal:has-text("文字にした内容")', { timeout: 15000 }).catch(() => null);
    const orphan = (await page.locator('.modal:has-text("文字にした内容")').count()) ? await page.locator('.modal:has-text("文字にした内容")').innerText() : '';
    if (!/まだどこにも入っていません/.test(orphan) || !(await page.locator('.modal [data-copy]').count())) err('録音の途中でシートを閉じたとき、文字にした文をコピーできるシートが出ない: ' + orphan.slice(0, 120));
    if (!/園庭で砂遊び/.test(await page.locator('.modal .voice-orphan').inputValue().catch(() => ''))) err('閉じたあとに文字にした文がシートにない');
    if (/文字にしました/.test(await toastText(page))) err('どこにも入っていないのに「文字にしました」と出た');
    if (calls.filter(c => c.action === 'handover.add').length !== 1) err('閉じたのに引き継ぎを残した');
    await vshot(page, 'phone_voice_orphan', [390, 360]);
    await closeModals(page);
    // 資料：録音の途中で「保存する」→ 話した分まで本文に入れて保存（シートを閉じても録音が続かない）
    await t.nav(page, '/materials');
    await page.click('#mt-add');
    await page.waitForSelector('.modal #me-ok');
    await page.fill('#me-title', '録音の資料（テスト）');
    await page.fill('#me-text', '散歩のきまり：');
    await page.click('#me-mic');
    await page.waitForSelector('#recbar');
    await page.waitForTimeout(2600);
    await page.click('#me-ok');
    await t.waitIdle(page);
    await page.waitForTimeout(500);
    const ms = calls.filter(c => c.action === 'materials.save').pop();
    const mtext = ms ? String(ms.payload.item.text || '') : '';
    if (!/^散歩のきまり：/.test(mtext) || !/園庭で砂遊び/.test(mtext)) err('録音の途中で「保存する」を押すと、話した分が資料に入らない: ' + mtext.slice(0, 80));
    if (await page.locator('#recbar').count()) err('資料を保存したあとも録音が続いている');
    // ログインが切れて文字にできなかった（AUTH）：録音を捨てずに、この端末に保存できる・もう一度送れる
    await t.nav(page, '/make/diary');
    await page.waitForSelector('#mk-mic');
    let authOnce = true;
    await page.route('**/__run', async (route) => {
      let b = null;
      try { b = route.request().postDataJSON(); } catch (e) { b = null; }
      if (authOnce && b && b.args && b.args[0] === 'ai.transcribe') {
        authOnce = false;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ error: 'Authorization is required to perform that action.' }) });
      }
      return route.continue();
    });
    await page.click('#mk-mic');
    await page.waitForSelector('#recbar');
    await page.waitForTimeout(2600);
    await page.click('#rec-stop');
    await page.waitForSelector('.modal .voice-keep', { timeout: 15000 }).catch(() => null);
    const keepBox = page.locator('.modal:has(.voice-keep)');
    const keep = (await keepBox.count()) ? await keepBox.innerText() : '';
    if (!/ログインが切れたため/.test(keep) || !/録音をこの端末に保存する/.test(keep) || !/もう一度送る/.test(keep)) err('ログインが切れたとき、録音を残すシートが出ない: ' + keep.slice(0, 160));
    if (!(await page.locator('.modal:has-text("ログインが切れました") .auth-msg').count())) err('ログインが切れたお知らせ（開き直す）が出ない');
    await vshot(page, 'phone_record_keep_auth', [390, 360]);
    const dl = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.click('.modal [data-vk="save"]')]).then(x => x[0]).catch(() => null);
    if (!dl || !/^録音_\d{4}\.(webm|m4a|ogg|wav)$/.test(dl.suggestedFilename())) err('録音をこの端末に保存できない: ' + (dl ? dl.suggestedFilename() : 'ダウンロードなし'));
    if (!(await keepBox.count())) err('録音を保存したら、録音を残すシートが閉じた（もう一度送れない）');
    const before = await page.inputValue('#mk-input');
    const tr0 = calls.filter(c => c.action === 'ai.transcribe').length;
    if (await keepBox.count()) await page.click('.modal [data-vk="retry"]');
    await t.waitIdle(page);
    await page.waitForTimeout(400);
    if (calls.filter(c => c.action === 'ai.transcribe').length !== tr0 + 1) err('「もう一度送る」で録音を送り直していない');
    const after = await page.inputValue('#mk-input');
    if (after === before || !/園庭で砂遊び/.test(after)) err('ログインが切れたあと「もう一度送る」で録音が文字にならない: ' + after.slice(-60));
    await page.unroute('**/__run');
    await ctx.close();
  }

  /* ---------- 4. この画面で話す（Android）：くり返しを入れない・止まりすぎたら次の手 ---------- */
  {
    const { ctx, page } = await t.open('staff', pixel);
    await page.addInitScript(() => {
      class FakeSR {
        constructor() { window.__sr = this; }
        start() {
          window.__srStarts = (window.__srStarts || 0) + 1;
          setTimeout(() => { if (this.onstart) this.onstart(); if (window.__srAutoEnd && this.onend) setTimeout(() => this.onend(), 20); }, 10);
        }
        stop() { setTimeout(() => { if (this.onend) this.onend(); }, 10); }
        abort() { this.stop(); }
      }
      window.SpeechRecognition = FakeSR;
      window.webkitSpeechRecognition = FakeSR;
      window.__srEmit = (list, idx) => {
        const results = list.map(([text, fin]) => { const r = [{ transcript: text }]; r.isFinal = fin; return r; });
        window.__sr.onresult({ resultIndex: idx, results });
      };
    });
    await page.reload();
    await page.waitForSelector('#view .tile, #view .card');
    const calls = watchApi(page);
    await t.nav(page, '/make/diary');
    await page.click('#mk-mic');
    await page.waitForSelector('.modal [data-v="A"]');
    const kbHint = await page.locator('.modal [data-v="C"]').innerText();
    if (!/キーボード右上の🎤/.test(kbHint)) err('Android のキーボードのマイクの場所が出ない: ' + kbHint);
    await page.click('.modal [data-v="A"]');
    await page.waitForSelector('#recbar');
    await page.waitForTimeout(100);
    const steps = await page.evaluate(() => {
      const v = () => document.querySelector('#mk-input').value;
      const out = [];
      window.__srEmit([['今日は', false]], 0); out.push(v());
      window.__srEmit([['今日は園庭で', true]], 0); out.push(v());
      window.__srEmit([['今日は園庭で', true], ['今日は園庭で砂遊び', false]], 1); out.push(v());
      window.__srEmit([['今日は園庭で', true], ['今日は園庭で砂遊びをしました', true]], 1); out.push(v());
      return out;
    });
    if (steps[2] !== '今日は園庭で砂遊び' || steps[3] !== '今日は園庭で砂遊びをしました。') err('Android の結果のくり返しが入った: ' + JSON.stringify(steps));
    await page.click('#rec-stop');
    await page.waitForFunction(() => !document.querySelector('#recbar'), null, { timeout: 5000 });
    if ((await page.inputValue('#mk-input')) !== '今日は園庭で砂遊びをしました。') err('止めたあとに文が変わった');
    // 止まってばかり：10秒に3回までつづけ、それより多いと止めて、入力欄の下に次の手（ダイアログにしない）
    await page.evaluate(() => { window.__srAutoEnd = true; window.__srStarts = 0; });
    await page.click('#mk-mic'); // 覚えた方法（この画面で話す）ですぐ始まる
    await page.waitForSelector('.voice-coach', { timeout: 5000 });
    const starts = await page.evaluate(() => window.__srStarts);
    if (starts !== 4) err('止まったあとのつづけ直しが10秒に3回までになっていない: ' + starts);
    const coach = await page.locator('.voice-coach').innerText();
    if (!/音声認識が何度も止まりました/.test(coach) || await page.locator('.modal').count()) err('止まりすぎたときの案内が入力欄の下に出ない: ' + coach);
    await page.locator('.voice-coach').scrollIntoViewIfNeeded();
    await vshot(page, 'phone_voice_android_coach', [390, 360]);
    await page.waitForTimeout(300);
    const mf = calls.filter(c => c.action === 'ai.micFail');
    if (mf.length !== 1 || mf[0].payload.kind !== 'live' || mf[0].payload.error !== 'restarts' || !mf[0].payload.env.android) err('止まりすぎたことが操作ログに残らない: ' + JSON.stringify(mf));
    if (await page.evaluate(() => store.get('hoiku-voice-ok'))) err('うまくいかなかった方法を忘れていない');
    await ctx.close();
  }

  /* ---------- 4b. この画面で話す（iPhone）：service-not-allowed は「Siriと音声入力」の案内（「許可しない」ではない） ---------- */
  {
    const { ctx, page } = await t.open('staff', phone);
    await page.addInitScript(() => {
      class FakeSR {
        start() { setTimeout(() => { if (this.onerror) this.onerror({ error: 'service-not-allowed' }); }, 10); }
        stop() { /* なにもしない */ }
        abort() { /* なにもしない */ }
      }
      window.SpeechRecognition = FakeSR;
      window.webkitSpeechRecognition = FakeSR;
    });
    await page.reload();
    await page.waitForSelector('#view .tile, #view .card');
    const calls = watchApi(page);
    await t.nav(page, '/make/diary');
    await page.click('#mk-mic');
    await page.waitForSelector('.modal [data-v="A"]');
    await page.click('.modal [data-v="A"]');
    await page.waitForSelector('.voice-coach', { timeout: 5000 });
    const coach = await page.locator('.voice-coach').innerText();
    if (!/iPhoneの『Siriと音声入力』がオフかもしれません/.test(coach) || /許可しない/.test(coach)) err('service-not-allowed で Siri の案内が出ない: ' + coach.slice(0, 120));
    await page.locator('.voice-coach').scrollIntoViewIfNeeded();
    await vshot(page, 'phone_voice_siri_off', [390, 360]);
    await page.waitForTimeout(300);
    const mf = calls.filter(c => c.action === 'ai.micFail');
    if (mf.length !== 1 || mf[0].payload.error !== 'service-not-allowed' || mf[0].payload.kind !== 'live') err('service-not-allowed が操作ログに残らない: ' + JSON.stringify(mf.map(x => x.payload.error)));
    await ctx.close();
  }

  /* ---------- 4c. 書類の項目に話している途中（見直し1・G4）：書いたのと同じに扱う（保存していない内容・書きかけ）。話している途中の「保存」・移動。
     「話した内容・メモ」は記録に入らないので、保存したあともこの端末に残し、開き直すと戻る。まだ残していないメモは、移動の前に聞く ---------- */
  {
    const { ctx, page } = await t.open('staff', pixel);
    await page.addInitScript(() => {
      class FakeSR {
        constructor() { window.__sr = this; }
        start() { setTimeout(() => { if (this.onstart) this.onstart(); }, 10); }
        // 止めたあとに、最後の言葉が「確定した文」として届く端末（__srFinalOnStop）
        // __srStopDelay：止めてから確定した文が届くまで（電波が弱いと遅れる。見直し3・G4）
        stop() { setTimeout(() => { const f = window.__srFinalOnStop; if (f) { window.__srFinalOnStop = ''; window.__srEmit([[f, true]], 0); } if (this.onend) this.onend(); }, window.__srStopDelay || 10); }
        abort() { this.stop(); }
      }
      window.SpeechRecognition = FakeSR;
      window.webkitSpeechRecognition = FakeSR;
      window.__srEmit = (list, idx) => {
        const results = list.map(([text, fin]) => { const r = [{ transcript: text }]; r.isFinal = fin; return r; });
        window.__sr.onresult({ resultIndex: idx, results });
      };
    });
    await page.reload();
    await page.waitForSelector('#view .tile, #view .card');
    await page.evaluate(() => store.set('hoiku-voice-ok', 'live'));
    const made = await page.evaluate(() => call('records.save', { docType: 'diary', facilityId: user().facilityId, classId: (user().classIds || [])[0] || '', content: { date: '2025-06-17', weather: '晴れ' } }));
    const id = made.id;
    const draftOf = (key) => page.evaluate(([id, key]) => { const d = Draft.read(id); return d ? String(key === 'input' ? d.input || '' : (d.content || {})[key] || '') : ''; }, [id, key]);
    const leaveBox = '.modal:has-text("保存していない内容があります")';
    await t.nav(page, '/record/' + id);
    await page.waitForSelector('[data-fmic="children"]');
    // 話している途中（まだ確定していない文）でも、保存していない内容として扱い、書きかけとして端末に残す
    await page.click('[data-fmic="children"]');
    await page.waitForSelector('#recbar');
    await page.waitForTimeout(100);
    await page.evaluate(() => window.__srEmit([['はなちゃんが初めて鉄棒にぶら下がれた', false]], 0));
    const st1 = await page.evaluate(() => ({ v: document.querySelector('[data-key="children"]').value, dirty: S.dirty }));
    if (!/鉄棒にぶら下がれた/.test(st1.v) || !st1.dirty) err('項目に話している途中の文が、保存していない内容として扱われない: ' + JSON.stringify(st1));
    await page.waitForTimeout(2200);
    if (!/鉄棒にぶら下がれた/.test(await draftOf('children'))) err('話している途中の文が、書きかけとして端末に残らない');
    // 話している途中で「保存」：話した分まで記録に入る（欄も空にならない）。スマホでは録音の帯が下のボタンにかかるので、
    // パソコン・タブレットで押したのと同じに、ボタンのクリックを直接送る
    await page.locator('#ac-save').dispatchEvent('click');
    await t.waitIdle(page);
    await page.waitForTimeout(400);
    const srv = await page.evaluate((id) => call('records.get', { id }).then(r => r.content.children || ''), id);
    if (!/鉄棒にぶら下がれた/.test(srv)) err('話している途中で保存すると、話した分が記録に入らない: ' + srv);
    if (!/鉄棒にぶら下がれた/.test(await page.inputValue('[data-key="children"]'))) err('話している途中で保存したら、欄が空になった');
    // 話している途中で移動：話すのを止めて、話した分を欄に入れてから「保存していない内容があります」（書きかけに残る）
    await hideToast(page);
    await page.click('[data-fmic="children"]');
    await page.waitForSelector('#recbar');
    await page.waitForTimeout(100);
    await page.evaluate(() => window.__srEmit([['お昼寝のあと、みんなで絵本を読んだ', true]], 0));
    await page.evaluate(() => { go('/'); });
    await page.waitForSelector(leaveBox, { timeout: 5000 }).catch(() => null);
    const lv = (await page.locator(leaveBox).count()) ? await page.locator(leaveBox).innerText() : '';
    if (!/書きかけとしてこの端末に残ります/.test(lv)) err('話している途中で移動しようとしても「保存していない内容があります」が出ない: ' + lv.slice(0, 120));
    if (await page.locator('#recbar').count()) err('移動を聞く前に、話すのを止めていない');
    if (!/みんなで絵本を読んだ/.test(await draftOf('children'))) err('話している途中で移動しようとしたとき、話した分が書きかけに残らない');
    await vshot(page, 'phone_voice_leave_prompt', [390, 360]);
    await page.click(leaveBox + ' button:has-text("やめる")');
    await page.click('#ac-save');
    await t.waitIdle(page);
    await hideToast(page);
    // 「話した内容・メモ」だけに書いた：移動の前に聞く（記録には入らないので）
    if (!(await page.locator('#mk-input').isVisible())) await page.click('.ai-more > summary');
    await page.fill('#mk-input', '午睡チェック 13:00 全員よく眠れた。そうくんは13:40に起きた');
    await page.evaluate(() => { go('/'); });
    await page.waitForSelector(leaveBox, { timeout: 5000 }).catch(() => null);
    if (!(await page.locator(leaveBox).count())) err('「話した内容・メモ」だけに書いて移動しようとしても聞かない');
    else await page.click(leaveBox + ' button:has-text("やめる")');
    // 「保存」：メモは記録に入らないことを伝え、この端末に残す
    await page.click('#ac-save');
    await t.waitIdle(page);
    const tm = await toastText(page);
    if (!/「話した内容・メモ」は記録に入りません（この端末にだけ残しています）/.test(tm)) err('メモが記録に入らないことを、保存のときに伝えない: ' + tm);
    await vshot(page, 'phone_memo_not_in_record', [390, 360]);
    if (!/午睡チェック/.test(await draftOf('input'))) err('保存したら「話した内容・メモ」が端末から消えた');
    // 移動しても聞かない（もう端末に残している）。開き直すと、メモの欄に戻る（「保存していない書きかけ」のカードは出さない）
    await hideToast(page);
    await page.evaluate(() => { go('/'); });
    await page.waitForTimeout(400);
    if (await page.locator(leaveBox).count()) err('メモを端末に残したのに、移動のときに聞かれた');
    await t.nav(page, '/record/' + id);
    await page.waitForSelector('#mk-input');
    await page.waitForTimeout(300);
    if (!/午睡チェック/.test(await page.inputValue('#mk-input'))) err('保存したあと開き直すと「話した内容・メモ」が戻らない');
    if (!(await page.locator('#mk-input').isVisible())) err('戻した「話した内容・メモ」が、たたまれた入力パネルの中で見えない');
    await vshot(page, 'phone_memo_restored', [390, 360]);
    if (!/「話した内容・メモ」を戻しました/.test(await toastText(page))) err('メモを戻したことを知らせない: ' + (await toastText(page)));
    if (await page.locator('#sp-draft').count()) err('メモだけなのに「保存していない書きかけ」のカードが出た');
    // 別の人がこの記録を直したあとでも、メモだけの書きかけは古い内容を「保存していない書きかけ」として出さない（メモの欄に戻すだけ）
    await hideToast(page);
    const cur = await page.evaluate((id) => call('records.get', { id }), id);
    const L = await t.open('leader', pc);
    await L.page.evaluate(([id, v, c]) => call('records.save', { id, docType: 'diary', baseVersion: v, content: Object.assign({}, c, { health: '主任が書き足した' }) }), [id, cur.version, cur.content]);
    await L.ctx.close();
    await t.nav(page, '/');
    await t.nav(page, '/record/' + id);
    await page.waitForSelector('#mk-input');
    await page.waitForTimeout(300);
    if (await page.locator('#sp-draft').count()) err('ほかの人が直したあと、メモだけの書きかけが「保存していない書きかけ」として出た');
    if (!/午睡チェック/.test(await page.inputValue('#mk-input'))) err('ほかの人が直したあと「話した内容・メモ」が戻らない');
    // 引き継ぎ（この画面で話す）：話している途中で「残す」→ 止めたあとに届いた最後の言葉まで残す（見直し1・G4）
    await hideToast(page);
    await t.nav(page, '/handover');
    await page.waitForSelector('#hv-write');
    await page.click('#hv-write');
    await page.waitForSelector('.modal #hv-text');
    await page.click('#hv-mic');
    await page.waitForSelector('#recbar');
    await page.waitForTimeout(100);
    await page.evaluate(() => { window.__srEmit([['はなちゃん午後から', false]], 0); window.__srFinalOnStop = 'はなちゃん午後から鼻水、お迎え時に伝えてください。'; });
    if (!/はなちゃん午後から/.test(await page.inputValue('.modal #hv-text'))) err('引き継ぎのシートに、話している途中の文が出ない');
    await page.click('#hv-save');
    await t.waitIdle(page);
    await page.waitForTimeout(400);
    const hv = await page.evaluate(() => call('handover.list', {}).then(r => r.items.filter(x => x.kind === 'memo').map(x => x.text)));
    if (!hv.some(x => /お迎え時に伝えてください/.test(x))) err('話している途中で「残す」を押すと、止めたあとに届いた最後の言葉が引き継ぎに入らない: ' + JSON.stringify(hv));
    if (await page.locator('.modal #hv-text').count()) err('引き継ぎを残したのにシートが閉じない（この画面で話す）');
    // 電波が弱く、止めてから確定した文が届くまで2秒より長くかかる（見直し3・G4）：
    //  (a) 2.6秒：まだ確定していない文が出ていれば長めに待つので、最後の言葉まで引き継ぎに入る（前は2秒で終えて「ゆうくん午後から」だけ）
    //  (b) 待つ時間よりも遅れた：出ていた文のまま残り、あとから届いた続きは、コピーできるシートに出る（前は黙って捨てた）
    const lateHandover = async (who, rest, delay, wait) => {
      await page.evaluate(([d, w]) => { window.__srStopDelay = d; if (w) Voice.STOP_WAIT_SHOWN = w; }, [delay, wait || 0]);
      await page.click('#hv-write');
      await page.waitForSelector('.modal #hv-text');
      await page.click('#hv-mic');
      await page.waitForSelector('#recbar');
      await page.waitForTimeout(100);
      await page.evaluate(([a, b]) => { window.__srEmit([[a, false]], 0); window.__srFinalOnStop = a + b; }, [who + '午後から', rest]);
      await page.click('#hv-save');
      await t.waitIdle(page);
      await page.waitForTimeout(delay + 600);
      return page.evaluate((w) => call('handover.list', {}).then(r => r.items.filter(x => x.kind === 'memo' && x.text.indexOf(w) === 0).map(x => x.text)), who);
    };
    const hvA = await lateHandover('ゆうくん', '咳、お迎え時に伝えてください', 2600);
    if (!hvA.some(x => /咳、お迎え時に伝えてください/.test(x))) err('止めてから2秒より遅れて届いた最後の言葉が、引き継ぎに入らない: ' + JSON.stringify(hvA));
    if (await page.locator('.modal textarea.voice-orphan').count()) err('引き継ぎに入ったのに、文のシートも出た');
    const hvB = await lateHandover('そうくん', '熱っぽい、お迎え時に伝えてください', 2600, 1000);
    if (!hvB.some(x => x === 'そうくん午後から')) err('待ちきれなかったときに、出ていた文のまま引き継ぎに残らない: ' + JSON.stringify(hvB));
    const orphanBox = page.locator('.modal textarea.voice-orphan');
    const lateText = (await orphanBox.count()) ? await orphanBox.inputValue() : '';
    if (!/熱っぽい、お迎え時に伝えてください/.test(lateText) || /^そうくん午後から/.test(lateText)) err('引き継ぎを残したあとに届いた最後の言葉が、コピーできるシートに出ない（黙って捨てた）: ' + JSON.stringify(lateText));
    else {
      if (!/止めたあとに、話した言葉の続きが文字になりました/.test(await page.locator('.modal:has(textarea.voice-orphan)').innerText())) err('あとから届いた言葉のシートに、わけが出ない');
      await vshot(page, 'phone_voice_late_after_save', [390, 360]);
      await page.click('.modal:has(textarea.voice-orphan) .btn-row [data-close]');
    }
    await ctx.close();
  }

  /* ---------- 4d. 話している途中に、同じ欄をキーボードで直す・書き足す・「整える」で置きかえる（見直し2・G4）：
     次の聞き取りの結果で、書いた文・置きかえた文を消さない（前は、話しはじめの文＋話した文で欄を書きかえていた）。
     まだ確定していない文の中を直す・言葉を足すと、確定した文は続きだけを足す（見直し3・G4） ---------- */
  {
    const { ctx, page } = await t.open('staff', pixel);
    await page.addInitScript(() => {
      class FakeSR {
        constructor() { window.__sr = this; }
        start() { setTimeout(() => { if (this.onstart) this.onstart(); }, 10); }
        stop() { setTimeout(() => { const f = window.__srFinalOnStop; if (f) { window.__srFinalOnStop = ''; window.__srEmit([[f, true]], 0); } if (this.onend) this.onend(); }, 10); }
        abort() { this.stop(); }
      }
      window.SpeechRecognition = FakeSR;
      window.webkitSpeechRecognition = FakeSR;
      window.__srEmit = (list, idx) => {
        const results = list.map(([text, fin]) => { const r = [{ transcript: text }]; r.isFinal = fin; return r; });
        window.__sr.onresult({ resultIndex: idx, results });
      };
    });
    await page.reload();
    await page.waitForSelector('#view .tile, #view .card');
    await page.evaluate(() => store.set('hoiku-voice-ok', 'live'));
    const made = await page.evaluate(() => call('records.save', { docType: 'diary', facilityId: user().facilityId, classId: (user().classIds || [])[0] || '', content: { date: '2025-06-18', weather: '晴れ' } }));
    const fld = '#mk-fields [data-key="children"]';
    const val = () => page.inputValue(fld);
    await t.nav(page, '/record/' + made.id);
    await page.waitForSelector('[data-fmic="children"]');
    await page.click('[data-fmic="children"]');
    await page.waitForSelector('#recbar');
    await page.waitForTimeout(100);
    // 聞き取りの結果（ブラウザと同じに、それまでの結果ぜんぶと、変わったところの番号を渡す）
    const said = [];
    const say = async (text, fin) => {
      if (said.length && !said[said.length - 1][1]) said[said.length - 1] = [text, fin]; else said.push([text, fin]);
      await page.evaluate(([list, idx]) => window.__srEmit(list, idx), [said, said.length - 1]);
    };
    const caretEnd = () => page.evaluate((sel) => { const el = document.querySelector(sel); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }, fld);
    // (1) 聞きまちがいをキーボードで直して、話しつづける：直した文は残り、話した文はそのうしろに
    await say('はなちゃんが初めててつぼうにぶら下がれた', true);
    await page.evaluate((sel) => { const el = document.querySelector(sel); const i = el.value.indexOf('てつぼう'); el.focus(); el.setSelectionRange(i, i + 4); }, fld);
    await page.keyboard.insertText('鉄棒');
    await say('手のひらにまめ', true);
    const v1 = await val();
    if (v1 !== 'はなちゃんが初めて鉄棒にぶら下がれた。手のひらにまめ。') err('話している途中にキーボードで直した文が、次の聞き取りの結果で消えた: ' + v1);
    // (2) まだ確定していない文のうしろに書き足す：確定した文はその場所に、書き足した文はそのうしろ。そのあと話した文は、さらにうしろ
    await say('お迎えのときに', false);
    await caretEnd();
    await page.keyboard.insertText('（保護者へ）');
    await say('お迎えのときに伝える', true);
    const v2 = await val();
    if (v2 !== 'はなちゃんが初めて鉄棒にぶら下がれた。手のひらにまめ。お迎えのときに伝える。（保護者へ）') err('確定していない文のうしろに書き足した文が消えた・同じ文が2回入った: ' + v2);
    await say('おわり', true);
    if ((await val()) !== v2 + 'おわり。') err('書き足したあとに話した文が、書き足した文のうしろに入らない: ' + (await val()));
    // (3) 日本語の変換中に聞き取りの結果が届いても、変換中の文をこわさない（変換が終わってから入れる）
    const cdp = await ctx.newCDPSession(page);
    await caretEnd();
    const beforeIme = await val();
    await cdp.send('Input.imeSetComposition', { text: 'まめ', selectionStart: 2, selectionEnd: 2 });
    await say('よく眠れた', true);
    const during = await val();
    if (during !== beforeIme + 'まめ') err('変換中に聞き取りの結果で欄を書きかえた: ' + during);
    await cdp.send('Input.insertText', { text: '豆' });
    await page.waitForTimeout(100);
    const v3 = await val();
    if (v3 !== beforeIme + '豆よく眠れた。') err('変換が終わったあとに、変換した文・話した文が入らない: ' + v3);
    // 書いた文も、書きかけとして端末に残る（聞き取りの結果のあとの input で、もとの文に戻した値を残さない）
    await page.waitForTimeout(2200);
    const dr = await page.evaluate((id) => { const d = Draft.read(id); return d ? String((d.content || {}).children || '') : ''; }, made.id);
    if (dr !== v3) err('話している途中に書いた文が、書きかけに残らない: ' + dr);
    await vshot(page, 'phone_voice_typed_while_dictating', [390, 360]);
    // (4) 話している途中に「整える」→ 置き換える：先に話すのを止めて、止めたあとに届いた言葉まで入れてからAIに送る。置きかえた文は消えない
    await page.evaluate(() => { window.__srFinalOnStop = 'みんなで絵本を読んだ'; });
    await page.evaluate(() => document.querySelector('[data-fai="children"]').click());
    await page.waitForSelector('.modal [data-act="polish"]');
    await page.click('.modal [data-act="polish"]');
    await page.waitForSelector('#pv-ok', { timeout: 15000 });
    const sent = await page.evaluate(() => ({ cur: !!Voice.cur, before: (document.querySelector('.modal .diff .b') || {}).textContent || '' }));
    if (sent.cur || !/みんなで絵本を読んだ/.test(sent.before)) err('「整える」の前に話すのを止めて、話した分まで入れていない: ' + JSON.stringify(sent));
    await page.click('#pv-ok');
    await page.waitForTimeout(200);
    const refined = await val();
    if (!/みんなで絵本を読んだ/.test(refined) || !/（整えました）/.test(refined)) err('「整える」で置きかえた文に、話した分が入っていない: ' + refined);
    // (5) 話している途中に、欄の文が置きかわった（「置き換える」・「要確認」を直したなど）：次の聞き取りの結果は、置きかわった文のうしろに足す
    said.length = 0;
    await page.click('[data-fmic="children"]');
    await page.waitForSelector('#recbar');
    await page.waitForTimeout(100);
    await say('午後は室内で', true);
    await page.evaluate((sel) => { const el = document.querySelector(sel); el.value = 'AIで整えた文。'; el.dispatchEvent(new Event('input', { bubbles: true })); }, fld);
    await say('ブロック遊び', true);
    const v5 = await val();
    if (v5 !== 'AIで整えた文。ブロック遊び。') err('話している途中に置きかわった文が、次の聞き取りの結果で消えた: ' + v5);
    await page.click('#rec-stop');
    await page.waitForFunction(() => !document.querySelector('#recbar'), null, { timeout: 5000 });
    if ((await val()) !== v5) err('止めたあとに文が変わった: ' + (await val()));
    // (6) まだ確定していない文の中の聞きまちがいを直す・言葉を足す：そのあとの結果・確定した文は、続きだけを足す（その文をもう一度足さない。
    //     前は確定した文をまるごと足し、「はなちゃんが初めて鉄棒にはなちゃんが初めててつぼうにぶら下がれた。」になった。見直し3・G4）
    said.length = 0;
    await page.evaluate((sel) => { const el = document.querySelector(sel); el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); }, fld);
    await page.click('[data-fmic="children"]');
    await page.waitForSelector('#recbar');
    await page.waitForTimeout(100);
    const pick = (word, len) => page.evaluate(([sel, w, n]) => { const el = document.querySelector(sel); const i = el.value.lastIndexOf(w); el.focus(); el.setSelectionRange(i, i + n); }, [fld, word, len]);
    await say('はなちゃんが初めててつぼうに', false);
    await pick('てつぼう', 4);
    await page.keyboard.insertText('鉄棒');
    await say('はなちゃんが初めててつぼうにぶら', false);
    const v6a = await val();
    if (v6a !== 'はなちゃんが初めて鉄棒にぶら') err('確定していない文の中を直したあと、のびた聞き取りの結果で同じ文がもう一度出た: ' + v6a);
    await say('はなちゃんが初めててつぼうにぶら下がれた', true);
    const v6 = await val();
    if (v6 !== 'はなちゃんが初めて鉄棒にぶら下がれた。') err('確定していない文の中の聞きまちがいを直すと、確定したときに文が2回入る: ' + v6);
    await say('そうくんが砂場で', false);
    await pick('砂場', 0);
    await page.keyboard.insertText('今日');
    await say('そうくんが砂場でトンネルを掘った', true);
    const v6b = await val();
    if (v6b !== v6 + 'そうくんが今日砂場でトンネルを掘った。') err('確定していない文の中に言葉を足すと、確定したときに文が2回入る: ' + v6b);
    // 聞き取りの確定した文が、使う人の直した文と同じ言葉になった（かな→漢字）：続きだけを足す
    await say('みんなでかけっこ', false);
    await pick('かけっこ', 4);
    await page.keyboard.insertText('駆けっこ');
    await say('みんなで駆けっこをした', true);
    const v6c = await val();
    if (v6c !== v6b + 'みんなで駆けっこをした。') err('確定した文が直した文と同じ言葉のとき、文が2回入る: ' + v6c);
    await page.click('#rec-stop');
    await page.waitForFunction(() => !document.querySelector('#recbar'), null, { timeout: 5000 });
    if ((await val()) !== v6c) err('止めたあとに文が変わった（確定していない文を直したあと）: ' + (await val()));
    await vshot(page, 'phone_voice_fixed_unconfirmed', [390, 360]);
    await ctx.close();
  }

  /* ---------- 5. 資料：「保存する」と「AIで要約して保存」 ---------- */
  {
    const { ctx, page } = await t.open('staff', phone);
    const calls = watchApi(page);
    await t.nav(page, '/materials');
    await page.click('#mt-add');
    await page.waitForSelector('.modal #me-ok');
    const mt = await page.locator('.modal').innerText();
    if (!/本文をAIの会社に送って要約を作ります（登録した名前は記号に置き換えます）。/.test(mt)) err('資料：AIで要約するときのお知らせがない');
    if (!/要約（一覧に出る短い説明）/.test(mt) || (await page.getAttribute('#me-sum', 'placeholder')) !== '空欄なら、本文のはじめを使います') err('資料：要約の欄がない');
    await page.fill('#me-title', '散歩のきまり（テスト）');
    await page.fill('#me-text', '散歩のときは、2人で手をつなぎ、先頭と最後に保育者がつきます。交差点では必ず止まります。');
    await page.locator('.modal .save-choice').scrollIntoViewIfNeeded();
    await vshot(page, 'phone_material_save_choice', [390, 360]);
    let n = await aiCount();
    await page.click('#me-ok');
    await t.waitIdle(page);
    if ((await aiCount()) !== n) err('資料：「保存する」でAIを呼んだ');
    const s1 = calls.filter(c => c.action === 'materials.save').pop();
    if (!s1 || s1.payload.aiSummary !== undefined) err('資料：「保存する」に aiSummary がついている');
    // AIで要約して保存
    await page.click('#mt-add');
    await page.waitForSelector('.modal #me-ai');
    await page.fill('#me-title', '感染症のときの連絡（テスト）');
    await page.fill('#me-text', '発熱が37.5度以上のときは、保護者に連絡して、お迎えをお願いします。登園のめやすは、熱が下がって24時間たってからです。');
    n = await aiCount();
    await page.click('#me-ai');
    await t.waitIdle(page);
    if ((await aiCount()) !== n + 1) err('資料：「AIで要約して保存」でAIを1回呼んでいない');
    if (calls.filter(c => c.action === 'materials.save').pop().payload.aiSummary !== true) err('資料：「AIで要約して保存」に aiSummary:true がない');
    // 本文を変えて「保存する」→ 要約も直すか聞く
    await page.waitForSelector('#mt-list [data-id]:has-text("感染症のときの連絡")');
    await page.click('#mt-list [data-id]:has-text("感染症のときの連絡")');
    await page.waitForSelector('.modal #mo-edit');
    if (!/AIの要約/.test(await page.locator('.modal').innerText())) err('資料：AIの要約の印がない');
    await page.click('.modal #mo-edit');
    await page.waitForSelector('.modal #me-text');
    await page.fill('#me-text', '発熱が37.5度以上のときは、保護者に連絡して、お迎えをお願いします。登園のめやすは、熱が下がって24時間たってからです。嘔吐のときも同じです。');
    n = await aiCount();
    await page.click('#me-ok');
    await page.waitForSelector('.modal:has-text("本文を変えました。要約も直しますか？")');
    await vshot(page, 'phone_material_resummary');
    await page.click('.modal button:has-text("要約はそのまま")');
    await t.waitIdle(page);
    if ((await aiCount()) !== n) err('資料：「要約はそのまま」でAIを呼んだ');
    const s3 = calls.filter(c => c.action === 'materials.save').pop();
    if (!s3 || s3.payload.aiSummary !== undefined || !s3.payload.item.summary) err('資料：「要約はそのまま」で要約を残していない');
    await ctx.close();
  }

  /* ---------- 6. 相談に資料をつける：読み方を選ぶ ---------- */
  {
    const { ctx, page } = await t.open('staff', phone);
    const calls = watchApi(page);
    await t.nav(page, '/consult/new');
    await page.waitForSelector('#cs-file');
    const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#cs-file')]);
    await fc.setFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: media.bytes('photo.jpg') });
    await page.waitForSelector('.modal [data-read="drive"]');
    const n = await aiCount();
    await page.click('.modal [data-read="drive"]');
    await t.waitIdle(page);
    await page.waitForSelector('#cs-attach .ref-chip');
    const ex = calls.filter(c => c.action === 'ai.extract').pop();
    if (!ex || ex.payload.mode !== 'drive' || (await aiCount()) !== n) err('相談の資料：「文字だけ読む」でAIに送った');
    // 文字がひとつも読めないファイル（中が画像だけの Word・空のテキストなど）：わけと次にすることを、押して閉じる知らせで出す（見直し3・G3）
    const [fc2] = await Promise.all([page.waitForEvent('filechooser'), page.click('#cs-file')]);
    await fc2.setFiles({ name: 'blank.txt', mimeType: 'text/plain', buffer: Buffer.from('   \n  \n') });
    await t.waitIdle(page);
    try {
      await page.waitForSelector('.modal:has-text("文字を読み取れませんでした")', { timeout: 8000 });
      const et = await page.locator('.modal').last().innerText();
      if (!/中が画像だけのファイル/.test(et) || !/写真かPDFにして選び、「AIで読む」を選んでください/.test(et) || !/貼り付けて入れる/.test(et)) err('文字が読めなかったファイルの知らせに、わけと次にすることがない: ' + et.replace(/\s+/g, ' '));
      await vshot(page, 'phone_file_empty_text', [390, 360]);
      await page.locator('.modal').last().locator('button', { hasText: 'OK' }).click();
    } catch (e) { err('文字が読めなかったファイルで、わけと次にすることの知らせが出ない: ' + e.message.split('\n')[0]); }
    if (!/photo\.jpg/.test(await page.textContent('#cs-attach'))) err('文字が読めなかったファイルで、前につけた資料が外れた');
    await ctx.close();
  }

  /* ---------- 7. 形のある項目：AIの答えが日時にできないとき ---------- */
  {
    await server.set({ fake: { draft: { fields: { occurredAt: '10時半ごろ' } } } });
    const { ctx, page } = await t.open('staff', phone);
    await t.nav(page, '/make/incident');
    await page.waitForSelector('#mk-input');
    await page.fill('#mk-input', '園庭で、2歳の子がすべり台の階段で足をすべらせそうになった。すぐに支えてけがはなし。');
    await page.click('#mk-draft');
    await t.waitIdle(page);
    await page.waitForSelector('.fbox.typed-miss');
    const box = page.locator('.fbox.typed-miss').first();
    const bt = await box.innerText();
    if (!/AIの読み取り：10時半ごろ/.test(bt) || !/要確認/.test(bt)) err('日時にできなかった答えの「AIの読み取り」が出ない: ' + bt.slice(0, 120));
    const head = await page.locator('#view').innerText();
    if (!/発生日時：AIの答え『10時半ごろ』を日時にできませんでした（要確認）/.test(head)) err('確かめることに日時にできなかったことが出ない');
    await box.scrollIntoViewIfNeeded();
    await vshot(page, 'phone_typed_datetime_hint', [390, 360]);
    // 新しい報告に入っていた今の日時は残さない（値は空。必須の確かめで止まる。spec 5.2）。押して決める：
    // 「12/2 10:30 にする」（ごろを外した値）と「もとの値（…）にもどす」。「いまの値のままでよい」は出さない
    const v0 = await page.inputValue('#mk-fields [data-key="occurredAt"]');
    if (v0) err('形にできなかった日時のとき、もとの日時が欄に残っている: ' + v0);
    const miss = await page.evaluate(() => Editor.missing());
    if (miss.indexOf('発生日時') < 0) err('発生日時が空なのに、足りない項目に入っていない: ' + miss.join('・'));
    if (await box.locator('[data-typed-ok]').count()) err('空の欄に「のままでよい」が出た');
    const btns = await box.locator('[data-typed-use]').allInnerTexts();
    const today = await page.evaluate(() => todayIso());
    const md = Number(today.slice(5, 7)) + '/' + Number(today.slice(8, 10));
    if (!btns.some(x => x.indexOf(md + ' 10:30 にする') >= 0)) err('「' + md + ' 10:30 にする」がない: ' + btns.join(' / '));
    if (!btns.some(x => /^もとの値（\d+\/\d+ \d{2}:\d{2}）にもどす$/.test(x.trim()))) err('「もとの値（…）にもどす」がない: ' + btns.join(' / '));
    await box.locator('[data-typed-use]').first().click();
    if (await page.locator('.fbox.typed-miss').count()) err('「' + md + ' 10:30 にする」で要確認の印が消えない');
    const v1 = await page.inputValue('#mk-fields [data-key="occurredAt"]');
    if (v1 !== today + 'T10:30') err('「' + md + ' 10:30 にする」で日時が入らない: ' + v1);
    await server.set({ fake: { draft: null } });
    await ctx.close();
  }

  /* ---------- 8. 名簿の読み取り：毎回確かめる ---------- */
  {
    const { ctx, page } = await t.open('director', pc);
    await t.nav(page, '/master/children');
    await page.click('#ms-ai');
    await page.waitForSelector('.modal #ai-src');
    await page.fill('.modal #ai-src', '山田 はな はなちゃん うさぎ組');
    let n = await aiCount();
    await page.click('.modal #ai-run');
    await page.waitForSelector('.modal:has-text("名簿をAIで読み取る前に")');
    const c = await page.locator('.modal:has-text("名簿をAIで読み取る前に")').innerText();
    if (!/名簿の名前・写真は、そのままAIの会社に送られます/.test(c)) err('名簿：送る前の確かめの文がない');
    await vshot(page, 'pc_roster_consent');
    await page.click('.modal button:has-text("やめる")');
    await page.waitForTimeout(200);
    if ((await aiCount()) !== n) err('名簿：「やめる」でもAIに送った');
    await page.click('.modal #ai-run');
    await page.waitForSelector('.modal button:has-text("送って読み取る")');
    await page.click('.modal button:has-text("送って読み取る")');
    await t.waitIdle(page);
    await page.waitForSelector('.modal #ai-prev table');
    if ((await aiCount()) !== n + 1) err('名簿：確かめたあとに1回だけ送っていない');
    n = await aiCount();
    await page.click('.modal #ai-run');
    await page.waitForSelector('.modal:has-text("名簿をAIで読み取る前に")');
    await page.click('.modal button:has-text("やめる")');
    await page.waitForTimeout(200);
    if ((await aiCount()) !== n) err('名簿：2回目は確かめずに送った');
    await ctx.close();
  }

  /* ---------- 9. 設定「AIに送るもの」（スマホ）：写真・PDFの読み取りの丸と文が同じ行に並ぶ（丸だけが上の行にはならない） ---------- */
  {
    const { ctx, page } = await t.open('admin', phone);
    await t.nav(page, '/settings');
    await page.waitForSelector('#st-aisend');
    const radios = async () => page.$$eval('#st-aisend .radio', ls => ls.map(l => {
      const a = l.querySelector('input').getBoundingClientRect(), b = l.querySelector('span').getBoundingClientRect();
      return { inTop: Math.round(a.top), spTop: Math.round(b.top), inRight: Math.round(a.right), spLeft: Math.round(b.left), w: Math.round(a.width) };
    }));
    const bad = (rr) => rr.length !== 2 || rr.some(x => Math.abs(x.inTop - x.spTop) > 8 || x.inRight > x.spLeft || x.w > 30);
    let rr = await radios();
    if (bad(rr)) err('390px：写真・PDFの読み取りの丸と文が同じ行にない: ' + JSON.stringify(rr));
    await page.locator('#st-aisend fieldset').scrollIntoViewIfNeeded();
    await vshot(page, 'phone_settings_ai_send', [390, 360]);
    await page.setViewportSize({ width: 360, height: 740 });
    await page.waitForTimeout(200);
    rr = await radios();
    if (bad(rr)) err('360px：写真・PDFの読み取りの丸と文が同じ行にない: ' + JSON.stringify(rr));
    await ctx.close();
  }

  /* ---------- 9. 設定「AIに送るもの」→ 名前の置き換えをオフ → AIのボタンの印・利用ルール。利用記録の「AIに送ったもの」 ---------- */
  {
    const { ctx, page } = await t.open('admin', pc);
    await t.nav(page, '/settings');
    await page.waitForSelector('#st-aisend');
    const card = await page.locator('#st-aisend').innerText();
    ['名前を記号に置き換える', '写真・PDFの読み取り', '資料をAIで要約できる', '録音をAIで文字にする（音声はそのままAIの会社に送られます）', '名簿をAIで読み取れる']
      .forEach(s => { if (card.indexOf(s) < 0) err('「AIに送るもの」に「' + s + '」がない'); });
    if (await page.locator('#st-privacy [data-b="maskNames"], #st-privacy [data-b="useAudioAI"]').count()) err('名前の置き換え・録音の設定が2か所にある');
    // v5 で書きかえた利用ルール（2.「写真・PDF・録音の音声は、そのままAIに送られます」）のままなら、今の「AIに送るもの」と合わないと知らせる（WS-C の見直し）
    if (await page.locator('#st-policy-stale').count()) err('初期のルールなのに「合っていません」が出た');
    const oldPolicy = '1. 子どもの名前は、記号に置き換えてからAIに送ります。\n2. 写真・PDF・録音の音声は、そのままAIに送られます。';
    const saveP = (v) => page.evaluate((x) => call('settings.save', { values: { aiPolicy: x } }), v);
    await saveP(oldPolicy);
    await page.evaluate(() => go('/settings', { force: true }));
    await page.waitForSelector('#st-aisend');
    await page.waitForSelector('#st-policy-stale', { timeout: 8000 }).catch(() => null);
    if (!/v6 の「AIに送るもの」/.test(await page.locator('#st-policy-stale').innerText().catch(() => ''))) err('v5 の書きかえたルールのままなのに、設定に「AIに送るもの」と合わないお知らせが出ない');
    await saveP('');
    await page.evaluate(() => go('/settings', { force: true }));
    await page.waitForSelector('#st-aisend');
    await page.locator('#st-aisend').scrollIntoViewIfNeeded();
    await page.uncheck('#st-aisend [data-c="maskNames"]');
    await page.click('#st-aisend summary');
    const pv = (await page.locator('#st-aisend-preview').innerText()).trim();
    if (!/^※いまは、名前の置き換えをしない設定です/.test(pv)) err('利用ルールの見本のはじめに「いまは、名前の置き換えをしない設定です」がない: ' + pv.slice(0, 60));
    await page.locator('#st-aisend').screenshot({ path: path.join(t.OUT, 'ai-send_pc_settings_ai_send.png') });
    await t.noOverflow(page, 'pc_settings_ai_send', [390, 360]);

    await page.click('#st-aisend-save');
    await page.waitForSelector('.modal:has-text("名前の置き換えをオフにしますか？")');
    await page.click('.modal [data-off="1"]');
    await t.waitIdle(page);
    if ((await page.evaluate(() => S.boot.settings.maskNames)) !== false) err('名前の置き換えをオフにして保存できない');
    // 利用記録の詳細：AIに送ったもの
    await t.nav(page, '/audit');
    await page.waitForSelector('#au-list tr.click');
    await page.locator('#au-list tr.click').first().click();
    await t.waitIdle(page);
    await page.waitForSelector('.modal');
    const d = await page.locator('.modal').innerText();
    if (!/AIに送ったもの/.test(d) || !/名前の置き換え：/.test(d)) err('利用記録の詳細に「AIに送ったもの」がない: ' + d.slice(0, 200));
    await page.locator('.modal h3:has-text("AIに送ったもの")').scrollIntoViewIfNeeded();
    await vshot(page, 'pc_audit_sent', []);
    // 「（名前の置き換えのあと）」は、名前を置き換えて送った記録だけ（名簿・接続テスト・置き換えオフは出さない）
    const heads = await page.evaluate(() => {
      const h = (d) => { const x = document.createElement('div'); x.innerHTML = auditSentHtml(d); const e = x.querySelector('h4'); return e ? e.textContent : ''; };
      return { on: h({ sentKnown: true, maskOn: true, sent: 'x' }), off: h({ sentKnown: true, maskOn: false, sent: '山田 はな', consentLabel: '名簿' }) };
    });
    if (heads.on !== 'AIに送った内容（名前の置き換えのあと）' || heads.off !== 'AIに送った内容') err('利用記録の「AIに送った内容」の見出しが置き換えのあり・なしで変わらない: ' + JSON.stringify(heads));
    // 利用記録に残すのは、長いアプリの決まった指示を〔アプリの決まった指示 N字・指紋〕にした文。その印のわけを詳細に出す（WS-C の見直し）
    const fixedNote = await page.evaluate(() => {
      const x = document.createElement('div');
      x.innerHTML = auditSentHtml({ sentKnown: true, maskOn: true, sent: '〔アプリの決まった指示 394字・指紋 96797d802419〕\n# 保育者が話した・書いた内容\n[子ども1]ちゃんが笑った。' });
      const n = x.querySelector('#au-fixed-note');
      x.innerHTML = auditSentHtml({ sentKnown: true, maskOn: true, sent: 'きょうの様子' });
      return { with: n ? n.textContent : '', without: !!x.querySelector('#au-fixed-note') };
    });
    if (!/アプリが決めた書き方の指示です/.test(fixedNote.with) || fixedNote.without) err('利用記録の詳細に〔アプリの決まった指示〕のわけが出ない（または印がないのに出る）: ' + JSON.stringify(fixedNote));
    await ctx.close();
  }
  {
    const { ctx, page } = await t.open('staff', phone);
    await t.nav(page, '/make/diary');
    await page.waitForSelector('#mk-draft');
    await page.waitForTimeout(200);
    if (!(await page.locator('#mk-draft .mask-off-tag:has-text("名前の置き換え：オフ")').count())) err('名前の置き換えがオフなのに「AIで下書き」に「名前の置き換え：オフ」がない');
    if (!/名前の置き換えはオフです/.test(await page.locator('.input-panel').innerText())) err('入力パネルに名前の置き換えオフの説明がない');
    await page.locator('#mk-draft').scrollIntoViewIfNeeded();
    await vshot(page, 'phone_mask_off_label', [390, 360]);
    // 欄の「整える」にも小さな札（見出しの行に並んだまま）
    const fai = page.locator('#mk-fields [data-fai]').first();
    if (!(await fai.locator('.mask-off-tag').count())) err('欄の「整える」に「名前の置き換え：オフ」がない');
    await fai.scrollIntoViewIfNeeded();
    await vshot(page, 'phone_mask_off_field_tools', [390, 360]);
    await page.click('.input-panel .pii-note [data-policy]');
    await page.waitForSelector('.modal .policy-text');
    const pol = (await page.locator('.modal .policy-text').innerText()).trim();
    if (!/^※いまは、名前の置き換えをしない設定です/.test(pol)) err('利用ルールのはじめに「いまは、名前の置き換えをしない設定です」がない: ' + pol.slice(0, 40));
    await closeModals(page);
    await t.nav(page, '/consult/new');
    await page.waitForSelector('#cs-text');
    if (!(await page.locator('.mask-off-line').count())) err('相談の入力欄の近くに「名前の置き換え：オフ」がない');
    // 「翻訳する…」（選ぶと、お知らせの文をAIに送る）にも札（見直し1・G2）
    await t.nav(page, '/make/notice');
    await page.waitForSelector('#nx-lang');
    await page.waitForTimeout(200);
    if (!(await page.locator('.ai-select .mask-off-tag:has-text("名前の置き換え：オフ")').count())) err('名前の置き換えがオフなのに「翻訳する…」に「名前の置き換え：オフ」がない');
    await page.locator('#nx-lang').scrollIntoViewIfNeeded();
    await vshot(page, 'phone_mask_off_translate', [390, 360]);
    await ctx.close();
  }
};
