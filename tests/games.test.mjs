// Games (server/games.mjs), between people and against Stockfish, with a clock the test controls
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.mjs';
import { makeGames, checkName, KEEP } from '../server/games.mjs';

const dir = mkdtempSync(join(tmpdir(), 'chess-games-'));
const dbs = [], all = [];
after(() => { all.forEach(g => g.stop()); dbs.forEach(d => d.close()); rmSync(dir, { recursive: true, force: true }); });

let n = 0;
function setup() {
  const db = openDb(join(dir, `db${++n}`));
  dbs.push(db);
  const clock = { t: 1_000_000_000 };
  const changes = [];
  const games = makeGames(db, { now: () => clock.t, changed: id => changes.push(id) });
  all.push(games);
  return { db, games, clock, changes };
}
const TEN_FIVE = { w: { minutes: 10, increment: 5 }, b: { minutes: 10, increment: 5 } };
const err = (status, re) => e => e.status === status && (!re || re.test(e.message));
const DAY = 86_400_000;

// A game with both sides seated: White (Ann) made it, Black (Bob) joined
function started(times = TEN_FIVE) {
  const s = setup();
  const made = s.games.create({ color: 'w', times, name: 'Ann' });
  const joined = s.games.join(made.id, null, 'Bob');
  return { ...s, id: made.id, w: made.seat, b: joined.seat };
}
// A game against Stockfish: you play `color`
function vsBot(color = 'w', extra = {}) {
  const s = setup();
  const made = s.games.create({ against: 'bot', color, level: 4, name: 'Ann', ...extra });
  return { ...s, id: made.id, seat: made.seat };
}

test('names: 3 to 16 characters, any you like, tidied', () => {
  assert.equal(checkName('  Nathan   McCoy '), 'Nathan McCoy');
  assert.equal(checkName('Zoë'), 'Zoë');
  assert.equal(checkName('🐟🐟🐟'), '🐟🐟🐟', 'characters, not bytes');
  assert.equal(checkName('x'.repeat(16)), 'x'.repeat(16));
  for (const bad of ['ab', '  a  ', 'x'.repeat(17), 'a\u0000bc', 'ab​', null, 42]) assert.throws(() => checkName(bad), err(400, /3 to 16/), String(bad));
});

test('making a game checks its settings, and needs a name', () => {
  const { games } = setup();
  const name = 'Ann';
  assert.throws(() => games.create({ color: 'w', times: { w: { minutes: 0.1, increment: 0 }, b: { minutes: 5, increment: 0 } }, name }), err(400, /30 seconds/));
  assert.throws(() => games.create({ color: 'w', times: { w: { minutes: 5, increment: 999 }, b: { minutes: 5, increment: 0 } }, name }), err(400));
  assert.throws(() => games.create({ color: 'w', times: { w: { minutes: 5, increment: 0 } }, name }), err(400), 'both sides need one');
  assert.throws(() => games.create({ color: 'purple', times: TEN_FIVE, name }), err(400));
  assert.throws(() => games.create({ variant: 'checkers', color: 'w', times: TEN_FIVE, name }), err(400));
  assert.throws(() => games.create({ color: 'w', times: TEN_FIVE }), err(400, /Names/));
  assert.throws(() => games.create({ against: 'bot', level: 11, name }), err(400, /levels/));
  assert.throws(() => games.create({ against: 'bot', variant: 'hex', level: 4, name }), err(400, /The bot’s levels are 1 to 3/));
  assert.throws(() => games.create({ against: 'bot', variant: 'hex', start: 'x', name }), err(400, /usual position/), 'no chosen positions on the site');
  assert.throws(() => games.create({ against: 'robot', name }), err(400));
});

test('a new game waits for an opponent, with nobody’s clock running', () => {
  const { games, changes } = setup();
  const made = games.create({ color: 'b', times: TEN_FIVE, name: 'Ann' });
  assert.match(made.id, /^[\w-]{12}$/);
  assert.equal(made.color, 'b');
  const v = games.get(made.id, made.seat);
  assert.equal(v.status, 'waiting');
  assert.equal(v.you, 'b');
  assert.deepEqual(v.players, { w: { name: null, bot: false, joined: false }, b: { name: 'Ann', bot: false, joined: true } });
  assert.deepEqual(v.clocks, { w: 600_000, b: 600_000 });
  assert.equal(v.running, null);
  assert.equal(v.variant, 'chess');
  assert.equal(v.bot, null);
  assert.ok(!JSON.stringify(v).includes(made.seat) && !('w_seat' in v), 'no seat keys in what anyone can see');
  assert.deepEqual(changes, [made.id]);
  assert.equal(games.get(made.id, 'someone-else').you, null, 'a watcher');
  assert.throws(() => games.get('nope'), err(404));
});

test('random colour picks one, and both happen', () => {
  const { games } = setup();
  const seen = new Set();
  for (let i = 0; i < 40; i++) seen.add(games.create({ times: TEN_FIVE, name: 'Ann' }).color);
  assert.deepEqual([...seen].sort(), ['b', 'w']);
});

test('joining takes the other side, once, with the joiner’s name', () => {
  const { games } = setup();
  const made = games.create({ color: 'w', times: TEN_FIVE, name: 'Ann' });
  assert.throws(() => games.join(made.id, null, 'x'), err(400, /Names/));
  const j = games.join(made.id, null, 'Bob');
  assert.equal(j.color, 'b');
  const v = games.get(made.id);
  assert.equal(v.status, 'playing');
  assert.deepEqual([v.players.w.name, v.players.b.name], ['Ann', 'Bob']);
  assert.throws(() => games.join(made.id, null, 'Cat'), err(409), 'a third person can’t');
  assert.deepEqual(games.join(made.id, made.seat, 'Ann'), { seat: null, color: 'w' }, 'the maker opening the link again is already in it');
});

test('anyone may use any name, the same one too', () => {
  const { games } = setup();
  const made = games.create({ color: 'w', times: TEN_FIVE, name: 'Ann' });
  games.join(made.id, null, 'Ann');
  assert.deepEqual(Object.values(games.get(made.id).players).map(p => p.name), ['Ann', 'Ann']);
});

test('turns, seats and legal moves are enforced', () => {
  const { games, id, w, b } = started();
  assert.throws(() => games.move(id, b, 'e7e5'), err(409, /not your turn/));
  assert.throws(() => games.move(id, 'stranger', 'e2e4'), err(403));
  assert.throws(() => games.move(id, w, 'e2e5'), err(400, /legal/));
  assert.throws(() => games.move(id, w, 'Nf3'), err(400), 'moves are in UCI');
  assert.deepEqual(games.move(id, w, 'e2e4').moves, ['e2e4']);
});

test('clocks: none before White’s first move, then each side’s own, with its increment', () => {
  // White 3+2, Black 10+5
  const { games, clock, id, w, b } = started({ w: { minutes: 3, increment: 2 }, b: { minutes: 10, increment: 5 } });
  clock.t += 30_000;   // White thinks for 30 s before the first move: no clock yet
  let v = games.move(id, w, 'e2e4');
  assert.deepEqual(v.clocks, { w: 180_000, b: 600_000 }, 'no time used, and no increment, before clocks run');
  assert.equal(v.running, 'b');
  clock.t += 4_000;
  assert.equal(games.get(id).clocks.b, 596_000, 'Black’s clock is running');
  v = games.move(id, b, 'e7e5');
  assert.equal(v.clocks.b, 600_000 - 4_000 + 5_000, 'Black: less 4 s, plus 5 s');
  assert.equal(v.running, 'w');
  clock.t += 10_000;
  v = games.move(id, w, 'g1f3');
  assert.equal(v.clocks.w, 180_000 - 10_000 + 2_000, 'White: less 10 s, plus 2 s');
});

test('a game between people with no clock', () => {
  const { games, clock, id, w, b } = started(null);
  assert.equal(games.get(id).times, null);
  assert.equal(games.get(id).clocks, null);
  games.move(id, w, 'e2e4');
  clock.t += 3 * 3_600_000;
  const v = games.move(id, b, 'e7e5');
  assert.equal(v.running, null, 'nothing runs');
  assert.equal(games.flag(id), false);
  assert.equal(v.status, 'playing');
});

test('running out of time loses, even if nobody moves', () => {
  const { games, clock, id, w, b } = started({ w: { minutes: 1, increment: 0 }, b: { minutes: 1, increment: 0 } });
  games.move(id, w, 'e2e4');
  clock.t += 59_000;
  assert.equal(games.flag(id), false, 'a second left');
  clock.t += 2_000;
  assert.equal(games.flag(id), true);
  const v = games.get(id);
  assert.equal(v.status, 'over');
  assert.deepEqual(v.result, { winner: 'w', reason: 'time' });
  assert.equal(v.clocks.b, 0);
  assert.equal(v.running, null);
  assert.equal(v.ended, clock.t, 'when it ended');
  assert.throws(() => games.move(id, b, 'e7e5'), err(409));
});

test('a move after the flag has fallen (but before the timer saw it) is refused', () => {
  const { games, clock, id, w, b } = started({ w: { minutes: 1, increment: 0 }, b: { minutes: 1, increment: 0 } });
  games.move(id, w, 'e2e4');
  clock.t += 61_000;
  assert.throws(() => games.move(id, b, 'e7e5'), err(409, /time ran out/));
  assert.deepEqual(games.get(id).result, { winner: 'w', reason: 'time' });
});

test('checkmate ends it', () => {
  const { games, id, w, b } = started();
  games.move(id, w, 'f2f3');
  games.move(id, b, 'e7e5');
  games.move(id, w, 'g2g4');
  const v = games.move(id, b, 'd8h4');
  assert.equal(v.status, 'over');
  assert.deepEqual(v.result, { winner: 'b', reason: 'checkmate' });
  assert.equal(v.running, null, 'the clocks stop');
});

test('resigning gives the other side the game, and stops the clock where it was', () => {
  const { games, clock, id, w, b } = started();
  games.move(id, w, 'e2e4');
  clock.t += 7_000;
  const v = games.resign(id, b);
  assert.deepEqual(v.result, { winner: 'w', reason: 'resign' });
  clock.t += 60_000;
  assert.equal(games.get(id).clocks.b, 593_000, 'not still running');
});

test('draws: offered, declined, offered again and accepted', () => {
  const { games, id, w, b } = started();
  games.move(id, w, 'e2e4');
  assert.equal(games.offerDraw(id, w).drawOffer, 'w');
  assert.equal(games.declineDraw(id, b).drawOffer, null);
  games.offerDraw(id, w);
  games.move(id, b, 'e7e5');
  assert.equal(games.get(id).drawOffer, null, 'a move answers an offer with no');
  games.offerDraw(id, b);
  const v = games.offerDraw(id, w);
  assert.deepEqual(v.result, { winner: null, reason: 'agreement' });
});

test('calling a game off: only before both sides have moved', () => {
  const a = started();
  a.games.move(a.id, a.w, 'e2e4');
  assert.equal(a.games.abort(a.id, a.b).status, 'aborted');
  const c = started();
  c.games.move(c.id, c.w, 'e2e4');
  c.games.move(c.id, c.b, 'e7e5');
  assert.throws(() => c.games.abort(c.id, c.w), err(409));
  const { games } = setup();
  const waiting = games.create({ color: 'w', times: TEN_FIVE, name: 'Ann' });
  assert.equal(games.abort(waiting.id, waiting.seat).status, 'aborted', 'a game nobody joined');
  assert.throws(() => games.abort(waiting.id, 'stranger'), err(403));
});

test('a flag that fell while the server was down is seen when it starts again', () => {
  const { db, games, clock, id, w } = started({ w: { minutes: 1, increment: 0 }, b: { minutes: 1, increment: 0 } });
  games.move(id, w, 'e2e4');
  games.stop();
  clock.t += 120_000;
  const again = makeGames(db, { now: () => clock.t });
  all.push(again);
  assert.deepEqual(again.get(id).result, { winner: 'w', reason: 'time' });
});

// --- Against Stockfish ------------------------------------------------------------------------
test('a game against Stockfish: playing at once, no clock, and your browser sends both sides’ moves', () => {
  const { games, id, seat } = vsBot('b', { evalBar: true });
  const v = games.get(id, seat);
  assert.equal(v.status, 'playing');
  assert.equal(v.you, 'b');
  assert.equal(v.bot, 'w');
  assert.equal(v.level, 4);
  assert.equal(v.evalBar, true);
  assert.equal(v.times, null);
  assert.deepEqual(v.players, { w: { name: 'Stockfish', bot: true, level: 4, joined: true }, b: { name: 'Ann', bot: false, joined: true } });
  assert.deepEqual(games.move(id, seat, 'e2e4').moves, ['e2e4'], 'Stockfish’s move, sent by the player’s page');
  assert.deepEqual(games.move(id, seat, 'e7e5').moves, ['e2e4', 'e7e5']);
  assert.throws(() => games.move(id, 'stranger', 'g1f3'), err(403));
  assert.throws(() => games.join(id, null, 'Bob'), err(409), 'nobody else can sit down');
  assert.throws(() => games.offerDraw(id, seat), err(409, /draw/));
});

test('against Stockfish: taking back goes to before your last move', () => {
  const { games, id, seat } = vsBot('w');
  assert.throws(() => games.undo(id, seat), err(409, /no move of yours/));
  for (const m of ['e2e4', 'e7e5', 'g1f3', 'b8c6']) games.move(id, seat, m);
  assert.deepEqual(games.undo(id, seat).moves, ['e2e4', 'e7e5'], 'Stockfish’s reply and your move');
  games.move(id, seat, 'd2d4');
  assert.deepEqual(games.undo(id, seat).moves, ['e2e4', 'e7e5'], 'your move, when Stockfish hasn’t replied yet');
  const people = started();
  people.games.move(people.id, people.w, 'e2e4');
  assert.throws(() => people.games.undo(people.id, people.w), err(409, /against the bot/), 'not between people');
});

test('against Stockfish: leaving calls it off at any point, and the evaluation bar is off unless asked', () => {
  const { games, id, seat } = vsBot('w');
  for (const m of ['e2e4', 'e7e5', 'g1f3', 'b8c6']) games.move(id, seat, m);
  assert.equal(games.abort(id, seat).status, 'aborted');
  assert.equal(games.get(id).evalBar, false);
  const people = setup().games.create({ color: 'w', times: TEN_FIVE, evalBar: true, name: 'Ann' });
  assert.ok(people.id, 'between people the evaluation bar isn’t a choice any more');
});

// --- The idle rules, and how long games are kept ---------------------------------------------
test('a Stockfish game left for a day ends: it can’t be resumed, and it’s deleted, never shown as past', () => {
  const { games, clock, id, seat } = vsBot('w');
  games.move(id, seat, 'e2e4');
  clock.t += DAY - 1000;
  assert.equal(games.get(id, seat).status, 'playing', 'opening it within the day counts as being there');
  clock.t += DAY - 1000;
  games.move(id, seat, 'e7e5');
  clock.t += DAY + 1;
  assert.throws(() => games.get(id, seat), err(410, /over a day/));
  assert.throws(() => games.move(id, seat, 'g1f3'), err(410));
  assert.equal(games.get(id).status, 'playing', 'a watcher still sees it until the sweep');
  assert.equal(games.sweep(), 1);
  assert.throws(() => games.get(id), err(404));
  assert.deepEqual(games.past().games, []);
});

test('the sweep keeps finished games 90 days, and a timed game that has started is left to its clock', () => {
  const s = started({ w: { minutes: 1, increment: 0 }, b: { minutes: 1, increment: 0 } });
  s.games.move(s.id, s.w, 'e2e4');
  const quiet = s.games.create({ color: 'w', times: null, name: 'Ann' });
  const q2 = s.games.join(quiet.id, null, 'Bob');
  s.games.move(quiet.id, quiet.seat, 'e2e4');
  const waiting = s.games.create({ color: 'w', times: TEN_FIVE, name: 'Ann' });
  s.clock.t += 61_000;
  s.games.flag(s.id);
  assert.equal(s.games.get(s.id).status, 'over');
  s.clock.t += DAY;
  assert.equal(s.games.sweep(), 2, 'the untimed game left for a day, and the game nobody joined');
  assert.throws(() => s.games.get(quiet.id), err(404));
  assert.throws(() => s.games.get(waiting.id), err(404));
  const ended = s.games.get(s.id).ended;
  s.clock.t = ended + KEEP.finished - 1;
  assert.equal(s.games.sweep(), 0, 'the finished game, just under 90 days');
  s.clock.t = ended + KEEP.finished + 1;
  assert.equal(s.games.sweep(), 1);
  assert.throws(() => s.games.get(s.id), err(404));
  assert.ok(q2);
});

test('the sweep also runs when the server starts', () => {
  const { db, games, clock, id, seat } = vsBot('w');
  games.move(id, seat, 'e2e4');
  games.stop();
  clock.t += DAY + 1;
  const again = makeGames(db, { now: () => clock.t });
  all.push(again);
  assert.throws(() => again.get(id), err(404));
});

// --- Resume, Live games and View games -------------------------------------------------------
test('your games still going, with a move played, newest first, for Resume', () => {
  const { games, clock } = setup();
  const bot = games.create({ against: 'bot', color: 'w', level: 3, name: 'Ann' });
  games.move(bot.id, bot.seat, 'e2e4');
  clock.t += 1000;
  const person = games.create({ color: 'b', times: TEN_FIVE, name: 'Ann' });
  const bob = games.join(person.id, null, 'Bob').seat;   // Bob plays White
  const fresh = games.create({ against: 'bot', color: 'w', level: 3, name: 'Ann' });   // no move yet
  const waiting = games.create({ color: 'w', times: TEN_FIVE, name: 'Ann' });          // nobody joined
  const done = games.create({ against: 'bot', color: 'w', level: 3, name: 'Ann' });
  games.resign(done.id, done.seat);
  const all = { [bot.id]: bot.seat, [person.id]: person.seat, [fresh.id]: fresh.seat, [waiting.id]: waiting.seat, [done.id]: done.seat, nope: 'x' };
  assert.deepEqual(games.mine(all).map(g => [g.id, g.you]), [[bot.id, 'w']], 'not a game with no moves, waiting or not, nor a finished one');
  clock.t += 1000;
  games.move(person.id, bob, 'e2e4');
  assert.deepEqual(games.mine(all).map(g => [g.id, g.you]), [[person.id, 'b'], [bot.id, 'w']], 'once a move is played it’s offered, newest first');
  assert.deepEqual(games.mine({ [bot.id]: 'wrong seat' }), []);
  assert.deepEqual(games.mine(null), []);
});

test('Live games lists games waiting for an opponent, while their maker is here, for an hour', () => {
  const { games, clock } = setup();
  const one = games.create({ color: 'w', times: TEN_FIVE, name: 'Maker' });
  const two = games.create({ color: 'b', times: { w: { minutes: 3, increment: 2 }, b: { minutes: 10, increment: 5 } }, name: 'Other' });
  const untimed = games.create({ color: 'w', times: null, name: 'Slow' });
  games.create({ against: 'bot', color: 'w', name: 'Ann' });   // against Stockfish: never open
  const { open } = games.lobby(() => true);
  assert.deepEqual(open.map(g => g.id).sort(), [one.id, two.id, untimed.id].sort());
  const a = open.find(g => g.id === one.id), b = open.find(g => g.id === two.id);
  assert.deepEqual([a.by, a.side], ['Maker', 'b'], 'who made it, and the side you’d get');
  assert.deepEqual([b.by, b.side], ['Other', 'w']);
  assert.deepEqual(b.times, { w: { base: 180_000, inc: 2000 }, b: { base: 600_000, inc: 5000 } });
  assert.equal(open.find(g => g.id === untimed.id).times, null);
  assert.ok(!JSON.stringify(games.lobby(() => true)).includes(one.seat), 'no seat keys');
  assert.deepEqual(games.lobby(id => id === one.id).open.map(g => g.id), [one.id], 'a maker who has gone isn’t listed');
  games.join(one.id, null, 'Joiner');
  assert.ok(!games.lobby(() => true).open.some(g => g.id === one.id), 'joined: off the list');
  clock.t += 3_600_001;
  assert.deepEqual(games.lobby(() => true).open, [], 'not after an hour');
});

test('View games > Live: every game being played, Stockfish games too, with the position now, for 30 minutes after the last move', () => {
  const { games, clock } = setup();
  const p = games.create({ color: 'w', times: TEN_FIVE, name: 'Ann' });
  games.join(p.id, null, 'Bob');
  games.move(p.id, p.seat, 'e2e4');
  const bot = games.create({ against: 'bot', color: 'b', level: 7, name: 'Cat' });
  games.create({ color: 'w', times: TEN_FIVE, name: 'Wait' });   // not being played yet
  let { games: live } = games.live();
  assert.deepEqual(live.map(g => g.id).sort(), [p.id, bot.id].sort());
  const pc = live.find(g => g.id === p.id);
  assert.deepEqual([pc.players.w.name, pc.players.b.name, pc.moves, pc.turn], ['Ann', 'Bob', 1, 'b']);
  assert.equal(pc.position, 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', 'the position, for its picture');
  assert.deepEqual(live.find(g => g.id === bot.id).players.w, { name: 'Stockfish', bot: true, level: 7, joined: true });
  clock.t += KEEP.live + 1;
  assert.deepEqual(games.live().games, [], 'nobody has moved or been there for half an hour');
  games.get(bot.id, bot.seat);   // the player comes back to it
  assert.deepEqual(games.live().games.map(g => g.id), [bot.id], 'resumed: back in the list');
  games.resign(bot.id, bot.seat);
  assert.deepEqual(games.live().games, [], 'over');
});

test('View games > Past: finished games, newest first, a page at a time, by variant', () => {
  const { games, clock } = setup();
  const ids = [];
  for (let i = 0; i < 5; i++) {
    clock.t += 1000;
    const g = games.create({ against: 'bot', color: 'w', level: 2, name: `Player ${i}` });
    games.move(g.id, g.seat, 'f2f3');
    games.move(g.id, g.seat, 'e7e5');
    games.move(g.id, g.seat, 'g2g4');
    games.move(g.id, g.seat, 'd8h4');
    ids.push(g.id);
  }
  const left = games.create({ against: 'bot', color: 'w', name: 'Leaver' });
  games.abort(left.id, left.seat);   // left without a result: not a past game
  const hex = games.create({ variant: 'hex', color: 'w', times: null, name: 'Hexer' });
  const hb = games.join(hex.id, null, 'Hexed');
  clock.t += 1000;
  games.resign(hex.id, hb.seat);
  const first = games.past({ limit: 4 });
  assert.deepEqual(first.games.map(g => g.id), [hex.id, ...ids.slice(2).reverse()]);
  assert.ok(first.next);
  const second = games.past({ limit: 4, before: first.next });
  assert.deepEqual(second.games.map(g => g.id), ids.slice(0, 2).reverse());
  assert.equal(second.next, null);
  const g = second.games[0];
  assert.deepEqual([g.players.w.name, g.players.b.name, g.result.winner, g.result.reason, g.moves], ['Player 1', 'Stockfish', 'b', 'checkmate', 4]);
  assert.deepEqual(games.past({ variant: 'hex' }).games.map(x => x.id), [hex.id]);
  assert.deepEqual(games.past({ before: 'junk' }).games.length, 6, 'a broken cursor is the first page');
});

test('a hexagonal chess game: its own start, its own rules, and the lists say which it is', () => {
  const { games } = setup();
  const made = games.create({ variant: 'hex', color: 'w', times: TEN_FIVE, name: 'Ann' });
  const v = games.get(made.id, made.seat);
  assert.equal(v.variant, 'hex');
  assert.match(v.start, /^6\/P5p\//, 'Gliński’s starting position');
  assert.equal(games.lobby().open[0].variant, 'hex');
  const b = games.join(made.id, null, 'Bob').seat;
  assert.throws(() => games.move(made.id, made.seat, 'e2e4'), err(400, /legal/), 'a square-chess move isn’t a hex move');
  games.move(made.id, made.seat, 'f5f6');
  const after = games.move(made.id, b, 'e7e6');
  assert.deepEqual(after.moves, ['f5f6', 'e7e6']);
  assert.equal(after.turn, 'w');
  assert.equal(games.live().games[0].variant, 'hex');
});

// --- Rematches: offered from a finished game, a new game that only its other player may join ---
const THREE_TWO = { w: { minutes: 3, increment: 2 }, b: { minutes: 3, increment: 2 } };
test('a rematch: offered once the game is over, with new settings, for the other player only', () => {
  const { games, id, w, b, changes } = started();
  assert.throws(() => games.rematch(id, w, { variant: 'hex', color: 'b', times: THREE_TWO, name: 'Ann' }), err(409, /once the game is over/));
  games.resign(id, b);
  assert.throws(() => games.rematch(id, 'nobody', { color: 'b', times: THREE_TWO, name: 'Ann' }), err(403));
  changes.length = 0;
  const r = games.rematch(id, w, { variant: 'hex', color: 'b', times: THREE_TWO, name: 'Ann' });
  assert.equal(r.variant, 'hex');
  assert.equal(r.color, 'b');
  assert.ok(changes.includes(id), 'the finished game\'s pages hear of the offer');
  // Both players see it on the finished game, with the side the other would play
  for (const seat of [w, b]) {
    const offer = games.get(id, seat).rematch;
    assert.deepEqual({ ...offer, times: undefined }, { id: r.id, variant: 'hex', aura: false, by: 'w', status: 'waiting', reason: null, side: 'w', times: undefined });
    assert.equal(offer.times.w.base, 180_000);
  }
  const fresh = games.get(r.id, r.seat);
  assert.equal(fresh.status, 'waiting');
  assert.equal(fresh.rematchOf, id);
  assert.ok(!games.lobby().open.some(g => g.id === r.id), 'never in Live games');
  // Not a second offer from either side while one waits
  assert.throws(() => games.rematch(id, w, { color: 'w', times: TEN_FIVE, name: 'Ann' }), err(409, /already/));
  assert.throws(() => games.rematch(id, b, { color: 'w', times: TEN_FIVE, name: 'Bob' }), err(409, /accept it/));
  // Only the last game's other player may take the seat: not a stranger with the link, nor the offerer's own old seat
  assert.throws(() => games.join(r.id, null, 'Bob', null), err(403, /other player/));
  assert.throws(() => games.join(r.id, null, 'Bob', w), err(403));
  const joined = games.join(r.id, null, 'Bob', b);
  assert.equal(joined.color, 'w');
  const playing = games.get(r.id, joined.seat);
  assert.equal(playing.status, 'playing');
  assert.equal(playing.variant, 'hex');
  assert.equal(games.get(id, b).rematch.status, 'playing', 'the finished game shows it accepted');
  assert.throws(() => games.rematch(id, b, { color: 'w', times: TEN_FIVE, name: 'Bob' }), err(409, /its own page/));
});

test('a rematch declined, or called off by the one who offered it; then offered again', () => {
  const { games, id, w, b, changes } = started();
  games.resign(id, w);
  const r = games.rematch(id, b, { color: 'random', times: TEN_FIVE, name: 'Bob' });
  assert.throws(() => games.refuse(r.id, b), err(403), 'the offerer can\'t decline their own');
  changes.length = 0;
  games.refuse(r.id, w);
  assert.ok(changes.includes(id) && changes.includes(r.id));
  assert.deepEqual([games.get(id, b).rematch.status, games.get(id, b).rematch.reason], ['aborted', 'declined']);
  assert.equal(games.get(r.id, r.seat).result.reason, 'declined');
  assert.throws(() => games.join(r.id, null, 'Ann', w), err(409));
  assert.throws(() => games.refuse(r.id, w), err(409));
  // Offered again (now by the other side), and this time called off by its maker
  const again = games.rematch(id, w, { color: 'w', times: TEN_FIVE, name: 'Ann' });
  assert.notEqual(again.id, r.id);
  changes.length = 0;
  games.abort(again.id, again.seat);
  assert.ok(changes.includes(id), 'the finished game\'s pages hear it was called off');
  assert.deepEqual([games.get(id, b).rematch.status, games.get(id, b).rematch.reason], ['aborted', 'aborted']);
});

test('no rematch from a game nobody else joined, nor against Stockfish', () => {
  const { games } = setup();
  const made = games.create({ color: 'w', times: TEN_FIVE, name: 'Ann' });
  games.abort(made.id, made.seat);
  assert.throws(() => games.rematch(made.id, made.seat, { color: 'b', times: TEN_FIVE, name: 'Ann' }), err(409, /no one/));
  const bot = vsBot('w');
  bot.games.resign(bot.id, bot.seat);
  assert.throws(() => bot.games.rematch(bot.id, bot.seat, { color: 'b', name: 'Ann' }), err(409, /Stockfish/));
});

// --- The database upgrade from accounts to names ---------------------------------------------
test('schema step 6: the accounts go, and old games keep their players’ names', () => {
  const path = join(dir, 'old');
  const db = openDb(path, { upTo: 5 });
  db.prepare("INSERT INTO accounts (name, secret_variant, secret_salt, secret_hash, created) VALUES ('Nathan', 'chess', x'00', x'00', 1)").run();
  const game = (id, status, wAcc, wSeat, bSeat) => db.prepare(`INSERT INTO games (id, variant, start, moves, status, result, w_seat, b_seat, w_account,
      w_base, w_inc, b_base, b_inc, w_left, b_left, created, updated, listed)
      VALUES (?, 'chess', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', '["e2e4"]', ?, ?, ?, ?, ?, 600000, 0, 600000, 0, 600000, 600000, 5, 9, 1)`)
    .run(id, status, status === 'over' ? '{"winner":"w","reason":"resign"}' : null, wSeat, bSeat, wAcc);
  game('withacct', 'over', 1, null, 'bseat');
  game('guests', 'playing', null, 'wseat', 'bseat');
  db.prepare("INSERT INTO sessions VALUES ('t', 1, 1, 2)").run();
  db.close();
  const upgraded = openDb(path);
  dbs.push(upgraded);
  const tables = upgraded.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name).sort();
  assert.deepEqual(tables, ['games']);
  const rows = upgraded.prepare('SELECT id, w_name, b_name, ended, active, moves FROM games ORDER BY id').all().map(r => ({ ...r }));
  assert.deepEqual(rows, [
    { id: 'guests', w_name: 'Guest', b_name: 'Guest', ended: null, active: 9, moves: '["e2e4"]' },
    { id: 'withacct', w_name: 'Nathan', b_name: 'Guest', ended: 9, active: 9, moves: '["e2e4"]' },
  ]);
  assert.equal(upgraded.prepare('PRAGMA user_version').get().user_version, 8);
});

test('schema step 8: a game of aura chess becomes a chess game with aura effects', () => {
  const path = join(dir, 'old-aura');
  const db = openDb(path, { upTo: 7 });
  const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', t = Date.now();
  for (const v of ['aura', 'chess', 'hex']) db.prepare(`INSERT INTO games (id, variant, start, moves, status, w_name, b_name, w_base, w_inc, b_base, b_inc, w_left, b_left, created, updated, active)
      VALUES (?, ?, ?, '["e2e4"]', 'playing', 'Ann', 'Bob', 0, 0, 0, 0, 0, 0, ?, ?, ?)`).run(v, v, start, t, t, t);
  db.close();
  const upgraded = openDb(path);
  dbs.push(upgraded);
  assert.deepEqual(upgraded.prepare('SELECT id, variant, aura FROM games ORDER BY id').all().map(r => ({ ...r })),
    [{ id: 'aura', variant: 'chess', aura: 1 }, { id: 'chess', variant: 'chess', aura: 0 }, { id: 'hex', variant: 'hex', aura: 0 }]);
});

test('aura effects: chosen with a chess game, seen by all, kept for its rematch; never in hexagonal chess', () => {
  const { games } = setup();
  const g = games.create({ color: 'w', times: TEN_FIVE, aura: true, name: 'Ann' });
  assert.equal(games.lobby().open[0].aura, true);
  const j = games.join(g.id, null, 'Bob');
  assert.equal(games.get(g.id).aura, true);
  games.resign(g.id, g.seat);
  assert.equal(games.past().games[0].aura, true);
  const again = games.rematch(g.id, j.seat, { variant: 'chess', color: 'w', times: TEN_FIVE, aura: true, name: 'Bob' });
  assert.equal(games.get(again.id).aura, true);
  assert.equal(games.get(g.id).rematch.aura, true);
  assert.equal(games.get(games.create({ against: 'local', name: 'Ann' }).id).aura, false);
  assert.equal(games.get(games.create({ variant: 'hex', against: 'local', aura: true, name: 'Ann' }).id).aura, false);
  const old = games.get(games.create({ variant: 'aura', against: 'local', name: 'Ann' }).id);   // from a page opened before the change
  assert.deepEqual([old.variant, old.aura], ['chess', true]);
});

test('hexagonal chess against its own bot: levels 1 to 3, named for it, kept like a Stockfish game', () => {
  const { games } = setup();
  const g = games.create({ variant: 'hex', against: 'bot', color: 'w', level: 2, name: 'Ann' });
  const v = games.get(g.id, g.seat);
  assert.equal(v.status, 'playing');
  assert.equal(v.variant, 'hex');
  assert.deepEqual(v.players.b, { name: 'The bot', bot: true, level: 2, joined: true });
  games.move(g.id, g.seat, 'f5f6');
  games.move(g.id, g.seat, 'e7e6');   // the page sends the bot's move too
  assert.equal(games.undo(g.id, g.seat).moves.length, 0, 'Take back: your move and its reply');
});

test('two players on one device: one seat plays both sides, takes back one move, the side to move resigns', () => {
  const { games } = setup();
  const g = games.create({ variant: 'hex', against: 'local', color: 'b', times: { w: { minutes: 5, increment: 0 }, b: { minutes: 5, increment: 0 } }, name: 'Ann' });
  let v = games.get(g.id, g.seat);
  assert.equal(v.status, 'playing');
  assert.equal(v.local, true);
  assert.equal(v.you, 'w', 'White at the bottom first');
  assert.equal(v.times, null, 'no clock');
  assert.deepEqual([v.players.w.name, v.players.b.name], ['Ann', 'Ann']);
  games.move(g.id, g.seat, 'f5f6');
  v = games.move(g.id, g.seat, 'e7e6');
  assert.equal(v.moves.length, 2, 'both sides’ moves from the one seat');
  assert.deepEqual(games.undo(g.id, g.seat).moves, ['f5f6'], 'Take back: just the last move');
  v = games.resign(g.id, g.seat);
  assert.deepEqual(v.result, { winner: 'w', reason: 'resign' }, 'Black was to move, and resigned');
  assert.throws(() => games.rematch(g.id, g.seat, { color: 'w', name: 'Ann' }), err(409, /one device/));
  const d = games.create({ against: 'local', name: 'Ann' });
  assert.deepEqual(games.offerDraw(d.id, d.seat).result, { winner: null, reason: 'agreement' }, 'a draw is agreed at once');
  const a = games.create({ against: 'local', name: 'Ann' });
  for (const m of ['e2e4', 'e7e5', 'g1f3']) games.move(a.id, a.seat, m);
  assert.equal(games.abort(a.id, a.seat).status, 'aborted', 'and it can be called off at any point');
});

test('the browser tests may start a game from a chosen position; it must be a real one', () => {
  const db = openDb(join(dir, `db${++n}`));
  dbs.push(db);
  const games = makeGames(db, { startFrom: true });
  all.push(games);
  const fen = '4k3/8/8/8/8/8/8/4K2R w K - 0 1';
  const g = games.create({ against: 'local', start: fen, name: 'Ann' });
  assert.equal(games.get(g.id, g.seat).start, fen);
  assert.throws(() => games.create({ against: 'local', start: 'nonsense', name: 'Ann' }), err(400, /position/));
});

test('a rematch can be offered again after the last offer has been deleted', () => {
  const { games, id, w, b, clock } = started();
  games.resign(id, w);
  const r = games.rematch(id, w, { color: 'b', times: TEN_FIVE, name: 'Ann' });
  games.refuse(r.id, b);
  clock.t += KEEP.aborted + 1000;
  games.sweep();
  assert.throws(() => games.get(r.id), err(404), 'the declined offer is gone');
  const again = games.rematch(id, w, { color: 'b', times: TEN_FIVE, name: 'Ann' });
  assert.equal(games.get(id, b).rematch.id, again.id);
});

test('whose turn and the position stay right through moves, take-backs and a repeated line', () => {
  const { games } = setup();
  const g = games.create({ against: 'local', name: 'Ann' });
  const at = () => { const v = games.get(g.id, g.seat), c = games.live().games.find(x => x.id === g.id); return [v.turn, c.turn, c.position.split(' ')[0]]; };
  const start = at();
  games.move(g.id, g.seat, 'e2e4');
  const e4 = at();
  assert.deepEqual([e4[0], e4[1]], ['b', 'b']);
  games.undo(g.id, g.seat);
  assert.deepEqual(at(), start);
  games.move(g.id, g.seat, 'd2d4');
  assert.notEqual(at()[2], e4[2]);
  games.undo(g.id, g.seat);
  games.move(g.id, g.seat, 'e2e4');
  assert.deepEqual(at(), e4);
});

test('names of built-in things are not games', () => {
  const { games } = setup();
  for (const variant of ['__proto__', 'constructor', 'toString', ['chess'], 5]) assert.throws(() => games.create({ variant, name: 'Ann' }), err(400, /isn’t a game/));
});
