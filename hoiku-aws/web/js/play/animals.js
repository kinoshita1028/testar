// どうぶつ ひろば：絵の中のものは、どれをさわっても こたえる。まちがいも おわりもない。
import { S, unlocked, mascot, sticker, burst, reduceMotion, tone, noise, melody, NOTES, pop, loop, rand, pick, clamp } from './kit.js';

const INK = '#3B2A1F';
const P = `stroke="${INK}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"`;
const svg = (vb, body, cls = '') => `<svg class="${cls}" viewBox="${vb}" aria-hidden="true" focusable="false">${body}</svg>`;

/* ---------- 絵（クレヨンの絵本ふう。スプライトにないものは ここで描く） ---------- */
const SUN = svg('0 0 100 100', `${[0, 45, 90, 135, 180, 225, 270, 315].map((a) => `<path d="M50 5l7 13H43z" transform="rotate(${a} 50 50)" fill="#F5902A" ${P}/>`).join('')}<circle cx="50" cy="50" r="27" fill="#F7C531" ${P}/><circle cx="41" cy="46" r="3.2" fill="${INK}"/><circle cx="59" cy="46" r="3.2" fill="${INK}"/><path class="zoo-smile" d="M40 56q10 9 20 0" fill="none" ${P}/><ellipse class="zoo-wow" cx="50" cy="59" rx="6" ry="7" fill="#E8473B" ${P}/><ellipse cx="33" cy="54" rx="4.5" ry="2.8" fill="#FF8FB1"/><ellipse cx="67" cy="54" rx="4.5" ry="2.8" fill="#FF8FB1"/>`, 'zoo-sunpic');
const MOON = svg('0 0 100 100', `<path d="M64 10C41 10 22 29 22 52s19 40 42 40c-14-8-22-23-22-40s8-34 22-42Z" fill="#FFE9A3" ${P}/><path d="M29 46q3 4 7 0" fill="none" ${P}/><path d="M31 62q5 5 10 0" fill="none" ${P}/><ellipse cx="29" cy="56" rx="4" ry="2.6" fill="#FF8FB1"/>`, 'zoo-moonpic');
const CLOUD = svg('0 0 120 72', `<path class="zoo-cl" d="M28 62a18 18 0 0 1-2-36 24 24 0 0 1 44-8 20 20 0 0 1 30 14 15 15 0 0 1-4 30Z" ${P}/><circle cx="50" cy="42" r="2.8" fill="${INK}"/><circle cx="72" cy="42" r="2.8" fill="${INK}"/><path d="M56 50q5 5 10 0" fill="none" ${P}/>`);
const TRUNK = svg('0 0 200 250', `<path d="M86 140c0 46-4 76-22 104h72c-18-28-22-58-22-104Z" fill="#A9733F" ${P}/><ellipse cx="100" cy="196" rx="9" ry="12" fill="#6B4526" ${P}/><path d="M78 226q6-8 4-20M122 222q-4-8-2-16" fill="none" stroke="${INK}" stroke-width="2.4" stroke-linecap="round"/>`);
const CANOPY = svg('0 0 200 165', `<path d="M100 12a44 44 0 0 1 42 30 40 40 0 0 1 30 62 38 38 0 0 1-44 50 46 46 0 0 1-58 0 38 38 0 0 1-42-52 40 40 0 0 1 30-60 44 44 0 0 1 42-30Z" fill="#5DB548" ${P}/><path d="M66 56q12-14 28-9M116 100q14-8 26 4M52 108q8-10 20-6" fill="none" stroke="#8ED36F" stroke-width="7" stroke-linecap="round"/>`);
const BUSH = svg('0 0 160 100', `<path d="M14 94a26 26 0 0 1 8-48 30 30 0 0 1 52-20 30 30 0 0 1 50 16 29 29 0 0 1 22 52Z" fill="#3E9A46" ${P}/><path d="M40 58q8-10 20-6M96 46q10-6 20 2" fill="none" stroke="#6CC46A" stroke-width="6" stroke-linecap="round"/><circle cx="52" cy="76" r="6" fill="#E8473B" ${P}/><circle cx="92" cy="68" r="6" fill="#E8473B" ${P}/><circle cx="118" cy="80" r="6" fill="#E8473B" ${P}/>`, 'zoo-bushpic');
const HEDGE = svg('0 0 80 60', `<path d="M10 58 5 43l9-2-4-12 11 2-1-13 11 6 5-12 8 10 9-8 3 13 10-3-2 13 9 3-6 11Z" fill="#A9733F" ${P}/><path d="M36 58a21 19 0 0 1 38-8q4 2 4 8Z" fill="#FFE2B8" ${P}/><circle cx="74" cy="51" r="3.6" fill="${INK}"/><circle cx="59" cy="45" r="2.8" fill="${INK}"/><ellipse cx="55" cy="52" rx="4" ry="2.6" fill="#FF8FB1"/>`);
const POND = svg('0 0 300 120', `<ellipse cx="150" cy="62" rx="145" ry="53" fill="#8FD3F4" ${P}/><path d="M64 46q20-8 40 0M196 84q22 8 44 0M150 60q14-5 28 0" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".85"/><ellipse cx="62" cy="84" rx="27" ry="12" fill="#5DB548" ${P}/><path d="M62 84l16-7" fill="none" ${P}/>`);
const FROG = svg('0 0 64 56', `<ellipse cx="32" cy="38" rx="25" ry="16" fill="#5DB548" ${P}/><circle cx="19" cy="19" r="10" fill="#5DB548" ${P}/><circle cx="45" cy="19" r="10" fill="#5DB548" ${P}/><circle cx="19" cy="19" r="5" fill="#fff"/><circle cx="45" cy="19" r="5" fill="#fff"/><circle cx="20" cy="20" r="2.8" fill="${INK}"/><circle cx="44" cy="20" r="2.8" fill="${INK}"/><path d="M20 40q12 9 24 0" fill="none" ${P}/><ellipse cx="13" cy="38" rx="3.6" ry="2.4" fill="#FF8FB1"/><ellipse cx="51" cy="38" rx="3.6" ry="2.4" fill="#FF8FB1"/>`);
const FISH = svg('0 0 64 40', `<path d="M44 20l16-13v26z" fill="#F5902A" ${P}/><ellipse cx="27" cy="20" rx="23" ry="14" fill="#F5902A" ${P}/><path d="M30 8q6 12 0 24" fill="none" stroke="#FFD7A0" stroke-width="5" stroke-linecap="round"/><circle cx="15" cy="16" r="3" fill="${INK}"/><path d="M9 25q4 3 8 0" fill="none" ${P}/>`);
const MOLE = svg('0 0 80 80', `<path d="M12 80V46a28 28 0 0 1 56 0v34Z" fill="#8A5A3A" ${P}/><ellipse cx="40" cy="60" rx="15" ry="14" fill="#B98A62"/><circle cx="29" cy="36" r="2.8" fill="${INK}"/><circle cx="51" cy="36" r="2.8" fill="${INK}"/><ellipse cx="40" cy="44" rx="7.5" ry="5.5" fill="#FF8FB1" ${P}/><path d="M24 46l-10-2M24 50l-10 3M56 46l10-2M56 50l10 3" fill="none" stroke="${INK}" stroke-width="2" stroke-linecap="round"/><path d="M36 54q4 4 8 0" fill="none" ${P}/>`);
const HOLE_B = svg('0 0 100 40', `<ellipse cx="50" cy="20" rx="45" ry="16" fill="#5A3A22" ${P}/>`, 'zoo-hole-b');
const HOLE_F = svg('0 0 100 40', `<path d="M5 20q2 17 45 17t45-17q-2 9-12 10-4-7-12-2-6-8-14-1-8-7-15 0-7-6-13 1-8-4-12 2-10-2-12-10Z" fill="#A9733F" ${P}/>`, 'zoo-hole-f');
const bfly = (c1, c2) => svg('0 0 60 48', `<g class="zoo-wings"><path d="M30 24C23 3 4 2 6 17c1 9 12 11 24 7C18 29 9 40 18 45c7 3 11-9 12-21Z" fill="${c1}" ${P}/><path d="M30 24C37 3 56 2 54 17c-1 9-12 11-24 7C42 29 51 40 42 45c-7 3-11-9-12-21Z" fill="${c1}" ${P}/><circle cx="16" cy="16" r="4" fill="${c2}"/><circle cx="44" cy="16" r="4" fill="${c2}"/></g><path d="M30 13v24" stroke="${INK}" stroke-width="5.5" stroke-linecap="round"/><path d="M30 13q-3-7-8-8M30 13q3-7 8-8" fill="none" stroke="${INK}" stroke-width="2.2" stroke-linecap="round"/>`);
const BIRD = svg('0 0 60 48', `<path d="M12 30l-10-7 2 13z" fill="#4470D0" ${P}/><ellipse cx="28" cy="28" rx="18" ry="14" fill="#45A3E6" ${P}/><path d="M44 23l13 4-13 5z" fill="#F5902A" ${P}/><circle cx="37" cy="23" r="2.8" fill="${INK}"/><path d="M15 27q10-17 21 0q-10 9-21 0Z" fill="#BFE3FA" ${P}/>`);
const DUCK = svg('0 0 60 60', `<path d="M20 52v6h5M32 52v6h5" fill="none" stroke="#F5902A" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/><ellipse cx="26" cy="40" rx="20" ry="14" fill="#F7C531" ${P}/><circle cx="42" cy="22" r="12" fill="#F7C531" ${P}/><path d="M52 19l8 4-8 5z" fill="#F5902A" ${P}/><circle cx="45" cy="20" r="2.6" fill="${INK}"/><path d="M15 40q10-10 20 0q-10 8-20 0Z" fill="#FFE58A" ${P}/>`);
const GRASS = svg('0 0 40 28', `<path d="M3 28q3-14-2-23 9 5 11 23M14 28q1-20 7-27 3 12 1 27M25 28q4-14 13-19-3 10-4 19Z" fill="#3E9A46" stroke="${INK}" stroke-width="2.4" stroke-linejoin="round"/>`);
const RAINBOW = svg('0 0 200 104', `${[['#E8473B', 90], ['#F5902A', 79], ['#F7C531', 68], ['#5DB548', 57], ['#45A3E6', 46], ['#9061CF', 35]].map(([c, r]) => `<path d="M${100 - r} 102a${r} ${r} 0 0 1 ${r * 2} 0" fill="none" stroke="${c}" stroke-width="12"/>`).join('')}<path d="M4 102a96 96 0 0 1 192 0M71 102a29 29 0 0 1 58 0" fill="none" ${P}/>`);
const HAND = svg('0 0 64 64', `<path d="M22 14a12 12 0 0 1 20 0" fill="none" ${P}/><path d="M25 60V28a6 6 0 0 1 12 0v13l13 3a6 6 0 0 1 5 7l-2 9Z" fill="#fff" ${P}/>`);
const HILL = `<svg class="zoo-hill" viewBox="0 0 400 240" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path d="M0 18Q70 4 150 14T290 12T400 16V240H0Z" fill="#8FD36B"/><path d="M0 104Q100 88 210 102T400 96V240H0Z" fill="#7FC95C"/><path d="M0 186Q120 170 240 184T400 178V240H0Z" fill="#70BD50"/><path d="M0 18Q70 4 150 14T290 12T400 16" fill="none" stroke="${INK}" stroke-width="3" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>`;

/* ---------- なかまの こえ と せいかく（さわるたびに ちがう こたえ） ---------- */
const WHO = {
  mimi: { type: 'sine', mul: 1, seq: [3, 5], song: [0, 2, 3, 2, 4], order: ['jump', 'hide', 'dance', 'sing', 'grow', 'spin', 'sleep'] },
  piyo: { type: 'triangle', mul: 1, seq: [7, 6, 7], song: [5, 7, 6, 7, 5, 7], order: ['sing', 'jump', 'spin', 'grow', 'hide', 'dance', 'sleep'] },
  mojapo: { type: 'sine', mul: 1, seq: [2, 3, 4, 5], song: [0, 1, 2, 3, 4, 5], order: ['spin', 'grow', 'dance', 'jump', 'sing', 'sleep', 'hide'] },
  moko: { type: 'triangle', mul: 0.5, seq: [3, 2], song: [2, 0, 2, 0, 1], order: ['dance', 'sleep', 'grow', 'jump', 'hide', 'sing', 'spin'] },
  ho: { type: 'sine', mul: 0.5, seq: [0, -1, 0], song: [3, 0, 3, 0], slide: -40, order: ['sleep', 'spin', 'sing', 'hide', 'jump', 'grow', 'dance'] },
};
const voice = (v, idx, step = 0.12, vol = 0.09, delay = 0) => idx.forEach((n, i) => { if (n >= 0) tone(NOTES[n] * v.mul, step * 1.4, v.type, vol, v.slide || 0, delay + i * step); });
const FL = ['tulip', 'flower', 'sakura', 'clover'];
const SKY = ['day', 'eve', 'night', 'dawn'];
const HZ = 0.46; // 地平線の高さ（画面の上から）

function start(stage) {
  const friendsOn = !S.me || unlocked('play_friends');
  const play = stage.closest('.play');
  const root = document.createElement('div'); root.className = 'zoo'; root.dataset.sky = 'day';
  root.innerHTML = `<div class="zoo-sky"><i class="eve"></i><i class="night"></i><i class="dawn"></i></div>${HILL}<div class="zoo-tint"></div><div class="zoo-fx"></div>
    <div class="zoo-hint"><span>さわって みてね</span><i>${HAND}</i></div>`;
  stage.replaceChildren(root);
  const fxl = root.querySelector('.zoo-fx'); let hint = root.querySelector('.zoo-hint');
  hint.lastChild.animate([{ transform: 'translateY(0) scale(1)' }, { transform: 'translateY(-14%) scale(.92)' }], { duration: reduceMotion() ? 1400 : 600, direction: 'alternate', iterations: Infinity, easing: 'ease-in-out' });

  let W = 1, H = 1, U = 100, hy = 1, gh = 1, portrait = false, rect = root.getBoundingClientRect();
  let dead = false; const timers = new Set();
  const later = (ms, fn) => { const id = setTimeout(() => { timers.delete(id); if (!dead) fn(); }, ms); timers.add(id); return id; };
  const calm = () => reduceMotion();
  const an = (el, frames, o) => el.animate(frames, typeof o === 'number' ? { duration: o, easing: 'ease-out' } : o);
  const measure = () => { rect = root.getBoundingClientRect(); W = Math.max(1, rect.width); H = Math.max(1, rect.height); portrait = W < H; U = clamp(Math.min(W / 4.6, H / 6.2), 64, 150); hy = H * HZ; gh = H - hy; root.style.setProperty('--u', `${U.toFixed(1)}px`); };
  measure();

  /* ---------- 絵の中の「もの」：場所は画面の割合でおぼえる（向きが変わっても くずれない） ---------- */
  const things = []; const byEl = new WeakMap();
  const T = (x, y) => `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`;
  const place = (th) => { th.x = th.fx * W; th.y = th.fy * H; th.el.style.transform = T(th.x, th.y); if (!th.sky) th.el.style.zIndex = 10 + Math.round(th.fy * 100); };
  const home = (th) => { const p = Array.isArray(th.pos[0]) ? th.pos[portrait ? 1 : 0] : th.pos; th.fx = p[0]; th.fy = th.sky ? p[1] : HZ + p[1] * (1 - HZ); };
  function add(kind, cls, html, o = {}) {
    const el = document.createElement('div'); el.className = `zoo-o ${o.sky ? 'zoo-c' : 'zoo-b'} ${cls}`; if (kind) el.dataset.k = kind;
    el.innerHTML = `<div class="zoo-in">${html}</div>`;
    const th = { kind, el, in: el.firstChild, fx: 0.5, fy: 0.5, x: 0, y: 0, ...o };
    root.appendChild(el); things.push(th); byEl.set(el, th);
    if (th.pos) home(th); place(th); return th;
  }
  const kill = (th) => { th.gone = true; th.el.remove(); const i = things.indexOf(th); if (i >= 0) things.splice(i, 1); };
  const fade = (th) => { th.gone = true; an(th.in, [{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(0)', opacity: 0 }], 280).onfinish = () => kill(th); };
  const glide = (th, fx, fy, dur = 900) => { const from = T(th.x, th.y); th.fx = fx; th.fy = fy; place(th); an(th.el, [{ transform: from }, { transform: T(th.x, th.y) }], { duration: calm() ? dur * 1.5 : dur, easing: 'ease-in-out' }); };

  /* ---------- 小さなかけら（きらきら・おんぷ・しずく）。数に上限をつけて、終わったら消す ---------- */
  let fxN = 0;
  function puff(html, x, y, frames, dur, cls = '', ease = 'ease-out') {
    if (fxN >= (calm() ? 22 : 64)) return null;
    const s = document.createElement('span'); s.className = `zoo-p ${cls}`; s.innerHTML = html; s.style.left = `${x}px`; s.style.top = `${y}px`;
    fxl.appendChild(s); fxN++;
    let done = false; const end = () => { if (!done) { done = true; fxN--; s.remove(); } };
    const a = s.animate(frames, { duration: dur, easing: ease, fill: 'forwards' }); a.onfinish = end; a.oncancel = end;
    return s;
  }
  const sparkle = (x, y, n = 4, d = 0.6) => { for (let i = 0; i < (calm() ? Math.min(n, 2) : n); i++) { const a = rand(0, 6.28), r = U * rand(d * 0.5, d); puff(sticker('star'), x, y, [{ transform: 'translate(0,0) scale(.3)', opacity: 1 }, { transform: `translate(${Math.cos(a) * r}px,${Math.sin(a) * r}px) scale(1) rotate(120deg)`, opacity: 0 }], 620, 's'); } };
  const floatUp = (html, x, y, cls = '', dur = 1400) => puff(html, x, y, [{ transform: 'translate(0,0) scale(.5)', opacity: 0 }, { opacity: 1, offset: 0.2 }, { transform: `translate(${rand(-0.3, 0.3) * U}px,${-U * 1.1}px) scale(1.1)`, opacity: 0 }], dur, cls);
  const dust = (x, y) => { for (const d of [-1, 1]) puff('', x, y, [{ transform: 'translate(0,0) scale(.4)', opacity: 0.8 }, { transform: `translate(${d * U * 0.45}px,${-U * 0.12}px) scale(1.2)`, opacity: 0 }], 420, 'dust'); };
  const ripple = (x, y, s = 1) => { for (let i = 0; i < (calm() ? 1 : 2); i++) puff('', x, y, [{ transform: 'scale(.2)', opacity: 0.9 }, { transform: `scale(${1.5 * s})`, opacity: 0 }], 700 + i * 260, 'ring'); };
  const splash = (x, y) => { ripple(x, y, 1.3); tone(520, 0.14, 'sine', 0.1, -320); noise(0.25, 0.05, 1800); for (let i = 0; i < (calm() ? 2 : 5); i++) { const dx = rand(-0.5, 0.5) * U; puff('', x, y, [{ transform: 'translate(0,0)', opacity: 1 }, { transform: `translate(${dx * 0.6}px,${-U * rand(0.5, 0.9)}px)`, opacity: 1, offset: 0.5 }, { transform: `translate(${dx}px,0)`, opacity: 0 }], 620, 'drop'); } };
  const cx = (th) => rect.left + th.x; const cy = (th) => rect.top + th.y - U * 0.5;

  /* ---------- けしき ---------- */
  const sun = add('sun', 'zoo-sun', SUN + MOON, { sky: true, fixed: true, pos: [[0.85, 0.15], [0.8, 0.11]] });
  const stars = [[[0.3, 0.08], [0.1, 0.05]], [[0.4, 0.24], [0.3, 0.11]], [[0.5, 0.1], [0.52, 0.04]], [[0.58, 0.3], [0.56, 0.2]], [[0.66, 0.12], [0.8, 0.27]], [[0.72, 0.31], [0.66, 0.36]], [[0.46, 0.37], [0.9, 0.36]], [[0.36, 0.36], [0.5, 0.29]]]
    .map((pos, i) => add('star', 'zoo-star', sticker('star'), { sky: true, fixed: true, pos, i }));
  const rb = add('rainbow', 'zoo-rb', RAINBOW, { fixed: true, pos: [0.5, 0.06] });
  const clouds = [[0.2, 0.1, 0.011], [0.62, 0.24, 0.007], [0.95, 0.06, 0.014]].map(([fx, fy, sp]) => { const c = add('cloud', 'zoo-cloud', CLOUD, { sky: true }); c.fx = fx; c.fy = fy; c.sp = sp; place(c); return c; });
  const tree = add('tree', 'zoo-tree', `<div class="zoo-trunk">${TRUNK}</div><div class="zoo-canopy">${CANOPY}${[[30, 44], [63, 30], [74, 64], [42, 72]].map(([l, t]) => `<span class="zoo-slot" style="left:${l}%;top:${t}%">${sticker('apple')}</span>`).join('')}</div>`, { fixed: true, pos: [[0.13, 0.12], [0.2, 0.1]] });
  const canopy = tree.el.querySelector('.zoo-canopy'); const slots = [...tree.el.querySelectorAll('.zoo-slot')];
  const bush = add('bush', 'zoo-bush', `<div class="zoo-pclip"><div class="zoo-peek">${HEDGE}</div></div>${BUSH}`, { fixed: true, pos: [[0.88, 0.2], [0.84, 0.16]] });
  const peek = bush.el.querySelector('.zoo-peek');
  const pond = add('pond', 'zoo-pond', `${POND}<span class="zoo-frog" data-k="frog">${FROG}</span>`, { fixed: true, pos: [[0.66, 0.97], [0.64, 0.97]] });
  const frog = pond.el.querySelector('.zoo-frog');
  const holes = [[[0.44, 0.3], [0.5, 0.3]], [[0.24, 0.66], [0.2, 0.62]], [[0.9, 0.62], [0.86, 0.56]]].map((pos) => { const h = add('hole', 'zoo-hole', `${HOLE_B}<div class="zoo-mclip"><div class="zoo-mole">${MOLE}</div></div>${HOLE_F}`, { fixed: true, pos }); h.mole = h.el.querySelector('.zoo-mole'); return h; });
  [[0.04, 0.2], [0.3, 0.08], [0.58, 0.1], [0.74, 0.3], [0.97, 0.42], [0.06, 0.6], [0.4, 0.56], [0.5, 0.98], [0.1, 0.99], [0.96, 0.96], [0.34, 0.78], [0.62, 0.4]].forEach((pos) => add('', 'zoo-grass', GRASS, { fixed: true, pos }));
  const tufts = things.filter((t) => t.el.classList.contains('zoo-grass'));
  const flowers = []; let flN = 0;
  function addFlower(x, y, kind) {
    const fk = kind || pick(FL); const f = add('flower', 'zoo-fl', sticker(fk)); f.n = FL.indexOf(fk); f.note = flN++ % 8; f.taps = 0; f.fx = clamp(x / W, 0.05, 0.95); f.fy = clamp(y / H, HZ + 0.02, 0.995); place(f);
    an(f.in, [{ transform: 'scale(.2,0)' }, { transform: 'scale(.9,1.25)', offset: 0.7 }, { transform: 'scale(1)' }], 520);
    flowers.push(f); if (flowers.length > 14) fade(flowers.shift());
    return f;
  }
  [[0.52, 0.12, 'tulip'], [0.72, 0.14, 'flower'], [0.07, 0.42, 'sakura'], [0.47, 0.62, 'tulip'], [0.94, 0.86, 'flower'], [0.2, 0.97, 'clover']].forEach(([fx, gy, k]) => addFlower(fx * W, hy + gy * gh, k));

  /* ---------- なかまたち ---------- */
  const animals = [['mimi', 0.34, 0.42], ['piyo', 0.6, 0.34], ['mojapo', 0.78, 0.5], ['moko', 0.13, 0.78], ['ho', 0.44, 0.82]].map(([name, fx, gy]) => add('animal', 'zoo-a', mascot(name), { name, v: WHO[name], n: 0, pos: [fx, gy] }));
  const friends = friendsOn ? [add('friend', 'zoo-fr zoo-lady', sticker('ladybug'), { name: 'ladybug', n: 0, pos: [0.66, 0.16] }), add('friend', 'zoo-fr zoo-snail', sticker('snail'), { name: 'snail', n: 0, dir: 1, pos: [0.28, 0.985] })] : [];
  const apples = [];
  const flies = [];
  function addFly(x, y) {
    if (flies.length >= 5) return null;
    const c = [['#EE6FA6', '#F7C531'], ['#45A3E6', '#fff'], ['#F7C531', '#F5902A'], ['#9061CF', '#FFD0E4'], ['#2FAA9C', '#F7C531']][flies.length];
    const b = add('bfly', 'zoo-bf', bfly(c[0], c[1]), { sky: true }); b.x = x; b.y = y; b.vx = 0; b.vy = 0; b.tx = x; b.ty = y; b.next = 0; b.ph = rand(0, 6);
    b.el.style.transform = T(x, y);
    an(b.in.querySelector('.zoo-wings'), [{ transform: 'scaleX(1)' }, { transform: 'scaleX(.35)' }], { duration: calm() ? 520 : 190, direction: 'alternate', iterations: Infinity, easing: 'ease-in-out' });
    flies.push(b); return b;
  }
  addFly(W * 0.55, hy * 0.6); addFly(W * 0.3, hy * 0.85);

  /* ---------- なかまの うごき ---------- */
  const k = () => (calm() ? 0.4 : 1);
  const ACT = {
    jump(a) { voice(a.v, a.v.seq); a.cur = an(a.in, [{ transform: 'translateY(0) scale(1.14,.84)' }, { transform: `translateY(${-U * 0.95 * k()}px) scale(.94,1.08)`, offset: 0.42 }, { transform: 'translateY(0) scale(1.12,.88)', offset: 0.72 }, { transform: `translateY(${-U * 0.2 * k()}px) scale(1)`, offset: 0.86 }, { transform: 'translateY(0) scale(1)' }], 780); later(540, () => dust(a.x, a.y)); },
    spin(a) { const f = NOTES[a.v.seq[0] < 0 ? 0 : a.v.seq[0]] * a.v.mul; tone(f, 0.45, a.v.type, 0.08, f); tone(f * 2, 0.3, a.v.type, 0.06, -f, 0.42); const h = -U * 0.3 * k(); a.cur = an(a.in, calm() ? [{ transform: 'scaleX(1)' }, { transform: 'scaleX(-1)' }, { transform: 'scaleX(1)' }] : [{ transform: 'translateY(0) scaleX(1)' }, { transform: `translateY(${h}px) scaleX(-1)` }, { transform: `translateY(${h}px) scaleX(1)` }, { transform: `translateY(${h}px) scaleX(-1)` }, { transform: 'translateY(0) scaleX(1)' }], 900); sparkle(a.x, a.y - U * 0.5, 3); },
    dance(a) { voice(a.v, [0, 2, 1, 3, 2, 4], 0.15); const d = 12 * k(), h = -U * 0.16 * k(); a.cur = an(a.in, [0, 1, 2, 3, 4, 5, 6].map((i) => ({ transform: i === 0 || i === 6 ? 'rotate(0) translateY(0)' : `rotate(${i % 2 ? -d : d}deg) translateY(${i % 2 ? h : 0}px)` })), { duration: 1000, easing: 'ease-in-out' }); floatUp(sticker('note'), a.x + U * 0.3, a.y - U * 0.9); },
    hide(a) { const f = NOTES[2] * a.v.mul; tone(f * 1.5, 0.3, a.v.type, 0.08, -f * 0.7); tone(f * 2, 0.08, a.v.type, 0.07, 0, 1.15); tone(f * 2, 0.08, a.v.type, 0.07, 0, 1.6); voice(a.v, a.v.seq, 0.1, 0.09, 2.0); a.el.classList.add('clip'); const y = (p) => ({ transform: `translateY(${p}%)` }); a.cur = an(a.in, [y(0), { ...y(88), offset: 0.2 }, { ...y(88), offset: 0.45 }, { ...y(48), offset: 0.55 }, { ...y(88), offset: 0.65 }, { ...y(48), offset: 0.78 }, { ...y(48), offset: 0.88 }, y(0)], { duration: 2300, easing: 'ease-in-out' }); const c = a.cur; c.onfinish = c.oncancel = () => a.el.classList.remove('clip'); },
    sleep(a) { a.sleep = true; tone(NOTES[2] * a.v.mul, 0.4, 'sine', 0.06); tone(NOTES[0] * a.v.mul, 0.6, 'sine', 0.06, 0, 0.35); a.cur = an(a.in, [{ transform: 'rotate(-11deg) scale(1,.97)' }, { transform: 'rotate(-13deg) scale(1.05,.9)' }], { duration: 1300, direction: 'alternate', iterations: Infinity, easing: 'ease-in-out' }); const z = (n) => { if (!a.sleep || a.gone) return; floatUp('ぐー', a.x + U * 0.35, a.y - U * 0.85, 'txt', 1700); tone(110 * (a.v.mul < 1 ? 1 : 1.5), 0.5, 'sine', 0.035, -20); if (n < 7) a.zt = later(1700, () => z(n + 1)); else wake(a); }; z(0); },
    sing(a) { voice(a.v, a.v.song, 0.17); const h = -U * 0.12 * k(); a.cur = an(a.in, [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({ transform: `translateY(${i % 2 ? h : 0}px) scale(${i % 2 ? '.97,1.05' : '1.03,.97'})` })), { duration: 1100, easing: 'ease-in-out' }); for (let i = 0; i < 3; i++) later(i * 300, () => floatUp(sticker('note'), a.x + rand(-0.3, 0.3) * U, a.y - U * 0.9)); },
    grow(a) { const f = NOTES[0] * a.v.mul; tone(f, 0.85, a.v.type, 0.07, f); const g = calm() ? 1.25 : 1.75; a.cur = an(a.in, [{ transform: 'scale(1)' }, { transform: `scale(${g})`, offset: 0.68 }, { transform: 'scale(.88,.94)', offset: 0.8 }, { transform: 'scale(1.08)', offset: 0.9 }, { transform: 'scale(1)' }], { duration: 1300, easing: 'ease-in-out' }); later(880, () => { pop(); burst(cx(a), cy(a), 10); }); },
  };
  function wake(a) { a.sleep = false; clearTimeout(a.zt); timers.delete(a.zt); a.cur?.cancel(); voice(a.v, [...a.v.seq, a.v.seq[0]], 0.08, 0.1); a.cur = an(a.in, [{ transform: 'translateY(0) scale(1.1,.86)' }, { transform: `translateY(${-U * 0.5 * k()}px) scale(.95,1.08)` }, { transform: 'translateY(0) scale(1)' }], 460); sparkle(a.x, a.y - U * 0.9, 3, 0.5); }
  function react(a) { if (a.sleep) return wake(a); a.cur?.cancel(); ACT[a.v.order[a.n++ % a.v.order.length]](a); }
  const press = (th) => { an(th.in, [{ transform: 'scale(1.12,.86)' }, { transform: 'scale(1)' }], 200); if (th.v) tone(NOTES[th.v.seq[0] < 0 ? 0 : th.v.seq[0]] * th.v.mul, 0.07, th.v.type, 0.06); else tone(th.kind === 'apple' ? 440 : 1047, 0.06, 'sine', 0.06); };

  function greet(a, b) {
    voice(a.v, a.v.seq); voice(b.v, b.v.seq, 0.12, 0.09, 0.4); tone(NOTES[2] * a.v.mul, 0.4, a.v.type, 0.06, 0, 0.9); tone(NOTES[4] * b.v.mul, 0.4, b.v.type, 0.06, 0, 0.9);
    const hop = (t, d) => { if (t.sleep) wake(t); else { t.cur?.cancel(); t.cur = an(t.in, [{ transform: 'translateY(0) rotate(0)' }, { transform: `translateY(${-U * 0.3 * k()}px) rotate(${d * 10}deg)` }, { transform: 'translateY(0) rotate(0)' }, { transform: `translateY(${-U * 0.2 * k()}px) rotate(${d * 10}deg)` }, { transform: 'translateY(0) rotate(0)' }], 800); } };
    const d = a.x < b.x ? 1 : -1; hop(a, d); later(220, () => hop(b, -d));
    later(350, () => floatUp(sticker('heart'), (a.x + b.x) / 2, Math.min(a.y, b.y) - U * 0.9));
  }
  function munch(a, ap) {
    const i = apples.indexOf(ap); if (i >= 0) apples.splice(i, 1); ap.gone = true;
    an(ap.el, [{ transform: T(ap.x, ap.y), opacity: 1 }, { transform: `${T(a.x, a.y - U * 0.3)} scale(.2)`, opacity: 0.6 }], 240).onfinish = () => kill(ap);
    if (a.sleep) { a.sleep = false; clearTimeout(a.zt); } a.cur?.cancel();
    a.cur = an(a.in, [0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ transform: n % 2 ? 'scale(1.09,.9)' : 'scale(1)' })), { duration: 900, delay: 200 });
    for (let n = 0; n < 4; n++) tone(220 * (a.v.mul < 1 ? 0.8 : 1), 0.07, 'triangle', 0.08, -60, 0.25 + n * 0.2);
    later(1150, () => { if (a.gone || a.held) return; floatUp(sticker('heart'), a.x, a.y - U); ACT.jump(a); });
  }

  /* ---------- つかんで はこぶ ---------- */
  const DRAG = new Set(['animal', 'friend', 'apple']);
  function lift(th) {
    if (th.sleep) { th.sleep = false; clearTimeout(th.zt); } th.cur?.cancel(); th.el.classList.remove('clip'); th.el.classList.add('up'); th.busy = true;
    const d = calm() ? 4 : 9; th.carry = an(th.in, [{ transform: `rotate(${-d}deg) translateY(-6%)` }, { transform: `rotate(${d}deg) translateY(-6%)` }], { duration: calm() ? 600 : 240, direction: 'alternate', iterations: Infinity, easing: 'ease-in-out' });
    if (th.v) { const f = NOTES[2] * th.v.mul; tone(f, 0.25, th.v.type, 0.08, f * 0.6); } else tone(660, 0.2, 'sine', 0.07, 300);
  }
  const inPond = (x, y) => { const dx = (x - pond.x) / (U * 1.36), dy = (y - (pond.y - U * 0.58)) / (U * 0.46); return dx * dx + dy * dy < 1; };
  const near = (list, th, r) => { let best = null, bd = r * U; for (const o of list) { if (o === th || o.gone || o.held) continue; const d = Math.hypot(o.x - th.x, (o.y - th.y) * 1.3); if (d < bd) { bd = d; best = o; } } return best; };
  function land(th) {
    th.carry?.cancel(); th.carry = null; th.el.classList.remove('up');
    const half = U * 0.4, minY = hy + gh * 0.08; const x = clamp(th.x, half, W - half); const ty = th.y < minY ? minY + rand(0.04, 0.26) * gh : Math.min(th.y, H - 4); const d = ty - th.y;
    th.fx = x / W; th.fy = ty / H; place(th);
    const T2 = 240 + Math.min(500, d * 0.9);
    an(th.in, [{ transform: `translateY(${-d}px)`, easing: 'ease-in' }, { transform: 'translateY(0) scale(1.16,.8)', offset: 0.62 }, { transform: `translateY(${-U * 0.16 * k()}px) scale(.97,1.04)`, offset: 0.82 }, { transform: 'translateY(0) scale(1)' }], { duration: T2 });
    later(T2 * 0.62, () => {
      th.busy = false; if (th.gone) return;
      if (inPond(th.x, th.y)) { splash(th.x, th.y - U * 0.1); if (th.kind === 'apple') { apples.splice(apples.indexOf(th), 1); fade(th); } else if (th.v) later(300, () => ACT.spin(th)); return; }
      tone(150, 0.14, 'sine', 0.1, -50); dust(th.x, th.y);
      if (th.kind === 'animal') { const ap = near(apples, th, 0.8); if (ap) return munch(th, ap); const o = near(animals, th, 1.25); if (o) greet(th, o); else voice(th.v, th.v.seq, 0.1, 0.07, 0.1); }
      else if (th.kind === 'apple') { const a = near(animals, th, 0.95); if (a) munch(a, th); }
      else { const a = near(animals, th, 1.1); if (a) { floatUp(sticker('heart'), a.x, a.y - U); voice(a.v, a.v.seq); } }
    });
  }
  function tapFriend(f) {
    f.n++;
    if (f.name === 'ladybug') {
      for (let i = 0; i < 3; i++) tone(1175 + i * 140, 0.07, 'sine', 0.06, 200, i * 0.09);
      const r = U * 0.7 * (calm() ? 0.5 : 1);
      an(f.in, [[0, 0, 0], [r, -r, 90], [0, -2 * r, 180], [-r, -r, 270], [0, 0, 360]].map(([x, y, g]) => ({ transform: `translate(${x}px,${y}px) rotate(${g}deg)` })), { duration: 1000, easing: 'ease-in-out' });
      if (f.n % 3 === 0) later(1000, () => { if (!f.held && !f.gone) { glide(f, rand(0.1, 0.9), HZ + rand(0.08, 0.5) * (1 - HZ), 1200); sparkle(f.x, f.y - U * 0.3, 2, 0.4); } });
    } else if (f.n % 2) { tone(620, 0.4, 'sine', 0.08, -360); tone(330, 0.3, 'sine', 0.08, 300, 1.1); an(f.in, [{ transform: 'scale(1)' }, { transform: 'scale(.55,.7)', offset: 0.2 }, { transform: 'scale(.55,.7) rotate(-6deg)', offset: 0.5 }, { transform: 'scale(.55,.7) rotate(6deg)', offset: 0.7 }, { transform: 'scale(1.1)', offset: 0.9 }, { transform: 'scale(1)' }], { duration: 1500 }); }
    else { tone(330, 0.6, 'sine', 0.08, 500); f.dir = f.fx > 0.7 ? -1 : f.fx < 0.3 ? 1 : f.dir; glide(f, clamp(f.fx + f.dir * 0.22, 0.08, 0.92), f.fy, 700); for (let i = 0; i < 3; i++) later(i * 180, () => sparkle(f.x, f.y - U * 0.2, 1, 0.3)); }
  }
  const tapApple = (ap) => { tone(NOTES[1], 0.16, 'triangle', 0.08); tone(NOTES[3], 0.16, 'triangle', 0.07, 0, 0.14); an(ap.in, [{ transform: 'translateY(0) rotate(0)' }, { transform: `translateY(${-U * 0.5 * k()}px) rotate(180deg)` }, { transform: 'translateY(0) rotate(360deg)' }, { transform: `translateY(${-U * 0.12 * k()}px) rotate(360deg)` }, { transform: 'translateY(0) rotate(360deg)' }], 620); };

  /* ---------- 空：おひさま・ほし・くも・にじ ---------- */
  let sky = 0, sunTaps = 0, skyAt = 0, now = 0;
  function setSky(i) {
    sky = i % 4; skyAt = now; root.dataset.sky = SKY[sky]; play?.classList.toggle('zoo-dark', sky === 2);
    const low = sky === 1 || sky === 3; const p = sun.pos[portrait ? 1 : 0];
    glide(sun, sky === 3 ? 1 - p[0] : p[0], low ? HZ - 0.13 : p[1], 1600); sun.low = low; sun.left = sky === 3;
    if (sky === 0) melody([523, 659, 784, 1047], 0.13, 'triangle', 0.07);
    if (sky === 1) melody([880, 784, 659, 523], 0.2, 'sine', 0.07);
    if (sky === 2) { melody([659, 523, 392], 0.3, 'sine', 0.06); const ho = animals.find((a) => a.name === 'ho'); later(1400, () => { if (!ho.held && !ho.sleep) { voice(ho.v, [0, -1, 0, 0], 0.2); press(ho); } }); }
    if (sky === 3) { melody([392, 523, 659, 784], 0.16, 'sine', 0.07); const pi = animals.find((a) => a.name === 'piyo'); later(1000, () => { if (!pi.held) { if (pi.sleep) wake(pi); else ACT.jump(pi); } animals.forEach((a) => { if (a.sleep && !a.held) wake(a); }); }); }
  }
  const sunHome = () => { const p = sun.pos[portrait ? 1 : 0]; sun.fx = sun.left ? 1 - p[0] : p[0]; sun.fy = sun.low ? HZ - 0.13 : p[1]; };
  function rain(c) {
    c.wet = true; c.el.classList.add('wet'); noise(1.6, 0.035, 2600, 0.6); const n = calm() ? 7 : 20; const spots = [];
    for (let i = 0; i < n; i++) later(i * (calm() ? 300 : 110), () => { if (c.gone) return; const x = clamp(c.x + rand(-0.7, 0.7) * U, 8, W - 8), y0 = c.y + U * 0.3, y1 = hy + rand(0.06, 0.6) * gh; puff('', x, y0, [{ transform: 'translateY(0)', opacity: 1 }, { transform: `translateY(${y1 - y0}px)`, opacity: 1 }], 620, 'drop', 'ease-in'); if (i % 3 === 0) { tone(NOTES[(i / 3) % 8 | 0] * 2, 0.09, 'sine', 0.035, 0, 0.6); spots.push([x, y1]); } });
    later(n * (calm() ? 300 : 110) + 500, () => { c.wet = false; c.el.classList.remove('wet'); spots.slice(0, 2).forEach(([x, y], i) => later(i * 260, () => { addFlower(x, y); tone(NOTES[2 + i * 2], 0.3, 'sine', 0.08, 200); })); later(900, showRainbow); });
  }
  function showRainbow() {
    if (rb.on) return; rb.on = true; rb.el.classList.add('on'); melody(NOTES.slice(0, 6), 0.14, 'sine', 0.07);
    an(rb.in, [{ transform: 'scale(.3)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 1000, easing: 'ease-out' });
    rb.t = later(11000, () => { an(rb.in, [{ opacity: 1 }, { opacity: 0 }], 900).onfinish = () => { rb.on = false; rb.el.classList.remove('on'); }; });
  }

  /* ---------- 木・しげみ・いけ・もぐら ---------- */
  let treeN = 0, bushN = 0, pondN = 0, moleN = 0, frogR = false;
  function flyBird(x, y) {
    const d = x < W / 2 ? 1 : -1; const s = puff(`<i>${BIRD}</i>`, x, y, [{ transform: `translate(0,0) scaleX(${d})`, opacity: 1 }, { transform: `translate(${d * W * 0.35}px,${-hy * 0.45}px) scaleX(${d})`, opacity: 1, offset: 0.55 }, { transform: `translate(${d * W * 0.8}px,${-hy * 0.3 - U}px) scaleX(${d})`, opacity: 0 }], calm() ? 3600 : 2600, 'bird', 'ease-in-out');
    if (s) an(s.firstChild, [{ transform: 'translateY(-10%) rotate(-7deg)' }, { transform: 'translateY(10%) rotate(7deg)' }], { duration: 230, direction: 'alternate', iterations: Infinity });
    [2093, 1760, 2093, 2349].forEach((f, i) => tone(f, 0.09, 'sine', 0.045, 150, i * 0.13));
  }
  function dropApple() {
    const s = slots.find((q) => !q.off); if (!s) return;
    if (apples.length >= 6) { const old = apples.find((q) => !q.held && !q.busy); if (!old) return; apples.splice(apples.indexOf(old), 1); fade(old); }
    s.off = true; s.classList.add('off'); const r = s.getBoundingClientRect(); const x0 = r.left + r.width / 2 - rect.left, y0 = r.top + r.height / 2 - rect.top;
    const ap = add('apple', 'zoo-ap', sticker('apple')); const x = clamp(x0 + rand(-0.3, 0.3) * U, U * 0.4, W - U * 0.4), y = tree.y + rand(0.03, 0.2) * gh; ap.fx = x / W; ap.fy = Math.min(0.99, y / H); place(ap); apples.push(ap);
    const d = ap.y - y0 - U * 0.3;
    an(ap.in, [{ transform: `translateY(${-d}px)`, easing: 'ease-in' }, { transform: 'translateY(0) scale(1.15,.82)', offset: 0.6 }, { transform: `translateY(${-U * 0.3}px)`, offset: 0.8 }, { transform: 'translateY(0)' }], 700);
    tone(196, 0.12, 'triangle', 0.1, -40, 0.42); tone(NOTES[1], 0.1, 'sine', 0.06, 0, 0.6);
    later(9000, () => { s.off = false; s.classList.remove('off'); an(s, [{ transform: 'scale(0)' }, { transform: 'scale(1.2)' }, { transform: 'scale(1)' }], 400); });
  }
  function popUp(h) { if (h.up) return; h.up = true; an(h.mole, [{ transform: 'translateY(105%)' }, { transform: 'translateY(0%)', offset: 0.7 }, { transform: 'translateY(8%)' }], { duration: 320, fill: 'forwards', easing: 'ease-out' }); tone(294, 0.16, 'triangle', 0.09, 300); dust(h.x, h.y - U * 0.3); h.t = later(2800, () => duck(h)); }
  function duck(h) { if (!h.up) return; h.up = false; clearTimeout(h.t); timers.delete(h.t); an(h.mole, [{ transform: 'translateY(8%)' }, { transform: 'translateY(105%)' }], { duration: 240, fill: 'forwards', easing: 'ease-in' }); }

  /* ---------- たまに おきる とくべつなこと ---------- */
  let rareBusy = false, rareN = 0;
  function rare() {
    rareBusy = true; const end = () => { rareBusy = false; };
    const kind = sky === 2 && Math.random() < 0.6 ? 'shoot' : ['ducks', 'balloon'][rareN++ % 2];
    if (kind === 'shoot') {
      const s = add('shoot', 'zoo-shoot', sticker('star'), { sky: true }); const a = T(-U, H * 0.04), b = T(W + U, H * 0.36); s.el.style.transform = b;
      tone(1568, 1.2, 'sine', 0.05, -700); an(s.el, [{ transform: a }, { transform: b }], { duration: calm() ? 4200 : 2800, easing: 'linear' }).onfinish = () => { if (!s.gone) kill(s); end(); };
    } else if (kind === 'balloon') {
      const s = add('balloon', 'zoo-bal', sticker('balloon'), { sky: true }); const x0 = rand(0.1, 0.4) * W, x1 = rand(0.6, 0.9) * W; const b = T(x1, -U * 1.2); s.el.style.transform = b;
      an(s.el, [{ transform: T(x0, H * 0.8) }, { transform: b }], { duration: calm() ? 16000 : 11000, easing: 'linear' }).onfinish = () => { if (!s.gone) kill(s); end(); };
      an(s.in, [{ transform: 'rotate(-8deg)' }, { transform: 'rotate(8deg)' }], { duration: 1500, direction: 'alternate', iterations: Infinity, easing: 'ease-in-out' });
      melody([784, 1047], 0.18, 'sine', 0.05);
    } else {
      const s = add('', 'zoo-ducks', [0, 1, 2, 3].map((i) => `<span class="zoo-duck${i ? '' : ' big'}" data-k="duck" data-i="${i}">${DUCK}</span>`).join(''), {}); s.fy = HZ + 0.58 * (1 - HZ); s.fx = 1.3; place(s);
      const y = s.y; s.el.style.transform = T(W + U * 3, y);
      an(s.el, [{ transform: T(-U * 3, y) }, { transform: T(W + U * 3, y) }], { duration: (calm() ? 24000 : 15000) * Math.max(1, W / 900), easing: 'linear' }).onfinish = () => { kill(s); end(); };
      [...s.in.children].forEach((d, i) => an(d, [{ transform: 'translateY(0) rotate(-5deg)' }, { transform: 'translateY(-10%) rotate(5deg)' }], { duration: 300, delay: i * 90, direction: 'alternate', iterations: Infinity, easing: 'ease-in-out' }));
      for (let i = 0; i < 4; i++) tone(i ? 740 : 494, 0.09, 'square', 0.035, -160, 0.3 + i * 0.22);
    }
  }

  /* ---------- さわったときの こたえ（もの ごと） ---------- */
  const TAP = {
    sun() {
      sunTaps++; const n = sky === 2;
      an(sun.in, calm() ? [{ transform: 'rotate(-12deg)' }, { transform: 'rotate(12deg)' }, { transform: 'rotate(0)' }] : [{ transform: 'rotate(0) scale(1)' }, { transform: 'rotate(200deg) scale(1.2)' }, { transform: 'rotate(360deg) scale(1)' }], 700);
      sun.el.classList.add('wow'); clearTimeout(sun.t); sun.t = later(600, () => sun.el.classList.remove('wow'));
      tone(NOTES[sunTaps % 5] * (n ? 0.5 : 1), 0.4, 'sine', 0.1); tone(NOTES[(sunTaps + 2) % 5] * (n ? 1 : 2), 0.3, 'sine', 0.04, 0, 0.05); sparkle(sun.x, sun.y, 4, 1);
      if (sunTaps % 3 === 0) later(350, () => setSky(sky + 1));
    },
    star(s) { an(s.in, [{ transform: 'scale(1) rotate(0)' }, { transform: 'scale(1.7) rotate(72deg)' }, { transform: 'scale(1) rotate(144deg)' }], 520); tone(NOTES[s.i % 8] * 2, 0.5, 'sine', 0.06); tone(NOTES[(s.i + 2) % 8] * 2, 0.4, 'sine', 0.035, 0, 0.1); sparkle(s.x, s.y, 3, 0.45); },
    shoot(s, x, y) { kill(s); rareBusy = false; melody([1047, 1319, 1568, 2093], 0.09, 'sine', 0.07); for (let i = 0; i < (calm() ? 3 : 8); i++) puff(sticker('star'), x, y, [{ transform: 'translate(0,0) scale(.4)', opacity: 1 }, { transform: `translate(${rand(-1.5, 1.5) * U}px,${rand(0.6, 2.2) * U}px) scale(1) rotate(200deg)`, opacity: 0 }], 1200, ''); },
    cloud(c) { an(c.in, [{ transform: 'scale(1)' }, { transform: 'scale(1.2,.78)' }, { transform: 'scale(.94,1.1)' }, { transform: 'scale(1)' }], 420); tone(c.wet ? 330 : 247, 0.2, 'sine', 0.09, 120); if (!c.wet) rain(c); else ripple(c.x, c.y + U * 0.3, 0.6); },
    rainbow(r, x, y) { NOTES.forEach((f, i) => tone(f, 0.2, 'sine', 0.06, 0, i * 0.07)); an(r.in, [{ transform: 'scale(1)' }, { transform: 'scale(1.06,1.1)' }, { transform: 'scale(1)' }], 500); sparkle(x, y, 5, 0.9); },
    tree(t, x, y) {
      treeN++; const d = calm() ? 2 : 5; an(canopy, [0, -d, d, -d * 0.6, d * 0.6, 0].map((g) => ({ transform: `rotate(${g}deg)` })), 700);
      noise(0.35, 0.05, 2600, 0.7); tone(196, 0.08, 'triangle', 0.08);
      for (let i = 0; i < (calm() ? 1 : 3); i++) puff('', t.x + rand(-0.9, 0.9) * U, t.y - U * rand(1.4, 2.4), [{ transform: 'translate(0,0) rotate(0)', opacity: 1 }, { transform: `translate(${rand(-0.5, 0.5) * U}px,${U * 1.4}px) rotate(260deg)`, opacity: 0 }], 1100, 'leaf', 'ease-in');
      dropApple(); if (treeN % 3 === 0) flyBird(t.x, t.y - U * 2.2);
    },
    bush(b) {
      bushN++; an(b.in, [0, -4, 4, -3, 3, 0].map((g) => ({ transform: `rotate(${g * k()}deg) scale(${g ? '1.03,.97' : '1'})` })), 520); noise(0.3, 0.05, 3200, 0.8);
      if (bushN % 3 === 0) return flyBird(b.x, b.y - U);
      an(peek, [{ transform: 'translateY(110%)' }, { transform: 'translateY(-4%)', offset: 0.18 }, { transform: 'translateY(4%)', offset: 0.26 }, { transform: 'translateY(4%)', offset: 0.78 }, { transform: 'translateY(110%)' }], { duration: 1700, easing: 'ease-out' });
      tone(392, 0.14, 'triangle', 0.08, 400, 0.1); tone(1175, 0.07, 'sine', 0.07, 0, 0.45); tone(1319, 0.07, 'sine', 0.07, 0, 0.6);
    },
    pond(p, x, y) {
      pondN++; ripple(x, y); tone(520 + (pondN % 4) * 60, 0.14, 'sine', 0.1, -300); noise(0.18, 0.035, 1800);
      if (pondN % 2 === 0) { const d = x < p.x ? 1 : -1; const s = puff(FISH, x, y, [{ transform: `translate(${-d * U * 0.5}px,0) rotate(${-d * 70}deg) scaleX(${-d})`, opacity: 0 }, { opacity: 1, offset: 0.12 }, { transform: `translate(0,${-U * 1.1}px) rotate(0) scaleX(${-d})`, opacity: 1, offset: 0.5 }, { opacity: 1, offset: 0.88 }, { transform: `translate(${d * U * 0.5}px,0) rotate(${d * 70}deg) scaleX(${-d})`, opacity: 0 }], calm() ? 1300 : 900, 'fish', 'ease-in-out'); if (s) { [5, 6, 7].forEach((n, i) => tone(NOTES[n], 0.08, 'sine', 0.06, 0, 0.1 + i * 0.08)); later(800, () => ripple(x + d * U * 0.5, y)); } }
    },
    frog(p) {
      const a = frog.getBoundingClientRect(); frogR = !frogR; frog.classList.toggle('r', frogR); const b = frog.getBoundingClientRect(); const dx = a.left - b.left, dy = a.top - b.top;
      an(frog, [{ transform: `translate(${dx}px,${dy}px) scale(1.1,.85)` }, { transform: `translate(${dx / 2}px,${dy / 2 - U * 0.8 * k()}px) scale(.95,1.1)` }, { transform: 'translate(0,0) scale(1.15,.82)', offset: 0.85 }, { transform: 'translate(0,0) scale(1)' }], 620);
      tone(392, 0.09, 'square', 0.045, 160); tone(392, 0.09, 'square', 0.045, 160, 0.15); later(520, () => ripple(b.left + b.width / 2 - rect.left, b.top + b.height * 0.8 - rect.top, 0.7));
    },
    flower(f) {
      f.taps++; f.n = (f.n + 1) % FL.length; f.in.innerHTML = sticker(FL[f.n]);
      an(f.in, [{ transform: 'scale(1) rotate(0)' }, { transform: 'scale(1.55) rotate(-14deg)' }, { transform: 'scale(.9) rotate(8deg)' }, { transform: 'scale(1) rotate(0)' }], 480);
      tone(NOTES[f.note], 0.35, 'sine', 0.09); tone(NOTES[f.note] * 2, 0.2, 'triangle', 0.035, 0, 0.04); sparkle(f.x, f.y - U * 0.45, 2, 0.4);
      if (f.taps % 4 === 0 && addFly(f.x, f.y - U * 0.5)) melody([1047, 1319, 1568], 0.08, 'sine', 0.06);
    },
    hole(h) {
      if (!h.up) return popUp(h);
      moleN++; duck(h); tone(880, 0.14, 'sine', 0.08, -450); const o = pick(holes.filter((q) => q !== h && !q.up)) || h; later(420, () => popUp(o));
      if (moleN % 4 === 0) later(700, () => { addFlower(o.x + U * 0.7, o.y - U * 0.1); tone(NOTES[5], 0.3, 'sine', 0.07); });
    },
    bfly(b) { an(b.in, [{ transform: 'rotate(0) scale(1)' }, { transform: 'rotate(180deg) scale(1.5)' }, { transform: 'rotate(360deg) scale(1)' }], calm() ? 1200 : 700); [4, 6, 7].forEach((n, i) => tone(NOTES[n] * 2, 0.1, 'sine', 0.045, 0, i * 0.07)); sparkle(b.x, b.y, 3, 0.5); b.vy = -U * 2; b.next = 0; },
    balloon(s, x, y) { kill(s); rareBusy = false; pop(); burst(rect.left + x, rect.top + y, 14); melody([523, 659, 784, 1047, 1319], 0.1, 'triangle', 0.07); ['heart', 'star', 'flower', 'sakura', 'clover'].forEach((n, i) => puff(sticker(n), x, y, [{ transform: 'translate(0,0) scale(.3)', opacity: 1 }, { transform: `translate(${(i - 2) * U * 0.5}px,${-U * 0.4}px) scale(1)`, opacity: 1, offset: 0.3 }, { transform: `translate(${(i - 2) * U * 0.7}px,${U * 1.6}px) scale(1) rotate(${(i - 2) * 40}deg)`, opacity: 0 }], 1500, '')); },
    duck(s, x, y, el) { const i = +el.dataset.i; tone(i ? 740 : 494, 0.1, 'square', 0.05, -180); tone(i ? 740 : 494, 0.1, 'square', 0.05, -180, 0.16); an(el.firstChild, [{ transform: 'translateY(0)' }, { transform: `translateY(${-60 * k()}%) rotate(-14deg)` }, { transform: 'translateY(0)' }], 420); floatUp(sticker('heart'), x, y - U * 0.3, 's'); },
  };
  function empty(x, y) {
    if (y < hy) { const n = clamp(Math.floor((1 - y / hy) * 8), 0, 7); tone(NOTES[n], 0.3, 'sine', 0.08); sparkle(x, y, 3, 0.5); if (sky === 2) puff(sticker('star'), x, y, [{ transform: 'scale(.2)', opacity: 0 }, { transform: 'scale(1)', opacity: 1, offset: 0.15 }, { transform: 'scale(.8)', opacity: 1, offset: 0.8 }, { transform: 'scale(.2)', opacity: 0 }], 3200, 's'); }
    else { sway(x, y, 1.3); puff('', x, y - U * 0.5, [{ transform: 'translateY(0)', opacity: 1 }, { transform: `translateY(${U * 0.5}px)`, opacity: 1 }], 200, 'seed', 'ease-in'); tone(392, 0.12, 'sine', 0.07, 300); tone(NOTES[flN % 8], 0.25, 'triangle', 0.06, 0, 0.2); later(200, () => addFlower(x, y)); }
  }
  function sway(x, y, r) { let n = 0; for (const g of tufts) { if (Math.hypot(g.x - x, g.y - y) < U * r && n++ < 3) an(g.in, [0, 16, -12, 6, 0].map((d) => ({ transform: `rotate(${d * k()}deg)` })), 600); } return n; }
  function trail(x, y) {
    if (y < hy) { sparkle(x, y, 1, 0.3); tone(NOTES[clamp(Math.floor((x / W) * 8), 0, 7)], 0.12, 'sine', 0.03); }
    else if (sway(x, y, 0.9)) noise(0.12, 0.02, 3200, 0.8);
  }

  /* ---------- ゆび（なんぼんでも いっしょに） ---------- */
  const ptrs = new Map();
  function down(e) {
    e.preventDefault(); if (hint) { hint.remove(); hint = null; }
    rect = root.getBoundingClientRect(); const x = e.clientX - rect.left, y = e.clientY - rect.top;
    try { root.setPointerCapture(e.pointerId); } catch { /* つかめなくても遊べる */ }
    const el = e.target.closest ? e.target.closest('[data-k]') : null; const th = el ? byEl.get(el) || byEl.get(el.closest('.zoo-o')) : null; let kd = el ? el.dataset.k : '';
    if (th?.gone) kd = '';
    const p = { x, y, sx: x, sy: y, k: kd, th, drag: false, trail: 0 }; ptrs.set(e.pointerId, p);
    if (DRAG.has(kd)) { if (th.held || th.busy) p.k = 'x'; else th.held = true; press(th); }
    else if (TAP[kd]) TAP[kd](th, x, y, el); else { p.k = ''; empty(x, y); }
  }
  function move(e) {
    const p = ptrs.get(e.pointerId); if (!p) return;
    const x = e.clientX - rect.left, y = e.clientY - rect.top; const d = Math.hypot(x - p.x, y - p.y);
    if (DRAG.has(p.k)) {
      if (!p.drag && Math.hypot(x - p.sx, y - p.sy) > 14) { p.drag = true; lift(p.th); }
      if (p.drag) { p.th.x = x; p.th.y = y + U * 0.45; p.th.el.style.transform = T(p.th.x, p.th.y); }
    } else if (p.k === 'tree') { p.trail += d; if (p.trail > 60) { p.trail = 0; TAP.tree(p.th, x, y); } }
    else if (!p.k) { p.trail += d; if (p.trail > 46) { p.trail = 0; trail(x, y); } }
    p.x = x; p.y = y;
  }
  function up(e) {
    const p = ptrs.get(e.pointerId); if (!p) return; ptrs.delete(e.pointerId);
    if (!DRAG.has(p.k) || p.th.gone) return;
    p.th.held = false;
    if (p.drag) land(p.th); else if (p.k === 'animal') react(p.th); else if (p.k === 'friend') tapFriend(p.th); else tapApple(p.th);
  }
  const noMenu = (e) => e.preventDefault();
  root.addEventListener('pointerdown', down); root.addEventListener('pointermove', move); root.addEventListener('pointerup', up); root.addEventListener('pointercancel', up);
  root.addEventListener('contextmenu', noMenu); root.addEventListener('dragstart', noMenu);

  /* ---------- 画面の大きさ・向きが変わったら ならべなおす ---------- */
  function layout() {
    measure();
    // とおりすがりの おきゃくさんは、向きが変わったら いちど かえる（場所が ずれるため）
    for (const th of things.filter((q) => q.kind === 'shoot' || q.kind === 'balloon' || q.el.classList.contains('zoo-ducks'))) { kill(th); rareBusy = false; }
    for (const th of things) { if (th === sun) sunHome(); else if (th.fixed) home(th); if (th.kind === 'bfly') { th.x = clamp(th.x, 0, W); th.y = clamp(th.y, 0, H); } else if (!th.held) place(th); }
  }
  layout();
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(layout) : null; ro?.observe(root);
  window.addEventListener('resize', layout);

  /* ---------- まいフレーム：くも・ちょうちょ・かたつむり と、ときどきの できごと ---------- */
  let nextIdle = 3000, nextMole = 6000, nextRare = 0, nextLady = 7000, t0 = 0;
  const stop = loop((dt, t) => {
    if (document.hidden) return; if (!t0) { t0 = t; nextRare = t + rand(16000, 24000); skyAt = t; } now = t;
    const slow = calm() ? 0.4 : 1;
    for (const c of clouds) { c.fx += c.sp * dt * slow; if (c.fx > 1.2) c.fx = -0.2; c.x = c.fx * W; c.el.style.transform = T(c.x, c.y); }
    let finger = null; for (const p of ptrs.values()) if (!p.k) { finger = p; break; }
    flies.forEach((b, i) => {
      if (finger) { b.tx = finger.x + Math.cos(t / 400 + i * 2.1) * U * 0.6; b.ty = finger.y - U * 0.5 + Math.sin(t / 300 + i * 2.1) * U * 0.4; }
      else if (t > b.next) { b.next = t + rand(2000, 4500); const f = pick(flowers); if (f && Math.random() < 0.5) { b.tx = f.x; b.ty = f.y - U * 0.6; } else { b.tx = rand(0.08, 0.92) * W; b.ty = rand(0.12, 0.85) * H; } }
      const sp = (finger ? 5 : 1.6) * slow; b.vx += ((b.tx - b.x) * sp - b.vx * 2.4) * dt; b.vy += ((b.ty - b.y) * sp - b.vy * 2.4) * dt;
      b.x += b.vx * dt; b.y += b.vy * dt + Math.sin(t / 170 + b.ph) * U * 0.25 * dt * slow; b.el.style.transform = T(b.x, b.y);
    });
    const sn = friends[1]; if (sn && !sn.held && !sn.busy) { sn.fx += sn.dir * 0.004 * dt * slow; if (sn.fx > 0.92) sn.dir = -1; if (sn.fx < 0.08) sn.dir = 1; sn.x = sn.fx * W; sn.el.style.transform = T(sn.x, sn.y); }
    if (t > nextIdle) { nextIdle = t + rand(2500, 5000); const a = pick(animals); if (!calm() && !a.sleep && !a.held && !a.busy && a.cur?.playState !== 'running') an(a.in, [{ transform: 'scale(1)' }, { transform: 'scale(1.05,.94)' }, { transform: 'scale(.98,1.03)' }, { transform: 'scale(1)' }], 520); }
    if (t > nextMole) { nextMole = t + rand(7000, 12000); if (!holes.some((h) => h.up)) popUp(pick(holes)); }
    if (t > nextLady) { nextLady = t + rand(6000, 10000); const l = friends[0]; if (l && !l.held && !l.busy) glide(l, clamp(l.fx + rand(-0.16, 0.16), 0.08, 0.92), clamp(l.fy + rand(-0.06, 0.06), HZ + 0.04, 0.97), 2200); }
    if (t > nextRare && !rareBusy) { nextRare = t + rand(30000, 55000); rare(); }
    if (t - skyAt > 80000) setSky(sky + 1);
  });

  return () => {
    dead = true; stop(); for (const id of timers) clearTimeout(id); timers.clear(); ro?.disconnect(); window.removeEventListener('resize', layout);
    play?.classList.remove('zoo-dark'); ptrs.clear(); root.remove();
  };
}

const ART = `<svg class="zoo-art" viewBox="0 0 104 104" aria-hidden="true" focusable="false"><path d="M2 70Q30 54 56 62T102 60V98a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4Z" fill="#8FD36B" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/><use href="#s-sun" x="64" y="2" width="38" height="38"/><use href="#s-tulip" x="42" y="66" width="26" height="26"/><use href="#m-moko" x="0" y="26" width="60" height="60"/><use href="#m-piyo" x="56" y="46" width="46" height="46"/></svg>`;

export default { id: 'animals', name: 'どうぶつ', color: 'green', art: () => ART, start };
