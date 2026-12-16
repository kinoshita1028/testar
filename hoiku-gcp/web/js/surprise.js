// ふだんの画面の ちいさな しかけ：かざり（旗・おひさま・家・花・でんしゃ・おもちゃばこ）を さわると、そっと動いて やさしい音がする。
// 仕事のじゃまをしない約束：
//  ・ボタン・入力・文字・小窓・相談・書類の中では 何もしない（押したことを横取りもしない）
//  ・さわっていないのに 音は出さない。しずかモードでは 何もしない
//  ・待っている間に動く時計は持たない（さわったあとの 短い片づけだけ）
import { S, mascot } from './core.js';
import { sticker } from './icons.js';
import { tone, noise, melody, NOTES, quiet, reduceMotion, pick } from './play/kit.js';

let on = false; let layer = null; let peeker = null;
const timers = new Set();
const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); if (on) fn(); }, ms); timers.add(id); return id; };
const el = (cls, html = '', css = '') => { const d = document.createElement('i'); d.className = cls; d.setAttribute('aria-hidden', 'true'); if (css) d.style.cssText = css; d.innerHTML = html; return d; };
const hop = (node, delay = 0, h = 16) => { if (!reduceMotion() && node.animate) node.animate([{ translate: '0 0' }, { translate: `0 ${-h}px` }, { translate: '0 2px' }, { translate: '0 0' }], { duration: 440, delay, easing: 'cubic-bezier(.3,1.4,.5,1)' }); };

/** 画面いっぱいの、さわれない うすい膜。旗やきらきらを ここに一瞬だけ置く */
function fx() {
  if (!layer || !layer.isConnected) { layer = el('sp-layer'); layer.id = 'sp-layer'; document.body.appendChild(layer); }
  while (layer.childElementCount > 14) layer.firstElementChild.remove();
  return layer;
}
const flash = (parent, node, ms) => { parent.appendChild(node); later(() => node.remove(), ms); return node; };

// 仕事の部品。ここに触れたときは 何もしない
const WORK = 'button, a, input, textarea, select, option, label, summary, details, form, table, [contenteditable], [role="button"], [role="dialog"], [tabindex], .modal, .toast, .composer, .actionbar';
const BG = 'html, body, #app, .shell, .main, #view';
const workPage = () => /^\/(consult|docs)(\/|$)/.test(location.pathname);   // 相談と書類の画面では、中身のまわりも そっとしておく
function blocked() {
  const h = document.documentElement;
  if (quiet() || S.kids || h.classList.contains('kbd-up')) return true;
  if (!document.querySelector('.shell') || document.querySelector('.modal')) return true;
  const a = document.activeElement;
  return !!(a && a !== document.body && a.matches?.('input, textarea, select, [contenteditable]'));   // 書いている最中
}

/* ---------- 旗：指でなぞると、はためいて 音階になる ---------- */
const strokes = new Map(), tstrokes = new Map();   // 旗の上で始まった指・マウスだけを追う（スクロールの途中で鳴らさない）
function flagAt(x, y) {
  const tb = document.querySelector('.topbar'); if (!tb) return -1;
  const r = tb.getBoundingClientRect();
  if (y < r.bottom - 1 || y > r.bottom + 28 || x < r.left || x > r.right) return -1;
  return Math.floor((x - r.left) / 40);
}
function flutter(i) {
  const tb = document.querySelector('.topbar'); if (!tb || i < 0) return;
  const r = tb.getBoundingClientRect();
  tone(NOTES[i % NOTES.length], 0.26, 'triangle', 0.07);
  flash(fx(), el('sp-flag', '', `left:${r.left + i * 40}px;top:${r.bottom}px;background-position:${-(i % 3) * 40}px 0`), 720);
}

/* ---------- ホームの絵：おひさま・くも・家・木・にじ・花 ---------- */
// 絵（760×168）の中の場所。r があれば まる、なければ しかく
const FLOWER_X = [[60, 152], [140, 150], [250, 156], [330, 150], [392, 156], [520, 154], [560, 158], [640, 152]];
const SCENE = [
  { k: 'sun', x: 730, y: 30, r: 30 },
  { k: 'cloud', x: 626, y: 42, w: 52, h: 34 },
  { k: 'house', x: 180, y: 110, w: 40, h: 40, win: [[192.3, 133.4, 4.2, 4.2], [204.2, 133.4, 4.2, 4.2]], roof: [200, 116] },
  { k: 'house', x: 294, y: 102, w: 50, h: 46, win: [[304.96, 128.74, 6.82, 5.58], [325.42, 128.74, 6.82, 5.58]], roof: [318, 110] },
  { k: 'tree', x: 120, y: 126, r: 17, drop: 'apple' }, { k: 'tree', x: 258, y: 131, r: 16, drop: 'acorn' },
  { k: 'rainbow', x: 612, y: 72, w: 92, h: 38 },
  ...FLOWER_X.map(([x, y], i) => ({ k: 'flower', x, y, r: 13, i })),
];
const DOTS = ['#E8473B', '#F5902A', '#F7C531', '#5DB548', '#45A3E6', '#9061CF'];
function sceneTap(hello, e) {
  const say = hello.querySelector('.hello-say')?.getBoundingClientRect();
  if (say && e.clientX >= say.left && e.clientX <= say.right && e.clientY >= say.top && e.clientY <= say.bottom) return;   // ふきだしの文字の上
  const svg = hello.querySelector('svg.scene'); if (!svg) return;
  const r = hello.getBoundingClientRect(), s = Math.max(r.width / 760, r.height / 168), ox = r.width - 760 * s, oy = r.height - 168 * s;
  const lx = e.clientX - r.left, ly = e.clientY - r.top, sx = (lx - ox) / s, sy = (ly - oy) / s;
  // 絵は 左上（文字のうしろ）を切りぬいてある。切りぬかれた所は 見えないので こたえない
  const pts = (getComputedStyle(svg).clipPath.match(/polygon\((.*)\)/)?.[1] ?? '').split(',');
  const cutX = parseFloat(pts[0]) || 0, cutY = parseFloat((pts[4] ?? '').trim().split(/\s+/)[1]) || 0;
  if (lx / r.width * 100 < cutX && ly / r.height * 100 < cutY) return;
  const z = SCENE.find((q) => (q.r ? Math.hypot(sx - q.x, sy - q.y) <= q.r : sx >= q.x && sx <= q.x + q.w && sy >= q.y && sy <= q.y + q.h));
  if (!z) return;
  let L = hello.querySelector('.sp-scene'); if (!L) { L = el('sp-scene'); svg.after(L); }
  while (L.childElementCount > 16) L.firstElementChild.remove();
  // 絵の中の位置・大きさ → この箱の中の px
  const box = (x, y, w, h = w) => `left:${ox + x * s}px;top:${oy + y * s}px;width:${w * s}px;height:${h * s}px;`;
  const night = getComputedStyle(hello).getPropertyValue('--night').trim() === '1';
  if (z.k === 'sun') {
    if (night) { melody([1047, 1319, 1175], 0.16, 'sine', 0.06); for (let i = 0; i < 4; i++) flash(L, el('sp-pop', sticker('star'), box(690 + i * 14, 14 + (i % 2) * 24, 12) + `animation-delay:${i * 90}ms`), 1300); }
    else { melody([523, 659, 784], 0.1, 'triangle', 0.08); flash(L, el('sp-sun', sticker('sun'), box(704, 4, 51.2)), 950); }
  } else if (z.k === 'cloud') {
    tone(392, 0.24, 'sine', 0.09, 180);
    flash(L, el('sp-cloud', sticker('cloud'), box(636, 37, 39.7)), 560);
    for (let i = 0; i < 3; i++) { flash(L, el('sp-drop', '', box(645 + i * 9, 68, 3.4, 5) + `animation-delay:${i * 80}ms`), 1000); tone(NOTES[7 - i], 0.1, 'sine', 0.04, 0, 0.14 + i * 0.09); }
  } else if (z.k === 'house') {
    tone(659, 0.3, 'sine', 0.08); tone(523, 0.45, 'sine', 0.08, 0, 0.26);   // ピンポーン
    for (const [x, y, w, h] of z.win) flash(L, el('sp-win', '', box(x, y, w, h)), 2600);
    flash(L, el('sp-pop', sticker('heart'), box(z.roof[0] - 6, z.roof[1] - 14, 12)), 1200);
  } else if (z.k === 'tree') {
    noise(0.22, 0.035, 3200, 0.7); tone(196, 0.14, 'sine', 0.06, 60, 0.3);
    flash(L, el('sp-fall', sticker(z.drop), box(z.x - 5, z.y - 4, 10)), 1100);
  } else if (z.k === 'rainbow') {
    melody(NOTES.slice(0, 6), 0.09, 'triangle', 0.07);
    DOTS.forEach((c, i) => { const t = (i + 0.5) / 6; flash(L, el('sp-dot', '', box(628 + 72 * t, 100 - 26 * Math.sin(Math.PI * t), 5) + `background:${c};animation-delay:${i * 90}ms`), 1400); });
  } else if (z.k === 'flower') {
    tone(NOTES[z.i % NOTES.length], 0.32, 'sine', 0.09);
    flash(L, el('sp-bloom', sticker(pick(['flower', 'tulip', 'sakura'])), box(z.x - 9, z.y - 14, 18)), 900);
    flash(L, el('sp-pop', sticker('note'), box(z.x + 4, z.y - 26, 9)), 1200);
  }
}

/* ---------- でんしゃ・おもちゃばこ・つみき ---------- */
function toot(train, e) {
  tone(784, 0.14, 'triangle', 0.07); tone(784, 0.34, 'triangle', 0.07, 0, 0.18);   // ポッポー
  for (let i = 0; i < 5; i++) noise(0.07, 0.03, 900, 1, 0.55 + i * 0.24);          // ガタン ゴトン
  if (reduceMotion()) return;
  const r = train.getBoundingClientRect();
  for (let i = 0; i < 3; i++) flash(train, el('sp-steam', '', `left:${e.clientX - r.left + (i - 1) * 12}px;animation-delay:${i * 110}ms`), 1100);
}
const VOICE = { mimi: [[784, 1047], 'sine'], piyo: [[1319, 1175, 1319], 'triangle'], mojapo: [[659, 784, 880, 1047], 'sine'], moko: [[392, 330], 'triangle'], ho: [[523, 0, 523], 'sine'] };
function toybox(t) {
  const m = t.closest('.mascot'), all = [...document.querySelectorAll('#toybox .mascot')];
  if (m) { const name = m.querySelector('use')?.getAttribute('href')?.slice(3); const [notes, type] = VOICE[name] ?? VOICE.piyo; melody(notes, 0.12, type, 0.09); hop(m, 0, 12); return; }
  // 箱をたたくと、なかまが じゅんばんに とびだす
  melody(NOTES.slice(0, all.length), 0.13, 'triangle', 0.08); all.forEach((x, i) => hop(x, i * 130, 22));
}

/* ---------- なにもない所を 2 回たたくと きらきら／ときどき のぞく なかま ---------- */
let lastTap = { t: 0, x: 0, y: 0 }; let lastPeek = 0; let started = 0;
function sparkle(e) {
  const now = e.timeStamp, twice = now - lastTap.t < 460 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 44;
  lastTap = { t: twice ? 0 : now, x: e.clientX, y: e.clientY };
  if (!twice) return;
  tone(1047, 0.2, 'sine', 0.06); tone(1319, 0.32, 'sine', 0.05, 0, 0.09);
  flash(fx(), el('sp-doodle', sticker(pick(['star', 'heart', 'flower', 'clover', 'note', 'sakura'])), `left:${e.clientX}px;top:${e.clientY}px`), 1000);
}
const free = (x, y, w, h) => { for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { const t = document.elementFromPoint(x + 3 + (w - 6) * i / 2, y + 3 + (h - 6) * j / 2); if (!t || !t.matches(BG)) return false; } return true; };
function hidePeek(fast) {
  const p = peeker; if (!p) return; peeker = null; p.classList.remove('in');
  window.removeEventListener('scroll', hidePeek); window.removeEventListener('resize', hidePeek);
  if (fast === true) p.remove(); else later(() => p.remove(), 520);
}
/** 画面のはしの、何もない所に なかまが そっと顔を出す。置ける所がなければ 出さない。出せたら true */
export function peekNow() {
  if (!on || peeker || blocked() || reduceMotion() || !['/', '/menu'].includes(location.pathname)) return false;
  const vw = innerWidth, vh = innerHeight, main = document.querySelector('.main')?.getBoundingClientRect(), nav = document.querySelector('.bottomnav')?.getBoundingClientRect();
  const floor = nav && nav.height > 0 ? nav.top : vh;
  const spots = [];
  for (const f of [0.62, 0.42, 0.78]) { spots.push(['right', vw - 52, Math.round(vh * f), 52, 62]); if (main) spots.push(['left', Math.round(main.left), Math.round(vh * f), 52, 62]); }
  for (const f of [0.74, 0.1, 0.42]) spots.push(['bottom', Math.round(vw * f), Math.round(floor - 46), 64, 46]);
  const s = spots.find(([, x, y, w, h]) => y > 90 && y + h <= floor && free(x, y, w, h)); if (!s) return false;
  const [side, x, y, w, h] = s;
  peeker = el(`sp-peek ${side}`, mascot(pick(['piyo', 'mimi', 'moko', 'ho', 'mojapo']), ''), `left:${x}px;top:${y}px;width:${w}px;height:${h}px`);
  fx().appendChild(peeker); lastPeek = Date.now();
  const p = peeker; later(() => p.classList.add('in'), 30); later(() => { if (peeker === p) hidePeek(); }, 7000);
  window.addEventListener('scroll', hidePeek, { passive: true, once: true }); window.addEventListener('resize', hidePeek, { once: true });   // 下の中身が動いたら すぐ引っこむ
  return true;
}
function maybePeek() {
  const now = Date.now();
  if (peeker || now - started < 25000 || now - lastPeek < 75000 || Math.random() > 0.5) return;
  lastPeek = now; later(peekNow, 1500);
}

/* ---------- 聞き耳（文書ぜんたいで 1 つ。押したことは 止めない・横取りしない） ---------- */
function down(e) {
  const t = e.target; if (!(t instanceof Element)) return;
  if (peeker) {
    if (t.closest('.sp-peek')) { melody([1047, 1319, 1568], 0.08, 'sine', 0.07); flash(fx(), el('sp-doodle', sticker('heart'), `left:${e.clientX - 26}px;top:${e.clientY - 18}px`), 1000); hidePeek(); return; }
    hidePeek();
  }
  if (blocked() || (e.pointerType === 'mouse' && e.button !== 0)) return;
  const train = t.closest('.home-train'); if (train) return toot(train, e);
  if (t.closest('#toybox')) return toybox(t);
  const block = t.closest('.side-blocks span');
  if (block) { const i = [...block.parentNode.children].indexOf(block); tone(NOTES[i % NOTES.length], 0.28, 'triangle', 0.08); return hop(block, 0, 14); }
  if (t.closest(WORK)) return;
  const f = flagAt(e.clientX, e.clientY);
  if (f >= 0) { if (e.pointerType !== 'touch') strokes.set(e.pointerId, f); return flutter(f); }
  const hello = t.closest('.hello');
  if (hello) { if (!t.closest('.hello > div:not(.hello-art)')) sceneTap(hello, e); return; }
  if (workPage()) return;
  if (t.matches(BG)) { sparkle(e); maybePeek(); }
}
function move(e) {
  if (!strokes.size || !strokes.has(e.pointerId)) return;
  const f = flagAt(e.clientX, e.clientY);
  if (f >= 0 && f !== strokes.get(e.pointerId) && !blocked()) { strokes.set(e.pointerId, f); flutter(f); }
}
const up = (e) => { strokes.delete(e.pointerId); };
// 指のなぞりは touch で追う（pointer は、画面が動かせる所では 途中で打ち切られるため）。どれも聞くだけで、止めない
function tstart(e) {
  if (!(e.target instanceof Element) || e.target.closest(WORK) || blocked()) return;
  for (const t of e.changedTouches) { const f = flagAt(t.clientX, t.clientY); if (f >= 0) tstrokes.set(t.identifier, f); }
}
function tmove(e) {
  if (!tstrokes.size) return;
  for (const t of e.changedTouches) {
    if (!tstrokes.has(t.identifier)) continue;
    const f = flagAt(t.clientX, t.clientY);
    if (f >= 0 && f !== tstrokes.get(t.identifier) && !blocked()) { tstrokes.set(t.identifier, f); flutter(f); }
  }
}
const tend = (e) => { for (const t of e.changedTouches) tstrokes.delete(t.identifier); };
const TOUCH = [['touchstart', tstart], ['touchmove', tmove], ['touchend', tend], ['touchcancel', tend]];

/** 外わくが出たときに呼ぶ（何度呼んでも 1 回分） */
export function startSurprise() {
  if (on) return; on = true; started = Date.now();
  document.addEventListener('pointerdown', down, { passive: true, capture: true });
  document.addEventListener('pointermove', move, { passive: true, capture: true });
  for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, up, { passive: true, capture: true });
  for (const [ev, fn] of TOUCH) document.addEventListener(ev, fn, { passive: true, capture: true });
}
/** ログアウトなどで外わくが消えるときに呼ぶ。出したものは 全部片づける */
export function stopSurprise() {
  if (!on) return; on = false;
  document.removeEventListener('pointerdown', down, { capture: true });
  document.removeEventListener('pointermove', move, { capture: true });
  for (const ev of ['pointerup', 'pointercancel']) document.removeEventListener(ev, up, { capture: true });
  for (const [ev, fn] of TOUCH) document.removeEventListener(ev, fn, { capture: true });
  for (const id of timers) clearTimeout(id); timers.clear(); strokes.clear(); tstrokes.clear();
  window.removeEventListener('scroll', hidePeek); window.removeEventListener('resize', hidePeek);
  peeker = null; layer?.remove(); layer = null;
  document.querySelectorAll('.sp-scene, .sp-steam').forEach((n) => n.remove());
}
