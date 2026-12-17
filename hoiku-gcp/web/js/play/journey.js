import { tone, noise, clamp } from './kit.js';
const tau = 2 * Math.PI;
function shadow(c, x, y, r) {
  c.fillStyle = '#45250a32';
  c.beginPath();
  c.ellipse(x, y, r, r * 0.16, 0, 0, tau);
  c.fill();
}
export function bike(e) {
  const { c, scene, sprite, say } = e;
  let height = 0,
    v = 0,
    x = 0.23,
    direction = 1,
    ride = 0,
    hops = 0,
    cloud = 0;
  const jump = (level) => {
    if (height > 0) return;
    v = Math.sqrt(2 * 3.7 * (e.gentle() ? 0.095 : 0.12 + 0.34 * level));
    ride = 1;
    hops++;
    tone(330, 0.23, 'sine', 0.1, 300 * level);
    say(level > 0.62 ? 'たかく ぴょーん！' : 'ぴょん！');
  };
  e.button('ひくく', () => jump(0.12));
  e.button('たかく', () => jump(0.97));
  return {
    down(px, py) {
      jump(1 - py / e.h);
    },
    voice: jump,
    draw(dt) {
      const { w, h, u } = e;
      height += v * dt - 1.85 * dt * dt;
      v -= 3.7 * dt;
      if (height <= 0) {
        if (ride === 1) {
          noise(0.1, 0.045, 410);
          ride = 0.99;
        }
        height = v = 0;
      }
      if (ride > 0) {
        if (!e.gentle()) {
          x += direction * dt * 0.21;
          cloud = (cloud + dt * 0.035) % 1;
        }
        if ((x > 0.79 && direction > 0) || (x < 0.21 && direction < 0)) direction *= -1;
        if (ride < 1) ride = Math.max(0, ride - dt * 1.5);
      }
      scene(0);
      const size = u * 0.345;
      sprite(15, (0.79 - cloud * 0.42) * w, h * 0.245, u * 0.25);
      if (hops > 0) sprite(8, (0.12 + cloud * 0.68) * w, h * 0.33, u * 0.17, direction < 0);
      if (hops > 2) sprite(14, (0.49 - cloud * 0.23) * w, h * 0.22, u * 0.21);
      shadow(c, w * x, h * 0.836, size * (0.42 - height * 0.5));
      sprite(
        0,
        x * w,
        h * (0.835 - height) - size * 0.5,
        size,
        direction < 0,
        clamp(-v * 0.105, -0.21, 0.16) * direction,
      );
      return ride > 0;
    },
  };
}

export function railway(e) {
  const { c, sprite, say } = e;
  let x = 0.24,
    dest = 0.24,
    speed = 0,
    boarding = null,
    puff = 0,
    called = 0,
    direction = 1;
  const stops = [0.17, 0.5, 0.83],
    riders = [6, 7, 9],
    boarded = new Set();
  const track = (t) => 0.79 - 0.11 * Math.sin(t * Math.PI);
  const travel = (t) => {
    dest = clamp(t, 0.12, 0.88);
    boarding = null;
    for (let i = 0; i < 3; i++)
      if (Math.abs(dest - stops[i]) < 0.108) {
        dest = stops[i];
        boarding = i;
      }
  };
  const horn = () => {
    tone(510, 0.48, 'triangle', 0.065, -55);
    tone(765, 0.36, 'sine', 0.065, -82);
    called = 1;
    say('ぽっぽー！');
  };
  e.button('きてき', horn);
  e.button('つぎの えき', () => travel(stops.find((t) => t > x + 0.04) ?? stops[0]));
  e.button('とまる', () => {
    speed = 0;
    dest = x;
    boarding = null;
    say('いったん ていしゃ');
  });
  return {
    down(px) {
      travel(px / e.w);
    },
    move(px) {
      travel(px / e.w);
    },
    draw(dt) {
      const { w, h, u } = e;
      const remaining = dest - x;
      if (Math.abs(remaining) > 0.001) {
        direction = Math.sign(remaining);
        speed = Math.min(speed + dt * 1.35, Math.sqrt(2 * 1.6 * Math.abs(remaining)), 0.44);
        x += direction * Math.min(Math.abs(remaining), speed * dt);
        if (e.gentle()) x = dest;
        puff += dt;
      } else {
        speed = 0;
        if (boarding !== null) {
          boarded.add(boarding);
          say(['いぬ', 'ねこ', 'きつね'][boarding] + 'さん のってね');
          boarding = null;
          tone(660, 0.25);
          tone(523, 0.32, 'sine', 0.09, 0, 0.2);
        }
      }
      called = Math.max(0, called - dt);
      e.scene(0);
      // まくら木と二本のレールを同じ曲線に沿わせる。
      c.lineCap = 'round';
      c.strokeStyle = '#845028';
      c.lineWidth = u * 0.018;
      for (let k = 0; k < 42; k++) {
        const t = k / 41,
          y = track(t) * h;
        c.beginPath();
        c.moveTo(t * w, y - u * 0.034);
        c.lineTo(t * w + 2, y + u * 0.034);
        c.stroke();
      }
      for (const off of [-1, 1]) {
        c.beginPath();
        for (let k = 0; k <= 100; k++) c.lineTo((w * k) / 100, track(k / 100) * h + off * u * 0.02);
        c.strokeStyle = '#45342d';
        c.lineWidth = u * 0.017;
        c.stroke();
        c.strokeStyle = '#cbc2ad';
        c.lineWidth = u * 0.007;
        c.stroke();
      }
      stops.forEach((t, i) => {
        const ground = h * (i === 1 ? 0.55 : 0.53);
        shadow(c, t * w, ground, u * 0.115);
        sprite(3, t * w, ground - u * 0.092, u * 0.205);
        if (!boarded.has(i)) sprite(riders[i], (t + 0.073) * w, ground - u * 0.028, u * 0.156);
      });
      const s = u * 0.219;
      // 機関車と客車は連結したまま前進・後退する。
      const loc = clamp(x + 0.08, 0.24, 0.89);
      const car = loc - (s * 0.93) / w;
      sprite(2, car * w, track(car) * h - 0.39 * s, s);
      [...boarded].forEach((k, i) =>
        sprite(riders[k], car * w + (i - 1) * s * 0.27, track(car) * h - s * 0.51, 0.28 * s),
      );
      sprite(1, loc * w, track(loc) * h - 0.44 * s, s);
      if ((speed || called) && !e.gentle())
        for (let i = 0; i < 3; i++) {
          const t = (puff * 1.4 + 1 - called + i / 3) % 1;
          c.globalAlpha = 1 - t;
          sprite(
            14,
            loc * w + s * (0.25 - t * 0.49 * direction),
            track(loc) * h - s * (0.97 + t * 0.7),
            s * (0.17 + t * 0.27),
          );
        }
      c.globalAlpha = 1;
      return speed > 0 || called > 0;
    },
  };
}

// 短い音の組合せ。声をまねた柔らかい音にする。
export function call(n) {
  switch (n) {
    case 4:
      tone(147, 0.57, 'triangle', 0.12, -67);
      noise(0.51, 0.065, 370);
      break;
    case 5:
      tone(311, 0.53, 'triangle', 0.11, 260);
      tone(466, 0.45, 'sine', 0.04, 390);
      break;
    case 6:
      [0, 0.23].forEach((d) => tone(375, 0.145, 'triangle', 0.15, -185, d));
      break;
    case 7:
      tone(473, 0.19, 'triangle', 0.12, 180);
      tone(653, 0.33, 'triangle', 0.095, -265, 0.17);
      break;
    default:
      tone(970, 0.17, 'sine', 0.075, 390);
      tone(1320, 0.24, 'sine', 0.065, -360, 0.18);
  }
}
export function friends(e) {
  const { say, sprite, c } = e;
  let ages = [0, 0, 0, 0],
    round = 0,
    queue = [],
    time = 0;
  const words = ['がおー', 'ぱおーん', 'わん わん', 'にゃーお'];
  function sing(i) {
    ages[i] = 0.72;
    call(4 + i);
    say(words[i]);
  }
  e.button('よんでみる', () => {
    sing(round++ % 4);
    queue = [];
  });
  e.button('みんなで', () => {
    queue = [1, 2, 3];
    time = 0.73;
    sing(0);
  });
  const positions = () =>
    e.w / e.h > 1.34
      ? [
          [0.14, 0.58],
          [0.39, 0.53],
          [0.64, 0.58],
          [0.86, 0.53],
        ]
      : [
          [0.27, 0.39],
          [0.73, 0.39],
          [0.28, 0.77],
          [0.72, 0.77],
        ];
  return {
    down(x, y) {
      const d = positions().map(([a, b]) => Math.hypot(x - a * e.w, y - b * e.h));
      queue = [];
      sing(d.indexOf(Math.min(...d)));
    },
    draw(dt) {
      if (queue.length && (time -= dt) <= 0) {
        sing(queue.shift());
        time = 0.73;
      }
      const { w, h, u } = e;
      e.scene(1);
      const s = w / h > 1.34 ? Math.min(w * 0.236, u * 0.46) : Math.min(u * 0.42, h * 0.355);
      positions().forEach(([a, b], i) => {
        ages[i] = Math.max(0, ages[i] - dt);
        const bounce = e.gentle() ? 0 : Math.abs(Math.sin((ages[i] / 0.72) * tau)) * 0.12 * s;
        shadow(c, a * w, b * h + s * 0.47, s * 0.38);
        sprite(i + 4, w * a, b * h - bounce, s);
        if (ages[i] > 0) {
          c.fillStyle = '#fff8ba';
          c.strokeStyle = '#783718';
          c.lineWidth = 3;
          c.font = '900 ' + Math.max(22, s * 0.21) + 'px "Zen Maru Gothic"';
          c.strokeText('♪', a * w + s * 0.28, b * h - s * 0.36);
          c.fillText('♪', a * w + s * 0.28, b * h - s * 0.36);
        }
      });
      return ages.some(Boolean) || queue.length > 0;
    },
  };
}

export function peek(e) {
  const { sprite, c, say } = e;
  let many = true,
    guests = [],
    open = [],
    motion = [],
    count = 0;
  function hide() {
    const pool = [4, 5, 6, 7, 8, 9];
    guests = Array.from({ length: many ? 4 : 1 }, () => pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    open = guests.map(() => false);
    motion = guests.map(() => 0);
    count = 0;
    say(many ? 'だれの みみかな？' : 'いない いない…');
  }
  hide();
  e.options(['さがす', 'ばあ'], (i) => {
    many = !i;
    hide();
  });
  const pos = () =>
    !many
      ? [[0.5, 0.6]]
      : e.w / e.h > 1.65
        ? [
            [0.14, 0.61],
            [0.385, 0.53],
            [0.615, 0.61],
            [0.86, 0.53],
          ]
        : [
            [0.27, 0.37],
            [0.73, 0.37],
            [0.27, 0.76],
            [0.73, 0.76],
          ];
  return {
    down(x, y) {
      if (count === guests.length) {
        hide();
        return;
      }
      const ds = pos().map(([a, b]) => Math.hypot(x - a * e.w, y - b * e.h));
      const k = ds.indexOf(Math.min(...ds));
      call(guests[k]);
      if (!open[k]) {
        open[k] = true;
        count++;
      }
      say(
        count === guests.length
          ? many
            ? 'みんな いたね！ もういっかい？'
            : 'ばあ！'
          : e.labels[guests[k]] + 'さん みつけた！',
      );
    },
    draw(dt) {
      const { w, h, u } = e;
      e.scene(1);
      const s = many ? Math.min(u * 0.42, w / (w / h > 1.65 ? 4.4 : 2.3), h * 0.35) : u * 0.65;
      pos().forEach(([a, b], i) => {
        if (open[i]) motion[i] = e.gentle() ? 1 : Math.min(1, motion[i] + dt * 2.8);
        const y = h * b,
          t = motion[i];
        shadow(c, a * w, y + s * 0.45, s * 0.38);
        sprite(guests[i], w * a, y - s * (0.155 + 0.22 * t), s * 0.81);
        c.globalAlpha = 1 - 0.68 * t;
        sprite(10 + (i % 2), w * a, y + s * (0.07 + 0.34 * t), s);
        c.globalAlpha = 1;
      });
      return motion.some((t, i) => open[i] && t < 1);
    },
  };
}
