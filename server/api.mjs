// The /api/ routes: every game, between people or against Stockfish (games.mjs). There are no
// accounts: each player sends the display name they chose, and a seat key (in the body, or the
// X-Seat header for GETs) says which side of a game is theirs.
//   POST /api/games    { variant, against: 'person' | 'bot' | 'local', color, times, level, evalBar, aura, name }
//                                                             -> 201 { id, seat, color }  (times: null for no clock;
//                                                                level, evalBar: against the bot; local: two
//                                                                players on one device)
//   GET  /api/games/ID                                        -> the game ("you": your side, if any)
//   GET  /api/games/ID/events                                 -> the game, then again on every change (SSE)
//   POST /api/games/ID/join { seat, name, proof }             -> { seat, color }
//   POST /api/games/ID/move { seat, move }, and /resign, /draw (offer or accept), /decline, /abort,
//        /undo (against Stockfish: take back your last move) { seat }
//   POST /api/games/ID/rematch { seat, variant, color, times, aura, name } -> 201 { id, seat, color, variant }: a new
//        game for the other player of finished game ID; they join it with /join { proof } (their seat
//        key in ID), or decline with /refuse { proof }
//   POST /api/mine     { seats: { id: seat } }                -> { games }: yours still going (to resume)
//   GET  /api/lobby, and /api/lobby/events (SSE)              -> { open }: Live games, waiting for an opponent
//   GET  /api/live                                            -> { games }: View games > Live
//   GET  /api/past?before=&limit=&variant=                    -> { games, next }: View games > Past
// Anything that changes something must be JSON with the header "X-Requested-With: chess", from this
// site's own pages (Origin), so another site can't make a visitor's browser do it.
import { HEADERS } from './headers.mjs';
import { GameError, makeGames } from './games.mjs';

const MAX_BODY = 256 * 1024;
// Live streams: how many pages may be open on one game and on the list of games, and how many bytes
// may wait for a page that has stopped reading before it's let go (EventSource reconnects)
export const STREAMS = { game: 100, lobby: 500, backlog: 1024 * 1024 };
const push = (res, text) => (res.writableLength > STREAMS.backlog ? res.destroy() : res.write(text));

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function reply(res, status, body, extra = {}) {
  res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((ok, fail) => {
    let size = 0;
    const chunks = [];   // joined before decoding: a letter like é can arrive split between two
    req.on('data', d => {
      size += d.length;
      if (size > MAX_BODY) {
        // Stop keeping it, but let the rest arrive and be thrown away, so the visitor gets the answer
        // (cutting the connection here would lose it); the reply then closes the connection
        req.removeAllListeners('data');
        req.resume();
        fail(new ApiError(413, 'That’s too much to send.'));
        return;
      }
      chunks.push(d);
    });
    req.on('end', () => {
      let data = null;
      try { data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { /* refused below */ }
      if (typeof data !== 'object' || data === null || Array.isArray(data)) return fail(new ApiError(400, 'That wasn’t valid JSON.'));
      ok(data);
    });
    req.on('error', fail);
  });
}

// Requests per visitor (by address; behind the tunnel Cloudflare passes the visitor's own), counted
// in memory over a sliding window. A restart forgets them, which is fine for this.
class Limit {
  constructor(max, minutes) { this.max = max; this.ms = minutes * 60_000; this.seen = new Map(); }
  take(key, now = Date.now()) {
    const recent = (this.seen.get(key) || []).filter(t => t > now - this.ms);
    if (recent.length >= this.max) { this.seen.set(key, recent); return false; }
    recent.push(now);
    this.seen.set(key, recent);
    if (this.seen.size > 10_000) for (const [k, v] of this.seen) if (!v.some(t => t > now - this.ms)) this.seen.delete(k);
    return true;
  }
}

export function makeApi({ db, now = () => Date.now(), startFrom = false }) {
  const limits = { games: new Limit(60, 60) };

  // Everyone with a game open gets it again, whole, whenever it changes: Server-Sent Events, a
  // response the browser keeps open (EventSource; it reconnects by itself). A comment line every
  // 25 s keeps quiet connections from being closed on the way (Cloudflare drops idle ones).
  const watchers = new Map();   // game id -> the responses watching it
  const games = db ? makeGames(db, { now, changed: id => tell(id), startFrom }) : null;
  function tell(id) {
    lobbyChanged();
    const open = watchers.get(id);
    if (!open || !open.size) return;
    let data;
    try { data = JSON.stringify(games.get(id)); } catch { return; }
    for (const res of open) push(res, `event: game\ndata: ${data}\n\n`);
  }
  const STREAM_HEAD = { ...HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' };
  function watch(req, res, id) {
    const first = JSON.stringify(games.get(id));   // a 404 here, before the stream starts, if there's no such game
    if ((watchers.get(id)?.size || 0) >= STREAMS.game) throw new ApiError(503, 'Too many people are watching this game.');
    res.writeHead(200, STREAM_HEAD);
    res.write(`retry: 3000\nevent: game\ndata: ${first}\n\n`);
    if (!watchers.has(id)) watchers.set(id, new Set());
    watchers.get(id).add(res);
    lobbyChanged();   // a waiting game's maker is here: it can be listed
    req.on('close', () => {
      const open = watchers.get(id);
      open?.delete(res);
      if (open && !open.size) watchers.delete(id);
      lobbyChanged();   // and when they've gone, it can't
    });
  }

  // Live games: the list, to everyone who has it open, again on every change, at most twice a second
  const lobbyWatchers = new Set();
  const present = id => (watchers.get(id)?.size || 0) > 0;
  let lobbyTimer = null;
  function lobbyChanged() {
    if (!lobbyWatchers.size || lobbyTimer) return;
    lobbyTimer = setTimeout(() => {
      lobbyTimer = null;
      const data = JSON.stringify(games.lobby(present));
      for (const res of lobbyWatchers) push(res, `event: lobby\ndata: ${data}\n\n`);
    }, 500);
    lobbyTimer.unref?.();
  }
  function watchLobby(req, res) {
    if (lobbyWatchers.size >= STREAMS.lobby) throw new ApiError(503, 'Too many people are looking at this list.');
    res.writeHead(200, STREAM_HEAD);
    res.write(`retry: 3000\nevent: lobby\ndata: ${JSON.stringify(games.lobby(present))}\n\n`);
    lobbyWatchers.add(res);
    req.on('close', () => lobbyWatchers.delete(res));
  }
  const beat = setInterval(() => {
    for (const res of [...[...watchers.values()].flatMap(open => [...open]), ...lobbyWatchers]) push(res, ': still here\n\n');
  }, 25_000);
  beat.unref?.();
  const who = req => req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '?';

  async function api(req, res, path, query = new URLSearchParams()) {
    try {
      if (!db) throw new ApiError(503, 'Games aren’t available on this server.');
      const changes = req.method !== 'GET' && req.method !== 'HEAD';
      if (changes) {
        if (req.headers['x-requested-with'] !== 'chess' || !/^application\/json\b/.test(req.headers['content-type'] || '')) {
          throw new ApiError(403, 'Requests must come from the chess site’s own pages.');
        }
        const origin = req.headers.origin;
        let from = null;
        try { from = origin && new URL(origin).host; } catch { /* "null" or junk: not this site */ }
        if (origin && from !== req.headers.host) throw new ApiError(403, 'Requests must come from the chess site’s own pages.');
      }

      if (path === '/api/lobby' && req.method === 'GET') return reply(res, 200, games.lobby(present));
      if (path === '/api/lobby/events' && req.method === 'GET') return watchLobby(req, res);
      if (path === '/api/live' && req.method === 'GET') return reply(res, 200, games.live());
      if (path === '/api/past' && req.method === 'GET') {
        return reply(res, 200, games.past({ before: query.get('before'), limit: query.get('limit'), variant: query.get('variant') }));
      }
      if (path === '/api/mine' && req.method === 'POST') {
        const body = await readJson(req);
        return reply(res, 200, { games: games.mine(body.seats) });
      }
      const g = path.match(/^\/api\/games(?:\/([\w-]{1,20})(?:\/(events|join|move|undo|resign|draw|decline|abort|rematch|refuse))?)?$/);
      if (g) {
        const [, id, action] = g;
        if (!id && req.method === 'POST') {
          if (!limits.games.take(who(req), now())) throw new ApiError(429, 'Too many new games from here. Try again later.');
          const body = await readJson(req);
          return reply(res, 201, games.create({
            variant: body.variant, against: body.against, color: body.color, times: body.times ?? null,
            level: body.level, evalBar: body.evalBar === true, aura: body.aura === true, name: body.name, start: body.start ?? null,
          }));
        }
        if (id && !action && req.method === 'GET') return reply(res, 200, games.get(id, req.headers['x-seat']));
        if (id && action === 'events' && req.method === 'GET') return watch(req, res, id);
        if (id && action && req.method === 'POST') {
          if (action === 'rematch' && !limits.games.take(who(req), now())) throw new ApiError(429, 'Too many new games from here. Try again later.');
          const body = await readJson(req);
          const act = { join: () => games.join(id, body.seat, body.name, body.proof), move: () => games.move(id, body.seat, body.move),
            undo: () => games.undo(id, body.seat), resign: () => games.resign(id, body.seat), draw: () => games.offerDraw(id, body.seat),
            decline: () => games.declineDraw(id, body.seat), abort: () => games.abort(id, body.seat),
            rematch: () => games.rematch(id, body.seat, { variant: body.variant, color: body.color, times: body.times ?? null, aura: body.aura === true, name: body.name }),
            refuse: () => games.refuse(id, body.proof) }[action];
          return reply(res, action === 'rematch' ? 201 : 200, act());
        }
      }
      throw new ApiError(404, 'Not found');
    } catch (e) {
      if (e instanceof ApiError || e instanceof GameError) return reply(res, e.status, { error: e.message }, e.status === 413 ? { Connection: 'close' } : {});
      console.error(e);
      return reply(res, 500, { error: 'Something went wrong on the server.' });
    }
  }
  api.games = games;
  api.stop = () => {
    clearInterval(beat); clearTimeout(lobbyTimer); games?.stop();
    for (const open of watchers.values()) for (const res of open) res.end();
    for (const res of lobbyWatchers) res.end();
    watchers.clear(); lobbyWatchers.clear();
  };
  return api;
}
