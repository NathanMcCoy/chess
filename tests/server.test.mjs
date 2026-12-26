// The server on its own, no browser: node --test tests/
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '../server/server.mjs';
import { HEADERS } from '../server/headers.mjs';

let server, base;
before(async () => { server = await start({ port: 0, host: '127.0.0.1' }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => server.close());

// A raw request, so paths like /%2e%2e/ reach the server exactly as written (fetch would tidy them)
const raw = (path, { method = 'GET', headers = {} } = {}) => new Promise((ok, fail) => {
  const req = request(`${base}${path}`, { method, headers, path }, res => {
    let body = '';
    res.on('data', d => { body += d; });
    res.on('end', () => ok({ status: res.statusCode, headers: res.headers, body }));
  });
  req.on('error', fail);
  req.end();
});

test('the page, with every security header', async () => {
  const r = await raw('/');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /^text\/html/);
  for (const [k, v] of Object.entries(HEADERS)) assert.equal(r.headers[k.toLowerCase()], v, k);
  assert.match(r.body, /<title>Chess/);
});

test('/healthz answers for the deploy script’s health check', async () => {
  const r = await raw('/healthz');
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body), { ok: true });
  assert.equal(r.headers['cache-control'], 'no-store');
});

test('the engine is served as WebAssembly', async () => {
  const r = await raw('/vendor/stockfish/stockfish-19-lite-single.wasm', { method: 'HEAD' });
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'application/wasm');
  assert.equal(r.body, '', 'HEAD sends no body');
  assert.ok(Number(r.headers['content-length']) > 1_000_000);
});

test('an unchanged file answers 304 to a browser that has it', async () => {
  const first = await raw('/js/app.js');
  const again = await raw('/js/app.js', { headers: { 'If-None-Match': first.headers.etag } });
  assert.equal(again.status, 304);
  assert.equal(again.body, '');
});

test('nothing outside site/ can be reached', async () => {
  for (const path of ['/%2e%2e/package.json', '/..%2fpackage.json', '/%2e%2e/%2e%2e/Windows/win.ini', '/vendor/%2e%2e/%2e%2e/server/server.mjs']) {
    const r = await raw(path);
    assert.ok(r.status === 403 || r.status === 404, `${path} answered ${r.status}`);
    assert.doesNotMatch(r.body, /"name"|import |\[fonts\]/, `${path} leaked a file`);
  }
});

test('missing files are 404, with the same headers', async () => {
  const r = await raw('/no-such-page');
  assert.equal(r.status, 404);
  assert.equal(r.headers['content-security-policy'], HEADERS['Content-Security-Policy']);
});

test('only GET and HEAD', async () => {
  const r = await raw('/', { method: 'POST' });
  assert.equal(r.status, 405);
  assert.equal(r.headers.allow, 'GET, HEAD');
});

test('doubled slashes still find the page (as nginx did)', async () => {
  // A path starting with // means "another host" to the URL parser, which made these 400s
  assert.equal((await raw('//')).status, 200);
  const js = await raw('//js/app.js');
  assert.equal(js.status, 200);
  assert.match(js.headers['content-type'], /^text\/javascript/);
  assert.equal((await raw('/js//app.js?x=1#y')).status, 200, 'and inside the path, with a query');
});

test('a broken URL is a 400, not a crash', async () => {
  const r = await raw('/%E0%A4%A');
  assert.equal(r.status, 400);
  assert.equal((await raw('/healthz')).status, 200, 'and the server keeps going');
});

test('songs for the aura replay: only the audio files in the data folder’s songs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chess-songs-'));
  mkdirSync(join(dir, 'songs'));
  writeFileSync(join(dir, 'songs', 'A é #1.mp3'), 'abc');
  writeFileSync(join(dir, 'songs', 'notes.txt'), 'no');
  writeFileSync(join(dir, 'songs', 'B.mp3'), 'b');
  const made = { title: 'Bee', artist: 'Someone', url: 'https://example.com/b', license: 'CC BY 3.0', licenseUrl: 'https://creativecommons.org/licenses/by/3.0/' };
  writeFileSync(join(dir, 'songs', 'songs.json'), JSON.stringify({ 'B.mp3': { ...made, file: '../chess.db' }, 'gone.mp3': made }));
  writeFileSync(join(dir, 'songs', 'charts.json'), JSON.stringify({ 'B.mp3': { beat: 0.5 }, 'gone.mp3': { beat: 1 } }));
  const own = await start({ port: 0, host: '127.0.0.1', dataDir: dir }), at = `http://127.0.0.1:${own.address().port}`;
  try {
    assert.deepEqual(await (await fetch(`${at}/api/songs`)).json(), { songs: [{ file: 'A é #1.mp3', title: 'A é #1' }, { ...made, file: 'B.mp3', chart: { beat: 0.5 } }] });
    const r = await fetch(`${at}/songs/${encodeURIComponent('A é #1.mp3')}`);
    assert.deepEqual([r.status, r.headers.get('content-type'), await r.text()], [200, 'audio/mpeg', 'abc']);
    assert.equal((await fetch(`${at}/songs/${encodeURIComponent('A é #1.mp3')}`, { headers: { 'If-None-Match': r.headers.get('etag') } })).status, 304);
    for (const bad of ['notes.txt', 'songs.json', 'none.mp3', '..%2fchess.db', '%2e%2e%2fchess.db', '']) assert.equal((await fetch(`${at}/songs/${bad}`)).status, 404, bad);
  } finally { await new Promise(ok => { own.close(ok); own.closeAllConnections(); }); rmSync(dir, { recursive: true, force: true }); }
  assert.deepEqual(await (await fetch(`${base}/api/songs`)).json(), { songs: [] }, 'and with no data folder, none');
});
