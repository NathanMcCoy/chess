// Aura chess: which moves get an animation (site/js/aura.js). Scores are given by hand, for the side to move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judge, readBook, small } from '../site/js/aura.js';
import { readFileSync } from 'node:fs';
import { variant } from '../site/js/variants/index.js';

const chess = variant('chess'), aura = variant('aura');
const cp = (...list) => list.map(c => ({ score: { cp: c } }));
// The last of `moves` judged, with the scores before it (best lines first) and after it
function last(moves, before, after, start = chess.start()) {
  const r = chess.replay(start, moves);
  assert.ok(!r.error, r.error);
  return judge({ fen: r.states.at(-2), uci: moves.at(-1), prev: moves.at(-2), before: before && cp(...before), after: after === undefined ? null : { cp: after } });
}
const from = (fen, move, before, after) => last([move], before, after, fen);

test('aura chess has the rules of chess', () => {
  assert.equal(aura.id, 'aura');
  assert.equal(aura.start(), chess.start());
  assert.deepEqual(aura.legal(aura.start()), chess.legal(chess.start()));
});

test('checkmate, at once, with the king it mates', () => {
  const v = last(['f2f3', 'e7e5', 'g2g4', 'd8h4']);
  assert.equal(v.kind, 'mate');
  assert.equal(v.king, 'e1');
  assert.equal(v.color, 'b');
});

test('ordinary moves get nothing, even the best ones', () => {
  assert.equal(last(['e2e4'], [30, 28], -30), null);
  assert.equal(last(['e2e4', 'e7e5', 'g1f3'], [35, 30], -35), null);
});

test('a sacrifice that works is brilliant (Légal’s mate: the queen is left to be taken)', () => {
  const line = ['e2e4', 'e7e5', 'g1f3', 'd7d6', 'f1c4', 'c8g4', 'b1c3', 'g7g6', 'f3e5'];
  assert.equal(last(line, [250, 60], -250).kind, 'brilliant');
});

test('the Halloween Gambit is bold; the same sacrifice when it simply loses is nothing', () => {
  const line = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'b1c3', 'g8f6', 'f3e5'];
  assert.equal(last(line, [20, 15], 170).kind, 'bold');
  assert.equal(last(line, [20, 15], 600), null);
});

test('an even trade isn’t a sacrifice, and nor is moving with a piece already lost', () => {
  assert.equal(last(['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6', 'b5c6'], [30, 28], -25), null);
  // White's knight on e5 is attacked by a pawn; White plays a quiet move elsewhere
  assert.equal(from('4k3/8/3p4/4N3/8/8/P7/4K3 w - - 0 1', 'a2a3', [10, 5], -5), null);
});

test('the only good move is great, unless anyone would play it', () => {
  const fen = '4k3/pp3ppp/8/8/8/8/PP3PPP/R3K3 w - - 0 1';
  assert.equal(from(fen, 'a1d1', [300, 0], -300).kind, 'great');
  assert.equal(from(fen, 'a1d1', [300, 280], -300), null);
  // Taking back on the same square
  assert.equal(last(['e2e4', 'd7d5', 'e4d5', 'd8d5'], [0, -300], 0), null);
  // Taking a queen left for free: winning a piece, no more
  assert.equal(from('4k3/8/8/3q4/8/8/8/3RK3 w - - 0 1', 'd1d5', [900, 0], -900).kind, 'wins');
});

test('a safe fork is cool, with what it attacks; a blundered one isn’t', () => {
  const fen = 'r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1';
  const v = from(fen, 'd5c7', [500, 490], -500);
  assert.equal(v.kind, 'fork');
  assert.deepEqual(v.targets.map(t => t.square).sort(), ['a8', 'e8']);
  assert.equal(from(fen, 'd5c7', [900, 890], 0), null);
});

test('promotion, en passant and double check', () => {
  assert.equal(from('8/P6k/8/8/8/8/8/K7 w - - 0 1', 'a7a8q', [900, 800], -900).kind, 'promotion');
  assert.equal(last(['e2e4', 'a7a6', 'e4e5', 'd7d5', 'e5d6'], [60, 55], -60).kind, 'passant');
  assert.equal(from('4k3/8/8/8/4N3/8/8/K3R3 w - - 0 1', 'e4f6', [600, 590], -600).kind, 'double');
});

test('without Stockfish’s scores, only checkmate is judged', () => {
  assert.equal(last(['e2e4']), null);
});

test('small ones: a book move, and Stockfish’s own choice', () => {
  const book = readBook(JSON.parse(readFileSync(new URL('../site/data/book.json', import.meta.url))));
  const after = chess.replay(chess.start(), ['e2e4', 'c7c5']).states.at(-1);
  assert.ok(book(after));
  assert.ok(!book(chess.replay(chess.start(), ['a2a3', 'h7h5', 'h2h4', 'a7a6']).states.at(-1)));
  const look = { fen: chess.start(), uci: 'd2d3', before: [{ score: { cp: 30 }, pv: ['d2d3'] }, { score: { cp: 28 } }], after: { cp: -30 } };
  assert.equal(judge(look).kind, 'best');
  assert.equal(judge({ ...look, inBook: true }).kind, 'book');
  assert.ok(small(judge(look)));
  assert.equal(judge({ ...look, uci: 'd2d4' }), null);
});

test('the coolest get the full treatment', () => {
  assert.equal(from('q3k3/8/8/3N4/8/8/8/4K3 w - - 0 1', 'd5c7', [500, 490], -500).kind, 'royal');
  assert.equal(from('4k3/pp3ppp/8/8/8/8/PP3PPP/R3K3 w - - 0 1', 'a1d1', [500, -100], -500).kind, 'clutch');
  assert.equal(from('8/P6k/8/8/8/8/8/K7 w - - 0 1', 'a7a8n', [100, 95], -100).kind, 'under');
  assert.ok(!small(from('q3k3/8/8/3N4/8/8/8/4K3 w - - 0 1', 'd5c7', [500, 490], -500)));
});
