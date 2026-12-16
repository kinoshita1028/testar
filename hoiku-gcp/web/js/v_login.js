// ログイン（4 つの入り方）と、はじめてのパスワード決め。
//   1. 法人コード → ログインID とパスワード（園の共有アカウントは これ）  2. メールアドレスとパスワード
//   3. Google でログイン  4. Microsoft でログイン（3・4 は、提供元が設定したときだけボタンが出る。登録済みのメールと一致した人だけ入れる）
import { S, $, esc, api, go, store, UI, loadMe, icon, burst, setOrgTheme } from './core.js';

import { sprout } from './portal-art.js';

const tryDemo = async () => (await api('/demo').catch(()=>null))?.enabled ? '<a class="btn btn-primary btn-block try-login" href="/demo">入力せずにデモを試す</a>' : '';
const welcome = () => `<div class="intro">
  <div class="wordmark">${sprout}ほいくAI</div>
  <h1>保育の相談も、書類づくりも。</h1>
  <p>職員・園長・主任・本部、<span>それぞれの仕事をAIがお手伝いします。</span></p>
  <img class="welcome" src="/assets/nursery.png" alt="">
</div>`;
const playDoor = `<button class="play-door" id="to-play"><span class="pd-art" aria-hidden="true"><span class="grove-squirrel"></span></span><b>あそびば</b><small>ログインせずに子どもと遊べます</small>${icon('next')}</button>`;

/* ---------- ほかの入り方（メール・Google・Microsoft） ---------- */
let ssoOpts = null;
const loadOpts = async () => (ssoOpts ??= await api('/login/options').catch(() => ({})));
const SSO_MSG = {
  sso_nomatch: 'このメールアドレスは、ほいくAI に登録されていません。本部の人に、メールアドレスの登録をたのんでください。',
  sso_state: 'もう一度、はじめからログインしてください（時間がたったか、ほかの画面で開かれました）。',
  sso_cancel: 'ログインを とりやめました。',
  sso_unverified: 'このアカウントのメールアドレスは、確かめが済んでいないので使えません。ほかの入り方で入ってください。',
  sso_failed: 'うまくログインできませんでした。少し待ってから、もう一度ためしてください。',
};
/** Google／Microsoft から戻ってきたときの お知らせ（アドレスの ?e= から読む。読んだら消す） */
function ssoMessage() {
  const e = new URLSearchParams(location.search).get('e'); if (!e) return '';
  history.replaceState({}, '', location.pathname);
  return SSO_MSG[e] ? `<div class="notice warn small">${icon('alert')}<div>${esc(SSO_MSG[e])}</div></div>` : '';
}
const others = (o, { mail = true, code = false } = {}) => `<div class="login-others"><p class="login-or"><span>ほかの入り方</span></p>
  ${o.google ? `<a class="btn btn-block sso-btn" href="/api/login/google/start"><span class="sso-mark" aria-hidden="true">G</span>Google でログイン</a>` : ''}
  ${o.microsoft ? `<a class="btn btn-block sso-btn" href="/api/login/microsoft/start"><span class="sso-mark" aria-hidden="true">M</span>Microsoft でログイン</a>` : ''}
  ${mail ? `<button type="button" class="btn btn-block" id="to-mail">${icon('mail')}メールアドレスで入る</button>` : ''}
  ${code ? `<button type="button" class="btn btn-block" id="to-code">${icon('home')}法人コードとログインID で入る</button>` : ''}
  ${o.google || o.microsoft ? '<p class="tiny">Google・Microsoft は、本部が登録したメールアドレスの人だけ入れます（園の共有アカウントは、法人コードとログインID で入ります）。</p>' : ''}</div>`;
const wireOthers = () => { $('#to-mail')?.addEventListener('click', () => go('/login/mail')); $('#to-code')?.addEventListener('click', () => go(store.get('hoiku_org') ? `/o/${store.get('hoiku_org')}` : '/login')); };

/** 法人コードを入れる（はじめの 1 回だけ。次からは /o/コード を開く） */
export async function orgView(_p, app) {
  const saved = store.get('hoiku_org');
  if (saved && location.pathname !== '/login') { history.replaceState({}, '', `/o/${saved}`); return loginView({ code: saved }, app); }
  document.title = 'ほいくAI'; const o = await loadOpts();
  app.innerHTML = `<div class="content login">${welcome()}
    <div class="card"><h2>法人コードでログイン</h2>${await tryDemo()}${ssoMessage()}
      <p>法人から伝えられた「法人コード」を入れてください。</p>
      <form id="f"><div class="field"><label for="code">法人コード</label><input class="input" id="code" autocomplete="organization" autocapitalize="none" spellcheck="false" placeholder="例：mihon" value="${esc(saved ?? '')}" required></div>
      <p class="field-err" id="err" hidden></p>
      <button class="btn btn-primary btn-lg btn-block">つぎへ</button></form>${others(o)}</div>${playDoor}</div>`;
  $('#to-play').onclick = () => go('/play'); wireOthers();
  $('#f').onsubmit = async (e) => {
    e.preventDefault(); const code = $('#code').value.trim().toLowerCase(); if (!code) return;
    try { await api(`/org/${encodeURIComponent(code)}`); store.set('hoiku_org', code); go(`/o/${code}`); } catch (er) { $('#err').textContent = er.message; $('#err').hidden = false; }
  };
}

export async function loginView({ code }, app) {
  let org;
  try { org = await api(`/org/${encodeURIComponent(code)}`); } catch { store.set('hoiku_org', ''); history.replaceState({}, '', '/login'); return orgView({}, app); }
  store.set('hoiku_org', code); S.org = { code, name: org.name };
  setOrgTheme(org.theme);   // ログイン前の画面は、法人の初期設定のデザイン
  const msg = sessionStorage.getItem('hoiku_msg'); sessionStorage.removeItem('hoiku_msg');
  document.title = `${org.name}｜ほいくAI`; const o = await loadOpts();
  app.innerHTML = `<div class="content login">${welcome()}
    <div class="card"><h2>ログイン</h2>
      <p class="login-org">${esc(org.name)}</p>${code === 'mihon' && org.aiSample ? await tryDemo() : ''}
      ${msg ? `<div class="notice ok small">${icon('check')}<div>${esc(msg)}</div></div>` : ''}
      <form id="f" autocomplete="on">
        <div class="field"><label for="lid">ログインID</label><input class="input" id="lid" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required></div>
        <div class="field"><label for="pw">パスワード</label><input class="input" id="pw" name="password" type="password" autocomplete="current-password" required></div>
        ${org.allowPersonal ? `<label class="check small"><input type="checkbox" id="personal"><span>個人の端末でログインを維持する<br><span class="hint">共有端末では選ばないでください。</span></span></label>` : ''}
        <p class="field-err" id="err" hidden></p>
        <button class="btn btn-primary btn-lg btn-block" id="go">ログイン</button>
      </form>
      <p class="tiny" style="margin-top:14px">パスワードの再発行は園長または本部へ。<br><a href="/login" id="other">別の法人コードで入る</a></p>${others(o)}
    </div>${playDoor}</div>`;
  $('#to-play').onclick = () => go('/play'); wireOthers();
  $('#other').onclick = (e) => { e.preventDefault(); store.set('hoiku_org', ''); history.pushState({}, '', '/login'); orgView({}, app); };
  $('.welcome').onclick = (e) => burst(e.clientX, e.clientY, 10);
  $('#lid').focus({ preventScroll: true });
  $('#f').onsubmit = async (e) => {
    e.preventDefault(); const btn = $('#go'); btn.disabled = true; $('#err').hidden = true;
    try {
      await api('/login', { body: { orgCode: code, loginId: $('#lid').value.trim(), password: $('#pw').value, personal: !!$('#personal')?.checked } });
      if (await loadMe()) go('/', { replace: true }); else throw new Error('ログイン状態を確認できません。Cookieを利用できるブラウザで開いてください。');
    } catch (er) { $('#err').textContent = er.message; $('#err').hidden = false; $('#pw').value = ''; $('#pw').focus({ preventScroll: true }); } finally { btn.disabled = false; }
  };
}

/** メールアドレスとパスワードで入る（法人コードは要らない） */
export async function mailLoginView(_p, app) {
  document.title = 'ログイン｜ほいくAI'; const o = await loadOpts();
  app.innerHTML = `<div class="content login">${welcome()}
    <div class="card"><h2>${icon('mail')}メールアドレスで入る</h2>
      <p class="small">本部の人が登録したメールアドレスと、パスワードを入れてください。</p>
      <form id="f" autocomplete="on">
        <div class="field"><label for="em">メールアドレス</label><input class="input" id="em" name="username" type="email" inputmode="email" autocomplete="username" autocapitalize="none" spellcheck="false" required></div>
        <div class="field"><label for="pw">パスワード</label><input class="input" id="pw" name="password" type="password" autocomplete="current-password" required></div>
        <p class="field-err" id="err" hidden></p>
        <button class="btn btn-primary btn-lg btn-block" id="go">ログイン</button>
      </form>
      <p class="tiny" style="margin-top:14px">パスワードを忘れたときは、本部の人に「新しいパスワード」を出してもらってください。</p>${others(o, { mail: false, code: true })}
    </div>${playDoor}</div>`;
  $('#to-play').onclick = () => go('/play'); wireOthers();
  $('#em').focus({ preventScroll: true });
  $('#f').onsubmit = async (e) => {
    e.preventDefault(); const btn = $('#go'); btn.disabled = true; $('#err').hidden = true;
    try {
      await api('/login', { body: { email: $('#em').value.trim(), password: $('#pw').value } });
      if (await loadMe()) go('/', { replace: true }); else throw new Error('ログイン状態を確認できません。Cookieを利用できるブラウザで開いてください。');
    } catch (er) { $('#err').textContent = er.message; $('#err').hidden = false; $('#pw').value = ''; $('#pw').focus({ preventScroll: true }); } finally { btn.disabled = false; }
  };
}

/** はじめてのログイン：自分のパスワードを決める */
export async function firstView(_p, app) {
  if (!S.me.mustChange) return go('/', { replace: true });
  app.innerHTML = `<div class="content login">${welcome()}
    <div class="card"><h2>${icon('shield')}パスワードを決めましょう</h2>
      <p><b>${esc(S.me.name)}</b> さん、ようこそ。<br>もらったパスワードは 1 回きりです。自分だけが知っているパスワードに変えてください。</p>
      <form id="f">
        <input type="text" name="username" autocomplete="username" value="${esc(S.me.loginId)}" hidden>
        <div class="field"><label for="cur">もらったパスワード</label><input class="input" id="cur" type="password" autocomplete="current-password" required></div>
        <div class="field"><label for="nw">新しいパスワード <span class="hint">8 文字以上</span></label><input class="input" id="nw" type="password" autocomplete="new-password" minlength="8" required></div>
        <div class="field"><label for="nw2">もう一度</label><input class="input" id="nw2" type="password" autocomplete="new-password" minlength="8" required></div>
        <p class="field-err" id="err" hidden></p>
        <button class="btn btn-primary btn-lg btn-block">これで決める</button>
      </form></div></div>`;
  $('#f').onsubmit = async (e) => {
    e.preventDefault(); const err = $('#err'); err.hidden = true;
    if ($('#nw').value !== $('#nw2').value) { err.textContent = '2 つのパスワードが ちがいます。'; err.hidden = false; return; }
    try { await api('/password', { body: { current: $('#cur').value, next: $('#nw').value } }); await loadMe(); UI.toast('パスワードを決めました'); go('/', { replace: true }); }
    catch (er) { err.textContent = er.message; err.hidden = false; }
  };
}
