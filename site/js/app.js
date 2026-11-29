// The chess page: four places to go (New game, Live games, View games, and the game mode), and the
// game itself. Every game is kept by the server (online.js talks to it), against Stockfish too:
// Stockfish (engine.js) runs in this browser and its moves are sent like the player's, so anyone can
// watch, and a closed tab can carry on. chess.js knows the rules, chessground draws the board.
//
// Where you are is in the address: / (home), /#new, /#live, /#games, /#games/past, and /?g=<id> for
// a game (being played, watched, or finished and reviewed).
import { Chess } from '../vendor/chess.js';
import { Chessground } from '../vendor/chessground.js';
import { Engine, LEVELS } from './engine.js';
import { RATING, RATINGS, rate, accuracy, whiteChance, evalText } from './review.js';
import {
  getGame, joinGame, act, follow, clockText, timeText, bothTimes, createGame, gamePath, rematchButtons,
  followLobby, myGames, liveGames, pastGames, allSeats, seatFor,
} from './online.js';
import { nameChip, ensureName, currentName, onName } from './name.js';
import { thumb } from './boards/thumb.js';
import chessRules from './variants/chess.js';
import hexRules from './variants/hex.js';

const $ = id => document.getElementById(id);
const COLOR = { w: 'white', b: 'black' };
const COLOR_NAME = { w: 'White', b: 'Black' };
const SYMBOL = { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛' };
const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const MIN_THINK_MS = 350;   // even an instant reply waits this long, so you see your own move land
const REVIEWS = 'chess.reviews.v1';   // game id -> its analysis, kept in this browser (the newest 30)
const PREFS = 'chess.prefs.v1';       // the New game choices, and the watching switches
const otherSide = c => (c === 'w' ? 'b' : 'w');
const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private browsing: forgotten on reload */ } },
};
let prefs = store.get(PREFS, {});
const savePrefs = () => store.set(PREFS, prefs);

// --- The game on screen ------------------------------------------------------------------------
let cur = null;             // the game open: { id, you ('w' | 'b' | null: watching), view (the server's), at, stop, problem }
let game = new Chess();     // its moves, as played so far
let startFen = game.fen();
let view = null;            // how many moves are shown while looking back; null = the latest
let orientation = 'white';
let result = null;          // { score, winner, reason, text } once the game is over
let busy = false;           // Stockfish is thinking of its move
let request = 0;            // numbers each request, so an answer that arrives too late is ignored
let engineError = null;
let cardClosed = false;     // the result card was closed with "View the board"
let review = null;          // { key, positions: [{ score, best, turn, legal }] }: the finished game analysed
let reviewing = false;      // the review is on screen
let explore = null;         // in the review, a line you're trying: { from: ply, moves: [{ uci, san, fen }], at }
let analysing = 0;          // numbers each analysis run, so leaving the review stops it
let analyst = null;         // a full-strength Stockfish just for the review, started when first needed
let reviewError = null;
let liner = null;           // another for the top lines of the position on the board
let lineRequest = 0;
let lineState = { fen: null, lines: [], depth: 0 };
let notice = null;          // a one-off message for the status line
let pending = 0;            // your moves sent and not answered yet
let outbox = Promise.resolve();
let clockTimer = null, presenceTimer = null;

const engine = new Engine();
engine.ready.catch(e => { engineError = e.message || String(e); if (cur) render(); });

const board = Chessground($('board'), {
  orientation,
  coordinates: true,
  animation: { enabled: true, duration: 180 },
  highlight: { lastMove: true, check: true },
  movable: { free: false, showDests: true, events: { after: (from, to, meta) => onBoardMove(from, to, meta) } },
  // Premoves: a move made while it's the other side's turn waits (shown in red) and is played the
  // moment your turn comes, if it's legal then; a tap anywhere else cancels it
  premovable: { enabled: true, showDests: true, castle: true },
  draggable: { enabled: true, showGhost: true },
  drawable: { enabled: true, visible: true, eraseOnClick: true },
});

const uciOf = m => m.from + m.to + (m.promotion || '');
const gameKey = () => `${startFen}|${game.history().join(' ')}`;
const legalMoves = pos => {
  const dests = new Map();
  for (const m of pos.moves({ verbose: true })) dests.set(m.from, [...(dests.get(m.from) || []), m.to]);
  return dests;
};
const isBot = () => !!cur?.view.bot;
const playing = () => !!cur && cur.view.status === 'playing';
const level = () => cur?.view.level || 3;

// Who a side is: the name they chose ("(you)" after yours), or Stockfish and its level
function sideName(c, short = false) {
  if (!cur) return COLOR_NAME[c];
  const p = cur.view.players[c];
  if (p.bot) return short ? 'Stockfish' : `Stockfish · level ${p.level}, ${LEVELS[p.level - 1].name}`;
  if (!p.joined) return cur.you ? 'Waiting for an opponent…' : `Waiting (${COLOR_NAME[c]})`;
  const name = p.name || 'Guest';
  return c === cur.you && !short ? `${name} (you)` : name;
}
const possessive = c => (c === cur?.you ? 'Your' : `${sideName(c, true)}’s`);
// The other player, by name (a rematch not yet accepted: the player it's for)
const them = () => {
  if (!cur || !cur.you) return 'They';
  const p = cur.view.players[otherSide(cur.you)];
  return !p.joined && !p.bot ? cur.view.invitee || 'your opponent' : sideName(otherSide(cur.you), true);
};

// The position the board shows: the game's, or (in the review) a line you're trying
function shown() {
  const moves = game.history({ verbose: true });
  const ply = view === null ? moves.length : view;
  if (explore) {
    const m = explore.moves[explore.at - 1];
    const fen = m ? m.fen : ply === 0 ? startFen : moves[ply - 1].after;
    return { moves, ply, live: false, fen, last: m ? [m.uci.slice(0, 2), m.uci.slice(2, 4)] : null, exploring: true };
  }
  const last = moves[ply - 1];
  return { moves, ply, live: ply === moves.length, fen: ply === 0 ? startFen : last.after, last: last ? [last.from, last.to] : null, exploring: false };
}

function render() {
  if (!cur) return;
  const s = shown();
  const pos = s.live ? game : new Chess(s.fen);
  const mine = cur.you;
  const yourGame = s.live && !result && !engineError && !!mine && playing() && !reviewing;
  const yourTurn = yourGame && !busy && game.turn() === mine && pending === 0;
  if (!yourGame) board.cancelPremove();
  // In the review, either side's pieces move (trying a line); otherwise only yours, in play
  const free = reviewing && !pos.isGameOver();
  board.set({
    fen: s.fen,
    orientation,
    turnColor: COLOR[pos.turn()],
    lastMove: s.last || undefined,
    check: pos.inCheck(),
    movable: free
      ? { color: COLOR[pos.turn()], dests: legalMoves(pos) }
      : { color: yourGame ? COLOR[mine] : undefined, dests: yourTurn ? legalMoves(pos) : new Map() },
  });
  renderMoves(s.moves, s.ply);
  renderStatus(s);
  renderCard(s.live);
  renderPlayers(pos, s);
  renderReview(s);
  renderWatching(s);
  $('first').disabled = $('prev').disabled = s.ply === 0 && !explore;
  $('next').disabled = $('last').disabled = s.live || (explore && explore.at === explore.moves.length);
  // The buttons under the moves: what makes sense for this game, now
  const over = !!result;
  $('review-game').hidden = !over || reviewing || !s.moves.length;
  $('undo').hidden = !(isBot() && mine && playing());
  $('undo').disabled = !s.moves.some(m => m.color === mine) || pending > 0;
  $('resign').hidden = !(mine && playing());
  $('resign').disabled = isBot() ? s.moves.length === 0 : false;
  $('download').disabled = s.moves.length === 0;
  rematch.render();
  renderOnline();
  renderClocks();
  // Your turn has come: play the waiting premove, if it's legal now (chessground drops it if not,
  // and calls onBoardMove a moment later if it is)
  if (yourTurn) board.playPremove();
}

function renderMoves(moves, ply) {
  const list = $('moves');
  list.replaceChildren();
  let number = Number(startFen.split(' ')[5]) || 1;
  let row = null;
  moves.forEach((m, i) => {
    if (m.color === 'w' || !row) {
      row = document.createElement('li');
      const no = document.createElement('span');
      no.className = 'no';
      no.textContent = `${number}.`;
      row.append(no);
      if (m.color === 'b') row.append(document.createElement('span'));   // a game that starts with Black
      list.append(row);
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = m.san;
    b.dataset.ply = String(i + 1);
    if (i + 1 === ply && !explore) b.classList.add('current');
    if (explore && i + 1 === explore.from) b.classList.add('branch');
    const r = ratingOf(i, moves);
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
    if (m.color === 'b') { number++; row = null; }
  });
  if (result && result.score !== '*') {
    const end = document.createElement('li');
    end.className = 'result';
    end.textContent = result.score.replace(/1\/2/g, '½');
    list.append(end);
  }
  // Keep the current move visible by scrolling the list itself. (scrollIntoView would scroll the
  // whole page on a phone, pushing the board off the screen after every move.)
  const current = list.querySelector('.current');
  if (current) {
    const top = current.offsetTop - list.offsetTop, bottom = top + current.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  } else if (view === null) list.scrollTop = list.scrollHeight;
}

function renderStatus(s) {
  const status = $('status');
  status.classList.toggle('over', !!result && s.live);
  status.classList.toggle('broken', !!engineError && isBot());
  status.textContent = statusText(s);
}

function statusText(s) {
  if (cur.problem) return cur.problem;
  if (notice) return notice;
  if (engineError && isBot() && cur.you && playing()) return `Stockfish isn’t working: ${engineError}. Reload the page to try again.`;
  if (reviewing) return explore ? 'Trying a line of your own. “Back to the game” returns to it.' : result ? result.text : 'Game review';
  if (!s.live) return `Looking at move ${Math.ceil(s.ply / 2) || 'start'}. Press ⏭ to go back to the game.`;
  if (result) { const r = rematch.status(); return r ? `${result.text} ${r}` : result.text; }
  const v = cur.view, you = cur.you, turn = game.turn();
  if (v.status === 'waiting') {
    if (!you) return 'Waiting for a second player.';
    if (v.rematchOf) return `Waiting for ${them()} to accept the rematch.`;
    return 'Waiting for an opponent: your game is in Live games. You can also send the link below.';
  }
  if (isBot() && you) return busy || turn !== you ? 'Stockfish is thinking…' : game.inCheck() ? 'Check! Your move.' : 'Your move.';
  if (!you) return `${sideName(turn, true)} (${COLOR_NAME[turn]}) to move.`;
  let text = turn === you ? (game.inCheck() ? 'Check! Your move.' : 'Your move.') : `${them()}’s move.`;
  if (v.drawOffer === otherSide(you)) text = `${them()} offers a draw.`;
  else if (v.drawOffer === you) text += ' You’ve offered a draw.';
  return text;
}

function renderPlayers(pos, s) {
  // What each side has captured, from the moves themselves (counting what's missing from the
  // board would also count a pawn that promoted), and who's ahead on material on the board now
  const captured = { w: [], b: [] };
  s.moves.slice(0, s.ply).forEach(m => { if (m.captured) captured[m.color].push(m.captured); });
  if (s.exploring) explore.moves.slice(0, explore.at).forEach(m => { if (m.captured) captured[m.color].push(m.captured); });
  const onBoard = { w: 0, b: 0 };
  for (const row of pos.board()) for (const sq of row) if (sq && sq.type !== 'k') onBoard[sq.color] += VALUE[sq.type];
  const taken = side => {
    // ︎ asks for the plain-text form of each symbol, not an emoji
    const pieces = captured[side].sort((a, b) => VALUE[a] - VALUE[b]).map(t => SYMBOL[t] + '︎').join('');
    const ahead = onBoard[side] - onBoard[otherSide(side)];
    return pieces + (ahead > 0 ? ` +${ahead}` : '');
  };
  const bottom = orientation === 'white' ? 'w' : 'b';
  for (const [id, side] of [['bottom-player', bottom], ['top-player', otherSide(bottom)]]) {
    $(id).querySelector('.name').textContent = sideName(side);
    $(id).querySelector('.taken').textContent = taken(side);
  }
}

// --- Playing -----------------------------------------------------------------------------------
async function onBoardMove(from, to, meta) {
  if (reviewing) return tryMove(from, to);
  const piece = game.get(from);
  let promotion;
  if (piece && piece.type === 'p' && (to[1] === '8' || to[1] === '1')) {
    // A premoved promotion becomes a queen: there's no time to ask
    promotion = meta?.premove ? 'q' : await choosePromotion(cur.you);
    if (!promotion) return render();   // changed their mind: put the pawn back
  }
  try {
    game.move({ from, to, promotion });
  } catch {
    return render();
  }
  view = null;
  notice = null;
  cur.problem = null;
  send(from + to + (promotion || ''));
}

// A move to the server: shown at once, sent in order. If the server refuses one (say the game
// ended just then), the board goes back to the server's game.
function send(uci) {
  const id = cur.id;
  pending++;
  render();
  outbox = outbox.then(async () => {
    try {
      const v = await act(id, 'move', { move: uci });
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

// Against Stockfish, on its turn: it thinks here, and its move goes to the server like yours
function thinkIfItsTurn() {
  if (!cur || !isBot() || !cur.you || !playing() || result || engineError) return;
  if (game.turn() !== cur.view.bot || busy) return;
  engineMove();
}

async function engineMove() {
  const mine = ++request;
  const id = cur.id;
  busy = true;
  render();
  const settings = LEVELS[level() - 1];
  const started = Date.now();
  let uci = null;
  if (settings.random && Math.random() < settings.random) {
    const legal = game.moves({ verbose: true });
    const m = legal[Math.floor(Math.random() * legal.length)];
    uci = m && uciOf(m);
  } else {
    try {
      uci = await engine.bestMove(game.fen(), settings);
    } catch (e) {
      if (mine === request) { engineError = e.message || String(e); busy = false; render(); }
      return;
    }
  }
  const wait = MIN_THINK_MS - (Date.now() - started);
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  if (mine !== request || !cur || cur.id !== id) return;   // taken back, or another game opened, while it thought
  busy = false;
  if (!uci) return render();
  try { game.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); } catch { return render(); }
  view = null;
  send(uci);
}

function stopEngine() {
  request++;
  if (busy) engine.stop();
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
  const have = game.history({ verbose: true }).map(uciOf);
  const ahead = !force && pending > 0 && v.moves.length <= have.length && v.moves.every((m, i) => m === have[i]);
  if (!ahead && (startFen !== v.start || have.join(' ') !== v.moves.join(' '))) {
    const g = new Chess(v.start);
    for (const m of v.moves) g.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] });
    // A move taken back: Stockfish's thinking about the old position is no longer wanted
    if (v.moves.length < have.length) stopEngine();
    game = g;
    startFen = v.start;
    if (view !== null && view > v.moves.length) view = null;
  }
  for (const c of ['w', 'b']) game.setHeader(COLOR_NAME[c], v.players[c].bot ? `Stockfish level ${v.players[c].level}` : v.players[c].name || '?');
  game.setHeader('Event', v.bot ? 'Game against Stockfish' : 'Casual game');
  game.setHeader('Site', 'chess.pacificfish.ca');
  game.setHeader('Date', pgnDate(v.created));
  result = resultOf(v);
  game.setHeader('Result', result && result.score !== '*' ? result.score : '*');
  if (result && !wasOver) { cardClosed = false; stopEngine(); }
  if (result && !review) review = savedReview();
  render();
  thinkIfItsTurn();
}

const pgnDate = t => { const d = new Date(t || Date.now()); return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`; };

function resultOf(v) {
  if (v.status === 'aborted' && v.result?.reason === 'declined') return { score: '*', winner: null, reason: 'aborted', text: `${them()} declined the rematch.` };
  if (v.status === 'aborted') return { score: '*', winner: null, reason: 'aborted', text: 'The game was called off.' };
  if (v.status !== 'over' || !v.result) return null;
  const { winner, reason } = v.result, you = cur.you;
  const score = winner === 'w' ? '1-0' : winner === 'b' ? '0-1' : '1/2-1/2';
  const name = c => sideName(c, true);
  const wins = w => (w === you ? 'You win!' : you ? `${name(w)} wins.` : `${name(w)} (${COLOR_NAME[w]}) wins.`);
  const loser = winner && otherSide(winner);
  const texts = {
    checkmate: () => `Checkmate. ${wins(winner)}`,
    resign: () => (loser === you ? `You resigned. ${name(winner)} wins.` : you ? `${name(loser)} resigned. You win!` : `${name(loser)} resigned. ${name(winner)} wins.`),
    time: () => (loser === you ? 'Your time ran out.' : you ? `${name(loser)} ran out of time. You win!` : `${name(loser)} ran out of time. ${name(winner)} wins.`),
    agreement: () => 'A draw, by agreement.',
    stalemate: () => 'Stalemate: a draw.',
    material: () => 'A draw: neither side has enough pieces left to checkmate.',
    repetition: () => 'A draw by repetition: the same position came up three times.',
    fifty: () => 'A draw by the fifty-move rule.',
  };
  return { score, winner, reason, text: (texts[reason] || (() => 'The game is over.'))() };
}

// The card over the board: shown while you're at the end of a finished game, until you close it
const REASONS = {
  checkmate: 'By checkmate.', resign: 'By resignation.', time: 'On time.', agreement: 'By agreement.',
  stalemate: 'Stalemate: no legal moves, but no check.', material: 'Neither side can checkmate any more.',
  repetition: 'The same position came up three times.', fifty: 'Fifty moves with no capture or pawn move.', aborted: 'Called off.',
};
function renderCard(live) {
  const box = $('gameover');
  box.hidden = !(result && live && !cardClosed && !reviewing);
  if (box.hidden) return;
  const card = box.querySelector('.go-card');
  const you = cur.you;
  const outcome = !result.winner || !you ? 'draw' : result.winner === you ? 'win' : 'loss';
  card.className = `go-card ${outcome}`;
  $('go-title').textContent = result.reason === 'aborted' ? 'Called off'
    : !result.winner ? 'Draw'
    : you ? (outcome === 'win' ? 'You win!' : `${sideName(result.winner, true)} wins`)
    : `${sideName(result.winner, true)} wins`;
  $('go-score').textContent = result.score === '*' ? '' : result.score.replace(/1\/2/g, '½');
  const moves = Math.ceil(game.history().length / 2);
  const length = `${moves} move${moves === 1 ? '' : 's'}`;
  const how = REASONS[result.reason] || result.text;
  $('go-reason').textContent = isBot() ? `${how} Level ${level()}, ${length}.` : `${how} ${bothTimes(cur.view.times)}, ${length}.`;
  $('go-review').hidden = !game.history().length;
  $('go-again').hidden = !(isBot() && you);
}

// In order after any moves still on their way (a Stockfish move sent a moment ago, say)
function after(action) {
  const id = cur.id;
  outbox = outbox.then(async () => {
    try { applyView(await act(id, action), true); } catch (e) { if (cur && cur.id === id) { cur.problem = e.message; render(); } }
  });
}

function takeBack() {
  if (!cur || !isBot()) return;
  stopEngine();
  board.cancelPremove();
  after('undo');
}

async function resign() {
  if (!cur || !playing()) return;
  const who = isBot() ? 'Stockfish' : them();
  if (!(await confirmBox(`Resign this game? ${who} will be given the win.`, 'Resign'))) return;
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
  if (v.variant !== 'chess') return location.replace(gamePath(id, v.variant) + (join ? '&join=1' : ''));
  if (!v.you && v.status === 'waiting') {
    const side = v.players.w.joined ? 'b' : 'w';
    const maker = v.players[otherSide(side)].name || 'Someone';
    const times = !v.times ? 'no clock'
      : timeText(v.times[side]) === timeText(v.times[otherSide(side)]) ? `${timeText(v.times[side])} each`
      : `you ${timeText(v.times[side])}, them ${timeText(v.times[otherSide(side)])}`;
    if (!join && !(await confirmBox(`${maker} invites you to play ${COLOR_NAME[side]} (${times}). Play?`, 'Play'))) return go('/');
    try {
      await joinGame(id);
      v = await getGame(id);
    } catch (e) {
      return gameProblem(`Couldn’t join that game: ${e.message}`);
    }
  }
  cur = { id, you: v.you, view: v, at: performance.now(), stop: null, problem: null };
  game = new Chess(v.start);
  startFen = v.start;
  orientation = v.you === 'b' ? 'black' : 'white';
  cardClosed = false;
  view = null;
  review = null;
  reviewing = false;
  explore = null;
  pending = 0;
  outbox = Promise.resolve();   // (a Stockfish that broke stays broken: engineError isn't reset here)
  document.body.classList.toggle('watching', !v.you);
  cur.stop = follow(id, w => applyView(w));
  applyView(v, true);
  clockTimer = setInterval(renderClocks, 200);
  // Being there counts (a player's page keeps the game in View games while it's open)
  if (v.you) presenceTimer = setInterval(() => { if (playing()) getGame(id).catch(() => {}); }, 10 * 60_000);
}

function gameProblem(text) {
  cur = null;
  $('status').textContent = text;
  document.body.classList.add('no-game');
}

function closeGame() {
  document.body.classList.remove('no-game', 'watching', 'reviewing', 'eval-on');
  board.setAutoShapes([]);   // shapes left on a hidden board are drawn at NaN when it's measured at 0 × 0
  board.setShapes([]);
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
  $('ob-link-row').hidden = !(v.status === 'waiting') || !!v.rematchOf;   // a rematch is for them only: no link to send
  $('ob-link').value = `${location.origin}/?g=${cur.id}`;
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
  const bottom = orientation === 'white' ? 'w' : 'b';
  for (const [id, side] of [['bottom-player', bottom], ['top-player', otherSide(bottom)]]) {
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
  current: () => (cur && !cur.view.bot ? cur : null),
  open: (id, variant) => (variant !== 'chess' ? location.assign(gamePath(id, variant)) : go(gamePath(id, 'chess'))),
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
    if (lines) { if (lineState.fen !== s.fen) wantLines(s.fen); renderLines(); } else if (lineState.fen) stopLines();
  }
}
$('watch-eval').onchange = e => { prefs.watchEval = e.target.checked; savePrefs(); render(); };
$('watch-lines').onchange = e => { prefs.watchLines = e.target.checked; savePrefs(); render(); };

// --- The game review -----------------------------------------------------------------------------
// Every position of the finished game is analysed at full strength (one at a time, saving as it
// goes, so a reload carries on where it stopped), and each move is rated by how much of the mover's
// winning chances it gave away (review.js). The analysis is kept in this browser.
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

async function startReview() {
  if (!result || !game.history().length) return;
  reviewing = true;
  cardClosed = true;
  reviewError = null;
  explore = null;
  if (view === null) view = 0;   // start from the beginning, like reading the game through
  if (!review) review = savedReview() || { key: gameKey(), positions: [] };
  render();
  const mine = ++analysing;
  analyst ||= new Engine();
  const fens = [startFen, ...game.history({ verbose: true }).map(m => m.after)];
  for (let i = review.positions.length; i < fens.length; i++) {
    const pos = new Chess(fens[i]);
    let found;
    if (pos.isCheckmate()) found = { score: { mate: 0 }, best: null };   // the side to move is mated
    else if (pos.isStalemate() || pos.isInsufficientMaterial()) found = { score: { cp: 0 }, best: null };
    else {
      try {
        found = await analyst.analyse(fens[i]);
      } catch (e) {
        if (mine === analysing) { reviewError = e.message || String(e); render(); }
        return;
      }
    }
    if (mine !== analysing) return;   // the review was left meanwhile
    review.positions.push({ ...found, turn: pos.turn(), legal: pos.moves().length });
    keepReview();
    render();
  }
}

// Trying a line in the review: a move from the position on the board. From a game position it
// starts a line there; inside a line, it carries on from where you are (cutting what came after).
async function tryMove(from, to) {
  const s = shown();
  const pos = new Chess(s.fen);
  const piece = pos.get(from);
  let promotion;
  if (piece && piece.type === 'p' && (to[1] === '8' || to[1] === '1')) {
    promotion = await choosePromotion(piece.color);
    if (!promotion) return render();
  }
  let m;
  try { m = pos.move({ from, to, promotion }); } catch { return render(); }
  addToLine(s, [{ uci: uciOf(m), san: m.san, fen: pos.fen(), color: m.color, captured: m.captured }]);
}

function addToLine(s, moves) {
  if (!explore) explore = { from: s.ply, moves: [], at: 0 };
  explore.moves = [...explore.moves.slice(0, explore.at), ...moves];
  explore.at = explore.moves.length;
  render();
}

// A move inside one of the top lines: plays the line up to it, as a line of your own
function playLine(fen, pv, upto) {
  const s = shown();
  if (s.fen !== fen) return;
  const pos = new Chess(fen);
  const moves = [];
  for (const uci of pv.slice(0, upto + 1)) {
    let m;
    try { m = pos.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); } catch { break; }
    moves.push({ uci, san: m.san, fen: pos.fen(), color: m.color, captured: m.captured });
  }
  if (moves.length) addToLine(s, moves);
}

function leaveLine() { if (explore) { view = explore.from; explore = null; render(); } }

function renderExplore() {
  const box = $('rv-explore');
  box.hidden = !explore;
  if (!explore) return;
  const out = $('rv-explore-moves');
  out.replaceChildren();
  let number = Math.floor(explore.from / 2) + (Number(startFen.split(' ')[5]) || 1);
  explore.moves.forEach((m, i) => {
    if (m.color === 'w') out.append(`${number}. `);
    else if (i === 0) out.append(`${number}… `);
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = m.san;
    b.dataset.at = String(i + 1);
    if (i + 1 === explore.at) b.classList.add('current');
    out.append(b, ' ');
    if (m.color === 'b') number++;
  });
}
$('rv-explore-moves').onclick = e => { const b = e.target.closest('button[data-at]'); if (b && explore) { explore.at = Number(b.dataset.at); render(); } };
$('rv-back').onclick = leaveLine;

// The top three lines for a position: asked for when the position on the board changes, shown
// as Stockfish searches deeper. The search for the position before is stopped first.
function wantLines(fen) {
  if (lineState.fen === fen) return;
  const mine = ++lineRequest;
  lineState = { fen, lines: [], depth: 0 };
  if (new Chess(fen).isGameOver()) { lineState.over = true; return; }
  liner ||= new Engine();
  liner.stop();
  const still = () => mine === lineRequest;
  liner.lines(fen, {}, (lines, depth) => { if (still()) { lineState = { fen, lines, depth }; renderLines(); } })
    .then(lines => { if (still() && lines.length) { lineState = { ...lineState, lines, done: true }; renderLines(); } })
    .catch(e => { if (still()) { lineState = { ...lineState, error: e.message || String(e) }; renderLines(); } });
}

function stopLines() {
  lineRequest++;
  lineState = { fen: null, lines: [], depth: 0 };
  if (liner) liner.stop();
}

// A line of moves as people write them, each move a button that plays the line up to it
function lineButtons(fen, pv, plies = 9) {
  const pos = new Chess(fen);
  let number = Number(fen.split(' ')[5]) || 1;
  const out = document.createElement('span');
  out.className = 'rv-pv';
  pv.slice(0, plies).every((uci, i) => {
    const turn = pos.turn();
    let m;
    try { m = pos.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); } catch { return false; }
    if (turn === 'w') out.append(`${number}. `);
    else if (i === 0) out.append(`${number}… `);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pv-move';
    b.textContent = m.san;
    b.onclick = () => { if (!reviewing) return; playLine(fen, pv, i); };
    b.disabled = !reviewing;
    out.append(b, ' ');
    if (turn === 'b') number++;
    return true;
  });
  if (pv.length > plies) out.append('…');
  return out;
}

function renderLines() {
  const box = $('rv-lines');
  box.replaceChildren();
  const head = document.createElement('p');
  head.className = 'rv-lines-head';
  const { fen, lines, depth, over, error } = lineState;
  if (!fen) return;
  if (error) head.textContent = `Stockfish isn’t working: ${error}.`;
  else if (over) head.textContent = 'No moves to suggest: the game is over here.';
  else head.textContent = depth ? `Top lines · depth ${depth}` : 'Top lines · thinking…';
  box.append(head);
  const turn = fen.split(' ')[1];
  for (const line of lines) {
    const row = document.createElement('div');
    row.className = 'rv-line';
    const score = document.createElement('span');
    const text = evalText(line.score, turn);
    score.className = `rv-score ${/^−/.test(text) ? 'black' : 'white'}`;
    score.textContent = text;
    row.append(score, lineButtons(fen, line.pv));
    box.append(row);
  }
  // While trying a line, or watching with the bar on, the bar follows the best line's score; in your
  // line, an arrow shows Stockfish's best move
  if (explore || (!reviewing && !cur?.you && prefs.watchEval)) drawBar(lines[0]?.score, turn);
  if (explore && reviewing) bestArrow();
}
function bestArrow() {
  const pv = lineState.lines[0]?.pv;
  board.setAutoShapes(pv?.[0] && lineState.fen === shown().fen ? [{ orig: pv[0].slice(0, 2), dest: pv[0].slice(2, 4), brush: 'blue' }] : []);
}

function leaveReview() {
  stopLines();
  analysing++;
  if (analyst) analyst.stop();
  reviewing = false;
  explore = null;
  view = null;
  render();
}

function dropReview() {
  stopLines();
  analysing++;
  if (analyst) analyst.stop();
  review = null;
  reviewing = false;
  explore = null;
}

// Move i's rating (0 = the first move), once the positions either side of it are analysed
function ratingOf(i, moves) {
  const p = review && review.positions;
  if (!p || !p[i + 1]) return null;
  const m = moves[i];
  return rate(p[i], p[i + 1], uciOf(m), p[i].legal);
}

// A move in UCI form ("g1f3") as people write it ("Nf3"), in the position it's played from
function san(fen, uci) {
  try { return new Chess(fen).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }).san; } catch { return uci; }
}

// The evaluation bar: White's chances in a position, from a score for the side to move
// (no score yet: level, with no number)
function drawBar(score, turn) {
  const bar = $('evalbar');
  const white = score ? whiteChance(score, turn) : 50;
  bar.classList.toggle('flipped', orientation === 'black');
  bar.classList.toggle('black-ahead', white < 50);
  bar.querySelector('.fill').style.height = `${white}%`;
  bar.querySelector('.score').textContent = score ? evalText(score, turn).replace(/^[+−]/, '') : '';
}

// The evaluation bar outside the review: in your game against Stockfish if you chose it, or when
// watching with the switch on. A Stockfish of its own judges the position on the board, a fresh
// question each time it changes (a question still being answered is stopped, its answer dropped).
const showEval = () => !!cur && !reviewing && (cur.you ? isBot() && cur.view.evalBar : !!prefs.watchEval);
let evaler = null, evalBusy = false;
let evalState = { fen: null };
function wantEval(fen) {
  if (evalState.fen !== fen) {
    const g = new Chess(fen);
    evalState = { fen, turn: g.turn(), score: g.isCheckmate() ? { mate: 0 } : g.isDraw() || g.isStalemate() ? { cp: 0 } : null };
    if (!evalState.score) askEval();
  }
  drawBar(evalState.score, evalState.turn);
}
async function askEval() {
  if (evalBusy) { evaler.stop(); return; }   // the loop below asks again, about where the board is now
  evalBusy = true;
  evaler ||= new Engine();
  try {
    for (;;) {
      const st = evalState;
      if (!st.fen || st.score || !showEval()) break;
      const r = await evaler.analyse(st.fen, { depth: 14, movetime: 400 });
      if (evalState !== st) continue;
      if (!r.score) break;
      evalState = { ...st, score: r.score };
      if (showEval()) drawBar(evalState.score, evalState.turn);
    }
  } catch { /* Stockfish not working: the bar just stays level */ } finally { evalBusy = false; }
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
    if (live && !(prefs.watchLines && !cur.you)) wantEval(s.fen);
    else if (live && lineState.lines[0]) drawBar(lineState.lines[0].score, s.fen.split(' ')[1]);
    return;
  }
  const { moves, ply } = s;
  $('rv-lines').hidden = false;
  renderExplore();
  const positions = review ? review.positions : [];
  const total = moves.length + 1;
  const fullMoves = Math.ceil(moves.length / 2);

  // Progress while it works
  const progress = $('rv-progress');
  progress.hidden = positions.length >= total && !reviewError;
  progress.querySelector('span').textContent = reviewError
    ? `Stockfish isn’t working: ${reviewError}. Reload the page to try again.`
    : `Analysing move ${Math.min(Math.floor(positions.length / 2) + 1, fullMoves)} of ${fullMoves}…`;
  progress.querySelector('progress').value = positions.length / total;

  if (lineState.fen !== s.fen) { wantLines(s.fen); renderLines(); }
  const verdict = $('rv-verdict');
  const shapes = [];
  verdict.style.removeProperty('--rc');
  if (explore) {
    // Your own line: Stockfish's top lines judge it, and the bar follows the best one
    const m = explore.moves[explore.at - 1];
    verdict.textContent = m ? `After ${m.san} in your line.` : 'Make a move to start a line.';
    drawBar(lineState.lines[0]?.score, s.fen.split(' ')[1]);
    bestArrow();
  } else {
    // The evaluation bar: White's chances in the position on the board
    const here = positions[ply];
    drawBar(here && here.score, here && here.turn);
    // The verdict on the move just played, and an arrow for what Stockfish would have played
    const fens = [startFen, ...moves.map(m => m.after)];
    const r = ply > 0 ? ratingOf(ply - 1, moves) : null;
    if (ply === 0) verdict.textContent = 'The starting position. Step through the moves with ▶ or the arrow keys.';
    else if (!r) verdict.textContent = `${moves[ply - 1].san}: still being analysed…`;
    else {
      const m = moves[ply - 1], before = positions[ply - 1], label = RATING[r.rating].label.toLowerCase();
      verdict.replaceChildren();
      verdict.style.setProperty('--rc', `var(--r-${r.rating})`);
      const head = document.createElement('span');
      const b = document.createElement('b');
      b.textContent = `${m.san}${RATING[r.rating].symbol}`;
      const what = r.forced ? ' was the only move.' : r.rating === 'best' ? ' was the best move.'
        : ` was ${/^[aeiou]/.test(label) ? 'an' : 'a'} ${label}.`;
      head.append(`${possessive(m.color)} `, b, what);
      const line = document.createElement('span');
      line.className = 'best';
      const now = positions[ply];
      const evalNow = !now ? '' : now.score && now.score.mate === 0 ? 'Checkmate.' : `Evaluation ${evalText(now.score, now.turn)}.`;
      line.textContent = [r.rating !== 'best' && before.best ? `Best was ${san(fens[ply - 1], before.best)}.` : '', evalNow].filter(Boolean).join(' ');
      verdict.append(head, line);
      if (r.rating !== 'best' && before.best) shapes.push({ orig: before.best.slice(0, 2), dest: before.best.slice(2, 4), brush: 'green' });
      // The move's badge on the corner of the square it landed on (drawn by chessground in a
      // 100 × 100 box over the square; colours come from the stylesheet, as the security policy
      // allows no inline styles)
      shapes.push({ orig: m.to, customSvg: { html: `<g class="sq-badge" data-rating="${r.rating}"><circle cx="82" cy="18" r="17"/><text x="82" y="19">${RATING[r.rating].badge}</text></g>` } });
    }
    board.setAutoShapes(shapes);
  }

  // The graph: White's chances move by move, with the poor moves marked and the current one lit
  const svg = $('rv-graph');
  const x = i => (moves.length ? (i / moves.length) * 100 : 0);
  const y = p => 32 - (p / 100) * 32;
  const points = positions.map((p, i) => `${x(i).toFixed(2)},${y(whiteChance(p.score, p.turn)).toFixed(2)}`);
  let marks = '';
  for (let i = 0; i < moves.length; i++) {
    const ri = ratingOf(i, moves);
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
  for (let i = 0; i < moves.length; i++) {
    const ri = ratingOf(i, moves);
    if (!ri) continue;
    const side = sides.find(t => t.c === moves[i].color);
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
  head.append(row([['', null, 'th'], ...sides.map(t => [`${t.name} (${COLOR[t.c]})`, null, 'th'])]));
  const body = document.createElement('tbody');
  body.append(row([['Accuracy'], ...sides.map(t => [acc(t)])], 'acc'));
  for (const rt of RATINGS) body.append(row([[rt.label, rt.id, 'td', 'label'], ...sides.map(t => [String(t.counts[rt.id] || 0), t.counts[rt.id] ? rt.id : null])]));
  table.append(head, body);
}

// --- Boxes -----------------------------------------------------------------------------------------
function choosePromotion(color) {
  const box = $('promotion');
  for (const p of box.querySelectorAll('piece')) p.className = `${p.className.split(' ')[0]} ${COLOR[color] || 'white'}`;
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

function downloadPgn() {
  const blob = new Blob([game.pgn() + '\n'], { type: 'application/x-chess-pgn' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `chess-${(game.getHeaders().Date || 'game').replace(/\./g, '-')}.pgn`;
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
  const total = game.history().length;
  view = ply >= total ? null : Math.max(0, ply);
  render();
}
const shownPly = () => (explore ? explore.at : view === null ? game.history().length : view);

$('first').onclick = () => (explore ? leaveLine() : show(0));
$('prev').onclick = () => show(shownPly() - 1);
$('next').onclick = () => show(shownPly() + 1);
$('last').onclick = () => show(Infinity);
$('moves').onclick = e => { const b = e.target.closest('button[data-ply]'); if (b) { explore = null; show(Number(b.dataset.ply)); } };
document.addEventListener('keydown', e => {
  if (!cur || document.querySelector('dialog[open]') || e.target.closest('input, textarea, select')) return;
  const keys = { ArrowLeft: () => show(shownPly() - 1), ArrowRight: () => show(shownPly() + 1), Home: () => (explore ? leaveLine() : show(0)), End: () => show(Infinity) };
  if (keys[e.key]) { e.preventDefault(); keys[e.key](); }
});

$('go-review').onclick = startReview;
$('review-game').onclick = startReview;
$('rv-exit').onclick = leaveReview;
$('rv-graph').onclick = e => {
  const r = e.currentTarget.getBoundingClientRect();
  explore = null;
  show(Math.round(((e.clientX - r.left) / r.width) * game.history().length));
};
$('go-new').onclick = () => { const a = rematch.cardAction(); if (a) rematch.click(a); else go('/#new'); };
$('go-again').onclick = () => startGame({ against: 'bot', color: cur.you, level: level(), evalBar: !!cur.view.evalBar });
$('go-close').onclick = () => { cardClosed = true; render(); };
$('undo').onclick = takeBack;
$('flip').onclick = () => { orientation = orientation === 'white' ? 'black' : 'white'; render(); };
$('download').onclick = downloadPgn;
$('resign').onclick = resign;
$('ob-copy').onclick = () => {
  const done = () => { $('ob-copy').textContent = 'Copied!'; setTimeout(() => { $('ob-copy').textContent = 'Copy link'; }, 1500); };
  navigator.clipboard?.writeText($('ob-link').value).then(done, () => $('ob-link').select()) ?? $('ob-link').select();
};
$('ob-draw').onclick = () => onlineAction('draw');
$('ob-accept').onclick = () => onlineAction('draw');
$('ob-decline').onclick = () => onlineAction('decline');
$('ob-abort').onclick = () => onlineAction('abort', ['Call off this game? It won’t count for either side.', 'Call off']);

// --- The places: home, New game, Live games, View games ----------------------------------------
const VIEWS = ['home', 'new', 'live', 'past', 'game'];
let leaving = [];   // what to stop when the page shown changes (live lists)
function showView(name) {
  for (const v of VIEWS) $(`v-${v}`).hidden = v !== name;
  $('menu').hidden = name === 'home';
  for (const a of document.querySelectorAll('#menu [data-view]')) a.classList.toggle('here', a.dataset.view === name);
  document.body.dataset.view = name;
  for (const stop of leaving.splice(0)) stop();
  if (name !== 'game') closeGame();
  // A board drawn while hidden measures 0 × 0: measure it again once it shows
  if (name === 'game') requestAnimationFrame(() => board.redrawAll());
}

// Where the address says to be
function route() {
  const params = new URLSearchParams(location.search);
  const id = params.get('g');
  if (id) {
    const join = params.get('join') === '1';
    if (join) history.replaceState(null, '', gamePath(id, 'chess'));   // a reload shouldn't join again
    if (!cur || cur.id !== id) openGame(id, { join });
    return;
  }
  const h = location.hash.replace(/^#/, '');
  if (h === 'new') return showNew();
  if (h === 'live') return showLive();
  if (h === 'past' || h === 'games/past') return showPast();
  if (h === 'games') return showLive();   // the old View games > Live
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

// New game: against a person (the default) or Stockfish
function showNew() {
  showView('new');
  const f = $('new-form');
  const p = prefs.new || {};
  if (p.against) f.querySelector(`input[name=against][value="${p.against}"]`).checked = true;
  if (p.side) f.querySelector(`input[name=side][value="${p.side}"]`).checked = true;
  if (p.tc && f.querySelector(`input[name=tc][value="${p.tc}"]`)) f.querySelector(`input[name=tc][value="${p.tc}"]`).checked = true;
  if (p.level) $('level').value = String(p.level);
  $('ng-eval').checked = !!p.evalBar;
  $('ng-error').textContent = '';
  syncNew();
}
function syncNew() {
  const f = $('new-form');
  const bot = f.querySelector('input[name=against]:checked').value === 'bot';
  $('ng-bot').hidden = !bot;
  $('ng-person').hidden = bot;
  const tc = f.querySelector('input[name=tc]:checked').value;
  $('ng-custom').hidden = tc !== 'custom';
  const same = $('ng-same').checked;
  $('ng-black-row').hidden = same;
  $('ng-w-label').textContent = same ? 'Both sides' : 'White';
  if (same) { $('ng-b-min').value = $('ng-w-min').value; $('ng-b-inc').value = $('ng-w-inc').value; }
  $('level-name').textContent = `${$('level').value}: ${LEVELS[$('level').value - 1].name}`;
}
$('new-form').addEventListener('input', syncNew);
$('new-form').addEventListener('change', syncNew);
$('new-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.currentTarget;
  const against = f.querySelector('input[name=against]:checked').value;
  const side = f.querySelector('input[name=side]:checked').value;
  const tc = f.querySelector('input[name=tc]:checked').value;
  prefs.new = { against, side, tc, level: Number($('level').value), evalBar: $('ng-eval').checked };
  savePrefs();
  let times = null;
  if (tc === 'custom') {
    const n = id => Number($(id).value);
    times = { w: { minutes: n('ng-w-min'), increment: n('ng-w-inc') }, b: { minutes: n('ng-b-min'), increment: n('ng-b-inc') } };
  } else if (tc !== 'none') {
    const [minutes, increment] = tc.split('+').map(Number);
    times = { w: { minutes, increment }, b: { minutes, increment } };
  }
  const settings = against === 'bot'
    ? { against, color: side, level: Number($('level').value), evalBar: $('ng-eval').checked }
    : { against, color: side, times };
  $('ng-start').disabled = true;
  try { await startGame(settings); } catch (err) { $('ng-error').textContent = err.message; } finally { $('ng-start').disabled = false; }
});

async function startGame(settings) {
  const r = await createGame({ variant: 'chess', ...settings });
  go(gamePath(r.id, 'chess'));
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

// Games in lists: being played (in Live games, a picture of each as it was when the page opened), and past games
function card(g, { past = false } = {}) {
  const a = document.createElement('a');
  a.className = 'game-card';
  a.href = gamePath(g.id, g.variant);
  a.dataset.id = g.id;
  if (g.variant === 'chess') a.dataset.nav = '';   // hex games open on their own page
  a.append(thumb(g.variant, g.position));
  const who = document.createElement('div');
  who.className = 'gc-who';
  const name = c => (g.players[c].bot ? `Stockfish ${g.players[c].level}` : g.players[c].name || '?');
  for (const c of ['w', 'b']) {
    const line = document.createElement('span');
    line.className = `gc-side ${c}`;
    if (past && g.result?.winner === c) line.classList.add('won');
    line.textContent = name(c);
    who.append(line);
  }
  const detail = document.createElement('div');
  detail.className = 'gc-detail';
  const kind = g.variant === 'hex' ? 'Hexagonal · ' : '';
  const moves = `${Math.ceil(g.moves / 2)} move${Math.ceil(g.moves / 2) === 1 ? '' : 's'}`;
  if (past) {
    const r = g.result || {};
    const how = { checkmate: 'checkmate', resign: 'resignation', time: 'time', agreement: 'agreement', stalemate: 'stalemate', material: 'material', repetition: 'repetition', fifty: 'fifty moves' }[r.reason] || r.reason;
    const what = r.winner ? `${name(r.winner)} won by ${how}` : `Draw by ${how}`;
    detail.textContent = `${kind}${what} · ${moves} · ${new Date(g.ended).toLocaleDateString()}`;
  } else {
    const clock = g.players.w.bot || g.players.b.bot ? 'vs Stockfish' : bothTimes(g.times);
    detail.textContent = `${kind}${clock} · ${moves}, ${COLOR_NAME[g.turn]} to move`;
  }
  a.append(who, detail);
  return a;
}

// A game waiting for an opponent: like the cards below it, with the starting position seen from the
// side you'd play, and Play (the whole card plays)
const START = { chess: chessRules.start(), hex: hexRules.start() };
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
  detail.textContent = `${g.variant === 'hex' ? 'Hexagonal · ' : ''}You’d play ${COLOR_NAME[g.side]} · ${bothTimes(g.times)}`;
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'primary';
  b.textContent = 'Play';
  b.onclick = play;
  box.append(thumb(g.variant, START[g.variant] || START.chess, g.side), who, detail, b);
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

// Change game mode: chess here, hexagonal chess on its own page (and more, later)
const MODES = [
  { id: 'chess', name: 'Chess', about: 'The usual game, on 64 squares. Play a person or Stockfish.', href: '/', state: chessRules.start() },
  { id: 'hex', name: 'Hexagonal chess', about: 'Gliński’s game on 91 hexagons, with three bishops each.', href: '/hex', state: hexRules.start() },
];
function openModes() {
  const list = $('mode-list');
  list.replaceChildren(...MODES.map(m => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `mode${m.id === 'chess' ? ' here' : ''}`;
    b.dataset.mode = m.id;
    const text = document.createElement('span');
    text.className = 'mode-text';
    const n = document.createElement('b'); n.textContent = m.name + (m.id === 'chess' ? ' (now)' : '');
    const p = document.createElement('span'); p.textContent = m.about;
    text.append(n, p);
    b.append(thumb(m.id, m.state), text);
    b.onclick = () => { if (m.id === 'chess') $('mode-box').close(); else location.assign(m.href); };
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
  games = games.filter(g => g.variant === 'chess' || g.variant === 'hex');
  if (!games.length || cur) return;
  const list = $('resume-list');
  list.replaceChildren(...games.slice(0, 5).map(g => {
    const li = document.createElement('li');
    const what = document.createElement('div');
    what.className = 'lg-what';
    const a = document.createElement('div'); a.className = 'lg-who';
    const opp = g.players[otherSide(g.you)];
    a.textContent = g.status === 'waiting' ? 'Your game, waiting for an opponent' : opp.bot ? `Against Stockfish (level ${opp.level})` : `Against ${opp.name || 'Guest'}`;
    const d = document.createElement('div'); d.className = 'lg-detail';
    const moves = Math.ceil(g.moves / 2);
    d.textContent = `${g.variant === 'hex' ? 'Hexagonal · ' : ''}You play ${COLOR_NAME[g.you]} · ${moves} move${moves === 1 ? '' : 's'}${g.status === 'playing' ? `, ${g.turn === g.you ? 'your move' : 'their move'}` : ''}`;
    what.append(a, d);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'primary';
    b.textContent = 'Resume';
    b.onclick = () => { $('resume-box').close(); if (g.variant === 'chess') go(gamePath(g.id, 'chess')); else location.assign(gamePath(g.id, g.variant)); };
    li.append(thumb(g.variant, g.position, g.you), what, b);
    return li;
  }));
  $('resume-title').textContent = games.length === 1 ? 'Resume your game?' : 'Resume a game?';
  $('resume-box').showModal();
}
$('resume-later').onclick = () => $('resume-box').close();

// --- Start ---------------------------------------------------------------------------------------
nameChip($('name-chip'));
onName(() => { if (cur) render(); });
(async () => {
  const fresh = !currentName();
  route();
  if (fresh) await ensureName();   // first visit: choose a name, then carry on as anyone coming back
  if (!new URLSearchParams(location.search).get('g')) offerResume();
})();
