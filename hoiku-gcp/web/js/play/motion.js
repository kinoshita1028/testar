import {
  tau,
  sin,
  cos,
  palette,
  ink,
  gold,
  mint,
  milk,
  red,
  blue,
  dot,
  box,
  bead,
  star,
  line,
  group,
  pal,
  wash,
  tree,
  house,
  flower,
} from './paint.js';
import { clamp, rand, pick, tone, melody, noise, whistle, NOTES, unlocked } from './kit.js';

function bike(c, x, y, s, angle, rot, rider) {
  group(c, x, y, s / 200, angle, () => {
    for (const sign of [-1, 1]) {
      group(c, sign * 63, 0, 1, rot, () => {
        dot(c, 0, 0, 38, ink);
        dot(c, 0, 0, 31, milk);
        dot(c, 0, 0, 28, '#88caca');
        for (let j = 0; j < 8; j++) line(c, '#fff', 2, 0, 0, 28 * cos((j * tau) / 8), 28 * sin((j * tau) / 8));
        dot(c, 0, 0, 7, red);
      });
    }
    line(c, red, 9, -63, 0, -28, -53, 0, -1, 43, -49, -28, -53);
    line(c, red, 8, -63, 0, 0, -1);
    line(c, ink, 7, 63, 0, 37, -71, 51, -71);
    line(c, ink, 10, -49, -55, -10, -55);
    bead(c, 0, 0, 14, gold);
    line(c, ink, 5, 0, 0, 16 * cos(rot), 16 * sin(rot));
    pal(c, -25, -99, 111, rider, 0.16 * sin(rot));
    line(c, '#ee7956', 9, -50, -68, -80, -73, -115, -63 - 6 * sin(rot));
    box(c, 52, -67, 37, 28, 8, gold);
    line(c, '#fff4be', 4, 54, -59, 86, -59);
  });
}
export function chari(g) {
  let altitude = 0,
    vy = 0,
    rider = 0,
    score = 0,
    progress = 0.8,
    rot = 0;
  function jump(k = 1) {
    if (altitude > 0) return;
    vy = 1.04 + 0.64 * k;
    tone(365, 0.32, 'sine', 0.11, 385);
  }
  g.control('とぶ', () => jump());
  g.control('のりかえ', () => (rider = (rider + 1) % (unlocked('play_friends') ? 6 : 4)));
  g.mic('こえで とぶ', jump);
  g.sky();
  return {
    down: () => jump(),
    draw(dt) {
      const { c, w, h, r } = g,
        x = 0.32 * w,
        y = 0.79 * h,
        size = Math.min(r * 0.34, w * 0.43);
      if (g.preview) {
        bike(c, w * 0.45, h * 0.77, r * 0.79, -0.08, 0, 0);
        star(c, w * 0.78, h * 0.38, r * 0.115);
        return;
      }
      rot += dt * 5;
      progress -= dt * 0.29;
      if (progress < -0.05) progress = 1.05;
      const prev = altitude;
      altitude = Math.max(0, altitude + vy * dt);
      vy = altitude ? vy - dt * 3.65 : 0;
      if (prev && !altitude) g.splash(x, y, 6);
      const road = y + size * 0.18;
      box(c, 0, road - 4, w, h * 0.1, 3, '#e4a75d');
      box(c, 0, road - 6, w, h * 0.077, 3, '#ffdc91');
      for (let i = 0; i < 15; i++)
        dot(c, ((i + 1) * w) / 14 - ((rot * 12) % (w / 14)), road + h * 0.05, r * 0.012, '#edbd7b', r * 0.005);
      dot(c, x, road, size * 0.5, '#7c593532', size * 0.057);
      const by = y - h * altitude;
      bike(c, x, by, size, -vy * 0.1, rot, rider);
      if (progress > 0) {
        const sx = progress * w,
          sy = h * 0.34;
        star(c, sx, sy, r * 0.066, gold, rot * 0.2);
        if (Math.abs(sx - x) < size * 0.52 && Math.abs(by - size * 0.45 - sy) < size * 0.4) {
          score++;
          progress = -0.01;
          g.splash(sx, sy, 18);
          melody([660, 880, 1047], 0.09);
          if (score % 3 === 0) g.nextSky();
        }
      }
      g.label('★ ' + score);
    },
  };
}
function coach(c, x, y, size, a, col, engine, id) {
  group(c, x, y, size / 120, a, () => {
    box(c, -55, -63, engine ? 70 : 110, 68, 12, col);
    box(c, -59, -72, engine ? 79 : 118, 16, 8, ink);
    if (engine) {
      box(c, 11, -39, 50, 44, 9, col);
      box(c, 30, -67, 18, 34, 3, ink);
      box(c, 25, -68, 28, 10, 4, gold);
      bead(c, 57, -23, 10, gold);
      box(c, -43, -57, 43, 38, 8, '#cbf0ef');
      pal(c, -22, -38, 39, 0);
    } else
      for (const i of [-1, 1]) {
        box(c, i * 25 - 21, -55, 42, 36, 7, '#d3f3f4');
        pal(c, 25 * i, -37, 36, id + (i + 1) / 2);
      }
    box(c, -57, -13, 115, 9, 4, milk);
    for (const s of [-1, 1]) {
      dot(c, s * 32, 6, 16, ink);
      bead(c, s * 32, 6, 8, gold);
    }
  });
}
export function train(g) {
  let t = 0.12,
    target = 0.12,
    auto = true,
    count = 2,
    color = 0,
    puff = 0;
  const cars = unlocked('play_colors') ? palette : [red, blue, mint, gold];
  const point = (a) => [g.w * (0.5 + 0.38 * sin(a)), g.h * (0.575 + 0.295 * cos(a))];
  const aim = (x, y) => {
    auto = false;
    button.textContent = 'はしる';
    target = Math.atan2((x / g.w - 0.5) / 0.38, (y / g.h - 0.575) / 0.295);
  };
  g.control('きてき', () => {
    whistle();
    puff = 1;
  });
  g.control('いろ', () => (color = (color + 1) % cars.length));
  g.control('＋', () => (count = Math.min(count + 1, 5)), '車両をふやす');
  g.control('−', () => (count = Math.max(0, count - 1)), '車両をへらす');
  const button = g.control('とめる', (b) => {
    auto = !auto;
    target = t;
    b.textContent = auto ? 'とめる' : 'はしる';
  });
  g.sky();
  return {
    down: aim,
    drag: aim,
    draw(dt) {
      const { c, w, h, r } = g;
      if (g.preview) {
        line(c, ink, 7, 0, h * 0.75, w, h * 0.75);
        coach(c, w * 0.65, h * 0.68, h * 0.68, 0, red, true);
        coach(c, w * 0.16, h * 0.68, h * 0.68, 0, blue, false, 1);
        return;
      }
      const distance = Math.atan2(sin(target - t), cos(target - t));
      t += auto ? dt * 0.58 : clamp(distance, -dt * 2.5, dt * 2.5);
      puff = Math.max(0, puff - dt);
      const night = g.night;
      const turf = night ? '#474378' : '#a2d983';
      dot(c, w * 0.52, h * 0.98, w * 0.86, turf, h * 0.79);
      dot(c, w * 0.51, h * 0.56, w * 0.235, night ? '#333364' : '#83cada', h * 0.14);
      dot(c, w * 0.52, h * 0.56, w * 0.202, night ? '#414782' : '#95dff0', h * 0.116);
      house(c, w * 0.43, h * 0.53, r * 0.21, night);
      tree(c, w * 0.61, h * 0.53, r * 0.082);
      for (let i = 0; i < 10; i++)
        flower(c, w * (0.27 + 0.05 * i), h * (0.71 + 0.02 * sin(i * 16)), r * 0.016, i % 2 ? milk : red);
      pal(c, w * 0.5, h * 0.61, r * 0.148, 1, g.sway());
      const gauge = r * 0.028;
      for (let j = 0; j < 64; j++) {
        const a = (j * tau) / 64,
          [x, y] = point(a);
        line(c, '#9e6b53', r * 0.017, x - sin(a) * gauge, y - cos(a) * gauge, x + sin(a) * gauge, y + cos(a) * gauge);
      }
      for (const k of [-1, 1]) {
        c.beginPath();
        c.ellipse(w * 0.5, h * 0.575, 0.38 * w + k * gauge * 0.57, 0.295 * h + k * gauge * 0.57, 0, 0, tau);
        c.lineWidth = r * 0.009;
        c.strokeStyle = '#555063';
        c.stroke();
      }
      const size = r * 0.182;
      let a = t;
      for (let i = 0; i <= count; i++) {
        const [x, y] = point(a),
          slope = Math.atan2(-0.295 * h * sin(a), 0.38 * w * cos(a));
        coach(c, x, y, size, Math.atan(Math.tan(slope)) * 0.48, cars[(color + i) % cars.length], i === 0, i);
        if (i === 0)
          for (let j = 0; j < 4; j++) {
            const f = (j * 0.25 + g.time * 0.75) % 1;
            dot(
              c,
              x + size * (0.33 - f * 0.45),
              y - size * (0.68 + f * 0.64),
              size * (0.05 + f * (0.08 + puff * 0.11)),
              '#ffffffae',
            );
          }
        for (let j = 0; j < 5; j++) a -= (size * 0.214) / Math.hypot(0.38 * w * cos(a), 0.295 * h * sin(a));
      }
    },
  };
}
export function animals(g) {
  const jumps = Array(6).fill(0),
    voices = [745, 552, 224, 345, 144, 396];
  let mode = 0;
  g.sky();
  g.control('みんなで おどる', () => {
    jumps.fill(1);
    melody(NOTES);
  });
  g.control('なかま', () => (mode = (mode + 1) % 6));
  const spot = (i) => {
    const cols = g.w > g.h ? 3 : 2;
    return [g.w * (((i % cols) + 0.5) / cols), g.h * (0.2 + (0.615 * Math.floor(i / cols)) / (6 / cols - 1))];
  };
  return {
    down(x, y) {
      let nearest = 0,
        dist = Infinity;
      for (let i = 0; i < 6; i++) {
        const [a, b] = spot(i),
          d = Math.hypot(a - x, b - y);
        if (d < dist) {
          nearest = i;
          dist = d;
        }
      }
      jumps[nearest] = 1;
      const f = voices[(nearest + mode) % 6];
      tone(f, 0.23, 'triangle', 0.14, f * 0.44);
      tone(f, 0.24, 'sine', 0.1, -f * 0.24, 0.16);
      g.splash(x, y);
    },
    draw(dt) {
      const { c, w, h, r } = g;
      if (g.preview) {
        pal(c, w * 0.29, h * 0.64, r * 0.55, 1);
        pal(c, w * 0.66, h * 0.58, r * 0.71, 2);
        return;
      }
      for (let i = 0; i < 6; i++) {
        jumps[i] = Math.max(0, jumps[i] - dt * 1.4);
        const k = sin(jumps[i] * Math.PI),
          [x, y] = spot(i);
        const size = Math.min(w * 0.37, h * (w > h ? 0.33 : 0.214));
        dot(c, x, y + size * 0.43, size * 0.52, '#50733a40', size * 0.115);
        pal(c, x, y - size * k * 0.4 + g.sway(i) * r * 0.01, size, (i + mode) % 6, k * sin(14 * jumps[i]), k > 0.82);
      }
    },
  };
}
export function bubbles(g) {
  const balls = [];
  let bubbleId = 0;
  const make = (x, y, r, held = null) => {
    if (balls.length < 60) balls.push({ x, y, r, held, v: rand(0.07, 0.16), id: bubbleId++ });
  };
  const blow = () => {
    for (let i = 0; i < 9; i++) make(rand(0.1, 0.9) * g.w, rand(0.62, 0.94) * g.h, rand(0.025, 0.11) * g.r);
    tone(370, 0.51, 'sine', 0.08, 500);
  };
  g.control('たくさん ふく', blow);
  g.mic('こえで ふく', blow);
  g.sky();
  const release = (_x, _y, id) => {
    for (const b of balls) if (b.held === id) b.held = null;
  };
  return {
    down(x, y, id) {
      const i = balls.findLastIndex((b) => Math.hypot(x - b.x, y - b.y) < b.r);
      if (i >= 0) {
        balls.splice(i, 1);
        tone(rand(660, 1250), 0.11, 'sine', 0.13, -400);
        g.splash(x, y);
      } else make(x, y, 0.04 * g.r, id);
    },
    drag(x, y, id) {
      for (const b of balls)
        if (b.held === id) {
          b.x = x;
          b.y = y;
        }
    },
    up: release,
    draw(dt) {
      const { w, h, c, r } = g;
      if (!bubbleId)
        for (let i = 0; i < 8; i++)
          make(((i * 0.615 + 0.3) % 1) * w, (0.3 + (0.55 * (i % 4)) / 4) * h, (0.065 + 0.035 * (i % 4)) * r);
      if (!g.preview) pal(c, w * 0.22, h * 0.87, r * 0.25, 1);
      for (let i = balls.length - 1; i >= 0; i--) {
        const b = balls[i];
        if (b.held !== null) b.r = Math.min(r * 0.27, b.r + r * 0.12 * dt);
        else {
          b.y -= dt * h * b.v;
          b.x += dt * sin(g.time * 2 + b.id) * r * 0.055;
        }
        if (b.y < -b.r) {
          balls.splice(i, 1);
          continue;
        }
        const grad = c.createRadialGradient(b.x, b.y, b.r * 0.1, b.x, b.y, b.r);
        grad.addColorStop(0, '#ffffff24');
        grad.addColorStop(0.75, '#fffafe4a');
        grad.addColorStop(0.92, palette[b.id % 9] + '8c');
        grad.addColorStop(1, '#ffffffe6');
        dot(c, b.x, b.y, b.r, grad);
        dot(c, b.x - b.r * 0.32, b.y - b.r * 0.48, b.r * 0.26, '#fff9', b.r * 0.14);
        dot(c, b.x + b.r * 0.53, b.y + b.r * 0.37, b.r * 0.079, milk);
      }
    },
  };
}
