// A made-up song for the tests: hats and a quiet tune at first, then at the drop (counted in beats) a kick on
// every beat, a deep bass, claps. makeTune gives its samples, toWav a file of them.
export function makeTune({ bpm = 100, seconds = 40, drop = 32, start = 0, rate = 22050, swing = false } = {}) {
  const out = new Float32Array(Math.floor(seconds * rate)), beat = 60 / bpm;
  let seed = 7;
  const noise = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647) * 2 - 1; };
  const add = (t, len, f) => { const from = Math.floor(t * rate); for (let i = 0; i < len * rate && from + i < out.length; i++) out[from + i] += f(i / rate); };
  for (let b = 0; start + b * beat < seconds; b++) {
    const t = start + b * beat, full = b >= drop;
    for (const half of [0, 0.5]) add(t + half * beat, 0.04, x => noise() * (half ? 0.05 : 0.09) * Math.exp(-x * 90));
    // Swung: quick notes a third and five sixths of the way through, with the bass on the first
    if (swing) for (const [at, loud] of [[1 / 3, 0.07], [5 / 6, 0.05]]) add(t + at * beat, 0.04, x => noise() * loud * Math.exp(-x * 90));
    if (swing) add(t + beat / 3, 0.15, x => Math.sin(2 * Math.PI * 70 * x) * 0.12 * Math.exp(-x * 15));
    add(t, 0.3, x => Math.sin(2 * Math.PI * [220, 262, 330, 294][b % 4] * x) * 0.08 * Math.exp(-x * 8));
    if (!full) { if (b % 4 === 0) add(t, 0.15, x => Math.sin(2 * Math.PI * 80 * x) * 0.15 * Math.exp(-x * 20)); continue; }
    add(t, 0.25, x => Math.sin(2 * Math.PI * (50 * x + 6 * (1 - Math.exp(-x * 30)))) * 0.6 * Math.exp(-x * 14));
    if (b % 4 === 0) add(t, beat * 3, x => Math.sin(2 * Math.PI * 55 * x) * 0.3 * Math.exp(-x * 1.5));
    if (b % 2) add(t, 0.12, x => noise() * 0.25 * Math.exp(-x * 30));
  }
  return out;
}
export function toWav(samples, rate = 22050) {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((v, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2));
  return b;
}
