import { tone, noise, clamp, pick } from './kit.js';
import { call } from './journey.js';
const tau = Math.PI * 2,
  colors = ['#d63832', '#efa01e', '#268556', '#1676be', '#834bab', '#e65b9a', '#3a312b'];
function disc(c, x, y, r, color) {
  c.beginPath();
  c.arc(x, y, r, 0, tau);
  c.fillStyle = color;
  c.fill();
}
function streak(c, x, y, x1, y1, w, color) {
  if (x === x1 && y === y1) return disc(c, x, y, w / 2, color);
  c.lineWidth = w;
  c.lineCap = 'round';
  c.strokeStyle = color;
  c.beginPath();
  c.moveTo(x, y);
  c.lineTo(x1, y1);
  c.stroke();
}

export function soap(e) {
  const { c, say } = e;
  let balls = [],
    spray = [],
    wind = 1;
  const add = (x, y, r, id = null) => {
    const b = { x, y, r, id, phase: Math.random() * tau, speed: 0.062 + Math.random() * 0.033 };
    balls.push(b);
    if (balls.length > 30) balls.shift();
  };
  add(0.22, 0.39, 0.129);
  add(0.66, 0.55, 0.2);
  add(0.77, 0.245, 0.072);
  add(0.3, 0.71, 0.078);
  function blow(n = 5) {
    for (let i = 0; i < n; i++)
      add(0.13 + Math.random() * 0.74, 0.7 + Math.random() * 0.19, 0.04 + Math.random() * 0.058);
  }
  e.button('いっぱい', () => {
    blow(8);
    tone(494);
  });
  e.button('かぜ', () => {
    wind *= -1;
    say(wind < 0 ? 'ひだりへ ふわり' : 'みぎへ ふわり');
    noise(0.44, 0.045, 800);
  });
  function pop(b) {
    balls.splice(balls.indexOf(b), 1);
    if (!e.gentle()) for (let i = 0; i < 16; i++) spray.push({ x: b.x, y: b.y, r: b.r, angle: (tau * i) / 16, t: 0 });
    tone(1100 - b.r * 2200, 0.115, 'sine', 0.09, -330);
    say('ぱちん！');
  }
  return {
    down(x, y, id) {
      const b = balls.findLast(
        (b) => b.id === null && Math.hypot(x - b.x * e.w, y - b.y * e.h) < Math.max(25, b.r * e.u),
      );
      if (b) pop(b);
      else add(x / e.w, y / e.h, 0.055, id);
    },
    move(x, y, id) {
      const b = balls.find((b) => b.id === id);
      if (b) {
        b.x = x / e.w;
        b.y = y / e.h;
      }
    },
    up(x, y, id) {
      const b = balls.find((b) => b.id === id);
      if (b) {
        b.id = null;
        say('ふわふわ');
        tone(400, 0.25, 'sine', 0.06, 185);
      }
    },
    voice(level) {
      add(0.2 + Math.random() * 0.6, 0.76, 0.07 + 0.16 * level);
    },
    draw(dt, t) {
      const { w, h, u } = e;
      e.scene(2);
      for (const b of balls) {
        if (b.id !== null) b.r = Math.min(0.31, b.r + dt * 0.14);
        else if (!e.gentle()) {
          b.x += dt * (0.019 * wind + 0.036 * Math.cos(t + b.phase));
          b.y -= dt * b.speed;
          if (b.x > 1.2) b.x = -0.15;
          if (b.x < -0.2) b.x = 1.15;
        }
        const x = b.x * w,
          y = b.y * h,
          r = u * b.r;
        const grad = c.createRadialGradient(x - r * 0.06, y - r * 0.08, r * 0.22, x, y, r);
        ['#f2ffff10', '#c7fbff42', '#ffd5f66a', '#bcfaffac', '#fffbefff'].forEach((v, i) =>
          grad.addColorStop([0, 0.65, 0.82, 0.96, 1][i], v),
        );
        disc(c, x, y, r, grad);
        for (let i = 0; i < 6; i++) {
          c.beginPath();
          c.arc(x, y, r * 0.93, i * 1.05 + 0.24, i * 1.05 + 1.05);
          c.strokeStyle = ['#f8baff', '#fff8a4', '#bcffdb', '#fcffff', '#bcecff', '#f3a5f8'][i];
          c.lineWidth = r * 0.033;
          c.stroke();
        }
        c.fillStyle = '#ffffffde';
        c.beginPath();
        c.ellipse(x - r * 0.52, y - r * 0.61, r * 0.24, r * 0.081, -0.64, 0, tau);
        c.fill();
        disc(c, x - r * 0.22, y - r * 0.76, r * 0.055, 'white');
      }
      balls = balls.filter((b) => b.y > -0.34);
      for (const p of spray) {
        p.t += dt * 2.5;
        const distance = u * (p.r + 0.07 * p.t);
        disc(
          c,
          p.x * w + distance * Math.cos(p.angle),
          p.y * h + distance * Math.sin(p.angle),
          Math.max(0, 1 - p.t) * 5,
          '#fffbea',
        );
      }
      spray = spray.filter((p) => p.t < 1);
      return spray.length > 0 || balls.some((b) => !e.gentle() || b.id !== null);
    },
  };
}

export function lights(e) {
  const { c, say } = e;
  let sparks = [],
    rockets = [],
    style = 0,
    cover = true;
  const palette = ['#ff9974', '#ffe899', '#85f6ee', '#ffb9eb', '#ffda64'];
  e.options(['まあるく', 'しだれ', 'にじ'], (i) => (style = i));
  function bloom(x, y, kind, initial = false) {
    const col = pick(palette),
      count = e.gentle() ? 22 : 76;
    for (let i = 0; i < count; i++) {
      const a = (tau * i) / count,
        r = kind === 1 ? 0.12 + Math.random() * 0.18 : (i % 3 === 0 ? 0.12 : 0.25) * (0.87 + Math.random() * 0.18);
      sparks.push({
        x,
        y,
        vx: Math.cos(a) * r,
        vy: Math.sin(a) * r,
        gravity: kind === 1 ? 0.215 : 0.09,
        color: kind === 2 ? palette[i % 5] : col,
        life: initial ? 0.42 : 0,
      });
    }
    if (sparks.length > 850) sparks.splice(0, sparks.length - 850);
    if (!initial && !e.gentle()) {
      tone(138, 0.45, 'sine', 0.09, -80);
      noise(0.38, 0.07, 620);
    }
  }
  function launch(x, y) {
    cover = false;
    const dest = clamp(y, 0.16, 0.72);
    if (e.gentle()) {
      bloom(x, dest, style);
      return;
    }
    if (rockets.length >= 8) return;
    rockets.push({ x, y: dest, t: 0, style });
    tone(470, 0.4, 'sine', 0.035, 465);
  }
  e.button('いっしょに', () => {
    [0.23, 0.5, 0.77].forEach((x, i) => launch(x, i === 1 ? 0.27 : 0.45));
    say('せーの、どーん！');
  });
  bloom(0.34, 0.36, 0, true);
  bloom(0.68, 0.51, 2, true);
  return {
    down(x, y) {
      launch(x / e.w, y / e.h);
    },
    voice() {
      launch(0.2 + Math.random() * 0.6, 0.25 + Math.random() * 0.3);
    },
    draw(dt) {
      const { w, h, u } = e;
      e.scene(3);
      for (const r of rockets) {
        r.t += dt * 1.7;
        if (r.t >= 1) {
          bloom(r.x, r.y, r.style);
          continue;
        }
        const x = (0.5 + (r.x - 0.5) * r.t) * w,
          y = (0.88 - (0.88 - r.y) * r.t * (2 - r.t)) * h;
        streak(c, x, y, x - (r.x - 0.5) * 0.04 * w, y + u * 0.05 * (1 - r.t), 2.5, '#ffba66');
        disc(c, x, y, 3.5, '#fff8d4');
      }
      rockets = rockets.filter((r) => r.t < 1);
      for (const s of sparks) {
        if (!cover) s.life += dt * 0.72;
        const k = e.gentle() ? 0.56 : s.life,
          scale = 1 - Math.exp(-3 * k);
        const x = s.x * w + s.vx * u * scale,
          y = s.y * h + (s.vy * scale + s.gravity * k * k) * u;
        const dx = s.vx * 3 * Math.exp(-3 * k),
          dy = s.vy * 3 * Math.exp(-3 * k) + 2 * k * s.gravity;
        c.globalAlpha = Math.max(0, 1 - s.life ** 2);
        streak(c, x, y, x - dx * u * 0.11, y - dy * u * 0.11, Math.max(1.6, u * 0.004), s.color);
        disc(c, x, y, Math.max(1.2, u * 0.003), '#fff3bd');
      }
      c.globalAlpha = 1;
      sparks = sparks.filter((p) => p.life < 1);
      return !cover && !!(rockets.length + sparks.length);
    },
  };
}

export function music(e) {
  const { c, sprite, say } = e;
  const scale = [262, 294, 330, 349, 392, 440, 494, 523],
    names = ['ド', 'レ', 'ミ', 'ファ', 'ソ', 'ラ', 'シ', 'ド'];
  const held = new Map(),
    hit = new Map(),
    timers = new Set();
  let bank = 0,
    history = [],
    playing = false;
  function stop() {
    for (const t of timers) clearTimeout(t);
    timers.clear();
    playing = false;
  }
  e.options(['もっきん', 'たいこ', 'すず', 'うたごえ'], (i) => {
    bank = i;
    hit.clear();
    held.clear();
    stop();
    say('さわって ならそう');
  });
  function note(b, i, replay = false) {
    const n = scale[i];
    if (b === 0) {
      tone(n, 0.47, 'sine', 0.17);
      tone(n * 3, 0.105, 'sine', 0.045);
      say(names[i]);
    }
    if (b === 1) {
      tone(172 - i * 25, 0.32, 'sine', 0.18, -65);
      noise(0.115, 0.07, 560 + i * 500);
      say(['とん', 'たん', 'どん'][i]);
    }
    if (b === 2) {
      [1, 1.5, 2.06].forEach((k) => tone(scale[i * 2] * k * 2, 0.55, 'sine', 0.048));
      say('りん ♪');
    }
    if (b === 3) {
      call(i + 4);
      say(e.labels[i + 4] + 'の こえ');
    }
    if (b === bank) hit.set(i, 0.26);
    if (!replay) {
      history.push({ b, i, t: performance.now() });
      history = history.slice(-16);
    }
    e.wake();
  }
  e.action('きいてみる', () => {
    stop();
    if (!history.length) {
      say('すきな おとを ならしてね');
      return;
    }
    playing = true;
    let t = 0;
    history.forEach(({ b, i, t: at }, k) => {
      if (k) t += clamp(at - history[k - 1].t, 80, 850);
      timers.add(
        setTimeout(() => {
          bank = b;
          markBank();
          note(b, i, true);
          if (k === history.length - 1) playing = false;
        }, t),
      );
    });
  });
  function markBank() {
    [...e.tools.children].forEach((b, i) => b.setAttribute('aria-pressed', String(i === bank)));
  }
  function touch(x, y, id) {
    if (playing) stop();
    const count = [8, 3, 4, 4][bank],
      i = clamp(Math.floor((x / e.w) * count), 0, count - 1);
    if (held.get(id) !== i) {
      held.set(id, i);
      note(bank, i);
    }
  }
  return {
    down: touch,
    move: touch,
    up(x, y, id) {
      held.delete(id);
    },
    close: stop,
    draw(dt) {
      const { w, h, u } = e;
      e.scene(bank === 3 ? 1 : 2);
      for (let i = 0; i < [8, 3, 4, 4][bank]; i++) {
        const age = Math.max(0, (hit.get(i) || 0) - dt);
        if (age) hit.set(i, age);
        else hit.delete(i);
        const rise = e.gentle() ? 0 : Math.sin((age / 0.26) * Math.PI) * u * 0.06;
        c.save();
        if (bank === 0) {
          const bar = w / 8,
            hh = (0.68 - 0.048 * i) * h,
            x = bar * (i + 0.5),
            y = h * 0.56 - hh / 2 - rise * 0.44;
          c.shadowColor = '#10314e66';
          c.shadowOffsetY = 5;
          c.fillStyle = [...colors, '#df6023'][i];
          c.beginPath();
          c.roundRect(x - bar * 0.44, y, bar * 0.88, hh, Math.min(bar * 0.25, 20));
          c.fill();
          c.shadowOffsetY = 0;
          for (let j = 1; j < 10; j++)
            streak(
              c,
              x - bar * 0.39 + j * bar * 0.073,
              y + 12,
              x - bar * 0.39 + j * bar * 0.073,
              y + hh - 12,
              1.5,
              '#ffffff1c',
            );
          disc(c, x, y + hh * 0.14, bar * 0.058, '#fff4c6');
          disc(c, x, y + hh * 0.86, bar * 0.058, '#fff4c6');
          c.font = '900 ' + Math.min(bar * 0.4, h * 0.112) + 'px "Zen Maru Gothic"';
          c.textAlign = 'center';
          c.fillStyle = 'white';
          c.fillText(names[i], x, y + hh * 0.53);
          if (age) {
            c.strokeStyle = 'white';
            c.lineWidth = 5;
            c.stroke();
          }
        } else {
          const count = bank === 1 ? 3 : 4,
            x = (w / count) * (i + 0.5),
            size = Math.min((w / count) * 0.91, u * 0.55) * (bank === 3 ? 1 : 0.72 + 0.09 * i);
          const y = h * (0.52 + 0.09 * (i % 2)) - rise;
          if (age) disc(c, x, y, size * 0.55, '#fffac6cc');
          sprite(bank === 1 ? 12 : bank === 2 ? 13 : i + 4, x, y, size);
        }
        c.restore();
      }
      return hit.size > 0;
    },
  };
}

// 紙面は固定解像度で記録し、縦横を変えた時にも描いた線を保つ。
export function paint(e) {
  const { c, actors: art, tools, say } = e;
  const sheet = document.createElement('canvas'),
    pen = sheet.getContext('2d');
  const active = new Map(),
    undo = [];
  let color = colors[0],
    tool = 0,
    hue = 0,
    stamp = 4,
    prepared = false,
    stencil = null,
    page = 0;
  function setup() {
    if (prepared) return;
    const k = 1280 / Math.max(e.w, e.h);
    sheet.width = Math.round(k * e.w);
    sheet.height = Math.round(k * e.h);
    pen.fillStyle = '#fffdf3';
    pen.fillRect(0, 0, sheet.width, sheet.height);
    prepared = true;
  }
  function area() {
    const k = Math.min(e.w / sheet.width, e.h / sheet.height);
    return { k, x: (e.w - sheet.width * k) / 2, y: (e.h - sheet.height * k) / 2 };
  }
  function saveStep() {
    undo.push({ pixels: pen.getImageData(0, 0, sheet.width, sheet.height), stencil });
    if (undo.length > 9) undo.shift();
  }
  const row = document.createElement('div');
  row.className = 'paintbox';
  tools.append(row);
  const swatches = colors.map((v, i) => {
    const b = e.button(
      '',
      () => {
        color = v;
        mark(tool > 0 && tool !== 3 ? 0 : tool);
        if (tool !== 3) tool = 0;
        markColor();
      },
      row,
    );
    b.style.background = v;
    b.className = 'pigment';
    b.setAttribute('aria-label', ['あか', 'きいろ', 'みどり', 'あお', 'むらさき', 'ももいろ', 'くろ'][i]);
    return b;
  });
  function markColor() {
    swatches.forEach((b, i) => b.setAttribute('aria-pressed', String(color === colors[i])));
  }
  markColor();
  // 水ぬりえ。下絵と同じ場所にだけ、元の絵の具の色が戻る。
  function coloring() {
    if (!art.naturalWidth) return false;
    saveStep();
    const { width: w, height: h } = sheet;
    const sz = art.naturalWidth / 4,
      n = [9, 15, 4, 5, 0, 7][page++ % 6],
      side = Math.min(w, h) * 0.9;
    pen.fillStyle = '#fffdf3';
    pen.fillRect(0, 0, w, h);
    pen.drawImage(
      art,
      (n % 4) * sz + 1,
      Math.floor(n / 4) * sz + 1,
      sz - 2,
      sz - 2,
      (w - side) / 2,
      (h - side) / 2,
      side,
      side,
    );
    stencil = pen.createPattern(sheet, 'no-repeat');
    const image = pen.getImageData(0, 0, w, h),
      d = image.data;
    for (let i = 0; i < d.length; i += 4) {
      const light = 102 + 0.6 * (d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11);
      d[i] = light;
      d[i + 1] = light - 2;
      d[i + 2] = light - 12;
    }
    pen.putImageData(image, 0, 0);
    return true;
  }
  const mark = e.options(['くれよん', 'にじ', 'スタンプ', 'まんげきょう', 'けす', 'きらきら', 'ぬりえ'], (i) => {
    if (i === 6 && !coloring()) {
      mark(tool);
      say('ちょっと まってね');
      return;
    }
    tool = i;
    say(tool === 6 ? 'なぞると いろが でるよ' : '');
  });
  e.action('もどす', () => {
    const step = undo.pop();
    if (!step) return;
    if (step.stencil !== stencil) {
      tool = step.stencil ? 6 : 0;
      mark(tool);
    }
    stencil = step.stencil;
    pen.putImageData(step.pixels, 0, 0);
    say('');
  });
  e.action('ほぞん', () => {
    const a = document.createElement('a');
    a.download = 'にじいろのおえかき.png';
    a.href = sheet.toDataURL();
    a.click();
  });
  function stroke(x, y, id, first) {
    const a = area(),
      pos = [(x - a.x) / a.k, (y - a.y) / a.k],
      old = active.get(id) || pos;
    if (first && (pos[0] < 0 || pos[1] < 0 || pos[0] > sheet.width || pos[1] > sheet.height)) return;
    if (first) {
      saveStep();
      say('');
      tone(340 + pos[1] * 0.15, 0.08, 'sine', 0.04);
    } else if (!active.has(id)) return;
    if (tool === 6) {
      streak(pen, ...old, ...pos, Math.min(sheet.width, sheet.height) * 0.22, stencil);
      active.set(id, pos);
      return;
    }
    if (tool === 5) {
      if (first || Math.hypot(pos[0] - old[0], pos[1] - old[1]) > 22) {
        const [px, py] = pos,
          r = 10 + Math.random() * 19;
        pen.save();
        pen.translate(px, py);
        pen.rotate(Math.random() * 0.8 - 0.4);
        pen.fillStyle = pick(['#f5b72c', '#f47f8b', '#6b91cc', '#a65eb8']);
        pen.beginPath();
        for (let i = 0; i < 8; i++) {
          const len = i % 2 ? r * 0.31 : r;
          pen.lineTo(Math.cos((tau * i) / 8) * len, Math.sin((tau * i) / 8) * len);
        }
        pen.fill();
        disc(pen, 0, 0, r * 0.15, 'white');
        pen.restore();
        active.set(id, pos);
      }
      return;
    }
    if (tool === 2) {
      if (first || Math.hypot(pos[0] - old[0], pos[1] - old[1]) > 118) {
        const img = art,
          sz = img.naturalWidth / 4;
        if (!sz) return;
        const n = stamp++;
        if (stamp > 11) stamp = 4;
        pen.drawImage(
          img,
          (n % 4) * sz + 1,
          Math.floor(n / 4) * sz + 1,
          sz - 2,
          sz - 2,
          pos[0] - 71,
          pos[1] - 71,
          142,
          142,
        );
        active.set(id, pos);
      }
      return;
    }
    const ink = tool === 4 ? '#fffdf3' : tool === 1 ? 'hsl(' + (hue += 4) + ' 76% 48%)' : color;
    for (let a = 0; a < (tool === 3 ? 8 : 1); a++) {
      pen.save();
      pen.translate(sheet.width / 2, sheet.height / 2);
      pen.rotate((Math.floor(a / 2) * tau) / 4);
      if (a % 2) pen.scale(-1, 1);
      pen.translate(-sheet.width / 2, -sheet.height / 2);
      streak(pen, ...old, ...pos, tool === 4 ? 70 : tool === 3 ? 11 : 21, ink);
      if (tool !== 4)
        for (let j = 0; j < 14; j++) {
          const t = Math.random();
          disc(
            pen,
            old[0] + (pos[0] - old[0]) * t + Math.random() * 16 - 8,
            old[1] + (pos[1] - old[1]) * t + Math.random() * 16 - 8,
            1.3,
            '#fffcde70',
          );
        }
      pen.restore();
    }
    active.set(id, pos);
  }

  return {
    resize: setup,
    down(x, y, id) {
      stroke(x, y, id, true);
    },
    move(x, y, id) {
      stroke(x, y, id, false);
    },
    up(x, y, id) {
      active.delete(id);
    },
    draw() {
      setup();
      const { x, y, k } = area();
      c.fillStyle = '#f0dbb3';
      c.fillRect(0, 0, e.w, e.h);
      c.drawImage(sheet, x, y, sheet.width * k, sheet.height * k);
    },
  };
}
