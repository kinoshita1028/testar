import { S, $, $$, unlocked, icon, mascot, sticker, burst, confetti, reduceMotion, tone, NOTES, pop, whistle, audio } from './kit.js';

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

export default { id: 'bubbles', name: 'しゃぼんだま', color: 'pink', art: () => `<span class="pg-bub"><i></i><i></i><i></i></span>`, start: bubbles };
