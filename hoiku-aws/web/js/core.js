// 画面の土台：サーバーとのやりとり、ページの切りかえ、共通の部品（お知らせ・小窓）、外わく。
import { icon, mascot, burst, reduceMotion } from './icons.js';

export const S = { me: null, org: null, today: '', fiscalYear: 0, classes: [], auditors: [], unlocks: [], aiReal: false, kids: false };
try { S.kids = sessionStorage.getItem('hoiku_kids') === '1'; } catch { /* 使えない環境では、こどもモードは覚えない */ }
/** こどもモード：あそびば から出られないようにする（読み込み直しても続く） */
export function setKids(on) { S.kids = !!on; try { sessionStorage.setItem('hoiku_kids', on ? '1' : ''); } catch { /* 上と同じ */ } }
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const ROLE = { hq: '本部', director: '園長', chief: '主任', staff: '保育士' };
export const isLeader = () => ['director', 'chief'].includes(S.me?.role);
export const isHq = () => S.me?.role === 'hq';
export const unlocked = (key) => !!S.unlocks.find((u) => u.key === key && u.open);

/* ---------- 端末に残す小さな覚え書き（法人コードなど。個人の情報は入れない） ---------- */
export const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* 保存できない環境では何もしない */ } },
};

/* ---------- サーバーとのやりとり ---------- */
export class ApiError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
export async function api(path, opts = {}) {
  const init = { method: opts.method ?? (opts.body || opts.form ? 'POST' : 'GET'), headers: { 'x-hoiku': '1' }, credentials: 'same-origin' };
  if (opts.form) init.body = opts.form;
  else if (opts.body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
  let res;
  try { res = await fetch('/api' + path, init); } catch { throw new ApiError(0, 'OFFLINE', 'つながりませんでした。電波のようすを確かめて、もう一度ためしてください。'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = data.error ?? {};
    if (res.status === 401 && e.code === 'NEED_LOGIN' && S.me) { S.me = null; toLogin('しばらく使っていなかったので、ログアウトしました。'); }
    throw new ApiError(res.status, e.code ?? 'ERROR', e.message ?? 'うまくいきませんでした。もう一度ためしてください。');
  }
  return data;
}
/** 答えが少しずつ流れてくる呼び出し（相談） */
export async function apiStream(path, body, on) {
  const res = await fetch('/api' + path, { method: 'POST', headers: { 'x-hoiku': '1', 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) });
  if (!res.ok || !res.body) { const d = await res.json().catch(() => ({})); throw new ApiError(res.status, d.error?.code ?? 'ERROR', d.error?.message ?? 'うまくいきませんでした。もう一度ためしてください。'); }
  const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
  for (;;) {
    const { value, done } = await reader.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      let ev = 'message'; const data = [];
      for (const line of block.split('\n')) { if (line.startsWith('event:')) ev = line.slice(6).trim(); else if (line.startsWith('data:')) data.push(line.slice(5).trim()); }
      if (!data.length) continue;
      let obj = {}; try { obj = JSON.parse(data.join('\n')); } catch { /* こわれた行はとばす */ }
      on(ev, obj);
    }
  }
}

/* ---------- 共通の部品 ---------- */
let toastTimer = 0;
export const UI = {
  toast(msg, err) {
    const t = $('#toast'); t.textContent = msg; t.classList.toggle('err', !!err); t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, err ? 6000 : 3200);
  },
  error(e) { UI.toast(e?.message || 'うまくいきませんでした。', true); },
  /** 小窓。閉じると resolve。中の [data-close] で閉じる。 */
  modal(title, html, opts = {}) {
    const wrap = document.createElement('div'); wrap.className = 'modal';
    wrap.innerHTML = `<div class="modal-box ${opts.wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="modal-head"><h2>${esc(title)}</h2><button class="btn btn-ghost btn-icon" data-close aria-label="閉じる">${icon('x')}</button></div>
      <div class="modal-body">${html}</div></div>`;
    document.body.appendChild(wrap);
    const prev = document.activeElement;
    const close = (v) => { wrap.remove(); document.removeEventListener('keydown', onKey); prev?.focus?.(); m.resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape' && !opts.sticky) close(); };
    document.addEventListener('keydown', onKey);
    wrap.addEventListener('click', (e) => { if (e.target === wrap && !opts.sticky) close(); const c = e.target.closest('[data-close]'); if (c) close(c.dataset.close || undefined); });
    const m = { el: wrap, close, done: null, resolve: null };
    m.done = new Promise((r) => { m.resolve = r; });
    setTimeout(() => ($('[autofocus]', wrap) || $('.modal-head button', wrap))?.focus(), 30);
    return m;
  },
  async confirm(title, text, okLabel = 'はい', danger = false) {
    const m = UI.modal(title, `<p>${esc(text)}</p><div class="btn-row end" style="margin-top:16px"><button class="btn" data-close>やめる</button><button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-close="ok">${esc(okLabel)}</button></div>`);
    return (await m.done) === 'ok';
  },
  /** ボタンを押している間、二度押しを防ぐ */
  async busy(btn, fn) {
    if (btn?.disabled) return; if (btn) { btn.disabled = true; btn.classList.add('busy'); }
    try { return await fn(); } catch (e) { UI.error(e); } finally { if (btn) { btn.disabled = false; btn.classList.remove('busy'); } }
  },
  loading: (text = 'よみこみ中…') => `<div class="empty"><div class="spinner"></div><p>${esc(text)}</p></div>`,
  empty: (title, text = '') => `<div class="empty"><h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ''}</div>`,
};
export const fmtDate = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? '')); if (!m) return ''; const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); return `${+m[2]}月${+m[3]}日（${'日月火水木金土'[d.getUTCDay()]}）`; };
export const fmtWhen = (ts) => { const d = new Date(ts); if (isNaN(d)) return ''; const now = new Date(); const same = d.toDateString() === now.toDateString(); const hm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; return same ? `きょう ${hm}` : `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`; };
export const STATUS_CHIP = { draft: 'draft', done: 'ok', requested: 'submitted', confirmed: 'approved', returned: 'returned', recheck: 'recheck' };
export const statusChip = (d) => `<span class="chip ${STATUS_CHIP[d.status] ?? ''}">${esc(d.statusLabel ?? d.status)}</span>`;

/* ---------- ページの切りかえ ---------- */
const routes = [];
let cleanup = null; let guard = null;
export function route(pattern, handler, opts = {}) {
  const keys = []; const re = new RegExp('^' + pattern.replace(/:[a-z]+/gi, (k) => { keys.push(k.slice(1)); return '([^/]+)'; }) + '/?$');
  routes.push({ re, keys, handler, opts });
}
/** 書きかけがあるときに、はなれる前にたずねるための関数を置く（null で外す） */
export function setGuard(fn) { guard = fn; }
export async function go(path, opts = {}) {
  if (guard && !opts.force) { const ok = await guard(); if (!ok) return; }
  guard = null;
  if (opts.replace) history.replaceState({}, '', path); else history.pushState({}, '', path);
  await render();
}
export function back(fallback = '/') { if (history.length > 1) history.back(); else go(fallback); }
window.addEventListener('popstate', () => { guard = null; render(); });
window.addEventListener('beforeunload', (e) => { if (guard) { e.preventDefault(); e.returnValue = ''; } });

export function toLogin(message) {
  const code = S.org?.code || store.get('hoiku_org') || '';
  if (message) sessionStorage.setItem('hoiku_msg', message);
  history.replaceState({}, '', code ? `/o/${code}` : '/login'); render();
}

export async function render() {
  let path = location.pathname;
  if (S.kids && !path.startsWith('/play')) { history.pushState({}, '', '/play'); path = '/play'; }
  if (cleanup) { try { cleanup(); } catch { /* 片づけの失敗は気にしない */ } cleanup = null; }
  for (const r of routes) {
    const m = r.re.exec(path); if (!m) continue;
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    if (r.opts.public) { document.getElementById('app').className = ''; cleanup = (await r.handler(params, document.getElementById('app'))) || null; return; }
    if (!S.me) { if (!(await loadMe())) { toLogin(); return; } }
    if (S.me.mustChange && path !== '/first') { history.replaceState({}, '', '/first'); return render(); }
    if (r.opts.bare) { cleanup = (await r.handler(params, document.getElementById('app'))) || null; return; }
    Shell.mount(); Shell.mark(path, r.opts.title);
    const view = $('#view'); view.innerHTML = UI.loading(); window.scrollTo(0, 0);
    try { cleanup = (await r.handler(params, view)) || null; }
    catch (e) { if (S.me) view.innerHTML = `<div class="card"><h2>${icon('alert')}ひらけませんでした</h2><p>${esc(e.message || '')}</p><div class="btn-row"><button class="btn btn-primary" id="err-home">ホームへ</button></div></div>`; $('#err-home')?.addEventListener('click', () => go('/')); }
    return;
  }
  history.replaceState({}, '', '/'); return render();
}

export async function loadMe() {
  try {
    const d = await api('/me');
    Object.assign(S, { me: d.user, org: d.org, today: d.today, fiscalYear: d.fiscalYear, classes: d.classes, auditors: d.auditors, unlocks: d.unlocks, aiReal: d.aiReal });
    store.set('hoiku_org', d.org.code);
    document.documentElement.classList.toggle('quiet', !!d.user.prefs?.quiet);
    Idle.start();
    return true;
  } catch { S.me = null; return false; }
}
export async function logout(message) {
  Idle.stop(); const code = S.org?.code;
  try { await api('/logout', { method: 'POST' }); } catch { /* つながらなくても、画面はログイン前に戻す */ }
  S.me = null; guard = null; Shell.unmount();
  if (code) store.set('hoiku_org', code);
  toLogin(message);
}

/* ---------- しばらく使わないと、自動でログアウト（みんなで使う端末のため） ---------- */
const Idle = {
  last: Date.now(), timer: 0,
  touch() { Idle.last = Date.now(); },
  start() {
    Idle.stop(); Idle.last = Date.now();
    if (S.me?.personal) return;
    for (const ev of ['pointerdown', 'keydown', 'scroll']) window.addEventListener(ev, Idle.touch, { passive: true, capture: true });
    Idle.timer = setInterval(() => { if (S.me && !S.kids && Date.now() - Idle.last > (S.org?.settings?.idleMinutes ?? 15) * 60000) logout('しばらく使っていなかったので、ログアウトしました。'); }, 20000);
  },
  stop() { clearInterval(Idle.timer); for (const ev of ['pointerdown', 'keydown', 'scroll']) window.removeEventListener(ev, Idle.touch, { capture: true }); },
};

/* ---------- 外わく（上の帯・下のタブ・横のメニュー） ---------- */
/** 役割ごとのメニュー。下のタブは 4 つまで。ほかは「メニュー」と横のメニューに出す。 */
export function navItems() {
  const r = S.me.role; const items = [{ id: 'home', path: '/', icon: 'home', label: 'ホーム', tab: true, color: 'orange' }];
  items.push({ id: 'consult', path: '/consult', icon: 'chat', label: 'AIに相談', tab: true, color: 'indigo', sub: '資料を読んで、出典つきで答えます' });
  if (r !== 'hq') items.push({ id: 'docs', path: '/docs', icon: 'edit', label: '書類', tab: true, color: 'green', sub: '園の書式にそのまま記入します' });
  if (r === 'hq') items.push({ id: 'materials', path: '/materials', icon: 'folder', label: '資料', tab: true, color: 'brown', sub: 'AI が読む資料を登録します' });
  else items.push({ id: 'materials', path: '/materials', icon: 'folder', label: '資料', color: 'brown', sub: r === 'staff' ? 'AI が読んでいる資料を見られます' : 'AI が読む資料を登録します' });
  if (r !== 'staff') items.push({ id: 'templates', path: '/templates', icon: 'layout', label: '書式', color: 'blue', sub: '園の Excel・Word の書式を登録します' });
  if (r === 'hq') items.push({ id: 'docs', path: '/docs', icon: 'doc', label: '園の書類', color: 'green', sub: '園で作られた書類を見られます' });
  if (r !== 'staff') items.push({ id: 'people', path: '/people', icon: 'users', label: r === 'hq' ? '園・クラス・職員' : 'クラスと職員', color: 'purple', sub: '基本のデータを整えます' });
  if (S.me.canAudit) items.push({ id: 'audit', path: '/audit', icon: 'shield', label: '相談履歴', color: 'gray', sub: '権限のある人だけが見られます' });
  if (r === 'hq') items.push({ id: 'usage', path: '/usage', icon: 'chart', label: '利用のようす', color: 'teal', sub: '園ごとの使われ方（数だけ）' });
  items.push({ id: 'play', path: '/play', icon: 'sparkle', label: 'あそびば', color: 'pink', sub: '子どもといっしょに さわって あそべます' });
  items.push({ id: 'settings', path: '/settings', icon: 'settings', label: '設定', color: 'gray', sub: 'パスワード・しずかモードなど' });
  return items;
}
export const Shell = {
  mounted: false,
  mount() {
    if (Shell.mounted && $('#view')) return;
    const u = S.me; const items = navItems(); const tabs = items.filter((i) => i.tab).slice(0, 3);
    const where = u.role === 'hq' ? '本部' : u.nurseryName;
    document.getElementById('app').className = '';
    document.getElementById('app').innerHTML = `
      <div class="shell">
        <nav class="sidebar" aria-label="メニュー">
          <div class="side-brand"><span class="brand-mark">ほ</span><div><b>ほいくAI</b><small>${esc(S.org.name)}</small></div></div>
          <div class="side-blocks" aria-hidden="true"><span>ほ</span><span>い</span><span>く</span><span>A</span><span>I</span></div>
          <div id="side-nav">${items.map((i) => `<button class="side-link" data-path="${i.path}" style="--sc:var(--cr-${i.color})">${icon(i.icon)}<span>${esc(i.label)}</span></button>`).join('')}</div>
          <div class="side-toybox" id="toybox">${['mimi', 'piyo', 'mojapo', 'moko', 'ho'].map((m, i) => mascot(m, '', 'side-m' + (i + 1))).join('')}<div class="side-box"></div></div>
        </nav>
        <div class="main">
          <header class="topbar">
            <button class="btn btn-ghost btn-icon" id="btn-back" aria-label="戻る">${icon('back')}</button>
            <div class="brand" id="brand"><span class="brand-mark">ほ</span></div>
            <h1 id="page-title"></h1>
            <button class="who" id="btn-who" aria-label="${esc(u.name)}さんでログイン中。交代・ログアウト">
              <span class="who-name"><b>${esc(u.name)}</b><small>${esc(u.role === 'hq' ? where : ROLE[u.role] + '・' + where)}</small></span><span class="who-swap">${icon('user')}交代</span>
            </button>
          </header>
          <main class="content" id="view"></main>
        </div>
        <nav class="bottomnav" aria-label="メニュー">
          ${tabs.map((i) => `<button data-path="${i.path}">${icon(i.icon)}<span>${esc(i.label)}</span></button>`).join('')}
          <button data-path="/menu">${icon('menu')}<span>メニュー</span></button>
        </nav>
      </div>`;
    $$('[data-path]', document.getElementById('app')).forEach((b) => { if (b.closest('.sidebar, .bottomnav')) b.onclick = () => go(b.dataset.path); });
    $('#btn-back').onclick = () => back('/');
    $('#btn-who').onclick = Shell.who;
    $('#toybox').style.pointerEvents = 'auto';
    $('#toybox').addEventListener('click', (e) => { const m = e.target.closest('.mascot'); if (!m) return; m.classList.remove('poke'); void m.getBoundingClientRect(); m.classList.add('poke'); burst(e.clientX, e.clientY, 8); });
    Shell.mounted = true;
    // かざりの小さな しかけ（旗・おひさま・でんしゃ など）。読みこめなくても、仕事の画面はそのまま使える
    import('./surprise.js').then((m) => m.startSurprise()).catch(() => {});
  },
  unmount() { Shell.mounted = false; import('./surprise.js').then((m) => m.stopSurprise()).catch(() => {}); },
  mark(path, title) {
    const top = '/' + (path.split('/')[1] || '');
    $$('.side-link, .bottomnav button').forEach((b) => b.classList.toggle('on', b.dataset.path === top || (b.dataset.path === '/menu' && !$$('.bottomnav button').some((x) => x.dataset.path === top) && b.closest('.bottomnav'))));
    Shell.title(title ?? '');
    $('#btn-back').style.visibility = path === '/' ? 'hidden' : '';
    $('#brand').style.display = path === '/' ? '' : 'none';
  },
  title(t) { const h = $('#page-title'); if (h) h.textContent = t; document.title = t ? `${t}｜ほいくAI` : 'ほいくAI'; },
  /** いまログインしている人を見せて、ワンタップで交代できるようにする */
  async who() {
    const u = S.me;
    const m = UI.modal('いま使っている人', `<div class="who-card">${mascot(u.prefs?.buddy || 'piyo', 'wave')}<div><b>${esc(u.name)}</b> さん<br><span class="muted small">${esc(u.role === 'hq' ? '本部' : ROLE[u.role] + '・' + u.nurseryName)}</span></div></div>
      <p class="muted small">ほかの人が使うときは、ここで交代してください。相談の内容は、次の人には見えません。</p>
      <div class="stack"><button class="btn btn-primary btn-lg btn-block" data-close="out">${icon('user')}交代する（ログアウト）</button><button class="btn btn-block" data-close>このまま使う</button></div>`);
    if ((await m.done) === 'out') { if (guard && !(await guard())) return; logout(); }
  },
};
export { icon, mascot, burst, reduceMotion };
