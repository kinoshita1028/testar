import {
  tau,
  sin,
  cos,
  palette,
  ink,
  milk,
  red,
  gold,
  blue,
  mint,
  group,
  dot,
  line,
  star,
  flower,
  bead,
  box,
  pal,
  wash,
} from './paint.js';
import { NOTES, tone, noise, melody, rand, pick, clamp, fanfare, pop } from './kit.js';

export function hanabi(g) {
  const shots = [],
    sparks = [];
  const launch = (x, y) => {
    if (shots.length >= 14) return;
    shots.push({ x, y: clamp(y, g.r * 0.18, g.h * 0.77), p: 0, col: pick(palette), shape: Math.floor(rand(0, 3)) });
    tone(290, 0.43, 'sine', 0.065, 490);
  };
  function burst(x, y, col, shape) {
    const n = g.calm ? 28 : 86;
    for (let j = 0; j < n; j++) {
      const a = (tau * j) / n,
        v = 0.38 * (j % 3 === 0 ? 0.58 : 1) * rand(0.8, 1.12) * (shape === 1 ? 0.7 + 0.3 * cos(5 * a) : 1);
      sparks.push({ x, y, vx: cos(a) * v, vy: sin(a) * v, age: 0, col: j % 4 ? col : milk });
    }
    if (sparks.length > 1500) sparks.splice(0, sparks.length - 1500);
  }
  const party = () => {
    for (let i = 0; i < 4; i++) launch(g.w * (0.18 + i * 0.21), g.h * rand(0.23, 0.5));
  };
  g.control('ど〜ん！', party);
  g.mic('こえで あげる', party);
  return {
    down: launch,
    draw(dt) {
      const { w, h, r, c } = g;
      if (g.preview && !sparks.length) {
        burst(w * 0.34, h * 0.42, gold, 0);
        burst(w * 0.72, h * 0.38, '#ff9cb5', 1);
        dt = 0.62;
      }
      for (let i = shots.length - 1; i >= 0; i--) {
        const b = shots[i];
        b.p += dt * 2.1;
        const y = b.y + (h - b.y) * (1 - b.p) ** 2;
        line(c, b.col, 4, b.x, y, b.x, y + r * 0.075);
        dot(c, b.x, y, 4, milk);
        if (b.p >= 1) {
          shots.splice(i, 1);
          burst(b.x, b.y, b.col, b.shape);
          noise(0.5, 0.1, 260);
          tone(110, 0.45, 'sine', 0.13, -69);
        }
      }
      c.save();
      c.globalCompositeOperation = 'lighter';
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i];
        s.age += dt;
        if (s.age >= 1.65) {
          sparks.splice(i, 1);
          continue;
        }
        const x = s.x,
          y = s.y;
        s.x += s.vx * dt * r;
        s.y += s.vy * dt * r;
        s.vy += dt * 0.16;
        s.vx *= Math.exp(-dt * 1.26);
        s.vy *= Math.exp(-dt * 1.26);
        c.globalAlpha = 1 - s.age / 1.65;
        line(c, s.col, Math.max(2, r * 0.005), x, y, s.x, s.y);
        dot(c, s.x, s.y, r * 0.006, milk);
      }
      c.restore();
      pal(c, w * 0.37, h * 0.89, r * 0.19, 1);
      pal(c, w * 0.62, h * 0.9, r * 0.18, 2);
    },
  };
}
export function kakurenbo(g) {
  let round = 0,
    solo = false,
    found = [],
    hidden = [],
    wait = 0;
  function reset() {
    found = [];
    hidden = [];
    wait = 0;
    while (hidden.length < 4) {
      const index = Math.floor(rand(0, 6));
      if (!hidden.includes(index)) hidden.push(index);
    }
  }
  reset();
  g.control('いない いない ばあ', (b) => {
    solo = !solo;
    b.textContent = solo ? 'かくれんぼ' : 'いない いない ばあ';
    reset();
  });
  g.control('もういちど', () => {
    round++;
    g.nextSky();
    reset();
  });
  const spot = (i) => {
    const cols = g.w > g.h ? 3 : 2;
    return [g.w * (((i % cols) + 0.5) / cols), g.h * (0.27 + (0.56 * Math.floor(i / cols)) / (6 / cols - 1))];
  };
  return {
    down(x, y) {
      if (solo) {
        found = found.length ? [] : [0];
        if (found.length) {
          round++;
          g.splash(x, y);
          melody([659, 988]);
        } else pop();
        return;
      }
      if (wait) return;
      let k = 0,
        d = Infinity;
      for (let i = 0; i < 6; i++) {
        const [a, b] = spot(i),
          r = Math.hypot(x - a, y - b);
        if (r < d) {
          k = i;
          d = r;
        }
      }
      const [a, b] = spot(k);
      g.splash(a, b);
      if (!hidden.includes(k) || found.includes(k)) {
        pop();
        return;
      }
      found.push(k);
      tone(NOTES[found.length], 0.34);
      if (found.length === 4) {
        fanfare();
        wait = 1.7;
        g.splash(g.w / 2, g.h / 2, 32);
      }
    },
    draw(dt) {
      const { w, h, c, r } = g;
      if (wait) {
        wait -= dt;
        if (wait <= 0) {
          round++;
          reset();
          g.nextSky();
        }
      }
      if (g.preview) {
        pal(c, w * 0.5, h * 0.5, r * 0.67, 3);
        box(c, w * 0.16, h * 0.67, w * 0.68, h * 0.37, 16, mint);
        box(c, w * 0.13, h * 0.64, w * 0.74, h * 0.12, 8, gold);
        star(c, w * 0.5, h * 0.83, r * 0.1, milk);
        return;
      }
      if (solo) {
        pal(c, w * 0.5, h * 0.56, r * 0.79, round % 6, g.sway(), false, !found.length);
        return;
      }
      g.label('★ ' + found.length + ' / 4');
      for (let i = 0; i < 6; i++) {
        const [x, y] = spot(i),
          s = Math.min(w * 0.37, h * (w > h ? 0.34 : 0.215)),
          v = found.includes(i);
        const id = (i + round) % 6;
        if (v) pal(c, x, y - s * 0.28, s * 0.82, id, g.sway(i));
        else if (hidden.includes(i)) {
          c.save();
          c.beginPath();
          c.rect(x - s * 0.34, y - s * 0.64, s * 0.68, s * 0.53);
          c.clip();
          pal(c, x, y + s * (0.03 - 0.05 * g.sway(i)), s * 0.76, id, g.sway(i));
          c.restore();
        }
        group(c, x, y + (v ? 0.31 : 0) * s, s / 100, 0, () => {
          if ((i + round) % 2) {
            for (let j = -1; j < 2; j++) bead(c, j * 28, 0, 31, j === 0 ? '#76be62' : '#309a79', j === 0 ? 42 : 31);
            flower(c, 22, -19, 12, milk);
            flower(c, -19, -3, 10, '#ffb2ae');
          } else {
            box(c, -50, -27, 100, 63, 11, palette[id]);
            box(c, -55, -35, 110, 17, 6, gold);
            box(c, -8, -35, 16, 71, 3, '#fff0bd');
            star(c, 0, -1, 14, gold);
          }
        });
      }
    },
  };
}

export function gakki(g) {
  let mode = 0;
  const heat = Array(8).fill(0),
    contacts = new Map(),
    types = ['もっきん', 'たいこ', 'すず', 'うたごえ'];
  types.forEach((name, i) =>
    g.control(name, (b) => {
      mode = i;
      g.select(b);
      tone(NOTES[i], 0.19);
    }),
  );
  const count = () => (mode === 0 ? 8 : mode === 1 ? 4 : 6);
  const cols = () => (g.w >= g.h * 1.1 || g.preview ? count() : count() / 2);
  function hit(x, y, id) {
    const k =
      clamp(Math.floor((x / g.w) * cols()), 0, cols() - 1) +
      clamp(Math.floor(((y / g.h - 0.19) / 0.76) * (count() / cols())), 0, count() / cols() - 1) * cols();
    if (contacts.get(id) === k) return;
    contacts.set(id, k);
    heat[k] = 1;
    const f = NOTES[k];
    if (mode === 0) {
      tone(f, 0.53);
      tone(f * 2, 0.18, 'triangle', 0.06);
    }
    if (mode === 1) {
      if (k < 2) tone(180 + 90 * k, 0.38, 'sine', 0.2, -120);
      else noise(k === 2 ? 0.41 : 0.15, 0.16, 2000 + k * 760);
    }
    if (mode === 2) {
      tone(f * 1.5, 0.81);
      tone(f * 3.16, 0.45, 'sine', 0.036);
    }
    if (mode === 3) {
      tone(f * 0.55, 0.39, 'triangle', 0.14, f * 0.1);
      tone(f * 0.69, 0.23, 'sine', 0.07, -30, 0.17);
    }
    g.splash(x, y, 6);
  }
  g.sky();
  return {
    down: hit,
    drag: hit,
    up: (_x, _y, id) => contacts.delete(id),
    draw(dt) {
      const { c, w, h, r } = g,
        n = count(),
        columns = cols(),
        cw = w / columns,
        rh = (h * 0.76) / (n / columns);
      if (!g.preview)
        for (let j = 0; j < 3; j++)
          pal(c, w * (0.32 + 0.18 * j), h * 0.13, r * 0.15, 1 + j, Math.max(...heat) * sin(g.time * 17));
      for (let i = 0; i < n; i++) {
        heat[i] = Math.max(0, heat[i] - dt * 3);
        const k = heat[i],
          col = palette[i],
          x = cw * ((i % columns) + 0.5),
          y = h * 0.57 + rh * (Math.floor(i / columns) - (n / columns - 1) / 2) + k * rh * 0.05;
        group(c, x, y, 1, k * 0.065, () => {
          const width = cw * 0.88,
            height = rh * (0.94 - i * 0.052),
            radius = Math.min(width, rh) * 0.45;
          if (mode === 0) {
            box(c, -width / 2, -height / 2 + 7, width, height, Math.min(20, width * 0.29), ink);
            box(c, -width / 2, -height / 2, width, height, Math.min(20, width * 0.29), col);
            box(c, -width * 0.36, -height * 0.42, width * 0.72, height * 0.06, 10, '#ffffff5c');
            for (let a of [-1, 1]) bead(c, 0, height * 0.33 * a, width * 0.065, milk);
            pal(c, 0, 0, Math.min(width, height) * 0.74, i, k, k > 0.5);
          } else if (mode === 1) {
            box(c, -radius, -radius * 0.2, radius * 2, radius, 15, col);
            dot(c, 0, radius * 0.72, radius, col, radius * 0.3);
            for (let s = -1; s <= 1; s++)
              line(
                c,
                gold,
                6,
                s * radius * 0.7 - radius * 0.2,
                0,
                s * radius * 0.7,
                radius * 0.76,
                s * radius * 0.7 + radius * 0.2,
                0,
              );
            bead(c, 0, -radius * 0.21, radius, i > 1 ? gold : milk, radius * 0.67);
            star(c, 0, -radius * 0.24, radius * 0.27, col);
          } else if (mode === 2) {
            bead(c, 0, radius * 0.65, radius * 0.27, gold);
            bead(c, 0, -radius * 0.25, radius * 0.73, col, radius * 0.9);
            box(c, -radius, radius * 0.24, radius * 2, radius * 0.38, 20, col);
            star(c, 0, -radius * 0.22, radius * 0.3, milk);
          } else pal(c, 0, 0, radius * 1.92, i, k, k > 0.4);
        });
      }
    },
  };
}

export function oekaki(g) {
  const layer = document.createElement('canvas'),
    p = layer.getContext('2d');
  const strokes = [],
    points = new Map();
  let tool = 'pen',
    color = 0,
    brush = 11,
    paper = 0,
    saved = 0;
  const pens = [...palette, ink];
  pens.forEach((col, i) => {
    const b = g.control(
      '',
      (el) => {
        color = i;
        tool = 'pen';
        g.select(el);
        pop();
      },
      ['あか', 'だいだい', 'きいろ', 'きみどり', 'みどり', 'みずいろ', 'あお', 'むらさき', 'ももいろ', 'くろ'][i],
    );
    b.style.setProperty('--paint', col);
    b.classList.add('pt-pen');
  });
  for (const [k, title] of Object.entries({
    rainbow: 'にじ',
    spark: 'きらきら',
    stamp: 'スタンプ',
    mirror: 'まんげきょう',
    erase: 'けしゴム',
  }))
    g.control(title, (b) => {
      tool = k;
      g.select(b);
    });
  g.control('ふとさ', (b) => {
    brush = brush === 11 ? 22 : brush === 22 ? 5 : 11;
    b.textContent = 'ふとさ ' + brush;
  });
  g.control('もどす', () => {
    if (strokes.length) {
      strokes.pop();
      replay();
    }
  });
  g.control('ぬりえ', () => (paper = (paper + 1) % 3));
  g.control('けす', (b) => {
    if (Date.now() - saved < 2500) {
      strokes.length = 0;
      points.clear();
      replay();
      b.textContent = 'けす';
      saved = 0;
    } else {
      saved = Date.now();
      b.textContent = 'もう一度で消す';
    }
  });
  g.control('ほぞん', () => {
    const a = document.createElement('a');
    a.download = 'おえかき.png';
    a.href = g.c.canvas.toDataURL();
    a.click();
  });
  function part(s, j) {
    const { width: w, height: h } = layer;
    const [x, y] = s.path[j],
      [a, b] = s.path[j - 1] || s.path[j];
    p.save();
    p.translate(w / 2, h / 2);
    p.globalCompositeOperation = s.tool === 'erase' ? 'destination-out' : 'source-over';
    const col = s.tool === 'rainbow' ? 'hsl(' + j * 5 + ' 78% 61%)' : pens[s.color];
    for (let i = 0; i < (s.tool === 'mirror' ? 8 : 1); i++) {
      const tx = w * (x - 0.5),
        ty = h * (y - 0.5);
      if (s.tool === 'stamp') {
        if (j % 10 === 0) pal(p, tx, ty, s.brush * 5, s.color);
      } else if (s.tool === 'spark') star(p, tx, ty, s.brush * 0.97, palette[j % 9], j * 0.2);
      else {
        line(p, col, s.brush, (a - 0.5) * w, (b - 0.5) * h, tx, ty);
        dot(p, tx, ty, s.brush / 2, col);
      }
      p.rotate(tau / 8);
    }
    p.restore();
  }
  function replay() {
    p.clearRect(0, 0, layer.width, layer.height);
    for (const s of strokes) s.path.forEach((_, j) => part(s, j));
  }
  function drag(x, y, id) {
    const s = points.get(id);
    if (!s) return;
    s.path.push([x / g.w, y / g.h]);
    part(s, s.path.length - 1);
  }
  return {
    down(x, y, id) {
      const s = { path: [], tool, color, brush: brush * (tool === 'erase' ? 3 : 1) };
      strokes.push(s);
      points.set(id, s);
      drag(x, y, id);
      if (tool === 'stamp') tone(NOTES[color % 8], 0.18);
    },
    drag,
    up: (_x, _y, id) => points.delete(id),
    draw() {
      const { w, h, c, r } = g;
      if (g.preview) {
        box(c, w * 0.1, h * 0.1, w * 0.8, h * 0.79, 14, milk);
        for (let i = 0; i < 5; i++) {
          c.beginPath();
          c.arc(w * 0.46, h * 0.65, h * (0.36 - i * 0.05), Math.PI, tau);
          c.strokeStyle = palette[i];
          c.lineWidth = h * 0.047;
          c.stroke();
        }
        for (let i = 0; i < 3; i++)
          group(c, w * (0.64 + i * 0.079), h * 0.68, h / 200, 0.39, () => {
            box(c, -10, -49, 20, 99, 6, palette[7 - i]);
            box(c, -10, -29, 20, 48, 3, '#fff8');
          });
        return;
      }
      if (layer.width !== Math.round(w) || layer.height !== Math.round(h)) {
        layer.width = Math.round(w);
        layer.height = Math.round(h);
        replay();
      }
      c.fillStyle = '#fffdf6';
      c.fillRect(0, 0, w, h);
      if (paper) {
        c.beginPath();
        const x = w / 2,
          y = h / 2,
          s = r * 0.26;
        if (paper === 1)
          for (let i = 0; i < 8; i++) {
            const a = (i * tau) / 8;
            c.moveTo(x + s * sin(a) + s * 0.4, y + s * cos(a));
            c.arc(x + s * sin(a), y + s * cos(a), s * 0.4, 0, tau);
          }
        else
          for (let i = 0; i <= 10; i++) {
            const a = (i * tau) / 10;
            c.lineTo(x + sin(a) * s * (i % 2 ? 0.8 : 1.6), y - cos(a) * s * (i % 2 ? 0.8 : 1.6));
          }
        c.moveTo(x + s * 0.57, y);
        c.arc(x, y, s * 0.57, 0, tau);
        c.strokeStyle = ink;
        c.lineWidth = 5;
        c.stroke();
      }
      c.drawImage(layer, 0, 0, w, h);
    },
  };
}
