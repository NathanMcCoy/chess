// A small picture of a position, for lists of games and the game-mode box: no moves, no animation,
// just the board and the pieces (the same cburnett pictures as the big boards, from chessground's
// stylesheet). Each variant draws its own board, from its own kind of position:
//   thumb('chess', fen)  ·  thumb('hex', state)  ->  an element to put on the page
// orientation 'b' shows it from Black's side.
import hex from '../variants/hex.js';

const NS = 'http://www.w3.org/2000/svg';
const NAMES = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', P: 'pawn' };
const svgEl = (name, attrs, parent) => {
  const e = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent?.append(e);
  return e;
};

// A piece over the board, its box given as fractions of the picture's width and height
function piece(layer, p, x, y, w, h) {
  const el = document.createElement('piece');
  el.className = `${p === p.toUpperCase() ? 'white' : 'black'} ${NAMES[p.toUpperCase()]}`;
  el.style.left = `${x * 100}%`; el.style.top = `${y * 100}%`;
  el.style.width = `${w * 100}%`; el.style.height = `${h * 100}%`;
  layer.append(el);
}

function frame(kind, label) {
  const box = document.createElement('div');
  box.className = `thumb thumb-${kind}`;
  box.setAttribute('role', 'img');
  box.setAttribute('aria-label', label);
  const layer = document.createElement('div');
  layer.className = 'cg-wrap thumb-pieces';
  return { box, layer };
}

function chessThumb(fen, orientation) {
  const { box, layer } = frame('chess', 'The position');
  const svg = svgEl('svg', { viewBox: '0 0 8 8', class: 'thumb-svg', 'aria-hidden': 'true' }, box);
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) if ((r + f) % 2) svgEl('rect', { x: f, y: r, width: 1, height: 1, class: 'thumb-dark' }, svg);
  const rows = String(fen || '').split(' ')[0].split('/');
  rows.forEach((row, k) => {
    let file = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) { file += Number(ch); continue; }
      if (!NAMES[ch.toUpperCase()]) { file++; continue; }
      const col = orientation === 'b' ? 7 - file : file, line = orientation === 'b' ? 7 - k : k;
      piece(layer, ch, col / 8, line / 8, 1 / 8, 1 / 8);
      file++;
    }
  });
  box.append(layer);
  return box;
}

// The hex board as the big one draws it (flat-topped hexagons, axial q and r), shrunk
const SQRT3 = Math.sqrt(3);
const VIEW = { x: -8.6, y: -9.6, w: 17.2, h: 19.2 };
function hexThumb(state, orientation) {
  const { box, layer } = frame('hex', 'The position');
  const svg = svgEl('svg', { viewBox: `${VIEW.x} ${VIEW.y} ${VIEW.w} ${VIEW.h}`, class: 'thumb-svg', 'aria-hidden': 'true' }, box);
  const spot = c => { const x = 1.5 * c.q, y = SQRT3 * (c.r + c.q / 2); return orientation === 'b' ? { x: -x, y: -y } : { x, y }; };
  const where = new Map();
  for (const c of hex.geometry.cells) {
    const { x, y } = spot(c);
    where.set(c.name, { x, y });
    const pts = Array.from({ length: 6 }, (_, i) => `${(x + 0.98 * Math.cos((Math.PI / 3) * i)).toFixed(3)},${(y + 0.98 * Math.sin((Math.PI / 3) * i)).toFixed(3)}`).join(' ');
    svgEl('polygon', { points: pts, class: `thumb-hex c${c.colour}` }, svg);
  }
  const size = 1.5;
  for (const [cell, p] of Object.entries(hex.pieces(state))) {
    const at = where.get(cell);
    if (at) piece(layer, p, (at.x - size / 2 - VIEW.x) / VIEW.w, (at.y - size / 2 - VIEW.y) / VIEW.h, size / VIEW.w, size / VIEW.h);
  }
  box.append(layer);
  return box;
}

export function thumb(variant, state, orientation = 'w') {
  return variant === 'hex' ? hexThumb(state, orientation) : chessThumb(state, orientation);
}
