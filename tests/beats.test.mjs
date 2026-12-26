// The aura replay's pacing (site/js/beats.js): hearing a song's beat, and fitting a game to it
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromChart, listen, paceFor, SIZES, suited, toChart } from '../site/js/beats.js';
import { makeTune } from './tune.mjs';

const RATE = 22050;
// The song's own beat may be heard at half or double, whichever is nearer the video's
const near = beat => { while (beat < 0.48) beat *= 2; while (beat >= 0.96) beat /= 2; return beat; };

for (const bpm of [70, 87.8, 100, 117.3, 128, 140, 174]) test(`hears the beat at ${bpm} a minute, all the way through`, () => {
  const own = 60 / bpm, song = listen(makeTune({ bpm, seconds: 50, drop: 32, start: 0.31, rate: RATE }), RATE);
  assert.ok(Math.abs(song.beat - near(own)) < 0.0015, `${song.beat} for ${near(own)}`);
  const off = song.times.map(t => { const x = (t - 0.31) / own; return Math.abs(x - Math.round(x)) * own; });
  assert.ok(Math.max(...off.slice(2, -2)) < 0.025, `${Math.max(...off.slice(2, -2))}`);
  const drop = 0.31 + 32 * own;
  assert.ok(song.drops.some(d => Math.abs(song.times[d] - drop) < 0.05), `the drop at ${drop}: ${song.drops.map(d => song.times[d])}`);
});

test('and in a swung song, on the beat, not the bass note after it', () => {
  const own = 60 / 87.8, song = listen(makeTune({ bpm: 87.8, seconds: 50, drop: 200, start: 0.31, rate: RATE, swing: true }), RATE);
  const off = song.times.map(t => { const x = (t - 0.31) / own; return Math.abs(x - Math.round(x)) * own; });
  assert.ok(Math.max(...off.slice(2, -2)) < 0.03, `${Math.max(...off.slice(2, -2))}`);
});

const made = (bpm, more) => listen(makeTune({ bpm, seconds: 60, drop: 32, start: 0.2, rate: RATE, ...more }), RATE);
function playOut(song, sizes) {
  const pace = paceFor(song), plan = pace.plan(sizes.map(size => ({ size, hype: { mate: 1, gold: 0.9, blue: 0.4 }[size] || 0.04 })));
  return sizes.map((size, n) => ({ size, on: plan.on[n], at: pace.at(plan.on[n]), blow: plan.on[n] + (SIZES[size].blow ?? 0) }));
}

test('at any tempo, plain moves come at about the video’s pace', () => {
  for (const bpm of [70, 87.8, 128, 174]) {
    const song = made(bpm), moves = playOut(song, Array(60).fill('none')), gaps = moves.slice(1).map((m, i) => m.at - moves[i].at);
    const average = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    assert.ok(Math.min(...gaps) > 0.45 && Math.max(...gaps) < 1.95, `${bpm}: ${Math.min(...gaps)} to ${Math.max(...gaps)}`);
    assert.ok(average > 0.5 && average < 1.3, `${bpm}: ${average}`);
    const first = gaps.slice(0, 10).reduce((a, b) => a + b, 0) / 10;
    // (with a slow beat, one beat a move is already calm, and there's nothing between)
    assert.ok(song.beat > 0.82 ? first > average - 0.01 : first > average, `${bpm}: the opening is calmer than the rest: ${first}, ${average}`);
  }
});

test('the mate lands on the drop when the song allows, and great moves on a bar', () => {
  for (const bpm of [75, 87.8, 120, 150]) for (const n of [20, 60, 120]) {
    const s = made(bpm, { seconds: 120, drop: 40 }), end = playOut(s, [...Array(n).fill('none'), 'mate']).at(-1);
    assert.ok(paceFor(s).isDrop(end.blow), `${n} moves at ${bpm}: the mate on the drop`);
  }
  const song = made(120), pace = paceFor(song);
  const short = playOut(song, [...Array(12).fill('none'), 'mate']);
  assert.ok(pace.isDrop(short.at(-1).blow), 'the mate on the drop');
  for (const m of playOut(song, [...Array(9).fill('none'), 'gold', ...Array(7).fill('small'), 'gold', 'none', 'mate'])) {
    if (m.size === 'gold' || m.size === 'mate') assert.ok(pace.isBar(m.blow) || pace.isDrop(m.blow), `${m.size} at ${m.blow}`);
  }
});

test('drops go to the moves that deserve them, and none is spent on nothing', () => {
  // Two songs: one with a drop early on, one with it late. Whichever is played, it falls on the sacrifice
  for (const drop of [24, 70]) for (const where of [6, 18, 33]) {
    const song = made(100, { seconds: 90, drop }), pace = paceFor(song), moves = Array.from({ length: 40 }, (_, n) => ({ size: n === where ? 'gold' : 'none', hype: n === where ? 0.9 : 0.04 }));
    const plan = pace.plan(moves), blow = plan.on[where] + SIZES.gold.blow;
    assert.ok(pace.isDrop(blow) && plan.fits, `drop ${drop}, move ${where}: ${plan.on}`);
    plan.on.forEach((b, n) => assert.ok(n === where || !pace.isDrop(b), `nothing much on the drop at ${b}`));
    plan.on.slice(1).forEach((b, i) => assert.ok(b - plan.on[i] >= SIZES[moves[i].size].beats, 'no move on top of the one before'));
  }
});

test('planned again in the middle, it goes on from the beat it is at', () => {
  const pace = paceFor(made(100, { seconds: 90 })), plan = pace.plan([{ size: 'none', hype: 0.04 }, { size: 'gold', hype: 0.9 }, { size: 'none', hype: 0.04 }], 57);
  assert.ok(plan.on[0] >= 57 && plan.on[0] <= 59 && plan.on[2] >= plan.on[1] + 4, plan.on.join());
  assert.deepEqual(pace.plan([]).on, []);
});

test('the song is chosen for the game, from its chart alone', () => {
  const moves = Array.from({ length: 30 }, (_, n) => ({ size: n === 29 ? 'mate' : 'none', hype: n === 29 ? 1 : 0.04 }));
  const flat = { title: 'no drop', chart: toChart(made(100, { seconds: 60, drop: 500 })) }, good = { title: 'a drop', chart: toChart(made(100, { seconds: 60, drop: 40 })) };
  assert.equal(fromChart(good.chart).drops.length > 0, true);
  const [first, second] = suited([flat, { title: 'no chart' }, good], moves);
  assert.ok(first.song === good && first.fits && second.song === flat && !second.fits);
});

test('a game longer than the song goes round again, in time', () => {
  const song = made(100, { seconds: 40 }), moves = playOut(song, Array(160).fill('none'));
  assert.ok(moves.at(-1).at > 60);
  const pace = paceFor(song);
  for (let i = 1; i < 400; i++) { const gap = pace.at(i) - pace.at(i - 1); assert.ok(Math.abs(gap - song.beat) < 0.04, `beat ${i}: ${gap}`); }
});

test('silence, noise or a very short clip gives something playable, not an error', () => {
  for (const pcm of [new Float32Array(RATE * 20), Float32Array.from({ length: RATE * 20 }, (_, i) => Math.sin(i * i) * 0.3), new Float32Array(RATE * 9).fill(0.1)]) {
    const moves = playOut(listen(pcm, RATE), ['none', 'gold', 'none', 'mate']);
    assert.ok(moves.every((m, i) => Number.isFinite(m.at) && (!i || m.at > moves[i - 1].at)));
  }
});
