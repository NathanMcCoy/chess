// The aura replay's film: what the camera and the scene do from the first move to the last, after the
// videos the site's owner likes. The great moves' own animations are aurafx.js's; this is all between them:
//   the camera    glides after every piece, leaning, zooming and tipping back, never twice the same way
//   the pieces    leave before the beat and land on it, trailing light; a taken one bursts; a great one is
//                 wound up first, lifted and trembling; and a piece that has shone goes on glowing
//   the scene     the board darkens and the sky behind it wakes as the song does, everything beating with it
//   the titles    the opening's name, and the result
//
// auraFilm(stage, { measure }) -> start({ orientation, seed, beat }), act(move, lead), land(move), hand(move),
// title(big, small, seconds), pause(on), stop(). It all runs on one clock of its own, which stops for a pause.
//   Every move has its `hype` (0 to 1), and `drop` (0 to 1) if it lands on one of the song's: the quiet ones are filmed
//   quietly, and everything that can go up goes up for the others, dying away over the few moves after
//   beat()   { phase: 0 to 1 since the last beat, n: which, heat: 0 to 1, drop } of the song, now
//   act      a move is coming, landing in `lead` seconds: { from, to, piece, color, takes, size, king, ply, all }
//   land     it has: { ...the same, check: [the squares giving check], glow: "r,g,b" of a great one's light }
//   hand     the camera is aurafx's for one animation: returns { start, x, y, zoom, tilt }, from where to where
// With reduced motion there is no film: the board stays still, and every call does nothing.
const PIECE = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const TAU = Math.PI * 2;
const PAD = 1;          // the board's canvas reaches a square past it all round
const FLY = 0.24;       // seconds a piece is in the air
const SETTLE = 0.26;    // and how long its double stays, while the board's own piece gets there
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const ease = p => 1 - (1 - clamp(p)) ** 3;
const mix = (a, b, p) => a + (b - a) * p;

// Each film's colours: the squares at night, the sky (top, bottom), its light, and each side's own
const MOODS = [
  { light: [172, 180, 206], dark: [62, 76, 118], sky: ['#050a1c', '#1c3160'], orb: '205,225,255', w: '110,215,255', b: '255,84,60' },
  { light: [190, 176, 208], dark: [84, 62, 122], sky: ['#0d0420', '#43206b'], orb: '226,170,255', w: '255,205,96', b: '190,96,255' },
  { light: [170, 194, 192], dark: [44, 94, 98], sky: ['#02110f', '#0d4a48'], orb: '150,255,226', w: '96,255,214', b: '255,72,124' },
  { light: [208, 184, 172], dark: [120, 66, 60], sky: ['#140403', '#5e1a12'], orb: '255,190,120', w: '255,214,120', b: '255,64,48' },
  { light: [184, 186, 194], dark: [74, 78, 90], sky: ['#060608', '#30333f'], orb: '255,255,255', w: '190,235,255', b: '255,150,60' },
];

// The transform for looking at a point (in squares), as aurafx.js's: the point most of the way to the middle
export const shot = ({ x, y, zoom, tilt, pitch = 0, drop = 0 }) => {
  const flat = `translate(${((4 - x) * 0.8 * zoom * 12.5).toFixed(3)}%, ${((4 - y) * 0.8 * zoom * 12.5 + drop).toFixed(3)}%) `;
  return Math.abs(pitch) < 0.2 ? `${flat}rotate(${tilt.toFixed(3)}deg) scale(${zoom.toFixed(4)})`
    : `perspective(900px) ${flat}rotateX(${pitch.toFixed(3)}deg) rotate(${tilt.toFixed(3)}deg) scale(${zoom.toFixed(4)})`;
};

// How to film a move: which shot, after the last one. Pure, so that it can be tested.
//   { ply, all, to: [x, y], from: [x, y], takes, king: [x, y] | null (in check), force: 0 to 1, how exciting, seed, last }
export function pickShot({ ply, to, from, takes, king, force = 0.5, seed = 0, last = null }) {
  const lean = (ply + seed) % 2 ? 1 : -1, more = ((ply * 7 + seed * 3) % 5) / 5;   // a little different every time
  const near = Math.min(ply < 6 ? 1.08 + ply * 0.04 : 2, 1.16 + 0.55 * force), sway = 0.45 + 0.8 * force;
  const far = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const shots = {
    still: () => ({ x: mix(4, to[0], 0.5), y: mix(4, to[1], 0.5), zoom: 1.08, tilt: lean * 0.8, pitch: 0 }),
    track: () => ({ x: to[0], y: to[1], zoom: near, tilt: lean * (1.5 + 2.5 * more) * sway, pitch: 0 }),
    close: () => ({ x: to[0], y: to[1], zoom: near + 0.42, tilt: lean * (3 + 4 * more), pitch: 0 }),
    low: () => ({ x: to[0], y: to[1], zoom: near + 0.16, tilt: lean * (2 + 3 * more), pitch: 24 + 8 * more }),
    along: () => ({ x: mix(from[0], to[0], 0.6), y: mix(from[1], to[1], 0.6), zoom: clamp(8 / (far + 3.6), 1.1, near + 0.1), tilt: -lean * (3 + 3 * more) * sway, pitch: 0 }),
    wide: () => ({ x: 4, y: 4, zoom: 1.02, tilt: lean * 2.2, pitch: 16 }),
    duel: () => {
      // As close as keeps them both well inside it
      const mid = [0, 1].map(i => (king[i] + to[i]) / 2), out = Math.max(...[king, to].flatMap(p => [0, 1].map(i => Math.abs(p[i] - 4 - (mid[i] - 4) * 0.8))));
      return { x: mid[0], y: mid[1], zoom: clamp(3.2 / out, 0.92, 1.9), tilt: lean * (4 + 3 * more), pitch: 0 };
    },
  };
  const order = king ? ['duel', 'low'] : force < 0.3 ? [['track', 'still'], ['still', 'along'], ['along', 'track'], ['track', 'wide']][(ply + seed) % 4] : takes ? ['close', 'low', 'track'] : ply < 4 ? ['track'] : [['track', 'along', 'low'], ['along', 'low', 'close'], ['low', 'track', 'wide'], ['track', 'close', 'along'], ['wide', 'along', 'track']][(ply + seed) % 5];
  const name = order.find(n => n !== last) || order[0];
  return { name, ...shots[name]() };
}

export function auraFilm(stage, { measure = () => {} } = {}) {
  const cam = stage.querySelector('.aura-cam');
  const make = (cls, tag = 'div', into = stage) => { const e = document.createElement(tag); e.className = cls; e.setAttribute('aria-hidden', 'true'); e.hidden = true; into.append(e); return e; };
  const back = make('film-back', 'canvas'), dust = make('film-dust', 'canvas'), shade = make('film-shade'), card = make('film-title');
  const mid = make('film-mid', 'canvas', cam), crew = make('cg-wrap film-crew', 'div', cam), bars = make('film-bars');
  const big = document.createElement('b'), little = document.createElement('span');
  card.append(big, little);
  stage.prepend(back);
  const parts = [back, dust, shade, card, bars, mid, crew];
  const g = mid.getContext('2d'), b = back.getContext('2d'), d = dust.getContext('2d');

  let f = null;   // the film being shown
  const at = sq => { const c = sq.charCodeAt(0) - 97, r = Number(sq[1]) - 1; return f.orientation === 'b' ? [7 - c + 0.5, r + 0.5] : [c + 0.5, 7 - r + 0.5]; };
  const side = color => f.mood[color];

  // chessground measures itself again after a scroll, which would be of the board as the camera has it
  const hush = e => e.stopImmediatePropagation();
  const watch = new MutationObserver(() => dress());   // the board has just redrawn its pieces: before that's seen
  const resized = () => { if (f) { f.still = 3; cam.style.transform = ''; } };   // stand still while it measures itself

  function start({ orientation, seed = 0, beat }) {
    stop();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || !cam.clientWidth) return;
    measure();
    const css = getComputedStyle(stage), rgb = name => {
      const c = document.createElement('canvas').getContext('2d');
      c.fillStyle = css.getPropertyValue(name).trim() || '#888';
      const hex = c.fillStyle;
      return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) || 0);
    };
    f = {
      orientation, seed, beat, mood: MOODS[seed % MOODS.length], day: { light: rgb('--light-sq'), dark: rgb('--dark-sq') },
      t: 0, then: performance.now(), frame: 0, paused: false, frames: 0, busy: 0, lite: false, still: 0,
      now: { x: 4, y: 4, zoom: 1, tilt: 0, pitch: 0, drop: 0 }, speed: { x: 0, y: 0, zoom: 0, tilt: 0, pitch: 0, drop: 0 },
      want: { x: 4, y: 4, zoom: 1.04, tilt: 0, pitch: 0, drop: 0 }, since: 0, next: null, last: null,
      actor: null, landed: [], bursts: [], glowing: new Map(), hidden: new Set(), level: 0, bars: 0, dusk: 0.1, painted: -1, kick: 0 , card: null,
      motes: Array.from({ length: 34 }, () => [Math.random(), Math.random(), 0.3 + Math.random() * 0.7, Math.random() * TAU]),
      stars: Array.from({ length: 90 }, () => [Math.random(), Math.random() ** 1.4, 0.4 + Math.random(), Math.random() * TAU]),
    };
    const size = cam.clientWidth, sharp = Math.min(2, devicePixelRatio || 1);
    mid.width = mid.height = Math.min(1500, Math.round(size * ((8 + 2 * PAD) / 8) * sharp));
    back.width = back.height = 480;
    dust.width = dust.height = Math.min(700, Math.round(size));
    for (const p of parts) p.hidden = false;
    crew.replaceChildren();
    card.style.opacity = 0;
    stage.classList.add('film');
    stage.style.setProperty('--film-glow', `rgba(${f.mood.orb},0.35)`);
    addEventListener('scroll', hush, { capture: true });
    addEventListener('resize', resized);
    watch.observe(cam.querySelector('cg-board'), { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
    f.frame = requestAnimationFrame(loop);
  }

  function stop() {
    if (!f) return;
    cancelAnimationFrame(f.frame);
    watch.disconnect();
    f = null;
    for (const p of parts) p.hidden = true;
    crew.replaceChildren();
    cam.style.transform = '';
    for (const v of ['--light-sq', '--dark-sq', '--film-glow']) stage.style.removeProperty(v);
    for (const p of cam.querySelectorAll('cg-board piece')) { p.style.visibility = ''; p.style.filter = ''; p.filmed = ''; }
    stage.classList.remove('film');
    removeEventListener('scroll', hush, { capture: true });
    removeEventListener('resize', resized);
    measure();
  }

  // --- What the replay tells it ------------------------------------------------------------------
  function act(m, lead) {
    if (!f) return;
    if (f.actor?.landed !== undefined) { f.landed.push(f.actor); f.actor = null; } else drop();   // (one just down has its moment left)
    const from = at(m.from), to = at(m.to), wound = m.size === 'gold' || m.size === 'mate';
    const next = pickShot({ ply: m.ply, from, to, takes: !!m.takes, king: m.king ? at(m.king) : null, force: Math.max(m.hype, m.drop ? 0.8 : 0, f.level * 0.75), seed: f.seed, last: f.last });
    const flies = m.size !== 'mate';   // the mating piece's flight is aurafx.js's
    const fly = Math.min(FLY, lead * 0.8);
    const double = cls => { const p = document.createElement('piece'); p.className = `${m.color === 'w' ? 'white' : 'black'} ${PIECE[m.piece]} ${cls}`; p.style.opacity = 0; crew.append(p); return p; };
    f.actor = { ...m, a: from, z: to, flies, wound, began: f.t, leaves: f.t + lead - (flies ? fly : 0), lands: f.t + lead, fly, ghosts: f.lite ? [] : [0, 1, 2, 3].map(() => double('ghosted')), el: double('flier') };
    f.next = { at: f.t + lead - fly * 0.9, shot: next };
    // Leaning towards it before it goes: right in, if it's to be a great one
    if (wound) aim({ x: from[0], y: from[1], zoom: 2.05, tilt: (m.ply % 2 ? 1 : -1) * 6, pitch: 0 });
    else if (!f.card) aim({ ...f.want, x: mix(f.want.x, from[0], 0.45), y: mix(f.want.y, from[1], 0.45), drop: 0 });
  }
  function aim(s) { f.want = { drop: 0, ...s }; f.since = f.t; }

  function land(m) {
    if (!f) return;
    const color = side(m.color), [x, y] = at(m.to);
    f.last = f.next?.shot.name || f.last;
    if (f.actor) f.actor.landed = f.t;
    const force = Math.max(m.hype, f.level * 0.5);
    f.level = Math.max(f.level, m.hype < 0.2 ? 0 : Math.min(1, m.hype + 0.3 * m.drop));
    f.kick = Math.max(f.kick, 0.15 + force);
    if (m.drop && m.hype >= 0.3) boom(x, y, m.drop, color);
    // The glow a great move leaves goes where the piece goes, until it's taken
    const glow = m.glow || f.glowing.get(m.from);
    f.glowing.delete(m.from);
    f.glowing.delete(m.takes);
    if (glow) f.glowing.set(m.to, glow);
    if (m.size === 'mate') f.glowing.clear();
    conceal();
    if (m.size === 'mate') return;
    // Its square, lit, with a ring and a spray along the way it was going
    const way = Math.atan2(y - at(m.from)[1], x - at(m.from)[0]), many = Math.round(26 * force), spray = Array.from({ length: many }, () => [way + (Math.random() - 0.5) * 2.4, 1.2 + Math.random() * 4, 0.012 + Math.random() * 0.022]);
    burst(0.65, (o, p, age) => {
      const light = o.createRadialGradient(x, y, 0.1, x, y, 1.5);
      light.addColorStop(0, `rgba(${color},${(0.22 + 0.4 * force) * (1 - p)})`); light.addColorStop(1, `rgba(${color},0)`);
      o.fillStyle = light; o.fillRect(x - 1.5, y - 1.5, 3, 3);
      circle(o, x, y, 0.45 + (0.35 + force) * ease(p), color, (1 - p) * (0.35 + 0.6 * force), 0.06 * (1 - p) + 0.008);
      o.fillStyle = `rgba(${color},${1 - p})`;
      const run = (1 - Math.exp(-5 * age)) / 5;
      for (const [a, v, r] of spray) { o.beginPath(); o.arc(x + Math.cos(a) * (0.4 + v * run), y + Math.sin(a) * (0.4 + v * run), r, 0, TAU); o.fill(); }
    });
    // (a pawn taken en passant is cut in two by aurafx.js instead)
    if (m.takes && !(m.size === 'gold' && m.takes !== m.to)) shatter(at(m.takes), m.color === 'w' ? '#1d1a18' : '#f4efe6', color, force);
    if (m.king) for (const sq of m.check || []) threat(at(sq), at(m.king), sq);
  }

  // A taken piece, in bits
  function shatter([x, y], fill, edge, force) {
    const bits = Array.from({ length: Math.round(9 + 20 * force) }, () => { const a = Math.random() * TAU, v = (1.5 + Math.random() * 5) * (0.6 + 0.7 * force); return { x: x + (Math.random() - 0.5) * 0.5, y: y + (Math.random() - 0.5) * 0.6, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 1.2, spin: (Math.random() - 0.5) * 18, r: Array.from({ length: 4 }, () => 0.05 + Math.random() * 0.11) }; });
    burst(0.9, (o, p, age) => {
      const run = (1 - Math.exp(-3 * age)) / 3;
      o.globalCompositeOperation = 'source-over';
      o.globalAlpha = clamp((1 - p) * 2.2);
      o.fillStyle = fill; o.strokeStyle = `rgba(${edge},0.95)`; o.lineWidth = 0.025;
      for (const h of bits) {
        o.save(); o.translate(h.x + h.vx * run, h.y + h.vy * run + 2 * age * age); o.rotate(h.spin * age);
        o.beginPath(); h.r.forEach((r, i) => o.lineTo(Math.cos(i * 1.57) * r, Math.sin(i * 1.57) * r)); o.closePath(); o.fill(); o.stroke();
        o.restore();
      }
      o.globalAlpha = 1;
      o.globalCompositeOperation = 'lighter';
    });
  }

  // Check: the squares between light up one after another, as far as the king
  function threat([x, y], [kx, ky]) {
    const dx = kx - x, dy = ky - y, straight = !dx || !dy || Math.abs(dx) === Math.abs(dy), steps = straight ? Math.max(Math.abs(dx), Math.abs(dy)) : 1;
    burst(1.15, (o, p, age) => {
      const fade = clamp((1 - p) * 3), head = clamp(age / 0.28) * steps;
      if (straight) for (let i = 1; i < steps; i++) {
        const lit = clamp(head - i + 1);
        if (lit) { o.fillStyle = `rgba(255,40,48,${(0.42 + 0.4 * Math.exp(-Math.abs(head - i))) * lit * fade})`; o.fillRect(x + (dx / steps) * i - 0.5, y + (dy / steps) * i - 0.5, 1, 1); }
      }
      const q = head / steps;
      for (const [w, a, c] of [[0.24, 0.25, '255,50,50'], [0.08, 0.7, '255,120,90'], [0.03, 1, '255,240,220']]) {
        o.strokeStyle = `rgba(${c},${a * fade * 0.8})`; o.lineWidth = w; o.lineCap = 'round';
        o.beginPath(); o.moveTo(x, y); o.lineTo(x + dx * q, y + dy * q); o.stroke();
      }
      if (q >= 1) { const beat = 0.5 + 0.25 * Math.sin(age * 12); o.fillStyle = `rgba(255,30,40,${beat * fade})`; o.fillRect(kx - 0.5, ky - 0.5, 1, 1); circle(o, kx, ky, 0.5 + 1.2 * ease((age - 0.28) / 0.6), '255,90,80', fade * clamp(1 - (age - 0.28) / 0.6), 0.05); }
    });
  }
  // The song's drop, on a move that deserves it: a wave runs out through the squares, twice, rings after it
  function boom(x, y, hard, color) {
    f.kick = 2.5 + 2 * hard;
    streaks();
    burst(1.5, (o, p, age) => {
      for (const [late, bright] of [[0, 0.75], [0.3, 0.4]]) for (let c = 0; c < 8; c++) for (let r = 0; r < 8; r++) {
        const off = Math.hypot(c + 0.5 - x, r + 0.5 - y) - (age - late) * 8.5;
        if (age < late || off > 1.2 || off < -2.4) continue;
        const a = (off > 0 ? 1 - off / 1.2 : 1 + off / 2.4) * bright * hard * (1 - p);
        o.fillStyle = `rgba(${(c + r) % 2 ? f.mood.orb : color},${a})`;
        o.fillRect(c + 0.03, r + 0.03, 0.94, 0.94);
      }
      for (const [late, reach, wide] of [[0, 8, 0.28], [0.12, 6, 0.14], [0.3, 7, 0.1]]) { const q = clamp((age - late) / 0.8); if (q) circle(o, x, y, reach * ease(q), f.mood.orb, (1 - q) * 0.9, wide * (1 - q) + 0.02); }
    });
  }

  // On a drop: lines of light from the middle outwards, over the picture
  function streaks() { f.lines = { at: f.t, all: Array.from({ length: 80 }, () => [Math.random() * TAU, 0.25 + Math.random() * 0.3, 0.4 + Math.random() * 0.9]) }; }

  const burst = (life, draw) => { if (!f.lite) f.bursts.push({ at: f.t, life, draw }); };
  function circle(o, x, y, r, rgb, a, w) { if (a <= 0 || r <= 0) return; o.strokeStyle = `rgba(${rgb},${a})`; o.lineWidth = w; o.beginPath(); o.arc(x, y, r, 0, TAU); o.stroke(); }

  function hand(m) {
    if (!f) return null;
    const [x, y] = at(m.to), start = cam.style.transform || shot(f.now);
    const rest = m.size === 'mate' ? { x: 4, y: 4, zoom: 1, tilt: 0 } : { x, y, zoom: 1.3, tilt: (m.ply % 2 ? 1 : -1) * 2 };
    aim({ ...rest, pitch: 0 });
    f.now = { ...f.want };
    for (const k in f.speed) f.speed[k] = 0;
    f.next = null;
    if (f.card) f.card.end = Math.min(f.card.end, f.t + 0.15);
    return { start, ...rest };
  }

  function title(text, under, seconds) {
    if (!f) return;
    big.textContent = text;
    little.textContent = under || '';
    little.hidden = !under;
    f.card = { at: f.t, end: f.t + seconds };
    f.next = null;
    aim({ x: 4, y: 4, zoom: 0.94, tilt: 0, pitch: 40, drop: 21 });
  }

  // The user has gone somewhere else in the game: nothing is in the air any more
  function drop(m = f?.actor) {
    if (!m) return;
    m.el.remove();
    for (const el of m.ghosts) el.remove();
    f.landed = f.landed.filter(a => a !== m);
    if (f.actor === m) f.actor = null;
    conceal();
  }
  // The squares whose own piece is out of sight, for its double
  function conceal() {
    f.hidden.clear();
    for (const m of [...f.landed, f.actor]) {
      if (!m || (m.landed === undefined ? !m.up : !m.flies || m.promotes)) continue;
      f.hidden.add(m.from);
      if (m.landed !== undefined) f.hidden.add(m.to);
    }
    dress();
  }
  function cut() { if (!f) return; for (const m of [...f.landed, f.actor]) drop(m || undefined); f.next = null; f.glowing.clear(); f.bursts.length = 0; dress(); }

  function pause(on) {
    if (!f || f.paused === on) return;
    f.paused = on;
    if (!on) f.then = performance.now();
  }

  // --- Every frame --------------------------------------------------------------------------------
  function loop() {
    if (!f) return;
    f.frame = requestAnimationFrame(loop);
    const real = performance.now(), dt = f.paused ? 0 : (real - f.then) / 1000;
    f.then = real;
    if (f.still) { f.still--; if (!f.still) measure(); return; }
    if (f.paused) return;
    f.t += dt;
    // A device that can't keep up gets the camera and the pieces, without the drawing
    f.frames++;
    f.busy += dt;
    if (f.frames === 45) { if (!f.lite && f.busy / 45 > 1 / 26) { f.lite = true; mid.hidden = back.hidden = dust.hidden = true; f.bursts.length = 0; } f.frames = f.busy = 0; }
    const hot = f.beat();
    f.level *= Math.exp(-dt / 2.6);
    if (f.next && f.t >= f.next.at) { if (!f.card) aim(f.next.shot); f.last = f.next.shot.name; f.next = null; }
    if (f.card && f.t > f.card.end) f.card = null;
    look(dt, hot);
    paint(dt, hot);
    for (const m of [...f.landed, f.actor]) if (m) fly(m);
    if (!f.lite) { sky(hot); motes(hot, dt); board(); }
    if (f.card) {
      const p = f.t - f.card.at, left = f.card.end - f.t;
      card.style.opacity = clamp(Math.min(p / 0.35, left / 0.35)).toFixed(3);
      card.style.transform = `translate(-50%, -50%) scale(${(1.12 - 0.12 * ease(p / 0.6) + p * 0.012).toFixed(4)})`;
    } else card.style.opacity = 0;
  }

  // The camera: each part of it eased towards where it's wanted, from whatever it was doing
  function look(dt, hot) {
    const quick = { x: 8.5, y: 8.5, zoom: 7, tilt: 5.5, pitch: 5, drop: 6 }, up = f.level, haste = 0.68 + 0.45 * Math.max(up, f.actor?.hype || 0);   // unhurried in the quiet
    for (const k in quick) {
      const w = quick[k] * haste, off = f.now[k] - f.want[k], y = f.speed[k] + w * off, e = Math.exp(-w * dt);
      f.now[k] = f.want[k] + (off + y * dt) * e;
      f.speed[k] = (f.speed[k] - w * y * dt) * e;
    }
    f.kick *= Math.exp(-6 * dt);
    const held = Math.min(3, f.t - f.since), beat = Math.exp(-5 * hot.phase) * (0.002 + 0.006 * hot.heat + 0.022 * up), shake = f.kick > 1 ? (f.kick - 1) * 0.05 : 0;   // still creeping in, held by a hand, bumped by the beat
    cam.style.transform = shot({ ...f.now, x: f.now.x + Math.sin(f.t * 0.9) * 0.06 + (Math.random() - 0.5) * shake, y: f.now.y + Math.sin(f.t * 0.7 + 2) * 0.06 + (Math.random() - 0.5) * shake, tilt: f.now.tilt + Math.sin(f.t * 0.8 + 1) * 0.5,
      zoom: f.now.zoom * (1 + held * (f.actor?.wound ? 0.05 : 0.008) + beat + f.kick * 0.026) });
  }

  // Day to night, as the song wakes: the squares themselves, so the pieces stay bright
  function paint(dt, hot) {
    const wound = f.actor?.wound && f.actor.landed === undefined, want = wound ? 1 : Math.max(Math.min(1, f.level * 1.3), 0.08 + 0.24 * hot.heat);
    f.dusk = mix(f.dusk, want, 1 - Math.exp(-(want > f.dusk ? 4 : 0.9) * dt));
    // The picture narrows as a great one gathers, and opens again after
    f.bars = mix(f.bars, wound ? 1 : 0, 1 - Math.exp(-(wound ? 4 : 2.2) * dt));
    bars.style.setProperty('--shut', f.bars.toFixed(3));
    const step = Math.round(f.dusk * 40);
    if (step === f.painted) return;
    f.painted = step;
    for (const k of ['light', 'dark']) stage.style.setProperty(`--${k}-sq`, `rgb(${f.day[k].map((v, i) => Math.round(mix(v, f.mood[k][i], step / 40))).join()})`);
    shade.style.opacity = (0.1 + 0.85 * f.dusk).toFixed(2);
  }

  // The board's own pieces: hidden while their doubles fly, glowing if they've earned it
  function dress() {
    if (!f) return;
    for (const p of cam.querySelectorAll('cg-board piece')) {
      const hide = f.hidden.has(p.cgKey) ? 'hidden' : '', rgb = f.glowing.get(p.cgKey), glow = rgb ? `drop-shadow(0 0 2px rgb(${rgb})) drop-shadow(0 0 7px rgb(${rgb}))` : '';
      if (p.filmed === hide + glow && p.style.visibility === hide) continue;
      p.filmed = hide + glow;
      p.style.visibility = hide;
      p.style.filter = glow;
    }
  }

  function fly(m) {
    if (m.landed !== undefined && (f.t > m.landed + SETTLE || m.promotes || !m.flies)) return drop(m);
    if (f.t < m.leaves && !m.wound) return;
    if (!m.up) { m.up = true; conceal(); }
    const p = m.flies ? clamp((f.t - m.leaves) / m.fly) : 0, [ax, ay] = m.a, [zx, zy] = m.z;
    // Wound up: lifted, trembling harder and harder, a queen or rook turning on the spot
    const wind = m.wound ? clamp((f.t - m.began) / Math.max(0.1, m.leaves - m.began)) : 0, shiver = p ? 0 : wind * wind * 5;
    const turn = m.wound && 'qr'.includes(m.piece) ? 360 * ease(wind) * (m.lands - m.began > 0.8 ? 2 : 1) : 0;
    const going = m.takes ? p ** 2.2 : p < 0.5 ? 2 * p * p : 1 - 2 * (1 - p) ** 2;   // onto a piece, it comes down hard
    const force = Math.max(m.hype, f.level * 0.5), high = (m.piece === 'n' ? 0.32 : 0.14) + 0.3 * force, squash = m.landed !== undefined ? 0.14 * Math.exp(-14 * (f.t - m.landed)) : 0;
    const put = (el, q, size, extra = '') => { el.style.transform = `translate(${(mix(ax, zx, q) - 0.5) * 100}%, ${(mix(ay, zy, q) - 0.5) * 100}%) ${extra}scale(${size.toFixed(3)})`; };
    const lift = 1 + 0.3 * ease(wind) * (1 - p) + high * Math.sin(Math.PI * p) + squash;
    put(m.el, going, lift, `${shiver ? `translate(${((Math.random() - 0.5) * shiver).toFixed(1)}%, ${((Math.random() - 0.5) * shiver).toFixed(1)}%) ` : ''}${turn % 360 ? `perspective(300px) rotateY(${turn.toFixed(1)}deg) ` : ''}`);
    m.el.style.opacity = 1;
    m.el.style.filter = m.wound || m.landed === undefined ? `drop-shadow(0 ${(8 * Math.sin(Math.PI * p) + 1).toFixed(1)}px ${(5 + 6 * wind).toFixed(1)}px rgba(${m.wound ? side(m.color) : '0,0,0'},${m.wound ? 0.95 : 0.45}))` : '';
    m.ghosts.forEach((el, i) => {
      const q = clamp((f.t - (i + 1) * 0.035 - m.leaves) / m.fly), old = m.landed === undefined ? 1 : clamp(1 - (f.t - m.landed) / 0.16);
      put(el, m.takes ? q ** 2.2 : q < 0.5 ? 2 * q * q : 1 - 2 * (1 - q) ** 2, lift * 0.97);
      el.style.opacity = p > 0 ? ((0.12 + 0.35 * force) * (1 - i / 4) * old).toFixed(3) : 0;
    });
  }

  // On the board: the trail of what's flying, the gathering light of what's about to, the bursts, the glows
  function board() {
    const k = mid.width / (8 + 2 * PAD);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, mid.width, mid.height);
    g.setTransform(k, 0, 0, k, PAD * k, PAD * k);
    g.globalCompositeOperation = 'lighter';
    for (const m of [...f.landed, f.actor]) {
      if (!m) continue;
      const color = side(m.color), [ax, ay] = m.a, [zx, zy] = m.z, p = clamp((f.t - m.leaves) / m.fly), old = m.landed === undefined ? 1 : clamp(1 - (f.t - m.landed) / SETTLE);
      if (m.flies && p > 0) {
        const q = m.takes ? p ** 2.2 : p < 0.5 ? 2 * p * p : 1 - 2 * (1 - p) ** 2, hx = mix(ax, zx, q), hy = mix(ay, zy, q), tail = clamp(q - 0.75 - (1 - old), 0, 1), tx = mix(ax, hx, 1 - old + tail * 0.4), ty = mix(ay, hy, 1 - old + tail * 0.4);
        const beam = g.createLinearGradient(tx, ty, hx + 0.001, hy);
        beam.addColorStop(0, `rgba(${color},0)`); beam.addColorStop(1, `rgba(${color},${(0.2 + 0.7 * Math.max(m.hype, f.level * 0.5)) * old})`);
        g.strokeStyle = beam; g.lineCap = 'round';
        for (const w of [0.7, 0.36, 0.1]) { g.lineWidth = w * old; g.beginPath(); g.moveTo(tx, ty); g.lineTo(hx, hy); g.stroke(); }
      }
      if (m.wound && m.landed === undefined && !(p > 0)) {
        const wind = clamp((f.t - m.began) / Math.max(0.1, m.leaves - m.began));
        const light = g.createRadialGradient(ax, ay, 0.05, ax, ay, 1.9);
        light.addColorStop(0, `rgba(${color},${0.75 * wind})`); light.addColorStop(1, `rgba(${color},0)`);
        g.fillStyle = light; g.fillRect(ax - 2, ay - 2, 4, 4);
        circle(g, ax, ay, 0.55 + 1.9 * (1 - ease(wind)), color, wind, 0.05);
        g.lineWidth = 0.03;
        for (let i = 0; i < 26; i++) {   // drawn in from all round
          const a = i * 2.4 + f.seed, q = (f.t * 1.9 + i * 0.37) % 1, r = 0.5 + 2.3 * (1 - q);
          g.strokeStyle = `rgba(${color},${q * wind * 0.9})`;
          g.beginPath(); g.moveTo(ax + Math.cos(a) * r, ay + Math.sin(a) * r); g.lineTo(ax + Math.cos(a) * (r + 0.3), ay + Math.sin(a) * (r + 0.3)); g.stroke();
        }
      }
    }
    for (const [sq, rgb] of f.glowing) {   // wisps, rising
      if (f.hidden.has(sq)) continue;
      const [x, y] = at(sq);
      g.strokeStyle = `rgba(${rgb},0.55)`; g.lineWidth = 0.035; g.strokeRect(x - 0.48, y - 0.48, 0.96, 0.96);
      for (let i = 0; i < 9; i++) {
        const q = (f.t * (0.5 + (i % 3) * 0.16) + i * 0.29) % 1, wx = x + Math.sin(i * 2.1 + f.t * 2) * 0.38 * (1 - q * 0.4), wy = y + 0.4 - q * 1.25, r = 0.17 * (1 - q) + 0.03;
        const wisp = g.createRadialGradient(wx, wy, 0, wx, wy, r);
        wisp.addColorStop(0, `rgba(${rgb},${0.6 * Math.sin(Math.PI * q)})`); wisp.addColorStop(1, `rgba(${rgb},0)`);
        g.fillStyle = wisp; g.fillRect(wx - r, wy - r, 2 * r, 2 * r);
      }
    }
    f.bursts = f.bursts.filter(s => f.t < s.at + s.life);
    for (const s of f.bursts) s.draw(g, (f.t - s.at) / s.life, f.t - s.at);
  }

  // Behind the board: a sky, its light turning and beating with the song, moving against the camera
  function sky(hot) {
    const n = 480, { mood } = f, slide = (4 - f.now.x) * 5, rise = (4 - f.now.y) * 5 + f.now.drop, pulse = Math.exp(-4 * hot.phase) * (0.05 + 0.1 * hot.heat + 0.45 * f.level);
    const air = b.createLinearGradient(0, 0, 0, n);
    air.addColorStop(0, mood.sky[0]); air.addColorStop(1, mood.sky[1]);
    b.globalCompositeOperation = 'source-over';
    b.fillStyle = air; b.fillRect(0, 0, n, n);
    b.globalCompositeOperation = 'lighter';
    const ox = n / 2 + slide, oy = n * 0.16 + rise * 0.5, glow = b.createRadialGradient(ox, oy, 4, ox, oy, n * 0.62);
    glow.addColorStop(0, `rgba(${mood.orb},${0.6 + pulse})`); glow.addColorStop(0.09, `rgba(${mood.orb},${0.32 + pulse * 0.6})`); glow.addColorStop(1, `rgba(${mood.orb},0)`);
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * TAU + f.t * 0.12, w = 0.05 + 0.05 * Math.sin(i * 5);
      b.fillStyle = `rgba(${mood.orb},${0.045 + pulse * 0.1})`;
      b.beginPath(); b.moveTo(ox, oy); b.lineTo(ox + Math.cos(a - w) * n, oy + Math.sin(a - w) * n); b.lineTo(ox + Math.cos(a + w) * n, oy + Math.sin(a + w) * n); b.fill();
    }
    b.fillStyle = glow; b.fillRect(0, 0, n, n);
    for (const [x, y, r, turn] of f.stars) {
      b.fillStyle = `rgba(255,255,255,${0.35 + 0.35 * Math.sin(f.t * 1.7 + turn)})`;
      b.fillRect((x * n + slide * r + n) % n, (y * n + rise * r + n) % n, r * 1.6, r * 1.6);
    }
  }

  // In front of everything: embers drifting up, quicker as the song heats
  function motes(hot, dt) {
    const n = dust.width;
    d.clearRect(0, 0, n, n);
    d.globalCompositeOperation = 'lighter';
    for (const mote of f.motes) {
      mote[1] = (mote[1] - dt * (0.02 + 0.04 * hot.heat + 0.4 * f.level) * mote[2] + 1) % 1;
      const x = ((mote[0] + Math.sin(f.t * 0.6 + mote[3]) * 0.03 + (4 - f.now.x) * 0.03 * mote[2] + 2) % 1) * n, r = mote[2] * n * (0.0035 + 0.0035 * f.level);
      d.fillStyle = `rgba(${mote[3] > 3 ? f.mood.w : f.mood.b},${(0.12 + 0.2 * hot.heat + 0.65 * f.level) * mote[2]})`;
      d.beginPath(); d.arc(x, mote[1] * n, r, 0, TAU); d.fill();
    }
    const age = f.lines ? f.t - f.lines.at : 9;
    if (age < 0.5) for (const [a, from, long] of f.lines.all) {
      const r = from + ease(age / 0.5) * 0.5, p = age / 0.5;
      d.strokeStyle = `rgba(${f.mood.orb},${(1 - p) * 0.55})`; d.lineWidth = n * 0.004 * (1 - p) + 0.5;
      d.beginPath(); d.moveTo(n / 2 + Math.cos(a) * r * n, n / 2 + Math.sin(a) * r * n); d.lineTo(n / 2 + Math.cos(a) * (r + 0.18 * long) * n, n / 2 + Math.sin(a) * (r + 0.18 * long) * n); d.stroke();
    }
  }

  return { start, stop, act, land, hand, title, cut, pause, get on() { return !!f; }, get lite() { return !!f?.lite; }, get last() { return f?.last; } };
}
