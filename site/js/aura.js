// Aura chess: is a move worth an animation, and which one? No board or page code, so it can be tested
// on its own (tests/aura.test.mjs). Judged from Stockfish's look at the positions either side of the
// move, and from what the move does on the board.
//
//   mate         checkmate
//   brilliant    a sacrifice that works: material left to be taken, with nothing given away by it
//   bold         a sacrifice that doesn't quite, but isn't hopeless (the Halloween Gambit)
//   great        the only good move, by a distance, when it isn't an obvious capture
//   fork, double, promotion, passant   the cool ones, when they aren't mistakes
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
  double: { style: 'blue', badge: '!' },
  promotion: { style: 'blue', badge: '!' },
  passant: { style: 'blue', badge: '!' },
};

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
// before: Stockfish's best lines there, best first, [{ score }]; after: its score afterwards, for the
// side then to move (neither is needed for checkmate, which is judged at once)
// Returns null, or { kind, style, badge, from, to, piece, color, targets: [{ square, piece }], king }
export function judge({ fen, uci, prev = null, before = null, after = null }) {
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
  if (game.isCheckmate()) return say('mate');
  if (!before?.length || !after || legal === 1) return null;

  const best = winChance(before[0].score), now = 100 - winChance(after);
  const loss = Math.max(0, best - now);
  const won = m.captured ? VALUE[m.captured] : 0;
  const offered = winsMost(m.after);                       // what they can take now
  const already = inCheck ? Infinity : winsMost(flipped(fen));   // what they could have taken anyway
  const sacrifice = m.piece !== 'k' && !m.promotion && offered - won >= 2 && offered - won > already;
  if (sacrifice && loss <= 4 && now >= 50) return say('brilliant');
  // Offering the moved piece itself, for something (a pawn, a check): on purpose, not a slip
  if (sacrifice && loss <= 25 && now >= 25 && (won || game.inCheck()) && winsOn(m.after, m.to) >= 2) return say('bold');

  const recapture = !!prev && m.captured && prev.slice(2, 4) === m.to;
  const free = won - winsOn(m.after, m.to) >= 2;            // simply wins a piece: anyone would
  if (before.length > 1 && loss <= 2 && now >= 40 && legal > 2 && !recapture && !free
    && best - winChance(before[1].score) >= 20) return say('great');

  if (loss > 5) return null;
  const safe = winsOn(m.after, m.to) === 0;
  if (safe && targets.length >= 2 && moved !== 'k') return say('fork');
  if (game.attackers(king, me).length >= 2) return say('double');
  if (m.promotion && safe) return say('promotion');
  if (m.flags.includes('e')) return say('passant');
  return null;
}
