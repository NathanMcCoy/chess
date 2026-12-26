// Fitting a game to a song, for the aura replay: hear a song's beat, then decide which beat each move
// lands on. The song is never changed; the game goes at its speed. Plain sums, no page or audio code, so it can
// be tested on its own (tests/beats.test.mjs).
//
//   listen(samples, rate) -> { beat: seconds, times: [when each beat is], energy: [0 to 1, each beat],
//                              bar: which of every four beats a bar starts on, drops: [beats],
//                              power: [0 to 1, how hard each drop hits], loop: [from, to] }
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
  drops.sort((x, y) => x - y);
  // How hard each hits: how much more there is in the two bars after it than in the two before
  const full = i => mean(bass.slice(Math.max(0, i), i + 8)) + mean(level.slice(Math.max(0, i), i + 8));
  const power = drops.map(i => clamp(0.35 + ((full(i) - full(i - 8)) / (fullest + top)) * 1.3, 0.35, 1));
  return { beat, times, energy, bar, drops, power, loop: [back, to] };
}

export function monoOf(buffer) {
  const mono = Float32Array.from(buffer.getChannelData(0));
  if (buffer.numberOfChannels > 1) { const right = buffer.getChannelData(1); for (let i = 0; i < mono.length; i++) mono[i] = (mono[i] + right[i]) / 2; }
  return mono;
}

// How the songs suit a game, best first: [{ song, score, fits }] (songs: [{ chart }], moves as for plan())
export const suited = (songs, moves) => songs.filter(s => s.chart).map(song => { const { score, fits } = paceFor(fromChart(song.chart)).plan(moves); return { song, score, fits }; }).sort((a, b) => b.score - a.score);

// A song's analysis small enough to send with the list of songs, so that one can be chosen for a game before any is
// fetched (songs' charts.json, made by tools/chart-songs.mjs); and back again, near enough to plan with
export const toChart = s => ({ beat: +s.beat.toFixed(4), first: +s.times[0].toFixed(3), energy: s.energy.map(v => Math.round(v * 9)).join(''), bar: s.bar, drops: s.drops, power: s.power.map(v => +v.toFixed(2)), loop: s.loop });
export const fromChart = c => ({ ...c, times: Array.from(c.energy, (_, i) => c.first + i * c.beat), energy: Array.from(c.energy, v => Number(v) / 9) });

// What each size of move does: beats until the next one may come, and on which its blow lands
export const SIZES = { none: { beats: 1 }, small: { beats: 1 }, blue: { beats: 2, blow: 0 }, gold: { beats: 4, blow: 1 }, mate: { beats: 7, blow: 4 } };
export const LEAD = 2;   // beats of song before the first move
// The video's pace, in seconds a move: calm, and once the song gets going
const CALM = 1.02, LIVELY = 0.69;

export function paceFor(song) {
  const { beat: long, times, energy, bar, drops, loop: [back, to] } = song, round = to - back;
  // Beats count on for ever: past the loop's end they go round it
  const real = i => (i < to ? i : back + ((i - back) % round));
  const at = i => (i < to ? times[i] : times[real(i)] + Math.floor((i - back) / round) * (times[to] - times[back]));
  const heat = i => energy[real(i)] ?? 0;
  const isDrop = i => drops.includes(real(i)), isBar = i => (((real(i) - bar) % 4) + 4) % 4 === 0;

  const power = song.power || drops.map(() => 1), hit = i => power[drops.indexOf(real(i))] || 0;

  // The whole game fitted to the song: which beat each move lands on, chosen all together, so that the drops go to
  // the moves that deserve them and the quiet goes to the rest. moves: [{ size, hype: 0 to 1 }]; start: the first beat
  // free, when it's already playing (else it says where to begin). ->
  // { from, on: [beats], score, fits: whether every drop heard is on a good move, and the best move is on one }
  // Every way of spacing the moves is weighed, from the last back to the first: a gap costs more the further it is
  // from a good pace, an unanswered drop costs, and a drop on a great move is worth most of all.
  function plan(moves, start = null) {
    const last = moves.length, first = start ?? 0, most = (start ?? to) + LEAD + last * 3 + 24, wide = most - first + 1;
    const best = Array.from({ length: last + 1 }, () => new Float64Array(wide).fill(-1e9)), step = Array.from({ length: last }, () => new Uint8Array(wide));
    const passed = new Float64Array(wide + 1), heats = Array.from({ length: wide }, (_, i) => heat(first + i)), hits = Array.from({ length: wide }, (_, i) => hit(first + i));   // passed: the drops so far
    for (let i = 0; i < wide; i++) passed[i + 1] = passed[i] + hits[i];
    const cost = (seconds, pace) => 0.55 * Math.log(seconds / pace) ** 2;
    for (let n = last - 1; n >= 0; n--) {
      const early = start === null && n < Math.min(10, last / 5);   // the opening takes its time, whatever the song
      const { size, hype } = moves[n], { beats, blow = 0 } = SIZES[size], next = moves[n + 1];
      for (let i = wide - 1; i >= 0; i--) {
        const at = i + blow;
        if (at >= wide) continue;
        const power = hits[at], bar = isBar(first + at);
        // What landing here is worth
        let worth = power * (hype * 4.5 - 1.2) + hype * hype * (heats[at] * 1.1 + (bar ? 0.6 : 0)) - (1 - hype) * heats[i] * 0.05;
        if (size === 'gold' || size === 'mate') worth -= bar || power ? 0 : 0.5;
        if (!next) { best[n][i] = worth; continue; }
        // And the wait for the next: longer before a great one, which is wound up meanwhile
        const pace = (heats[i] >= 0.6 && !early ? LIVELY : CALM) * (next.hype < 0.2 && heats[i] < 0.6 ? 1.12 : 1), big = next.hype >= 0.55, rest = beats > 1 ? beats : 0;
        let top = -1e9, choice = rest || 1;
        for (let gap = rest || 1; gap <= (rest || 1) + (big ? 5 : 2) && i + gap < wide; gap++) {
          const seconds = (gap - rest) * long, slow = rest ? cost(seconds + pace, pace) : big && seconds > pace ? 0.35 * cost(seconds, pace) : cost(seconds, pace);
          if (seconds > (big ? 3.2 : 2.1)) break;
          const missed = passed[i + gap] - passed[i + 1] - (blow > 0 && gap > blow ? power : 0);   // drops with nothing on them
          const v = best[n + 1][i + gap] - slow - Math.max(0, missed) * 1.6;
          if (v > top) { top = v; choice = gap; }
        }
        best[n][i] = worth + top;
        step[n][i] = choice;
      }
    }
    let from = first, i = 0, score = -Infinity;
    if (start !== null) { for (let k = 0; k <= 2; k++) if (best[0]?.[k] - k * 0.1 > score) { score = best[0][k] - k * 0.1; i = k; } } else {
      for (let f = 0; f <= Math.max(0, to - 8); f += f ? 4 : bar || 4) {
        const v = best[0]?.[f + LEAD] + (f ? 0 : 0.4) - (passed[f + LEAD] - passed[f]) * 1.6;
        if (v > score) { score = v; from = f; i = f + LEAD; }
      }
    }
    const on = [];
    for (let n = 0; n < last; n++) { on.push(first + i); i += step[n][i]; }
    const blows = on.map((b, n) => b + (SIZES[moves[n].size].blow ?? 0)), top = moves.reduce((a, m, n) => (m.hype > moves[a].hype ? n : a), 0);
    let fits = last > 0 && isDrop(blows[top]);
    for (let b = from + 1; fits && b <= blows[last - 1]; b++) if (isDrop(b)) fits = moves[blows.indexOf(b)]?.hype >= 0.3;
    return { from, on, score, fits };
  }
  return { at, heat, isDrop, isBar, hit, plan };
}
