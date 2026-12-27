// What moves on the table, outside the board: a captured piece going to the tray of whoever took it,
// and the winner's confetti. For the look only: the page always shows the real game at once, and
// nothing here takes a click or holds up a move. With "reduce motion" on, or in a hidden tab, none of
// it runs. (Aura effects are apart from this: boards/aurafx.js.)
export const still = () => document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches;

let layer = null;
function stage() {
  if (!layer) {
    layer = document.createElement('div');
    layer.className = 'fx';
    layer.setAttribute('aria-hidden', 'true');
    document.body.append(layer);
  }
  return layer;
}
const inWindow = r => r.width && r.bottom > 0 && r.top < innerHeight;

// from: { x, y, size } on screen (a square's middle); to: the piece waiting in the tray, unseen until
// this one lands on it. A tray scrolled out of sight gets it without the flight.
const FLY_MS = 560;
export function flyToTray(from, to, name) {
  const r = to?.getBoundingClientRect();
  if (still() || !from?.size || !r || !inWindow(r)) return;
  const p = document.createElement('piece');
  p.className = `flying ${name}`;
  p.style.width = p.style.height = `${from.size}px`;
  stage().append(p);
  const end = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  const at = (x, y, scale, turn = 0) => `translate(${x - from.size / 2}px, ${y - from.size / 2}px) scale(${scale}) rotate(${turn}deg)`;
  const top = { x: (from.x + end.x) / 2, y: Math.min(from.y, end.y) - Math.min(70, 20 + Math.hypot(end.x - from.x, end.y - from.y) * 0.1) };
  to.classList.add('coming');
  const go = p.animate([
    { transform: at(from.x, from.y, 1), easing: 'ease-out' },
    { transform: at(from.x, from.y - from.size * 0.25, 1.12, -8), offset: 0.22, easing: 'ease-in-out' },
    { transform: at(top.x, Math.max(from.size / 2, top.y), 0.8, 14), offset: 0.6, easing: 'ease-in' },
    { transform: at(end.x, end.y, r.width / from.size) },
  ], { duration: FLY_MS, delay: 90, fill: 'both' });
  const done = () => { p.remove(); to.classList.remove('coming'); };
  go.onfinish = done;
  go.oncancel = done;
}

// A ring spreading from where a piece was taken
export function ring({ x, y, size } = {}) {
  if (still() || !size) return;
  const c = document.createElement('div');
  c.className = 'fx-ring';
  c.style.width = c.style.height = `${size}px`;
  stage().append(c);
  const at = scale => `translate(${x - size / 2}px, ${y - size / 2}px) scale(${scale})`;
  c.animate([{ transform: at(0.5), opacity: 0.9 }, { transform: at(1.5), opacity: 0 }], { duration: 480, delay: 110, easing: 'ease-out', fill: 'both' }).onfinish = () => c.remove();
}

// Your win
const COLOURS = ['#ffc93c', '#fff6df', '#2f8f8f', '#b5532d', '#7a4a26', '#8fd0c8'];
export function confetti() {
  if (still()) return;
  const canvas = document.createElement('canvas');
  canvas.className = 'confetti';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.append(canvas);
  const g = canvas.getContext('2d'), w = canvas.width = innerWidth, h = canvas.height = innerHeight;
  const bits = Array.from({ length: 140 }, (_, i) => ({
    x: w / 2 + (Math.random() - 0.5) * w * 0.3, y: h * 0.4, vx: (Math.random() - 0.5) * 16, vy: -Math.random() * 15 - 3,
    size: 5 + Math.random() * 7, turn: Math.random() * 6, spin: (Math.random() - 0.5) * 0.3, colour: COLOURS[i % COLOURS.length],
  }));
  const began = performance.now();
  let last = began;
  const frame = now => {
    const dt = Math.min(3, Math.max(0, now - last) / 16.7);
    last = now;
    g.clearRect(0, 0, w, h);
    if (now - began > 4500) { canvas.remove(); return; }
    for (const b of bits) {
      b.vy = Math.min(b.vy + 0.28 * dt, 4.5);
      b.vx *= 0.985;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.turn += b.spin * dt;
      g.save();
      g.translate(b.x, b.y);
      g.rotate(b.turn);
      g.fillStyle = b.colour;
      g.fillRect(-b.size / 2, -b.size / 4, b.size, b.size / 2 * Math.abs(Math.cos(b.turn * 2)) + 1);
      g.restore();
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
