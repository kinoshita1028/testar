// 画面の土台：サーバーとのやりとり、ページの切りかえ、共通の部品（お知らせ・小窓）、外わく。
import { icon, mascot, burst, reduceMotion } from './icons.js';
import { sprout } from './portal-art.js';

export const S = { me: null, org: null, today: '', fiscalYear: 0, classes: [], auditors: [], unlocks: [], aiReal: false, aiSample: false, features: [], storage: { kind: 'builtin', trial: false, folderName: '' }, kids: false, portal: null };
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
/** この機能を使えるか（機能キー。本部が役割ごと・アカウントごとに決める。サーバーでも同じ確かめをする） */
export const can = (key) => Array.isArray(S.features) && S.features.includes(key);

/* ---------- メニューとホームへの差し込み口 ---------- */
// 機能を足す人は、自分の画面のファイルで 1 回呼ぶ：
//   addEntry({ key: 'shift', feature: 'shift_view', title: 'シフト', sub: '今月のシフトを見る', icon: 'calendar', color: 'teal', path: '/shift', home: true })
// feature を使えない人・roles に入らない人には出ない。home: true でホームにカード、tab: true で下のタブの候補。
const entries = [];
export function addEntry(e) {
  if (!e || !e.key || !e.path || !e.title) throw new Error('addEntry: key・path・title が要ります');
  const i = entries.findIndex((x) => x.key === e.key); if (i >= 0) entries[i] = e; else entries.push(e);
}
/** いまの人に見せてよい、差し込まれた入口（home だけにしぼることもできる） */
// ほかに使える指定： when: () => 真偽（機能キーで決められない条件）、menu: false（メニューには出さず、ホームのカードだけ）
/** 役割ごとの、最初の並び（オーナーの決め）。機能キーか入口の key で書く。ここに無いものは、登録した順で後ろに並ぶ。 */
const ROLE_ORDER = {
  staff: ['consult', 'docs', 'play', 'shift_view'],                                               // 職員＝相談／書類／あそび／シフト
  leader: ['ai_search', 'consult', 'docs', 'docs_leader', 'shift_view', 'shift_edit', 'payroll', 'nursery_ops', 'people'],   // 園長・主任＝AI検索／書類／シフト・園運営
  hq: ['labor', 'people', 'org_status', 'docs', 'docs_hq'],                                        // 本部＝労務・職員／各園の状況／書類
};
const roleGroup = () => (S.me?.role === 'hq' ? 'hq' : S.me?.role === 'staff' ? 'staff' : 'leader');
const rankOf = (e, i) => { const o = ROLE_ORDER[roleGroup()]; const a = o.indexOf(e.feature), b = o.indexOf(e.key); const r = Math.min(a < 0 ? 99 : a, b < 0 ? 99 : b); return r * 1000 + i; };
/** いまの人に見せてよい入口を、役割ごとの最初の並びで返す（home だけ・メニューだけ にしぼることもできる） */
export const entriesFor = (opts = {}) => (S.me ? entries.map((e, i) => [e, rankOf(e, i)])
  .filter(([e]) => (!e.feature || can(e.feature)) && (!e.roles || e.roles.includes(S.me.role)) && (!e.when || e.when()) && (!opts.home || e.home) && (!opts.menu || e.menu !== false))
  .sort((a, b) => a[1] - b[1]).map(([e]) => e) : []);
/** ホームのカードを、自分の並べ替え（お気に入り → 自分の順 → 最初の並び）にして返す。隠したものは入らない。 */
export function homeEntries(prefs = S.me?.prefs?.home) {
  const p = { order: prefs?.order ?? [], fav: prefs?.fav ?? [], hidden: prefs?.hidden ?? [] };
  const pos = (k) => { const f = p.fav.indexOf(k); if (f >= 0) return f; const o = p.order.indexOf(k); return o >= 0 ? 100 + o : 10000; };
  return entriesFor({ home: true }).filter((e) => !p.hidden.includes(e.key)).map((e, i) => [e, pos(e.key), i]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map(([e]) => e);
}

/* ---------- はじめから ある入口（ほかの担当は、自分のファイルで addEntry を呼んで足す） ---------- */
const NOT_HQ = ['director', 'chief', 'staff']; const LEADERS = ['director', 'chief'];
[
  { key: 'consult', feature: 'consult', title: 'AIに相談', sub: '資料を読んで、出典つきで答えます', icon: 'chat', color: 'indigo', path: '/consult', tab: true, home: true },
  { key: 'docs', feature: 'docs', roles: NOT_HQ, title: '書類', sub: '園の書式にそのまま記入します', icon: 'edit', color: 'green', path: '/docs', tab: true },
  { key: 'docs_new', feature: 'docs', roles: NOT_HQ, title: '書類をつくる', sub: 'メモから、園の書式に記入', icon: 'edit', color: 'green', path: '/docs/new', home: true, menu: false },
  { key: 'docs_hq', feature: 'docs', roles: ['hq'], title: '園の書類', sub: '園で作られた書類を見られます', icon: 'doc', color: 'green', path: '/docs', home: true },
  { key: 'materials_hq', roles: ['hq'], title: '資料', sub: 'AI が読む資料を登録します', icon: 'folder', color: 'brown', path: '/materials', tab: true },
  { key: 'materials', roles: LEADERS, title: '資料', sub: 'AI が読む資料を登録します', icon: 'folder', color: 'brown', path: '/materials', home: true },
  { key: 'materials_staff', roles: ['staff'], title: '資料', sub: 'AI が読んでいる資料を見られます', icon: 'folder', color: 'brown', path: '/materials' },
  { key: 'templates', feature: 'templates', roles: ['hq', ...LEADERS], title: '書式', sub: '園の Excel・Word の書式を登録します', icon: 'layout', color: 'blue', path: '/templates' },
  { key: 'people_hq', feature: 'people', roles: ['hq'], title: '園・クラス・職員', sub: '基本のデータを整えます', icon: 'users', color: 'purple', path: '/people', home: true },
  { key: 'people', feature: 'people', roles: LEADERS, title: 'クラスと職員', sub: '基本のデータを整えます', icon: 'users', color: 'purple', path: '/people', home: true },
  { key: 'audit', when: () => !!S.me?.canAudit, title: '相談履歴', sub: '権限のある人だけが見られます', icon: 'shield', color: 'gray', path: '/audit', home: true },
  { key: 'usage', feature: 'usage', roles: ['hq'], title: '利用のようす', sub: '園ごとの使われ方（数だけ）', icon: 'chart', color: 'teal', path: '/usage', home: true },
  { key: 'play', feature: 'play', roles: NOT_HQ, title: 'あそびば', sub: '子どもといっしょに さわって あそべます', icon: 'sparkle', color: 'pink', path: '/play', home: true },
  { key: 'play_hq', feature: 'play', roles: ['hq'], title: 'あそびば', sub: '子どもといっしょに さわって あそべます', icon: 'sparkle', color: 'pink', path: '/play' },
].forEach(addEntry);

/* ---------- 見た目のテーマ（C01）：ボタンの配置と機能は同じで、見た目だけを切りかえる ---------- */
// html の data-theme に名前を入れ、web/css/themes/ の CSS が色と形を上書きする。画面の JS は テーマを知らなくてよい。
export const THEMES = [
  { key: 'current', label: '木もれび', note: '園の風景と、落ち着いた緑の見た目' },
  { key: 'simple', label: 'シンプル', note: '白地に細い線。落ち着いた業務向け' },
  { key: 'kawaii', label: 'かわいい', note: 'パステルで丸く、やわらかい見た目' },
];
const themeName = (t) => (THEMES.some((x) => x.key === t) ? t : 'current');
/** いま出すべきテーマ：ログイン中は 自分の選び → 法人の初期設定。ログイン前は 法人の初期設定（この端末が覚えているもの）。あそびば は対象外。 */
export function applyTheme() {
  const el = document.documentElement;
  if (location.pathname.startsWith('/play')) { el.removeAttribute('data-theme'); return; }
  el.dataset.theme = themeName(S.me ? (S.me.theme || S.org?.settings?.theme) : store.get('hoiku_theme_org'));
}
/** ログイン前の画面が、法人の初期設定を受け取ったときに呼ぶ */
export function setOrgTheme(t) { store.set('hoiku_theme_org', themeName(t)); applyTheme(); }
/** 自分のアカウントのテーマを変える（'' で、法人の初期設定にまかせる）。すぐ画面に出る。 */
export async function setMyTheme(t) { await api('/theme', { method: 'PUT', body: { theme: t } }); S.me.theme = t; applyTheme(); }
/** テーマを選ぶ 3 つのボタン（設定と、右上のメニューで同じものを使う） */
export function themePicker(current, withDefault) {
  const btn = (key, label, note) => `<button type="button" class="theme-opt ${current === key ? 'on' : ''}" data-theme-pick="${key}" aria-pressed="${current === key}"><span class="theme-swatch sw-${key || 'default'}" aria-hidden="true"><i></i><i></i><i></i></span><span class="theme-txt"><b>${esc(label)}</b><small>${esc(note)}</small></span></button>`;
  return `<div class="theme-picker" role="group" aria-label="デザインをえらぶ">${THEMES.map((t) => btn(t.key, t.label, t.note)).join('')}${withDefault ? btn('', '法人の初期設定にまかせる', `いまは「${THEMES.find((t) => t.key === themeName(S.org?.settings?.theme)).label}」`) : ''}</div>`;
}
/** themePicker を入れた場所で、押したら すぐ切りかえる */
export function bindThemePicker(root, onPick) {
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-theme-pick]'); if (!b) return;
    try { await (onPick ? onPick(b.dataset.themePick) : setMyTheme(b.dataset.themePick)); } catch (er) { return UI.error(er); }
    $$('[data-theme-pick]', root).forEach((x) => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); });
    UI.toast('デザインを かえました');
  });
}

/* ---------- ポータル（お知らせ・外部リンク・自分の並べ替え）。ホームとメニューが使う ---------- */
let portalWait = null;
export function loadPortal(force) {
  if (force || !portalWait) portalWait = api('/portal').then((d) => { S.portal = d; if (S.me) S.me.prefs = { ...(S.me.prefs ?? {}), home: d.home }; Shell.links(); return d; }).catch((e) => { portalWait = null; throw e; });
  return portalWait;
}
/** 外部リンク 1 つ分（新しいタブで開く。開いた先から この画面を操作できないように rel を付ける） */
export const linkAttrs = (l) => `href="${esc(/^https:\/\//i.test(l.url) ? l.url : '#')}" target="_blank" rel="noopener noreferrer"`;

/* ---------- 端末に残す小さな覚え書き（法人コードなど。個人の情報は入れない） ---------- */
export const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* 保存できない環境では何もしない */ } },
};

/* ---------- サーバーとのやりとり ---------- */
export class ApiError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
export async function api(path, opts = {}) {
  const init = { method: opts.method ?? (opts.body || opts.form ? 'POST' : 'GET'), headers: { ...(S.lab ? {'x-hoiku-provider':S.lab.active||'sample'} : {}), 'x-hoiku': '1' }, credentials: 'same-origin' };
  if (opts.form) init.body = opts.form;
  else if (opts.body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
  let res;
  try { res = await fetch('/api' + path, init); } catch { throw new ApiError(0, 'OFFLINE', 'つながりませんでした。電波のようすを確かめて、もう一度ためしてください。'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = data.error ?? {};
    if (res.status===423 && e.code==='KIDS') {
      setKids(true); sessionStorage.setItem('hoiku_kid_session','1'); location.replace('/play');
    }
    if (res.status === 401 && e.code === 'NEED_LOGIN' && S.me) { S.me = null; toLogin('しばらく使っていなかったので、ログアウトしました。'); }
    throw new ApiError(res.status, e.code ?? 'ERROR', e.message ?? 'うまくいきませんでした。もう一度ためしてください。');
  }
  return data;
}
/** 答えが少しずつ流れてくる呼び出し（相談） */
export async function apiStream(path, body, on) {
  const res = await fetch('/api' + path, { method: 'POST', headers: { ...(S.lab ? {'x-hoiku-provider':S.lab.active||'sample'} : {}), 'x-hoiku': '1', 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) });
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
// ブラウザの「戻る」や 上の「←」でも、書きかけがあれば たずねる（A04）。
// いったん 元の場所に戻してから たずね、「はなれる」なら行き先へ進む。「つづける」なら画面は そのまま。
let here = location.pathname + location.search; let asking = false;
window.addEventListener('popstate', async () => {
  if (!guard) { render(); return; }
  const target = location.pathname + location.search;
  history.pushState({}, '', here);
  if (asking) return;
  asking = true; let ok = false;
  try { ok = await guard(); } catch { ok = false; } finally { asking = false; }
  if (ok) await go(target, { force: true });
});
window.addEventListener('beforeunload', (e) => { if (guard) { e.preventDefault(); e.returnValue = ''; } });

export function toLogin(message) {
  const code = S.org?.code || store.get('hoiku_org') || '';
  if (message) sessionStorage.setItem('hoiku_msg', message);
  history.replaceState({}, '', code ? `/o/${code}` : '/login'); render();
}

export async function render() {
  let path = location.pathname;
  if (S.kids && !path.startsWith('/play')) { history.pushState({}, '', '/play'); path = '/play'; }
  here = location.pathname + location.search;
  applyTheme();
  if (cleanup) { try { cleanup(); } catch { /* 片づけの失敗は気にしない */ } cleanup = null; }
  for (const r of routes) {
    const m = r.re.exec(path); if (!m) continue;
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    if (r.opts.public) { document.getElementById('app').className = ''; cleanup = (await r.handler(params, document.getElementById('app'))) || null; return; }
    if (!S.me) { if (!(await loadMe())) { if(!S.kids) toLogin(); return; } }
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
    Object.assign(S, { me: d.user, lab:d.lab, org: d.org, today: d.today, fiscalYear: d.fiscalYear, classes: d.classes, auditors: d.auditors, unlocks: d.unlocks, aiReal: d.aiReal, aiSample: !!d.aiSample, aiPremium: !!d.aiPremium, features: d.features ?? [], storage: d.storage ?? S.storage, setup: d.setup ?? null });
    store.set('hoiku_org', d.org.code); store.set('hoiku_theme_org', themeName(d.org.settings?.theme)); applyTheme();
    document.documentElement.classList.toggle('quiet', !!d.user.prefs?.quiet);
    Idle.start();
    return true;
  } catch { S.me = null; return false; }
}
export async function logout(message) {
  Idle.stop(); const code = S.org?.code; const orgTheme = themeName(S.org?.settings?.theme);
  try { await api('/logout', { method: 'POST' }); } catch { /* つながらなくても、画面はログイン前に戻す */ }
  S.me = null; S.portal = null; portalWait = null; guard = null; Shell.unmount();
  if (code) { store.set('hoiku_org', code); store.set('hoiku_theme_org', orgTheme); }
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
  const items = [{ id: 'home', path: '/', icon: 'home', label: 'ホーム', tab: true, color: 'orange' }];
  // 入口は、はじめからある分も ほかの担当の分も、addEntry で登録されたもの（機能キーと役割で出し分け、役割ごとの最初の並びにする）
  for (const e of entriesFor({ menu: true })) items.push({ id: e.key, path: e.path, icon: e.icon || 'sparkle', label: e.title, color: e.color || 'teal', sub: e.sub ?? '', tab: !!e.tab });
  items.push({ id: 'settings', path: '/settings', icon: 'settings', label: '設定', color: 'gray', sub: 'デザイン・パスワード・しずかモードなど' });
  return items;
}
export const Shell = {
  mounted: false,
  mount() {
    if (Shell.mounted && $('#view')) return;
    const u = S.me; const items = navItems(); const tabs = items.filter((i) => i.tab).slice(0, 3);
    const accountName = u.isShared ? (u.role === 'staff' ? '職員' : ROLE[u.role]) + '（共有）' : u.name;
    const where = u.role === 'hq' ? '本部' : u.nurseryName;
    document.getElementById('app').className = '';
    document.getElementById('app').innerHTML = `
      <div class="shell">
        <nav class="sidebar" aria-label="メニュー">
          <div class="side-brand">${sprout}<b class="side-blocks"><span>ほ</span><span>い</span><span>く</span><span>A</span><span>I</span></b></div>
          <div id="side-nav">${items.map((i) => `<button class="side-link" data-path="${i.path}" style="--sc:var(--cr-${i.color})">${icon(i.icon)}<span>${esc(i.label)}</span></button>`).join('')}</div>
          <div id="side-links" class="side-links"></div>
          <div class="side-toybox" id="toybox">${['mimi', 'piyo', 'mojapo', 'moko', 'ho'].map((m, i) => mascot(m, '', 'side-m' + (i + 1))).join('')}<div class="side-box"></div></div>
        </nav>
        <div class="main">
          <header class="topbar">
            <button class="btn btn-ghost btn-icon" id="btn-back" aria-label="戻る">${icon('back')}</button>
            <div class="brand" id="brand"><span class="compact-brand">${sprout}ほいくAI</span><span class="location">${icon('home')}${esc(isHq() ? S.org.name : where)}${isHq() ? '' : `<small>${esc(S.org.name)}</small>`}</span></div>
            <h1 id="page-title"></h1>
            <button class="who" id="btn-who" aria-label="${esc(u.name)}さんでログイン中。デザインの切りかえと ログアウトは ここから">
              <span class="who-avatar">${icon('user')}</span>
              <span class="who-name"><b>${esc(accountName)}</b><small>${esc(u.isShared ? where : ROLE[u.role] + '・' + (isHq() ? S.org.name : where))}</small></span>${icon('down')}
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
    Shell.links(); loadPortal().catch(() => {});   // 本部が足した外部リンクを、横のメニューにも出す
    // かざりの小さな しかけ（旗・おひさま・でんしゃ など）。読みこめなくても、仕事の画面はそのまま使える
    import('./surprise.js').then((m) => m.startSurprise()).catch(() => {});
  },
  /** 横のメニューの外部リンク（新しいタブで開く） */
  links() {
    const box = $('#side-links'); if (!box) return; const ls = S.portal?.links ?? [];
    box.innerHTML = ls.length ? `<div class="side-links-head">リンク</div>${ls.map((l) => `<a class="side-link side-ext" ${linkAttrs(l)} style="--sc:var(--cr-${esc(l.color || 'sky')})">${icon(l.icon || 'link')}<span>${esc(l.name)}</span>${icon('external')}</a>`).join('')}` : '';
  },
  unmount() { Shell.mounted = false; import('./surprise.js').then((m) => m.stopSurprise()).catch(() => {}); },
  mark(path, title) {
    const top = '/' + (path.split('/')[1] || '');
    const inTabs = $$('.bottomnav button').some((x) => x.dataset.path === top);
    $$('.side-link, .bottomnav button').forEach((b) => {
      const active = b.dataset.path === top || (b.dataset.path === '/menu' && !inTabs);
      b.classList.toggle('on', active);
      if (active) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    Shell.title(title ?? '');
    if (path === '/') $('#page-title').setAttribute('aria-label', 'ホーム');
    else $('#page-title').removeAttribute('aria-label');
    $('#btn-back').hidden = path === '/';
    $('#brand').style.display = path === '/' ? '' : 'none';
  },
  title(t) { const h = $('#page-title'); if (h) h.textContent = t; document.title = t ? `${t}｜ほいくAI` : 'ほいくAI'; },
  /** いまログインしているアカウントを見せて、ログアウトできるようにする（ワンタップ交代は やめた。共有アカウントは園で 1 つ） */
  async who() {
    const u = S.me;
    const m = UI.modal('いま使っている人', `<div class="muted small">${esc(S.org.name)}</div><div class="who-card">${mascot(u.prefs?.buddy || 'piyo', 'wave')}<div><b>${esc(u.name)}</b> さん<br><span class="muted small">${esc(u.role === 'hq' ? '本部' : ROLE[u.role] + '・' + u.nurseryName)}</span></div></div>
      <p class="muted small">${u.isShared ? 'みんなで使うアカウントです。相談の履歴も、このアカウントを使う人どうしで見えます。' : '使いおわったら、ログアウトしてください。'}</p>
      <div class="who-theme"><h3>${icon('sparkle')}デザイン</h3>${themePicker(u.theme || '', true)}<p class="hint">ボタンの場所と はたらきは同じで、見た目だけが かわります。</p></div>
      <div class="stack"><button class="btn btn-primary btn-lg btn-block" data-close="out">${icon('user')}ログアウトする</button><button class="btn btn-block" data-close>このまま使う</button></div>`);
    bindThemePicker(m.el);
    if ((await m.done) === 'out') { if (guard && !(await guard())) return; logout(); }
  },
};
export { icon, mascot, burst, reduceMotion };
