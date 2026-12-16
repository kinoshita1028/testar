// 小さな手作りの人形と風景。どの倍率でも同じ比率で描く。
export const tau = Math.PI * 2,
  sin = Math.sin,
  cos = Math.cos;
export const ink = '#473040',
  milk = '#fff6da',
  red = '#ed5258',
  gold = '#ffbf33',
  mint = '#32b895',
  blue = '#4685ce';
export const palette = [red, '#ff8b46', gold, '#80c766', mint, '#4cbce8', blue, '#9271d1', '#f480aa'];
export function group(c, x, y, size, angle, paint) {
  c.save();
  c.translate(x, y);
  c.rotate(angle);
  c.scale(size, size);
  paint();
  c.restore();
}
export function dot(c, x, y, r, color, h = r) {
  c.beginPath();
  c.ellipse(x, y, Math.max(0, r), Math.max(0, h), 0, 0, tau);
  c.fillStyle = color;
  c.fill();
}
export function box(c, x, y, w, h, r, color) {
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fillStyle = color;
  c.fill();
}
export function line(c, color, width, ...points) {
  c.beginPath();
  c.moveTo(points[0], points[1]);
  for (let i = 2; i < points.length; i += 2) c.lineTo(points[i], points[i + 1]);
  c.lineWidth = width;
  c.strokeStyle = color;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.stroke();
}
export function wash(c, y, h, ...colors) {
  const g = c.createLinearGradient(0, y, 0, y + h);
  colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
  return g;
}
export function bead(c, x, y, r, color, h = r) {
  dot(c, x, y, r, color, h);
  const g = c.createRadialGradient(x - r * 0.32, y - h * 0.5, 0, x, y, Math.max(r, h) * 1.1);
  g.addColorStop(0, '#fff9cf55');
  g.addColorStop(0.66, '#fff9cf04');
  g.addColorStop(1, '#561a4135');
  dot(c, x, y, r, g, h);
}
export function star(c, x, y, r, color = gold, a = 0) {
  group(c, x, y, r, a, () => {
    c.beginPath();
    for (let i = 0; i < 10; i++) {
      const t = (i * tau) / 10,
        d = i % 2 ? 0.54 : 1;
      c.lineTo(sin(t) * d, -cos(t) * d);
    }
    c.closePath();
    c.fillStyle = color;
    c.fill();
    c.lineJoin = 'round';
    c.lineWidth = 0.19;
    c.strokeStyle = color;
    c.stroke();
  });
}
export function face(c, blink = false, x = 0, y = 0) {
  for (const s of [-1, 1]) {
    dot(c, x + 31 * s, y + 9, 8, '#f9817d9e', 5);
    if (blink) line(c, ink, 3, x + s * 13, y, x + s * 18, y - 3, x + s * 23, y);
    else {
      dot(c, x + 19 * s, y, 4.4, ink, 5.8);
      dot(c, x + 19 * s - 1, y - 2, 1.5, '#fff');
    }
  }
  c.beginPath();
  c.arc(x, y + 4, 6, 0.3, Math.PI - 0.3);
  c.lineCap = 'round';
  c.lineWidth = 2.8;
  c.strokeStyle = ink;
  c.stroke();
}
export function pal(c, x, y, size, id = 0, move = 0, blink = false, hide = false) {
  const type = id % 6,
    color = ['#ffcd54', '#fff5e3', '#b88158', '#f78d3e', '#abb0c8', '#99cf6b'][type];
  group(c, x, y, size / 100, move * 0.11, () => {
    for (const s of [-1, 1]) {
      group(c, 25 * s, -28, 1, s * (0.28 + move * 0.1), () => {
        if (type === 1) {
          bead(c, 0, -14, 13, color, 31);
          dot(c, 0, -14, 6, '#f6b3ab', 22);
        }
        if (type === 2 || type === 4) {
          bead(c, 4 * s, -2, type === 2 ? 17 : 24, color, type === 2 ? 17 : 31);
          dot(c, 4 * s, -2, type === 2 ? 10 : 16, type === 2 ? '#88533d' : '#f2b0ac', type === 2 ? 10 : 22);
        }
        if (type === 3) {
          line(c, color, 16, -10 * s, 2, 0, -19, 8 * s, 3);
          line(c, '#b24c37', 6, -4 * s, -1, 0, -12, 4 * s, -1);
        }
        if (type === 5) bead(c, 0, -7, 15, color);
      });
      bead(c, 18 * s, 44, 14, type === 0 ? '#f49638' : color, 8);
    }
    if (type === 0) {
      line(c, '#f4a03b', 6, 0, -32, 4, -50, 13, -50);
      line(c, gold, 5, -1, -39, -7, -48);
    }
    bead(c, 0, 20, 34, color, 29);
    dot(c, 0, 30, 21, milk, 15);
    bead(c, 0, -6, 46, color, 40);
    if (type === 3) for (const s of [-1, 1]) dot(c, s * 19, 10, 22, milk, 16);
    if (type === 2) dot(c, 0, 9, 18, '#ffdab1', 15);
    if (type === 4) {
      box(c, -8, -1, 16, 32, 8, '#868fb6');
      line(c, '#c3cbe1', 2, -4, 19, 5, 19);
    }
    face(c, blink, 0, -5);
    if (type === 2 || type === 3) dot(c, 0, 3, 6, ink, 4);
    if (type === 0) bead(c, 0, 4, 10, '#f38a28', 6);
    for (const s of [-1, 1]) {
      const ax = hide ? 19 : 33,
        ay = hide ? -6 : 18 - s * move * 14;
      line(c, color, 15, s * 27, 20, s * ax, ay);
      bead(c, s * ax, ay, hide ? 15 : 10, color, hide ? 17 : 12);
    }
    if (type === 1) {
      dot(c, 26, -35, 10, red, 7);
      dot(c, 11, -40, 10, red, 7);
      dot(c, 18, -37, 6, gold);
    }
  });
}
export function flower(c, x, y, r, col) {
  for (let i = 0; i < 5; i++)
    dot(c, x + sin((i * tau) / 5) * r * 0.6, y + cos((i * tau) / 5) * r * 0.6, r * 0.46, col);
  dot(c, x, y, r * 0.4, gold);
}
export function tree(c, x, y, r) {
  box(c, x - r * 0.15, y - r * 1.6, r * 0.3, r * 1.65, r * 0.13, '#ab6850');
  bead(c, x, y - r * 1.75, r, '#43ac88', r * 1.25);
  bead(c, x - r * 0.32, y - r * 2.13, r * 0.67, '#82c85b');
  for (let i = 0; i < 4; i++)
    dot(c, x + sin(i * 4) * r * 0.57, y - (1.4 + i * 0.27) * r, r * 0.13, i % 2 ? red : gold);
}
export function house(c, x, y, r, lit = false) {
  group(c, x, y, r / 100, 0, () => {
    box(c, -43, -58, 86, 58, 6, lit ? '#594e86' : '#ffebc3');
    box(c, 20, -92, 13, 37, 2, '#925049');
    line(c, lit ? '#352c5f' : red, 13, -48, -56, 0, -92, 48, -56);
    line(c, lit ? '#352c5f' : red, 20, -26, -62, 0, -79, 26, -62, -26, -62);
    for (const s of [-1, 1]) box(c, 28 * s - 8, -43, 16, 19, 3, lit ? '#ffda76' : '#89c9df');
    box(c, -10, -30, 20, 30, [9, 9, 0, 0], '#ac6352');
    dot(c, 5, -13, 2, gold);
  });
}
// 風景はリサイズと時刻変更のときだけ再描画。
export function landscape(c, w, h, mode = 0) {
  const night = mode === 2,
    r = Math.min(w, h),
    colors = [
      ['#7dcfff', '#d3f6fc', '#fffbd7'],
      ['#b497e2', '#ffab8f', '#ffe18d'],
      ['#171640', '#40367f', '#d57aac'],
      ['#82b0dc', '#def4ff', '#fff'],
      ['#f7b1c2', '#ffe4c8', '#fff7d0'],
    ][mode];
  c.fillStyle = wash(c, 0, h * 0.76, ...colors);
  c.fillRect(0, 0, w, h);
  if (night || mode === 3)
    for (let i = 0; i < 72; i++)
      dot(c, w * ((i * 0.618) % 1), h * (0.36 + 0.33 * sin(i * 27)), r * (0.001 + 0.003 * (1 + sin(i))), milk);
  const sx = w * 0.8,
    sy = h * 0.19;
  group(c, sx, sy, (r * 0.098) / 50, 0, () => {
    if (!night)
      for (let i = 0; i < 12; i++)
        line(
          c,
          '#fff0a3',
          6,
          sin((i * tau) / 12) * 55,
          cos((i * tau) / 12) * 55,
          sin((i * tau) / 12) * 65,
          cos((i * tau) / 12) * 65,
        );
    bead(c, 0, 0, 46, night ? milk : '#ffda62');
    face(c);
  });
  for (let i = 0; i < 5; i++)
    group(c, w * (0.08 + i * 0.215), h * (0.2 + 0.12 * sin(7 * i + 3)), r / 530, 0, () => {
      c.globalAlpha = night ? 0.14 : 0.75;
      box(c, -58, -2, 116, 24, 12, '#fff');
      dot(c, -13, 0, 28, '#fff');
      dot(c, 19, 0, 20, '#fff');
    });
  const hills = night
    ? ['#535291', '#453d7d', '#302953']
    : mode === 3
      ? ['#c2e0f3', '#c9ebfd', '#e9f8ff']
      : ['#88caba', '#8fcd85', '#b9dd6c'];
  for (let i = 0; i < 3; i++) {
    c.beginPath();
    c.moveTo(0, h);
    for (let x = 0; x <= w + 4; x += 4)
      c.lineTo(x, h * (0.49 + i * 0.138 + 0.065 * sin((8 * x) / w + i * 4) + 0.028 * cos((17 * x) / w + i)));
    c.lineTo(w, h);
    c.fillStyle = hills[i];
    c.fill();
    if (i === 1)
      for (let j = 0; j < 8; j++) {
        const x = (w * (j + 0.4)) / 8,
          y = h * (0.63 + 0.065 * sin((8 * x) / w + 4) + 0.028 * cos((17 * x) / w + 1));
        if (j % 3 === 1 || night) house(c, x, y, r * 0.1, night);
        else tree(c, x, y, r * (0.03 + 0.015 * (j % 2)));
      }
  }
  for (let i = 0; i < 42; i++)
    flower(
      c,
      w * ((i * 0.618) % 1),
      h * (0.9 + 0.087 * sin(i * 23)),
      r * (0.005 + 0.008 * (1 + sin(i * 0.5))),
      night ? '#8e7ac3' : i % 2 ? milk : '#ff9f9d',
    );
}
