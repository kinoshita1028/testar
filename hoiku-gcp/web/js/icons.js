// 絵の道具（試作から引きついだもの）：クレヨンのアイコン、なかま、シール、はじけるかけら、紙ふぶき。
const ICON_PATHS = {
  home: 'M3 11Q7.68 7.21 12 3Q16.27 7.25 21 11M5 10Q5.21 15 5 20Q7.5 20.18 10 20Q10.23 17 10 14Q12 14.15 14 14Q14.22 17 14 20Q16.5 20.2 19 20Q18.78 15 19 10',
  book: 'M5 4Q10 3.71 15 4A3 3 0 0 1 18 7Q17.59 13.5 18 20Q13 20.38 8 20A3 3 0 0 1 5 17Q5.42 10.5 5 4ZM5 17A3 3 0 0 1 8 14Q13 14.25 18 14M9 8Q11.5 7.85 14 8',
  calendar: 'M4 6Q12 6.23 20 6Q20.35 13 20 20Q12 19.75 4 20Q4.31 13 4 6ZM4 10Q12 10.31 20 10M8 3Q8.22 5.5 8 8M16 3Q16.24 5.5 16 8M8 14Q9.5 14.18 11 14M13 14Q14.5 13.88 16 14M8 17Q9.5 17.15 11 17',
  month: 'M4 6Q12 5.68 20 6Q19.71 13 20 20Q12 20.33 4 20Q4.38 13 4 6ZM4 10Q12 9.59 20 10M8 3Q7.74 5.5 8 8M16 3Q15.77 5.5 16 8M7.5 13.5L8.5 13.5M11.5 13.5L12.5 13.5M15.5 13.5L16.5 13.5M7.5 16.5L8.5 16.5M11.5 16.5L12.5 16.5',
  mail: 'M3 6Q12 6.3 21 6Q20.68 12 21 18Q12 18.33 3 18Q3.34 12 3 6ZM3 7Q7.28 10.79 12 14Q16.75 10.82 21 7',
  news: 'M4 5Q10.5 4.64 17 5Q16.69 12 17 19Q11.5 18.62 6 19A2 2 0 0 1 4 17Q4.33 11 4 5ZM17 9Q18.5 8.88 20 9Q20.33 13 20 17A2 2 0 0 1 18 19M7 9Q10.5 9.38 14 9M7 12.5Q10.5 12.22 14 12.5M7 16Q9 15.81 11 16',
  flag: 'M5 21Q4.76 12.5 5 4M5 4Q10.5 3.72 16 4Q14.8 5.9 14 8Q15.21 9.9 16 12Q10.5 12.39 5 12',
  alert: 'M12 3.5Q16.49 11.9 21.5 20Q12 20.27 2.5 20Q6.9 11.55 12 3.5ZM12 10Q11.82 12.25 12 14.5M12 17.2L12 17.5',
  mic: 'M12 3A3 3 0 0 1 15 6Q15.23 9 15 12A3 3 0 0 1 9 12Q9.26 9 9 6A3 3 0 0 1 12 3ZM5.5 11A6.5 6.5 0 0 0 18.5 11M12 17.5Q11.85 19.25 12 21M9 21Q12 20.75 15 21',
  chat: 'M4 5Q12 4.73 20 5Q19.72 10.5 20 16Q15 15.62 10 16Q7.28 17.73 5 20Q4.79 18 5 16L4 16Q3.77 10.5 4 5Z',
  search: 'M11 4A7 7 0 1 1 11 18A7 7 0 0 1 11 4ZM20 20Q17.69 18.11 15.8 15.8',
  stamp: 'M9.5 3.5Q12 3.29 14.5 3.5Q14.17 6.25 14.5 9Q15.83 10.67 17.5 12Q12 11.77 6.5 12Q7.84 10.34 9.5 9Q9.28 6.25 9.5 3.5ZM5 15Q12 15.31 19 15Q18.9 16.5 19 18Q12 18.31 5 18Q4.87 16.5 5 15ZM5 21Q12 21.29 19 21',
  folder: 'M3 6Q6 5.82 9 6Q9.89 7.11 11 8Q16 7.7 21 8Q21.42 13.5 21 19Q12 19.39 3 19Q2.76 12.5 3 6Z',
  layout: 'M4 4Q12 3.62 20 4Q20.41 12 20 20Q12 19.74 4 20Q3.68 12 4 4ZM4 10Q12 9.63 20 10M10 10Q10.25 15 10 20',
  users: 'M9 11A3.5 3.5 0 1 0 9 4A3.5 3.5 0 0 0 9 11ZM3 20A6 6 0 0 1 15 20M15.5 4.3A3.5 3.5 0 0 1 15.5 10.7M17.5 14.2A6 6 0 0 1 21 20',
  chart: 'M4 20Q4.22 12 4 4M4 20Q12 20.36 20 20M8 16Q8.12 14 8 12M12 16Q11.75 12 12 8M16 16Q15.67 13 16 10',
  shield: 'M12 3Q15.89 4.78 20 6Q20.19 9 20 12C20 17 16.5 20 12 21C7.5 20 4 17 4 12Q4.24 9 4 6Q7.88 4.18 12 3ZM9 12Q10.1 12.9 11 14Q13.14 12.14 15 10',
  trash: 'M4 7Q12 6.7 20 7M9 7Q9.12 5.5 9 4Q12 3.78 15 4Q14.85 5.5 15 7M6 7Q6.13 13.53 7 20Q12 19.61 17 20Q17.12 13.47 18 7M10 11Q9.8 14 10 17M14 11Q13.71 14 14 17',
  settings: 'M4 7Q8.5 6.68 13 7M17 7Q18.5 7.13 20 7M15 5Q15.19 7 15 9M4 12Q5.5 12.11 7 12M11 12Q15.5 12.24 20 12M9 10Q8.83 12 9 14M4 17Q9.5 17.31 15 17M19 17L20 17M17 15Q17.22 17 17 19',
  help: 'M12 21A9 9 0 1 1 12 3A9 9 0 0 1 12 21ZM9.5 9.2A2.5 2.5 0 1 1 12.9 11.6C12.3 11.9 12 12.4 12 13L12 13.6M12 16.8L12 17.2',
  back: 'M15 5Q11.76 8.76 8 12Q11.26 15.74 15 19',
  next: 'M9 5Q12.78 8.22 16 12Q12.33 15.33 9 19',
  plus: 'M12 5Q11.65 12 12 19M5 12Q12 11.65 19 12',
  print: 'M7 9Q6.78 6 7 3Q12 2.63 17 3Q16.7 6 17 9M7 17Q5.5 17.13 4 17Q3.59 13 4 9Q12 9.24 20 9Q19.71 13 20 17Q18.5 17.15 17 17M7 14Q12 14.41 17 14Q17.3 17.5 17 21Q12 21.41 7 21Q6.62 17.5 7 14Z',
  copy: 'M8 8Q14 8.41 20 8Q20.26 14 20 20Q14 19.65 8 20Q7.67 14 8 8ZM16 8Q15.8 6 16 4Q10 3.72 4 4Q3.7 10 4 16Q6 15.8 8 16',
  sparkle: 'M12 3Q12.69 5.65 13.9 8.1Q16.56 8.76 19 10Q16.39 10.79 13.9 11.9Q12.72 14.36 12 17Q10.85 14.53 10.1 11.9Q7.45 11.23 5 10Q7.45 8.79 10.1 8.1Q11.31 5.65 12 3ZM19 15.5Q19.52 16.56 19.8 17.7Q20.87 18.18 22 18.5Q20.93 18.99 19.8 19.3Q19.52 20.44 19 21.5Q18.47 20.45 18.2 19.3Q17.15 18.77 16 18.5Q17.13 18.19 18.2 17.7Q18.71 16.64 19 15.5Z',
  file: 'M6 3Q10 2.68 14 3Q16.18 4.82 18 7Q18.35 14 18 21Q12 20.65 6 21Q5.58 12 6 3ZM14 3Q13.84 5 14 7Q16 6.77 18 7M9 12Q12 11.81 15 12M9 16Q12 15.69 15 16',
  upload: 'M12 16Q11.74 10 12 4M7 9Q9.32 6.32 12 4Q14.7 6.3 17 9M4 20Q12 19.64 20 20',
  camera: 'M4 7Q6 7.18 8 7Q9.11 5.57 10 4Q12 3.78 14 4Q15.14 5.41 16 7Q18 7.23 20 7Q19.69 13 20 19Q12 19.34 4 19Q3.79 13 4 7ZM12 17A4 4 0 1 0 12 9A4 4 0 0 0 12 17Z',
  history: 'M4 12A8 8 0 1 0 6.4 6.3M4 4Q3.84 6 4 8Q6 8.21 8 8M12 8Q11.84 10 12 12Q13.61 12.84 15 14',
  x: 'M6 6Q12.22 11.78 18 18M18 6Q12.15 12.15 6 18',
  more: 'M5 12L5.01 12M12 12L12.01 12M19 12L19.01 12',
  send: 'M4 12Q11.88 7.77 20 4Q16.63 11.86 14 20Q12.21 16.63 11 13Q7.46 12.77 4 12Z',
  stop: 'M7 7Q12 6.79 17 7Q17.21 12 17 17Q12 17.26 7 17Q7.28 12 7 7Z',
  edit: 'M4 20Q6 20.19 8 20Q13.31 14.31 19 9Q16.82 7.18 15 5Q9.24 10.24 4 16Q4.17 18 4 20ZM13.5 6.5Q15.63 8.37 17.5 10.5',
  menu: 'M4 6Q12 6.34 20 6M4 12Q12 11.63 20 12M4 18Q12 18.24 20 18',
  doc: 'M6 3Q10 2.78 14 3Q15.77 5.23 18 7Q18.29 14 18 21Q12 21.25 6 21Q5.62 12 6 3ZM9 13Q12 13.31 15 13M9 17Q12 16.75 15 17M9 9Q10 9.12 11 9',
  archive: 'M3 4Q12 4.22 21 4Q21.24 6 21 8Q12 7.67 3 8Q3.15 6 3 4ZM5 8Q5.3 14 5 20Q12 19.65 19 20Q19.24 14 19 8M10 12Q12 12.15 14 12',
  undo: 'M9 14Q6.78 11.22 4 9Q6.78 6.78 9 4M4 9Q9 8.61 14 9A6 6 0 0 1 14 21Q12.5 21.17 11 21',
  user: 'M12 12A4 4 0 1 0 12 4A4 4 0 0 0 12 12ZM4 21A8 8 0 0 1 20 21',
  check: 'M4 12.5Q6.7 14.8 9 17.5Q14.3 11.8 20 6.5',
  bulb: 'M9 18Q12 17.74 15 18M10 21Q12 21.21 14 21M12 3A6 6 0 0 0 8 13.5C8.6 14.1 9 14.9 9 16Q12 16.36 15 16C15 14.9 15.4 14.1 16 13.5A6 6 0 0 0 12 3Z',
  minutes: 'M9 4Q12 3.77 15 4Q15.13 5.5 15 7Q12 7.31 9 7Q8.89 5.5 9 4ZM7 5.5Q6 5.4 5 5.5Q4.71 13.25 5 21Q12 21.25 19 21Q19.34 13.25 19 5.5Q18 5.57 17 5.5M8 11Q12 11.4 16 11M8 15Q12 15.25 16 15M8 19Q10.5 18.84 13 19',
  translate: 'M4 5Q8 4.62 12 5M8 3Q8.12 4 8 5M6 5C6 9 8 12 11 13M10.5 5C9.5 9 7.5 12 4.5 13M13 21Q14.77 16.4 17 12Q18.68 16.64 21 21M14.4 18Q17 18.24 19.6 18',
  link: 'M10 14A4 4 0 0 0 16 14Q17.62 12.62 19 11A4 4 0 0 0 13 5Q12.45 5.45 12 6M14 10A4 4 0 0 0 8 10Q6.35 11.35 5 13A4 4 0 0 0 11 19Q11.46 18.46 12 18',
  external: 'M14 4Q17 4.21 20 4Q19.72 7 20 10M20 4Q15.74 8.74 11 13M18 14Q17.82 17 18 20Q11 19.76 4 20Q4.34 13 4 6Q7 6.27 10 6',
  grip: 'M9 6L9.01 6M15 6L15.01 6M9 12L9.01 12M15 12L15.01 12M9 18L9.01 18M15 18L15.01 18',
  up: 'M6 15Q8.73 11.73 12 9Q14.75 12.25 18 15',
  down: 'M6 9Q8.75 12.25 12 15Q15.2 12.2 18 9',
  keyboard: 'M3 7Q12 7.3 21 7Q20.78 12 21 17Q12 16.65 3 17Q3.33 12 3 7ZM7 10L7.01 10M11 10L11.01 10M15 10L15.01 10M7 14Q12 13.76 17 14',
  sun: 'M12 7.5A4.5 4.5 0 1 1 12 16.5A4.5 4.5 0 0 1 12 7.5ZM12 2.5Q11.94 3.5 12 4.5M12 19.5Q11.9 20.5 12 21.5M2.5 12Q3.5 12.11 4.5 12M19.5 12Q20.5 12.1 21.5 12M5.3 5.3Q6.06 5.94 6.7 6.7M17.3 17.3Q17.94 18.06 18.7 18.7M5.3 18.7Q5.94 17.94 6.7 17.3M17.3 6.7Q18.08 6.08 18.7 5.3',
  moon: 'M19 14.5A7.5 7.5 0 0 1 9.5 5A7.5 7.5 0 1 0 19 14.5Z',
  board: 'M3 5Q12 4.68 21 5Q20.61 11 21 17Q12 17.25 3 17Q2.6 11 3 5ZM8 21Q8.83 18.91 10 17M16 21Q15.14 18.93 14 17M6 9Q9 7 11 9T16 9'
};
// wax under the line (nudged +1.2px by CSS); arrows, x, plus, check, menu, more, grip, up/down, undo, back/next have none
const ICON_FILLS = {
  home: 'M5 10.5l7-6.2 7 6.2V20H5z',
  book: 'M5 4h10a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z',
  calendar: 'M4 6h16v14H4z',
  month: 'M4 6h16v14H4z',
  mail: 'M3 6h18v12H3z',
  news: 'M4 5h13v14H6a2 2 0 0 1-2-2z',
  flag: 'M5 4h11l-2 4 2 4H5z',
  alert: 'M12 3.5l9.5 16.5h-19z',
  mic: 'M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3z',
  chat: 'M4 5h16v11H10l-5 4v-4H4z',
  search: 'M11 4a7 7 0 1 1 0 14a7 7 0 0 1 0-14z',
  stamp: 'M9.5 3.5h5v5.5l3 3h-11l3-3zM5 15h14v3H5z',
  folder: 'M3 6h6l2 2h10v11H3z',
  layout: 'M4 4h16v6H4z',
  users: 'M9 11a3.5 3.5 0 1 0 0-7a3.5 3.5 0 0 0 0 7zM3 20a6 6 0 0 1 12 0z',
  chart: 'M7 12h2.4v4H7zM10.8 8h2.4v8h-2.4zM14.8 10h2.4v6h-2.4z',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9c-4.5-1-8-4-8-9V6z',
  trash: 'M6 7l1 13h10l1-13z',
  settings: 'M13.5 5h3v4h-3zM7.5 10h3v4h-3zM15.5 15h3v4h-3z',
  help: 'M12 21a9 9 0 1 1 0-18a9 9 0 0 1 0 18z',
  print: 'M4 9h16v8H4z',
  copy: 'M8 8h12v12H8z',
  sparkle: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z',
  file: 'M6 3h8l4 4v14H6z',
  camera: 'M4 7h4l2-3h4l2 3h4v12H4z',
  history: 'M12 20a8 8 0 1 0 0-16a8 8 0 0 0 0 16z',
  send: 'M4 12l16-8-6 16-3-7z',
  stop: 'M7 7h10v10H7z',
  edit: 'M4 20h4L19 9l-4-4L4 16z',
  doc: 'M6 3h8l4 4v14H6z',
  archive: 'M3 4h18v4H3zM5 8h14v12H5z',
  user: 'M12 12a4 4 0 1 0 0-8a4 4 0 0 0 0 8z',
  bulb: 'M12 3a6 6 0 0 0-4 10.5c.6.6 1 1.4 1 2.5h6c0-1.1.4-1.9 1-2.5A6 6 0 0 0 12 3z',
  minutes: 'M5 5.5h14V21H5z',
  translate: 'M13 21l4-9 4 9z',
  keyboard: 'M3 7h18v10H3z',
  upload: 'M4 18h16v3H4z',
  external: 'M4 6h10v14H4z',
  link: 'M9 9h6v6H9z',
  sun: 'M12 7.5a4.5 4.5 0 1 1 0 9a4.5 4.5 0 0 1 0-9z',
  moon: 'M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z',
  board: 'M3 5h18v12H3z'
};
function icon(name, cls) {
  const d = ICON_PATHS[name] || ICON_PATHS.file;
  const w = ICON_FILLS[name];
  const sw = name === 'more' || name === 'grip' ? 3.2 : 2.1;
  return '<svg class="icon i-' + name + ' ' + (cls || '') + '" viewBox="0 0 24 24" aria-hidden="true" focusable="false">'
    + (w ? '<path class="ic-wax" d="' + w + '"/>' : '')
    + '<path class="ic-ink" d="' + d + '" stroke-width="' + sw + '"/>'
    + '<path class="ic-pass" d="' + d + '"/></svg>';
}

/* ---------- なかまたち・シール・小物（index.html の sprite を使う。飾りなので読み上げない） ---------- */
function mascot(name, pose, cls) { return `<svg class="mascot ${pose || ''} ${cls || ''}" viewBox="0 0 120 120" aria-hidden="true" focusable="false"><use href="#m-${name}"/></svg>`; }
function sticker(name, cls) { return `<svg class="sticker ${cls || ''}" viewBox="0 0 64 64" aria-hidden="true" focusable="false"><use href="#s-${name}"/></svg>`; }
function prop(name, cls) { return `<svg class="prop ${cls || ''}" aria-hidden="true" focusable="false"><use href="#p-${name}"/></svg>`; }
const reduceMotion = () => document.documentElement.classList.contains('quiet') || !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
/** タップしたところからクレヨンのかけらがはじける（動きを減らす設定のときは出さない） */
const BITS = ['#E8473B', '#F5902A', '#F7C531', '#5DB548', '#45A3E6', '#9061CF', '#EE6FA6'];
function burst(x, y, n) {
  if (reduceMotion() || !document.body.animate) return;
  for (let i = 0; i < n; i++) {
    const b = document.createElement('i');
    const a = Math.random() * Math.PI * 2, d = 30 + Math.random() * 46;
    b.setAttribute('aria-hidden', 'true');
    b.style.cssText = `position:fixed;left:${x}px;top:${y}px;width:${5 + Math.random() * 5}px;height:${10 + Math.random() * 8}px;border-radius:3px;background:${BITS[i % 7]};z-index:150;pointer-events:none;`;
    document.body.appendChild(b);
    const an = b.animate([
      { transform: `translate(-50%,-50%) rotate(${a}rad) scale(1)`, opacity: 1 },
      { transform: `translate(calc(-50% + ${Math.cos(a) * d}px), calc(-50% + ${Math.sin(a) * d}px)) rotate(${a + 3}rad) scale(.6)`, opacity: 0 }
    ], { duration: 560 + Math.random() * 200, easing: 'cubic-bezier(.2,.8,.4,1)' });
    an.onfinish = () => b.remove();
    setTimeout(() => b.remove(), 1200);
  }
}
/** 提出のお祝いの紙ふぶき（カードのうしろに降る） */
function confetti(box, n) {
  if (reduceMotion() || !box || !box.animate) return;
  const w = box.clientWidth, h = box.clientHeight;
  for (let i = 0; i < n; i++) {
    const c = document.createElement('i');
    c.style.left = (Math.random() * w) + 'px'; c.style.background = BITS[i % 7];
    if (i % 5 === 0) { c.style.borderRadius = '50%'; c.style.width = c.style.height = '11px'; }
    box.appendChild(c);
    const dx = (Math.random() - .5) * 160, rot = (Math.random() - .5) * 900;
    c.animate([{ transform: 'translate(0,-30px) rotate(0)', opacity: 1 }, { transform: `translate(${dx}px,${h + 40}px) rotate(${rot}deg)`, opacity: .9 }],
      { duration: 1800 + Math.random() * 1600, delay: Math.random() * 500, easing: 'cubic-bezier(.25,.6,.5,1)', fill: 'both' }).onfinish = () => c.remove();
  }
}

export { icon, mascot, sticker, prop, burst, confetti, reduceMotion, ICON_PATHS };
