// The game modes the page plays (Change game mode): for each, its rules (variants/), its board, its
// bot and how the review judges it. app.js talks to every mode the same way, through this:
//
//   rules              the variant module (start, turn, legal, replay; see variants/index.js)
//   board()            the board, made the first time it's needed (see the adapters below)
//   engine()           a new engine: bestMove(pos, level), analyse(pos), evaluate(pos), lines(pos, onProgress), stop()
//                      pos is { start, moves, state }: the game from its start, and the position it reaches
//   levels             the bot's levels, [{ name, ... }] (level n is levels[n - 1]); defaultLevel
//   botName            'Stockfish' or 'The bot'; botRef: the same in a sentence ('the bot')
//   levelText(n), levelBrief(n), levelShort(n)   a level said in full, briefly, and on a card
//   k                  the review's winning-chances curve (review.js)
//   inCheck(state), checkCell(state)   the king in check (the board marks it)
//   stalemated         the score of a stalemated position for the side to move (Gliński's ¼)
//   where(state)       { e4: "P", ... }: what stands where (capitals: White's)
//   pieces(state)      [[type 'P'..'K', colour]] for what's been captured and who's ahead
//   pgn                square chess only: the game can be downloaded as PGN
//   square             played on the square board with Stockfish
//                      (its engine also has glance(pos), for aura effects)
import { Chess } from '../vendor/chess.js';
import { Chessground } from '../vendor/chessground.js';
import { Engine, LEVELS as STOCKFISH_LEVELS } from './engine.js';
import { hexBoard } from './boards/hexboard.js';
import { CHESS_K, HEX_K, fromPawns } from './review.js';
import chessRules from './variants/chess.js';
import hexRules from './variants/hex.js';

const COLOR = { w: 'white', b: 'black' };
// A move in either variant's notation: from, to, and the piece a pawn becomes ("e7e8q", "f10f11n")
export const MOVE = /^([a-l]\d{1,2})([a-l]\d{1,2})([qrbn]?)$/;
export const fromTo = m => { const x = MOVE.exec(m || ''); return x ? [x[1], x[2]] : null; };

// What stands where on the square board, from a FEN
function whereSquare(fen) {
  const out = {};
  fen.split(' ')[0].split('/').forEach((row, k) => {
    let file = 0;
    for (const ch of row) { if (/\d/.test(ch)) file += Number(ch); else out['abcdefgh'[file++] + (8 - k)] = ch; }
  });
  return out;
}

// --- Boards: the same few calls for both -------------------------------------------------------
//   set({ state, orientation 'w' | 'b', last [from, to] | null, check, color, dests: { from: [to] } })
//     color: whose pieces may be picked up (with no dests: premoves only, on the square board)
//   setAutoShapes([{ orig, dest, brush } | { orig, badge: { rating, text } }]), clearShapes()
//   cancelPremove(), playPremove(), redraw(), spot(cell): where a square is on screen, { x, y (its middle), size }
function squareBoard(root, onMove) {
  const cg = Chessground(root, {
    coordinates: true,
    animation: { enabled: true, duration: 180 },
    highlight: { lastMove: true, check: true },
    movable: { free: false, showDests: true, events: { after: (from, to, meta) => onMove(from, to, meta) } },
    // Premoves: a move made while it's the other side's turn waits (shown in red) and is played the
    // moment your turn comes, if it's legal then; a tap anywhere else cancels it
    premovable: { enabled: true, showDests: true, castle: true },
    draggable: { enabled: true, showGhost: true },
    drawable: { enabled: true, visible: true, eraseOnClick: true },
  });
  // chessground remembers where the board is and measures it again only when the board is resized
  // or the page scrolls. The game page centres its content, so a side panel that grows (the move
  // list) moves the board without resizing it, and taps landed a square off (bug 20, Dec 14).
  // Measure it afresh at the start of every press; this runs before chessground's own listeners.
  root.addEventListener('pointerdown', () => cg.state.dom.bounds.clear(), { capture: true });
  return {
    set({ state, orientation, last, check, color, dests }) {
      cg.set({
        fen: state,
        orientation: COLOR[orientation],
        turnColor: COLOR[state.split(' ')[1]],
        lastMove: last || undefined,
        check: !!check,
        movable: { color: color ? COLOR[color] : undefined, dests: new Map(Object.entries(dests || {})) },
      });
    },
    // The review's badge sits on the corner of the square (chessground draws a custom SVG in a
    // 100 × 100 box over it; the colours come from the stylesheet, as the security policy allows no
    // inline styles)
    setAutoShapes(list) {
      cg.setAutoShapes((list || []).map(s => (s.badge
        ? { orig: s.orig, customSvg: { html: `<g class="sq-badge" data-rating="${s.badge.rating}"><circle cx="82" cy="18" r="17"/><text x="82" y="19">${s.badge.text}</text></g>` } }
        : s)));
    },
    clearShapes() { cg.setShapes([]); },
    cancelPremove() { cg.cancelPremove(); },
    playPremove() { cg.playPremove(); },
    redraw() { cg.redrawAll(); },
    spot(cell) {
      const b = root.querySelector('cg-board').getBoundingClientRect(), size = b.width / 8;
      const f = cell.charCodeAt(0) - 97, r = Number(cell[1]) - 1, black = cg.state.orientation === 'black';
      return { x: b.x + ((black ? 7 - f : f) + 0.5) * size, y: b.y + ((black ? r : 7 - r) + 0.5) * size, size };
    },
    // Where it is, taken now (before a camera zooms in on it: chessground sizes its pieces by this)
    measure() { cg.state.dom.bounds.clear(); cg.state.dom.bounds(); },
  };
}

function hexBoardAdapter(root, onMove) {
  const b = hexBoard(root, { geometry: hexRules.geometry, onMove: (from, to) => onMove(from, to, {}) });
  return {
    set({ state, orientation, last, check, dests }) {
      b.set({ pieces: hexRules.pieces(state), dests: dests || {}, lastMove: last || null, check: check || null, orientation });
    },
    setAutoShapes(list) { b.setAutoShapes(list); },
    clearShapes() { b.clearShapes(); },
    cancelPremove() {},   // no premoves on the hex board (yet)
    playPremove() {},
    spot(cell) {
      const b = root.querySelector(`polygon[data-cell="${cell}"]`).getBoundingClientRect();
      return { x: b.x + b.width / 2, y: b.y + b.height / 2, size: b.height * 0.82 };
    },
    redraw() {},          // it places taps by where it is at the time, so it needn't re-measure
  };
}

// --- Engines -------------------------------------------------------------------------------------
// Stockfish (engine.js), on the FEN of the position
function stockfish() {
  const e = new Engine();
  return {
    ready: e.ready,
    async bestMove(pos, level) {
      const settings = STOCKFISH_LEVELS[level - 1];
      if (settings.random && Math.random() < settings.random) {
        const legal = chessRules.legal(pos.state);
        return legal[Math.floor(Math.random() * legal.length)] || null;
      }
      return e.bestMove(pos.state, settings);
    },
    analyse: pos => e.analyse(pos.state),
    evaluate: async pos => (await e.analyse(pos.state, { depth: 14, movetime: 400 })).score,
    lines: (pos, onProgress) => e.lines(pos.state, {}, onProgress),
    glance: pos => e.lines(pos.state, { count: 2, depth: 12, movetime: 350 }),   // the quick look aura effects go by
    stop: () => e.stop(),
  };
}

// The site's own bot (bot/worker.js), in a Web Worker of its own, on the game's moves from its start
// (it needs them for repetitions). Scores come in pawns; they're turned into Stockfish's kind
// ({ cp } or { mate }) so the review treats both the same. stop() drops what it was asked; a short
// search (the review's, half a second at most) is left to finish unheard, as starting a worker again
// loads the engine and its network again, but a long one (the bot's move) ends the worker.
const HEX_LEVELS = [{ name: 'Quick', ms: 250 }, { name: 'Normal', ms: 1000 }, { name: 'Long', ms: 3000 }];
function hexBot() {
  let worker = null, next = 0, gen = 0;
  const waiting = new Map();   // id -> { resolve, reject, long }
  const failAll = why => { for (const f of waiting.values()) f.reject(new Error(why)); waiting.clear(); };
  const start = () => {
    const w = new Worker('/js/bot/worker.js', { type: 'module' });
    w.onmessage = ({ data }) => {
      const f = waiting.get(data.id);
      if (!f) return;
      waiting.delete(data.id);
      if (data.error) f.reject(new Error(data.error)); else f.resolve(data);
    };
    w.onerror = e => { e.preventDefault?.(); failAll('it couldn’t start'); worker = null; };
    return w;
  };
  const ask = message => {
    worker ||= start();
    const id = ++next;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject, long: message.timeMs > 600 });
      worker.postMessage({ id, variant: 'hex', start: message.pos.start, moves: message.pos.moves, timeMs: message.timeMs, ...(message.type && { type: message.type, count: message.count }) });
    });
  };
  const lines = r => r.lines.map(l => ({ score: fromPawns(l.score), pv: l.pv, depth: l.depth }));
  return {
    ready: Promise.resolve(),
    async bestMove(pos, level) {
      const r = await ask({ pos, timeMs: HEX_LEVELS[level - 1].ms });
      document.body.dataset.botEngine = r.engine || '';   // which engine thought ('wasm' or 'js'): for the tests
      document.body.dataset.botJudge = r.judge || '';     // and by what ('net' or 'weights'; none for 'js')
      return r.move || null;
    },
    async analyse(pos) {
      const best = lines(await ask({ pos, timeMs: 500, type: 'analyse', count: 1 }))[0];
      return best ? { score: best.score, best: best.pv[0] } : { score: { cp: 0 }, best: null };
    },
    async evaluate(pos) {
      return lines(await ask({ pos, timeMs: 300, type: 'analyse', count: 1 }))[0]?.score || null;
    },
    // A quick look first (shown at once), then a longer one
    async lines(pos, onProgress) {
      const mine = gen;
      const quick = lines(await ask({ pos, timeMs: 100, type: 'analyse', count: 3 }));
      if (mine !== gen) throw new Error('stopped');
      onProgress(quick, quick[0]?.depth || 0);
      return lines(await ask({ pos, timeMs: 500, type: 'analyse', count: 3 }));
    },
    stop() {
      gen++;
      if (worker && [...waiting.values()].some(f => f.long)) { worker.terminate(); worker = null; }
      failAll('stopped');
    },
  };
}

// --- The modes -----------------------------------------------------------------------------------
const VALUE = { P: 1, N: 3, B: 3, R: 5, Q: 9, K: 0 };
const piecesOf = engine => {
  const seen = new Map();   // the same positions come round on every render: parse each once
  return state => {
    if (!seen.has(state)) {
      if (seen.size > 2000) seen.clear();
      const pos = engine.from(state);
      seen.set(state, pos ? engine.pieces(pos).map(([type, , colour]) => [type, colour]) : []);
    }
    return seen.get(state);
  };
};

const chessMode = {
  id: 'chess',
  name: 'Chess',
  short: 'Chess',
  about: 'The usual game, on 64 squares. Play a person or Stockfish.',
  title: 'Chess · pacificfish',
  rules: chessRules,
  levels: STOCKFISH_LEVELS,
  defaultLevel: 3,
  botName: 'Stockfish',
  botRef: 'Stockfish',
  levelText: n => `level ${n}, ${STOCKFISH_LEVELS[n - 1].name}`,
  levelBrief: n => `level ${n}`,
  levelShort: n => `${n}`,
  k: CHESS_K,
  pgn: true,
  square: true,
  boardId: 'board',
  makeBoard: squareBoard,
  engine: stockfish,
  inCheck: state => new Chess(state).inCheck(),
  checkCell: state => new Chess(state).inCheck(),   // chessground finds the king itself
  stalemated: { cp: 0 },
  where: whereSquare,
  pieces: piecesOf(chessRules.engine),
  firstNumber: start => Number(start.split(' ')[5]) || 1,
};

const hexMode = {
  id: 'hex',
  name: 'Hexagonal chess',
  short: 'Hex chess',
  about: 'Gliński’s game on 91 hexagons, with three bishops each.',
  title: 'Hexagonal chess · pacificfish',
  rules: hexRules,
  levels: HEX_LEVELS,
  defaultLevel: 2,
  botName: 'The bot',
  botRef: 'the bot',
  levelText: n => `${HEX_LEVELS[n - 1].name}`,
  levelBrief: n => `${HEX_LEVELS[n - 1].name}`,
  levelShort: n => `(${HEX_LEVELS[n - 1].name})`,
  k: HEX_K,
  pgn: false,
  boardId: 'hexboard',
  makeBoard: hexBoardAdapter,
  engine: hexBot,
  inCheck: state => hexRules.inCheck(state),
  checkCell: state => {
    if (!hexRules.inCheck(state)) return null;
    const pieces = hexRules.pieces(state), king = hexRules.turn(state) === 'w' ? 'K' : 'k';
    return Object.keys(pieces).find(c => pieces[c] === king) || null;
  },
  stalemated: { cp: -500 },   // ¼ to the side stalemated
  where: state => hexRules.pieces(state),
  pieces: piecesOf(hexRules.engine),
  firstNumber: () => 1,
};

export const MODES = { chess: chessMode, hex: hexMode };
export const modeOf = id => MODES[id] || chessMode;
export { VALUE };

// Each board, made the first time a mode shows it. onMove(from, to, meta) hears its moves.
const boards = {};
export function boardFor(mode, onMove) {
  boards[mode.boardId] ||= mode.makeBoard(document.getElementById(mode.boardId), onMove);
  return boards[mode.boardId];
}
