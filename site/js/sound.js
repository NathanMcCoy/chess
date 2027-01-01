// The page's sounds, made on the spot with the Web Audio API (no sound files to fetch, so the
// security policy needs no media-src). Browsers keep audio silent until the visitor first taps or
// presses a key, so the first press switches it on; a move before that simply makes no sound.
//
//   play(name)   'move', 'capture', 'castle', 'check', 'promote', 'start', 'win', 'lose', 'end',
//                and for aura effects 'aura-book', 'aura-best', 'aura-blue', 'aura-gold', 'aura-mate', each
//                followed by the move's own ('aura-royal') or the mate's ending ('aura-chains')
//   volume(), setVolume(0-100)   kept in this browser; 50 unless changed, 0 is silent
//   audio()      { ctx, out } to play something longer through the same volume (the aura replay's song); null: no sound
//   hold(on)     everything stops where it is, and goes on from there (the replay's pause)
//   music(on, after)   the replay's song is music: an iPhone plays it through the speaker even with its silent switch on
//   onCutOff(f)  f is called when the phone stops the sound by itself (a call, earbuds taken out)
//   heard        the names played so far, newest last (the tests read it)
const KEY = 'chess.volume.v1';
let level = 50;
try {
  const saved = localStorage.getItem(KEY);
  if (saved !== null) level = clamp(Number(saved));
} catch { /* private browsing: 50 */ }
function clamp(v) { return Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : 50; }
let ctx = null, master = null;
export const heard = [];

// Every sound goes through one volume knob, then a limiter, so the loudest settings can't crackle
function context() {
  if (!ctx) {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return null;
    try {
      ctx = new AC();
      const limit = ctx.createDynamicsCompressor();
      limit.threshold.value = -3; limit.knee.value = 0; limit.ratio.value = 20;
      limit.attack.value = 0.001; limit.release.value = 0.05;
      master = ctx.createGain();
      master.connect(limit).connect(ctx.destination);
      applyLevel();
      ctx.addEventListener('statechange', () => { if (!held && !waking && ctx.state !== 'running') cutOff(); });
    } catch { ctx = null; return null; }
  }
  return ctx;
}
// The ear hears loudness roughly as the square of the slider: 50 is the sounds as made, 100 four times that
function applyLevel() { if (master && !held) master.gain.value = (level / 50) ** 2; }
// The first press anywhere lets audio play from then on
function unlock() {
  const c = context();
  if (c && !held && c.state !== 'running') c.resume().catch(() => {});   // ('suspended', or an iPhone's 'interrupted')
}
let cutOff = () => {};
export function onCutOff(f) { cutOff = f; }
// An iPhone treats a page's sounds like its ringer: the silent switch mutes them, except in earbuds. Said to be
// music, they play regardless, but stop whatever music the phone was playing: so only while a song is on.
let sessionTimer = 0;
export function music(on, after = 0) {
  clearTimeout(sessionTimer);
  const set = () => { try { if (navigator.audioSession) navigator.audioSession.type = on ? 'playback' : 'auto'; } catch { /* older phones */ } };
  if (after) sessionTimer = setTimeout(set, after * 1000); else set();
}
let held = false, holding = 0, waking = false;
export function hold(on) {
  if (held === on) return;
  held = on;
  clearTimeout(holding);
  if (!ctx) return;
  // Down over a moment first, or it would click
  master.gain.cancelScheduledValues(ctx.currentTime);
  if (on) {
    master.gain.setTargetAtTime(0, ctx.currentTime, 0.012);
    holding = setTimeout(() => ctx.suspend().catch(() => {}), 60);
  } else { waking = true; ctx.resume().then(() => { if (!held) { master.gain.cancelScheduledValues(ctx.currentTime); master.gain.setTargetAtTime((level / 50) ** 2, ctx.currentTime, 0.012); } }).catch(() => {}).finally(() => { waking = false; }); }
}
for (const type of ['pointerdown', 'keydown']) addEventListener(type, unlock, { capture: true, passive: true });

export function audio() {
  const c = context();
  if (!held && c && c.state !== 'running') c.resume().catch(() => {});
  return c && { ctx: c, out: master };
}
export const volume = () => level;
export function setVolume(value, { sample = false } = {}) {
  level = clamp(Number(value));
  try { localStorage.setItem(KEY, String(level)); } catch { /* forgotten on reload */ }
  applyLevel();
  if (sample && level) { unlock(); play('move'); }   // so you hear what you chose
}

// A piece set down on a wooden board: a click of contact, then a few wood-like overtones (not in
// tune with each other, as wood isn't) that die away within about 50 ms, the higher ones sooner. No
// low boom: that's what makes a sound drum-like. Each knock is a hair different, like a real one.
const TOK = [[260, 0.18, 0.018], [780, 1, 0.05], [1330, 0.55, 0.035], [2270, 0.35, 0.022], [3650, 0.16, 0.012]];
function knock(c, t, { pitch = 1, gain = 0.35, click = 0.5, len = 1 } = {}) {
  const wobble = 1 + (Math.random() - 0.5) * 0.04;
  for (const [f, g, d] of TOK) {
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.value = f * pitch * wobble;
    const v = c.createGain();
    v.gain.setValueAtTime(0.0001, t);
    v.gain.exponentialRampToValueAtTime(g * gain, t + 0.002);
    v.gain.exponentialRampToValueAtTime(0.0001, t + d * len * 3);
    o.connect(v).connect(master);
    o.start(t);
    o.stop(t + d * len * 3 + 0.01);
  }
  // The contact: a few milliseconds of bright noise
  const n = Math.ceil(c.sampleRate * 0.004);
  const buf = c.createBuffer(1, n, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < n; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / n) ** 2;
  const src = c.createBufferSource();
  src.buffer = buf;
  const high = c.createBiquadFilter();
  high.type = 'highpass'; high.frequency.value = 2500;
  const g = c.createGain();
  g.gain.value = click * gain;
  src.connect(high).connect(g).connect(master);
  src.start(t);
}
// A soft bell-like note for the moments that aren't moves (a sine with a quiet octave above)
function tone(c, t, freq, { len = 0.5, gain = 0.08 } = {}) {
  for (const [mult, share] of [[1, 1], [2, 0.25], [3, 0.08]]) {
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.value = freq * mult;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain * share, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len / mult);
    o.connect(g).connect(master);
    o.start(t);
    o.stop(t + len + 0.02);
  }
}
const notes = (c, t, list, step, opts) => list.forEach((f, i) => tone(c, t + i * step, f, opts));

// Aura effects: a rush of air sweeping up, landing on a deep hit that falls away
function rush(c, t, { len = 0.25, gain = 0.12 } = {}) {
  const n = Math.ceil(c.sampleRate * len), buf = c.createBuffer(1, n, c.sampleRate), data = buf.getChannelData(0);
  for (let i = 0; i < n; i++) data[i] = Math.random() * 2 - 1;
  const src = c.createBufferSource(), band = c.createBiquadFilter(), g = c.createGain();
  src.buffer = buf;
  band.type = 'bandpass'; band.Q.value = 1.2;
  band.frequency.setValueAtTime(300, t);
  band.frequency.exponentialRampToValueAtTime(4500, t + len);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + len * 0.85);
  g.gain.linearRampToValueAtTime(0, t + len);
  src.connect(band).connect(g).connect(master);
  src.start(t);
}
function hit(c, t, { from = 150, to = 42, len = 0.9, gain = 0.3 } = {}) {
  const o = c.createOscillator(), g = c.createGain();
  o.frequency.setValueAtTime(from, t);
  o.frequency.exponentialRampToValueAtTime(to, t + len * 0.5);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + len + 0.02);
}

const SOUNDS = {
  move: (c, t) => knock(c, t),
  // A capture: the piece knocked off, then yours set down a little harder ("clack")
  capture: (c, t) => { knock(c, t, { pitch: 1.25, gain: 0.3, click: 0.9, len: 0.7 }); knock(c, t + 0.028, { gain: 0.42, click: 0.8 }); },
  // Castling: the king, then the rook
  castle: (c, t) => { knock(c, t); knock(c, t + 0.13, { pitch: 0.92 }); },
  check: (c, t) => { knock(c, t, { gain: 0.4 }); tone(c, t + 0.03, 1175, { len: 0.35, gain: 0.05 }); },
  promote: (c, t) => { knock(c, t); notes(c, t + 0.04, [784, 1047], 0.08, { len: 0.4, gain: 0.05 }); },
  'aura-book': (c, t) => rush(c, t, { len: 0.1, gain: 0.02 }),
  'aura-best': (c, t) => tone(c, t, 1319, { len: 0.3, gain: 0.025 }),
  // In the aura replay the song does most of it: only a blow under it, where a great move lands, and the mate's last
  'aura-blow': (c, t) => hit(c, t, { from: 170, to: 32, len: 0.9, gain: 0.4 }),
  'aura-last': (c, t) => { hit(c, t, { from: 220, to: 26, len: 1.8, gain: 0.7 }); rush(c, t + 0.02, { len: 0.5, gain: 0.2 }); },
  'aura-blue': (c, t) => { hit(c, t + 0.12, { len: 0.6, gain: 0.35 }); rush(c, t, { len: 0.16, gain: 0.06 }); notes(c, t + 0.14, [988, 1319], 0.07, { len: 0.5, gain: 0.05 }); },
  'aura-gold': (c, t) => { hit(c, t + 0.06, { len: 0.4, gain: 0.18 }); rush(c, t + 0.35, { len: 0.4 }); hit(c, t + 0.75, { from: 200, to: 30, len: 1.6, gain: 0.7 }); rush(c, t + 0.76, { len: 0.3, gain: 0.3 }); hit(c, t + 1.45, { from: 170, to: 32, len: 1.1, gain: 0.55 }); notes(c, t + 0.75, [587, 880, 1175, 1760], 0.06, { len: 1, gain: 0.05 }); },
  // In time with the animation (boards/aurafx.js): the landing, the last of the king
  'aura-mate': (c, t) => {
    rush(c, t, { len: 0.68 });
    hit(c, t + 0.7, { from: 190, to: 34, len: 0.9, gain: 0.65 });
    rush(c, t + 2.3, { len: 0.34, gain: 0.16 });
    hit(c, t + 2.65, { from: 230, to: 26, len: 2, gain: 0.9 });
    rush(c, t + 2.66, { len: 0.5, gain: 0.45 });
  },
  // Four chains and three cracks; a hum rising to the beam; three cuts; a long fall; the wind
  'aura-chains': (c, t) => {
    for (const [i, at] of [1.05, 1.18, 1.31, 1.44].entries()) { knock(c, t + at + 0.1, { pitch: 2.6 + i * 0.2, gain: 0.22, click: 1 }); knock(c, t + at + 0.15, { pitch: 3.3, gain: 0.12, click: 1 }); }
    for (const at of [1.95, 2.07, 2.19]) knock(c, t + at, { pitch: 1.7, gain: 0.25, click: 1.6, len: 0.4 });
  },
  'aura-beam': (c, t) => { rush(c, t + 1.05, { len: 0.9, gain: 0.2 }); notes(c, t + 1.95, [523, 784, 1047, 1568], 0.03, { len: 1.6, gain: 0.07 }); hit(c, t + 1.95, { from: 120, to: 60, len: 1, gain: 0.4 }); },
  'aura-slash': (c, t) => { for (const [i, at] of [1.15, 1.5, 1.95].entries()) { rush(c, t + at - 0.05, { len: 0.12, gain: 0.3 + i * 0.1 }); tone(c, t + at + 0.06, 2900 + i * 350, { len: 0.5, gain: 0.05 }); } },
  'aura-void': (c, t) => { hit(c, t + 1.05, { from: 90, to: 28, len: 1.6, gain: 0.6 }); notes(c, t + 1.2, [392, 330, 262, 196, 131], 0.24, { len: 0.7, gain: 0.05 }); },
  'aura-dust': (c, t) => { knock(c, t + 2.55, { pitch: 0.8, gain: 0.5 }); rush(c, t + 2.7, { len: 1.2, gain: 0.14 }); },
  'aura-ice': (c, t) => { notes(c, t + 1.05, [2093, 2349, 2794, 3136, 3520, 4186], 0.18, { len: 0.8, gain: 0.03 }); for (let i = 0; i < 8; i++) knock(c, t + 2.65 + i * 0.04, { pitch: 3 + i * 0.3, gain: 0.25, click: 1.8, len: 0.5 }); },
  'aura-burn': (c, t) => { rush(c, t + 1.05, { len: 1.4, gain: 0.3 }); for (let i = 0; i < 14; i++) knock(c, t + 1.2 + i * 0.11 + Math.random() * 0.05, { pitch: 2 + Math.random() * 2.5, gain: 0.1, click: 2, len: 0.3 }); },
  'aura-smite': (c, t) => { for (const [i, at] of [1.15, 1.95].entries()) { hit(c, t + at, { from: 240, to: 34, len: 0.9, gain: 0.5 + i * 0.15 }); for (let k = 0; k < 6; k++) knock(c, t + at + k * 0.03, { pitch: 2 + Math.random() * 2, gain: 0.3, click: 2, len: 0.4 }); } },
  // The signs any move can wear (POOL in boards/aurasigns.js); app.js starts them later for a gold one
  'aura-cage': (c, t) => { for (let i = 0; i < 5; i++) knock(c, t + 0.22 + i * 0.03, { pitch: 1.5 + i * 0.15, gain: 0.35, click: 1.6 }); tone(c, t + 0.3, 233, { len: 0.7, gain: 0.08 }); },
  'aura-jaws': (c, t) => { rush(c, t + 0.05, { len: 0.22, gain: 0.2 }); knock(c, t + 0.3, { pitch: 0.7, gain: 0.7, click: 1.6 }); knock(c, t + 0.33, { pitch: 1.1, gain: 0.5, click: 1.4 }); },
  'aura-trail': (c, t) => { rush(c, t, { len: 0.45, gain: 0.3 }); for (let i = 0; i < 8; i++) knock(c, t + 0.1 + i * 0.09, { pitch: 2 + Math.random() * 2, gain: 0.1, click: 2, len: 0.3 }); },
  'aura-pulse': (c, t) => { for (const at of [0.3, 0.44, 0.9, 1.04]) hit(c, t + at, { from: 95, to: 45, len: 0.22, gain: 0.55 }); tone(c, t + 0.3, 1047, { len: 0.12, gain: 0.05 }); tone(c, t + 0.9, 1047, { len: 0.12, gain: 0.05 }); },
  'aura-blades': (c, t) => { for (let i = 0; i < 6; i++) { rush(c, t + 0.08 + i * 0.035, { len: 0.1, gain: 0.12 }); tone(c, t + 0.18 + i * 0.035, 2600 + ((i * 433) % 1100), { len: 0.3, gain: 0.025 }); } },
  'aura-spot': (c, t) => { knock(c, t + 0.05, { pitch: 1.6, gain: 0.5, click: 2 }); notes(c, t + 0.3, [622, 880], 0.08, { len: 0.7, gain: 0.06 }); },
  'aura-glyph': (c, t) => notes(c, t + 0.05, [440, 554, 659, 831, 988], 0.09, { len: 0.9, gain: 0.045 }),
  'aura-wings': (c, t) => { rush(c, t, { len: 0.35, gain: 0.25 }); notes(c, t + 0.25, [698, 880, 1047, 1397], 0.05, { len: 1, gain: 0.05 }); },
  'aura-tiles': (c, t) => { for (let i = 0; i < 7; i++) tone(c, t + 0.08 + i * 0.08, 392 * 2 ** ([0, 3, 7, 10, 12, 15, 19][i] / 12), { len: 0.25, gain: 0.05 }); },
  'aura-orbit': (c, t) => { for (let i = 0; i < 8; i++) tone(c, t + 0.1 + i * 0.1, i % 2 ? 1319 : 988, { len: 0.18, gain: 0.035 }); },
  'aura-chevrons': (c, t) => { for (let i = 0; i < 4; i++) rush(c, t + i * 0.14, { len: 0.12, gain: 0.16 + i * 0.05 }); },
  'aura-petals': (c, t) => notes(c, t + 0.1, [1175, 988, 880, 740, 659], 0.11, { len: 0.8, gain: 0.04 }),
  'aura-dragon': (c, t) => { hit(c, t + 0.05, { from: 70, to: 190, len: 0.7, gain: 0.4 }); rush(c, t + 0.05, { len: 0.7, gain: 0.32 }); hit(c, t + 0.6, { from: 210, to: 40, len: 0.8, gain: 0.45 }); },
  'aura-brilliant': (c, t) => notes(c, t + 1.45, [1175, 1480, 1760], 0.05, { len: 0.9, gain: 0.05 }),
  'aura-bold': (c, t) => { rush(c, t + 0.05, { len: 0.68, gain: 0.35 }); hit(c, t + 0.75, { from: 110, to: 24, len: 2, gain: 0.6 }); },
  'aura-clutch': (c, t) => { notes(c, t + 0.1, [2093, 2349, 2637, 3136, 3520], 0.2, { len: 0.9, gain: 0.025 }); for (let i = 0; i < 6; i++) knock(c, t + 1.45 + i * 0.045, { pitch: 3.2 + i * 0.35, gain: 0.2, click: 1.6, len: 0.5 }); },
  'aura-royal': (c, t) => { notes(c, t + 0.75, [392, 523, 659, 784], 0.09, { len: 0.8, gain: 0.08 }); notes(c, t + 1.45, [523, 659, 784, 1047], 0.02, { len: 1.1, gain: 0.05 }); },
  'aura-double': (c, t) => { for (const at of [0.75, 1.45]) for (let i = 0; i < 5; i++) knock(c, t + at + i * 0.035, { pitch: 2 + Math.random() * 2, gain: 0.3, click: 2, len: 0.4 }); },
  'aura-under': (c, t) => notes(c, t + 0.2, [587, 659, 740, 880, 988, 1175, 1319, 1480], 0.12, { len: 0.6, gain: 0.045 }),
  'aura-fork': (c, t) => { for (const at of [0.37, 0.45]) knock(c, t + at, { pitch: 2.8, gain: 0.25, click: 1.8, len: 0.5 }); },
  // A rising hum held, and let go (started 0.45 s in, so it breaks on a gold move's first blow)
  'aura-charge': (c, t) => { hit(c, t, { from: 60, to: 260, len: 0.5, gain: 0.3 }); rush(c, t, { len: 0.3, gain: 0.35 }); notes(c, t + 0.3, [1760, 1319, 988, 740], 0.05, { len: 0.9, gain: 0.05 }); },
  // Two notes of a whistle across the desert for each of them, spurs, and a bell
  'aura-standoff': (c, t) => {
    for (const [at, low] of [[0.15, 1], [0.85, 0.75]]) { notes(c, t + at, [880 * low, 1175 * low, 880 * low, 1175 * low], 0.085, { len: 0.22, gain: 0.07 }); tone(c, t + at + 0.36, 988 * low, { len: 0.5, gain: 0.07 }); }
    for (const at of [0.75, 0.83, 1.5, 1.58]) knock(c, t + at, { pitch: 3.4, gain: 0.14, click: 1.6 });
    tone(c, t + 1.45, 196, { len: 1.3, gain: 0.16 }); tone(c, t + 1.45, 294, { len: 1.1, gain: 0.08 });
  },
  // Alone in the dark; then a chord a step higher for each shape, and all of it
  'aura-ascend': (c, t) => {
    rush(c, t + 0.15, { len: 0.6, gain: 0.2 }); tone(c, t + 0.15, 262, { len: 0.7, gain: 0.05 });
    for (const [at, root] of [[0.75, 392], [0.95, 440], [1.2, 494], [1.45, 587]]) for (const k of [1, 1.26, 1.5]) tone(c, t + at, root * k, { len: at > 1.4 ? 1.3 : 0.4, gain: 0.05 });
    notes(c, t + 1.5, [1175, 1480, 1760, 2349], 0.06, { len: 1, gain: 0.04 });
  },
  'aura-soul': (c, t) => { notes(c, t + 0.05, [659, 784, 988, 1319, 1568], 0.13, { len: 1, gain: 0.045 }); rush(c, t + 0.4, { len: 0.8, gain: 0.07 }); },
  'aura-promotion': (c, t) => notes(c, t + 0.1, [523, 659, 784, 1047, 1319], 0.07, { len: 0.7, gain: 0.05 }),
  // It slips past; the thread drawn tight; the cut; the storm of cuts; the cross, and what stands up behind it
  'aura-passant': (c, t) => {
    rush(c, t, { len: 0.2, gain: 0.25 }); tone(c, t + 0.25, 1760, { len: 0.5, gain: 0.03 });
    rush(c, t + 0.62, { len: 0.18, gain: 0.45 }); tone(c, t + 0.77, 3100, { len: 0.9, gain: 0.06 }); tone(c, t + 0.79, 4150, { len: 0.7, gain: 0.03 });
    for (let i = 0; i < 9; i++) { rush(c, t + 0.92 + i * 0.055, { len: 0.06, gain: 0.16 }); tone(c, t + 0.94 + i * 0.055, 2500 + ((i * 433) % 1300), { len: 0.16, gain: 0.025 }); }
    hit(c, t + 1.45, { from: 120, to: 24, len: 1.8, gain: 0.55 }); rush(c, t + 1.45, { len: 0.35, gain: 0.35 });
    notes(c, t + 1.6, [294, 440, 587, 880, 1175], 0.045, { len: 1.1, gain: 0.06 });
  },
  'aura-wins': (c, t) => { for (let i = 0; i < 9; i++) tone(c, t + 0.1 + i * 0.07, 2200 + ((i * 617) % 1300), { len: 0.22, gain: 0.03 }); },
  'aura-threat': (c, t) => { for (const at of [0.15, 0.3, 0.42]) tone(c, t + at, 1480, { len: 0.09, gain: 0.05 }); tone(c, t + 0.55, 1976, { len: 0.35, gain: 0.07 }); },
  'aura-check': (c, t) => notes(c, t + 0.28, [880, 830], 0.2, { len: 0.35, gain: 0.06 }),
  start: (c, t) => notes(c, t, [659, 988], 0.12, { len: 0.6 }),
  win: (c, t) => notes(c, t, [523, 659, 784], 0.11, { len: 0.8 }),
  lose: (c, t) => notes(c, t, [494, 392], 0.16, { len: 0.8 }),
  end: (c, t) => notes(c, t, [587, 587], 0.18, { len: 0.6 }),
};

export function play(name, delay = 0) {
  heard.push(name);
  if (heard.length > 50) heard.shift();
  if (!level || !SOUNDS[name]) return;
  const c = context();
  if (!c || c.state !== 'running') return;
  try { SOUNDS[name](c, c.currentTime + 0.01 + delay); } catch { /* a sound is never worth an error */ }
}
