// Makes site/css/pieces.css: the cburnett pieces (site/vendor/chessground.cburnett.css, by Colin M.L.
// Burnett, GPL) as carved boxwood and dark wood. The shapes are theirs; the light, the edges and the
// shadow each piece stands on are added here. Run it again after changing the colours:
//   node tools/build-pieces.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const FROM = new URL('../site/vendor/chessground.cburnett.css', import.meta.url);
const TO = new URL('../site/css/pieces.css', import.meta.url);
const WOOD = {
  white: { light: ['#fffef8', '#fbf0d6', '#d9bd8a'], edge: '#3a2415', line: '#3a2415' },
  black: { light: ['#7b6357', '#3d2c25', '#1a110d'], edge: '#0f0906', line: '#e9d3a8' },
};

export function build(css = readFileSync(FROM, 'utf8')) {
  const rules = [];
  for (const [, type, colour, data] of css.matchAll(/piece\.(\w+)\.(\w+) \{\s*background-image: url\('data:image\/svg\+xml;base64,([^']+)'\)/g)) {
    const w = WOOD[colour];
    const inside = Buffer.from(data, 'base64').toString().replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')
      .replaceAll('fill="#fff"', 'fill="url(#w)"').replaceAll('fill="#000"', colour === 'black' ? 'fill="url(#w)"' : `fill="${w.edge}"`)
      .replaceAll('stroke="#000"', `stroke="${w.edge}"`).replaceAll('#ececec', w.line)
      .replace('<g stroke="none">', '<g>');   // the black queen's crown: edged like the rest of her
    const stops = w.light.map((c, i) => `<stop offset="${[0, 0.45, 1][i]}" stop-color="${c}"/>`).join('');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 45 45"><defs>'
      + `<linearGradient id="w" gradientUnits="userSpaceOnUse" x1="10" y1="12" x2="37" y2="26">${stops}</linearGradient>`
      + '<radialGradient id="s"><stop offset=".45" stop-color="#1c0e04" stop-opacity=".5"/><stop offset="1" stop-color="#1c0e04" stop-opacity="0"/></radialGradient></defs>'
      + `<ellipse cx="24.5" cy="39.6" rx="17" ry="4.6" fill="url(#s)"/><g fill="url(#w)">${inside}</g></svg>`;
    rules.push(`piece.${type}.${colour} { background-image: url("data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}"); }`);
  }
  if (rules.length !== 12) throw new Error(`12 pieces expected, ${rules.length} found`);
  return `/* Made by tools/build-pieces.mjs from the cburnett pieces (GPL): change it there, not here */\n${rules.join('\n')}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(TO, build());
