import { S, $, $$, unlocked, icon, mascot, sticker, burst, confetti, reduceMotion, tone, NOTES, pop, whistle, audio } from './kit.js';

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

export default { id: 'animals', name: 'どうぶつ', color: 'green', art: () => mascot('mojapo', 'cheer'), start: animals };
