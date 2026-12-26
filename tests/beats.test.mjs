// The aura replay's pacing (site/js/beats.js): hearing a song's beat, and fitting a game to it
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listen, paceFor, SIZES, LEAD } from '../site/js/beats.js';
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
  const pace = paceFor(song);
  let beat = pace.begin(sizes) + LEAD;
  return sizes.map((size, n) => { const on = pace.land(beat, size); beat = pace.next(on, size, n, sizes.length); return { size, on, at: pace.at(on), blow: on + (SIZES[size].blow ?? 0) }; });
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
