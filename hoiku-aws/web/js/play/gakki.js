// がっき：もっきん・たいこ・すず・なかまの うたごえ。さわった しゅんかんに おとが でる。
// まちがいは ない。みんなで たたくほど、なかまが のりのりで おどる。
import { tone, noise, melody, pop, loop, rand, pick, clamp, reduceMotion, mascot, sticker } from './kit.js';

const INK = '#3B2A1F';
// もっきん：ド レ ミ ファ ソ ラ シ ド（うたが ひけるように）
const BARS = [[523.25, '#E8473B'], [587.33, '#F5902A'], [659.25, '#F7C531'], [698.46, '#5DB548'], [783.99, '#2FAA9C'], [880, '#45A3E6'], [987.77, '#4470D0'], [1046.5, '#9061CF']];
const BELLS = [[1319, '#EE6FA6'], [1568, '#45A3E6'], [2093, '#5DB548']];
// なかまの うたごえ（それぞれ ちがう たかさ・ちがう こえ）
const PALS = [
  ['moko', '#E8473B', () => { tone(196, 0.42, 'triangle', 0.17, -20); tone(392, 0.3, 'sine', 0.06); }],
  ['ho', '#F7C531', () => { tone(330, 0.2, 'sine', 0.16, -30); tone(294, 0.42, 'sine', 0.16, -20, 0.2); }],
  ['mimi', '#5DB548', () => { tone(523, 0.13, 'triangle', 0.12, 130); tone(659, 0.22, 'triangle', 0.12, 0, 0.11); }],
  ['piyo', '#45A3E6', () => { tone(1047, 0.09, 'sine', 0.1, 300); tone(1319, 0.13, 'sine', 0.1, 200, 0.1); }],
  ['mojapo', '#9061CF', () => { tone(440, 0.5, 'sine', 0.13, 220); tone(660, 0.5, 'sine', 0.06, 330); }],
];
const BEAT = 500; // 1 ぱくの ながさ（ミリびょう）
// きいて まねっこ：むかしから ある うた（[ばん, ぱく]）
const TUNES = [
  [[0, 1], [0, 1], [4, 1], [4, 1], [5, 1], [5, 1], [4, 2], [3, 1], [3, 1], [2, 1], [2, 1], [1, 1], [1, 1], [0, 2]], // きらきらぼし
  [[0, 1], [1, 1], [2, 1], [3, 1], [2, 1], [1, 1], [0, 2], [2, 1], [3, 1], [4, 1], [5, 1], [4, 1], [3, 1], [2, 2], [0, 2], [0, 2], [0, 2], [0, 2], [0, 0.5], [0, 0.5], [1, 0.5], [1, 0.5], [2, 0.5], [2, 0.5], [3, 0.5], [3, 0.5], [2, 1], [1, 1], [0, 2]], // かえるの うた
];

const SND = {
  bar: (i) => { const f = BARS[i][0]; tone(f, 0.55, 'sine', 0.17); tone(f * 2, 0.16, 'triangle', 0.04); tone(f * 4, 0.05, 'sine', 0.03); },
  big: () => { tone(105, 0.34, 'sine', 0.34, -55); tone(210, 0.14, 'triangle', 0.1, -90); noise(0.07, 0.1, 180, 0.7); },
  small: () => { tone(240, 0.13, 'triangle', 0.14, -90); noise(0.17, 0.11, 1900, 0.7); },
  cym: () => { noise(0.8, 0.06, 7500, 0.5); noise(0.3, 0.05, 4200, 1.2); },
  tam: () => { noise(0.1, 0.09, 6200, 2.5); noise(0.14, 0.06, 9000, 3, 0.06); tone(196, 0.08, 'sine', 0.08, -40); },
  bell: (i) => { const f = BELLS[i][0]; tone(f, 1.0, 'sine', 0.1); tone(f * 2.76, 0.35, 'sine', 0.025); },
};

/* ---------- え ---------- */
const g = (body, sw = 5) => `<g stroke="${INK}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round">${body}</g>`;
const drum = (c, c2) => `<svg viewBox="0 0 200 172" aria-hidden="true">${g(`<path d="M36 148l-8 16M164 148l8 16" fill="none"/><path d="M18 52v74a82 26 0 0 0 164 0V52z" fill="${c}"/><path d="M18 82l27 34 27-30 28 34 28-34 27 30 27-34" fill="none" stroke="${c2}" stroke-width="7"/><ellipse cx="100" cy="52" rx="82" ry="27" fill="#FFF6E0"/><ellipse cx="100" cy="52" rx="40" ry="12" fill="none" stroke="#E9D9B4" stroke-width="3"/>`)}</svg>`;
const CYM = `<svg viewBox="0 0 200 172" aria-hidden="true">${g('<path d="M100 60v96M100 154l-36 12M100 154l36 12" fill="none"/><ellipse cx="100" cy="52" rx="88" ry="20" fill="#F7C531"/><ellipse cx="100" cy="45" rx="28" ry="9" fill="#FFE27A"/><circle cx="100" cy="36" r="6" fill="#A9733F"/>')}</svg>`;
const TAM = `<svg viewBox="0 0 170 170" aria-hidden="true">${g(`<circle cx="85" cy="85" r="74" fill="#F5902A"/><circle cx="85" cy="85" r="53" fill="#FFF6E0"/>${[0, 1, 2, 3, 4, 5].map((k) => { const a = (k * 60 + 30) * Math.PI / 180; return `<circle cx="${(85 + 63.5 * Math.cos(a)).toFixed(1)}" cy="${(85 + 63.5 * Math.sin(a)).toFixed(1)}" r="10" fill="#F7C531" stroke-width="3.5"/>`; }).join('')}`)}</svg>`;
const bell = (c) => `<svg viewBox="0 0 100 130" aria-hidden="true">${g(`<rect x="40" y="6" width="20" height="36" rx="8" fill="#A9733F"/><circle cx="50" cy="108" r="11" fill="#F7C531"/><path d="M50 34C24 36 22 84 8 104h84C78 84 76 36 50 34z" fill="${c}"/><path d="M30 84h40" fill="none" stroke="#fff" stroke-opacity=".6"/>`, 4.5)}</svg>`;
const FROG = `<svg viewBox="0 0 64 64" aria-hidden="true">${g('<circle cx="20" cy="20" r="10" fill="#5DB548"/><circle cx="44" cy="20" r="10" fill="#5DB548"/><ellipse cx="32" cy="38" rx="25" ry="19" fill="#5DB548"/><circle cx="20" cy="20" r="3.6" fill="#3B2A1F" stroke="none"/><circle cx="44" cy="20" r="3.6" fill="#3B2A1F" stroke="none"/><path d="M20 42q12 10 24 0" fill="none"/><circle cx="13" cy="40" r="4" fill="#EE6FA6" stroke="none"/><circle cx="51" cy="40" r="4" fill="#EE6FA6" stroke="none"/>', 3)}</svg>`;
const MARACA = `<svg viewBox="0 0 64 64" aria-hidden="true">${g('<g transform="rotate(-28 22 34)"><rect x="19" y="32" width="6" height="26" rx="3" fill="#A9733F"/><ellipse cx="22" cy="20" rx="12" ry="15" fill="#E8473B"/><path d="M11 20h22" stroke="#F7C531" fill="none"/></g><g transform="rotate(28 42 34)"><rect x="39" y="32" width="6" height="26" rx="3" fill="#A9733F"/><ellipse cx="42" cy="20" rx="12" ry="15" fill="#2FAA9C"/><path d="M31 20h22" stroke="#F7C531" fill="none"/></g>', 3)}</svg>`;
const MOON = `<svg class="gk-moon" viewBox="0 0 64 64" aria-hidden="true">${g('<path d="M40 8a25 25 0 1 0 16 38A21 21 0 0 1 40 8z" fill="#F7C531"/>', 3)}</svg>`;
const HAND = `<svg viewBox="0 0 64 64" aria-hidden="true">${g('<path d="M25 34V12a6.5 6.5 0 0 1 13 0v15c9 0 17 3 17 14 0 12-8 20-21 20-10 0-16-6-20-16-2-6 4-9 8-4z" fill="#FFE8D2"/>', 3)}</svg>`;
const xyloPic = (n) => `<svg viewBox="0 0 104 104" aria-hidden="true">${g(`<path d="M10 40h84M10 70h84" stroke="#A9733F" stroke-width="7" fill="none"/>${Array.from({ length: n }, (_, i) => { const h = 76 - i * (36 / (n - 1)), w = 78 / n; return `<rect x="${(13 + i * w).toFixed(1)}" y="${(55 - h / 2).toFixed(1)}" width="${(w - 3).toFixed(1)}" height="${h.toFixed(1)}" rx="5" fill="${BARS[Math.round(i * 7 / (n - 1))][1]}"/>`; }).join('')}<path d="M52 96L84 30" fill="none" stroke-width="4"/><circle cx="85" cy="27" r="9" fill="#EE6FA6"/>`, 3)}</svg>`;
const flag = (c) => `<svg viewBox="0 0 30 34" aria-hidden="true"><path d="M3 3h24L15 30z" fill="${c}" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/></svg>`;
const ctl = (cls, attr, pic, label) => `<button type="button" class="gk-cbtn ${cls}" ${attr} aria-label="${label}">${pic}<i class="gk-play"></i></button>`;

function start(stage) {
  stage.innerHTML = `<div class="gk bg0">
    <div class="gk-back"><i class="gk-b1"></i><i class="gk-b2"></i><i class="gk-b3"></i></div>
    <div class="gk-floor"></div>
    <section class="gk-band">
      <div class="gk-top">
        <button type="button" class="gk-sky" data-hit="sky" aria-label="おそらを かえる">${sticker('sun')}${MOON}</button>
        <div class="gk-flags">${Array.from({ length: 11 }, (_, i) => flag(BARS[i % 8][1])).join('')}</div>
        <div class="gk-ctl">${ctl('gk-tune', 'data-hit="tune" data-i="0"', sticker('star'), 'きらきらぼしを きく')}${ctl('gk-tune', 'data-hit="tune" data-i="1"', FROG, 'かえるの うたを きく')}${ctl('gk-beat', 'data-hit="beat"', MARACA, 'リズムを ならす')}</div>
      </div>
      <div class="gk-pals">${PALS.map(([n, c], i) => `<button type="button" class="gk-pal" data-hit="pal" data-i="${i}" style="--c:${c}" aria-label="なかまの うた"><span class="gk-dance"><span class="gk-hop">${mascot(n)}</span></span><span class="gk-box"></span></button>`).join('')}</div>
    </section>
    <section class="gk-panel gk-xylo show" data-p="xylo"><div class="gk-xy">${BARS.map(([, c], i) => `<div class="gk-col" style="--c:${c};--h:${100 - i * 6}%"><div class="gk-bar"></div></div>`).join('')}<span class="gk-hand">${HAND}</span></div></section>
    <section class="gk-panel gk-drum" data-p="drum">
      <button type="button" class="gk-hit gk-big" data-hit="big" aria-label="おおきい たいこ">${drum('#E8473B', '#F7C531')}</button>
      <button type="button" class="gk-hit gk-small" data-hit="small" aria-label="ちいさい たいこ">${drum('#45A3E6', '#fff')}</button>
      <button type="button" class="gk-hit gk-cym" data-hit="cym" aria-label="シンバル">${CYM}</button>
    </section>
    <section class="gk-panel gk-bell" data-p="bell">
      <button type="button" class="gk-hit gk-tam" data-hit="tam" aria-label="タンバリン">${TAM}</button>
      ${BELLS.map(([, c], i) => `<button type="button" class="gk-hit gk-bl" data-hit="bell" data-i="${i}" aria-label="すず">${bell(c)}</button>`).join('')}
    </section>
    <nav class="gk-tabs">
      <button type="button" class="gk-tab on" data-tab="xylo" aria-label="もっきん">${xyloPic(5)}</button>
      <button type="button" class="gk-tab" data-tab="drum" aria-label="たいこ">${drum('#E8473B', '#F7C531')}</button>
      <button type="button" class="gk-tab" data-tab="bell" aria-label="すず">${bell('#EE6FA6')}</button>
    </nav>
    <div class="gk-fx"></div></div>`;
  const q = (s) => stage.querySelector(s), qa = (s) => [...stage.querySelectorAll(s)];
  const root = q('.gk'), fxEl = q('.gk-fx'), xy = q('.gk-xy'), cols = qa('.gk-col'), bars = qa('.gk-bar'), dancers = qa('.gk-dance'), hops = qa('.gk-hop');
  const tuneBtns = qa('.gk-tune'), beatBtn = q('.gk-beat');
  let alive = true, energy = 0, phase = 0, hits = 0, bg = 0, lastParty = 0, touched = false, tune = null, beat = null, guest = null;
  let xr = xy.getBoundingClientRect(), rr = root.getBoundingClientRect();
  const timers = new Set(), litT = new Map(), xp = new Map();
  const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); if (alive) fn(); }, ms); timers.add(id); return id; };
  const drop = (id) => { clearTimeout(id); timers.delete(id); };

  function fit() { rr = root.getBoundingClientRect(); root.classList.toggle('phone', Math.min(rr.width, rr.height) < 520); root.classList.toggle('wide', rr.width > rr.height * 1.12); xr = xy.getBoundingClientRect(); }
  const ro = new ResizeObserver(fit); ro.observe(stage); fit();

  /* ---------- こたえる うごき ---------- */
  const MOVES = {
    bar: [{ transform: 'translateY(0) scaleY(1)' }, { transform: 'translateY(7px) scaleY(.95)' }, { transform: 'translateY(-4px) scaleY(1.03)' }, { transform: 'translateY(0) scaleY(1)' }],
    drum: [{ transform: 'scale(1)' }, { transform: 'scale(1.06, .88)' }, { transform: 'scale(.97, 1.06)' }, { transform: 'scale(1)' }],
    cym: [{ transform: 'rotate(0)' }, { transform: 'rotate(-9deg)' }, { transform: 'rotate(7deg)' }, { transform: 'rotate(-4deg)' }, { transform: 'rotate(2deg)' }, { transform: 'rotate(0)' }],
    tam: [{ transform: 'rotate(0)' }, { transform: 'rotate(-12deg) scale(1.05)' }, { transform: 'rotate(11deg)' }, { transform: 'rotate(-8deg)' }, { transform: 'rotate(5deg)' }, { transform: 'rotate(0)' }],
    bell: [{ transform: 'rotate(0)' }, { transform: 'rotate(18deg)' }, { transform: 'rotate(-14deg)' }, { transform: 'rotate(8deg)' }, { transform: 'rotate(-4deg)' }, { transform: 'rotate(0)' }],
    pal: [{ transform: 'translateY(0) scale(1)' }, { transform: 'translateY(-26%) scale(.94, 1.08)' }, { transform: 'translateY(0) scale(1.08, .9)' }, { transform: 'translateY(-8%) scale(1)' }, { transform: 'translateY(0) scale(1)' }],
    soft: [{ transform: 'scale(1)' }, { transform: 'scale(.95)' }, { transform: 'scale(1)' }],
    btn: [{ transform: 'scale(1)' }, { transform: 'scale(1.16) rotate(-8deg)' }, { transform: 'scale(1)' }],
  };
  const DUR = { bar: 300, drum: 260, cym: 700, tam: 420, bell: 620, pal: 520, soft: 180, btn: 300 };
  function wob(el, kind) { if (!el || !el.animate) return; const k = reduceMotion() ? 'soft' : kind; el.animate(MOVES[k], { duration: DUR[k], easing: 'ease-out' }); }
  function lit(el, ms = 170) { el.classList.add('lit'); if (litT.has(el)) drop(litT.get(el)); litT.set(el, later(() => { el.classList.remove('lit'); litT.delete(el); }, ms)); }
  function note(cx, cy, n = 1) { // おとの しるしが ふわっと のぼる
    const rm = reduceMotion(), cap = rm ? 8 : 28;
    for (let i = 0; i < n && fxEl.childElementCount < cap; i++) {
      const el = document.createElement('span'); el.className = 'gk-note'; el.innerHTML = sticker(pick(['note', 'note', 'note', 'star', 'heart']));
      el.style.left = (cx - rr.left + rand(-14, 14)) + 'px'; el.style.top = (cy - rr.top - 10) + 'px'; fxEl.append(el);
      if (!el.animate) { later(() => el.remove(), 700); continue; }
      const dx = rand(-50, 50), up = rm ? 60 : rand(110, 190);
      el.animate([{ transform: 'translate(-50%,-50%) scale(.4)', opacity: 1 }, { transform: `translate(calc(-50% + ${dx * 0.5}px), calc(-50% - ${up * 0.6}px)) scale(1.1) rotate(${rand(-20, 20)}deg)`, opacity: 1, offset: 0.55 }, { transform: `translate(calc(-50% + ${dx}px), calc(-50% - ${up}px)) scale(.9) rotate(${rand(-30, 30)}deg)`, opacity: 0 }], { duration: rm ? 800 : rand(900, 1300), easing: 'ease-out' }).onfinish = () => el.remove();
    }
  }
  function played(e, amt = 0.085) { // たたくほど、なかまが のってくる
    if (!touched) { touched = true; q('.gk-hand')?.remove(); later(spawnGuest, rand(16000, 24000)); }
    energy = Math.min(1, energy + amt); hits++;
    if (e) note(e.clientX, e.clientY);
    if (hits % 60 === 0) setBg(bg + 1, false);
    const now = performance.now();
    if (energy > 0.93 && now - lastParty > 16000) { lastParty = now; party(); }
  }
  function party() { // のりのり：みんなで ジャンプ
    melody([523, 659, 784, 1047, 1319], 0.08, 'triangle', 0.09); SND.cym();
    hops.forEach((h, i) => later(() => wob(h, 'pal'), i * 70));
    const r = q('.gk-pals').getBoundingClientRect(); for (let i = 0; i < 9; i++) later(() => note(r.left + rand(0.05, 0.95) * r.width, r.top + r.height * 0.5), i * 60);
  }
  function setBg(n, byHand) { bg = n % 4; root.className = root.className.replace(/bg\d/, 'bg' + bg); if (byHand) { melody(bg === 2 ? [784, 659, 523, 392] : [523, 659, 784, 1047], 0.09, 'sine', 0.09); wob(q('.gk-sky'), 'btn'); } }

  /* ---------- もっきん（ゆびを すべらせると グリッサンド） ---------- */
  function strike(i, e, guide, len = 1) {
    SND.bar(i); wob(bars[i], 'bar'); lit(bars[i], guide ? Math.min(420, BEAT * len * 0.8) : 170);
    if (guide) { cols[i].classList.add('guide'); later(() => cols[i].classList.remove('guide'), BEAT * len * 0.8); energy = Math.min(1, energy + 0.05); const b = bars[i].getBoundingClientRect(); note(b.left + b.width / 2, b.top + 10); }
    else played(e);
  }
  const barAt = (e) => clamp(Math.floor((e.clientX - xr.left) / xr.width * 8), 0, 7);
  function xDown(e) { if (e.button > 0) return; e.preventDefault(); xr = xy.getBoundingClientRect(); try { xy.setPointerCapture(e.pointerId); } catch { /* つかめなくても ひける */ } const i = barAt(e); xp.set(e.pointerId, i); strike(i, e); }
  function xMove(e) { if (!xp.has(e.pointerId)) return; const i = barAt(e); if (i !== xp.get(e.pointerId) && e.clientY > xr.top - 40 && e.clientY < xr.bottom + 40) { xp.set(e.pointerId, i); strike(i, e); } }
  const xUp = (e) => xp.delete(e.pointerId);

  /* ---------- きいて まねっこ・リズム ---------- */
  function stopTune() { if (!tune) return; drop(tune.timer); tune = null; tuneBtns.forEach((b) => b.classList.remove('on')); cols.forEach((c) => c.classList.remove('guide')); }
  function playTune(i) {
    const same = tune && tune.i === i; stopTune(); if (same) return pop();
    showPanel('xylo');
    let t0 = performance.now() + 380;
    if (beat) t0 = beat.t0 + Math.ceil((t0 - beat.t0) / (BEAT * 2)) * BEAT * 2; // リズムが なっていたら、ぱくに あわせて はじめる
    tune = { i, n: 0, at: 0, t0, timer: 0 }; tuneBtns[i].classList.add('on'); stepTune();
  }
  function stepTune() {
    const T = tune, seq = TUNES[T.i];
    T.timer = later(() => {
      if (tune !== T) return;
      if (T.n >= seq.length) { stopTune(); melody([523, 659, 784, 1047], 0.09, 'triangle', 0.08); hops.forEach((h, k) => later(() => wob(h, 'pal'), k * 80)); return; }
      const [b, len] = seq[T.n]; strike(b, null, true, len); T.n++; T.at += len; stepTune();
    }, Math.max(0, T.t0 + T.at * BEAT - performance.now()));
  }
  function stopBeat() { if (!beat) return; drop(beat.timer); beat = null; beatBtn.classList.remove('on'); }
  function toggleBeat() { if (beat) { stopBeat(); return tone(330, 0.12, 'triangle', 0.08, -120); } beat = { n: 0, t0: performance.now() + 40, timer: 0 }; beatBtn.classList.add('on'); tickBeat(); }
  function tickBeat() {
    const B = beat, step = BEAT / 2; let wait = B.t0 + B.n * step - performance.now();
    if (wait < -400) { B.t0 = performance.now() - B.n * step; wait = 0; } // しばらく とまっていたら、いまから かぞえなおす
    B.timer = later(() => {
      if (beat !== B) return;
      if (!document.hidden) {
        const s = B.n % 8;
        if (s === 0 || s === 4) { tone(88, 0.2, 'sine', 0.2, -36); tone(176, 0.08, 'triangle', 0.05, -70); wob(beatBtn, 'soft'); energy = Math.min(1, energy + 0.02); }
        if (s === 2 || s === 6) noise(0.07, 0.04, 7000, 2); else if (s % 2) noise(0.04, 0.018, 8500, 3);
      }
      B.n++; tickBeat();
    }, Math.max(0, wait));
  }

  /* ---------- ときどき とんでくる おきゃくさん ---------- */
  function spawnGuest() {
    later(spawnGuest, rand(30000, 44000));
    if (document.hidden || guest) return;
    const kind = pick(['balloon', 'star', 'rainbow', 'ladybug']), el = document.createElement('button');
    el.type = 'button'; el.className = 'gk-guest'; el.setAttribute('aria-label', 'おきゃくさん'); el.innerHTML = sticker(kind);
    el.style.top = rand(20, 46).toFixed(0) + '%'; root.append(el); guest = el;
    const w = rr.width, rm = reduceMotion(), dur = rm ? 16000 : 11000;
    const gone = () => { el.remove(); if (guest === el) guest = null; };
    if (el.animate) el.animate([{ transform: 'translate(-100px, 0) rotate(-8deg)' }, { transform: `translate(${w * 0.33}px, ${rm ? 0 : -26}px) rotate(8deg)` }, { transform: `translate(${w * 0.66}px, ${rm ? 0 : 20}px) rotate(-8deg)` }, { transform: `translate(${w + 20}px, 0) rotate(8deg)` }], { duration: dur, easing: 'linear', fill: 'forwards' }).onfinish = gone;
    else { el.style.left = '40%'; later(gone, 8000); }
    tone(1319, 0.15, 'sine', 0.05); tone(1568, 0.2, 'sine', 0.05, 0, 0.12);
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation(); if (el.dataset.done) return; el.dataset.done = '1';
      if (kind === 'balloon') { pop(); melody([523, 659, 784, 1047], 0.07, 'triangle', 0.1); }
      else if (kind === 'star') melody([1047, 1319, 1568, 2093, 1568, 2093], 0.07, 'sine', 0.07);
      else if (kind === 'rainbow') BARS.forEach(([f], i) => tone(f, 0.3, 'sine', 0.1, 0, i * 0.06));
      else { tone(392, 0.3, 'sine', 0.12, 400); tone(784, 0.3, 'sine', 0.1, 300, 0.18); }
      note(e.clientX, e.clientY, 7); energy = 1; hops.forEach((h, i) => later(() => wob(h, 'pal'), i * 60)); gone();
    });
  }

  /* ---------- たたく ---------- */
  function showPanel(p) { qa('.gk-panel').forEach((s) => s.classList.toggle('show', s.dataset.p === p)); qa('.gk-tab').forEach((t) => t.classList.toggle('on', t.dataset.tab === p)); xr = xy.getBoundingClientRect(); }
  function onDown(e) {
    if (e.button > 0) return;
    const tab = e.target.closest('.gk-tab');
    if (tab) { e.preventDefault(); showPanel(tab.dataset.tab); wob(tab.firstElementChild, 'btn'); if (tab.dataset.tab === 'xylo') [0, 2, 4].forEach((i, k) => later(() => SND.bar(i), k * 80)); else if (tab.dataset.tab === 'drum') SND.small(); else SND.bell(0); return; }
    const b = e.target.closest('[data-hit]'); if (!b) return;
    e.preventDefault();
    const h = b.dataset.hit, i = Number(b.dataset.i || 0);
    if (h === 'pal') { PALS[i][2](); wob(hops[i], 'pal'); lit(b, 260); played(e, 0.1); }
    else if (h === 'big') { SND.big(); wob(b, 'drum'); played(e, 0.11); }
    else if (h === 'small') { SND.small(); wob(b, 'drum'); played(e); }
    else if (h === 'cym') { SND.cym(); wob(b, 'cym'); played(e, 0.11); }
    else if (h === 'tam') { SND.tam(); wob(b, 'tam'); played(e); }
    else if (h === 'bell') { SND.bell(i); wob(b, 'bell'); played(e); }
    else if (h === 'sky') { setBg(bg + 1, true); played(e, 0.04); }
    else if (h === 'tune') { wob(b, 'btn'); playTune(i); }
    else if (h === 'beat') { wob(b, 'btn'); toggleBeat(); }
  }
  const stopEv = (e) => e.preventDefault();
  root.addEventListener('pointerdown', onDown);
  root.addEventListener('click', (e) => { if (e.detail === 0) { const b = e.target.closest('[data-hit], .gk-tab'); if (b) onDown({ target: b, button: 0, preventDefault() {}, clientX: b.getBoundingClientRect().left + 20, clientY: b.getBoundingClientRect().top + 20 }); } }); // キーボードでも ならせる
  xy.addEventListener('pointerdown', xDown); xy.addEventListener('pointermove', xMove); xy.addEventListener('pointerup', xUp); xy.addEventListener('pointercancel', xUp);
  root.addEventListener('contextmenu', stopEv); root.addEventListener('dblclick', stopEv); root.addEventListener('gesturestart', stopEv);

  // なかまの ダンス：しずかなときは ゆらゆら、にぎやかだと ぴょんぴょん
  const stopLoop = loop((dt) => {
    if (document.hidden) return;
    const rm = reduceMotion();
    energy = Math.max(beat ? 0.3 : 0, energy - dt * 0.2);
    phase += dt * ((rm ? 1.6 : 2.4) + energy * (rm ? 1.5 : 9));
    const amp = rm ? 1.5 + energy * 3 : 2 + energy * 20, tilt = rm ? 1.5 : 2 + energy * 7;
    for (let i = 0; i < dancers.length; i++) dancers[i].style.transform = `translateY(${(-Math.abs(Math.sin(phase + i * 1.3)) * amp).toFixed(1)}px) rotate(${(Math.sin(phase * 0.5 + i * 0.9) * tilt).toFixed(1)}deg)`;
  });

  return () => {
    alive = false; stopLoop(); ro.disconnect(); stopTune(); stopBeat();
    for (const id of timers) clearTimeout(id); timers.clear(); litT.clear(); xp.clear();
    stage.innerHTML = '';
  };
}

export default { id: 'gakki', name: 'がっき', color: 'purple', art: () => xyloPic(5).replace('<svg ', '<svg class="gk-art" '), start };
