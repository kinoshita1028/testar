// かくれんぼ：かくれる場所をさわると、なかまが「ばあ！」と出てくる。いない場所からは、たのしいものが出る。
// まちがいは ない。ぜんぶ見つけると パーティーをして、場面をかえて また かくれる。
// いちばん小さい子むけに「いない いない ばあ」もある（右上の絵のボタンで きりかえ）。
import { tone, noise, melody, NOTES, pop, fanfare, rand, pick, clamp, at, reduceMotion, mascot, sticker, burst } from './kit.js';

const INK = '#3B2A1F';
const S3 = `stroke="${INK}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"`;
const S2 = `stroke="${INK}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"`;
// なかまごとの声と、顔の場所（目・口・頭のてっぺん。かざりを のせるのに使う）。ct は絵の上のすきま
const WHO = {
  mimi: { voice: [784, 1047], type: 'sine', ct: 5, paw: '#FFFFFF', ex: [51, 69], ey: 73, mx: 60, my: 81, top: 48 },
  piyo: { voice: [1319, 1175, 1319], type: 'triangle', ct: 12, paw: '#F7C531', ex: [50, 72], ey: 58, mx: 61, my: 65, top: 25 },
  mojapo: { voice: [659, 784, 880, 1047], type: 'sine', ct: 15, paw: '#F5902A', ex: [54, 69], ey: 70, mx: 62, my: 78, top: 31 },
  moko: { voice: [392, 330], type: 'triangle', ct: 15, paw: '#A9733F', ex: [52, 70], ey: 62, mx: 61, my: 76, top: 34 },
  ho: { voice: [523, 0, 523], type: 'sine', ct: 13, paw: '#45A3E6', ex: [48, 73], ey: 60, mx: 60, my: 74, top: 29 },
};
const IDS = Object.keys(WHO);
const BUSH = 'M10 116C0 104 4 88 17 84C12 66 30 54 45 62C50 42 80 42 84 62C99 54 116 68 105 86C117 92 119 106 110 116Z';
const leafMarks = (d) => `<path d="${d}" fill="none" stroke="#3F8F33" stroke-width="3" stroke-linecap="round"/>`;

// かくれる場所（120×120 の絵）。kk-p1 / kk-p2 は、ひらくときに うごく部分
const KINDS = {
  bush: { front: `<path d="${BUSH}" fill="#5DB548" ${S3}/>${leafMarks('M28 94q6-8 13 0M72 86q6-8 13 0M50 106q6-8 13 0')}<circle cx="24" cy="102" r="4.500" fill="#E8473B" ${S2}/><circle cx="96" cy="100" r="4.500" fill="#E8473B" ${S2}/>`, snd: () => noise(0.28, 0.07, 3200, 0.7) },
  box: { front: `<path d="M14 56H106V110a6 6 0 0 1-6 6H20a6 6 0 0 1-6-6Z" fill="#D9A566" ${S3}/><path d="M54 57h12v58H54z" fill="#F0D6A4"/><use href="#s-star" x="22" y="74" width="24" height="24"/><g class="kk-p1"><path d="M14 56L6 46H56L60 56Z" fill="#C48F52" ${S3}/></g><g class="kk-p2"><path d="M106 56L114 46H64L60 56Z" fill="#C48F52" ${S3}/></g>`, snd: () => { tone(170, 0.1, 'square', 0.05, -40); noise(0.1, 0.06, 500, 0.8); } },
  pot: { front: `<g class="kk-p1"><path d="M36 60C30 44 32 30 38 22" fill="none" stroke="#3F8F33" stroke-width="5" stroke-linecap="round"/><path d="M33 46C22 44 18 36 18 30C28 30 34 36 33 46Z" fill="#5DB548" ${S3}/><use href="#s-tulip" x="22" y="-6" width="34" height="34"/></g><path d="M14 62H106L97 110a7 7 0 0 1-7 6H30a7 7 0 0 1-7-6Z" fill="#E07A4A" ${S3}/><rect x="6" y="50" width="108" height="15" rx="6" fill="#F0935F" ${S3}/><circle cx="40" cy="88" r="5" fill="#F7C531"/><circle cx="60" cy="98" r="5" fill="#fff"/><circle cx="80" cy="88" r="5" fill="#F7C531"/>`, snd: () => tone(262, 0.22, 'triangle', 0.09, -60) },
  basket: { front: `<path d="M12 62H108L100 108a8 8 0 0 1-8 8H28a8 8 0 0 1-8-8Z" fill="#E9B95E" ${S3}/><path d="M17 78q11 7 21.500 0t21.500 0t21.500 0t21.500 0M20 95q10 7 20 0t20 0t20 0t20 0" fill="none" stroke="#B98432" stroke-width="3" stroke-linecap="round"/><g class="kk-p1"><path d="M8 64Q60 26 112 64Z" fill="#F2CC7A" ${S3}/><circle cx="60" cy="42" r="6" fill="#E8473B" ${S3}/></g>`, snd: () => { tone(330, 0.12, 'triangle', 0.08, 120); noise(0.12, 0.04, 1500, 2); } },
  hat: { front: `<g class="kk-p1"><path d="M22 96C20 52 34 22 60 22S100 52 98 96Z" fill="#F7C531" ${S3}/><path d="M22 80C40 88 80 88 98 80V96H22Z" fill="#E8473B" ${S3}/><ellipse cx="60" cy="98" rx="56" ry="11" fill="#FBD75E" ${S3}/><use href="#s-flower" x="66" y="62" width="26" height="26"/></g>`, snd: () => tone(523, 0.14, 'sine', 0.09, 300) },
  curtain: { back: `<rect x="14" y="24" width="92" height="84" rx="4" fill="#6B4A8E" ${S3}/><use href="#s-star" x="22" y="34" width="14" height="14" opacity=".7"/><use href="#s-star" x="84" y="42" width="12" height="12" opacity=".7"/>`, front: `<g class="kk-p1"><path d="M16 28H60V104H16Z" fill="#E8473B" ${S3}/><path d="M30 34V100M45 34V100" fill="none" stroke="#B9342B" stroke-width="3" stroke-linecap="round"/></g><g class="kk-p2"><path d="M60 28H104V104H60Z" fill="#E8473B" ${S3}/><path d="M75 34V100M90 34V100" fill="none" stroke="#B9342B" stroke-width="3" stroke-linecap="round"/></g><path d="M8 18H112V30Q103 40 95 30Q86 40 77 30Q69 40 60 30Q51 40 43 30Q34 40 25 30Q17 40 8 30Z" fill="#F7C531" ${S3}/><rect x="6" y="102" width="108" height="14" rx="6" fill="#A9733F" ${S3}/>`, snd: () => { noise(0.3, 0.045, 1800, 0.8); tone(440, 0.25, 'sine', 0.05, 300); } },
  cloud: { front: `<g class="kk-p1"><path d="M24 102C6 102 0 82 14 72C8 52 30 40 46 50C54 28 88 30 92 52C110 48 122 72 106 84C114 96 102 104 92 102Z" fill="#fff" ${S3}/><path d="M42 76q5 5 10 0M68 76q5 5 10 0M56 87q4 3 8 0" fill="none" ${S3}/><circle cx="35" cy="85" r="5" fill="#FFB3CF" opacity=".8"/><circle cx="85" cy="85" r="5" fill="#FFB3CF" opacity=".8"/></g>`, snd: () => tone(880, 0.4, 'sine', 0.05, -300) },
  tree: { front: `<path d="M49 116C54 100 53 88 50 76H70C67 88 66 100 71 116Z" fill="#A9733F" ${S3}/><g class="kk-p1"><path d="M60 2C86 -2 106 16 102 36C118 46 112 74 90 76C80 88 40 88 30 76C8 74 2 46 18 36C14 16 34 -2 60 2Z" fill="#5DB548" ${S3}/><use href="#s-apple" x="20" y="36" width="22" height="22"/><use href="#s-apple" x="76" y="18" width="22" height="22"/>${leafMarks('M46 28q6-7 12 0M64 58q6-7 12 0')}</g>`, snd: () => { noise(0.35, 0.07, 2600, 0.7); tone(196, 0.12, 'triangle', 0.05); } },
};
const FROG = `<svg viewBox="0 0 64 64"><ellipse cx="14" cy="56" rx="8" ry="4" fill="#5DB548" ${S2}/><ellipse cx="50" cy="56" rx="8" ry="4" fill="#5DB548" ${S2}/><ellipse cx="32" cy="42" rx="22" ry="16" fill="#5DB548" ${S3}/><circle cx="20" cy="24" r="9" fill="#5DB548" ${S3}/><circle cx="44" cy="24" r="9" fill="#5DB548" ${S3}/><circle cx="20" cy="24" r="3.500" fill="${INK}"/><circle cx="44" cy="24" r="3.500" fill="${INK}"/><path d="M22 44q10 8 20 0" fill="none" ${S3}/></svg>`;
const BALL = `<svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="26" fill="#fff"/><path d="M32 6A26 26 0 0 1 58 32H32Z" fill="#E8473B"/><path d="M32 58A26 26 0 0 1 6 32H32Z" fill="#45A3E6"/><path d="M58 32A26 26 0 0 1 32 58V32Z" fill="#F7C531"/><circle cx="32" cy="32" r="26" fill="none" ${S3}/><circle cx="32" cy="32" r="5" fill="#fff" ${S2}/></svg>`;
const SPRING = `<svg viewBox="0 0 64 64"><path d="M32 62L16 56L48 50L16 44L48 38L32 32" fill="none" stroke="#9061CF" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><use href="#s-star" x="14" y="0" width="36" height="36"/></svg>`;
const HAND = `<svg viewBox="0 0 56 56" aria-hidden="true"><path d="M22 32V13a5 5 0 0 1 10 0v12l10 2a6 6 0 0 1 5 6v7a12 12 0 0 1-12 12h-5a12 12 0 0 1-10-6L12 37a4.500 4.500 0 0 1 7-5z" fill="#fff" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/></svg>`;

// うしろの けしき（さわると こたえる）
const SCENERY = {
  sun: `<svg viewBox="0 0 100 100"><path d="M50 6V16M50 84V94M6 50H16M84 50H94M19 19L26 26M74 74L81 81M19 81L26 74M74 26L81 19" fill="none" stroke="#F5902A" stroke-width="6" stroke-linecap="round"/><circle cx="50" cy="50" r="26" fill="#F7C531" ${S3}/><path d="M41 45v6M59 45v6M40 58q10 9 20 0" fill="none" ${S3}/><circle cx="33" cy="57" r="4" fill="#F5902A" opacity=".55"/><circle cx="67" cy="57" r="4" fill="#F5902A" opacity=".55"/></svg>`,
  bird: `<svg viewBox="0 0 100 100"><path d="M10 86H90" stroke="#A9733F" stroke-width="6" stroke-linecap="round"/><g class="kk-birdy"><path d="M44 77v8M56 77v8" fill="none" ${S3}/><ellipse cx="50" cy="56" rx="26" ry="22" fill="#45A3E6" ${S3}/><ellipse cx="52" cy="65" rx="14" ry="10" fill="#fff"/><path class="kk-wing" d="M36 52q-15 6-9 21q15-2 15-14z" fill="#4470D0" ${S3}/><path d="M74 50l14 5l-14 6z" fill="#F5902A" ${S3}/><circle cx="62" cy="48" r="3.500" fill="${INK}"/><path d="M46 35q4-10 10-2" fill="none" ${S3}/></g></svg>`,
  clock: `<svg viewBox="0 0 100 100"><g class="kk-cuckoo"><use href="#m-piyo" x="32" y="28" width="36" height="36"/></g><circle cx="50" cy="60" r="34" fill="#fff" ${S3}/><path d="M50 31v5M50 84v5M21 60h5M74 60h5" fill="none" stroke="#E8473B" stroke-width="4" stroke-linecap="round"/><g class="kk-ch"><path d="M50 60V40" fill="none" ${S3}/></g><g class="kk-ch kk-ch2"><path d="M50 60L64 68" fill="none" ${S3}/></g><circle cx="50" cy="60" r="4" fill="${INK}"/></svg>`,
  window: `<svg viewBox="0 0 100 100"><rect class="kk-wsky" x="10" y="12" width="80" height="74" rx="8" ${S3}/><g class="kk-wday"><circle cx="34" cy="34" r="10" fill="#F7C531" ${S2}/><path d="M56 66a8 8 0 0 1 4-15a10 10 0 0 1 19 3a6.500 6.500 0 0 1-1 12z" fill="#fff" ${S2}/></g><g class="kk-wnight"><path d="M40 22a14 14 0 1 0 8 24a11 11 0 0 1-8-24z" fill="#FFE9A3" ${S2}/><use href="#s-star" x="60" y="22" width="16" height="16"/><use href="#s-star" x="64" y="56" width="12" height="12"/></g><path d="M50 12V86M10 49H90" fill="none" ${S3}/><rect x="4" y="82" width="92" height="11" rx="5" fill="#A9733F" ${S3}/></svg>`,
  moon: `<svg viewBox="0 0 100 100"><path d="M62 12C40 14 24 32 24 52s16 36 38 38C48 80 40 66 40 50S48 22 62 12Z" fill="#FFE9A3" ${S3}/><path d="M30 46q3-4 6 0M31 58q4 4 7 0" fill="none" ${S2}/><use href="#s-star" x="60" y="30" width="26" height="26"/></svg>`,
  star: `<svg viewBox="0 0 100 100"><use href="#s-star" x="14" y="14" width="72" height="72"/></svg>`,
};
const SCENES = [['sun', 'bird'], ['clock', 'window'], ['moon', 'star']];
const MODE_BAA = `<svg viewBox="0 0 64 64"><circle cx="32" cy="34" r="22" fill="#F7C531" ${S3}/><path d="M25 46q7 6 14 0" fill="none" ${S3}/><ellipse cx="21" cy="31" rx="11" ry="9" fill="#fff" ${S3}/><ellipse cx="43" cy="31" rx="11" ry="9" fill="#fff" ${S3}/></svg>`;
const MODE_SEEK = `<svg viewBox="0 0 64 64"><use href="#m-mimi" x="12" y="0" width="40" height="40"/><g transform="translate(2 4) scale(.5)"><path d="${BUSH}" fill="#5DB548" stroke="${INK}" stroke-width="6" stroke-linejoin="round"/></g></svg>`;

// 「ばあ！」のときの かざり（顔の場所に合わせて のせる）
const ACC = {
  nose: (w) => `<circle cx="${w.mx}" cy="${w.my - 5}" r="6" fill="#E8473B" ${S2}/><circle cx="${w.mx - 2}" cy="${w.my - 7}" r="1.800" fill="#fff"/>`,
  cheeks: (w) => `<circle cx="${w.ex[0] - 8}" cy="${w.ey + 8}" r="7.500" fill="#FF7FA8" opacity=".85"/><circle cx="${w.ex[1] + 8}" cy="${w.ey + 8}" r="7.500" fill="#FF7FA8" opacity=".85"/>`,
  tongue: (w) => `<path d="M${w.mx - 4.500} ${w.my}h9v6a4.500 4.500 0 0 1-9 0z" fill="#FF7FA8" ${S2}/>`,
  hat: (w) => `<path d="M${w.mx - 13} ${w.top + 5}L${w.mx} ${w.top - 22}L${w.mx + 13} ${w.top + 5}Z" fill="#9061CF" ${S2}/><path d="M${w.mx - 7} ${w.top - 7}h14" stroke="#F7C531" stroke-width="3" fill="none"/><circle cx="${w.mx}" cy="${w.top - 23}" r="4.500" fill="#F7C531" ${S2}/>`,
  stars: (w) => w.ex.map((x) => `<use href="#s-star" x="${x - 9}" y="${w.ey - 9}" width="18" height="18"/>`).join(''),
  hearts: (w) => w.ex.map((x) => `<use href="#s-heart" x="${x - 9}" y="${w.ey - 9}" width="18" height="18"/>`).join(''),
  crown: (w) => `<path d="M${w.mx - 14} ${w.top + 4}V${w.top - 9}l7 6l7-9l7 9l7-6V${w.top + 4}Z" fill="#F7C531" ${S2}/>`,
  none: () => '',
};
const MOTIONS = {
  jump: () => tone(330, 0.2, 'sine', 0.09, 500),
  spin: () => melody([523, 659, 784, 1047, 1319], 0.06, 'triangle', 0.07),
  wide: () => tone(160, 0.35, 'sawtooth', 0.04, 120),
  tilt: () => melody([784, 659, 784, 659], 0.11, 'square', 0.035),
  zoom: () => melody([523, 784, 1047], 0.1, 'triangle', 0.09),
  shake: () => { noise(0.3, 0.05, 900, 1.5); tone(220, 0.3, 'triangle', 0.06, -80); },
};
const COVERS = ['hands', 'cloth', 'curtain'];
function coverSvg(type, w) {
  const paw = (x) => `<ellipse cx="${x}" cy="${w.ey + 3}" rx="14" ry="15" fill="${w.paw}" ${S2}/><path d="M${x - 6} ${w.ey - 6}v7M${x} ${w.ey - 8}v8M${x + 6} ${w.ey - 6}v7" fill="none" ${S2}/>`;
  if (type === 'hands') return `<svg viewBox="0 0 120 120"><g class="kk-h1">${paw(w.ex[0] - 2)}</g><g class="kk-h2">${paw(w.ex[1] + 2)}</g></svg>`;
  if (type === 'cloth') { let dots = ''; for (let y = 22; y < 100; y += 20) for (let x = 22 + ((y / 20) % 2) * 10; x < 104; x += 20) dots += `<circle cx="${x}" cy="${y}" r="4" fill="#fff" opacity=".75"/>`; return `<svg viewBox="0 0 120 120"><g class="kk-h1"><path d="M8 6H112V104Q99 115 86 104Q73 115 60 104Q47 115 34 104Q21 115 8 104Z" fill="#EE6FA6" ${S3}/>${dots}<use href="#s-heart" x="46" y="44" width="28" height="28"/></g></svg>`; }
  return `<svg viewBox="0 0 120 120"><g class="kk-h1"><path d="M2 4H60V116H2Z" fill="#E8473B" ${S3}/><path d="M20 10V110M40 10V110" fill="none" stroke="#B9342B" stroke-width="3" stroke-linecap="round"/></g><g class="kk-h2"><path d="M60 4H118V116H60Z" fill="#E8473B" ${S3}/><path d="M80 10V110M100 10V110" fill="none" stroke="#B9342B" stroke-width="3" stroke-linecap="round"/></g><path d="M0 -4H120V8Q110 18 100 8Q90 18 80 8Q70 18 60 8Q50 18 40 8Q30 18 20 8Q10 18 0 8Z" fill="#F7C531" ${S3}/></svg>`;
}
const shuffle = (a) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
// 同じものが つづかないように、ひとまわり ぜんぶ出してから まぜなおす
const bagOf = (items) => { let bag = []; return () => { if (!bag.length) bag = shuffle(items); return bag.pop(); }; };
const T = (x, y, more = '') => `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) ${more}`;

const art = () => `<svg class="kk-art" viewBox="0 0 104 104" aria-hidden="true"><use href="#m-mimi" x="21" y="0" width="62" height="62"/><g transform="translate(0 2) scale(.867)"><path d="${BUSH}" fill="#5DB548" stroke="${INK}" stroke-width="3.500" stroke-linejoin="round"/>${leafMarks('M28 94q6-8 13 0M72 86q6-8 13 0M50 106q6-8 13 0')}<circle cx="24" cy="102" r="4.500" fill="#E8473B" ${S2}/></g><use href="#s-flower" x="70" y="72" width="26" height="26"/></svg>`;

function start(stage) {
  let dead = false, mode = 'seek', scene = 0, round = 0, gen = 0, W = 0, H = 0, sz = 150, n = 6;
  let spots = [], found = 0, total = 0, noteI = 0, hinted = false;
  let bigId = 'piyo', shown = false, coverI = 0, bigTok = 0, drag = null;
  const timers = new Set();
  const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); if (!dead) fn(); }, ms); timers.add(id); };
  const kick = (el, cls, ms = 600) => { if (!el) return; el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); later(() => el.classList.remove(cls), ms); };
  const rm = () => reduceMotion();
  const nextSilly = bagOf([0, 1, 2, 3, 4, 5, 6, 7]), nextMotion = bagOf(Object.keys(MOTIONS)), nextAcc = bagOf(Object.keys(ACC)), nextSpark = bagOf(['star', 'heart', 'flower', 'clover', 'note', 'sakura']);

  const root = document.createElement('div');
  root.className = 'kk'; root.dataset.s = '0'; root.dataset.mode = 'seek';
  root.innerHTML = '<div class="kk-sky"></div><div class="kk-ground"></div><div class="kk-top"></div><div class="kk-body"></div><div class="kk-fx"></div>';
  stage.appendChild(root);
  const topEl = root.querySelector('.kk-top'), body = root.querySelector('.kk-body'), fxEl = root.querySelector('.kk-fx');
  const mid = (el) => { const r = el.getBoundingClientRect(), o = root.getBoundingClientRect(); return { x: r.left + r.width / 2 - o.left, y: r.top + r.height / 2 - o.top }; };

  /* ---------- ちいさな えんしゅつ ---------- */
  function fx(html, x, y, size, frames, dur, delay = 0, cls = '', easing = 'ease-out') {
    if (fxEl.childElementCount > 44) return null;
    const el = document.createElement('span'); el.className = 'kk-fxi ' + cls; el.innerHTML = html;
    el.style.cssText = `left:${x - size / 2}px;top:${y - size / 2}px;width:${size}px;height:${size}px`;
    fxEl.appendChild(el);
    el.animate(frames, { duration: dur, delay, easing, fill: 'both' }).onfinish = () => el.remove();
    later(() => el.remove(), dur + delay + 300);
    return el;
  }
  const O = (transform, opacity = 1, offset) => (offset == null ? { transform, opacity } : { transform, opacity, offset });
  // なにもない所を さわっても、シールが ぽんと出て 音がなる
  function spark(x, y) {
    fx(sticker(nextSpark()), x, y, 46, [O('scale(.2) rotate(-30deg)'), O('scale(1.2) rotate(10deg)', 1, 0.4), O('translateY(-36px) scale(.9)', 0)], 800);
    tone(NOTES[noteI++ % 8], 0.2, 'sine', 0.08);
  }
  function say(x, y, text) {
    const s = clamp(sz * 0.42, 64, 104);
    fx(`<b>${text}</b>`, clamp(x, s / 2 + 4, W - s / 2 - 4), Math.max(s / 2 + 4, y), s, [O('scale(.2) rotate(-20deg)'), O('scale(1.15) rotate(-8deg)', 1, 0.25), O('scale(1) rotate(-8deg)', 1, 0.8), O('scale(.8) rotate(-8deg)', 0)], 1100, 0, 'kk-say');
  }
  // いない場所から出てくる、たのしいもの（音も それぞれ ちがう）
  const SILLY = [
    (x, y, s) => { fx(FROG, x, y, s * 0.42, [O(T(0, 0, 'scale(.3)')), O(T(-s * 0.2, -s * 0.75)), O(T(-s * 0.4, -s * 0.05)), O(T(-s * 0.62, -s * 0.55)), O(T(-s * 0.85, 0)), O(T(-s * 1.05, -s * 0.35)), O(T(-s * 1.25, s * 0.1), 0)], 1500, 0, '', 'linear'); [0, 0.42, 0.84].forEach((d, i) => tone(294 + i * 70, 0.13, 'square', 0.045, 260, d)); },
    (x, y, s) => { for (let i = 0; i < 5; i++) fx(sticker(pick(['momiji', 'clover', 'sakura'])), x + rand(-0.4, 0.4) * s, y - s * 0.3, s * 0.22, [O(T(0, -s * 0.2, 'rotate(0deg)')), O(T(rand(-0.3, 0.3) * s, s * 0.6, `rotate(${rand(-260, 260).toFixed(0)}deg)`), 0)], 1400, i * 90, '', 'ease-in'); noise(0.5, 0.05, 2600, 0.6); tone(1175, 0.2, 'sine', 0.04); },
    (x, y, s) => { fx(BALL, x, y, s * 0.36, [O(T(0, 0)), O(T(s * 0.15, -s * 0.9, 'rotate(60deg)')), O(T(s * 0.3, 0, 'rotate(120deg)')), O(T(s * 0.45, -s * 0.55, 'rotate(180deg)')), O(T(s * 0.6, 0, 'rotate(240deg)')), O(T(s * 0.72, -s * 0.25, 'rotate(300deg)')), O(T(s * 0.85, 0, 'rotate(360deg)')), O(T(s * 1.1, 0, 'rotate(480deg)'), 0)], 1700, 0, '', 'linear'); [0, 0.48, 0.95].forEach((d, i) => tone(196 - i * 20, 0.16, 'sine', 0.1, 180, d)); },
    (x, y, s) => { fx(sticker('ladybug'), x, y, s * 0.3, [O(T(0, 0, 'scale(.4)')), O(T(-s * 0.3, -s * 0.4, 'rotate(-20deg)')), O(T(s * 0.25, -s * 0.8, 'rotate(20deg)')), O(T(-s * 0.2, -s * 1.2, 'rotate(-20deg)')), O(T(s * 0.2, -s * 1.6), 0)], 1800); melody([1319, 1568, 1319, 1568], 0.07, 'sine', 0.04); },
    (x, y, s) => { fx(SPRING, x, y - s * 0.2, s * 0.6, [O('scaleY(.1)'), O('scaleY(1.35)', 1, 0.2), O('scaleY(.8)', 1, 0.35), O('scaleY(1.15)', 1, 0.5), O('scaleY(1)', 1, 0.62), O('scaleY(1)', 1, 0.85), O('scaleY(.05)', 0)], 1500, 0, 'kk-bottom'); tone(180, 0.5, 'sawtooth', 0.035, 500); tone(660, 0.2, 'sine', 0.05, 0, 0.4); },
    (x, y, s) => { fx(sticker('balloon'), x, y, s * 0.4, [O(T(0, 0, 'scale(.3)')), O(T(s * 0.08, -s * 0.6, 'rotate(6deg)')), O(T(-s * 0.06, -s * 1.2, 'rotate(-6deg)')), O(T(0, -s * 1.7), 0)], 2000); tone(392, 0.5, 'sine', 0.06, 400); },
    (x, y, s) => { for (let i = 0; i < 3; i++) fx(sticker('note'), x + (i - 1) * s * 0.25, y, s * 0.24, [O(T(0, 0, 'scale(.4)')), O(T(rand(-0.2, 0.2) * s, -s * 0.9)), O(T(rand(-0.3, 0.3) * s, -s * 1.3), 0)], 1300, i * 160); melody([523, 659, 784], 0.16, 'triangle', 0.08); },
    (x, y, s) => { for (let i = 0; i < 4; i++) { const dx = rand(-0.7, 0.7) * s; fx(sticker(pick(['acorn', 'apple', 'onigiri'])), x, y, s * 0.24, [O(T(0, 0)), O(T(dx * 0.5, -s * rand(0.7, 1.1), 'rotate(120deg)')), O(T(dx, s * 0.2, 'rotate(300deg)')), O(T(dx * 1.2, s * 0.5), 0)], 1100, i * 110); tone(700 + i * 120, 0.07, 'triangle', 0.08, -300, i * 0.11); } },
  ];

  /* ---------- 画面を組み立てる ---------- */
  function renderTop() {
    topEl.innerHTML = SCENES[scene].map((k) => `<button type="button" class="kk-bg kk-bg-${k}" data-a="bg" data-n="${k}" aria-label="けしき">${SCENERY[k]}</button>`).join('')
      + `<span class="kk-gap"></span><button type="button" class="kk-mode" data-a="mode" aria-label="あそびを かえる">${mode === 'seek' ? MODE_BAA : MODE_SEEK}</button>`;
  }
  function render() {
    gen++; fxEl.innerHTML = ''; root.dataset.mode = mode; root.dataset.s = scene; root.classList.remove('party'); renderTop();
    if (mode === 'seek') {
      body.innerHTML = '<div class="kk-field"><div class="kk-grid"></div></div><div class="kk-front"></div>';
      layout(); newRound();
    } else {
      body.innerHTML = '<div class="kk-baa"><div class="kk-word"><b>いない いない…</b></div><button type="button" class="kk-big" data-a="big" aria-label="ばあ"><span class="kk-bigm"></span><span class="kk-hide"></span></button></div>';
      layout(); shown = false; coverI = 0; setBig(pick(IDS)); setCover();
    }
  }
  function layout() {
    W = root.clientWidth; H = root.clientHeight; if (!W || !H) return;
    const field = body.querySelector('.kk-field');
    if (field) {
      const aw = field.clientWidth, ah = field.clientHeight; let best = 0, cols = 2;
      for (let c = 2; c <= n; c++) { const s = Math.min(aw / c, ah / Math.ceil(n / c)); if (s > best + 0.5) { best = s; cols = c; } }
      sz = Math.floor(Math.min(best, 240)); root.style.setProperty('--sz', sz + 'px'); root.style.setProperty('--cols', cols);
    } else {
      const b = body.getBoundingClientRect(); root.style.setProperty('--bsz', Math.floor(Math.min(W * 0.84, b.height * 0.74, 560)) + 'px');
    }
  }
  function newRound() {
    const field = body.querySelector('.kk-field'), grid = body.querySelector('.kk-grid'), front = body.querySelector('.kk-front'); if (!grid) return;
    n = field.clientWidth * field.clientHeight < 250000 ? 6 : 8; layout();
    total = clamp(3 + (round % 3), 3, Math.min(5, n - 2)); found = 0;
    const kinds = shuffle(Object.keys(KINDS)).slice(0, n), who = shuffle(IDS).slice(0, total), order = shuffle(kinds.map((_, i) => i));
    spots = kinds.map((kind) => ({ kind, who: null, busy: false, el: null, whoEl: null }));
    who.forEach((id, j) => { spots[order[j]].who = id; });
    grid.innerHTML = spots.map((sp, i) => {
      const K = KINDS[sp.kind];
      return `<button type="button" class="kk-spot kk-k-${sp.kind}${sp.who ? ' peek' : ''}" data-a="spot" data-i="${i}" style="--rot:${rand(-3, 3).toFixed(1)}deg;--pd:${rand(3.4, 6).toFixed(1)}s;--dl:${rand(-5, 0).toFixed(1)}s" aria-label="かくれるところ"><span class="kk-in">${K.back ? `<svg class="kk-back" viewBox="0 0 120 120" aria-hidden="true">${K.back}</svg>` : ''}<span class="kk-clip"><span class="kk-who" style="--ct:${sp.who ? WHO[sp.who].ct : 0}">${sp.who ? mascot(sp.who) : ''}</span></span><svg class="kk-cov" viewBox="0 0 120 120" aria-hidden="true">${K.front}</svg></span></button>`;
    }).join('');
    spots.forEach((sp, i) => { sp.el = grid.children[i]; sp.whoEl = sp.el.querySelector('.kk-who'); });
    front.innerHTML = `<button type="button" class="kk-toy" data-a="toy" aria-label="ボール">${BALL}</button>` + who.map((_, i) => `<button type="button" class="kk-slot" data-a="slot" data-i="${i}" aria-label="なかま"></button>`).join('');
    if (!hinted) { const sp = spots.find((s) => s.who); sp.el.insertAdjacentHTML('beforeend', `<span class="kk-hand">${HAND}</span>`); root.insertAdjacentHTML('beforeend', '<p class="kk-hint">だれが かくれて いるかな？</p>'); }
  }

  /* ---------- かくれんぼ ---------- */
  const close = (sp) => { sp.el.classList.remove('open'); sp.busy = false; };
  function openSpot(sp) {
    const m = mid(sp.el), g = gen;
    if (sp.busy) { kick(sp.el, 'nudge', 300); pop(); spark(m.x + rand(-0.3, 0.3) * sz, m.y - sz * 0.3); return; }
    sp.busy = true; sp.el.classList.remove('peek'); sp.el.classList.add('open'); KINDS[sp.kind].snd();
    if (sp.who) {
      const id = sp.who, w = WHO[id]; sp.who = null;
      tone(392, 0.16, 'triangle', 0.1, 420); later(() => melody(w.voice, 0.12, w.type, 0.11), 160);
      say(m.x + (m.x > W / 2 ? -1 : 1) * sz * 0.54, m.y - sz * 0.44, 'ばあ！'); // なかまの顔に かさならない側へ
      const r = sp.el.getBoundingClientRect(); burst(r.left + r.width / 2, r.top + r.height * 0.3, 14);
      later(() => g === gen && gather(sp, id), 950); later(() => g === gen && close(sp), 1500);
    } else { SILLY[nextSilly()](m.x, m.y - sz * 0.1, sz); later(() => g === gen && close(sp), 1250); }
  }
  // 見つかった なかまは、てまえに あつまって おどる
  function gather(sp, id) {
    const slot = body.querySelectorAll('.kk-slot')[found]; if (!slot) return;
    const a = sp.whoEl.getBoundingClientRect(), b = slot.getBoundingClientRect(), o = root.getBoundingClientRect(), g = gen;
    sp.whoEl.innerHTML = ''; const last = ++found === total;
    const el = document.createElement('span'); el.className = 'kk-fxi'; el.innerHTML = mascot(id);
    el.style.cssText = `left:${a.left - o.left}px;top:${a.top - o.top}px;width:${a.width}px;height:${a.height}px`;
    fxEl.appendChild(el);
    const dx = b.left + b.width / 2 - (a.left + a.width / 2), dy = b.top + b.height / 2 - (a.top + a.height / 2), k = (b.width / a.width) * 0.94;
    let done = false;
    const land = () => {
      if (done) return; done = true; el.remove(); if (g !== gen) return;
      slot.innerHTML = mascot(id); slot.dataset.id = id; slot.classList.add('in'); kick(slot, 'land', 500); tone(NOTES[(found + 2) % 8], 0.2, 'triangle', 0.09);
      if (last) later(() => g === gen && party(), 450);
    };
    el.animate([{ transform: 'translate(0,0) scale(1)' }, { transform: `${T(dx * 0.5, Math.min(dy * 0.5, 0) - 50)} scale(${((1 + k) / 2).toFixed(2)}) rotate(-12deg)`, offset: 0.5 }, { transform: `${T(dx, dy)} scale(${k.toFixed(2)})` }], { duration: rm() ? 450 : 650, easing: 'ease-in-out', fill: 'forwards' }).onfinish = land;
    later(land, 900);
  }
  function party() {
    const g = gen; root.classList.add('party'); fanfare(); later(() => melody([784, 880, 1047, 880, 1047, 1319], 0.13, 'triangle', 0.08), 550);
    const cols = ['#E8473B', '#F5902A', '#F7C531', '#5DB548', '#45A3E6', '#9061CF', '#EE6FA6'];
    if (!rm()) for (let i = 0; i < 26; i++) { const c = fx('', rand(0, W), -20, 12, [{ transform: 'translate(0,0) rotate(0deg)' }, { transform: `${T(rand(-80, 80), H + 40)} rotate(${rand(-700, 700).toFixed(0)}deg)` }], rand(1800, 3000), rand(0, 700), 'kk-cf', 'linear'); if (c) c.style.background = cols[i % 7]; }
    later(() => g === gen && interlude(), 3300);
  }
  // 「もう いいかい」→「もう いいよ」：みじかい あいだに、場面をかえて かくれなおす
  function interlude() {
    const g = ++gen; root.classList.remove('party');
    const ov = document.createElement('div'); ov.className = 'kk-call'; ov.dataset.a = 'call';
    ov.innerHTML = `<div class="kk-callbox">${mascot(pick(IDS))}<b>もう いいかい？</b></div>`;
    root.appendChild(ov); melody([784, 784, 659, 784, 659], 0.2, 'sine', 0.09);
    body.querySelectorAll('.kk-slot').forEach((s, i) => { s.style.setProperty('--bd', i * 0.07 + 's'); s.classList.add('bye'); });
    later(() => { if (g !== gen) return; round++; scene = (scene + 1) % 3; root.dataset.s = scene; renderTop(); newRound(); }, 900);
    later(() => { if (g !== gen) return; ov.querySelector('b').textContent = 'もう いいよ！'; kick(ov.firstElementChild, 'pop', 400); melody([659, 784, 880, 1047], 0.16, 'triangle', 0.09); }, 1700);
    later(() => ov.remove(), 2900);
  }

  /* ---------- いない いない ばあ ---------- */
  function setBig(id) { bigId = id; const m = body.querySelector('.kk-bigm'); if (m) { m.className = 'kk-bigm'; m.innerHTML = mascot(id) + '<svg class="kk-acc" viewBox="0 0 120 120" aria-hidden="true"></svg>'; } }
  function setCover() { const h = body.querySelector('.kk-hide'); if (h) { h.className = 'kk-hide kk-t-' + COVERS[coverI]; h.innerHTML = coverSvg(COVERS[coverI], WHO[bigId]); h.style.transform = ''; } }
  function word(text) { const b = body.querySelector('.kk-word b'); if (b) { b.textContent = text; kick(b.parentElement, 'pop', 400); } }
  function funny() {
    const m = body.querySelector('.kk-bigm'), big = body.querySelector('.kk-big'), w = WHO[bigId]; if (!m) return;
    const mo = nextMotion(); m.className = 'kk-bigm'; void m.offsetWidth; m.classList.add('m-' + mo);
    m.querySelector('.kk-acc').innerHTML = ACC[nextAcc()](w);
    tone(392, 0.16, 'triangle', 0.1, 420); later(() => melody(w.voice, 0.12, w.type, 0.1), 170); later(MOTIONS[mo], 330);
    const r = big.getBoundingClientRect(); burst(r.left + r.width / 2, r.top + r.height * 0.35, 16);
    const t = ++bigTok, g = gen; later(() => t === bigTok && g === gen && hideAgain(), 2300);
  }
  function reveal(dir) {
    const big = body.querySelector('.kk-big'); if (!big || shown) return;
    shown = true; big.style.setProperty('--dir', dir); big.classList.add('show'); word('ばあ！'); funny();
  }
  function hideAgain() {
    const big = body.querySelector('.kk-big'); if (!big) return; const g = gen;
    shown = false; coverI = (coverI + 1) % COVERS.length;
    // あたらしい かくし方を「ひらいた形」で置いてから とじる（ぱっと かわらないように）
    setCover(); void big.offsetWidth; big.classList.remove('show');
    word('いない いない…'); melody([659, 659, 587, 587], 0.14, 'sine', 0.06);
    later(() => {
      if (g !== gen || shown) return;
      const m = body.querySelector('.kk-bigm'); m.className = 'kk-bigm'; m.querySelector('.kk-acc').innerHTML = '';
      // ぜんぶ かくれている あいだに、ときどき べつの なかまに いれかわる
      if (COVERS[coverI] !== 'hands' && Math.random() < 0.55) setBig(pick(IDS.filter((i) => i !== bigId)));
    }, 430);
  }

  /* ---------- さわったとき ---------- */
  function bg(b) {
    const k = b.dataset.n; kick(b, 'go', 1200);
    if (k === 'sun') melody([523, 659, 784, 1047], 0.09, 'sine', 0.08);
    else if (k === 'bird') [0, 0.14, 0.28].forEach((d) => tone(1568, 0.08, 'triangle', 0.06, 320, d));
    else if (k === 'clock') { tone(392, 0.5, 'sine', 0.1); tone(392, 0.5, 'sine', 0.1, 0, 0.5); tone(784, 0.14, 'triangle', 0.07, 0, 0.3); tone(659, 0.2, 'triangle', 0.07, 0, 0.46); }
    else if (k === 'window') { const night = b.classList.toggle('night'); tone(night ? 659 : 880, 0.3, 'sine', 0.08); tone(night ? 523 : 1047, 0.4, 'sine', 0.06, 0, 0.12); }
    else if (k === 'moon') { tone(1047, 0.6, 'sine', 0.08); tone(1319, 0.6, 'sine', 0.05, 0, 0.1); }
    else { tone(1319, 0.3, 'sine', 0.08); tone(1568, 0.3, 'sine', 0.05, 0, 0.08); }
  }
  function onDown(e) {
    if (dead) return;
    if (!hinted) { hinted = true; root.querySelector('.kk-hint')?.remove(); root.querySelector('.kk-hand')?.remove(); }
    const b = e.target.closest?.('[data-a]'), p = at(root, e), a = b?.dataset.a;
    if (!b || a === 'call') { spark(p.x, p.y); return; }
    if (a === 'spot') openSpot(spots[+b.dataset.i]);
    else if (a === 'bg') bg(b);
    else if (a === 'toy') { kick(b, 'go', 900); [0, 0.3, 0.55].forEach((d, i) => tone(196 - i * 20, 0.14, 'sine', 0.1, 180, d)); }
    else if (a === 'mode') { mode = mode === 'seek' ? 'baa' : 'seek'; tone(659, 0.12, 'triangle', 0.08); tone(880, 0.16, 'triangle', 0.08, 0, 0.1); render(); }
    else if (a === 'slot') {
      if (b.dataset.id) { const w = WHO[b.dataset.id]; kick(b, 'land', 500); melody(w.voice, 0.12, w.type, 0.1); }
      else {
        // まだ いない席を さわると、かくれている なかまが くすくす ゆれて おしえてくれる
        kick(b, 'nudge', 300); const sp = pick(spots.filter((s) => s.who && !s.busy));
        if (sp) { kick(sp.el, 'giggle', 700); const w = WHO[sp.who]; melody(w.voice, 0.1, w.type, 0.05); } else pop();
      }
    } else if (a === 'big') {
      if (shown) { funny(); return; }
      if (drag) return;
      drag = { id: e.pointerId, x: p.x, y: p.y, dx: 0 }; try { b.setPointerCapture(e.pointerId); } catch { /* つかめなくても遊べる */ }
      kick(b, 'nudge', 300); tone(587, 0.08, 'sine', 0.07);
      // おしたままでも、すこし まつと ひらく
      const d = drag, g = gen; later(() => { if (drag === d && g === gen) { drag = null; reveal(1); } }, 700);
    }
  }
  function onMove(e) {
    if (!drag || drag.id !== e.pointerId) return;
    const p = at(root, e), h = body.querySelector('.kk-hide'); drag.dx = p.x - drag.x;
    if (h) h.style.transform = `translate(${(drag.dx * 0.6).toFixed(1)}px,${((p.y - drag.y) * 0.3).toFixed(1)}px) rotate(${(drag.dx * 0.05).toFixed(1)}deg)`;
  }
  function onUp(e) {
    if (!drag || drag.id !== e.pointerId) return;
    const dir = drag.dx < -12 ? -1 : 1, h = body.querySelector('.kk-hide'); drag = null; if (h) h.style.transform = '';
    reveal(dir);
  }
  const noMenu = (e) => e.preventDefault();
  root.addEventListener('pointerdown', onDown); root.addEventListener('pointermove', onMove);
  root.addEventListener('pointerup', onUp); root.addEventListener('pointercancel', onUp); root.addEventListener('contextmenu', noMenu);

  render();
  const ro = new ResizeObserver(() => layout()); ro.observe(root);

  return () => {
    dead = true; gen++; timers.forEach(clearTimeout); timers.clear(); ro.disconnect();
    root.removeEventListener('pointerdown', onDown); root.removeEventListener('pointermove', onMove);
    root.removeEventListener('pointerup', onUp); root.removeEventListener('pointercancel', onUp); root.removeEventListener('contextmenu', noMenu);
    root.remove();
  };
}

export default { id: 'kakurenbo', name: 'かくれんぼ', color: 'red', art, start };
