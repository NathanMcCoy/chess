// Every game on the site, between people or against Stockfish: the server keeps the game and both
// clocks, and checks every move with the variant's rules (site/js/variants), so nobody can play an
// illegal move or stop their clock. Each player has a seat key: a random token their browser keeps,
// of which the database has only a hash. Players are known by the display name they chose (any
// name, not unique: there are no accounts).
//
// Against the bot (Stockfish for chess, the site's own bot for hexagonal chess): it runs in the
// player's browser, which sends its moves too (the seat key plays both sides). There's no clock,
// and the player may take moves back.
//
// Two players on one device (local): one seat plays both sides, taking turns at the same screen. No
// clock; the last move may be taken back, and the side to move may resign.
//
// Clocks (games between people, when they have one): each side has its own time control (base and
// increment). A side's clock runs only on its turn, and no clock runs before White's first move.
// After each move the mover's time is reduced by how long they took, then their increment is added.
// Running out is a loss, checked by a timer so the flag falls even if nobody moves (simplified: FIDE
// would make it a draw when the other side couldn't possibly checkmate).
//
// How long games are kept (sweep(), hourly):
//   finished games: 90 days after they ended (View games > Past games)
//   a game nobody has played or opened for 24 hours, with no clock to end it (every Stockfish game;
//     games between people with no clock, or whose clock hasn't started): deleted, never shown as past
//   called-off games, and games still waiting for an opponent: a day
// A game is shown as being played (View games > Live) while a player has moved or had it open in the
// last 30 minutes.
import { randomBytes, createHash } from 'node:crypto';
import { variant } from '../site/js/variants/index.js';

export class GameError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const hash = token => createHash('sha256').update(token).digest('hex');
const other = c => (c === 'w' ? 'b' : 'w');
const COLOURS = ['w', 'b'];
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
export const KEEP = { finished: 90 * DAY, idle: DAY, live: 30 * MINUTE, waiting: DAY, listed: HOUR, aborted: DAY };
// Time controls, per side: 30 seconds to 3 hours, plus 0 to 3 minutes a move
const LIMITS = { minMinutes: 0.5, maxMinutes: 180, maxIncrement: 180 };
const STANDS = 1000;   // how many games' positions are kept worked out (well under 1 MB)
export const NAME = { min: 3, max: 16 };
// Each variant's bot: its name and how many levels it has (Stockfish's 1 to 10; the hex bot's 1 to 3)
export const BOTS = { chess: { name: 'Stockfish', levels: 10 }, hex: { name: 'The bot', levels: 3 } };

// A display name: 3 to 16 characters (letters of any language, numbers, spaces, punctuation), with
// spaces at the ends dropped and runs of them made one. Anyone may use any name.
export function checkName(name) {
  const clean = typeof name === 'string' ? name.normalize('NFC').replace(/\s+/g, ' ').trim() : '';
  const length = [...clean].length;
  if (length < NAME.min || length > NAME.max || /\p{C}/u.test(clean)) {
    throw new GameError(400, `Names are ${NAME.min} to ${NAME.max} characters.`);
  }
  return clean;
}

// null: no clock. Otherwise each side's { base, inc } in milliseconds.
function checkTimes(times) {
  if (times == null) return null;
  const out = {};
  for (const c of COLOURS) {
    const t = times[c];
    const minutes = Number(t && t.minutes), increment = Number(t && t.increment);
    if (!(minutes >= LIMITS.minMinutes && minutes <= LIMITS.maxMinutes) || !(increment >= 0 && increment <= LIMITS.maxIncrement)) {
      throw new GameError(400, `Time controls are ${LIMITS.minMinutes * 60} seconds to ${LIMITS.maxMinutes / 60} hours, plus 0 to ${LIMITS.maxIncrement} seconds a move.`);
    }
    out[c] = { base: Math.round(minutes * 60_000), inc: Math.round(increment * 1000) };
  }
  return out;
}

// startFrom: games may be made from a given position (the browser tests only; never on the site)
export function makeGames(db, { now = () => Date.now(), changed = () => {}, startFrom = false } = {}) {
  const timers = new Map();   // game id -> the timer that ends it when the running clock reaches 0

  const load = id => {
    const r = typeof id === 'string' && db.prepare('SELECT * FROM games WHERE id = ?').get(id);
    if (!r) throw new GameError(404, 'There’s no game with that link.');
    return { ...r, moves: JSON.parse(r.moves), result: r.result ? JSON.parse(r.result) : null };
  };
  const rules = g => variant(g.variant);
  const position = g => rules(g).replay(g.start, g.moves);
  // Where a game stands now: its position and whose turn it is. Working it out means playing the whole
  // game through (about 20 ms for 100 moves), and every list and clock asks, so the newest are kept.
  const stands = new Map();   // variant, start and moves -> { state, turn }, oldest first
  const keyOf = (g, moves) => `${g.variant}\n${g.start}\n${moves.join(' ')}`;
  function keep(g, moves, states) {
    const at = { state: states.at(-1), turn: rules(g).turn(states.at(-1)) };
    stands.set(keyOf(g, moves), at);
    if (stands.size > STANDS) stands.delete(stands.keys().next().value);
    return at;
  }
  function standing(g) {
    const key = keyOf(g, g.moves), at = stands.get(key);
    if (!at) return keep(g, g.moves, position(g).states);
    stands.delete(key);   // to the back of the queue: just used
    stands.set(key, at);
    return at;
  }
  const turnOf = g => standing(g).turn;
  const timed = g => g.w_base > 0;
  const seated = (g, c) => !!g[`${c}_seat`] || g.bot === c;
  const botName = g => BOTS[g.variant]?.name || 'The bot';

  // Time left for a side right now: its stored time, less the running turn if it's its turn
  function left(g, c, t = now()) {
    let ms = g[`${c}_left`];
    if (g.status === 'playing' && g.turn_started != null && turnOf(g) === c) ms -= t - g.turn_started;
    return Math.max(0, ms);
  }

  function save(g, fields) {
    const t = now();
    if (fields.status === 'over' && g.status !== 'over') fields.ended = t;
    Object.assign(g, fields, { updated: t });
    const cols = Object.keys(fields).concat('updated');
    const value = k => (k === 'moves' || k === 'result' ? (g[k] == null ? null : JSON.stringify(g[k])) : g[k]);
    db.prepare(`UPDATE games SET ${cols.map(k => `${k} = ?`).join(', ')} WHERE id = ?`).run(...cols.map(value), g.id);
    schedule(g);
    changed(g.id);
  }

  // The timer for the running clock: when it reaches 0, the side to move loses on time
  function schedule(g) {
    clearTimeout(timers.get(g.id));
    timers.delete(g.id);
    if (g.status !== 'playing' || g.turn_started == null) return;
    const t = setTimeout(() => { try { flag(g.id); } catch { /* the game's gone */ } }, left(g, turnOf(g)) + 20);
    t.unref?.();
    timers.set(g.id, t);
  }

  function flag(id) {
    const g = load(id);
    if (g.status !== 'playing' || g.turn_started == null) return false;
    const c = turnOf(g);
    if (left(g, c) > 0) { schedule(g); return false; }
    save(g, { status: 'over', result: { winner: other(c), reason: 'time' }, [`${c}_left`]: 0, turn_started: null, draw_offer: null });
    return true;
  }

  // Which side the caller plays, by their seat key
  function seatOf(g, seat) {
    if (typeof seat !== 'string' || !seat) return null;
    const h = hash(seat);
    for (const c of COLOURS) if (g[`${c}_seat`] === h) return c;
    return null;
  }

  function mustPlay(g, seat) {
    const c = seatOf(g, seat);
    if (!c) throw new GameError(403, 'You’re not playing in this game.');
    if (g.status !== 'playing') throw new GameError(409, 'This game isn’t being played.');
    return c;
  }

  const players = g => Object.fromEntries(COLOURS.map(c => [c, g.bot === c
    ? { name: botName(g), bot: true, level: g.level, joined: true }
    : { name: g[`${c}_name`], bot: false, joined: !!g[`${c}_seat`] }]));
  const times = g => (timed(g) ? Object.fromEntries(COLOURS.map(c => [c, { base: g[`${c}_base`], inc: g[`${c}_inc`] }])) : null);

  // What everyone may see (the players, and anyone watching): never the seat keys
  function view(g, you = null) {
    const t = now();
    const turn = turnOf(g);
    return {
      id: g.id, variant: g.variant, start: g.start, moves: g.moves, status: g.status, result: g.result,
      bot: g.bot, level: g.level,
      local: !!g.local,        // two players on one device
      evalBar: !!g.eval_bar,   // a game against the bot (or on one device): its player chose to see the evaluation bar
      aura: !!g.aura,          // great moves are animated, for everyone who sees the game (its maker's choice)
      drawOffer: g.draw_offer, turn,
      players: players(g),
      times: times(g),   // null: no clock
      clocks: timed(g) ? Object.fromEntries(COLOURS.map(c => [c, left(g, c, t)])) : null,
      running: g.status === 'playing' && g.turn_started != null ? turn : null,
      serverNow: t, created: g.created, ended: g.ended,
      you,
      rematch: rematchOf(g),
      rematchOf: g.rematch_of || null,   // on a rematch: the game it follows
      invitee: inviteeOf(g),             // on a rematch: the name of the player it's for
    };
  }

  // A game in a list (Live games, View games): who, how it stands, and the position now
  function card(g) {
    const { state, turn } = standing(g);
    return {
      id: g.id, variant: g.variant, status: g.status, result: g.result, players: players(g), times: times(g), local: !!g.local, aura: !!g.aura,
      moves: g.moves.length, turn, position: state,
      created: g.created, ended: g.ended, active: g.active,
    };
  }

  // The rematch offered from a finished game, as both players see it: the new game, who offered it
  // (their side in this game), its game and time controls, the side the other would play, and how
  // it stands: 'waiting' (to be accepted), 'playing' or 'over' (accepted), 'aborted' (declined, when
  // the reason is 'declined', or called off by the one who offered)
  function rematchOf(g) {
    if (!g.rematch) return null;
    let r;
    try { r = load(g.rematch); } catch { return null; }
    // While it waits, the one seat taken is the offerer's: the other side is the one on offer
    const offerer = COLOURS.find(c => r[`${c}_seat`]) || 'w';
    return {
      id: r.id, variant: r.variant, aura: !!r.aura, by: r.rematch_by, status: r.status, reason: r.result?.reason ?? null,
      times: times(r),
      side: r.status === 'waiting' ? other(offerer) : null,   // the side waiting for the other player
    };
  }

  // A rematch is for the other player of the game it follows: their name there
  function inviteeOf(g) {
    if (!g.rematch_of || !g.rematch_by) return null;
    try { return load(g.rematch_of)[`${other(g.rematch_by)}_name`] || null; } catch { return null; }
  }

  // Is the caller the player a rematch is waiting for: the other side of the game it follows?
  function invited(r, proof) {
    if (!r.rematch_of) return true;
    let old;
    try { old = load(r.rematch_of); } catch { return false; }
    return seatOf(old, proof) === other(r.rematch_by);
  }

  // Deleting what's no longer kept (see the top of this file)
  function sweep() {
    const t = now();
    const gone = db.prepare(`DELETE FROM games WHERE
        (status = 'over' AND ended < ?)
        OR (status = 'aborted' AND updated < ?)
        OR (status = 'waiting' AND created < ?)
        OR (status = 'playing' AND active < ? AND (bot IS NOT NULL OR local = 1 OR w_base = 0 OR turn_started IS NULL))
      RETURNING id`).all(t - KEEP.finished, t - KEEP.aborted, t - KEEP.waiting, t - KEEP.idle);
    for (const { id } of gone) { clearTimeout(timers.get(id)); timers.delete(id); }
    return gone.length;
  }
  sweep();
  const sweeper = setInterval(sweep, HOUR);
  sweeper.unref?.();

  // Games still being played when the server starts again get their timers back
  for (const r of db.prepare("SELECT id FROM games WHERE status = 'playing' AND turn_started IS NOT NULL").all()) {
    try { const g = load(r.id); if (!flag(g.id)) schedule(g); } catch { /* skip a broken one */ }
  }

  // Too idle to carry on (a day with no move and nobody there), though not swept yet
  const stale = g => g.status === 'playing' && g.active < now() - KEEP.idle && (g.bot || g.local || !timed(g) || g.turn_started == null);

  function insert(fields) {
    const cols = Object.keys(fields);
    db.prepare(`INSERT INTO games (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map(k => fields[k]));
  }

  return {
    // seat: the caller's seat key, if any. A player opening their game counts as being there.
    get(id, seat) {
      const g = load(id);
      const you = seatOf(g, seat);
      if (you && stale(g)) throw new GameError(410, 'That game was left for over a day, so it has ended.');
      if (you && g.status === 'playing') { db.prepare('UPDATE games SET active = ? WHERE id = ?').run(now(), g.id); g.active = now(); }
      return view(g, you);
    },

    // A game between people (against: 'person'): waiting for an opponent, in Live games unless it's a
    // rematch. Against the bot (against: 'bot'), or two players on one device (against: 'local'):
    // being played at once. times: null for no clock. start: see startFrom above.
    create({ variant: variantId = 'chess', against = 'person', color = 'random', times: tc = null, level = 3, evalBar = false, aura = false, name, rematchOf = null, rematchBy = null, start = null }) {
      if (variantId === 'aura') [variantId, aura] = ['chess', true];   // a page still open from when it was a mode
      const v = variant(variantId);
      if (!v) throw new GameError(400, 'That isn’t a game this site plays.');
      if (!['w', 'b', 'random'].includes(color)) throw new GameError(400, 'Choose White, Black or random.');
      if (!['person', 'bot', 'local'].includes(against)) throw new GameError(400, 'Play a person, the bot, or two players here.');
      const bot = against === 'bot', local = against === 'local';
      const lv = Number(level), most = BOTS[v.id]?.levels;
      if (bot && !most) throw new GameError(400, 'There’s no bot for this game yet.');
      if (bot && !(Number.isInteger(lv) && lv >= 1 && lv <= most)) throw new GameError(400, `${BOTS[v.id].name}’s levels are 1 to ${most}.`);
      const clock = bot || local ? null : checkTimes(tc);
      const you = checkName(name);
      let from = v.start();
      if (start != null) {
        if (!startFrom) throw new GameError(400, 'Games start from the usual position.');
        const r = typeof start === 'string' ? v.replay(start, []) : { error: true };
        if (r.error || r.result) throw new GameError(400, 'That isn’t a position to play from.');
        from = start;
      }
      const side = local ? 'w' : color === 'random' ? (randomBytes(1)[0] & 1 ? 'w' : 'b') : color;
      const id = randomBytes(9).toString('base64url');   // 12 characters: not guessable
      const seat = randomBytes(24).toString('base64url');
      const t = now();
      const ms = c => (clock ? clock[c] : { base: 0, inc: 0 });
      insert({
        id, variant: v.id, start: from, status: bot || local ? 'playing' : 'waiting',
        [`${side}_seat`]: hash(seat), [`${side}_name`]: you,
        ...(local && { b_seat: hash(seat), b_name: you, local: 1 }),
        bot: bot ? other(side) : null, level: bot ? lv : null, eval_bar: (bot || local) && evalBar ? 1 : 0, aura: aura && v.id === 'chess' ? 1 : 0,
        w_base: ms('w').base, w_inc: ms('w').inc, b_base: ms('b').base, b_inc: ms('b').inc, w_left: ms('w').base, b_left: ms('b').base,
        created: t, updated: t, active: t, rematch_of: rematchOf, rematch_by: rematchBy,
      });
      changed(id);
      return { id, seat, color: side };
    },

    // proof: for a rematch, the joiner's seat key in the game it follows (only its other player may join)
    join(id, seat, name, proof = null) {
      const g = load(id);
      const already = seatOf(g, seat);
      if (already) return { seat: null, color: already };   // you're in it already (your other tab)
      if (g.status !== 'waiting') throw new GameError(409, 'Someone has already taken the other side of this game.');
      if (!invited(g, proof)) throw new GameError(403, 'This rematch is for the other player of the last game.');
      const you = checkName(name);
      const open = COLOURS.find(c => !seated(g, c));
      const key = randomBytes(24).toString('base64url');
      save(g, { status: 'playing', [`${open}_seat`]: hash(key), [`${open}_name`]: you, active: now() });
      if (g.rematch_of) changed(g.rematch_of);   // the last game's page shows the rematch as accepted
      return { seat: key, color: open };
    },

    // A rematch, offered by a player of a finished game between people: a new game (never in Live
    // games) with the offerer seated, which only this game's other player may join. Its settings are
    // chosen afresh: game, side and both time controls.
    rematch(id, seat, { variant: variantId, color, times: tc, aura, name } = {}) {
      const g = load(id);
      const c = seatOf(g, seat);
      if (!c) throw new GameError(403, 'You’re not playing in this game.');
      if (g.bot) throw new GameError(409, `Against ${botName(g) === 'The bot' ? 'the bot' : botName(g)}, just start a new game.`);
      if (g.local) throw new GameError(409, 'On one device, just start a new game.');
      if (!['over', 'aborted'].includes(g.status)) throw new GameError(409, 'A rematch can be offered once the game is over.');
      if (!COLOURS.every(s => seated(g, s))) throw new GameError(409, 'Nobody else joined this game: there’s no one to offer a rematch to.');
      // The last offer, unless it's been deleted since (declined and unanswered ones go after a day)
      let r = null;
      if (g.rematch) try { r = load(g.rematch); } catch { /* deleted: offer afresh */ }
      if (r) {
        if (r.status === 'waiting') {
          throw new GameError(409, r.rematch_by === c ? 'You’ve offered a rematch already.' : 'They’ve offered a rematch already: accept it, or decline it first.');
        }
        if (r.status !== 'aborted') throw new GameError(409, 'The rematch has been played: offer the next one from its own page.');
      }
      const made = this.create({ variant: variantId, color, times: tc, aura, name, rematchOf: g.id, rematchBy: c });
      save(g, { rematch: made.id });   // both players' pages see the offer
      return { ...made, variant: load(made.id).variant };
    },

    // Declining a rematch offered to you (proof: your seat key in the game it follows)
    refuse(id, proof) {
      const r = load(id);
      if (!r.rematch_of || r.status !== 'waiting') throw new GameError(409, 'There’s no rematch offer to decline.');
      if (!invited(r, proof)) throw new GameError(403, 'This rematch is for the other player of the last game.');
      save(r, { status: 'aborted', result: { winner: null, reason: 'declined' }, turn_started: null, draw_offer: null });
      changed(r.rematch_of);
      return view(r, null);
    },

    // A move by the player whose turn it is; in a game against the bot, the player's browser sends
    // the bot's moves too, and on one device the seat plays both sides
    move(id, seat, move) {
      const g = load(id);
      const c = mustPlay(g, seat);
      if (stale(g)) throw new GameError(410, 'That game was left for over a day, so it has ended.');
      if (flag(id)) throw new GameError(409, 'Your time ran out.');
      const turn = turnOf(g);
      if (turn !== c && g.bot !== turn && !g.local) throw new GameError(409, 'It’s not your turn.');
      const played = rules(g).replay(g.start, [...g.moves, move]);
      if (played.error) throw new GameError(400, 'That isn’t a legal move.');
      const t = now();
      const over = played.result;
      keep(g, [...g.moves, move], played.states);
      const fields = { moves: [...g.moves, move], draw_offer: null, active: t, ...(over && { status: 'over', result: over }) };
      if (timed(g)) {
        // The mover's time: less this turn (once clocks run), plus their increment
        fields[`${c}_left`] = g.turn_started == null ? g[`${c}_left`] : g[`${c}_left`] - (t - g.turn_started) + g[`${c}_inc`];
        fields.turn_started = over ? null : t;   // after any move the other side's clock runs (White's first starts it)
      }
      save(g, fields);
      return view(g, c);
    },

    // Against the bot: back to before the player's last move. On one device: the last move.
    undo(id, seat) {
      const g = load(id);
      const c = mustPlay(g, seat);
      if (g.local) {
        if (!g.moves.length) throw new GameError(409, 'There’s no move to take back.');
        save(g, { moves: g.moves.slice(0, -1), active: now() });
        return view(g, c);
      }
      if (!g.bot) throw new GameError(409, 'Moves can only be taken back against the bot.');
      const { states } = position(g);
      let n = g.moves.length;
      while (n > 0) { n--; if (rules(g).turn(states[n]) === c) break; }
      if (n === g.moves.length) throw new GameError(409, 'There’s no move of yours to take back.');
      save(g, { moves: g.moves.slice(0, n), active: now() });
      return view(g, c);
    },

    // On one device, the side to move resigns
    resign(id, seat) {
      const g = load(id);
      let c = mustPlay(g, seat);
      if (g.local) c = turnOf(g);
      if (flag(id)) return view(load(id), c);
      const fields = { status: 'over', result: { winner: other(c), reason: 'resign' }, draw_offer: null, active: now() };
      if (g.turn_started != null) fields[`${turnOf(g)}_left`] = left(g, turnOf(g));   // the clock stops where it was
      save(g, { ...fields, turn_started: null });
      return view(g, c);
    },

    // Offering a draw; offering when the other side already has is accepting
    offerDraw(id, seat) {
      const g = load(id);
      const c = mustPlay(g, seat);
      if (g.bot) throw new GameError(409, `${botName(g)} doesn’t take draw offers.`);
      if (g.local) {   // both players are here: agreed at once
        save(g, { status: 'over', result: { winner: null, reason: 'agreement' }, draw_offer: null, active: now() });
        return view(g, c);
      }
      if (g.draw_offer === other(c)) {
        const fields = { status: 'over', result: { winner: null, reason: 'agreement' }, draw_offer: null };
        if (g.turn_started != null) fields[`${turnOf(g)}_left`] = left(g, turnOf(g));
        save(g, { ...fields, turn_started: null });
      } else if (!g.draw_offer) save(g, { draw_offer: c });
      return view(g, c);
    },

    declineDraw(id, seat) {
      const g = load(id);
      const c = mustPlay(g, seat);
      if (g.draw_offer === other(c)) save(g, { draw_offer: null });
      return view(g, c);
    },

    // Calling it off: a game nobody has joined, one where both sides haven't moved yet, or (leaving
    // it) a game against the bot or on one device at any point. It isn't kept.
    abort(id, seat) {
      const g = load(id);
      const c = seatOf(g, seat);
      if (!c) throw new GameError(403, 'You’re not playing in this game.');
      if (!(g.status === 'waiting' || (g.status === 'playing' && (g.bot || g.local || g.moves.length < 2)))) {
        throw new GameError(409, 'A game can only be called off before both sides have moved.');
      }
      save(g, { status: 'aborted', result: { winner: null, reason: 'aborted' }, turn_started: null, draw_offer: null });
      if (g.rematch_of) changed(g.rematch_of);   // a rematch offer called off: the last game's page shows it
      return view(g, c);
    },

    // The games of yours still going, for "Resume your game?": seats is { id: seat key } from the
    // browser. Newest first. Only games with a move played: one with none (still waiting for an
    // opponent, or just started) is nothing to come back to.
    mine(seats) {
      if (!seats || typeof seats !== 'object') return [];
      const out = [];
      for (const [id, seat] of Object.entries(seats).slice(-50)) {
        let g;
        try { g = load(id); } catch { continue; }
        const you = seatOf(g, seat);
        if (!you || g.status !== 'playing' || !g.moves.length || stale(g)) continue;
        out.push({ ...card(g), you });
      }
      return out.sort((a, b) => b.active - a.active);
    },

    // Live games: games waiting for an opponent, for anyone to join (rematches are for one player
    // only, so never). A waiting game shows only while its maker's page is still open (present(id):
    // the server knows, as that page holds the game's live stream), so nobody joins a game whose
    // maker has gone; and only for an hour.
    lobby(present = () => true) {
      const t = now();
      const open = db.prepare("SELECT * FROM games WHERE status = 'waiting' AND rematch_of IS NULL AND created > ? ORDER BY created DESC LIMIT 100")
        .all(t - KEEP.listed).filter(g => present(g.id)).slice(0, 50).map(r => {
          const g = load(r.id);
          const maker = g.w_seat ? 'w' : 'b';
          return { id: g.id, variant: g.variant, aura: !!g.aura, by: g[`${maker}_name`], side: other(maker), times: times(g), created: g.created };
        });
      return { open, serverNow: t };
    },

    // View games > Live: every game being played, with its position now
    live() {
      const t = now();
      const rows = db.prepare("SELECT id FROM games WHERE status = 'playing' AND active > ? ORDER BY active DESC LIMIT 60").all(t - KEEP.live);
      return { games: rows.map(r => card(load(r.id))), serverNow: t };
    },

    // View games > Past: finished games, newest first, a page at a time. before: the `next` of the
    // page before ("ended:id"), to carry on from.
    past({ before = null, limit = 24, variant: v = null } = {}) {
      const n = Math.min(60, Math.max(1, Number(limit) || 24));
      let end = Infinity, id = '';
      if (typeof before === 'string' && /^\d+:[\w-]{1,20}$/.test(before)) [end, id] = [Number(before.split(':')[0]), before.split(':')[1]];
      const rows = db.prepare(`SELECT id, ended FROM games WHERE status = 'over' AND (ended < ? OR (ended = ? AND id < ?))
          ${v ? 'AND variant = ?' : ''} ORDER BY ended DESC, id DESC LIMIT ?`)
        .all(end === Infinity ? Number.MAX_SAFE_INTEGER : end, end === Infinity ? -1 : end, id, ...(v ? [v] : []), n + 1);
      const more = rows.length > n;
      const page = rows.slice(0, n);
      return { games: page.map(r => card(load(r.id))), next: more ? `${page.at(-1).ended}:${page.at(-1).id}` : null };
    },

    flag,
    sweep,
    stop() { for (const t of timers.values()) clearTimeout(t); timers.clear(); clearInterval(sweeper); },
  };
}
