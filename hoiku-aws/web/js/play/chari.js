// こえチャリ：声の大きさで自転車がジャンプする。声が出せない子は、さわっても同じように遊べる。
// 失敗も時間切れもない。集めるほど世界が ひる→ゆうやけ→よる→ゆき→はる と変わり、自転車がにぎやかになる。
import { icon, reduceMotion, quiet, tone as kitTone, noise as kitNoise, NOTES, openMic, loop, rand, pick, clamp } from './kit.js';

// 自分が鳴らした音をマイクが拾うと、ひとりでに はねつづけてしまう。鳴らしている間を おぼえておき、その間は「こえの はじまり」を少しきびしく見る
let sndUntil = 0;
const heard = (sec) => { if (!quiet()) sndUntil = Math.max(sndUntil, performance.now() + sec * 1000 + 140); };
const tone = (f, dur = 0.16, type, vol, slide, delay = 0) => { heard(dur + delay); kitTone(f, dur, type, vol, slide, delay); };
const noise = (dur = 0.3, vol, freq, q, delay = 0) => { heard(dur + delay); kitNoise(dur, vol, freq, q, delay); };
const melody = (notes, step = 0.16, type = 'triangle', vol = 0.1) => notes.forEach((f, i) => { if (f) tone(f, step * 1.3, type, vol, 0, i * step); });
const pop = () => tone(900, 0.08, 'triangle', 0.1, -500);
const fanfare = () => melody([523, 659, 784, 1047], 0.12);

const INK = '#3B2A1F';
const C = { red: '#E8473B', orange: '#F5902A', yellow: '#F7C531', green: '#5DB548', teal: '#2FAA9C', sky: '#45A3E6', blue: '#4470D0', purple: '#9061CF', pink: '#EE6FA6', brown: '#A9733F' };
const RAINBOW = [C.red, C.orange, C.yellow, C.green, C.sky];
const RIDERS = ['piyo', 'mimi', 'moko', 'ho', 'mojapo'];
// 世界のうつりかわり。items はその世界で集めるもの、fall は空からふるもの
const THEMES = [
  { id: 'day', badge: 'sun', items: ['star', 'apple', 'balloon', 'star'], fall: '' },
  { id: 'sunset', badge: 'momiji', items: ['momiji', 'acorn', 'star', 'balloon'], fall: 'leaf' },
  { id: 'night', badge: 'star', items: ['star', 'heart', 'note', 'star'], fall: '' },
  { id: 'snow', badge: 'snow', items: ['snow', 'star', 'snow', 'balloon'], fall: 'snow' },
  { id: 'sakura', badge: 'sakura', items: ['sakura', 'heart', 'clover', 'star'], fall: 'petal' },
];
// 長さの単位は u（画面の大きさで決まる 1 目もり）。世界の位置・高さ・速さは、ぜんぶ u で持つ（画面を回しても崩れない）
const TG = 12, TH = 16, TM = 22;          // 地面・とおくの山・木と家の くりかえしの幅
const GRAV = 26, SPEED = 4.2, SLOTS = 10;
const TAU = Math.PI * 2;
const gy = (x) => 0.24 * Math.sin(x * TAU / TG) + 0.1 * Math.sin(x * 2 * TAU / TG + 1.3);
const slope = (x) => 0.24 * TAU / TG * Math.cos(x * TAU / TG) + 0.1 * 2 * TAU / TG * Math.cos(x * 2 * TAU / TG + 1.3);

/* ---------- 絵 ---------- */
const st = (name) => `<svg viewBox="0 0 64 64" aria-hidden="true"><use href="#s-${name}"/></svg>`;
const ms = (name) => `<svg viewBox="0 0 120 120" aria-hidden="true"><use href="#m-${name}"/></svg>`;
const ink = (w = 3.5) => `stroke="${INK}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"`;

function bikeSVG(rider) {
  const wheel = (cx) => `<g class="kc-wh" style="transform-origin:${cx}px 160px"><circle cx="${cx}" cy="160" r="33" fill="#FFF8E7" ${ink(7)}/>
    <path d="M${cx - 30} 160H${cx + 30}M${cx} 130V190M${cx - 21} 139L${cx + 21} 181M${cx + 21} 139L${cx - 21} 181" fill="none" ${ink(2.6)}/>
    <circle cx="${cx}" cy="160" r="8" fill="${C.yellow}" ${ink(3)}/><use class="kc-d kc-d5" href="#s-star" x="${cx - 19}" y="141" width="38" height="38"/></g>`;
  const frame = 'M52 160L90 108L108 160ZM90 108L152 112L108 160M152 112L168 160';
  return `<svg class="kc-bsvg" viewBox="0 0 220 200" aria-hidden="true">
    <g class="kc-d kc-d1"><path d="M56 150L42 30" fill="none" ${ink(4)}/><path class="kc-flag" d="M42 30L4 42Q14 50 6 62L45 58Z" fill="${C.orange}" ${ink(3.5)}/></g>
    <g class="kc-d kc-d2"><path d="M40 152Q14 130 0 96" fill="none" ${ink(2.5)}/><use class="kc-bal" href="#s-balloon" x="-34" y="40" width="64" height="64"/></g>
    ${wheel(52)}${wheel(168)}
    <path d="${frame}" fill="none" ${ink(13)}/><path d="${frame}" fill="none" stroke="${C.red}" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M74 103H108" fill="none" ${ink(11)}/>
    <g class="kc-pd" style="transform-origin:108px 160px"><path d="M108 160V180M99 181H117" fill="none" ${ink(5.5)}/></g><circle cx="108" cy="160" r="7" fill="${C.yellow}" ${ink(3)}/>
    <g class="kc-d kc-d4"><use href="#s-tulip" x="158" y="60" width="36" height="36"/><path d="M152 92H196L190 120H158Z" fill="#D9A262" ${ink(3)}/><path d="M158 102H190M160 111H188" fill="none" stroke="${INK}" stroke-width="2" stroke-linecap="round" opacity=".45"/></g>
    <use class="kc-rider" href="#m-${rider}" x="32" y="-14" width="124" height="124"/>
    <path d="M152 112L148 86L130 82" fill="none" ${ink(7)}/><circle cx="130" cy="82" r="5.5" fill="${INK}"/>
    <g class="kc-d kc-d3" fill="none" stroke-width="4.5" stroke-linecap="round"><path d="M130 82Q116 92 104 84T80 90" stroke="${C.pink}"/><path d="M130 82Q118 102 104 96T82 104" stroke="${C.sky}"/><path d="M130 82Q120 74 108 78T86 76" stroke="${C.yellow}"/></g>
    <path class="kc-d kc-d6" d="M74 -8L78 -30L89 -17L98 -32L107 -17L118 -30L122 -8Z" fill="${C.yellow}" ${ink(3)}/>
  </svg>`;
}

const sunSVG = () => `<svg viewBox="0 0 120 120" aria-hidden="true">
  <g class="kc-sunface"><g class="kc-rays" fill="none" ${ink(5)}><path d="M60 6V18M60 102V114M6 60H18M102 60H114M22 22L30 30M90 90L98 98M22 98L30 90M90 30L98 22" stroke="var(--kc-sun)"/></g>
    <circle cx="60" cy="60" r="33" fill="var(--kc-sun)" ${ink(3.5)}/>
    <circle cx="44" cy="66" r="6" fill="#F7936A" opacity=".7"/><circle cx="76" cy="66" r="6" fill="#F7936A" opacity=".7"/>
    <g class="kc-eyes"><circle cx="48" cy="54" r="4" fill="${INK}"/><circle cx="72" cy="54" r="4" fill="${INK}"/></g>
    <g class="kc-wink" fill="none" ${ink(3)}><path d="M43 55Q48 49 53 55"/><path d="M67 55Q72 49 77 55"/></g>
    <g class="kc-shade"><path d="M36 48H84V58Q78 66 66 60L60 54L54 60Q42 66 36 58Z" fill="${INK}" ${ink(3)}/></g>
    <ellipse class="kc-mouth" cx="60" cy="72" rx="8" ry="5" fill="#B5432F" ${ink(3)}/></g>
  <g class="kc-moonface"><path d="M74 16A46 46 0 1 0 104 78A36 36 0 0 1 74 16Z" fill="#FFE27A" ${ink(3.5)}/>
    <path d="M44 58Q49 63 54 58" fill="none" ${ink(3)}/><circle cx="44" cy="72" r="5" fill="#F7936A" opacity=".7"/><ellipse class="kc-mouth" cx="56" cy="78" rx="5" ry="3.5" fill="#B5432F" ${ink(2.5)}/></g></svg>`;

const cloudSVG = () => `<svg viewBox="0 0 140 84" aria-hidden="true"><path d="M30 70A22 22 0 0 1 28 28A26 26 0 0 1 76 16A24 24 0 0 1 116 34A19 19 0 0 1 112 70Z" fill="var(--kc-cloud)" ${ink(3.5)}/>
  <g class="kc-c-a"><circle cx="56" cy="46" r="3.6" fill="${INK}"/><circle cx="86" cy="46" r="3.6" fill="${INK}"/><path d="M64 54Q71 59 78 54" fill="none" ${ink(3)}/></g>
  <g class="kc-c-b"><path d="M50 47Q56 40 62 47M80 47Q86 40 92 47" fill="none" ${ink(3)}/><ellipse cx="71" cy="57" rx="7" ry="5" fill="#E8715F" ${ink(2.5)}/></g>
  <circle cx="46" cy="55" r="5" fill="#F9A8C0" opacity=".8"/><circle cx="96" cy="55" r="5" fill="#F9A8C0" opacity=".8"/></svg>`;

const BIRD_COL = [C.sky, C.pink, C.yellow, C.teal];
const birdSVG = (c) => `<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M6 30L18 26V36Z" fill="${C.orange}" ${ink(2.5)}/><path d="M50 36L62 28L60 42Z" fill="${c}" ${ink(3)}/>
  <ellipse cx="33" cy="34" rx="20" ry="15" fill="${c}" ${ink(3.5)}/><ellipse cx="36" cy="40" rx="11" ry="7" fill="#fff" opacity=".55"/><circle cx="23" cy="29" r="3.4" fill="${INK}"/>
  <path class="kc-wing" d="M30 32Q40 6 52 22Q46 32 34 36Z" fill="${c}" ${ink(3)}/></svg>`;

const ringSVG = () => `<svg viewBox="0 0 80 140" aria-hidden="true" fill="none"><ellipse cx="40" cy="70" rx="24" ry="60" ${ink(15)}/><ellipse cx="40" cy="70" rx="27.5" ry="63.5" stroke="${C.red}" stroke-width="4"/>
  <ellipse cx="40" cy="70" rx="24" ry="60" stroke="${C.yellow}" stroke-width="4"/><ellipse cx="40" cy="70" rx="20.5" ry="56.5" stroke="${C.sky}" stroke-width="4"/></svg>`;

const puddleSVG = () => `<svg viewBox="0 0 120 40" aria-hidden="true"><ellipse cx="60" cy="20" rx="54" ry="14" fill="#7CC8F2" ${ink(3.5)}/><path d="M30 17Q44 11 60 13" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".8"/></svg>`;

const shroomSVG = () => `<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M22 34H42L45 58Q32 63 19 58Z" fill="#FFF3D6" ${ink(3.5)}/><circle cx="27" cy="46" r="2.4" fill="${INK}"/><circle cx="37" cy="46" r="2.4" fill="${INK}"/><path d="M28 52Q32 55 36 52" fill="none" ${ink(2.4)}/>
  <path d="M4 36Q6 8 32 6Q58 8 60 36Q32 42 4 36Z" fill="${C.red}" ${ink(3.5)}/><circle cx="20" cy="22" r="5.5" fill="#fff"/><circle cx="40" cy="16" r="4.5" fill="#fff"/><circle cx="48" cy="28" r="4" fill="#fff"/><circle cx="31" cy="29" r="3.2" fill="#fff"/></svg>`;

const sproutSVG = (flower) => `<svg viewBox="0 0 64 64" aria-hidden="true"><g class="kc-seed"><path d="M32 62V44" fill="none" ${ink(4)}/><path d="M32 46Q18 46 16 32Q30 30 32 46ZM32 46Q46 46 48 32Q34 30 32 46Z" fill="${C.green}" ${ink(3)}/></g><use class="kc-bloom" href="#s-${flower}" width="64" height="64"/></svg>`;

const airSVG = (who) => `<svg viewBox="0 0 120 160" aria-hidden="true"><path d="M30 92L44 120M90 92L76 120" fill="none" ${ink(3)}/>
  <path d="M60 4C24 4 8 30 8 54C8 80 34 96 44 104H76C86 96 112 80 112 54C112 30 96 4 60 4Z" fill="${C.red}" ${ink(3.5)}/>
  <path d="M60 4C44 22 40 70 50 104H70C80 70 76 22 60 4Z" fill="${C.yellow}" ${ink(3)}/><path d="M26 16C12 40 22 84 44 104M94 16C108 40 98 84 76 104" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".55"/>
  <use href="#m-${who}" x="36" y="98" width="48" height="48"/><path d="M38 124H82L78 154H42Z" fill="#D9A262" ${ink(3.5)}/><path d="M42 134H78M44 144H76" fill="none" stroke="${INK}" stroke-width="2" opacity=".45"/></svg>`;

const handSVG = () => `<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M25 32V13A6 6 0 0 1 37 13V28L49 31A7 7 0 0 1 54 39L51 52A8 8 0 0 1 43 58H31A8 8 0 0 1 24 54L13 39A5 5 0 0 1 21 33Z" fill="#fff" ${ink(3.5)}/></svg>`;

// 木と家（まんなかの層）。40px = 1u で描いて、あとで拡大する。足もとが (0,0)
const treeA = () => `<g class="kc-tap kc-tree" data-k="tree"><rect x="-7" y="-50" width="14" height="56" rx="5" fill="${C.brown}" ${ink(3)}/>
  <g ${ink(6)} fill="none"><circle cx="0" cy="-84" r="32"/><circle cx="-24" cy="-62" r="22"/><circle cx="24" cy="-62" r="22"/></g>
  <g class="kc-leaf"><circle cx="0" cy="-84" r="32"/><circle cx="-24" cy="-62" r="22"/><circle cx="24" cy="-62" r="22"/></g>
  <g class="kc-fruit"><circle cx="-14" cy="-70" r="6"/><circle cx="14" cy="-92" r="6"/><circle cx="20" cy="-60" r="6"/></g></g>`;
const treeB = () => `<g class="kc-tap kc-tree" data-k="tree"><rect x="-6" y="-30" width="12" height="36" rx="4" fill="${C.brown}" ${ink(3)}/>
  <path class="kc-leaf2" d="M0 -122L-30 -70H-16L-38 -24H38L16 -70H30Z" ${ink(3.5)}/></g>`;
const house = (roof) => `<g class="kc-tap kc-house" data-k="house"><rect x="22" y="-112" width="15" height="30" rx="3" fill="#D9A262" ${ink(3)}/><rect x="-44" y="-66" width="88" height="70" rx="6" fill="#FFF3D6" ${ink(3.5)}/>
  <path d="M-56 -62L0 -112L56 -62Z" fill="${roof}" ${ink(3.5)}/><rect x="8" y="-40" width="24" height="44" rx="5" fill="${C.brown}" ${ink(3)}/><circle cx="14" cy="-18" r="2.6" fill="${C.yellow}"/>
  <rect class="kc-win" x="-34" y="-48" width="28" height="26" rx="5" ${ink(3)}/><path d="M-20 -48V-22M-34 -35H-6" fill="none" ${ink(2.2)}/></g>`;
const bush = () => `<g class="kc-tap kc-tree" data-k="tree"><g ${ink(6)} fill="none"><circle cx="-18" cy="-12" r="16"/><circle cx="4" cy="-20" r="20"/><circle cx="24" cy="-10" r="14"/></g>
  <g class="kc-leaf2 kc-nost"><circle cx="-18" cy="-12" r="16"/><circle cx="4" cy="-20" r="20"/><circle cx="24" cy="-10" r="14"/></g><circle cx="-10" cy="-18" r="4" fill="${C.pink}"/><circle cx="12" cy="-26" r="4" fill="#fff"/><circle cx="22" cy="-10" r="3.5" fill="${C.yellow}"/></g>`;
const MID = [[1.6, treeA, 1.15], [5.2, () => house(C.red), 1.2], [8.4, treeB, 1.2], [10.4, bush, 1], [13.6, () => house(C.blue), 1.1], [16.6, treeA, 0.95], [18.6, treeB, 1], [20.6, bush, 1.1]];

/* ---------- あそびの本体 ---------- */
function start(stage) {
  stage.innerHTML = `<div class="kc t-day">
    ${THEMES.map((t, i) => `<div class="kc-sky s-${t.id}${i ? '' : ' on'}"></div>`).join('')}
    <div class="kc-stars">${[0, 1, 2, 3, 4, 5].map((i) => `<i class="kc-tw" data-k="tw" data-i="${i}" style="left:${[12, 30, 47, 63, 80, 90][i]}%;top:${[30, 9, 22, 6, 16, 34][i]}%;animation-delay:${-i * 0.7}s">${st('star')}</i>`).join('')}</div>
    <div class="kc-sun" data-k="sun"><div class="kc-sun-in">${sunSVG()}</div></div>
    ${[0, 1, 2, 3].map((i) => `<div class="kc-cloud" data-k="cloud" data-i="${i}"><div class="kc-in">${cloudSVG()}</div></div>`).join('')}
    <div class="kc-layer kc-hills"></div><div class="kc-layer kc-mid"></div><div class="kc-layer kc-ground"></div>
    <div class="kc-objs"></div>
    <div class="kc-shadow"></div>
    <div class="kc-bike" data-k="bike">${bikeSVG('piyo')}</div>
    <canvas class="kc-fx"></canvas>
    <div class="kc-slots">${Array.from({ length: SLOTS }, (_, i) => `<i class="kc-slot" data-k="slot" data-i="${i}">${st('star')}</i>`).join('')}</div>
    <div class="kc-badge" aria-hidden="true"></div>
    <div class="kc-hint" hidden><span class="kc-hand">${handSVG()}</span><b></b></div>
    <p class="kc-say" hidden></p>
    <div class="kc-adult" hidden>
      <button class="kc-ad kc-sens" type="button" aria-label="こえの ひろいやすさ（3だんかい）">${icon('mic')}<span class="kc-dots"><i></i><i></i><i></i></span></button>
      <button class="kc-ad kc-minna" type="button" aria-label="みんなでモード" aria-pressed="false">${icon('users')}</button>
      <button class="kc-ad kc-tomic" type="button" aria-label="こえで あそぶ">${icon('mic')}</button>
    </div>
    <div class="kc-card"><div class="kc-panel">
      <p class="kc-lead">おおきな こえで「わー！」</p>
      <div class="kc-btns"><button class="play-big kc-go-mic" type="button">${icon('mic')}こえで あそぶ</button>
      <button class="play-big alt kc-go-tap" type="button" data-start="tap">タッチで あそぶ</button></div>
      <label class="kc-all"><input type="checkbox"><i></i><span>みんなでモード</span></label>
    </div></div></div>`;
  const root = stage.querySelector('.kc');
  const q = (s) => root.querySelector(s), qa = (s) => [...root.querySelectorAll(s)];
  const elBike = q('.kc-bike'), elShadow = q('.kc-shadow'), elObjs = q('.kc-objs'), elSun = q('.kc-sun-in'), elSunBox = q('.kc-sun');
  const elHills = q('.kc-hills'), elMid = q('.kc-mid'), elGround = q('.kc-ground'), elHint = q('.kc-hint'), elSay = q('.kc-say'), elBadge = q('.kc-badge');
  const wheels = qa('.kc-wh'), pedal = q('.kc-pd'), mouths = qa('.kc-mouth'), slots = qa('.kc-slot'), skies = qa('.kc-sky');
  const clouds = qa('.kc-cloud').map((el, i) => ({ el, i, x: [0.18, 0.62, 0.92, 0.4][i], y: [0.9, 0.35, 1.6, 2.6][i], s: [3, 2.5, 2.8, 2.3][i], drift: [0.1, 0.16, 0.07, 0.13][i], taps: 0 }));
  for (const c of clouds) c.el.style.setProperty('--cs', c.s);
  const cv = q('.kc-fx'), g = cv.getContext('2d');

  let dead = false, running = false, mode = '', mic = null, minna = false, sens = 1;
  let w = 0, h = 0, u = 40, y0 = 0, maxH = 5, bxU = 3, viewU = 10, dpr = 1;
  let T = 0, cam = 0, y = 0, vy = 0, tilt = 0, sq = 0, spin = 0, wheelA = 0, boost = 0, party = 0;
  let floor = 0, dev = 0, calib = 0, voicing = false, silent = 0, shown = 0, waveAcc = 0, trailAcc = 0, puffAcc = 0;
  let theme = 0, count = 0, deco = 0, rider = 0, seq = 0, noteI = 0, sunFace = 0, bloomI = 0;
  let nextX = 0, lastP = '', nextAir = 14, nextShoot = 4, idle = 0, hinted = false, stopLoop = null;
  const intro = ['line', 'friend', 'arc', 'puddle', 'shroom', 'ring', 'sprouts', 'bird'];
  const objs = [], byId = new Map(), presses = new Map(), parts = [], trail = [], fall = [];
  const timers = new Set();
  const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); if (!dead) fn(); }, ms); timers.add(id); };
  const kick = (el, cls) => { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); };
  const calm = () => reduceMotion();

  /* ----- かけら（1 枚のキャンバスに描く。数に上限あり） ----- */
  function fx(kind, x, yy, n, o = {}) {
    const cap = calm() ? 36 : 150; if (calm()) n = Math.ceil(n / 3);
    for (let i = 0; i < n && parts.length < cap; i++) {
      const a = o.dir != null ? o.dir + rand(-(o.spread ?? 0.5), o.spread ?? 0.5) : rand(0, TAU), sp = (o.sp ?? 4) * rand(0.5, 1) * u;
      parts.push({ kind, x: x + rand(-1, 1) * (o.jit ?? 0) * u, y: yy + rand(-1, 1) * (o.jit ?? 0) * u, vx: Math.cos(a) * sp + (o.vx ?? 0) * u, vy: Math.sin(a) * sp, g: (o.g ?? 9) * u, life: 0, max: (o.life ?? 0.7) * rand(0.7, 1.1), size: (o.size ?? 0.16) * rand(0.7, 1.2) * u, col: o.col ? (Array.isArray(o.col) ? pick(o.col) : o.col) : pick(RAINBOW), rot: rand(0, TAU), vr: rand(-6, 6), grow: o.grow ?? 0 });
    }
  }
  function starPath(r) { g.beginPath(); for (let i = 0; i < 10; i++) { const rr = i % 2 ? r * 0.48 : r, a = -Math.PI / 2 + i * Math.PI / 5; g.lineTo(Math.cos(a) * rr, Math.sin(a) * rr); } g.closePath(); }
  function heartPath(r) { g.beginPath(); g.moveTo(0, r * 0.9); g.bezierCurveTo(-r * 1.5, -r * 0.2, -r * 0.6, -r * 1.2, 0, -r * 0.35); g.bezierCurveTo(r * 0.6, -r * 1.2, r * 1.5, -r * 0.2, 0, r * 0.9); g.closePath(); }
  function draw(dt) {
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    // 空からふるもの（ゆき・はなびら・おちば）
    const kind = THEMES[theme].fall;
    if (kind) {
      const want = calm() ? 10 : 30; while (fall.length < want) fall.push({ x: rand(0, w), y: rand(-h, 0), s: rand(0.07, 0.15), v: rand(0.8, 1.7), p: rand(0, TAU) });
      for (const f of fall) {
        f.y += f.v * u * dt * (kind === 'snow' ? 1 : 1.3); f.x += (Math.sin(T * 1.3 + f.p) * 0.5 - 1.1) * u * dt;
        if (f.y > y0 + u * 0.4) { f.y = -u * 0.3; f.x = rand(0, w + 3 * u); } if (f.x < -u) f.x += w + u;
        const r = f.s * u;
        if (kind === 'snow') { g.fillStyle = '#fff'; g.strokeStyle = 'rgba(98,140,180,.55)'; g.lineWidth = 1.2; g.beginPath(); g.arc(f.x, f.y, r, 0, TAU); g.fill(); g.stroke(); }
        else { g.save(); g.translate(f.x, f.y); g.rotate(T * 1.6 + f.p); g.fillStyle = kind === 'petal' ? '#F9A8C8' : (f.p > 3 ? C.orange : C.red); g.strokeStyle = kind === 'petal' ? '#D96A98' : INK; g.lineWidth = 1.2; g.beginPath(); g.ellipse(0, 0, r * 1.5, r * 0.85, 0, 0, TAU); g.fill(); g.stroke(); g.restore(); }
      }
    } else if (fall.length) fall.length = 0;
    // にじの しっぽ
    if (trail.length > 1) {
      g.lineCap = 'round'; const tw = 0.11 * u; g.lineWidth = tw + 0.6;
      for (let c = 0; c < 5; c++) {
        g.strokeStyle = RAINBOW[c];
        for (let i = 1; i < trail.length; i++) { const a = trail[i - 1], b = trail[i]; g.globalAlpha = clamp(1 - b.age / 0.75, 0, 1) * 0.9; g.beginPath(); g.moveTo(a.x, a.y + (c - 2) * tw); g.lineTo(b.x, b.y + (c - 2) * tw); g.stroke(); }
      }
      g.globalAlpha = 1;
    }
    // かけら
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i]; p.life += dt; if (p.life >= p.max) { parts.splice(i, 1); continue; }
      p.vy += p.g * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt;
      const k = p.life / p.max, s = p.size * (1 + p.grow * k);
      g.globalAlpha = k < 0.7 ? 1 : (1 - k) / 0.3; g.fillStyle = p.col; g.strokeStyle = INK; g.lineWidth = 1.6;
      if (p.kind === 'dot') { g.beginPath(); g.arc(p.x, p.y, s, 0, TAU); g.fill(); }
      else if (p.kind === 'puff') { g.globalAlpha *= 0.8; g.beginPath(); g.arc(p.x, p.y, s, 0, TAU); g.fill(); }
      else if (p.kind === 'ring') { g.strokeStyle = p.col; g.lineWidth = Math.max(2, 0.07 * u); g.beginPath(); g.arc(p.x, p.y, s, 0, TAU); g.stroke(); }
      else if (p.kind === 'wave') { g.strokeStyle = p.col; g.lineWidth = Math.max(2.5, 0.08 * u); g.lineCap = 'round'; g.beginPath(); g.arc(p.x - s, p.y, s, -0.75, 0.75); g.stroke(); }
      else if (p.kind === 'streak') { g.strokeStyle = '#FFF6C2'; g.lineWidth = Math.max(2, 0.06 * u); g.lineCap = 'round'; g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(p.x - p.vx * 0.12, p.y - p.vy * 0.12); g.stroke(); }
      else { g.save(); g.translate(p.x, p.y); g.rotate(p.kind === 'heart' ? Math.sin(p.rot) * 0.3 : p.rot);
        if (p.kind === 'star') { starPath(s * 1.5); g.fill(); g.stroke(); }
        else if (p.kind === 'heart') { heartPath(s * 1.5); g.fill(); g.stroke(); }
        else if (p.kind === 'leaf') { g.beginPath(); g.ellipse(0, 0, s * 1.5, s * 0.8, 0, 0, TAU); g.fill(); g.stroke(); }
        else { g.fillRect(-s, -s * 0.55, s * 2, s * 1.1); }   // かみふぶき
        g.restore(); }
    }
    g.globalAlpha = 1;
  }

  /* ----- けしき（山・木と家・地面）を今の大きさで描きなおす ----- */
  function wave(fn, width, step) { let d = ''; for (let x = 0; x <= width + step; x += step) d += `${x ? 'L' : 'M'}${x.toFixed(1)} ${fn(x).toFixed(1)}`; return d; }
  function build() {
    const copies = (P) => Math.ceil(w / (P * u)) + 1;
    // とおくの山
    { const n = copies(TH), W = n * TH * u, H = 4.6 * u;
      const f1 = (x) => H - u * (2.9 + 1.0 * Math.sin(x / u * TAU / TH) + 0.45 * Math.sin(x / u * 2 * TAU / TH + 2)), f2 = (x) => H - u * (1.7 + 0.7 * Math.sin(x / u * TAU / TH + 2.4) + 0.3 * Math.sin(x / u * 3 * TAU / TH));
      elHills.style.cssText = `width:${W}px;height:${H}px;top:${y0 + 0.5 * u - H}px`;
      elHills.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true"><path class="kc-h1" d="${wave(f1, W, 16)}V${H}H0Z" ${ink(3)}/><path class="kc-h2" d="${wave(f2, W, 16)}V${H}H0Z" ${ink(3)}/></svg>`; }
    // 木と家
    { const n = copies(TM), P = TM * u, W = n * P, H = 5.4 * u, k = u / 40; let s = '';
      for (let c = 0; c < n; c++) for (const [x, fn, sc] of MID) s += `<g transform="translate(${(c * P + x * u).toFixed(1)} ${H - 0.1 * u}) scale(${(k * sc).toFixed(3)})">${fn()}</g>`;
      elMid.style.cssText = `width:${W}px;height:${H}px;top:${y0 + 0.45 * u - H}px`;
      elMid.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true">${s}</svg>`; }
    // 地面（でこぼこ）
    { const n = copies(TG), P = TG * u, W = n * P, A = 0.5 * u, H = h - y0 + A, top = (x) => A - gy(x / u) * u; let tufts = '';
      for (let c = 0; c < n; c++) for (const tx of [0.8, 2.9, 4.4, 6.6, 8.1, 10.3]) { const x = c * P + tx * u, yy = top(x) + (0.5 + (tx * 7 % 3) * 0.22) * u, a = 0.13 * u; tufts += `M${(x - a).toFixed(1)} ${(yy - a).toFixed(1)}L${x.toFixed(1)} ${yy.toFixed(1)}L${(x + a).toFixed(1)} ${(yy - a).toFixed(1)}`; }
      elGround.style.cssText = `width:${W}px;height:${H}px;top:${y0 - A}px`;
      elGround.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true"><path class="kc-g1" d="${wave(top, W, 12)}V${H}H0Z"/><path class="kc-g2" d="${wave((x) => top(x) + 1.25 * u, W, 12)}V${H}H0Z"/><path d="${tufts}" fill="none" ${ink(2.6)} opacity=".4"/><path d="${wave(top, W, 12)}" fill="none" ${ink(4)}/></svg>`; }
  }
  function layout() {
    const nw = root.clientWidth, nh = root.clientHeight; if (!nw || !nh || (nw === w && nh === h)) return;
    w = nw; h = nh; u = clamp(Math.min(w, h * 0.9) / 10, 28, 92);
    y0 = h - Math.max(2.3 * u, h * 0.2); maxH = clamp(y0 / u - 3.7, 2.2, 7.5); bxU = w * (w > h ? 0.24 : 0.3) / u; viewU = w / u;
    root.style.setProperty('--u', `${u.toFixed(2)}px`);
    dpr = Math.min(window.devicePixelRatio || 1, 1.5); cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    trail.length = 0; fall.length = 0; build();
    if (!stopLoop) step(0);   // とまっている間に回されても、絵は合わせる
  }

  /* ----- 音 ----- */
  const ding = () => tone(NOTES[noteI++ % NOTES.length], 0.22, 'triangle', 0.1);
  const SND = {
    star: ding,
    balloon: () => { pop(); tone(NOTES[5], 0.12, 'sine', 0.07, 0, 0.05); },
    apple: () => { noise(0.06, 0.08, 2600, 1.2); tone(392, 0.09, 'square', 0.04, -80, 0.03); },
    acorn: () => { tone(330, 0.06, 'square', 0.05); tone(440, 0.08, 'square', 0.05, 0, 0.07); },
    heart: () => { tone(NOTES[2], 0.16, 'sine', 0.1); tone(NOTES[4], 0.24, 'sine', 0.1, 0, 0.1); },
    note: () => melody([NOTES[0], NOTES[2], NOTES[3]], 0.09),
    snow: () => tone(NOTES[7], 0.4, 'sine', 0.08, -120),
    momiji: () => tone(NOTES[3], 0.25, 'sine', 0.09, 60),
    sakura: () => tone(NOTES[6], 0.3, 'sine', 0.08, -60),
    clover: () => { tone(NOTES[1], 0.14, 'triangle', 0.08); tone(NOTES[3], 0.2, 'triangle', 0.08, 0, 0.08); },
  };
  const FRIEND_SND = {
    piyo: () => { tone(1319, 0.08, 'sine', 0.08, 300); tone(1568, 0.1, 'sine', 0.08, 300, 0.1); },
    mimi: () => { tone(659, 0.1, 'triangle', 0.1, 200); tone(880, 0.14, 'triangle', 0.1, 200, 0.12); },
    moko: () => { tone(196, 0.16, 'triangle', 0.14, 40); tone(262, 0.22, 'triangle', 0.14, 30, 0.16); },
    ho: () => { tone(392, 0.22, 'sine', 0.13, -40); tone(330, 0.3, 'sine', 0.13, -30, 0.24); },
    mojapo: () => melody([523, 784, 659, 1047], 0.07, 'square', 0.04),
  };

  /* ----- もの（ほし・ふうせん・わっか・みずたまり・なかま・きのこ・め・とり・ききゅう） ----- */
  const DEF = {
    item: { s: 1.25, html: (o) => st(o.name) }, ring: { s: 2.8, html: ringSVG }, puddle: { s: 2.3, g: 1, sink: 0.3, cy: 0.1, html: puddleSVG },
    friend: { s: 1.9, g: 1, html: (o) => ms(o.name) }, shroom: { s: 1.45, g: 1, sink: 0.06, html: shroomSVG }, sprout: { s: 1.2, g: 1, sink: 0.05, html: (o) => sproutSVG(o.name) },
    bird: { s: 1.5, html: (o) => birdSVG(o.col) }, air: { s: 3.4, html: (o) => airSVG(o.name) },
  };
  function add(kind, x, hgt, extra) {
    if (objs.length >= 30) return null;
    const d = DEF[kind], el = document.createElement('div'), o = { kind, x, h: hgt, el, s: d.s, g: !!d.g, sink: d.sink || 0, cy: d.cy ?? (d.g ? d.s * 0.5 : 0), id: ++seq, vx: 0, sx: 0, sy: 0, ...extra };
    el.className = `kc-o kc-${kind}${d.g ? ' g' : ''}`; el.dataset.k = 'o'; el.dataset.i = o.id; el.style.setProperty('--sz', o.s);
    el.innerHTML = `<div class="kc-in">${d.html(o)}</div>`; el.style.transform = 'translate3d(-999px,0,0)';
    elObjs.appendChild(el); objs.push(o); byId.set(o.id, o); return o;
  }
  const drop = (o, i) => { o.el.remove(); byId.delete(o.id); objs.splice(i, 1); };
  const gone = (o, cls, sec) => { o.done = true; o.el.classList.add(cls); o.die = T + sec; };

  function spawn() {
    const x = cam + viewU + 2; if (x < nextX) return;
    const th = THEMES[theme]; let p = intro.shift(), len = 0;
    if (!p) do p = pick(['arc', 'arc', 'line', 'high', 'high', 'ring', 'puddle', 'puddle', 'friend', 'friend', 'shroom', 'sprouts', 'bird']); while (p === lastP);
    lastP = p;
    if (p === 'arc') { const name = pick(th.items), peak = rand(0.35, 0.95) * maxH; for (let i = 0; i < 4; i++) add('item', x + i * 1.15, 1.0 + peak * Math.sin((i + 0.5) / 4 * Math.PI), { name }); len = 4.6; }
    else if (p === 'line') { for (let i = 0; i < 3; i++) add('item', x + i * 1.4, 0.95, { name: th.items[0] }); len = 4.2; }
    else if (p === 'high') { const n = Math.random() < 0.5 ? 1 : 2; for (let i = 0; i < n; i++) add('item', x + i * 1.6, 1.1 + rand(0.45, 1) * maxH, { name: i ? pick(th.items) : 'balloon', bob: rand(1.5, 2.4) }); len = n * 1.6; }
    else if (p === 'ring') { const hh = 1.2 + rand(0.35, 0.8) * maxH; add('ring', x, hh); add('item', x + 1.6, hh, { name: 'star' }); add('item', x + 2.8, hh - 0.5, { name: 'star' }); len = 3.4; }
    else if (p === 'puddle') { add('puddle', x, 0); len = 2.4; }
    else if (p === 'friend') { add('friend', x, 0, { name: pick(RIDERS.filter((n) => n !== RIDERS[rider])) }); len = 2; }
    else if (p === 'shroom') { add('shroom', x, 0); for (let i = 0; i < 3; i++) add('item', x + 1.5 + i * 1.1, 1.1 + maxH * (0.72 + 0.14 * Math.sin((i + 0.5) / 3 * Math.PI)), { name: pick(th.items) }); len = 4.8; }
    else if (p === 'sprouts') { for (let i = 0; i < 3; i++) add('sprout', x + i * 1.3, 0, { name: pick(['tulip', 'flower', 'clover']) }); len = 3.9; }
    else if (p === 'bird') { add('bird', x + 1, 1.3 + rand(0.5, 1) * maxH, { vx: -1.6, col: pick(BIRD_COL), bob: 3, sky: true }); len = 1; }
    nextX = x + len + rand(2.2, 3.8);
  }

  function collect(o) {
    if (o.done) return; gone(o, 'got', 0.35);
    (SND[o.name] || ding)();
    fx('star', o.sx, o.sy, 5, { sp: 3.4, life: 0.5, size: 0.1, col: [C.yellow, '#FFE27A', '#fff'] });
    gain(o.name);
  }
  function gain(name) {
    const sl = slots[count % SLOTS]; sl.firstElementChild.firstElementChild.setAttribute('href', `#s-${name}`); kick(sl, 'on'); count++; sl.dataset.n = count;
    if (count % SLOTS === 0) { const upTo = count; later(() => celebrate(upTo), 260); }
  }
  // 10 こ集まった：おいわいして、世界がかわり、自転車に かざりが ふえる
  function celebrate(upTo) {
    fanfare(); melody([0, 0, 0, 0, 1047, 1319, 1568], 0.12, 'sine', 0.08); party = 2.6; boost = Math.max(boost, 2.6);
    fx('conf', w / 2, -0.2 * u, 46, { dir: Math.PI / 2, spread: 1.3, sp: 7, g: 5, life: 2.2, size: 0.14, jit: 3 });
    if (!calm()) spin = 1;
    theme = (theme + 1) % THEMES.length; const th = THEMES[theme];
    root.className = `kc t-${th.id}${mode ? ` m-${mode}` : ''}`; skies.forEach((s, i) => s.classList.toggle('on', i === theme));
    elBadge.innerHTML = st(th.badge); kick(elBadge, 'show');
    deco++; if (deco <= 6) elBike.classList.add(`d${deco}`); else { rider = (rider + 1) % RIDERS.length; setRider(); }
    slots.forEach((s, i) => later(() => { if (+s.dataset.n <= upTo) s.classList.remove('on'); }, 500 + i * 70));   // おいわいの間に集めた分は のこす
    for (const o of objs) if (o.kind === 'friend' && !o.done) kick(o.el, 'hop');
    nextShoot = T + 2;
  }
  function setRider() { q('.kc-rider').setAttribute('href', `#m-${RIDERS[rider]}`); elBike.dataset.r = RIDERS[rider]; }

  function ringPass(o, byTap) {
    kick(o.el, 'spin'); melody([NOTES[0], NOTES[2], NOTES[3], NOTES[5]], 0.07, 'triangle', 0.09);
    fx('star', o.sx, o.sy, 10, { sp: 5, life: 0.7, size: 0.11, col: RAINBOW });
    if (!byTap) { o.done = true; boost = Math.max(boost, 2.4); gain('rainbow'); } else o.tap = T;
  }
  function splash(o, byTap) {
    kick(o.el, 'splash'); o.last = T;
    noise(0.28, 0.1, 900, 0.7); tone(220, 0.18, 'sine', 0.08, -110);
    fx('dot', o.sx, o.sy - 0.1 * u, 12, { dir: -Math.PI / 2, spread: 0.9, sp: 7, g: 16, life: 0.7, size: 0.1, col: ['#7CC8F2', '#BFE6FF', '#45A3E6'] });
    if (!byTap) { sq = 0.8; kick(elBike, 'wet'); }
  }
  function cheer(o) { o.cheered = true; kick(o.el, 'hop'); FRIEND_SND[o.name]?.(); fx('heart', o.sx, o.sy - 0.9 * u, 2, { dir: -Math.PI / 2, spread: 0.4, sp: 2.6, g: -1, life: 1, size: 0.13, col: [C.pink, C.red] }); }
  function poke(o) {
    kick(o.el, 'flip'); FRIEND_SND[o.name]?.(); tone(NOTES[(o.id + (o.n = (o.n || 0) + 1)) % NOTES.length], 0.18, 'triangle', 0.07, 0, 0.3);
    fx(o.n % 2 ? 'heart' : 'star', o.sx, o.sy - 0.9 * u, 4, { dir: -Math.PI / 2, spread: 0.7, sp: 4, g: 2, life: 0.9, size: 0.13, col: [C.pink, C.yellow, C.red] });
  }
  function boing(o, byTap) {
    kick(o.el, 'boing'); o.last = T; tone(196, 0.3, 'sine', 0.13, 420); tone(392, 0.2, 'triangle', 0.05, 500, 0.04);
    fx('dot', o.sx, o.sy - 0.5 * u, 6, { dir: -Math.PI / 2, spread: 1, sp: 3, g: 4, life: 0.6, size: 0.07, col: ['#fff', '#FFE27A'] });
    if (!byTap) { vy = Math.sqrt(2 * GRAV * maxH * 0.92); y = Math.max(y, 0.06); sq = -0.8; }
  }
  function bloom(o) {
    if (o.bloomed) { kick(o.el, 'wig'); tone(NOTES[o.ni], 0.18, 'sine', 0.09); return; }
    o.bloomed = true; o.ni = [0, 2, 3, 5, 4, 2][bloomI++ % 6]; o.el.classList.add('open'); tone(NOTES[o.ni], 0.3, 'sine', 0.1); tone(NOTES[o.ni] * 2, 0.2, 'sine', 0.04, 0, 0.05);
    fx('leaf', o.sx, o.sy - 0.5 * u, 4, { dir: -Math.PI / 2, spread: 1, sp: 3, g: 6, life: 0.6, size: 0.07, col: [C.green, '#8ED46A'] });
  }
  function tweet(o) {
    if (T - (o.last || -9) < 0.5) return; o.last = T; kick(o.el, 'loop');
    tone(1760, 0.07, 'sine', 0.07, 500); tone(2093, 0.07, 'sine', 0.07, 400, 0.1); tone(1760, 0.1, 'sine', 0.07, 600, 0.2);
    fx('star', o.sx, o.sy, 3, { dir: -Math.PI / 2, spread: 0.8, sp: 3, g: 3, life: 0.8, size: 0.08, col: [o.col, '#fff'] });
  }
  function shower(o) {
    if (T - (o.last || -9) < 1.2) return; o.last = T; kick(o.el, 'sway');
    NOTES.forEach((f, i) => tone(f, 0.25, 'sine', 0.07, 0, i * 0.06));
    fx('star', o.sx, o.sy + 0.6 * u, 16, { dir: Math.PI / 2, spread: 1, sp: 4, g: 7, life: 1.3, size: 0.13, col: [C.yellow, '#FFE27A', C.pink, '#fff'] });
    for (let i = 0; i < 3; i++) later(() => gain(pick(THEMES[theme].items)), 200 + i * 180);
  }
  const REACT = { item: collect, ring: (o) => ringPass(o, true), puddle: (o) => splash(o, true), friend: poke, shroom: (o) => boing(o, true), sprout: bloom, bird: tweet, air: shower };

  /* ----- さわったとき（もの以外：たいよう・くも・いえ・き・じてんしゃ・ほしの あな） ----- */
  const pt = (el) => { const r = el.getBoundingClientRect(), s = root.getBoundingClientRect(); return [r.left + r.width / 2 - s.left, r.top + r.height / 2 - s.top]; };
  const TOUCH = {
    sun(el) {
      const [x, yy] = pt(el); kick(elSunBox, 'pop');
      if (THEMES[theme].id === 'night') { tone(262, 0.6, 'sine', 0.09); tone(392, 0.7, 'sine', 0.07, 0, 0.12); tone(523, 0.8, 'sine', 0.06, 0, 0.26); fx('star', x, yy, 8, { sp: 4, g: 1, life: 1.1, size: 0.1, col: ['#FFE27A', '#fff'] }); }
      else { sunFace = (sunFace + 1) % 3; elSunBox.dataset.f = sunFace; melody([NOTES[sunFace], NOTES[sunFace + 2], NOTES[sunFace + 4]], 0.08, 'triangle', 0.09); fx('dot', x, yy, 10, { sp: 5, g: 0, life: 0.6, size: 0.09, col: [C.yellow, C.orange, '#FFE27A'] }); }
    },
    cloud(el) {
      const c = clouds[+el.dataset.i], [x, yy] = pt(el); c.taps++; kick(el, 'squish'); el.classList.add('hi'); c.hi = T + 1.6;
      tone(294 + c.i * 40, 0.22, 'sine', 0.11, 120); noise(0.5, 0.05, 2400, 0.6, 0.05);
      const snowy = THEMES[theme].id === 'snow';
      fx('dot', x, yy + 0.5 * c.s * 0.25 * u, 9, { dir: Math.PI / 2, spread: 0.25, sp: 3, g: snowy ? 2 : 14, life: 1, size: snowy ? 0.09 : 0.07, jit: 0.6, col: snowy ? ['#fff'] : ['#7CC8F2', '#45A3E6'] });
      for (let i = 0; i < 3; i++) tone(NOTES[7 - i * 2], 0.07, 'sine', 0.04, 0, 0.18 + i * 0.11);
      if (c.taps % 3 === 0) { melody([NOTES[0], NOTES[1], NOTES[2], NOTES[3], NOTES[4]], 0.07, 'sine', 0.08); fx('ring', x, yy, 5, { sp: 0, g: 0, life: 0.9, size: 0.3, grow: 5, col: RAINBOW }); }
    },
    tw(el) { const [x, yy] = pt(el); kick(el, 'pop'); tone(NOTES[(+el.dataset.i + 2) % NOTES.length] * 2, 0.5, 'sine', 0.07); fx('star', x, yy, 4, { sp: 2.5, g: 0, life: 0.7, size: 0.07, col: ['#FFE27A', '#fff'] }); },
    tree(el, e) {
      kick(el, 'shake'); noise(0.25, 0.07, 3200, 0.5); tone(NOTES[1], 0.1, 'triangle', 0.05, -60, 0.05);
      const s = root.getBoundingClientRect(), id = THEMES[theme].id;
      fx(id === 'snow' ? 'dot' : 'leaf', e.clientX - s.left, e.clientY - s.top, 6, { dir: Math.PI / 2, spread: 1.2, sp: 2.5, g: 6, life: 1, size: 0.09, jit: 0.4, col: id === 'snow' ? ['#fff'] : id === 'sakura' ? ['#F9A8C8', '#F6C6DA'] : id === 'sunset' ? [C.orange, C.red] : [C.green, '#8ED46A'] });
    },
    house(el) {
      const [x, yy] = pt(el), on = el.classList.toggle('lit'); kick(el, 'bump');
      tone(on ? 784 : 659, 0.22, 'sine', 0.1); tone(on ? 659 : 523, 0.34, 'sine', 0.1, 0, 0.2);
      fx('puff', x + 0.5 * u, yy - 1.3 * u, 3, { dir: -Math.PI / 2, spread: 0.3, sp: 1.6, g: -1, life: 1.2, size: 0.16, grow: 1.2, col: ['#fff'] });
    },
    bike() {
      tone(1568, 0.12, 'triangle', 0.09); tone(1568, 0.25, 'triangle', 0.09, 0, 0.14); tone(2093, 0.3, 'sine', 0.04, 0, 0.14);
      rider = (rider + 1) % RIDERS.length; setRider(); sq = -0.7; kick(elBike, 'ring');
      const bxp = bxU * u, byp = y0 - gy(cam + bxU) * u - y * u; fx('star', bxp, byp - 1.6 * u, 6, { sp: 4, life: 0.6, size: 0.1 });
      for (const o of objs) if (o.kind === 'friend' && o.name === RIDERS[rider]) { o.name = RIDERS[(rider + RIDERS.length - 1) % RIDERS.length]; o.el.querySelector('use').setAttribute('href', `#m-${o.name}`); }
    },
    slot(el) { kick(el, 'wig'); tone(NOTES[+el.dataset.i % NOTES.length], 0.16, 'triangle', 0.08); },
  };

  /* ----- はねる ----- */
  function firstInput() { idle = 0; if (!elHint.hidden) elHint.hidden = true; hinted = true; }
  function hop(p, silentHop) {
    if (y < 0.06) { vy = Math.sqrt(2 * GRAV * (1.15 + 1.0 * p)); y = 0.06; sq = -0.7; }
    else vy = Math.max(vy, 5.5 + 2 * p);   // 空中でも ぱたぱた できる
    if (!silentHop) tone(330 + 60 * Math.round(clamp(y / maxH, 0, 1) * 6), 0.2, 'triangle', 0.08, 240);
    const bxp = bxU * u, byp = y0 - gy(cam + bxU) * u - y * u; fx('puff', bxp - 0.6 * u, byp - 0.1 * u, 3, { dir: Math.PI, spread: 0.6, sp: 1.5, g: -0.5, life: 0.45, size: 0.13, grow: 1, col: ['#fff'] });
  }
  function land(v) {
    sq = clamp(-v / 13, 0.35, 1); noise(0.09, 0.07, 260, 0.6); tone(131, 0.08, 'sine', 0.06, -30);
    const bxp = bxU * u, byp = y0 - gy(cam + bxU) * u; fx('puff', bxp, byp - 0.05 * u, 4, { dir: -Math.PI / 2, spread: 1.5, sp: 2, g: 0, life: 0.4, size: 0.12, grow: 1, col: ['#fff'] });
  }

  /* ----- 毎フレーム ----- */
  function step(dt) {
    T += dt;
    // こえ：まわりの音（floor）より大きいぶんだけを「こえ」とみなす。floor はゆっくり追いかける
    let voice = 0;
    if (mic && running) {
      const raw = mic.level(minna ? 2.2 : 4.5), m = [0.12, 0.07, 0.035][sens], r = [0.55, 0.38, 0.24][sens];
      if (calib > 0) { calib -= dt; const k = Math.min(1, dt * 5); floor += (raw - floor) * k; dev += (Math.abs(raw - floor) - dev) * k; }
      else {
        const above = raw - floor - 2 * dev - m;
        floor += (raw - floor) * Math.min(1, raw < floor ? dt * 2.5 : dt / (above > 0 ? 20 : 3));
        if (above <= 0) dev += (Math.abs(raw - floor) - dev) * Math.min(1, dt / (raw < floor ? 0.7 : 2));
        // 自分の音が鳴っている間は、声の「はじまり」だけ少しきびしく（もう出ている声は そのまま つづく）
        const gate = !voicing && performance.now() < sndUntil ? [0.14, 0.1, 0.06][sens] : 0;
        if (above > gate) voice = 0.14 + 0.86 * clamp(above / r, 0, 1);   // ちいさな声でも、ちゃんと はねる
      }
      if (voice > 0) { silent = 0; if (!voicing) { voicing = true; firstInput(); if (y < 0.06) hop(voice, true); } idle = 0; }
      else if ((silent += dt) > 0.1) voicing = false;
    }
    // タッチ：おしている間は ふわっと上がる。長くおすほど高い（ずっと おしっぱなしだと、ゆっくり下りる）
    let td = 0;
    for (const p of presses.values()) { const a = T - p.t; let d = 0.15 + 0.85 * clamp(a / 0.55, 0, 1); if (a > 2.4) d *= clamp(1 - (a - 2.4) / 0.8, 0, 1); td = Math.max(td, d); }
    const drive = running ? Math.max(voice, td) : 0;
    shown += (drive - shown) * Math.min(1, dt * 12);

    // じてんしゃ
    if (drive > 0 && y > 0.05) { const hT = (0.28 + 0.72 * drive) * maxH; vy += clamp(34 * (hT - y) - 10 * vy, -GRAV, 70) * dt; }
    else if (drive > 0) { vy = Math.max(vy, 4 + 4 * drive); y = 0.06; }   // 声や指がつづいていれば、おりても また ふわっと上がる
    else vy -= GRAV * dt;
    y += vy * dt;
    if (y <= 0) { if (vy < -5) land(vy); y = 0; vy = 0; }
    if (y > maxH + 0.4) { y = maxH + 0.4; vy = Math.min(vy, 0); }
    if (boost > 0) boost -= dt; if (party > 0) party -= dt;
    const sp = SPEED * (boost > 0 ? 1.18 : 1); cam += sp * dt;
    const bw = bxU + cam, air = y > 0.05, bxp = bxU * u, byp = y0 - gy(bw) * u - y * u;
    const want = air ? clamp(-vy * 1.7, -20, 14) : -Math.atan(slope(bw)) * 57.3; tilt += (want - tilt) * Math.min(1, dt * 10);
    sq += (0 - sq) * Math.min(1, dt * 9);
    let rot = tilt; if (spin > 0) { spin = Math.max(0, spin - dt / 0.8); rot -= (1 - spin) * (2 - (1 - spin)) * 360; if (!air && spin < 0.9) { vy = 9; y = 0.06; } }
    const BW = 2.6 * u, BH = BW * 200 / 220, wob = air && drive > 0 ? Math.sin(T * 9) * 0.03 * u : 0;
    elBike.style.transform = `translate3d(${(bxp - BW / 2).toFixed(1)}px,${(byp - BH * 0.985 + wob).toFixed(1)}px,0) rotate(${rot.toFixed(1)}deg) scale(${(1 + 0.1 * sq).toFixed(3)},${(1 - 0.14 * sq).toFixed(3)})`;
    const sh = clamp(1 - y / (maxH + 1) * 0.6, 0.3, 1);
    elShadow.style.transform = `translate3d(${(bxp - u).toFixed(1)}px,${(y0 - gy(bw) * u - 0.14 * u).toFixed(1)}px,0) scale(${sh.toFixed(2)})`; elShadow.style.opacity = (0.28 * sh).toFixed(2);
    wheelA = (wheelA + sp / 0.39 * dt * 57.3) % 360; const wt = `rotate(${wheelA.toFixed(0)}deg)`; wheels[0].style.transform = wt; wheels[1].style.transform = wt; pedal.style.transform = `rotate(${(wheelA * 0.5).toFixed(0)}deg)`;

    // たいよう（つき）は こえメーター：声が大きいほど ふくらんで、口をあける
    const sunS = 1 + (calm() ? 0.3 : 0.6) * shown; elSun.style.transform = `scale(${sunS.toFixed(3)}) rotate(${(calm() ? 0 : Math.sin(T * 0.8) * 4 + shown * 10).toFixed(1)}deg)`;
    const mo = `scale(${(1 + shown * 0.9).toFixed(2)},${(0.7 + shown * 2).toFixed(2)})`; mouths[0].style.transform = mo; mouths[1].style.transform = mo;

    // けしき
    elHills.style.transform = `translate3d(${(-(cam * 0.2 * u) % (TH * u)).toFixed(1)}px,0,0)`;
    elMid.style.transform = `translate3d(${(-(cam * 0.55 * u) % (TM * u)).toFixed(1)}px,0,0)`;
    elGround.style.transform = `translate3d(${(-(cam * u) % (TG * u)).toFixed(1)}px,0,0)`;
    for (const c of clouds) {
      const cw = c.s * u, span = w + cw * 1.6; let x = (c.x * span - (cam * 0.07 + T * c.drift) * u) % span; if (x < 0) x += span;
      c.el.style.transform = `translate3d(${(x - cw * 1.3).toFixed(1)}px,${((c.y + Math.sin(T * 0.6 + c.i) * 0.08) * u * (h > w ? 1.5 : 1)).toFixed(1)}px,0)`;
      if (c.hi && T > c.hi) { c.hi = 0; c.el.classList.remove('hi'); }
    }

    // もの
    if (running) spawn();
    for (let i = objs.length - 1; i >= 0; i--) {
      const o = objs[i]; if (o.vx) o.x += o.vx * dt;
      const hit = Math.max(64, o.s * u), hh = o.h + (o.bob ? Math.sin(T * o.bob + o.id) * 0.14 : 0), sx = (o.x - cam) * u, top = y0 - (o.sky ? 0 : gy(o.x) * u) - hh * u;
      o.sx = sx; o.sy = top - o.cy * u;
      o.el.style.transform = `translate3d(${(sx - hit / 2).toFixed(1)}px,${(o.g ? top - hit + o.sink * u : top - hit / 2).toFixed(1)}px,0)`;
      if (sx < -hit - 2 * u || sx > w + 8 * u || (o.die && T > o.die)) { drop(o, i); continue; }
      if (o.done) continue;
      const dx = o.x - bw, dy = hh - (y + 1.1);
      switch (o.kind) {
        case 'item': if (Math.abs(dx) < 1.0 && Math.abs(dy) < 1.2) collect(o); break;
        case 'ring': if (Math.abs(dx) < 0.45 && Math.abs(dy) < 1.35) ringPass(o); break;
        case 'puddle': if (Math.abs(dx) < 0.7 && y < 0.3 && T - (o.last || -9) > 1) splash(o); break;
        case 'friend': if (dx < 4.5 && !o.near) { o.near = true; o.el.classList.add('wave'); } if (dx < 0.4 && !o.cheered) cheer(o); break;
        case 'shroom': if (Math.abs(dx) < 0.55 && y < 0.4 && T - (o.last || -9) > 1) boing(o); break;
        case 'sprout': if (dx < 0.3 && !o.bloomed) bloom(o); break;
        case 'bird': if (Math.abs(dx) < 1.0 && Math.abs(dy) < 1.1) tweet(o); break;
        case 'air': if (Math.abs(dx) < 1.5 && Math.abs(dy) < 1.7) shower(o); break;
      }
    }
    if (running) {
      // ときどき くる とくべつなもの：ききゅう（さわると ほしの あめ）、よるの ながれぼし
      if (T > nextAir) { nextAir = T + rand(30, 44); add('air', cam + viewU + 2.5, Math.min(maxH + 2.6, y0 / u - 2.2), { vx: 2.2, bob: 1.2, name: pick(RIDERS.filter((n) => n !== RIDERS[rider])), sky: true }); tone(NOTES[4], 0.3, 'sine', 0.05); tone(NOTES[6], 0.4, 'sine', 0.05, 0, 0.2); }
      if (THEMES[theme].id === 'night' && T > nextShoot) { nextShoot = T + rand(5, 9); fx('streak', rand(0.4, 1) * w, rand(0.02, 0.2) * y0, 1, { dir: Math.PI * 0.82, spread: 0.05, sp: 16, g: 0, life: 0.9 }); tone(NOTES[7] * 1.5, 0.5, 'sine', 0.04, -900); }
      // こえの わっか（口から でる）・にじの しっぽ・ふわふわの けむり
      if (voice > 0 && (waveAcc += dt * (5 + 7 * voice)) > 1) { waveAcc = 0; fx('wave', bxp + 0.75 * u, byp - 1.75 * u, 1, { dir: -0.25, spread: 0.1, sp: 4.5, g: 0, life: 0.5, size: 0.14 + 0.2 * voice, grow: 1.6, col: [C.orange, C.pink, C.yellow] }); }
      if (air && td > 0 && (puffAcc += dt * 14) > 1) { puffAcc = 0; fx('puff', bxp - 0.5 * u, byp - 0.1 * u, 1, { dir: Math.PI * 0.6, spread: 0.3, sp: 2, g: 2, life: 0.4, size: 0.1 + 0.08 * td, grow: 0.8, col: ['#fff'] }); }
      for (let i = trail.length - 1; i >= 0; i--) { const p = trail[i]; p.age += dt; p.x -= sp * u * dt; if (p.age > 0.75) trail.splice(i, 1); }
      if ((boost > 0 || (air && drive > 0.75)) && (trailAcc += dt) > 0.035) { trailAcc = 0; trail.push({ x: bxp - 0.95 * u, y: byp - 0.75 * u, age: 0 }); }
      // しばらく だれも さわらなければ、もういちど 手の合図を出す
      if ((idle += dt) > 9 && elHint.hidden && hinted && !presses.size) { elHint.hidden = false; elHint.classList.add('again'); idle = 0; }
    }
    draw(dt);
    if (location.hash === '#kcdebug') root.dataset.dbg = `${voice.toFixed(2)}|${floor.toFixed(3)}|${y.toFixed(2)}|${count}|${objs.length}|${parts.length}`;
  }

  /* ----- 入力 ----- */
  function down(e) {
    if (e.target.closest('.kc-card, .kc-adult')) return;
    e.preventDefault(); if (!running) return;
    firstInput();
    const t = e.target.closest('[data-k]');
    if (t && t.dataset.k === 'o') { const o = byId.get(+t.dataset.i); if (o) { REACT[o.kind](o); return; } }
    else if (t && TOUCH[t.dataset.k]) { TOUCH[t.dataset.k](t, e); return; }
    presses.set(e.pointerId, { t: T }); try { root.setPointerCapture(e.pointerId); } catch { /* つかめなくても遊べる */ }
    hop(0.3);
    if (!calm()) { const s = root.getBoundingClientRect(); fx('ring', e.clientX - s.left, e.clientY - s.top, 1, { sp: 0, g: 0, life: 0.4, size: 0.2, grow: 3, col: ['#fff'] }); }
  }
  const up = (e) => presses.delete(e.pointerId);
  const keyDown = (e) => { if (e.code !== 'Space' || !running || e.target.closest?.('button, input')) return; e.preventDefault(); if (e.repeat || presses.has('key')) return; firstInput(); presses.set('key', { t: T }); hop(0.3); };
  const keyUp = (e) => { if (e.code === 'Space') presses.delete('key'); };
  const noMenu = (e) => e.preventDefault();
  root.addEventListener('pointerdown', down); root.addEventListener('pointerup', up); root.addEventListener('pointercancel', up); root.addEventListener('lostpointercapture', up);
  root.addEventListener('contextmenu', noMenu); root.addEventListener('gesturestart', noMenu); root.addEventListener('dblclick', noMenu);
  window.addEventListener('keydown', keyDown); window.addEventListener('keyup', keyUp);

  /* ----- はじまり ----- */
  function say(...lines) { elSay.innerHTML = lines.map((t) => `<span>${t}</span>`).join(''); elSay.hidden = false; later(() => { elSay.hidden = true; }, 4500); }
  function setMode(m) {
    mode = m; root.classList.remove('m-mic', 'm-touch'); root.classList.add(`m-${m}`);
    q('.kc-adult').hidden = false; q('.kc-sens').dataset.s = sens; q('.kc-minna').setAttribute('aria-pressed', String(minna));
  }
  function begin(m) {
    setMode(m); q('.kc-card').hidden = true;
    if (!running) { running = true; nextX = cam + viewU + 0.5; nextAir = T + 14; }
    elHint.querySelector('b').textContent = m === 'mic' ? 'おおきな こえで わー！' : 'がめんを タッチ！'; elHint.classList.remove('again'); elHint.hidden = false; hinted = false; idle = 0;
    melody([NOTES[0], NOTES[2], NOTES[4]], 0.09, 'triangle', 0.08);
  }
  let asking = false;
  async function goMic() {
    if (asking || mic) { if (mic) begin('mic'); return; } asking = true;
    try {
      const mm = await openMic(); if (dead) { mm.stop(); return; }
      mic = mm; calib = 1; floor = 0; dev = 0; voicing = false; begin('mic');
    } catch { if (dead) return; begin('touch'); say('マイクが つかえないみたい。', 'タッチで あそぼうね'); }
    asking = false;
  }
  q('.kc-go-mic').addEventListener('click', goMic);
  q('.kc-go-tap').addEventListener('click', () => begin('touch'));
  q('.kc-all input').addEventListener('change', (e) => { minna = e.target.checked; });
  q('.kc-tomic').addEventListener('click', goMic);
  q('.kc-sens').addEventListener('click', (e) => { sens = (sens + 1) % 3; e.currentTarget.dataset.s = sens; tone(NOTES[sens * 2], 0.12, 'triangle', 0.06); });
  q('.kc-minna').addEventListener('click', (e) => { minna = !minna; e.currentTarget.setAttribute('aria-pressed', String(minna)); calib = 0.6; tone(NOTES[minna ? 3 : 1], 0.12, 'triangle', 0.06); });

  // 見えていない間は止める（電池と、もどったときの びっくりを ふせぐ）
  const run = () => { if (!stopLoop && !document.hidden && !dead) stopLoop = loop((dt) => step(dt)); };
  const halt = () => { stopLoop?.(); stopLoop = null; presses.clear(); };
  const vis = () => (document.hidden ? halt() : run());
  document.addEventListener('visibilitychange', vis);
  const ro = new ResizeObserver(layout); ro.observe(root);
  layout(); setRider(); run();

  return () => {
    dead = true; halt(); ro.disconnect(); for (const id of timers) clearTimeout(id); timers.clear();
    document.removeEventListener('visibilitychange', vis); window.removeEventListener('keydown', keyDown); window.removeEventListener('keyup', keyUp);
    try { mic?.stop(); } catch { /* もう止まっている */ } mic = null;
    objs.length = 0; byId.clear(); parts.length = 0; root.remove();
  };
}

/** あそびばの入口の絵 */
const art = () => `<span class="kc-art">${bikeSVG('piyo')}<svg class="kc-art-fx" viewBox="0 0 104 104" aria-hidden="true"><g fill="none" stroke="${C.orange}" stroke-width="4" stroke-linecap="round"><path d="M78 30Q84 38 78 46"/><path d="M86 24Q96 38 86 52"/></g><use href="#s-star" x="2" y="2" width="30" height="30"/></svg></span>`;

export default { id: 'chari', name: 'こえチャリ', color: 'yellow', art, start };
