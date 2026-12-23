// The game routes over HTTP, and the live stream (Server-Sent Events) that sends every change
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { start } from '../server/server.mjs';
import { STREAMS } from '../server/api.mjs';

const dir = mkdtempSync(join(tmpdir(), 'chess-games-api-'));
let server, base, ip = 0;
before(async () => { server = await start({ port: 0, host: '127.0.0.1', dataDir: dir }); base = `http://127.0.0.1:${server.address().port}`; });
after(async () => {
  const closed = new Promise(r => server.close(r));
  server.closeAllConnections();
  await closed;
  rmSync(dir, { recursive: true, force: true });
});

const post = async (path, body, headers = {}) => {
  const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'chess', 'CF-Connecting-IP': `10.1.0.${++ip}`, ...headers }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const get = async (path, headers = {}) => { const res = await fetch(base + path, { headers }); return { status: res.status, body: await res.json() }; };
const TIMES = { w: { minutes: 5, increment: 3 }, b: { minutes: 5, increment: 3 } };

// Reads a Server-Sent Events stream: next() resolves with the next "game" event's data
function stream(id, { path = `/api/games/${id}/events`, event = 'game' } = {}) {
  const ctrl = new AbortController();
  const queue = [], waiting = [];
  const ready = fetch(`${base}${path}`, { signal: ctrl.signal }).then(async res => {
    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = '';
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i); buf = buf.slice(i + 2);
            const data = block.split('\n').filter(l => l.startsWith('data: ')).map(l => l.slice(6)).join('\n');
            if (new RegExp(`^event: ${event}$`, 'm').test(block) && data) { const g = JSON.parse(data); waiting.length ? waiting.shift()(g) : queue.push(g); }
          }
        }
      } catch { /* closed */ }
    })();
    return res;
  });
  return {
    ready,
    next: () => (queue.length ? Promise.resolve(queue.shift()) : new Promise(r => waiting.push(r))),
    close: () => ctrl.abort(),
  };
}

test('make a game, join it, play, and watch it all arrive on the stream', async () => {
  const made = await post('/api/games', { name: 'Ann', color: 'w', times: TIMES });
  assert.equal(made.status, 201);
  assert.equal(made.body.color, 'w');
  const { id, seat: w } = made.body;
  const s = stream(id);
  const res = await s.ready;
  assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  assert.equal(res.headers.get('cache-control'), 'no-cache, no-transform');
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal((await s.next()).status, 'waiting', 'the game straight away');

  const joined = await post(`/api/games/${id}/join`, { name: 'Bob' });
  assert.equal(joined.status, 200);
  const b = joined.body.seat;
  assert.equal((await s.next()).status, 'playing', 'the join arrives');

  assert.equal((await post(`/api/games/${id}/move`, { seat: w, move: 'e2e4' })).status, 200);
  const afterMove = await s.next();
  assert.deepEqual(afterMove.moves, ['e2e4']);
  assert.equal(afterMove.running, 'b');
  assert.equal(afterMove.you, null, 'the stream is the same for everyone');
  assert.ok(!JSON.stringify(afterMove).includes(w) && !JSON.stringify(afterMove).includes(b), 'no seat keys on the stream');

  assert.equal((await post(`/api/games/${id}/move`, { seat: w, move: 'd2d4' })).status, 409, 'not your turn');
  assert.equal((await post(`/api/games/${id}/move`, { seat: b, move: 'e7e4' })).status, 400, 'not legal');
  await post(`/api/games/${id}/resign`, { seat: b });
  assert.deepEqual((await s.next()).result, { winner: 'w', reason: 'resign' });
  s.close();
});

test('your side, from your seat key', async () => {
  const { body: { id, seat } } = await post('/api/games', { name: 'Ann', color: 'b', times: TIMES });
  assert.equal((await get(`/api/games/${id}`, { 'X-Seat': seat })).body.you, 'b');
  assert.equal((await get(`/api/games/${id}`)).body.you, null, 'a watcher');
});

test('draw offers and calling off, through the routes', async () => {
  const { body: { id, seat: w } } = await post('/api/games', { name: 'Ann', color: 'w', times: TIMES });
  const { body: { seat: b } } = await post(`/api/games/${id}/join`, { name: 'Bob' });
  assert.equal((await post(`/api/games/${id}/abort`, { seat: b })).body.status, 'aborted');
  const { body: g2 } = await post('/api/games', { name: 'Ann', color: 'w', times: TIMES });
  const { body: { seat: b2 } } = await post(`/api/games/${g2.id}/join`, { name: 'Bob' });
  await post(`/api/games/${g2.id}/draw`, { seat: g2.seat });
  assert.equal((await post(`/api/games/${g2.id}/decline`, { seat: b2 })).body.drawOffer, null);
  await post(`/api/games/${g2.id}/draw`, { seat: b2 });
  assert.deepEqual((await post(`/api/games/${g2.id}/draw`, { seat: g2.seat })).body.result, { winner: null, reason: 'agreement' });
  assert.ok(w);
});

test('unknown games, bad settings and forged requests', async () => {
  assert.equal((await get('/api/games/nosuchgame12')).status, 404);
  const events = await fetch(`${base}/api/games/nosuchgame12/events`);
  assert.equal(events.status, 404, 'no stream for a game that isn’t there');
  assert.equal((await post('/api/games', { name: 'Ann', color: 'w', times: { w: { minutes: 0, increment: 0 }, b: { minutes: 5, increment: 0 } } })).status, 400);
  assert.equal((await post('/api/games', { name: 'Ann', color: 'w', times: TIMES }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await get('/api/games/bad!id')).status, 404, 'odd characters in the id');
});

test('sixty new games an hour from one address', async () => {
  const headers = { 'CF-Connecting-IP': '10.9.9.9' };
  for (let i = 0; i < 60; i++) assert.equal((await post('/api/games', { name: 'Ann', color: 'w', times: TIMES }, headers)).status, 201);
  assert.equal((await post('/api/games', { name: 'Ann', color: 'w', times: TIMES }, headers)).status, 429);
});

test('Live games: a waiting game shows while its maker’s page is open, and moves along when joined', async () => {
  const lobby = stream(null, { path: '/api/lobby/events', event: 'lobby' });
  await lobby.ready;
  const first = await lobby.next();
  const mine = g => g.id === made.body.id;
  const made = await post('/api/games', { name: 'Ann', color: 'w', times: TIMES });
  assert.equal(made.status, 201);
  assert.ok(!first.open.some(mine));
  // The maker's page isn't following it yet: not shown
  assert.ok(!(await get('/api/lobby')).body.open.some(mine), 'not until the maker’s page is open');
  const maker = stream(made.body.id);
  await maker.ready;
  let l;
  do { l = await lobby.next(); } while (!l.open.some(mine));
  assert.equal(l.open.find(mine).side, 'b', 'shown, live, with the side you’d get');
  // Someone joins from the list: it leaves the list, and is a game being played (View games > Live)
  await post(`/api/games/${made.body.id}/join`, { name: 'Bob' });
  do { l = await lobby.next(); } while (l.open.some(mine));
  const live = (await get('/api/live')).body.games.find(mine);
  assert.deepEqual([live.players.w.name, live.players.b.name, live.moves], ['Ann', 'Bob', 0]);
  maker.close();
  lobby.close();
});

test('Live games: when the maker closes their page, their waiting game drops off the list', async () => {
  const made = await post('/api/games', { name: 'Ann', color: 'b', times: TIMES });
  const maker = stream(made.body.id);
  await maker.ready;
  await maker.next();
  await new Promise(r => setTimeout(r, 100));
  assert.ok((await get('/api/lobby')).body.open.some(g => g.id === made.body.id), 'listed while the page is open');
  maker.close();
  let gone = false;
  for (let i = 0; i < 20 && !gone; i++) { await new Promise(r => setTimeout(r, 100)); gone = !(await get('/api/lobby')).body.open.some(g => g.id === made.body.id); }
  assert.ok(gone, 'gone once it closes');
  assert.equal((await get(`/api/games/${made.body.id}`)).body.status, 'waiting', 'but the game itself still works by its link');
});

test('against Stockfish through the routes: made, both sides’ moves, taken back, in Live; then mine, and past', async () => {
  const made = await post('/api/games', { name: 'Ann', against: 'bot', color: 'w', level: 5, evalBar: true });
  assert.equal(made.status, 201);
  const { id, seat } = made.body;
  let g = (await get(`/api/games/${id}`, { 'X-Seat': seat })).body;
  assert.deepEqual([g.status, g.you, g.bot, g.level, g.evalBar, g.times], ['playing', 'w', 'b', 5, true, null]);
  for (const move of ['f2f3', 'e7e5', 'g2g4']) assert.equal((await post(`/api/games/${id}/move`, { seat, move })).status, 200);
  assert.deepEqual((await post(`/api/games/${id}/undo`, { seat })).body.moves, ['f2f3', 'e7e5']);
  assert.ok((await get('/api/live')).body.games.some(x => x.id === id), 'watchable');
  const mine = await post('/api/mine', { seats: { [id]: seat, other: 'x' } });
  assert.deepEqual(mine.body.games.map(x => [x.id, x.you]), [[id, 'w']]);
  await post(`/api/games/${id}/move`, { seat, move: 'g2g4' });
  g = (await post(`/api/games/${id}/move`, { seat, move: 'd8h4' })).body;
  assert.deepEqual(g.result, { winner: 'b', reason: 'checkmate' });
  assert.deepEqual((await post('/api/mine', { seats: { [id]: seat } })).body.games, [], 'over: nothing to resume');
  const past = (await get('/api/past?limit=5')).body;
  assert.equal(past.games[0].id, id);
  assert.equal(past.games[0].players.b.name, 'Stockfish');
  assert.equal((await get('/api/past?variant=hex')).body.games.some(x => x.id === id), false);
});

test('a rematch through the routes: offered, seen on the finished game\'s stream, joined only with proof, declined', async () => {
  const { body: { id, seat: w } } = await post('/api/games', { name: 'Ann', color: 'w', times: TIMES });
  const { body: { seat: b } } = await post(`/api/games/${id}/join`, { name: 'Bob' });
  await post(`/api/games/${id}/resign`, { seat: b });
  const s = stream(id);
  await s.ready;
  assert.equal((await s.next()).rematch, null, 'no offer yet');
  const offer = await post(`/api/games/${id}/rematch`, { name: 'Ann', seat: w, variant: 'hex', color: 'b', times: TIMES });
  assert.equal(offer.status, 201);
  assert.equal(offer.body.variant, 'hex');
  const seen = await s.next();
  assert.deepEqual([seen.rematch.id, seen.rematch.status, seen.rematch.side, seen.rematch.variant], [offer.body.id, 'waiting', 'w', 'hex'], 'the offer arrives on the finished game');
  assert.equal((await post(`/api/games/${offer.body.id}/join`, { name: 'Bob' })).status, 403, 'not without proof');
  assert.equal((await post(`/api/games/${offer.body.id}/refuse`, { proof: w })).status, 403, 'nor declined by the offerer');
  assert.equal((await post(`/api/games/${offer.body.id}/refuse`, { proof: b })).status, 200);
  const declined = await s.next();
  assert.deepEqual([declined.rematch.status, declined.rematch.reason], ['aborted', 'declined']);
  // Offered again, and accepted with the proof
  const again = await post(`/api/games/${id}/rematch`, { name: 'Ann', seat: b, color: 'w', times: TIMES });
  assert.equal(again.status, 201);
  const joined = await post(`/api/games/${again.body.id}/join`, { name: 'Bob', proof: w });
  assert.equal(joined.status, 200);
  assert.equal(joined.body.color, 'b');
  assert.equal((await get(`/api/games/${again.body.id}`, { 'X-Seat': joined.body.seat })).body.status, 'playing');
  assert.equal((await post(`/api/games/${id}/rematch`, { name: 'Ann', seat: 'not-a-seat', color: 'w', times: TIMES })).status, 403);
  s.close();
});

test('odd bodies get a clear answer, and a name split between two packets arrives whole', async () => {
  for (const body of [null, [], 5, 'x']) assert.equal((await post('/api/games', body)).status, 400, JSON.stringify(body));
  const body = Buffer.from(JSON.stringify({ name: 'Zoé Ünal', color: 'w', times: TIMES }));
  const cut = body.indexOf(0xc3) + 1;   // in the middle of the é
  const made = await new Promise((ok, fail) => {
    const req = request(`${base}/api/games`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'chess', 'CF-Connecting-IP': '10.2.0.1' } }, res => {
      let text = '';
      res.on('data', d => { text += d; });
      res.on('end', () => ok(JSON.parse(text)));
    });
    req.on('error', fail);
    req.setNoDelay(true);
    req.write(body.subarray(0, cut));
    setTimeout(() => req.end(body.subarray(cut)), 60);
  });
  assert.equal((await get(`/api/games/${made.id}`)).body.players.w.name, 'Zoé Ünal');
});

test('only so many pages may watch one game', async () => {
  const { body: g } = await post('/api/games', { name: 'Ann', color: 'w', times: TIMES });
  const most = STREAMS.game;
  STREAMS.game = 2;
  const open = [stream(g.id), stream(g.id)];
  try {
    for (const s of open) assert.equal((await s.ready).status, 200);
    assert.equal((await get(`/api/games/${g.id}/events`)).status, 503);
  } finally {
    STREAMS.game = most;
    for (const s of open) s.close();
  }
});
