// The page's sounds, made on the spot with the Web Audio API (no sound files to fetch, so the
// security policy needs no media-src). Browsers keep audio silent until the visitor first taps or
// presses a key, so the first press switches it on; a move before that simply makes no sound.
//
//   play(name)   'move', 'capture', 'castle', 'check', 'promote', 'start', 'win', 'lose', 'end'
//   soundOn(), setSound(on)   the switch, kept in this browser (on unless turned off)
//   heard        the names played so far, newest last (the tests read it)
const KEY = 'chess.sound.v1';
let on = true;
try { on = localStorage.getItem(KEY) !== 'off'; } catch { /* private browsing: on */ }
let ctx = null;
export const heard = [];

function context() {
  if (!ctx) {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return null;
    try { ctx = new AC(); } catch { return null; }
  }
  return ctx;
}
// The first press anywhere lets audio play from then on
function unlock() {
  const c = context();
  if (c && c.state === 'suspended') c.resume().catch(() => {});
}
for (const type of ['pointerdown', 'keydown']) addEventListener(type, unlock, { capture: true, passive: true });

export const soundOn = () => on;
export function setSound(value) {
  on = !!value;
  try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch { /* forgotten on reload */ }
  if (on) { unlock(); play('move'); }   // a sample, so you hear it's on
}

// A short wooden knock: a burst of filtered noise over a low thump
function knock(c, t, { freq = 1400, q = 1.2, gain = 0.5, len = 0.07, thump = 150 } = {}) {
  const n = Math.ceil(c.sampleRate * len);
  const buf = c.createBuffer(1, n, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < n; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / n) ** 3;
  const src = c.createBufferSource();
  src.buffer = buf;
  const band = c.createBiquadFilter();
  band.type = 'bandpass'; band.frequency.value = freq; band.Q.value = q;
  const g = c.createGain();
  g.gain.value = gain;
  src.connect(band).connect(g).connect(c.destination);
  src.start(t);
  tone(c, t, thump, { len: len * 1.4, gain: gain * 0.6, type: 'sine', drop: 0.6 });
}
// A note that fades out (drop: where its pitch ends up, as a share of where it started)
function tone(c, t, freq, { len = 0.18, gain = 0.15, type = 'triangle', drop = 1 } = {}) {
  const o = c.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (drop !== 1) o.frequency.exponentialRampToValueAtTime(freq * drop, t + len);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  o.connect(g).connect(c.destination);
  o.start(t);
  o.stop(t + len + 0.02);
}
const notes = (c, t, list, step, opts) => list.forEach((f, i) => tone(c, t + i * step, f, opts));

const SOUNDS = {
  move: (c, t) => knock(c, t),
  capture: (c, t) => { knock(c, t, { freq: 2200, gain: 0.6, len: 0.05, thump: 220 }); knock(c, t + 0.045, { freq: 1100, gain: 0.45 }); },
  castle: (c, t) => { knock(c, t, { gain: 0.4 }); knock(c, t + 0.11); },
  check: (c, t) => { knock(c, t); notes(c, t + 0.02, [988, 1319], 0.08, { gain: 0.09, len: 0.16 }); },
  promote: (c, t) => { knock(c, t); notes(c, t + 0.03, [659, 880, 1175], 0.07, { gain: 0.08, len: 0.2 }); },
  start: (c, t) => notes(c, t, [523, 784], 0.11, { gain: 0.1, len: 0.25 }),
  win: (c, t) => notes(c, t, [523, 659, 784, 1047], 0.1, { gain: 0.11, len: 0.35 }),
  lose: (c, t) => notes(c, t, [440, 370, 294], 0.16, { gain: 0.1, len: 0.4 }),
  end: (c, t) => notes(c, t, [587, 587], 0.16, { gain: 0.1, len: 0.3 }),
};

export function play(name, delay = 0) {
  heard.push(name);
  if (heard.length > 50) heard.shift();
  if (!on || !SOUNDS[name]) return;
  const c = context();
  if (!c || c.state !== 'running') return;
  try { SOUNDS[name](c, c.currentTime + 0.01 + delay); } catch { /* a sound is never worth an error */ }
}
