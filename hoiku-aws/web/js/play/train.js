import { S, $, $$, unlocked, icon, mascot, sticker, burst, confetti, reduceMotion, tone, NOTES, pop, whistle, audio } from './kit.js';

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

export default { id: 'train', name: 'でんしゃ', color: 'sky', art: () => `<span class="pg-loco">${mascot('mimi', '')}</span>`, start: train };
