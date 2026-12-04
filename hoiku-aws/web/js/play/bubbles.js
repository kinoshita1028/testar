// しゃぼんだま：おすと ふくらむ、はなすと とぶ、さわると われる。まちがいも おわりもない。
import { mascot, sticker, icon, burst, reduceMotion, tone, noise, melody, NOTES, openMic, loop, rand, pick, clamp } from './kit.js';

const INK = '#3B2A1F';
const P = `stroke="${INK}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"`;
const svg = (vb, body, cls = '') => `<svg class="${cls}" viewBox="${vb}" aria-hidden="true" focusable="false">${body}</svg>`;

/* ---------- 絵 ---------- */
const SUN = svg('0 0 100 100', `${[0, 45, 90, 135, 180, 225, 270, 315].map((a) => `<path d="M50 5l7 13H43z" transform="rotate(${a} 50 50)" fill="#F5902A" ${P}/>`).join('')}<circle cx="50" cy="50" r="27" fill="#F7C531" ${P}/><circle cx="41" cy="46" r="3.2" fill="${INK}"/><circle cx="59" cy="46" r="3.2" fill="${INK}"/><path d="M40 56q10 9 20 0" fill="none" ${P}/><ellipse cx="33" cy="54" rx="4.5" ry="2.8" fill="#FF8FB1"/><ellipse cx="67" cy="54" rx="4.5" ry="2.8" fill="#FF8FB1"/>`);
const CLOUD = svg('0 0 120 72', `<path d="M28 62a18 18 0 0 1-2-36 24 24 0 0 1 44-8 20 20 0 0 1 30 14 15 15 0 0 1-4 30Z" fill="#fff" ${P}/><circle cx="50" cy="40" r="2.8" fill="${INK}"/><circle cx="72" cy="40" r="2.8" fill="${INK}"/><path class="sbn-smile" d="M56 48q5 5 10 0" fill="none" ${P}/><circle class="sbn-puff" cx="61" cy="51" r="4.5" fill="#FF8FB1" ${P}/>`);
const WAND = svg('0 0 64 64', `<path d="M27 37 9 58" fill="none" stroke="${INK}" stroke-width="11" stroke-linecap="round"/><path d="M27 37 9 58" fill="none" stroke="#F7C531" stroke-width="5" stroke-linecap="round"/><circle cx="40" cy="23" r="17" fill="rgba(255,255,255,.55)" stroke="${INK}" stroke-width="10"/><circle cx="40" cy="23" r="17" fill="none" stroke="#EE6FA6" stroke-width="4.5"/><path d="M33 17q4-5 10-3" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"/>`);
const BLOW = svg('0 0 64 64', `<path d="M24 42 8 60" fill="none" stroke="${INK}" stroke-width="10" stroke-linecap="round"/><path d="M24 42 8 60" fill="none" stroke="#F7C531" stroke-width="4.5" stroke-linecap="round"/><circle cx="33" cy="31" r="13" fill="rgba(255,255,255,.6)" stroke="${INK}" stroke-width="9"/><circle cx="33" cy="31" r="13" fill="none" stroke="#EE6FA6" stroke-width="4"/><circle cx="52" cy="14" r="8" fill="#DDF3FF" ${P}/><circle cx="36" cy="8" r="4.5" fill="#FFE1EE" ${P}/><circle cx="56" cy="34" r="4" fill="#E6FFD9" ${P}/>`);
const PARA = svg('0 0 64 40', `<path d="M8 28 28 40M56 28 36 40M32 26v14" fill="none" stroke="${INK}" stroke-width="2" stroke-linecap="round"/><path d="M5 28a27 24 0 0 1 54 0q-7-6-13.500 0-7-6-13.500 0-7-6-13.500 0-7-6-13.500 0Z" fill="#E8473B" ${P}/><path d="M18.500 28q2-16 13.500-23 11.500 7 13.500 23" fill="#fff" ${P}/>`);
const HAND = svg('0 0 64 64', `<path d="M25 60V28a6 6 0 0 1 12 0v13l13 3a6 6 0 0 1 5 7l-2 9Z" fill="#fff" ${P}/>`);
const HILL = `<svg class="sbn-hill" viewBox="0 0 400 100" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path d="M0 22Q70 4 150 16T290 12T400 20V100H0Z" fill="#8FD36B"/><path d="M0 62Q100 46 210 60T400 54V100H0Z" fill="#7FC95C"/><path d="M0 22Q70 4 150 16T290 12T400 20" fill="none" stroke="${INK}" stroke-width="3" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>`;

// ふいてくれる なかま（こえの高さと音色が ちがう）
const FR = [['moko', 'triangle', [392, 330]], ['mimi', 'sine', [784, 1047]], ['piyo', 'triangle', [1319, 1175, 1319]], ['mojapo', 'sine', [659, 784, 880, 1047]], ['ho', 'sine', [262, 0, 262]]];
const GIFTS = ['star', 'heart', 'tulip', 'balloon', 'car', 'apple', 'flower', 'clover', 'onigiri', 'note', 'rainbow', 'sakura', 'acorn', 'ladybug', 'snail'];
const RISE = [262, 294, 330, 392, 440, ...NOTES]; // つづけて わると のぼっていく ふし
const SKY = ['day', 'eve', 'dusk'];
const MAX = 60;

function start(stage) {
  const play = stage.closest('.play');
  const root = document.createElement('div'); root.className = 'sbn'; root.dataset.sky = 'day';
  root.innerHTML = `<div class="sbn-sky"><i class="eve"></i><i class="dusk"></i></div>
    <div class="sbn-sun" data-k="sun"><div class="sbn-in">${SUN}</div></div>
    <div class="sbn-cloud" data-k="cloud" data-i="0"><div class="sbn-in">${CLOUD}</div></div><div class="sbn-cloud" data-k="cloud" data-i="1"><div class="sbn-in">${CLOUD}</div></div>
    ${HILL}
    ${[['tulip', 0], ['flower', 1], ['sakura', 2]].map(([n, i]) => `<div class="sbn-fl f${i}" data-k="flower" data-i="${i}"><div class="sbn-in">${sticker(n)}</div></div>`).join('')}
    <div class="sbn-who" data-k="who"><div class="sbn-in"><span class="sbn-pic">${mascot(FR[0][0])}</span><span class="sbn-wand">${WAND}</span></div></div>
    <div class="sbn-field"></div><div class="sbn-fall"></div>
    <button type="button" class="sbn-blow" data-k="blow" aria-label="たくさん ふく">${BLOW}</button>
    <button type="button" class="play-btn sbn-mic" data-k="mic" aria-label="こえで ふく" aria-pressed="false">${icon('mic')}</button>
    <div class="sbn-fx"></div><div class="sbn-say" hidden></div>
    <div class="sbn-hint"><span>ながーく おしてね</span><i>${HAND}</i></div>`;
  stage.replaceChildren(root);
  const q = (s) => root.querySelector(s);
  const field = q('.sbn-field'), fall = q('.sbn-fall'), fxl = q('.sbn-fx'), sayEl = q('.sbn-say'), who = q('.sbn-who'), whoIn = who.firstChild, wand = q('.sbn-wand'), micBtn = q('.sbn-mic'), blowBtn = q('.sbn-blow'), sunIn = q('.sbn-sun .sbn-in');
  let hint = q('.sbn-hint');

  let W = 1, H = 1, U = 80, rect = root.getBoundingClientRect(), tipX = 0, tipY = 0, rMax = 100, now = 0, wind = 0;
  let dead = false; const timers = new Set();
  const later = (ms, fn) => { const id = setTimeout(() => { timers.delete(id); if (!dead) fn(); }, ms); timers.add(id); return id; };
  const calm = () => reduceMotion();
  const an = (el, frames, o) => el.animate(frames, typeof o === 'number' ? { duration: o, easing: 'ease-out' } : o);
  hint.lastChild.animate([{ transform: 'translateY(0) scale(1)' }, { transform: 'translateY(10%) scale(.9)' }], { duration: calm() ? 1400 : 700, direction: 'alternate', iterations: Infinity, easing: 'ease-in-out' });
  if (!calm()) an(whoIn, [{ transform: 'translateY(0) scale(1)' }, { transform: 'translateY(-2%) scale(1.02,.98)' }], { duration: 900, direction: 'alternate', iterations: Infinity, easing: 'ease-in-out' });

  const clouds = [...root.querySelectorAll('.sbn-cloud')].map((el, i) => ({ el, in: el.firstChild, fx: i ? 0.72 : 0.18, fy: i ? 0.2 : 0.07, sp: i ? 0.008 : 0.012, x: 0, y: 0 }));
  function layout() {
    rect = root.getBoundingClientRect(); W = Math.max(1, rect.width); H = Math.max(1, rect.height); U = clamp(Math.min(W, H) / 6.5, 60, 130); rMax = clamp(Math.min(W, H) * 0.24, 76, 150);
    root.style.setProperty('--u', `${U.toFixed(1)}px`);
    const r = wand.getBoundingClientRect(); tipX = r.left + r.width * 0.64 - rect.left; tipY = r.top + r.height * 0.34 - rect.top;
    for (const c of clouds) { c.y = c.fy * H; }
  }
  layout();
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(layout) : null; ro?.observe(root);
  window.addEventListener('resize', layout);

  /* ---------- かけら ---------- */
  let fxN = 0;
  function puff(html, x, y, frames, dur, cls = '', size = 0) {
    if (fxN >= (calm() ? 16 : 48)) return null;
    const s = document.createElement('span'); s.className = `sbn-p ${cls}`; s.innerHTML = html; s.style.left = `${x}px`; s.style.top = `${y}px`;
    if (size) { s.style.width = s.style.height = `${size}px`; s.style.margin = `${-size / 2}px 0 0 ${-size / 2}px`; }
    fxl.appendChild(s); fxN++;
    let done = false; const end = () => { if (!done) { done = true; fxN--; s.remove(); } };
    const a = s.animate(frames, { duration: dur, easing: 'ease-out', fill: 'forwards' }); a.onfinish = end; a.oncancel = end;
    return s;
  }
  const sparkle = (x, y, n = 4, d = 0.7) => { for (let i = 0; i < (calm() ? Math.min(2, n) : n); i++) { const a = rand(0, 6.28), r = U * rand(d * 0.5, d); puff(sticker('star'), x, y, [{ transform: 'translate(0,0) scale(.3)', opacity: 1 }, { transform: `translate(${Math.cos(a) * r}px,${Math.sin(a) * r}px) scale(1) rotate(120deg)`, opacity: 0 }], 620, '', U * 0.3); } };
  let sayT = 0;
  const say = (text) => { sayEl.textContent = text; sayEl.hidden = false; clearTimeout(sayT); timers.delete(sayT); sayT = later(2600, () => { sayEl.hidden = true; }); };

  /* ---------- しゃぼんだま ---------- */
  const bs = [];
  const size = (b) => { const s = b.el.style; s.width = s.height = `${(b.r * 2).toFixed(1)}px`; s.margin = `${(-b.r).toFixed(1)}px 0 0 ${(-b.r).toFixed(1)}px`; };
  const gift = (r) => (r > U * 0.8 || Math.random() < 0.18 ? { m: 1, html: mascot(pick(FR)[0]) } : { m: 0, html: sticker(pick(GIFTS)) });
  function setGift(b, g) { b.gift = g; const s = document.createElement('span'); s.className = 'sbn-g'; s.innerHTML = g.html; b.el.appendChild(s); an(s, [{ transform: 'scale(0) rotate(-90deg)' }, { transform: 'scale(1.2) rotate(8deg)' }, { transform: 'scale(1) rotate(0)' }], 360); }
  function remove(b) { const i = bs.indexOf(b); if (i >= 0) bs.splice(i, 1); b.dead = true; b.el.remove(); }
  function spawn(x, y, r, o = {}) {
    if (bs.length >= MAX) { const old = bs.find((b) => !b.held && !b.rare); if (!old) return null; drops(old, 2); remove(old); }
    const el = document.createElement('div'); el.className = 'sbn-b'; el.style.setProperty('--h', `${Math.floor(rand(0, 360))}deg`); el.innerHTML = '<i></i>';
    const b = { el, x, y, r, vx: o.vx ?? rand(-20, 20), vy: o.vy ?? -rand(20, 50), ph: rand(0, 6.28), born: now, held: !!o.held, rare: !!o.rare, jig: o.held ? 0 : 1, gift: null, dead: false };
    size(b); el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`; field.appendChild(el); bs.push(b);
    if (o.gift) setGift(b, o.gift === true ? gift(r) : o.gift);
    return b;
  }
  function drops(b, n) {
    for (let i = 0; i < (calm() ? Math.min(n, 3) : n); i++) { const a = (i / n) * 6.28 + rand(-0.3, 0.3), d = b.r * rand(1.1, 1.7) + 8; puff('', b.x, b.y, [{ transform: 'translate(0,0) scale(1)', opacity: 1 }, { transform: `translate(${Math.cos(a) * d}px,${Math.sin(a) * d + 10}px) scale(.4)`, opacity: 0 }], 420, 'drop'); }
  }
  let combo = 0, lastPop = -9999;
  function popB(b) {
    remove(b); drops(b, 7);
    if (!calm()) puff('', b.x, b.y, [{ transform: 'scale(.9)', opacity: 0.9 }, { transform: 'scale(1.35)', opacity: 0 }], 260, 'ring', b.r * 2);
    tone(clamp(480 + 9000 / b.r, 560, 1500), 0.07, 'triangle', 0.08, -350); noise(0.05, 0.03, 4200);
    combo = now - lastPop < 1300 ? combo + 1 : 0; lastPop = now;
    tone(RISE[combo % RISE.length] * (combo >= RISE.length ? 2 : 1), 0.24, 'sine', 0.08, 0, 0.03);
    if (combo && combo % 8 === 0) cheer();
    if (b.gift) dropGift(b);
  }
  function cheer() {
    melody([523, 659, 784, 1047], 0.1, 'triangle', 0.07); an(whoIn, [{ transform: 'translateY(0)' }, { transform: `translateY(${calm() ? -8 : -30}%) rotate(-8deg)` }, { transform: 'translateY(0)' }, { transform: `translateY(${calm() ? -5 : -16}%) rotate(8deg)` }, { transform: 'translateY(0)' }], 700);
    for (let i = 0; i < (calm() ? 2 : 6); i++) puff(sticker(pick(['star', 'heart', 'note'])), tipX, tipY, [{ transform: 'translate(0,0) scale(.3)', opacity: 1 }, { transform: `translate(${rand(-2, 2) * U}px,${-rand(1.5, 3.5) * U}px) scale(1.1) rotate(${rand(-90, 90)}deg)`, opacity: 0 }], 1200, '', U * 0.45);
  }
  const blowOne = (r, o = {}) => { const b = spawn(tipX, tipY, r, { vx: rand(10, 120), vy: -rand(30, 150), ...o }); if (b) an(wand, [{ transform: 'scale(1)' }, { transform: 'scale(1.18)' }, { transform: 'scale(1)' }], 220); return b; };
  function release(b, vx, vy) { b.held = false; b.jig = 1; b.vx = vx; b.vy = vy; b.born = now; }

  /* ---------- なかの おたのしみ：ちいさな パラシュートで おりてくる ---------- */
  const fallers = [];
  const dropF = (f) => { const i = fallers.indexOf(f); if (i >= 0) fallers.splice(i, 1); clearTimeout(f.t); timers.delete(f.t); f.el.remove(); };
  function dropGift(b) {
    if (fallers.length >= 6) dropF(fallers[0]);
    const el = document.createElement('div'); el.className = `sbn-f${b.gift.m ? ' m' : ''}`; el.dataset.k = 'gift'; el.innerHTML = `<i class="sbn-para">${PARA}</i><span class="sbn-item">${b.gift.html}</span>`;
    const f = { el, item: el.lastChild, x: b.x, y: b.y + U * 0.3, ph: rand(0, 6), land: H - U * rand(0.25, 0.95), m: b.gift.m, landed: false, t: 0 };
    el.style.transform = `translate3d(${f.x}px,${f.y}px,0)`; fall.appendChild(el); fallers.push(f);
    an(el.firstChild, [{ transform: 'scale(.2)' }, { transform: 'scale(1.1)' }, { transform: 'scale(1)' }], 300);
    if (f.m) [1047, 1319, 1047, 1319, 1568].forEach((n, i) => tone(n, 0.08, 'triangle', 0.06, 0, 0.1 + i * 0.07)); else { tone(1319, 0.14, 'sine', 0.06, 0, 0.08); tone(1568, 0.2, 'sine', 0.05, 0, 0.18); }
  }
  function tapGift(el) {
    const f = fallers.find((g) => g.el === el); if (!f) return;
    [1175, 1568, 1175, 1568].forEach((n, i) => tone(n * (f.m ? 1 : 0.75), 0.07, 'triangle', 0.07, 0, i * 0.07));
    an(f.item, [{ transform: 'translateY(0) rotate(0)' }, { transform: `translateY(${calm() ? -15 : -45}%) rotate(-14deg)` }, { transform: 'translateY(0) rotate(10deg)' }, { transform: 'translateY(0) rotate(0)' }], 480);
    sparkle(f.x, f.y - U * 0.4, 4); if (f.landed) { clearTimeout(f.t); timers.delete(f.t); f.t = later(5000, () => fadeF(f)); }
  }
  const fadeF = (f) => { an(f.el, [{ opacity: 1 }, { opacity: 0 }], 500).onfinish = () => dropF(f); };

  /* ---------- けしき と なかまの こたえ ---------- */
  let sky = 0, sunN = 0, whoN = 0, fi = 0, blowAt = 0;
  const voice = (delay = 0) => FR[fi][2].forEach((f, i) => { if (f) tone(f, 0.17, FR[fi][1], 0.09, 0, delay + i * 0.12); });
  const TAP = {
    sun(el, x, y) {
      sunN++; an(sunIn, calm() ? [{ transform: 'rotate(-12deg)' }, { transform: 'rotate(12deg)' }, { transform: 'rotate(0)' }] : [{ transform: 'rotate(0) scale(1)' }, { transform: 'rotate(200deg) scale(1.2)' }, { transform: 'rotate(360deg) scale(1)' }], 700);
      [0, 2, 4].forEach((n, i) => tone(NOTES[(n + sunN) % 8], 0.5, 'sine', 0.06, 0, i * 0.05)); sparkle(x, y, 5, 1.1);
      if (sunN % 3 === 0) { sky = (sky + 1) % 3; root.dataset.sky = SKY[sky]; play?.classList.toggle('sbn-dark', sky === 2); }
    },
    cloud(el) {
      const c = clouds[+el.dataset.i]; const d = c.x < W / 2 ? 1 : -1;
      an(c.in, [{ transform: 'scale(1)' }, { transform: 'scale(1.25,.75)' }, { transform: 'scale(.92,1.1)' }, { transform: 'scale(1)' }], 460); el.classList.add('blow'); later(700, () => el.classList.remove('blow'));
      noise(0.7, 0.07, 900, 0.5); tone(294, 0.5, 'sine', 0.04, 220);
      for (const b of bs) if (!b.held) { const f = clamp(1.2 - Math.abs(b.y - c.y) / (H * 0.9), 0.3, 1); b.vx += d * rand(170, 300) * f; b.jig = 1; }
      for (let i = 0; i < (calm() ? 1 : 3); i++) puff('', c.x + d * U * 0.6, c.y + (i - 1) * U * 0.3, [{ transform: 'translateX(0) scaleX(.3)', opacity: 0.9 }, { transform: `translateX(${d * U * 2.6}px) scaleX(1)`, opacity: 0 }], 600 + i * 120, 'gust');
    },
    flower(el) {
      const i = +el.dataset.i; const r = el.getBoundingClientRect(); const x = r.left + r.width / 2 - rect.left, y = r.top + r.height * 0.3 - rect.top;
      an(el.firstChild, [{ transform: 'scale(1) rotate(0)' }, { transform: 'scale(1.4) rotate(-12deg)' }, { transform: 'scale(.92) rotate(8deg)' }, { transform: 'scale(1) rotate(0)' }], 460);
      tone(NOTES[i * 2 + 1], 0.35, 'triangle', 0.08); tone(NOTES[i * 2 + 1] * 2, 0.2, 'sine', 0.03, 0, 0.05);
      spawn(x, y, rand(10, 18), { vx: rand(-30, 30), vy: -rand(60, 110) }); spawn(x, y, rand(8, 13), { vx: rand(-50, 50), vy: -rand(90, 140) });
    },
    who() {
      const n = whoN++ % 4; if (n !== 3) voice();
      if (n === 0) { an(whoIn, [{ transform: 'translateY(0) scale(1.1,.88)' }, { transform: `translateY(${calm() ? -10 : -38}%) scale(.95,1.06)` }, { transform: 'translateY(0) scale(1.08,.92)' }, { transform: 'translateY(0) scale(1)' }], 620); for (let i = 0; i < (calm() ? 3 : 6); i++) later(i * 70, () => blowOne(rand(10, 26))); }
      else if (n === 1) { an(whoIn, [1, -1, 1, -1, 1].map((s) => ({ transform: `scaleX(${s})` })), calm() ? 1400 : 800); [1047, 1319, 1047, 1319].forEach((f, i) => tone(f, 0.07, 'sine', 0.05, 0, 0.3 + i * 0.07)); blowOne(rand(16, 28)); later(200, () => blowOne(rand(12, 20))); }
      else if (n === 2) { an(whoIn, [{ transform: 'scale(1)' }, { transform: 'scale(1.16,.88)' }, { transform: 'scale(.96,1.05)' }, { transform: 'scale(1)' }], 700); tone(262, 0.6, 'sine', 0.07, 400, 0.1); blowOne(clamp(U * 0.62, 40, 80), { vx: rand(20, 50), vy: -40, gift: true }); }
      else { an(whoIn, [{ transform: 'scale(1) rotate(0)' }, { transform: 'scale(0) rotate(180deg)' }], 200).onfinish = () => { if (dead) return; fi = (fi + 1) % FR.length; root.querySelector('.sbn-pic').innerHTML = mascot(FR[fi][0]); an(whoIn, [{ transform: 'scale(0)' }, { transform: 'scale(1.18)' }, { transform: 'scale(1)' }], 320); voice(); const r = who.getBoundingClientRect(); burst(r.left + r.width / 2, r.top + r.height / 2, 12); }; tone(880, 0.2, 'sine', 0.07, -500); }
    },
    blow() {
      an(blowBtn, [{ transform: 'scale(1)' }, { transform: 'scale(.86)' }, { transform: 'scale(1.08)' }, { transform: 'scale(1)' }], 320);
      if (now < blowAt) { tone(659, 0.08, 'sine', 0.06); blowOne(rand(10, 20)); return; }
      blowAt = now + 600; noise(0.5, 0.05, 1600, 0.6); NOTES.slice(0, 6).forEach((f, i) => tone(f, 0.14, 'sine', 0.05, 0, i * 0.06));
      const n = calm() ? 5 : 11; for (let i = 0; i < n; i++) later(i * 45, () => blowOne(rand(10, 34), { vx: rand(-60, 200), vy: -rand(50, 210), gift: Math.random() < 0.14 }));
    },
    mic() { toggleMic(); },
    gift(el) { tapGift(el); },
  };

  /* ---------- こえで ふく（おとなが 入れたときだけ） ---------- */
  let mic = null, micBusy = false, micAt = 0;
  async function toggleMic() {
    if (micBusy) return;
    if (mic) { mic.stop(); mic = null; micBtn.classList.remove('on'); micBtn.setAttribute('aria-pressed', 'false'); tone(440, 0.14, 'sine', 0.06, -150); return; }
    micBusy = true; tone(523, 0.12, 'sine', 0.06, 200);
    try { const m = await openMic(); if (dead) { m.stop(); return; } mic = m; micBtn.classList.add('on'); micBtn.setAttribute('aria-pressed', 'true'); say('ふーっと ふいてね'); }
    catch { if (!dead) { an(micBtn, [0, -8, 8, -5, 5, 0].map((d) => ({ transform: `translateX(${d}px)` })), 400); say('こえは つかえないみたい'); } }
    finally { micBusy = false; }
  }

  /* ---------- ゆび（なんぼんでも いっしょに） ---------- */
  const ptrs = new Map();
  function down(e) {
    e.preventDefault(); if (hint) { hint.remove(); hint = null; }
    rect = root.getBoundingClientRect(); const x = e.clientX - rect.left, y = e.clientY - rect.top;
    try { root.setPointerCapture(e.pointerId); } catch { /* つかめなくても遊べる */ }
    const el = e.target.closest ? e.target.closest('[data-k]') : null; const kd = el ? el.dataset.k : '';
    if (kd === 'blow' || kd === 'mic' || kd === 'gift') return TAP[kd](el, x, y);
    // ちいさい しゃぼんだまも さわりやすいように、ゆびの近くを さがす
    let hit = null, hd = 1e9; for (const b of bs) { if (b.held) continue; const d = Math.hypot(b.x - x, b.y - y); if (d < Math.max(b.r + 8, 34) && d - b.r < hd) { hd = d - b.r; hit = b; } }
    if (hit) return popB(hit);
    if (TAP[kd]) return TAP[kd](el, x, y);
    const b = spawn(x, y - 26, 13, { held: true }); if (!b) return;
    ptrs.set(e.pointerId, { b, x, y, sx: x, sy: y, lx: x, ly: y, stream: false, dist: 0, tick: 0, n: 0 });
    tone(330, 0.1, 'sine', 0.06, 220);
  }
  function move(e) {
    const p = ptrs.get(e.pointerId); if (!p) return;
    const x = clamp(e.clientX - rect.left, 0, W), y = clamp(e.clientY - rect.top, 0, H);
    if (!p.stream && Math.hypot(x - p.sx, y - p.sy) > 30) { p.stream = true; if (p.b) { release(p.b, (x - p.sx) * 0.8, -40); p.b = null; } tone(523, 0.12, 'sine', 0.05, 300); }
    if (p.stream) {
      p.dist += Math.hypot(x - p.lx, y - p.ly);
      if (p.dist > 34) { p.dist = 0; const r = rand(8, 17); spawn(x, y - r - 6, r, { vx: (x - p.lx) * 2 + rand(-20, 20), vy: -rand(20, 70) }); tone(pick(NOTES) * 2, 0.07, 'sine', 0.028); }
    }
    p.lx = p.x = x; p.ly = p.y = y;
  }
  function up(e) {
    const p = ptrs.get(e.pointerId); if (!p) return; ptrs.delete(e.pointerId);
    if (p.b && !p.b.dead) { release(p.b, rand(-15, 15), -30 - p.b.r * 0.3); tone(392 + p.b.r * 3, 0.22, 'sine', 0.06, 260); noise(0.12, 0.02, 3200); }
  }
  const noMenu = (e) => e.preventDefault();
  root.addEventListener('pointerdown', down); root.addEventListener('pointermove', move); root.addEventListener('pointerup', up); root.addEventListener('pointercancel', up);
  root.addEventListener('contextmenu', noMenu); root.addEventListener('dragstart', noMenu);

  /* ---------- まいフレーム：ふくらむ・ただよう・ぶつかる・おりてくる ---------- */
  let nextAuto = 1200, nextRare = 0, mergeAt = 0, t0 = 0;
  const stop = loop((dt, t) => {
    if (document.hidden) return; if (!t0) { t0 = t; nextRare = t + rand(16000, 22000); nextAuto = t + 800; } now = t;
    const slow = calm() ? 0.6 : 1; wind = (Math.sin(t / 7000) * 26 + Math.sin(t / 2300 + 1) * 12) * slow;
    for (const c of clouds) { c.fx += c.sp * dt * slow; if (c.fx > 1.2) c.fx = -0.2; c.x = c.fx * W; c.el.style.transform = `translate3d(${c.x.toFixed(1)}px,${c.y.toFixed(1)}px,0)`; }
    for (const p of ptrs.values()) {
      const b = p.b; if (!b || b.dead) { p.b = null; continue; }
      b.r = Math.min(rMax, b.r + (24 + b.r * 0.55) * dt); size(b); b.x = p.x; b.y = Math.max(b.r * 0.6, p.y - b.r * 0.9 - 14);
      p.tick += dt; if (p.tick > 0.24) { p.tick = 0; tone(RISE[Math.min(p.n++, RISE.length - 1)], 0.1, 'sine', 0.035); }
      if (!b.gift && b.r > rMax * 0.55) { setGift(b, gift(b.r)); tone(1319, 0.12, 'sine', 0.06); tone(1760, 0.2, 'sine', 0.05, 0, 0.1); }
      if (b.r >= rMax) { release(b, rand(-20, 20), -36); tone(196, 0.3, 'sine', 0.09, 120); p.b = p.stream ? null : spawn(p.x, p.y - 26, 13, { held: true }); p.n = 0; }
    }
    for (let i = bs.length - 1; i >= 0; i--) {
      const b = bs[i];
      if (!b.held) {
        const lift = (b.rare ? 34 : 20 + 800 / b.r) * slow, k = Math.min(1, dt * 0.9);
        b.vx += (wind + Math.sin(t / 900 + b.ph) * 14 - b.vx) * k; b.vy += (-lift - b.vy) * k;
        b.x += b.vx * dt; b.y += b.vy * dt;
        if (b.x < b.r) { b.x = b.r; b.vx = Math.abs(b.vx) * 0.5; } else if (b.x > W - b.r) { b.x = W - b.r; b.vx = -Math.abs(b.vx) * 0.5; }
        if (b.y < -b.r - 30) { remove(b); continue; }
      }
      b.jig *= Math.exp(-dt * 2.4);
      const wob = (b.held ? 0.05 : 0.02 + b.jig * 0.1) * (calm() ? 0.5 : 1), a = t / (b.held ? 95 : 250) + b.ph, s = Math.sin(a) * wob;
      b.el.style.transform = `translate3d(${b.x.toFixed(1)}px,${b.y.toFixed(1)}px,0) rotate(${(Math.sin(t / 1300 + b.ph) * 14).toFixed(1)}deg) scale(${(1 + s).toFixed(3)},${(1 - s).toFixed(3)})`;
    }
    // やわらかく ぶつかる。ちいさいの どうしは くっついて 大きくなる
    for (let i = 0; i < bs.length; i++) {
      const a = bs[i]; if (a.dead) continue;
      for (let j = i + 1; j < bs.length; j++) {
        const b = bs[j]; if (b.dead) continue; const dx = b.x - a.x, dy = b.y - a.y, rr = a.r + b.r; if (Math.abs(dx) > rr || Math.abs(dy) > rr) continue;
        const d2 = dx * dx + dy * dy; if (d2 >= rr * rr || d2 < 0.01) continue; const d = Math.sqrt(d2), ov = rr - d, nx = dx / d, ny = dy / d;
        if (t > mergeAt && !a.held && !b.held && !a.gift && !b.gift && !a.rare && !b.rare && rr < U * 0.9 && ov > Math.min(a.r, b.r) * 0.7 && t - a.born > 1500 && t - b.born > 1500) {
          const big = a.r >= b.r ? a : b, sm = big === a ? b : a; big.r = Math.sqrt(a.r * a.r + b.r * b.r); size(big); big.jig = 1; sm.dead = true; mergeAt = t + 400; tone(262, 0.16, 'sine', 0.045, 130); continue;
        }
        const f = ov * Math.min(1, dt * 5), ma = b.r / rr, mb = a.r / rr;
        if (!a.held) { a.x -= nx * f * ma; a.y -= ny * f * ma; a.vx -= nx * ov * 2 * dt * ma; a.vy -= ny * ov * 2 * dt * ma; }
        if (!b.held) { b.x += nx * f * mb; b.y += ny * f * mb; b.vx += nx * ov * 2 * dt * mb; b.vy += ny * ov * 2 * dt * mb; }
      }
    }
    for (let i = bs.length - 1; i >= 0; i--) if (bs[i].dead) remove(bs[i]);
    for (const f of fallers) {
      if (f.landed) continue;
      f.y += 72 * slow * dt; f.x = clamp(f.x + (wind * 0.3 + Math.sin(t / 500 + f.ph) * 26) * dt, U * 0.5, W - U * 0.5); f.land = Math.min(f.land, H - U * 0.2);
      f.el.style.transform = `translate3d(${f.x.toFixed(1)}px,${f.y.toFixed(1)}px,0) rotate(${(Math.sin(t / 500 + f.ph) * 9 * slow).toFixed(1)}deg)`;
      if (f.y >= f.land) { f.landed = true; f.el.classList.add('landed'); f.el.style.transform = `translate3d(${f.x.toFixed(1)}px,${f.land.toFixed(1)}px,0)`; an(f.item, [{ transform: 'scale(1.15,.82)' }, { transform: 'translateY(-18%) scale(.97,1.04)' }, { transform: 'scale(1)' }], 380); tone(294, 0.14, 'triangle', 0.07, 220); f.t = later(5000, () => fadeF(f)); }
    }
    if (t > nextAuto) { nextAuto = t + rand(1400, 2600) / slow; if (bs.length < 24) blowOne(rand(12, 30), { vx: rand(10, 60), vy: -rand(30, 80), gift: Math.random() < 0.1 }); }
    if (t > nextRare) { nextRare = t + rand(32000, 52000); const r = clamp(U * 1.05, 64, 120); if (spawn(rand(0.25, 0.75) * W, H + r, r, { rare: true, vx: 0, vy: -40, gift: { m: 1, html: mascot(pick(FR)[0]) } })) { tone(NOTES[3], 0.3, 'sine', 0.05); tone(NOTES[5], 0.4, 'sine', 0.05, 0, 0.2); } }
    if (mic) { const lv = mic.level(3.2); if (lv > 0.2 && t > micAt) { micAt = t + 190 - lv * 120; blowOne(9 + lv * 32, { vx: rand(10, 90), vy: -rand(40, 100) - lv * 90 }); } }
  });

  return () => {
    dead = true; stop(); for (const id of timers) clearTimeout(id); timers.clear(); try { mic?.stop(); } catch { /* もう止まっている */ } mic = null;
    ro?.disconnect(); window.removeEventListener('resize', layout); play?.classList.remove('sbn-dark'); ptrs.clear(); bs.length = 0; fallers.length = 0; root.remove();
  };
}

const ART = `<svg class="sbn-art" viewBox="0 0 104 104" aria-hidden="true" focusable="false"><use href="#m-mimi" x="0" y="44" width="58" height="58"/><path d="M62 82 50 98" fill="none" stroke="${INK}" stroke-width="8" stroke-linecap="round"/><path d="M62 82 50 98" fill="none" stroke="#F7C531" stroke-width="3.500" stroke-linecap="round"/><circle cx="69" cy="72" r="11" fill="rgba(255,255,255,.6)" stroke="${INK}" stroke-width="7"/><circle cx="69" cy="72" r="11" fill="none" stroke="#EE6FA6" stroke-width="3"/><g ${P}><circle cx="74" cy="34" r="22" fill="#E3F5FF"/><circle cx="34" cy="24" r="14" fill="#FFE6F0"/><circle cx="92" cy="66" r="8" fill="#EAFFDD"/><circle cx="52" cy="50" r="6" fill="#FFF6C9"/></g><use href="#s-heart" x="62" y="23" width="24" height="24"/><path d="M62 22q5-7 13-6M27 16q3-4 8-4" fill="none" stroke="#fff" stroke-width="3.500" stroke-linecap="round"/></svg>`;

export default { id: 'bubbles', name: 'しゃぼんだま', color: 'pink', art: () => ART, start };
