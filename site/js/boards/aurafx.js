// Aura effects: the animations of great moves, over the square board, after a video the site's owner likes:
//   book, best   small ones: a glint on the square, nothing else moves
//   blue   the move flashes, the camera leans in a little
//   gold   a sacrifice: a flash, its square lit (teal if brilliant), then it catches fire, the board
//          goes dark around it, and it pulses as the camera swings
//   mate   the piece flips through the air to its square; then one of eight endings: chains snap onto the
//          king one by one, he cracks, and shatters; or those in aurasigns.js
// Within those, every kind of move has several looks (colours, name, sign: aurasigns.js), taken in turn.
// All but the small ones spill off the board: the page goes dark and shakes, sparks and rings cross it,
// and the aura earned is counted up. Whole-board flashes stay at three a second at most (the usual
// safety limit for photosensitive epilepsy), and a device set to reduce motion gets the light only.
//
//   <div class="aura-stage"> (clips)  >  <div class="aura-cam"> (the camera)  >  the board
//
// play(what, { orientation, camera, rate, rest }) shows one (rate: how fast, to land on a song's beat; rest: where the
// replay's own camera is, and where it wants it after, see aurafilm.js; power: how much of it, 1 as usual), and resolves when it's over; stop() ends it at
// once, pause(on) holds it.
// The board underneath is never changed, so a move can arrive meanwhile. While the camera has moved,
// squares aren't where they look: a press on the board then just ends the animation.
import { behind, lookOf, sign } from './aurasigns.js';
import { SCENES } from './aurascenes.js';

const PIECE = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
// ms: how long; hot, core: the light's colours; fill: the square's (first: before a gold one ignites)
const LOOK = {
  gold: { ms: 2700, hot: '255,190,70', core: '255,236,170', fill: ['#e8892a', '#b8541a'], sparks: 200, plume: 130, bolts: 7 },
  mate: { ms: 4300, hot: '255,70,60', core: '255,225,120', fill: ['#d8e63a', '#7fb82a'], sparks: 200, plume: 130, bolts: 8 },
  blue: { ms: 1500, hot: '110,205,255', core: '225,246,255', fill: ['#4fb8f5', '#2a8ad8'], sparks: 90, plume: 60, bolts: 3 },
  best: { ms: 800, hot: '140,225,90', core: '235,255,215', fill: ['#8fd14f', '#5fa32c'], sparks: 16, plume: 0, bolts: 0, small: true },
  book: { ms: 750, hot: '214,170,115', core: '255,240,215', fill: ['#c79a66', '#9a6f42'], sparks: 0, plume: 0, bolts: 0, small: true },
};
const AURA = { mate: 80000, brilliant: 8000, bold: 5000, clutch: 6000, royal: 9000, double: 7000, under: 10000, great: 2000, fork: 1500, promotion: 1200, passant: 50000, ascend: 25000, standoff: 15000, soul: 9000, wins: 1000, threat: 800, check: 700 };
const CALM_MS = 1500;                          // with reduced motion: the light only
const IGNITE = 0.45;                           // gold: when the square catches fire (seconds)
const LAND = 0.7, CHAINS = [1.05, 1.18, 1.31, 1.44], CRACK = 1.95, SHATTER = 2.65;   // mate
const CUT = 0.75, BURST = 1.45;                // en passant: the pawn it takes
const CORNERS = [[-1, -0.75], [1, -0.7], [-1, 0.75], [1, 0.85]];   // where the chains come from
const PAD = 2;                                 // the canvases reach this many squares past the board
const ease = p => 1 - (1 - clamp(p, 0, 1)) ** 3;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function auraFx(stage) {
  const cam = stage.querySelector('.aura-cam');
  const make = (cls, tag = 'div') => { const e = document.createElement(tag); e.className = cls; return e; };
  const layer = make('aura-layer');
  const tint = make('aura-tint'), canvas = make('aura-canvas', 'canvas'), over = make('aura-canvas', 'canvas'), pieces = make('cg-wrap aura-pieces'), badge = make('aura-badge');
  layer.setAttribute('aria-hidden', 'true');
  tint.setAttribute('aria-hidden', 'true');
  layer.append(canvas, pieces, over, badge);   // over: what's in front of the pieces
  layer.hidden = tint.hidden = true;
  cam.append(tint, layer);   // the tint on its own: it multiplies the board under it, which it couldn't from inside the layer

  // Over the board and its camera: a scene (aurascenes.js)
  const screen = make('aura-scene', 'canvas');
  screen.setAttribute('aria-hidden', 'true');
  screen.hidden = true;
  stage.append(screen);

  // Over the whole page, never in the way of a press: sparks and rings, and the aura earned
  const page = make('aura-page'), sky = make('aura-sky', 'canvas'), earned = make('aura-earned');
  page.setAttribute('aria-hidden', 'true');
  page.append(sky, earned);
  page.hidden = true;
  document.body.append(page);
  // One soft round flame, drawn many times over for the plume
  const puffs = {};
  function puff(rgb) {
    if (puffs[rgb]) return puffs[rgb];
    const c = make('', 'canvas'), x = c.getContext('2d');
    c.width = c.height = 64;
    const f = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    f.addColorStop(0, `rgba(${rgb},0.55)`); f.addColorStop(0.4, `rgba(${rgb},0.22)`); f.addColorStop(1, `rgba(${rgb},0)`);
    x.fillStyle = f;
    x.fillRect(0, 0, 64, 64);
    return (puffs[rgb] = c);
  }

  // The pieces' own pictures, for drawing on a canvas: as they are, or (rgb) their outline filled with a colour
  const photos = {}, painted = {};
  for (const type of 'pnbrq') for (const color of 'wb') {
    const p = document.createElement('piece'), img = new Image();
    p.className = `${color === 'w' ? 'white' : 'black'} ${PIECE[type]}`;
    pieces.append(p);
    img.src = getComputedStyle(p).backgroundImage.slice(5, -2);
    p.remove();
    photos[color + type] = img;
  }
  function art(type, color, rgb = '') {
    const key = color + type + rgb, img = photos[color + type];
    if (painted[key] || !img.complete || !img.naturalWidth) return painted[key] || null;
    const c = make('', 'canvas'), x = c.getContext('2d');
    c.width = c.height = 720;
    x.drawImage(img, 0, 0, 720, 720);
    if (rgb) { x.globalCompositeOperation = 'source-in'; x.fillStyle = `rgb(${rgb})`; x.fillRect(0, 0, 720, 720); }
    return (painted[key] = c);
  }

  let slow = false;    // this device can't keep up with the full drawing: a lighter one from then on
  let now = null;      // what's playing: { done, moves: [Animation], frame, timer, camera }
  let swallow = false; // the press that ended an animation does nothing else

  // Held, or let go again from where it was
  function pause(on) {
    if (!now || !!now.held === on) return;
    const t = performance.now();
    if (on) {
      now.held = t;
      clearTimeout(now.timer);
      cancelAnimationFrame(now.frame);
      for (const a of now.moves) a.pause();
    } else {
      now.began += t - now.held;
      now.held = 0;
      for (const a of now.moves) a.play();
      now.timer = setTimeout(stop, now.began + now.long - t);
      now.draw();
    }
  }

  function stop() {
    if (!now) return;
    const n = now;
    now = null;
    clearTimeout(n.timer);
    cancelAnimationFrame(n.frame);
    for (const a of n.moves) a.cancel();
    layer.hidden = tint.hidden = page.hidden = screen.hidden = true;
    stage.classList.remove('on');
    delete stage.dataset.aura;
    n.done();
  }

  stage.addEventListener('pointerdown', e => {
    swallow = !!now?.camera;
    stop();
    if (swallow) { e.stopImmediatePropagation(); e.preventDefault(); }
  }, { capture: true });
  for (const type of ['mousedown', 'touchstart', 'click', 'contextmenu']) {
    stage.addEventListener(type, e => { if (swallow) { e.stopImmediatePropagation(); if (e.cancelable) e.preventDefault(); } }, { capture: true, passive: false });
  }

  function play(what, { orientation = 'w', camera = true, rate = 1, rest = null, power = 1 } = {}) {
    stop();
    const size = cam.clientWidth;
    if (!size || document.hidden) return Promise.resolve();
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const look = { ...LOOK[what.style], ...lookOf(what) }, { small = false } = look;
    if (calm || small) camera = false;
    const scene = camera ? SCENES[what.kind] : null;
    const mate = what.style === 'mate' && !calm, gold = what.style === 'gold', passing = what.kind === 'passant' && !calm;
    // A square's column and row on screen, 0 to 7
    const at = sq => { const f = sq.charCodeAt(0) - 97, r = Number(sq[1]) - 1; return orientation === 'b' ? [7 - f, r] : [f, 7 - r]; };
    const [col, row] = at(what.to);
    const cx = col + 0.5, cy = row + 0.5;

    stage.classList.add('on');
    stage.dataset.aura = what.kind;
    stage.dataset.end = what.end || '';
    layer.className = `aura-layer ${what.style}`;
    tint.className = `aura-tint ${what.style}`;
    badge.style.backgroundColor = look.badge || '';
    tint.style.background = look.tint || '';
    layer.hidden = false;
    tint.hidden = small;
    tint.style.setProperty('--x', `${cx * 12.5}%`);
    tint.style.setProperty('--y', `${cy * 12.5}%`);

    // The piece again, over its burning square, and those it threatens (or the mated king)
    const marked = what.style === 'mate' ? [{ square: what.king, piece: 'k' }] : what.targets;
    const copy = (sq, type, color, cls) => {
      const p = document.createElement('piece'), [c, r] = at(sq);
      p.className = `${color === 'w' ? 'white' : 'black'} ${PIECE[type]} ${cls}`;
      p.style.left = `${c * 12.5}%`;
      p.style.top = `${r * 12.5}%`;
      return p;
    };
    const hero = copy(what.to, what.piece, what.color, 'hero');
    pieces.replaceChildren(...marked.map(t => copy(t.square, t.piece, what.color === 'w' ? 'b' : 'w', 'target')), hero);
    badge.textContent = what.badge;
    badge.style.left = `${clamp((col + 1) * 12.5, 0, 97)}%`;
    badge.style.top = `${clamp(row * 12.5, 3, 100)}%`;

    const ms = small ? look.ms : calm ? CALM_MS : look.ms, moves = [];
    const t = s => clamp((s * 1000) / ms, 0, 1);   // seconds to a keyframe's offset
    const run = (el, frames) => moves.push(el.animate(frames, { duration: ms / rate, fill: 'both' }));
    const outAt = 1 - (small ? 280 : 380) / ms;
    const [fromCol, fromRow] = at(what.from);
    const shown = small ? Math.min(1, power) : 1;
    run(layer, [{ opacity: 0 }, { opacity: shown, offset: t(0.1) }, { opacity: shown, offset: outAt }, { opacity: 0 }]);
    // The dark falls as gold ignites; on a mate as the piece comes down
    const dark = calm ? 0.1 : gold ? IGNITE + 0.25 : mate ? LAND : 0.15;
    if (!small) run(tint, [{ opacity: 0 }, { opacity: calm ? 0 : 0.25, offset: t(dark * 0.5) }, { opacity: 1, offset: t(dark) }, { opacity: 1, offset: outAt }, { opacity: 0 }]);
    if (!calm) {
      const pop = mate ? LAND : 0.08;
      const b = 'translate(-50%,-50%) ';
      run(badge, [{ transform: `${b}scale(0)` }, { transform: `${b}scale(0)`, offset: t(pop) }, { transform: `${b}scale(1.4)`, offset: t(pop + 0.12) }, { transform: `${b}scale(1)`, offset: t(pop + 0.22) }, { transform: `${b}scale(1)` }]);
    }
    if (mate) {
      // End over end from where it stood, rising towards you on the way
      const dx = (fromCol - col) * 100, dy = (fromRow - row) * 100;
      const fly = (p, turn, size) => `perspective(400px) translate(${dx * (1 - p)}%, ${dy * (1 - p)}%) rotateX(${turn}deg) scale(${size})`;
      run(hero, [
        { transform: fly(0, 0, 1) }, { transform: fly(0.12, -80, 1.35), offset: t(LAND * 0.3) }, { transform: fly(0.45, -190, 1.6), offset: t(LAND * 0.6) },
        { transform: fly(1, -360, 1.15), offset: t(LAND) }, { transform: fly(1, -360, 1.05), offset: t(LAND + 0.15) }, { transform: fly(1, -360, 1.1), offset: outAt }, { transform: fly(1, -360, 1) },
      ]);
      const king = pieces.querySelector('.target');
      const goes = (el, from, to, start, end) => run(el, [{ opacity: 1, transform: from }, { opacity: 1, transform: from, offset: t(start), easing: 'ease-in' }, { opacity: 1, transform: to, offset: t(end) },
        { opacity: 0, transform: to, offset: t(end + 0.02) }, { opacity: 0, transform: from, offset: outAt }, { opacity: 1, transform: from }]);
      if (what.end === 'slash') {
        // Cut from corner to corner, the halves sliding apart
        const half = king.cloneNode();
        king.after(half);
        king.style.clipPath = 'polygon(0 0, 100% 0, 0 100%)';
        half.style.clipPath = 'polygon(100% 0, 100% 100%, 0 100%)';
        goes(king, 'none', 'translate(-20%, -20%) rotate(-13deg)', CRACK + 0.05, SHATTER);
        goes(half, 'none', 'translate(20%, 20%) rotate(13deg)', CRACK + 0.05, SHATTER);
      } else if (what.end === 'void') goes(king, 'rotate(0deg) scale(1)', 'rotate(760deg) scale(0)', CHAINS[1], SHATTER - 0.15);
      else if (what.end === 'dust') goes(king, 'rotate(0deg)', 'translate(30%, 22%) rotate(90deg)', CRACK - 0.2, SHATTER - 0.05);
      else goes(king, 'none', 'none', CRACK, SHATTER);
    } else if (!calm) {
      if (passing) {
        // The pawn it went past, back for a moment: it shivers, is cut in two along the sign's line, and bursts
        const gone = what.to[0] + what.from[1], lean = Math.sign(cx - fromCol - 0.5), them = what.color === 'w' ? 'b' : 'w';
        for (const side of [-1, 1]) {
          const half = copy(gone, 'p', them, 'victim'), apart = far => `translate(${side * lean * far * 0.55}%, ${side * far}%) rotate(${side * lean * far * 0.7}deg)`;
          half.style.clipPath = (side < 0) === (lean > 0) ? (lean > 0 ? 'polygon(0 0, 100% 0, 100% 14%, 0 86%)' : 'polygon(0 14%, 100% 86%, 100% 100%, 0 100%)') : (lean > 0 ? 'polygon(0 86%, 100% 14%, 100% 100%, 0 100%)' : 'polygon(0 0, 100% 0, 100% 86%, 0 14%)');
          hero.before(half);
          run(half, [{ opacity: 1, transform: 'none' }, ...Array.from({ length: 10 }, (_, i) => ({ opacity: 1, transform: `translate(${(i % 2 ? 1 : -1) * (1 + i * 0.35)}%, 0)`, offset: t(0.25 + i * 0.045) })),
            { opacity: 1, transform: 'none', offset: t(CUT), easing: 'cubic-bezier(.1,.8,.3,1)' }, { opacity: 1, transform: apart(20), offset: t(CUT + 0.25) }, { opacity: 1, transform: apart(27), offset: t(BURST) },
            { opacity: 0, transform: apart(90), offset: t(BURST + 0.16) }, { opacity: 0, transform: apart(90) }]);
        }
      }
      const beat = gold ? [[IGNITE + 0.3, 1.5], [IGNITE + 1, 1.45]] : [];
      run(hero, [{ transform: 'scale(1)' }, { transform: `scale(${small ? 1.12 : 1.3})`, offset: t(0.1) }, { transform: 'scale(1.05)', offset: t(0.25) },
        ...beat.flatMap(([when, big]) => [{ transform: 'scale(1.08)', offset: t(when - 0.05) }, { transform: `scale(${big})`, offset: t(when) }, { transform: 'scale(1.1)', offset: t(when + 0.25) }]),
        { transform: 'scale(1.08)', offset: outAt }, { transform: 'scale(1)' }]);
    }
    if (camera) {
      // Looking at a point (in squares), most of the way to putting it in the middle
      const pose = (x, y, zoom, tilt, dx = 0, dy = 0) => ({ transform: `translate(${((4 - x) * 0.8 * zoom * 12.5 + dx).toFixed(2)}%, ${((4 - y) * 0.8 * zoom * 12.5 + dy).toFixed(2)}%) rotate(${tilt}deg) scale(${zoom})` });
      const home = rest ? pose(rest.x, rest.y, rest.zoom, rest.tilt) : { transform: 'translate(0%, 0%) rotate(0deg) scale(1)' };
      const first = rest ? { transform: rest.start } : home;   // (from wherever the replay's camera is)
      const jolt = (x, y, z, tilt, when, size) => [[size, -size], [-size, size * 0.6], [size * 0.4, size * 0.3]].map(([dx, dy], i) => ({ ...pose(x, y, z, tilt, dx, dy), offset: t(when + i * 0.04) }));
      const back = 'cubic-bezier(.6,0,.3,1)', push = 'cubic-bezier(.2,.9,.25,1)';
      // Everything the move is about, in view together: the middle of it, and how close that lets the camera
      const seen = [[cx, cy], ...marked.map(m => at(m.square)).concat(what.kind === 'double' ? [at(what.king)] : passing ? [[col, fromRow]] : []).map(([c, r]) => [c + 0.5, r + 0.5])];
      const span = i => [Math.min(...seen.map(p => p[i])), Math.max(...seen.map(p => p[i]))], [x0, x1] = span(0), [y0, y1] = span(1);
      const wx = (x0 + x1) / 2, wy = (y0 + y1) / 2, wz = clamp(8 / (Math.max(x1 - x0, y1 - y0) + 2.5), 1.12, 2.4);
      if (gold && look.camera === 'wide') {
        run(cam, [{ ...first, easing: push }, ...jolt(cx, cy, 1.5, 4, 0.12, 2.5), { ...pose(cx, cy, 1.6, 3), offset: t(IGNITE), easing: push },
          ...jolt(wx, wy, wz, -6, IGNITE + 0.3, 5), { ...pose(wx, wy, wz * 1.05, 2), offset: t(IGNITE + 0.95) }, ...jolt(wx, wy, wz * 1.1, 6, IGNITE + 1, 5), { ...pose(wx, wy, wz * 1.05, 9), offset: outAt, easing: back }, home]);
      } else if (gold && look.camera === 'rise') {
        // In on the cut, then back and up as something far bigger stands behind the piece
        run(cam, [{ ...first, easing: push }, ...jolt(wx, wy, 1.7, 4, 0.12, 2.5), { ...pose(wx, wy, 2.1, -4), offset: t(CUT - 0.1), easing: 'ease-in' },
          ...jolt(wx, wy, 2.3, 7, CUT, 6), { ...pose(wx, wy, 2.45, -6), offset: t(BURST - 0.03) }, ...jolt(wx, wy, 1.7, 5, BURST, 8),
          { ...pose(cx, cy - 1.4, 1.35, 0), offset: t(BURST + 0.4), easing: 'linear' }, { ...pose(cx, cy - 1.4, 1.45, -4), offset: outAt, easing: back }, home]);
      } else if (gold && look.camera === 'slow') {
        // Holding its breath, then the jolt as the ice breaks
        run(cam, [{ ...first, easing: 'ease-out' }, { ...pose(cx, cy, 1.5, 0), offset: t(0.3), easing: 'linear' }, { ...pose(cx, cy, 2.3, -5), offset: t(IGNITE + 0.98) },
          ...jolt(cx, cy, 1.6, 4, IGNITE + 1, 7), { ...pose(cx, cy, 1.5, 2), offset: outAt, easing: back }, home]);
      } else if (gold && look.camera === 'roll') {
        // Right round, once
        // (turning about the square, not the board's middle: the piece stays in the picture)
        const about = (x, y, zoom, turn, straight = 0) => { const a = (-straight * Math.PI) / 180, dx = (4 - x) * 10, dy = (4 - y) * 10; return { transform: `rotate(${turn}deg) scale(${zoom}) translate(${(dx * Math.cos(a) - dy * Math.sin(a)).toFixed(3)}%, ${(dx * Math.sin(a) + dy * Math.cos(a)).toFixed(3)}%)` }; };
        run(cam, [{ ...first, easing: push }, { ...about(cx, cy, 1.6, 0), offset: t(IGNITE), easing: 'ease-in-out' }, { ...about(cx, cy, 2.4, 200), offset: t(IGNITE + 0.95), easing: 'ease-out' },
          { ...about(cx, cy, 2.1, 345), offset: outAt, easing: back }, rest ? about(rest.x, rest.y, rest.zoom, rest.tilt + 360, rest.tilt) : about(4, 4, 1, 360)]);
      } else if (gold) {
        run(cam, [{ ...first, easing: push }, ...jolt(cx, cy, 1.7, 4, 0.12, 2.5), { ...pose(cx, cy, 1.75, 3), offset: t(IGNITE), easing: push },
          ...jolt(cx, cy, 2.7, 11, IGNITE + 0.3, 5), { ...pose(cx, cy, 2.6, 3), offset: t(IGNITE + 0.95) }, ...jolt(cx, cy, 2.95, -9, IGNITE + 1, 4), { ...pose(cx, cy, 2.8, -13), offset: outAt, easing: back }, home]);
      } else if (mate) {
        // Following the piece in, then both it and the king (from further back the further apart they
        // are), then the king
        const [kc, kr] = at(what.king), kx = kc + 0.5, ky = kr + 0.5;
        const mx = (cx + kx) / 2, my = (cy + ky) / 2, z = clamp(8 / (Math.max(Math.abs(kx - cx), Math.abs(ky - cy)) + 2.5), 1.12, 1.9);
        run(cam, [{ ...first, easing: 'ease-in-out' }, { ...pose((fromCol + 0.5 + cx) / 2, (fromRow + 0.5 + cy) / 2, 1.3, -4), offset: t(LAND * 0.5), easing: 'ease-in' },
          ...jolt(mx, my, z, 10, LAND, 5), { ...pose(mx, my, z * 1.04, -9), offset: t(CHAINS[0]) }, { ...pose(mx, my, z * 1.08, 9), offset: t(CRACK), easing: 'ease-in' },
          { ...pose((mx + kx) / 2, (my + ky) / 2, z * 1.25, 2), offset: t(SHATTER - 0.02) }, ...jolt(mx, my, z * 1.1, 9, SHATTER + 0.03, 7), { ...pose(mx, my, z, 5), offset: outAt, easing: back }, home]);
      } else {
        // Leaning in, on whatever it threatens too; or straight at it, then drawing back; or following the
        // move along; or a slow swing: by turns, so a run of checks isn't one shot over and over
        const both = marked.length > 0, z = both ? Math.min(wz, 1.7) : 1.6, [x, y] = both ? [wx, wy] : [cx, cy], lean = (col + row) % 2 ? 1 : -1;
        const [ax, ay] = both ? at(marked[0].square).map(v => v + 0.5) : [cx, cy], out = { ...home };
        run(cam, [
          [{ ...first, easing: push }, ...jolt(x, y, z, 7 * lean, 0.2, 1.8), { ...pose(x, y, z * 1.06, -3 * lean), offset: outAt, easing: back }, out],
          [{ ...first, easing: push }, ...jolt(ax, ay, 2.3, -5 * lean, 0.16, 2.6), { ...pose(ax, ay, 2.2, 2), offset: t(0.6), easing: 'ease-in-out' }, { ...pose(x, y, z, 5 * lean), offset: outAt, easing: back }, out],
          [{ ...first, easing: push }, { ...pose(fromCol + 0.5, fromRow + 0.5, 1.7, 0), offset: t(0.12), easing: 'ease-in' }, ...jolt(cx, cy, 1.9, 6 * lean, 0.32, 2.4), { ...pose(ax, ay, 1.9, -6 * lean), offset: outAt, easing: back }, out],
          [{ ...first, easing: push }, { ...pose(x, y, z * 0.95, -11 * lean), offset: t(0.25), easing: 'linear' }, { ...pose(x, y, z * 1.15, 10 * lean), offset: outAt, easing: back }, out],
        ][(what.turn || 0) % 4]);
      }
    }

    // The fire, sparks and rings, in squares (0 to 8 across)
    // The page: dark around the board, shaking at each blow, sparks thrown across it
    const blows = mate ? [[LAND, 260], [SHATTER, 560]] : gold ? [[0.08, 120], [IGNITE + 0.3, 460], [IGNITE + 1, 260]] : [[0.08, 170]];
    for (const b of blows) b[1] = Math.round(b[1] * power);
    const loud = camera && !calm;
    if (loud) {
      page.hidden = false;
      sky.width = innerWidth; sky.height = innerHeight;
      const dim = what.style === 'blue' ? Math.min(0.75, 0.45 * power) : 0.82, glow = (spread, a) => `0 0 0 200vmax rgba(4,3,6,${a}), 0 0 ${spread}px ${spread / 4}px rgba(${look.hot},${a})`;
      run(stage, [{ boxShadow: glow(0, 0) }, { boxShadow: glow(90, dim), offset: t(dark) }, { boxShadow: glow(150, dim), offset: t(dark + 0.7) }, { boxShadow: glow(90, dim), offset: outAt }, { boxShadow: glow(0, 0) }]);
      const shake = [{ transform: 'none' }];
      for (const [when, many] of blows) {
        const far = 4 + many / 28;
        shake.push({ transform: 'none', offset: t(when) });
        for (let i = 1; i <= 8; i++) shake.push({ transform: `translate(${((i % 2 ? 1 : -1) * far * (1 - i / 9)).toFixed(1)}px, ${((i % 4 < 2 ? 1 : -1) * far * 0.6 * (1 - i / 9)).toFixed(1)}px)`, offset: t(when + i * 0.045) });
        shake.push({ transform: 'none', offset: t(when + 0.41) });
      }
      run(stage.closest('main') || stage, [...shake, { transform: 'none' }]);
      const box = stage.getBoundingClientRect(), slam = blows.at(-1)[0] - (gold ? 0.7 : 0);
      earned.className = `aura-earned ${what.style}`;
      earned.dataset.name = `${look.name || ''}${what.streak > 1 ? ` ×${what.streak}` : ''}`;
      earned.style.color = look.text || '';
      earned.style.webkitTextStrokeColor = look.edge || '';
      earned.style.textShadow = look.edge ? `0 0 0.15em rgb(${look.hot}), 0 0 0.5em rgb(${look.hot}), 0 0.06em 0 ${look.edge}` : '';
      const aside = what.style !== 'mate' && (marked.length || ['wide', 'roll', 'rise'].includes(look.camera)) ? 0.13 : 0;   // clear of what the move is about
      earned.style.left = `${box.left + box.width / 2}px`;
      const font = Math.min(box.width / 8.6, 76) * Math.min(1.16, 0.8 + 0.2 * power), high = font * 1.1;   // high: half its height, tilt and all
      earned.style.top = `${clamp(box.top + box.height * (scene ? 0.95 : row > 4 !== (what.style === 'mate') ? 0.17 - aside : 0.83 + aside), high, Math.max(high, innerHeight - high))}px`;
      earned.style.fontSize = `${font}px`;
      const put = 'translate(-50%,-50%) rotate(-5deg) ';
      run(earned, [{ opacity: 0, transform: `${put}scale(5)` }, { opacity: 0, transform: `${put}scale(5)`, offset: t(slam) }, { opacity: 1, transform: `${put}scale(0.9)`, offset: t(slam + 0.14) },
        { opacity: 1, transform: `${put}scale(1)`, offset: t(slam + 0.24) }, { opacity: 1, transform: `${put}scale(1.12)`, offset: outAt }, { opacity: 0, transform: `${put}scale(1.6)` }]);
      earned.dataset.from = String(slam);
    }
    const total = (AURA[what.kind] || 1000) * (what.streak || 1), slammed = Number(earned.dataset.from) || 0;
    let every = slow ? 4 : 1;   // when slow, one spark in four
    const thrown = loud ? blows.map(([when, many]) => ({ when, from: null, bits: Array.from({ length: many }, () => { const a = Math.random() * 6.283, v = 250 + Math.random() ** 2 * 2100; return [Math.cos(a) * v, Math.sin(a) * v - 120, 1 + Math.random() * 2.6, 0.5 + Math.random() * 1.3]; }) })) : [];
    function drawPage(s) {
      if (!loud) return;
      const c = sky.getContext('2d');
      c.clearRect(0, 0, sky.width, sky.height);
      c.globalCompositeOperation = 'lighter';
      for (const b of thrown) {
        const age = s - b.when;
        if (age < 0) continue;
        if (!b.from) { const h = (scene ? stage : b.when === SHATTER && mate ? pieces.querySelector('.target') : hero).getBoundingClientRect(); b.from = [h.left + h.width / 2, h.top + h.height / 2]; }
        const [x, y] = b.from, p = age / 0.9, drag = (1 - Math.exp(-2.6 * age)) / 2.6, slow = Math.exp(-2.6 * age);
        if (p < 1) for (const [reach, thick] of [[1, 14], [0.72, 7], [0.45, 4]]) {
          c.strokeStyle = `rgba(${look.hot},${(1 - p) * 0.55})`;
          c.lineWidth = thick * (1 - p) + 1;
          c.beginPath(); c.arc(x, y, 20 + Math.max(innerWidth, innerHeight) * 0.75 * reach * ease(p), 0, 7); c.stroke();
        }
        for (let i = 0; i < b.bits.length; i += every) {
          const [vx, vy, size, life] = b.bits[i];
          if (age > life) continue;
          const px = x + vx * drag, py = y + vy * drag + 160 * age * age;
          c.strokeStyle = `rgba(${size > 2.4 ? look.core : look.hot},${1 - age / life})`;
          c.lineWidth = size;
          c.beginPath(); c.moveTo(px, py); c.lineTo(px - vx * slow * 0.035 - 1, py - vy * slow * 0.035 - 1); c.stroke();
        }
      }
      const count = slow ? total : Math.round((total * ease((s - slammed) / 0.7)) / 100) * 100;   // (too few frames to count in: the total at once)
      earned.textContent = `+${count.toLocaleString('en-CA')} AURA`;
    }

    const wide = 8 + 2 * PAD;
    let px = Math.min(slow ? 900 : 2200, Math.round((size * wide / 8) * Math.min(2, devicePixelRatio || 1) * (camera && what.style !== 'blue' ? 1.4 : 1)));
    canvas.width = canvas.height = over.width = over.height = px;
    const g = canvas.getContext('2d'), o = over.getContext('2d');
    const sparks = Array.from({ length: calm ? 0 : look.sparks }, () => {
      const a = Math.random() * Math.PI * 2, v = 1 + Math.random() * 9;
      return { x: cx + Math.cos(a) * 0.45, y: cy + Math.sin(a) * 0.45, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 0.6, size: 0.007 + Math.random() * 0.02, life: 0.5 + Math.random() * 1.2, born: (mate ? LAND : gold ? IGNITE + 0.2 : 0) + Math.random() * 0.3 };
    });
    const flames = Array.from({ length: 4 * 16 }, () => [Math.random() * 6.3, 7 + Math.random() * 16, Math.random()]);
    const plume = Array.from({ length: calm ? 0 : look.plume }, () => [Math.random(), 0.9 + Math.random() * 1.3, (Math.random() - 0.5) * 1.25]);
    let struck = -1, bolts = [];
    // A jagged line out from the square's edge
    const bolt = () => {
      const a = Math.random() * 6.283, far = 1.3 + Math.random() * 2.6;
      return Array.from({ length: 9 }, (_, i) => { const d = 0.55 + (far * i) / 8, j = i ? (Math.random() - 0.5) * 0.5 : 0; return [cx + Math.cos(a) * d - Math.sin(a) * j, cy + Math.sin(a) * d + Math.cos(a) * j]; });
    };
    const lit = marked.map(t => at(t.square));
    // The mated king: his cracks (each a jagged line down him) and the pieces he breaks into
    const [kx, ky] = lit.length ? [lit[0][0] + 0.5, lit[0][1] + 0.5] : [0, 0];
    const cracks = [[0, -0.36, 0.02, 0.36], [0.02, -0.05, 0.3, 0.12], [-0.03, 0.02, -0.28, -0.08]].map(([x1, y1, x2, y2]) =>
      Array.from({ length: 8 }, (_, i) => { const p = i / 7, j = i % 7 ? (Math.random() - 0.5) * 0.13 : 0; return [kx + x1 + (x2 - x1) * p + (Math.abs(y2 - y1) > 0.4 ? j : 0), ky + y1 + (y2 - y1) * p + (Math.abs(y2 - y1) > 0.4 ? 0 : j)]; }));
    const shards = Array.from({ length: mate && !['void', 'dust', 'burn'].includes(what.end) ? 26 : 0 }, () => {
      const a = Math.random() * Math.PI * 2, v = 2 + Math.random() * 5;
      return { x: kx + (Math.random() - 0.5) * 0.5, y: ky + (Math.random() - 0.5) * 0.6, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 1, spin: (Math.random() - 0.5) * 16, corners: Array.from({ length: 3 + (Math.random() * 2 | 0) }, (_, i) => [i * 1.7, 0.05 + Math.random() * 0.11]) };
    });
    const flashes = calm || small ? [] : mate ? [[LAND, 0.8], [SHATTER, 1], [SHATTER + 0.24, 0.6]] : gold ? [[0.06, 0.5], [IGNITE + 0.3, 0.75], [IGNITE + 1, 0.5]] : [[0.06, 0.3]];
    const rings = mate ? [[LAND, 2.6], [LAND + 0.12, 1.8]] : gold ? [[0.1, 1.6], [IGNITE + 0.3, 2.4], [IGNITE + 1, 1.8]] : small ? [[0.05, 0.7]] : [[0.05, 2.6], [0.2, 1.8]];
    // For the sign (aurasigns.js)
    const signs = { cx, cy, fx: fromCol + 0.5, fy: fromRow + 0.5, king: at(what.king).map(v => v + 0.5), targets: lit.map(([c, r]) => [c + 0.5, r + 0.5]),
      bits: Array.from({ length: 200 }, () => [Math.random(), Math.random(), Math.random()]), hot: look.hot, core: look.core, color: what.color, piece: what.piece, art };
    if (scene) { screen.width = screen.height = Math.min(slow ? 700 : 1400, Math.round(size * Math.min(2, devicePixelRatio || 1))); screen.hidden = false; }
    const sc = scene && screen.getContext('2d');
    function drawScene(s) {
      const k = screen.width / 8;
      sc.setTransform(k, 0, 0, k, 0, 0);
      sc.clearRect(0, 0, 8, 8);
      sc.save();
      scene(sc, s, { ...signs, slow });
      sc.restore();
    }
    const chained = mate && what.end === 'chains', cracked = chained || (mate && ['beam', 'smite'].includes(what.end));
    let frames = 0;

    // Whether a chain from that way would lie across the mating piece
    const crosses = (dx, dy) => { const x = cx - kx, y = cy - ky, d = Math.hypot(x, y); return d < 4.5 && (x * dx + y * dy) / (d * Math.hypot(dx, dy)) > 0.85; };

    // A gold chain from (x1, y1) to (x2, y2), out as far as p: links seen flat and edge-on by turns
    function chain(x1, y1, x2, y2, p) {
      const len = Math.hypot(x2 - x1, y2 - y1), angle = Math.atan2(y2 - y1, x2 - x1), step = 0.2;
      for (const [color, more] of [['#4a2c06', 0.035], ['#e9a92f', 0], ['#ffe39a', -0.03]]) {
        o.strokeStyle = color;
        for (let i = 0, d = 0; d < len * p; i++, d += step) {
          o.save();
          o.translate(x1 + Math.cos(angle) * d, y1 + Math.sin(angle) * d + Math.sin((d / len) * Math.PI) * 0.12);
          o.rotate(angle);
          o.lineWidth = Math.max(0.012, (i % 2 ? 0.06 : 0.045) + more);
          o.beginPath();
          if (i % 2) { o.moveTo(-0.12, 0); o.lineTo(0.12, 0); } else o.ellipse(0, 0, 0.15, 0.085, 0, 0, 7);
          o.stroke();
          o.restore();
        }
      }
    }
    // In front of the pieces: the chains, the cracks, the shatter, and the flashes
    function drawOver(s, k) {
      o.setTransform(k, 0, 0, k, PAD * k, PAD * k);
      o.clearRect(-PAD, -PAD, wide, wide);
      if (!calm && !small && what.end !== 'void') sign(o, s, what, { ...signs, slow });
      if (cracked && s < SHATTER) {
        if (chained) CORNERS.forEach(([dx, dy], i) => {
          if (crosses(dx, dy)) return;
          const p = ease((s - CHAINS[i]) / 0.16);
          if (p > 0) chain(kx + dx * 4, ky + dy * 4, kx + dx * 0.27, ky + dy * 0.27, p);
        });
        if (s > CRACK) {
          o.shadowColor = 'rgba(255,120,20,1)'; o.shadowBlur = slow ? 0 : k * 0.15; o.lineJoin = 'round';
          cracks.forEach((line, i) => {
            const n = Math.ceil(ease((s - CRACK - i * 0.12) / 0.35) * (line.length - 1));
            if (n < 1) return;
            o.beginPath(); line.slice(0, n + 1).forEach(([x, y], j) => (j ? o.lineTo(x, y) : o.moveTo(x, y)));
            o.strokeStyle = '#ff8a2a'; o.lineWidth = 0.05; o.stroke();
            o.strokeStyle = '#fff3c4'; o.lineWidth = 0.018; o.stroke();
          });
          o.shadowBlur = 0;
        }
      }
      if (mate && s >= SHATTER) {
        const age = s - SHATTER, drag = (1 - Math.exp(-2.5 * age)) / 2.5, p = clamp(age / 0.8, 0, 1);
        o.strokeStyle = `rgba(255,110,50,${1 - p})`; o.lineWidth = 0.13 * (1 - p) + 0.02;
        o.beginPath(); o.arc(kx, ky, 0.3 + 3.6 * ease(p), 0, 7); o.stroke();
        for (const h of shards) {
          o.save();
          o.translate(h.x + h.vx * drag, h.y + h.vy * drag + 1.2 * age * age);
          o.rotate(h.spin * age);
          o.beginPath(); h.corners.forEach(([a, d], j) => (j ? o.lineTo(Math.cos(a) * d, Math.sin(a) * d) : o.moveTo(Math.cos(a) * d, Math.sin(a) * d))); o.closePath();
          o.fillStyle = what.color === 'w' ? '#17130f' : '#f5f1ea'; o.fill();
          o.strokeStyle = `rgba(255,150,60,${clamp(1 - age, 0, 1)})`; o.lineWidth = 0.025; o.stroke();
          o.restore();
        }
      }
      for (const [when, bright] of flashes) {
        const age = s - when;
        if (age < 0 || age > 0.28) continue;
        const a = bright * (1 - age / 0.28), [x, y] = when === SHATTER ? [kx, ky] : [cx, cy];
        const light = o.createRadialGradient(x, y, 0.2, x, y, 7);
        light.addColorStop(0, `rgba(255,252,235,${a})`); light.addColorStop(1, `rgba(255,235,200,${a * 0.35})`);
        o.fillStyle = light;
        o.fillRect(-PAD, -PAD, wide, wide);
      }
    }


    function draw() {
      if (!now) return;
      const s = ((performance.now() - now.began) / 1000) * rate;
      frames++;
      if (!slow && !small && s > 0.35 && (frames / s) * rate < 24) {
        slow = true;
        every = 4;
        px = Math.min(px, 900);
        canvas.width = canvas.height = over.width = over.height = px;
        if (scene) screen.width = screen.height = Math.min(700, screen.width);
      }
      if (scene) {
        drawScene(s);
        if (s > 0.3 && s < 2.3) { drawPage(s); now.frame = requestAnimationFrame(draw); return; }   // (the board is out of sight)
      }
      const k = px / wide;
      g.setTransform(k, 0, 0, k, PAD * k, PAD * k);
      g.clearRect(-PAD, -PAD, wide, wide);
      // How far a gold square has caught fire
      const fire = gold && !calm ? clamp((s - IGNITE) / 0.25, 0, 1) : 1, first = look.first;
      const hot = first && fire < 0.5 ? first[0] : look.hot;
      // Threatened pieces' squares; a mated king's whole neighbourhood
      const pulse = 0.55 + 0.2 * Math.sin(s * 11);
      g.globalAlpha = mate ? clamp((s - LAND * 0.5) / 0.3, 0, 1) : gold ? 1 - fire : 1;   // the threatened fade as gold ignites
      for (const [c, r] of lit) {
        const reach = what.style === 'mate' ? 1 : 0;
        for (let x = c - reach; x <= c + reach; x++) for (let y = r - reach; y <= r + reach; y++) {
          if (x < 0 || y < 0 || x > 7 || y > 7) continue;
          const his = x === c && y === r;
          g.fillStyle = his && reach ? look.danger || '#e3202e' : `rgba(${reach && look.danger ? look.hot : '255,30,40'},${his ? pulse + 0.2 : 0.4})`;   // his own is solid: the board's king is under it
          g.fillRect(x, y, 1, 1);
        }
      }
      g.globalAlpha = 1;
      g.fillStyle = mate ? '#a5cf3c' : `rgba(${hot},0.5)`;
      if (!gold || fire < 1) { g.globalAlpha = gold ? 1 - fire : 1; g.fillRect(fromCol, fromRow, 1, 1); g.globalAlpha = 1; }
      // Light spilling from the square
      g.globalCompositeOperation = 'lighter';
      const glow = g.createRadialGradient(cx, cy, 0.3, cx, cy, 2.4);
      glow.addColorStop(0, `rgba(${hot},${small ? 0.25 : 0.6})`);
      glow.addColorStop(1, `rgba(${hot},0)`);
      g.fillStyle = glow;
      g.fillRect(-PAD, -PAD, wide, wide);
      // Shock rings, and rays on a mate
      for (const [delay, reach] of rings) {
        const p = (s - delay) / 0.75;
        if (calm || p <= 0 || p >= 1) continue;
        g.strokeStyle = `rgba(${look.core},${(1 - p) * 0.75})`;
        g.lineWidth = 0.07 * (1 - p) + 0.01;
        g.beginPath(); g.arc(cx, cy, 0.5 + reach * (1 - (1 - p) ** 3), 0, 7); g.stroke();
      }
      if (what.style === 'mate' && (calm || s > LAND)) {
        g.strokeStyle = `rgba(${look.core},0.5)`;
        g.lineWidth = 0.018;
        g.beginPath();
        for (let i = 0; i < 28; i++) {
          const a = (i / 28) * Math.PI * 2 + s * 0.15, near = 0.72, far = 0.95 + 0.4 * Math.abs(Math.sin(i * 7.3 + s * 6));
          g.moveTo(cx + Math.cos(a) * near, cy + Math.sin(a) * near);
          g.lineTo(cx + Math.cos(a) * far, cy + Math.sin(a) * far);
        }
        g.stroke();
      }
      g.globalCompositeOperation = 'source-over';
      // The square itself, its bright edge, and the flames licking off it
      const fill = g.createRadialGradient(cx, cy, 0.05, cx, cy, 0.75);
      fill.addColorStop(0, look.fill[0]); fill.addColorStop(1, look.fill[1]);
      g.fillStyle = fill;
      g.fillRect(col, row, 1, 1);
      if (first && fire < 1) {
        const cool = g.createRadialGradient(cx, cy, 0.05, cx, cy, 0.75);
        cool.addColorStop(0, first[1]); cool.addColorStop(1, first[2]);
        g.fillStyle = cool; g.globalAlpha = 1 - fire;
        g.fillRect(col, row, 1, 1);
        g.globalAlpha = 1;
      }
      g.shadowColor = `rgba(${hot},1)`;
      g.shadowBlur = slow ? 0 : k * 0.25;
      g.strokeStyle = `rgba(${look.core},0.95)`;
      g.lineWidth = 0.035;
      g.strokeRect(col, row, 1, 1);
      if (gold && fire > 0) {
        g.lineWidth = 0.022;
        g.beginPath();
        flames.forEach(([phase, speed, tall], i) => {
          const side = i % 4, along = (Math.floor(i / 4) + 0.5) / 16;
          const h = 0.02 + 0.2 * tall * fire * Math.abs(Math.sin(phase + s * speed)) * (side < 2 ? 1 : 0.35);
          if (side === 0) { g.moveTo(col + along, row); g.lineTo(col + along, row - h); }
          if (side === 1) { g.moveTo(col + along, row + 1); g.lineTo(col + along, row + 1 + h); }
          if (side === 2) { g.moveTo(col, row + along); g.lineTo(col - h, row + along); }
          if (side === 3) { g.moveTo(col + 1, row + along); g.lineTo(col + 1 + h, row + along); }
        });
        g.stroke();
      }
      g.shadowBlur = 0;
      g.globalCompositeOperation = 'lighter';
      // The aura itself, roaring up off the piece, and lightning breaking out of it
      const power = calm || small ? 0 : gold ? 0.25 + 0.75 * fire : mate ? clamp((s - LAND) / 0.2, 0, 1) : 0.8;
      if (power > 0) {
        const soft = puff(hot), bright = puff(look.core);
        for (const [i, [seed, speed, off]] of plume.entries()) {
          if (slow && i % 3) continue;
          const p = (s * speed + seed) % 1, big = (0.95 - 0.6 * p) * (0.7 + 0.5 * power), x = cx + off * (1 - p * 0.45) + Math.sin(s * 9 + seed * 40) * 0.09 * p, y = cy + 0.5 - p * 2.7 * power;
          g.globalAlpha = Math.sin(Math.PI * Math.min(1, p * 1.15)) * (0.2 + 0.4 * Math.min(1, p * 2.5)) * power;
          g.drawImage(i % 4 ? soft : bright, x - big / 2, y - big / 2, big, big * 1.25);
        }
        g.globalAlpha = 1;
        const tick = Math.floor(s * 13);
        if (tick !== struck) { struck = tick; bolts = Array.from({ length: look.bolts }, bolt); }
        g.lineJoin = 'round';
        for (const [color, thick] of [[`rgba(${hot},${0.4 * power})`, 0.13], [`rgba(${look.core},${0.95 * power})`, 0.032]]) {
          g.strokeStyle = color; g.lineWidth = thick;
          g.beginPath();
          for (const b of bolts) b.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
          g.stroke();
        }
      }
      for (const p of sparks) {
        const age = s - p.born;
        if (age < 0 || age > p.life) continue;
        const drag = (1 - Math.exp(-3 * age)) / 3;   // quick at first, then drifting up
        g.fillStyle = `rgba(${look.core},${(1 - age / p.life) * 0.95})`;
        g.beginPath(); g.arc(p.x + p.vx * drag, p.y + p.vy * drag - 0.25 * age * age, p.size, 0, 7); g.fill();
      }
      g.globalCompositeOperation = 'source-over';
      if (!calm && what.end === 'void') sign(g, s, what, { ...signs, slow });   // behind the king, who falls into it
      if (!calm && !small) behind(g, s, what, signs);
      drawOver(s, k);
      drawPage(s);
      now.frame = requestAnimationFrame(draw);
    }

    return new Promise(done => {
      now = { done, moves, camera, frame: 0, held: 0, began: performance.now(), long: ms / rate, draw, timer: setTimeout(stop, ms / rate) };
      draw();
    });
  }

  return { play, stop, pause, get playing() { return !!now; } };
}
