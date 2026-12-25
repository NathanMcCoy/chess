// The animations of aura chess, over the square board: the camera pushes in and tilts, the board goes
// dark around the move, its square burns, sparks fly, and it all settles back in a second or two.
//
//   <div class="aura-stage"> (clips)  >  <div class="aura-cam"> (the camera)  >  the board
//
// play(what, { orientation, camera }) shows one, and resolves when it's over; stop() ends it at once.
// The board underneath is never changed, so a move can arrive meanwhile. While the camera has moved,
// squares aren't where they look: a press on the board then just ends the animation.
const PIECE = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const LOOK = {
  gold: { ms: 2000, zoom: 2.1, tilt: -6, hot: '255,190,70', core: '255,236,170', fill: ['#e8892a', '#b8541a'], sparks: 70 },
  mate: { ms: 2400, zoom: 1.9, tilt: 7, hot: '255,70,60', core: '255,225,120', fill: ['#d8e63a', '#7fb82a'], sparks: 90 },
  blue: { ms: 1250, zoom: 1.22, tilt: -2.5, hot: '110,205,255', core: '225,246,255', fill: ['#4fb8f5', '#2a8ad8'], sparks: 26 },
};
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function auraFx(stage) {
  const cam = stage.querySelector('.aura-cam');
  const make = (cls, tag = 'div') => { const e = document.createElement(tag); e.className = cls; return e; };
  const layer = make('aura-layer');
  const tint = make('aura-tint'), canvas = make('aura-canvas', 'canvas'), pieces = make('cg-wrap aura-pieces'), badge = make('aura-badge');
  layer.setAttribute('aria-hidden', 'true');
  tint.setAttribute('aria-hidden', 'true');
  layer.append(canvas, pieces, badge);
  layer.hidden = tint.hidden = true;
  cam.append(tint, layer);   // the tint on its own: it multiplies the board under it, which it couldn't from inside the layer

  let now = null;      // what's playing: { done, moves: [Animation], frame, timer, camera }
  let swallow = false; // the press that ended an animation does nothing else

  function stop() {
    if (!now) return;
    const n = now;
    now = null;
    clearTimeout(n.timer);
    cancelAnimationFrame(n.frame);
    for (const a of n.moves) a.cancel();
    layer.hidden = tint.hidden = true;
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

  function play(what, { orientation = 'w', camera = true } = {}) {
    stop();
    const size = cam.clientWidth;
    if (!size || document.hidden) return Promise.resolve();
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (calm) camera = false;
    const look = LOOK[what.style];
    // A square's column and row on screen, 0 to 7
    const at = sq => { const f = sq.charCodeAt(0) - 97, r = Number(sq[1]) - 1; return orientation === 'b' ? [7 - f, r] : [f, 7 - r]; };
    const [col, row] = at(what.to);
    const cx = col + 0.5, cy = row + 0.5;

    stage.classList.add('on');
    stage.dataset.aura = what.kind;
    layer.className = `aura-layer ${what.style}`;
    tint.className = `aura-tint ${what.style}`;
    layer.hidden = tint.hidden = false;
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

    const ms = look.ms, moves = [];
    const run = (el, frames, options = {}) => moves.push(el.animate(frames, { duration: ms, fill: 'both', ...options }));
    const inAt = 220 / ms, outAt = 1 - 330 / ms;
    for (const el of [tint, layer]) run(el, [{ opacity: 0 }, { opacity: 1, offset: 130 / ms }, { opacity: 1, offset: outAt }, { opacity: 0 }]);
    if (!calm) {
      run(hero, [{ transform: 'scale(1)' }, { transform: 'scale(1.32)', offset: 0.09 }, { transform: 'scale(1.08)', offset: 0.2 }, { transform: 'scale(1.12)', offset: outAt }, { transform: 'scale(1)' }]);
      run(badge, [{ transform: 'translate(-50%,-50%) scale(0)' }, { transform: 'translate(-50%,-50%) scale(0)', offset: 0.1 }, { transform: 'translate(-50%,-50%) scale(1.35)', offset: 0.18 }, { transform: 'translate(-50%,-50%) scale(1)', offset: 0.25 }, { transform: 'translate(-50%,-50%) scale(1)' }]);
    }
    if (camera) {
      // On a mate, the king is in the picture too: the camera looks between the two, from further back
      // the further apart they are
      let lookX = cx, lookY = cy, z = look.zoom;
      if (what.style === 'mate') {
        const [kc, kr] = at(what.king), apart = Math.max(Math.abs(kc - col), Math.abs(kr - row));
        lookX = (cx + kc + 0.5) / 2; lookY = (cy + kr + 0.5) / 2;
        z = clamp(8 / (apart + 2.5), 1.12, look.zoom);
      }
      // Most of the way to putting that in the middle, a jolt on arrival, then a slow drift in
      const pose = (zoom, tilt, dx = 0, dy = 0) => `translate(${((4 - lookX) * 0.8 * zoom * 12.5 + dx).toFixed(2)}%, ${((4 - lookY) * 0.8 * zoom * 12.5 + dy).toFixed(2)}%) rotate(${tilt}deg) scale(${zoom})`;
      const t = look.tilt, j = what.style === 'blue' ? 0.25 : 1;
      run(cam, [
        { transform: 'translate(0%, 0%) rotate(0deg) scale(1)', easing: 'cubic-bezier(.2,.9,.25,1)' },
        { transform: pose(z * 1.05, t * 1.25), offset: inAt },
        { transform: pose(z, t, j, -j), offset: inAt + 0.03 },
        { transform: pose(z, t, -j, j * 0.6), offset: inAt + 0.06 },
        { transform: pose(z, t), offset: inAt + 0.1 },
        { transform: pose(z * 1.07, t * 0.6), offset: outAt, easing: 'cubic-bezier(.6,0,.3,1)' },
        { transform: 'translate(0%, 0%) rotate(0deg) scale(1)' },
      ]);
    }

    // The fire, sparks and rings, in squares (0 to 8 across)
    const px = Math.min(2000, Math.round(size * Math.min(2, devicePixelRatio || 1) * (camera ? Math.min(1.5, look.zoom) : 1)));
    canvas.width = canvas.height = px;
    const g = canvas.getContext('2d');
    const sparks = Array.from({ length: calm ? 0 : look.sparks }, () => {
      const a = Math.random() * Math.PI * 2, v = 1 + Math.random() * 5;
      return { x: cx + Math.cos(a) * 0.45, y: cy + Math.sin(a) * 0.45, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 0.6, size: 0.007 + Math.random() * 0.02, life: 0.5 + Math.random() * 1.2, born: Math.random() * 0.25 };
    });
    const flames = Array.from({ length: 4 * 16 }, () => [Math.random() * 6.3, 7 + Math.random() * 16, Math.random()]);
    const [fromCol, fromRow] = at(what.from);
    const lit = marked.map(t => at(t.square));
    const began = performance.now();

    function draw() {
      if (!now) return;
      const s = (performance.now() - began) / 1000;
      const k = px / 8;
      g.setTransform(k, 0, 0, k, 0, 0);
      g.clearRect(0, 0, 8, 8);
      // Threatened pieces' squares; a mated king's whole neighbourhood
      const pulse = 0.55 + 0.2 * Math.sin(s * 11);
      for (const [c, r] of lit) {
        const reach = what.style === 'mate' ? 1 : 0;
        for (let x = c - reach; x <= c + reach; x++) for (let y = r - reach; y <= r + reach; y++) {
          if (x < 0 || y < 0 || x > 7 || y > 7) continue;
          g.fillStyle = `rgba(255,40,40,${x === c && y === r ? pulse + 0.2 : 0.28})`;
          g.fillRect(x, y, 1, 1);
        }
      }
      g.fillStyle = `rgba(${look.hot},0.45)`;
      g.fillRect(fromCol, fromRow, 1, 1);
      // Light spilling from the square
      g.globalCompositeOperation = 'lighter';
      const glow = g.createRadialGradient(cx, cy, 0.3, cx, cy, 2.4);
      glow.addColorStop(0, `rgba(${look.hot},0.6)`);
      glow.addColorStop(1, `rgba(${look.hot},0)`);
      g.fillStyle = glow;
      g.fillRect(0, 0, 8, 8);
      // Shock rings, and rays on a mate
      for (const [delay, reach] of [[0.05, 3.2], [0.22, 2.1]]) {
        const p = (s - delay) / 0.75;
        if (calm || p <= 0 || p >= 1) continue;
        g.strokeStyle = `rgba(${look.core},${(1 - p) * 0.75})`;
        g.lineWidth = 0.07 * (1 - p) + 0.01;
        g.beginPath(); g.arc(cx, cy, 0.5 + reach * (1 - (1 - p) ** 3), 0, 7); g.stroke();
      }
      if (what.style === 'mate') {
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
      g.shadowColor = `rgba(${look.hot},1)`;
      g.shadowBlur = k * 0.25;
      g.strokeStyle = `rgba(${look.core},0.95)`;
      g.lineWidth = 0.035;
      g.strokeRect(col, row, 1, 1);
      if (what.style === 'gold') {
        g.lineWidth = 0.022;
        g.beginPath();
        flames.forEach(([phase, speed, tall], i) => {
          const side = i % 4, along = (Math.floor(i / 4) + 0.5) / 16;
          const h = 0.02 + 0.2 * tall * Math.abs(Math.sin(phase + s * speed)) * (side < 2 ? 1 : 0.35);
          if (side === 0) { g.moveTo(col + along, row); g.lineTo(col + along, row - h); }
          if (side === 1) { g.moveTo(col + along, row + 1); g.lineTo(col + along, row + 1 + h); }
          if (side === 2) { g.moveTo(col, row + along); g.lineTo(col - h, row + along); }
          if (side === 3) { g.moveTo(col + 1, row + along); g.lineTo(col + 1 + h, row + along); }
        });
        g.stroke();
      }
      g.shadowBlur = 0;
      g.globalCompositeOperation = 'lighter';
      for (const p of sparks) {
        const age = s - p.born;
        if (age < 0 || age > p.life) continue;
        const drag = (1 - Math.exp(-3 * age)) / 3;   // quick at first, then drifting up
        g.fillStyle = `rgba(${look.core},${(1 - age / p.life) * 0.95})`;
        g.beginPath(); g.arc(p.x + p.vx * drag, p.y + p.vy * drag - 0.25 * age * age, p.size, 0, 7); g.fill();
      }
      g.globalCompositeOperation = 'source-over';
      now.frame = requestAnimationFrame(draw);
    }

    return new Promise(done => {
      now = { done, moves, camera, frame: 0, timer: setTimeout(stop, ms) };
      draw();
    });
  }

  return { play, stop, get playing() { return !!now; } };
}
