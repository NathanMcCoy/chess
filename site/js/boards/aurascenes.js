// Scenes: once in a while an aura move cuts away from the board to a little film of its own (after a short the
// site's owner likes; aura.js's rare() keeps each to once a game). aurafx.js runs them, over the board and with
// the camera's moves, the page's shaking and the sounds going on behind.
//
// A scene is (o, s, e): o draws in squares, 0 to 8 across the whole picture; s is the seconds since the start; e is
// { piece, color, bits, slow, hot, core, art(type, color, rgb) }. art gives a piece's picture (or, with rgb, its
// outline filled with that colour), or null while it loads. Cuts fall on a gold move's blows (0.75 and 1.45 s).
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const ease = p => 1 - (1 - clamp(p)) ** 3;
const mix = (a, b, p) => a + (b - a) * p;
const TAU = Math.PI * 2;
const other = c => (c === 'w' ? 'b' : 'w');

const put = (o, img, x, y, size) => { if (img) o.drawImage(img, x - size / 2, y - size / 2, size, size); };
function glow(o, x, y, r, rgb, a) {
  if (a <= 0 || r <= 0) return;
  const g = o.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, `rgba(${rgb},${a})`); g.addColorStop(1, `rgba(${rgb},0)`);
  o.fillStyle = g;
  o.fillRect(x - r, y - r, r * 2, r * 2);
}
function line(o, points, color, wide) {
  o.strokeStyle = color; o.lineWidth = wide; o.lineCap = o.lineJoin = 'round';
  o.beginPath(); points.forEach(([x, y], i) => (i ? o.lineTo(x, y) : o.moveTo(x, y))); o.stroke();
}

// The stare-down: a rook or queen stops right in front of the other side's. Each gets its close-up in the dust of an
// old western, then their eyes, one above the other
const WORLD = { rival: '255,58,36', mover: '255,186,74' };
// One of them, standing at (0, 0), one square tall: hat, glare, a straw in its teeth
function gunslinger(o, e, color, rgb, s) {
  const queen = e.piece === 'q', y = queen ? 0.17 : 0.02, ink = color === 'w' ? '#2a1708' : '#f3e4d2', wide = queen ? 0.11 : 0.085;
  put(o, e.art(e.piece, color, rgb), 0, 0, 1.06);   // lit from behind
  put(o, e.art(e.piece, color), 0, 0, 1);
  const squint = 0.5 + 0.12 * Math.sin(s * 3);
  for (const side of [-1, 1]) {
    o.save();
    o.beginPath(); o.rect(side * wide - 0.08, y - 0.045 * squint, 0.16, 0.12); o.clip();   // the lid comes half way down
    o.fillStyle = '#fffaf0'; o.beginPath(); o.ellipse(side * wide, y + 0.01, 0.062, 0.055, 0, 0, TAU); o.fill();
    o.fillStyle = `rgb(${rgb})`; o.beginPath(); o.arc(side * wide, y + 0.008, 0.032, 0, TAU); o.fill();
    o.fillStyle = '#140a04'; o.beginPath(); o.arc(side * wide, y + 0.008, 0.016, 0, TAU); o.fill();
    o.restore();
    line(o, [[side * (wide - 0.06), y - 0.015], [side * (wide + 0.065), y - 0.07]], ink, 0.026);   // brows
  }
  const mouth = y + 0.115;
  line(o, [[-0.06, mouth + 0.012], [0, mouth], [0.06, mouth + 0.012]], ink, 0.016);
  line(o, [[0.04, mouth + 0.005], [0.17, mouth + 0.035 + 0.012 * Math.sin(s * 7)]], '#d9b25a', 0.014);
  if (queen) return;   // (she has her crown)
  o.fillStyle = color === 'w' ? '#e9d7b4' : '#1a1210'; o.strokeStyle = color === 'w' ? '#5a3a18' : `rgb(${rgb})`; o.lineWidth = 0.014; o.lineJoin = 'round';
  o.beginPath(); o.moveTo(-0.2, -0.27); o.quadraticCurveTo(-0.17, -0.56, -0.07, -0.53); o.quadraticCurveTo(0, -0.47, 0.07, -0.53); o.quadraticCurveTo(0.17, -0.56, 0.2, -0.27); o.closePath(); o.fill(); o.stroke();
  o.beginPath(); o.moveTo(-0.43, -0.33); o.quadraticCurveTo(0, -0.14, 0.43, -0.33); o.quadraticCurveTo(0.3, -0.19, 0, -0.18); o.quadraticCurveTo(-0.3, -0.19, -0.43, -0.33); o.closePath(); o.fill(); o.stroke();
}
// Where it stands: a burning sky, dust, the board as far as the eye can see
function desert(o, e, rgb, s, drift) {
  const level = 5.35;
  const sky = o.createLinearGradient(0, 0, 0, level);
  sky.addColorStop(0, 'rgb(14,4,4)'); sky.addColorStop(1, `rgba(${rgb},1)`);
  o.fillStyle = 'rgb(14,4,4)'; o.fillRect(-4, -4, 16, 16);
  o.fillStyle = sky; o.fillRect(-4, 0, 16, level);
  glow(o, 4 - drift, level - 0.4, 3.4, '255,240,200', 0.7);   // the sun, low behind it
  for (const [i, [bx, by, bz]] of e.bits.slice(0, e.slow ? 6 : 14).entries()) glow(o, ((bx * 14 + s * (0.3 + bz)) % 14) - 3, by * 4, 1 + bz * 1.8, i % 2 ? '18,5,4' : rgb, 0.5);
  for (let row = 0; row < 7; row++) {
    const y1 = level + 0.09 * (1.75 ** row - 1), y2 = level + 0.09 * (1.75 ** (row + 1) - 1), w1 = 0.5 + (y1 - level) * 0.9, w2 = 0.5 + (y2 - level) * 0.9;
    for (let col = -12; col < 12; col++) {
      o.fillStyle = (row + col) & 1 ? `rgba(${rgb},0.85)` : 'rgb(30,12,8)';
      o.beginPath(); o.moveTo(4 - drift + col * w1, y1); o.lineTo(4 - drift + (col + 1) * w1 + 0.01, y1); o.lineTo(4 - drift + (col + 1) * w2 + 0.01, y2 + 0.01); o.lineTo(4 - drift + col * w2, y2 + 0.01); o.closePath(); o.fill();
    }
  }
}
function tumbleweed(o, e, x, y, r, turn) {
  o.save();
  o.translate(x, y - Math.abs(Math.sin(turn * 0.9)) * 0.5); o.rotate(turn);
  o.lineWidth = 0.035; o.lineCap = 'round';
  for (let i = 0; i < (e.slow ? 14 : 30); i++) {
    const [a, b, c] = e.bits[90 + i];
    o.strokeStyle = i % 3 ? 'rgba(150,92,38,0.95)' : 'rgba(232,178,98,0.95)';
    o.beginPath(); o.ellipse((a - 0.5) * r * 0.5, (b - 0.5) * r * 0.5, r * (0.45 + c * 0.45), r * (0.25 + a * 0.5), b * TAU, a * TAU, a * TAU + 3.6); o.stroke();
  }
  o.restore();
}
function bars(o, p) {   // the picture goes wide
  o.fillStyle = '#000';
  o.fillRect(-1, -1, 10, 1 + 0.85 * p); o.fillRect(-1, 8 - 0.85 * p, 10, 2);
}
function standoff(o, s, e) {
  const them = other(e.color);
  o.globalAlpha = clamp((s - 0.12) / 0.1) * clamp((2.62 - s) / 0.24);
  if (o.globalAlpha <= 0) return;
  if (s < 1.45) {
    // First the one that was there: from right up close, back; then, a whip round, the one that came
    const first = s < 0.75, t = first ? (s - 0.12) / 0.63 : (s - 0.75) / 0.7, p = ease(t * 1.3), rgb = first ? WORLD.rival : WORLD.mover;
    const whip = first ? ease((s - 0.68) / 0.07) * -9 : (1 - ease((s - 0.75) / 0.14)) * 9, size = first ? mix(11, 4.6, p) : mix(3.2, 5.2, ease(t));
    o.save();
    o.translate(4, 4); o.rotate(first ? mix(0.5, 0.07, p) : mix(-0.09, 0.05, t)); o.scale(1.15, 1.15); o.translate(-4, -4);
    desert(o, e, rgb, s, whip * 0.5);
    tumbleweed(o, e, first ? 9 - t * 7 : -1 + t * 7, 5.6, 0.55, (first ? -1 : 1) * t * 9);
    o.save();
    o.translate(4 + whip, first ? mix(3.6, 4, p) : 4); o.scale(size, size);
    gunslinger(o, e, first ? them : e.color, rgb, s);
    o.restore();
    tumbleweed(o, e, first ? -3 + t * 13 : 11 - t * 13, 6.9, 1.05, (first ? 1 : -1) * t * 8);   // and one right past the camera
    for (const [bx, by, bz] of e.bits.slice(40, e.slow ? 60 : 110)) { o.fillStyle = `rgba(255,235,200,${0.25 + bz * 0.5})`; o.beginPath(); o.arc(((bx * 12 + s * (2 + bz * 5)) % 12) - 2, by * 8, 0.015 + bz * 0.035, 0, TAU); o.fill(); }
    o.restore();
    bars(o, clamp((s - 0.12) / 0.25));
    return;
  }
  // Eye to eye: closer, and closer
  const t = s - 1.45, near = 8.6 + 4.2 * clamp(t / 0.95) ** 2, eyes = e.piece === 'q' ? 0.17 : 0.02, slide = 5 * (1 - ease(t / 0.16)), cut = x => 4 + (4 - x) * 0.12;
  for (const upper of [true, false]) {
    const rgb = upper ? WORLD.rival : WORLD.mover;
    o.save();
    o.beginPath(); o.moveTo(-1, upper ? -1 : 9); o.lineTo(9, upper ? -1 : 9); o.lineTo(9, cut(9)); o.lineTo(-1, cut(-1)); o.closePath(); o.clip();
    o.fillStyle = 'rgb(12,4,4)'; o.fillRect(-1, -1, 10, 10);
    glow(o, 4, upper ? 2 : 6, 6, rgb, 0.95);
    o.translate(4 + (upper ? -slide : slide) + Math.sin(s * 31) * 0.02, (upper ? 2.35 : 5.75) - eyes * near); o.scale(near, near);
    gunslinger(o, e, upper ? them : e.color, rgb, s);
    o.restore();
  }
  const flare = 0.5 + 0.5 * clamp(t / 0.9);
  line(o, [[-1, cut(-1)], [9, cut(9)]], '#000', 0.34);
  line(o, [[-1, cut(-1)], [9, cut(9)]], `rgba(${e.core},${flare})`, 0.05 + 0.05 * flare);
  const at = 9 - 10 * clamp((t - 0.35) / 0.45);   // a glint runs down the line between them
  if (at > -1 && at < 9) glow(o, at, cut(at), 1.3, '255,255,255', 0.9);
  bars(o, 1);
}

// The coronation: the pawn alone in the dark; then a queen, vast, its light in her hands, turning through everything
// it may now be: a knight's moves, a bishop's, a rook's, all of them
function hand(o, x, y, size, side, curl, rgb) {
  o.save();
  o.translate(x, y); o.scale(side * size, size); o.rotate(-0.15 + curl * 0.2);
  // Palm up, the fingers curling over towards the middle
  const fingers = [[0.1, -0.02, -1.25], [0.2, 0.06, -1.0], [0.27, 0.15, -0.75], [0.3, 0.25, -0.5]].map(([fx, fy, a]) => {
    const bend = a - curl * 0.55, mx = fx + Math.cos(a) * 0.26, my = fy + Math.sin(a) * 0.26;
    return [[fx, fy], [mx, my], [mx + Math.cos(bend - 0.7) * 0.2, my + Math.sin(bend - 0.7) * 0.2]];
  });
  const thumb = [[-0.05, 0.12], [-0.12, -0.1], [-0.06 - curl * 0.06, -0.3]], wrist = [[0, 0.22], [-0.45, 0.75]];
  for (const [color, more] of [[`rgba(${rgb},0.35)`, 0.13], ['#2c2015', 0.045], ['#fffaf0', 0]]) {
    line(o, wrist, color, 0.24 + more);
    o.fillStyle = color; o.beginPath(); o.ellipse(0.1, 0.16, 0.24 + more / 2, 0.2 + more / 2, 0.5, 0, TAU); o.fill();
    for (const f of fingers) line(o, f, color, 0.085 + more);
    line(o, thumb, color, 0.1 + more);
  }
  o.restore();
}
function arrow(o, points, rgb, core, a) {
  const [x2, y2] = points.at(-1), [x1, y1] = points.at(-2), w = Math.atan2(y2 - y1, x2 - x1), head = 0.34;
  const tip = [[-0.75, -2.35], [0, 0], [-0.75, 2.35]].map(([, t]) => [x2 + Math.cos(w + t) * head, y2 + Math.sin(w + t) * head]);
  for (const [color, wide] of [[`rgba(${rgb},${0.35 * a})`, 0.42], [`rgba(${rgb},${a})`, 0.2], [`rgba(${core},${a})`, 0.09]]) { line(o, points, color, wide); line(o, [tip[0], [x2, y2], tip[2]], color, wide); }
}
const SHAPES = [['n', 0.75], ['b', 0.95], ['r', 1.2], ['q', 1.45]];
function ascend(o, s, e) {
  const all = clamp((s - 0.1) / 0.15) * clamp((2.64 - s) / 0.2), x = 4, y = 4.35;
  o.globalAlpha = all;
  if (all <= 0) return;
  o.fillStyle = 'rgb(5,4,7)'; o.fillRect(-1, -1, 10, 10);
  if (s < 0.75) {
    const p = clamp((s - 0.15) / 0.6), shake = p * p * 0.07;
    glow(o, x, y, 1.2 + 2.6 * ease(p), e.core, 0.4 + 0.5 * p);
    for (const [bx, by, bz] of e.bits.slice(0, e.slow ? 30 : 90)) {   // light drawn in to it
      const q = (by + s * (0.9 + bz)) % 1, far = (1 - q) * 5, at = bx * TAU;
      o.fillStyle = `rgba(${bz > 0.5 ? e.hot : e.core},${q * p})`; o.beginPath(); o.arc(x + Math.cos(at) * far, y + Math.sin(at) * far, 0.02 + bz * 0.045, 0, TAU); o.fill();
    }
    put(o, e.art('p', e.color, e.core), x + Math.sin(s * 70) * shake, y, 1.95 + 0.3 * p);
    put(o, e.art('p', e.color), x + Math.sin(s * 70) * shake, y, 1.8 + 0.3 * p);
    return;
  }
  const t = s - 0.75, up = ease(t / 0.35), full = ease((s - 1.45) / 0.2), beat = Math.exp(-7 * (s < 1.45 ? t : s - 1.45));
  // Her light, turning behind her
  glow(o, x, 3.6, 6.5, e.hot, 0.55 + 0.35 * full);
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU + s * 0.35, w = i % 2 ? 0.05 : 0.1, far = 8;
    o.fillStyle = `rgba(${e.core},${(0.1 + 0.14 * full) * up})`;
    o.beginPath(); o.moveTo(x, 3.6); o.lineTo(x + Math.cos(a - w) * far, 3.6 + Math.sin(a - w) * far); o.lineTo(x + Math.cos(a + w) * far, 3.6 + Math.sin(a + w) * far); o.closePath(); o.fill();
  }
  const size = (5.6 + 0.5 * full + 0.25 * beat) * (0.55 + 0.45 * up), high = 2.85 + (1 - up) * 2.5;
  put(o, e.art('q', e.color, e.core), x, high, size * 1.05);
  put(o, e.art('q', e.color), x, high, size);
  glow(o, x, y + 0.35, 2.3 + 0.5 * beat, e.core, 0.75);
  // What it may be: each shape with the ways it goes
  const now = SHAPES.findLastIndex(([, when]) => s >= when), [type, since] = SHAPES[Math.max(0, now)] || SHAPES[0];
  const grow = ease((s - since) / 0.12), from = 0.72, to = from + (type === 'q' ? 1.25 : 0.95) * grow, cy = y + 0.35, turn = (type === 'q' ? 0.3 : 0.12) * Math.sin(s * 4);
  const out = (a, r) => [x + Math.cos(a) * r, cy + Math.sin(a) * r];
  for (let i = 0; i < (type === 'q' ? 8 : 4); i++) {
    const a = (i / (type === 'q' ? 8 : 4)) * TAU + (type === 'b' ? TAU / 8 : 0) + turn;
    if (type === 'n') { const c = out(a, to), k = a + TAU / 4; arrow(o, [out(a, from), c, [c[0] + Math.cos(k) * 0.7 * grow, c[1] + Math.sin(k) * 0.7 * grow]], e.hot, e.core, grow); }
    else arrow(o, [out(a, from), out(a, to)], e.hot, e.core, grow);
  }
  put(o, e.art(type, e.color, e.color === 'w' ? '38,24,10' : '255,250,235'), x, cy, 1.25 + 0.35 * (1 - grow));
  for (const side of [-1, 1]) hand(o, x + side * (2.55 + (1 - up) * 3 - 0.2 * full), 4.95 + (1 - up) * 1.5 + 0.08 * Math.sin(s * 5), 2, -side, 0.5 + 0.35 * Math.sin(s * 6) * (1 - full), e.hot);
  // The white of it, and then through the light back to the board
  const white = Math.max(0, 1 - t / 0.22);
  if (white > 0) { o.fillStyle = `rgba(255,252,240,${white})`; o.fillRect(-1, -1, 10, 10); }
  const go = clamp((s - 2.25) / 0.35);
  if (go > 0) for (let i = 0; i < 46; i++) {
    const [bx, by, bz] = e.bits[i + 100], a = bx * TAU, near = mix(4, 0.3, go) * (0.5 + by);
    line(o, [out(a, near), out(a, near + 3 + bz * 5)], `rgba(${i % 3 ? e.core : e.hot},${go * 0.8})`, 0.04 + bz * 0.2 * go);
  }
}
export const SCENES = { standoff, ascend };
