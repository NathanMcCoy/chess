// What sets each aura move apart: its colours, its name, how the camera moves, and its sign, the thing
// drawn over the board that only it has. aurafx.js does what they share (fire, sparks, the page).
//
// A sign is (o, s, e): o draws in squares (0 to 8 across the board), s is the seconds since the start, and e
// is { cx, cy: the move's square; fx, fy: where it came from; king: [x, y]; targets: [[x, y]]; bits:
// random numbers, the same through one animation; slow: draw less; hot, core: "r,g,b" }.
// Gold ones hit at 0.75 s and 1.45 s, mates at 0.7 (landing), 1.95 and 2.65 (the end): signs keep to that.
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const ease = p => 1 - (1 - clamp(p)) ** 3;
const TAU = Math.PI * 2;

// A line of light: a wide soft one, then thinner and brighter
function ray(o, points, rgb, core, a, w = 0.1) {
  if (a <= 0) return;
  o.lineCap = o.lineJoin = 'round';
  for (const [color, wide, alpha] of [[rgb, w * 3.2, 0.22], [rgb, w * 1.5, 0.55], [core, w * 0.55, 1]]) {
    o.strokeStyle = `rgba(${color},${a * alpha})`;
    o.lineWidth = wide;
    o.beginPath();
    points.forEach(([x, y], i) => (i ? o.lineTo(x, y) : o.moveTo(x, y)));
    o.stroke();
  }
}
function ring(o, x, y, r, rgb, a, w = 0.05) {
  if (a <= 0 || r <= 0) return;
  o.strokeStyle = `rgba(${rgb},${a})`;
  o.lineWidth = w;
  o.beginPath(); o.arc(x, y, r, 0, TAU); o.stroke();
}
function dot(o, x, y, r, rgb, a) {
  if (a <= 0 || r <= 0) return;
  o.fillStyle = `rgba(${rgb},${a})`;
  o.beginPath(); o.arc(x, y, r, 0, TAU); o.fill();
}
// From one point to another, part of the way (p), jagged by j
function path([x1, y1], [x2, y2], p, j, bits, seed = 0, steps = 12) {
  const len = Math.hypot(x2 - x1, y2 - y1) || 1, nx = -(y2 - y1) / len, ny = (x2 - x1) / len;
  return Array.from({ length: steps + 1 }, (_, i) => {
    const q = (i / steps) * p, off = i && i < steps ? (bits[(seed + i * 3) % bits.length][0] - 0.5) * j : 0;
    return [x1 + (x2 - x1) * q + nx * off, y1 + (y2 - y1) * q + ny * off];
  });
}
function crown(o, x, y, size, a) {
  if (a <= 0) return;
  o.save();
  o.translate(x, y); o.scale(size, size);
  o.globalAlpha *= a;
  o.beginPath();
  [[-0.5, 0.25], [-0.55, -0.3], [-0.25, -0.02], [0, -0.45], [0.25, -0.02], [0.55, -0.3], [0.5, 0.25]].forEach(([px, py], i) => (i ? o.lineTo(px, py) : o.moveTo(px, py)));
  o.closePath();
  o.fillStyle = '#ffd34d'; o.fill();
  o.strokeStyle = '#7a4a00'; o.lineWidth = 0.06; o.lineJoin = 'round'; o.stroke();
  for (const px of [-0.55, 0, 0.55]) dot(o, px, px ? -0.34 : -0.5, 0.08, '255,246,210', 1);
  o.restore();
}

const SIGNS = {
  // The one good move: a sunburst turning behind it
  great(o, s, e) {
    const a = clamp(s / 0.2) * clamp((1.4 - s) / 0.4);
    for (let i = 0; i < 12; i++) {
      const at = (i / 12) * TAU + s * 0.9, wide = i % 2 ? 0.07 : 0.13, far = 5.5 * ease(s / 0.35);
      const light = o.createRadialGradient(e.cx, e.cy, 0.6, e.cx, e.cy, Math.max(0.7, far));
      light.addColorStop(0, `rgba(${e.core},${0.5 * a})`); light.addColorStop(1, `rgba(${e.hot},0)`);
      o.fillStyle = light;
      o.beginPath();
      o.moveTo(e.cx + Math.cos(at) * 0.6, e.cy + Math.sin(at) * 0.6);
      o.lineTo(e.cx + Math.cos(at - wide) * far, e.cy + Math.sin(at - wide) * far);
      o.lineTo(e.cx + Math.cos(at + wide) * far, e.cy + Math.sin(at + wide) * far);
      o.fill();
    }
  },
  // A fork: crackling whips out to every piece it attacks
  fork(o, s, e) {
    e.targets.forEach((t, i) => {
      const p = ease((s - 0.15 - i * 0.08) / 0.22);
      if (p <= 0) return;
      ray(o, path([e.cx, e.cy], t, p, 0.45, e.bits, i * 7 + Math.floor(s * 12)), e.hot, e.core, clamp((1.4 - s) / 0.4), 0.09);
      const hit = (s - 0.37 - i * 0.08) / 0.5;
      if (hit > 0 && hit < 1) ring(o, ...t, 0.4 + ease(hit) * 0.8, e.core, 1 - hit, 0.09);
    });
  },
  // A pawn promoted: a pillar of light, motes rising through it
  promotion(o, s, e) {
    const a = clamp(s / 0.15) * clamp((1.4 - s) / 0.4), w = 0.62 * ease(s / 0.3);
    const light = o.createLinearGradient(e.cx - w * 1.5, 0, e.cx + w * 1.5, 0);
    light.addColorStop(0, `rgba(${e.hot},0)`); light.addColorStop(0.5, `rgba(${e.core},${0.6 * a})`); light.addColorStop(1, `rgba(${e.hot},0)`);
    o.fillStyle = light;
    o.fillRect(e.cx - w * 1.5, -2, w * 3, 12);
    for (const [x, y, z] of e.bits.slice(0, 40)) {
      const p = (y + s * (0.5 + z)) % 1;
      dot(o, e.cx + (x - 0.5) * 1.5, e.cy + 1 - p * 6, 0.02 + z * 0.04, e.core, a * (1 - p));
    }
    crown(o, e.cx, e.cy - 0.75 - 0.5 * (1 - ease((s - 0.3) / 0.3)), 0.7, clamp((s - 0.3) / 0.15) * a);
  },
  // En passant: a blade through the square of the pawn it takes
  passant(o, s, e) {
    const y = e.fy, p = ease((s - 0.18) / 0.14), a = clamp((1.1 - s) / 0.6);
    if (p > 0) ray(o, path([e.cx - 1.5, y + 1.1], [e.cx + 1.5, y - 1.1], p, 0, e.bits), e.hot, e.core, a, 0.13);
    for (const [i, [x, z, v]] of e.bits.slice(0, 30).entries()) {
      const age = s - 0.3;
      if (age > 0) dot(o, e.cx + (x - 0.5) + (i % 2 ? 1 : -1) * age * (0.6 + v * 1.8), y + (z - 0.5) * 0.7 + age * age * 1.6, 0.05 * v + 0.02, e.hot, clamp(1 - age));
    }
  },
  // A piece won for nothing: it bursts into coins
  wins(o, s, e) {
    const age = s - 0.08;
    if (age <= 0) return;
    for (const [i, [x, y, z]] of e.bits.slice(0, e.slow ? 12 : 34).entries()) {
      const a = -Math.PI * (0.08 + 0.84 * x), v = 3.2 + y * 4.2, px = e.cx + Math.cos(a) * v * age * 0.8, py = e.cy + Math.sin(a) * v * age + 6.2 * age * age;
      const turn = Math.abs(Math.cos(s * (6 + z * 5) + i)), r = 0.13 + z * 0.07, fade = clamp((1.45 - s) / 0.35);
      o.globalAlpha = fade;
      o.fillStyle = '#b87908'; o.beginPath(); o.ellipse(px, py, Math.max(0.03, r * turn), r, 0, 0, TAU); o.fill();
      o.fillStyle = '#ffd95a'; o.beginPath(); o.ellipse(px, py, Math.max(0.015, r * 0.76 * turn), r * 0.76, 0, 0, TAU); o.fill();
    }
    o.globalAlpha = 1;
  },
  // A queen or rook threatened: sights close in on it, and lock
  threat(o, s, e) {
    for (const [x, y] of e.targets) {
      const p = ease((s - 0.1) / 0.45), r = 2.4 - 1.75 * p, a = clamp((s - 0.1) / 0.1) * clamp((1.4 - s) / 0.35), turn = (1 - p) * 3;
      ring(o, x, y, r, e.hot, a, 0.07);
      ring(o, x, y, r * 0.72, e.core, a * 0.7, 0.025);
      for (let i = 0; i < 4; i++) {
        const at = turn + (i * TAU) / 4, c = Math.cos(at), d = Math.sin(at);
        ray(o, [[x + c * r * 0.72, y + d * r * 0.72], [x + c * r * 1.35, y + d * r * 1.35]], e.hot, e.core, a, 0.045);
      }
      const hit = (s - 0.55) / 0.5;
      if (hit > 0 && hit < 1) ring(o, x, y, 0.6 + ease(hit) * 1.1, e.core, 1 - hit, 0.08);
    }
  },
  // Check: a shot at the king, and rings beating out from him
  check(o, s, e) {
    const p = ease((s - 0.1) / 0.18);
    if (p > 0) ray(o, path([e.cx, e.cy], e.king, p, 0, e.bits), e.hot, e.core, clamp((0.8 - s) / 0.4), 0.08);
    for (let i = 0; i < 4; i++) {
      const q = (s - 0.28 - i * 0.2) / 0.6;
      if (q > 0 && q < 1) ring(o, ...e.king, 0.45 + ease(q) * 1.6, e.hot, 1 - q, 0.12 * (1 - q) + 0.02);
    }
  },

  // An unsound sacrifice: a meteor onto the square, which cracks
  bold(o, s, e) {
    const fall = clamp((s - 0.12) / 0.63), hit = s - 0.75;
    if (hit < 0) {
      const q = fall ** 2, x = e.cx + 6 * (1 - q), y = e.cy - 8 * (1 - q);
      for (let i = 9; i >= 0; i--) dot(o, x + i * 0.27, y - i * 0.36, 0.55 - i * 0.045, i > 4 ? '255,70,10' : e.hot, 0.32);
      dot(o, x, y, 0.36, e.core, 0.95);
      return;
    }
    const a = clamp((2.5 - s) / 0.5);
    for (let i = 0; i < 9; i++) {
      const at = (i / 9) * TAU + e.bits[i][0] * 0.4, far = (1.2 + e.bits[i][1] * 2) * ease(hit / 0.25);
      ray(o, path([e.cx + Math.cos(at) * 0.5, e.cy + Math.sin(at) * 0.5], [e.cx + Math.cos(at) * far, e.cy + Math.sin(at) * far], 1, 0.4, e.bits, i * 5, 7), '255,80,10', e.core, a * (0.65 + 0.2 * Math.sin(s * 5 + i)), 0.05);
    }
  },
  // The only move that holds: everything freezes over, then the ice breaks
  clutch(o, s, e) {
    const grow = ease((s - 0.1) / 1.1), broke = clamp((s - 1.45) / 0.8), a = 1 - broke;
    for (let arm = 0; arm < 6; arm++) {
      const at = (arm / 6) * TAU + 0.26, out = 0.55 + broke * 2.5, far = 3.6 * grow, c = Math.cos(at), d = Math.sin(at);
      const to = r => [e.cx + c * (r + out - 0.55), e.cy + d * (r + out - 0.55)];
      if (far < 0.6) continue;
      ray(o, [to(0.55), to(far)], e.hot, e.core, a, 0.055);
      for (let r = 1; r < far; r += 0.55) for (const side of [-1, 1]) {
        const [x, y] = to(r), len = Math.min(0.75, far - r) * (1.15 - r / 5), b = at + side * 0.95;
        ray(o, [[x, y], [x + Math.cos(b) * len, y + Math.sin(b) * len]], e.hot, e.core, a * 0.85, 0.035);
      }
    }
    for (const [x, y, z] of e.bits.slice(0, e.slow ? 25 : 80)) dot(o, (x * 10 + Math.sin(s * 2 + z * 9) * 0.3) - 1, ((y * 12 + s * (0.5 + z)) % 12) - 2, 0.02 + z * 0.045, '240,250,255', 0.85 * clamp(s / 0.3) * clamp((2.6 - s) / 0.4));
  },
  // King and queen forked: a beam to each, and a crown knocked off each
  royal(o, s, e) {
    e.targets.forEach((t, i) => {
      const at = 0.5 + i * 0.12, p = ease((s - at) / 0.2), a = clamp((2.5 - s) / 0.4);
      if (p <= 0) return;
      ray(o, path([e.cx, e.cy], t, p, 0, e.bits), e.hot, e.core, a, 0.14 + 0.03 * Math.sin(s * 9));
      const age = s - at - 0.2;
      if (age > 0) {
        ring(o, ...t, 0.5 + 0.12 * Math.sin(s * 8), e.core, a, 0.07);
        o.save();
        o.translate(t[0] + (i % 2 ? 1 : -1) * age * 0.9, t[1] - 0.55 - age * 2.6 + age * age * 2.4); o.rotate((i % 2 ? 1 : -1) * age * 4);
        crown(o, 0, 0, 0.75, clamp((1.7 - age) / 0.4));
        o.restore();
      }
    });
    crown(o, e.cx, e.cy - 0.85 - 1.5 * (1 - ease((s - 1.1) / 0.3)), 1, clamp((s - 1.1) / 0.1) * clamp((2.6 - s) / 0.3));
  },
  // Double check: lightning from two sides onto the king
  double(o, s, e) {
    for (const [i, when] of [0.75, 1.45].entries()) {
      const age = s - when;
      if (age < 0 || age > 0.65) continue;
      const a = 1 - age / 0.65, tick = Math.floor(age * 12);
      for (const from of [[e.cx, e.cy], [e.fx, e.fy], [e.king[0] + (i ? -3 : 3), -2]]) ray(o, path(from, e.king, 1, 1, e.bits, tick * 11 + i * 5, 14), e.hot, e.core, a, 0.12);
      ring(o, ...e.king, 0.4 + ease(age / 0.6) * 2.4, e.core, a, 0.12 * a + 0.02);
    }
  },
  // Not a queen: a spiral of stars winds out of the square
  under(o, s, e) {
    const a = clamp(s / 0.3) * clamp((2.6 - s) / 0.4), open = 0.6 + 3.6 * ease((s - 0.2) / 1.6);
    for (const [i, [x, y, z]] of e.bits.slice(0, e.slow ? 60 : 160).entries()) {
      const r = 0.55 + open * x, at = (i % 3) * (TAU / 3) + r * 1.5 - s * 3.4 + (y - 0.5) * 0.55;
      dot(o, e.cx + Math.cos(at) * r, e.cy + Math.sin(at) * r * 0.9, 0.02 + z * 0.055, i % 4 ? e.hot : e.core, a * (1.1 - x * 0.7));
    }
  },
};

// How a mated king goes (aura.js picks which; 'chains', the first, is drawn in aurafx.js)
const ENDS = {
  // A column of light comes down on him
  beam(o, s, e) {
    const [x] = e.king, aim = clamp((s - 1.05) / 0.2), full = ease((s - 1.95) / 0.3), gone = clamp((s - 2.75) / 0.8), a = 1 - gone;
    if (aim <= 0 || a <= 0) return;
    const w = 0.05 + 1.05 * full * (1 - gone * 0.8) + 0.03 * Math.sin(s * 9);
    const light = o.createLinearGradient(x - w * 1.6, 0, x + w * 1.6, 0);
    light.addColorStop(0, `rgba(${e.hot},0)`); light.addColorStop(0.3, `rgba(${e.hot},${0.6 * a * aim})`); light.addColorStop(0.5, `rgba(${e.core},${a * aim})`); light.addColorStop(0.7, `rgba(${e.hot},${0.6 * a * aim})`); light.addColorStop(1, `rgba(${e.hot},0)`);
    o.fillStyle = light;
    o.fillRect(x - w * 1.6, -2, w * 3.2, e.king[1] + 2.5);
    ring(o, ...e.king, 1.5 - 0.8 * aim, e.core, a * aim, 0.05);
    for (const [bx, by, bz] of e.bits.slice(0, 50)) if (full > 0) dot(o, x + (bx - 0.5) * 2.6, e.king[1] + 0.5 - ((by + s * (0.6 + bz)) % 1) * 5, 0.03 + bz * 0.04, e.core, a * full * 0.8);
  },
  // Three cuts, and he comes apart
  slash(o, s, e) {
    const [x, y] = e.king;
    for (const [when, at, far] of [[1.15, 0.5, 2.6], [1.5, -0.65, 2.6], [1.95, 2.356, 5]]) {
      const p = ease((s - when) / 0.1), a = clamp(1 - (s - when - 0.1) / 0.55), c = Math.cos(at) * far, d = Math.sin(at) * far;
      if (p > 0) ray(o, path([x - c, y - d], [x + c, y + d], p, 0, e.bits), e.hot, '255,255,255', a, far > 3 ? 0.16 : 0.09);
    }
  },
  // A black hole opens under him
  void(o, s, e) {
    const [x, y] = e.king, open = ease((s - 1.05) / 0.7) * (1 - ease((s - 2.5) / 0.15)), r = 1.05 * open;
    if (r <= 0.01) return;
    const edge = o.createRadialGradient(x, y, r * 0.5, x, y, r * 2.1);
    edge.addColorStop(0, 'rgba(5,0,14,1)'); edge.addColorStop(0.4, 'rgba(12,0,30,0.95)'); edge.addColorStop(0.5, `rgba(${e.hot},0.9)`); edge.addColorStop(1, `rgba(${e.hot},0)`);
    o.fillStyle = edge;
    o.beginPath(); o.arc(x, y, r * 2.1, 0, TAU); o.fill();
    for (const [i, [bx, by, bz]] of e.bits.slice(0, e.slow ? 40 : 130).entries()) {
      const p = (bx + s * 0.8) % 1, far = r + (1 - p) * 3.2, at = by * TAU + p * 4 + s * 2.5;
      dot(o, x + Math.cos(at) * far, y + Math.sin(at) * far * 0.8, (0.03 + bz * 0.05) * (1.2 - p * 0.6), i % 3 ? e.hot : e.core, open * p);
    }
  },
  // He falls over, and blows away
  dust(o, s, e) {
    const age = s - 2.55;
    if (age <= 0) return;
    for (const [bx, by, bz] of e.bits.slice(0, e.slow ? 70 : 200)) {
      const late = Math.max(0, age - bx * 0.45), drift = late * (1.4 + bz * 3);
      dot(o, e.king[0] + 0.3 + (bx - 0.5) * 0.95 + drift, e.king[1] + 0.2 + (by - 0.5) * 0.6 - late * (0.3 + by * 1.5) + Math.sin(late * 5 + bz * 9) * 0.15, 0.025 + bz * 0.045, by > 0.5 ? e.hot : e.core, clamp(1.35 - late));
    }
  },
};

export function sign(o, s, what, e) {
  const draw = what.end ? ENDS[what.end] : SIGNS[what.kind];
  if (!draw) return;
  o.save();
  draw(o, s, e);
  o.restore();
}

const tint = (...c) => `radial-gradient(circle at var(--x) var(--y), ${c[0]}, ${c[1]} 26%, ${c[2]} 50%, ${c[3]} 82%)`;
// name: over the aura earned. first: a gold one's colours before it ignites. camera: how a gold one's moves
// ('push' in and swing; 'wide', to show what it attacks; 'slow'; 'roll', right round). text, edge: the
// counter's. The rest as LOOK in aurafx.js, over which these go.
export const THEMES = {
  brilliant: { name: 'BRILLIANT', first: ['60,235,205', '#2fe0c4', '#17b59c'], badge: '#17b59c', camera: 'push' },
  bold: { name: 'FEARLESS', hot: '255,105,35', core: '255,225,150', fill: ['#ff7a2a', '#9c2208'], first: ['255,200,90', '#ffc24a', '#e39a1c'], tint: tint('#ffd0a0', '#b3583a', '#5a2318', '#250c08'), badge: '#e2531c', edge: '#7a1c00', plume: 90, bolts: 0, camera: 'push' },
  clutch: { name: 'CLUTCH', hot: '130,205,255', core: '240,250,255', fill: ['#c9f0ff', '#5fb2e6'], tint: tint('#eefaff', '#7fa9c9', '#3d5b7d', '#16243c'), badge: '#4aa3dc', text: '#f2fbff', edge: '#0d4a7c', plume: 0, bolts: 0, camera: 'slow' },
  royal: { name: 'ROYAL FORK', hot: '180,95,255', core: '245,225,255', fill: ['#b566ff', '#6a1fc2'], tint: tint('#ecd2ff', '#8a5fb8', '#46296e', '#1c0f33'), badge: '#8c3fe0', text: '#fbf2ff', edge: '#4a0d8c', plume: 70, bolts: 0, camera: 'wide' },
  double: { name: 'DOUBLE CHECK', hot: '255,235,70', core: '255,255,235', fill: ['#fff06a', '#d0a800'], tint: tint('#fff7b0', '#8d8a58', '#3c4250', '#141824'), badge: '#c79a00', edge: '#6b5200', plume: 40, bolts: 12, camera: 'wide' },
  under: { name: 'UNDERPROMOTION', hot: '255,95,190', core: '215,255,245', fill: ['#ff7ac8', '#b0268a'], tint: tint('#ffd6f0', '#a8568e', '#472a5e', '#170f2c'), badge: '#d63c9c', text: '#fff0fa', edge: '#7a0b56', plume: 30, bolts: 0, camera: 'roll' },
  great: { name: 'GREAT MOVE', bolts: 0 },
  fork: { name: 'FORK', hot: '60,225,190', core: '225,255,245', fill: ['#36d6b0', '#128a72'], tint: tint('#dcfff5', '#8accb8', '#5b9a8b', '#456f68'), badge: '#139a7e', edge: '#06503f', plume: 40, bolts: 0 },
  promotion: { name: 'PROMOTED', hot: '255,215,110', core: '255,250,220', fill: ['#ffe08a', '#d9a02c'], tint: tint('#fffbe2', '#d8bf84', '#a08a58', '#7a6844'), badge: '#c98f14', edge: '#6e4800', plume: 0, bolts: 0 },
  passant: { name: 'EN PASSANT', hot: '170,240,90', core: '245,255,225', fill: ['#a8e05a', '#5e9a22'], tint: tint('#f2ffdc', '#aac786', '#7f9a62', '#5d7448'), badge: '#6a9e24', edge: '#33560a', plume: 25, bolts: 0 },
  wins: { name: 'FREE PIECE', hot: '80,220,120', core: '255,240,170', fill: ['#55d680', '#1f8f48'], tint: tint('#e6ffe9', '#93c9a0', '#669a74', '#4a7356'), badge: '#23964d', edge: '#0b4f25', plume: 0, bolts: 0 },
  threat: { name: 'LOCKED ON', hot: '255,150,50', core: '255,240,210', fill: ['#ffa040', '#c05f10'], tint: tint('#fff0dc', '#d0ab85', '#a07e60', '#785e4a'), badge: '#d4700f', edge: '#6e3200', plume: 25, bolts: 0 },
  check: { name: 'CHECK', hot: '255,85,100', core: '255,230,230', fill: ['#ff6b78', '#b82236'], tint: tint('#ffe6e8', '#d09a9f', '#9e6c74', '#744c55'), badge: '#c92a40', edge: '#6d0a1a', plume: 30, bolts: 2 },
};
export const ENDINGS = {
  chains: { name: 'CHECKMATE' },
  beam: { name: 'JUDGEMENT', hot: '255,205,90', core: '255,252,230', fill: ['#fff0a0', '#e0a820'], tint: tint('#fff2c0', '#b89350', '#5f4420', '#261a0c'), badge: '#d99a12', edge: '#7a4a00', danger: '#c9771a', bolts: 0 },
  slash: { name: 'EXECUTED', hot: '255,45,75', core: '255,235,240', fill: ['#f4f4f8', '#a8a8b8'], tint: tint('#f0d8dc', '#9a4a58', '#4a1420', '#17060a'), badge: '#50505e', edge: '#5e0012', bolts: 0, plume: 50 },
  void: { name: 'ERASED', hot: '165,75,255', core: '235,215,255', fill: ['#9a50f0', '#4a1696'], tint: tint('#d9c0ff', '#6a48a0', '#2a1a50', '#0c0720'), badge: '#7a35d8', text: '#f6efff', edge: '#30086e', danger: '#3a1170', bolts: 3 },
  dust: { name: 'REDUCED TO DUST', hot: '225,185,125', core: '255,245,220', fill: ['#ecd09a', '#a87c42'], tint: tint('#ffeccb', '#a88a62', '#594632', '#211911'), badge: '#a0743a', edge: '#573510', danger: '#a5683a', bolts: 0, plume: 60 },
};
