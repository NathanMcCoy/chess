// The chess page, for every game mode (square chess at /, hexagonal at /hex): four
// places to go (New game, Live games, Past games, and the game mode), and the game itself. Every
// game is kept by the server (online.js talks to it): against a person, against the bot, or two
// players on one device. The bot (Stockfish for chess, the site's own for hex) runs in this browser
// and its moves are sent like the player's, so anyone can watch, and a closed tab can carry on.
// modes.js has each mode's rules, board and bot; this file talks to all of them the same way.
//
// Where you are is in the address: / (home), /#new, /#live, /#past, and /?g=<id> for a game (being
// played, watched, or finished and reviewed); the same under /hex for hexagonal chess.
import { Chess } from '../vendor/chess.js';
import { RATING, RATINGS, rate, accuracy, whiteChance, evalText } from './review.js';
import {
  getGame, joinGame, act, follow, clockText, timeText, bothTimes, createGame, gamePath, modePath, rematchButtons,
  followLobby, myGames, liveGames, pastGames, allSeats, seatFor,
} from './online.js';
import { nameChip, ensureName, currentName, onName } from './name.js';
import { thumb } from './boards/thumb.js';
import { MODES, modeOf, boardFor, fromTo, VALUE } from './modes.js';
import { play, heard, volume, setVolume, audio, hold, music, onCutOff } from './sound.js';
import { judge, rare, readBook, readOpenings, checkers, hype, peaks, small } from './aura.js';
import { lookOf } from './boards/aurasigns.js';
import { listen, monoOf, paceFor, suited, SIZES } from './beats.js';
import { auraFx } from './boards/aurafx.js';
import { auraFilm } from './boards/aurafilm.js';
import { flyToTray, ring, confetti } from './tablefx.js';

const $ = id => document.getElementById(id);
const COLOR_NAME = { w: 'White', b: 'Black' };
const PIECE = { P: 'pawn', N: 'knight', B: 'bishop', R: 'rook', Q: 'queen', K: 'king' };   // the pictures' names (css/pieces.css)
const pieceEl = (type, side) => { const p = document.createElement('piece'); p.className = `${PIECE[type]} ${side === 'w' ? 'white' : 'black'}`; return p; };
const MIN_THINK_MS = 350;   // even an instant reply waits this long, so you see your own move land
const REVIEWS = 'chess.reviews.v1';   // game id -> its analysis, kept in this browser (the newest 30)
const PREFS = 'chess.prefs.v1';       // the New game choices, and the watching switches
const otherSide = c => (c === 'w' ? 'b' : 'w');
const capital = t => t[0].toUpperCase() + t.slice(1);
const frac = p => ({ 0: '0', 0.25: '¼', 0.5: '½', 0.75: '¾', 1: '1' })[p] ?? String(p);
const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private browsing: forgotten on reload */ } },
};
let prefs = store.get(PREFS, {});
const savePrefs = () => store.set(PREFS, prefs);

// --- The mode, and the game on screen ------------------------------------------------------------
let mode = MODES.chess;     // modes.js: rules, board, bot
let board = null;           // the mode's board
let rules = mode.rules;
let cur = null;             // the game open: { id, you ('w' | 'b' | null: watching), view (the server's), at, stop, problem }
let start = rules.start();  // its starting position
let moves = [];             // its moves, as played so far
let view = null;            // how many moves are shown while looking back; null = the latest
let orientation = 'w';      // who's at the bottom
let result = null;          // { score, shown, winner, points, reason, text } once the game is over
let busy = false;           // the bot is thinking of its move
let request = 0;            // numbers each request, so an answer that arrives too late is ignored
let engineError = null;
let cardClosed = false;     // the result card was closed with "View the board"
let review = null;          // { key, positions: [{ score, best, turn, legal }] }: the finished game analysed
let reviewing = false;      // the review is on screen
let explore = null;         // in the review, a line you're trying: { from: ply, moves: [move], at }
let analysing = 0;          // numbers each analysis run, so leaving the review stops it
let reviewError = null;
let lineRequest = 0;
let lineState = { key: null, lines: [], depth: 0 };
let notice = null;          // a one-off message for the status line
let pending = 0;            // your moves sent and not answered yet
let outbox = Promise.resolve();
let clockTimer = null, presenceTimer = null;

// Each board's engines, made when first needed: the bot you play, the review's, the top lines', the
// bar's, aura effects'
const engines = {};
function engineFor(job) {
  const all = (engines[mode.boardId] ||= {});
  if (!all[job]) {
    all[job] = mode.engine();
    if (job === 'player') all[job].ready.catch(e => { engineError = e.message || String(e); if (cur) render(); });
  }
  return all[job];
}
const stopEngines = (...jobs) => { for (const j of jobs) engines[mode.boardId]?.[j]?.stop(); };

// Plays a game through the rules, remembering the last few (render asks again and again)
const replays = new Map();
function replay(from, list) {
  const key = `${from}|${list.join(' ')}`;
  let r = replays.get(key);
  if (!r) {
    r = rules.replay(from, list);
    if (r.error) r = rules.replay(from, []);   // can't happen: the server checks every move
    replays.set(key, r);
    if (replays.size > 40) replays.delete(replays.keys().next().value);
  }
  return r;
}
const played = () => replay(start, moves);
const gameKey = () => `${start}|${moves.join(' ')}`;
const latest = () => played().states.at(-1);
// Which side played move i (0 is the first)
const plySide = i => ((i % 2 === 0) === (rules.turn(start) === 'w') ? 'w' : 'b');
const moveNumber = i => Math.floor((i + (rules.turn(start) === 'b' ? 1 : 0)) / 2) + mode.firstNumber(start);
function destsOf(state) {
  const dests = {};
  for (const m of rules.legal(state)) {
    const [from, to] = fromTo(m);
    (dests[from] ||= []).includes(to) || dests[from].push(to);
  }
  return dests;
}

const isBot = () => !!cur?.view.bot;
const isLocal = () => !!cur?.view.local;
const playing = () => !!cur && cur.view.status === 'playing';
const level = () => cur?.view.level || mode.defaultLevel;
const botRef = () => mode.botRef;

// Who a side is: the name they chose ("(you)" after yours), the bot and its level, or on one device just the colour
function sideName(c, short = false) {
  if (!cur) return COLOR_NAME[c];
  const p = cur.view.players[c];
  if (p.bot) return short ? mode.botName : `${mode.botName} · ${mode.levelText(p.level)}`;
  if (isLocal()) return cur.you || short ? COLOR_NAME[c] : `${COLOR_NAME[c]} (${p.name || 'Guest'})`;
  if (!p.joined) return cur.you ? 'Waiting for an opponent…' : `Waiting (${COLOR_NAME[c]})`;
  const name = p.name || 'Guest';
  return c === cur.you && !short ? `${name} (you)` : name;
}
const possessive = c => (c === cur?.you && !isLocal() ? 'Your' : `${sideName(c, true)}’s`);
// The other player, by name (a rematch not yet accepted: the player it's for)
const them = () => {
  if (!cur || !cur.you) return 'They';
  const p = cur.view.players[otherSide(cur.you)];
  return !p.joined && !p.bot ? cur.view.invitee || 'your opponent' : sideName(otherSide(cur.you), true);
};

// The position the board shows: the game's, or (in the review) a line you're trying
function shown() {
  const r = played(), n = moves.length;
  const ply = view === null ? n : view;
  if (explore) {
    const line = [...moves.slice(0, explore.from), ...explore.moves.slice(0, explore.at)];
    const lr = replay(start, line);
    const state = lr.states.at(-1);
    return { n, ply, live: false, state, last: explore.at ? fromTo(explore.moves[explore.at - 1]) : null, exploring: true,
      pos: { start, moves: line, state }, played: lr, over: !rules.legal(state).length || !!lr.result };
  }
  const state = r.states[ply];
  return { n, ply, live: ply === n, state, last: ply ? fromTo(moves[ply - 1]) : null, exploring: false,
    pos: { start, moves: moves.slice(0, ply), state }, played: r, over: !rules.legal(state).length || (ply === n && !!r.result) };
}

function render() {
  if (!cur) return;
  const s = shown();
  const turn = rules.turn(s.state);
  const mine = isLocal() ? turn : cur.you;   // on one device, whoever's turn it is
  const yourGame = s.live && !result && !(engineError && isBot()) && !!cur.you && playing() && !reviewing;
  const yourTurn = yourGame && !busy && turn === mine && pending === 0;
  if (!yourGame) board.cancelPremove();
  // On one device, if you like, the board turns to whoever's move it is
  if (isLocal() && prefs.autoTurn && s.live && !reviewing) orientation = turn;
  // In the review, either side's pieces move (trying a line); otherwise only yours, in play
  const free = reviewing && !s.over;
  board.set({
    state: s.state,
    orientation,
    last: s.last,
    check: mode.checkCell(s.state),
    color: free ? turn : yourGame ? mine : undefined,
    dests: free || yourTurn ? destsOf(s.state) : {},
  });
  if (auraOn()) auraWatch(s);
  const stepped = !replaying.on && sounds(s);   // (the replay puts them on the beat itself)
  renderMoves(s);
  renderStatus(s);
  renderCard(s.live);
  renderPlayers(s);
  if (stepped && !auraOn()) captureFx(s);   // (aura effects have their own, and move the camera)
  renderReview(s);
  renderWatching(s);
  $('first').disabled = $('prev').disabled = s.ply === 0 && !explore;
  $('next').disabled = $('last').disabled = s.live || (explore && explore.at === explore.moves.length);
  // The buttons under the moves: what makes sense for this game, now
  const over = !!result;
  const yours = !!cur.you && playing();
  $('review-game').hidden = !over || reviewing || !moves.length;
  $('undo').hidden = !((isBot() || isLocal()) && yours);
  $('undo').disabled = (isLocal() ? !moves.length : !moves.some((_, i) => plySide(i) === cur.you)) || pending > 0;
  $('resign').hidden = !yours;
  $('resign').disabled = isBot() || isLocal() ? moves.length === 0 : false;
  $('download').hidden = !mode.pgn;
  $('download').disabled = moves.length === 0;
  $('auto-turn-row').hidden = !(isLocal() && cur.you) || reviewing;
  $('auto-turn').checked = !!prefs.autoTurn;
  $('aura-replay-row').hidden = !(mode.square && over && moves.length && songs?.length);
  if (mode.square && over && !songs) findSongs();
  if ($('aura-replay-row').hidden) $('aura-song').hidden = true;
  rematch.render();
  renderOnline();
  renderClocks();
  // Once everything in the panel is shown or hidden (the buttons above the list change its height)
  keepCurrentInView();
  // Your turn has come: play the waiting premove, if it's legal now (chessground drops it if not,
  // and calls onBoardMove a moment later if it is)
  if (yourTurn) board.playPremove();
}

// The sounds: a move that has just appeared on the board (one more than last time, in the same game:
// played, arrived, or stepped forward to), someone joining your game, and the game ending while you
// watched. Opening a game, jumping, or going back makes none. True for a move just made.
let lastHeard = null;
function sounds(s) {
  const now = { id: cur.id, line: s.pos.moves.join(' '), n: s.pos.moves.length, over: !!result, status: cur.view.status };
  const was = lastHeard;
  lastHeard = now;
  if (!was || was.id !== now.id) return false;
  const stepped = now.n === was.n + 1 && now.line.startsWith(was.line);
  if (stepped) play(moveSound(s.pos.moves));
  else if (was.status === 'waiting' && now.status === 'playing') play('start');
  if (result && !was.over && s.live && result.score !== '*') {
    const you = isLocal() ? null : cur.you;
    const wait = aura.mating ? 3.8 : 0.25;   // aura effects: after the mate's animation
    play(!you || !result.winner ? 'end' : result.winner === you ? 'win' : 'lose', wait);
    if (you && result.winner === you) setTimeout(() => { if (cur?.id === now.id && result) confetti(); }, wait * 1000);
  }
  return stepped;
}
// A capture, just made: the piece flies from its square to the taker's tray (renderPlayers has just
// put it there). Wherever it stood: a pawn taken in passing isn't on the square moved to.
function captureFx(s) {
  const states = s.played.states, n = s.pos.moves.length;
  const before = mode.where(states[n - 1]), after = mode.where(states[n]), to = fromTo(s.pos.moves[n - 1])[1];
  const mover = plySide(n - 1), theirs = p => p && (p === p.toUpperCase() ? 'w' : 'b') !== mover;
  const square = theirs(before[to]) ? to : Object.keys(before).find(c => theirs(before[c]) && !after[c]);
  if (!square) return;
  const type = before[square].toUpperCase(), from = board.spot(square);
  const tray = $(mover === orientation ? 'bottom-player' : 'top-player').querySelector('.taken');
  ring(from);
  flyToTray(from, [...tray.querySelectorAll(`.${PIECE[type]}`)].at(-1), `${PIECE[type]} ${mover === 'w' ? 'black' : 'white'}`);
}
function moveSound(line) {
  const r = replay(start, line);
  const before = r.states.at(-2), after = r.states.at(-1), m = line.at(-1);
  if (mode.inCheck(after)) return 'check';
  if (/[qrbn]$/.test(m)) return 'promote';
  if (mode.pieces(after).length < mode.pieces(before).length) return 'capture';
  if (mode.square && /^e1[gc]1$|^e8[gc]8$/.test(m) && new Chess(before).get(m.slice(0, 2))?.type === 'k') return 'castle';
  return 'move';
}
globalThis.chessSounds = heard;   // for the tests

// Aura effects, in a game made with them: a really good or cool move, just played (or stepped
// forward to), is animated. An engine
// of its own looks at each position as it comes up, while the player thinks, so by the time a move is
// made only the position after it is left to look at.
const AURA_LATE_MS = 3000;   // a verdict slower than this comes too late to be about the move
const fx = auraFx($('aura-stage'));
const aura = { run: 0, key: null, seen: null, over: Promise.resolve(), mating: false, shown: [] };
globalThis.chessAura = aura.shown;   // for the tests: the kinds shown so far
const looks = new Map();   // position -> a promise of its best two lines (null: couldn't say)
function auraLook(pos) {
  if (settled(pos)) return Promise.resolve([{ score: settled(pos) }]);
  if (!looks.has(pos.state)) {
    looks.set(pos.state, engineFor('aura').glance(pos).catch(() => { looks.delete(pos.state); return null; }));
    if (looks.size > 400) looks.delete(looks.keys().next().value);
  }
  return looks.get(pos.state);
}
// The opening book, fetched the first time it's needed (without it, no book moves)
let bookLoad = null;
const auraBook = () => (bookLoad ||= fetch('/data/book.json').then(r => r.json()).then(readBook).catch(() => { bookLoad = null; return () => false; }));
// Chosen when the game is made, and then the same for everyone who sees it (user, Dec 2026)
const auraOn = () => !!mode.square && (!!cur?.view.aura || replaying.on);
function auraStop() {
  aura.run++;
  aura.key = aura.seen = null;
  aura.mating = false;
  fx.stop();
}
function auraWatch(s) {
  const key = explore ? null : `${cur.id}|${s.pos.moves.join(' ')}`, was = aura.seen, facing = orientation;
  if (key === aura.key) { if (aura.facing !== facing) fx.stop(); aura.facing = facing; return; }
  auraStop();
  aura.facing = facing;
  aura.key = key;
  if (!key) return;
  const line = s.pos.moves;
  aura.seen = { id: cur.id, n: line.length, line: line.join(' ') };
  if (was && was.id === cur.id && line.length === was.n + 1 && aura.seen.line.startsWith(was.line)) aura.over = auraMove(s);
  else if (s.live && playing()) auraLook(s.pos);
}
// The verdict on the last move of a line (states: every position on the way), or null; undefined if it
// couldn't be told in time. turn: how many moves that side had made, so its looks take turns; streak: how many of its
// moves running have given check
async function auraVerdict(line, states, late = null) {
  const n = line.length, state = states[n];
  const move = { fen: states[n - 1], uci: line[n - 1], prev: line[n - 2] || null };
  const dress = what => {
    if (!what) return null;
    let streak = 0;
    while (n - 2 * streak > 0 && mode.inCheck(states[n - 2 * streak])) streak++;
    const seed = [...cur.id].reduce((a, c) => a + c.charCodeAt(0), 0);   // games start from different looks
    what = rare(what, line, states);
    return { ...what, turn: seed + (n >> 1) + (n % 2) * 2, streak: what.style === 'mate' ? 1 : streak };
  };
  const sure = judge(move);   // checkmate and en passant need no look from Stockfish
  if (sure) return dress(sure);
  const looked = Promise.all([auraLook({ start, moves: line.slice(0, -1), state: move.fen }), auraLook({ start, moves: line, state })]);
  const book = await auraBook();
  const [before, after] = (await (late ? Promise.race([looked, late]) : looked)) || [];
  if (!cur || !before || !after?.[0]) return undefined;
  return dress(judge({ ...move, before, after: after[0].score, inBook: start === rules.start() && book(state) }));
}
// Never the look the last big move had, whoever made it: the next one along instead
function auraFresh(what, line) {
  if (!cur || !what || small(what) || what.end) return what;
  const was = aura.last, key = `${cur.id}|${line.length}`;
  const name = lookOf(what).name;
  if (was && was.key !== key && was.name === name) what = { ...what, turn: what.turn + 1 };
  aura.last = { key, name: lookOf(what).name };
  return what;
}
// Its sound: the size's, then its own look's
function auraSound(what, delay = 0) {
  play(`aura-${what.style}`, delay);
  if (small(what)) return;
  const { sign: own } = lookOf(what);
  play(`aura-${what.end || own || what.kind}`, delay + (own && what.style === 'gold' ? 0.45 : 0));
}
async function auraMove(s) {
  const mine = aura.run, began = performance.now(), { moves: line, state } = s.pos, states = s.played.states;
  const still = () => mine === aura.run;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const cue = replaying.cue;   // in a replay: judged already, to be shown at once, in time
  replaying.cue = null;
  try {
    aura.mating = mode.inCheck(state) && !rules.legal(state).length;
    if (!cue && !aura.mating && !s.live) await wait(150);   // stepping through quickly: only where you stop is looked at
    if (!still()) return;
    if (replaying.paused && !cue) return;   // looking about while it's paused
    let what = cue ? cue.what : auraFresh(await auraVerdict(line, states, wait(AURA_LATE_MS)), line);
    if (!what || !still()) return;
    if (!cue && what.kind !== 'mate') await wait(170 - (performance.now() - began));   // the piece lands first (on a mate, the animation brings it)
    if (!still()) return;
    // The camera stays put while you're holding a piece, or short of time
    const clocks = cur.view.clocks, low = !!cur.you && !!clocks && s.live && playing() && clocks[cur.you] - (cur.view.running === cur.you ? performance.now() - cur.at : 0) < 20_000;
    if (what.plain && (low || auraHeld || matchMedia('(prefers-reduced-motion: reduce)').matches)) what = { ...what.plain, turn: what.turn, streak: what.streak };   // nothing that covers the board then
    aura.shown.push(what.kind);
    if (!cue) auraSound(what);
    const over = fx.play(what, { orientation, camera: !low && !auraHeld, rate: cue?.rate, rest: cue && !small(what) ? film.hand(cue.move) : null,
      power: !cue ? 1 : small(what) ? 0.5 : Math.min(1.7, 0.4 + 0.8 * cue.move.hype + 0.6 * cue.move.drop) });
    await (small(what) ? wait(450) : over);   // the bot needn't wait out a small one
  } catch { /* an animation is never worth an error */ } finally {
    if (still() && aura.mating) { aura.mating = false; if (cur) render(); }
  }
}

// The aura replay: a finished game (any, not only one made with aura effects) played through to a song, at the
// song's speed: its beat is found, and each move lands on one (beats.js). The songs are the files in the server's
// songs folder (server/songs.mjs); with none there, there's no replay.
let songs = null;   // [{ file, title, and maybe artist, url, license, licenseUrl }], once asked for
const lastSongs = [];   // the latest few played here
const heardSongs = new Map();   // file -> a promise of { buffer, song, pace }
async function findSongs() {
  songs = [];
  if (!globalThis.OfflineAudioContext) return;   // a browser that can't hear them
  try { songs = (await (await fetch('/api/songs')).json()).songs || []; } catch { /* no replay, then */ }
  if (songs.length && cur) render();
}
function hearSong({ file }) {
  if (!heardSongs.has(file)) {
    heardSongs.set(file, (async () => {
      const r = await fetch(`/songs/${encodeURIComponent(file)}`);
      if (!r.ok) throw new Error('That song isn’t there any more.');
      // (decoding needs no permission to play sound, this way)
      const buffer = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(await r.arrayBuffer());
      const mono = monoOf(buffer), song = listen(mono, buffer.sampleRate);
      let sum = 0;
      for (let i = 0; i < mono.length; i += 16) sum += mono[i] ** 2;
      return { buffer, song, pace: paceFor(song), gain: Math.min(1, 0.17 / Math.sqrt((sum * 16) / mono.length || 1)) };   // every song about as loud
    })().catch(e => { heardSongs.delete(file); throw e; }));
  }
  return heardSongs.get(file);
}
// How fast each size of animation goes, for its blows to land on beats: the seconds they come at in it
// (boards/aurafx.js), over the beats they should take
const rateFor = (size, beat) => ({ small: Math.max(1, 0.8 / beat), blue: 1.5 / (beat * 1.95), gold: 0.725 / beat, mate: 2.65 / (4 * beat) })[size] || 1;
const replaying = { on: false, run: 0, cue: null, player: null, paused: null, stood: 0, log: [] };
const film = auraFilm($('aura-stage'), { measure: () => board.measure?.() });
globalThis.chessFilm = film;   // for the tests
globalThis.chessReplay = replaying.log;   // for the tests: each move, its beat, when, and how late it was shown (ms)
const replayText = text => { $('aura-replay-row').querySelector('span').textContent = text || 'Aura replay: watch the game to music'; };
// The song for a game (its moves' sizes and hype): any whose drops all fall on good moves, the best
// of them on one (or the three that come nearest), but not one of the last few played
function pickSong(list) {
  const ranked = suited(songs, list), good = ranked.length ? ranked.filter((r, i) => i < 3 || r.fits).map(r => r.song) : songs;
  const fresh = good.filter(s => !lastSongs.includes(s)), from = fresh.length ? fresh : good, song = from[Math.floor(Math.random() * from.length)];
  lastSongs.push(song);
  if (lastSongs.length > 3) lastSongs.shift();
  return song;
}
// The song and who made it, which most of their licences ask for: it stays up until you leave the game
function creditSong({ title, artist, url, license, licenseUrl }) {
  const link = (text, to) => {
    if (!/^https:\/\//.test(to || '')) return text;
    const a = document.createElement('a');
    Object.assign(a, { href: to, target: '_blank', rel: 'noopener', textContent: text });
    return a;
  };
  $('aura-song').replaceChildren('Song: ', link(title, url), ...(artist ? [` by ${artist}`] : []), ...(license ? [' (', link(license, licenseUrl), ')'] : []));
  $('aura-song').hidden = false;
}
let namesLoad = null;
const openingNames = () => (namesLoad ||= fetch('/data/openings.json').then(r => r.json()).then(readOpenings).catch(() => { namesLoad = null; return () => null; }));
// A move, as the film needs it: what moves where, what it takes (and on which square), and any check it gives
function filmMove(line, states, n) {
  const [from, to] = fromTo(line[n - 1]), before = new Chess(states[n - 1]), { type: piece, color } = before.get(from);
  const passant = piece === 'p' && from[0] !== to[0] && !before.get(to);
  const check = mode.inCheck(states[n]) ? checkers(states[n]) : [];
  const king = check.length ? new Chess(states[n]).board().flat().find(p => p?.type === 'k' && p.color !== color).square : null;
  const there = before.get(to), taken = passant ? 'p' : there && there.color !== color ? there.type : null;
  return { from, to, piece, color, taken, takes: taken && (passant ? to[0] + from[1] : to), promotes: /[qrbn]$/.test(line[n - 1]), check, king, ply: n, all: line.length };
}
async function startReplay() {
  if (!mode.square || !result || !moves.length || replaying.on || !songs?.length) return;
  const mine = ++replaying.run, still = () => mine === replaying.run;
  const wait = ms => new Promise(r => setTimeout(r, Math.max(0, ms)));
  replaying.on = true;
  replaying.log.length = 0;
  cardClosed = true;
  explore = null;
  if (view === null) view = 0;
  render();
  replayText('Aura replay: getting ready…');
  const naming = openingNames();
  music(true);
  const sound = audio();   // now, while the press that asked for it still counts
  // Stockfish looks at the whole game, if it can within a few seconds: knowing where the great moves are lets them
  // have the best of the song. (Any it hasn't reached by then, it looks at while the replay goes.)
  const { states } = played(), line = [...moves], verdicts = new Map(), first = shownPly();
  (async () => {
    for (let n = first + 1; n <= line.length && still(); n++) verdicts.set(n, await auraVerdict(line.slice(0, n), states.slice(0, n + 1)).catch(() => undefined));
  })();
  // The song is chosen for the game, so Stockfish goes first
  const begun = performance.now();
  while (still() && verdicts.size < line.length - first && performance.now() - begun < 9000) await wait(40);
  if (!still()) return;
  const sizeOf = n => { const what = verdicts.get(n); return !what ? 'none' : small(what) ? 'small' : what.style; };
  const facts = line.map((_, i) => filmMove(line, states, i + 1));
  const listNow = () => { const all = peaks(facts.map((m, i) => hype({ what: verdicts.get(i + 1), takes: m.taken, check: m.check.length > 0 }))); return all.map((h, i) => ({ size: sizeOf(i + 1), hype: h })); };
  let track, list = listNow();
  const chosen = pickSong(list.slice(first));
  try { track = await hearSong(chosen); } catch (e) {
    if (still()) { stopReplay(); replayText(`Aura replay: that song wouldn’t play (${e.message || e})`); }
    return;
  }
  if (sound && sound.ctx.state !== 'running') await Promise.race([sound.ctx.resume().catch(() => {}), wait(400)]);
  if (!still()) return;
  replayText();
  creditSong(chosen);
  const { song, pace } = track;
  // Each move's beat, all planned together; planned again if you step elsewhere, or Stockfish catches up
  let known = verdicts.size, plan = { ...pace.plan(list.slice(first)), first };
  const { from } = plan;
  // The time is the audio clock's, so moves and music can't drift apart; without sound, the page's own
  const heard = sound?.ctx.state === 'running' ? sound.ctx : null;
  replaying.stood = 0;   // seconds spent paused, for the page's own (the audio clock stops by itself)
  const clock = heard ? () => heard.currentTime : () => (replaying.paused?.at ?? performance.now() / 1000) - replaying.stood;
  const zero = clock() + 0.15 - pace.at(from), at = beat => zero + pace.at(beat), late = heard?.outputLatency || 0;   // (wireless headphones play late)
  if (heard) {
    const player = heard.createBufferSource(), volume = heard.createGain();
    player.buffer = track.buffer;
    player.loop = true;
    [player.loopStart, player.loopEnd] = song.loop.map(b => song.times[b]);
    volume.gain.setValueAtTime(from ? 0 : track.gain, at(from));
    volume.gain.linearRampToValueAtTime(track.gain, at(from) + 0.5);
    player.connect(volume).connect(sound.out);
    player.start(at(from), pace.at(from));
    replaying.player = { player, volume, ctx: heard };
  }
  // Until a time on that clock, however long it's paused on the way
  const until = async time => {
    while (still()) {
      if (replaying.paused) { await replaying.paused.over; continue; }
      const left = time - clock();
      if (left <= 0) return;
      await wait(left * 1000);
    }
  };
  // Which beat of the song is sounding now, for the film to move with
  let count = from;
  const beatNow = () => {
    const time = clock() - late;
    while (at(count + 1) <= time) count++;
    return { n: count, phase: Math.min(1, Math.max(0, (time - at(count)) / (at(count + 1) - at(count)))), heat: pace.heat(count), drop: pace.isDrop(count) };
  };
  film.start({ orientation, seed: [...cur.id].reduce((a, c) => a + c.charCodeAt(0), 0) + Math.floor(Math.random() * 5), beat: beatNow });
  $('aura-pause').hidden = false;
  $('aura-pause').textContent = 'Pause';
  // The opening's name goes up at the last position that has one
  const nameOf = await Promise.race([naming, wait(500).then(() => () => null)]), named = states.map(fen => nameOf(fen)).reduce((last, name, n) => (name && n ? { name, n } : last), null);
  if (!still()) return;
  let beat = plan.on[0], blow = beat;
  while (still()) {
    // Shortly before: what's next, and which beat it's for, so its sounds can be ready
    await until(at(beat) - 0.4);
    if (!still()) return;
    const ply = shownPly();
    if (ply >= line.length) break;
    const what = auraFresh(verdicts.get(ply + 1) || null, line.slice(0, ply + 1)), size = sizeOf(ply + 1);
    if (verdicts.size !== known || plan.on[ply - plan.first] === undefined || plan.on[ply - plan.first] < beat) { known = verdicts.size; list = listNow(); plan = { ...pace.plan(list.slice(ply), beat), first: ply }; }
    const on = plan.on[ply - plan.first], lead = Math.max(0, at(on) - clock());
    blow = on + (SIZES[size].blow ?? 0);
    const move = { ...facts[ply], size, hype: list[ply].hype, drop: pace.hit(blow) }, big = size === 'gold' || size === 'mate';
    move.glow = what && !small(what) && size !== 'mate' ? lookOf(what).hot || (size === 'gold' ? '255,190,70' : '110,205,255') : null;
    if (big && lead > 0.5) film.act(move, at(on) + late - clock());   // a great one is wound up for as long as there is
    await until(at(on) - 0.4);
    if (!still()) return;
    if (!(big && lead > 0.5) && shownPly() === ply) film.act(move, Math.max(0.05, at(on) + late - clock()));
    const due = b => Math.max(0, at(b) - clock());
    if (shownPly() === ply) {
      play(moveSound(line.slice(0, ply + 1)), due(on));
      if (size === 'gold' || size === 'mate') { play('aura-blow', due(on + 1)); play(size === 'mate' ? 'aura-last' : 'aura-blow', due(on + (size === 'mate' ? 4 : 2))); }
    }
    await until(at(on) + late);
    if (!still()) return;
    if (shownPly() !== ply || explore) { film.cut(); beat = on + 1; plan = { on: [], first: 0 }; continue; }   // you've stepped somewhere else: on from there
    replaying.cue = { what, rate: rateFor(size, song.beat), move };
    replaying.log.push({ ply: ply + 1, beat: on, blow, at: +(at(on) - zero).toFixed(3), late: Math.round((clock() - at(on) - late) * 1000), size, kind: what?.kind || null, hype: +move.hype.toFixed(2), drop: pace.isDrop(blow) });
    film.land(move);
    show(ply + 1);
    replaying.cue = null;
    if (named?.n === ply + 1 && ['none', 'small'].includes(size)) { const [first, ...rest] = named.name.split(': '); film.title(first, rest.join(': '), Math.min(4.2, Math.max(2.4, song.beat * 4))); }
    beat = on + SIZES[size].beats;
  }
  if (!still()) return;
  // And how it ended
  await until(at(beat) - (sizeOf(line.length) === 'mate' ? 0.3 : 0));
  if (!still()) return;
  film.title(result.reason === 'checkmate' ? 'Checkmate' : result.winner ? `${COLOR_NAME[result.winner]} wins` : 'Draw', result.reason === 'checkmate' ? `${COLOR_NAME[result.winner]} wins` : (REASONS[result.reason] || '').replace(/[.:].*$/, ''), 30);
  await until(at(beat + 4));
  if (still()) stopReplay(2.5);
}
// Everything holds where it is: the song, the move in the air, the camera and any animation
function pauseReplay(on = !replaying.paused) {
  if (!replaying.on || $('aura-pause').hidden || on === !!replaying.paused) return;
  if (on) {
    let go;
    replaying.paused = { at: performance.now() / 1000, over: new Promise(r => { go = r; }) };
    replaying.paused.go = go;
  } else { const { go, at } = replaying.paused; replaying.stood += performance.now() / 1000 - at; replaying.paused = null; go(); }
  hold(on);
  film.pause(on);
  fx.pause(on);
  $('aura-stage').classList.toggle('paused', on);
  $('aura-pause').textContent = on ? 'Play' : 'Pause';
}
$('aura-pause').onclick = () => pauseReplay();
onCutOff(() => pauseReplay(true));   // earbuds taken out, or a call: it waits, as a music app does
// A press on the board does the same (it's a picture until the replay is over: its squares aren't where they look)
for (const type of ['pointerdown', 'mousedown', 'touchstart', 'contextmenu', 'click']) {
  addEventListener(type, e => {
    if (!replaying.on || !$('aura-stage').contains(e.target)) return;
    e.stopImmediatePropagation();
    if (type === 'contextmenu') e.preventDefault();
    if (type === 'click') pauseReplay();
  }, { capture: true });
}
function stopReplay(fade = 0.3) {
  if (!replaying.on) return;
  const wasPaused = replaying.paused;
  replaying.run++;
  replaying.on = false;
  replaying.cue = null;
  replaying.paused = null;
  wasPaused?.go();
  film.stop();
  $('aura-stage').classList.remove('paused');
  $('aura-pause').hidden = true;
  if (replaying.player) {
    const { player, volume, ctx } = replaying.player, t = ctx.currentTime;
    volume.gain.cancelScheduledValues(t);
    volume.gain.setValueAtTime(volume.gain.value, t);
    volume.gain.linearRampToValueAtTime(0, t + fade);
    if (wasPaused) volume.disconnect();
    player.stop(t + fade + 0.05);
    replaying.player = null;
  }
  hold(false);
  music(false, fade + 0.1);
  $('aura-replay').checked = false;
  replayText();
  stopEngines('aura');
  auraStop();
  if (cur) render();
}
$('aura-replay').onchange = e => (e.target.checked ? startReplay() : stopReplay());
document.addEventListener('visibilitychange', () => { if (document.hidden) { if ($('aura-pause').hidden) stopReplay(); else pauseReplay(true); } });   // timers sleep in a hidden page
let auraHeld = false;   // a press on the board not yet let go
$('aura-stage').addEventListener('pointerdown', () => { auraHeld = true; });
for (const type of ['pointerup', 'pointercancel']) addEventListener(type, () => { auraHeld = false; }, { capture: true });

function renderMoves(s) {
  const list = $('moves');
  list.replaceChildren();
  const names = played().names;
  let row = null;
  moves.forEach((m, i) => {
    const side = plySide(i);
    if (side === 'w' || !row) {
      row = document.createElement('li');
      const no = document.createElement('span');
      no.className = 'no';
      no.textContent = `${moveNumber(i)}.`;
      row.append(no);
      if (side === 'b') row.append(document.createElement('span'));   // a game that starts with Black
      list.append(row);
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = names[i];
    b.dataset.ply = String(i + 1);
    if (i + 1 === s.ply && !explore) b.classList.add('current');
    if (explore && i + 1 === explore.from) b.classList.add('branch');
    const r = ratingOf(i);
    if (r) {
      b.dataset.rating = r.rating;
      b.title = RATING[r.rating].label;
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = RATING[r.rating].badge;
      badge.setAttribute('aria-label', RATING[r.rating].label);
      b.prepend(badge);
    }
    row.append(b);
    if (side === 'b') row = null;
  });
  if (result && result.score !== '*') {
    const end = document.createElement('li');
    end.className = 'result';
    end.textContent = result.shown;
    list.append(end);
  }
}

// Keep the current move visible by scrolling the list itself. (scrollIntoView would scroll the
// whole page on a phone, pushing the board off the screen after every move.)
// Measured on screen (offsetTop counts from whatever box is positioned, which differs by layout).
// Also called after the review's top lines arrive: they make their box taller, which squeezes the list.
function keepCurrentInView() {
  const list = $('moves');
  const current = list.querySelector('.current');
  if (current) {
    const r = current.getBoundingClientRect(), box = list.getBoundingClientRect();
    if (r.top < box.top) list.scrollTop -= box.top - r.top;
    else if (r.bottom > box.bottom) list.scrollTop += r.bottom - box.bottom;
  } else if (view === null) list.scrollTop = list.scrollHeight;
}

function renderStatus(s) {
  const status = $('status');
  status.classList.toggle('over', !!result && s.live);
  status.classList.toggle('broken', !!engineError && isBot());
  status.textContent = statusText(s);
  const live = playing() && !result && s.live && !reviewing && !notice && !cur.problem && !engineError;
  const turn = rules.turn(s.state);
  status.classList.toggle('yours', live && !!cur.you && !isLocal() && turn === cur.you && !busy);
  status.classList.toggle('thinking', live && isBot() && !!cur.you && (busy || turn !== cur.you));
}

function statusText(s) {
  if (cur.problem) return cur.problem;
  if (notice) return notice;
  if (engineError && isBot() && cur.you && playing()) return `${mode.botName} isn’t working: ${engineError}. Reload the page to try again.`;
  if (reviewing) return explore ? 'Trying a line of your own. “Back to the game” returns to it.' : result ? result.text : 'Game review';
  if (!s.live) return `Looking at move ${Math.ceil(s.ply / 2) || 'start'}. Press ⏭ to go back to the game.`;
  if (result) { const r = rematch.status(); return r ? `${result.text} ${r}` : result.text; }
  const v = cur.view, you = cur.you, turn = rules.turn(s.state), check = mode.inCheck(s.state);
  if (v.status === 'waiting') {
    if (!you) return 'Waiting for a second player.';
    if (v.rematchOf) return `Waiting for ${them()} to accept the rematch.`;
    return 'Waiting for an opponent: your game is in Live games. You can also send the link below.';
  }
  if (isLocal()) return `${COLOR_NAME[turn]} to move${check ? ': in check!' : '.'}`;
  if (isBot() && you) return busy || turn !== you ? `${mode.botName} is thinking…` : check ? 'Check! Your move.' : 'Your move.';
  if (!you) return `${sideName(turn, true)} (${COLOR_NAME[turn]}) to move.`;
  let text = turn === you ? (check ? 'Check! Your move.' : 'Your move.') : `${them()}’s move.`;
  if (v.drawOffer === otherSide(you)) text = `${them()} offers a draw.`;
  else if (v.drawOffer === you) text += ' You’ve offered a draw.';
  return text;
}

function renderPlayers(s) {
  // What each side has captured, from the positions either side of each move (counting what's
  // missing from the board would also count a pawn that promoted), and who's ahead on material now
  const captured = { w: [], b: [] };
  const states = s.played.states, upTo = s.exploring ? s.pos.moves.length : s.ply;
  for (let i = 0; i < upTo; i++) {
    const mover = plySide(i), count = st => {
      const n = {};
      for (const [type, colour] of mode.pieces(st)) if (colour !== mover) n[type] = (n[type] || 0) + 1;
      return n;
    };
    const before = count(states[i]), after = count(states[i + 1]);
    for (const t of Object.keys(before)) for (let k = after[t] || 0; k < before[t]; k++) captured[mover].push(t);
  }
  const onBoard = { w: 0, b: 0 };
  for (const [type, colour] of mode.pieces(s.state)) onBoard[colour] += VALUE[type] || 0;
  // Drawn again only when something changed, so a piece on its way there (captureFx) isn't cut off
  const taken = (box, side) => {
    const list = captured[side].sort((a, b) => VALUE[a] - VALUE[b]), ahead = onBoard[side] - onBoard[otherSide(side)];
    const key = `${side} ${list.join('')} ${ahead}`;
    if (box.dataset.has === key) return;
    box.dataset.has = key;
    box.replaceChildren(...list.map((t, i) => { const p = pieceEl(t, otherSide(side)); p.classList.toggle('first', t !== list[i - 1]); return p; }));
    if (ahead > 0) { const n = document.createElement('span'); n.className = 'ahead'; n.textContent = `+${ahead}`; n.title = 'Ahead in pieces'; box.append(n); }
    const names = Object.keys(PIECE).map(t => [list.filter(x => x === t).length, PIECE[t]]).filter(([n]) => n).map(([n, name]) => `${n} ${name}${n > 1 ? 's' : ''}`);
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', names.length ? `Has taken ${names.join(', ')}${ahead > 0 ? `; ahead by ${ahead}` : ''}` : 'Has taken nothing');
  };
  const turn = rules.turn(s.state);
  for (const [id, side] of [['bottom-player', orientation], ['top-player', otherSide(orientation)]]) {
    $(id).querySelector('.name').textContent = sideName(side);
    taken($(id).querySelector('.taken'), side);
    const face = $(id).querySelector('.face');
    if (face.dataset.side !== side) { face.dataset.side = side; face.replaceChildren(pieceEl('K', side)); }
    $(id).classList.toggle('to-move', s.live && !result && playing() && turn === side);
  }
}

// --- Playing -----------------------------------------------------------------------------------
async function onBoardMove(from, to, meta) {
  if (!cur) return;
  if (reviewing) return tryMove(from, to);
  const state = latest();
  const move = await pickMove(state, from, to, meta?.premove);
  if (!move) return render();
  moves = [...moves, move];
  view = null;
  notice = null;
  cur.problem = null;
  send(move);
}

// The legal move from `from` to `to`, asking which piece a pawn becomes (a premoved promotion
// becomes a queen: there's no time to ask). null: not legal, or the question was put away.
async function pickMove(state, from, to, premove = false) {
  const options = rules.legal(state).filter(m => { const ft = fromTo(m); return ft[0] === from && ft[1] === to; });
  if (options.length <= 1) return options[0] || null;
  const piece = premove ? 'q' : await choosePromotion(rules.turn(state));
  return piece && options.includes(from + to + piece) ? from + to + piece : null;
}

// A move to the server: shown at once, sent in order. If the server refuses one (say the game
// ended just then), the board goes back to the server's game.
function send(move) {
  const id = cur.id;
  pending++;
  render();
  outbox = outbox.then(async () => {
    try {
      const v = await act(id, 'move', { move });
      pending--;
      applyView(v);
    } catch (e) {
      pending--;
      if (!cur || cur.id !== id) return;
      cur.problem = e.message;
      try { applyView(await getGame(id), true); } catch { render(); }
    }
  });
  if (isBot()) thinkIfItsTurn();
}

// Against the bot, on its turn: it thinks here, and its move goes to the server like yours
function thinkIfItsTurn() {
  if (!cur || !isBot() || !cur.you || !playing() || result || engineError) return;
  if (rules.turn(latest()) !== cur.view.bot || busy) return;
  engineMove();
}

async function engineMove() {
  const mine = ++request;
  const id = cur.id;
  busy = true;
  render();
  const started = Date.now();
  const pos = { start, moves: [...moves], state: latest() };
  let move = null;
  try {
    move = await engineFor('player').bestMove(pos, level());
  } catch (e) {
    if (mine === request) { engineError = e.message || String(e); busy = false; render(); }
    return;
  }
  const wait = MIN_THINK_MS - (Date.now() - started);
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  if (auraOn()) await aura.over;   // your move's moment isn't cut short by the reply
  if (mine !== request || !cur || cur.id !== id) return;   // taken back, or another game opened, while it thought
  busy = false;
  if (!move || !rules.legal(latest()).includes(move)) {
    notice = `${mode.botName} couldn’t move (it chose an impossible move). Take back to try again.`;
    return render();
  }
  moves = [...moves, move];
  view = null;
  send(move);
}

function stopEngine() {
  request++;
  if (busy) stopEngines('player');
  busy = false;
}

// The game as the server sent it. Your own moves still on their way are kept on the board (the
// server's copy is then a few moves behind), unless `force`.
function applyView(v, force = false) {
  if (!cur || v.id !== cur.id) return;
  const wasOver = !!result;
  cur.view = v;
  cur.at = performance.now();
  if (v.you) cur.you = v.you;   // the stream's copy says null: it's the same for everyone
  const have = moves;
  const ahead = !force && pending > 0 && v.moves.length <= have.length && v.moves.every((m, i) => m === have[i]);
  if (!ahead && (start !== v.start || have.join(' ') !== v.moves.join(' '))) {
    // A move taken back: the bot's thinking about the old position is no longer wanted
    if (v.moves.length < have.length) stopEngine();
    moves = [...v.moves];
    start = v.start;
    if (view !== null && view > v.moves.length) view = null;
  }
  result = resultOf(v);
  if (result && !wasOver) { cardClosed = false; stopEngine(); }
  if (result && !review) review = savedReview();
  render();
  thinkIfItsTurn();
}

// How the game ended: score ('1-0', '0-1', '1/2-1/2', or '*' when called off), shown (as on the
// board: "½–½", Gliński's stalemate "¾–¼"), and a sentence from your side if you're playing
function resultOf(v) {
  if (v.status === 'aborted' && v.result?.reason === 'declined') return { score: '*', shown: '', winner: null, reason: 'aborted', text: `${them()} declined the rematch.` };
  if (v.status === 'aborted') return { score: '*', shown: '', winner: null, reason: 'aborted', text: 'The game was called off.' };
  if (v.status !== 'over' || !v.result) return null;
  const { winner, reason, points } = v.result, you = isLocal() ? null : cur.you;
  const score = winner === 'w' ? '1-0' : winner === 'b' ? '0-1' : '1/2-1/2';
  const shown = points ? `${frac(points.w)}–${frac(points.b)}` : score.replace(/1\/2/g, '½');
  const name = c => (isLocal() ? COLOR_NAME[c] : sideName(c, true));
  const wins = w => (w === you ? 'You win!' : you || isLocal() ? `${name(w)} wins.` : `${name(w)} (${COLOR_NAME[w]}) wins.`);
  const loser = winner && otherSide(winner);
  const giver = points && (points.w > points.b ? 'w' : 'b');
  const texts = {
    checkmate: () => `Checkmate. ${wins(winner)}`,
    resign: () => (loser === you ? `You resigned. ${name(winner)} wins.` : you ? `${name(loser)} resigned. You win!` : `${name(loser)} resigned. ${name(winner)} wins.`),
    time: () => (loser === you ? 'Your time ran out.' : you ? `${name(loser)} ran out of time. You win!` : `${name(loser)} ran out of time. ${name(winner)} wins.`),
    agreement: () => 'A draw, by agreement.',
    stalemate: () => (!points ? 'Stalemate: a draw.'
      : `Stalemate: ${giver === you ? 'you score' : `${name(giver)} scores`} ¾, as in Gliński’s chess the side that gives stalemate scores ¾ and the other ¼.`),
    material: () => 'A draw: neither side has enough pieces left to checkmate.',
    repetition: () => 'A draw by repetition: the same position came up three times.',
    fifty: () => 'A draw by the fifty-move rule.',
  };
  return { score, shown, winner, points: points || null, giver, reason, text: (texts[reason] || (() => 'The game is over.'))() };
}

// The card over the board: shown while you're at the end of a finished game, until you close it
const REASONS = {
  checkmate: 'By checkmate.', resign: 'By resignation.', time: 'On time.', agreement: 'By agreement.',
  stalemate: 'Stalemate: no legal moves, but no check.', material: 'Neither side can checkmate any more.',
  repetition: 'The same position came up three times.', fifty: 'Fifty moves with no capture or pawn move.', aborted: 'Called off.',
};
function renderCard(live) {
  const box = $('gameover');
  box.hidden = !(result && live && !cardClosed && !reviewing && !aura.mating);   // an aura checkmate plays first
  if (box.hidden) { $('go-kings').replaceChildren(); return; }
  const card = box.querySelector('.go-card');
  const you = isLocal() ? null : cur.you;
  const mine = !you ? null : result.points ? result.points[you] : result.winner ? (result.winner === you ? 1 : 0) : 0.5;
  const outcome = mine === null || mine === 0.5 ? 'draw' : mine > 0.5 ? 'win' : 'loss';
  card.className = `go-card ${outcome}`;
  // Both kings: the loser's is laid down. (Made once, as the card comes up, so it falls once.)
  if (!$('go-kings').children.length) {
    $('go-kings').replaceChildren(...['w', 'b'].map(c => { const k = pieceEl('K', c); k.classList.toggle('fallen', !!result.winner && result.winner !== c); return k; }));
  }
  const who = c => (isLocal() ? COLOR_NAME[c] : sideName(c, true));
  $('go-title').textContent = result.reason === 'aborted' ? 'Called off'
    : result.points ? (result.giver === you ? 'You score ¾' : `${who(result.giver)} scores ¾`)
    : !result.winner ? 'Draw'
    : you ? (outcome === 'win' ? 'You win!' : `${who(result.winner)} wins`)
    : `${who(result.winner)} wins`;
  $('go-score').textContent = result.shown;
  const n = Math.ceil(moves.length / 2);
  const length = `${n} move${n === 1 ? '' : 's'}`;
  const how = result.points ? 'Stalemate: ¾ to the side that gave it.' : REASONS[result.reason] || result.text;
  const kind = isBot() ? capital(mode.levelBrief(level())) : isLocal() ? 'Two players on one device' : bothTimes(cur.view.times);
  $('go-reason').textContent = `${how} ${kind}, ${length}.`;
  $('go-review').hidden = !moves.length;
  $('go-again').hidden = !((isBot() || isLocal()) && cur.you);
}

// In order after any moves still on their way (a bot move sent a moment ago, say)
function after(action) {
  const id = cur.id;
  outbox = outbox.then(async () => {
    try { applyView(await act(id, action), true); } catch (e) { if (cur && cur.id === id) { cur.problem = e.message; render(); } }
  });
}

function takeBack() {
  if (!cur || !(isBot() || isLocal())) return;
  stopEngine();
  board.cancelPremove();
  notice = null;
  after('undo');
}

async function resign() {
  if (!cur || !playing()) return;
  const turn = rules.turn(latest());
  const ask = isLocal() ? `Resign for ${COLOR_NAME[turn]}? ${COLOR_NAME[otherSide(turn)]} will be given the win.`
    : `Resign this game? ${isBot() ? mode.botName : them()} will be given the win.`;
  if (!(await confirmBox(ask, 'Resign'))) return;
  stopEngine();
  after('resign');
}

// --- Opening and leaving a game ------------------------------------------------------------------
// join: you chose to play it (from Live games), so there's no invitation to accept first
async function openGame(id, { join = false } = {}) {
  closeGame();
  showView('game');
  notice = null;
  let v;
  try {
    v = await getGame(id);
  } catch (e) {
    return gameProblem(e.status === 404 ? 'That game link doesn’t work: there’s no such game (finished games are kept three months).' : `Couldn’t open that game: ${e.message}`);
  }
  // A game of another mode: the page turns into that mode, and the address says so
  if (v.variant !== mode.id) {
    if (!MODES[v.variant]) return gameProblem('That game is of a kind this page can’t show.');
    setMode(v.variant);
    history.replaceState(null, '', gamePath(id, v.variant));
    showView('game');
  }
  if (!v.you && v.status === 'waiting') {
    const side = v.players.w.joined ? 'b' : 'w';
    const maker = v.players[otherSide(side)].name || 'Someone';
    const times = !v.times ? 'no clock'
      : timeText(v.times[side]) === timeText(v.times[otherSide(side)]) ? `${timeText(v.times[side])} each`
      : `you ${timeText(v.times[side])}, them ${timeText(v.times[otherSide(side)])}`;
    const game = mode === MODES.chess ? '' : ` in ${mode.name.toLowerCase()}`, effects = v.aura ? ', with aura effects' : '';
    if (!join && !(await confirmBox(`${maker} invites you to play ${COLOR_NAME[side]}${game} (${times}${effects}). Play?`, 'Play'))) return go(home());
    try {
      await joinGame(id);
      v = await getGame(id);
    } catch (e) {
      return gameProblem(`Couldn’t join that game: ${e.message}`);
    }
  }
  cur = { id, you: v.you, view: v, at: performance.now(), stop: null, problem: null };
  start = v.start;
  moves = [];
  orientation = v.you === 'b' && !v.local ? 'b' : 'w';
  cardClosed = false;
  view = null;
  review = null;
  reviewing = false;
  explore = null;
  pending = 0;
  outbox = Promise.resolve();   // (a bot that broke stays broken: engineError isn't reset here)
  document.body.classList.toggle('watching', !v.you);
  // Against the bot, its engine starts now, so one that can't work is said at once (not on its first turn)
  if (v.bot && v.you) engineFor('player');
  cur.stop = follow(id, w => applyView(w));
  applyView(v, true);
  clockTimer = setInterval(renderClocks, 200);
  // Being there counts (a player's page keeps the game in Live games while it's open)
  if (v.you) presenceTimer = setInterval(() => { if (playing()) getGame(id).catch(() => {}); }, 10 * 60_000);
}

function gameProblem(text) {
  cur = null;
  $('status').textContent = text;
  document.body.classList.add('no-game');
}

function closeGame() {
  document.body.classList.remove('no-game', 'watching', 'reviewing', 'eval-on');
  if (board) {
    board.setAutoShapes([]);   // shapes left on a hidden board are drawn at NaN when it's measured at 0 × 0
    board.clearShapes();
  }
  stopReplay();
  auraStop();
  if (!cur) return;
  stopEngine();
  dropReview();
  cur.stop?.();
  board.cancelPremove();
  clearInterval(clockTimer);
  clearInterval(presenceTimer);
  cur = null;
}

// --- Games against people: the link, draws, calling off, rematches ------------------------------
async function onlineAction(action, ask) {
  if (!cur) return;
  if (ask && !(await confirmBox(ask[0], ask[1]))) return;
  try { applyView(await act(cur.id, action), true); } catch (e) { cur.problem = e.message; render(); }
}

function renderOnline() {
  const box = $('online-box');
  const v = cur.view, you = cur.you;
  box.hidden = !you || !!v.bot;
  if (box.hidden) return;
  const live = v.status === 'playing';
  if (isLocal()) {
    // On one device: a draw is agreed at once, and the game can be called off at any point
    for (const id of ['ob-link-row', 'ob-accept', 'ob-decline']) $(id).hidden = true;
    $('ob-draw').hidden = $('ob-abort').hidden = !live;
    $('ob-draw').disabled = false;
    $('ob-draw').textContent = 'Agree a draw';
    return;
  }
  $('ob-link-row').hidden = !(v.status === 'waiting') || !!v.rematchOf;   // a rematch is for them only: no link to send
  $('ob-link').value = `${location.origin}${gamePath(cur.id, mode.id)}`;
  const theirOffer = live && v.drawOffer === otherSide(you);
  $('ob-draw').hidden = !live || theirOffer;
  $('ob-draw').disabled = v.drawOffer === you;
  $('ob-draw').textContent = v.drawOffer === you ? 'Draw offered' : 'Offer draw';
  $('ob-accept').hidden = $('ob-decline').hidden = !theirOffer;
  $('ob-abort').hidden = !(v.status === 'waiting' || (live && v.moves.length < 2));
}

// Each side's clock, counting down between the server's updates from what it last said (by this
// device's own timer, so its clock being off doesn't matter)
function renderClocks() {
  for (const [id, side] of [['bottom-player', orientation], ['top-player', otherSide(orientation)]]) {
    const el = $(id).querySelector('.clock');
    el.hidden = !cur?.view.clocks;
    if (el.hidden) continue;
    const v = cur.view;
    const running = v.running === side;
    const ms = v.clocks[side] - (running ? performance.now() - cur.at : 0);
    el.textContent = clockText(ms);
    el.classList.toggle('running', running);
    el.classList.toggle('low', ms < 20_000 && v.status === 'playing');
  }
}

// On a finished game between people, the card's New game is the rematch (online.js)
const rematch = rematchButtons({
  current: () => (cur && !cur.view.bot && !cur.view.local ? cur : null),
  open: (id, variant) => go(gamePath(id, variant)),
  problem: text => { if (cur) cur.problem = text; render(); },
  Them: () => them(),
});

// --- Watching: the evaluation bar and best lines, if you like ------------------------------------
function renderWatching(s) {
  const watching = !cur.you && !reviewing;
  $('watch-box').hidden = !watching;
  $('watch-eval').checked = !!prefs.watchEval;
  $('watch-lines').checked = !!prefs.watchLines;
  const lines = watching && prefs.watchLines;
  if (!reviewing) {
    $('rv-lines').hidden = !lines;
    if (lines) { if (lineState.key !== keyOf(s.pos)) wantLines(s.pos); renderLines(); } else if (lineState.key) stopLines();
  }
}
$('watch-eval').onchange = e => { prefs.watchEval = e.target.checked; savePrefs(); render(); };
$('watch-lines').onchange = e => { prefs.watchLines = e.target.checked; savePrefs(); render(); };

// --- The game review -----------------------------------------------------------------------------
// Every position of the finished game is analysed by the mode's bot (one at a time, saving as it
// goes, so a reload carries on where it stopped), and each move is rated by how much of the mover's
// winning chances it gave away (review.js, on the mode's curve). The analysis is kept in this browser.
const keyOf = pos => `${pos.start}|${pos.moves.join(' ')}`;
function savedReview() {
  const r = store.get(REVIEWS, {})[cur.id];
  return r && r.key === gameKey() && Array.isArray(r.positions) ? r : null;
}
function keepReview() {
  if (!cur || !review) return;
  const all = store.get(REVIEWS, {});
  delete all[cur.id];
  all[cur.id] = review;
  const ids = Object.keys(all);
  for (const old of ids.slice(0, Math.max(0, ids.length - 30))) delete all[old];
  store.set(REVIEWS, all);
}

// A position the bot needn't be asked about: mate, stalemate, or a draw by the rules at the game's end
function settled(pos) {
  if (!rules.legal(pos.state).length) return mode.inCheck(pos.state) ? { mate: 0 } : mode.stalemated;
  const r = replay(pos.start, pos.moves);
  if (r.result && ['material', 'repetition', 'fifty'].includes(r.result.reason)) return { cp: 0 };
  return null;
}

async function startReview() {
  if (!result || !moves.length) return;
  reviewing = true;
  cardClosed = true;
  reviewError = null;
  explore = null;
  if (view === null) view = 0;   // start from the beginning, like reading the game through
  if (!review) review = savedReview() || { key: gameKey(), positions: [] };
  render();
  const mine = ++analysing;
  const analyst = engineFor('review');
  const { states } = played(), key = review.key;
  for (let i = review.positions.length; i < states.length; i++) {
    const pos = { start, moves: moves.slice(0, i), state: states[i] };
    let found;
    const score = settled(pos);
    if (score) found = { score, best: null };
    else {
      try {
        found = await analyst.analyse(pos);
      } catch (e) {
        if (mine === analysing) { reviewError = e.message || String(e); render(); }
        return;
      }
    }
    if (mine !== analysing || !review || review.key !== key) return;   // the review was left meanwhile
    review.positions.push({ ...found, turn: rules.turn(pos.state), legal: rules.legal(pos.state).length });
    keepReview();
    render();
  }
}

// Trying a line in the review: a move from the position on the board. From a game position it
// starts a line there; inside a line, it carries on from where you are (cutting what came after).
async function tryMove(from, to) {
  const s = shown();
  const move = await pickMove(s.state, from, to);
  if (!move) return render();
  addToLine(s, [move]);
}

function addToLine(s, list) {
  if (!explore) explore = { from: s.ply, moves: [], at: 0 };
  explore.moves = [...explore.moves.slice(0, explore.at), ...list];
  explore.at = explore.moves.length;
  render();
}

// The moves of a line that are legal from a position: as many as play out (a line from an engine
// can run past the end of the game). replay() above falls back to the start on an illegal move, so
// this asks the rules move by move.
const checked = (pos, line) => {
  const out = [];
  for (const m of line) {
    const r = rules.replay(pos.start, [...pos.moves, ...out, m]);
    if (r.error) break;
    out.push(m);
  }
  return out;
};

// A move inside one of the top lines: plays the line up to it, as a line of your own
function playLine(pos, pv, upto) {
  const s = shown();
  if (keyOf(s.pos) !== keyOf(pos)) return;
  const list = checked(pos, pv.slice(0, upto + 1));
  if (list.length) addToLine(s, list);
}

function leaveLine() { if (explore) { view = explore.from; explore = null; render(); } }

function renderExplore(s) {
  const box = $('rv-explore');
  box.hidden = !explore;
  if (!explore) return;
  const out = $('rv-explore-moves');
  out.replaceChildren();
  const names = s.played.names;
  explore.moves.forEach((_, i) => {
    const j = explore.from + i;
    if (plySide(j) === 'w') out.append(`${moveNumber(j)}. `);
    else if (i === 0) out.append(`${moveNumber(j)}… `);
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = names[j] ?? replay(start, [...moves.slice(0, explore.from), ...explore.moves]).names[j];
    b.dataset.at = String(i + 1);
    if (i + 1 === explore.at) b.classList.add('current');
    out.append(b, ' ');
  });
}
$('rv-explore-moves').onclick = e => { const b = e.target.closest('button[data-at]'); if (b && explore) { explore.at = Number(b.dataset.at); render(); } };
$('rv-back').onclick = leaveLine;

// The top three lines for a position: asked for when the position on the board changes, shown as
// the bot searches deeper. The search for the position before is stopped first.
function wantLines(pos) {
  const key = keyOf(pos);
  if (lineState.key === key) return;
  const mine = ++lineRequest;
  lineState = { key, pos, lines: [], depth: 0 };
  if (!rules.legal(pos.state).length || replay(pos.start, pos.moves).result) { lineState.over = true; return; }
  const liner = engineFor('lines');
  liner.stop();
  const still = () => mine === lineRequest;
  liner.lines(pos, (lines, depth) => { if (still()) { lineState = { key, pos, lines, depth }; renderLines(); } })
    .then(lines => { if (still() && lines.length) { lineState = { ...lineState, lines, depth: lines[0]?.depth || lineState.depth, done: true }; renderLines(); } })
    .catch(e => { if (still()) { lineState = { ...lineState, error: e.message || String(e) }; renderLines(); } });
}

function stopLines() {
  lineRequest++;
  lineState = { key: null, lines: [], depth: 0 };
  stopEngines('lines');
}

// A line of moves as people write them, each move a button that plays the line up to it
function lineButtons(pos, pv, plies = 9) {
  const list = checked(pos, pv.slice(0, plies));
  const names = replay(pos.start, [...pos.moves, ...list]).names;
  const out = document.createElement('span');
  out.className = 'rv-pv';
  list.forEach((_, i) => {
    const j = pos.moves.length + i;
    if (plySide(j) === 'w') out.append(`${moveNumber(j)}. `);
    else if (i === 0) out.append(`${moveNumber(j)}… `);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pv-move';
    b.textContent = names[j];
    b.onclick = () => { if (!reviewing) return; playLine(pos, pv, i); };
    b.disabled = !reviewing;
    out.append(b, ' ');
  });
  if (pv.length > list.length) out.append('…');
  return out;
}

// While a press is held on the lines, they wait to be redrawn until it's let go: Stockfish redraws them
// several times a second as it searches, and a button swapped out between press and release loses
// its click (seen on CI, Dec 16)
let linesHeld = false, linesWaiting = false;
$('rv-lines').addEventListener('pointerdown', () => { linesHeld = true; });
for (const type of ['pointerup', 'pointercancel']) {
  addEventListener(type, () => {
    if (!linesHeld) return;
    linesHeld = false;
    // After the click (which follows pointerup), so the click lands on the button that was pressed
    if (linesWaiting) setTimeout(() => { if (linesWaiting) renderLines(); });
  });
}
function renderLines() {
  if (linesHeld) { linesWaiting = true; return; }
  linesWaiting = false;
  const box = $('rv-lines');
  box.replaceChildren();
  const head = document.createElement('p');
  head.className = 'rv-lines-head';
  const { key, pos, lines, depth, over, error, done } = lineState;
  if (!key) return;
  if (error) head.textContent = `${mode.botName} isn’t working: ${error}.`;
  else if (over) head.textContent = 'No moves to suggest: the game is over here.';
  else head.textContent = depth ? `Top lines · depth ${depth}${done || mode.square ? '' : ' · thinking…'}` : 'Top lines · thinking…';
  box.append(head);
  const turn = rules.turn(pos.state);
  for (const line of lines) {
    const row = document.createElement('div');
    row.className = 'rv-line';
    const score = document.createElement('span');
    const text = evalText(line.score, turn);
    score.className = `rv-score ${/^−/.test(text) ? 'black' : 'white'}`;
    score.textContent = text;
    row.append(score, lineButtons(pos, line.pv));
    box.append(row);
  }
  // While trying a line, or watching with the bar on, the bar follows the best line's score; in your
  // line, an arrow shows the bot's best move
  if (explore || (!reviewing && !cur?.you && prefs.watchEval)) drawBar(lines[0]?.score, turn);
  if (explore && reviewing) bestArrow();
  keepCurrentInView();
}
function bestArrow() {
  const best = fromTo(lineState.lines[0]?.pv?.[0]);
  board.setAutoShapes(best && lineState.key === keyOf(shown().pos) ? [{ orig: best[0], dest: best[1], brush: 'blue' }] : []);
}

function leaveReview() {
  stopLines();
  analysing++;
  stopEngines('review');
  reviewing = false;
  explore = null;
  view = null;
  render();
}

function dropReview() {
  stopLines();
  analysing++;
  stopEngines('review');
  review = null;
  reviewing = false;
  explore = null;
}

// Move i's rating (0 = the first move), once the positions either side of it are analysed
function ratingOf(i) {
  const p = review && review.positions;
  if (!p || !p[i + 1]) return null;
  return rate(p[i], p[i + 1], moves[i], p[i].legal, mode.k);
}

// The evaluation bar: White's chances in a position, from a score for the side to move
// (no score yet: level, with no number)
function drawBar(score, turn) {
  const bar = $('evalbar');
  const white = score ? whiteChance(score, turn, mode.k) : 50;
  bar.classList.toggle('flipped', orientation === 'b');
  bar.classList.toggle('black-ahead', white < 50);
  bar.querySelector('.fill').style.height = `${white}%`;
  bar.querySelector('.score').textContent = score ? evalText(score, turn).replace(/^[+−]/, '') : '';
}

// The evaluation bar outside the review: in your game against the bot (or on one device) if you
// chose it, or when watching with the switch on. An engine of its own judges the position on the
// board, a fresh question each time it changes (a question still being answered is dropped).
const showEval = () => !!cur && !reviewing && (cur.you ? (isBot() || isLocal()) && cur.view.evalBar : !!prefs.watchEval);
let evalBusy = false;
let evalState = { key: null };
function wantEval(pos) {
  const key = keyOf(pos);
  if (evalState.key !== key) {
    evalState = { key, pos, turn: rules.turn(pos.state), score: settled(pos) };
    if (!evalState.score) askEval();
  }
  drawBar(evalState.score, evalState.turn);
}
async function askEval() {
  if (evalBusy) { if (mode.square) stopEngines('eval'); return; }   // the loop below asks again, about where the board is now
  evalBusy = true;
  const evaler = engineFor('eval');
  try {
    for (;;) {
      const st = evalState;
      if (!st.key || st.score || !showEval()) break;
      const score = await evaler.evaluate(st.pos);
      if (evalState !== st) continue;
      if (!score) break;
      evalState = { ...st, score };
      if (showEval()) drawBar(evalState.score, evalState.turn);
    }
  } catch { /* the bot not working: the bar just stays level */ } finally { evalBusy = false; }
}

function renderReview(s) {
  document.body.classList.toggle('reviewing', reviewing);
  const live = showEval();
  document.body.classList.toggle('eval-on', live);
  $('review').hidden = !reviewing;
  $('evalbar').hidden = !reviewing && !live;
  $('rv-summary').hidden = !reviewing;
  if (!reviewing) {
    board.setAutoShapes([]);
    // A watcher with best lines on: the bar follows them (renderLines) rather than asking again
    if (live && !(prefs.watchLines && !cur.you)) wantEval(s.pos);
    else if (live && lineState.lines[0]) drawBar(lineState.lines[0].score, rules.turn(s.state));
    return;
  }
  const { ply } = s, n = moves.length, names = played().names;
  $('rv-lines').hidden = false;
  renderExplore(s);
  const positions = review ? review.positions : [];
  const total = n + 1;
  const fullMoves = Math.ceil(n / 2);

  // Progress while it works
  const progress = $('rv-progress');
  progress.hidden = positions.length >= total && !reviewError;
  progress.querySelector('span').textContent = reviewError
    ? `${mode.botName} isn’t working: ${reviewError}. Reload the page to try again.`
    : `Analysing move ${Math.min(Math.floor(positions.length / 2) + 1, fullMoves)} of ${fullMoves}…`;
  progress.querySelector('progress').value = positions.length / total;

  if (!replaying.on && lineState.key !== keyOf(s.pos)) { wantLines(s.pos); renderLines(); }
  const verdict = $('rv-verdict');
  const shapes = [];
  verdict.style.removeProperty('--rc');
  if (explore) {
    // Your own line: the bot's top lines judge it, and the bar follows the best one
    const m = explore.at ? s.played.names[s.pos.moves.length - 1] : null;
    verdict.textContent = m ? `After ${m} in your line.` : 'Make a move to start a line.';
    drawBar(lineState.lines[0]?.score, rules.turn(s.state));
    bestArrow();
  } else {
    // The evaluation bar: White's chances in the position on the board
    const here = positions[ply];
    drawBar(here && here.score, here && here.turn);
    // The verdict on the move just played, and an arrow for what the bot would have played
    const r = ply > 0 ? ratingOf(ply - 1) : null;
    if (ply === 0) verdict.textContent = 'The starting position. Step through the moves with ▶ or the arrow keys.';
    else if (!r) verdict.textContent = `${names[ply - 1]}: still being analysed…`;
    else {
      const before = positions[ply - 1], label = RATING[r.rating].label.toLowerCase();
      verdict.replaceChildren();
      verdict.style.setProperty('--rc', `var(--r-${r.rating})`);
      const head = document.createElement('span');
      const b = document.createElement('b');
      b.textContent = `${names[ply - 1]}${RATING[r.rating].symbol}`;
      const what = r.forced ? ' was the only move.' : r.rating === 'best' ? ' was the best move.'
        : ` was ${/^[aeiou]/.test(label) ? 'an' : 'a'} ${label}.`;
      head.append(`${possessive(plySide(ply - 1))} `, b, what);
      const line = document.createElement('span');
      line.className = 'best';
      const now = positions[ply];
      const evalNow = !now ? '' : now.score && now.score.mate === 0 ? 'Checkmate.' : `Evaluation ${evalText(now.score, now.turn)}.`;
      const bestName = before.best && checked({ start, moves: moves.slice(0, ply - 1) }, [before.best]).length
        ? replay(start, [...moves.slice(0, ply - 1), before.best]).names.at(-1) : null;
      line.textContent = [r.rating !== 'best' && bestName ? `Best was ${bestName}.` : '', evalNow].filter(Boolean).join(' ');
      verdict.append(head, line);
      const best = r.rating !== 'best' && fromTo(before.best);
      if (best) shapes.push({ orig: best[0], dest: best[1], brush: 'green' });
      // The move's badge on the corner of the square (or cell) it landed on
      shapes.push({ orig: fromTo(moves[ply - 1])[1], badge: { rating: r.rating, text: RATING[r.rating].badge } });
    }
    board.setAutoShapes(shapes);
  }

  // The graph: White's chances move by move, with the poor moves marked and the current one lit
  const svg = $('rv-graph');
  const x = i => (n ? (i / n) * 100 : 0);
  const y = p => 32 - (p / 100) * 32;
  const points = positions.map((p, i) => `${x(i).toFixed(2)},${y(whiteChance(p.score, p.turn, mode.k)).toFixed(2)}`);
  let marks = '';
  for (let i = 0; i < n; i++) {
    const ri = ratingOf(i);
    if (ri && ['inaccuracy', 'mistake', 'blunder'].includes(ri.rating)) {
      marks += `<line class="mark" data-rating="${ri.rating}" x1="${x(i + 1)}" x2="${x(i + 1)}" y1="0" y2="32"/>`;
    }
  }
  const at = explore ? explore.from : ply;
  svg.innerHTML = '<line class="mid" x1="0" x2="100" y1="16" y2="16"/>'
    + (points.length > 1 ? `<polygon class="area" points="0,32 ${points.join(' ')} ${x(positions.length - 1).toFixed(2)},32"/>` : '')
    + marks + `<line class="now" x1="${x(at)}" x2="${x(at)}" y1="0" y2="32"/>`;

  // The summary: accuracy and how many moves of each rating, for each side
  const sides = ['w', 'b'].map(c => ({ c, name: sideName(c, true), losses: [], counts: {} }));
  for (let i = 0; i < n; i++) {
    const ri = ratingOf(i);
    if (!ri) continue;
    const side = sides.find(t => t.c === plySide(i));
    side.losses.push(ri.loss);
    side.counts[ri.rating] = (side.counts[ri.rating] || 0) + 1;
  }
  const acc = t => { const a = accuracy(t.losses); return a === null ? '…' : a.toFixed(1); };
  const table = $('rv-summary');
  table.replaceChildren();
  const row = (cells, cls) => {
    const tr = document.createElement('tr');
    if (cls) tr.className = cls;
    for (const [text, rating, tag = 'td', klass] of cells) {
      const c = document.createElement(tag);
      c.textContent = text;
      if (rating) c.dataset.rating = rating;
      if (klass) c.className = klass;
      tr.append(c);
    }
    return tr;
  };
  const head = document.createElement('thead');
  head.append(row([['', null, 'th'], ...sides.map(t => [t.name === COLOR_NAME[t.c] ? t.name : `${t.name} (${COLOR_NAME[t.c].toLowerCase()})`, null, 'th'])]));
  const body = document.createElement('tbody');
  body.append(row([['Accuracy'], ...sides.map(t => [acc(t)])], 'acc'));
  for (const rt of RATINGS) body.append(row([[rt.label, rt.id, 'td', 'label'], ...sides.map(t => [String(t.counts[rt.id] || 0), t.counts[rt.id] ? rt.id : null])]));
  table.append(head, body);
}

// --- Boxes -----------------------------------------------------------------------------------------
function choosePromotion(color) {
  const box = $('promotion');
  for (const p of box.querySelectorAll('piece')) p.className = `${p.className.split(' ')[0]} ${color === 'b' ? 'black' : 'white'}`;
  return new Promise(resolve => {
    const pick = e => {
      const b = e.target.closest('button[data-piece]');
      if (!b) return;
      done(b.dataset.piece);
    };
    const done = piece => {
      box.removeEventListener('click', pick);
      box.removeEventListener('cancel', cancel);
      box.close();
      resolve(piece);
    };
    const cancel = e => { e.preventDefault(); done(null); };
    box.addEventListener('click', pick);
    box.addEventListener('cancel', cancel);
    box.showModal();
  });
}

function confirmBox(text, yes) {
  const box = $('confirm');
  $('confirm-text').textContent = text;
  $('confirm-yes').textContent = yes;
  box.returnValue = '';
  return new Promise(resolve => {
    box.addEventListener('close', () => resolve(box.returnValue === 'yes'), { once: true });
    box.showModal();
  });
}

// Square chess only: the game as a PGN file
const pgnDate = t => { const d = new Date(t || Date.now()); return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`; };
function downloadPgn() {
  if (!cur || !mode.pgn) return;
  const v = cur.view;
  const g = new Chess(start);
  for (const m of moves) g.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] });
  for (const c of ['w', 'b']) g.setHeader(COLOR_NAME[c], v.players[c].bot ? `Stockfish level ${v.players[c].level}` : v.players[c].name || '?');
  g.setHeader('Event', v.bot ? 'Game against Stockfish' : v.local ? 'Two players on one device' : 'Casual game');
  g.setHeader('Site', 'chess.pacificfish.ca');
  g.setHeader('Date', pgnDate(v.created));
  g.setHeader('Result', result && result.score !== '*' ? result.score : '*');
  const blob = new Blob([g.pgn() + '\n'], { type: 'application/x-chess-pgn' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `chess-${pgnDate(v.created).replace(/\./g, '-')}.pgn`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// --- Looking back through the game ---------------------------------------------------------------
function show(ply) {
  if (explore) {
    // Inside your own line: step along it; stepping back past its start returns to the game
    if (ply === Infinity) explore.at = explore.moves.length;
    else if (ply < 0) return leaveLine();
    else explore.at = Math.min(explore.moves.length, ply);
    return render();
  }
  view = ply >= moves.length ? null : Math.max(0, ply);
  render();
}
const shownPly = () => (explore ? explore.at : view === null ? moves.length : view);

$('first').onclick = () => (explore ? leaveLine() : show(0));
$('prev').onclick = () => show(shownPly() - 1);
$('next').onclick = () => show(shownPly() + 1);
$('last').onclick = () => show(Infinity);
$('moves').onclick = e => { const b = e.target.closest('button[data-ply]'); if (b) { explore = null; show(Number(b.dataset.ply)); } };
document.addEventListener('keydown', e => {
  if (!cur || document.querySelector('dialog[open]') || e.target.closest('input, textarea, select, summary')) return;
  if (e.key === ' ' && replaying.on && !e.target.closest('button, a')) { e.preventDefault(); pauseReplay(); return; }
  const keys = { ArrowLeft: () => show(shownPly() - 1), ArrowRight: () => show(shownPly() + 1), Home: () => (explore ? leaveLine() : show(0)), End: () => show(Infinity) };
  if (keys[e.key]) { e.preventDefault(); keys[e.key](); }
});

$('go-review').onclick = startReview;
$('review-game').onclick = startReview;
$('rv-exit').onclick = leaveReview;
$('rv-graph').onclick = e => {
  const r = e.currentTarget.getBoundingClientRect();
  explore = null;
  show(Math.round(((e.clientX - r.left) / r.width) * moves.length));
};
$('go-new').onclick = () => { const a = rematch.cardAction(); if (a) rematch.click(a); else go(`${home()}#new`); };
$('go-again').onclick = () => startGame(isLocal()
  ? { against: 'local', evalBar: !!cur.view.evalBar, aura: cur.view.aura }
  : { against: 'bot', color: cur.you, level: level(), evalBar: !!cur.view.evalBar, aura: cur.view.aura });
$('go-close').onclick = () => { cardClosed = true; render(); };
$('undo').onclick = takeBack;
$('flip').onclick = () => {
  orientation = otherSide(orientation);
  if (isLocal() && prefs.autoTurn) { prefs.autoTurn = false; savePrefs(); }   // turning it yourself turns that off
  render();
};
$('auto-turn').onchange = e => { prefs.autoTurn = e.target.checked; savePrefs(); render(); };
$('download').onclick = downloadPgn;
$('resign').onclick = resign;
$('ob-copy').onclick = () => {
  const done = () => { $('ob-copy').textContent = 'Copied!'; setTimeout(() => { $('ob-copy').textContent = 'Copy link'; }, 1500); };
  navigator.clipboard?.writeText($('ob-link').value).then(done, () => $('ob-link').select()) ?? $('ob-link').select();
};
$('ob-draw').onclick = () => (isLocal() ? onlineAction('draw', ['Agree a draw? The game ends level.', 'Draw']) : onlineAction('draw'));
$('ob-accept').onclick = () => onlineAction('draw');
$('ob-decline').onclick = () => onlineAction('decline');
$('ob-abort').onclick = () => onlineAction('abort', [isLocal() ? 'Call off this game? It isn’t kept.' : 'Call off this game? It won’t count for either side.', 'Call off']);

// --- The mode: chess or hexagonal chess, the same page ----------------------------------------------
const home = (m = mode) => modePath(m.id);
function setMode(id) {
  const next = modeOf(id);
  if (board && next === mode) return;
  if (cur) closeGame();
  for (const e of Object.values(engines[mode.boardId] || {})) e.stop();
  evalState = { key: null };
  lineState = { key: null, lines: [], depth: 0 };
  mode = next;
  rules = mode.rules;
  replays.clear();
  for (const m of Object.values(MODES)) $(m.boardId).hidden = m.boardId !== mode.boardId;
  $('aura-stage').hidden = !mode.square;   // around the square board: empty, it would still take room beside the hex one
  board = boardFor(mode, onBoardMove);
  document.body.dataset.mode = mode.id;
  document.body.classList.toggle('hex-page', mode.id === 'hex');
  document.title = mode.title;
  $('home-title').textContent = mode.name;
  $('mode-now').textContent = `Now: ${mode.name}`;
  $('mode-label').textContent = mode.name;
  $('mode-short').textContent = mode.short;   // in the narrow menu
  $('tile-new-sub').textContent = `Play a person, ${mode.botRef}, or two players here`;
  $('hex-rules').hidden = mode.id !== 'hex';
  // The links to the places keep you in this mode (and still open in a new tab)
  for (const a of document.querySelectorAll('a[data-nav][data-place]')) a.href = home() + a.dataset.place;
}

// --- The places: home, New game, Live games, Past games ------------------------------------------
// Home's board: the mode's own, in its starting position, made the first time each is shown
const homeBoards = {};
function showHomeBoard() {
  for (const m of Object.values(MODES)) $(`home-${m.boardId}`).hidden = m.boardId !== mode.boardId;
  homeBoards[mode.boardId] ||= mode.makeBoard($(`home-${mode.boardId}`), () => {});
  const b = homeBoards[mode.boardId];
  b.set({ state: mode.rules.start(), orientation: 'w', last: null, check: null, color: undefined, dests: {} });
  requestAnimationFrame(() => b.redraw());
}

const VIEWS = ['home', 'live', 'past', 'game'];
let leaving = [];   // what to stop when the page shown changes (live lists)
// New game is home with its form in place of the four places (bug 16, Nov 29)
function showView(name) {
  const page = name === 'new' ? 'home' : name;
  for (const v of VIEWS) $(`v-${v}`).hidden = v !== page;
  $('home-tiles').hidden = name === 'new';
  $('v-new').hidden = name !== 'new';
  $('menu').hidden = false;   // on home it keeps its room, unseen (app.css)
  for (const a of document.querySelectorAll('#menu [data-view]')) a.classList.toggle('here', a.dataset.view === name);
  document.body.dataset.view = page;
  for (const stop of leaving.splice(0)) stop();
  if (name !== 'game') closeGame();
  // A board drawn while hidden measures 0 × 0: measure it again once it shows
  if (name === 'game') requestAnimationFrame(() => board.redraw());
  if (page === 'home') showHomeBoard();
}

// Where the address says to be
function route() {
  let path = location.pathname.replace(/\/+$/, '') || '/';
  if (path === '/aura') { path = '/'; history.replaceState(null, '', `/${location.search}${location.hash}`); }   // a mode of its own until Dec 2026
  setMode(Object.keys(MODES).find(id => modePath(id) === path) || 'chess');
  const params = new URLSearchParams(location.search);
  const id = params.get('g');
  if (id) {
    const join = params.get('join') === '1';
    if (join) history.replaceState(null, '', gamePath(id, mode.id));   // a reload shouldn't join again
    if (!cur || cur.id !== id) openGame(id, { join });
    return;
  }
  if (params.has('new')) history.replaceState(null, '', `${home()}#new`);   // the old hex page's address for a new game
  const h = location.hash.replace(/^#/, '');
  if (h === 'new') return showNew();
  if (h === 'live' || h === 'games') return showLive();
  if (h === 'past' || h === 'games/past') return showPast();
  showView('home');
}
function go(path) { history.pushState(null, '', path); route(); }
addEventListener('popstate', route);   // also when only the #part changes
document.addEventListener('click', e => {
  const a = e.target.closest('a[data-nav]');
  if (!a || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  go(a.getAttribute('href'));
});

// New game: against a person (the default), the bot, or two players on this device
function newPrefs() { prefs.new ||= {}; prefs.levels ||= {}; return prefs.new; }
function showNew() {
  showView('new');
  const f = $('new-form');
  const p = newPrefs();
  if (p.against) f.querySelector(`input[name=against][value="${p.against}"]`).checked = true;
  if (p.side) f.querySelector(`input[name=side][value="${p.side}"]`).checked = true;
  if (p.tc && f.querySelector(`input[name=tc][value="${p.tc}"]`)) f.querySelector(`input[name=tc][value="${p.tc}"]`).checked = true;
  $('level').max = String(mode.levels.length);
  $('level').value = String(prefs.levels[mode.id] || mode.defaultLevel);
  $('ng-bot-name').textContent = mode.botName;
  $('ng-level-label').firstChild.textContent = `${mode.botName === 'Stockfish' ? 'Stockfish level' : 'How long the bot thinks'} `;
  $('ng-title').textContent = mode === MODES.chess ? 'New game' : `New game of ${mode.name.toLowerCase()}`;
  $('ng-eval').checked = !!p.evalBar;
  $('ng-aura').checked = !!p.aura;
  $('ng-aura-row').hidden = !mode.square;
  $('ng-error').textContent = '';
  syncNew();
  // One column (phones): the form is under the board, so bring it into view. At once, with the form
  // as it will be, not a frame later: a page that moves after it's drawn makes taps miss.
  $('v-new').scrollIntoView({ block: 'nearest' });
}
function syncNew() {
  const f = $('new-form');
  const against = f.querySelector('input[name=against]:checked').value;
  $('ng-bot').hidden = against !== 'bot';
  $('ng-person').hidden = against !== 'person';
  $('ng-side').hidden = against === 'local';
  $('ng-eval-row').hidden = against === 'person';
  $('ng-local').hidden = against !== 'local';
  const tc = f.querySelector('input[name=tc]:checked').value;
  $('ng-custom').hidden = tc !== 'custom';
  const same = $('ng-same').checked;
  $('ng-black-row').hidden = same;
  $('ng-w-label').textContent = same ? 'Both sides' : 'White';
  if (same) { $('ng-b-min').value = $('ng-w-min').value; $('ng-b-inc').value = $('ng-w-inc').value; }
  const n = Number($('level').value);
  $('level-name').textContent = mode.square ? `${n}: ${mode.levels[n - 1].name}` : mode.levels[n - 1].name;
}
$('new-form').addEventListener('input', syncNew);
$('new-form').addEventListener('change', syncNew);
$('new-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.currentTarget;
  const against = f.querySelector('input[name=against]:checked').value;
  const side = f.querySelector('input[name=side]:checked').value;
  const tc = f.querySelector('input[name=tc]:checked').value;
  const p = newPrefs();
  Object.assign(p, { against, side, tc, evalBar: $('ng-eval').checked, ...(mode.square && { aura: $('ng-aura').checked }) });
  if (against === 'bot') prefs.levels[mode.id] = Number($('level').value);
  savePrefs();
  let times = null;
  if (tc === 'custom') {
    const num = id => Number($(id).value);
    times = { w: { minutes: num('ng-w-min'), increment: num('ng-w-inc') }, b: { minutes: num('ng-b-min'), increment: num('ng-b-inc') } };
  } else if (tc !== 'none') {
    const [minutes, increment] = tc.split('+').map(Number);
    times = { w: { minutes, increment }, b: { minutes, increment } };
  }
  const settings = against === 'bot' ? { against, color: side, level: Number($('level').value), evalBar: $('ng-eval').checked }
    : against === 'local' ? { against, evalBar: $('ng-eval').checked }
    : { against, color: side, times };
  $('ng-start').disabled = true;
  try { await startGame({ ...settings, aura: !!mode.square && $('ng-aura').checked }); } catch (err) { $('ng-error').textContent = err.message; } finally { $('ng-start').disabled = false; }
});

async function startGame(settings) {
  const r = await createGame({ variant: mode.id, ...settings });
  go(gamePath(r.id, mode.id));
}

// Live games: open games waiting for an opponent, live from the server
function showLive() {
  showView('live');
  const mine = new Set(Object.keys(allSeats()));
  const show = ({ open }) => {
    const others = open.filter(g => !mine.has(g.id) && !seatFor(g.id));
    const own = open.length - others.length;
    $('live-open').replaceChildren(...others.map(g => openCard(g)));
    $('live-none').hidden = others.length > 0;
    $('live-mine').hidden = !own;
    $('live-mine').textContent = own ? `Your own waiting game${own === 1 ? ' isn’t' : 's aren’t'} shown here.` : '';
  };
  show({ open: [] });
  $('live-none').hidden = true;
  leaving.push(followLobby(show));
  $('live-error').textContent = '';
  leaving.push(pollLive());   // and the games being played, to watch, checked again and again while the page is open
}

// Who a side is on a card: their name, or the bot and its level
const cardName = (g, c) => (g.players[c].bot ? `${modeOf(g.variant).botName} ${modeOf(g.variant).levelShort(g.players[c].level)}` : g.players[c].name || '?');
const kindOf = g => (g.variant === 'hex' ? 'Hexagonal · ' : g.aura ? 'Aura · ' : '');

// Games in lists: being played (in Live games, a picture of each as it was when the page opened), and past games
function card(g, { past = false } = {}) {
  const a = document.createElement('a');
  a.className = 'game-card';
  a.href = gamePath(g.id, g.variant);
  a.dataset.id = g.id;
  a.dataset.nav = '';
  a.append(thumb(g.variant, g.position));
  const who = document.createElement('div');
  who.className = 'gc-who';
  for (const c of ['w', 'b']) {
    const line = document.createElement('span');
    line.className = `gc-side ${c}`;
    if (past && g.result?.winner === c) line.classList.add('won');
    line.textContent = cardName(g, c);
    who.append(line);
  }
  const detail = document.createElement('div');
  detail.className = 'gc-detail';
  const n = Math.ceil(g.moves / 2);
  const length = `${n} move${n === 1 ? '' : 's'}`;
  if (past) {
    const r = g.result || {};
    const how = { checkmate: 'checkmate', resign: 'resignation', time: 'time', agreement: 'agreement', stalemate: 'stalemate', material: 'material', repetition: 'repetition', fifty: 'fifty moves' }[r.reason] || r.reason;
    const giver = r.points && (r.points.w > r.points.b ? 'w' : 'b');
    const what = r.winner ? `${cardName(g, r.winner)} won by ${how}` : giver ? `${COLOR_NAME[giver]} scored ¾ by stalemate` : `Draw by ${how}`;
    detail.textContent = `${kindOf(g)}${what} · ${length} · ${new Date(g.ended).toLocaleDateString()}`;
  } else {
    const how = g.local ? 'two players on one device' : g.players.w.bot || g.players.b.bot ? `vs ${modeOf(g.variant).botName}` : bothTimes(g.times);
    detail.textContent = `${kindOf(g)}${how} · ${length}, ${COLOR_NAME[g.turn]} to move`;
  }
  a.append(who, detail);
  return a;
}

// A game waiting for an opponent: like the cards below it, with the starting position seen from the
// side you'd play, and Play (the whole card plays)
function openCard(g) {
  const play = () => go(`${gamePath(g.id, g.variant)}&join=1`);
  const box = document.createElement('div');
  box.className = 'game-card open-card';
  box.dataset.id = g.id;
  box.onclick = e => { if (!e.target.closest('button')) play(); };
  const maker = otherSide(g.side);
  const who = document.createElement('div');
  who.className = 'gc-who';
  const line = document.createElement('span');
  line.className = `gc-side ${maker}`;
  line.textContent = g.by || 'Guest';
  who.append(line);
  const detail = document.createElement('div');
  detail.className = 'gc-detail';
  detail.textContent = `${kindOf(g)}You’d play ${COLOR_NAME[g.side]} · ${bothTimes(g.times)}`;
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'primary';
  b.textContent = 'Play';
  b.onclick = play;
  box.append(thumb(g.variant, modeOf(g.variant).rules.start(), g.side), who, detail, b);
  return box;
}

let pastNext = null, pastLoad = 0;   // pastLoad: numbers each load, so only the newest one draws
async function showPast() {
  showView('past');
  $('games-error').textContent = '';
  $('games-past-grid').replaceChildren();
  pastNext = null;
  return loadPast(true);
}
let liveLoad = 0, liveShown = null;
async function loadLive() {
  const mine = ++liveLoad;
  try {
    const { games } = await liveGames();
    if (mine !== liveLoad) return;
    $('live-error').textContent = '';
    // Redrawn only when something changed, so the pictures don't flicker on every check
    const now = JSON.stringify(games.map(g => [g.id, g.position, g.moves, g.status]));
    if (now === liveShown) return;
    liveShown = now;
    $('games-live-grid').replaceChildren(...games.map(g => card(g)));
    $('games-live-none').hidden = games.length > 0;
  } catch (e) { $('live-error').textContent = `Couldn’t load the games being played: ${e.message}`; }
}

// Being played, checked again while Live games is open: often at first, less often the longer the
// page is left open (every 5 s for 2 minutes, every 15 s up to 10 minutes, then once a minute).
// Nothing while the tab is in the background; a check straight away when it comes back.
const LIVE_POLL = [[2 * 60_000, 5_000], [10 * 60_000, 15_000], [Infinity, 60_000]];
function pollLive() {
  const opened = Date.now();
  let timer = null;
  liveShown = null;
  $('games-live-none').hidden = true;
  const next = () => {
    clearTimeout(timer);
    if (document.hidden) return;
    const open = Date.now() - opened;
    timer = setTimeout(tick, LIVE_POLL.find(([upTo]) => open < upTo)[1]);
  };
  const tick = () => loadLive().finally(next);
  const seen = () => { if (!document.hidden) tick(); else clearTimeout(timer); };
  document.addEventListener('visibilitychange', seen);
  tick();
  return () => { clearTimeout(timer); liveLoad++; document.removeEventListener('visibilitychange', seen); };
}
async function loadPast(fresh = false) {
  const mine = fresh ? ++pastLoad : pastLoad;
  $('games-more').hidden = true;
  try {
    const page = await pastGames(pastNext);
    if (mine !== pastLoad) return;
    $('games-past-grid').append(...page.games.map(g => card(g, { past: true })));
    pastNext = page.next;
    $('games-more').hidden = !pastNext;
    $('games-past-none').hidden = $('games-past-grid').children.length > 0;
  } catch (e) { $('games-error').textContent = `Couldn’t load the games: ${e.message}`; }
}
$('games-more').onclick = () => loadPast();

// Change game mode: each mode with a small board; choosing one goes to its home
function openModes() {
  const list = $('mode-list');
  list.replaceChildren(...Object.values(MODES).map(m => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `mode${m === mode ? ' here' : ''}`;
    b.dataset.mode = m.id;
    const text = document.createElement('span');
    text.className = 'mode-text';
    const n = document.createElement('b'); n.textContent = m.name + (m === mode ? ' (now)' : '');
    const p = document.createElement('span'); p.textContent = m.about;
    text.append(n, p);
    b.append(thumb(m.id, m.rules.start()), text);
    b.onclick = () => { $('mode-box').close(); if (m !== mode) go(home(m)); };
    return b;
  }));
  $('mode-box').showModal();
}
for (const b of document.querySelectorAll('.mode-open')) b.onclick = openModes;
$('mode-close').onclick = () => $('mode-box').close();

// Coming back while a game of yours is still going: offer to carry on with it (once a visit)
async function offerResume() {
  let games;
  try { games = await myGames(); } catch { return; }
  games = games.filter(g => MODES[g.variant]);
  if (!games.length || cur) return;
  const list = $('resume-list');
  list.replaceChildren(...games.slice(0, 5).map(g => {
    const li = document.createElement('li');
    const what = document.createElement('div');
    what.className = 'lg-what';
    const a = document.createElement('div'); a.className = 'lg-who';
    const opp = g.players[otherSide(g.you)];
    a.textContent = g.status === 'waiting' ? 'Your game, waiting for an opponent'
      : g.local ? 'Two players on this device'
      : opp.bot ? `Against ${modeOf(g.variant).botRef} (${modeOf(g.variant).levelBrief(opp.level)})` : `Against ${opp.name || 'Guest'}`;
    const d = document.createElement('div'); d.className = 'lg-detail';
    const n = Math.ceil(g.moves / 2);
    const turn = g.local ? `, ${COLOR_NAME[g.turn]} to move` : g.status === 'playing' ? `, ${g.turn === g.you ? 'your move' : 'their move'}` : '';
    d.textContent = `${kindOf(g)}${g.local ? '' : `You play ${COLOR_NAME[g.you]} · `}${n} move${n === 1 ? '' : 's'}${turn}`;
    what.append(a, d);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'primary';
    b.textContent = 'Resume';
    b.onclick = () => { $('resume-box').close(); go(gamePath(g.id, g.variant)); };
    li.append(thumb(g.variant, g.position, g.local ? 'w' : g.you), what, b);
    return li;
  }));
  $('resume-title').textContent = games.length === 1 ? 'Resume your game?' : 'Resume a game?';
  $('resume-box').showModal();
}
$('resume-later').onclick = () => $('resume-box').close();

// --- Start ---------------------------------------------------------------------------------------
nameChip($('name-chip'));
// Volume: the speaker opens a slider under it; a click elsewhere or Escape closes it
function showVolume() {
  const v = volume();
  $('volume').value = String(v);
  $('volume-text').textContent = `${v}%`;
  // The speaker draws no waves at 0 (with a cross), one up to 50, two above
  $('sound-toggle').dataset.level = v === 0 ? '0' : v <= 50 ? '1' : '2';
  $('sound-toggle').title = v === 0 ? 'Sound off' : `Volume ${v}%`;
}
function volumeOpen(open) {
  $('sound-pop').hidden = !open;
  $('sound-toggle').setAttribute('aria-expanded', String(open));
}
$('sound-toggle').onclick = () => volumeOpen($('sound-pop').hidden);
$('volume').oninput = e => { setVolume(e.target.value); showVolume(); };
$('volume').onchange = e => setVolume(e.target.value, { sample: true });   // on letting go: a move, to hear it
addEventListener('pointerdown', e => { if (!$('sound-pop').hidden && !e.target.closest('.sound-wrap')) volumeOpen(false); });
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('sound-pop').hidden) { volumeOpen(false); $('sound-toggle').focus(); } });
showVolume();
onName(() => { if (cur) render(); });
(async () => {
  const fresh = !currentName();
  route();
  if (fresh) await ensureName();   // first visit: choose a name, then carry on as anyone coming back
  if (!new URLSearchParams(location.search).get('g')) offerResume();
})();
