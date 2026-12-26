// Fitting a game to a song, for the aura replay: hear a song's beat, then decide which beat each move
// lands on. The song is never changed; the game goes at its speed. Plain sums, no page or audio code, so it can
// be tested on its own (tests/beats.test.mjs).
//
//   listen(samples, rate) -> { beat: seconds, times: [when each beat is], energy: [0 to 1, each beat],
//                              bar: which of every four beats a bar starts on, drops: [beats], loop: [from, to] }
//   paceFor(song)         -> the rules of play for it: see below
//
// The pacing is the video's this is all after (measured Dec 2026: a beat of 0.683 s): at first a move after one
// beat, then two, one, two, about a move a second; once the song gets going, one every beat; and four
// beats or so held on the great moments.
const SLOWEST = 0.96, FASTEST = 0.48;   // the beat, in seconds: an octave round the video's (a song's own is halved or doubled into it)
const HOP = 0.01;                       // how finely it's listened to
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);

export function listen(samples, rate) {
  // How loud each range of pitch is, every hundredth of a second, and where any of them jumps (a hit). Each
  // range counts the same: in a swung song the bass alone can put the beat on the note between
  const hop = Math.round(rate * HOP), step = hop / rate, n = Math.floor(samples.length / hop);
  const EDGES = [150, 800, 3000], ranges = [0, 1, 2, 3].map(() => new Float32Array(n)), all = new Float32Array(n), lows = ranges[0];
  const ks = EDGES.map(f => 1 - Math.exp((-2 * Math.PI * f) / rate));
  let a = 0, b = 0, c = 0, a2 = 0;
  for (let i = 0; i < n; i++) {
    let r0 = 0, r1 = 0, r2 = 0, r3 = 0, sum = 0;
    for (let j = i * hop, end = j + hop; j < end; j++) {
      const v = samples[j];
      a += ks[0] * (v - a); a2 += ks[0] * (a - a2); b += ks[1] * (v - b); c += ks[2] * (v - c);
      r0 += a2 * a2; r1 += (b - a) ** 2; r2 += (c - b) ** 2; r3 += (v - c) ** 2; sum += v * v;
    }
    ranges[0][i] = r0 / hop; ranges[1][i] = r1 / hop; ranges[2][i] = r2 / hop; ranges[3][i] = r3 / hop; all[i] = sum / hop;
  }
  const loud = mean(all) || 1e-9;
  const jumps = ranges.map(e => {
    const own = mean(e) + loud * 1e-4, js = Float32Array.from(e, (v, i) => Math.max(0, Math.log1p((v / own) * 10) - Math.log1p((e[Math.max(0, i - 1)] / own) * 10)));
    const usual = mean(js) || 1;
    return js.map(v => v / usual);
  });
  const jump = (_, i) => jumps[0][i];   // (of the lows)
  const raw = Float32Array.from({ length: n }, (_, i) => jumps.reduce((s, js) => s + Math.min(js[i], 12), 0) / 4);
  const hits = raw.map((v, i) => v * 0.5 + ((raw[i - 1] || 0) + (raw[i + 1] || 0)) * 0.25);
  const hitAt = t => { const x = t / step, i = Math.floor(x); return i < 0 || i + 1 >= n ? 0 : hits[i] + (hits[i + 1] - hits[i]) * (x - i); };
  const length = n * step;

  // The beat: the spacing at which the hits line up best with themselves, over one beat and several
  const alike = lag => { let s = 0; const l = Math.round(lag / step); for (let i = l; i < n; i++) s += hits[i] * hits[i - l]; return s / Math.max(1, n - l); };
  let beat = 0.68, best = -1;
  for (let p = FASTEST; p < SLOWEST; p += 0.005) {
    const s = alike(p) + alike(p * 2) + alike(p * 4) * 1.5 + alike(p / 2) * 0.5;
    if (s > best) { best = s; beat = p; }
  }
  // Then exactly how long it is and where it starts, over the whole song
  const fit = (p, from) => { let s = 0, c = 0; for (let t = from; t < length; t += p) { s += hitAt(t); c++; } return s / c; };
  const search = (around, within, fine) => {
    let top = [-1, around, 0];
    for (let p = around - within; p <= around + within; p += fine) for (let from = 0; from < p; from += 0.01) { const s = fit(p, from); if (s > top[0]) top = [s, p, from]; }
    return top;
  };
  [, beat] = search(beat, 0.008, 0.001);
  const [, exact, from] = search(beat, 0.001, Math.max(0.00002, 0.004 / (length / beat)));
  beat = exact;
  // Beat by beat, following small drifts (a song played by people): each eight beats may sit a little off
  const times = [];
  let off = 0;
  for (let i = 0, t = from; t + off < length - 0.05; i++, t += beat) {
    if (i % 8 === 0) {
      let top = [-1, off];
      for (let d = off - 0.03; d <= off + 0.0301; d += 0.005) { let s = 0; for (let j = 0; j < 8; j++) s += hitAt(t + j * beat + d); s -= Math.abs(d - off) * 2; if (s > top[0] + 1e-6) top = [s, d]; }
      if (top[0] > 0.4) off += (top[1] - off) * 0.6;
    }
    times.push(Math.max(0, t + off));
  }

  // How intense each beat is; which beats start bars (where the lows hit hardest); and the drops: bars much
  // heavier than the one before
  const across = (e, i) => { const x = Math.floor(times[i] / step), y = Math.min(n, Math.floor((times[i + 1] ?? length) / step)); let s = 0; for (let j = x; j < y; j++) s += e[j]; return Math.sqrt(s / Math.max(1, y - x)); };
  const level = times.map((_, i) => across(all, i)), bass = times.map((_, i) => across(lows, i));
  const top = [...level].sort((x, y) => x - y)[Math.floor(level.length * 0.9)] || 1;
  const smooth = level.map((_, i) => mean(level.slice(i, i + 4))), most = [...smooth].sort((x, y) => x - y)[Math.floor(smooth.length * 0.9)] || 1;
  const energy = smooth.map(v => clamp(v / most, 0, 1));
  const lowHit = i => { const x = Math.round(times[i] / step); let s = 0; for (let j = Math.max(1, x - 3); j <= x + 4 && j < n; j++) s += jump(lows, j); return s; };
  const bars = [0, 1, 2, 3].map(p => mean(times.map((_, i) => i).filter(i => i % 4 === p).map(lowHit)));
  const found = [];
  const fullest = [...bass].sort((x, y) => x - y)[Math.floor(bass.length * 0.9)] || 1;
  for (let i = 4; i + 4 <= times.length; i++) {
    const before = mean(bass.slice(i - 4, i)) + mean(level.slice(i - 4, i)), after = mean(bass.slice(i, i + 4)) + mean(level.slice(i, i + 4));
    if (after > before * 1.3 && after > (fullest + top) * 0.6) found.push([after - before, i]);
  }
  const drops = [];
  for (const [, i] of found.sort((x, y) => y[0] - x[0])) if (drops.length < 6 && drops.every(d => Math.abs(d - i) >= 12)) drops.push(i);
  // A bar starts on the drop, if there is one; else where the lows are
  const bar = drops.length ? drops[0] % 4 : bars.indexOf(Math.max(...bars));
  // Round again, for a long game: from the last full bar before it fades, back to a little before the biggest
  // drop, so there's one to come each time round; or to where the song first gets going
  let to = times.length - 1;
  while (to > 8 && (to % 4 !== bar || energy[to - 1] < 0.5)) to--;
  let back = bar;
  if (drops.length && to - drops[0] > 24) back = Math.max(bar, drops[0] - 8);
  else while (back < to - 32 && energy[back] < 0.6) back += 4;
  if (to - back < 8) [back, to] = [0, times.length - 1];
  return { beat, times, energy, bar, drops: drops.sort((x, y) => x - y), loop: [back, to] };
}

// What each size of move does: beats until the next one may come, and on which its blow lands
export const SIZES = { none: { beats: 1 }, small: { beats: 1 }, blue: { beats: 2, blow: 0 }, gold: { beats: 4, blow: 1 }, mate: { beats: 7, blow: 4 } };
export const LEAD = 2;   // beats of song before the first move
// The video's pace, in seconds a move: calm, and once the song gets going
const CALM = 1.02, LIVELY = 0.69;

export function paceFor(song) {
  const { beat: long, times, energy, bar, drops, loop: [back, to] } = song, round = to - back;
  // Beats to each plain move: 1, or 1 and 2 by turns, or 2, whichever comes nearest that pace for this song
  const gait = pace => [[1, 1], [1, 2], [2, 2]].reduce((a, b) => { const off = g => Math.abs(Math.log(((g[0] + g[1]) / 2) * long / pace)); return off(b) < off(a) ? b : a; });
  const calm = gait(CALM), quick = gait(LIVELY);
  // Beats count on for ever: past the loop's end they go round it
  const real = i => (i < to ? i : back + ((i - back) % round));
  const at = i => (i < to ? times[i] : times[real(i)] + Math.floor((i - back) / round) * (times[to] - times[back]));
  const heat = i => energy[real(i)] ?? 0;
  const isDrop = i => drops.includes(real(i)), isBar = i => (((real(i) - bar) % 4) + 4) % 4 === 0;
  const lively = i => heat(i) >= 0.6;

  // Which beat a move lands on, being free to from `beat`. A great one waits a little, if need be, so that its
  // blow falls on a drop, or the start of a bar
  function land(beat, size) {
    const { blow } = SIZES[size];
    if (size !== 'gold' && size !== 'mate') return beat;
    for (let wait = 0; wait <= (size === 'mate' ? 6 : 4); wait++) if (isDrop(beat + wait + blow)) return beat + wait;
    for (let wait = 0; wait <= 3; wait++) if (isBar(beat + wait + blow)) return beat + wait;
    return beat;
  }
  // And when the next may follow. n: which move of the game this is, of `all`
  function next(beat, size, n, all) {
    if (SIZES[size].beats > 1) return beat + SIZES[size].beats;
    const opening = n < Math.min(12, all / 4);
    return beat + (opening || !lively(beat) ? calm : quick)[n % 2];
  }
  // Where in the song to begin, so that the great moments get its best ones
  function begin(sizes) {
    let top = [-Infinity, 0];
    for (let from = 0; from <= Math.max(0, to - 8); from += from ? 4 : bar || 4) {
      let beat = from + LEAD, score = from ? 0 : 1.5;
      sizes.forEach((size, n) => {
        const on = land(beat, size), blow = on + (SIZES[size].blow ?? 0);
        const worth = { gold: 1, mate: 2.5, blue: 0.15 }[size] || 0;
        score += worth * (heat(blow) + (isDrop(blow) ? 2 : 0)) - (on - beat) * 0.08;
        beat = next(on, size, n, sizes.length);
      });
      score -= Math.floor(Math.max(0, beat - back) / round) * 0.8;   // going round again
      if (score > top[0] + 1e-9) top = [score, from];
    }
    return top[1];
  }
  return { at, heat, isDrop, isBar, land, next, begin };
}
