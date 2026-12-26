// Builds site/data/openings.json, the openings' names (the aura replay's title cards), from Lichess's
// openings list (CC0): a.tsv to e.tsv from github.com/lichess-org/chess-openings.
//   node tools/build-openings.mjs <folder with the five files> <the commit they're from>
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Chess } from '../site/vendor/chess.js';
import { positionHash } from '../site/js/aura.js';

const [folder, commit] = process.argv.slice(2);
if (!folder || !commit) { console.error('Usage: node tools/build-openings.mjs <folder> <commit>'); process.exit(1); }
const names = new Map();   // name -> the positions it's reached at
for (const letter of 'abcde') {
  for (const row of readFileSync(join(folder, `${letter}.tsv`), 'utf8').trim().split(/\r?\n/).slice(1)) {
    const [, name, pgn] = row.split('\t'), game = new Chess();
    game.loadPgn(pgn);
    if (!names.has(name)) names.set(name, []);
    names.get(name).push(positionHash(game.fen()));
  }
}
const out = { source: `github.com/lichess-org/chess-openings at ${commit} (CC0 1.0)`, names: Object.fromEntries([...names].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, at]) => [name, at.join('')])) };
const file = new URL('../site/data/openings.json', import.meta.url);
writeFileSync(file, `${JSON.stringify(out)}\n`);
console.log(`${names.size} names, ${readFileSync(file).length} bytes`);
