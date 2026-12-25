// The aura replay's song: an original one, made on the spot like the other sounds (sound.js), in the dark,
// distorted style of the video aura effects are after: cowbells, a sliding bass, drums at half time.
// app.js plays a finished game to it, a move on the beat, and says what's coming, so the song can hold
// its breath for a beat and drop on the big ones.
//
//   const s = makeSong(ctx, out); s.start(at);     at: the audio clock's time of beat 0
//   s.hush(beat), s.drop(beat, size)               one silent but for a rise; one hit hard (1, or 2 for a mate)
//   s.end(beat)                                    the last beat: a final hit, and nothing after
//   s.fill(until)                                  writes the notes up to then (called again and again)
export const BEAT = 0.7;       // seconds: about the video's. Big moves' animations land on it (REPLAY in app.js)
export const INTRO = 4;        // beats before the first move
const STEP = BEAT / 4;         // sixteenths; a bar is 16 of them
const F = 349.23, _ = null;    // F minor: the tunes are in semitones from the F above middle C
const TUNES = [
  [0, _, 0, _, 3, _, 0, _, 7, _, 6, _, 3, _, 0, _, -4, _, -4, 0, 3, _, _, 0, 2, _, 2, _, -2, _, _, _],
  [12, _, 12, _, 10, _, 7, _, 8, _, 7, _, 3, _, 5, _, 7, _, _, 7, 8, _, 7, _, 3, _, 2, _, -1, _, _, _],
  [0, _, _, 0, _, _, 3, _, 5, _, _, 5, _, 6, 5, _, 3, _, _, 3, _, _, 0, _, -2, _, _, -2, _, -1, 0, _],
];
const ORDER = [0, 0, 1, 0, 2, 2, 1, 1];     // two bars each, round and round
const BASS = [0, 0, -4, -2];                // a bar each
const KICKS = [[0, 6, 10], [0, 3, 10], [0, 6, 8, 11], [0, 3, 6, 10]];
const hz = semis => F * 2 ** (semis / 12);

export function makeSong(ctx, out) {
  const master = ctx.createGain(), drums = ctx.createGain(), dirt = ctx.createWaveShaper(), dirty = ctx.createGain(), glue = ctx.createDynamicsCompressor();
  master.gain.value = 0.42;
  dirt.curve = Float32Array.from({ length: 1025 }, (v, i) => Math.tanh((i / 512 - 1) * 3.2) * 0.8);
  dirt.oversample = '2x';
  glue.threshold.value = -14; glue.ratio.value = 5; glue.attack.value = 0.004; glue.release.value = 0.12;
  dirty.connect(dirt).connect(glue);
  drums.connect(glue);
  glue.connect(master).connect(out);
  const noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate), data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

  // A gain that jumps up and dies away
  function fall(t, peak, len, to) {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    g.connect(to);
    return g;
  }
  function osc(type, f, t, len, to, slide = null, over = len) {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + over);
    o.connect(to);
    o.start(t);
    o.stop(t + len + 0.02);
  }
  function hiss(t, len, type, f, q, to, slide = null) {
    const n = ctx.createBufferSource(), b = ctx.createBiquadFilter();
    n.buffer = noise; n.loop = true;
    b.type = type; b.Q.value = q;
    b.frequency.setValueAtTime(f, t);
    if (slide) b.frequency.exponentialRampToValueAtTime(slide, t + len);
    n.connect(b).connect(to);
    n.start(t, Math.random() * 0.5);
    n.stop(t + len + 0.02);
  }
  const bell = (t, semis, gain, len = 0.32) => {
    const f = hz(semis), band = ctx.createBiquadFilter();
    band.type = 'bandpass'; band.frequency.value = f * 2.4; band.Q.value = 0.9;
    band.connect(fall(t, gain, len, dirty));
    osc('square', f, t, len, band);
    osc('square', f * 1.483, t, len, band);
  };
  const bass = (t, semis, len, gain = 0.8) => osc('sine', hz(semis - 36) * 2.2, t, len, fall(t, gain, len, dirty), hz(semis - 36), 0.07);
  const kick = (t, gain = 1) => { osc('sine', 170, t, 0.3, fall(t, gain, 0.3, drums), 42, 0.09); hiss(t, 0.012, 'highpass', 2000, 0.5, fall(t, gain * 0.3, 0.012, drums)); };
  const clap = t => { for (const d of [0, 0.011, 0.024]) hiss(t + d, 0.16, 'bandpass', 1600, 0.8, fall(t + d, 0.5, d ? 0.17 : 0.02, drums)); };
  const hat = (t, gain, len = 0.035) => hiss(t, len, 'highpass', 7500, 0.6, fall(t, gain, len, drums));
  const pad = (t, semis, len) => {
    const low = ctx.createBiquadFilter(), g = ctx.createGain();
    low.type = 'lowpass'; low.frequency.setValueAtTime(260, t); low.frequency.linearRampToValueAtTime(700, t + len);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.05, t + 0.25); g.gain.linearRampToValueAtTime(0, t + len);
    low.connect(g).connect(glue);
    for (const d of [0, 3, 7]) for (const off of [-0.09, 0.09]) osc('sawtooth', hz(semis + d - 12 + off), t, len, low);
  };
  const rise = t => {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.4, t + BEAT * 0.94); g.gain.linearRampToValueAtTime(0, t + BEAT);
    g.connect(drums);
    hiss(t, BEAT, 'bandpass', 400, 1.4, g, 6500);
  };
  const boom = (t, size) => {
    osc('sine', 150, t, 1.1 + size * 0.5, fall(t, 1, 1.1 + size * 0.5, dirty), 30, 0.35);
    kick(t, 1.2);
    hiss(t, 0.8 + size * 0.5, 'highpass', 3200, 0.4, fall(t, 0.3 + size * 0.08, 0.8 + size * 0.5, drums));
    for (const s of size > 1 ? [0, 12, 15, 19] : [0, 12]) bell(t, s, 0.32, 0.7);
  };

  let zero = 0, next = 0, last = Infinity;
  const quiet = new Set(), drops = new Map();
  function step(n) {
    const t = zero + n * STEP, beat = Math.floor(n / 4), first = n % 4 === 0, at = n % 16, bar = Math.floor(n / 16);
    if (beat >= last) { if (n === last * 4) boom(t, 2); return; }
    if (quiet.has(beat)) { if (first) rise(t); return; }
    if (first && drops.has(beat)) boom(t, drops.get(beat));
    const intro = beat < INTRO, thin = bar % 16 === 15;            // now and then a bar without drums, for air
    if (at === 0) pad(t, BASS[bar % 4], BEAT * 4);
    const note = TUNES[ORDER[Math.floor(bar / 2) % ORDER.length]][n % 32];
    if (note !== null) bell(t, note, intro ? 0.16 : 0.27);
    if (intro) { if (n >= 12) hat(t, 0.12 + (n - 12) * 0.05); return; }
    if (!thin) {
      const kicks = KICKS[bar % KICKS.length], i = kicks.indexOf(at);
      if (i >= 0) { kick(t); bass(t, BASS[bar % 4], ((kicks[i + 1] ?? 16) - at) * STEP * 0.95); }
      if (at === 4 || at === 12) clap(t);
    }
    hat(t, first ? 0.16 : n % 2 ? 0.07 : 0.11, at === 14 ? 0.16 : 0.035);
    if (bar % 4 === 3 && at >= 12) hat(t + STEP / 2, 0.1);         // a roll into the next four bars
  }
  return {
    start(at) { zero = at; next = 0; },
    at: beat => zero + beat * BEAT,
    hush: beat => quiet.add(beat),
    drop: (beat, size = 1) => drops.set(beat, size),
    end: beat => { last = beat; },
    fill(until) { while (zero + next * STEP < until) step(next++); },
    stop(t = ctx.currentTime, fade = 0.25) {
      master.gain.cancelScheduledValues(t);
      master.gain.setValueAtTime(master.gain.value, t);
      master.gain.linearRampToValueAtTime(0, t + fade);
      setTimeout(() => master.disconnect(), (fade + 0.3) * 1000);
    },
  };
}
