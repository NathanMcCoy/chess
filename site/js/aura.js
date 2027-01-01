// Aura effects: is a move worth an animation, and which one? No board or page code, so it can be tested
// on its own (tests/aura.test.mjs). Judged from Stockfish's look at the positions either side of the
// move, and from what the move does on the board. Three sizes:
//
// full (style mate, gold): the really cool ones
//   mate         checkmate
//   brilliant    a sacrifice that works: material left to be taken, with nothing given away by it
//   bold         a sacrifice that doesn't quite, but isn't hopeless (the Halloween Gambit)
//   clutch       the only move that holds or wins, everything else far worse
//   royal        a fork of king and queen
//   double       double check;  under   a pawn made anything but a queen, when that's right
//   passant      en passant: always, good move or not (it's that rare), so it's judged at once too
//   ascend, standoff (and soul, a middling one): rare ones, see rare() below
// middling (blue): five or more in most games (tuned on the site's own games, Dec 2026)
//   great        the only good move, by a distance, when it isn't an obvious capture
//   fork, promotion, wins (a piece, for nothing), threat (to a queen or rook), check
// small (green 'best', brown 'book'): a glint on the square, the board stays put
//   book         a known opening's move
//   best         Stockfish's own first choice
import { Chess } from '../vendor/chess.js';
import { winChance } from './review.js';

const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
const other = c => (c === 'w' ? 'b' : 'w');
// How each is shown: the look, and what its badge says
export const SHOWN = {
  mate: { style: 'mate', badge: '★' },
  brilliant: { style: 'gold', badge: '!!' },
  bold: { style: 'gold', badge: '!?' },
  great: { style: 'blue', badge: '!' },
  fork: { style: 'blue', badge: '!' },
  double: { style: 'gold', badge: '!!' },
  clutch: { style: 'gold', badge: '!' },
  royal: { style: 'gold', badge: '!!' },
  under: { style: 'gold', badge: '!!' },
  ascend: { style: 'gold', badge: '!!' },
  standoff: { style: 'gold', badge: '!' },
  soul: { style: 'blue', badge: '!' },
  promotion: { style: 'blue', badge: '!' },
  passant: { style: 'gold', badge: '!!' },
  wins: { style: 'blue', badge: '!' },
  threat: { style: 'blue', badge: '!' },
  check: { style: 'blue', badge: '!' },
  book: { style: 'book', badge: '' },
  best: { style: 'best', badge: '★' },
};
// How a checkmated king goes: a bishop, knight or pawn has two ways of its own; a queen or rook (most
// mates) any of the eight. Picked by the squares, so everyone watching sees the same one, as does a replay
const ENDS = ['chains', 'beam', 'slash', 'void', 'dust', 'ice', 'burn', 'smite'];
export const ending = ({ piece, from, to, king }) => {
  const ways = { b: ['slash', 'smite'], n: ['void', 'ice'], p: ['dust', 'burn'] }[piece] || ENDS;
  return ways[(([...from + to + king].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) * 2654435761) >>> 0) % 997 % ways.length];
};
// How exciting a move is to watch, 0 to 1: what the aura replay spends its song's best moments on.
// what: its verdict (or null); takes: the piece it takes, if any; check: whether it gives check
const HYPE = { mate: 1, passant: 0.95, royal: 0.92, brilliant: 0.92, under: 0.9, ascend: 0.9, standoff: 0.84, double: 0.82, clutch: 0.78, bold: 0.78, soul: 0.6, great: 0.55, promotion: 0.5, fork: 0.48, wins: 0.4, threat: 0.32, check: 0.32 };
export const hype = ({ what = null, takes = null, check = false }) =>
  Math.min(1, Math.max(HYPE[what?.kind] || 0.04, 0.04 + (takes ? 0.03 * VALUE[takes] + 0.03 : 0) + (check ? 0.16 : 0)) + (HYPE[what?.kind] && what.kind !== 'mate' && takes ? 0.04 : 0));
// In a game with nothing great in it, its best moments are still its best: raised so that they stand out
export function peaks(list) {
  const rest = list.filter(h => h < 1).sort((a, b) => b - a), top = rest[0] || 1, lift = top < 0.6 ? 0.6 / top : 1;
  const bar = rest[Math.min(2, rest.length - 1)] ?? 1;   // the best three of them
  return list.map(h => (h < 1 && h >= bar && h > 0.1 ? Math.min(0.95, h * Math.min(lift, 2.2)) : h));
}
export const small = what => what.style === 'book' || what.style === 'best';

// The opening book (data/book.json, from Lichess's openings list, CC0): the positions known openings
// go through, each as 8 hex digits (FNV-1a of its pieces, side to move, castling and en passant)
export function positionHash(fen) {
  let h = 0x811c9dc5;
  for (const ch of fen.split(' ').slice(0, 4).join(' ')) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}
export function readBook({ positions }) {
  const known = new Set(positions.match(/.{8}/g));
  return fen => known.has(positionHash(fen));
}

// The openings' names (data/openings.json, from the same list): fen -> "Sicilian Defense: Najdorf Variation"
export function readOpenings({ names }) {
  const known = new Map(Object.entries(names).flatMap(([name, at]) => at.match(/.{8}/g).map(h => [h, name])));
  return fen => known.get(positionHash(fen)) || null;
}

// The squares of the pieces giving check to the side to move
export function checkers(fen) {
  const board = new Chess(fen).board(), turn = fen.split(' ')[1], all = board.flat().filter(Boolean);
  const spot = sq => [sq.charCodeAt(0) - 97, Number(sq[1]) - 1], king = all.find(p => p.type === 'k' && p.color === turn);
  if (!king) return [];
  const [kx, ky] = spot(king.square), taken = new Set(all.map(p => p.square));
  return all.filter(p => {
    if (p.color === turn) return false;
    const [x, y] = spot(p.square), dx = kx - x, dy = ky - y, ax = Math.abs(dx), ay = Math.abs(dy);
    if (p.type === 'n') return ax * ay === 2;
    if (p.type === 'p') return ax === 1 && dy === (p.color === 'w' ? 1 : -1);
    if (p.type === 'k' || !((ax === ay && p.type !== 'r') || (!(dx && dy) && p.type !== 'b'))) return false;
    for (let i = 1; i < Math.max(ax, ay); i++) if (taken.has(String.fromCharCode(97 + x + Math.sign(dx) * i) + (y + Math.sign(dy) * i + 1))) return false;
    return true;
  }).map(p => p.square);
}

// What the side to move wins by capturing on a square, if both sides trade there sensibly
function winsOn(fen, square, moves = new Chess(fen).moves({ verbose: true })) {
  const takes = moves.filter(m => m.to === square && m.captured);
  if (!takes.length) return 0;
  const m = takes.reduce((a, b) => (VALUE[b.piece] < VALUE[a.piece] ? b : a));   // the cheapest piece takes first
  return Math.max(0, VALUE[m.captured] - winsOn(m.after, square));
}
// The most the side to move can win by capturing anywhere
function winsMost(fen) {
  const moves = new Chess(fen).moves({ verbose: true });
  return Math.max(0, ...[...new Set(moves.filter(m => m.captured).map(m => m.to))].map(sq => winsOn(fen, sq, moves)));
}
// The same position with the other side to move
const flipped = fen => { const f = fen.split(' '); f[1] = other(f[1]); f[3] = '-'; return f.join(' '); };

// fen: the position before; uci: the move; prev: the move before it (or null)
// inBook: whether it leads to a known opening's position
// before: Stockfish's best lines there, best first, [{ score, pv }]; after: its score afterwards, for the
// side then to move (neither is needed for checkmate or en passant, which are judged at once)
// Returns null, or { kind, style, badge, from, to, piece, color, targets: [{ square, piece }], king }, and
// for checkmate its ending (end)
export function judge({ fen, uci, prev = null, before = null, after = null, inBook = false }) {
  const game = new Chess(fen);
  const legal = game.moves().length;
  const inCheck = game.inCheck();
  const m = game.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  const me = m.color, them = other(me);
  const moved = m.promotion || m.piece;
  const theirs = game.board().flat().filter(p => p && p.color === them);
  const king = theirs.find(p => p.type === 'k').square;
  // The enemy pieces the moved piece now attacks that are worth more than it (the king always is)
  const targets = theirs.filter(p => game.attackers(p.square, me).includes(m.to) && VALUE[p.type] > VALUE[moved]).map(p => ({ square: p.square, piece: p.type }));
  const say = kind => ({ kind, ...SHOWN[kind], from: m.from, to: m.to, piece: moved, color: me, targets, king });
  if (game.isCheckmate()) { const v = say('mate'); return { ...v, end: ending(v) }; }
  if (m.flags.includes('e')) return say('passant');
  if (!before?.length || !after || legal === 1) return inBook ? say('book') : null;

  const best = winChance(before[0].score), now = 100 - winChance(after);
  const loss = Math.max(0, best - now);
  const won = m.captured ? VALUE[m.captured] : 0;
  const offered = winsMost(m.after);                       // what they can take now
  const sacrifice = m.piece !== 'k' && !m.promotion && !inCheck && offered - won >= 2
    && offered - won > winsMost(flipped(fen));             // (and more than they could have taken anyway)
  if (sacrifice && loss <= 4 && now >= 50) return say('brilliant');
  // Offering the moved piece itself, for something (a pawn, a check): on purpose, not a slip
  if (sacrifice && loss <= 25 && now >= 25 && (won || game.inCheck()) && winsOn(m.after, m.to) >= 2) return say('bold');

  if (inBook) return say('book');

  const recapture = !!prev && m.captured && prev.slice(2, 4) === m.to;
  const risk = winsOn(m.after, m.to), safe = risk === 0;
  const free = won - risk >= 2;                             // simply wins a piece: anyone would
  const gap = before.length > 1 && loss <= 2 && now >= 40 && legal > 2 && !recapture && !free ? best - winChance(before[1].score) : 0;
  if (gap >= 35 && !m.captured) return say('clutch');
  if (loss <= 5) {
    if (safe && targets.length >= 2 && moved !== 'k' && 'kq'.split('').every(p => targets.some(t => t.piece === p))) return say('royal');
    if (game.attackers(king, me).length >= 2) return say('double');
    if (m.promotion && moved !== 'q' && loss <= 1) return say('under');
  }
  if (gap >= 15) return say('great');

  if (loss <= 5) {
    if (safe && targets.length >= 2 && moved !== 'k') return say('fork');
    if (m.promotion && safe) return say('promotion');
    if (free && !recapture) return say('wins');
    if (loss <= 2 && safe && targets.some(t => t.piece === 'q' || t.piece === 'r')) return say('threat');
    if (loss <= 1 && safe && game.inCheck() && !m.captured) return say('check');
  }
  return uci === before[0].pv?.[0] && legal > 2 ? say('best') : null;
}

// The rare ones, each at most once a game (the first time it comes up), and only on a move judged good anyway:
//   ascend     a pawn becomes a queen
//   standoff   a rook or queen stops right in front of the other side's (28% of the site's games have one)
//   soul       a queen won by something less, not traded
// What move number n (from 1) would be, if anything: { kind, square: the rival's }
function rarity(line, states, n) {
  const uci = line[n - 1], [from, to] = [uci.slice(0, 2), uci.slice(2, 4)], before = new Chess(states[n - 1]), { type, color } = before.get(from), taken = before.get(to);
  if (uci[4] === 'q') return { kind: 'ascend' };
  if (taken?.type === 'q' && type !== 'q' && !(n > 1 && line[n - 2].slice(2, 4) === to && new Chess(states[n - 2]).get(to)?.type === 'q')) return { kind: 'soul' };
  if (taken || !'rq'.includes(type)) return null;
  const after = new Chess(states[n]);
  for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) {
    if (type === 'r' && dx && dy) continue;
    const square = String.fromCharCode(to.charCodeAt(0) + dx) + (Number(to[1]) + dy), there = /^[a-h][1-8]$/.test(square) && after.get(square);
    if (there && there.type === type && there.color !== color) return { kind: 'standoff', square };
  }
  return null;
}
// The verdict on the last move of line, made one of those if it is one; `plain` keeps what it was (for when the
// board can't be covered). states: the positions, from the start
export function rare(what, line, states) {
  if (!what || what.kind === 'book' || what.style === 'gold' || what.style === 'mate') return what;
  const it = rarity(line, states, line.length);
  if (!it) return what;
  for (let n = 1; n < line.length; n++) if (rarity(line, states, n)?.kind === it.kind) return what;
  return { ...what, ...SHOWN[it.kind], kind: it.kind, targets: it.square ? [{ square: it.square, piece: what.piece }] : [], plain: what };
}
