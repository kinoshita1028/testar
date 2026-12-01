#!/usr/bin/env node
/**
 * dev/e2e.js — 本部掲示板 v2 の画面テスト（Playwright・SPEC §7）
 *
 *   node dev/e2e.js                 # すべてのシナリオ
 *   node dev/e2e.js --only admin    # 名前に「admin」を含むシナリオだけ
 *   node dev/e2e.js --list          # シナリオの一覧
 *   node dev/e2e.js --only demo --demo demo/demo.html   # ビルド済みのデモを確かめる（既定は一時ファイルにビルドして確かめる）
 *
 * - dev/server.js（--seed --latency 0）を空いているポートで子プロセスとして起動し、
 *   本部管理者・園長（東江 n01）・未登録ユーザーで主な操作を実際に行う。
 * - 画面サイズ：1280×720（Google サイトの 16:9 埋め込み）・1100×620・1600×900・
 *   390×844（スマートフォンで直接開く）・390×220（とても小さい埋め込み＝ミニ表示）・ダークモード。
 * - スクリーンショットは dev/screenshots/ に保存（.gitignore 済み）。
 * - ブラウザの console.error・pageerror が 1 件でもあれば失敗（Google Fonts の通信失敗だけは無視）。
 *   ページ全体の横スクロール・縦スクロール（シェルは 100dvh に収まる約束）も失敗として扱う。
 * - 失敗が 1 件でもあれば終了コード 1。
 */
'use strict';

const path = require('path');
const fs = require('fs');
const net = require('net');
const http = require('http');
const os = require('os');
const { spawn, execFileSync } = require('child_process');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const SHOTS = path.join(__dirname, 'screenshots');

const ADMIN = 'jimu1@shinjinsha.jp';
const DIRECTOR = 'director-n01@shinjinsha.jp';
const VIEWER = 'guest@shinjinsha.jp';

const VP = {
  desktop: { width: 1280, height: 720 },
  sites: { width: 1100, height: 620 },
  large: { width: 1600, height: 900 },
  phone: { width: 390, height: 844 },
  mini: { width: 390, height: 220 }
};

/* ---------------------------------------------------------------------
 * 引数
 * --------------------------------------------------------------------- */
const argv = process.argv.slice(2);
const argOf = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const ONLY = argOf('--only');
const LIST = argv.includes('--list');
const VERBOSE = argv.includes('--verbose');
const DEMO_FILE = argOf('--demo');

/* ---------------------------------------------------------------------
 * 小物
 * --------------------------------------------------------------------- */
const tty = process.stdout.isTTY;
const C = tty ? { red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', dim: '\x1b[2m', bold: '\x1b[1m', reset: '\x1b[0m' }
  : { red: '', green: '', yellow: '', dim: '', bold: '', reset: '' };

class E2EError extends Error {}
function ok(cond, msg) { if (!cond) throw new E2EError(msg); }
function eq(a, b, msg) { if (a !== b) throw new E2EError(msg + '（期待: ' + JSON.stringify(b) + ' / 実際: ' + JSON.stringify(a) + '）'); }

/** JST の「今日 + n 日」 yyyy-MM-dd */
function jstDate(n) {
  const d = new Date(Date.now() + 9 * 3600 * 1000 + (n || 0) * 86400 * 1000);
  return d.toISOString().slice(0, 10);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

function request(method, url, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(url, { method, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode >= 400) return reject(new Error(method + ' ' + url + ' → ' + res.statusCode + ' ' + text.slice(0, 200)));
        try { resolve(JSON.parse(text)); } catch (e) { resolve(text); }
      });
    });
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('timeout: ' + url)));
    if (data) req.write(data);
    req.end();
  });
}

/* ---------------------------------------------------------------------
 * 開発サーバー（子プロセス）
 * --------------------------------------------------------------------- */
const server = { proc: null, url: '', out: [], gasErrors: [] };

async function startDevServer() {
  const port = await freePort();
  const proc = spawn(process.execPath, [path.join(__dirname, 'server.js'), '--seed', '--latency', '0', '--port', String(port), '--quiet'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { TZ: 'Asia/Tokyo' }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.proc = proc;
  server.url = 'http://localhost:' + port + '/';
  const onLine = (buf) => String(buf).split(/\r?\n/).filter(Boolean).forEach((line) => {
    const plain = line.replace(/\x1b\[[0-9;]*m/g, '');
    server.out.push(plain);
    if (/\[GAS console\.error\]|doGet でエラー|Date などが含まれて|GAS では返せない値/.test(plain)) server.gasErrors.push(plain);
    if (VERBOSE) console.log(C.dim + '  [server] ' + plain + C.reset);
  });
  proc.stdout.on('data', onLine);
  proc.stderr.on('data', onLine);
  let exited = null;
  proc.on('exit', (code) => { exited = code; });
  const t0 = Date.now();
  for (;;) {
    if (exited !== null) throw new Error('dev/server.js が終了しました（code ' + exited + '）\n' + server.out.join('\n'));
    try { await request('GET', server.url + '__dev/state'); break; } catch (e) { /* まだ */ }
    if (Date.now() - t0 > 30000) throw new Error('dev/server.js が起動しません\n' + server.out.join('\n'));
    await new Promise((r) => setTimeout(r, 150));
  }
}

function stopDevServer() {
  if (server.proc && server.proc.exitCode === null) {
    server.proc.kill('SIGTERM');
    setTimeout(() => { try { server.proc.kill('SIGKILL'); } catch (e) { /* 終了済み */ } }, 1500).unref();
  }
}

/** サーバー側の問題（握りつぶされた console.error・ロックの外でのデータ書き込み・エミュレーターの警告）を集める。
 *  リセットで消えるので、リセットの直前と最後に呼ぶ。 */
async function collectServerIssues(label) {
  try {
    const st = await request('GET', server.url + '__dev/state');
    (st.consoleErrors || []).forEach((e) => extraErrors.push(label + '：サーバーの console.error: ' + (e.message || JSON.stringify(e))));
    (st.unlockedDataWrites || []).forEach((w) => extraErrors.push(label + '：スクリプトロックの外でのデータの書き込み: ' + w));
    (st.warnings || []).forEach((w) => extraErrors.push(label + '：エミュレーターの警告: ' + (w.message || JSON.stringify(w))));
  } catch (e) {
    extraErrors.push(label + '：サーバーの状態を取得できません: ' + e.message);
  }
}

let currentScenario = '(開始前)';
async function resetData() {
  await collectServerIssues(currentScenario);
  const r = await request('POST', server.url + '__dev/reset');
  ok(r && r.ok && r.seeded, 'データのリセットに失敗しました: ' + JSON.stringify(r));
}

/** サーバー関数を直接呼ぶ（画面の操作結果をサーバー側で確かめる） */
async function rpc(fn, args, as) {
  const r = await request('POST', server.url + 'rpc', { fn, args: args || [], as: as === undefined ? ADMIN : as });
  if (!r || !r.ok) throw new Error('rpc ' + fn + ' 失敗: ' + (r && r.error));
  return r.value;
}
async function adminSnap() { return rpc('getBootstrap', [{ fresh: true }], ADMIN); }
async function mails() { return request('GET', server.url + '__dev/mails'); }

/* ---------------------------------------------------------------------
 * ブラウザ
 * --------------------------------------------------------------------- */
let browser = null;
const results = [];
const shots = [];
const extraErrors = [];   // シナリオの外で見つかったもの（サーバーの console.error など）

function isFontNoise(text, url) {
  return /fonts\.(googleapis|gstatic)\.com/.test(String(url || '')) || /fonts\.(googleapis|gstatic)\.com/.test(String(text || ''));
}

/**
 * アプリを開く。
 * @param {{as:string, vp:{width,height}, dark?:boolean, coach?:boolean, params?:Object, ls?:Object}} o
 */
async function openApp(ctx, o) {
  const context = await browser.newContext({
    viewport: o.vp,
    deviceScaleFactor: 1,
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    colorScheme: o.dark ? 'dark' : 'light',
    reducedMotion: 'reduce'
  });
  ctx.contexts.push(context);
  context.setDefaultTimeout(10000);
  const page = await context.newPage();
  page.on('pageerror', (e) => ctx.errors.push('pageerror: ' + (e && e.stack || e)));
  page.on('console', (m) => {
    if (m.type() === 'warning' && VERBOSE) console.log(C.yellow + '    [console.warn] ' + m.text() + C.reset);
    if (m.type() !== 'error') return;
    const loc = m.location() || {};
    if (isFontNoise(m.text(), loc.url)) return;
    ctx.errors.push('console.error: ' + m.text() + (loc.url ? ' @ ' + loc.url + ':' + loc.lineNumber : ''));
  });
  page.on('requestfailed', (r) => {
    if (isFontNoise('', r.url())) return;
    if (/\/rpc$/.test(r.url()) && /ERR_ABORTED/.test((r.failure() || {}).errorText || '')) return;  // ページ遷移で中断
    ctx.errors.push('requestfailed: ' + r.url() + ' ' + ((r.failure() || {}).errorText || ''));
  });
  // 初回のコーチバナーは、明示したシナリオ以外では閉じておく（画面を広く使ったスクリーンショットにする）
  const ls = Object.assign({}, o.coach ? {} : { 'honbuBoard.v2.coachDismissed': '1' }, o.ls || {});
  if (Object.keys(ls).length) {
    await page.addInitScript((pairs) => { try { Object.keys(pairs).forEach((k) => localStorage.setItem(k, pairs[k])); } catch (e) { /* 無視 */ } }, ls);
  }
  const q = new URLSearchParams(Object.assign({ as: o.as, devbar: '0' }, o.params || {}));
  // Google Fonts のスタイルシートは描画をブロックするので、外部回線が遅いと DOMContentLoaded が遅れる。待ち時間を長めに取る
  await page.goto(server.url + '?' + q.toString(), { waitUntil: 'commit', timeout: 45000 });
  await page.waitForFunction(() => {
    const L = document.documentElement.getAttribute('data-layout');
    if (L === 'mini') return !!document.querySelector('[data-testid=mini-count]');
    return !!document.querySelector('[data-testid=matrix], [data-testid=fatal], [data-testid=responses], [data-testid=settings], [data-testid=history], [data-testid=mine-list]');
  }, null, { timeout: 45000 });
  const fatal = await page.$('[data-testid=fatal]');
  if (fatal) throw new E2EError('読み込みに失敗しました: ' + (await fatal.textContent()));
  await settle(page);
  return page;
}

/** 通信・フォント・描画が落ち着くまで待つ */
async function settle(page) {
  await page.evaluate(() => (window.__GAS_SHIM__ && window.__GAS_SHIM__.idle ? window.__GAS_SHIM__.idle() : null));
  await page.evaluate(() => document.fonts && document.fonts.ready.then(() => true));
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function shot(page, ctx, name, opts) {
  opts = opts || {};
  await settle(page);
  await page.waitForTimeout(opts.wait || 120);
  // ページ全体のはみ出し（シェルはビューポートに収まり、各ペインの中でスクロールする約束）
  const m = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight,
    bw: document.body.scrollWidth, bh: document.body.scrollHeight,
    w: window.innerWidth, h: window.innerHeight
  }));
  if (Math.max(m.sw, m.bw) > m.w + 1) ctx.errors.push(name + ': ページ全体が横にはみ出しています（' + Math.max(m.sw, m.bw) + 'px > ' + m.w + 'px）');
  if (!opts.allowPageScroll && Math.max(m.sh, m.bh) > m.h + 1) ctx.errors.push(name + ': ページ全体が縦にスクロールします（' + Math.max(m.sh, m.bh) + 'px > ' + m.h + 'px）');
  const file = path.join(SHOTS, name + '.png');
  await page.screenshot({ path: file, fullPage: false });
  shots.push(path.relative(ROOT, file));
  if (VERBOSE) console.log(C.dim + '    📷 ' + name + C.reset);
}

/* ---------------------------------------------------------------------
 * 画面操作の部品
 * --------------------------------------------------------------------- */
const T = (id) => '[data-testid="' + id + '"]';
const row = (page, text) => page.locator(T('matrix-row'), { hasText: text }).first();
const cellState = (page, text, nid) => row(page, text).locator(T('matrix-cell') + '[data-nid="' + nid + '"]').getAttribute('data-state');

async function selectRow(page, text) {
  const r = row(page, text);
  await r.scrollIntoViewIfNeeded();
  await r.click();
  await page.waitForFunction((t) => {
    const el = document.querySelector('[data-testid=detail-title]');
    return el && el.textContent.indexOf(t) >= 0;
  }, text, { timeout: 5000 });
  await settle(page);
}

async function waitSnack(page, text, opts) {
  opts = opts || {};
  const sel = opts.error ? T('snackbar-error') : T('snackbar');
  await page.waitForFunction(([s, t]) => {
    const el = document.querySelector(s);
    return el && el.textContent.indexOf(t) >= 0;
  }, [sel, text], { timeout: opts.timeout || 8000 }).catch(async () => {
    const cur = await page.evaluate(() => { const e = document.querySelector('#snack-host'); return e ? e.textContent : ''; });
    throw new E2EError('スナックバー「' + text + '」が出ません（表示中: 「' + cur + '」）');
  });
}

async function closeSnack(page) {
  await page.evaluate(() => { const h = document.querySelector('#snack-host'); if (h) h.innerHTML = ''; });
}

async function visible(page, sel) { return page.isVisible(sel); }

/** 要素がスクロール領域の見えている範囲に（一部でも）入っているか */
async function inView(page, sel, scrollerSel) {
  return page.evaluate(([s, sc]) => {
    const el = document.querySelector(s), box = document.querySelector(sc);
    if (!el || !box) return false;
    const a = el.getBoundingClientRect(), b = box.getBoundingClientRect();
    return a.bottom > b.top + 8 && a.top < b.bottom - 8;
  }, [sel, scrollerSel]);
}

/** ファイル選択（ドロップ領域をクリック → ファイル選択ダイアログに渡す） */
async function chooseFile(page, clickSel, file) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), page.click(clickSel)]);
  await chooser.setFiles(file);
}

/** 小さな PDF（本物の構造を持つ最小限のもの） */
function tinyPdf(text) {
  const body = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\n% ' + String(text || 'e2e') + '\ntrailer<</Root 1 0 R>>\n%%EOF\n';
  return Buffer.from(body, 'latin1');
}

/** スクロール領域の中身が横にはみ出していないか（詳細ペインなど、横スクロールを想定していない所） */
async function noHorizontalOverflow(page, sel, name, ctx) {
  const r = await page.$eval(sel, (e) => ({ sw: e.scrollWidth, cw: e.clientWidth }));
  if (r.sw > r.cw + 1) ctx.errors.push(name + ': ' + sel + ' の中身が横にはみ出しています（' + r.sw + 'px > ' + r.cw + 'px）');
}

/* ---------------------------------------------------------------------
 * シナリオ
 * --------------------------------------------------------------------- */
const scenarios = [];
function scenario(name, fn) { scenarios.push({ name, fn }); }

/* ===== 園長（東江こども園）1280×720 ===== */
scenario('director-1280', async (ctx) => {
  await resetData();
  const p = await openApp(ctx, { as: DIRECTOR, vp: VP.desktop, coach: true });
  ok(await visible(p, T('coach-banner')), '初回のコーチバナーが表示されていません');
  ok(await visible(p, T('tab-mine')), '「自園のやること」タブがありません');
  ok(!(await p.$(T('btn-new-notice'))), '園長に「新しい連絡」が表示されています');
  ok(!(await p.$(T('tab-settings'))), '園長に「設定」タブが表示されています');
  const own = await p.$$eval('.mx-head .mx-c.own', (a) => a.length);
  eq(own, 1, '自園の列の強調');
  await shot(p, ctx, '01-director-1280-board');

  // 使い方
  await p.click(T('btn-help'));
  await p.waitForSelector(T('help-dialog') + '[open]');
  ok((await p.textContent(T('help-dialog'))).includes('一覧ボードで全園の状況を確認'), '使い方（園長の方へ）の内容');
  await shot(p, ctx, '02-director-1280-help');
  await p.click(T('help-tab-admin'));
  ok((await p.textContent(T('help-dialog'))).includes('連絡の作り方'), '使い方（本部の方へ）の内容');
  await p.click(T('help-tab-director'));
  await p.click(T('help-close'));
  await p.waitForSelector(T('help-dialog') + ':not([open])', { state: 'attached' });
  ok(!(await visible(p, T('coach-banner'))), '使い方を開いた後もコーチバナーが残っています');

  // 確認のみ：確認しました → 元に戻す
  await selectRow(p, 'ストレスチェック');
  await p.waitForSelector(T('btn-ack'));
  eq(await cellState(p, 'ストレスチェック', 'n01'), 'pend', '確認前の自園のマス');
  await shot(p, ctx, '03-director-1280-ack');
  await p.click(T('btn-ack'));
  await waitSnack(p, '確認済みにしました');
  await p.waitForSelector(T('done-box'));
  eq(await cellState(p, 'ストレスチェック', 'n01'), 'done', '確認後の自園のマス');
  await shot(p, ctx, '04-director-1280-ack-done');
  await p.click(T('snackbar-action'));
  await waitSnack(p, '元に戻しました');
  await p.waitForSelector(T('btn-ack'));
  eq(await cellState(p, 'ストレスチェック', 'n01'), 'pend', '元に戻した後の自園のマス');

  // 対応して完了報告：コメント付きで完了を報告
  await selectRow(p, '年末年始');
  const comment = '12/28は通常保育、12/29〜1/3は閉園です。延長保育の受入はありません。';
  await p.fill(T('comment-input'), comment);
  await p.click(T('btn-done'));
  await waitSnack(p, '完了を報告しました');
  await p.waitForSelector(T('done-box'));
  ok((await p.textContent(T('response-summary'))).includes('延長保育の受入はありません'), '報告したコメントが表示されていません');
  eq(await cellState(p, '年末年始', 'n01'), 'done', '完了報告後の自園のマス');
  // 取り消す（確認ダイアログ）→ 未対応に戻り、コメントは下書きとして残る → もう一度報告
  await p.click(T('btn-withdraw'));
  await p.waitForSelector(T('dialog-basic') + '[open]');
  await p.click(T('dialog-ok'));
  await waitSnack(p, '取り消しました');
  await p.waitForSelector(T('btn-done'));
  eq(await cellState(p, '年末年始', 'n01'), 'pend', '取り消し後の自園のマス');
  eq(await p.inputValue(T('comment-input')), comment, '取り消し後のコメント（下書きとして残る）');
  await p.click(T('btn-done'));
  await waitSnack(p, '完了を報告しました');
  await p.waitForSelector(T('done-box'));

  // 検索（「/」キーで検索欄へ）
  await p.click(T('detail-title'));
  await p.keyboard.press('/');
  ok(await p.evaluate(() => document.activeElement && document.activeElement.id === 'search'), '「/」で検索欄にフォーカスが移りません');
  await p.keyboard.type('ヒヤリハット');
  await p.waitForFunction(() => document.querySelectorAll('[data-testid=matrix-row]').length === 1);
  await p.fill(T('search-input'), '');
  await p.waitForFunction(() => document.querySelectorAll('[data-testid=matrix-row]').length > 5);

  // 提出・回答：必須チェック → 入力 → ファイル → 提出する
  await selectRow(p, 'ヒヤリハット');
  await p.click(T('btn-done'));
  await waitSnack(p, '入力内容を確認してください', { error: true });
  const errs = await p.$$eval('#action-card .err', (a) => a.length);
  ok(errs >= 2, '必須項目のエラーが表示されていません（' + errs + '件）');
  await closeSnack(p);
  await p.fill(T('field-nearmiss'), '２');            // 全角 → 半角に正規化されるはず
  await p.fill(T('field-accident'), '0');
  await p.fill(T('field-summary'), '園庭の固定遊具付近での転倒（けがなし）1件、午睡中の見守りに関するもの1件。');
  await chooseFile(p, T('file-drop-report'), { name: 'ヒヤリハット報告書_東江.pdf', mimeType: 'application/pdf', buffer: tinyPdf('hiyari') });
  await p.waitForSelector(T('file-item') + '[data-status="done"]', { timeout: 10000 });
  await p.fill(T('comment-input'), '報告書を添付しました。');
  await shot(p, ctx, '05-director-1280-submit-form');
  await p.click(T('btn-done'));
  await waitSnack(p, '提出しました');
  await p.waitForSelector(T('done-box'));
  await p.waitForTimeout(200);
  ok(await inView(p, T('done-box'), '#pane-detail'), '提出後に「提出済み」の表示が画面外にあります（スクロールしないと見えない）');
  const sum = await p.textContent(T('response-summary'));
  ok(sum.includes('ヒヤリハット報告書_東江.pdf'), '提出したファイルが表示されていません');
  eq(await cellState(p, 'ヒヤリハット', 'n01'), 'done', '提出後の自園のマス');
  await shot(p, ctx, '06-director-1280-submit-done');
  const snap = await adminSnap();
  const hn = snap.notices.find((n) => n.title.indexOf('ヒヤリハット') >= 0);
  const hr = snap.responses.find((r) => r.noticeId === hn.id && r.nurseryId === 'n01');
  ok(hr && hr.state === 'done', 'サーバー側でヒヤリハットが完了になっていません');
  eq(hr.answers.nearmiss, '2', 'サーバーに保存された件数（全角→半角）');
  ok(Array.isArray(hr.files) && hr.files.length === 1 && /ヒヤリハット報告書_東江\.pdf$/.test(hr.files[0].name), 'サーバーに保存されたファイル: ' + JSON.stringify(hr.files));
  eq(hr.proxy, false, '園長の報告が代理扱いになっています');

  // 自園のやること
  await p.click(T('tab-mine'));
  await p.waitForSelector(T('mine-list'));
  const items = await p.$$eval(T('mine-item'), (a) => a.map((x) => x.textContent));
  ok(items.some((t) => t.includes('ストレスチェック')), '自園のやることに「ストレスチェック」がありません');
  ok(!items.some((t) => t.includes('ヒヤリハット')), '提出済みの連絡が未完了に残っています');
  await shot(p, ctx, '07-director-1280-mine');
  await p.click(T('mine-done-toggle'));
  ok((await p.$$(T('mine-item'))).length > items.length, '「対応済み」を開いても項目が増えません');
});

/* ===== 本部管理者 1280×720 ===== */
scenario('admin-1280', async (ctx) => {
  await resetData();
  const p = await openApp(ctx, { as: ADMIN, vp: VP.desktop });
  ok(await p.getAttribute(T('filter-open'), 'aria-pressed') === 'true', '本部の既定の絞り込みが「対応待ち」ではありません');
  for (const t of ['tab-responses', 'tab-history', 'tab-settings', 'btn-new-notice']) ok(await visible(p, T(t)), t + ' がありません');
  await shot(p, ctx, '10-admin-1280-board');

  // 新しい連絡（提出・回答＋項目2つ）→ 公開する
  const title = '運動会（12月）の参加人数とプログラム案の提出';
  await p.click(T('btn-new-notice'));
  await p.waitForSelector(T('editor') + '[open]');
  // 編集画面は開いた少し後にタイトル欄へフォーカスを移す。それを待ってから入力する（人の操作と同じ順序）
  await p.waitForFunction(() => document.activeElement && document.activeElement.id === 'ed-title');
  await p.fill(T('ed-title'), title);
  // 新しい連絡のカテゴリは既定で未選択（「お知らせ」が黙って付かない）
  eq(await p.inputValue(T('ed-category')), '', '新しい連絡のカテゴリの既定');
  await p.selectOption(T('ed-category'), '提出物');
  await p.fill(T('ed-body'), '12月の合同運動会について、各園の参加予定人数とプログラム案を提出してください。\n様式は自由です。詳細は https://www.cfa.go.jp/ を参照してください。');
  await p.click(T('ed-rt-submit'));
  await p.waitForSelector(T('ed-form-builder'));
  await p.click(T('ed-field-add'));
  const f0 = p.locator(T('ed-field') + '[data-i="0"]');
  await f0.locator(T('ed-field-type')).selectOption('number');
  await f0.locator(T('ed-field-label')).fill('参加予定人数');
  await f0.locator(T('ed-field-required')).check();
  await f0.locator(T('ed-field-help')).fill('園児と職員の合計');
  await p.click(T('ed-quick-file'));
  await p.locator(T('ed-field') + '[data-i="1"] ' + T('ed-field-label')).fill('プログラム案');
  eq(await p.locator(T('ed-field')).count(), 2, '提出フォームの項目数');
  // 添付：ファイルのアップロード（purpose:'attachment'）とリンク
  await chooseFile(p, T('ed-att-upload'), { name: '運動会_プログラム様式.pdf', mimeType: 'application/pdf', buffer: tinyPdf('form') });
  await p.waitForFunction(() => Array.from(document.querySelectorAll('[data-testid=ed-attachment]')).some((e) => e.textContent.indexOf('運動会_プログラム様式') >= 0), null, { timeout: 10000 });
  await p.click(T('ed-att-link'));
  // 「リンクを追加」は少し後に表示名の欄へフォーカスを移すので、それを待ってから入力する（人の操作と同じ順序）
  await p.waitForFunction(() => document.activeElement && document.activeElement.id === 'ed-link-name');
  await p.fill(T('ed-link-name'), '会場の案内（市のページ）');
  await p.fill(T('ed-link-url'), 'https://www.city.example.jp/sports/');
  await p.click(T('ed-link-add'));
  await p.waitForFunction(() => document.querySelectorAll('[data-testid=ed-attachment]').length === 2, null, { timeout: 5000 }).catch(async () => {
    const st = await p.evaluate(() => ({ chips: Array.from(document.querySelectorAll('[data-testid=ed-attachment]')).map((e) => e.textContent),
      link: !!document.querySelector('#ed-link-url'), err: (document.querySelector('#dlg-editor .err') || {}).textContent || '',
      ed: window.__board && window.__board.editor ? { link: window.__board.editor.link, n: window.__board.editor.d.attachments.length, uploads: window.__board.editor.uploads.length } : null }));
    throw new E2EError('添付が2件になりません: ' + JSON.stringify(st));
  });
  await p.fill(T('ed-deadline'), jstDate(5));
  await p.click(T('ed-imp-important'));
  ok(await p.isChecked(T('ed-notify')), '「公開時にメールで通知」の既定がオンではありません');
  await shot(p, ctx, '11-admin-1280-editor');
  const mailsBefore = (await mails()).length;
  await p.click(T('ed-publish'));
  await waitSnack(p, '公開しました');
  await p.waitForSelector(T('editor') + ':not([open])', { state: 'attached' });
  await p.waitForFunction((t) => { const e = document.querySelector('[data-testid=detail-title]'); return e && e.textContent === t; }, title);
  const mailed = (await mails()).length - mailsBefore;
  eq(mailed, 10, '公開時の通知メールの数（10園）');
  const snap1 = await adminSnap();
  const created = snap1.notices.find((n) => n.title === title);
  ok(created && created.status === 'published' && created.responseType === 'submit', 'サーバーに公開されていません');
  eq(created.fields.length, 2, '保存された項目数');
  eq(created.fields[0].type, 'number', '1つ目の項目の種類');
  eq(created.fields[1].type, 'file', '2つ目の項目の種類');
  eq(created.importance, 'important', '重要度');
  eq(created.category, '提出物', 'カテゴリ');
  eq(created.deadline, jstDate(5), '期限');
  eq(created.attachments.length, 2, '保存された添付の数');
  ok(created.attachments.some((a) => a.kind === 'file' && /drive\.google\.com/.test(a.url) && a.fileId), 'アップロードした添付: ' + JSON.stringify(created.attachments));
  ok(created.attachments.some((a) => a.kind === 'link' && a.url === 'https://www.city.example.jp/sports/'), 'リンクの添付');
  await shot(p, ctx, '12-admin-1280-published');

  // 回答・提出タブ：回答を開いて差し戻す（理由は必須）
  await p.click(T('tab-responses'));
  await p.waitForSelector(T('responses'));
  await p.locator(T('resp-item'), { hasText: '感染症' }).first().click();
  await p.waitForSelector(T('resp-table'));
  await shot(p, ctx, '13-admin-1280-responses');
  await p.click(T('resp-row') + '[data-nid="n02"] ' + T('btn-return'));
  await p.waitForSelector(T('dialog-basic') + '[open]');
  await p.click(T('dialog-ok'));
  ok(await visible(p, '#dlg-err'), '差し戻しの理由が空でもエラーになりません');
  const reason = '欠席者数（延べ）の数字が先週分のようです。今週分に直して再提出してください。';
  await p.fill(T('dialog-input'), reason);
  await shot(p, ctx, '14-admin-1280-return-dialog');
  await p.click(T('dialog-ok'));
  await waitSnack(p, '差し戻しました');
  await p.waitForFunction(() => { const r = document.querySelector('[data-testid=resp-row][data-nid=n02]'); return r && r.textContent.indexOf('差し戻し') >= 0; });
  const snap2 = await adminSnap();
  const inf = snap2.notices.find((n) => n.title.indexOf('感染症') >= 0);
  const r2 = snap2.responses.find((r) => r.noticeId === inf.id && r.nurseryId === 'n02');
  eq(r2.state, 'returned', '差し戻し後の状態');
  eq(r2.returnReason, reason, '差し戻しの理由');

  // 一覧ボード：各園の状況の︙メニューから承認
  await p.click(T('tab-board'));
  await p.click(T('filter-all'));
  await selectRow(p, '感染症');
  const st01 = p.locator(T('status-row') + '[data-nid="n01"]');
  await st01.scrollIntoViewIfNeeded();
  await st01.locator(T('status-menu')).click();
  await p.waitForSelector(T('menu-approve'));
  await shot(p, ctx, '15a-admin-1280-status-menu');
  await p.click(T('menu-approve'));
  await waitSnack(p, '承認しました');
  await p.waitForFunction(() => { const r = document.querySelector('[data-testid=status-row][data-nid=n01]'); return r && r.textContent.indexOf('本部確認済') >= 0; });
  eq(await cellState(p, '感染症', 'n01'), 'rev', '承認後の東江のマス');

  // 代理で記録（確認のみ）：代理で操作する園を選んで「確認しました」
  await selectRow(p, 'ストレスチェック');
  await p.selectOption(T('act-nursery-select'), 'n05');
  await p.click(T('btn-ack'));
  await waitSnack(p, '確認済みにしました（もちのきの代理）');
  eq(await cellState(p, 'ストレスチェック', 'n05'), 'done', '代理で確認した園のマス');
  const snapP = await adminSnap();
  const sn = snapP.notices.find((n) => n.title.indexOf('ストレスチェック') >= 0);
  const pr = snapP.responses.find((r) => r.noticeId === sn.id && r.nurseryId === 'n05');
  eq(pr.proxy, true, '代理の記録（proxy）');

  // スプレッドシートに書き出し
  await selectRow(p, '感染症');
  await p.click(T('btn-export'));
  await waitSnack(p, 'スプレッドシートに書き出しました');
  ok(await visible(p, T('snackbar-action')), '書き出し後の「開く」がありません');

  // 一覧ボード：リマインド
  await selectRow(p, '個人情報');
  await p.click(T('btn-remind'));
  await p.waitForSelector(T('remind-dialog') + '[open]');
  await p.fill(T('remind-message'), '来週の園長会までに回答をお願いします。');
  await shot(p, ctx, '15-admin-1280-remind');
  const m2 = (await mails()).length;
  await p.click(T('remind-send'));
  await waitSnack(p, 'リマインドを送信しました');
  const sentMails = (await mails()).slice(m2);
  ok(sentMails.length >= 1, 'リマインドのメールが送られていません');
  ok(sentMails.every((m) => /リマインド/.test(m.subject) && m.body.indexOf('来週の園長会までに') >= 0), 'リマインドの件名・本文: ' + JSON.stringify(sentMails[0] && { s: sentMails[0].subject }));
  ok(!sentMails.some((m) => /director-n01@/.test(m.to)), '完了済みの園にもリマインドが送られています');
  ok((await p.textContent(T('admin-card'))).includes('最終リマインド'), '最終リマインドの日時が表示されていません');

  // 設定：園長のメールアドレスを編集して保存
  await p.click(T('tab-settings'));
  await p.waitForSelector(T('settings'));
  const em = p.locator(T('set-nursery') + '[data-nid="n01"] ' + T('set-emails'));
  const cur = await em.inputValue();
  await em.fill(cur + ', higashie-fuku@shinjinsha.jp');
  await p.waitForSelector(T('settings-savebar') + ':not([hidden])');
  await shot(p, ctx, '16-admin-1280-settings');
  await p.click(T('settings-save'));
  await waitSnack(p, '設定を保存しました');
  await p.waitForSelector(T('settings-savebar') + '[hidden]', { state: 'attached' });
  const snap3 = await adminSnap();
  const n01 = snap3.admin.nurseries.find((n) => n.id === 'n01');
  ok(n01.emails.indexOf('higashie-fuku@shinjinsha.jp') >= 0 && n01.emails.indexOf('director-n01@shinjinsha.jp') >= 0, '保存されたメールアドレス: ' + n01.emails.join(','));

  // 操作履歴
  await p.click(T('tab-history'));
  await p.waitForSelector(T('history-table'));
  const nRows = await p.locator(T('history-row')).count();
  ok(nRows >= 5, '操作履歴の行数: ' + nRows);
  const hist = await p.textContent(T('history-table'));
  ok(/リマインド/.test(hist) && /差し戻/.test(hist) && /設定/.test(hist), '操作履歴に今回の操作が出ていません');
  await shot(p, ctx, '17-admin-1280-history');
  await p.fill(T('history-filter'), '差し戻');
  await p.waitForTimeout(250);
  const nFiltered = await p.locator(T('history-row')).count();
  ok(nFiltered >= 1 && nFiltered < nRows, '履歴の絞り込みが効いていません（' + nFiltered + '/' + nRows + '）');

  // 作成した連絡をアーカイブ → 再公開 → 削除
  await p.click(T('tab-board'));
  await p.click(T('filter-all'));
  await selectRow(p, title);
  await p.click(T('btn-archive'));
  await p.waitForSelector(T('dialog-basic') + '[open]');
  await p.click(T('dialog-ok'));
  await waitSnack(p, 'アーカイブしました');
  ok(await p.getAttribute(T('filter-archived'), 'aria-pressed') === 'true', 'アーカイブ後に「アーカイブ」の絞り込みになっていません');
  await p.click(T('btn-unarchive'));
  await waitSnack(p, '再公開しました');
  await p.click(T('btn-more'));
  await p.click(T('menu-delete'));
  await p.waitForSelector(T('dialog-basic') + '[open]');
  await p.click(T('dialog-ok'));
  await waitSnack(p, '削除しました');
  ok(!(await adminSnap()).notices.some((n) => n.title === title), '削除した連絡がサーバーに残っています');

  // 園長の画面をプレビュー
  await p.click(T('tab-board'));
  await p.click(T('account-chip'));
  await p.click(T('menu-preview-n02'));
  await p.waitForSelector(T('preview-banner'));
  ok(await visible(p, T('tab-mine')), 'プレビュー中に「自園のやること」がありません');
  ok(!(await p.$(T('tab-settings'))), 'プレビュー中に「設定」タブが表示されています');
  await p.click(T('tab-mine'));
  await p.waitForSelector(T('mine-list'));
  ok((await p.textContent(T('mine-list'))).includes('差し戻し'), 'プレビュー（コスモス）で差し戻しが「自園のやること」に出ていません');
  await shot(p, ctx, '18-admin-1280-preview');
  await p.click(T('preview-end'));
  await p.waitForSelector(T('preview-banner'), { state: 'detached' });
  ok(await visible(p, T('tab-settings')), 'プレビュー終了後に「設定」タブが戻りません');
});

/* ===== 未登録ユーザー（閲覧のみ）1280×720 ===== */
scenario('viewer-1280', async (ctx) => {
  await resetData();
  const p = await openApp(ctx, { as: VIEWER, vp: VP.desktop });
  ok(await visible(p, T('matrix')), '一覧ボードが表示されていません');
  ok((await p.locator(T('matrix-row')).count()) >= 10, '連絡の行が少なすぎます');
  ok(!(await p.$(T('tab-mine'))), '閲覧者に「自園のやること」が表示されています');
  ok(!(await p.$(T('btn-new-notice'))), '閲覧者に「新しい連絡」が表示されています');
  ok(!(await p.$('.mx-head .mx-c.own')), '閲覧者に自園の列があります');
  await selectRow(p, 'ストレスチェック');
  ok(!(await p.$(T('action-card'))), '閲覧者に報告カードが表示されています（allowNurserySelect=false）');
  ok(await visible(p, T('viewer-note')), '閲覧専用の案内がありません');
  ok(!(await p.$(T('btn-ack'))), '閲覧者に「確認しました」が表示されています');
  ok((await p.textContent(T('account-chip'))).includes('ゲスト') || (await p.textContent(T('account-chip'))).includes('閲覧'), 'アカウント表示: ' + await p.textContent(T('account-chip')));
  await shot(p, ctx, '20-viewer-1280-detail');
  // 回答内容（他園）は見えない：共有していない連絡の各園の状況に「展開」ボタンがない
  ok(!(await p.$('#status-card [data-act="sc-toggle"]')), '閲覧者に他園の回答内容の展開ボタンがあります');
});

/* ===== 未登録ユーザー＋「園を選んで報告できる」設定 ===== */
scenario('viewer-select', async (ctx) => {
  await resetData();
  const a = await openApp(ctx, { as: ADMIN, vp: VP.desktop, params: { view: 'settings' } });
  await a.waitForSelector(T('settings'));
  const sw = a.locator(T('set-allowNurserySelect'));
  await sw.scrollIntoViewIfNeeded();
  await sw.check();
  await a.waitForSelector(T('settings-savebar') + ':not([hidden])');
  await a.click(T('settings-save'));
  await waitSnack(a, '設定を保存しました');
  eq((await adminSnap()).settings.allowNurserySelect, true, 'allowNurserySelect が保存されていません');
  // 「園を選んで報告」できるのは園長が未登録の園だけ（SPEC §5.3）。あやめ（n08）の園長のメールを外しておく
  const n08 = (await adminSnap()).admin.nurseries.find((x) => x.id === 'n08');
  await rpc('saveSettings', [{ nurseries: [{ id: n08.id, name: n08.name, short: n08.short, mark: n08.mark, color: n08.color, emails: [], active: n08.active, order: n08.order }] }]);

  const p = await openApp(ctx, { as: VIEWER, vp: VP.desktop });
  await selectRow(p, 'ストレスチェック');
  await p.waitForSelector(T('action-card'));
  ok(!(await p.$(T('btn-ack'))), '園を選ぶ前に「確認しました」が出ています');
  await p.selectOption(T('act-nursery-select'), 'n08');
  await p.click(T('btn-ack'));
  await waitSnack(p, '確認済みにしました');
  eq(await cellState(p, 'ストレスチェック', 'n08'), 'done', '未登録ユーザーが選んだ園のマス');
  await shot(p, ctx, '21-viewer-select-ack');
  const snap = await adminSnap();
  const n = snap.notices.find((x) => x.title.indexOf('ストレスチェック') >= 0);
  const r = snap.responses.find((x) => x.noticeId === n.id && x.nurseryId === 'n08');
  eq(r.state, 'done', 'サーバーの状態');
  eq(r.proxy, false, '未登録ユーザーの報告は代理ではない');
  // 選んだ園はこのブラウザに記憶される（再読み込み後も選択済み）
  await p.reload({ waitUntil: 'commit', timeout: 45000 });
  await p.waitForSelector(T('matrix'), { timeout: 45000 });
  await selectRow(p, '給食献立');
  eq(await p.inputValue(T('act-nursery-select')), 'n08', '再読み込み後の選んだ園');
});

/* ===== 1100×620（Google サイトの埋め込み） ===== */
scenario('sites-1100', async (ctx) => {
  await resetData();
  let p = await openApp(ctx, { as: DIRECTOR, vp: VP.sites });
  const mx = await p.$eval(T('matrix'), (e) => ({ sw: e.scrollWidth, cw: e.clientWidth }));
  ok(mx.sw <= mx.cw + 1, '1100×620 でマトリクスが横スクロールします（' + mx.sw + ' > ' + mx.cw + '）');
  await selectRow(p, 'ヒヤリハット');
  await shot(p, ctx, '30-director-1100-board');
  p = await openApp(ctx, { as: ADMIN, vp: VP.sites });
  const mx2 = await p.$eval(T('matrix'), (e) => ({ sw: e.scrollWidth, cw: e.clientWidth }));
  ok(mx2.sw <= mx2.cw + 1, '1100×620（本部）でマトリクスが横スクロールします（' + mx2.sw + ' > ' + mx2.cw + '）');
  await selectRow(p, '避難訓練');
  await shot(p, ctx, '31-admin-1100-board');
  await p.click(T('btn-edit'));
  await p.waitForSelector(T('editor') + '[open]');
  await shot(p, ctx, '32-admin-1100-editor');
  await p.click(T('ed-close'));
  await p.waitForSelector(T('editor') + ':not([open])', { state: 'attached' });
  await p.click(T('tab-responses'));
  await p.waitForSelector(T('responses'));
  await p.locator(T('resp-item'), { hasText: '避難訓練' }).first().click();
  await p.waitForSelector(T('resp-table'));
  await shot(p, ctx, '33-admin-1100-responses');
  // 画面の狭い PC で Google サイトの埋め込みが縮んだとき（880×495：横長の narrow）
  p = await openApp(ctx, { as: DIRECTOR, vp: { width: 880, height: 495 } });
  eq(await p.getAttribute('html', 'data-layout'), 'narrow', '880×495 のレイアウト');
  const mx3 = await p.$eval(T('matrix'), (e) => ({ sw: e.scrollWidth, cw: e.clientWidth }));
  ok(mx3.sw <= mx3.cw + 1, '880×495 でマトリクスが横スクロールします（' + mx3.sw + ' > ' + mx3.cw + '）');
  ok((await p.locator(T('matrix-row')).count()) >= 4 && await inView(p, T('matrix-row') + ':nth-child(4)', T('matrix')), '880×495 で一覧の行が4行も見えません');
  await shot(p, ctx, '34-director-880x495-board');
});

/* ===== URL パラメーター（メールのリンク ?notice=<id>、?view=<tab>） ===== */
scenario('url-params', async (ctx) => {
  await resetData();
  const snap = await adminSnap();
  const target = snap.notices.find((n) => n.title.indexOf('ヒヤリハット') >= 0);
  let p = await openApp(ctx, { as: DIRECTOR, vp: VP.desktop, params: { notice: target.id } });
  await p.waitForFunction((t) => { const e = document.querySelector('[data-testid=detail]'); return e && e.getAttribute('data-id') === t; }, target.id);
  ok(await p.isVisible(T('matrix-row') + '[data-id="' + target.id + '"].sel'), '?notice= の連絡が一覧で選択されていません');
  p = await openApp(ctx, { as: DIRECTOR, vp: VP.phone, params: { notice: target.id } });
  await p.waitForSelector('#pane-detail.open');
  ok((await p.textContent(T('detail-title'))).indexOf('ヒヤリハット') >= 0, 'スマートフォンで ?notice= の連絡が開きません');
  p = await openApp(ctx, { as: DIRECTOR, vp: VP.desktop, params: { view: 'mine' } });
  eq(await p.getAttribute(T('tab-mine'), 'aria-selected'), 'true', '?view=mine');
  p = await openApp(ctx, { as: ADMIN, vp: VP.desktop, params: { view: 'history' } });
  await p.waitForSelector(T('history-table'));
  // 園長には見えない画面（?view=settings）を指定しても一覧ボードになる
  p = await openApp(ctx, { as: DIRECTOR, vp: VP.desktop, params: { view: 'settings' } });
  eq(await p.getAttribute(T('tab-board'), 'aria-selected'), 'true', '園長に ?view=settings');
  ok(!(await p.$(T('settings'))), '園長に設定画面が表示されています');
});

/* ===== 1600×900 ===== */
scenario('large-1600', async (ctx) => {
  await resetData();
  let p = await openApp(ctx, { as: DIRECTOR, vp: VP.large, params: { view: 'board' } });
  await selectRow(p, '避難訓練');
  await shot(p, ctx, '40-director-1600-board');
  p = await openApp(ctx, { as: ADMIN, vp: VP.large });
  await p.click(T('filter-all'));
  await selectRow(p, '行事用備品');
  // 回答公開の連絡：各園の内容を展開
  await p.locator('#status-card [data-act="sc-toggle"]').first().click();
  await p.locator('#status-card .sc-exp').first().scrollIntoViewIfNeeded();
  await shot(p, ctx, '41-admin-1600-board');
  await noHorizontalOverflow(p, '#pane-detail', '41-admin-1600-board', ctx);
  await p.click(T('tab-settings'));
  await p.waitForSelector(T('settings'));
  await shot(p, ctx, '42-admin-1600-settings');
});

/* ===== スマートフォン 390×844 ===== */
scenario('phone-390', async (ctx) => {
  await resetData();
  let p = await openApp(ctx, { as: DIRECTOR, vp: VP.phone, coach: true });
  eq(await p.getAttribute('html', 'data-layout'), 'narrow', 'レイアウト');
  // スマートフォンの園長は「自園のやること」から始まる（一覧ボードはタブで切り替え）
  eq(await p.getAttribute(T('tab-mine'), 'aria-selected'), 'true', 'スマートフォンの園長の最初のタブ');
  await p.click(T('tab-board'));
  await p.waitForSelector(T('matrix'));
  await shot(p, ctx, '50-director-phone-board');
  await row(p, 'ストレスチェック').locator(T('matrix-cell') + '[data-nid="n03"]').click();   // 行の大半はマス
  await p.waitForSelector('#pane-detail.open');
  await p.waitForSelector(T('btn-back'));
  await p.waitForTimeout(300);
  eq(await p.$eval('#sheet-scroll', (e) => e.scrollTop), 0, 'スマートフォンで連絡を開いたときのスクロール位置（先頭から表示）');
  ok(await inView(p, T('detail-title'), '#sheet-scroll'), 'スマートフォンで連絡を開いたときにタイトルが見えません');
  await shot(p, ctx, '51-director-phone-detail');
  await p.locator(T('action-card')).scrollIntoViewIfNeeded();
  await shot(p, ctx, '51a-director-phone-action');
  await p.click(T('btn-ack'));
  await waitSnack(p, '確認済みにしました');
  await p.waitForSelector(T('done-box'));
  await shot(p, ctx, '52-director-phone-ack-done');
  await p.click(T('btn-back'));
  await p.waitForSelector('#pane-detail:not(.open)', { state: 'attached' });
  await p.click(T('tab-mine'));
  await p.waitForSelector(T('mine-list'));
  await shot(p, ctx, '53-director-phone-mine');
  await p.click(T('btn-help'));
  await p.waitForSelector(T('help-dialog') + '[open]');
  await shot(p, ctx, '53a-director-phone-help');
  await p.click(T('help-close'));
  // 提出フォーム（スマートフォン）
  await p.locator(T('mine-item'), { hasText: 'ヒヤリハット' }).first().click();
  await p.waitForSelector('#pane-detail.open');
  await p.waitForSelector(T('field-nearmiss'));
  await p.locator(T('action-card')).scrollIntoViewIfNeeded();
  await shot(p, ctx, '54-director-phone-submit');

  p = await openApp(ctx, { as: ADMIN, vp: VP.phone });
  await shot(p, ctx, '55-admin-phone-board');
  await p.click(T('btn-new-notice'));
  await p.waitForSelector(T('editor') + '[open]');
  await p.click(T('ed-rt-submit'));
  await p.click(T('ed-quick-count'));
  await shot(p, ctx, '56-admin-phone-editor');
  await p.click(T('ed-close'));
  // 変更があるので破棄の確認
  await p.waitForSelector(T('dialog-basic') + '[open]');
  await p.click(T('dialog-ok'));
  await p.waitForSelector(T('editor') + ':not([open])', { state: 'attached' });
  await p.click(T('tab-settings'));
  await p.waitForSelector(T('settings'));
  await shot(p, ctx, '57-admin-phone-settings');
});

/* ===== ミニ表示 390×220 ===== */
scenario('mini-390x220', async (ctx) => {
  await resetData();
  let p = await openApp(ctx, { as: DIRECTOR, vp: VP.mini });
  eq(await p.getAttribute('html', 'data-layout'), 'mini', 'レイアウト');
  eq((await p.textContent(T('mini-count'))).trim(), '3', '東江の未対応件数');
  const href = await p.getAttribute(T('mini-open'), 'href');
  ok(/^http:\/\/localhost:\d+\//.test(href), '「大きな画面で開く」のリンク: ' + href);
  eq(await p.getAttribute(T('mini-open'), 'target'), '_blank', '「大きな画面で開く」は新しいタブ');
  await shot(p, ctx, '60-director-mini');
  p = await openApp(ctx, { as: VIEWER, vp: VP.mini });
  await shot(p, ctx, '61-viewer-mini');
  p = await openApp(ctx, { as: ADMIN, vp: VP.mini });
  await shot(p, ctx, '62-admin-mini');
});

/* ===== ダークモード 1280×720 ===== */
scenario('dark-1280', async (ctx) => {
  await resetData();
  let p = await openApp(ctx, { as: DIRECTOR, vp: VP.desktop, dark: true });
  await selectRow(p, 'ヒヤリハット');
  await shot(p, ctx, '70-director-dark-submit');
  await selectRow(p, '避難訓練');
  await shot(p, ctx, '71-director-dark-board');
  p = await openApp(ctx, { as: ADMIN, vp: VP.desktop, dark: true });
  await selectRow(p, '避難訓練');
  await p.locator('#status-card [data-act="sc-toggle"]').first().click();
  await p.locator('#status-card .sc-exp').first().scrollIntoViewIfNeeded();
  await shot(p, ctx, '72-admin-dark-detail');
  await noHorizontalOverflow(p, '#pane-detail', '72-admin-dark-detail', ctx);
  await p.click(T('btn-new-notice'));
  await p.waitForSelector(T('editor') + '[open]');
  await p.click(T('ed-rt-submit'));
  await p.click(T('ed-quick-yesno'));
  await p.click(T('ed-all-targets'));
  await shot(p, ctx, '73-admin-dark-editor');
  await p.click(T('ed-close'));
  await p.waitForSelector(T('dialog-basic') + '[open]');
  await shot(p, ctx, '74-admin-dark-discard-dialog');
  await p.click(T('dialog-ok'));
  await p.click(T('tab-responses'));
  await p.waitForSelector(T('resp-table'));
  await shot(p, ctx, '75-admin-dark-responses');
  await p.click(T('tab-settings'));
  await p.waitForSelector(T('settings'));
  await shot(p, ctx, '76-admin-dark-settings');
  await p.click(T('btn-help'));
  await p.waitForSelector(T('help-dialog') + '[open]');
  await shot(p, ctx, '77-admin-dark-help');
});

/* ===== デモ（demo/demo.html：file:// で開く 1 ファイル版） ===== */
scenario('demo', async (ctx) => {
  let file = DEMO_FILE ? path.resolve(DEMO_FILE) : path.join(os.tmpdir(), 'honbu-board-e2e-demo-' + process.pid + '.html');
  if (!DEMO_FILE) execFileSync(process.execPath, [path.join(__dirname, 'build-demo.js'), '--out', file], { cwd: ROOT, stdio: 'pipe' });
  ok(fs.existsSync(file), 'デモのファイルがありません: ' + file);
  const context = await browser.newContext({ viewport: { width: 1280, height: 764 }, deviceScaleFactor: 1, locale: 'ja-JP', timezoneId: 'Asia/Tokyo', reducedMotion: 'reduce' });
  ctx.contexts.push(context);
  context.setDefaultTimeout(15000);
  await context.addInitScript(() => { try { localStorage.setItem('honbuBoard.v2.coachDismissed', '1'); } catch (e) { /* 無視 */ } });
  const page = await context.newPage();
  page.on('pageerror', (e) => ctx.errors.push('pageerror: ' + (e && e.stack || e)));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const loc = m.location() || {};
    if (isFontNoise(m.text(), loc.url)) return;
    ctx.errors.push('console.error: ' + m.text());
  });
  await page.goto('file://' + file, { waitUntil: 'commit', timeout: 45000 });
  const app = page.frameLocator('#app');
  await app.locator(T('matrix')).waitFor({ timeout: 45000 });
  // 表示ユーザーを東江こども園の園長に切り替える
  await page.selectOption('#persona', DIRECTOR);
  await app.locator(T('account-chip'), { hasText: '東江' }).waitFor();
  await app.locator(T('matrix')).waitFor();
  const r = app.locator(T('matrix-row'), { hasText: 'ストレスチェック' }).first();
  await r.locator('.mx-t').click();
  await app.locator(T('btn-ack')).click();
  await app.locator(T('snackbar'), { hasText: '確認済みにしました' }).waitFor();
  await app.locator(T('done-box')).waitFor();
  eq(await r.locator(T('matrix-cell') + '[data-nid="n01"]').getAttribute('data-state'), 'done', 'デモ：確認後の東江のマス');
  await page.waitForTimeout(250);
  const file1 = path.join(SHOTS, '80-demo-director.png');
  await page.screenshot({ path: file1 });
  shots.push(path.relative(ROOT, file1));
  await app.locator(T('snackbar-action')).click();
  await app.locator(T('btn-ack')).waitFor();
  // 本部管理者に戻して、送信メールのダイアログと「初期状態に戻す」
  await page.selectOption('#persona', { index: 0 });
  await app.locator(T('btn-new-notice')).waitFor();
  await page.click('#mails');
  await page.waitForSelector('#mail-dialog[open]');
  await page.click('#mail-close');
  await page.click('#reset');
  await app.locator(T('matrix')).waitFor();
  const file2 = path.join(SHOTS, '81-demo-admin.png');
  await page.waitForTimeout(250);
  await page.screenshot({ path: file2 });
  shots.push(path.relative(ROOT, file2));
  if (!DEMO_FILE) { try { fs.unlinkSync(file); } catch (e) { /* 無視 */ } }
});

/* ---------------------------------------------------------------------
 * 実行
 * --------------------------------------------------------------------- */
async function runScenario(sc) {
  const ctx = { name: sc.name, errors: [], contexts: [] };
  currentScenario = sc.name;
  const t0 = Date.now();
  let failure = null;
  try {
    await sc.fn(ctx);
  } catch (e) {
    failure = e;
  }
  // 失敗時は、開いている最後のページのスクリーンショットを残す
  if (failure) {
    try {
      const last = ctx.contexts[ctx.contexts.length - 1];
      const pages = last ? last.pages() : [];
      if (pages.length) {
        const file = path.join(SHOTS, 'FAIL-' + sc.name + '.png');
        await pages[pages.length - 1].screenshot({ path: file });
        shots.push(path.relative(ROOT, file));
      }
    } catch (e) { /* 無視 */ }
  }
  for (const c of ctx.contexts) { try { await c.close(); } catch (e) { /* 無視 */ } }
  const errors = ctx.errors.slice();
  if (failure) errors.unshift((failure instanceof E2EError ? '' : '例外: ') + (failure instanceof E2EError ? failure.message : (failure && failure.stack || failure)));
  const res = { name: sc.name, ok: !errors.length, errors, ms: Date.now() - t0 };
  results.push(res);
  const mark = res.ok ? C.green + '✓' : C.red + '✗';
  console.log(mark + ' ' + sc.name + C.reset + C.dim + ' (' + (res.ms / 1000).toFixed(1) + 's)' + C.reset);
  errors.forEach((e) => console.log(C.red + '    - ' + String(e).split('\n').slice(0, 6).join('\n      ') + C.reset));
}

async function main() {
  if (LIST) { scenarios.forEach((s) => console.log(s.name)); return 0; }
  const list = scenarios.filter((s) => !ONLY || s.name.indexOf(ONLY) >= 0);
  if (!list.length) { console.error('該当するシナリオがありません: ' + ONLY); return 2; }
  fs.mkdirSync(SHOTS, { recursive: true });
  // 前回のスクリーンショットを消す（--only のときは対象シナリオの分だけ残る）
  if (!ONLY) fs.readdirSync(SHOTS).filter((f) => /\.png$/.test(f)).forEach((f) => fs.unlinkSync(path.join(SHOTS, f)));

  console.log(C.bold + '本部掲示板 v2 — E2E（Playwright）' + C.reset);
  await startDevServer();
  console.log(C.dim + '  dev server ' + server.url + C.reset);
  browser = await chromium.launch();
  try {
    for (const sc of list) await runScenario(sc);
  } finally {
    await browser.close().catch(() => {});
  }
  // サーバー側：握りつぶされた console.error・ロックの外での書き込み・Date の戻り値など（最後のシナリオの分）
  await collectServerIssues(currentScenario);
  server.gasErrors.forEach((l) => extraErrors.push('サーバーのログ: ' + l));
  stopDevServer();

  const failed = results.filter((r) => !r.ok);
  console.log('');
  console.log('スクリーンショット ' + shots.length + '枚 → ' + path.relative(process.cwd(), SHOTS) + '/');
  if (extraErrors.length) {
    console.log(C.red + 'サーバー側の問題:' + C.reset);
    Array.from(new Set(extraErrors)).forEach((e) => console.log(C.red + '  - ' + e + C.reset));
  }
  const total = results.length;
  const passed = total - failed.length;
  const allOk = !failed.length && !extraErrors.length;
  console.log((allOk ? C.green : C.red) + C.bold + passed + ' / ' + total + ' シナリオ成功' + (extraErrors.length ? '（サーバー側の問題 ' + extraErrors.length + '件）' : '') + C.reset);
  return allOk ? 0 : 1;
}

process.on('SIGINT', () => { stopDevServer(); process.exit(130); });
main().then((code) => { process.exitCode = code; }, (e) => {
  console.error(C.red + 'E2E を実行できません: ' + (e && e.stack || e) + C.reset);
  stopDevServer();
  process.exitCode = 1;
});
