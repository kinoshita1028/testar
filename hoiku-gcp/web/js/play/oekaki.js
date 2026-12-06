// おえかき：ゆびで かく おおきな かみ。クレヨン・にじ・きらきら・スタンプ・まんげきょう・ぬりえ。
// まちがいは ない。どこを さわっても、えと おとで こたえる。
import { tone, noise, melody, NOTES, pop, audio, rand, pick, clamp, quiet, reduceMotion, mascot, sticker, icon } from './kit.js';

const INK = '#3B2A1F';
const CRAYONS = ['#E8473B', '#F5902A', '#F7C531', '#5DB548', '#45A3E6', '#9061CF', '#EE6FA6', INK];
const MASCOTS = ['mimi', 'piyo', 'mojapo', 'moko', 'ho'];
const STAMPS = [...MASCOTS, 'star', 'heart', 'flower', 'car', 'balloon', 'rainbow', 'apple', 'sun', 'ladybug', 'snail'];
const GLITTER = ['#FFE066', '#FFB7D5', '#9EE7FF', '#C9B6FF', '#B8F0A8'];
// せんの はなうた：うえほど たかい。どれが かさなっても きれいな おと
const HUM = [262, 294, 330, 392, 440, 523, 587, 659, 784, 880, 1047];
const SIZES = [0.6, 1, 1.7];
const TUNES = { mimi: [523, 659, 784, 1047], piyo: [1047, 1175, 1319, 1175, 1319], mojapo: [523, 587, 659, 784, 880, 1047], moko: [262, 330, 392, 523], ho: [784, 659, 784, 659, 523] };

/* ---------- え（ボタンと ぬりえ） ---------- */
const g = (body, extra = '') => `<g stroke="${INK}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" ${extra}>${body}</g>`;
const crayon = (body) => `<svg class="oek-cr" viewBox="0 0 40 96" aria-hidden="true">${g(body)}</svg>`;
const CR_PLAIN = crayon('<path d="M11 25l5-17q4-6 8 0l5 17z" fill="var(--c)"/><rect x="6" y="24" width="28" height="70" rx="6" fill="var(--c)"/><rect x="6" y="44" width="28" height="20" fill="#fff" fill-opacity=".55"/><path d="M12 54h16" stroke-width="2.5"/>');
const CR_RAINBOW = crayon(`<path d="M11 25l5-17q4-6 8 0l5 17z" fill="#EE6FA6"/>${['#E8473B', '#F5902A', '#F7C531', '#5DB548', '#45A3E6', '#9061CF'].map((c, i) => `<rect x="7.5" y="${25.5 + i * 11.2}" width="25" height="11.6" fill="${c}" stroke="none"/>`).join('')}<rect x="6" y="24" width="28" height="70" rx="6" fill="none"/>`);
const star5 = (cx, cy, r) => { let d = ''; for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, q = i % 2 ? r * 0.48 : r; d += (i ? 'L' : 'M') + (cx + q * Math.cos(a)).toFixed(1) + ' ' + (cy + q * Math.sin(a)).toFixed(1); } return d + 'z'; };
const CR_SPARKLE = crayon(`<rect x="15" y="26" width="10" height="68" rx="5" fill="#EDE3FF"/><path d="${star5(20, 17, 15)}" fill="#F7C531"/><path d="${star5(20, 52, 4)}M${star5(20, 72, 4).slice(1)}" fill="#F7C531" stroke-width="1.5"/>`);
const svg64 = (body) => `<svg viewBox="0 0 64 64" aria-hidden="true">${g(body)}</svg>`;
const PIC = {
  eraser: svg64('<g transform="rotate(-24 32 32)"><rect x="10" y="20" width="44" height="24" rx="6" fill="#F7A8C6"/><path d="M34 20v24" /><rect x="34" y="20" width="20" height="24" rx="6" fill="#45A3E6"/></g><path d="M12 56h14M32 56h6" stroke-width="2.5"/>'),
  kal: svg64(`${[0, 1, 2, 3, 4, 5].map((k) => `<ellipse cx="32" cy="17" rx="7" ry="12" fill="${['#E8473B', '#F5902A', '#F7C531', '#5DB548', '#45A3E6', '#9061CF'][k]}" transform="rotate(${k * 60} 32 32)"/>`).join('')}<circle cx="32" cy="32" r="6" fill="#fff"/>`),
  paper: svg64('<rect x="18" y="8" width="34" height="42" rx="5" fill="#27306B" transform="rotate(8 35 29)"/><rect x="10" y="14" width="34" height="42" rx="5" fill="#fff"/><path d="M18 40c4-12 8 6 12-6s6 2 8-2" stroke="#E8473B" stroke-width="3.5" fill="none"/>'),
  wipe: svg64('<path d="M8 40c0-8 8-12 14-9 2-9 16-11 20-2 8-3 16 3 14 11-1 7-8 9-12 8H18c-6 0-10-3-10-8z" fill="#fff"/><path d="M14 54l-3 5M26 55v6M40 55l1 6M52 53l3 5" stroke="#45A3E6" stroke-width="3"/><path d="M46 8l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="#F7C531" stroke-width="2"/>'),
  save: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 11l5 5 5-5M5 20h14"/></svg>',
  hand: svg64('<path d="M25 34V12a6.5 6.5 0 0 1 13 0v15c9 0 17 3 17 14 0 12-8 20-21 20-10 0-16-6-20-16-2-6 4-9 8-4z" fill="#FFE8D2"/>'),
};
const petals = (cx, cy, R, n) => { const r = (R * Math.sin(Math.PI / n) * 1.08).toFixed(1); let d = ''; for (let k = 0; k <= n; k++) { const a = (k / n) * Math.PI * 2 - Math.PI / 2 + Math.PI / n; d += `${k ? `A${r} ${r} 0 1 1 ` : 'M'}${(cx + R * Math.cos(a)).toFixed(1)} ${(cy + R * Math.sin(a)).toFixed(1)}`; } return d + 'z'; };
const rays = (cx, cy, r1, r2, n) => Array.from({ length: n }, (_, k) => { const a = k / n * Math.PI * 2; return `M${(cx + r1 * Math.cos(a)).toFixed(1)} ${(cy + r1 * Math.sin(a)).toFixed(1)}L${(cx + r2 * Math.cos(a)).toFixed(1)} ${(cy + r2 * Math.sin(a)).toFixed(1)}`; }).join('');
// ぬりえ：ふとい りんかくだけ。えのぐの うえに かさねるので、なかを ぬっても せんが のこる
const PAGES = {
  usagi: `<path d="M120 176C85 70 120 16 150 20c35 5 35 80 28 132"/><path d="M280 176c35-106 0-160-30-156-35 5-35 80-28 132"/><path d="M140 150c-14-50-4-92 10-92s18 46 10 88"/><path d="M260 150c14-50 4-92-10-92s-18 46-10 88"/><ellipse cx="200" cy="256" rx="126" ry="106"/><circle cx="155" cy="238" r="9" fill="${INK}"/><circle cx="245" cy="238" r="9" fill="${INK}"/><path d="M189 266q11 10 22 0z"/><path d="M200 274q-16 22-34 6M200 274q16 22 34 6"/><circle cx="116" cy="282" r="17"/><circle cx="284" cy="282" r="17"/>`,
  hana: `<path d="${petals(200, 140, 62, 6)}"/><circle cx="200" cy="140" r="38"/><path d="M200 242c-4 48 4 88 0 130"/><path d="M200 322c-40-40-82-34-96-14 26 34 66 36 96 14z"/><path d="M200 344c40-40 82-34 96-14-26 34-66 36-96 14z"/><path d="M80 376h240"/>`,
  kuruma: `<path d="M40 262V214q0-20 22-22l50-6 40-62q8-12 24-12h92q16 0 25 13l34 63 24 6q20 5 20 26v42h-27a42 42 0 0 0-84 0h-92a42 42 0 0 0-84 0z"/><circle cx="302" cy="266" r="32"/><circle cx="302" cy="266" r="11"/><circle cx="126" cy="266" r="32"/><circle cx="126" cy="266" r="11"/><path d="M168 180l28-46h34v46z"/><path d="M246 134h30l26 46h-56z"/><circle cx="354" cy="222" r="8"/><path d="M214 206h18M16 300h368"/><circle cx="78" cy="70" r="24"/><path d="${rays(78, 70, 34, 46, 8)}"/>`,
};
const pageSvg = (k, cls = 'oek-pg') => `<svg class="${cls}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" fill="none" stroke="${INK}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PAGES[k]}</svg>`;
const PAPERS = [['white', false, ''], ['night', true, ''], ['usagi', false, 'usagi'], ['hana', false, 'hana'], ['kuruma', false, 'kuruma']];

/* ---------- スタンプの え（sprite の えを、かみに おせる がぞうに する） ---------- */
const imgs = {};
function stampImg(name) {
  if (imgs[name]) return imgs[name];
  const sym = document.getElementById((MASCOTS.includes(name) ? 'm-' : 's-') + name), im = new Image();
  if (!sym) return im;
  const vb = sym.getAttribute('viewBox') || '0 0 64 64', s = Number(vb.split(/\s+/)[2]) || 64;
  im.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" width="${s * 3}" height="${s * 3}">${sym.innerHTML}</svg>`);
  return (imgs[name] = im);
}
const stampHtml = (name) => (MASCOTS.includes(name) ? mascot(name) : sticker(name));
const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
function star4(c, x, y, r, col) { c.fillStyle = col; c.beginPath(); c.moveTo(x, y - r); c.quadraticCurveTo(x, y, x + r, y); c.quadraticCurveTo(x, y, x, y + r); c.quadraticCurveTo(x, y, x - r, y); c.quadraticCurveTo(x, y, x, y - r); c.fill(); }

function start(stage) {
  stage.innerHTML = `<div class="oek">
    <div class="oek-wrap"><div class="oek-paper">
      <div class="oek-sky"></div><canvas class="oek-paint"></canvas><div class="oek-page"></div><div class="oek-guide"></div><canvas class="oek-fx"></canvas>
      <div class="oek-sweep">${mascot('moko')}<i>${sticker('cloud')}</i></div>
      <div class="oek-hint"><span class="oek-hand">${PIC.hand}</span><b>ゆびで かいてね</b></div>
    </div>
    <button class="oek-save" type="button" aria-label="えを ほぞん（ながおし）">${PIC.save}</button><span class="oek-tip">ながく おすと ほぞん</span>
    <button class="oek-undo play-big alt" type="button">${icon('undo')}もどす</button></div>
    <div class="oek-tools">
      <div class="oek-pens">${CRAYONS.map((c, i) => `<button type="button" class="oek-pen" data-t="c${i}" style="--c:${c}" aria-label="クレヨン">${CR_PLAIN}</button>`).join('')}<button type="button" class="oek-pen" data-t="rainbow" aria-label="にじの ペン">${CR_RAINBOW}</button><button type="button" class="oek-pen" data-t="sparkle" aria-label="きらきら ペン">${CR_SPARKLE}</button></div>
      <div class="oek-acts">
        <button type="button" class="oek-act" data-t="stamp" aria-label="スタンプ"><span class="oek-cur">${stampHtml('mimi')}</span></button>
        <button type="button" class="oek-act" data-t="kal" aria-label="まんげきょう">${PIC.kal}</button>
        <button type="button" class="oek-act" data-t="eraser" aria-label="けしゴム">${PIC.eraser}</button>
        <button type="button" class="oek-act" data-t="paper" aria-label="かみを えらぶ">${PIC.paper}</button>
        <button type="button" class="oek-act" data-t="wipe" aria-label="ぜんぶ けす">${PIC.wipe}</button>
      </div>
    </div>
    <div class="oek-tray" hidden></div></div>`;
  const q = (s) => stage.querySelector(s);
  const root = q('.oek'), paperEl = q('.oek-paper'), cv = q('.oek-paint'), fx = q('.oek-fx'), pageEl = q('.oek-page'), tray = q('.oek-tray'), tools = q('.oek-tools');
  const sweeper = q('.oek-sweep'), undoBtn = q('.oek-undo'), saveBtn = q('.oek-save'), tip = q('.oek-tip'), curEl = q('.oek-cur');
  const ctx = cv.getContext('2d'), fctx = fx.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  let alive = true, W = 0, H = 0, rect = cv.getBoundingClientRect(), base = 12;
  let tool = 'c0', sizeI = 1, kal = false, stamp = 'mimi', night = false, page = '', paperKey = 'white', trayKind = '';
  let master = null, snap = null, wipe = null, raf = 0, lastT = 0, touched = false, peekEl = null, lastChime = 0, lastRub = 0;
  const pts = new Map(), hums = new Set(), timers = new Set(), parts = [];
  const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); if (alive) fn(); }, ms); timers.add(id); return id; };
  STAMPS.forEach(stampImg);

  /* ---------- かみの おおきさ。むきが かわっても えは のこす ---------- */
  function syncMaster() { // いまの えを「おおきな したじき」の まんなかに うつす
    if (!cv.width || !cv.height) return;
    const mw = Math.max(master ? master.width : 0, cv.width), mh = Math.max(master ? master.height : 0, cv.height);
    if (!master || master.width < mw || master.height < mh) { const m = mk(mw, mh); if (master) m.getContext('2d').drawImage(master, (mw - master.width) >> 1, (mh - master.height) >> 1); master = m; }
    const mc = master.getContext('2d'), ox = (master.width - cv.width) >> 1, oy = (master.height - cv.height) >> 1;
    mc.clearRect(ox, oy, cv.width, cv.height); mc.drawImage(cv, ox, oy);
  }
  function blit() { ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cv.width, cv.height); if (master) ctx.drawImage(master, -((master.width - cv.width) >> 1), -((master.height - cv.height) >> 1)); ctx.restore(); }
  function fit() {
    const st = stage.getBoundingClientRect(); root.classList.toggle('wide', st.width > st.height * 1.12);
    const w = paperEl.clientWidth, h = paperEl.clientHeight;
    rect = cv.getBoundingClientRect();
    if (w < 20 || h < 20 || (w === W && h === H)) return;
    if (W) { syncMaster(); const nw = Math.round(w * dpr), nh = Math.round(h * dpr); if (master.width < nw || master.height < nh) { const m = mk(Math.max(master.width, nw), Math.max(master.height, nh)); m.getContext('2d').drawImage(master, (m.width - master.width) >> 1, (m.height - master.height) >> 1); master = m; } }
    W = w; H = h; cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); fx.width = w; fx.height = h;
    blit(); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.lineCap = ctx.lineJoin = 'round';
    base = clamp(Math.min(W, H) * 0.02, 9, 18);
    if (wipe) wipe.px = 0;
  }
  const ro = new ResizeObserver(() => fit()); ro.observe(stage); ro.observe(paperEl); fit();

  /* ---------- きらきら・わっか（うえに かさねる。おわったら きえる） ---------- */
  function spark(x, y, n, o = {}) {
    const cap = reduceMotion() ? 30 : 150; n = reduceMotion() ? Math.ceil(n / 3) : n;
    for (let i = 0; i < n && parts.length < cap; i++) { const a = rand(0, Math.PI * 2), v = rand(30, o.v || 150), life = rand(0.45, o.life || 0.9); parts.push({ k: o.k || 'star', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - (o.up || 0), g: o.g ?? 160, life, max: life, s: rand(4, o.s || 10), c: o.c || pick(GLITTER) }); }
    kick();
  }
  const ring = (x, y, s, c) => { if (parts.length < 150) parts.push({ k: 'ring', x, y, vx: 0, vy: 0, g: 0, life: 0.4, max: 0.4, s, c }); kick(); };
  function frame(t) {
    raf = 0; if (!alive) return;
    const dt = Math.min(0.05, (t - lastT) / 1000 || 0.016); lastT = t;
    fctx.clearRect(0, 0, W, H);
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i]; p.life -= dt; if (p.life <= 0) { parts.splice(i, 1); continue; }
      p.x += p.vx * dt; p.y += p.vy * dt; p.vy += p.g * dt; const k = p.life / p.max; fctx.globalAlpha = Math.min(1, k * 1.8);
      if (p.k === 'ring') { fctx.strokeStyle = p.c; fctx.lineWidth = 4; fctx.beginPath(); fctx.arc(p.x, p.y, 8 + p.s * (1 - k), 0, 7); fctx.stroke(); }
      else if (p.k === 'dot') { fctx.fillStyle = p.c; fctx.beginPath(); fctx.arc(p.x, p.y, p.s * 0.5, 0, 7); fctx.fill(); }
      else star4(fctx, p.x, p.y, p.s * (0.5 + 0.7 * k), p.c);
    }
    fctx.globalAlpha = 1;
    if (wipe) stepWipe(t);
    if (parts.length || wipe) raf = requestAnimationFrame(frame);
  }
  function kick() { if (!raf && alive) { lastT = performance.now(); raf = requestAnimationFrame(frame); } }

  /* ---------- せんの はなうた（ゆびごとに ひとつ） ---------- */
  function humStart(type) {
    if (quiet() || hums.size >= 4) return null; const a = audio(); if (!a) return null;
    try { const o = a.createOscillator(), gn = a.createGain(); o.type = type; gn.gain.value = 0; o.connect(gn).connect(a.destination); o.start(); const h = { o, g: gn, a }; hums.add(h); return h; } catch { return null; }
  }
  function humSet(h, y, vol) {
    if (!h) return;
    try { const t = h.a.currentTime, f = HUM[clamp(Math.round((1 - y / H) * (HUM.length - 1)), 0, HUM.length - 1)];
      h.o.frequency.setTargetAtTime(f, t, 0.035); h.g.gain.cancelScheduledValues(t); h.g.gain.setTargetAtTime(quiet() ? 0 : vol, t, 0.03); h.g.gain.setTargetAtTime(0, t + 0.14, 0.1); } catch { /* 音なしで かく */ }
  }
  function humStop(h) {
    if (!h || !hums.delete(h)) return;
    try { const t = h.a.currentTime; h.g.gain.cancelScheduledValues(t); h.g.gain.setTargetAtTime(0, t, 0.03); h.o.stop(t + 0.25); h.o.onended = () => { try { h.g.disconnect(); } catch { /* もう切れている */ } }; } catch { /* もう止まっている */ }
  }

  /* ---------- かく ---------- */
  function sym(fn) { // まんげきょう：まんなかの まわりに 6 かい ×（うらがえし）
    if (!kal) return fn();
    const cx = W / 2, cy = H / 2;
    for (let k = 0; k < 6; k++) for (const m of [1, -1]) { ctx.save(); ctx.translate(cx, cy); ctx.rotate(k * Math.PI / 3); ctx.scale(1, m); ctx.translate(-cx, -cy); fn(); ctx.restore(); }
  }
  function seg(p, x0, y0, cx, cy, x1, y1) {
    const w = p.w, len = Math.hypot(x1 - x0, y1 - y0) || 1, nx = -(y1 - y0) / len, ny = (x1 - x0) / len;
    const col = p.kind === 'rainbow' ? `hsl(${(p.hue + p.dist * 0.55) % 360} 92% 58%)` : p.col;
    const stars = [];
    if (p.kind === 'sparkle') { p.acc += len; while (p.acc > 15) { p.acc -= 15; stars.push([x1 + rand(-w, w), y1 + rand(-w, w), rand(3, 5 + w * 0.5), pick(GLITTER)]); } }
    sym(() => {
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.quadraticCurveTo(cx, cy, x1, y1);
      if (p.kind === 'eraser') { ctx.globalCompositeOperation = 'destination-out'; ctx.lineWidth = w * 2.6; ctx.strokeStyle = '#000'; ctx.stroke(); ctx.globalCompositeOperation = 'source-over'; return; }
      if (p.kind === 'sparkle') { ctx.strokeStyle = '#FFE27A'; ctx.lineWidth = Math.max(3, w * 0.3); ctx.stroke(); for (const s of stars) star4(ctx, s[0], s[1], s[2], s[3]); return; }
      ctx.strokeStyle = col; ctx.lineWidth = w;
      if (night) { ctx.shadowColor = col; ctx.shadowBlur = kal ? 6 : 12; }
      ctx.stroke(); ctx.shadowBlur = 0;
      // クレヨンの かすれ：せんの なかに ほそい しろい すじ
      ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(1, w * 0.09); ctx.globalAlpha = night ? 0.3 : 0.22;
      for (const o of p.gr) { if (Math.random() < 0.3) continue; const ox = nx * o * w, oy = ny * o * w; ctx.beginPath(); ctx.moveTo(x0 + ox, y0 + oy); ctx.quadraticCurveTo(cx + ox, cy + oy, x1 + ox, y1 + oy); ctx.stroke(); }
      ctx.globalAlpha = 1;
    });
    if (stars.length) { for (const s of stars) spark(s[0], s[1], 1, { v: 50, g: 60, life: 0.7, c: s[3] }); const now = performance.now(); if (now - lastChime > 110) { lastChime = now; tone(pick(NOTES) * 2, 0.3, 'sine', 0.035); } }
    if (p.kind === 'eraser') { const now = performance.now(); if (now - lastRub > 130) { lastRub = now; noise(0.1, 0.03, 2600, 0.8); spark(x1, y1, 2, { k: 'dot', c: '#F7A8C6', v: 60, s: 7, life: 0.5 }); } }
  }
  function putStamp(x, y, soft) {
    const im = stampImg(stamp), s = Math.min(W, H) * 0.17 * rand(0.8, 1.25), rot = rand(-0.35, 0.35);
    const draw = () => sym(() => { ctx.save(); ctx.translate(x, y); ctx.rotate(rot); ctx.drawImage(im, -s / 2, -s / 2, s, s); ctx.restore(); });
    if (im.complete && im.naturalWidth) draw(); else im.addEventListener('load', () => { if (alive) draw(); }, { once: true });
    ring(x, y, s * 0.6, pick(GLITTER)); spark(x, y, soft ? 3 : 7, { v: 170 });
    const f = HUM[clamp(Math.round((1 - y / H) * (HUM.length - 1)), 0, HUM.length - 1)];
    tone(f * 0.5, 0.2, 'sine', soft ? 0.07 : 0.13, f * 0.5); tone(f, 0.12, 'triangle', 0.05, 0, 0.09); // ぼよん
  }
  function firstTouch() { if (touched) return; touched = true; q('.oek-hint')?.remove(); later(peek, rand(15000, 22000)); }
  function down(e) {
    if (e.button > 0 || pts.size >= 8) return;
    e.preventDefault(); closeTray(); firstTouch();
    rect = cv.getBoundingClientRect();
    try { paperEl.setPointerCapture(e.pointerId); } catch { /* つかめなくても かける */ }
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    if (tool === 'stamp') { putStamp(x, y); pts.set(e.pointerId, { kind: 'stamp', x, y, acc: 0 }); return; }
    const kind = tool[0] === 'c' ? 'crayon' : tool, i = Number(tool.slice(1));
    const col = kind === 'crayon' ? (i === 7 && night ? '#FFFFFF' : CRAYONS[i]) : '';
    const b = base * SIZES[sizeI];
    const p = { kind, col, x, y, mx: x, my: y, t: e.timeStamp, w: b, b, dist: 0, acc: 0, hue: rand(0, 360), gr: [rand(-0.34, 0.34), rand(-0.34, 0.34)] };
    pts.set(e.pointerId, p);
    seg(p, x, y, x, y, x + 0.1, y + 0.1); // さわった ところに てん
    if (kind === 'crayon' || kind === 'rainbow') { p.hum = humStart(kind === 'rainbow' ? 'triangle' : 'sine'); humSet(p.hum, y, 0.05); }
    if (kind === 'sparkle') spark(x, y, 5);
  }
  function step(p, x, y, t) {
    const d = Math.hypot(x - p.x, y - p.y); if (d < 1.5) return;
    if (p.kind === 'stamp') { p.acc += d; p.x = x; p.y = y; if (p.acc > Math.min(W, H) * 0.16) { p.acc = 0; putStamp(x, y, true); } return; }
    const v = d / Math.max(1, t - p.t); // はやく うごかすと すこし ほそく
    p.w += (p.b * clamp(1.3 - v * 0.4, 0.62, 1.3) - p.w) * 0.3; p.dist += d;
    const mx = (p.x + x) / 2, my = (p.y + y) / 2;
    seg(p, p.mx, p.my, p.x, p.y, mx, my);
    p.mx = mx; p.my = my; p.x = x; p.y = y; p.t = t;
  }
  function move(e) {
    const p = pts.get(e.pointerId); if (!p) return;
    const list = e.getCoalescedEvents ? e.getCoalescedEvents() : null;
    if (list && list.length) for (const c of list) step(p, c.clientX - rect.left, c.clientY - rect.top, c.timeStamp || e.timeStamp); else step(p, e.clientX - rect.left, e.clientY - rect.top, e.timeStamp);
    if (p.hum) humSet(p.hum, p.y, 0.055);
  }
  function up(e) {
    const p = pts.get(e.pointerId); if (!p) return; pts.delete(e.pointerId);
    if (p.kind !== 'stamp' && p.dist > 2) seg(p, p.mx, p.my, p.x, p.y, p.x, p.y);
    humStop(p.hum);
  }

  /* ---------- ぜんぶ けす（くまさんが ふいてくれる）と、ひとつ もどす ---------- */
  function wipeAll() {
    if (wipe || !W) return; closeTray();
    syncMaster(); snap = master; master = null; // けす まえの えを とっておく
    const rm = reduceMotion();
    wipe = { t0: performance.now(), dur: rm ? 900 : 1500, px: 0, n: -1, rm };
    undoBtn.classList.remove('show'); sweeper.classList.add('go'); kick();
  }
  function stepWipe(t) {
    const k = clamp((t - wipe.t0) / wipe.dur, 0, 1), x = -70 + k * (W + 140), y = H * (wipe.rm ? 0.5 : 0.5 + 0.3 * Math.sin(k * Math.PI * 5));
    sweeper.style.transform = `translate(${(x - 65).toFixed(1)}px,${(y - 65).toFixed(1)}px)`;
    const cx = clamp(x, 0, W); if (cx > wipe.px) { ctx.clearRect(wipe.px - 1, 0, cx - wipe.px + 1, H); wipe.px = cx; }
    const s = Math.floor(k * 8); if (s > wipe.n) { wipe.n = s; noise(0.18, 0.045, 1300 + s * 220, 0.8); tone(NOTES[s % 8], 0.12, 'sine', 0.04); spark(cx, y, 4, { c: '#9EE7FF', k: 'dot', s: 9 }); }
    if (k >= 1) { wipe = null; master = null; sweeper.classList.remove('go'); ctx.clearRect(0, 0, W, H); melody([784, 1047, 1319], 0.09, 'sine', 0.07); spark(W / 2, H / 2, 14, { v: 260 }); undoBtn.classList.add('show'); clearTimeout(undoBtn._t); undoBtn._t = later(() => { undoBtn.classList.remove('show'); snap = null; }, 12000); }
  }
  function undo() {
    if (!snap) return; syncMaster();
    const mw = Math.max(snap.width, master.width), mh = Math.max(snap.height, master.height), m = mk(mw, mh), c = m.getContext('2d');
    c.drawImage(snap, (mw - snap.width) >> 1, (mh - snap.height) >> 1); c.drawImage(master, (mw - master.width) >> 1, (mh - master.height) >> 1); // あとから かいた せんは うえに のこす
    master = m; snap = null; blit(); undoBtn.classList.remove('show');
    melody([1047, 784, 523], 0.08, 'triangle', 0.08); spark(W / 2, H / 2, 10, { v: 220 });
  }

  /* ---------- どうぐ ---------- */
  function wiggle(el) { if (!reduceMotion() && el.animate) el.animate([{ transform: 'rotate(0)' }, { transform: 'rotate(-9deg) scale(1.12)' }, { transform: 'rotate(7deg) scale(1.06)' }, { transform: 'rotate(0)' }], { duration: 320, easing: 'ease-out' }); }
  function paint() {
    for (const b of tools.querySelectorAll('button')) b.classList.toggle('on', b.dataset.t === tool || (b.dataset.t === 'kal' && kal));
    root.style.setProperty('--k', [0.82, 1, 1.18][sizeI]); root.classList.toggle('kal', kal); root.classList.toggle('night', night);
  }
  function choose(btn) {
    const t = btn.dataset.t; firstTouch(); wiggle(btn.firstElementChild || btn);
    if (t === 'wipe') return wipeAll();
    if (t === 'paper') return trayKind === 'paper' ? closeTray() : openTray('paper');
    if (t === 'kal') { kal = !kal; closeTray(); melody(kal ? [523, 659, 784, 1047, 1319] : [1047, 784, 523], 0.07, 'sine', 0.08); if (kal) spark(W / 2, H / 2, 16, { v: 240, g: 0 }); return paint(); }
    if (t === 'stamp') { tool = 'stamp'; pop(); paint(); return trayKind === 'stamp' ? closeTray() : openTray('stamp'); }
    closeTray();
    if (tool === t && t !== 'eraser') { sizeI = (sizeI + 1) % 3; tone([880, 660, 440][sizeI], 0.14, 'triangle', 0.1); } // おなじ ペンを もういちど：ふとさが かわる
    else if (t === 'rainbow') melody([523, 587, 659, 784, 880, 1047], 0.05, 'triangle', 0.08);
    else if (t === 'sparkle') { tone(1568, 0.35, 'sine', 0.06); tone(2093, 0.4, 'sine', 0.05, 0, 0.08); }
    else if (t === 'eraser') noise(0.14, 0.05, 2400, 0.8);
    else tone(NOTES[Number(t.slice(1))], 0.2, 'triangle', 0.11);
    tool = t; paint();
  }
  function openTray(kind) {
    trayKind = kind; tray.hidden = false; tray.className = 'oek-tray oek-t-' + kind;
    tray.innerHTML = kind === 'stamp'
      ? STAMPS.map((s) => `<button type="button" data-s="${s}" class="${s === stamp ? 'on' : ''}" aria-label="スタンプ">${stampHtml(s)}</button>`).join('')
      : PAPERS.map(([k, n, pg]) => `<button type="button" data-p="${k}" class="oek-th ${n ? 'n' : ''} ${k === paperKey ? 'on' : ''}" aria-label="かみ">${pg ? pageSvg(pg, 'oek-pgs') : ''}</button>`).join('');
    tone(700, 0.1, 'triangle', 0.07, 300);
  }
  function closeTray() { if (!trayKind) return; trayKind = ''; tray.hidden = true; tray.innerHTML = ''; }
  function pickTray(b) {
    if (b.dataset.s) { stamp = b.dataset.s; curEl.innerHTML = stampHtml(stamp); wiggle(curEl); tone(520, 0.16, 'sine', 0.12, 400); }
    else { const p = PAPERS.find((x) => x[0] === b.dataset.p); paperKey = p[0]; night = p[1]; page = p[2]; pageEl.innerHTML = page ? pageSvg(page) : ''; melody(night ? [659, 523, 392] : [523, 659, 784], 0.09, 'sine', 0.08); if (night) spark(W / 2, H / 3, 12, { v: 200, g: 20, life: 1.2 }); }
    closeTray(); paint();
  }

  /* ---------- ときどき、おともだちが のぞきに くる ---------- */
  function leave(el) { el.classList.remove('in'); later(() => { el.remove(); if (peekEl === el) peekEl = null; }, 450); }
  function peek() {
    later(peek, rand(30000, 46000));
    if (document.hidden || peekEl || wipe) return;
    const who = pick(MASCOTS), el = document.createElement('button');
    el.type = 'button'; el.className = 'oek-peek ' + pick(['b', 'b', 'l', 'r']); el.setAttribute('aria-label', 'おともだち'); el.innerHTML = mascot(who);
    el.style.setProperty('--p', rand(12, 70).toFixed(0) + '%'); paperEl.append(el); peekEl = el;
    later(() => el.classList.add('in'), 30); tone(NOTES[5], 0.12, 'sine', 0.06); tone(NOTES[7], 0.18, 'sine', 0.06, 0, 0.12);
    later(() => { if (!el.dataset.done) leave(el); }, 9000);
    el.addEventListener('pointerdown', (e) => {
      e.stopPropagation(); e.preventDefault(); if (el.dataset.done) return; el.dataset.done = '1';
      melody(TUNES[who], 0.11, 'triangle', 0.1); // なかまごとに ちがう うた
      const n = reduceMotion() ? 10 : 40; for (let i = 0; i < n; i++) parts.push({ k: i % 3 ? 'star' : 'dot', x: rand(0, W), y: rand(-60, -5), vx: rand(-20, 20), vy: rand(60, 200), g: 120, life: rand(1.6, 2.8), max: 2.8, s: rand(7, 15), c: pick(GLITTER.concat(CRAYONS.slice(0, 7))) });
      kick(); if (!reduceMotion() && el.animate) el.firstElementChild.animate([{ transform: 'translateY(0) rotate(0)' }, { transform: 'translateY(-28px) rotate(-12deg)' }, { transform: 'translateY(0) rotate(10deg)' }, { transform: 'translateY(-14px) rotate(0)' }, { transform: 'translateY(0)' }], { duration: 900, easing: 'ease-out' });
      later(() => leave(el), 1500);
    });
  }

  /* ---------- えを ほぞん（おとな むけ。ながおしで うごく） ---------- */
  let holdT = 0;
  function save() {
    const out = mk(cv.width, cv.height), o = out.getContext('2d');
    o.fillStyle = night ? '#1B2247' : '#FFFFFF'; o.fillRect(0, 0, out.width, out.height); o.drawImage(cv, 0, 0);
    const done = () => out.toBlob((b) => { if (!b) return; const u = URL.createObjectURL(b), a = document.createElement('a'); a.href = u; a.download = 'oekaki.png'; a.style.display = 'none'; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 5000); }, 'image/png');
    if (!page) return done();
    const im = new Image(), s = Math.min(W, H) * 0.92 * dpr;
    im.onload = () => { o.drawImage(im, (out.width - s) / 2, (out.height - s) / 2, s, s); done(); }; im.onerror = done;
    im.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(pageSvg(page).replace('<svg ', '<svg width="800" height="800" '));
  }
  const holdEnd = () => { if (!holdT) return; clearTimeout(holdT); timers.delete(holdT); holdT = 0; saveBtn.classList.remove('hold'); tip.classList.add('show'); later(() => tip.classList.remove('show'), 1800); };
  saveBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); saveBtn.classList.add('hold'); holdT = later(() => { holdT = 0; saveBtn.classList.remove('hold'); save(); melody([784, 1047], 0.1, 'sine', 0.08); }, 750); });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) saveBtn.addEventListener(ev, holdEnd);

  /* ---------- つなぐ ---------- */
  const stopEv = (e) => e.preventDefault();
  paperEl.addEventListener('pointerdown', down); paperEl.addEventListener('pointermove', move); paperEl.addEventListener('pointerup', up); paperEl.addEventListener('pointercancel', up);
  root.addEventListener('contextmenu', stopEv); root.addEventListener('dblclick', stopEv); root.addEventListener('gesturestart', stopEv);
  tools.addEventListener('pointerdown', (e) => { const b = e.target.closest('button'); if (b) { e.preventDefault(); choose(b); } });
  tools.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && e.detail === 0) choose(b); }); // キーボードでも えらべる
  tray.addEventListener('pointerdown', (e) => { const b = e.target.closest('button'); if (b) { e.preventDefault(); pickTray(b); } });
  undoBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); undo(); });
  paint();

  return () => {
    alive = false; ro.disconnect(); cancelAnimationFrame(raf);
    for (const id of timers) clearTimeout(id); timers.clear();
    for (const h of [...hums]) humStop(h);
    pts.clear(); parts.length = 0; master = snap = null; cv.width = cv.height = fx.width = fx.height = 1; // おおきな えの きおくを かえす
    stage.innerHTML = '';
  };
}

const art = () => `<svg class="oek-art" viewBox="0 0 104 104" aria-hidden="true">${g(`<rect x="12" y="20" width="68" height="70" rx="9" fill="#fff" transform="rotate(-7 46 55)"/><path d="M24 66c6-22 13 12 20-8s11 6 17-6" stroke="#E8473B" stroke-width="6" fill="none"/><path d="M26 44c5-6 9 4 14-2" stroke="#45A3E6" stroke-width="5" fill="none"/><circle cx="58" cy="40" r="6.5" fill="#F7C531" stroke-width="2.5"/><g transform="rotate(38 76 52)"><path d="M69 30l4-13q3-5 6 0l4 13z" fill="#5DB548"/><rect x="66" y="29" width="20" height="50" rx="5" fill="#5DB548"/><rect x="66" y="43" width="20" height="14" fill="#fff" fill-opacity=".55"/></g>`)}</svg>`;

export default { id: 'oekaki', name: 'おえかき', color: 'orange', art, start };
