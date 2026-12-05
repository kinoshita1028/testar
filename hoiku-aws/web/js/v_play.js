// あそびば：子どもが自分でさわって遊ぶ画面。ログインしなくても開ける。文字が読めなくても遊べるように、絵と大きなボタンで。
import { S, $, esc, api, go, setKids, icon } from './core.js';
import { tone, noise, NOTES, melody, pop, rand, pick, clamp, at, reduceMotion, mascot, sticker, burst } from './play/kit.js';
import { GAMES } from './play/index.js';

export async function playView({ game }, app) {
  let stop = null; let holdTimer = 0;
  if (S.me && !game) api('/play/ping', { method: 'POST' }).catch(() => {});
  const exit = () => { setKids(false); document.exitFullscreen?.().catch(() => {}); go('/', { force: true }); };   // ログイン中なら そのままホームへ。そうでなければ、ホームの入口がログイン画面へ回す（読み込み直したあとでも同じ）
  const title = game ? esc(GAMES.find((g) => g.id === game)?.name ?? '') : [...'あそびば'].map((c, i) => `<span style="--i:${i}">${c}</span>`).join('');
  app.className = 'play-root';
  app.innerHTML = `<div class="play ${S.kids ? 'kids' : ''}" id="play">
    <header class="play-top">
      <button class="play-btn" id="p-back" aria-label="もどる" ${game ? '' : 'hidden'}>${icon('back')}</button>
      <h1 id="p-title"${game ? '' : ' class="hub-title" aria-label="あそびば"'}>${title}</h1>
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
    stop = hubView(stage, $('#play'));
    $('#kids')?.addEventListener('click', () => { setKids(true); document.documentElement.requestFullscreen?.().catch(() => {}); go('/play', { replace: true, force: true }); });
  } else {
    const g = GAMES.find((x) => x.id === game);
    if (!g) return go('/play', { replace: true, force: true });
    stop = g.start(stage);
  }
  return () => { clearTimeout(holdTimer); stop?.(); app.className = ''; };
}

/* ---------- あそびばの入口：カードも まわりの絵も、さわると こたえる ---------- */
const FRIENDS = ['piyo', 'mimi', 'moko', 'mojapo', 'ho'];
// なかまごとの あいさつ（音のならびと音色）
const VOICE = { piyo: [[1319, 1175, 1319], 'triangle'], mimi: [[784, 1047], 'sine'], moko: [[392, 330], 'triangle'], mojapo: [[659, 784, 880, 1047], 'sine'], ho: [[523, 0, 523], 'sine'] };
const FLOWERS = ['tulip', 'flower', 'clover', 'sakura', 'flower', 'tulip'];
const SKY = ['day', 'eve', 'night'];
const MOON = `<svg class="hub-moon" viewBox="0 0 64 64" aria-hidden="true" focusable="false"><path d="M42 7C27 7 15 19 15 33s12 26 27 26c-9-5-14-15-14-26S33 12 42 7Z" fill="#FFE9A3" stroke="#3B2A1F" stroke-width="3" stroke-linejoin="round"/><path d="M19.5 30q2 2.4 4 0M21 40q3 3 6 0" fill="none" stroke="#3B2A1F" stroke-width="2.4" stroke-linecap="round"/><ellipse cx="19" cy="36" rx="2.6" ry="1.8" fill="#FF8FB1"/></svg>`;
const HILL = `<svg class="hub-hill" viewBox="0 0 400 60" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path d="M0 20Q60 2 130 14T260 12T400 16V60H0Z" fill="#9BDB78"/><path d="M0 44Q90 30 190 42T400 38V60H0Z" fill="#7CC95B"/><path d="M0 20Q60 2 130 14T260 12T400 16" fill="none" stroke="#3B2A1F" stroke-width="3" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>`;

function hubView(stage, play) {
  const timers = new Set(); let dead = false; let going = false;
  const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); if (!dead) fn(); }, ms); timers.add(id); return id; };
  const calm = reduceMotion();
  const kick = (el, cls) => { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); };
  let friend = Math.floor(Math.random() * FRIENDS.length);

  stage.innerHTML = `<div class="hub ${S.kids ? 'kids' : ''}" id="hub" data-sky="day">
    <div class="hub-fx hub-eve" aria-hidden="true"></div><div class="hub-fx hub-night" aria-hidden="true"></div>
    <div class="hub-top" aria-hidden="true">
      <div class="hub-toy hub-sun" data-toy="sun"><span>${sticker('sun')}${MOON}</span></div>
      <div class="hub-toy hub-cloud c1" data-toy="cloud">${sticker('cloud')}</div>
      <div class="hub-toy hub-cloud c2" data-toy="cloud">${sticker('cloud')}</div>
      ${[0, 1, 2].map((i) => `<div class="hub-toy hub-star s${i + 1}" data-toy="star" data-n="${i}">${sticker('star')}</div>`).join('')}
      <div class="hub-toy hub-peek" data-toy="peek"><span class="hub-peekin">${mascot(FRIENDS[friend], '')}</span></div>
    </div>
    <div class="hub-grid">${GAMES.map((g, i) => `<button class="hub-card" data-g="${g.id}" data-i="${i}" style="--pc:var(--cr-${g.color});--i:${i}"><span class="hub-art" aria-hidden="true"><span class="pc-art">${g.art()}</span></span><b>${esc(g.name)}</b></button>`).join('')}</div>
    <div class="hub-bottom">${HILL}
      ${FLOWERS.map((f, i) => `<div class="hub-toy hub-flower f${i + 1}" data-toy="flower" data-n="${i}" aria-hidden="true">${sticker(f)}</div>`).join('')}
      ${S.kids ? '' : `<div class="hub-adult"><button class="hub-kidsbtn" id="kids">${icon('shield')}こどもモードにする</button><p><b>おとなの方へ</b>　こどもモードにすると、あそびば から出られなくなります（ほかの画面や相談の内容は開けません）。出るときは、右上を 2 秒 ながおしします。</p></div>`}
    </div>
    <div class="hub-pops" aria-hidden="true"></div></div>`;
  const hub = $('#hub', stage), grid = $('.hub-grid', hub), pops = $('.hub-pops', hub);

  // カードの大きさは、画面に合わせて ここで決める（絵は 104px の箱ごと 拡大・縮小するので、どんな絵でも はみ出さない）
  const layout = () => {
    const W = hub.clientWidth, w = grid.clientWidth, h = grid.clientHeight; if (!w || !h) return;
    const n = GAMES.length, gap = W >= 720 ? 20 : 12;
    // 2 列と 4 列の両方を計算して、絵が大きくなるほうを選ぶ（たて長なら 2 列、よこ長なら 4 列になる）
    const fit = (cols) => {
      const rows = Math.ceil(n / cols); let cw = Math.min((w - gap * (cols - 1)) / cols, 340), ch = (h - gap * (rows - 1)) / rows;
      ch = Math.min(ch, cw * 1.12); cw = Math.min(cw, ch * 1.5);
      const fs = clamp(ch * 0.15, 15, 30); return { cols, cw, ch, fs, art: Math.max(36, Math.min(cw - 26, ch - fs * 1.5 - 26)) };
    };
    const a = fit(Math.min(n, 2)), b = fit(Math.min(n, 4)), { cols, cw, ch, fs, art } = b.art >= a.art ? b : a;
    const st = hub.style;
    st.setProperty('--cols', cols); st.setProperty('--cw', Math.floor(cw) + 'px'); st.setProperty('--ch', Math.floor(ch) + 'px'); st.setProperty('--gap', gap + 'px');
    st.setProperty('--fs', fs.toFixed(1) + 'px'); st.setProperty('--art', Math.floor(art) + 'px'); st.setProperty('--k', (art / 104).toFixed(3));
  };
  layout();
  const ro = window.ResizeObserver ? new ResizeObserver(layout) : null; ro?.observe(hub);
  window.addEventListener('resize', layout);

  /** さわった所に出る小さな絵（さわれない・すぐ消える・数は少しだけ） */
  const puff = (x, y, html, cls = '', ttl = 1200) => {
    while (pops.childElementCount > 13) pops.firstElementChild.remove();
    const el = document.createElement('i'); el.className = 'hub-pop ' + cls; el.style.left = x + 'px'; el.style.top = y + 'px'; el.innerHTML = html;
    pops.appendChild(el); later(() => el.remove(), calm ? Math.min(ttl, 800) : ttl); return el;
  };
  const mid = (el) => { const a = el.getBoundingClientRect(), b = hub.getBoundingClientRect(); return { x: a.left - b.left + a.width / 2, y: a.top - b.top + a.height / 2 }; };
  const setSky = (name) => { hub.dataset.sky = name; play.classList.toggle('hub-dark', name === 'night'); };

  let sunTaps = 0, bugs = 0, toyAt = -1e9;
  const TOYS = {
    sun(el) {
      sunTaps++; kick(el, 'spin'); const c = mid(el), night = hub.dataset.sky === 'night';
      if (night) melody([1047, 880, 784], 0.15, 'sine', 0.08); else { const k = sunTaps % 3; melody([NOTES[k], NOTES[k + 2], NOTES[k + 4]], 0.09, 'triangle', 0.09); }
      for (let i = 0; i < (calm ? 1 : 4); i++) { const a = Math.PI * (0.1 + i * 0.27); puff(c.x + Math.cos(a) * 46, c.y + Math.sin(a) * 40, sticker('star'), 'tiny'); }
      // 3 回さわるごとに、ひる → ゆうがた → よる。ゆっくり変わる（ぱっと切りかえない）
      if (sunTaps % 3 === 0 && !calm) setSky(SKY[(SKY.indexOf(hub.dataset.sky) + 1) % 3]);
    },
    cloud(el) {
      const n = el._n = (el._n || 0) + 1, c = mid(el); kick(el, 'puff');
      tone(392, 0.24, 'sine', 0.1, 180);
      for (let i = 0; i < (calm ? 2 : 4); i++) { const d = puff(c.x + (i - 1.5) * 13, c.y + 16, '', 'drop', 900); d.style.animationDelay = i * 70 + 'ms'; tone(NOTES[7 - i], 0.1, 'sine', 0.045, 0, 0.14 + i * 0.09); }
      if (n % 3 === 0) { puff(c.x, c.y - 4, sticker('rainbow'), 'big', 2200); melody(NOTES.slice(0, 6), 0.09, 'triangle', 0.07); }
    },
    star(el) { kick(el, 'twinkle'); const c = mid(el); tone(NOTES[5 + (+el.dataset.n % 3)], 0.5, 'sine', 0.07); puff(c.x, c.y - 18, sticker('star'), 'tiny'); },
    peek(el, e) {
      if (el.classList.contains('down')) return;
      const name = FRIENDS[friend], [notes, type] = VOICE[name]; kick(el, 'joy'); melody(notes, 0.12, type, 0.1);
      if (!calm) burst(e.clientX, e.clientY, 8);
      const c = mid(el); puff(c.x - 30, c.y - 6, sticker(pick(['heart', 'note'])), 'tiny');
      // よろこんだあと かくれて、べつの なかまが 顔を出す
      later(() => { el.classList.add('down'); later(() => { friend = (friend + 1) % FRIENDS.length; $('.hub-peekin', el).innerHTML = mascot(FRIENDS[friend], ''); el.classList.remove('down', 'joy'); }, 480); }, 700);
    },
    flower(el) {
      const i = +el.dataset.n, c = mid(el); kick(el, 'boing');
      tone(NOTES[i % NOTES.length], 0.32, 'sine', 0.1); tone(NOTES[i % NOTES.length] * 2, 0.2, 'sine', 0.025);
      puff(c.x, c.y - 26, sticker(pick(['note', 'heart'])), 'tiny');
      if (++bugs % 4 === 0 && !calm) puff(c.x, c.y + 6, sticker(pick(['ladybug', 'snail'])), 'bug', 2800);
    },
    balloon(el, e) {
      pop(); noise(0.12, 0.05, 2400); if (!calm) burst(e.clientX, e.clientY, 12);
      const c = mid(el); for (let i = 0; i < 3; i++) puff(c.x + (i - 1) * 26, c.y - 8 + Math.abs(i - 1) * 12, sticker(pick(['star', 'heart', 'sakura'])), 'tiny');
      toyAt = e.timeStamp; el.remove();
    },
  };

  hub.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.hub-adult')) return;
    const card = e.target.closest('[data-g]');
    if (card) { tone(NOTES[+card.dataset.i % NOTES.length], 0.22, 'triangle', 0.11); kick(card, 'tap'); if (!calm) burst(e.clientX, e.clientY, 6); return; }
    const toy = e.target.closest('[data-toy]');
    if (toy) { TOYS[toy.dataset.toy]?.(toy, e); return; }
    // なにもない所：さわった場所で 音の高さが変わる（左が低く、右が高い）
    const p = at(hub, e); tone(NOTES[clamp(Math.floor((p.x / p.w) * NOTES.length), 0, NOTES.length - 1)], 0.35, 'sine', 0.08);
    puff(p.x, p.y, sticker(pick(hub.dataset.sky === 'night' ? ['star', 'star', 'snow'] : ['star', 'heart', 'sakura', 'star'])), 'twinkle');
  });
  // ふうせんを わった指で、下のカードや ボタンまで 押してしまわないように（わった直後の「押した」は 捨てる）
  hub.addEventListener('click', (e) => { if (e.timeStamp - toyAt < 700) { e.stopPropagation(); e.preventDefault(); } }, true);
  hub.addEventListener('click', (e) => {
    const card = e.target.closest('[data-g]'); if (!card || going) return;
    going = true; card.classList.add('going'); tone(NOTES[(+card.dataset.i + 2) % NOTES.length], 0.3, 'triangle', 0.1);
    const open = () => go(`/play/${card.dataset.g}`, { force: true });
    if (calm) open(); else later(open, 230);   // よろこぶ動きを ひと呼吸 見せてから ひらく
  });
  hub.addEventListener('contextmenu', (e) => e.preventDefault());
  const h1 = $('#p-title');
  const hop = () => { kick(h1, 'hop'); melody([523, 659, 784, 1047], 0.1, 'triangle', 0.09); };
  h1.addEventListener('pointerdown', hop);

  // ときどき ふうせんが のぼってくる（さわると われる）。見えていないとき・しずかモードでは出さない
  const balloon = (ms) => later(() => {
    if (!document.hidden && !$('.hub-balloon', hub)) {
      const el = document.createElement('div'); el.className = 'hub-toy hub-balloon'; el.dataset.toy = 'balloon'; el.setAttribute('aria-hidden', 'true');
      el.style.left = rand(8, 82) + '%'; el.style.setProperty('--rise', -(hub.clientHeight + 170) + 'px');
      el.innerHTML = `<span>${sticker(pick(['balloon', 'balloon', 'heart', 'star']))}</span>`;
      el.addEventListener('animationend', (ev) => { if (ev.target === el) el.remove(); });
      hub.appendChild(el);
    }
    balloon(rand(18000, 32000));
  }, ms);
  // 空も ゆっくり うつりかわる（さわらなくても、しばらくすると ゆうがた・よるになる）
  const drift = () => later(() => { if (!document.hidden) setSky(SKY[(SKY.indexOf(hub.dataset.sky) + 1) % 3]); drift(); }, 50000);
  if (!calm) { balloon(rand(6000, 9000)); drift(); }

  return () => {
    dead = true; for (const id of timers) clearTimeout(id); timers.clear();
    ro?.disconnect(); window.removeEventListener('resize', layout); h1.removeEventListener('pointerdown', hop);
    play.classList.remove('hub-dark');
  };
}
