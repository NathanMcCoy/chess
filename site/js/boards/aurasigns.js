// What sets each aura move apart: its colours, its name, how the camera moves, and its sign, the thing
// drawn over the board that only it has. aurafx.js does what they share (fire, sparks, the page).
//
// A sign is (o, s, e): o draws in squares (0 to 8 across the board), s is the seconds since the start, and e
// is { cx, cy: the move's square; fx, fy: where it came from; king: [x, y]; targets: [[x, y]]; bits:
// random numbers, the same through one animation; slow: draw less; hot, core: "r,g,b"; pts: what it's aimed
// at (the targets, else the king); hit, end: when it strikes and when it must be gone }.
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
    const q = (i / steps) * p, off = i && i < steps ? (bits[(((seed + i * 3) % bits.length) + bits.length) % bits.length][0] - 0.5) * j : 0;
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

// A pawn's outline, size squares tall, standing around (x, y)
function pawn(o, x, y, size, fill, edge, wide = 0.03) {
  o.save();
  o.translate(x, y); o.scale(size, size);
  o.beginPath();
  o.moveTo(-0.3, 0.4); o.lineTo(0.3, 0.4); o.quadraticCurveTo(0.27, 0.12, 0.1, 0); o.lineTo(0.18, -0.06); o.lineTo(0.1, -0.1);
  o.arc(0, -0.24, 0.17, 0.9, Math.PI - 0.9, true);
  o.lineTo(-0.18, -0.06); o.lineTo(-0.1, 0); o.quadraticCurveTo(-0.27, 0.12, -0.3, 0.4);
  o.closePath();
  o.fillStyle = fill; o.fill();
  o.strokeStyle = edge; o.lineWidth = wide; o.lineJoin = 'round'; o.stroke();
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
  // En passant: it slips past in a trail of ghosts, the other pawn and the board behind it are cut open, a storm
  // of cuts, one last cross, and a giant crowned pawn stands up behind the one that did it. (The pawn in
  // two halves is aurafx.js's, along the same line)
  passant(o, s, e) {
    const x = e.cx, y = e.fy, lean = Math.sign(e.cx - e.fx) || 1, at = -0.62 * lean, c = Math.cos(at), d = Math.sin(at);
    const line = (from, to, angle = at) => [[x + Math.cos(angle) * from, y + Math.sin(angle) * from], [x + Math.cos(angle) * to, y + Math.sin(angle) * to]];
    // The ghosts, each a little later than the last
    for (let i = 0; i < 6; i++) {
      const p = i / 6, a = clamp((s - i * 0.035) / 0.05) * clamp((0.85 - s + i * 0.05) / 0.35);
      if (a > 0) pawn(o, e.fx + (e.cx - e.fx) * p, e.fy + (e.cy - e.fy) * p, 1, `rgba(${e.hot},${a * (0.2 + p * 0.25)})`, `rgba(${e.core},${a * 0.8})`);
    }
    // Where the cut will be: a thread of light, drawn tight
    const aim = ease((s - 0.25) / 0.45);
    if (aim > 0 && s < 0.75) ray(o, line(-7 * aim, 7 * aim), e.hot, e.core, 0.35 + 0.5 * aim, 0.035);
    // The cut, and the dark behind the board showing through it
    const open = ease((s - 0.75) / 0.18) * (1 - ease((s - 2.15) / 0.4)), wide = (0.2 + 0.12 * ease((s - 1.45) / 0.15)) * open;
    if (wide > 0.003) {
      const edge = side => Array.from({ length: 25 }, (_, i) => {
        const q = i / 12 - 1, off = side * wide * (1 - q * q) * (0.65 + 0.7 * e.bits[i + (side > 0 ? 30 : 0)][0]);
        return [x + c * q * 9 - d * off, y + d * q * 9 + c * off];
      });
      const top = edge(-1), low = edge(1);
      o.beginPath();
      [...top, ...low.slice().reverse()].forEach(([px, py], i) => (i ? o.lineTo(px, py) : o.moveTo(px, py)));
      o.closePath();
      o.fillStyle = 'rgba(3,2,8,0.96)'; o.fill();
      for (const side of [top, low]) ray(o, side, e.hot, e.core, open, 0.06);
      for (const [bx, by, bz] of e.bits.slice(60, e.slow ? 75 : 120)) {   // what leaks out of it
        const q = (by + s * (0.5 + bz)) % 1, along = (bx - 0.5) * 10;
        dot(o, x + c * along + (bz - 0.5) * 0.5, y + d * along - q * 1.7, 0.02 + bz * 0.045, bz > 0.5 ? e.hot : e.core, open * (1 - q));
      }
    }
    // The blade itself: a crescent of light flying down the line, its echoes after it
    for (let i = e.slow ? 1 : 4; i >= 0; i--) {
      const p = (s - 0.58 - i * 0.022) / 0.3;
      if (p <= 0 || p >= 1) continue;
      o.save();
      o.translate(x + c * (p * 15 - 7.5) * lean, y + d * (p * 15 - 7.5) * lean); o.rotate(at + (lean < 0 ? Math.PI : 0));
      o.beginPath(); o.moveTo(-1.1, -1.9); o.quadraticCurveTo(1.5, 0, -1.1, 1.9); o.quadraticCurveTo(0.45, 0, -1.1, -1.9); o.closePath();
      o.fillStyle = `rgba(${i ? e.hot : e.core},${i ? 0.4 - i * 0.07 : 0.95})`; o.fill();
      o.strokeStyle = `rgba(${e.hot},${0.8 - i * 0.15})`; o.lineWidth = 0.08; o.stroke();
      o.restore();
    }
    // The storm: too quick to count
    const cuts = e.slow ? 7 : 14;
    for (let i = 0; i < cuts; i++) {
      const age = s - 0.92 - (i / cuts) * 0.5, [bx, by, bz] = e.bits[130 + i];
      if (age < 0 || age > 0.24) continue;
      const angle = bx * Math.PI, far = 1.6 + by * 2.4, side = (bz - 0.5) * 0.9, [[x1, y1], [x2, y2]] = line(-far, far, angle), p = ease(age / 0.07);
      ray(o, path([x1 - Math.sin(angle) * side, y1 + Math.cos(angle) * side], [x2 - Math.sin(angle) * side, y2 + Math.cos(angle) * side], p, 0, e.bits), e.hot, e.core, 1 - age / 0.24, 0.045);
    }
    // The last of it: a cross from edge to edge, and it's ash
    const end = s - 1.45;
    if (end <= 0) return;
    for (const angle of [at, at + Math.PI / 2]) ray(o, line(-9 * ease(end / 0.1), 9 * ease(end / 0.1), angle), e.hot, e.core, clamp(1 - end / 0.55), 0.2 * clamp(1 - end / 0.7));
    for (const [i, late] of [0, 0.12, 0.26].entries()) { const q = (end - late) / 0.7; if (q > 0 && q < 1) ring(o, x, y, 0.3 + ease(q) * (2.2 + i * 1.3), i % 2 ? e.core : e.hot, 1 - q, 0.16 * (1 - q) + 0.02); }
    for (const [bx, by, bz] of e.bits.slice(0, e.slow ? 40 : 120)) {
      const a = bx * TAU, v = (0.6 + by * 4.2) * (1 - Math.exp(-3 * end)) / 1.6;
      dot(o, x + Math.cos(a) * v, y + Math.sin(a) * v - end * end * (0.3 + bz), 0.025 + bz * 0.05, bz > 0.6 ? e.core : e.hot, clamp(1.15 - end - by * 0.3));
    }
  },
  // A queen won: her ghost leaves the board, swelling as it goes, and comes apart
  soul(o, s, e) {
    const p = clamp((s - 0.08) / 1.3), size = 1 + 2.1 * ease(p * 1.1), y = e.cy - 0.25 - 1.5 * p * p, x = e.cx + Math.sin(s * 5) * 0.12 * p, a = clamp((s - 0.05) / 0.12) * (1 - clamp((p - 0.5) / 0.45));
    const them = e.color === 'w' ? 'b' : 'w', light = e.art?.('q', them, '255,255,255'), tone = e.art?.('q', them, e.hot);
    const halo = o.createRadialGradient(x, y, 0.1, x, y, size * 0.85);
    halo.addColorStop(0, `rgba(${e.core},${0.6 * a})`); halo.addColorStop(1, `rgba(${e.hot},0)`);
    o.fillStyle = halo; o.fillRect(x - size, y - size, size * 2, size * 2);
    for (const [img, far, clear] of [[tone, 1.14, 0.5], [light, 1, 0.92]]) if (img) { o.globalAlpha = a * clear; o.drawImage(img, x - (size * far) / 2, y - (size * far) / 2, size * far, size * far); }
    o.globalAlpha = 1;
    for (const [bx, by, bz] of e.bits.slice(0, e.slow ? 40 : 130)) {   // grain by grain, the top of her first
      const age = s - 0.5 - by * 0.45;
      if (age > 0) dot(o, x + (bx - 0.5) * size * 0.8 + Math.sin(age * 4 + bz * 9) * 0.3 * age, y + (by - 0.5) * size * 0.8 - age * (0.8 + bz * 1.8), 0.02 + bz * 0.05, bz > 0.4 ? '255,255,255' : e.hot, clamp(1 - age / 0.75));
    }
  },
};

// What a sign puts behind the piece that moved (drawn under it, over the board). En passant: what was standing
// behind that pawn all along
export function behind(o, s, what, e) {
  if (what.kind !== 'passant') return;
  const since = s - 1.5, up = ease(since / 0.4), a = up * clamp((2.6 - s) / 0.3);
  if (a <= 0) return;
  const tall = (3.3 + 0.07 * Math.sin(s * 9)) * (0.5 + 0.5 * up), y = e.cy + 0.5 - 0.4 * tall, glow = o.createRadialGradient(e.cx, y, 0.2, e.cx, y, 3);
  o.save();
  glow.addColorStop(0, `rgba(${e.hot},${0.75 * a})`); glow.addColorStop(1, `rgba(${e.hot},0)`);
  o.fillStyle = glow; o.fillRect(e.cx - 3, y - 3, 6, 6);
  for (const [wide, rgb, clear] of [[0.09, e.hot, 0.35], [0.045, e.hot, 0.8], [0.016, e.core, 1]]) pawn(o, e.cx, y, tall, `rgba(5,3,12,${0.5 * a})`, `rgba(${rgb},${clear * a})`, wide);
  for (const side of [-1, 1]) ray(o, [[e.cx + side * 0.03 * tall, y - 0.235 * tall], [e.cx + side * 0.095 * tall, y - 0.275 * tall]], e.hot, '255,255,255', a, 0.09);   // its eyes
  crown(o, e.cx, y - 0.47 * tall - 1.2 * (1 - ease((since - 0.25) / 0.25)), 1.15, clamp((since - 0.25) / 0.1) * a);
  o.restore();
}

// Signs any kind of move can wear, so the same kind twice running needn't look the same (LOOKS below)
const shine = (s, e, inn = 0.15) => clamp(s / inn) * clamp((e.end - s) / 0.35);
const POOL = {
  // Bars slam down around it
  cage(o, s, e) {
    e.pts.forEach(([x, y], i) => {
      const p = ease((s - e.hit + 0.14 - i * 0.07) / 0.16), a = shine(s, e), up = (1 - p) * 6;
      if (p <= 0) return;
      for (let b = -2; b <= 2; b++) ray(o, [[x + b * 0.27, y - 0.68 - up], [x + b * 0.27, y + 0.6 - up]], e.hot, e.core, a, 0.055);
      for (const d of [-0.68, 0.6]) ray(o, [[x - 0.66, y + d - up], [x + 0.66, y + d - up]], e.hot, e.core, a, 0.075);
      const q = (s - e.hit - i * 0.07) / 0.5;
      if (q > 0 && q < 1) ring(o, x, y + 0.6, 0.5 + ease(q) * 1.3, e.core, 1 - q, 0.07);
    });
  },
  // Teeth close on it, from above and below
  jaws(o, s, e) {
    e.pts.forEach(([x, y], i) => {
      const p = ease((s - e.hit + 0.2 - i * 0.07) / 0.2), a = shine(s, e), gap = 2.6 - 2.12 * p + 0.03 * Math.sin(s * 20) * p;
      for (const side of [-1, 1]) {
        o.beginPath();
        o.moveTo(x - 1.1, y + side * (gap + 0.75));
        for (let k = 0; k <= 8; k++) o.lineTo(x - 1.1 + k * 0.275, y + side * (gap + (k % 2 ? 0 : 0.42)));
        o.lineTo(x + 1.1, y + side * (gap + 0.75));
        o.closePath();
        o.fillStyle = `rgba(${e.core},${0.92 * a})`; o.fill();
        o.strokeStyle = `rgba(${e.hot},${a})`; o.lineWidth = 0.06; o.stroke();
      }
    });
  },
  // A burning trail: where it came from, where it stands, what it's after
  trail(o, s, e) {
    const legs = [[e.fx, e.fy], [e.cx, e.cy]], a = shine(s, e, 0.05);
    for (const [i, pt] of e.pts.entries()) {
      const run = i ? [legs[1], pt] : [...legs, pt], many = e.slow ? 40 : 130;
      for (let k = 0; k < many; k++) {
        const at = (k / many) * (run.length - 1), p = ease((s - 0.03) / (e.hit + 0.1)) * (run.length - 1);
        if (at > p) break;
        const leg = Math.min(run.length - 2, Math.floor(at)), q = at - leg, [bx, by, bz] = e.bits[(k * 3 + i * 40) % 200], lick = (by + s * (1.2 + bz)) % 1;
        dot(o, run[leg][0] + (run[leg + 1][0] - run[leg][0]) * q + (bx - 0.5) * 0.3, run[leg][1] + (run[leg + 1][1] - run[leg][1]) * q - lick * 0.85, 0.17 * (1 - lick) + 0.03, lick < 0.2 ? '255,240,170' : lick < 0.5 ? '255,170,40' : '255,75,15', a * (1 - lick * 0.7) * 0.8);
      }
    }
  },
  // Its heartbeat, right across the board
  pulse(o, s, e) {
    const [x, y] = e.pts[0], p = ease((s - 0.05) / (e.hit + 0.15)), a = shine(s, e, 0.05), wave = [];
    for (let i = 0; i <= 130 * p; i++) {
      const px = -2 + i * (12 / 130), d = px - x, beat = (c, tall) => (Math.abs(d - c) < 0.42 ? Math.sin(((d - c) / 0.42) * Math.PI) * tall : 0);
      wave.push([px, y - beat(0, 1.15) - beat(-1.7, 0.35) - beat(1.7, 0.6) - beat(3.4, 0.35) - beat(-3.4, 0.35)]);
    }
    if (wave.length > 1) ray(o, wave, e.hot, e.core, a, 0.075);
    for (let i = 0; i < 3; i++) { const q = (s - e.hit - i * 0.35) / 0.5; if (q > 0 && q < 1) ring(o, x, y, 0.45 + ease(q) * 0.7, e.hot, (1 - q) * a, 0.14); }
  },
  // Swords fly in from all round, and stop at its throat
  blades(o, s, e) {
    e.pts.forEach(([x, y], j) => {
      const n = e.pts.length > 1 ? 5 : 8, a = shine(s, e);
      for (let i = 0; i < n; i++) {
        const p = ease((s - e.hit + 0.2 - i * 0.035) / 0.2), at = (i / n) * TAU + 0.3 + j, far = 0.62 + (1 - p) * 5;
        if (p <= 0) continue;
        o.save();
        o.translate(x + Math.cos(at) * far, y + Math.sin(at) * far); o.rotate(at);
        o.globalAlpha = a;
        o.beginPath(); o.moveTo(0, 0); o.lineTo(0.22, -0.08); o.lineTo(1.05, -0.08); o.lineTo(1.05, 0.08); o.lineTo(0.22, 0.08); o.closePath();
        o.fillStyle = `rgba(${e.core},1)`; o.fill();
        o.strokeStyle = `rgba(${e.hot},1)`; o.lineWidth = 0.045; o.stroke();
        o.fillStyle = `rgba(${e.hot},1)`; o.fillRect(1.05, -0.2, 0.09, 0.4); o.fillRect(1.14, -0.05, 0.32, 0.1);
        o.restore();
      }
    });
  },
  // The lights go down, and a spotlight finds it
  spot(o, s, e) {
    const a = shine(s, e), p = ease((s - 0.1) / (e.hit + 0.05)), sway = (1 - p) * 3.4;
    o.fillStyle = `rgba(4,4,14,${0.62 * a})`;
    o.beginPath(); o.rect(-2, -2, 12, 12);
    const lit = e.pts.map(([x, y], i) => [x + Math.sin(s * 7 + i * 2) * sway, y + Math.cos(s * 5 + i) * sway * 0.6]);
    for (const [x, y] of lit) { o.moveTo(x + 0.95, y); o.arc(x, y, 0.95, 0, TAU, true); }
    o.fill('evenodd');
    for (const [x, y] of lit) {
      const light = o.createLinearGradient(0, -2, 0, y + 0.9);
      light.addColorStop(0, `rgba(${e.core},${0.5 * a})`); light.addColorStop(1, `rgba(${e.hot},${0.14 * a})`);
      o.fillStyle = light;
      o.beginPath(); o.moveTo(x - 0.1, -2); o.lineTo(x + 0.1, -2); o.lineTo(x + 0.95, y); o.lineTo(x - 0.95, y); o.fill();
      ring(o, x, y, 0.95, e.core, a, 0.06);
    }
  },
  // A magic circle turns under it
  glyph(o, s, e) {
    const a = shine(s, e), g = ease((s - 0.05) / e.hit), r = 2.3 * g;
    if (r <= 0.1) return;
    for (const [far, w] of [[1, 0.06], [0.88, 0.025], [0.45, 0.04]]) ring(o, e.cx, e.cy, r * far, e.hot, a, w);
    for (const turn of [s * 0.9, s * 0.9 + TAU / 6]) ray(o, [0, 1, 2, 0].map(i => [e.cx + Math.cos(turn + (i * TAU) / 3) * r * 0.88, e.cy + Math.sin(turn + (i * TAU) / 3) * r * 0.88]), e.hot, e.core, a, 0.045);
    for (let i = 0; i < 24; i++) {
      const at = (i / 24) * TAU - s * 0.6, long = i % 3 ? 0.1 : 0.26;
      ray(o, [[e.cx + Math.cos(at) * r * 1.04, e.cy + Math.sin(at) * r * 1.04], [e.cx + Math.cos(at) * (r * 1.04 + long), e.cy + Math.sin(at) * (r * 1.04 + long)]], e.hot, e.core, a, 0.035);
    }
  },
  // Wings of light unfold from it
  wings(o, s, e) {
    const a = shine(s, e), open = ease((s - 0.08) / (e.hit + 0.15)), flap = Math.sin(s * 5) * 0.07;
    for (const side of [-1, 1]) for (let i = 0; i < 9; i++) {
      const up = (-1.25 + i * 0.21) * open + flap + (1 - open) * 1.2, len = (3.4 - i * 0.26) * open;
      if (len <= 0.05) continue;
      const tip = [e.cx + side * (0.35 + Math.cos(up) * len), e.cy + Math.sin(up) * len], bend = [e.cx + side * (0.3 + len * 0.4), e.cy + Math.sin(up) * len * 0.75 - 0.35];
      o.beginPath(); o.moveTo(e.cx + side * 0.35, e.cy + 0.1);
      o.quadraticCurveTo(bend[0], bend[1] - 0.12, ...tip); o.quadraticCurveTo(bend[0], bend[1] + 0.26, e.cx + side * 0.35, e.cy + 0.1);
      o.fillStyle = `rgba(${i % 2 ? e.hot : e.core},${a * 0.6})`; o.fill();
      o.strokeStyle = `rgba(${e.core},${a * 0.8})`; o.lineWidth = 0.025; o.stroke();
    }
  },
  // The board lights up square by square, outward
  tiles(o, s, e) {
    const a = shine(s, e), col = e.cx - 0.5, row = e.cy - 0.5;
    for (let x = 0; x < 8; x++) for (let y = 0; y < 8; y++) {
      const far = Math.max(Math.abs(x - col), Math.abs(y - row)), age = s - 0.08 - far * 0.08;
      if (!far || age <= 0) continue;
      const lit = Math.max(0.42, Math.exp(-age * 2)) * a, small = 0.44 * ease(age / 0.18);
      o.fillStyle = `rgba(${(x + y) % 2 ? e.hot : e.core},${lit * 0.8})`;
      o.fillRect(x + 0.5 - small, y + 0.5 - small, small * 2, small * 2);
    }
  },
  // The whole board's light floods in to the piece; held; and it all goes back out at once
  charge(o, s, e) {
    const far = (x, y) => Math.hypot(x + 0.5 - e.cx, y + 0.5 - e.cy), fill = clamp(s / e.hit), a = shine(s, e, 0.1);
    for (let x = 0; x < 8; x++) for (let y = 0; y < 8; y++) {
      const d = far(x, y);
      if (d < 0.5) continue;
      const near = clamp((d - 10 * (1 - fill) ) / 1.6), wave = Math.exp(-(((d - (s - e.hit) * 9) / 1.3) ** 2)), lit = s < e.hit ? near * 0.6 : wave * 0.95 + 0.12;
      o.fillStyle = `rgba(${s < e.hit ? e.hot : e.core},${clamp(lit) * a})`;
      o.fillRect(x, y, 1, 1);
    }
    for (const [bx, by, bz] of e.bits.slice(0, e.slow ? 20 : 60)) {
      const q = (bz + s * 0.9) % 1, at = bx * TAU + s * 1.5, r = s < e.hit ? 6 * (1 - q) + 0.5 : 0.5 + (s - e.hit) * (4 + by * 7);
      const big = 0.08 + by * 0.16, x = e.cx + Math.cos(at) * r, y = e.cy + Math.sin(at) * r, fade = a * (s < e.hit ? q : clamp(1 - (s - e.hit) / 1.1));
      dot(o, x, y, big * 1.9, e.hot, fade * 0.25); dot(o, x, y, big, e.core, fade * 0.75);
    }
    const out = (s - e.hit) / 0.8;
    if (out > 0 && out < 1) for (const k of [1, 0.7]) ring(o, e.cx, e.cy, 0.5 + 8 * k * ease(out), k < 1 ? e.hot : e.core, 1 - out, 0.5 * (1 - out) + 0.03);
  },
  // Stars in orbit
  orbit(o, s, e) {
    const a = shine(s, e), open = ease(s / (e.hit + 0.2));
    for (let k = 0; k < 3; k++) for (let i = 0; i < (e.slow ? 8 : 20); i++) {
      const at = s * 5.2 + k * 2.1 - i * 0.075, tilt = (k * Math.PI) / 3, x = Math.cos(at) * 2.2 * open, y = Math.sin(at) * 0.75 * open;
      dot(o, e.cx + x * Math.cos(tilt) - y * Math.sin(tilt), e.cy + x * Math.sin(tilt) + y * Math.cos(tilt), i ? 0.13 * (1 - i / 20) : 0.19, i ? e.hot : e.core, a * (1 - i / 20));
    }
  },
  // Arrows streaming the way it went
  chevrons(o, s, e) {
    const dx = e.cx - e.fx, dy = e.cy - e.fy, len = Math.hypot(dx, dy) || 1, a = shine(s, e);
    o.translate(e.cx, e.cy); o.rotate(Math.atan2(dy, dx));
    for (let i = 0; i < 9; i++) {
      const p = (i / 9 + s * 0.9) % 1, x = -len - 1 + p * (len + 5);
      ray(o, [[x - 0.45, -0.6], [x, 0], [x - 0.45, 0.6]], e.hot, e.core, a * Math.sin(p * Math.PI), 0.1);
    }
  },
  // Petals on the wind
  petals(o, s, e) {
    const a = shine(s, e);
    for (const [i, [x, y, z]] of e.bits.slice(0, e.slow ? 25 : 75).entries()) {
      const px = ((x * 13 + s * (1.8 + z * 2)) % 13) - 2.5, py = ((y * 13 + s * (0.9 + y)) % 13) - 2.5 + Math.sin(s * 3 + i) * 0.25;
      o.save();
      o.translate(px, py); o.rotate(s * (2 + z * 3) + i);
      o.fillStyle = `rgba(${i % 3 ? e.hot : e.core},${a * 0.9})`;
      o.beginPath(); o.ellipse(0, 0, 0.09 + z * 0.09, (0.05 + z * 0.05) * (0.4 + 0.6 * Math.abs(Math.sin(s * 4 + i))), 0, 0, TAU); o.fill();
      o.restore();
    }
  },
  // A dragon of light coils in from the edge, and round it
  dragon(o, s, e) {
    const a = shine(s, e), head = ease(s / (e.hit + 0.6)) * 11 + s * 1.2, body = [];
    const at = q => { const r = 0.95 + 5.5 * Math.max(0, 1 - q / 8) ** 1.6, w = q * 1.05 + e.bits[0][0] * TAU; return [e.cx + Math.cos(w) * r, e.cy + Math.sin(w) * r * 0.9 + Math.sin(q * 5 - s * 8) * 0.12]; };
    for (let q = Math.max(0, head - 6.5); q <= head; q += 0.12) body.push(at(q));
    if (body.length < 3) return;
    for (let i = 3; i < body.length; i += 3) ray(o, body.slice(i - 3, i + 1), e.hot, e.core, a, 0.03 + 0.15 * (i / body.length));
    const [x, y] = body.at(-1), [bx, by] = body.at(-3), w = Math.atan2(y - by, x - bx);
    o.translate(x, y); o.rotate(w);
    o.globalAlpha = a;
    o.beginPath(); o.moveTo(0.55, 0); o.lineTo(0.1, -0.26); o.lineTo(-0.35, -0.42); o.lineTo(-0.15, 0); o.lineTo(-0.35, 0.42); o.lineTo(0.1, 0.26); o.closePath();
    o.fillStyle = `rgba(${e.core},1)`; o.fill(); o.strokeStyle = `rgba(${e.hot},1)`; o.lineWidth = 0.06; o.stroke();
  },
};

// How a mated king goes (aura.js picks which; 'chains', the first, is drawn in aurafx.js)
const ENDS = {
  // Ice climbs over him, and bursts
  ice(o, s, e) {
    const [x, y] = e.king, p = ease((s - 1.05) / 1.1), out = clamp((s - 2.65) / 0.9), a = clamp((s - 1.05) / 0.2) * (1 - out);
    if (a <= 0) return;
    for (let i = 0; i < 11; i++) {
      const at = (i / 11) * TAU + e.bits[i][0] * 0.4, tall = (0.75 + e.bits[i][1] * 0.8) * p, wide = 0.2 + e.bits[i][2] * 0.12, fly = out * (2 + e.bits[i][1] * 3);
      o.save();
      o.translate(x + Math.cos(at) * (0.12 + fly), y + Math.sin(at) * (0.12 + fly)); o.rotate(at + out * 2);
      o.beginPath(); o.moveTo(0, -wide); o.lineTo(tall * 0.75, -wide * 0.7); o.lineTo(tall, 0); o.lineTo(tall * 0.75, wide * 0.7); o.lineTo(0, wide); o.closePath();
      o.fillStyle = `rgba(${i % 2 ? e.hot : e.core},${0.5 * a})`; o.fill();
      o.strokeStyle = `rgba(${e.core},${a})`; o.lineWidth = 0.03; o.stroke();
      o.restore();
    }
  },
  // He goes up in flames
  burn(o, s, e) {
    const [x, y] = e.king, p = clamp((s - 1.05) / 0.9) * clamp((3.7 - s) / 0.8), big = 1 + 0.9 * clamp((s - 2.3) / 0.35);
    if (p <= 0) return;
    for (const [bx, by, bz] of e.bits.slice(0, e.slow ? 60 : 200)) {
      const q = (by + s * (0.9 + bz)) % 1;
      dot(o, x + (bx - 0.5) * (1.1 - q * 0.6) * big + Math.sin(s * 8 + bz * 9) * 0.1 * q, y + 0.5 - q * 2 * big * p, (0.17 * (1 - q) + 0.03) * big, q < 0.18 ? e.core : q < 0.65 ? e.hot : '120,20,5', p * (1 - q) * 0.7);
    }
  },
  // Three bolts out of the sky, the last the worst
  smite(o, s, e) {
    for (const [i, when] of [1.15, 1.95, 2.65].entries()) {
      const age = s - when, long = i === 2 ? 0.9 : 0.55;
      if (age < 0 || age > long) continue;
      const a = 1 - age / long, seed = i * 17 + Math.floor(age * 8) * 11, [x, y] = e.king;
      for (const from of i === 2 ? [[x - 3, -2], [x, -2], [x + 3, -2]] : [[x + (i ? 2 : -2), -2]]) ray(o, path(from, e.king, 1, 1.1, e.bits, seed + from[0] * 3 | 0, 13), e.hot, e.core, a, i === 2 ? 0.16 : 0.1);
      ring(o, x, y, 0.3 + ease(age / long) * (1.6 + i * 0.6), e.core, a, 0.1 * a + 0.02);
    }
  },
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

export function sign(o, s, what, e, look = lookOf(what)) {
  const draw = what.end ? ENDS[what.end] : look.sign ? POOL[look.sign] : SIGNS[what.kind];
  if (!draw) return;
  const gold = what.style === 'gold';
  o.save();
  draw(o, s, { ...e, pts: e.targets.length ? e.targets : [e.king], hit: gold ? 0.75 : 0.3, end: gold ? 2.6 : 1.4 });
  o.restore();
}

const tint = (...c) => `radial-gradient(circle at var(--x) var(--y), ${c[0]}, ${c[1]} 26%, ${c[2]} 50%, ${c[3]} 82%)`;
// name: over the aura earned. first: a gold one's colours before it ignites. camera: how a gold one's moves
// ('push' in and swing; 'wide', to show what it attacks; 'slow'; 'roll', right round; 'rise', back for what stands up behind it). text, edge: the
// counter's. The rest as LOOK in aurafx.js, over which these go.
export const THEMES = {
  brilliant: { name: 'BRILLIANT', first: ['60,235,205', '#2fe0c4', '#17b59c'], badge: '#17b59c', camera: 'push' },
  bold: { name: 'FEARLESS', hot: '255,105,35', core: '255,225,150', fill: ['#ff7a2a', '#9c2208'], first: ['255,200,90', '#ffc24a', '#e39a1c'], tint: tint('#ffd0a0', '#b3583a', '#5a2318', '#250c08'), badge: '#e2531c', edge: '#7a1c00', plume: 90, bolts: 0, camera: 'push' },
  clutch: { name: 'CLUTCH', hot: '130,205,255', core: '240,250,255', fill: ['#c9f0ff', '#5fb2e6'], tint: tint('#eefaff', '#7fa9c9', '#3d5b7d', '#16243c'), badge: '#4aa3dc', text: '#f2fbff', edge: '#0d4a7c', plume: 0, bolts: 0, camera: 'slow' },
  royal: { name: 'ROYAL FORK', hot: '180,95,255', core: '245,225,255', fill: ['#b566ff', '#6a1fc2'], tint: tint('#ecd2ff', '#8a5fb8', '#46296e', '#1c0f33'), badge: '#8c3fe0', text: '#fbf2ff', edge: '#4a0d8c', plume: 70, bolts: 0, camera: 'wide' },
  double: { name: 'DOUBLE CHECK', hot: '255,235,70', core: '255,255,235', fill: ['#fff06a', '#d0a800'], tint: tint('#fff7b0', '#8d8a58', '#3c4250', '#141824'), badge: '#c79a00', edge: '#6b5200', plume: 40, bolts: 12, camera: 'wide' },
  under: { name: 'UNDERPROMOTION', hot: '255,95,190', core: '215,255,245', fill: ['#ff7ac8', '#b0268a'], tint: tint('#ffd6f0', '#a8568e', '#472a5e', '#170f2c'), badge: '#d63c9c', text: '#fff0fa', edge: '#7a0b56', plume: 30, bolts: 0, camera: 'roll' },
  passant: { name: 'EN PASSANT', hot: '165,255,60', core: '245,255,220', fill: ['#b4f04a', '#4f8f12'], tint: tint('#e4ffb8', '#7fa64e', '#34501f', '#0d160a'), badge: '#5f9c14', text: '#fbfff0', edge: '#2c5200', plume: 110, bolts: 6, camera: 'rise' },
  ascend: { name: 'CORONATION', hot: '255,205,90', core: '255,248,222', fill: ['#ffe08a', '#c98f14'], tint: tint('#fff0c0', '#a08040', '#4d3a18', '#171008'), badge: '#c98f14', edge: '#6e4800', plume: 60, bolts: 0, camera: 'push' },
  standoff: { name: 'STANDOFF', hot: '255,150,60', core: '255,238,205', fill: ['#ffb04a', '#a84a10'], tint: tint('#ffe0b0', '#a5683a', '#4e2812', '#180a05'), badge: '#c25a12', edge: '#5e2000', plume: 30, bolts: 0, camera: 'wide' },
  soul: { name: 'SOUL TAKEN', hot: '150,205,255', core: '245,250,255', fill: ['#d6e6ff', '#7aa0d8'], tint: tint('#f2f7ff', '#93a7c4', '#5f7190', '#3a465c'), badge: '#5c86c4', text: '#f6faff', edge: '#1d3a6b', plume: 20, bolts: 0 },
  great: { name: 'GREAT MOVE', bolts: 0 },
  fork: { name: 'FORK', hot: '60,225,190', core: '225,255,245', fill: ['#36d6b0', '#128a72'], tint: tint('#dcfff5', '#8accb8', '#5b9a8b', '#456f68'), badge: '#139a7e', edge: '#06503f', plume: 40, bolts: 0 },
  promotion: { name: 'PROMOTED', hot: '255,215,110', core: '255,250,220', fill: ['#ffe08a', '#d9a02c'], tint: tint('#fffbe2', '#d8bf84', '#a08a58', '#7a6844'), badge: '#c98f14', edge: '#6e4800', plume: 0, bolts: 0 },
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
  ice: { name: 'FROZEN', hot: '110,195,255', core: '240,250,255', fill: ['#d6f3ff', '#6bb7e8'], tint: tint('#e6f7ff', '#6f98bd', '#2c4a70', '#0c1830'), badge: '#3d95d6', text: '#f2fbff', edge: '#0d4a7c', danger: '#2f7fc0', bolts: 0, plume: 30 },
  burn: { name: 'INCINERATED', hot: '255,110,25', core: '255,235,150', fill: ['#ffb04a', '#c8380a'], tint: tint('#ffd9a8', '#b35a30', '#4e1c10', '#1a0805'), badge: '#dd5a12', edge: '#7a1c00', danger: '#b32a08', bolts: 0 },
  smite: { name: 'SMITTEN', hot: '110,150,255', core: '235,242,255', fill: ['#c8d6ff', '#4a68d8'], tint: tint('#d4deff', '#6472a8', '#262c50', '#0a0c1c'), badge: '#4a68d8', text: '#f2f5ff', edge: '#14257a', danger: '#3348a8', bolts: 6, plume: 60 },
};

// A look's colours from one hue (0 to 360)
function hue(h, more) {
  const rgb = (l, sat = 1) => [0, 8, 4].map(n => { const k = (n + h / 30) % 12, m = sat * Math.min(l, 1 - l); return Math.round(255 * (l - m * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); }).join(',');
  const c = (l, sat) => `rgb(${rgb(l, sat)})`, soft = more.deep ? [0.88, 0.5, 0.25, 0.09] : [0.95, 0.7, 0.53, 0.4];
  return { hot: rgb(0.63), core: rgb(0.94), fill: [c(0.68, 0.9), c(0.38, 0.85)], tint: tint(...soft.map(l => c(l, 0.38))), badge: c(0.42, 0.8), text: c(0.97), edge: c(0.2, 0.9), bolts: 0, plume: 25, ...more };
}
// The other looks of each kind, after its own (THEMES). An odd number in all, so that neither the next move
// of that kind nor the one after repeats a look (see lookOf)
const MORE = {
  check: [hue(205, { name: 'NO ESCAPE', sign: 'cage' }), hue(28, { name: 'CLOSING IN', sign: 'jaws' }), hue(10, { name: 'ON FIRE', sign: 'trail' }), hue(325, { name: 'PANIC', sign: 'pulse' }), hue(268, { name: 'SURROUNDED', sign: 'blades' }), hue(50, { name: 'FOUND YOU', sign: 'spot' })],
  wins: [hue(12, { name: 'STOLEN', sign: 'dragon' }), hue(268, { name: 'TAKEN', sign: 'tiles' }), hue(188, { name: 'YOINK', sign: 'chevrons' }), hue(330, { name: 'COLLECTED', sign: 'orbit' })],
  threat: [hue(222, { name: 'NOWHERE TO GO', sign: 'cage' }), hue(58, { name: 'SPOTTED', sign: 'spot' }), hue(345, { name: 'NERVOUS', sign: 'pulse' }), hue(168, { name: 'EN GARDE', sign: 'blades' })],
  great: [hue(250, { name: 'CALCULATED', sign: 'glyph' }), hue(158, { name: 'PRECISE', sign: 'orbit' }), hue(45, { name: 'FLAWLESS', sign: 'wings' }), hue(345, { name: 'DOMINANT', sign: 'tiles' })],
  fork: [hue(285, { name: 'SPLIT', sign: 'blades' }), hue(36, { name: 'TWO AT ONCE', sign: 'jaws' })],
  promotion: [hue(205, { name: 'ASCENDED', sign: 'wings' }), hue(300, { name: 'REBORN', sign: 'glyph' })],
  // (the rare ones keep their own scene or sign, in other colours)
  ascend: [hue(325, { name: 'LONG LIVE THE QUEEN', deep: true, camera: 'push' }), hue(205, { name: 'CROWNED', deep: true, camera: 'push' })],
  standoff: [hue(14, { name: 'HIGH NOON', deep: true, camera: 'wide' }), hue(42, { name: 'EYE TO EYE', deep: true, camera: 'wide' })],
  soul: [hue(275, { name: 'GONE TO A BETTER PLACE' }), hue(160, { name: 'REST IN PEACE' })],
  // (en passant keeps its own sign, whatever its colours: it's too rare to miss)
  passant: [hue(352, { name: 'HOLY HELL', deep: true, plume: 110, bolts: 6, camera: 'rise' }), hue(188, { name: 'GHOSTED', deep: true, plume: 110, bolts: 6, camera: 'rise' })],
  brilliant: [hue(285, { name: 'GENIUS', sign: 'glyph', deep: true, first: THEMES.brilliant.first, plume: 90, camera: 'roll' }), hue(155, { name: 'MASTERPIECE', sign: 'dragon', deep: true, first: THEMES.brilliant.first, plume: 60, camera: 'slow' }),
    hue(178, { name: 'OVERCHARGED', sign: 'charge', deep: true, plume: 90, camera: 'push' }), hue(24, { name: 'UNSTOPPABLE', sign: 'charge', deep: true, plume: 90, camera: 'wide' })],
  bold: [hue(128, { name: 'UNHINGED', sign: 'dragon', deep: true, camera: 'roll' }), hue(350, { name: 'NO FEAR', sign: 'tiles', deep: true, plume: 90, camera: 'push' })],
  clutch: [hue(45, { name: 'TIME STOPS', sign: 'glyph', deep: true, camera: 'slow' }), hue(215, { name: 'UNSHAKEN', sign: 'wings', deep: true, camera: 'push' })],
  royal: [hue(222, { name: 'ROYAL TRAP', sign: 'cage', deep: true, camera: 'wide' }), hue(350, { name: 'REGICIDE', sign: 'blades', deep: true, camera: 'wide' })],
  double: [hue(20, { name: 'CRUSHED', sign: 'jaws', deep: true, camera: 'wide' }), hue(6, { name: 'CROSSFIRE', sign: 'trail', deep: true, plume: 60, camera: 'wide' })],
  under: [hue(184, { name: 'PLOT TWIST', sign: 'wings', deep: true, camera: 'roll' }), hue(88, { name: 'UNEXPECTED', sign: 'petals', deep: true, camera: 'slow' })],
};
export const LOOKS = Object.fromEntries(Object.entries(THEMES).map(([kind, own]) => [kind, [own, ...MORE[kind]]]));
// turn: counts a side's moves in the game, so its looks go round in order
export const lookOf = ({ kind, end, turn = 0 }) => (end ? ENDINGS[end] : LOOKS[kind]?.[turn % LOOKS[kind].length]) || {};
