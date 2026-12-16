import { chari, train, animals, bubbles } from './motion.js';
import { oekaki, gakki, hanabi, kakurenbo } from './create.js';
import { landscape, star, palette, sin, cos, tau } from './paint.js';
import { loop, quiet, reduceMotion, tone, openMic, rand, pick, clamp } from './kit.js';

export const games = [
  ['chari', 'こえチャリ', 'こえや タッチで ジャンプ！', chari, 0],
  ['train', 'でんしゃ', 'せんろを なぞって はしろう', train, 4],
  ['animals', 'どうぶつ', 'さわると だれが なくかな？', animals, 0],
  ['bubbles', 'しゃぼんだま', 'ながく おして、はなしてみよう', bubbles, 1],
  ['oekaki', 'おえかき', 'ゆびで じゆうに かこう', oekaki, 4],
  ['gakki', 'がっき', 'たたいて、なぞって、おとあそび', gakki, 3],
  ['hanabi', 'はなび', 'よぞらに たくさん はなをさかせよう', hanabi, 2],
  ['kakurenbo', 'かくれんぼ', 'かくれた ４にんを さがしてね', kakurenbo, 0],
];
export function mountGame(canvas, game, controls = null, status = null) {
  const [id, , hint, start, sky] = game;
  const preview = !controls,
    c = canvas.getContext('2d'),
    bg = document.createElement('canvas'),
    fx = [];
  const calm = reduceMotion() || quiet();
  let scene = sky,
    dead = false,
    mic = null,
    listen = null,
    gain = 4.5,
    cooldown = 0,
    stop = null,
    previous = '',
    meter,
    triggered = false;
  const say = (t) => {
    if (status && previous !== t) status.textContent = previous = t;
  };
  say(hint);
  const control = (title, fn, name) => {
    const b = document.createElement('button');
    if (!preview) {
      b.textContent = title;
      if (name) b.setAttribute('aria-label', name);
      b.onclick = () => fn(b);
      controls.append(b);
    }
    return b;
  };
  const g = {
    get night() {
      return scene === 2;
    },
    c,
    preview,
    calm,
    time: 0,
    w: 0,
    h: 0,
    r: 0,
    control,
    select(b) {
      for (const button of controls.children) button.classList.toggle('selected', button === b);
    },
    sway(seed = 0) {
      return calm ? 0 : sin(g.time * 3 + seed);
    },
    label(t) {
      if (!mic) say(t + '　' + hint);
    },
    sky() {
      control('そら', () => g.nextSky(), 'そらをかえる');
    },
    nextSky() {
      scene = (scene + 1) % 5;
      paintSky();
      tone(784, 0.15);
    },
    splash(x, y, count = 10) {
      if (calm) return;
      for (let j = 0; j < count && fx.length < 120; j++)
        fx.push({ x, y, vx: rand(-0.27, 0.27), vy: rand(-0.38, -0.06), color: pick(palette), life: 1 });
    },
    mic(title, fn) {
      listen = fn;
      control(title, async (b) => {
        if (mic) {
          endMic();
          return;
        }
        b.disabled = true;
        try {
          const capture = await openMic();
          if (dead || document.hidden) {
            capture.stop();
            return;
          }
          mic = capture;
          b.textContent = 'マイクをとめる';
          b.classList.add('selected');
          meter = b;
          say('おとの おおきさだけ つかうよ。ろくおんは しないよ');
        } catch {
          say('マイクがつかえません。ゆびで あそべるよ');
        } finally {
          b.disabled = false;
        }
      });
      control('こえのつよさ', (b) => {
        gain = gain === 4.5 ? 8 : gain === 8 ? 2.2 : 4.5;
        b.textContent = gain === 8 ? 'ちいさなこえ' : gain === 2.2 ? 'みんなで' : 'ふつう';
      });
    },
  };
  function endMic() {
    mic?.stop();
    mic = null;
    if (meter) {
      meter.textContent = 'マイクをつかう';
      meter.classList.remove('selected');
      meter.style.background = '';
    }
    say(hint);
  }
  function paintSky() {
    bg.width = canvas.width;
    bg.height = canvas.height;
    const p = bg.getContext('2d');
    p.scale(bg.width / g.w, bg.height / g.h);
    landscape(p, g.w, g.h, scene);
  }
  const play = start(g);
  function draw(dt) {
    if (!g.w || !g.h) return;
    const { w, h, r } = g;
    g.time += dt;
    if (mic) {
      const level = mic.level(gain);
      cooldown -= dt;
      if (level < 0.11) triggered = false;
      if (level > 0.18 && !triggered && cooldown <= 0) {
        listen(level);
        triggered = true;
        cooldown = 0.45;
      }
      meter.style.background = 'linear-gradient(90deg,#83dbac ' + level * 100 + '%,#fff 0%)';
    }
    c.drawImage(bg, 0, 0, w, h);
    play.draw(dt);
    for (let i = fx.length - 1; i >= 0; i--) {
      const p = fx[i];
      p.life -= dt * 1.45;
      if (p.life <= 0) {
        fx.splice(i, 1);
        continue;
      }
      p.vy += dt * 0.59;
      p.x += p.vx * dt * r;
      p.y += p.vy * dt * r;
      star(c, p.x, p.y, r * 0.021 * p.life, p.color, p.life * 5);
    }
  }
  function size() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    Object.assign(g, { w, h, r: Math.min(w, h) });
    const d = Math.min(2, devicePixelRatio, 1800 / Math.max(w, h));
    canvas.width = Math.round(w * d);
    canvas.height = Math.round(h * d);
    c.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
    paintSky();
    draw(0);
  }
  if (preview) {
    size();
    return;
  }
  const observer = new ResizeObserver(size);
  observer.observe(canvas);
  size();
  function send(e, action) {
    const rect = canvas.getBoundingClientRect();
    play[action]?.(clamp(e.clientX - rect.left, 0, g.w - 1), clamp(e.clientY - rect.top, 0, g.h - 1), e.pointerId);
  }
  canvas.onpointerdown = (e) => {
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    send(e, 'down');
  };
  canvas.onpointermove = (e) => {
    if (canvas.hasPointerCapture(e.pointerId)) send(e, 'drag');
  };
  canvas.onpointerup = canvas.onpointercancel = (e) => send(e, 'up');
  canvas.oncontextmenu = (e) => e.preventDefault();
  canvas.onkeydown = (e) => {
    if ([' ', 'Enter'].includes(e.key)) {
      e.preventDefault();
      play.down(g.w / 2, g.h / 2, -1);
      play.up?.(g.w / 2, g.h / 2, -1);
    }
  };
  const hide = () => {
    if (document.hidden) endMic();
  };
  document.addEventListener('visibilitychange', hide);
  window.addEventListener('pagehide', endMic);
  stop = loop(draw);
  return () => {
    dead = true;
    stop();
    observer.disconnect();
    endMic();
    document.removeEventListener('visibilitychange', hide);
    window.removeEventListener('pagehide', endMic);
  };
}
