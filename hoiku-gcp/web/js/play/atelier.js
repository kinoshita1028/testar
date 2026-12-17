// 絵本ごとに、試せることと画面を離れて続けられる遊びを一組にする。
import { clamp, openMic, audio, muted } from './kit.js';
import { bike, railway, friends, peek } from './journey.js';
import { soap, lights, paint, music } from './studio.js';

export const books = [
  [
    'chari',
    'こえチャリ',
    'うさぎと いっしょに ぴょん！',
    bike,
    '小さな声でも大丈夫。画面の上に触れると高く、下なら低く跳びます。声と指で交代してみましょう。',
    '手をつないで「せーの」で背伸び。',
  ],
  [
    'train',
    'でんしゃ',
    'いきたい ところを なぞろう',
    railway,
    '駅や線路に指を置いて、電車を呼びます。動物のところで止まると乗車します。「次はどこに行こう？」',
    '並んで歩き、車掌さんの「とまります」でひと休み。',
  ],
  [
    'animals',
    'どうぶつ',
    'だれの こえかな？',
    friends,
    '耳やしっぽを指さしたら、触って音を聞きます。「よんでみる」では一匹ずつお返事。身ぶりや声でまねしてみましょう。',
    '好きな動物の歩き方でおさんぽ。',
  ],
  [
    'bubbles',
    'しゃぼんだま',
    'おして ふくらめて、はなそう',
    soap,
    '指を置く長さで大きさが変わります。浮かんだ泡に触れるとはじけます。画面の左右で二人一緒にも試せます。',
    '両手で小さい丸、大きい丸を作って見せ合います。',
  ],
  [
    'oekaki',
    'おえかき',
    'ゆびで なにを かこう？',
    paint,
    '色や描き方を選んで、点から線へ。「ぬりえ」では、白黒の絵をなぞると元の色が現れます。大人が描き始めた線に続きを足してもらいましょう。絵の保存は端末だけです。',
    '大きな紙を一緒に囲み、腕全体で描きます。',
  ],
  [
    'gakki',
    'がっき',
    'おとを ならして みよう',
    music,
    '指を滑らせてみたり、二人で一緒に鳴らしたり。「きいてみる」で直前の音の並びを聴けます。',
    '膝をたたいたり手を合わせたりして、短いリズムを返し合います。',
  ],
  [
    'hanabi',
    'はなび',
    'よぞらに おはなを さかせよう',
    lights,
    '指で選んだ場所まで光が昇って開きます。「どんな色が見えた？」音や動きに敏感な子には消音と控えめな動きを。',
    '手をつぼめてから大きく開いて、みんなで花火に。',
  ],
  [
    'kakurenbo',
    'かくれんぼ',
    'はっぱの うしろに だれか いるよ',
    peek,
    '少しのぞく耳に注目してみましょう。「ばあ」ならひとつの茂みで繰り返せます。見つけるまで急かさず、視線や指さしで楽しみます。',
    '大人が自分の顔を両手で隠し、目が合ったら「ばあ」。',
  ],
].map(([id, name, hint, run, tip, out]) => ({ id, name, hint, run, tip, out }));

function asset(name) {
  const img = new Image();
  img.src = '/assets/atelier/' + name + '.webp';
  return img;
}
const labels = [
  'うさぎ',
  'でんしゃ',
  'きゃくしゃ',
  'えき',
  'らいおん',
  'ぞう',
  'いぬ',
  'ねこ',
  'ことり',
  'きつね',
  'はっぱ',
  'ひまわり',
  'たいこ',
  'すず',
  'くも',
  'ききゅう',
];
export function openBook(book, app, gentle) {
  const canvas = app.querySelector('#page-art'),
    c = canvas.getContext('2d'),
    tools = app.querySelector('.book-tools'),
    actions = app.querySelector('#book-actions'),
    hint = app.querySelector('.book-hint');
  const actors = asset('actors'),
    scenes = asset('scenes');
  const ctrl = new AbortController(),
    on = (el, type, fn) => el.addEventListener(type, fn, { signal: ctrl.signal });
  let frame = 0,
    last = 0,
    voice = null,
    version = 0,
    pauseUntil = 0,
    armed = true;
  tools.replaceChildren();
  actions.replaceChildren();
  hint.textContent = book.hint;
  hint.hidden = false;
  const say = (s) => {
    hint.hidden = !s;
    if (hint.textContent !== s) hint.textContent = s;
  };
  function button(s, fn, parent = tools) {
    const b = document.createElement('button');
    b.textContent = s;
    b.onclick = () => {
      fn(b);
      wake();
    };
    parent.append(b);
    return b;
  }
  const action = (s, fn) => button(s, fn, actions);
  function options(names, fn) {
    const list = names.map((n, i) =>
      button(n, () => {
        mark(i);
        fn(i);
      }),
    );
    const mark = (i) => list.forEach((b, j) => b.setAttribute('aria-pressed', String(i === j)));
    mark(0);
    return mark;
  }
  function sprite(n, x, y, size, flip = false, angle = 0) {
    if (!actors.naturalWidth) return;
    const col = n % 4,
      row = Math.floor(n / 4),
      s = actors.naturalWidth / 4;
    c.save();
    c.translate(x, y);
    c.rotate(angle);
    if (flip) c.scale(-1, 1);
    c.drawImage(actors, col * s + 1, row * s + 1, s - 2, s - 2, -size / 2, -size / 2, size, size);
    c.restore();
  }
  // 横長・縦長の両方で地平線を残す。細い画面では中央を映す。
  const background = document.createElement('canvas');
  let sceneKey = '';
  function scene(n) {
    if (!scenes.naturalWidth) return;
    const key = n + '-' + canvas.width + '-' + canvas.height;
    if (sceneKey !== key) {
      background.width = canvas.width;
      background.height = canvas.height;
      sceneKey = key;
      const sw = scenes.naturalWidth / 2,
        sh = scenes.naturalHeight / 2,
        crop = Math.min(sw - 4, (sh * env.w) / env.h);
      background
        .getContext('2d')
        .drawImage(
          scenes,
          sw * (n % 2) + (sw - crop) / 2,
          sh * Math.floor(n / 2) + 2,
          crop,
          sh - 4,
          0,
          0,
          background.width,
          background.height,
        );
    }
    c.drawImage(background, 0, 0, env.w, env.h);
  }
  const env = {
    c,
    actors,
    w: 1,
    h: 1,
    u: 1,
    scene,
    sprite,
    gentle,
    say,
    button,
    options,
    action,
    tools,
    labels,
    wake,
  };
  function size() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight,
      d = Math.min(window.devicePixelRatio || 1, 2);
    if (!w || !h) return;
    canvas.width = Math.round(w * d);
    canvas.height = Math.round(h * d);
    c.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
    Object.assign(env, { w, h, u: Math.min(w, h) });
    game?.resize?.();
    wake();
  }
  let game = book.run(env);
  const stopVoice = () => {
    version++;
    voice?.stop();
    voice = null;
    if (mic) {
      mic.textContent = 'こえで あそぶ';
      mic.setAttribute('aria-pressed', 'false');
    }
  };
  let mic;
  if (game.voice && navigator.mediaDevices?.getUserMedia) {
    mic = action('こえで あそぶ', async (b) => {
      if (voice) {
        stopVoice();
        say(book.hint);
        return;
      }
      if (!confirm('おとなの方へ　マイクで音の大きさだけを使います。録音や送信はしません。使いますか？')) return;
      const token = ++version;
      b.disabled = true;
      try {
        const v = await openMic();
        if (token !== version || ctrl.signal.aborted || document.hidden) {
          v.stop();
          return;
        }
        voice = v;
        armed = true;
        pauseUntil = performance.now() + 300;
        b.textContent = 'マイクを とめる';
        b.setAttribute('aria-pressed', 'true');
        say('ちいさな こえで「ぽん」');
        wake();
      } catch {
        say('ゆびで あそぼう');
      } finally {
        b.disabled = false;
      }
    });
  }
  function wake() {
    if (!frame && !ctrl.signal.aborted) frame = requestAnimationFrame(draw);
  }
  function draw(t) {
    frame = 0;
    const dt = Math.min(0.045, Math.max(0.001, (t - last) / 1000));
    last = t;
    if (voice) {
      const level = voice.level(7);
      if (level < 0.075) armed = true;
      if (armed && level > 0.135 && t > pauseUntil) {
        armed = false;
        pauseUntil = t + 1150;
        game.voice(clamp(level * 1.8, 0, 1));
      }
    }
    c.clearRect(0, 0, env.w, env.h);
    if (game.draw(dt, t / 1000) || voice) wake();
  }
  const points = new Set();
  function input(type, e) {
    const r = canvas.getBoundingClientRect();
    game[type]?.(clamp(e.clientX - r.left, 0, r.width), clamp(e.clientY - r.top, 0, r.height), e.pointerId);
    wake();
  }
  on(canvas, 'pointerdown', (e) => {
    if (e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    points.add(e.pointerId);
    if (!muted()) audio();
    input('down', e);
  });
  on(canvas, 'pointermove', (e) => {
    if (points.has(e.pointerId)) input('move', e);
  });
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'])
    on(canvas, event, (e) => {
      if (points.delete(e.pointerId)) input('up', e);
    });
  on(canvas, 'contextmenu', (e) => e.preventDefault());
  on(canvas, 'keydown', (e) => {
    if ([' ', 'Enter'].includes(e.key) && !e.repeat) {
      e.preventDefault();
      game.down?.(env.w * 0.5, env.h * 0.5, 0);
      game.up?.(env.w * 0.5, env.h * 0.5, 0);
      wake();
    }
  });
  on(document, 'visibilitychange', () => {
    if (document.hidden) stopVoice();
    else wake();
  });
  on(window, 'pagehide', stopVoice);
  const obs = new ResizeObserver(size);
  obs.observe(canvas);
  size();
  for (const img of [actors, scenes]) {
    on(img, 'load', wake);
    on(img, 'error', () => say('えを よみこめません。もういちど ひらいてね'));
  }
  return () => {
    ctrl.abort();
    cancelAnimationFrame(frame);
    obs.disconnect();
    stopVoice();
    game.close?.();
  };
}
