// Aura effects: which moves get an animation (site/js/aura.js). Scores are given by hand, for the side to move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ending, judge, readBook, small, SHOWN } from '../site/js/aura.js';
import { readFileSync } from 'node:fs';
import { ENDINGS, LOOKS, lookOf, sign } from '../site/js/boards/aurasigns.js';
import { variant } from '../site/js/variants/index.js';

const chess = variant('chess');
const cp = (...list) => list.map(c => ({ score: { cp: c } }));
// The last of `moves` judged, with the scores before it (best lines first) and after it
function last(moves, before, after, start = chess.start()) {
  const r = chess.replay(start, moves);
  assert.ok(!r.error, r.error);
  return judge({ fen: r.states.at(-2), uci: moves.at(-1), prev: moves.at(-2), before: before && cp(...before), after: after === undefined ? null : { cp: after } });
}
const from = (fen, move, before, after) => last([move], before, after, fen);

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

test('checkmates end in different ways: a bishop, knight and pawn in two of their own, a queen or rook in any', () => {
  const ends = new Set();
  for (const f of 'abcdefgh') for (const g of 'abcdefgh') ends.add(ending({ piece: 'q', from: `${f}4`, to: `${g}7`, king: 'g8' }));
  assert.deepEqual([...ends].sort(), Object.keys(ENDINGS).sort());
  assert.ok(['slash', 'smite'].includes(ending({ piece: 'b', from: 'a1', to: 'b2', king: 'g8' })));
  const v = last(['f2f3', 'e7e5', 'g2g4', 'd8h4']);
  assert.equal(v.end, ending(v), 'the same every time it’s shown');
});

test('every big move has looks of its own: name, colours and sign', () => {
  const looks = [...Object.values(LOOKS).flat(), ...Object.values(ENDINGS)];
  assert.equal(new Set(looks.map(l => l.name)).size, looks.length);
  const kinds = Object.keys(SHOWN).filter(k => k !== 'mate' && !small(SHOWN[k]));
  assert.deepEqual(Object.keys(LOOKS).sort(), kinds.sort());
  // Each sign draws something, and none throws at any moment (o counts what's drawn)
  const e = { cx: 3.5, cy: 3.5, fx: 1.5, fy: 1.5, king: [6.5, 0.5], targets: [[6.5, 0.5], [5.5, 5.5]], bits: Array.from({ length: 200 }, (_, i) => [(i * 0.37) % 1, (i * 0.61) % 1, (i * 0.83) % 1]), hot: '1,2,3', core: '4,5,6' };
  for (const what of [...kinds.flatMap(kind => LOOKS[kind].map((l, turn) => ({ kind, turn, style: SHOWN[kind].style }))), ...Object.keys(ENDINGS).map(end => ({ kind: 'mate', end }))]) {
    if ((what.kind === 'brilliant' && !what.turn) || what.end === 'chains') continue;   // drawn by aurafx.js itself
    let drawn = 0, depth = 0;
    const o = new Proxy({ globalAlpha: 1 }, { get: (t, k) => (k in t ? t[k] : (...a) => {
      assert.ok(a.every(v => typeof v !== 'number' || Number.isFinite(v)), `${what.end || what.kind}: ${k}(${a})`);
      if (k === 'arc' || k === 'ellipse') assert.ok(a[2] >= 0, `${what.end || what.kind}: a negative radius`);
      if (k === 'save') depth++; if (k === 'restore') depth--;
      if (['fill', 'stroke', 'fillRect'].includes(k)) drawn++;
      return { addColorStop(at) { assert.ok(at >= 0 && at <= 1); } };
    }), set: (t, k, v) => { t[k] = v; return true; } });
    for (let s = 0; s < 4.4; s += 0.02) for (const slow of [false, true]) sign(o, s, what, { ...e, slow });
    assert.ok(drawn > 20, `${what.end || lookOf(what).name} draws`);
    assert.equal(depth, 0);
  }
});

test('the same kind of move, one after another or every other move, never looks the same twice running', () => {
  for (const [kind, looks] of Object.entries(LOOKS)) {
    assert.ok(looks.length >= 3 && looks.length % 2, kind);
    for (let turn = 0; turn < 20; turn++) for (const gap of [1, 2]) assert.notEqual(lookOf({ kind, turn }), lookOf({ kind, turn: turn + gap }));
  }
  assert.equal(new Set([0, 1, 2, 3, 4].map(turn => lookOf({ kind: 'check', turn }))).size, 5, 'five checks running, five looks');
});
