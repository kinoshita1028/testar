// ログイン（法人コード → ログインID とパスワード）と、はじめてのパスワード決め。
import { S, $, esc, api, go, store, UI, loadMe, icon, mascot, burst } from './core.js';

const welcome = () => `<div class="welcome" aria-hidden="true">${mascot('piyo', 'wave')}${mascot('mojapo', 'cheer')}${mascot('mimi', '')}</div>`;
const playDoor = `<button class="play-door" id="to-play"><span class="pd-art" aria-hidden="true">${mascot('moko', 'cheer')}</span><span><b>あそぶ</b><small>ログインしなくても、子どもと あそべます</small></span></button>`;

/** 法人コードを入れる（はじめの 1 回だけ。次からは /o/コード を開く） */
export async function orgView(_p, app) {
  const saved = store.get('hoiku_org');
  if (saved && location.pathname !== '/login') { history.replaceState({}, '', `/o/${saved}`); return loginView({ code: saved }, app); }
  document.title = 'ほいくAI';
  app.innerHTML = `<div class="content login">${welcome()}
    <div class="card"><h2>${icon('home')}ほいくAI</h2>
      <p>法人から伝えられた「法人コード」を入れてください。</p>
      <form id="f"><div class="field"><label for="code">法人コード</label><input class="input" id="code" autocomplete="organization" autocapitalize="none" spellcheck="false" placeholder="例：mihon" value="${esc(saved ?? '')}" required></div>
      <p class="field-err" id="err" hidden></p>
      <button class="btn btn-primary btn-lg btn-block">つぎへ</button></form></div>${playDoor}</div>`;
  $('#to-play').onclick = () => go('/play');
  $('#f').onsubmit = async (e) => {
    e.preventDefault(); const code = $('#code').value.trim().toLowerCase(); if (!code) return;
    try { await api(`/org/${encodeURIComponent(code)}`); store.set('hoiku_org', code); go(`/o/${code}`); } catch (er) { $('#err').textContent = er.message; $('#err').hidden = false; }
  };
}

export async function loginView({ code }, app) {
  let org;
  try { org = await api(`/org/${encodeURIComponent(code)}`); } catch { store.set('hoiku_org', ''); history.replaceState({}, '', '/login'); return orgView({}, app); }
  store.set('hoiku_org', code); S.org = { code, name: org.name };
  const msg = sessionStorage.getItem('hoiku_msg'); sessionStorage.removeItem('hoiku_msg');
  document.title = `${org.name}｜ほいくAI`;
  app.innerHTML = `<div class="content login">${welcome()}
    <div class="card"><h2>${icon('user')}ログイン</h2>
      <p class="login-org">${esc(org.name)}</p>
      ${msg ? `<div class="notice ok small">${icon('check')}<div>${esc(msg)}</div></div>` : ''}
      <form id="f" autocomplete="on">
        <div class="field"><label for="lid">ログインID</label><input class="input" id="lid" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required></div>
        <div class="field"><label for="pw">パスワード</label><input class="input" id="pw" name="password" type="password" autocomplete="current-password" required></div>
        ${org.allowPersonal ? `<label class="check small"><input type="checkbox" id="personal"><span>自分だけが使う端末なので、ログインしたままにする<br><span class="hint">園のタブレットなど、みんなで使う端末では入れないでください。</span></span></label>` : ''}
        <p class="field-err" id="err" hidden></p>
        <button class="btn btn-primary btn-lg btn-block" id="go">ログイン</button>
      </form>
      <p class="tiny" style="margin-top:14px">パスワードを忘れたときは、園長・本部の人に「新しいパスワード」を出してもらってください。<br><a href="/login" id="other">ほかの法人コードで入る</a></p>
    </div>${playDoor}</div>`;
  $('#to-play').onclick = () => go('/play');
  $('#other').onclick = (e) => { e.preventDefault(); store.set('hoiku_org', ''); history.pushState({}, '', '/login'); orgView({}, app); };
  $('.welcome').onclick = (e) => burst(e.clientX, e.clientY, 10);
  $('#lid').focus();
  $('#f').onsubmit = async (e) => {
    e.preventDefault(); const btn = $('#go'); btn.disabled = true; $('#err').hidden = true;
    try {
      await api('/login', { body: { orgCode: code, loginId: $('#lid').value.trim(), password: $('#pw').value, personal: !!$('#personal')?.checked } });
      if (await loadMe()) go('/', { replace: true });
    } catch (er) { $('#err').textContent = er.message; $('#err').hidden = false; $('#pw').value = ''; $('#pw').focus(); } finally { btn.disabled = false; }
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
