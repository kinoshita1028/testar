import { S, $, $$, api, go, setKids } from './core.js';
import { clearSound, muted, setMute, tone } from './play/kit.js';
import { places, start, gentle, setGentle } from './play/index.js';

// 旧リンクは、新しい森の入口に戻す。ログインの有無によらず遊べる。
export async function playView({ game }, app) {
  const place = places.find((p) => p.id === game);
  if (game && !place) return go('/play', { replace: true, force: true });
  if (S.me && !game && !S.kids) api('/play/ping', { method: 'POST' }).catch(() => {});
  let stop,
    hold,
    lock,
    dead = false;
  document.title = (place?.name || 'こもれびのもり') + '｜あそびば';
  app.className = 'grove';
  const move = (path) => go(path, { force: true });
  const header = `<header class="grove-head">
    <div>${place ? '<button id="p-back">‹ もりへ</button>' : '<button id="p-guide">遊び方</button>'}</div>
    <h1>${place ? place.name : 'こもれびのもり'}</h1>
    <div><button id="p-sound" aria-label="音の切り替え"></button></div></header>`;
  const exitButton = `<button id="p-lock">${S.kids ? 'おとな 長押し' : 'おわる'}</button>`;
  app.innerHTML = place
    ? `<div class="grove-room">${header}
    <main class="grove-mat" data-place="${game}"><p class="grove-hint" aria-live="polite"></p>
    <div class="grove-stage"></div><div class="grove-extras"></div></main>
    <footer class="grove-rail"><button id="p-guide">遊び方</button>
    <div class="grove-modes">${place.modes.map((m, i) => `<button data-mode="${i}">${m}</button>`).join('')}</div>
    <button id="p-reset">もういちど</button></footer></div>`
    : `<main class="grove-cover">${header}<p class="grove-invite">どこで あそぶ？</p>
    ${places.map((p) => `<button class="grove-stop" data-g="${p.id}"><span>${p.name}</span></button>`).join('')}
    <footer class="grove-bottom">
    ${S.kids ? '<small>おとなの方は右を2秒長押し</small>' : '<button id="kids">こどもモードにする</button>'}
    ${exitButton}</footer></main>`;
  const sound = $('#p-sound');
  function showSound() {
    sound.textContent = muted() ? '音 なし' : '音 あり';
    sound.setAttribute('aria-pressed', String(!muted()));
  }
  showSound();
  sound.onclick = () => {
    setMute(!muted());
    showSound();
    tone(523);
  };

  // 遊びを中断しても、園児の回答や年齢を記録しない。
  $('#p-guide').onclick = () => {
    const d = document.createElement('dialog');
    d.className = 'grove-guide';
    d.innerHTML = `<div><h2>いっしょに あそぼう</h2><button autofocus>とじる</button></div>
    <p>まずは一緒に眺め、指さしや目線を待ちます。言葉で答えなくても大丈夫。最初は「ひろう」「すいすい」など、ひと触れで変化がわかる遊びから。相手の動きに興味が出てきたら「わけっこ」「まねっこ」を試します。</p>
    <label><input type="checkbox" id="p-gentle" ${gentle() ? 'checked' : ''}>動きをひかえめにする</label>
    ${(place ? [place] : places)
      .map(
        (p) => `<section><h3>${p.name}</h3><p>${p.aim}</p>
      ${p.modes.map((m, i) => `<p><b>${m}</b>　${p.tips[i]}</p>`).join('')}
      <p>画面を閉じたら　${p.out}</p></section>`,
      )
      .join('')}
    <p>時間制限や採点はありません。疲れたら、途中でもおしまいに。端末を渡すときは事前に業務からログアウトしてください。</p>`;
    app.append(d);
    $('#p-gentle', d).onchange = (e) => setGentle(e.target.checked);
    $('button', d).onclick = () => d.close();
    d.onclose = () => d.remove();
    d.showModal();
  };
  if (place) {
    $('#p-back').onclick = () => move('/play');
    let mode = 0;
    const draw = () => {
      stop?.();
      $$('.grove-modes button').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.mode === mode)));
      stop = start(place, mode, $('.grove-stage'), $('.grove-hint'), $('.grove-extras'));
    };
    $$('.grove-modes button').forEach(
      (b) =>
        (b.onclick = () => {
          if (mode !== +b.dataset.mode) {
            mode = +b.dataset.mode;
            draw();
          }
        }),
    );
    $('#p-reset').onclick = draw;
    draw();
  } else {
    $$('[data-g]', app).forEach((b) => (b.onclick = () => move('/play/' + b.dataset.g)));
    const exit = $('#p-lock');
    if (S.kids) {
      function cancel() {
        clearTimeout(hold);
        exit.classList.remove('pressing');
      }
      function arm() {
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
          if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
          go('/play', { replace: true, force: true });
        }, 2000);
      }
      exit.onpointerdown = (e) => {
        e.preventDefault();
        arm();
      };
      exit.onkeydown = (e) => {
        if (!e.repeat && ['Enter', ' '].includes(e.key)) arm();
      };
      exit.oncontextmenu = (e) => e.preventDefault();
      exit.onkeyup = exit.onblur = exit.onpointerup = exit.onpointercancel = exit.onpointerleave = cancel;
    } else exit.onclick = () => move('/');
    $('#kids')?.addEventListener('click', async () => {
      try {
        await api('/play/lock', { method: 'POST' });
        sessionStorage.setItem('hoiku_kid_session', '1');
      } catch (e) {
        if (e.status !== 401) {
          if ($('#kids')) $('#kids').textContent = '通信を確認してください';
          return;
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
    clearSound();
    app.className = '';
  };
}
