/**
 * 書類の種類ごとの作成・印刷の確認 — 担当：WS-E（spec 6.5 Document types）
 *
 *  1. 書類9種類：/make/<種類> で作る → AIの下書き（黄色の欄・「確かめてください」）→ 項目をうめる（dev/fixtures/doc-types.js の値）
 *     → 残った「（要確認：…）」を直す → 下書き保存（要確認が残っていない）→ 開き直す（値が残る）
 *     → 印刷画面（書類として）に書いた値がすべて出る・390px で横にはみ出さない。入力の画面と印刷のスクリーンショット
 *     → 切り取って貼る：書式のどの項目も一覧にあり、値のある項目だけチェック（日付・選ぶ項目ははじめはチェックなし）、切る枠に値
 *     → 用紙の枠に合わせて：値のある項目に枠をつけた書式にすると、枠に値が出る（どの種類も）
 *     （書類は「書類をつくる」のカードから作る（WS-D の /make））
 *     週案はわざと水曜日を入れ、「11月30日（月）〜12月5日（土）」と「週のはじめを月曜日（11/30）にそろえました」を確かめる
 * 1b. 提出 → 園長が確認（週案・月案・行事は計画と振り返りの2段）→ 確認前の透かし・確認コード（保護者向けの手紙はなし・園の控えはあり）
 *  2. 長すぎる項目（2万字）の知らせ・前の版の「その他の書類」の件名（赤い枠にしない）・印刷のメニュー・同じ日の書類（別保存の知らせと、
 *     閉じたあとの「この日のうさぎ組の…は、ほかの人がもう作っていた」）・日付を変えて、もう日誌のある日に移す保存（開いていた記録はそのまま）
 *  3. 共有の端末：記入者を選ばないと保存しない → 選ぶと保存でき、印刷に「記入：…」
 *  4. 用紙合わせ：位置合わせのテストの10cmの線が 100mm（= 100×96/25.4 px）、用紙合わせ（かんたん）で倍率を保存、用紙の枠の印刷に倍率がかかる
 *  5. js_review・js_input が欠けていても「下書き保存」ができる
 *  6. 標準の書式で書いているあいだに、主任が園で初めての書式を作った：書いた文が残る・記録に入らなかった文は知らせてメモに残す（見直し2・G4）
 *  7. 書きかけを戻したら書式が変わっていた・書式を選び直した：今の書式にない項目の文を画面に出し、保存しても残す（見直し3・G4）
 * pdfMediaBox(page.pdf() の結果) → { pages, boxes, a4, singleA4 }。印刷は A4 かを確かめます。
 */
'use strict';
const FIX = require('../fixtures/doc-types');

const TYPES = ['diary', 'weekly', 'monthly', 'notice', 'newsletter', 'event', 'incident', 'minutes', 'custom'];
const MM = 96 / 25.4; // 1mm の CSS px
/** AIの下書きに渡すメモ（種類ごと） */
const AI_MEMO = {
  diary: '今日は園庭で砂遊び。はなちゃんがスコップで山を作れた。欠席は1名',
  weekly: '来週は発表会の練習が中心。ごっこ遊びを広げたい',
  monthly: '12月は発表会とクリスマス会。寒さに負けず外遊びも',
  notice: '来週金曜に芋ほり遠足。軍手とタオルを持ってきてほしい',
  newsletter: '12月号。発表会のお知らせと、かぜの予防',
  event: '発表会の計画。10時から遊戯室で。担当は各クラスの担任',
  incident: '10時半ごろ園庭のすべり台の階段で足をすべらせそうになった。けがはなし',
  minutes: '職員会議。発表会の役割分担と、かぜの予防について話した',
  custom: '避難訓練。10時に地震の想定で園庭へ避難。3分で全員そろった'
};
const MARK = /（要確認[^）]*）/g;
/** 値があるか（表は、行の名前のほかに何か書いてある行があるか） */
const hasValue = (v) => Array.isArray(v) ? v.some(r => Object.keys(r || {}).some(k => k !== 'row' && String(r[k] == null ? '' : r[k]).trim())) : !!String(v == null ? '' : v).trim();

module.exports = async function (t) {
  const err = (m) => t.errors.push('[doctypes] ' + m);
  const st = await t.server.state();
  const phone = t.devices['iPhone 13'];

  /** 項目をうめる：表は画面の内容に入れて描き直し、ほかの項目は1つずつ入力する（日付・日時・月・選ぶ項目も） */
  async function fill(page, vals) {
    const tables = {};
    Object.keys(vals).forEach(k => { if (Array.isArray(vals[k])) tables[k] = vals[k]; });
    if (Object.keys(tables).length) {
      await page.evaluate((tb) => { E.content = Object.assign(Editor.read(), tb); Editor.renderFields(); S.dirty = true; }, tables);
    }
    for (const k of Object.keys(vals)) {
      if (Array.isArray(vals[k])) continue;
      const el = page.locator(`#mk-fields [data-key="${k}"]`);
      if (!(await el.count())) continue;
      const tag = await el.evaluate(x => x.tagName);
      if (tag === 'SELECT') await el.selectOption({ label: String(vals[k]) });
      else await el.fill(String(vals[k]));
    }
  }
  /**
   * 「同じ日誌があります」（WS-D の records.find の知らせ。spec N3）が出ていたら「別に新しく作る」を押す → 出たか。
   * 新しい日誌・週案・月案を開いたとき・日付を入れたときに、少しあとで出る（返事を待つ）。出ていると下のボタンが押せない
   */
  async function skipFind(page, wait) {
    const b = await page.waitForSelector('.modal [data-find="new"]', { timeout: wait || 1200 }).catch(() => null);
    if (!b) return false;
    await b.click();
    await page.waitForTimeout(200);
    return true;
  }
  /** 画面の入力をまとめた文字（開き直したあとに、書いた値が残っているかを coverage で確かめる） */
  const editorText = (page) => page.evaluate(() => {
    const c = Editor.read();
    return Object.keys(c).map(k => Array.isArray(c[k]) ? c[k].map(r => Object.keys(r || {}).map(x => r[x]).join('\n')).join('\n') : String(c[k] === undefined ? '' : c[k])).join('\n');
  });
  const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

  /* ---------- 0. 日誌の印刷が A4（前からの確かめ） ---------- */
  {
    const { ctx } = await t.open('leader', { viewport: { width: 1100, height: 900 } });
    const pr = await ctx.newPage();
    pr.on('pageerror', e => err(e.message));
    await pr.goto(`${t.BASE}/exec?page=print&id=${st.seed.R.R1}&mode=sheet`);
    await pr.waitForTimeout(600);
    await pr.emulateMedia({ media: 'print' });
    const box = t.pdfMediaBox(await pr.pdf({ preferCSSPageSize: true }));
    if (!box.a4 || box.pages < 1) err('日誌の印刷が A4 になっていない: ' + JSON.stringify(box));
    await pr.emulateMedia({ media: 'screen' });
    await t.shot(pr, 'print_diary_sheet_smoke');
    await ctx.close();
  }

  /* ---------- 1. 書類9種類（主任・スマホ） ---------- */
  const made = {};
  {
    const { ctx, page } = await t.open('leader', phone);
    const today = await page.evaluate(() => todayIso());
    for (const type of TYPES) {
      const vals = JSON.parse(JSON.stringify(FIX.byType[type]));
      if (type === 'diary') vals.date = today; // お試しデータのりす組の日誌（2日前）と同じ日にしない
      // 「書類をつくる」（WS-D の /make）のカードから作る（spec 6.5：create from the hub）
      await t.nav(page, '/make');
      const card = page.locator(`.mk-sec[data-group] [data-make="${type}"]`).first();
      if (!(await card.count())) { err(`${type}: 「書類をつくる」にカードがない`); await t.nav(page, '/make/' + type); }
      else await card.click();
      await page.waitForSelector('#mk-fields .fbox');
      const title = await page.locator('#page-title').innerText().catch(() => '');
      if (!/をつくる/.test(title)) err(`${type}: 「〜をつくる」の画面にならない（${title}）`);
      // AIの下書き：メモから下書き → 黄色の欄と「確かめてください」
      await page.fill('#mk-input', AI_MEMO[type]);
      await page.click('#mk-draft');
      await t.waitIdle(page);
      // 「確かめてください」は、WS-A と合わせたあとは「確かめること（n）」のカード（.rv-checks）の「AIからの確認：…」にまとめて出る
      // （同じものを2回出さない。js_review）。WS-A の部品がないときは入力の上の知らせ（.notice.warn）
      const ai = await page.evaluate(() => ({ filled: Object.keys(E.aiFilled || {}).length, yellow: document.querySelectorAll('.filled-ai').length, missing: (E.aiMissing || []).length,
        notice: !!document.querySelector('.notice.warn') || /AIからの確認/.test((document.querySelector('.rv-checks') || {}).textContent || '') }));
      if (!ai.filled || !ai.yellow) err(`${type}: AIの下書きが入らない: ${JSON.stringify(ai)}`);
      if (!ai.missing || !ai.notice) err(`${type}: AIの「確かめてください」が出ない: ${JSON.stringify(ai)}`);
      if (type === 'diary' || type === 'weekly') await t.shot(page, `phone_doc_${type}_ai_draft`);
      if (type === 'weekly') {
        // 水曜日を入れても、期間は月曜日から。保存で月曜日にそろえると先に知らせる
        await fill(page, Object.assign({}, vals, { weekStart: '2026-12-02' }));
        await page.waitForTimeout(150);
        const note = await page.locator('[data-week-range]').innerText();
        if (!/11月30日（月）〜12月5日（土）/.test(note) || !/月曜日（11\/30）にそろえます/.test(note)) err('週案の期間の表示がちがう: ' + note);
      } else {
        await fill(page, vals);
      }
      // AIが入れた「（要確認：…）」がまだ残っている欄を直す（文の欄は1つずつ書き直す。表は内容を直して描き直す）
      const marked = await page.evaluate(() => { const c = Editor.read(); return Object.keys(c).filter(k => JSON.stringify(c[k] === undefined ? '' : c[k]).indexOf('要確認') >= 0).map(k => ({ k, table: Array.isArray(c[k]), v: c[k] })); });
      for (const m of marked) {
        if (m.table) {
          const rows = m.v.map(r => { const o = {}; Object.keys(r || {}).forEach(x => { o[x] = String(r[x] == null ? '' : r[x]).replace(MARK, ''); }); return o; });
          await page.evaluate(([k, v]) => { E.content = Object.assign(Editor.read(), { [k]: v }); Editor.renderFields(); S.dirty = true; }, [m.k, rows]);
        } else {
          await page.fill(`#mk-fields [data-key="${m.k}"]`, String(m.v).replace(MARK, '').trim() || '確かめて直しました');
        }
      }
      await t.shot(page, `phone_doc_${type}_editor`);
      await skipFind(page);
      await page.click('#ac-save');
      await t.waitIdle(page);
      const toast = await page.locator('#toast').innerText().catch(() => '');
      const id = await page.evaluate(() => (E.rec && !E.rec.conflict ? E.rec.id : ''));
      if (!id) { err(`${type}: 下書き保存ができない（${toast}）`); continue; }
      if (!/保存しました/.test(toast)) err(`${type}: 「保存しました」が出ない: ${toast}`);
      const leftMark = await page.evaluate(() => JSON.stringify(E.rec.content).indexOf('要確認') >= 0);
      if (leftMark) err(`${type}: 直したのに「要確認」が保存された`);
      if (type === 'weekly') {
        if (!/週のはじめを月曜日（11\/30）にそろえました/.test(toast)) err('週案：月曜日にそろえた知らせがない: ' + toast);
        const ws = await page.inputValue('[data-key="weekStart"]');
        if (ws !== '2026-11-30') err('週案：週のはじめが月曜日になっていない: ' + ws);
        const note = await page.locator('[data-week-range]').innerText();
        if (!/11月30日（月）〜12月5日（土）/.test(note) || /そろえます/.test(note)) err('週案：保存のあとの期間の表示がちがう: ' + note);
      }
      made[type] = id;
      // 開き直しても、書いた値が残っている
      await page.reload();
      await page.waitForSelector('#mk-fields .fbox');
      await t.waitIdle(page);
      const reId = await page.evaluate(() => E.rec && E.rec.id);
      if (reId !== id) err(`${type}: 開き直すと別の画面になった（${reId}）`);
      const fields = await page.evaluate(() => E.template.fields);
      const missEd = FIX.coverage(await editorText(page), type, vals, fields);
      if (missEd.length) err(`${type}: 開き直すと値が消えている: ${missEd.slice(0, 4).join(' / ')}`);
      if (await overflow(page) > 1) err(`${type}: 入力の画面が横にはみ出している`);

      // 印刷（書類として）：書いた値がすべて出る・390px で横にはみ出さない
      const pr = await ctx.newPage();
      pr.on('pageerror', e => err(`${type} 印刷: ${e.message}`));
      await pr.goto(`${t.BASE}/exec?page=print&id=${encodeURIComponent(id)}&mode=sheet`);
      await pr.waitForSelector('#pages .sheet');
      await pr.waitForTimeout(300);
      const text = await pr.locator('#pages').innerText();
      const omit = (FIX.OMIT.letter[type]) || [];
      const missPr = FIX.coverage(text, type, vals, fields, { omit });
      if (missPr.length) err(`${type}: 印刷に出ていない値: ${missPr.slice(0, 4).join(' / ')}`);
      if (type === 'weekly' && !/11月30日（月）〜12月5日（土）/.test(text)) err('週案の印刷の期間がちがう');
      const ov = await overflow(pr);
      if (ov > 1) err(`${type}: 印刷画面が 390px で横にはみ出している（${ov}px）`);
      await t.shot(pr, `print_doc_${type}_sheet`);

      // 切り取って貼る：書式のどの項目も一覧にある。値のある項目だけチェックつき（日付・日時・月・選ぶ項目は、はじめはチェックなし）。切る枠に値が出る
      await pr.goto(`${t.BASE}/exec?page=print&id=${encodeURIComponent(id)}&mode=paste`);
      await pr.waitForSelector('#paste-list [data-ps]');
      const ps = await pr.evaluate(() => ({
        list: [...document.querySelectorAll('[data-ps]')].map(x => ({ k: x.dataset.ps, on: x.checked })),
        cuts: [...document.querySelectorAll('#pages .cut .fbox')].map(x => ({ k: x.dataset.k, n: x.textContent.trim().length })),
        content: R.content
      }));
      const TYPED = ['date', 'datetime', 'month', 'select'];
      const lack = fields.filter(f => !ps.list.some(x => x.k === f.key)).map(f => f.label);
      if (lack.length) err(`${type}: 切り貼りの一覧にない項目: ${lack.join('、')}`);
      const wantOn = fields.filter(f => TYPED.indexOf(f.type) < 0 && hasValue(ps.content[f.key])).map(f => f.key).sort();
      const isOn = ps.list.filter(x => x.on).map(x => x.k).sort();
      if (wantOn.join() !== isOn.join()) err(`${type}: 切り貼りのはじめのチェック: ${isOn.join(',')}（ほしいのは ${wantOn.join(',')}）`);
      if (ps.cuts.map(c => c.k).sort().join() !== isOn.join() || ps.cuts.some(c => !c.n)) err(`${type}: 切る枠に値が出ていない: ${JSON.stringify(ps.cuts)}`);
      if (type === 'incident') {
        const typed = ['occurredAt', 'place', 'category', 'level'].map(k => { const x = ps.list.find(y => y.k === k); return x ? (x.on ? 'on' : 'off') : 'none'; });
        if (typed.join() !== 'off,off,off,off') err('ヒヤリハットの切り貼りの一覧（日時・場所・種類・けがの程度）: ' + typed.join());
      }
      if (await overflow(pr) > 1) err(`${type}: 切り貼りの画面が横にはみ出している`);
      if (type === 'incident' || type === 'weekly') await t.shot(pr, `print_doc_${type}_paste`);

      // 用紙の枠に合わせて：値のある項目（3つまで）に枠をつけた書式（園の書式・ふだんは使わない）にすると、枠に値が出る。
      // 枠は、位置の調整と倍率の補正をかける入れ物（fit-layer）の中
      const fm = await page.evaluate(async ({ id, type }) => {
        const r = await call('records.get', { id });
        const has = (v) => Array.isArray(v) ? v.some(x => Object.keys(x || {}).some(k => k !== 'row' && String(x[k] == null ? '' : x[k]).trim())) : !!String(v == null ? '' : v).trim();
        const pick = r.template.fields.filter(f => has(r.content[f.key])).slice(0, 3);
        const tpl = await call('templates.save', { template: { docType: type, facilityId: r.facilityId, name: r.template.name + '（用紙の確かめ）', isDefault: false, fields: r.template.fields,
          print: { paper: 'A4', orientation: 'portrait', boxes: pick.map((f, i) => ({ field: f.key, x: 15, y: 20 + i * 70, w: 175, h: 60 })) } } });
        const saved = await call('records.save', { id, docType: type, templateId: tpl.id, baseVersion: r.version, content: r.content });
        return { n: pick.length, tpl: tpl.id, now: saved.templateId, conflict: !!saved.conflict, version: saved.version };
      }, { id, type });
      if (fm.conflict || fm.now !== fm.tpl) err(`${type}: 枠のある書式に変えられない: ${JSON.stringify(fm)}`);
      await pr.goto(`${t.BASE}/exec?page=print&id=${encodeURIComponent(id)}&mode=form`);
      await pr.waitForSelector('#pages .page');
      const layer = await pr.evaluate(() => { const l = document.querySelector('#pages .fit-layer'); return l ? { n: l.querySelectorAll('.fbox').length, empty: [...l.querySelectorAll('.fbox .tx')].filter(x => !x.textContent.trim()).length, tf: l.style.transform } : null; });
      if (!layer || layer.n !== fm.n || layer.empty || !/scale\(1\)/.test(layer.tf)) err(`${type}: 用紙の枠の印刷（枠 ${fm.n}）: ` + JSON.stringify(layer));
      if (type === 'diary') await t.shot(pr, 'print_doc_diary_form');
      await pr.close();
      // 確かめ用の書式は削除しておく（このあとに作る書類の書式にならないように。この記録は、削除した書式のまま開ける）
      await page.evaluate((tid) => call('templates.delete', { id: tid }), fm.tpl);
      // 版を合わせる（このあとの画面の確かめで、古い版から保存して別保存にならないように）
      await page.reload();
      await page.waitForSelector('#mk-fields .fbox');
      await t.waitIdle(page);
    }

    /* ---------- 2a. 長すぎる項目の知らせ（2万字から） ---------- */
    await t.nav(page, '/record/' + made.diary);
    await page.waitForSelector('[data-key="children"]');
    await page.fill('[data-key="children"]', 'あ'.repeat(20001));
    await page.waitForSelector('[data-fbox="children"] .flong');
    const longMsg = await page.locator('[data-fbox="children"] .flong').innerText();
    if (!/20,001字/.test(longMsg) || !/約4万5千字/.test(longMsg)) err('長い項目の知らせの文がちがう: ' + longMsg);
    await page.locator('[data-fbox="children"] .flong').scrollIntoViewIfNeeded();
    await t.shot(page, 'phone_long_field_warning');
    await page.fill('[data-key="children"]', '短くしました。');
    if (await page.locator('[data-fbox="children"] .flong').count()) err('短くしても長い項目の知らせが消えない');
    await page.evaluate(() => { S.dirty = false; });

    /* ---------- 2b. 前の版の「その他の書類」：件名がなくても赤い枠にしない ---------- */
    const old = await page.evaluate(async () => (await call('records.save', { docType: 'custom', facilityId: user().facilityId, content: { date: '2026-11-20', body: '前の版で作った書類（件名なし）' } })).id);
    await t.nav(page, '/record/' + old);
    await page.waitForSelector('[data-fbox="subject"]');
    const subj = await page.evaluate(() => { const b = document.querySelector('[data-fbox="subject"]'); return { missing: b.classList.contains('missing'), note: (b.querySelector('.fnote.soft') || {}).textContent || '', ph: b.querySelector('input').placeholder }; });
    if (subj.missing || !/件名を書いておくと、一覧で見つけやすくなります/.test(subj.note) || !/11\/20/.test(subj.note) || !/一覧のタイトル/.test(subj.ph)) err('前の版の書類の件名の出し方: ' + JSON.stringify(subj));
    await page.locator('[data-fbox="subject"]').scrollIntoViewIfNeeded();
    await t.shot(page, 'phone_custom_subject_gentle');

    /* ---------- 2c. 印刷のメニュー：保護者向けは「園の控え」、確認した版があれば「確認した版を印刷（版N）」 ---------- */
    await t.nav(page, '/record/' + made.notice);
    await page.waitForSelector('#ac-print');
    // 下書き（確認印がない）：園の控えは「まだ確認の前」と分かる名前（確認印つきの控えと取りちがえないように）
    await page.click('#ac-print');
    await page.waitForSelector('.modal [data-mode="archive"]');
    const draftMenu = await page.locator('.modal').innerText();
    if (!/園の控えを印刷（まだ確認の前）/.test(draftMenu) || /確認印つき/.test(draftMenu)) err('下書きの印刷のメニューに「確認印つき」が出ている: ' + draftMenu.slice(0, 200));
    await t.shot(page, 'phone_print_menu_parents_draft');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    // 確認した版（WS-A の records.get の previous）と確認印（stamps.final）があるときのメニュー
    await page.evaluate(() => { E.rec.previous = { version: 2, at: '2026-12-01 15:10', by: '園長 花子', stage: '' }; E.rec.stamps = Object.assign({}, E.rec.stamps || {}, { final: true }); });
    await page.click('#ac-print');
    await page.waitForSelector('.modal [data-mode="archive"]');
    const menu = await page.locator('.modal').innerText();
    if (!/園の控えを印刷（確認印つき）/.test(menu) || !/確認した版を印刷（版2）/.test(menu) || !/ブラウザのメニューからではなく/.test(menu)) err('印刷のメニューが足りない: ' + menu.slice(0, 200));
    const urls = await page.evaluate(() => [Editor.printUrl('archive'), Editor.printUrl('sheet', 2)]);
    if (!/[?&]page=print&id=[^&]+&mode=archive$/.test(urls[0]) || !/&mode=sheet&version=2$/.test(urls[1])) err('印刷の URL がちがう: ' + urls.join(' '));
    await t.shot(page, 'phone_print_menu_parents');
    await page.keyboard.press('Escape');
    await ctx.close();
  }

  /* ---------- 1b. 提出 → 確認（2段の書類は計画と振り返り）→ 確認印と確認コード・透かし（WS-E × WS-A。spec 6.5・6.4.9） ----------
     主任が作った9種類を、主任が提出し、園長が画面で確認する（作った人は確認できない）。確認の前の印刷は「確認前」の透かし、
     確認のあとは園の中の書類に確認コード、保護者向けの手紙（保護者への連絡・園だより）は書類として印刷しても確認コード・確認印なし
     （「園の控え」には出る） */
  {
    const L = await t.open('leader', phone);
    const D = await t.open('director', t.devices['iPad (gen 7)']);
    const printText = async (ctx, id, mode) => {
      const pr = await ctx.newPage();
      pr.on('pageerror', e => err(`${id} 印刷: ${e.message}`));
      await pr.goto(`${t.BASE}/exec?page=print&id=${encodeURIComponent(id)}&mode=${mode}`);
      await pr.waitForSelector('#pages .sheet, #pages .page', { timeout: 10000 }).catch(() => null);
      await pr.waitForTimeout(250);
      const out = await pr.evaluate(() => ({ text: document.body.innerText, wm: (document.querySelector('.wm') || {}).textContent || '', ov: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
      return { pr, out };
    };
    const submitUi = async (id, type, review) => {
      await t.nav(L.page, '/record/' + id);
      const b = await L.page.waitForSelector('#ac-submit', { timeout: 8000 }).catch(() => null);
      if (!b) { err(`${type}: 主任の画面に「${review ? '振り返りを提出' : '提出する'}」がない`); return false; }
      await b.click();
      await t.waitIdle(L.page);
      // 提出の前の確かめ（WS-A）：AIの下書きの「AIからの確認」は「確かめた」を押してから出し直す（要確認・必須が残っていればまちがい）
      for (let i = 0; i < 6 && (await L.page.locator('.modal .gate-sheet').count()); i++) {
        const sheet = await L.page.locator('.modal .gate-sheet').innerText();
        const done = L.page.locator('.modal .gate-sheet [data-done]').first();
        if (/要確認|まだ書いていない/.test(sheet) || !(await done.count())) {
          err(`${type}: 提出の前の確かめに、直していない項目: ` + sheet.slice(0, 160));
          await L.page.keyboard.press('Escape');
          return false;
        }
        await done.click();
        await t.waitIdle(L.page);
        await L.page.waitForTimeout(200);
        await L.page.click('#ac-submit');
        await t.waitIdle(L.page);
      }
      if (await L.page.locator('.modal .gate-sheet').count()) { err(`${type}: 確かめたのに提出できない`); return false; }
      // はじめての提出のお祝い（「とじる」で閉じる）
      const cel = await L.page.waitForSelector('.celebrate[role="dialog"]', { timeout: 1500 }).catch(() => null);
      if (cel) { await L.page.click('.celebrate button:has-text("とじる")'); await L.page.waitForSelector('.celebrate', { state: 'detached', timeout: 3000 }).catch(() => null); }
      return true;
    };
    const approveUi = async (id, type) => {
      await t.nav(D.page, '/record/' + id);
      const b = await D.page.waitForSelector('#ac-approve', { timeout: 8000 }).catch(() => null);
      if (!b) { err(`${type}: 園長の画面に「確認する」がない`); return false; }
      await b.click();
      await D.page.waitForSelector('#ap-ok');
      if (await D.page.locator('#ap-ack').count()) await D.page.check('#ap-ack');
      await D.page.click('#ap-ok');
      await t.waitIdle(D.page);
      return true;
    };
    for (const type of TYPES) {
      const id = made[type];
      if (!id) continue;
      const parents = type === 'notice' || type === 'newsletter';
      const two = ['weekly', 'monthly', 'event'].indexOf(type) >= 0;
      if (!(await submitUi(id, type, false))) continue;
      let r = await L.page.evaluate((x) => call('records.get', { id: x }), id);
      if (['submitted', 'recheck'].indexOf(r.status) < 0) { err(`${type}: 提出しても確認待ちにならない（${r.status}）`); continue; }
      // 確認の前：透かし「確認前」・確認コードなし
      {
        const { pr, out } = await printText(L.ctx, id, 'sheet');
        if (out.wm.indexOf('確認前') < 0) err(`${type}: 確認の前の印刷に「確認前」の透かしがない（${out.wm}）`);
        if (/確認コード/.test(out.text)) err(`${type}: 確認の前の印刷に確認コード`);
        if (type === 'diary') await t.shot(pr, 'print_doc_diary_sheet_before_approval');
        await pr.close();
      }
      if (!(await approveUi(id, type))) continue;
      r = await D.page.evaluate((x) => call('records.get', { id: x }), id);
      // 計画と振り返りの書類：計画の確認のあと、主任が振り返りを提出 → 園長がもう一度確認
      if (two && r.status === 'approved' && r.stage === 'plan' && !(r.stamps && r.stamps.final)) {
        if (!r.stamps || !r.stamps.rows || !r.stamps.rows[0] || !r.stamps.rows[0].done) err(`${type}: 計画の確認印がない`);
        if (!(await submitUi(id, type, true))) continue;
        if (!(await approveUi(id, type))) continue;
        r = await D.page.evaluate((x) => call('records.get', { id: x }), id);
      }
      if (!(r.stamps && r.stamps.final)) { err(`${type}: 確認しても確認済みにならない（${r.status}・${r.stage}）`); continue; }
      if (type === 'weekly') await t.shot(D.page, 'tablet_doc_weekly_two_stages', { widths: [390, 360] });
      // 確認のあと：書類として印刷（保護者向けの手紙は確認コード・確認印なし）と園の控え（確認コード）
      {
        const { pr, out } = await printText(L.ctx, id, 'sheet');
        if (out.wm) err(`${type}: 確認済みの印刷に透かし（${out.wm}）`);
        if (out.ov > 1) err(`${type}: 確認済みの印刷が横にはみ出している（${out.ov}px）`);
        if (parents) {
          if (/確認コード/.test(out.text) || out.text.indexOf(r.stamps.code || 'なし') >= 0) err(`${type}: 保護者向けの手紙の印刷に確認コード`);
        } else if (!r.stamps.code || out.text.indexOf(r.stamps.code) < 0) err(`${type}: 確認済みの印刷に確認コード（${r.stamps.code}）がない`);
        if (type === 'diary' || type === 'notice') await t.shot(pr, `print_doc_${type}_sheet_final`);
        await pr.close();
      }
      if (parents) {
        const { pr, out } = await printText(L.ctx, id, 'archive');
        if (!r.stamps.code || out.text.indexOf(r.stamps.code) < 0) err(`${type}: 園の控えに確認コード（${r.stamps.code}）がない`);
        await pr.close();
      }
    }
    await L.ctx.close();
    await D.ctx.close();
  }

  /* ---------- 2d. 同じクラス・同じ日の日誌：2つ目は別保存（だれが作ったかと、見くらべる） ---------- */
  {
    const { ctx, page } = await t.open('staffAll', phone);
    const d = await page.evaluate(() => addDays(todayIso(), -2)); // お試しデータの R1（うさぎ組・2日前）と同じ日
    await page.evaluate(() => { S.query = { classId: (S.boot.classes.find(c => c.name === 'うさぎ組') || {}).id }; });
    await t.nav(page, '/make/diary');
    await page.waitForSelector('[data-key="date"]');
    const cls = await page.evaluate(() => className(E.classId));
    if (cls !== 'うさぎ組') err('クラスを指定して日誌を作れない: ' + cls);
    await fill(page, Object.assign({}, FIX.byType.diary, { date: d, individual: [] }));
    // 保存の前に「同じ日誌があります」（WS-D）。「別に新しく作る」を選ぶと、保存したときに別保存になる
    if (!(await skipFind(page, 5000))) err('同じ日の日誌があるのに「同じ日誌があります」が出ない');
    await page.click('#ac-save');
    await t.waitIdle(page);
    await page.waitForSelector('.modal .conflict-msg', { timeout: 5000 }).catch(() => {});
    const msg = await page.locator('.modal').innerText().catch(() => '');
    if (!/この日のうさぎ組の.*は、先生 一郎さんがもう作っていました/.test(msg) || !/別保存」にしました。見くらべて反映できます/.test(msg)) err('同じ日の書類の知らせがちがう: ' + msg.slice(0, 160));
    await t.shot(page, 'phone_sameday_copy');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    // 閉じたあとの見出し：別保存のわけは「同じ日の書類がもうあった」（開いたあとにほかの人が保存した、ではない。自分で2つ作ったときもあるので「ほかの人」とは言わない）
    const banner = await page.evaluate(() => { const n = [...document.querySelectorAll('.notice')].find(x => /別保存」です/.test(x.textContent)); return n ? { t: n.textContent, open: !!n.querySelector('#cf-open'), cmp: !!n.querySelector('#cf-cmp') } : null; });
    if (!banner || !/この日のうさぎ組の.*は、もう作られていたため、上書きせずに別に保存しました/.test(banner.t) || /先に保存していたため/.test(banner.t) || !banner.open || !banner.cmp) err('同じ日の別保存の見出し: ' + JSON.stringify(banner));
    await page.evaluate(() => window.scrollTo(0, 0));
    await t.shot(page, 'phone_sameday_copy_banner');

    // 別保存の日付を、まだ日誌のない日に直して保存：別保存ではなく、その日の日誌になる（見出しが消え、提出できる。spec 5.6）
    const copyId = await page.evaluate(() => E.rec.id);
    const free = await page.evaluate(() => addDays(todayIso(), -120));
    await page.fill('[data-key="date"]', free);
    await page.click('#ac-save');
    await t.waitIdle(page);
    const pm = await page.evaluate(() => ({ id: E.rec.id, copyOf: E.rec.conflictOf, toast: document.getElementById('toast').textContent, banner: [...document.querySelectorAll('.notice')].some(x => /別保存」です/.test(x.textContent)) }));
    if (pm.id !== copyId || pm.copyOf || pm.banner || !/別保存ではなく、.*うさぎ組の日誌になりました/.test(pm.toast)) err('別保存を空いている日に移したとき: ' + JSON.stringify(pm));
    await t.shot(page, 'phone_sameday_copy_moved_free');
    const sub = await page.evaluate(async (id) => { try { return (await call('records.status', { id, action: 'submit' })).status; } catch (e) { return 'ERR ' + (e.code || e.message); } }, copyId);
    if (sub !== 'submitted') err('空いている日に移した日誌を提出できない: ' + sub);

    // 日付を変えて、もう日誌のある日に移す保存：その日誌の別保存になり、開いていた日誌はそのまま
    const pair = await page.evaluate(async () => {
      const cls = (S.boot.classes.find(c => c.name === 'うさぎ組') || {}).id;
      const d1 = addDays(todayIso(), -60), d2 = addDays(todayIso(), -59);
      const a = await call('records.save', { docType: 'diary', facilityId: user().facilityId, classId: cls, content: { date: d1, activities: '60日前の日誌' } });
      const b = await call('records.save', { docType: 'diary', facilityId: user().facilityId, classId: cls, content: { date: d2, activities: '59日前の日誌' } });
      return { a: a.id, b: b.id, d1, aConflict: !!a.conflict, bConflict: !!b.conflict };
    });
    if (pair.aConflict || pair.bConflict) err('日付を移す確かめの日誌が作れない: ' + JSON.stringify(pair));
    await t.nav(page, '/record/' + pair.b);
    await page.waitForSelector('[data-key="date"]');
    await page.fill('[data-key="date"]', pair.d1);
    await page.click('#ac-save');
    await t.waitIdle(page);
    await page.waitForSelector('.modal .conflict-msg', { timeout: 5000 }).catch(() => {});
    const mv = await page.locator('.modal').innerText().catch(() => '');
    if (!/もう作っていました/.test(mv) || !/変えずにそのままです/.test(mv)) err('もう日誌のある日に移したときの知らせ: ' + mv.slice(0, 200));
    await t.shot(page, 'phone_move_to_taken_day');
    await page.keyboard.press('Escape');
    const kept = await page.evaluate(async (id) => (await call('records.get', { id })).date, pair.b);
    if (kept === pair.d1) err('開いていた日誌の日付が変わった（同じ日の日誌が2つ）');

    // 日付が空のまま保存：保存はできるが、長めの知らせで日付を選び直してもらう（日付の欄に印）
    await page.evaluate(() => { S.query = { classId: (S.boot.classes.find(c => c.name === 'うさぎ組') || {}).id }; });
    await t.nav(page, '/make/diary');
    await page.waitForSelector('[data-key="date"]');
    await skipFind(page);
    await page.fill('[data-key="activities"]', '日付を入れ忘れた日誌');
    await page.fill('[data-key="date"]', '');
    await page.click('#ac-save');
    await t.waitIdle(page);
    const dw = await page.evaluate(() => ({ id: E.rec && E.rec.id, toast: document.getElementById('toast').textContent, err: document.getElementById('toast').classList.contains('err'), mark: !!document.querySelector('[data-fbox="date"].missing') }));
    if (!dw.id || !/保存しました/.test(dw.toast) || !/「日付」が空です。カレンダーから選んで/.test(dw.toast) || !dw.err || !dw.mark) err('日付が空のときの知らせ: ' + JSON.stringify(dw));
    await t.shot(page, 'phone_diary_date_empty');
    await ctx.close();
  }

  /* ---------- 3. 共有の端末（うさぎ組の iPad）：記入者 ---------- */
  {
    const { ctx, page } = await t.open('ipadUsagi', phone);
    await t.nav(page, '/make/diary');
    await page.waitForSelector('[data-key="date"]');
    const today = await page.evaluate(() => todayIso());
    await fill(page, Object.assign({}, FIX.byType.diary, { date: today, individual: [] }));
    await skipFind(page);
    await page.click('#ac-save');
    await t.waitIdle(page);
    // 記入者を選んでいない → 保存しない。記入者の欄を出して知らせる（画面が共有と知らないときはサーバーの WRITER_REQUIRED から）
    await page.waitForSelector('#mk-writer-sel', { timeout: 5000 }).catch(() => {});
    const asked = await page.evaluate(() => ({ box: !!document.querySelector('[data-fbox="__writer"].missing'), saved: !!(E.rec && E.rec.id), toast: document.getElementById('toast').textContent }));
    if (!asked.box || asked.saved || !/記入者/.test(asked.toast)) err('共有の端末で記入者を聞かない: ' + JSON.stringify(asked));
    await t.shot(page, 'phone_shared_writer_required');
    await page.selectOption('#mk-writer-sel', '__other__');
    await page.fill('#mk-writer-name', '山田 花子');
    await page.click('#ac-save');
    await t.waitIdle(page);
    const w = await page.evaluate(() => ({ id: E.rec && E.rec.id, writer: E.rec && E.rec.writerName, sel: (document.querySelector('#mk-writer-sel') || {}).value }));
    if (!w.id || w.writer !== '山田 花子') err('記入者を選んでも保存できない: ' + JSON.stringify(w));
    // 同じ画面で続けて保存するときは、選んだ人のまま
    if (w.sel !== '山田 花子') err('保存のあとに記入者の選びが消えた: ' + JSON.stringify(w));
    await page.locator('[data-fbox="__writer"]').scrollIntoViewIfNeeded();
    await t.shot(page, 'phone_shared_writer_saved');
    const pr = await ctx.newPage();
    await pr.goto(`${t.BASE}/exec?page=print&id=${encodeURIComponent(w.id)}&mode=sheet`);
    await pr.waitForSelector('#pages .sheet');
    if (!/記入：山田 花子/.test(await pr.locator('#pages').innerText())) err('共有の端末の印刷に「記入：…」がない');
    await pr.close();
    // 開き直すと、記入者は選び直し（前の人の名前が残らない）。この端末で前に選んだ名前は、選ぶ欄に出る
    await page.evaluate(() => go('/', { force: true }));
    await page.waitForTimeout(300);
    await t.nav(page, '/record/' + w.id);
    await page.waitForSelector('#mk-fields .fbox');
    await page.click('#ac-save');
    await t.waitIdle(page);
    await page.waitForSelector('#mk-writer-sel', { timeout: 5000 }).catch(() => {});
    const again = await page.evaluate(() => ({ sel: (document.querySelector('#mk-writer-sel') || {}).value, opts: [...document.querySelectorAll('#mk-writer-sel option')].map(o => o.textContent) }));
    if (again.sel !== '' || again.opts.indexOf('山田 花子') < 0) err('開き直したときの記入者の欄: ' + JSON.stringify(again));
    await ctx.close();

    // はじめて使う端末（この端末で選んだ名前がない）：このアカウントで前に保存した記録の記入者が、選ぶ欄に出る
    const fresh = await t.open('ipadUsagi', phone);
    await t.nav(fresh.page, '/make/diary');
    await fresh.page.waitForSelector('#ac-save');
    await skipFind(fresh.page);
    // 記入者を選ばずに保存 → 記入者の欄が出る（何も保存しない）
    await fresh.page.click('#ac-save');
    await t.waitIdle(fresh.page);
    await fresh.page.waitForSelector('#mk-writer-sel', { timeout: 5000 }).catch(() => {});
    await fresh.page.waitForFunction(() => [...document.querySelectorAll('#mk-writer-sel option')].some(o => o.textContent === '山田 花子'), null, { timeout: 5000 }).catch(() => {});
    const opts = await fresh.page.evaluate(() => [...document.querySelectorAll('#mk-writer-sel option')].map(o => o.textContent));
    if (opts.indexOf('山田 花子') < 0) err('はじめて使う端末で、前の記入者が選べない: ' + opts.join('／'));
    await fresh.page.locator('[data-fbox="__writer"]').scrollIntoViewIfNeeded();
    await t.shot(fresh.page, 'phone_shared_writer_fresh_device');
    await fresh.ctx.close();
  }

  /* ---------- 4. 用紙合わせ（かんたん）と、位置合わせのテストの10cmの線 ---------- */
  {
    const { ctx, page } = await t.open('leader', { viewport: { width: 1100, height: 900 } });
    const tpl = await page.evaluate(async () => {
      const base = S.boot.builtins.find(b => b.docType === 'diary');
      return call('templates.save', { template: { docType: 'diary', facilityId: user().facilityId, name: 'りす組の日誌（用紙）', fields: base.fields,
        print: { paper: 'A4', orientation: 'portrait', boxes: [{ field: 'children', x: 20, y: 60, w: 120, h: 40 }, { field: 'activities', x: 20, y: 110, w: 120, h: 30 }] } } });
    });
    const pr = await ctx.newPage();
    pr.on('pageerror', e => err('位置合わせのテスト: ' + e.message));
    await pr.goto(`${t.BASE}/exec?page=print&template=${encodeURIComponent(tpl.id)}&mode=test`);
    await pr.waitForSelector('[data-ruler="h"]');
    const bars = await pr.evaluate(() => {
      const h = document.querySelector('[data-ruler="h"]').getBoundingClientRect(), v = document.querySelector('[data-ruler="v"]').getBoundingClientRect();
      return { h: h.width, v: v.height, cap: document.querySelector('.ruler-cap').textContent, center: !!document.querySelector('.cross.center') };
    });
    const want = 100 * MM;
    if (Math.abs(bars.h - want) > 0.5 || Math.abs(bars.v - want) > 0.5) err(`10cmの線が 100mm（${want.toFixed(2)}px）ではない: ${JSON.stringify(bars)}`);
    if (bars.cap !== 'ここが10cmになっていれば倍率100%' || !bars.center) err('10cmの線のことば・まん中の十字: ' + JSON.stringify(bars));
    await t.shot(pr, 'print_calibration_test_page');
    await pr.emulateMedia({ media: 'print' });
    const box = t.pdfMediaBox(await pr.pdf({ preferCSSPageSize: true }));
    if (!box.singleA4) err('位置合わせのテストが A4 1枚にならない: ' + JSON.stringify(box));
    await pr.close();

    // 書式の画面の「用紙合わせ（かんたん）」：10.3cm → 倍率が100%でない。9.96cm → 倍率の補正。ずれ 右へ1mm・上へ0.5mm → 位置の調整
    await t.nav(page, '/template/' + tpl.id);
    await page.click('[data-tab="print"]');
    await page.click('#pp-fit');
    await page.waitForSelector('.modal .calib-steps');
    await page.fill('#pf-cm', '10.3');
    await page.click('#pf-check');
    const bad = await page.locator('#pf-cm-res').innerText();
    if (!/倍率が100%になっていません。設定を直して、もう一度試し刷りしてください/.test(bad)) err('10cmでないときの知らせ: ' + bad);
    await page.click('#pf-save');
    await page.waitForTimeout(300);
    if (!(await page.locator('.modal .calib-steps').count())) err('倍率が100%でないのに保存してしまった');
    await page.fill('#pf-cm', '9.96');
    await page.click('#pf-check');
    const good = await page.locator('#pf-cm-res').innerText();
    if (!/100\.4%/.test(good)) err('倍率の補正の知らせ: ' + good);
    await page.fill('#pf-dx', '1');
    await page.fill('#pf-dy', '-0.5');
    await t.shot(page, 'pc_paper_fit');
    await page.click('#pf-save');
    await t.waitIdle(page);
    const saved = await page.evaluate(async (id) => (await call('templates.get', { id })).print, tpl.id);
    if (saved.scale !== 1.004 || saved.offsetX !== -1 || saved.offsetY !== 0.5) err('用紙合わせの保存: ' + JSON.stringify({ scale: saved.scale, ox: saved.offsetX, oy: saved.offsetY }));

    // この書式で作った日誌を「用紙の枠に合わせて」印刷すると、倍率と位置の調整がかかる
    const rid = await page.evaluate(async (tid) => {
      const r = await call('records.save', { docType: 'diary', facilityId: user().facilityId, classId: user().classIds[0], templateId: tid, content: { date: addDays(todayIso(), -10), activities: '用紙合わせの確かめ', children: '枠に入るか' } });
      return r.id;
    }, tpl.id);
    const pf = await ctx.newPage();
    pf.on('pageerror', e => err('用紙の枠の印刷: ' + e.message));
    await pf.goto(`${t.BASE}/exec?page=print&id=${encodeURIComponent(rid)}&mode=form`);
    await pf.waitForSelector('#pages .fit-layer .fbox');
    const m = await pf.evaluate(() => { const l = document.querySelector('#pages .fit-layer'); return { tf: getComputedStyle(l).transform, input: (document.getElementById('o-scale') || {}).value }; });
    const mt = /matrix\(([^)]+)\)/.exec(m.tf);
    const v = mt ? mt[1].split(',').map(Number) : [];
    if (!mt || Math.abs(v[0] - 1.004) > 1e-6 || Math.abs(v[3] - 1.004) > 1e-6 || Math.abs(v[4] + MM) > 0.05 || Math.abs(v[5] - 0.5 * MM) > 0.05) err('用紙の枠の印刷に倍率・位置の調整がかからない: ' + JSON.stringify(m));
    if (m.input !== '100.4') err('印刷画面の倍率の補正の表示: ' + m.input);
    await t.shot(pf, 'print_form_scaled');
    await pf.close();
    await ctx.close();
  }

  /* ---------- 6. 見直し1（G1）：書式を変えても表の文を落とさない・切り貼りの大きさ・透かしの紙の数・日曜はじまりの同じ週案 ---------- */
  {
    const { ctx, page } = await t.open('leader', phone);
    await t.nav(page, '/');
    // 準備：さくら保育園の会議・研修の書式（園の書式）で会議の記録を作り、書式から「担当」の列を消す
    const prep = await page.evaluate(async () => {
      const fid = user().facilityId;
      const base = S.boot.builtins.find(b => b.docType === 'minutes');
      const tpl = await call('templates.save', { template: { docType: 'minutes', facilityId: fid, name: '見直しの会議録', isDefault: false, fields: base.fields, print: base.print } });
      const r = await call('records.save', { docType: 'minutes', facilityId: fid, templateId: tpl.id, content: { date: '2026-11-20', kind: '職員会議', attendees: '全員', agenda: '発表会', summary: '話し合った', decisions: '決めた',
        todo: [{ task: '会場の飾りつけ', owner: 'ぱんだ組（要確認：人数）', due: '12/11' }, { task: 'プログラム印刷', owner: '主任', due: '12/9' }] } });
      const t2 = await call('templates.get', { id: tpl.id });
      t2.fields.find(f => f.key === 'todo').columns = t2.fields.find(f => f.key === 'todo').columns.filter(c => c.key !== 'owner');
      await call('templates.save', { template: t2 });
      return { id: r.id, tpl: tpl.id };
    });
    await t.nav(page, '/record/' + prep.id);
    await page.waitForSelector('#mk-fields .fbox');
    await t.waitIdle(page);
    const seen = await page.evaluate(() => ({
      th: [...document.querySelectorAll('[data-table="todo"] th')].map(x => x.textContent),
      cells: [...document.querySelectorAll('[data-table="todo"] td.tbl-orphan [data-otext]')].map(x => x.textContent),
      drop: !!document.querySelector('[data-dropcol="todo"]'),
      marks: (Review._marks || []).filter(m => m.kind === 'marker').map(m => m.label)
    }));
    if (!seen.th.some(x => /（今の書式にない列）担当/.test(x)) || seen.cells.join() !== 'ぱんだ組（要確認：人数）,主任') err('今の書式にない列が画面に出ない: ' + JSON.stringify(seen));
    if (!seen.drop) err('今の書式にない列に「消す」がない');
    if (!seen.marks.some(l => /今の書式にない/.test(l))) err('今の書式にない列の「要確認」を数えていない: ' + JSON.stringify(seen.marks));
    await page.locator('[data-table="todo"]').scrollIntoViewIfNeeded();
    await t.shot(page, 'phone_orphan_column');
    // 何も変えずに別の項目だけ直して保存しても、消した列の文は残る（画面が持って送る）
    await page.fill('[data-key="next"]', '12月の会議');
    await page.click('#ac-save');
    await t.waitIdle(page);
    const kept = await page.evaluate((id) => call('records.get', { id }).then(r => r.content.todo.map(x => x.owner || '')), prep.id);
    if (kept.join() !== 'ぱんだ組（要確認：人数）,主任') err('保存したら今の書式にない列の文が消えた: ' + kept.join());
    // 「消す」→ 確かめて消す → 保存 → 列がなくなり、要確認も数えない
    await page.click('[data-dropcol="todo"]');
    await page.waitForSelector('.modal');
    await page.locator('.modal .btn-danger, .modal .btn-primary').last().click();
    await page.waitForTimeout(300);
    await page.click('#ac-save');
    await t.waitIdle(page);
    const after = await page.evaluate((id) => call('records.get', { id }).then(r => ({ owner: r.content.todo.map(x => x.owner || '').join(), ok: r.readiness.ok })), prep.id);
    if (after.owner !== ',' || !after.ok) err('「消す」で今の書式にない列が消えない: ' + JSON.stringify(after));

    // 見直し2・G1：今の書式にない列（担当）の文がある行を × で消して保存しても、その行が空の行として戻らない
    // （画面は残す行ごとに、今の書式にない列も '' で送る。前は送らなかったので、サーバーが消した行の担当を足し戻していた）
    const p3 = await page.evaluate(async () => {
      const fid = user().facilityId;
      const base = S.boot.builtins.find(b => b.docType === 'minutes');
      const tpl = await call('templates.save', { template: { docType: 'minutes', facilityId: fid, name: '行を消す会議録', isDefault: false, fields: base.fields, print: base.print } });
      const r = await call('records.save', { docType: 'minutes', facilityId: fid, templateId: tpl.id, content: { date: '2026-11-23', kind: '職員会議', attendees: '全員', agenda: '発表会', summary: '話し合った', decisions: '決めた',
        todo: [{ task: '会場の飾りつけ', owner: 'ぱんだ組', due: '12/11' }, { task: 'プログラム印刷', due: '12/9' }] } });
      const t2 = await call('templates.get', { id: tpl.id });
      t2.fields.find(f => f.key === 'todo').columns = t2.fields.find(f => f.key === 'todo').columns.filter(c => c.key !== 'owner');
      await call('templates.save', { template: t2 });
      return r.id;
    });
    await t.nav(page, '/record/' + p3);
    await page.waitForSelector('[data-delrow="todo:0"]');
    await t.waitIdle(page);
    await page.fill('[data-key="next"]', '12月の会議');
    await page.click('#ac-save');
    await t.waitIdle(page);
    await page.click('[data-delrow="todo:0"]');
    await page.waitForTimeout(300);
    await page.click('#ac-save');
    await t.waitIdle(page);
    const del = await page.evaluate((id) => call('records.get', { id }).then(r => r.content.todo), p3);
    if (del.length !== 1 || del[0].task !== 'プログラム印刷' || del.some(x => /ぱんだ組/.test(x.owner || ''))) err('今の書式にない列の文がある行を消したのに、保存で戻った: ' + JSON.stringify(del));
    await t.nav(page, '/record/' + p3);
    await page.waitForSelector('[data-table="todo"]');
    await t.waitIdle(page);
    const rowsBack = await page.evaluate(() => [...document.querySelectorAll('[data-table="todo"] tbody tr')].map(tr => [...tr.querySelectorAll('textarea, [data-otext]')].map(x => x.value !== undefined ? x.value : x.textContent).join('|')));
    if (rowsBack.length !== 1 || /ぱんだ組/.test(rowsBack.join())) err('消した行が開き直すと出る: ' + JSON.stringify(rowsBack));

    // 見直し2・G1：書式から外した項目に「要確認」が残ったまま提出 → 確かめのシートは「ここでは直せません。消すか、いまは分からない」。
    // 「中身を見る」でその枠へ移って光る（前は何も起きなかった）。シートの「この項目を消す」で消して、そのまま提出できる
    const p4 = await page.evaluate(async () => {
      const fid = user().facilityId;
      const base = S.boot.builtins.find(b => b.docType === 'minutes');
      const tpl = await call('templates.save', { template: { docType: 'minutes', facilityId: fid, name: '持ち物の会議録', isDefault: false, fields: base.fields.concat([{ key: 'bring', label: 'あすの持ち物', type: 'textarea' }]), print: base.print } });
      const r = await call('records.save', { docType: 'minutes', facilityId: fid, templateId: tpl.id, content: { date: '2026-11-24', kind: '職員会議', attendees: '全員', agenda: '水あそび', summary: '話し合った', decisions: '決めた', bring: 'あすの持ち物（要確認：水着かタオルか）' } });
      const t2 = await call('templates.get', { id: tpl.id });
      t2.fields = t2.fields.filter(f => f.key !== 'bring');
      await call('templates.save', { template: t2 });
      return r.id;
    });
    await t.nav(page, '/record/' + p4);
    await page.waitForSelector('.rv-orphan[data-ofield="bring"]');
    await t.waitIdle(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.click('#ac-submit');
    await t.waitIdle(page);
    await page.waitForSelector('.modal .gate-sheet', { timeout: 8000 });
    const gs = await page.locator('.modal .gate-sheet').innerText();
    if (!/『（今の書式にない項目）あすの持ち物』に「要確認」が残っています/.test(gs) || !/ここでは直せません/.test(gs) || /確かめて、文を直してください/.test(gs)) err('今の書式にない項目の確かめの文がちがう: ' + gs.slice(0, 200));
    if (!(await page.locator('.modal .gate-sheet [data-drop]').count()) || !/この項目を消す/.test(await page.locator('.modal .gate-sheet [data-drop]').innerText())) err('確かめのシートに「この項目を消す」がない');
    await t.shot(page, 'phone_gate_orphan', { widths: [390, 360] });
    await page.click('.modal .gate-sheet [data-go]');
    await page.waitForTimeout(500);
    const went = await page.evaluate(() => {
      const ob = document.querySelector('.rv-orphan[data-ofield="bring"]');
      const b = ob ? ob.getBoundingClientRect() : null;
      return { modal: !!document.querySelector('.modal .gate-sheet'), inView: !!b && b.top < innerHeight && b.bottom > 0, flash: !!ob && ob.classList.contains('rv-flash'), active: document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.dropfield || '' : '' };
    });
    if (went.modal || !went.inView || !went.flash) err('確かめのシートの「中身を見る」で、今の書式にない項目へ移らない: ' + JSON.stringify(went));
    await t.shot(page, 'phone_gate_orphan_went', { widths: [390, 360] });
    await page.click('#ac-submit');
    await t.waitIdle(page);
    await page.waitForSelector('.modal .gate-sheet [data-drop]', { timeout: 8000 });
    await page.click('.modal .gate-sheet [data-drop]');
    await page.waitForSelector('.modal:has-text("を消しますか")');
    await page.locator('.modal .btn-danger, .modal .btn-primary').last().click();
    await page.waitForTimeout(300);
    if (await page.locator('.rv-orphan[data-ofield="bring"]').count()) err('確かめのシートの「この項目を消す」で、画面から消えない');
    await page.click('#ac-submit');
    await t.waitIdle(page);
    await page.waitForSelector('.celebrate[role="dialog"]', { timeout: 8000 }).catch(() => null);
    if (await page.locator('.celebrate button:has-text("とじる")').count()) await page.click('.celebrate button:has-text("とじる")');
    const sub = await page.evaluate((id) => call('records.get', { id }).then(r => ({ st: r.status, bring: r.content.bring === undefined ? '' : r.content.bring })), p4);
    if (sub.st !== 'submitted' || sub.bring) err('シートで消したあとに提出できない: ' + JSON.stringify(sub));

    // 見直し2・G1：計画を確認したあとに書式に足した行（日）は、確認した計画にない行。振り返りの欄を書けなくして、わけを出す
    // （前は書けて、保存すると「振り返りはそのまま書けます」の PLAN_LOCKED で断られた）
    const p5 = await page.evaluate(async () => {
      const fid = user().facilityId;
      const base = S.boot.builtins.find(b => b.docType === 'weekly');
      const fields = JSON.parse(JSON.stringify(base.fields));
      fields.find(f => f.key === 'days').rows = ['月', '火', '水', '木', '金', '土'];
      const tpl = await call('templates.save', { template: { docType: 'weekly', facilityId: fid, name: '日曜を足す週案', isDefault: false, fields, print: base.print } });
      const cls = (S.boot.classes.find(c => c.name === 'ぱんだ組') || {}).id;
      const days = ['月', '火', '水', '木', '金', '土'].map(r => ({ row: r, activity: r + '曜：劇', note: '準備', actual: '' }));
      const r = await call('records.save', { docType: 'weekly', facilityId: fid, classId: cls, templateId: tpl.id, submit: true,
        content: { weekStart: '2027-03-01', aim: 'ねらい', contents: '内容', environment: '環境', support: '援助', expected: '姿', family: '連携', days, reflection: '' } });
      return { id: r.id, tpl: tpl.id, st: r.status };
    });
    if (p5.st !== 'submitted') err('日曜を足す週案が提出されない: ' + p5.st);
    const D = await t.open('director', phone);
    const ap = await D.page.evaluate((id) => call('records.get', { id }).then(r => call('records.status', { id, action: 'approve', version: r.version })), p5.id).catch(e => ({ error: String(e && e.message || e) }));
    await D.ctx.close();
    if (ap.error) err('日曜を足す週案の計画を確認できない: ' + ap.error);
    await page.evaluate(async (tid) => {
      const t2 = await call('templates.get', { id: tid });
      t2.fields.find(f => f.key === 'days').rows = ['月', '火', '水', '木', '金', '土', '日'];
      await call('templates.save', { template: t2 });
    }, p5.tpl);
    await t.nav(page, '/record/' + p5.id);
    await page.waitForSelector('[data-fbox="days"]');
    await t.waitIdle(page);
    const np = await page.evaluate(() => {
      const fb = document.querySelector('[data-fbox="days"]');
      const rows = [...fb.querySelectorAll('tbody tr')].map(tr => ({ h: (tr.querySelector('.rowh') || {}).textContent || '', off: tr.classList.contains('rv-notplan'), actual: !!tr.querySelector('[data-col="actual"]:disabled') }));
      return { rows, hint: (fb.querySelector('.rv-notplan-hint') || {}).textContent || '', planRows: (E.rec.planRows || {}).days || null };
    });
    const npSun = np.rows.find(x => x.h === '日');
    const npMon = np.rows.find(x => x.h === '月');
    if (!npSun || !npSun.off || !npSun.actual || !npMon || npMon.off || npMon.actual) err('確認した計画にない行（日）の振り返りの欄が書ける、またはほかの行が書けない: ' + JSON.stringify(np.rows));
    if (!/「日」の行は、確認した計画にありません/.test(np.hint) || !/計画を直/.test(np.hint)) err('確認した計画にない行のわけが出ない: ' + np.hint);
    await page.locator('[data-fbox="days"] .rv-notplan-hint').scrollIntoViewIfNeeded().catch(() => {});
    await t.shot(page, 'phone_weekly_row_not_in_plan', { widths: [390, 360] });
    // 見直し3・G1：振り返りで「AIで下書きを作る」を押しても、計画の鍵は外れない（ねらい・活動は書けないまま・「計画（確認済み）」の札と説明もそのまま）。
    // 確認した計画にない行（日）の振り返りの欄には、AIの答えを入れない（前は画面を描き直したときに鍵が外れ、AIが「日」の実際を書いて保存で PLAN_ROW になった）
    const lockOf = () => page.evaluate(() => {
      const fb = document.querySelector('[data-fbox="days"]');
      const row = h => [...fb.querySelectorAll('tbody tr')].find(tr => ((tr.querySelector('.rowh') || {}).textContent || '') === h);
      const cell = (h, c) => { const x = row(h) && row(h).querySelector(`[data-col="${c}"]`); return x ? { dis: x.disabled, v: x.value } : null; };
      return { aim: !!(document.querySelector('[data-key="aim"]') || {}).disabled, chips: document.querySelectorAll('#mk-fields .rv-lockchip').length,
        hints: document.querySelectorAll('#mk-fields .rv-hint').length, notplanHint: !!fb.querySelector('.rv-notplan-hint'),
        monAct: cell('月', 'activity'), mon: cell('月', 'actual'), sun: cell('日', 'actual'), sunOff: !!(row('日') && row('日').classList.contains('rv-notplan')) };
    });
    const lk0 = await lockOf();
    if (!(await page.locator('#mk-input').isVisible())) await page.click('.ai-more > summary');
    await page.fill('#mk-input', '月曜は雨で室内あそびにした。日曜は合同で絵本を読んだ。');
    await page.click('#mk-draft');
    await t.waitIdle(page);
    await page.waitForSelector('.filled-ai', { timeout: 8000 }).catch(() => err('計画が確認済みの週案で、AIの下書きが入らない'));
    await page.waitForTimeout(300);
    const lk1 = await lockOf();
    if (!lk1.aim || !lk1.monAct || !lk1.monAct.dis) err('AIの下書きを入れたら、計画の項目（ねらい・活動・行事）が書けるようになった: ' + JSON.stringify(lk1));
    if (lk1.chips !== lk0.chips || lk1.chips < 1 || lk1.hints !== lk0.hints || !lk1.notplanHint) err('AIの下書きを入れたら「計画（確認済み）」の札・説明が消えた（または増えた）: ' + JSON.stringify({ lk0, lk1 }));
    if (!lk1.sun || !lk1.sun.dis || lk1.sun.v || !lk1.sunOff) err('確認した計画にない行（日）の振り返りの欄に、AIの答えが入った・書けるようになった: ' + JSON.stringify(lk1.sun));
    if (!lk1.mon || lk1.mon.dis || !lk1.mon.v) err('計画にある行（月）の「実際・変更」にAIの答えが入らない: ' + JSON.stringify(lk1.mon));
    await page.locator('[data-fbox="days"]').scrollIntoViewIfNeeded().catch(() => {});
    await t.shot(page, 'phone_weekly_ai_review_locked', { widths: [390, 360] });
    await page.click('#ac-save');
    await t.waitIdle(page);
    await page.waitForTimeout(300);
    const sv = await page.evaluate((id) => call('records.get', { id }).then(r => ({ v: r.version, stage: r.stage, plan: !!((r.stamps.rows || [])[0] || {}).done, refl: r.content.reflection || '',
      mon: (r.content.days.find(d => d.row === '月') || {}).actual || '', sun: (r.content.days.find(d => d.row === '日') || {}).actual || '' })), p5.id);
    if (sv.stage !== 'review' || !sv.plan || !sv.refl || !sv.mon || sv.sun) err('AIの下書きを入れた振り返りが保存されない、または計画の確認印が外れた: ' + JSON.stringify(sv));
    if (await page.locator('.modal .reopen-sheet').count()) err('AIの下書きを入れて保存したら、計画を直す理由を聞かれた');

    // 開いているあいだに、書式からその項目が外された（見直し1・G4）：書いた文は消えずに「今の書式にない項目」（外した項目の名前）に残り、保存のあとに知らせる
    const p2 = await page.evaluate(async () => {
      const fid = user().facilityId;
      const base = S.boot.builtins.find(b => b.docType === 'minutes');
      const tpl = await call('templates.save', { template: { docType: 'minutes', facilityId: fid, name: '項目を外す会議録', isDefault: false, fields: base.fields.concat([{ key: 'g4note', label: 'ふりかえりメモ', type: 'textarea' }]), print: base.print } });
      const r = await call('records.save', { docType: 'minutes', facilityId: fid, templateId: tpl.id, content: { date: '2026-11-21', kind: '職員会議', attendees: '全員', agenda: '書式', summary: '話し合った', decisions: '決めた' } });
      return { id: r.id, tpl: tpl.id };
    });
    await t.nav(page, '/record/' + p2.id);
    await page.waitForSelector('[data-key="g4note"]');
    await page.fill('[data-key="g4note"]', '次は時間を決めて始める（書式から外される項目に書いた文）');
    await page.evaluate(async (tid) => {
      const t2 = await call('templates.get', { id: tid });
      t2.fields = t2.fields.filter(f => f.key !== 'g4note');
      await call('templates.save', { template: t2 });
    }, p2.tpl);
    await page.click('#ac-save');
    await t.waitIdle(page);
    await page.waitForSelector('.modal:has-text("書式が変わっていました")', { timeout: 8000 }).catch(() => null);
    const tm = (await page.locator('.modal:has-text("書式が変わっていました")').count()) ? await page.locator('.modal:has-text("書式が変わっていました")').innerText() : '';
    if (!/「ふりかえりメモ」が外されました/.test(tm) || !/書いた文は消えていません/.test(tm)) err('書式から項目が外されたことを、保存のあとに知らせない: ' + tm.slice(0, 160));
    await t.shot(page, 'phone_template_field_removed', { widths: [390, 360] });
    await page.locator('.modal:has-text("書式が変わっていました") button').last().click();
    const kept2 = await page.evaluate((id) => call('records.get', { id }).then(r => ({ v: r.content.g4note || '', o: (r.orphans || []).map(f => f.label) })), p2.id);
    if (!/時間を決めて始める/.test(kept2.v)) err('書式から外された項目に書いた文が、保存で消えた');
    if (!kept2.o.some(l => l === '（今の書式にない項目）ふりかえりメモ')) err('今の書式にない項目が、外した項目の名前で出ない: ' + JSON.stringify(kept2.o));
    if (!(await page.locator('.rv-orphan[data-ofield="g4note"]').count())) err('書式から外された項目の文が、画面の「今の書式にない項目」に出ない');

    // 切り貼りの「この大きさを書式に保存」：用紙の枠はふえない
    const box = await page.evaluate(async () => {
      const fid = user().facilityId;
      const base = S.boot.builtins.find(b => b.docType === 'weekly');
      const tpl = await call('templates.save', { template: { docType: 'weekly', facilityId: fid, name: '見直しの週案', isDefault: false, fields: base.fields,
        print: { paper: 'A4', orientation: 'landscape', boxes: [{ field: 'aim', x: 30, y: 30, w: 120, h: 20 }] } } });
      const cls = (S.boot.classes.find(c => c.name === 'ぱんだ組') || {}).id;
      const r = await call('records.save', { docType: 'weekly', facilityId: fid, classId: cls, templateId: tpl.id, content: { weekStart: '2027-02-01', aim: 'ねらい', expected: '予想される姿', family: '家庭との連携' } });
      return { id: r.id, tpl: tpl.id };
    });
    const pr = await ctx.newPage();
    pr.on('pageerror', e => err('切り貼り: ' + e.message));
    await pr.goto(`${t.BASE}/exec?page=print&id=${encodeURIComponent(box.id)}&mode=paste`);
    await pr.waitForSelector('#o-savesize');
    await pr.click('#o-savesize');
    await pr.waitForFunction(() => /保存しました/.test((document.getElementById('o-savesize') || {}).textContent || ''), null, { timeout: 8000 }).catch(() => {});
    const tb = await page.evaluate((id) => call('templates.get', { id }).then(x => ({ boxes: x.print.boxes.map(b => b.field), paste: Object.keys(x.print.paste || {}) })), box.tpl);
    if (tb.boxes.join() !== 'aim' || tb.paste.indexOf('expected') < 0) err('切り貼りの大きさの保存で用紙の枠が変わった: ' + JSON.stringify(tb));
    // 下書きを「用紙の枠に合わせて」「切り取って貼る」で印刷しても、透かしだけの紙がふえない
    for (const mode of ['form', 'paste']) {
      await pr.goto(`${t.BASE}/exec?page=print&id=${encodeURIComponent(box.id)}&mode=${mode}`);
      await pr.waitForSelector('#pages .page');
      await pr.waitForTimeout(300);
      await pr.emulateMedia({ media: 'print' });
      const pages = t.pdfMediaBox(await pr.pdf({ preferCSSPageSize: true })).pages;
      await pr.emulateMedia({ media: 'screen' });
      const want = await pr.evaluate(() => document.querySelectorAll('#pages .page').length);
      if (pages !== want) err(`下書きの「${mode}」の印刷が ${pages} 枚（紙は ${want} 枚。透かしだけの紙がふえた）`);
    }
    await pr.close();

    // 日曜はじまりの週案簿（いつもの書式ではない）：同じ週の週案があれば、作るときに知らせる
    const sun = await page.evaluate(async () => {
      const fid = user().facilityId;
      const base = S.boot.builtins.find(b => b.docType === 'weekly');
      const fields = JSON.parse(JSON.stringify(base.fields));
      fields.find(f => f.key === 'days').rows = ['日', '月', '火', '水', '木', '金', '土'];
      const tpl = await call('templates.save', { template: { docType: 'weekly', facilityId: fid, name: '日曜はじまりの週案', isDefault: false, fields, print: base.print } });
      const cls = (S.boot.classes.find(c => c.name === 'ぱんだ組') || {}).id;
      await call('records.save', { docType: 'weekly', facilityId: fid, classId: cls, templateId: tpl.id, content: { weekStart: '2027-03-07', aim: 'ねらい' } });
      await refreshTemplates();
      return { tpl: tpl.id, cls };
    });
    await page.evaluate((s) => { S.query = { classId: s.cls, templateId: s.tpl }; go('/make/weekly', { force: true }); }, sun);
    await page.waitForSelector('[data-key="weekStart"]');
    await skipFind(page, 600);
    await page.fill('[data-key="weekStart"]', '2027-03-07');
    await page.locator('[data-key="weekStart"]').dispatchEvent('change');
    const asked = await page.waitForSelector('.modal [data-find="new"]', { timeout: 5000 }).then(() => true).catch(() => false);
    if (!asked) err('日曜はじまりの週案簿で、同じ週の週案があるのに知らせない');
    await t.shot(page, 'phone_weekly_sunday_find');
    await ctx.close();
  }

  /* ---------- 5. 部品（js_review・js_input）が欠けていても「下書き保存」はできる ---------- */
  {
    const c = await t.browser.newContext(Object.assign({ locale: 'ja-JP', timezoneId: 'Asia/Tokyo' }, phone));
    await c.addCookies([{ name: 'as', value: encodeURIComponent(t.U.staffAll), url: t.BASE }]);
    await c.route(/\/exec(\?.*)?$/, async r => {
      const res = await r.fetch();
      const body = (await res.text())
        // 貼り付けのまちがいで、ほかのファイルと同じ名前ができた（読み込めない）js_review と js_input
        .replace('/* ===== 書類の確認：見出し', 'const S = 1;\n/* ===== 書類の確認：見出し')
        .replace('/* ===== 入力：ファイル', 'const S = 2;\n/* ===== 入力：ファイル');
      await r.fulfill({ response: res, body });
    });
    const pg = await c.newPage();
    await pg.goto(`${t.BASE}/exec`);
    await pg.waitForTimeout(1200);
    const miss = await pg.evaluate(() => App.missingParts());
    if (miss.indexOf('js_review') < 0 || miss.indexOf('js_input') < 0) err('部品をこわせていない: ' + miss.join(','));
    await pg.keyboard.press('Escape');
    await pg.evaluate(() => { S.query = { classId: (S.boot.classes.find(c => c.name === 'ぱんだ組') || {}).id }; go('/make/diary', { force: true }); });
    await pg.waitForSelector('#ac-save', { timeout: 8000 });
    await skipFind(pg);
    await pg.fill('[data-key="activities"]', '部品が欠けていても保存できるかの確かめ');
    await pg.click('#ac-save');
    await pg.waitForFunction(() => document.getElementById('overlay').hidden, null, { timeout: 20000 });
    await pg.waitForTimeout(300);
    const r = await pg.evaluate(() => ({ id: E.rec && E.rec.id, toast: document.getElementById('toast').textContent }));
    if (!r.id || !/保存しました/.test(r.toast)) err('部品が欠けると下書き保存ができない: ' + JSON.stringify(r));
    await c.close();
  }

  /* ---------- 6. 標準の書式（builtin）で書いているあいだに、主任が園で初めての書式を、標準の項目を外して作った（見直し2・G4） ----------
   * 書いた文は「今の書式にない項目」に残り、「消えていません」は本当のときだけ。記録に入らなかった文（サーバーが捨てた答えのまね）は、
   * そう言って、文をコピーでき、「話した内容・メモ」に移してこの端末に残す */
  {
    const apiAs = async (who, action, payload) => {
      const r = await fetch(`${t.BASE}/__run?__as=${encodeURIComponent(t.U[who])}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fn: 'api', args: [action, payload] }) });
      const j = await r.json();
      const o = typeof j.result === 'string' ? JSON.parse(j.result) : j.result;
      if (!o || !o.ok) throw new Error(action + ': ' + JSON.stringify(o || j).slice(0, 200));
      return o.data;
    };
    // 法人の標準の日誌の書式が消されている（本部が書式を片づけた）
    for (const x of await apiAs('admin', 'templates.list', { docType: 'diary' })) {
      if (String(x.id).indexOf('builtin-') !== 0) await apiAs('admin', 'templates.delete', { id: x.id });
    }
    const AIM = '友だちと一緒に遊ぶ楽しさを味わう（はなちゃん・そうくんの関わりを見る）';
    const CONTACT = 'はなちゃん：午睡前に必ず水分。お迎えは祖母（14:30）';
    const { ctx, page } = await t.open('staff', phone);
    await page.evaluate(() => { go('/make/diary', { force: true }); });
    await page.waitForSelector('#mk-fields [data-key="aim"]', { timeout: 15000 });
    await t.waitIdle(page);
    await skipFind(page, 1500);
    const tid = await page.evaluate(() => E.templateId);
    if (tid !== 'builtin-diary') err('標準の書式で開いていない（準備がちがう）: ' + tid);
    // ほかの日誌のない日（同じ日の日誌の別保存にしない）
    await page.fill('#mk-fields [data-key="date"]', '2027-01-12');
    await skipFind(page, 800);
    await page.fill('#mk-fields [data-key="activities"]', '園庭で砂遊び');
    await page.fill('#mk-fields [data-key="aim"]', AIM);
    const info = await page.evaluate(() => ({ fid: E.facilityId, base: S.boot.builtins.find(b => b.docType === 'diary') }));
    const ft = await apiAs('leader', 'templates.save', { template: { docType: 'diary', facilityId: info.fid, name: 'さくらの日誌', isDefault: true, fields: info.base.fields.filter(x => x.key !== 'aim'), print: info.base.print } });
    await page.click('#ac-save');
    await t.waitIdle(page);
    const dlg = '.modal:has-text("書式が変わっていました")';
    await page.waitForSelector(dlg, { timeout: 8000 }).catch(() => null);
    const m1 = (await page.locator(dlg).count()) ? await page.locator(dlg).innerText() : '';
    if (!/「今日のねらい」が外されました/.test(m1) || !/書いた文は消えていません/.test(m1) || /記録に入りませんでした/.test(m1)) err('標準の書式から園の書式になって外された項目を、保存のあとに正しく知らせない: ' + m1.slice(0, 200));
    const k1 = await page.evaluate(() => call('records.get', { id: E.rec.id }).then(r => ({ aim: r.content.aim || '', o: (r.orphans || []).map(f => f.label), tpl: r.template.id })));
    if (k1.aim !== AIM) err('標準の書式で書いていた「今日のねらい」の文が、園で初めての書式ができたあとの保存で消えた: ' + JSON.stringify(k1));
    if (!k1.o.some(l => l === '（今の書式にない項目）今日のねらい')) err('消えずに残った文が「（今の書式にない項目）今日のねらい」として出ない: ' + JSON.stringify(k1.o));
    if (k1.tpl !== ft.id || (await page.evaluate(() => E.templateId)) !== ft.id) err('保存のあと、画面の書式が記録の書式にならない: ' + k1.tpl);
    await page.locator(dlg + ' button').last().click();
    if (!(await page.locator('.rv-orphan[data-ofield="aim"]').count())) err('残った今日のねらいの文が、画面の「今の書式にない項目」に出ない');

    // 記録に入らなかった（サーバーが文を捨てた答えのまね）：「消えていません」と言わず、文を見せて、メモの欄に移して端末に残す
    await page.fill('#mk-fields [data-key="contact"]', CONTACT);
    const t2 = await apiAs('leader', 'templates.get', { id: ft.id });
    await apiAs('leader', 'templates.save', { template: Object.assign({}, t2, { fields: t2.fields.filter(x => x.key !== 'contact') }) });
    const dropContact = async (route) => {
      let b = null;
      try { b = route.request().postDataJSON(); } catch (e) { b = null; }
      if (!b || b.fn !== 'api' || !b.args || b.args[0] !== 'records.save') { await route.continue(); return; }
      const res = await route.fetch();
      const j = await res.json();
      const str = typeof j.result === 'string';
      const o = str ? JSON.parse(j.result) : j.result;
      if (o && o.ok && o.data && o.data.content) { delete o.data.content.contact; o.data.orphans = (o.data.orphans || []).filter(f => f.key !== 'contact'); }
      j.result = str ? JSON.stringify(o) : o;
      await route.fulfill({ response: res, body: JSON.stringify(j) });
    };
    await page.route('**/__run', dropContact);
    try {
      await page.click('#ac-save');
      await t.waitIdle(page);
      await page.waitForSelector(dlg, { timeout: 8000 }).catch(() => null);
    } finally { await page.unroute('**/__run', dropContact); }
    const m2 = (await page.locator(dlg).count()) ? await page.locator(dlg).innerText() : '';
    if (/書いた文は消えていません/.test(m2) || !/「連絡・引き継ぎ」に書いた文は、記録に入りませんでした/.test(m2) || !/話した内容・メモ/.test(m2) || m2.indexOf(CONTACT) < 0) err('記録に入らなかった文を「消えていません」と言う・文を見せない: ' + m2.slice(0, 260));
    if (!(await page.locator(dlg + ' #tpl-lost-copy').count())) err('記録に入らなかった文に「文をコピー」がない');
    await t.shot(page, 'phone_template_field_lost', { widths: [390, 360] });
    await page.locator(dlg + ' .btn-row.end button').last().click();
    const kept = await page.evaluate(() => {
      const d = Draft.read(E.rec.id);
      const mi = $('#mk-input');
      // たたんだ details の中は、Chrome では offsetParent が残る（content-visibility で隠す）ので、details が開いているかを見る
      const det = mi && mi.closest('details');
      return { memo: (mi || {}).value || '', seen: !!(mi && mi.offsetParent) && (!det || det.open), draft: d ? String(d.input || '') : '', isMemo: !!(d && d.memo) };
    });
    if (kept.memo.indexOf(CONTACT) < 0 || kept.memo.indexOf('【連絡・引き継ぎ】') < 0) err('記録に入らなかった文が「話した内容・メモ」に移らない: ' + kept.memo.slice(0, 120));
    // 保存したあとの書類では、メモの欄は「AIで書き足す・書き直す」の中。たたんだままだと、移した文が見つからない
    if (!kept.seen) err('記録に入らなかった文を移した「話した内容・メモ」の欄が、たたまれていて見えない');
    else {
      await page.locator('#mk-input').scrollIntoViewIfNeeded();
      await t.shot(page, 'phone_template_field_lost_memo', { widths: [390, 360] });
    }
    if (!kept.isMemo || kept.draft.indexOf(CONTACT) < 0) err('記録に入らなかった文が、この端末に残っていない: ' + JSON.stringify(kept).slice(0, 200));
    await ctx.close();
  }

  /* ---------- 7. 書きかけを戻したら、そのあいだに書式が変わっていた・書式を選び直した（見直し3・G4） ----------
   * 7a. 標準の書式で保存した今ある日誌に「連絡・引き継ぎ」を書き、保存する前に電話が止まった（書きかけは端末に残る）。そのあいだに主任が、
   *     園で初めての日誌の書式を「連絡・引き継ぎ」なしで作った → 開き直して「書きかけを戻す」：書いた文が「今の書式にない項目」に出て、
   *     保存すると記録に残る（前は画面に出ず、保存でサーバーが捨て、「保存しました。」だけで書きかけも消していた）
   * 7b. 新しい日誌を園の書式 T1 で書いた書きかけ。主任が「今日のねらい」なしの T2 を作り、T1 を消した → 戻して保存しても文が残る
   * 7c. 書式を選び直すと、前の書式にしかない項目の文は「今の書式にない項目」に出て、保存で前の書式も送る。それでも記録に入らなかった
   *     （サーバーが捨てた答えのまね）ときは、「記録に入りませんでした」と文を見せ、「話した内容・メモ」に移してこの端末に残す */
  {
    await t.server.reset();
    const apiAs = async (who, action, payload) => {
      const r = await fetch(`${t.BASE}/__run?__as=${encodeURIComponent(t.U[who])}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fn: 'api', args: [action, payload] }) });
      const j = await r.json();
      const o = typeof j.result === 'string' ? JSON.parse(j.result) : j.result;
      if (!o || !o.ok) throw new Error(action + ': ' + JSON.stringify(o || j).slice(0, 200));
      return o.data;
    };
    for (const x of await apiAs('admin', 'templates.list', { docType: 'diary' })) {
      if (String(x.id).indexOf('builtin-') !== 0) await apiAs('admin', 'templates.delete', { id: x.id });
    }
    const CONTACT = 'はなちゃん：午後から鼻水。お迎えは祖母（14:30）、お迎えのときに伝えてください';
    const AIM = '友だちと一緒に遊ぶ楽しさを味わう（はなちゃん・そうくん）';
    const { ctx, page } = await t.open('staff', phone);
    /** 電話が止まって、開き直した（保存していない書きかけは端末に残る） */
    const relaunch = async () => {
      await page.evaluate(() => { S.dirty = false; });
      await page.goto(`${t.BASE}/exec?as=${encodeURIComponent(t.U.staff)}`);
      await page.waitForSelector('#view .tile, #view .card', { timeout: 15000 });
    };
    const shot2 = async (name) => {
      await t.shot(page, name, { widths: [390, 360] });
      const vp = page.viewportSize();
      await page.setViewportSize({ width: 360, height: vp.height });
      await page.waitForTimeout(200);
      await t.shot(page, name + '_360', { widths: [] });
      await page.setViewportSize(vp);
      await page.waitForTimeout(150);
    };

    // 7a. 今ある日誌（標準の書式で保存した。記録の書式は ''）
    const info = await page.evaluate(() => ({ fid: user().facilityId, cls: (user().classIds || [])[0], base: S.boot.builtins.find(b => b.docType === 'diary') }));
    const rid = await page.evaluate((cls) => call('records.save', { docType: 'diary', facilityId: user().facilityId, classId: cls, templateId: 'builtin-diary',
      content: { date: '2027-01-19', activities: '園庭で砂遊び', children: 'はなちゃんが山を作った' }, saveId: 'sv-e2e-g4r3-draft-0001', clientKey: 'ck-e2e-g4r3-draft-0001' }).then(r => r.id), info.cls);
    await page.evaluate(id => go('/record/' + id, { force: true }), rid);
    await page.waitForSelector('#mk-fields [data-key="contact"]', { timeout: 15000 });
    await t.waitIdle(page);
    await page.fill('#mk-fields [data-key="contact"]', CONTACT);
    const kept0 = await page.evaluate(id => { SavePath.flush(true); const d = Draft.read(id); return !!d && JSON.stringify(d.content).indexOf('お迎えは祖母') >= 0; }, rid);
    if (!kept0) err('準備：書きかけが端末に残っていない');
    await apiAs('leader', 'templates.save', { template: { docType: 'diary', facilityId: info.fid, name: 'さくらの日誌', isDefault: true, fields: info.base.fields.filter(x => x.key !== 'contact'), print: info.base.print } });
    await relaunch();
    await page.evaluate(id => go('/record/' + id, { force: true }), rid);
    await page.waitForSelector('#mk-fields', { timeout: 15000 });
    await t.waitIdle(page);
    if (await page.locator('#mk-fields [data-key="contact"]').count()) err('準備：開き直したあとも「連絡・引き継ぎ」の欄がある（書式が変わっていない）');
    const card = await page.waitForSelector('#sp-draft [data-dr="restore"]', { timeout: 5000 }).catch(() => null);
    if (!card) err('7a: 開き直しても「書きかけを戻す」が出ない');
    else {
      await card.click();
      await page.waitForTimeout(400);
      const box = page.locator('.mk-xorphan[data-xfield="contact"]');
      const txt = (await box.count()) ? await box.innerText() : '';
      if (txt.indexOf(CONTACT) < 0 || txt.indexOf('（今の書式にない項目）連絡・引き継ぎ') < 0) err('7a: 戻した書きかけの「連絡・引き継ぎ」の文が、画面の「今の書式にない項目」に出ない: ' + txt.slice(0, 120));
      const toast = await page.evaluate(() => document.getElementById('toast').textContent);
      if (!/今の書式にない項目/.test(toast)) err('7a: 戻したときに、今の書式にない項目に出したことを言わない: ' + toast);
      if (await box.count()) { await box.scrollIntoViewIfNeeded(); await shot2('phone_draft_restore_template_changed'); }
      await page.click('#ac-save');
      await t.waitIdle(page);
      await page.waitForTimeout(300);
      const lostDlg = await page.locator('.modal:has-text("記録に入りませんでした")').count();
      if (lostDlg) err('7a: サーバーが残せる文なのに「記録に入りませんでした」と出た');
      const k = await apiAs('staff', 'records.get', { id: rid });
      if (k.content.contact !== CONTACT) err('7a: 戻した書きかけの「連絡・引き継ぎ」の文が、保存で記録に入らない: ' + JSON.stringify(k.content.contact));
      if (!(k.orphans || []).some(f => f.label === '（今の書式にない項目）連絡・引き継ぎ')) err('7a: 記録の「今の書式にない項目」に出ない: ' + JSON.stringify((k.orphans || []).map(f => f.label)));
      if (!(await page.locator('.rv-orphan[data-ofield="contact"]').count()) || (await page.locator('.mk-xorphan').count())) err('7a: 保存のあと、記録の「今の書式にない項目」として出ない（まだ保存していない形のまま）');
    }

    // 7b. 新しい日誌の書きかけ（園の書式 T1）。主任が「今日のねらい」なしの T2 を作り、T1 を消した
    const t1 = await apiAs('leader', 'templates.save', { template: { docType: 'diary', facilityId: info.fid, name: 'さくらの日誌（旧）', isDefault: true, fields: info.base.fields, print: info.base.print } });
    await relaunch();
    await page.evaluate(() => { go('/make/diary', { force: true }); });
    await page.waitForSelector('#mk-fields [data-key="aim"]', { timeout: 15000 });
    await t.waitIdle(page);
    await skipFind(page, 1500);
    if ((await page.evaluate(() => E.templateId)) !== t1.id) err('準備：T1 で開いていない');
    await page.fill('#mk-fields [data-key="date"]', '2027-01-20');
    await skipFind(page, 800);
    await page.fill('#mk-fields [data-key="activities"]', 'ホールでリトミック');
    await page.fill('#mk-fields [data-key="aim"]', AIM);
    await page.evaluate(() => SavePath.flush(true));
    const t2 = await apiAs('leader', 'templates.save', { template: { docType: 'diary', facilityId: info.fid, name: 'さくらの日誌（新）', isDefault: true, fields: info.base.fields.filter(x => x.key !== 'aim'), print: info.base.print } });
    await apiAs('leader', 'templates.delete', { id: t1.id });
    await relaunch();
    await page.evaluate(() => { go('/make/diary', { force: true }); });
    await page.waitForSelector('#mk-fields', { timeout: 15000 });
    await t.waitIdle(page);
    await skipFind(page, 1500);
    const card2 = await page.waitForSelector('#sp-draft [data-dr="restore"]', { timeout: 5000 }).catch(() => null);
    if (!card2) err('7b: 新しい日誌の「書きかけを戻す」が出ない');
    else {
      await card2.click();
      await page.waitForTimeout(400);
      await skipFind(page, 800);
      if ((await page.evaluate(() => E.templateId)) !== t2.id) err('7b: 戻したあとの画面の書式が、いまの書式（T2）でない');
      const box = page.locator('.mk-xorphan[data-xfield="aim"]');
      if (!(await box.count()) || (await box.innerText()).indexOf(AIM) < 0) err('7b: 消された書式の「今日のねらい」に書いた文が、戻したあと画面に出ない');
      await page.click('#ac-save');
      await t.waitIdle(page);
      await page.waitForTimeout(300);
      const id2 = await page.evaluate(() => E.rec && E.rec.id);
      const k2 = id2 ? await apiAs('staff', 'records.get', { id: id2 }) : { content: {} };
      if (k2.content.aim !== AIM) err('7b: 消された書式で書いた「今日のねらい」の文が、戻して保存すると記録に入らない: ' + JSON.stringify(k2.content.aim));
      if (id2 && k2.template.id !== t2.id) err('7b: 新しい日誌が、消された書式で保存された: ' + k2.template.id);
    }

    // 7c. 書式を選び直す（T2 で「連絡・引き継ぎ」に書いたあと、「連絡・引き継ぎ」のない書式にする）。記録に入らなかったときは知らせて残す
    const tpls = await apiAs('staff', 'templates.list', { docType: 'diary' });
    const noContact = tpls.find(x => x.name === 'さくらの日誌');
    await relaunch();
    await page.evaluate(() => { go('/make/diary', { force: true }); });
    await page.waitForSelector('#mk-fields [data-key="contact"]', { timeout: 15000 });
    await t.waitIdle(page);
    await skipFind(page, 1500);
    await page.fill('#mk-fields [data-key="date"]', '2027-01-21');
    await skipFind(page, 800);
    await page.fill('#mk-fields [data-key="activities"]', '散歩で公園へ');
    await page.fill('#mk-fields [data-key="contact"]', CONTACT);
    if (!noContact || !(await page.locator('#mk-tpl').count())) err('準備：書式を選ぶ欄がない');
    else {
      await page.selectOption('#mk-tpl', noContact.id);
      await page.waitForTimeout(300);
      await skipFind(page, 800);
      const box = page.locator('.mk-xorphan[data-xfield="contact"]');
      if (!(await box.count()) || (await box.innerText()).indexOf(CONTACT) < 0) err('7c: 書式を選び直すと、前の書式の「連絡・引き継ぎ」に書いた文が画面から消える');
      let sent = null;
      const drop = async (route) => {
        let b = null;
        try { b = route.request().postDataJSON(); } catch (e) { b = null; }
        if (!b || b.fn !== 'api' || !b.args || b.args[0] !== 'records.save') { await route.continue(); return; }
        sent = b.args[1];
        const res = await route.fetch();
        const j = await res.json();
        const str = typeof j.result === 'string';
        const o = str ? JSON.parse(j.result) : j.result;
        if (o && o.ok && o.data && o.data.content) { delete o.data.content.contact; o.data.orphans = (o.data.orphans || []).filter(f => f.key !== 'contact'); }
        j.result = str ? JSON.stringify(o) : o;
        await route.fulfill({ response: res, body: JSON.stringify(j) });
      };
      await page.route('**/__run', drop);
      const dlg = '.modal:has-text("書式が変わっていました")';
      try {
        await page.click('#ac-save');
        await t.waitIdle(page);
        await page.waitForSelector(dlg, { timeout: 8000 }).catch(() => null);
      } finally { await page.unroute('**/__run', drop); }
      if (!sent || (sent.openedTemplateIds || []).indexOf(t2.id) < 0) err('7c: 保存で、選び直す前の書式を送らない: ' + JSON.stringify(sent && sent.openedTemplateIds));
      const m = (await page.locator(dlg).count()) ? await page.locator(dlg).innerText() : '';
      if (!/「連絡・引き継ぎ」に書いた文は、記録に入りませんでした/.test(m) || m.indexOf(CONTACT) < 0) err('7c: 記録に入らなかった文を知らせない（「保存しました。」だけ）: ' + m.slice(0, 200));
      if (m) await page.locator(dlg + ' .btn-row.end button').last().click();
      const kept = await page.evaluate(() => { const d = E.rec && Draft.read(E.rec.id); return { memo: ($('#mk-input') || {}).value || '', draft: d ? String(d.input || '') : '' }; });
      if (kept.memo.indexOf(CONTACT) < 0 || kept.draft.indexOf(CONTACT) < 0) err('7c: 記録に入らなかった文が「話した内容・メモ」・この端末に残らない: ' + JSON.stringify(kept).slice(0, 200));
    }
    await ctx.close();
  }
};
