// でんしゃ：線路にさわると、でんしゃが そこまで走る。ゆびで なぞると ついてくる。
// まちがいも 時間ぎれも ない。えき・ふみきり・トンネル・はし・しんごう・どうぶつ…どこを さわっても、なにかが おきる。
import { S, unlocked, reduceMotion, tone as kitTone, noise as kitNoise, NOTES, audio, loop, rand, pick, clamp, at, burst } from './kit.js';

// さいしょに さわるまでは 音を出さない（ブラウザは、さわる前の音を ゆるさない）
let awake = false;
const tone = (...a) => { if (awake) kitTone(...a); };
const noise = (...a) => { if (awake) kitNoise(...a); };
const melody = (notes, step = 0.16, type = 'triangle', vol = 0.1) => notes.forEach((f, i) => { if (f) tone(f, step * 1.3, type, vol, 0, i * step); });
const pop = () => tone(900, 0.08, 'triangle', 0.1, -500);
const whistle = () => { tone(880, 0.25, 'square', 0.06); tone(700, 0.4, 'square', 0.06, 0, 0.22); };

const INK = '#3B2A1F';
const K = `stroke="${INK}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"`;
const BASE = ['#E8473B', '#45A3E6', '#5DB548'], MORE = ['#F7C531', '#EE6FA6', '#9061CF', '#2FAA9C'];
const FRIENDS = ['mimi', 'piyo', 'moko', 'ho', 'mojapo'];
const PHASES = ['day', 'eve', 'night'];
const FLOWERS = ['tulip', 'flower', 'clover', 'sakura', 'tulip', 'flower'];
const CAR_COLS = ['#F7C531', '#EE6FA6', '#2FAA9C', '#F5902A'];
const NS = 'http://www.w3.org/2000/svg';
const DEG = 180 / Math.PI;
const mod = (a, n) => ((a % n) + n) % n;
const r1 = (n) => Math.round(n * 10) / 10;

/* ---------- 絵（50 が 1 目もり。場面に置くときに 画面の大きさへ のばす） ---------- */
const wheels = (xs) => xs.map((x) => `<rect x="${x}" y="-22" width="12" height="7" rx="3" fill="${INK}"/><rect x="${x}" y="15" width="12" height="7" rx="3" fill="${INK}"/>`).join('');
const LOCO = `<g class="gt-a">${wheels([-25, -8, 9])}<path d="M26 -13L37 -7V7L26 13Z" fill="#9A8A7C" ${K}/>
  <rect class="gt-body" x="-31" y="-17" width="60" height="34" rx="11" ${K}/><rect x="-4" y="-17" width="6" height="34" fill="#F7C531" stroke="${INK}" stroke-width="2"/>
  <rect class="gt-body" x="-30" y="-16" width="23" height="32" rx="8" ${K}/><rect x="-25" y="-11" width="13" height="22" rx="5" fill="#fff" opacity=".4"/>
  <circle cx="9" cy="0" r="5" fill="#F7C531" stroke="${INK}" stroke-width="2.5"/><circle cx="19" cy="0" r="7.5" fill="#5B4A40" ${K}/><circle cx="19" cy="0" r="3.5" fill="#241812"/>
  <circle cx="24" cy="-10" r="4.5" fill="#fff" stroke="${INK}" stroke-width="2"/><circle cx="25.6" cy="-10" r="2" fill="${INK}"/><circle cx="24" cy="10" r="4.5" fill="#fff" stroke="${INK}" stroke-width="2"/><circle cx="25.6" cy="10" r="2" fill="${INK}"/>
  <circle class="gt-lamp0" cx="31" cy="0" r="4" stroke="${INK}" stroke-width="2"/></g><circle class="gt-hitc" r="37"/>`;
const WAGON = (i) => `<line x1="24" y1="0" x2="42" y2="0" stroke="${INK}" stroke-width="5" stroke-linecap="round"/><g class="gt-a">${wheels([-19, 7])}
  <rect class="gt-body" x="-26" y="-17" width="52" height="34" rx="10" ${K}/><rect x="-19" y="-11" width="38" height="22" rx="7" fill="#FFF3D6" stroke="${INK}" stroke-width="2.5"/></g>
  <circle class="gt-hitc" r="34"/><g class="gt-seat" data-hit="rider" data-w="${i}"></g>`;
const HANDCAR = `<g class="gt-a">${wheels([-16, 4])}<rect x="-21" y="-15" width="42" height="30" rx="8" fill="#F5902A" ${K}/><rect x="-3" y="-19" width="6" height="38" rx="3" fill="#5B4A40" stroke="${INK}" stroke-width="2"/>
  <g class="gt-up"><use href="#m-piyo" x="-23" y="-31" width="46" height="46"/></g></g><circle class="gt-hitc" r="36"/>`;
const AUTO = `<g class="gt-a"><rect x="-17" y="-16" width="10" height="6" rx="2" fill="${INK}"/><rect x="-17" y="10" width="10" height="6" rx="2" fill="${INK}"/><rect x="8" y="-16" width="10" height="6" rx="2" fill="${INK}"/><rect x="8" y="10" width="10" height="6" rx="2" fill="${INK}"/>
  <rect class="gt-autob" x="-25" y="-13" width="50" height="26" rx="10" ${K}/><rect x="-14" y="-10" width="22" height="20" rx="6" fill="#fff" opacity=".55" stroke="${INK}" stroke-width="2.5"/>
  <rect x="10" y="-9" width="6" height="18" rx="3" fill="#BFE8FF" stroke="${INK}" stroke-width="2"/><circle cx="23" cy="-7" r="3" fill="#FFF2A8" stroke="${INK}" stroke-width="1.5"/><circle cx="23" cy="7" r="3" fill="#FFF2A8" stroke="${INK}" stroke-width="1.5"/></g><circle class="gt-hitc" r="34"/>`;
const TREE = (g2) => `<ellipse cx="0" cy="1" rx="22" ry="6" fill="${INK}" opacity=".16"/><path d="M-6 0L-4 -30H4L6 0Z" fill="#A9733F" ${K}/>
  <path d="M-27 -42a16 16 0 0 1 11 -25a20 20 0 0 1 34 0a16 16 0 0 1 10 26a18 18 0 0 1 -26 14a18 18 0 0 1 -29 -15Z" fill="${g2 ? '#4FA63E' : '#5DB548'}" ${K}/>
  <circle cx="-10" cy="-50" r="5" fill="#E8473B" stroke="${INK}" stroke-width="2"/><circle cx="12" cy="-60" r="5" fill="#E8473B" stroke="${INK}" stroke-width="2"/><circle cx="6" cy="-38" r="5" fill="#E8473B" stroke="${INK}" stroke-width="2"/>`;
const MILL = `<ellipse cx="0" cy="1" rx="26" ry="6" fill="${INK}" opacity=".16"/><path d="M-20 0L-12 -70H12L20 0Z" fill="#FFF6E0" ${K}/><path d="M-7 0V-16a7 7 0 0 1 14 0V0Z" fill="#A9733F" ${K}/>
  <circle cx="0" cy="-42" r="6" fill="#BFE8FF" stroke="${INK}" stroke-width="2.5"/><path d="M-16 -70Q0 -98 16 -70Z" fill="#E8473B" ${K}/>
  <g transform="translate(0 -76)"><g class="gt-blades">${[0, 90, 180, 270].map((a) => `<path transform="rotate(${a})" d="M0 0L7 -9V-44H-7V-9Z" fill="#fff" ${K}/>`).join('')}<circle r="6" fill="#F7C531" ${K}/></g></g>`;
const COW = `<ellipse cx="0" cy="1" rx="30" ry="6" fill="${INK}" opacity=".16"/>${[-20, -10, 8, 18].map((x) => `<rect x="${x}" y="-15" width="7" height="15" rx="3" fill="#fff" stroke="${INK}" stroke-width="2.5"/>`).join('')}
  <path d="M28 -32q10 3 8 16" fill="none" ${K}/><rect x="-26" y="-41" width="55" height="30" rx="14" fill="#fff" ${K}/><path d="M-2 -40q9 7 3 15q-10 3 -13 -6q0 -6 10 -9Z" fill="${INK}"/><circle cx="17" cy="-22" r="6" fill="${INK}"/>
  <path d="M-40 -52l-4 -7M-22 -52l4 -7" fill="none" ${K}/><ellipse cx="-31" cy="-42" rx="13" ry="12" fill="#fff" ${K}/><ellipse cx="-34" cy="-35" rx="10" ry="7" fill="#F7B8C8" ${K}/>
  <circle cx="-37" cy="-35" r="1.6" fill="${INK}"/><circle cx="-31" cy="-35" r="1.6" fill="${INK}"/><circle cx="-36" cy="-46" r="2.2" fill="${INK}"/><circle cx="-27" cy="-46" r="2.2" fill="${INK}"/><circle cx="-23" cy="-27" r="4" fill="#F7C531" stroke="${INK}" stroke-width="2"/>`;
const SHEEP = `<ellipse cx="0" cy="1" rx="26" ry="6" fill="${INK}" opacity=".16"/><rect x="-13" y="-13" width="6" height="13" rx="3" fill="#5B4636" stroke="${INK}" stroke-width="2"/><rect x="6" y="-13" width="6" height="13" rx="3" fill="#5B4636" stroke="${INK}" stroke-width="2"/>
  <path d="M-22 -14a9 9 0 0 1 -2 -16a10 10 0 0 1 14 -10a11 11 0 0 1 18 0a10 10 0 0 1 12 12a9 9 0 0 1 -4 16a10 10 0 0 1 -14 4a11 11 0 0 1 -16 0a9 9 0 0 1 -6 -6Z" fill="#fff" ${K}/>
  <ellipse cx="24" cy="-28" rx="10" ry="11" fill="#5B4636" ${K}/><circle cx="21" cy="-30" r="2.4" fill="#fff"/><circle cx="28" cy="-30" r="2.4" fill="#fff"/><path d="M15 -36l-6 -3M33 -36l6 -3" fill="none" ${K}/>`;
const SIGNAL = `<rect x="-10" y="-7" width="20" height="8" rx="3" fill="#8C7B6E" ${K}/><rect x="-3" y="-52" width="6" height="46" fill="#fff" ${K}/><rect x="-14" y="-94" width="28" height="46" rx="11" fill="#4A3A30" ${K}/>
  <circle class="gt-lr" cx="0" cy="-82" r="8" stroke="${INK}" stroke-width="2"/><circle class="gt-lg" cx="0" cy="-61" r="8" stroke="${INK}" stroke-width="2"/>`;
const HOUSE = `<rect x="-28" y="-34" width="56" height="34" rx="4" fill="#FFF6E0" ${K}/><path d="M-37 -33L0 -62L37 -33Z" fill="#E8473B" ${K}/><rect x="-8" y="-21" width="16" height="21" rx="3" fill="#A9733F" ${K}/>
  <rect class="gt-win" x="-23" y="-26" width="10" height="11" rx="2" stroke="${INK}" stroke-width="2"/><rect class="gt-win" x="13" y="-26" width="10" height="11" rx="2" stroke="${INK}" stroke-width="2"/>
  <circle cx="0" cy="-43" r="7" fill="#fff" stroke="${INK}" stroke-width="2"/><path d="M0 -47v4h3" fill="none" stroke="${INK}" stroke-width="2" stroke-linecap="round"/><circle cx="0" cy="-66" r="5" fill="#F7C531" stroke="${INK}" stroke-width="2.5"/>`;
const FISH = `<path d="M-11 0l-10 -8v16Z" fill="#F5902A" ${K}/><path d="M-13 0q11 -13 25 0q-14 13 -25 0Z" fill="#F5902A" ${K}/><circle cx="5" cy="-2" r="2" fill="${INK}"/>`;
const CLOUD = `<path d="M-30 9a12 12 0 0 1 1 -23a17 17 0 0 1 31 -6a13 13 0 0 1 21 12a9 9 0 0 1 -3 17Z" fill="#fff" ${K}/>`;
const SUN = `<g class="gt-sun"><g class="gt-rays">${[0, 45, 90, 135, 180, 225, 270, 315].map((a) => `<path transform="rotate(${a})" d="M0 -27V-35" fill="none" stroke="${INK}" stroke-width="4" stroke-linecap="round"/>`).join('')}</g>
  <circle r="21" class="gt-sunc" ${K}/><circle cx="-7" cy="-3" r="2.4" fill="${INK}"/><circle cx="7" cy="-3" r="2.4" fill="${INK}"/><path d="M-7 6q7 6 14 0" fill="none" ${K}/></g>
  <g class="gt-moon"><path d="M9 -22a23 23 0 1 0 12 32a18 18 0 0 1 -12 -32Z" fill="#FFE98A" ${K}/><path d="M-9 -2q3 3 6 0" fill="none" ${K}/><path d="M-6 9q4 3 8 0" fill="none" ${K}/></g>`;
const HAND = `<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M18 44q-8 -8 -10 -16q-1 -5 4 -4l4 5V8q0 -4 4 -4t4 4v12q1 -3 4 -2t3 4q1 -3 4 -2t3 4q1 -2 3.5 -1t2.5 4v10q0 8 -6 12Z" fill="#fff" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/></svg>`;

/* ---------- 下の えボタン（字を読まなくても わかるように） ---------- */
const miniWagon = `<circle cx="16" cy="38" r="5" fill="#FFF6E0" stroke="${INK}" stroke-width="3"/><circle cx="32" cy="38" r="5" fill="#FFF6E0" stroke="${INK}" stroke-width="3"/><rect class="gt-mini" x="7" y="18" width="34" height="17" rx="6" ${K}/>`;
const badge = (plus) => `<circle cx="37" cy="12" r="10" fill="${plus ? '#5DB548' : '#EE6FA6'}" ${K}/><path d="M32 12h10${plus ? 'M37 7v10' : ''}" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round"/>`;
const BAR = `<div class="gt-bar">
  <button class="gt-btn gt-yellow" data-act="toot" aria-label="きてきを ならす"><svg viewBox="0 0 48 48"><rect x="24" y="15" width="20" height="10" rx="3" fill="#fff" ${K}/><circle cx="19" cy="28" r="13" fill="#fff" ${K}/><circle cx="19" cy="28" r="5" fill="#45A3E6" ${K}/><path d="M8 8l-4 -4M17 5V1M27 7l3 -4" fill="none" ${K}/></svg></button>
  <button class="gt-btn" data-act="color" aria-label="いろを かえる"><svg viewBox="0 0 48 48"><path d="M40 6L22 26" fill="none" stroke="${INK}" stroke-width="8" stroke-linecap="round"/><path d="M40 6L22 26" fill="none" stroke="#C98E4E" stroke-width="3.5" stroke-linecap="round"/><path class="gt-dot" d="M22 23q8 2 6 9q-3 9 -16 10q-7 0 -6 -5q7 -1 7 -8q2 -7 9 -6Z" ${K}/></svg></button>
  <button class="gt-btn" data-act="more" aria-label="くるまを ふやす"><svg viewBox="0 0 48 48">${miniWagon}${badge(true)}</svg></button>
  <button class="gt-btn" data-act="less" aria-label="くるまを へらす"><svg viewBox="0 0 48 48">${miniWagon}${badge(false)}</svg></button>
  <button class="gt-btn" data-act="sky" aria-label="ひると よるを かえる"><svg viewBox="0 0 48 48"><path d="M17 3v4M5 7l3 3M3 19h4M29 7l-3 3" fill="none" ${K}/><circle cx="17" cy="19" r="9" fill="#F7C531" ${K}/><path d="M36 20a13 13 0 1 0 8 19a10 10 0 0 1 -8 -19Z" fill="#9061CF" ${K}/></svg></button>
</div>`;

/* ================= あそびの本体 ================= */
function start(stage) {
  awake = false;
  const colors = !S.me || unlocked('play_colors') ? [...BASE, ...MORE] : BASE;
  // つづけて遊んでも変わらないもの（画面を回して 作りなおしても のこる）
  const st = { ci: 0, wagons: 2, phase: 0, red: false, laps: 0, seats: [-1, -1, -1, -1, -1, -1], where: ['plat', 'plat', 'plat', 'away', 'away'], flowers: [], taps: 0 };
  [[.07, .1], [.94, .16], [.5, .5], [.3, .62], [.73, .7], [.1, .93], [.9, .96], [.62, .3]].forEach(([fx, fy], i) => st.flowers.push({ fx, fy, k: FLOWERS[i % FLOWERS.length], big: 0 }));

  const root = document.createElement('div'); root.className = 'g-train gt-day';
  root.innerHTML = `<svg class="gt-svg" preserveAspectRatio="none" role="img" aria-label="でんしゃの せんろ"></svg>${BAR}<div class="gt-hint"><i>${HAND}</i><b>せんろを さわってね</b></div>`;
  stage.textContent = ''; stage.appendChild(root);
  const svg = root.firstElementChild, hint = root.querySelector('.gt-hint'), hintB = hint.lastElementChild;
  const q = (s) => svg.querySelector(s), qa = (s) => [...svg.querySelectorAll(s)];

  let G = null, px = null, py = null, T = 0, dirty = 0, dead = false;
  let pos = 0, v = 0, goal = null, pause = 0, lastCell = 0, wasIn = false, chug = 0, lastChug = 0, waitT = 0, dragCell = -1;
  let gate = 1, wasClosed = false, dings = 0, dingT = 0, crossHold = 0, sigAuto = 0;
  let millW = 0.5, millA = 0, rainbowT = 0, nextSurprise = 12, surpriseN = 0, phaseT = 70, hinted = true;
  const car = { c: 0, mode: 'home', ang: 0, col: 0, on: false };
  const hand = { on: false, d: 0, v: 0, left: 0 };
  const jobs = [], flights = [], fliers = [], puffs = [], clouds = [], drags = new Map(), carPos = [];
  let E = {};           // よく使う絵の部品
  const pt = { x: 0, y: 0 }, pa = { x: 0, y: 0 }, pb = { x: 0, y: 0 };
  const after = (sec, fn) => jobs.push({ t: T + sec, fn });
  const calm = () => reduceMotion();

  /* ---------- 線路の かたちと、その上の 場所 ---------- */
  const P = (d, o) => { const f = mod(d, G.L) / G.step, i = Math.floor(f) % G.n, j = (i + 1) % G.n, t = f - Math.floor(f); o.x = px[i] + (px[j] - px[i]) * t; o.y = py[i] + (py[j] - py[i]) * t; return o; };
  const ang = (d) => { P(d - G.u * 0.3, pa); P(d + G.u * 0.3, pb); return Math.atan2(pb.y - pa.y, pb.x - pa.x); };
  /** 線路の上の点と、すすむ向き(t)・うちがわの向き(n) */
  const A = (d) => { const o = P(d, {}); o.a = ang(d); o.tx = Math.cos(o.a); o.ty = Math.sin(o.a); o.nx = -o.ty; o.ny = o.tx; return o; };
  const sd = (a, b) => { const x = mod(a - b, G.L); return x > G.L / 2 ? x - G.L : x; };
  const nearest = (x, y) => { let best = 1e9, bi = 0; for (let i = 0; i < G.n; i++) { const dx = px[i] - x, dy = py[i] - y, q2 = dx * dx + dy * dy; if (q2 < best) { best = q2; bi = i; } } return { d: bi * G.step, dist: Math.sqrt(best) }; };
  const sub = (d0, d1) => { let s = ''; const n = Math.max(2, Math.ceil((d1 - d0) / 6)); for (let i = 0; i <= n; i++) { P(d0 + (d1 - d0) * i / n, pt); s += (i ? 'L' : 'M') + r1(pt.x) + ' ' + r1(pt.y); } return s; };
  const inTunnel = (d) => Math.abs(sd(d, G.tunD)) < G.tunHalf - G.u * 0.25;

  function measure() {
    const W = Math.max(240, Math.round(root.clientWidth)), H = Math.max(240, Math.round(root.clientHeight));
    const bar = (root.querySelector('.gt-bar').offsetHeight || 84) + 6, sky = clamp(H * 0.15, 58, 124);
    const aw = W, ah = Math.max(160, H - sky - bar), land = aw >= ah;
    const u = clamp(Math.min(Math.min(aw, ah) / 9.2, Math.max(aw, ah) / 12.5), 18, 72), m = 1.05 * u;
    // よこ長のときは、トンネルの山が 右はしで 切れないように、右を すこし あける
    let w = aw - 2 * m, h = ah - 2 * m; if (land) w = Math.min(aw - 2.6 * u, 21 * u); else h = Math.min(h, 21 * u);
    const x0 = (W - w) / 2 - (land ? .25 * u : 0), y0 = sky + (ah - h) / 2, x1 = x0 + w, y1 = y0 + h;
    const r = Math.min(clamp(Math.min(w, h) * 0.25, 2.2 * u, 2.5 * u), Math.min(w, h) / 2 - 1);
    const lt = w - 2 * r, ls = h - 2 * r, arc = Math.PI * r / 2;
    const side = { T: 0, R: lt + arc, B: lt + ls + 2 * arc, L: 2 * lt + ls + 3 * arc }, len = { T: lt, R: ls, B: lt, L: ls };
    const on = (s, t) => side[s] + len[s] * t;
    const g = { W, H, sky, bar, u, s: u / 50, land, x0, y0, x1, y1, w, h, r, gap: 1.3 * u };
    g.d = `M${r1(x0 + r)} ${r1(y0)}H${r1(x1 - r)}A${r1(r)} ${r1(r)} 0 0 1 ${r1(x1)} ${r1(y0 + r)}V${r1(y1 - r)}A${r1(r)} ${r1(r)} 0 0 1 ${r1(x1 - r)} ${r1(y1)}H${r1(x0 + r)}A${r1(r)} ${r1(r)} 0 0 1 ${r1(x0)} ${r1(y1 - r)}V${r1(y0 + r)}A${r1(r)} ${r1(r)} 0 0 1 ${r1(x0 + r)} ${r1(y0)}Z`;
    if (land) { g.stationD = on('T', .5); g.statLen = lt; g.tunD = on('R', .5); g.tunHalf = ls / 2 + arc * .45; g.pondD = on('B', .27); g.crossD = on('B', .82); g.sigD = on('L', .5); }
    else { g.stationD = on('R', .5); g.statLen = ls; g.tunD = on('T', .5); g.tunHalf = lt / 2 + arc * .45; g.pondD = on('L', .25); g.crossD = on('L', .74); g.sigD = on('B', .5); }
    g.sigStop = g.sigD - 1.0 * u;
    g.inner = land ? { x: x0 + 1.6 * u, y: y0 + 2.2 * u, w: w - 3.8 * u, h: h - 4.3 * u } : { x: x0 + 2.1 * u, y: y0 + 1.9 * u, w: w - 4.1 * u, h: h - 3.4 * u };
    return g;
  }

  /* ---------- 場面を つくる（画面の大きさが 変わるたびに 作りなおす） ---------- */
  function build() {
    while (flights.length) { const f = flights.pop(); f.el.remove(); f.done(); }
    for (const f of fliers) f.el.remove(); fliers.length = 0; hand.on = false; drags.clear(); goal = null;
    const old = G, g = G = measure(), u = g.u, s = r1(g.s * 100) / 100;
    svg.setAttribute('viewBox', `0 0 ${g.W} ${g.H}`); g.hintW = hinted ? hintB.offsetWidth : 0; root.style.setProperty('--gt-u', `${r1(u)}px`);
    svg.innerHTML = `<path d="${g.d}" fill="none"/>`;
    const rail = svg.firstElementChild; g.L = rail.getTotalLength(); g.n = Math.ceil(g.L / 3); g.step = g.L / g.n;
    px = new Float32Array(g.n); py = new Float32Array(g.n);
    for (let i = 0; i < g.n; i++) { const p = rail.getPointAtLength(i * g.step); px[i] = p.x; py[i] = p.y; }
    const { W, H, sky, land } = g, at2 = (x, y, sc = s) => `transform="translate(${r1(x)} ${r1(y)}) scale(${sc})"`;
    const hitc = (r, cy = 0) => `<circle class="gt-hitc" cx="0" cy="${r1(cy)}" r="${r1(Math.max(r, 33))}"/>`;
    const thing = (hit, x, y, body, hr, hcy, extra = '') => ({ y, html: `<g data-hit="${hit}" ${extra} transform="translate(${r1(x)} ${r1(y)})"><g transform="scale(${s})"><g class="gt-a">${body}</g></g>${hitc(hr * u, hcy * u)}</g>` });

    // そら
    const ss = clamp(sky / 105, .62, 1.1);
    let h = `<rect class="gt-skyc" x="0" y="0" width="${W}" height="${sky + 20}"/>`;
    h += `<g class="gt-stars">${[[.08, .3], [.24, .62], [.4, .22], [.55, .55], [.7, .2], [.86, .5], [.96, .18]].map(([fx, fy], i) => `<g data-hit="star" data-n="${i}" transform="translate(${r1(W * fx)} ${r1(sky * fy)})"><g class="gt-a"><use href="#s-star" x="-13" y="-13" width="26" height="26"/></g>${hitc(30)}</g>`).join('')}</g>`;
    h += `<g class="gt-bow" data-hit="rainbow"><use href="#rainbow-arc" x="${r1(W / 2 - sky * 1.7)}" y="${r1(sky * 0.12)}" width="${r1(sky * 3.4)}" height="${r1(sky * 1.7)}"/></g>`;
    h += `<g data-hit="sun" transform="translate(${r1(land ? W * .1 : W * .16)} ${r1(sky * .5)})"><g transform="scale(${r1(ss * 100) / 100})"><g class="gt-a">${SUN}</g></g>${hitc(36)}</g>`;
    h += [[.14, .26, .2], [.52, .3, .26], [.88, .24, .2]].map(([fx, fy, fr]) => `<ellipse cx="${r1(W * fx)}" cy="${sky + 6}" rx="${r1(W * fr)}" ry="${r1(sky * fy)}" fill="#8CCB72" ${K}/>`).join('');
    h += `<g id="gt-clouds">${[0, 1, 2].map((i) => `<g data-hit="cloud" data-n="${i}"><g transform="scale(${r1(ss * (i === 1 ? 1.15 : .95) * 100) / 100})"><g class="gt-a">${CLOUD}</g></g>${hitc(36)}</g>`).join('')}</g>`;
    // じめん
    h += `<path d="M-6 ${sky}Q${r1(W / 4)} ${sky - 9} ${r1(W / 2)} ${sky}T${W + 6} ${sky}V${H + 6}H-6Z" fill="#A5DC6C" ${K}/>`;
    h += [[.2, .2, 1.6], [.7, .34, 2.2], [.4, .72, 2], [.85, .85, 1.5], [.12, .6, 1.3]].map(([fx, fy, fr]) => `<ellipse cx="${r1(W * fx)}" cy="${r1(sky + (H - sky) * fy)}" rx="${r1(fr * u)}" ry="${r1(fr * u * .42)}" fill="#B9E685"/>`).join('');
    h += [[.33, .12], [.82, .1], [.58, .44], [.2, .42], [.47, .9], [.93, .62], [.05, .78], [.68, .82]].map(([fx, fy]) => `<path transform="translate(${r1(W * fx)} ${r1(sky + (H - sky) * fy)})" d="M-7 0l-3 -8M0 0v-11M7 0l3 -8" fill="none" stroke="#6DB44F" stroke-width="3" stroke-linecap="round"/>`).join('');
    h += '<g id="gt-flowers"></g>';
    // いけ・みち
    const pn = A(g.pondD), pc = { x: pn.x + pn.nx * .45 * u, y: pn.y + pn.ny * .45 * u };
    g.fish = { x: pc.x + pn.nx * .85 * u - pn.tx * .5 * u, y: pc.y + pn.ny * .85 * u - pn.ty * .5 * u };
    const lily = { x: pc.x + pn.nx * .8 * u + pn.tx * .62 * u, y: pc.y + pn.ny * .8 * u + pn.ty * .62 * u };
    h += `<g data-hit="pond"><ellipse transform="translate(${r1(pc.x)} ${r1(pc.y)}) rotate(${r1(pn.a * DEG)})" rx="${r1(1.5 * u)}" ry="${r1(1.42 * u)}" fill="#8FD3F4" ${K}/>
      <path transform="translate(${r1(g.fish.x)} ${r1(g.fish.y)}) scale(${s})" d="M-16 12q8 -6 16 0t16 0M-30 -14q6 -5 12 0" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" opacity=".8"/>
      <g ${at2(lily.x, lily.y)}><path d="M0 0L12 -6A13 13 0 1 0 13 4Z" fill="#5DB548" ${K}/><circle cx="-3" cy="-1" r="4" fill="#EE6FA6" stroke="${INK}" stroke-width="2"/></g></g>`;
    const cr = g.cr = A(g.crossD), out = Math.max(g.x0, H - g.y1, 2 * u) + 1.4 * u; g.carOff = -(out + .2 * u); g.carHome = 1.5 * u;
    const road = `M${r1(cr.x - cr.nx * (out + u))} ${r1(cr.y - cr.ny * (out + u))}L${r1(cr.x + cr.nx * 2.05 * u)} ${r1(cr.y + cr.ny * 2.05 * u)}`;
    h += `<path d="${road}" fill="none" stroke="${INK}" stroke-width="${r1(1.05 * u + 6)}" stroke-linecap="round"/><path d="${road}" fill="none" stroke="#DCCDB4" stroke-width="${r1(1.05 * u)}" stroke-linecap="round"/><path d="${road}" fill="none" stroke="#fff" stroke-width="3" stroke-dasharray="${r1(.22 * u)} ${r1(.3 * u)}"/>`;
    // せんろ（はしの上は 木の いた）
    const bw = .92 * u, br = sub(g.pondD - 1.8 * u, g.pondD + 1.8 * u), st1 = (c, wd, more = '') => `<path d="${g.d}" fill="none" stroke="${c}" stroke-width="${r1(wd)}" ${more}/>`;
    h += st1(INK, bw + 6) + st1('#E5CFA4', bw);
    h += `<path d="${br}" fill="none" stroke="${INK}" stroke-width="${r1(1.34 * u + 6)}"/><path d="${br}" fill="none" stroke="#E8473B" stroke-width="${r1(1.34 * u)}"/><path d="${br}" fill="none" stroke="#C98E4E" stroke-width="${r1(1.34 * u - 9)}"/>`;
    h += st1('#A9733F', .7 * u, `stroke-dasharray="${r1(.15 * u)} ${r1(.3 * u)}"`) + st1(INK, .44 * u) + st1('#D9C8AE', .44 * u - 7, 'opacity=".96"') + st1('#A9733F', .44 * u - 7, `stroke-dasharray="${r1(.15 * u)} ${r1(.3 * u)}" opacity=".85"`);
    // えき
    const sn = A(g.stationD), pl = Math.min(g.statLen * .97, 6.6 * u), pcx = sn.x + sn.nx * 1.3 * u, pcy = sn.y + sn.ny * 1.3 * u;
    g.platHalf = pl / 2; g.slot = FRIENDS.map((_, i) => { const k = -pl / 2 + 1.8 * u + (pl - 2.3 * u) * i / 4; return { x: pcx + sn.tx * k, y: pcy + sn.ty * k - .12 * u }; });
    h += `<g transform="translate(${r1(pcx)} ${r1(pcy)}) rotate(${r1(sn.a * DEG)})"><rect x="${r1(-pl / 2)}" y="${r1(-.5 * u)}" width="${r1(pl)}" height="${r1(u)}" rx="${r1(.22 * u)}" fill="#F2DDB4" ${K}/><path d="M${r1(-pl / 2 + .3 * u)} ${r1(-.32 * u)}H${r1(pl / 2 - .3 * u)}" stroke="#F7C531" stroke-width="5" stroke-dasharray="${r1(.3 * u)} ${r1(.2 * u)}" stroke-linecap="round"/></g>`;
    const props = [];
    const hk = -pl / 2 + .72 * u; g.house = { x: pcx + sn.tx * hk, y: pcy + sn.ty * hk + .6 * u };
    props.push(thing('house', g.house.x, g.house.y, HOUSE, .7, -.6));
    FRIENDS.forEach((n, i) => props.push({ y: g.slot[i].y + .4 * u, html: `<g data-hit="friend" data-f="${i}" transform="translate(${r1(g.slot[i].x)} ${r1(g.slot[i].y)})"><g class="gt-a"><use href="#m-${n}" x="${r1(-.5 * u)}" y="${r1(-.5 * u)}" width="${r1(u)}" height="${r1(u)}"/></g>${hitc(.56 * u)}</g>` }));
    // しんごう・ふうしゃ・どうぶつ・木
    const sg = A(g.sigD), I = g.inner, ip = (fx, fy) => [I.x + I.w * fx, I.y + I.h * fy];
    props.push(thing('signal', land ? sg.x + 1.0 * u : sg.x, land ? sg.y + .95 * u : sg.y - .72 * u, SIGNAL, .68, -1.15, 'class="gt-sig"'));
    const lay = land ? { mill: [.36, 1], cow: [.56, .82], sheep: [.8, .98], trees: [[.03, .5], [.68, .52], [.97, .78]] } : { mill: [.3, .3], cow: [.58, .5], sheep: [.62, .78], trees: [[.86, .2], [.14, .63], [.22, .98]] };
    props.push(thing('mill', ...ip(...lay.mill), MILL, .8, -1.3)); props.push(thing('cow', ...ip(...lay.cow), COW, .75, -.55)); props.push(thing('sheep', ...ip(...lay.sheep), SHEEP, .7, -.5));
    lay.trees.forEach((t, i) => props.push(thing('tree', ...ip(...t), TREE(i === 1), .72, -.95, `data-n="${i}"`)));
    // ふみきり
    const gA = { x: cr.x + cr.nx * .82 * u - cr.tx * .58 * u, y: cr.y + cr.ny * .82 * u - cr.ty * .58 * u }, gB = { x: cr.x - cr.nx * .82 * u + cr.tx * .58 * u, y: cr.y - cr.ny * .82 * u + cr.ty * .58 * u };
    const barArt = `<rect x="0" y="-4.5" width="58" height="9" rx="4.5" fill="#F7C531" ${K}/><path d="M14 -4v8M28 -4v8M42 -4v8" stroke="${INK}" stroke-width="5"/>`;
    const gateG = (p, id, lamp) => `<g transform="translate(${r1(p.x)} ${r1(p.y)})"><g id="${id}"><g transform="scale(${s})">${barArt}</g></g><circle class="gt-lamp ${lamp}" r="${r1(.17 * u)}" stroke="${INK}" stroke-width="3"/></g>`;
    props.push({ y: -1, html: `<g data-hit="cross" class="gt-cross">${gateG(gA, 'gt-ga', 'a')}${gateG(gB, 'gt-gb', 'b')}<circle class="gt-hitc" cx="${r1(cr.x + cr.nx * .95 * u)}" cy="${r1(cr.y + cr.ny * .95 * u)}" r="${r1(Math.max(.62 * u, 33))}"/><circle class="gt-hitc" cx="${r1(cr.x - cr.nx * .95 * u)}" cy="${r1(cr.y - cr.ny * .95 * u)}" r="${r1(Math.max(.62 * u, 33))}"/></g>` });
    props.sort((a, b) => a.y - b.y);
    h += `<g id="gt-auto" data-hit="auto">${AUTO}</g><g id="gt-fishg" transform="translate(${r1(g.fish.x)} ${r1(g.fish.y)}) scale(${s})"><g class="gt-fish">${FISH}</g></g>` + props.map((p) => p.html).join('');
    // でんしゃ
    h += `<g id="gt-hand" data-hit="hand" style="display:none">${HANDCAR}</g>`;
    for (let i = 5; i >= 1; i--) h += `<g class="gt-car" id="gt-c${i}" data-hit="car" data-c="${i}">${WAGON(i)}</g>`;
    h += `<g class="gt-car" id="gt-c0" data-hit="car" data-c="0">${LOCO}</g><g id="gt-puffs">${'<circle class="gt-puff" r="0"/>'.repeat(10)}</g>`;
    // トンネルの やま
    const hc = g.hc = A(g.tunD), hs = sub(g.tunD - (g.tunHalf - 1.35 * u), g.tunD + (g.tunHalf - 1.35 * u));
    const mouth = (d) => { const m = P(d, {}); return `<circle cx="${r1(m.x)}" cy="${r1(m.y)}" r="${r1(.68 * u)}" fill="${INK}"/><circle cx="${r1(m.x)}" cy="${r1(m.y)}" r="${r1(.68 * u - 3)}" fill="#CFC4B6"/><circle cx="${r1(m.x)}" cy="${r1(m.y)}" r="${r1(.46 * u)}" fill="#2A1D15" stroke="${INK}" stroke-width="3"/>`; };
    h += `<g data-hit="hill"><path d="${hs}" fill="none" stroke="${INK}" stroke-width="${r1(2.6 * u + 6)}" stroke-linecap="round" stroke-linejoin="round"/><path d="${hs}" fill="none" stroke="#6FC054" stroke-width="${r1(2.6 * u)}" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="${hs}" fill="none" stroke="#86D267" stroke-width="${r1(1.3 * u)}" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="${r1(.5 * u)} ${r1(1.1 * u)}"/>
      ${mouth(g.tunD - g.tunHalf + .7 * u)}${mouth(g.tunD + g.tunHalf - .7 * u)}
      <g ${at2(hc.x - hc.tx * 1.0 * u, hc.y - hc.ty * 1.0 * u + .45 * u, r1(s * 72) / 100)}>${TREE(true)}</g><use href="#s-flower" x="${r1(hc.x + hc.tx * .95 * u - .3 * u)}" y="${r1(hc.y + hc.ty * .95 * u - .3 * u)}" width="${r1(.6 * u)}" height="${r1(.6 * u)}"/>
      <g transform="translate(${r1(hc.x)} ${r1(hc.y)})"><g class="gt-owl"><use href="#m-ho" x="${r1(-.7 * u)}" y="${r1(-.95 * u)}" width="${r1(1.4 * u)}" height="${r1(1.4 * u)}"/></g></g></g>`;
    // くらさ・あかり・とぶもの
    h += `<rect class="gt-dusk" x="0" y="0" width="${W}" height="${H}"/><rect class="gt-dark" x="0" y="0" width="${W}" height="${H}"/>`;
    h += `<g class="gt-lights"><g id="gt-beam"><path d="M31 0L112 -36Q128 0 112 36Z" fill="#FFF2A8" opacity=".5"/><circle cx="31" cy="0" r="7" fill="#FFF7C8"/></g>
      <circle cx="${r1(g.house.x - 18 * g.s)}" cy="${r1(g.house.y - 20 * g.s)}" r="${r1(.2 * u)}" fill="#FFE27A" opacity=".85"/><circle cx="${r1(g.house.x + 18 * g.s)}" cy="${r1(g.house.y - 20 * g.s)}" r="${r1(.2 * u)}" fill="#FFE27A" opacity=".85"/>
      ${[[.2, .25], [.75, .2], [.5, .55], [.15, .7], [.85, .6], [.38, .88], [.65, .8]].map(([fx, fy], i) => `<g transform="translate(${r1(W * fx)} ${r1(sky + (H - sky - g.bar) * fy)})"><g class="gt-ff" style="animation-delay:${-i * 1.3}s;animation-duration:${5 + i % 3}s"><circle r="${r1(.2 * u)}" fill="#E9FF8A" opacity=".35"/><circle r="${r1(.08 * u)}" fill="#F6FFC4"/></g></g>`).join('')}</g>`;
    h += '<g id="gt-fly"></g><g id="gt-fx"></g>';
    svg.innerHTML = h;

    E = { cars: [0, 1, 2, 3, 4, 5].map((i) => q(`#gt-c${i}`)), seats: [null, 1, 2, 3, 4, 5].map((i) => (i ? q(`#gt-c${i} .gt-seat`) : null)), puffs: qa('.gt-puff'), beam: q('#gt-beam'), ga: q('#gt-ga'), gb: q('#gt-gb'), cross: q('.gt-cross'),
      auto: q('#gt-auto'), hand: q('#gt-hand'), blades: q('.gt-blades'), clouds: qa('[data-hit="cloud"]'), flowers: q('#gt-flowers'), fly: q('#gt-fly'), fx: q('#gt-fx'), friends: qa('[data-hit="friend"]'), sig: q('.gt-sig'), fish: q('.gt-fish'), owl: q('.gt-owl'), bow: q('.gt-bow') };
    puffs.length = 0; for (let i = 0; i < 10; i++) puffs.push({ life: 0 });
    if (!clouds.length) [.3, .62, .9].forEach((f, i) => clouds.push({ f, y: [.34, .58, .3][i], v: [.006, .004, .008][i] }));
    pos = old ? pos / old.L * g.L : g.stationD - 3 * u; v = old ? v : 0;
    lastCell = Math.floor((pos - g.stationD) / g.L); wasIn = inTunnel(pos); car.c = g.carHome; car.mode = 'home'; car.ang = Math.atan2(-cr.ny, -cr.nx);
    st.flowers.forEach(drawFlower); paint(); wagonSync(); FRIENDS.forEach((_, i) => { friendSync(i); }); for (let w = 1; w <= 5; w++) seatSync(w); sigSync(); bowSync(); gateDraw(); autoDraw(); placeHint();
  }

  /* ---------- 状態を 絵に うつす ---------- */
  const paint = () => { E.cars.forEach((c, i) => c.style.setProperty('--c', colors[(st.ci + i) % colors.length])); root.style.setProperty('--gt-next', colors[(st.ci + 1) % colors.length]); root.style.setProperty('--gt-now', colors[st.ci]); E.auto.style.setProperty('--c', CAR_COLS[car.col % CAR_COLS.length]); };
  const wagonSync = () => { E.cars.forEach((c, i) => { c.style.display = i <= st.wagons ? '' : 'none'; }); root.querySelector('[data-act="more"]').classList.toggle('gt-dim', st.wagons >= 5); root.querySelector('[data-act="less"]').classList.toggle('gt-dim', st.wagons <= 1); };
  const friendSync = (i) => { E.friends.find((f) => +f.dataset.f === i).style.display = st.where[i] === 'plat' ? '' : 'none'; };
  const seatSync = (w) => { const f = st.seats[w]; E.seats[w].innerHTML = f >= 0 && st.where[f] === 'ride' ? `<g class="gt-a"><use href="#m-${FRIENDS[f]}" x="-27" y="-34" width="54" height="54"/></g><circle class="gt-hitc" r="27"/>` : ''; };
  const sigSync = () => { E.sig.classList.toggle('red', st.red); };
  const bowSync = () => { E.bow.classList.toggle('on', rainbowT > T); };
  const gateDraw = () => { const a = G.cr.a * DEG; E.ga.setAttribute('transform', `rotate(${r1(a + gate * 82)})`); E.gb.setAttribute('transform', `rotate(${r1(a + 180 + gate * 82)})`); };
  const autoDraw = () => { const c = G.cr; E.auto.setAttribute('transform', `translate(${r1(c.x + c.nx * car.c)} ${r1(c.y + c.ny * car.c)}) rotate(${r1(car.ang * DEG)}) scale(${r1(G.s * 100) / 100})`); };
  function drawFlower(f) {
    const z = G.u * (f.big ? .95 : .66), x = f.fx * G.W, y = G.sky + f.fy * (G.H - G.sky);
    const el = document.createElementNS(NS, 'g'); el.setAttribute('transform', `translate(${r1(x)} ${r1(y)})`);
    el.innerHTML = `<g class="gt-a gt-pop"><use href="#s-${f.k}" x="${r1(-z / 2)}" y="${r1(-z)}" width="${r1(z)}" height="${r1(z)}"/></g>`; E.flowers.appendChild(el); f.el = el;
  }
  // ことばの ふきだしは、画面の はしで 切れないように よこへ ずらす
  const placeHint = () => { if (!hinted) return; P(pos + 2.6 * G.u, pt); hint.style.left = `${r1(pt.x)}px`; hint.style.top = `${r1(pt.y)}px`; const half = (G.hintW || 0) / 2 + 8; hintB.style.left = `${r1(clamp(pt.x, half, Math.max(half, G.W - half)) - pt.x)}px`; };
  /** ぴょん・ぶるぶる などの みじかい動き（もう一度 つけなおすと、はじめから） */
  const bump = (el, cls) => { const a = el && (el.classList.contains('gt-a') ? el : el.querySelector('.gt-a')); if (!a) return; a.classList.remove('gt-hop', 'gt-shake', 'gt-pop', 'gt-pulse', 'gt-spin'); void a.getBoundingClientRect(); a.classList.add(cls); };
  /** すぐ消える かざり（ハート・しぶき など）。出しすぎないように 古いものから消す */
  const fx = (html, life = 1) => { while (E.fx.childElementCount > 22) E.fx.firstElementChild.remove(); const g = document.createElementNS(NS, 'g'); g.innerHTML = html; E.fx.appendChild(g); after(life, () => g.remove()); return g; };
  const floatUp = (name, x, y, z = .7) => fx(`<g transform="translate(${r1(x)} ${r1(y)})"><g class="gt-float"><use href="#s-${name}" x="${r1(-z * G.u / 2)}" y="${r1(-z * G.u / 2)}" width="${r1(z * G.u)}" height="${r1(z * G.u)}"/></g></g>`, 1.1);
  const ring = (x, y, col = '#fff') => fx(`<g transform="translate(${r1(x)} ${r1(y)})"><circle class="gt-ring" r="${r1(.5 * G.u)}" fill="none" stroke="${col}" stroke-width="4"/></g>`, .7);
  const puff = (x, y, big = 1) => { const p = puffs.find((o) => o.life <= 0); if (!p) return; p.x = x + rand(-3, 3); p.y = y; p.life = p.max = rand(.7, 1) * (calm() ? .7 : 1); p.r = G.u * .13 * big; p.vx = rand(-.2, .2) * G.u; };
  const locoPuff = (n = 1, big = 1) => { const c = carPos[0]; if (!c || inTunnel(pos)) return; for (let i = 0; i < n; i++) puff(c.x + Math.cos(c.a) * .38 * G.u, c.y + Math.sin(c.a) * .38 * G.u - i * 6, big); };

  /* ---------- できごと ---------- */
  function toot() { whistle(); noise(.25, .05, 2400, .7); locoPuff(calm() ? 2 : 4, 1.5); bump(E.cars[0], 'gt-pulse'); v = Math.min(9 * G.u, Math.max(v, 0) + 4.2 * G.u); pause = 0; if (goal != null && goal < pos) goal = null; }
  function setSignal(red) { st.red = red; sigSync(); bump(E.sig, 'gt-pulse'); if (red) { tone(392, .16, 'square', .05); tone(330, .22, 'square', .05, 0, .16); sigAuto = T + 6; } else { tone(659, .14, 'triangle', .09); tone(880, .22, 'triangle', .09, 0, .13); } }
  function setPhase(i) { st.phase = i % 3; phaseT = T + 70; root.classList.remove('gt-day', 'gt-eve', 'gt-night'); root.classList.add(`gt-${PHASES[st.phase]}`); melody([[523, 659, 784, 1047], [784, 659, 587, 523], [880, 784, 659, 523]][st.phase], st.phase === 2 ? .22 : .13, 'sine', .08); bump(q('[data-hit="sun"]'), 'gt-pulse'); }
  function fly(fi, from, toFn, done) {
    const el = document.createElementNS(NS, 'g'); el.innerHTML = `<use href="#m-${FRIENDS[fi]}" x="${r1(-.55 * G.u)}" y="${r1(-.55 * G.u)}" width="${r1(1.1 * G.u)}" height="${r1(1.1 * G.u)}"/>`;
    el.setAttribute('transform', `translate(${r1(from.x)} ${r1(from.y)})`); E.fly.appendChild(el); flights.push({ el, from, toFn, k: 0, done });
  }
  function board(fi) {
    const el = E.friends.find((f) => +f.dataset.f === fi); let w = -1; for (let i = 1; i <= st.wagons; i++) if (st.seats[i] < 0) { w = i; break; }
    if (w < 0) { bump(el, 'gt-hop'); tone(NOTES[fi], .18, 'triangle', .09); const b = root.querySelector('[data-act="more"]'); b.classList.remove('gt-nudge'); void b.offsetWidth; b.classList.add('gt-nudge'); return; }
    st.seats[w] = fi; st.where[fi] = 'fly'; friendSync(fi); tone(NOTES[fi], .2, 'triangle', .1, 260);
    fly(fi, G.slot[fi], () => carPos[w] || G.slot[fi], () => { st.where[fi] = 'ride'; if (w > st.wagons) return alight(w, true); seatSync(w); bump(E.seats[w], 'gt-hop'); pop(); if (st.where.every((x) => x === 'ride')) { melody([523, 659, 784, 1047, 1319], .11); toot(); } });
  }
  function alight(w, quietly) {
    const fi = st.seats[w]; if (fi < 0 || st.where[fi] !== 'ride') return; st.seats[w] = -1; st.where[fi] = 'fly'; seatSync(w); if (!quietly) tone(NOTES[fi] * 1.5, .2, 'triangle', .09, -300);
    fly(fi, carPos[w] || G.slot[fi], () => G.slot[fi], () => { st.where[fi] = 'plat'; friendSync(fi); bump(E.friends.find((f) => +f.dataset.f === fi), 'gt-hop'); pop(); });
  }
  function riderTap(w) {
    const c = carPos[w]; if (!c || st.seats[w] < 0) return;
    if (Math.abs(sd(pos - w * G.gap, G.stationD)) < G.platHalf + .4 * G.u && Math.abs(v) < 1.7 * G.u) return alight(w);
    bump(E.seats[w], 'gt-hop'); floatUp('heart', c.x, c.y - .5 * G.u, .6); tone(NOTES[st.seats[w]], .14, 'triangle', .09); tone(NOTES[st.seats[w] + 2], .2, 'triangle', .09, 0, .13);
  }
  function stationTap() {
    bump(q('[data-hit="house"]'), 'gt-hop'); melody([659, 523, 587, 784], .17, 'sine', .09);
    const riders = [1, 2, 3, 4, 5].filter((w) => st.seats[w] >= 0 && st.where[st.seats[w]] === 'ride');
    if (riders.length) riders.forEach((w, i) => after(i * .18, () => alight(w, true)));
    else { let f = mod(G.stationD + G.gap - pos, G.L); if (f < 4) return; goal = pos + f; pause = 0; }   // だれも のっていなければ、でんしゃを よぶ
  }
  function carTap() { tone(494, .09, 'square', .05); tone(494, .12, 'square', .05, 0, .13); bump(E.auto, 'gt-pulse'); if (car.mode === 'home') { car.mode = 'out'; } }
  function owl() { tone(392, .26, 'sine', .11, -40); tone(330, .34, 'sine', .11, -30, .3); const o = E.owl; o.classList.remove('on'); void o.getBoundingClientRect(); o.classList.add('on'); const mine = (o.n = (o.n || 0) + 1); after(1.5, () => { if (o.n === mine) o.classList.remove('on'); }); }
  function fishJump(p) { noise(.22, .07, 1800, .6); tone(523, .16, 'sine', .08, 520); ring(p.x, p.y); ring(G.fish.x, G.fish.y, '#E6F7FF'); const f = E.fish; f.classList.remove('on'); void f.getBoundingClientRect(); f.classList.add('on'); const mine = (f.n = (f.n || 0) + 1); after(.9, () => { if (f.n === mine) { f.classList.remove('on'); noise(.12, .04, 1400, .6); } }); }
  function treeTap(el, p) {
    const n = (el.n = (el.n || 0) + 1), x = +el.dataset.n; bump(el, 'gt-shake'); noise(.2, .045, 3200, .5); tone(NOTES[(x * 2 + n) % 8], .14, 'sine', .07);
    const m = el.transform.baseVal.getItem(0).matrix;
    if (n % 4 === 0) { floatUp('note', m.e, m.f - 1.5 * G.u, .7); melody([1047, 1319, 1175, 1568], .1, 'sine', .07); }
    else { fx(`<g transform="translate(${r1(m.e + rand(-.4, .4) * G.u)} ${r1(m.f - 1.0 * G.u)})"><g class="gt-fall"><use href="#s-apple" x="${r1(-.22 * G.u)}" y="${r1(-.22 * G.u)}" width="${r1(.44 * G.u)}" height="${r1(.44 * G.u)}"/></g></g>`, 1.2); tone(300, .09, 'sine', .1, -130, .42); }
  }
  function cloudTap(el) {
    const c = clouds[+el.dataset.n], x = c.f * G.W, y = c.y * G.sky; bump(el, 'gt-pulse');
    const n = calm() ? 4 : 7; let d = ''; for (let i = 0; i < n; i++) { d += `<g transform="translate(${r1((i - n / 2 + .5) * 10)} 0)"><path class="gt-drop" style="animation-delay:${r1(i * .09)}s" d="M0 0q5 8 0 11q-5 -3 0 -11Z" fill="#45A3E6" stroke="${INK}" stroke-width="1.5"/></g>`; tone(pick(NOTES) * 2, .08, 'sine', .035, 0, i * .11); }
    fx(`<g transform="translate(${r1(x)} ${r1(y + 14)})">${d}</g>`, 1.7);
    after(1.0, () => addFlower(clamp(x + rand(-20, 20), 20, G.W - 20), G.sky + rand(.5, 1.4) * G.u, true));
  }
  function addFlower(x, y, silent) {
    const f = { fx: x / G.W, fy: (y - G.sky) / (G.H - G.sky), k: pick(FLOWERS), big: 0 }; st.flowers.push(f); drawFlower(f);
    if (st.flowers.length > 18) { const o = st.flowers.shift(); o.el?.remove(); }
    if (!silent) tone(NOTES[clamp(Math.floor(x / G.W * 8), 0, 7)], .16, 'sine', .08); else tone(1319, .12, 'sine', .05);
  }
  function grassTap(p) {
    let near = null, best = (.6 * G.u) ** 2; for (const f of st.flowers) { const dx = f.fx * G.W - p.x, dy = G.sky + f.fy * (G.H - G.sky) - .3 * G.u - p.y, d2 = dx * dx + dy * dy; if (d2 < best) { best = d2; near = f; } }
    if (!near) return addFlower(p.x, p.y + .3 * G.u);
    if (!near.big) { near.big = 1; near.el.remove(); drawFlower(near); } else bump(near.el, 'gt-spin');   // もう一度さわると 大きくなる。そのつぎは くるん
    tone(NOTES[clamp(Math.floor(p.x / G.W * 8), 0, 7)] * 2, .2, 'sine', .06); floatUp('note', p.x, p.y - .6 * G.u, .45);
  }
  function skyTap(p) {
    if (st.phase === 2) { fx(`<g transform="translate(${r1(p.x)} ${r1(p.y)})"><path class="gt-shoot" d="M0 0L${r1(1.2 * G.u)} ${r1(-.5 * G.u)}" fill="none" stroke="#FFF2A8" stroke-width="5" stroke-linecap="round"/></g>`, .8); tone(1568, .3, 'sine', .06, -700); }
    else { fx(`<g transform="translate(${r1(p.x)} ${r1(p.y)})"><g class="gt-twinkle"><use href="#s-star" x="-16" y="-16" width="32" height="32"/></g></g>`, .7); tone(pick([1047, 1175, 1319]), .2, 'sine', .07); }
  }
  function spawn(kind) {
    const g = G, el = document.createElementNS(NS, 'g'); el.dataset.hit = kind; const z = kind === 'balloon' ? 1.25 * g.u : .8 * g.u;
    el.innerHTML = `<g class="gt-a"><use href="#s-${kind === 'balloon' ? 'balloon' : 'ladybug'}" x="${r1(-z / 2)}" y="${r1(-z / 2)}" width="${r1(z)}" height="${r1(z)}"/></g><circle class="gt-hitc" r="${r1(Math.max(z * .55, 34))}"/>`;
    const f = kind === 'balloon' ? { el, kind, x: rand(.2, .8) * g.W, y: g.H - g.bar + z, vx: 0, vy: -.75 * g.u, ph: rand(0, 6) } : { el, kind, x: -z, y: g.sky + rand(.25, .7) * (g.H - g.sky - g.bar), vx: .62 * g.u, vy: 0, ph: rand(0, 6) };
    E.fly.appendChild(el); fliers.push(f); if (kind === 'balloon') tone(784, .18, 'sine', .05, 200);
  }
  function flierTap(el, e) {
    const f = fliers.find((o) => o.el === el); if (!f || f.gone) return;
    if (f.kind === 'balloon') { f.gone = true; el.remove(); pop(); burst(e.clientX, e.clientY, 14); melody([784, 1047, 1319], .09, 'triangle', .09); ring(f.x, f.y, '#EE6FA6'); for (let i = 0; i < (calm() ? 1 : 3); i++) floatUp('star', f.x + rand(-.6, .6) * G.u, f.y + rand(-.3, .3) * G.u, .5); }
    else { f.vy = -3.6 * G.u; f.vx = 2 * G.u; bump(el, 'gt-spin'); floatUp('heart', f.x, f.y - .4 * G.u, .5); melody([1319, 1175, 1319, 1568], .07, 'sine', .07); }
  }
  function handcar() { if (hand.on) return; hand.on = true; hand.d = G.tunD; hand.v = 2.6 * G.u; hand.left = G.L * 1.02; E.hand.style.display = ''; tone(587, .1, 'square', .04); tone(784, .1, 'square', .04, 0, .14); }
  function handTap() { hand.v = 5.5 * G.u; bump(E.hand, 'gt-hop'); [587, 784, 587, 784].forEach((f, i) => tone(f, .08, 'square', .045, 0, i * .11)); }
  function rainbow() { rainbowT = T + 14; bowSync(); melody(NOTES, .12, 'sine', .08); after(14.2, bowSync); }
  function arrive() { const fi = st.where.indexOf('away'); if (fi < 0) return false; st.where[fi] = 'plat'; friendSync(fi); const el = E.friends.find((f) => +f.dataset.f === fi); bump(el, 'gt-pop'); melody([784, 1047], .12, 'triangle', .09); floatUp('star', G.slot[fi].x, G.slot[fi].y - .7 * G.u, .5); return true; }
  function surprise() {
    const k = ['balloon', 'friend', 'handcar', 'bug', 'friend', 'balloon', 'handcar', 'bug'][surpriseN++ % 8];
    if (k === 'friend') { if (!arrive()) spawn('balloon'); } else if (k === 'handcar') handcar(); else spawn(k === 'bug' ? 'bug' : 'balloon');
  }
  function lap() {
    st.laps++; tone(1047, .3, 'sine', .07); tone(1319, .4, 'sine', .05, 0, .16);
    E.friends.forEach((f, i) => { if (st.where[i] === 'plat') after(i * .07, () => bump(f, 'gt-hop')); });
    if (st.laps % 4 === 0) rainbow();
  }
  function act(a, btn) {
    btn.classList.remove('gt-press'); void btn.offsetWidth; btn.classList.add('gt-press');
    if (a === 'toot') toot();
    else if (a === 'color') { st.ci = (st.ci + 1) % colors.length; paint(); tone(NOTES[st.ci % 8], .18, 'triangle', .1); E.cars.forEach((c, i) => { if (i <= st.wagons) after(i * .05, () => bump(c, 'gt-pulse')); }); }
    else if (a === 'more') { if (st.wagons >= 5) return tone(659, .1, 'sine', .06); st.wagons++; wagonSync(); noise(.07, .07, 700, 1); tone(523, .1, 'triangle', .09); tone(784, .16, 'triangle', .09, 0, .1); after(.05, () => bump(E.cars[st.wagons], 'gt-pop')); }
    else if (a === 'less') { if (st.wagons <= 1) return tone(659, .1, 'sine', .06); alight(st.wagons, true); st.wagons--; wagonSync(); noise(.07, .07, 700, 1); tone(784, .1, 'triangle', .09); tone(523, .16, 'triangle', .09, 0, .1); }
    else if (a === 'sky') setPhase(st.phase + 1);
  }

  function react(kind, el, p, e) {
    if (kind === 'car') { const i = +el.dataset.c; if (i === 0) toot(); else { bump(el, 'gt-pulse'); tone(NOTES[i - 1] / 2, .22, 'triangle', .11); noise(.05, .04, 500, 1); v = Math.min(9 * G.u, Math.max(v, 0) + 1.2 * G.u); } }
    else if (kind === 'rider') riderTap(+el.dataset.w);
    else if (kind === 'friend') board(+el.dataset.f);
    else if (kind === 'house') stationTap();
    else if (kind === 'cross') { crossHold = T + 2.6; if (wasClosed) { dings = Math.max(dings, 4); dingT = .3; } tone(880, .17, 'triangle', .07); ring(p.x, p.y, '#F7C531'); }
    else if (kind === 'auto') carTap();
    else if (kind === 'hill') owl();
    else if (kind === 'pond') fishJump(p);
    else if (kind === 'signal') setSignal(!st.red);
    else if (kind === 'cow') { bump(el, 'gt-hop'); tone(208, .16, 'sawtooth', .045, -20); tone(196, .5, 'sawtooth', .05, -55, .14); }
    else if (kind === 'sheep') { bump(el, 'gt-hop'); [0, 1, 2, 3, 4].forEach((i) => tone(i % 2 ? 494 : 523, .09, 'square', .035, 0, i * .08)); }
    else if (kind === 'tree') treeTap(el, p);
    else if (kind === 'mill') { millW = calm() ? 5 : 11; bump(el, 'gt-pulse'); melody([523, 659, 784, 1047, 1319], .07, 'sine', .08); }
    else if (kind === 'cloud') cloudTap(el);
    else if (kind === 'sun') setPhase(st.phase + 1);
    else if (kind === 'star') { bump(el, 'gt-spin'); tone(NOTES[(+el.dataset.n + 3) % 8] * 2, .32, 'sine', .06); }
    else if (kind === 'rainbow') { melody([...NOTES].reverse(), .07, 'sine', .07); }
    else if (kind === 'balloon' || kind === 'bug') flierTap(el, e);
    else if (kind === 'hand') handTap();
  }

  /* ---------- ゆび ---------- */
  const dropHint = () => { if (!hinted) return; hinted = false; hint.remove(); };
  function down(e) {
    if (!G) return; awake = true; audio(); dropHint();
    const b = e.target.closest?.('[data-act]'); if (b) { e.preventDefault(); act(b.dataset.act, b); return; }
    if (e.target.closest?.('.gt-bar')) return;
    e.preventDefault(); st.taps++;
    const p = at(svg, e), hit = e.target.closest?.('[data-hit]'), near = nearest(p.x, p.y); let kind = hit?.dataset.hit;
    const live = kind === 'pond' || kind === 'cross' || kind === 'rainbow' || kind === 'star';     // 線路の ま上なら、線路が先
    if (kind && live && near.dist < .55 * G.u && !inTunnel(near.d)) kind = null;
    if (kind === 'rainbow' && !(rainbowT > T)) kind = null;
    if (kind) {
      react(kind, hit, p, e);
      if (kind === 'car' || kind === 'rider') { drags.set(e.pointerId, { sx: p.x, sy: p.y, moved: false, d: null, t: T }); try { root.setPointerCapture(e.pointerId); } catch { /* つかめなくても遊べる */ } }
      return;
    }
    if (near.dist < Math.max(.95 * G.u, 40) && !inTunnel(near.d)) {
      // 線路に さわった：そこまで走る（すぐうしろなら、すこし もどる）
      const f = mod(near.d - pos, G.L); goal = f > G.L * .84 ? pos - (G.L - f) : pos + f; pause = 0;
      P(near.d, pt); ring(pt.x, pt.y, '#FFF2A8'); floatUp('star', pt.x, pt.y, .5); tone(NOTES[Math.floor(near.d / G.L * 8) % 8], .22, 'triangle', .1);
      drags.set(e.pointerId, { sx: p.x, sy: p.y, moved: false, d: null, t: T }); try { root.setPointerCapture(e.pointerId); } catch { /* つかめなくても遊べる */ }
      return;
    }
    if (p.y < G.sky - 2) skyTap(p); else if (p.y < G.H - G.bar) grassTap(p);
  }
  function move(e) {
    const dr = drags.get(e.pointerId); if (!dr || !G) return; const p = at(svg, e);
    if (!dr.moved && Math.hypot(p.x - dr.sx, p.y - dr.sy) < 12) return;
    dr.moved = true; dr.t = T; const n = nearest(p.x, p.y); dr.d = n.dist < 2.4 * G.u ? n.d : null;
    if (dr.d != null) { goal = null; pause = 0; const cell = Math.floor(dr.d / (1.1 * G.u)); if (cell !== dragCell) { dragCell = cell; tone(NOTES[cell % 8], .09, 'sine', .05); } }
  }
  function up(e) { drags.delete(e.pointerId); }
  const stopEv = (e) => e.preventDefault();
  const key = (e) => { const b = e.target.closest?.('[data-act]'); if (b && e.detail === 0) { awake = true; dropHint(); act(b.dataset.act, b); } };   // キーボードで おしたとき
  root.addEventListener('pointerdown', down); root.addEventListener('pointermove', move); root.addEventListener('pointerup', up); root.addEventListener('pointercancel', up);
  root.addEventListener('contextmenu', stopEv); root.addEventListener('dblclick', stopEv); root.addEventListener('dragstart', stopEv); root.addEventListener('click', key);

  /* ---------- 毎フレーム ---------- */
  function tick(dt) {
    if (dead) return;
    if (dirty && performance.now() - dirty > 140) { dirty = 0; build(); }
    if (!G) return;
    T += dt; const u = G.u, L = G.L, slow = calm() ? .7 : 1;
    for (let i = jobs.length - 1; i >= 0; i--) if (jobs[i].t <= T) jobs.splice(i, 1)[0].fn();

    // でんしゃの はやさ：ゆびが あれば ついていく／さわった所へ むかう／なにもなければ おさんぽ
    let drag = null; for (const d of drags.values()) if (d.moved && d.d != null && (!drag || d.t >= drag.t)) drag = d;
    if (drag) { const want = clamp(sd(drag.d, pos) * 7, -9 * u, 9 * u); v += (want - v) * Math.min(1, dt * 10); }
    else if (goal != null) { const d = goal - pos, ad = Math.abs(d); if (ad < 3) { goal = null; v = 0; pause = .8; noise(.3, .04, 900, .5); locoPuff(2); } else v += (Math.sign(d) * Math.min(5.5 * u * slow, Math.max(.8 * u, ad * 2.2)) - v) * Math.min(1, dt * 6); }
    else if (pause > 0) { pause -= dt; v += (0 - v) * Math.min(1, dt * 8); }
    else v += (1.0 * u * slow - v) * Math.min(1, dt * .9);
    // あかしんごう・くるまが わたっている間は、てまえで まつ
    let waiting = false;
    if (st.red && T > sigAuto) setSignal(false);
    if (v > 0) for (const s of [st.red ? G.sigStop : null, car.on ? G.crossD - 1.4 * u : null]) { if (s == null) continue; const ahead = mod(s - pos, L); if (ahead < 2.4 * u) { v = Math.min(v, ahead * 3.2); if (ahead < 1.5) { v = 0; waiting = true; } } }
    if (waiting) { waitT += dt; if (waitT > .6) { waitT = 0; locoPuff(1, 1.2); noise(.18, .03, 1500, .5); } }
    pos += v * dt;
    const cell = Math.floor((pos - G.stationD) / L); if (cell > lastCell) lap(); lastCell = cell;
    const inT = inTunnel(pos); if (inT !== wasIn) { wasIn = inT; if (inT) { tone(784, .22, 'sine', .06); tone(784, .22, 'sine', .035, 0, .26); tone(784, .22, 'sine', .018, 0, .52); } else { tone(1047, .12, 'triangle', .08); after(.05, () => locoPuff(3, 1.4)); } }
    chug += Math.abs(v) * dt; if (chug > .9 * u && T - lastChug > .17) { chug = 0; lastChug = T; if (!inT) { noise(.07, .032, 520, 1.2); locoPuff(1); if (Math.abs(sd(pos, G.pondD)) < 1.9 * u) tone(330, .05, 'triangle', .05); } }

    for (let i = 0; i <= st.wagons; i++) {
      const d = pos - i * G.gap; P(d, pt); const a = ang(d), c = carPos[i] || (carPos[i] = {}); c.x = pt.x; c.y = pt.y; c.a = a;
      E.cars[i].setAttribute('transform', `translate(${r1(pt.x)} ${r1(pt.y)}) rotate(${r1(a * DEG)}) scale(${r1(G.s * 100) / 100})`);
      if (i) E.seats[i].setAttribute('transform', `rotate(${r1(-a * DEG)})`);
    }
    E.beam.setAttribute('transform', E.cars[0].getAttribute('transform')); E.beam.style.opacity = inTunnel(pos + .6 * u) ? 0 : 1;
    if (hinted) placeHint();

    for (let i = 0; i < 10; i++) { const p = puffs[i], el = E.puffs[i]; if (p.life > 0) { p.life -= dt; const k = 1 - p.life / p.max; p.x += p.vx * dt; p.y -= .9 * u * dt; el.setAttribute('cx', r1(p.x)); el.setAttribute('cy', r1(p.y)); el.setAttribute('r', r1(p.r * (1 + k * 1.6))); el.style.opacity = p.life > 0 ? r1((1 - k) * .9) : 0; } }

    // ふみきり
    const ahead = mod(G.crossD - pos, L), behind = L - ahead, closed = ahead < 4.5 * u || behind < st.wagons * G.gap + (v < 0 ? 3.5 : .7) * u || T < crossHold;
    if (closed !== wasClosed) { wasClosed = closed; E.cross.classList.toggle('on', closed); dings = closed ? 8 : 0; dingT = 0; if (!closed) tone(523, .12, 'sine', .05); }
    if (dings > 0 && (dingT -= dt) <= 0) { dingT = .3; tone(dings % 2 ? 880 : 659, .17, 'triangle', .07); dings--; }
    const gt = closed ? 0 : 1; if (Math.abs(gt - gate) > .002) { gate += (gt - gate) * Math.min(1, dt * 7); gateDraw(); }
    // くるま：ふみきりが あいていれば わたって、おでかけ。すこしして かえってくる
    const cn = G.cr, sp = 3.2 * u * slow * dt, edge = .98 * u;
    if (car.mode === 'out') { if (!(closed && car.c > edge - .01 && car.c - sp <= edge)) car.c -= sp; else car.c = Math.max(edge, car.c); if (car.c <= G.carOff) { car.mode = 'away'; after(1.6, () => { car.mode = 'back'; car.col++; paint(); }); } }
    else if (car.mode === 'back') { if (!(closed && car.c < -edge + .01 && car.c + sp >= -edge)) car.c += sp; else car.c = Math.min(-edge, car.c); if (car.c >= G.carHome) { car.c = G.carHome; car.mode = 'home'; tone(494, .1, 'square', .04); } }
    car.on = Math.abs(car.c) < .8 * u;
    const want = car.mode === 'back' ? Math.atan2(cn.ny, cn.nx) : Math.atan2(-cn.ny, -cn.nx); let da = want - car.ang; da = Math.atan2(Math.sin(da), Math.cos(da));
    if (car.mode !== 'home' || Math.abs(da) > .01) { car.ang += da * Math.min(1, dt * 7); autoDraw(); }

    // トロッコ（ときどき トンネルから 出てくる。でんしゃが 来たら おされて すすむ）
    if (hand.on) {
      hand.v += (2.6 * u - hand.v) * Math.min(1, dt * .8); let step = hand.v * slow * dt; const gapA = mod(hand.d - pos, L); step = Math.min(step, Math.max(0, mod(pos - st.wagons * G.gap - 1.3 * u - hand.d, L) - 2)); if (gapA < 1.5 * u) step = Math.max(step, 1.5 * u - gapA);
      hand.d += step; hand.left -= step; P(hand.d, pt); E.hand.setAttribute('transform', `translate(${r1(pt.x)} ${r1(pt.y)}) rotate(${r1(ang(hand.d) * DEG)}) scale(${r1(G.s * 100) / 100})`);
      const up2 = E.hand.querySelector('.gt-up'); if (up2) up2.setAttribute('transform', `rotate(${r1(-ang(hand.d) * DEG)})`);
      if (hand.left <= 0 && inTunnel(hand.d)) { hand.on = false; E.hand.style.display = 'none'; }
    }
    // ふうしゃ・くも
    millW += (.5 - millW) * Math.min(1, dt * .5); millA = (millA + millW * dt * 57 * slow) % 360; E.blades.setAttribute('transform', `rotate(${r1(millA)})`);
    clouds.forEach((c, i) => { c.f += c.v * dt * slow; if (c.f > 1.12) c.f = -.12; E.clouds[i].setAttribute('transform', `translate(${r1(c.f * G.W)} ${r1(c.y * G.sky)})`); });
    // のりおり（ぴょーんと とぶ）
    for (let i = flights.length - 1; i >= 0; i--) { const f = flights[i]; f.k += dt / .55; const to = f.toFn(), k = Math.min(1, f.k), x = f.from.x + (to.x - f.from.x) * k, y = f.from.y + (to.y - f.from.y) * k - Math.sin(Math.PI * k) * 1.5 * u; f.el.setAttribute('transform', `translate(${r1(x)} ${r1(y)})`); if (k >= 1) { flights.splice(i, 1); f.el.remove(); f.done(); } }
    // ふうせん・てんとうむし
    for (let i = fliers.length - 1; i >= 0; i--) { const f = fliers[i]; f.ph += dt * 2; f.x += (f.vx + (f.kind === 'balloon' ? Math.sin(f.ph) * .35 * u : 0)) * dt * slow; f.y += (f.vy + (f.kind === 'bug' ? Math.sin(f.ph * 2) * .25 * u : 0)) * dt * slow; if (f.gone || f.y < -u || f.x > G.W + u) { f.el.remove(); fliers.splice(i, 1); } else f.el.setAttribute('transform', `translate(${r1(f.x)} ${r1(f.y)})`); }
    // ときどき おこる うれしいこと・時間の うつりかわり
    if (T > nextSurprise) { nextSurprise = T + rand(15, 22); surprise(); }
    if (T > phaseT) setPhase(st.phase + 1);
  }

  build();
  const ro = new ResizeObserver(() => { const w = root.clientWidth, h = root.clientHeight; if (G && (Math.abs(w - G.W) > 1 || Math.abs(h - G.H) > 1)) dirty = performance.now(); });
  ro.observe(root);
  const stopLoop = loop(tick);
  return () => { dead = true; stopLoop(); ro.disconnect(); jobs.length = 0; flights.length = 0; fliers.length = 0; drags.clear(); root.remove(); };
}

const art = () => `<svg class="gt-card" viewBox="0 0 104 104" aria-hidden="true"><path d="M4 92H100" fill="none" stroke="${INK}" stroke-width="4" stroke-linecap="round"/><path d="M14 97h8M34 97h8M54 97h8M74 97h8" fill="none" stroke="#A9733F" stroke-width="5" stroke-linecap="round"/>
  <circle cx="24" cy="16" r="9" fill="#fff" ${K}/><circle cx="40" cy="8" r="6" fill="#fff" ${K}/><rect x="22" y="30" width="13" height="16" rx="3" fill="#5B4A40" ${K}/>
  <rect x="50" y="22" width="40" height="54" rx="9" fill="#E8473B" ${K}/><rect x="10" y="44" width="56" height="32" rx="12" fill="#E8473B" ${K}/><rect x="45" y="17" width="50" height="9" rx="4.5" fill="#F7C531" ${K}/>
  <rect x="57" y="31" width="27" height="25" rx="6" fill="#BFE8FF" ${K}/><use href="#m-mimi" x="55" y="27" width="31" height="31"/><rect x="38" y="44" width="6" height="32" fill="#F7C531" stroke="${INK}" stroke-width="2"/>
  <circle cx="13" cy="56" r="5" fill="#FFF2A8" ${K}/><path d="M8 76L2 86H16Z" fill="#9A8A7C" ${K}/>
  <circle cx="28" cy="80" r="10" fill="#FFF6E0" ${K}/><circle cx="28" cy="80" r="3" fill="${INK}"/><circle cx="52" cy="80" r="10" fill="#FFF6E0" ${K}/><circle cx="52" cy="80" r="3" fill="${INK}"/><circle cx="78" cy="78" r="12" fill="#FFF6E0" ${K}/><circle cx="78" cy="78" r="3.5" fill="${INK}"/></svg>`;

export default { id: 'train', name: 'でんしゃ', color: 'sky', art, start };
