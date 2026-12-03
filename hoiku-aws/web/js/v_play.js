// あそびば：子どもが自分でさわって遊ぶ画面。ログインしなくても開ける。文字が読めなくても遊べるように、絵と大きなボタンで。
import { S, $, $$, esc, api, go, setKids, unlocked, icon, mascot, burst, reduceMotion } from './core.js';
import { sticker, confetti } from './icons.js';

/* ---------- 小さな音（しずかモードでは鳴らさない） ---------- */
let actx = null;
const quiet = () => document.documentElement.classList.contains('quiet');
function tone(freq, dur = 0.16, type = 'sine', vol = 0.12, slide = 0) {
  if (quiet()) return;
  try {
    actx ??= new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume();
    const o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime;
    o.type = type; o.frequency.setValueAtTime(freq, t); if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(actx.destination); o.start(t); o.stop(t + dur + 0.02);
  } catch { /* 音が出せない端末では、音なしで遊ぶ */ }
}
const NOTES = [523, 587, 659, 784, 880, 1047];
const pop = () => tone(900, 0.08, 'triangle', 0.1, -500);
const whistle = () => { tone(880, 0.25, 'square', 0.06); setTimeout(() => tone(700, 0.4, 'square', 0.06), 220); };

const GAMES = [
  { id: 'chari', name: 'こえチャリ', color: 'yellow', art: () => `<span class="pg-bike small">${mascot('piyo', '')}<i></i><i></i></span>` },
  { id: 'train', name: 'でんしゃ', color: 'sky', art: () => `<span class="pg-loco">${mascot('mimi', '')}</span>` },
  { id: 'animals', name: 'どうぶつ', color: 'green', art: () => mascot('mojapo', 'cheer') },
  { id: 'bubbles', name: 'しゃぼんだま', color: 'pink', art: () => `<span class="pg-bub"><i></i><i></i><i></i></span>` },
];

export async function playView({ game }, app) {
  let stop = null; let holdTimer = 0;
  if (S.me && !game) api('/play/ping', { method: 'POST' }).catch(() => {});
  const exit = () => { setKids(false); document.exitFullscreen?.().catch(() => {}); go(S.me ? '/' : '/login', { force: true }); };
  app.className = 'play-root';
  app.innerHTML = `<div class="play ${S.kids ? 'kids' : ''}" id="play">
    <header class="play-top">
      <button class="play-btn" id="p-back" aria-label="もどる" ${game ? '' : 'hidden'}>${icon('back')}</button>
      <h1>${game ? esc(GAMES.find((g) => g.id === game)?.name ?? '') : 'あそびば'}</h1>
      <button class="play-lock" id="p-lock" aria-label="${S.kids ? 'おとなの人：ながおしで ロックをはずす' : 'おとなの画面にもどる'}">${S.kids ? `${icon('shield')}<span>おとなは ながおし</span><i class="hold"></i>` : `${icon('x')}<span>おわる</span>`}</button>
    </header>
    <main class="play-stage" id="stage"></main></div>`;
  const stage = $('#stage');
  $('#p-back').onclick = () => go('/play', { force: true });
  const lock = $('#p-lock');
  if (S.kids) {
    const start = () => { lock.classList.add('holding'); holdTimer = setTimeout(() => { setKids(false); tone(660, 0.2); go(location.pathname, { replace: true, force: true }); }, 2000); };
    const cancel = () => { lock.classList.remove('holding'); clearTimeout(holdTimer); };
    lock.addEventListener('pointerdown', start); for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) lock.addEventListener(ev, cancel);
    lock.addEventListener('contextmenu', (e) => e.preventDefault());
  } else lock.onclick = exit;

  if (!game) {
    stage.innerHTML = `<div class="play-hub">${GAMES.map((g) => `<button class="play-card" data-g="${g.id}" style="--pc:var(--cr-${g.color})"><span class="pc-art">${g.art()}</span><b>${g.name}</b></button>`).join('')}</div>
      ${S.kids ? '' : `<div class="play-adult"><button class="btn" id="kids">${icon('shield')}こどもモードにする</button><p>こどもモードにすると、あそびば から出られなくなります（ほかの画面や相談の内容は開けません）。出るときは、右上を 2 秒 ながおしします。</p></div>`}`;
    stage.onclick = (e) => { const c = e.target.closest('[data-g]'); if (c) { tone(NOTES[GAMES.findIndex((g) => g.id === c.dataset.g)], 0.2); go(`/play/${c.dataset.g}`, { force: true }); } };
    $('#kids')?.addEventListener('click', () => { setKids(true); document.documentElement.requestFullscreen?.().catch(() => {}); go('/play', { replace: true, force: true }); });
  } else if (game === 'chari') stop = chari(stage);
  else if (game === 'train') stop = train(stage);
  else if (game === 'animals') stop = animals(stage);
  else if (game === 'bubbles') stop = bubbles(stage);
  else return go('/play', { replace: true, force: true });
  return () => { clearTimeout(holdTimer); stop?.(); app.className = ''; };
}

/* ================= こえチャリ：声の大きさで自転車がジャンプする ================= */
function chari(stage) {
  stage.innerHTML = `<div class="chari" id="ch">
    <div class="ch-sky"><span class="ch-cloud c1"></span><span class="ch-cloud c2"></span><span class="ch-sun"></span></div>
    <div class="ch-hills"></div><div class="ch-ground"></div>
    <div class="ch-objs" id="objs"></div>
    <div class="pg-bike" id="bike">${mascot('piyo', '')}<i></i><i></i></div>
    <div class="ch-score" aria-live="polite"><span class="ch-star"></span><b id="score">0</b></div>
    <div class="ch-meter" aria-hidden="true"><i id="meter"></i></div>
    <div class="ch-start" id="start"><p><b>おおきな こえで「わー！」</b><br>じてんしゃが ジャンプするよ</p>
      <button class="play-big" id="mic-on">${icon('mic')}こえで あそぶ</button>
      <button class="play-big alt" id="tap-on">タッチで あそぶ</button>
      <label class="check ch-all"><input type="checkbox" id="all"><span>みんなでモード（クラスみんなの こえで）</span></label></div>
    <p class="ch-hint" id="hint" hidden></p></div>`;
  const box = $('#ch'), bike = $('#bike'), objs = $('#objs'), meter = $('#meter');
  let raf = 0, stream = null, analyser = null, data = null, running = false, micOn = false;
  let y = 0, vy = 0, level = 0, last = 0, spawnAt = 0, score = 0, prevLoud = false; const items = [];
  const groundY = () => box.clientHeight * 0.2, maxH = () => box.clientHeight * 0.55;
  const jump = (power) => { if (y > 4) return; vy = 520 + 620 * Math.min(1, power); tone(300 + 500 * power, 0.25, 'triangle', 0.1, 400); };

  function frame(t) {
    raf = requestAnimationFrame(frame); const dt = Math.min(0.05, (t - last) / 1000 || 0.016); last = t;
    if (analyser) {
      analyser.getByteTimeDomainData(data); let sum = 0; for (const v of data) { const x = (v - 128) / 128; sum += x * x; }
      const rms = Math.sqrt(sum / data.length); const gain = $('#all')?.checked ? 2.2 : 4.5;
      level += (Math.min(1, rms * gain) - level) * 0.35; meter.style.height = `${Math.round(level * 100)}%`;
      const loud = level > 0.28; if (loud && !prevLoud) jump((level - 0.28) / 0.6); if (loud && y > 4 && vy < 0) vy += 900 * dt * level; prevLoud = loud;
    }
    vy -= 1500 * dt; y = Math.max(0, Math.min(maxH(), y + vy * dt)); if (y === 0 && vy < 0) vy = 0;
    bike.style.transform = `translateY(${-y}px) rotate(${y > 4 ? Math.max(-14, Math.min(14, -vy / 60)) : 0}deg)`;
    bike.classList.toggle('air', y > 4);
    if (!running) return;
    if (t > spawnAt) { spawnAt = t + 1100 + Math.random() * 900; const star = Math.random() < 0.72; const el = document.createElement('span'); el.className = star ? 'ch-item star' : 'ch-item puddle'; const h = star ? 30 + Math.random() * maxH() * 0.85 : 0; el.style.bottom = `${groundY() + h}px`; objs.appendChild(el); items.push({ el, x: box.clientWidth + 40, h, star }); }
    const bx = bike.offsetLeft + bike.offsetWidth / 2; const speed = Math.max(180, box.clientWidth * 0.32);
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]; it.x -= speed * dt; it.el.style.transform = `translateX(${it.x}px)`;
      if (!it.hit && Math.abs(it.x + 22 - bx) < 46) {
        if (it.star && Math.abs(it.h - y) < 70) { it.hit = true; it.el.classList.add('got'); score++; $('#score').textContent = score; tone(NOTES[score % NOTES.length], 0.18, 'triangle'); const r = it.el.getBoundingClientRect(); burst(r.left + 20, r.top + 20, 8); if (score % 5 === 0 && !reduceMotion()) confetti(box, 22); }
        else if (!it.star && y < 8) { it.hit = true; it.el.classList.add('splash'); tone(180, 0.2, 'sawtooth', 0.06, -80); bike.classList.remove('wob'); void bike.offsetWidth; bike.classList.add('wob'); }
      }
      if (it.x < -80) { it.el.remove(); items.splice(i, 1); }
    }
  }
  const begin = () => { $('#start').hidden = true; running = true; box.classList.add('go'); spawnAt = performance.now() + 600; };
  $('#mic-on').onclick = async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      actx ??= new (window.AudioContext || window.webkitAudioContext)(); await actx.resume();
      analyser = actx.createAnalyser(); analyser.fftSize = 1024; data = new Uint8Array(analyser.fftSize); actx.createMediaStreamSource(stream).connect(analyser); micOn = true; box.classList.add('mic'); begin();
    } catch { const h = $('#hint'); h.hidden = false; h.textContent = 'マイクが つかえなかったので、タッチで あそぼう'; begin(); }
  };
  $('#tap-on').onclick = begin;
  const tap = (e) => { if (!running || e.target.closest('button, label')) return; jump(micOn ? 0.5 : 0.75); };
  box.addEventListener('pointerdown', tap);
  const key = (e) => { if (e.code === 'Space' && running) { e.preventDefault(); jump(0.75); } }; window.addEventListener('keydown', key);
  raf = requestAnimationFrame(frame);
  return () => { cancelAnimationFrame(raf); window.removeEventListener('keydown', key); stream?.getTracks().forEach((t) => t.stop()); };
}

/* ================= でんしゃ：線路の上を走る。おすと ぽっぽー、なかまを のせられる ================= */
function train(stage) {
  const base = ['#E8473B', '#45A3E6', '#5DB548']; const more = ['#F7C531', '#EE6FA6', '#9061CF', '#2BB3A3'];
  const colors = !S.me || unlocked('play_colors') ? [...base, ...more] : base; let ci = 0;
  const riders = ['piyo', 'moko', 'mojapo'];
  stage.innerHTML = `<div class="trainbox"><svg viewBox="0 0 800 480" class="train-svg" id="tsvg" role="img" aria-label="でんしゃ">
      <path id="rail" d="M170 110 H630 a130 130 0 0 1 0 260 H170 a130 130 0 0 1 0 -260 Z" fill="none"/>
      <use href="#rail" class="rail-bed"/><use href="#rail" class="rail-ties"/><use href="#rail" class="rail-line"/>
      <g class="tr-pond"><ellipse cx="400" cy="290" rx="130" ry="40"/></g>
      <g class="tr-station" transform="translate(400 52)"><rect x="-70" y="-16" width="140" height="34" rx="8"/><text y="8" text-anchor="middle">えき</text></g>
      ${riders.map((r, i) => `<g class="tr-wait" data-r="${i}" transform="translate(${320 + i * 80} 195)" tabindex="0" role="button" aria-label="なかまを のせる"><use href="#m-${r}" width="70" height="70" x="-35" y="-35"/></g>`).join('')}
      <g id="cars">${[0, 1, 2, 3].map((i) => `<g class="tr-car ${i === 0 ? 'loco' : ''}" data-c="${i}"><rect x="-34" y="-24" width="68" height="40" rx="10" class="body"/>${i === 0 ? '<rect x="-34" y="-40" width="30" height="22" rx="6" class="body"/><rect x="12" y="-36" width="12" height="16" rx="3" class="chim"/>' : `<g class="seat" data-s="${i - 1}"></g>`}<circle cx="-18" cy="18" r="9" class="wh"/><circle cx="18" cy="18" r="9" class="wh"/></g>`).join('')}</g>
    </svg>
    <div class="train-tools"><button class="play-big" id="toot">ぽっぽー</button><button class="play-big alt" id="color" aria-label="いろを かえる"><i class="dot" id="dot"></i>いろ</button><button class="play-big alt" id="off">おりる</button></div></div>`;
  const rail = $('#rail'), cars = $$('.tr-car', stage), L = rail.getTotalLength(); let pos = 0, speed = 90, boost = 0, raf = 0, last = 0; const seats = [null, null, null];
  const paint = () => { $('#tsvg').style.setProperty('--train', colors[ci]); $('#dot').style.background = colors[(ci + 1) % colors.length]; }; paint();
  const frame = (t) => { raf = requestAnimationFrame(frame); const dt = Math.min(0.05, (t - last) / 1000 || 0.016); last = t; boost = Math.max(0, boost - dt); pos = (pos + (speed + (boost > 0 ? 190 : 0)) * dt * (reduceMotion() ? 0.5 : 1)) % L;
    cars.forEach((c, i) => { const d = (pos - i * 82 + L * 4) % L; const p = rail.getPointAtLength(d), q = rail.getPointAtLength((d + 4) % L); c.setAttribute('transform', `translate(${p.x} ${p.y}) rotate(${Math.atan2(q.y - p.y, q.x - p.x) * 180 / Math.PI})`); }); };
  raf = requestAnimationFrame(frame);
  const toot = () => { boost = 2.2; whistle(); const r = cars[0].getBoundingClientRect(); burst(r.left + r.width / 2, r.top, 8); };
  $('#toot').onclick = toot; $('#cars').addEventListener('pointerdown', toot);
  $('#color').onclick = () => { ci = (ci + 1) % colors.length; paint(); tone(NOTES[ci % NOTES.length], 0.15); };
  const ride = (i) => { const w = $(`.tr-wait[data-r="${i}"]`, stage); const s = seats.indexOf(null); if (!w || w.classList.contains('gone') || s < 0) return; seats[s] = i; w.classList.add('gone'); $(`.seat[data-s="${s}"]`, stage).innerHTML = `<use href="#m-${riders[i]}" width="54" height="54" x="-27" y="-62"/>`; tone(NOTES[i + 2], 0.2, 'triangle'); if (!seats.includes(null)) { whistle(); boost = 3; if (!reduceMotion()) confetti($('.trainbox', stage), 24); } };
  $$('.tr-wait', stage).forEach((w) => { w.addEventListener('pointerdown', () => ride(+w.dataset.r)); w.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') ride(+w.dataset.r); }); });
  $('#off').onclick = () => { seats.fill(null); $$('.seat', stage).forEach((s) => { s.innerHTML = ''; }); $$('.tr-wait', stage).forEach((w) => w.classList.remove('gone')); pop(); };
  return () => cancelAnimationFrame(raf);
}

/* ================= どうぶつ：さわると うごく ================= */
function animals(stage) {
  const names = ['mimi', 'piyo', 'mojapo', 'moko', 'ho']; const moves = ['jump', 'spin', 'wig', 'grow'];
  const friends = !S.me || unlocked('play_friends') ? ['ladybug', 'snail'] : [];
  stage.innerHTML = `<div class="meadow" id="md"><span class="ch-sun"></span><span class="ch-cloud c1"></span><span class="ch-cloud c2"></span>
    <div class="md-row">${names.map((n, i) => `<button class="md-a" data-i="${i}" aria-label="どうぶつ">${mascot(n, '')}</button>`).join('')}</div>
    ${friends.map((f, i) => `<button class="md-f f${i}" data-f="${i}" aria-label="むし">${sticker(f)}</button>`).join('')}
    <div class="md-grass"></div></div>`;
  const md = $('#md'); const sky = ['star', 'heart', 'balloon', 'flower', 'note', 'rainbow'];
  md.addEventListener('pointerdown', (e) => {
    const a = e.target.closest('.md-a'); const f = e.target.closest('.md-f');
    if (a) { const mv = moves[Math.floor(Math.random() * moves.length)]; a.classList.remove(...moves); void a.offsetWidth; a.classList.add(mv); tone(NOTES[+a.dataset.i], 0.25, 'triangle'); burst(e.clientX, e.clientY, 10); return; }
    if (f) { f.classList.remove('run'); void f.offsetWidth; f.classList.add('run'); tone(1200, 0.08, 'sine', 0.08, 300); return; }
    const s = document.createElement('span'); s.className = 'md-pop'; s.innerHTML = sticker(sky[Math.floor(Math.random() * sky.length)]); const r = md.getBoundingClientRect(); s.style.left = `${e.clientX - r.left}px`; s.style.top = `${e.clientY - r.top}px`; md.appendChild(s); pop(); setTimeout(() => s.remove(), 1600);
  });
  return null;
}

/* ================= しゃぼんだま：さわると ふえる・われる ================= */
function bubbles(stage) {
  stage.innerHTML = `<div class="bubbles" id="bb"><span class="ch-cloud c1"></span><span class="ch-cloud c2"></span><div class="bb-who">${mascot('moko', 'cheer')}</div></div>`;
  const bb = $('#bb'); let n = 0;
  const make = (x, y) => { if (bb.querySelectorAll('.bub').length > 40) return; const b = document.createElement('button'); b.className = 'bub'; b.setAttribute('aria-label', 'しゃぼんだま'); const size = 44 + Math.random() * 64; b.style.cssText = `left:${x - size / 2}px;top:${y - size / 2}px;width:${size}px;height:${size}px;--dx:${(Math.random() * 160 - 80).toFixed(0)}px;--dur:${(5 + Math.random() * 4).toFixed(1)}s;--hue:${Math.floor(Math.random() * 360)}`; bb.appendChild(b); b.addEventListener('animationend', () => b.remove()); };
  const at = (e) => { const r = bb.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  bb.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('.bub');
    if (b) { b.classList.add('popped'); pop(); burst(e.clientX, e.clientY, 6); setTimeout(() => b.remove(), 160); return; }
    const [x, y] = at(e); for (let i = 0; i < 3; i++) make(x + Math.random() * 60 - 30, y + Math.random() * 40 - 20); tone(NOTES[n++ % NOTES.length], 0.12, 'sine', 0.07);
  });
  const timer = setInterval(() => { if (!reduceMotion()) make(bb.clientWidth * (0.3 + Math.random() * 0.4), bb.clientHeight - 90); }, 1400);
  return () => clearInterval(timer);
}
