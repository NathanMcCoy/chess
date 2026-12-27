// The pieces' stylesheet is made by a tool: the one served must be what the tool makes now
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from '../tools/build-pieces.mjs';

test('site/css/pieces.css is up to date (if not: node tools/build-pieces.mjs)', () => {
  const css = readFileSync(new URL('../site/css/pieces.css', import.meta.url), 'utf8');
  assert.equal(css, build());
  assert.equal(css.match(/^piece\.\w+\.(white|black) /gm).length, 12);
});
