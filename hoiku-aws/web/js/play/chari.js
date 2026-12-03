import { S, $, $$, unlocked, icon, mascot, sticker, burst, confetti, reduceMotion, tone, NOTES, pop, whistle, audio } from './kit.js';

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
      const actx = audio(); await actx.resume();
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

export default { id: 'chari', name: 'こえチャリ', color: 'yellow', art: () => `<span class="pg-bike small">${mascot('piyo', '')}<i></i><i></i></span>`, start: chari };
