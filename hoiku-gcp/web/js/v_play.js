import { S, $, $$, api, go, setKids } from './core.js';
import { clearSound, muted, setMute, tone } from './play/kit.js';
import { places, start, gentle, setGentle } from './play/index.js';

import { books, openBook } from './play/atelier.js';

// 2つの入口で、長押し解除や音の設定を共有する。
export async function playView({ game }, app) {
  const place = places.find((p) => p.id === game);
  const book = books.find((b) => b.id === game);
  const library = game === 'atelier';
  const gallery = library || book;
  const root = gallery ? '/play/atelier' : '/play';
  const title = book?.name || place?.name || (library ? 'にじいろひろば' : 'こもれびのもり');
  if (game && !place && !gallery) return go(root, { replace: true, force: true });
  if (S.me && !game && !S.kids) api('/play/ping', { method: 'POST' }).catch(() => {});
  let stop,
    hold,
    lock,
    dead = false;
  document.title = title + '｜あそびば';
  app.className = gallery ? 'grove atelier' : 'grove';
  const move = (path) => go(path, { force: true });
  const header = `<header class="grove-head">
    <div>${book ? '<button id="p-back">‹ ひろば</button>' : place ? '<button id="p-back">‹ もりへ</button>' : '<button id="p-guide">遊び方</button>'}</div>
    <h1>${title}</h1>
    <div><button id="p-sound" aria-label="音の切り替え"></button></div></header>`;
  const exitButton = `<button id="p-lock">${S.kids ? 'おとな 長押し' : 'おわる'}</button>`;
  const lower = `<footer class="grove-bottom">
    ${S.kids ? '<small>おとなの方は右を2秒長押し</small>' : '<button id="kids">こどもモードにする</button>'}
    ${exitButton}</footer>`;
  app.innerHTML = library
    ? `<main class="rainbow-shelf">${header}
    <div class="bookcase">${books.map((b, i) => `<button data-g="${b.id}" style="--x:${((i % 4) * 100) / 3}%;--y:${i < 4 ? 0 : 100}%"><i></i><b>${b.name}</b></button>`).join('')}</div>
    <button class="other-world" data-g="">‹ こもれびのもり</button>${lower}</main>`
    : book
      ? `<div class="book-room">${header}
      <main class="book-scene"><canvas id="page-art" aria-label="${book.name}　${book.hint}" tabindex="0"></canvas>
      <p class="book-hint" role="status">${book.hint}</p></main>
      <div class="book-tools"></div><footer class="book-foot"><button id="p-guide">遊び方</button><div id="book-actions"></div><button id="p-reset">もういちど</button></footer>
    </div>`
      : place
        ? `<div class="grove-room">${header}
    <main class="grove-mat" data-place="${game}"><p class="grove-hint" aria-live="polite"></p>
    <div class="grove-stage"></div><div class="grove-extras"></div></main>
    <footer class="grove-rail"><button id="p-guide">遊び方</button>
    <div class="grove-modes">${place.modes.map((m, i) => `<button data-mode="${i}">${m}</button>`).join('')}</div>
    <button id="p-reset">もういちど</button></footer></div>`
        : `<main class="grove-cover">${header}<p class="grove-invite">どこで あそぶ？</p>
    ${places.map((p) => `<button class="grove-stop" data-g="${p.id}"><span>${p.name}</span></button>`).join('')}
    <button class="other-world" data-g="atelier"><i></i><b>にじいろひろば ›</b></button>
    ${lower}</main>`;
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
    <p>${gallery ? '絵に触れて、子どもの反応を待ってみましょう。声を使う遊びはタップでも同じように遊べます。マイクの音量は端末内だけで使い、録音も送信もしません。' : 'まずは一緒に眺め、指さしや目線を待ちます。言葉で答えなくても大丈夫。最初は「ひろう」「すいすい」など、ひと触れで変化がわかる遊びから。相手の動きに興味が出てきたら「わけっこ」「まねっこ」を試します。'}</p>
    <label><input type="checkbox" id="p-gentle" ${gentle() ? 'checked' : ''}>動きをひかえめにする</label>
    ${
      gallery
        ? (book ? [book] : books)
            .map((b) => `<section><h3>${b.name}</h3><p>${b.tip}</p><p>画面を閉じたら　${b.out}</p></section>`)
            .join('')
        : (place ? [place] : places)
            .map(
              (p) => `<section><h3>${p.name}</h3><p>${p.aim}</p>
      ${p.modes.map((m, i) => `<p><b>${m}</b>　${p.tips[i]}</p>`).join('')}
      <p>画面を閉じたら　${p.out}</p></section>`,
            )
            .join('')
    }
    <p>時間制限や採点はありません。疲れたら、途中でもおしまいに。端末を渡すときは事前に業務からログアウトしてください。</p>`;
    app.append(d);
    $('#p-gentle', d).onchange = (e) => setGentle(e.target.checked);
    $('button', d).onclick = () => d.close();
    d.onclose = () => d.remove();
    d.showModal();
  };
  if (book) {
    $('#p-back').onclick = () => move(root);
    const draw = () => {
      stop?.();
      stop = openBook(book, app, gentle);
    };
    $('#p-reset').onclick = () => {
      if (book.id !== 'oekaki' || confirm('かいた えを けして、あたらしい かみに する？')) draw();
    };
    draw();
  } else if (place) {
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
    $$('[data-g]', app).forEach((b) => (b.onclick = () => move(b.dataset.g ? '/play/' + b.dataset.g : '/play')));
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
          go(root, { replace: true, force: true });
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
      go(root, { replace: true, force: true });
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
