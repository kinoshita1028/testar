// あそびば：子どもが自分でさわって遊ぶ画面。ログインしなくても開ける。文字が読めなくても遊べるように、絵と大きなボタンで。
import { S, $, esc, api, go, setKids, icon } from './core.js';
import { tone, NOTES } from './play/kit.js';
import { GAMES } from './play/index.js';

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
    stage.onclick = (e) => { const c = e.target.closest('[data-g]'); if (c) { tone(NOTES[GAMES.findIndex((g) => g.id === c.dataset.g) % NOTES.length], 0.2); go(`/play/${c.dataset.g}`, { force: true }); } };
    $('#kids')?.addEventListener('click', () => { setKids(true); document.documentElement.requestFullscreen?.().catch(() => {}); go('/play', { replace: true, force: true }); });
  } else {
    const g = GAMES.find((x) => x.id === game);
    if (!g) return go('/play', { replace: true, force: true });
    stop = g.start(stage);
  }
  return () => { clearTimeout(holdTimer); stop?.(); app.className = ''; };
}
