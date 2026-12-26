// The chess site's server: serves site/, answers /healthz, and runs the games API (/api/, in
// api.mjs) with its data in DATA_DIR. Node's own modules only.
//   node server/server.mjs              listens on PORT (default 3000), data in DATA_DIR
//   node server/server.mjs --port 8090  for trying the site on this PC (npm run serve): data in .data/
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HEADERS } from './headers.mjs';
import { makeApi } from './api.mjs';
import { openDb } from './db.mjs';
import { makeSongs } from './songs.mjs';

const SITE = fileURLToPath(new URL('../site/', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
  '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
};

function send(res, status, type, body, extra = {}) {
  res.writeHead(status, { ...HEADERS, 'Content-Type': type, ...extra });
  res.end(body);
}

// A file from site/. Paths can't climb out of it (".." is resolved first and checked). Each file
// gets an ETag from its size and time, so a browser checking for a newer copy gets a quick 304.
async function file(req, res, path) {
  let full = normalize(join(SITE, path));
  if (!(full + sep).startsWith(SITE)) return send(res, 403, 'text/plain', 'Forbidden');   // SITE ends with a separator
  try {
    let info = await stat(full);
    if (info.isDirectory()) { full = join(full, 'index.html'); info = await stat(full); }
    const tag = `W/"${info.size.toString(36)}-${Math.floor(info.mtimeMs).toString(36)}"`;
    if (req.headers['if-none-match'] === tag) return send(res, 304, TYPES[extname(full)] || 'application/octet-stream', undefined, { ETag: tag });
    const body = req.method === 'HEAD' ? undefined : await readFile(full);
    send(res, 200, TYPES[extname(full)] || 'application/octet-stream', body, { ETag: tag, 'Content-Length': info.size });
  } catch {
    send(res, 404, 'text/plain; charset=utf-8', 'Not found');
  }
}

// A song for the aura replay (songs.mjs), from the data folder
async function song(req, res, songs, name) {
  const found = await songs.read(name);
  if (!found) return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
  if (req.headers['if-none-match'] === found.tag) return send(res, 304, found.type, undefined, { ETag: found.tag });
  return send(res, 200, found.type, req.method === 'HEAD' ? undefined : await found.body(), { ETag: found.tag, 'Content-Length': found.size });
}

export function handle(req, res, api, songs) {
  let path;
  // The path straight from the request line, without its ?query. (Not new URL(): it reads a path
  // starting with // as another host, so "//" became a 400.) file() keeps it inside site/.
  try { path = decodeURIComponent(req.url.split('?')[0]); } catch { return send(res, 400, 'text/plain', 'Bad request'); }
  // The other modes are the same page (/hex, /hex?g=<id>, /hex#new ...); /aura was one until aura
  // became an option in chess, and the page sends its links on
  if (/^\/(hex|aura)\/?$/.test(path)) path = '/index.html';
  if (path === '/healthz') return send(res, 200, 'application/json', JSON.stringify({ ok: true }), { 'Cache-Control': 'no-store' });
  const reading = req.method === 'GET' || req.method === 'HEAD';
  if (songs && reading && path === '/api/songs') return songs.list().then(list => send(res, 200, 'application/json', JSON.stringify({ songs: list }), { 'Cache-Control': 'no-store' }));
  if (songs && reading && path.startsWith('/songs/')) return song(req, res, songs, path.slice(7));
  if (path.startsWith('/api/') && api) return api(req, res, path, new URLSearchParams(req.url.split('?')[1] || ''));
  if (!reading) return send(res, 405, 'text/plain', 'Method not allowed', { Allow: 'GET, HEAD' });
  return file(req, res, path);
}

// Starts listening; port 0 picks a free one (the tests do). Resolves with the http.Server. Without
// a dataDir there are no games: /api/ answers 503. startFrom: games may start from a given position
// (the browser tests set up hex positions so; the site itself never does).
export function start({ port = 3000, host = '0.0.0.0', dataDir = null, startFrom = false } = {}) {
  const db = dataDir ? openDb(dataDir) : null;
  const api = makeApi({ db, startFrom }), songs = makeSongs(dataDir && join(dataDir, 'songs'));
  const server = createServer((req, res) => {
    Promise.resolve(handle(req, res, api, songs)).catch(() => { if (!res.headersSent) send(res, 500, 'text/plain', 'Something went wrong'); });
  });
  server.on('close', () => { api.stop(); db?.close(); });   // timers and open game streams first
  return new Promise(ok => server.listen(port, host, () => ok(server)));
}

// Run directly: listen, and stop cleanly when the container is stopped
if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  const flag = process.argv.indexOf('--port');
  const port = flag > 0 ? Number(process.argv[flag + 1]) : Number(process.env.PORT) || 3000;
  const host = flag > 0 ? '127.0.0.1' : '0.0.0.0';   // on this PC, only this PC; in the container, its own network
  const local = flag > 0;
  const dataDir = process.env.DATA_DIR || (local ? fileURLToPath(new URL('../.data/', import.meta.url)) : null);
  const server = await start({ port, host, dataDir });
  console.log(`Chess on http://${host === '0.0.0.0' ? 'localhost' : host}:${server.address().port}/`);
  const stop = () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
