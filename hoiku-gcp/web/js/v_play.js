import { S, $, $$, api, go, setKids } from './core.js';
import { games, mountGame } from './play/index.js';
import { tone, quiet, setMute, muted } from './play/kit.js';

export async function playView({ game }, app) {
  const current = games.find((x) => x[0] === game);
  if (game && !current) return go('/play', { replace: true, force: true });
  if (S.me && !game && !S.kids) api('/play/ping', { method: 'POST' }).catch(() => {});
  let stop,
    hold,
    lock,
    dead = false;
  document.title = (current?.[1] || 'あそびば') + '｜ほいくAI';
  app.className = 'toyroom';
  app.innerHTML = `<header class="toybar"><div>${game ? '<button id="p-back">‹ もどる</button>' : '<button id="toy-sky" aria-label="そらをかえる">☀</button>'}</div>
    <h1>${current?.[1] || [...'あそびば'].map((v, i) => '<span style="--n:' + i + '">' + v + '</span>').join('')}</h1>
    <div><button id="p-sound" aria-label="おとをきりかえる"></button><button id="p-lock">${S.kids ? 'おとな 長押し' : 'おわる'}</button></div></header>
    ${
      current
        ? `<main class="toyframe"><canvas id="toy" tabindex="0" aria-label="${current[2]}"></canvas><div class="toyhint"></div></main><footer class="toytools"></footer>`
        : `<main class="toys">${games.map(([id, name]) => `<button data-g="${id}"><canvas aria-hidden="true"></canvas><b>${name}</b></button>`).join('')}</main>
    <footer class="toyfoot">${S.kids ? 'おとなの方は右上を2秒長押ししてください。' : '<button id="kids">こどもモードにする</button><span>業務画面に戻るには長押しが必要になります。</span>'}</footer>`
    }`;
  const sound = $('#p-sound'),
    label = () => {
      sound.textContent = muted() ? '音 ×' : '音 ♪';
    };
  label();
  sound.onclick = () => {
    setMute(!muted());
    label();
    tone(740);
  };
  const exit = $('#p-lock');
  if (S.kids) {
    function cancel() {
      clearTimeout(hold);
      exit.classList.remove('pressing');
    }
    exit.onpointerdown = (e) => {
      e.preventDefault();
      cancel();
      exit.classList.add('pressing');
      hold = setTimeout(async () => {
        cancel();
        if (S.me || sessionStorage.getItem('hoiku_kid_session')) {
          try {
            await api('/play/unlock', { method: 'POST' });
          } catch (e) {
            if (e.status !== 401) {
              exit.textContent = '再試行';
              return;
            }
          }
        }
        sessionStorage.removeItem('hoiku_kid_session');
        setKids(false);
        tone(660);
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        go('/play', { replace: true, force: true });
      }, 2000);
    };
    exit.oncontextmenu = (e) => e.preventDefault();
    exit.onpointerup = exit.onpointercancel = exit.onpointerleave = cancel;
  } else exit.onclick = () => go('/', { force: true });
  if (current) {
    $('#p-back').onclick = () => go('/play', { force: true });
    stop = mountGame($('#toy'), current, $('.toytools'), $('.toyhint'));
  } else {
    const draw = () => $$('[data-g]', app).forEach((b, i) => mountGame($('canvas', b), games[i]));
    $$('[data-g]', app).forEach(
      (b) =>
        (b.onclick = () => {
          tone(600, 0.15);
          go('/play/' + b.dataset.g, { force: true });
        }),
    );
    $('#toy-sky').onclick = () => {
      app.classList.toggle('dusk');
      tone(523);
    };
    const observer = new ResizeObserver(draw);
    observer.observe($('.toys'));
    draw();
    stop = () => observer.disconnect();
    $('#kids')?.addEventListener('click', async () => {
      {
        try {
          await api('/play/lock', { method: 'POST' });
          sessionStorage.setItem('hoiku_kid_session', '1');
        } catch (e) {
          if (e.status !== 401) {
            if ($('#kids')) $('#kids').textContent = '通信を確認してください';
            return;
          }
        }
      }
      setKids(true);
      document.documentElement.requestFullscreen?.().catch(() => {});
      go('/play', { replace: true, force: true });
    });
  }
  if (S.kids)
    navigator.wakeLock
      ?.request('screen')
      .then((x) => {
        if (dead) x.release();
        else lock = x;
      })
      .catch(() => {});
  return () => {
    dead = true;
    clearTimeout(hold);
    lock?.release();
    stop?.();
    app.className = '';
    app.classList.remove('dusk');
  };
}
