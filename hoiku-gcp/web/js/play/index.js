import { unlocked, tone, reduceMotion, clamp, openMic, loop } from './kit.js';

let preferGentle;
export const gentle = () => preferGentle ?? reduceMotion();
export function setGentle(on) {
  preferGentle = on;
}
export const places = [
  {
    id: 'gather',
    name: 'りすの おやつ',
    modes: ['ひろう', 'わけっこ'],
    run: gather,
    aim: '手と目を合わせて動かす遊びです。一つずつ動かしたり、相手を選んだりします。',
    tips: [
      '「ころん、どこに入れよう？」木の実をタップするか、かごまで運びます。',
      '「どっちの子にどうぞする？」おやつを選んでから動物をタップ。直接運んでも、同じ子に続けて渡しても大丈夫。',
    ],
    out: '丸めた大きな布を、かごに交代で入れてみましょう。',
  },
  {
    id: 'echo',
    name: 'きのこの おと',
    modes: ['ならす', 'まねっこ'],
    run: echo,
    aim: '音の違いと順番に気づき、相手の番を待つ遊びです。音を消しても、動くきのこを目で追えます。',
    tips: [
      '「どんな音？」きのこを触り、ことりを押すと、直前の音が返ります。声で遊ぶ場合は大人がマイクを許可します。端末で音量だけを使い、録音・送信しません。',
      '「ことりのまね、できるかな？」ことりを押して聞き、気になる順に触ります。繰り返し聞いたり、一緒に指さしたりしてみてください。',
    ],
    out: '二人で手拍子をひとつずつ返してみましょう。',
  },
  {
    id: 'pond',
    name: 'あひるの いけ',
    modes: ['すいすい', 'おむかえ'],
    run: pond,
    aim: '指の動きと水の変化を見比べたり、離れた場所まで目で追ったりします。',
    tips: [
      '「ここまで来るかな？」水面にそっと触れるか、指でゆっくり道を描きます。',
      '「お友だちはどこ？」待っている子の近くに親あひるを案内します。指さしたところに大人が触れても楽しめます。',
    ],
    out: '大人が先頭になり、広いところでゆっくり歩いてみましょう。',
  },
  {
    id: 'story',
    name: 'くまの おうち',
    modes: ['とんとん', 'おはなし'],
    run: story,
    aim: '次に起きることを想像し、人と気持ちをやりとりするごっこ遊びです。',
    tips: [
      '「だれのおうちかな？」家を押して待つとお客さんがやってきます。お客さんや持ちものも触れます。',
      '「だれと、どこに行こう？」下の人形を選んで置き、順番に一場面ずつつくります。何度でも動かせます。',
    ],
    out: 'お気に入りのぬいぐるみを使って、お話の続きを演じてみましょう。',
  },
];
const subjects = [
  'りす',
  'くま',
  'あひる',
  'うさぎ',
  'あかい きのこ',
  'きいろい きのこ',
  'あおい きのこ',
  'どんぐり',
  'りんご',
  'はっぱ',
  'おはな',
  'ちょうちょ',
  'かご',
  'おうち',
  'もみのき',
  'ことり',
];
// 作品全体が1枚のアトラス。各人形の外縁が隣と重ならないよう実寸に合わせる。
const columns = [0, 316, 628, 942, 1254],
  rows = [0, 319, 630, 936, 1254];
export function start(place, mode, stage, hint, extras) {
  stage.replaceChildren();
  extras.replaceChildren();
  const abort = new AbortController(),
    clean = [],
    timers = new Set();
  const calm = gentle;
  function later(fn, t) {
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, t);
    timers.add(id);
  }
  const on = (el, name, fn) => el.addEventListener(name, fn, { signal: abort.signal });
  const say = (t) => {
    if (hint.textContent !== t) hint.textContent = t;
  };
  function extra(title, fn) {
    const e = document.createElement('button');
    e.textContent = title;
    extras.append(e);
    e.onclick = () => fn(e);
    return e;
  }
  function put(e, x, y) {
    e.style.left = x + '%';
    e.style.top = y + '%';
  }
  function toy(n, x, y, w, h, action) {
    const e = document.createElement(action ? 'button' : 'div');
    e.className = 'felt' + (action ? '' : ' still');
    const i = document.createElement('i'),
      c = n % 4,
      r = Math.floor(n / 4);
    const width = columns[c + 1] - columns[c],
      height = rows[r + 1] - rows[r];
    i.style.backgroundSize = 125400 / width + '% ' + 125400 / height + '%';
    i.style.backgroundPosition = (columns[c] * 100) / (1254 - width) + '% ' + (rows[r] * 100) / (1254 - height) + '%';
    e.append(i);
    e.style.setProperty('--w', w + 'cqw');
    e.style.setProperty('--h', h + 'cqh');
    put(e, x, y);
    stage.append(e);
    e.setAttribute('aria-label', subjects[n]);
    if (action) e.onclick = () => action(e);
    else e.setAttribute('aria-hidden', 'true');
    return e;
  }
  function point(ev) {
    const r = stage.getBoundingClientRect();
    return [(100 * (ev.clientX - r.left)) / r.width, (100 * (ev.clientY - r.top)) / r.height];
  }
  function bounce(e) {
    if (!e?.isConnected) return;
    e.classList.add('playing');
    if (!calm())
      e.firstChild.animate(
        [
          { transform: 'translateY(0)' },
          { transform: 'translateY(-12%)', offset: 0.42 },
          { transform: 'translateY(0)' },
        ],
        { duration: 380, easing: 'ease-out' },
      );
    later(() => e.classList.remove('playing'), 420);
  }
  function drag(el, fn) {
    let finger,
      first,
      dragging = false,
      home;
    const tap = el.onclick;
    el.onclick = (ev) => {
      if (!dragging || !ev.detail) tap();
      dragging = false;
    };
    el.onpointerdown = (ev) => {
      if (!ev.isPrimary || ev.button !== 0) return;
      finger = ev.pointerId;
      first = [ev.clientX, ev.clientY];
      home = [el.style.left, el.style.top];
      dragging = false;
      el.setPointerCapture(finger);
    };
    el.onpointermove = (ev) => {
      if (ev.pointerId !== finger) return;
      if (!dragging && Math.hypot(ev.clientX - first[0], ev.clientY - first[1]) < 7) return;
      dragging = true;
      el.classList.add('picked');
      put(el, ...point(ev));
    };
    el.onpointerup = el.onpointercancel = (ev) => {
      if (ev.pointerId !== finger) return;
      finger = null;
      if (!dragging) return;
      el.classList.remove('picked');
      [el.style.left, el.style.top] = home;
      if (ev.type === 'pointerup') fn(...point(ev));
    };
  }
  place.run({ mode, stage, put, toy, say, extra, later, on, point, drag, bounce, calm, clean, signal: abort.signal });
  return () => {
    abort.abort();
    timers.forEach(clearTimeout);
    clean.forEach((fn) => fn());
  };
}

function gather({ mode, put, toy, say, drag, bounce, extra, calm }) {
  const prompt = mode ? 'おやつを えらんで どうぞ' : 'どんぐりを かごに いれよう';
  say(prompt);
  let chosen;
  const targets = mode
    ? [toy(0, 25, 25, 40, 43, () => give(0)), toy(3, 75, 25, 40, 43, () => give(1))]
    : [toy(12, 70, 24, 42, 43, () => give(0))];
  if (!mode)
    toy(0, 28, 24, 38, 42, (e) => {
      bounce(e);
      say('どんぐり みつけた？');
      tone(622);
    });
  const pile = [],
    counts = [0, 0];
  const undo = extra('ひとつ もどす', () => {
    const last = pile.pop();
    if (!last) return;
    const { el, x, y, i } = last;
    counts[i]--;
    put(el, x, y);
    el.disabled = false;
    el.classList.remove('in-basket');
    el.style.zIndex = '';
    undo.hidden = !pile.length;
    say(prompt);
  });
  undo.hidden = true;
  function give(i) {
    if (!chosen) {
      bounce(targets[i]);
      say(pile.length === 4 ? 'ごちそうさま！' : prompt);
      return;
    }
    const { el, x, y } = chosen;
    chosen = null;
    el.classList.remove('picked');
    el.disabled = true;
    const slot = counts[i]++,
      tx = mode ? 25 + i * 50 : 70;
    const endX = tx,
      endY = mode ? 42 : 25;
    const a = el.getBoundingClientRect();
    el.classList.add('in-basket');
    el.style.left = 'calc(' + endX + '% ' + (slot % 2 ? '+' : '-') + ' min(7cqw,7cqh))';
    el.style.top = 'calc(' + endY + '% ' + (slot > 1 ? '+' : '-') + ' min(5cqw,5cqh))';
    el.style.zIndex = String(2 + pile.length);
    const b = el.getBoundingClientRect();
    if (!calm())
      el.animate([{ transform: 'translate(' + (a.x - b.x) + 'px,' + (a.y - b.y) + 'px)' }, { transform: 'none' }], {
        duration: 420,
        easing: 'ease-out',
      });
    pile.push({ el, x, y, i });
    undo.hidden = false;
    bounce(targets[i]);
    tone([392, 440, 523, 659][pile.length - 1], 0.3, 'sine', 0.09);
    say(
      mode
        ? pile.length === 4
          ? 'どうぞ。ありがとう！'
          : (i ? 'うさぎさん' : 'りすさん') + 'に どうぞ'
        : ['ひとつ', 'ふたつ', 'みっつ', 'よっつ！ あつまったね'][pile.length - 1],
    );
  }
  for (const [j, x] of [16, 39, 61, 84].entries()) {
    const y = j % 2 === 0 ? 68 : 80;
    const choose = () => {
      chosen?.el.classList.remove('picked');
      chosen = { el, x, y };
      el.classList.add('picked');
    };
    const el = toy(mode && j % 2 ? 8 : 7, x, y, 18, 22, () => {
      choose();
      if (mode) {
        tone(440);
        say('だれに わたそう？');
      } else give(0);
    });
    drag(el, (dx, dy) => {
      choose();
      if (dy < 58 && (mode || dx > 36)) give(mode && dx > 50 ? 1 : 0);
      else say(mode ? 'どうぶつを さわってね' : 'かごを さわってね');
    });
  }
}

function echo({ mode, toy, say, bounce, later, extra, clean, signal, on }) {
  const phrases = [
      [0, 1],
      [2, 0],
      [1, 1, 2],
      [0, 2, 1],
    ],
    names = ['あか', 'きいろ', 'あお'];
  let notes = [],
    round = 0,
    listening = false,
    player,
    stopMic;
  const bird = toy(15, 50, 20, 30, 34, play);
  const caps = [0, 1, 2].map((i) => toy(i + 4, 20 + i * 30, i === 1 ? 58 : 65, 29, 46, () => touch(i)));
  say(mode ? 'ことりを さわって きいてみよう' : 'きのこを ぽん。どんな おと？');
  function ring(i) {
    bounce(caps[i]);
    const f = [392, 494, 587][i];
    tone(f, 0.47, 'sine', 0.15);
    tone(2 * f, 0.16, 'sine', 0.035);
  }
  function play() {
    if (listening) return;
    const song = mode ? phrases[round] : notes.length ? [...notes] : [0, 1, 2];
    if (mode) notes = [];
    listening = true;
    bounce(bird);
    say('ことりの ばん');
    song.forEach((n, i) => later(() => ring(n), i * 660 + 210));
    later(
      () => {
        listening = false;
        say(mode ? 'こんどは きみの ばん' : 'つぎは どんな おと？');
      },
      song.length * 660 + 210,
    );
  }
  function touch(i) {
    if (listening) return;
    ring(i);
    notes.push(i);
    if (!mode) {
      notes = notes.slice(-6);
      say(names[i] + ' の おと。ことりも まねするよ');
      return;
    }
    const target = phrases[round];
    if (notes.length < target.length) {
      say(notes.map((j) => names[j]).join('　'));
      return;
    }
    if (notes.every((n, j) => n === target[j])) {
      say('いっしょだね！ つぎは ことりから');
      bounce(bird);
      round = (round + 1) % phrases.length;
    } else say('きみの おとだね。もういちど きく？');
    notes = [];
  }
  if (mode) extra('もういちど きく', play);
  else {
    extra('ことりが まねする', play);
    if (navigator.mediaDevices?.getUserMedia) {
      let version = 0;
      const close = () => {
        version++;
        stopMic?.();
        player?.stop();
        player = null;
        micButton.textContent = 'こえで ならす';
      };
      on(document, 'visibilitychange', () => {
        if (document.hidden) close();
      });
      on(window, 'pagehide', close);
      clean.push(close);
      const micButton = extra('こえで ならす', async (btn) => {
        if (player) {
          close();
          btn.textContent = 'こえで ならす';
          say('また ゆびで あそぼう');
          return;
        }
        if (!window.confirm('おとなの方へ　マイクで音の大きさを使います。録音・送信はしません。マイクを使いますか？'))
          return;
        const token = ++version;
        btn.disabled = true;
        try {
          player = await openMic();
          if (signal.aborted || token !== version || document.hidden) {
            close();
            return;
          }
          btn.textContent = 'マイクを とめる';
          say('ふつうの こえで「ぽん」');
          let next = 0,
            ready = true,
            last = 0;
          stopMic = loop((_, t) => {
            const v = player.level(6);
            if (v < 0.08) ready = true;
            if (ready && v > 0.15 && t - last > 750 && !listening) {
              ready = false;
              last = t;
              touch(next++ % 3);
            }
          });
        } catch {
          say('マイクは おやすみ。ゆびで ぽん');
        } finally {
          btn.disabled = false;
        }
      });
    }
  }
}

// 池では画面の縦横比にかかわらず、短辺を基準に泳ぐ速さと間隔を決める。
function pond({ mode, stage, toy, point, on, say, calm, clean }) {
  let width, height, size;
  const resize = () => {
    width = stage.clientWidth;
    height = stage.clientHeight;
    size = Math.min(width, height);
  };
  const obs = new ResizeObserver(resize);
  obs.observe(stage);
  resize();
  clean.push(() => obs.disconnect());
  const duck = (x, y, w) => {
    const el = toy(2, x, y, w, w);
    el.dataset.floating = '';
    el.style.zIndex = '1';
    return { x: x / 100, y: y / 100, el };
  };
  const train = [duck(29, 46, 31)];
  const waiting = mode ? [duck(76, 19, 16), duck(75, 77, 16), duck(19, 78, 16)] : [];
  if (!mode) train.push(duck(11, 46, 18));
  let target = [0.29, 0.46],
    moving = false,
    prev = 0;
  say(mode ? 'ちいさい こを おむかえに いこう' : 'いけを なぞって みよう');
  stage.tabIndex = 0;
  stage.setAttribute('role', 'application');
  stage.setAttribute('aria-label', 'あひるのいけ。矢印キーでも移動できます');
  clean.push(() => ['tabindex', 'role', 'aria-label'].forEach((k) => stage.removeAttribute(k)));
  function ripple(x, y) {
    const wave = document.createElement('span');
    wave.className = 'ripple';
    wave.style.left = x * 100 + '%';
    wave.style.top = y * 100 + '%';
    stage.prepend(wave);
    wave.animate(
      [
        { scale: calm() ? '1' : '0.4', opacity: 1 },
        { scale: calm() ? '1' : '2.5', opacity: 0 },
      ],
      { duration: 920 },
    ).onfinish = () => wave.remove();
  }
  function aim(x, y, tap) {
    target = [clamp(x, 0.09, 0.91), clamp(y, 0.11, 0.89)];
    if (tap || performance.now() - prev > 210) {
      ripple(...target);
      prev = performance.now();
    }
    if (tap) tone(330 + y * 170, 0.26, 'sine', 0.065, 150);
    moving = true;
  }
  // 動きに気づいたら、少し離れた場所にも触って試せる。
  if (!mode) {
    const leaf = toy(9, 74, 64, 19, 21),
      flower = toy(10, 58, 24, 16, 18);
    const at = [
      { el: leaf, x: 0.74, y: 0.64 },
      { el: flower, x: 0.58, y: 0.24 },
    ];
    for (const entry of at) entry.el.style.pointerEvents = 'none';
    on(stage, 'pointerdown', (e) => {
      const [x, y] = point(e);
      for (const entry of at) {
        if (dist({ x: x / 100, y: y / 100 }, entry) > 0.18 * size) continue;
        entry.el.style.transition = calm() ? 'none' : 'left 1.3s ease-out,top 1.3s ease-out';
        entry.x = entry.x > 0.55 ? 0.28 : 0.75;
        entry.y = entry.y > 0.5 ? 0.29 : 0.69;
        entry.el.style.left = entry.x * 100 + '%';
        entry.el.style.top = entry.y * 100 + '%';
        say(entry.el === leaf ? 'はっぱが ゆらり' : 'おはなが ぷかぷか');
      }
    });
  }
  on(stage, 'pointerdown', (e) => {
    if (!e.isPrimary) return;
    stage.setPointerCapture(e.pointerId);
    const [x, y] = point(e);
    aim(x / 100, y / 100, true);
  });
  on(stage, 'pointermove', (e) => {
    if (stage.hasPointerCapture(e.pointerId)) {
      const [x, y] = point(e);
      aim(x / 100, y / 100, false);
    }
  });
  on(stage, 'keydown', (e) => {
    const dir = { ArrowLeft: [-1, 0], ArrowUp: [0, -1], ArrowRight: [1, 0], ArrowDown: [0, 1] }[e.key];
    if (dir) {
      e.preventDefault();
      aim(target[0] + dir[0] * 0.1, target[1] + dir[1] * 0.1, true);
    }
  });
  const dist = (a, b) => Math.hypot((a.x - b.x) * width, (a.y - b.y) * height);
  clean.push(
    loop((dt) => {
      if (!moving || !size) return;
      moving = false;
      for (const [i, d] of train.entries()) {
        const t = i ? train[i - 1] : { x: target[0], y: target[1] };
        const gap = i ? (i === 1 ? 0.216 : 0.154) * size : 0;
        const r = dist(d, t);
        if (r <= gap + 0.75) continue;
        moving = true;
        const step = calm() ? 1 : Math.min(1, dt * 5, (dt * size * 0.85) / (r - gap));
        const fraction = (step * (r - gap)) / r;
        if (Math.abs(t.x - d.x) > 0.01) d.el.firstChild.style.scale = t.x < d.x ? '-1 1' : '1 1';
        d.x += (t.x - d.x) * fraction;
        d.y += (t.y - d.y) * fraction;
        d.el.style.left = d.x * 100 + '%';
        d.el.style.top = d.y * 100 + '%';
      }
      const match = waiting.findIndex((d) => dist(d, train[0]) < size * 0.19);
      if (match >= 0) {
        const d = waiting.splice(match, 1)[0];
        train.push(d);
        moving = true;
        ripple(d.x, d.y);
        tone(587 + train.length * 44, 0.34);
        say(waiting.length ? 'いっしょに いこう！' : 'みんなで すいすい！');
      }
    }),
  );
}

function story({ mode, toy, say, drag, put, bounce, extra, on, stage, point, later }) {
  if (!mode) {
    let visitor,
      gift,
      turn = 0,
      busy = false;
    toy(14, 15, 48, 24, 47, (e) => {
      bounce(e);
      tone(294);
      say('きの かげには だれが いる？');
    });
    const home = toy(13, 44, 43, 48, 67, () => {
      if (busy) return;
      busy = true;
      visitor?.remove();
      gift?.remove();
      bounce(home);
      say('とん とん とん。だあれ？');
      [0, 0.2, 0.4].forEach((t) => tone(194, 0.1, 'triangle', 0.16, -70, t));
      const [actor, thing, line, question] = [
        [1, 8, 'くまです。おなかが ぺこぺこ', 'りんごを どう わけよう？'],
        [3, 10, 'うさぎです。おはなを みつけたよ', 'だれに あげたい？'],
        [0, 7, 'りすです。おやつを もってきたよ', 'どこで たべようか？'],
        [15, 9, 'ことりです。はっぱの おてがみだよ', 'なんて かいてあるかな？'],
      ][turn++ % 4];
      later(() => {
        visitor = toy(actor, 78, 51, 36, 52, (e) => {
          say(line);
          bounce(e);
          tone(523);
        });
        gift = toy(thing, 58, 79, 23, 26, (e) => {
          say(question);
          bounce(e);
          tone(660);
        });
        say(line);
        bounce(visitor);
        busy = false;
      }, 830);
    });
    say('おうちを とん とん とん');
    extra('つぎは だあれ？', () => home.click());
    return;
  }
  say('にんぎょうを えらんで おいてみよう');
  let chosen;
  const items = [],
    history = [];
  const inside = (x, y) => [clamp(x, 14, 86), clamp(y, 15, 66)];
  function choose(e, n) {
    chosen?.e.classList.remove('picked');
    chosen = { e, n };
    e.classList.add('picked');
    say('どこに おこう？');
  }
  function drop(x, y) {
    if (!chosen) return;
    const { n, e } = chosen;
    chosen = null;
    e.classList.remove('picked');
    const pos = inside(x, y),
      previous = items.find((a) => a.e === e);
    if (previous) {
      history.push({ item: previous, before: previous.pos });
      previous.pos = pos;
      put(e, ...pos);
      stage.append(e);
    } else {
      if (items.length >= 12) {
        say('ひとつ もどして みよう');
        return;
      }
      const obj = toy(n, ...pos, 29, 29, (b) => choose(b, n));
      drag(obj, (x, y) => {
        choose(obj, n);
        drop(x, y);
      });
      const item = { e: obj, pos };
      items.push(item);
      history.push({ item });
    }
    if (history.length > 60) history.shift();
    tone(440 + n * 15, 0.2);
    say(['つぎは だれが くる？', 'なにを しているのかな？', 'どんな おはなしに なった？'][items.length % 3]);
  }
  const shelf = [1, 3, 13, 14, 10, 8],
    extras = [];
  if (unlocked('play_friends')) extras.push(0, 15, 2, 11);
  if (unlocked('play_colors')) extras.push(4, 5, 6, 9);
  const props = [];
  function display(next) {
    props.forEach((e) => e.remove());
    props.length = 0;
    next.forEach((n, i) => {
      const el = toy(n, ((i + 0.5) * 100) / next.length, 88, Math.min(16, 92 / next.length), 19, (b) => choose(b, n));
      el.classList.add('prop');
      drag(el, (x, y) => {
        choose(el, n);
        drop(x, y);
      });
      props.push(el);
    });
  }
  display(shelf);
  if (extras.length) {
    let alternate = false;
    extra('いれかえ', () => {
      chosen?.e.classList.remove('picked');
      chosen = null;
      alternate = !alternate;
      display(alternate ? extras : shelf);
    });
  }
  on(stage, 'click', (e) => {
    if (e.target === stage) drop(...point(e));
  });
  const next = () => drop(24 + (items.length % 3) * 26, 25 + (Math.floor(items.length / 3) % 2) * 33);
  extra('ここに おく', () => {
    if (chosen) next();
    else say('したから えらんでね');
  });
  extra('ひとつ もどす', () => {
    chosen?.e.classList.remove('picked');
    chosen = null;
    const last = history.pop();
    if (!last) return;
    if (last.before) {
      last.item.pos = last.before;
      put(last.item.e, ...last.before);
    } else {
      items.pop();
      last.item.e.remove();
    }
    say('つぎは どうする？');
  });
}
