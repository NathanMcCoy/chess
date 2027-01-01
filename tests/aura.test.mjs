// Aura effects: which moves get an animation (site/js/aura.js). Scores are given by hand, for the side to move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ending, judge, rare, readBook, small, SHOWN, readOpenings, checkers, hype, peaks } from '../site/js/aura.js';
import { pickShot } from '../site/js/boards/aurafilm.js';
import { readFileSync } from 'node:fs';
import { ENDINGS, LOOKS, behind, lookOf, sign } from '../site/js/boards/aurasigns.js';
import { SCENES } from '../site/js/boards/aurascenes.js';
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

test('promotion and double check', () => {
  assert.equal(from('8/P6k/8/8/8/8/8/K7 w - - 0 1', 'a7a8q', [900, 800], -900).kind, 'promotion');
  assert.equal(from('4k3/8/8/8/4N3/8/8/K3R3 w - - 0 1', 'e4f6', [600, 590], -600).kind, 'double');
});

test('en passant always gets the full treatment: good or bad, and without waiting for Stockfish', () => {
  const line = ['e2e4', 'a7a6', 'e4e5', 'd7d5', 'e5d6'];
  for (const v of [last(line), last(line, [60, 55], -60), last(line, [60, 55], 900)]) { assert.equal(v.kind, 'passant'); assert.equal(v.style, 'gold'); }
  // Only en passant itself, though
  assert.equal(last(['e2e4', 'a7a6', 'e4e5', 'd7d5', 'e5e6']), null, 'an ordinary pawn move beside one');
  assert.ok(LOOKS.passant.every(l => !l.sign), 'its own sign in every look');
  assert.ok(hype({ what: { kind: 'passant' }, takes: 'p' }) > hype({ what: { kind: 'brilliant' } }));
});

test('the rare ones: once a game, only on a good move, and never in place of a bigger one', () => {
  const best = { kind: 'best', ...SHOWN.best }, kindOf = (fen, moves, what = best) => { const r = chess.replay(fen, moves); assert.ok(!r.error, r.error); return rare(what, moves, r.states)?.kind; };
  const rooks = 'r3k3/8/8/8/8/8/8/R3K3 w - - 0 1', meet = ['a1a7'];
  assert.equal(kindOf(rooks, meet), 'standoff');
  assert.equal(kindOf(rooks, ['a1a5']), 'best', 'from further off it is only an open file');
  assert.equal(kindOf(rooks, meet, null), undefined, 'not on a poor move');
  assert.equal(kindOf(rooks, meet, { kind: 'brilliant', ...SHOWN.brilliant }), 'brilliant');
  assert.equal(kindOf(rooks, ['a1a7', 'a8b8', 'a7a1', 'b8b7', 'a1b1', 'b7b2']), 'best', 'the second time is nothing new');
  assert.equal(kindOf('4k3/P7/8/8/8/8/8/4K3 w - - 0 1', ['a7a8q'], { kind: 'promotion', ...SHOWN.promotion }), 'ascend');
  assert.equal(kindOf('4k3/8/8/3q4/8/4N3/8/4K3 w - - 0 1', ['e3d5']), 'soul');
  assert.equal(kindOf('3qk3/8/8/8/8/8/8/3QK3 w - - 0 1', ['d1d8', 'e8d8']), 'best', 'a trade of queens is not one won');
  const v = rare(best, meet, chess.replay(rooks, meet).states);
  assert.deepEqual([v.plain, v.targets.map(t => t.square), v.style], [best, ['a8'], 'gold']);
});

test('without Stockfish’s scores, only checkmate and en passant are judged', () => {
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
  const e = { cx: 3.5, cy: 3.5, fx: 1.5, fy: 1.5, king: [6.5, 0.5], targets: [[6.5, 0.5], [5.5, 5.5]], bits: Array.from({ length: 200 }, (_, i) => [(i * 0.37) % 1, (i * 0.61) % 1, (i * 0.83) % 1]), color: 'w', piece: 'r', art: () => ({}), hot: '1,2,3', core: '4,5,6' };
  for (const what of [...kinds.flatMap(kind => LOOKS[kind].map((l, turn) => ({ kind, turn, style: SHOWN[kind].style }))), ...Object.keys(ENDINGS).map(end => ({ kind: 'mate', end }))]) {
    if ((what.kind === 'brilliant' && !what.turn) || what.end === 'chains') continue;   // drawn by aurafx.js itself
    const scene = SCENES[what.kind];   // (these have a scene in place of a sign)
    let drawn = 0, depth = 0;
    const o = new Proxy({ globalAlpha: 1 }, { get: (t, k) => (k in t ? t[k] : (...a) => {
      assert.ok(a.every(v => typeof v !== 'number' || Number.isFinite(v)), `${what.end || what.kind}: ${k}(${a})`);
      if (k === 'arc' || k === 'ellipse') assert.ok(a[2] >= 0, `${what.end || what.kind}: a negative radius`);
      if (k === 'save') depth++; if (k === 'restore') depth--;
      if (['fill', 'stroke', 'fillRect'].includes(k)) drawn++;
      return { addColorStop(at) { assert.ok(at >= 0 && at <= 1); } };
    }), set: (t, k, v) => { t[k] = v; return true; } });
    for (let s = 0; s < 4.4; s += 0.02) for (const slow of [false, true]) { if (scene) for (const piece of 'rq') for (const color of 'wb') scene(o, s, { ...e, slow, piece, color }); sign(o, s, what, { ...e, slow }); behind(o, s, what, { ...e, slow }); }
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

test('an opening is named by its position, however it was reached', () => {
  const nameOf = readOpenings(JSON.parse(readFileSync(new URL('../site/data/openings.json', import.meta.url))));
  const after = moves => nameOf(chess.replay(chess.start(), moves).states.at(-1));
  assert.equal(after(['e2e4', 'c7c5']), 'Sicilian Defense');
  assert.equal(after(['e2e4', 'e7e6', 'd2d4', 'd7d5', 'e4e5']), 'French Defense: Advance Variation');
  assert.equal(after(['d2d4', 'e7e6', 'e2e4', 'd7d5', 'e4e5']), 'French Defense: Advance Variation');
  assert.equal(after(['a2a3', 'h7h5', 'h2h4', 'a7a6']), null);
});

test('how exciting a move is: mate most, then the great ones; a quiet game’s best still stands out', () => {
  const [mate, brilliant, check, capture, quiet] = [{ what: { kind: 'mate' } }, { what: { kind: 'brilliant' } }, { check: true }, { takes: 'n' }, {}].map(hype);
  assert.ok(mate === 1 && mate > brilliant && brilliant > check && check > capture && capture > quiet);
  const dull = peaks([0.04, 0.04, 0.3, 0.1, 0.04]);
  assert.ok(dull[2] >= 0.55 && dull[0] === 0.04);
});

test('which pieces give check', () => {
  assert.deepEqual(checkers('4k3/8/8/8/8/8/8/4R1K1 b - - 0 1'), ['e1']);
  assert.deepEqual(checkers('4k3/8/8/4p3/8/8/8/4R1K1 b - - 0 1'), []);
  assert.deepEqual(checkers('4k3/8/5N2/8/8/8/8/4R1K1 b - - 0 1').sort(), ['e1', 'f6']);
  assert.deepEqual(checkers('4k3/3P4/8/8/8/8/8/6K1 b - - 0 1'), ['d7']);
  assert.deepEqual(checkers('8/8/8/8/8/3k4/4p3/3K4 w - - 0 1'), ['e2']);
  assert.deepEqual(checkers('4k3/8/8/8/B7/8/8/6K1 b - - 0 1'), ['a4']);
});

test('the replay’s camera: a new shot every time, with what matters in the picture', () => {
  let last = null;
  const seen = new Set();
  for (let ply = 5; ply < 80; ply++) {
    const to = [(ply * 3) % 8 + 0.5, (ply * 5) % 8 + 0.5], from = [(ply * 7) % 8 + 0.5, 4.5], king = ply % 6 ? null : [0.5, 7.5];
    const shot = pickShot({ ply, to, from, takes: ply % 4 === 0, king, force: (ply % 10) / 10, seed: 3, last });
    assert.notEqual(shot.name, last);
    assert.ok(shot.zoom >= 0.9 && shot.zoom <= 2.1 && Math.abs(shot.tilt) <= 9, JSON.stringify(shot));
    // Where the piece lands (and the king it checks), on the screen (0 to 8): never out of it
    for (const spot of king ? [to, king] : [to]) for (const i of [0, 1]) { const at = 4 + (spot[i] - 4) * shot.zoom + (4 - [shot.x, shot.y][i]) * 0.8 * shot.zoom; assert.ok(at > 0.2 && at < 7.8, `${shot.name} ${at}`); }
    seen.add(last = shot.name);
  }
  assert.equal(seen.size, 7);
  // Quiet moves are filmed from further back, and straighter, than exciting ones
  const film = force => Array.from({ length: 40 }, (_, i) => pickShot({ ply: 10 + i, to: [5.5, 3.5], from: [4.5, 5.5], takes: false, king: null, force })), mean = (list, k) => list.reduce((a, s) => a + Math.abs(s[k]), 0) / list.length;
  assert.ok(mean(film(0.05), 'zoom') < mean(film(0.9), 'zoom') - 0.2 && mean(film(0.05), 'tilt') < mean(film(0.9), 'tilt') * 0.6);
});
