// はなび：夜空をさわると花火があがる。月・星・家のあかり・なかま・「ど〜ん」も、さわるとこたえる。
// 花火のつぶは 1 枚のキャンバスに描き、町や星はふつうの部品（ボタン）にして、さわる場所を大きくとる。
import { tone, noise, melody, NOTES, openMic, loop, rand, pick, clamp, at, reduceMotion, icon, mascot } from './kit.js';

const INK = '#2A1D17';
// 花火の色（夜空で明るく見える、やわらかい色）
const COLS = ['#FF6B5E', '#FFA043', '#FFE066', '#8BE26A', '#5FE0D0', '#6FC3FF', '#B78CFF', '#FF8FC4', '#FFF6DC'];
const GOLD = 2, WHITE = 8;
const SHAPES = ['kiku', 'ring', 'heart', 'yanagi', 'star', 'double', 'smile', 'crackle', 'hana', 'niji'];
// なかまごとに、得意な花火の形と声がある
const FRIENDS = [
  { id: 'mimi', shape: 'heart', c: 7, voice: [784, 1047], type: 'sine' },
  { id: 'piyo', shape: 'star', c: 2, voice: [1319, 1175, 1319], type: 'triangle' },
  { id: 'moko', shape: 'ring', c: 3, voice: [392, 330], type: 'triangle' },
  { id: 'ho', shape: 'smile', c: 5, voice: [523, 0, 523], type: 'sine' },
  { id: 'mojapo', shape: 'hana', c: 1, voice: [659, 784, 880, 1047], type: 'sine' },
];
const STAR = 'M12 2l2.9 6.6 7.1.7-5.4 4.8 1.6 7L12 17.4 5.8 21.1l1.6-7L2 9.3l7.1-.7z';
const S3 = `stroke="${INK}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"`;
const win = (x, y, w = 22, h = 20) => `<rect class="hnb-win" x="${x}" y="${y}" width="${w}" height="${h}" rx="4" ${S3}/>`;
const HOUSES = [
  (a, b) => `<rect x="66" y="16" width="13" height="24" fill="${b}" ${S3}/><rect x="10" y="46" width="80" height="60" rx="6" fill="${a}" ${S3}/><path d="M4 50L50 12L96 50Z" fill="${b}" ${S3}/><circle class="hnb-win" cx="50" cy="35" r="7.5" ${S3}/>${win(18, 58)}${win(60, 58)}<path d="M40 106V88a10 10 0 0 1 20 0v18Z" fill="#8A5A3A" ${S3}/>`,
  (a, b) => `<rect x="14" y="22" width="72" height="84" rx="5" fill="${a}" ${S3}/><rect x="8" y="12" width="84" height="13" rx="5" fill="${b}" ${S3}/>${win(22, 34)}${win(56, 34)}${win(22, 58)}${win(56, 58)}${win(56, 82, 22, 18)}<path d="M22 106V90a9 9 0 0 1 18 0v16Z" fill="#8A5A3A" ${S3}/>`,
  (a, b) => `<rect x="10" y="52" width="80" height="54" rx="6" fill="${a}" ${S3}/><path d="M5 56Q50 -4 95 56Z" fill="${b}" ${S3}/><circle class="hnb-win" cx="50" cy="36" r="8" ${S3}/>${win(18, 64)}${win(60, 64)}<path d="M41 106V90a9 9 0 0 1 18 0v16Z" fill="#8A5A3A" ${S3}/>`,
];
const HCOL = [['#7C8FD6', '#D9604F'], ['#B78FC9', '#5E78C9'], ['#74B5A2', '#E0A23F'], ['#D99A7A', '#7A5BB5'], ['#8FA7E0', '#4FA08E']];
const house = (i) => `<button type="button" class="hnb-house" data-a="house" aria-label="いえ"><svg viewBox="0 0 100 110" aria-hidden="true">${HOUSES[i % 3](...HCOL[i % 5])}</svg></button>`;
const SCHOOL = `<button type="button" class="hnb-house hnb-school" data-a="school" aria-label="ほいくえん"><svg viewBox="0 -14 180 134" aria-hidden="true">
<path d="M90 16V-10" fill="none" ${S3}/><path class="hnb-flag" d="M90 -10L112 -3L90 4Z" fill="#F7C531" ${S3}/>
<rect x="8" y="54" width="164" height="62" rx="6" fill="#E9CF9A" ${S3}/><path d="M2 58L28 36H152L178 58Z" fill="#D9604F" ${S3}/><path d="M60 58L90 14L120 58Z" fill="#EE8A5E" ${S3}/>
<circle cx="90" cy="42" r="11" fill="#FFF6DC" ${S3}/><path d="M90 35v7l5 3" fill="none" ${S3}/>
${win(18, 68)}${win(46, 68)}${win(112, 68)}${win(140, 68)}<path d="M74 116V88a16 16 0 0 1 32 0v28Z" fill="#8A5A3A" ${S3}/><path d="M90 74v42" fill="none" ${S3}/><use href="#s-tulip" x="80" y="56" width="20" height="20"/></svg></button>`;
const DON = `<svg viewBox="0 0 100 100" aria-hidden="true"><g class="hnb-spk" fill="none" stroke="#FFE066" stroke-width="5" stroke-linecap="round"><path d="M50 20V6M34 24L26 12M66 24L74 12"/></g>
<rect x="20" y="82" width="60" height="13" rx="6" fill="#A9733F" ${S3}/><path d="M30 38H70V84H30Z" fill="#E8473B" ${S3}/><path d="M30 50H70M30 72H70" fill="none" stroke="#F7C531" stroke-width="6"/><path d="M30 38H70V84H30Z" fill="none" ${S3}/>
<ellipse cx="50" cy="38" rx="20" ry="7" fill="#3B2A1F" ${S3}/><use href="#s-star" x="39" y="50" width="22" height="22"/></svg>`;
const HAND = `<svg viewBox="0 0 56 56" aria-hidden="true"><circle cx="27" cy="9" r="7" fill="none" stroke="#FFE066" stroke-width="3"/><path d="M22 32V13a5 5 0 0 1 10 0v12l10 2a6 6 0 0 1 5 6v7a12 12 0 0 1-12 12h-5a12 12 0 0 1-10-6L12 37a4.5 4.5 0 0 1 7-5z" fill="#fff" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/></svg>`;

/** あそびばのカードの絵：夜空にひらく花火 */
function art() {
  let rays = '', dots = '';
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), col = COLS[[0, 2, 7, 5, 3, 1][i % 6]];
    const d = `M${(52 + c * 13).toFixed(1)} ${(52 + s * 13).toFixed(1)}L${(52 + c * 31).toFixed(1)} ${(52 + s * 31).toFixed(1)}`;
    rays += `<path d="${d}" stroke="${INK}" stroke-width="9"/><path d="${d}" stroke="${col}" stroke-width="5"/>`;
    dots += `<circle cx="${(52 + c * 40).toFixed(1)}" cy="${(52 + s * 40).toFixed(1)}" r="3" fill="${COLS[(i * 3) % 8]}"/>`;
  }
  return `<svg class="hnb-art" viewBox="0 0 104 104" aria-hidden="true"><circle cx="52" cy="52" r="48" fill="#1D2A6B" stroke="${INK}" stroke-width="3"/><g stroke-linecap="round" fill="none">${rays}</g>${dots}<circle cx="52" cy="52" r="8" fill="#FFE066" stroke="${INK}" stroke-width="3"/></svg>`;
}

function start(stage) {
  let dead = false, rm = reduceMotion(), W = 0, H = 0, skyH = 0, groundY = 0, unit = 1, houseN = -1;
  let idle = 0, sec = 0, sky = 0, phase = 0, starTaps = 0, finaleOn = false, bag = [], pc = 0, lastBoom = 0, lastCr = 0, lastWh = 0, booms = 0, mic = null, micCool = 0, fly = null;
  const timers = new Set(), ps = [], rockets = [], comets = [], blooms = [], pts = new Map();
  const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); if (!dead) fn(); }, ms); timers.add(id); };
  const kick = (el, cls, ms = 600) => { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); later(() => el.classList.remove(cls), ms); };
  const cap = () => (rm ? 320 : 900);

  const root = document.createElement('div');
  root.className = 'hnb'; root.dataset.sky = '0';
  root.innerHTML = `<div class="hnb-bg hnb-bg0"></div><div class="hnb-bg hnb-bg1"></div><div class="hnb-bg hnb-bg2"></div>
<div class="hnb-sky"><button type="button" class="hnb-moon" data-a="moon" data-p="0" aria-label="つき"><svg viewBox="0 0 80 80" aria-hidden="true"><defs><clipPath id="hnb-mc"><circle cx="40" cy="40" r="30"/></clipPath></defs>
<circle class="hnb-halo" cx="40" cy="40" r="38" fill="#FFE9A3"/><circle cx="40" cy="40" r="30" fill="#FFE9A3"/><g clip-path="url(#hnb-mc)"><circle cx="27" cy="29" r="5" fill="#F0CF7A"/><circle cx="52" cy="54" r="7" fill="#F0CF7A"/><circle cx="55" cy="28" r="3" fill="#F0CF7A"/><circle class="hnb-shade" cx="40" cy="40" r="31" fill="#151C48"/></g>
<g class="hnb-face" fill="none" stroke="${INK}" stroke-width="2.6" stroke-linecap="round"><path d="M29 38q3-4 6 0"/><path class="hnb-wink" d="M45 38q3-4 6 0"/><path d="M33 47q7 7 14 0"/></g><circle cx="40" cy="40" r="30" fill="none" stroke="#FFF6DC" stroke-width="2.5"/></svg></button></div>
<canvas class="hnb-cv"></canvas>
<div class="hnb-town"><svg class="hnb-hill" viewBox="0 0 400 100" preserveAspectRatio="none" aria-hidden="true"><path d="M0 26Q70 4 150 16T290 12T400 22V100H0Z" fill="#2F6350"/><path d="M0 26Q70 4 150 16T290 12T400 22" fill="none" stroke="${INK}" stroke-width="2.5" vector-effect="non-scaling-stroke"/><path d="M0 60Q100 44 200 56T400 52V100H0Z" fill="#234A3D"/></svg>
<div class="hnb-houses"></div>
<div class="hnb-row">${FRIENDS.slice(0, 2).map(friend).join('')}<button type="button" class="hnb-don" data-a="don" aria-label="どーん">${DON}</button>${FRIENDS.slice(2, 4).map((f, i) => friend(f, i + 2)).join('')}</div></div>
<button type="button" class="play-btn hnb-mic" data-a="mic" aria-label="こえで あげる">${icon('mic')}</button>
<p class="hnb-hint">${HAND}<span>そらを さわってね</span></p>`;
  function friend(f, i) { return `<button type="button" class="hnb-fr" data-a="friend" data-i="${i}" style="--pc:${COLS[f.c]}" aria-label="なかま">${mascot(f.id)}<i class="hnb-pen"></i></button>`; }
  stage.appendChild(root);
  const cv = root.querySelector('.hnb-cv'), ctx = cv.getContext('2d'), skyEl = root.querySelector('.hnb-sky'), town = root.querySelector('.hnb-town');
  const housesEl = root.querySelector('.hnb-houses'), moon = root.querySelector('.hnb-moon'), don = root.querySelector('.hnb-don'), micBtn = root.querySelector('.hnb-mic');
  let hint = root.querySelector('.hnb-hint');

  // ひかりのつぶの絵を、色ごとに 1 回だけ作っておく（毎回ぼかすより ずっと軽い）
  const spr = COLS.map((c) => {
    const s = document.createElement('canvas'); s.width = s.height = 48;
    const g = s.getContext('2d'), gr = g.createRadialGradient(24, 24, 0, 24, 24, 24);
    gr.addColorStop(0, '#fff'); gr.addColorStop(0.18, '#fff'); gr.addColorStop(0.42, c); gr.addColorStop(1, c + '00');
    g.fillStyle = gr; g.fillRect(0, 0, 48, 48); return s;
  });

  /* ---------- 画面の大きさに合わせる ---------- */
  function layout() {
    W = root.clientWidth; H = root.clientHeight; if (!W || !H) return;
    const th = clamp(H * 0.27, 150, 250); root.style.setProperty('--th', th + 'px');
    const s = Math.min(window.devicePixelRatio || 1, 1.5);
    cv.width = Math.round(W * s); cv.height = Math.round(H * s); ctx.setTransform(s, 0, 0, s, 0, 0);
    skyH = H - th; groundY = H - th * 0.55; unit = clamp(Math.min(W, H) / 760, 0.62, 1.3);
    const hw = Math.min(clamp(W * 0.13, 80, 150), th * 0.5); root.style.setProperty('--hw', hw + 'px');
    const n = clamp(Math.floor((W - hw * 1.7 - 76) / (hw + 4)), 2, 8);
    if (n !== houseN) {
      houseN = n; let h = '';
      for (let i = 0; i < n; i++) { if (i === Math.ceil(n / 2)) h += SCHOOL + friend(FRIENDS[4], 4); h += house(i); }
      housesEl.innerHTML = h;
    }
  }
  // 星は はじめに ちらす（月やマイクのボタンに かさならない場所へ）
  (function stars() {
    const n = clamp(Math.round(stage.clientWidth / 85), 5, 13); let h = '';
    for (let i = 0; i < n; i++) {
      const x = ((i + 0.5) / n) * 100 + rand(-2.5, 2.5), y = x < 26 ? rand(34, 52) : x > 80 ? rand(20, 50) : rand(5, 50);
      h += `<button type="button" class="hnb-star" data-a="star" data-i="${i}" style="left:${x.toFixed(1)}%;top:${y.toFixed(1)}%;--d:${rand(-3, 0).toFixed(2)}s;--k:${rand(0.75, 1.25).toFixed(2)}" aria-label="ほし"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${STAR}" fill="#FFF1B8" stroke="#FFFBEA" stroke-width="1.2" stroke-linejoin="round"/></svg></button>`;
    }
    skyEl.insertAdjacentHTML('beforeend', h);
  })();
  layout();
  const ro = new ResizeObserver(layout); ro.observe(root);

  /* ---------- ひかりのつぶ ---------- */
  // k：0 ふつう／1 きえるときに ぱちぱち／2 ちらちら
  function add(x, y, vx, vy, life, c, r, g, d, k) { if (ps.length < cap()) ps.push({ x, y, vx, vy, life, max: life, c, r, g, d, k }); }
  function puff(x, y, n, c, sp = 110) { for (let i = 0; i < n; i++) { const a = rand(0, 6.283), v = rand(0.3, 1) * sp; add(x, y, Math.cos(a) * v, Math.sin(a) * v, rand(0.3, 0.6), c, 4, 60, 0.93, 2); } }
  const nextShape = () => { if (!bag.length) bag = [...SHAPES].sort(() => Math.random() - 0.5); return bag.pop(); };

  function boom(size, vol) {
    const now = performance.now(); if (now - lastBoom > 90) booms = 0; lastBoom = now; if (++booms > 3) return;
    noise(0.45 + size * 0.1, (0.1 + size * 0.03) * vol, 150, 0.6); tone(78, 0.36, 'sine', 0.13 * vol, -28);
  }
  function burst(x, y, shape, size = 1, c = 0, vol = 1) {
    const v = 400 * unit * (0.62 + size * 0.36) * (rm ? 0.8 : 1), q = (rm ? 0.42 : 1) * (0.7 + size * 0.3);
    const c2 = (c + 3 + Math.floor(rand(0, 3))) % 8;
    const N = (n) => Math.max(8, Math.min(Math.round(n * q), cap() - ps.length));
    const R = 4.5 + size * 1.2;
    const put = (px, py, col, life = 1.5, g = 34, k = 0, r = R) => add(x, y, px * v * rand(0.97, 1.03), py * v * rand(0.97, 1.03), life * rand(0.8, 1.15), col, r, g, 0.955, k);
    const disc = (n, lo, hi, col, life, g, k, r) => { for (let i = 0; i < n; i++) { const a = rand(0, 6.283), s = lo + (hi - lo) * Math.sqrt(Math.random()); put(Math.cos(a) * s, Math.sin(a) * s, typeof col === 'function' ? col(a) : col, life, g, k, r); } };
    const ring = (n, rad, col) => { const o = rand(0, 6.283); for (let i = 0; i < n; i++) { const a = o + (i / n) * 6.283; put(Math.cos(a) * rad, Math.sin(a) * rad, col); } };
    if (shape === 'ring') { ring(N(54), 1, c); ring(N(26), 0.55, c2); }
    else if (shape === 'heart') { const n = N(72); for (let i = 0; i < n; i++) { const t = (i / n) * 6.283, s = Math.sin(t); put((16 * s * s * s) / 17, -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 17, i % 9 ? 7 : WHITE, 1.6, 24); } }
    else if (shape === 'star') { const n = N(75); for (let i = 0; i < n; i++) { const f = (i / n) * 10, k = Math.floor(f), u = f - k, P = (j) => { const a = -1.571 + j * 0.6283, r = j % 2 ? 0.45 : 1; return [Math.cos(a) * r, Math.sin(a) * r]; }, A = P(k), B = P(k + 1); put(A[0] + (B[0] - A[0]) * u, A[1] + (B[1] - A[1]) * u, GOLD, 1.6, 24); } }
    else if (shape === 'smile') { ring(N(46), 1, GOLD); for (const sx of [-0.36, 0.36]) for (let i = 0; i < 5; i++) put(sx + rand(-0.05, 0.05), -0.28 + rand(-0.07, 0.07), WHITE, 1.6, 34); const m = N(14); for (let i = 0; i < m; i++) { const a = Math.PI * (0.18 + (0.64 * i) / (m - 1)); put(Math.cos(a) * 0.58, Math.sin(a) * 0.58, 1, 1.6, 34); } }
    else if (shape === 'hana') { const n = N(84); for (let i = 0; i < n; i++) { const a = (i / n) * 6.283, r = 0.4 + 0.6 * Math.abs(Math.cos(2.5 * a)); put(Math.cos(a) * r, Math.sin(a) * r, c === GOLD ? 7 : c, 1.6, 24); } disc(N(9), 0, 0.12, GOLD, 1.5, 24); }
    else if (shape === 'yanagi') disc(N(84), 0.25, 0.85, GOLD, 2.4, 250, 2, R - 1);
    else if (shape === 'double') { disc(N(46), 0.1, 0.5, c, 1.4); ring(N(56), 1, c2); }
    else if (shape === 'crackle') disc(N(62), 0.3, 1, c, 0.85, 34, 1);
    else if (shape === 'niji') disc(N(100), 0.3, 1, (a) => Math.floor((a / 6.283) * 8) % 8, 1.6);
    else { disc(N(80), 0.3, 1, c, 1.5); disc(N(14), 0, 0.3, WHITE, 1); }
    if (!rm) blooms.push({ x, y, r: 70 * unit * (0.6 + size * 0.5), life: 0.22, c });
    boom(size, vol);
    // 形ごとに ちがう「きらきら」の音
    const hi = (i, d, t = 'sine') => tone(NOTES[i], 0.45, t, 0.05 * vol, 0, d);
    if (shape === 'heart') { hi(2, 0.1, 'triangle'); hi(3, 0.24, 'triangle'); }
    else if (shape === 'star') { hi(5, 0.1); hi(7, 0.22); }
    else if (shape === 'smile') { hi(3, 0.1, 'triangle'); hi(2, 0.22, 'triangle'); hi(3, 0.34, 'triangle'); }
    else if (shape === 'yanagi') noise(1.3, 0.035 * vol, 5200, 2, 0.15);
    else if (shape === 'niji') [0, 2, 3, 5].forEach((n, i) => hi(n, 0.1 + i * 0.09));
    else if (shape !== 'crackle') hi(Math.floor(rand(0, 8)), 0.1);
    if (size >= 1.7) cheerAll(); else if (Math.random() < 0.35) { const fr = root.querySelectorAll('.hnb-fr'); if (fr.length) kick(pick([...fr]), 'cheer', 900); }
  }
  function launch(tx, ty, o = {}) {
    const shape = o.shape || nextShape(), c = o.c ?? Math.floor(rand(0, 8));
    if (rockets.length >= 16) { burst(tx, ty, shape, 0.7, c, o.vol ?? 1); return null; }
    const r = { x0: o.x0 ?? clamp(tx + rand(-50, 50), 20, W - 20), y0: o.y0 ?? groundY, tx, ty, t: 0, dur: rand(0.55, 0.78) * (rm ? 1.3 : 1), x: 0, y: 0, c, shape, size: o.size || 1, held: o.held ?? null, charge: 0, hum: 0, wob: rand(-7, 7), vol: o.vol ?? 1 };
    r.x = r.x0; r.y = r.y0; rockets.push(r);
    const now = performance.now();
    if (!o.mute && now - lastWh > 70) { lastWh = now; tone(rand(380, 520), r.dur, 'sine', 0.035, 700); }
    return r;
  }
  function comet(x, y, dir = Math.random() < 0.5 ? 1 : -1) {
    comets.push({ x, y, vx: dir * rand(380, 520) * unit, vy: rand(150, 230) * unit, life: 1.1 });
    tone(1568, 0.7, 'sine', 0.05, -1000); tone(1319, 0.2, 'triangle', 0.04, 0, 0.05);
  }
  const cheerAll = () => root.querySelectorAll('.hnb-fr').forEach((b, i) => later(() => kick(b, 'cheer', 900), i * 70));

  /* ---------- 1 コマぶん うごかして 描く ---------- */
  const stopLoop = loop((dt) => {
    if (document.hidden || !W) return;
    if (!ps.length && !rockets.length && !comets.length && !blooms.length) { ctx.clearRect(0, 0, W, H); return; }
    // 前のコマを すこし うすくして、ひかりの尾をのこす
    ctx.globalCompositeOperation = 'destination-out'; ctx.globalAlpha = 1; ctx.fillStyle = `rgba(0,0,0,${clamp(dt * 13, 0.12, 0.5)})`; ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = blooms.length - 1; i >= 0; i--) { const b = blooms[i]; b.life -= dt; if (b.life <= 0) { blooms.splice(i, 1); continue; } ctx.globalAlpha = (b.life / 0.22) * 0.3; ctx.drawImage(spr[b.c], b.x - b.r, b.y - b.r, b.r * 2, b.r * 2); }
    for (let i = rockets.length - 1; i >= 0; i--) {
      const r = rockets[i];
      if (r.t < r.dur) {
        r.t += dt; const k = Math.min(1, r.t / r.dur), e = 1 - (1 - k) * (1 - k);
        r.x = r.x0 + (r.tx - r.x0) * e + Math.sin(k * 9) * r.wob * (1 - k); r.y = r.y0 + (r.ty - r.y0) * e;
        add(r.x, r.y, rand(-14, 14), rand(30, 90), rand(0.25, 0.5), GOLD, 4, 40, 0.95, 0);
        ctx.globalAlpha = 1; ctx.drawImage(spr[WHITE], r.x - 6, r.y - 6, 12, 12);
        continue;
      }
      if (r.held != null && r.charge < 1.4) {
        // 指をはなすまで、ひかりの玉が ふくらむ（ながく おすと 大きな花火）
        r.charge += dt; const q = r.charge / 1.4, rad = (20 + q * 44 + Math.sin(r.charge * 18) * 3) * unit; r.size = 1 + q * 1.5;
        ctx.globalAlpha = 0.6; ctx.drawImage(spr[r.c], r.tx - rad, r.ty - rad, rad * 2, rad * 2);
        if (Math.random() < 0.6) { const a = rand(0, 6.283), d = rad + 20; add(r.tx + Math.cos(a) * d, r.ty + Math.sin(a) * d, -Math.cos(a) * d * 2.4, -Math.sin(a) * d * 2.4, 0.38, WHITE, 3, 0, 1, 0); }
        if (r.charge - r.hum > 0.2) { r.hum = r.charge; tone(300 + q * 520, 0.18, 'sine', 0.03, 50); }
        continue;
      }
      rockets.splice(i, 1); burst(r.tx, r.ty, r.shape, r.size, r.c, r.vol);
    }
    for (let i = comets.length - 1; i >= 0; i--) {
      const c = comets[i]; c.life -= dt; c.x += c.vx * dt; c.y += c.vy * dt;
      if (c.life <= 0 || c.x < -40 || c.x > W + 40 || c.y > skyH) { comets.splice(i, 1); continue; }
      add(c.x, c.y, rand(-20, 20), rand(-20, 20), rand(0.4, 0.8), i % 2 ? GOLD : WHITE, 4, 20, 0.95, 2);
      ctx.globalAlpha = 1; ctx.drawImage(spr[WHITE], c.x - 9, c.y - 9, 18, 18);
    }
    for (let i = ps.length - 1; i >= 0; i--) {
      const p = ps[i]; p.life -= dt;
      if (p.life <= 0) {
        if (p.k === 1) { for (let j = 0; j < 3; j++) add(p.x, p.y, rand(-90, 90), rand(-90, 90), rand(0.15, 0.35), WHITE, 3, 0, 0.9, 2); const now = performance.now(); if (now - lastCr > 45) { lastCr = now; noise(0.04, 0.045, rand(2600, 5200), 1.2); } }
        ps[i] = ps[ps.length - 1]; ps.pop(); continue;
      }
      const f = Math.pow(p.d, dt * 60); p.vx *= f; p.vy = p.vy * f + p.g * dt; p.x += p.vx * dt; p.y += p.vy * dt;
      let a = Math.min(1, (p.life / p.max) * 1.7); if (p.k === 2) a *= 0.45 + Math.random() * 0.55;
      ctx.globalAlpha = a; ctx.drawImage(spr[p.c], p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
    }
    if (mic) {
      const lv = mic.level(3); micBtn.style.setProperty('--lv', lv.toFixed(2));
      const now = performance.now();
      if (lv > 0.6 && now > micCool) { micCool = now + 2400; launch(rand(0.2, 0.8) * W, rand(0.14, 0.42) * skyH, { size: 2.3, shape: pick(['niji', 'kiku', 'double', 'hana']) }); }
    }
  });

  /* ---------- さわったとき ---------- */
  const mid = (el) => { const r = el.getBoundingClientRect(), o = root.getBoundingClientRect(); return { x: r.left + r.width / 2 - o.left, y: r.top + r.height / 2 - o.top, top: r.top - o.top }; };
  function act(b, e) {
    const m = mid(b), a = b.dataset.a;
    if (a === 'star') {
      const i = +b.dataset.i; kick(b, 'hit', 700); tone(NOTES[i % 8], 0.6, 'sine', 0.09); tone(NOTES[i % 8] * 2, 0.3, 'sine', 0.025, 0, 0.05); puff(m.x, m.y, rm ? 4 : 9, i % 2 ? GOLD : WHITE);
      // 4 回に 1 回、ながれぼしに なって とんでいく（しばらくすると もどる）
      if (++starTaps % 4 === 0) { b.classList.add('gone'); later(() => b.classList.remove('gone'), 5000); comet(m.x, m.y, m.x < W / 2 ? 1 : -1); }
    } else if (a === 'moon') {
      phase = (phase + 1) % 4; moon.dataset.p = phase; kick(moon, 'hit', 600); tone(NOTES[phase * 2], 0.5, 'triangle', 0.08);
      if (phase === 3) { melody([784, 1047, 1319], 0.14, 'sine', 0.08); burst(m.x, m.y + 6, 'yanagi', 0.7, GOLD, 0.3); }
    } else if (a === 'house') {
      const wins = [...b.querySelectorAll('.hnb-win')], hit = e.target.closest?.('.hnb-win'), off = wins.filter((w) => !w.classList.contains('on'));
      kick(b, 'boing', 400);
      if (hit && wins.includes(hit)) { hit.classList.toggle('on'); tone(NOTES[wins.indexOf(hit) % 8], 0.25, 'triangle', 0.08); }
      else if (off.length) { off[0].classList.add('on'); tone(NOTES[(wins.length - off.length) % 8], 0.25, 'triangle', 0.08); }
      else { wins.forEach((w) => w.classList.remove('on')); melody([784, 659, 523], 0.12, 'sine', 0.06); return; }
      // ぜんぶ ついたら、やねから ひかりが ふわっと のぼる
      if (wins.every((w) => w.classList.contains('on'))) { melody([659, 784, 1047], 0.1, 'triangle', 0.07); for (let i = 0; i < (rm ? 6 : 14); i++) add(m.x + rand(-16, 16), m.top + 10, rand(-30, 30), rand(-150, -70), rand(0.8, 1.4), i % 2 ? 7 : WHITE, 5, -30, 0.97, 2); }
    } else if (a === 'school') {
      const wins = [...b.querySelectorAll('.hnb-win')]; kick(b, 'ring', 1400); melody([1047, 784, 1047, 784], 0.22, 'sine', 0.08);
      if (wins.every((w) => w.classList.contains('on'))) { launch(m.x, clamp(skyH * 0.36, 40, skyH - 30), { x0: m.x, y0: m.top, shape: 'hana', c: 7, size: 1.4, mute: true }); wins.forEach((w, i) => later(() => w.classList.remove('on'), 1000 + i * 90)); }
      else wins.forEach((w, i) => later(() => { w.classList.add('on'); tone(NOTES[i % 8], 0.2, 'triangle', 0.05); }, i * 110));
    } else if (a === 'friend') {
      const f = FRIENDS[+b.dataset.i]; kick(b, 'cheer', 900); melody(f.voice, 0.13, f.type, 0.1);
      launch(clamp(m.x + rand(-24, 24), 30, W - 30), clamp(skyH * rand(0.3, 0.62), 40, skyH - 20), { x0: m.x, y0: m.top, shape: f.shape, c: f.c, size: 0.95, mute: true });
    } else if (a === 'don') finale(m);
    else if (a === 'mic') micToggle();
    else if (a === 'fly') {
      b.remove(); fly = null; melody([784, 880, 1047, 1319], 0.1, 'triangle', 0.09);
      burst(m.x, m.y, 'smile', 1.6, GOLD); later(() => burst(m.x, m.y, 'niji', 2, 0, 0.6), 350);
    }
  }
  // 「ど〜ん」：うたに合わせて つぎつぎに あがり、さいごに 大きいのが ひらく
  function finale(m) {
    kick(don, 'fire', 500); noise(0.25, 0.1, 300, 0.7); tone(110, 0.3, 'sine', 0.13, -50); puff(m.x, m.top + 8, rm ? 5 : 12, GOLD, 160);
    const o = { x0: m.x, y0: m.top + 8 };
    if (finaleOn) { launch(rand(0.15, 0.85) * W, rand(0.15, 0.55) * skyH, o); return; }
    finaleOn = true;
    const tune = [523, 523, 784, 784, 880, 880, 784], order = ['kiku', 'ring', 'star', 'double', 'heart', 'hana', 'smile'];
    tune.forEach((f, i) => later(() => {
      tone(f, 0.36, 'triangle', 0.09); tone(f / 2, 0.36, 'sine', 0.05);
      const k = i / (tune.length - 1);
      launch(W * (0.14 + 0.72 * k), skyH * (0.52 - 0.3 * Math.sin(k * Math.PI)), { ...o, shape: order[i], size: 1.15, mute: true, vol: 0.6 });
    }, i * 300));
    const end = tune.length * 300 + 250;
    later(() => { launch(W * 0.5, skyH * 0.3, { ...o, shape: 'niji', size: 2.5 }); launch(W * 0.22, skyH * 0.4, { ...o, shape: 'yanagi', size: 1.7, mute: true, vol: 0.5 }); launch(W * 0.78, skyH * 0.4, { ...o, shape: 'yanagi', size: 1.7, mute: true, vol: 0.5 }); melody([784, 1047, 1319, 1047, 1319], 0.14, 'triangle', 0.08); }, end);
    // おわったら 空の色がかわり、町の あかりが ぜんぶ つく
    later(() => { finaleOn = false; sky = (sky + 1) % 3; root.dataset.sky = sky; root.querySelectorAll('.hnb-win:not(.on)').forEach((w, i) => later(() => w.classList.add('on'), i * 60)); }, end + 1900);
  }
  async function micToggle() {
    if (mic) { mic.stop(); mic = null; micBtn.classList.remove('on'); tone(440, 0.12, 'sine', 0.06); return; }
    try { const m = await openMic(); if (dead) { m.stop(); return; } mic = m; micCool = performance.now() + 1200; micBtn.classList.add('on'); tone(880, 0.12, 'sine', 0.06); }
    catch { kick(micBtn, 'no', 600); }
  }
  // ときどき、ふうせんに つかまった ひよこが 空をよこぎる（さわると とくべつな花火）
  function flyBy() {
    if (fly || !W) return;
    const el = document.createElement('button'); el.type = 'button'; el.className = 'hnb-fly'; el.dataset.a = 'fly'; el.setAttribute('aria-label', 'ふうせん');
    el.innerHTML = '<svg viewBox="0 0 80 120" aria-hidden="true"><use href="#s-balloon" x="12" y="0" width="56" height="56"/><path d="M40 52V70" stroke="#FFF6DC" stroke-width="2" fill="none"/><use href="#m-piyo" x="8" y="56" width="64" height="64"/></svg>';
    el.style.top = rand(0.1, 0.4) * skyH + 'px'; skyEl.appendChild(el); fly = el;
    const dir = Math.random() < 0.5, a = -110, b = W + 20;
    const an = el.animate([{ transform: `translateX(${dir ? a : b}px)` }, { transform: `translateX(${dir ? b : a}px)` }], { duration: rm ? 26000 : 17000, easing: 'linear' });
    an.onfinish = () => { el.remove(); if (fly === el) fly = null; };
    tone(1047, 0.2, 'sine', 0.04); tone(1319, 0.3, 'sine', 0.04, 0, 0.18);
  }

  function onDown(e) {
    if (dead) return;
    idle = 0; if (hint) { hint.remove(); hint = null; }
    const b = e.target.closest?.('[data-a]');
    if (b) { act(b, e); return; }
    const p = at(root, e), ty = clamp(p.y, 36, Math.max(60, skyH - 24)), c = pc++ % 8;
    const r = launch(p.x, ty, { held: e.pointerId, c });
    pts.set(e.pointerId, { x: p.x, y: p.y, sx: p.x, sy: p.y, drag: false, r, c, tick: 0 });
    try { root.setPointerCapture(e.pointerId); } catch { /* つかめなくても遊べる */ }
    puff(p.x, Math.min(p.y, skyH + 30), rm ? 3 : 6, WHITE, 70); tone(NOTES[c], 0.07, 'sine', 0.04);
  }
  function onMove(e) {
    const p = pts.get(e.pointerId); if (!p) return;
    const q = at(root, e), dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy);
    if (!p.drag && Math.hypot(q.x - p.sx, q.y - p.sy) > 22) { p.drag = true; if (p.r) p.r.held = null; }
    if (p.drag && d > 3) {
      // 指でなぞると、せんこう花火のように ひかりが のこる
      const n = Math.min(8, Math.ceil(d / (rm ? 18 : 9)));
      for (let i = 1; i <= n; i++) add(p.x + (dx * i) / n, p.y + (dy * i) / n, rand(-55, 55), rand(-55, 55), rand(0.35, 0.8), i % 3 ? p.c : WHITE, 4.5, 90, 0.92, 2);
      const now = performance.now(); if (now - p.tick > 110) { p.tick = now; tone(pick(NOTES) * 2, 0.08, 'sine', 0.022); }
      p.x = q.x; p.y = q.y;
    }
  }
  function onUp(e) { const p = pts.get(e.pointerId); if (!p) return; pts.delete(e.pointerId); if (p.r) p.r.held = null; }
  const noMenu = (e) => e.preventDefault();
  root.addEventListener('pointerdown', onDown); root.addEventListener('pointermove', onMove);
  root.addEventListener('pointerup', onUp); root.addEventListener('pointercancel', onUp); root.addEventListener('contextmenu', noMenu);

  // 1 秒ごとの「まわりのできごと」：だれも さわらないときの花火、ながれぼし、ふうせん
  const tick = setInterval(() => {
    if (dead || document.hidden) return;
    sec++; idle++; rm = reduceMotion();
    if (idle >= 5 && idle % 3 === 2 && rockets.length < 2) launch(rand(0.15, 0.85) * W, rand(0.15, 0.55) * skyH, { size: 0.9, mute: true, vol: 0.35 });
    if (sec % 19 === 11) comet(rand(0.2, 0.8) * W, rand(0.04, 0.2) * skyH);
    if (sec % 31 === 16) flyBy();
    if (sec % 5 === 3) { const fr = root.querySelectorAll('.hnb-fr'); if (fr.length) kick(pick([...fr]), 'wave', 1300); }
  }, 1000);

  return () => {
    dead = true; stopLoop(); clearInterval(tick); timers.forEach(clearTimeout); timers.clear(); ro.disconnect();
    if (mic) { mic.stop(); mic = null; }
    root.removeEventListener('pointerdown', onDown); root.removeEventListener('pointermove', onMove);
    root.removeEventListener('pointerup', onUp); root.removeEventListener('pointercancel', onUp); root.removeEventListener('contextmenu', noMenu);
    pts.clear(); ps.length = 0; rockets.length = 0; root.remove();
  };
}

export default { id: 'hanabi', name: 'はなび', color: 'blue', art, start };
