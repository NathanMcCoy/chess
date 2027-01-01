// The site in real browsers, on phone and desktop screens, all at once: `npm test`.
// iPhone runs in WebKit (Safari's engine), Android and Desktop in Chromium. Each device is its own
// browser with its own saved game, so they can't affect each other. A failure names the device and
// the test line, and saves a screenshot as tests/shots/<device>-failed.png.
import { chromium, webkit, devices } from 'playwright';
import { mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTune, toWav } from './tune.mjs';
import { start } from '../server/server.mjs';   // the real server, as deployed
import { Chess } from '../site/vendor/chess.js';   // to check that suggested moves are legal
import hex from '../site/js/variants/hex.js';      // to set up hex positions

const SHOTS = fileURLToPath(new URL('./shots/', import.meta.url));
mkdirSync(SHOTS, { recursive: true });
const DEVICES = {
  iPhone: { engine: webkit, device: devices['iPhone 14'] },
  Android: { engine: chromium, device: devices['Pixel 7'] },
  Desktop: { engine: chromium, device: { viewport: { width: 1280, height: 800 } }, mouse: true },
};
let passes = 0, fails = 0;
const check = (who, ok, name, extra = '') => {
  if (ok) passes++; else fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} [${who}] ${name}${extra ? ` ${extra}` : ''}`);
};

// The centre of a square on screen, whichever way round the board is
async function square(page, sq, on = '#board') {
  // Back to the top first, as a player would: clicking buttons lower down scrolls the page, and a
  // reload keeps that scroll position
  await page.evaluate(() => window.scrollTo(0, 0));
  // The board can be mid-rebuild for a frame (chessground's redrawAll, when it's first shown): if
  // so, look again a moment later
  let box = null;
  for (let i = 0; i < 10 && !box; i++) box = await page.locator(`${on} cg-board`).boundingBox() || (await page.waitForTimeout(30), null);
  const black = await page.locator(`${on}.orientation-black`).count();
  const f = sq.charCodeAt(0) - 97, r = Number(sq[1]) - 1, size = box.width / 8;
  const col = black ? 7 - f : f, row = black ? r : 7 - r;
  return { x: box.x + (col + 0.5) * size, y: box.y + (row + 0.5) * size };
}
async function tap(page, sq, touch, on) {
  const { x, y } = await square(page, sq, on);
  if (touch) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y);
}
async function move(page, from, to, touch, on) { await tap(page, from, touch, on); await tap(page, to, touch, on); }
const moveCount = page => page.locator('#moves button').count();
const waitMoves = (page, n, why) => page.waitForFunction(n => document.querySelectorAll('#moves button').length === n, n, { timeout: 15000 })
  .catch(async () => { throw new Error(`waiting for ${n} moves (${why}); the list has ${await moveCount(page)}, status: ${await status(page)}`); });
const status = page => page.locator('#status').innerText();
const waitStatus = (page, re, why) => page.waitForFunction(src => new RegExp(src).test(document.querySelector('#status').textContent), re.source, { timeout: 15000 })
  .catch(async () => { throw new Error(`waiting for the status ${re} (${why}); it says "${await status(page)}"`); });
// The display name a browser was given (opening the site first: storage needs it)
async function nameOf(page) {
  if (!page.url().startsWith('http')) await page.goto('/');
  return page.evaluate(() => localStorage.getItem('chess.name.v1'));
}

// A game against Stockfish made straight on the server, with some moves already played (both
// sides': in a Stockfish game the player's page sends Stockfish's moves too), its seat kept in this
// browser as the page would keep it. Then opened. Saves playing to a position by hand.
async function botGame(page, { color = 'w', level = 1, moves = [], evalBar = false } = {}) {
  if (!page.url().startsWith('http')) await page.goto('/#new');   // storage needs the site open (WebKit refuses it on a blank page)
  return page.evaluate(async ({ color, level, moves, evalBar }) => {
    const post = async (path, body) => {
      const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'chess' }, body: JSON.stringify(body) });
      const data = await r.json();
      if (!r.ok) throw new Error(`${path}: ${data.error}`);
      return data;
    };
    const g = await post('/api/games', { against: 'bot', color, level, evalBar, name: localStorage.getItem('chess.name.v1') || 'Tester' });
    for (const move of moves) await post(`/api/games/${g.id}/move`, { seat: g.seat, move });
    const seats = JSON.parse(localStorage.getItem('chess.seats.v1') || '{}');
    seats[g.id] = { seat: g.seat, color: g.color };
    localStorage.setItem('chess.seats.v1', JSON.stringify(seats));
    return g.id;
  }, { color, level, moves, evalBar });
}
async function openBot(page, options) {
  const id = await botGame(page, options);
  await page.goto(`/?g=${id}`);
  await page.locator('#board cg-board piece').first().waitFor();
  return id;
}
// Starting a game from the New game page
async function newGame(page, { against = 'person', side = 'w', level, evalBar, aura, tc, times } = {}) {
  // (New game shows on home, where the menu is hidden: no click needed when it's already open)
  if (await page.locator('#v-new').isHidden()) await page.locator('#menu a[data-view=new]:visible, .tile.primary:visible').first().click();
  const f = page.locator('#new-form');
  await f.waitFor();
  await f.locator(`input[name=against][value=${against}]`).check({ force: true });
  await f.locator(`input[name=side][value=${side}]`).check({ force: true });
  if (level) await f.locator('#level').evaluate((el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }, level);
  if (evalBar !== undefined) await f.locator('#ng-eval').setChecked(evalBar);
  if (aura !== undefined) await f.locator('#ng-aura').setChecked(aura);
  if (tc) await f.locator(`input[name=tc][value="${tc}"]`).check({ force: true });
  if (times) {
    await f.locator('input[name=tc][value=custom]').check({ force: true });
    await f.locator('#ng-same').setChecked(times.w === times.b);
    await f.locator('#ng-w-min').fill(String(times.w[0])); await f.locator('#ng-w-inc').fill(String(times.w[1]));
    if (times.w !== times.b) { await f.locator('#ng-b-min').fill(String(times.b[0])); await f.locator('#ng-b-inc').fill(String(times.b[1])); }
  }
  await f.locator('#ng-start').click();
  await page.waitForURL(/\?g=/);
  await page.locator('#board cg-board piece').first().waitFor();
  return new URL(page.url()).searchParams.get('g');
}

// The side panel can be taller than the window: it must scroll, not spill over the page, and no box
// in it may overlap the one above it (the top lines once squashed over the move list when it was full)
const panelProblems = page => page.evaluate(() => {
    const p = document.querySelector('.panel'), r = p.getBoundingClientRect();
    const overflowing = p.scrollHeight > p.clientHeight + 1;
    const scrolls = ['auto', 'scroll'].includes(getComputedStyle(p).overflowY);
    const lowest = Math.max(...[...p.children].filter(c => !c.hidden).map(c => c.getBoundingClientRect().bottom));
    // and nothing in it overlaps the box below it, nor is squashed so its own content spills out of
    // it (the top lines once shrank under their rows, which then lay over the move list)
    const kids = [...p.children].filter(c => !c.hidden && c.getBoundingClientRect().height);
    const overlap = kids.slice(1).find((c, i) => c.getBoundingClientRect().top < kids[i].getBoundingClientRect().bottom - 1);
    const squashed = kids.find(c => getComputedStyle(c).overflowY === 'visible' && c.scrollHeight > c.clientHeight + 1);
    return overlap ? `#${overlap.id || overlap.className} overlaps the box above it`
      : squashed ? `#${squashed.id || squashed.className} is squashed: ${squashed.scrollHeight - squashed.clientHeight}px of it spills out`
      : overflowing && !scrolls ? `${Math.round(lowest - r.bottom)}px spills out` : '';
  });

async function flow(page, who, { touch, mouse, freshPage }) {
  // First visit: a display name, asked for before anything else, kept in the browser
  await page.goto('/');
  const nb = page.locator('#name-box[open]');
  await nb.waitFor();
  check(who, await nb.locator('#name-cancel').isHidden(), 'a first visit asks for a display name, with no way round it');
  await nb.locator('#name-input').fill('ab');
  await nb.locator('#name-ok').click();
  check(who, /At least 3/.test(await nb.locator('#name-error').innerText()) && await nb.isVisible(), 'a name under 3 characters is refused', await nb.locator('#name-error').innerText());
  await nb.locator('#name-input').fill('x'.repeat(17));
  await nb.locator('#name-ok').click();
  check(who, /At most 16/.test(await nb.locator('#name-error').innerText()), 'and one over 16');
  const me = `Tester ${who}`.slice(0, 16);
  await nb.locator('#name-input').fill(`  ${me} `);
  await nb.locator('#name-input').press('Enter');
  await nb.waitFor({ state: 'hidden' });
  check(who, (await page.locator('#name-chip').innerText()) === me && (await nameOf(page)) === me, 'Enter saves it, tidied, and it shows at the top right', await page.locator('#name-chip').innerText());
  await page.reload();
  await page.locator('#v-home:not([hidden])').waitFor();
  check(who, await page.locator('#name-box[open]').count() === 0 && (await page.locator('#name-chip').innerText()) === me, 'coming back, it isn’t asked again');
  await page.locator('#name-chip').click();
  await nb.waitFor();
  check(who, await nb.locator('#name-cancel').isVisible() && (await nb.locator('#name-input').inputValue()) === me, 'clicking the name opens it to change, with Cancel');
  await nb.locator('#name-cancel').click();
  await nb.waitFor({ state: 'hidden' });

  // Home: the four places
  const tiles = await page.locator('#v-home .tile').allInnerTexts();
  check(who, tiles.length === 4 && /^New game/.test(tiles[0]) && /^Live games/.test(tiles[1]) && /^Past games/.test(tiles[2]) && /^Change game mode/.test(tiles[3]), 'home has the four places', JSON.stringify(tiles.map(t => t.split('\n')[0])));
  const zoom = await page.evaluate(() => getComputedStyle(document.documentElement).touchAction);
  check(who, zoom === 'manipulation', 'no double-tap zoom on the page', zoom);
  const icons = await iconProblems(page);
  check(who, !icons, 'the site’s icon loads (SVG, ICO and the iPhone one)', icons);
  const wide = async p => p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  check(who, (await wide(page)) <= 0, 'nothing is wider than the screen', `${await wide(page)}px over`);

  // Change game mode: each mode with a small board; hexagonal chess is on its own page
  await page.locator('#v-home .mode-open').click();
  const mb = page.locator('#mode-box[open]');
  await mb.waitFor();
  const modes = await mb.locator('button.mode').evaluateAll(bs => bs.map(b => `${b.dataset.mode}:${b.querySelectorAll('.thumb piece').length}`));
  check(who, modes.join(' ') === 'chess:32 hex:36', 'Change game mode offers chess and hexagonal chess, each with its board', modes.join(' '));
  await mb.locator('#mode-close').click();

  // New game: a person by default
  await page.locator('.tile.primary').click();
  await page.locator('#v-new:not([hidden])').waitFor();
  check(who, await page.locator('input[name=against][value=person]').isChecked() && await page.locator('#ng-person').isVisible() && await page.locator('#ng-bot').isHidden(),
    'New game starts on playing a person, with time controls');
  const sides = await page.locator('#ng-side label').allInnerTexts();
  check(who, JSON.stringify(sides) === '["Random","White","Black"]' && await page.locator('input[name=side][value=random]').isChecked(),
    'Play as starts on Random, the first of the three (bug 15)', JSON.stringify(sides));
  check(who, await page.locator('#home-board').isVisible() && await page.locator('#home-tiles').isHidden() && await page.locator('#v-new').isVisible(),
    'New game takes the four places\' room beside the board (bug 16)');
  await page.locator('#v-new .back').click();
  await page.locator('#home-tiles').waitFor();
  check(who, await page.locator('#v-new').isHidden() && new URL(page.url()).hash === '', 'Back puts the four places back', page.url());
  await page.locator('.tile.primary').click();
  await page.locator('#v-new:not([hidden])').waitFor();
  await page.locator('input[name=against][value=bot]').check({ force: true });
  await page.locator('#level').evaluate(el => { el.value = '9'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  check(who, await page.locator('#ng-bot').isVisible() && await page.locator('#ng-person').isHidden() && (await page.locator('#level-name').innerText()) === '9: Grandmaster',
    'Stockfish shows its level (each named) and the evaluation bar switch instead', await page.locator('#level-name').innerText());
  check(who, (await wide(page)) <= 0, 'the New game page fits the screen', `${await wide(page)}px over`);

  // A game against Stockfish
  const firstId = await newGame(page, { against: 'bot', side: 'w', level: 1, evalBar: false });
  check(who, await page.locator('#board cg-board piece').count() === 32, 'the board starts with 32 pieces');
  await waitStatus(page, /^Your move\.$/, 'the first move');
  const board = await page.locator('#board cg-board').boundingBox();
  check(who, Math.abs(board.width - board.height) < 2 && board.width >= 300, 'the board is square and big enough', `${Math.round(board.width)}×${Math.round(board.height)}`);
  check(who, (await wide(page)) <= 0, 'the game fits the screen', `${await wide(page)}px over`);
  check(who, !(await page.locator('#evalbar').isVisible()), 'no evaluation bar while playing unless asked for');
  check(who, (await page.locator('#bottom-player .name').innerText()) === `${me} (you)` && /^Stockfish · level 1, /.test(await page.locator('#top-player .name').innerText()),
    'you’re named at the bottom, Stockfish and its level at the top');
  // Every coordinate label is inside the board and not the colour of the square it sits on
  const labels = await page.evaluate(() => {
    const b = document.querySelector('#board cg-board').getBoundingClientRect();
    const sq = getComputedStyle(document.documentElement);
    return [...document.querySelectorAll('#board coords coord')].map(c => {
      const r = c.getBoundingClientRect(), col = getComputedStyle(c).color;
      const toRgb = v => { const d = document.createElement('i'); d.style.color = v; document.body.append(d); const out = getComputedStyle(d).color; d.remove(); return out; };
      const file = c.closest('coords').classList.contains('files');
      const name = c.textContent.toLowerCase();
      const black = !!document.querySelector('#board.orientation-black');
      const fileIdx = file ? name.charCodeAt(0) - 97 : (black ? 7 : 0);
      const rankIdx = file ? (black ? 7 : 0) : Number(name) - 1;
      const dark = (fileIdx + rankIdx) % 2 === 0;
      const under = toRgb(sq.getPropertyValue(dark ? '--dark-sq' : '--light-sq'));
      return { name, inside: r.left >= b.left - 1 && r.right <= b.right + 1 && r.top >= b.top - 1 && r.bottom <= b.bottom + 1, visible: col !== under };
    });
  });
  const bad = labels.filter(l => !l.inside || !l.visible).map(l => `${l.name}${l.inside ? '' : ' outside'}${l.visible ? '' : ' invisible'}`);
  check(who, labels.length === 16 && !bad.length, 'all 16 coordinates are on the board and readable', bad.join(', '));

  // A move, and Stockfish's answer, both on the server
  await move(page, 'e2', 'e4', touch);
  await waitMoves(page, 2, 'Stockfish answering e4');
  check(who, (await page.evaluate(() => scrollY)) === 0, 'playing a move doesn’t scroll the page', `${await page.evaluate(() => scrollY)}px`);
  check(who, (await page.locator('#moves button').first().innerText()) === 'e4', 'your move is in the move list, and Stockfish answers');
  await waitStatus(page, /^Your move\.$/, 'after Stockfish’s reply');
  const onServer = await page.evaluate(async id => (await (await fetch(`/api/games/${id}`)).json()).moves.length, firstId);
  check(who, onServer === 2, 'both moves are kept by the server', String(onServer));
  const sounds = () => page.evaluate(() => [...globalThis.chessSounds]);
  check(who, (await sounds()).join(' ') === 'move move', 'your move and Stockfish’s each make a move sound', (await sounds()).join(' '));

  // Coming back: a reload carries on, and home offers to resume it
  await page.reload();
  await waitMoves(page, 2, 'after a reload');
  check(who, true, 'a reload keeps the game');
  await page.goto('/');
  const rb = page.locator('#resume-box[open]');
  await rb.waitFor();
  check(who, /Against Stockfish \(level 1\)/.test(await rb.innerText()) && await rb.locator('.thumb piece').count() >= 30, 'going home offers to resume the game, with its picture', (await rb.innerText()).replace(/\s+/g, ' '));
  await rb.getByRole('button', { name: 'Resume' }).first().click();
  await waitMoves(page, 2, 'resumed');
  check(who, new URL(page.url()).searchParams.get('g') === firstId, 'Resume opens it');

  // Looking back
  await page.locator('#first').click();
  check(who, /Looking at/.test(await status(page)), 'the first-move button shows the start', await status(page));
  check(who, await page.locator('#board cg-board piece').count() === 32 && await page.locator('#moves .current').count() === 0, 'with the starting position on the board');
  await page.locator('#last').click();
  check(who, (await status(page)) === 'Your move.', 'and the last-move button comes back to the game');
  check(who, (await sounds()).length === 0, 'opening a game, or jumping to its start and end, makes no sound', (await sounds()).join(' '));
  await page.locator('#prev').click();
  await page.locator('#next').click();
  check(who, (await sounds()).join(' ') === 'move', 'stepping forward one move makes its sound', (await sounds()).join(' '));

  // The volume, top right: the speaker opens a slider (50% to start, 0 is silent), remembered in this browser
  const sw = page.locator('#sound-toggle'), pop = page.locator('#sound-pop'), vol = page.locator('#volume');
  check(who, await sw.isVisible() && await pop.isHidden(), 'a speaker button sits top right, its slider closed');
  await sw.click();
  check(who, await pop.isVisible() && (await vol.inputValue()) === '50' && (await page.locator('#volume-text').innerText()) === '50%',
    'clicking it opens a volume slider, at 50%', await vol.inputValue());
  await vol.fill('0');
  check(who, (await sw.getAttribute('data-level')) === '0' && (await page.evaluate(() => localStorage.getItem('chess.volume.v1'))) === '0',
    'sliding to 0 mutes it, and the speaker shows a cross', await sw.getAttribute('data-level'));
  await page.locator('#bottom-player').click();
  check(who, await pop.isHidden(), 'a click elsewhere closes the slider');
  await page.reload();
  await waitMoves(page, 2, 'after muting');
  check(who, (await sw.getAttribute('data-level')) === '0' && (await vol.inputValue()) === '0', 'and the volume is kept after a reload');
  await sw.click();
  await vol.fill('80');
  check(who, (await sw.getAttribute('data-level')) === '2' && (await page.locator('#volume-text').innerText()) === '80%', 'sliding up turns it back on, louder', await page.locator('#volume-text').innerText());
  await page.keyboard.press('Escape');
  check(who, await pop.isHidden(), 'Escape closes the slider');
  const box = await pop.evaluate(el => { el.hidden = false; const r = el.getBoundingClientRect(); el.hidden = true; return { left: r.left, right: r.right }; });
  check(who, box.left >= 0 && box.right <= await page.evaluate(() => innerWidth), 'the slider fits on the screen', JSON.stringify(box));
  await page.evaluate(() => localStorage.setItem('chess.volume.v1', '50'));

  // The PGN download
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]);
  const chunks = [];
  for await (const c of await download.createReadStream()) chunks.push(c);
  const pgn = Buffer.concat(chunks).toString();
  check(who, /^\[Event "Game against Stockfish"\]/.test(pgn) && pgn.includes('[Site "chess.pacificfish.ca"]') && pgn.includes(`[White "${me}"]`) && /1\. e4 \S+/.test(pgn),
    'Download PGN saves the game, with the players’ names', JSON.stringify(pgn.slice(0, 120)));

  // Arrows and circles, with the mouse's right button
  if (mouse) {
    const a = await square(page, 'g1'), b = await square(page, 'f3');
    // Hovering a square you can move to keeps its dot (it used to swap it for a faint tint)
    await page.mouse.click(a.x, a.y, { delay: 80 });
    await page.mouse.move(b.x, b.y);
    await page.waitForTimeout(50);
    const hovered = await page.evaluate(() => { const s = document.querySelector('#board cg-board square.move-dest:hover'); return s ? getComputedStyle(s).backgroundImage : 'no hovered square'; });
    check(who, /radial-gradient/.test(hovered), 'hovering a legal square keeps its dot', hovered.slice(0, 40));
    await page.mouse.click(a.x, a.y, { delay: 80 });   // put the knight down again
    await page.waitForTimeout(50);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(b.x, b.y, { steps: 5 });
    await page.mouse.up({ button: 'right' });
    check(who, await page.locator('#board svg.cg-shapes line').count() === 1, 'a right-drag draws an arrow');
    // Held like a real click: chessground finds the square under the pointer once per screen
    // refresh, so a click quicker than that (as automation does by default) never lands
    await page.mouse.click(a.x, a.y, { button: 'right', delay: 80 });
    await page.waitForTimeout(50);
    check(who, await page.locator('#board svg.cg-shapes circle').count() >= 1, 'a right-click circles a square');
    // (cleared on the next screen refresh after the press, which on a busy computer can take more than a moment)
    await page.evaluate(() => {
      globalThis.cleared = null;
      globalThis.pressedOn = 'no press arrived';
      addEventListener('mousedown', e => {
        const pressed = performance.now(), r = document.querySelector('#board').getBoundingClientRect();
        pressedOn = `pressed ${e.target.tagName}.${e.target.className?.baseVal ?? e.target.className} at ${Math.round(e.clientX - r.left)},${Math.round(e.clientY - r.top)} of the board, selected: ${[...document.querySelectorAll('#board .selected')].map(x => x.cgKey || x.className).join() || 'nothing'}`;
        const look = () => { if (!document.querySelector('#board svg.cg-shapes :is(line, circle)')) cleared = Math.round(performance.now() - pressed); else requestAnimationFrame(look); };
        look();
      }, { once: true, capture: true });
    });
    const corner = await page.locator('#board cg-board').boundingBox();   // (measured now: the page may have been scrolled a little before)
    await page.mouse.click(corner.x + 5, corner.y + 5, { delay: 80 });
    const cleared = await page.waitForFunction(() => cleared !== null, null, { timeout: 2000 }).then(() => page.evaluate(() => cleared), () => null);
    check(who, cleared !== null && await page.locator('#board svg.cg-shapes line, #board svg.cg-shapes circle').count() === 0, 'a click clears them', `after ${cleared} ms; ${await page.evaluate(() => `${pressedOn}; ${document.querySelector('#status')?.textContent}`)}`);
  }

  // Watched from Live games (Being played) by someone else, who can turn on the bar and Stockfish's lines
  const watcher = await freshPage();
  await watcher.goto('/#live');
  const liveCard = watcher.locator(`#games-live-grid .game-card[data-id="${firstId}"]`);
  await liveCard.waitFor();
  const liveText = (await liveCard.innerText()).replace(/\s+/g, ' ').trim();
  check(who, liveText.startsWith(`${me} Stockfish 1`) && /1 move, White to move/.test(liveText) && await liveCard.locator('.thumb piece').count() === 32,
    'Live games lists your game against Stockfish under Being played, with a picture of the position', liveText);
  await liveCard.click();
  await waitMoves(watcher, 2, 'the watcher opening it');
  check(who, (await status(watcher)) === `${me} (White) to move.` && await watcher.locator('#watch-box').isVisible() && await watcher.locator('#undo').isHidden() && await watcher.locator('#resign').isHidden(),
    'a watcher sees whose move it is, with the watching switches and nothing to play', await status(watcher));
  check(who, await watcher.locator('#evalbar').isHidden() && await watcher.locator('#rv-lines').isHidden(), 'the bar and lines are off until asked for');
  await watcher.locator('#watch-eval').check();
  await watcher.waitForFunction(() => document.querySelector('#evalbar .score').textContent !== '', null, { timeout: 15000 }).catch(() => {});
  check(who, await watcher.locator('#evalbar').isVisible() && /^(\d+\.\d|M\d+)$/.test(await watcher.locator('#evalbar .score').innerText()), 'Evaluation bar shows it, with a score', await watcher.locator('#evalbar .score').innerText());
  await watcher.locator('#watch-lines').check();
  await watcher.waitForFunction(() => document.querySelectorAll('#rv-lines .rv-line').length === 3, null, { timeout: 15000 }).catch(() => {});
  check(who, (await watcher.locator('#rv-lines .rv-line').count()) === 3, 'Best lines shows Stockfish’s three best lines', String(await watcher.locator('#rv-lines .rv-line').count()));
  await move(page, 'g1', 'f3', touch);
  await waitMoves(watcher, 4, 'the watcher seeing the next moves arrive');
  check(who, true, 'the watcher sees the moves arrive, live');
  await watcher.close();
  await waitStatus(page, /^Your move\.$/, 'Stockfish answering Nf3');

  // Take back: your move and Stockfish's answer
  await page.locator('#undo').click();
  await waitMoves(page, 2, 'taken back');
  check(who, (await status(page)) === 'Your move.', 'Take back undoes your move and its answer');

  // On the live site, stop here: the rest finishes games, which would then be listed in everyone's
  // Past games for three months. This one is called off (not kept), and the rest is checked here only.
  if (remote) {
    const gone = await page.evaluate(async id => {
      const seat = JSON.parse(localStorage.getItem('chess.seats.v1'))[id].seat;
      const r = await fetch(`/api/games/${id}/abort`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'chess' }, body: JSON.stringify({ seat }) });
      return (await r.json()).status;
    }, firstId);
    check(who, gone === 'aborted', 'the live site’s test game is called off, so it isn’t kept', gone);
    return;
  }

  // As Black, at level 10, with the evaluation bar: the board turns round and Stockfish starts
  await newGame(page, { against: 'bot', side: 'b', level: 10, evalBar: true });
  await waitMoves(page, 1, 'Stockfish opening as White');
  await page.waitForFunction(() => document.querySelector('#evalbar .score').textContent !== '', null, { timeout: 15000 }).catch(() => {});
  const bar = await page.evaluate(() => [!document.getElementById('evalbar').hidden, document.body.classList.contains('eval-on'), document.querySelector('#evalbar .score').textContent]);
  check(who, bar[0] && bar[1] && /^(\d+\.\d|M\d+)$/.test(bar[2]), 'with the switch on, the evaluation bar shows while playing, with a score', JSON.stringify(bar));
  check(who, await page.locator('#board.orientation-black').count() === 1, 'playing Black turns the board round');
  check(who, /level 10, /.test(await page.locator('#top-player .name').innerText()), 'Stockfish is named with its level, at the top');
  await waitStatus(page, /^Your move\.$/, 'Stockfish’s first move');

  // A premove while Stockfish thinks (level 10 thinks about 2 s): marked at once, played after its reply
  await move(page, 'g8', 'f6', touch);
  await waitStatus(page, /thinking/, 'Stockfish thinking about Nf6');
  await move(page, 'd7', 'd6', touch);
  await page.locator('#board square.current-premove').first().waitFor({ timeout: 1000 }).catch(() => {});
  const marked = await page.locator('#board square.current-premove').count();
  check(who, marked === 2 && (await moveCount(page)) === 2, 'a move while Stockfish thinks waits as a premove', `${marked} squares marked`);
  await waitMoves(page, 4, 'Stockfish replying, then the premove');
  const d6 = (await page.locator('#moves button').nth(3).innerText()).replace(/^\W+/, '');
  check(who, d6 === 'd6' && (await page.locator('#board square.current-premove').count()) === 0, 'it’s played as soon as Stockfish has moved', d6);

  // Resign asks first
  await waitStatus(page, /^Your move\.$/, 'before resigning');
  await page.locator('#resign').click();
  await page.locator('#confirm[open]').getByRole('button', { name: 'Cancel' }).click();
  check(who, !/resigned/.test(await status(page)), 'Resign asks first, and Cancel keeps playing');
  await page.locator('#resign').click();
  await page.locator('#confirm[open]').getByRole('button', { name: 'Resign' }).click();
  await waitStatus(page, /resigned/, 'resigning');
  const resigned = `${await status(page)} | ${await page.locator('#moves .result').innerText().catch(() => 'no result row')}`;
  check(who, resigned === 'You resigned. Stockfish wins. | 1-0', 'resigning gives Stockfish the win', resigned);

  // The result card over the board, and Play again: same side and level, so Stockfish opens again
  const card = page.locator('#gameover:not([hidden])');
  await card.waitFor();
  const cardText = async () => `${await card.locator('h2').innerText()} | ${await card.locator('.go-reason').innerText()} | ${await card.locator('.go-score').innerText()}`;
  const played = Math.ceil((await moveCount(page)) / 2);   // Stockfish may or may not have replied to d6 by then
  check(who, (await cardText()) === `Stockfish wins | By resignation. Level 10, ${played} moves. | 1-0`, 'a card over the board shows the result', await cardText());
  check(who, await card.locator('.go-card.loss').count() === 1, 'marked as a loss');
  await card.getByRole('button', { name: 'Play again' }).click();
  await waitMoves(page, 1, 'Stockfish opening the new game');
  check(who, await page.locator('#gameover').isHidden() && await page.locator('#board.orientation-black').count() === 1
    && /level 10/.test(await page.locator('#top-player .name').innerText()), 'Play again starts again as Black at the same level');

  // Checkmate: Fool's Mate, you as Black, one move from it
  await openBot(page, { color: 'b', level: 1, moves: ['f2f3', 'e7e5', 'g2g4'] });
  await waitStatus(page, /^Your move\.$/, 'the mating move');
  await move(page, 'd8', 'h4', touch);
  await waitStatus(page, /Checkmate/, 'checkmate');
  check(who, (await status(page)) === 'Checkmate. You win!' && (await page.locator('#moves .result').innerText()) === '0-1', 'checkmate ends the game', await status(page));
  const inCheck = await page.locator('#board cg-board square.check').waitFor({ timeout: 2000 }).then(() => true, () => false);
  check(who, await page.locator('#resign').isHidden() && inCheck, 'the king is shown in check, and Resign has gone');
  await card.waitFor();
  check(who, (await cardText()) === 'You win! | By checkmate. Level 1, 2 moves. | 0-1' && await card.locator('.go-card.win').count() === 1, 'the card shows a win', await cardText());
  check(who, await card.locator('.go-kings piece').count() === 2 && await card.locator('.go-kings piece.white.fallen').count() === 1, 'with the beaten king laid down');
  await card.getByRole('button', { name: 'View the board' }).click();
  check(who, await page.locator('#gameover').isHidden() && (await status(page)) === 'Checkmate. You win!', 'View the board closes the card, and the result stays in the panel');
  await page.reload();
  await card.waitFor();
  check(who, true, 'a finished game shows its card again after a reload');
  await page.locator('#first').click();
  check(who, await page.locator('#gameover').isHidden(), 'and hides it while looking back through the moves');

  // A board that moves without being resized (the game page centres itself, so a move list that
  // grows the side panel slides the board up) still takes taps where it's drawn (bug 20, Dec 14:
  // they landed a square off). Moved here by a square's height, as the user's long game did.
  await openBot(page, { color: 'w', level: 1 });
  await waitStatus(page, /^Your move\.$/, 'before the board moves');
  await page.evaluate(() => {
    const box = document.querySelector('#v-game .board-box');
    box.style.marginTop = `${document.querySelector('#board cg-board').getBoundingClientRect().height / 8}px`;
  });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await move(page, 'g1', 'f3', touch);
  await waitMoves(page, 2, 'Stockfish answering Nf3 on the moved board');
  check(who, (await page.locator('#moves button').first().innerText()) === 'Nf3', 'a board that moved without resizing still takes taps where it’s drawn', await page.locator('#moves button').first().innerText());

  // Promotion: you choose the piece (1. a4 b5 2. axb5 a6 3. bxa6 Bb7 4. axb7 Nc6, then b7xa8)
  await openBot(page, { color: 'w', level: 1, moves: ['a2a4', 'b7b5', 'a4b5', 'a7a6', 'b5a6', 'c8b7', 'a6b7', 'b8c6'] });
  await waitStatus(page, /^Your move\.$/, 'before promoting');
  await move(page, 'b7', 'a8', touch);
  const promo = page.locator('#promotion[open]');
  await promo.waitFor();
  check(who, await promo.locator('piece.white').count() === 4, 'promoting offers four pieces in your colour');
  await promo.locator('button[data-piece=r]').click();
  await waitMoves(page, 10, 'Stockfish answering bxa8=R');
  check(who, (await page.locator('#moves button').nth(8).innerText()) === 'bxa8=R', 'and plays the one you pick', await page.locator('#moves button').nth(8).innerText());
  check(who, await page.locator('#board cg-board piece.rook.white').count() === 3, 'the new rook is on the board');
  const [theirs, ours] = await page.evaluate(() => ['#top-player', '#bottom-player'].map(p => document.querySelector(`${p} .taken`).getAttribute('aria-label')));
  check(who, !/pawn/.test(theirs) && await page.locator('#top-player .taken piece.pawn').count() === 0, 'the promoted pawn isn’t counted as captured', theirs);
  check(who, /^Has taken 2 pawns, 1 bishop, 1 rook; ahead by \d+$/.test(ours) && await page.locator('#bottom-player .taken piece.black').count() === 4, 'your tray shows the pieces you’ve taken', ours);
  await page.locator('.fx .flying').first().waitFor({ state: 'detached', timeout: 3000 }).catch(() => {});
  check(who, await page.locator('.fx .flying, .taken .coming').count() === 0, 'a captured piece lands in the tray, and nothing is left in the air');
  check(who, (await sounds())[0] === 'promote', 'promoting has its own sound', (await sounds()).join(' '));
  await screenshot(page, `${SHOTS}${who}.png`);

  // A capture's sound, and checkmate's: a check, then the win (1. e4 d5 2. exd5; 1. e4 f6 2. d4 g5 3. Qh5#)
  await openBot(page, { color: 'w', level: 1, moves: ['e2e4', 'd7d5'] });
  await waitStatus(page, /^Your move\.$/, 'before capturing');
  await move(page, 'e4', 'd5', touch);
  await waitMoves(page, 4, 'Stockfish answering exd5');
  check(who, (await sounds())[0] === 'capture', 'a capture has its own sound', (await sounds()).join(' '));
  await openBot(page, { color: 'w', level: 1, moves: ['e2e4', 'f7f6', 'd2d4', 'g7g5'] });
  await waitStatus(page, /^Your move\.$/, 'before mating');
  await move(page, 'd1', 'h5', touch);
  await page.locator('#gameover:not([hidden])').waitFor();
  check(who, (await sounds()).join(' ') === 'check win', 'checkmate sounds a check, then the win', (await sounds()).join(' '));

  // The game review, on Fool's Mate (you as White, and losing): 1. f3 e5 2. g4?? Qh4#
  const rv = await freshPage();
  const rvId = await openBot(rv, { color: 'w', level: 3, moves: ['f2f3', 'e7e5', 'g2g4', 'd8h4'] });
  const rvName = await nameOf(rv);
  await rv.locator('#gameover:not([hidden])').getByRole('button', { name: 'Review this game' }).click();
  check(who, await rv.locator('#review').isVisible() && await rv.locator('#evalbar').isVisible() && await rv.locator('.actions').isHidden(),
    'Review this game opens the review, with the evaluation bar');
  await rv.locator('#rv-progress').waitFor({ state: 'hidden', timeout: 30000 });
  // Each move as "move:rating:badge", the badge read on its own
  const ratings = await rv.locator('#moves button').evaluateAll(bs => bs.map(b => {
    const badge = b.querySelector('.badge');
    return `${b.textContent.slice(badge ? badge.textContent.length : 0)}:${b.dataset.rating}:${badge ? badge.textContent : ''}`;
  }));
  check(who, ratings.length === 4 && ratings.every(r => !/:undefined:|:$/.test(r)), 'every move gets a rating and a badge', ratings.join(' '));
  check(who, ratings[2] === 'g4:blunder:??' && ratings[3] === 'Qh4#:best:★', 'g4 is a blunder (??) and Qh4# the best move (★)', ratings.join(' '));
  await rv.locator('#moves button[data-ply="3"]').click();
  // The move's badge on the board: on g4, in the square's top-right corner
  const sqBadge = rv.locator('#board svg.cg-custom-svgs .sq-badge');
  await sqBadge.first().waitFor({ state: 'attached', timeout: 2000 }).catch(() => {});
  const g4 = await square(rv, 'g4');
  const bb = await sqBadge.first().locator('circle').boundingBox().catch(() => null);
  const size = (await rv.locator('#board cg-board').boundingBox()).width / 8;
  const inCorner = bb && bb.x > g4.x && bb.x + bb.width <= g4.x + size / 2 + 1 && bb.y >= g4.y - size / 2 - 1 && bb.y + bb.height < g4.y;
  check(who, await sqBadge.count() === 1 && await sqBadge.first().getAttribute('data-rating') === 'blunder' && inCorner,
    'the board shows a blunder badge in the corner of g4', bb ? `badge at ${Math.round(bb.x - g4.x)},${Math.round(bb.y - g4.y)} from the centre, ${Math.round(bb.width)} px` : 'no badge');
  const verdict = await rv.locator('#rv-verdict').innerText();
  check(who, /^Your g4\?\? was a blunder\.\s*Best was \S+\. Evaluation .*M1\.$/.test(verdict), 'it says what g4 was, what was best and that it allows mate', JSON.stringify(verdict));
  // The arrow is for whatever the review found best there (not a fixed move: a slower computer can
  // settle on a different, equally good one). Drawn on the next screen refresh; "attached", as a
  // straight arrow's bounding box is 0 px wide.
  const best = await rv.evaluate(id => JSON.parse(localStorage.getItem('chess.reviews.v1'))[id].positions[2].best, rvId);
  const arrow = await rv.locator('#board svg.cg-shapes line').first().waitFor({ state: 'attached', timeout: 2000 }).then(() => true, () => false);
  // chessground's arrows are in board units: a square's centre is at (file - 3.5, 3.5 - rank) with
  // White at the bottom, files and ranks counted from 0
  const at = sq => [sq.charCodeAt(0) - 97 - 3.5, 3.5 - (Number(sq[1]) - 1)];
  const ends = arrow && await rv.locator('#board svg.cg-shapes line').first().evaluate(l => ['x1', 'y1', 'x2', 'y2'].map(a => Number(l.getAttribute(a))));
  const [ox, oy] = at(best.slice(0, 2)), [dx, dy] = at(best.slice(2, 4));
  const fromStart = ends && Math.abs(ends[0] - ox) < 0.01 && Math.abs(ends[1] - oy) < 0.01;
  const towardDest = ends && Math.abs(Math.atan2(ends[3] - ends[1], ends[2] - ends[0]) - Math.atan2(dy - oy, dx - ox)) < 0.01;
  check(who, arrow && fromStart && towardDest, `and draws an arrow for the best move (${best})`, ends ? ends.map(n => n.toFixed(2)).join(',') : 'no arrow');

  // Top lines for the position on the board: after g4, Black's best is the mate
  const lines = () => rv.locator('#rv-lines .rv-line').evaluateAll(ls => ls.map(l => ({ score: l.querySelector('.rv-score').textContent, moves: l.querySelector('.rv-pv').textContent.replace(/\s+/g, ' ').trim() })));
  await rv.waitForFunction(() => /depth \d+/.test(document.querySelector('#rv-lines .rv-lines-head')?.textContent || ''), null, { timeout: 15000 });
  const afterG4 = await lines();
  check(who, afterG4.length >= 1 && afterG4[0].score === '−M1' && afterG4[0].moves.startsWith('2… Qh4#'), 'the top line after g4 is Black’s mate in one', JSON.stringify(afterG4[0]));
  // Jump to g4 and straight back to the start: the lines must be for the start, never left over from g4
  await rv.locator('#moves button[data-ply="3"]').click();
  await rv.locator('#first').click();
  await rv.waitForFunction(() => /depth (1[0-9]|[5-9])\b/.test(document.querySelector('#rv-lines .rv-lines-head')?.textContent || ''), null, { timeout: 15000 });
  const atStart = await lines();
  const legalFirst = new Set(new Chess().moves());
  const firsts = atStart.map(l => l.moves.replace(/^1\.\s+/, '').split(' ')[0]);
  check(who, atStart.length === 3 && firsts.every(m => legalFirst.has(m)) && atStart.every(l => /^[+−]?\d+\.\d$|^0\.0$/.test(l.score)),
    'at the start: three lines, each beginning with a legal first move and a normal score', JSON.stringify(atStart.map(l => `${l.score} ${l.moves}`)));

  // Trying your own line: after 1. f3 e5, play 2. Nc3 instead of g4; then play out Stockfish's best reply from its lines
  await rv.locator('#moves button[data-ply="2"]').click();
  await move(rv, 'b1', 'c3', touch);
  await rv.locator('#rv-explore:not([hidden])').waitFor({ timeout: 3000 });
  check(who, (await rv.locator('#rv-explore-moves').innerText()).replace(/\s+/g, ' ').trim() === '2. Nc3' && await rv.locator('#board cg-board piece.knight.white').count() === 2
    && /your own/.test(await status(rv)), 'moving a piece in the review starts a line of your own', await rv.locator('#rv-explore-moves').innerText());
  await rv.waitForFunction(() => /depth (1[0-9]|[5-9])\b/.test(document.querySelector('#rv-lines .rv-lines-head')?.textContent || '') && document.querySelector('#rv-lines .pv-move'), null, { timeout: 15000 });
  // (The lines can change order as Stockfish searches deeper, so any legal reply will do)
  await rv.locator('#rv-lines .rv-line').first().locator('.pv-move').first().click();
  const line = (await rv.locator('#rv-explore-moves').innerText()).replace(/\s+/g, ' ').trim();
  const replies = new Set(new Chess('rnbqkbnr/pppp1ppp/8/4p3/8/2N2P2/PPPPP1PP/R1BQKBNR b KQkq - 1 2').moves());
  check(who, /^2\. Nc3 \S+$/.test(line) && replies.has(line.split(' ')[2]), 'tapping a move in Stockfish’s lines plays it out in your line', line);
  // A press held while Stockfish redraws its lines (it does, several times a second, as it searches
  // deeper) still counts: a click whose button was swapped out between press and release was lost
  // (CI, Dec 16). Stepping back starts a fresh search; the press is held through its redraws.
  if (mouse) {
    await rv.locator('#prev').click();
    // Found and measured in one go in the page: a redraw between the two would leave nothing to measure
    const pv = await (await rv.waitForFunction(() => {
      const r = document.querySelector('#rv-lines .rv-line .pv-move')?.getBoundingClientRect();
      return r && r.width ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
    })).jsonValue();
    const redraws = () => rv.evaluate(() => globalThis.__linesRedrawn || 0);
    // Redraws counted from the press on
    await rv.evaluate(() => {
      globalThis.__linesRedrawn = 0;
      new MutationObserver(() => globalThis.__linesRedrawn++).observe(document.querySelector('#rv-lines'), { childList: true });
      addEventListener('pointerdown', () => { globalThis.__linesRedrawn = 0; }, { capture: true, once: true });
    });
    await rv.mouse.move(pv.x + pv.width / 2, pv.y + pv.height / 2);
    await rv.mouse.down();
    await rv.waitForTimeout(700);
    const during = await redraws();
    await rv.mouse.up();
    await rv.waitForTimeout(50);
    const cur = (await rv.locator('#rv-explore-moves .current').innerText().catch(() => '')).trim();
    check(who, cur !== 'Nc3' && replies.has(cur) && during === 0 && await redraws() > 0,
      'a move in the lines still plays when the lines are redrawn while it’s held down (they wait for the release)', `now at ${cur || 'nothing'}, ${during} redraws while held`);
  }
  // On a computer the panel is as tall as the window and its boxes share that room: in a short
  // window, with your line and the top lines showing, nothing may be squashed over the next box
  const roomy = rv.viewportSize();
  if (mouse) await rv.setViewportSize({ width: roomy.width, height: 620 });
  await rv.waitForTimeout(100);
  check(who, !(await panelProblems(rv)), 'with your line and the top lines showing, nothing in the panel overlaps', await panelProblems(rv));
  if (mouse) await rv.setViewportSize(roomy);
  await rv.locator('#prev').click();
  check(who, (await rv.locator('#rv-explore-moves .current').innerText()) === 'Nc3', '◀ steps back along your line');
  await rv.locator('#rv-back').click();
  check(who, await rv.locator('#rv-explore').isHidden() && (await rv.locator('#moves .current').innerText()).endsWith('e5'), 'Back to the game returns to where the line left it');

  await rv.locator('#moves button[data-ply="3"]').click();
  await rv.locator('#last').click();
  const last = (await rv.locator('#rv-verdict').innerText()).replace(/\s+/g, ' ');
  check(who, last === 'Stockfish’s Qh4# was the best move. Checkmate.', 'Qh4# is described as Stockfish’s best move, and checkmate', JSON.stringify(last));
  const fill = await rv.locator('#evalbar .fill').evaluate(f => f.style.height);
  check(who, fill === '0%', 'with White mated, the bar is all Black', fill);
  const summary = await rv.locator('#rv-summary').innerText();
  check(who, summary.includes(`${rvName} (white)`) && /Stockfish \(black\)/.test(summary) && /Blunder\s+1\s+0/.test(summary) && /Accuracy\s+[\d.]+\s+[\d.]+/.test(summary), 'the summary shows accuracy and counts for each side', JSON.stringify(summary.replace(/\s+/g, ' ')));
  check(who, await rv.locator('#rv-graph polygon').count() === 1 && await rv.locator('#rv-graph .mark[data-rating="blunder"]').count() === 1, 'the graph draws the game with the blunder marked');
  check(who, (await wide(rv)) <= 0, 'the bar fits beside the board without widening the page', `${await wide(rv)}px over`);
  check(who, !(await panelProblems(rv)), 'the review panel never spills out of its box, nor overlaps itself', await panelProblems(rv));
  await rv.waitForTimeout(400);   // let pieces finish sliding and the bar settle, so the picture shows the final position
  await screenshot(rv, `${SHOTS}${who}-review.png`);
  // Kept in this browser: a reload keeps the analysis, so reviewing again is instant
  await rv.reload();
  await rv.locator('#gameover:not([hidden])').getByRole('button', { name: 'View the board' }).click();
  await rv.locator('#review-game').click();
  check(who, await rv.locator('#rv-progress').isHidden() && (await rv.locator('#moves button[data-rating]').count()) === 4, 'a reload keeps the analysis');
  await rv.locator('#rv-exit').click();
  check(who, await rv.locator('#review').isHidden() && await rv.locator('#evalbar').isHidden() && await rv.locator('.actions').isVisible() && await rv.locator('#review-game').isVisible(), 'Done leaves the review');

  // Past games: the finished game, with who played and who won; it opens for review
  await rv.locator('#menu a[data-view=past]').click();
  const pastCard = rv.locator(`#games-past-grid .game-card[data-id="${rvId}"]`);
  for (let i = 0; i < 8 && !(await pastCard.count()); i++) {
    await rv.locator('#games-past-grid .game-card').first().waitFor();
    if (await rv.locator('#games-more').isVisible()) await rv.locator('#games-more').click(); else await rv.waitForTimeout(200);
  }
  const pastText = (await pastCard.innerText()).replace(/\s+/g, ' ').trim();
  check(who, pastText.startsWith(`${rvName} Stockfish 3`) && /Stockfish 3 won by checkmate · 2 moves/.test(pastText) && await pastCard.locator('.gc-side.b.won').count() === 1,
    'Past games lists it: who played, who won and how', pastText);
  await pastCard.click();
  await rv.locator('#gameover:not([hidden])').waitFor();
  check(who, new URL(rv.url()).searchParams.get('g') === rvId && await rv.locator('#go-review').isVisible(), 'and opens it, ready to review');
  await rv.close();

  // On the live site, stop here: the rest makes games between people, which would be left behind
  if (remote) { check(who, true, 'games between people skipped on the live site'); return; }

  // Playing a person by link: one browser makes a game (each side its own time), a second opens the
  // link and joins, they play, offer and agree a draw, and a third watches
  const host = await freshPage();
  const hostName = await nameOf(host);
  await host.goto('/');
  const id = await newGame(host, { against: 'person', side: 'w', times: { w: [3, 2], b: [10, 5] } });
  await host.locator('#ob-link-row:not([hidden])').waitFor();
  const link = await host.locator('#ob-link').inputValue();
  const clocks = async p => [await p.locator('#bottom-player .clock').innerText(), await p.locator('#top-player .clock').innerText()];
  check(who, /\/\?g=[\w-]{12}$/.test(link) && /^Waiting for an opponent: your game is in Live games/.test(await status(host)), 'it makes a link, and waits in Live games', `${link} ${await status(host)}`);
  check(who, JSON.stringify(await clocks(host)) === '["3:00","10:00"]', 'each side’s own clock', JSON.stringify(await clocks(host)));
  check(who, (await host.locator('#top-player .name').innerText()) === 'Waiting for an opponent…', 'the other side says it’s still to come', await host.locator('#top-player .name').innerText());

  const guest = await freshPage();
  const guestName = await nameOf(guest);
  await guest.goto(link);
  const invite = guest.locator('#confirm[open]');
  await invite.waitFor();
  check(who, (await invite.locator('#confirm-text').innerText()) === `${hostName} invites you to play Black (you 10+5, them 3+2). Play?`, 'the link invites the friend, by the maker’s name, with the times', await invite.locator('#confirm-text').innerText());
  await invite.getByRole('button', { name: 'Play' }).click();
  await waitStatus(guest, new RegExp(`^${hostName}’s move\\.$`), 'the guest joining');
  check(who, await guest.locator('#board.orientation-black').count() === 1, 'the friend plays Black, board turned round');
  await waitStatus(host, /^Your move\.$/, 'the host seeing the guest arrive');
  check(who, (await host.locator('#top-player .name').innerText()) === guestName && await host.locator('#ob-link-row').isHidden(), 'the maker sees the friend arrive, by name, live');

  // Moves cross over, live
  await move(host, 'e2', 'e4', touch);
  await waitMoves(guest, 1, 'e4 reaching the guest');
  check(who, (await guest.locator('#moves button').first().innerText()) === 'e4' && (await status(guest)) === 'Your move.', 'the move reaches the friend');
  check(who, await guest.locator('#bottom-player .clock.running').count() === 1, 'and the friend’s clock is the one running');
  await move(guest, 'e7', 'e5', touch);
  await waitMoves(host, 2, 'e5 reaching the host');
  await waitStatus(host, /^Your move\.$/, 'back to the host');
  await host.waitForTimeout(1200);
  const [mine] = await clocks(host);
  check(who, /^2:5\d$/.test(mine) && await host.locator('#bottom-player .clock.running').count() === 1, 'the maker’s clock now counts down from 3:00', mine);
  // A move out of turn is a premove: shown, not sent, and played as soon as the turn comes
  await move(guest, 'd7', 'd5', touch);
  await guest.waitForTimeout(300);
  const premoved = await guest.locator('#board square.current-premove').count();
  check(who, (await guest.locator('#moves button').count()) === 2 && premoved === 2 && (await host.locator('#moves button').count()) === 2,
    'a move out of turn waits as a premove, unsent', `${premoved} squares marked`);
  await move(host, 'g1', 'f3', touch);
  await waitMoves(host, 4, 'the premove arriving');
  const four = JSON.stringify(await host.locator('#moves button').allInnerTexts());
  check(who, four === '["e4","e5","Nf3","d5"]' && (await guest.locator('#board square.current-premove').count()) === 0,
    'the premove is played the moment the friend’s turn comes', four);
  await waitStatus(host, /^Your move\.$/, 'host to move after the premove');

  // A draw: offered by the maker, accepted by the friend
  await host.locator('#ob-draw').click();
  await guest.locator('#ob-accept:not([hidden])').waitFor();
  check(who, (await status(guest)) === `${hostName} offers a draw.`, 'the friend is told of the offer', await status(guest));
  await guest.locator('#ob-accept').click();
  for (const p of [host, guest]) await p.locator('#gameover:not([hidden])').waitFor();
  check(who, (await host.locator('#go-title').innerText()) === 'Draw' && (await guest.locator('#go-title').innerText()) === 'Draw'
    && (await host.locator('#go-reason').innerText()) === 'By agreement. White 3+2, Black 10+5, 2 moves.', 'both see the draw', await host.locator('#go-reason').innerText());
  check(who, (await host.locator('#go-new').innerText()) === 'Rematch…' && await host.locator('#go-again').isHidden(), 'between people, the card offers a rematch');

  // Someone else with the link watches: the game, but no moves of theirs
  const viewer = await freshPage();
  await viewer.goto(link);
  await waitMoves(viewer, 4, 'the watcher opening the link');
  check(who, /draw, by agreement/.test(await status(viewer)) && await viewer.locator('#ob-draw').isHidden(), 'a third person can see it', await status(viewer));
  for (const p of [host, guest, viewer]) await p.close();

  // Live games: a game is found and joined from the list by a stranger, then watched from the same page
  // by a third person. The devices share one test server, so each finds its own game by id.
  const maker = await freshPage();
  const makerName = await nameOf(maker);
  await maker.goto('/');
  const lid = await newGame(maker, { against: 'person', side: 'w', tc: '5+3' });
  await maker.locator('#ob-link-row:not([hidden])').waitFor();

  const seeker = await freshPage();
  const seekerName = await nameOf(seeker);
  await seeker.goto('/');
  await seeker.locator('#v-home .tile', { hasText: 'Live games' }).click();
  const row = seeker.locator(`#live-open [data-id="${lid}"]`);
  await row.waitFor();
  check(who, (await row.innerText()).replace(/\s+/g, ' ').trim() === `${makerName} You’d play Black · 5+3 each Play`, 'Live games lists it, by name, with the side and times', (await row.innerText()).replace(/\s+/g, ' '));
  // A third person also has Live games open: the game leaves their list once it's taken
  const viewer2 = await freshPage();
  await viewer2.goto('/#live');
  await viewer2.locator(`#live-open [data-id="${lid}"]`).waitFor();
  await row.getByRole('button', { name: 'Play' }).click();
  await waitStatus(seeker, new RegExp(`^${makerName}’s move\\.$`), 'joining from the list');
  check(who, await seeker.locator('#confirm[open]').count() === 0 && await seeker.locator('#board.orientation-black').count() === 1, 'Play joins straight away, as Black');
  await viewer2.locator(`#live-open [data-id="${lid}"]`).waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  check(who, await viewer2.locator(`#live-open [data-id="${lid}"]`).count() === 0, 'and it leaves everyone’s Live games list');
  await waitStatus(maker, /^Your move\.$/, 'the maker seeing the join');
  await move(maker, 'e2', 'e4', touch);
  await waitMoves(seeker, 1, 'e4 reaching the seeker');

  // The third person, still on Live games, sees it appear under Being played by itself
  const live = viewer2.locator(`#games-live-grid .game-card[data-id="${lid}"]`);
  await live.waitFor();
  const lt = (await live.innerText()).replace(/\s+/g, ' ').trim();
  check(who, lt === `${makerName} ${seekerName} 5+3 each · 1 move, Black to move`, 'Being played lists it, with both names', lt);
  await live.click();
  await waitMoves(viewer2, 1, 'the watcher opening it');
  check(who, (await status(viewer2)) === `${seekerName} (Black) to move.` && await viewer2.locator('#ob-draw').isHidden(), 'it shows live, with nothing to play', await status(viewer2));
  await move(seeker, 'e7', 'e5', touch);
  await viewer2.waitForFunction(() => document.querySelectorAll('#moves button').length === 2, null, { timeout: 15000 }).catch(async () => {
    const seen = async p => `${await moveCount(p)} moves, status "${await status(p)}"`;
    const server = await viewer2.evaluate(async id => (await (await fetch(`/api/games/${id}`)).json()).moves?.length, lid).catch(e => e.message);
    throw new Error(`the watcher never saw Black’s reply. Seeker: ${await seen(seeker)}; watcher: ${await seen(viewer2)}; the server has ${server} moves`);
  });
  check(who, true, 'the watcher sees the next move arrive');
  for (const p of [maker, seeker, viewer2]) await p.close();

  // When Stockfish can't work, say so instead of "thinking" forever. Each case in a fresh browser.
  // Its loader missing: the worker reports an error straight away.
  const noLoader = await freshPage();
  await noLoader.route('**/stockfish-19-lite-single.js', r => r.fulfill({ status: 404, body: 'gone' }));
  await openBot(noLoader, { color: 'w', level: 1 });
  await noLoader.waitForFunction(() => /isn’t working/.test(document.querySelector('#status').textContent));
  check(who, (await noLoader.locator('#status').innerText()) === 'Stockfish isn’t working: its files couldn’t be loaded. Reload the page to try again.',
    'a missing engine is reported at once', await noLoader.locator('#status').innerText());
  await noLoader.close();
  // Its .wasm missing: no error at all, the engine just never answers, so the 30-second limit catches
  // it. The page's clock is moved on rather than waiting 30 real seconds.
  const silent = await freshPage();
  await silent.goto('/#new');
  const silentId = await botGame(silent, { color: 'w', level: 1 });
  await silent.clock.install();
  await silent.route('**/*.wasm', r => r.fulfill({ status: 404, body: 'gone' }));
  await silent.goto(`/?g=${silentId}`);
  await silent.locator('#board cg-board piece').first().waitFor();
  await waitStatus(silent, /^Your move\.$/, 'the silent engine at first');
  check(who, true, 'a silent engine looks fine at first');
  await silent.clock.runFor(31000);
  await silent.waitForFunction(() => /isn’t working/.test(document.querySelector('#status').textContent));
  check(who, (await silent.locator('#status').innerText()) === 'Stockfish isn’t working: it didn’t start within 30 seconds. Reload the page to try again.',
    'and is reported once it misses the 30-second limit', await silent.locator('#status').innerText());
  await move(silent, 'e2', 'e4', touch);
  check(who, (await moveCount(silent)) === 0, 'after which you can’t move into a game it can’t answer');
  await silent.close();
}

// Playwright's screenshots add a <style> to the page (to hide the text cursor), which the security
// policy blocks and WebKit reports. That's the test's doing, not the site's, so reports during a
// screenshot don't count; everything else still does.
async function screenshot(page, path) {
  page.shooting = true;
  try { await page.screenshot({ path }); await page.waitForTimeout(100); } finally { page.shooting = false; }
}

// --- Hexagonal chess (/hex): the same page, in its other mode ------------------------------------
const hexLen = f => hex.geometry.cells.filter(c => c.file === f).length;
// A hex position from { cell: piece }, as in tests/hex.test.mjs
const hexPosition = (pieces, turn = 'w') => [...hex.geometry.files].map(f => {
  let out = '', empty = 0;
  for (let rank = 1; rank <= hexLen(f); rank++) {
    const p = pieces[f + rank];
    if (!p) { empty++; continue; }
    if (empty) { out += empty; empty = 0; }
    out += p;
  }
  return out + (empty || '');
}).join('/') + ` ${turn} - 0 1`;
// Every icon the page links to loads from the server, with an image's type, and draws as a picture.
// Returns what's wrong, or '' when all is well.
const iconProblems = page => page.evaluate(async () => {
  const links = [...document.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]')];
  if (links.length !== 3) return `${links.length} icon links, not 3`;
  const bad = [];
  for (const l of links) {
    const res = await fetch(l.href);
    const type = res.headers.get('content-type') || '';
    const img = new Image();
    img.src = l.href;
    const drawn = await img.decode().then(() => img.naturalWidth > 0, () => false);
    if (!res.ok || !type.startsWith('image/') || !drawn) bad.push(`${new URL(l.href).pathname}: ${res.status} ${type}${drawn ? '' : ', not drawn'}`);
  }
  return bad.join('; ');
});
async function hexCell(page, name) {
  await page.evaluate(() => window.scrollTo(0, 0));
  const b = await page.locator(`#hexboard polygon[data-cell="${name}"]`).boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
async function hexTap(page, name, touch) {
  const { x, y } = await hexCell(page, name);
  if (touch) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y);
  await page.waitForTimeout(50);   // a person's pace, as for square chess
}
const hexMove = async (page, from, to, touch) => { await hexTap(page, from, touch); await hexTap(page, to, touch); };
// The next move on one device, as soon as the page takes it: it waits for the last move to be saved
// on the server, which on the live site can take a moment longer than the test does to tap (Dec 17)
async function hexMoveNext(page, from, to, touch) {
  for (let i = 0; i < 30; i++) {
    await hexTap(page, from, touch);
    if (await page.locator('[data-dest]').count()) return hexTap(page, to, touch);
    await page.waitForTimeout(100);
  }
  throw new Error(`${from} never became movable`);
}
const hexMoves = page => page.locator('#moves button').allInnerTexts();
const hexPieces = page => page.locator('#hexboard .hex-pieces piece');

// A hex game made straight on the server (two players on one device, or against the bot), from a
// chosen position if given (the test server allows that; the site never does), with some moves
// played, its seat kept in this browser as the page would keep it. Then opened.
async function hexGame(page, { against = 'local', color = 'w', level = 1, start = null, moves = [], evalBar = false } = {}) {
  if (!page.url().startsWith('http')) await page.goto('/hex#new');   // storage needs the site open
  const id = await page.evaluate(async ({ against, color, level, start, moves, evalBar }) => {
    const post = async (path, body) => {
      const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'chess' }, body: JSON.stringify(body) });
      const data = await r.json();
      if (!r.ok) throw new Error(`${path}: ${data.error}`);
      return data;
    };
    const g = await post('/api/games', { variant: 'hex', against, color, level, evalBar, start, name: localStorage.getItem('chess.name.v1') || 'Tester' });
    for (const move of moves) await post(`/api/games/${g.id}/move`, { seat: g.seat, move });
    const seats = JSON.parse(localStorage.getItem('chess.seats.v1') || '{}');
    seats[g.id] = { seat: g.seat, color: g.color };
    localStorage.setItem('chess.seats.v1', JSON.stringify(seats));
    return g.id;
  }, { against, color, level, start, moves, evalBar });
  await page.goto(`/hex?g=${id}`);
  await hexPieces(page).first().waitFor();
  return id;
}
// Starting a hex game from the New game page (the page is in hex mode already)
async function hexNewGame(page, { against = 'local', side = 'w', level, evalBar, tc } = {}) {
  if (await page.locator('#v-new').isHidden()) await page.locator('#menu a[data-view=new]:visible, .tile.primary:visible').first().click();
  const f = page.locator('#new-form');
  await f.waitFor();
  await f.locator(`input[name=against][value=${against}]`).check({ force: true });
  if (against !== 'local') await f.locator(`input[name=side][value=${side}]`).check({ force: true });
  if (level) await f.locator('#level').evaluate((el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }, level);
  if (evalBar !== undefined && against !== 'person') await f.locator('#ng-eval').setChecked(evalBar);
  if (tc) await f.locator(`input[name=tc][value="${tc}"]`).check({ force: true });
  await f.locator('#ng-start').click();
  await page.waitForURL(/\/hex\?g=/);
  await hexPieces(page).first().waitFor();
  return new URL(page.url()).searchParams.get('g');
}
const plies = (page, n, why) => page.waitForFunction(n => document.querySelectorAll('#moves button').length === n, n, { timeout: 15000 })
  .catch(() => { throw new Error(`waiting for ${n} moves (${why})`); });
const cardText = async p => `${await p.locator('#go-title').innerText()} | ${await p.locator('#go-reason').innerText()} | ${await p.locator('#go-score').innerText()}`;

// The game review in hex mode, with the bot as the analyst, on a hex "Fool's Mate": White's
// 1. Kf1?? lets Black mate with Qxh1# (found by searching small positions; White had 22 safe moves)
const FOOL = hexPosition({ g1: 'K', f11: 'k', a3: 'q', e2: 'R', e1: 'P', h1: 'P', f2: 'P' });
async function hexReview(rv, who) {
  const linesIn = () => rv.waitForFunction(() => /depth \d+$/.test(document.querySelector('#rv-lines .rv-lines-head')?.textContent || ''), null, { timeout: 15000 });
  // The Fool's Mate starts from a chosen position, which only the test server allows
  if (!remote) {
  const id = await hexGame(rv, { start: FOOL, moves: ['g1f1', 'a3h1'] });
  await rv.locator('#gameover:not([hidden])').getByRole('button', { name: 'Review this game' }).click();
  check(who, await rv.locator('#review').isVisible() && await rv.locator('#evalbar').isVisible() && await rv.locator('.actions').isHidden(),
    'hex: Review this game opens the review, with the evaluation bar');
  await rv.locator('#rv-progress').waitFor({ state: 'hidden', timeout: 30000 });
  const ratings = await rv.locator('#moves button').evaluateAll(bs => bs.map(b => {
    const badge = b.querySelector('.badge');
    return `${b.textContent.slice(badge ? badge.textContent.length : 0)}:${b.dataset.rating}:${badge ? badge.textContent : ''}`;
  }));
  check(who, ratings.length === 2 && ratings[0] === 'Kf1:blunder:??' && ratings[1] === 'Qxh1#:best:★', 'hex: Kf1 is a blunder (??) and Qxh1# the best move (★)', ratings.join(' '));
  await rv.locator('#next').click();   // the review opens at the start: on to Kf1
  // The badge in the top-right corner of f1, where the king went
  const f1 = await rv.locator('#hexboard polygon[data-cell="f1"]').boundingBox();
  const bb = await rv.locator('[data-shape="badge f1 blunder"] circle').boundingBox().catch(() => null);
  const inCorner = bb && bb.x + bb.width / 2 > f1.x + f1.width / 2 && bb.y + bb.height / 2 < f1.y + f1.height / 2
    && bb.x < f1.x + f1.width + 2 && bb.y + bb.height > f1.y - 2;
  check(who, !!inCorner, 'hex: the board shows a blunder badge in the corner of f1', bb ? `${Math.round(bb.x - f1.x)},${Math.round(bb.y - f1.y)} in a ${Math.round(f1.width)} px cell` : 'no badge');
  const verdict = (await rv.locator('#rv-verdict').innerText()).replace(/\s+/g, ' ');
  check(who, /^White’s Kf1\?\? was a blunder\. Best was \S+\. Evaluation −M1\.$/.test(verdict), 'hex: it says what Kf1 was, what was best and that it allows mate', JSON.stringify(verdict));
  // The arrow is for whatever the review found best (not a fixed move: several are equally good)
  const best = await rv.evaluate(id => JSON.parse(localStorage.getItem('chess.reviews.v1'))[id].positions[0].best, id);
  const arrow = await rv.locator('[data-shape^="arrow"]').evaluateAll(s => s.map(e => e.dataset.shape));
  const [, bestFrom, bestTo] = (best || '').match(/^([a-l]\d{1,2})([a-l]\d{1,2})[qrbn]?$/) || [];
  check(who, !!bestFrom && JSON.stringify(arrow) === JSON.stringify([`arrow ${bestFrom} ${bestTo} green`]),
    `hex: and draws an arrow for the best move (${best})`, JSON.stringify(arrow));
  // Top lines after Kf1: Black's mate first
  const lines = () => rv.locator('#rv-lines .rv-line').evaluateAll(ls => ls.map(l => ({ score: l.querySelector('.rv-score').textContent, moves: l.querySelector('.rv-pv').textContent.trim() })));
  await linesIn();
  const afterKf1 = await lines();
  check(who, afterKf1.length === 3 && afterKf1[0].score === '−M1' && afterKf1[0].moves === '1… Qxh1#', 'hex: the top line after Kf1 is Black’s mate in one, among three', JSON.stringify(afterKf1));
  // Straight back to the start: the lines must be for the start, never left over from after Kf1
  await rv.locator('#first').click();
  await linesIn();
  const atStart = await lines();
  const firstNames = new Set(hex.legal(FOOL).map(m => hex.replay(FOOL, [m]).names[0]));
  const firsts = atStart.map(l => l.moves.replace(/^1\.\s+/, '').split(' ')[0]);
  check(who, atStart.length === 3 && firsts.every(m => firstNames.has(m)) && !firsts.includes('Kf1'),
    'hex: at the start, three lines, each a legal first move, and none of them Kf1', JSON.stringify(atStart));
  // Trying a line of your own, as in square chess: a move on the board starts it, and the bot judges it
  const mine = hex.legal(FOOL).find(m => m !== 'g1f1');
  await hexMove(rv, mine.slice(0, 2), mine.slice(2, 4), false);
  await rv.locator('#rv-explore:not([hidden])').waitFor({ timeout: 3000 });
  const mineName = hex.replay(FOOL, [mine]).names[0];
  check(who, (await rv.locator('#rv-explore-moves').innerText()).trim() === `1. ${mineName}` && /your own/.test(await status(rv)), 'hex: moving a piece in the review starts a line of your own',
    `${await rv.locator('#rv-explore-moves').innerText()} (played ${mineName})`);
  await rv.locator('#rv-back').click();
  await rv.locator('#last').click();
  const last = (await rv.locator('#rv-verdict').innerText()).replace(/\s+/g, ' ');
  check(who, last === 'Black’s Qxh1# was the best move. Checkmate.', 'hex: Qxh1# is described as the best move, and checkmate', JSON.stringify(last));
  const fill = await rv.locator('#evalbar .fill').evaluate(f => f.style.height);
  check(who, fill === '0%', 'hex: with White mated, the bar is all Black', fill);
  const summary = (await rv.locator('#rv-summary').innerText()).replace(/\s+/g, ' ');
  check(who, /White Black/.test(summary) && /Blunder 1 0/.test(summary) && /Accuracy [\d.]+ [\d.]+/.test(summary), 'hex: the summary shows accuracy and counts for each side', JSON.stringify(summary));
  check(who, await rv.locator('#rv-graph polygon').count() === 1 && await rv.locator('#rv-graph .mark[data-rating="blunder"]').count() === 1, 'hex: the graph draws the game with the blunder marked');
  const wide = await rv.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  check(who, wide <= 0, 'hex: the bar fits beside the board without widening the page', `${wide}px over`);
  // Saved: a reload keeps the analysis
  await rv.reload();
  await rv.locator('#gameover:not([hidden])').getByRole('button', { name: 'View the board' }).click();
  await rv.locator('#review-game').click();
  check(who, await rv.locator('#rv-progress').isHidden() && (await rv.locator('#moves button[data-rating]').count()) === 2, 'hex: a reload keeps the analysis');
  await rv.locator('#rv-exit').click();
  check(who, await rv.locator('#review').isHidden() && await rv.locator('#evalbar').isHidden() && await rv.locator('.actions').isVisible()
    && (await rv.locator('[data-shape]').count()) === 0, 'hex: Done leaves the review, and its arrow and badge go');
  }

  // A long game: the move list scrolls, and the current move must stay in view as the review steps
  // through (it scrolled before the review was drawn, which then squeezed the list: Nov 8)
  // At 1200 × 900 on a computer the panel is exactly the window's height, so the list is what gives
  // way (where it was seen); on phones the page scrolls instead
  const { moves } = JSON.parse(readFileSync(new URL('data/hex-long-game.json', import.meta.url), 'utf8'));
  if (who.startsWith('Desktop')) await rv.setViewportSize({ width: 1200, height: 900 });
  // With its analysis already saved (as after a reload), so the progress bar is gone: while it
  // shows, the list is at its smallest already and the panel scrolls instead (the squeeze needs a
  // finished analysis). The scores are made up: only the layout is being checked here.
  const longId = await hexGame(rv, { moves });
  const states = hex.replay(hex.start(), moves).states;
  const saved = { key: `${hex.start()}|${moves.join(' ')}`, positions: states.map((s, i) => ({ score: { cp: (i % 7) * 10 }, best: null, turn: hex.turn(s), legal: hex.legal(s).length })) };
  await rv.evaluate(([id, r]) => { const all = JSON.parse(localStorage.getItem('chess.reviews.v1') || '{}'); all[id] = r; localStorage.setItem('chess.reviews.v1', JSON.stringify(all)); }, [longId, saved]);
  await rv.reload();
  await rv.locator('#gameover:not([hidden])').getByRole('button', { name: 'Review this game' }).click();
  check(who, await rv.locator('#rv-progress').isHidden(), 'hex: a saved analysis is used as it is, with nothing left to analyse');
  const inView = () => rv.evaluate(() => {
    const c = document.querySelector('#moves .current'), l = document.getElementById('moves');
    if (!c) return 'no current move';
    const a = c.getBoundingClientRect(), b = l.getBoundingClientRect();
    return a.top >= b.top - 1 && a.bottom <= b.bottom + 1 ? '' : `${Math.round(a.top - b.top)}..${Math.round(a.bottom - b.bottom)} px from the list's edges`;
  });
  const scrolls = await rv.locator('#moves').evaluate(l => l.scrollHeight > l.clientHeight);
  // Stepping forward puts the current move at the list's bottom edge, where the squeeze hides it
  for (let i = 0; i < 30; i++) await rv.keyboard.press('ArrowRight');
  await linesIn();
  const forward = await inView();
  await rv.keyboard.press('End');
  await linesIn().catch(() => {});   // the last position (mate) has no lines, just its message
  const atEnd = await inView();
  check(who, !forward && !atEnd, `hex: in a long game's review the current move stays in view${scrolls ? '' : ' (the list doesn’t scroll here)'}`, `${forward} ${atEnd}`);
  await rv.locator('#rv-exit').click();
  await rv.close();
}

// Arrows and circles drawn with the mouse, as on the square board (chessground): the right button
async function hexArrows(page, who) {
  const shapes = () => page.locator('[data-shape]').evaluateAll(s => s.map(e => e.dataset.shape));
  const rightDrag = async (from, to, keys = []) => {
    const [a, b] = [await hexCell(page, from), await hexCell(page, to)];
    for (const k of keys) await page.keyboard.down(k);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 3 });
    await page.mouse.move(b.x, b.y, { steps: 3 });
    await page.mouse.up({ button: 'right' });
    for (const k of keys) await page.keyboard.up(k);
    await page.waitForTimeout(16);
  };
  const before = JSON.stringify(await hexMoves(page));
  await rightDrag('f3', 'f6');
  check(who, JSON.stringify(await shapes()) === '["arrow f3 f6 green"]', 'a right-button drag draws a green arrow', JSON.stringify(await shapes()));
  // It starts on the first cell's centre on screen, and points at the second's
  const ends = await page.locator('[data-shape="arrow f3 f6 green"]').evaluate(l => {
    const m = l.getScreenCTM(), pt = (x, y) => new DOMPoint(x, y).matrixTransform(m);
    const a = pt(l.x1.baseVal.value, l.y1.baseVal.value), b = pt(l.x2.baseVal.value, l.y2.baseVal.value);
    return { ax: a.x, ay: a.y, bx: b.x, by: b.y };
  });
  const [c3, c6] = [await hexCell(page, 'f3'), await hexCell(page, 'f6')];
  const along = ((ends.bx - ends.ax) * (c6.x - c3.x) + (ends.by - ends.ay) * (c6.y - c3.y)) / Math.hypot(ends.bx - ends.ax, ends.by - ends.ay) / Math.hypot(c6.x - c3.x, c6.y - c3.y);
  check(who, Math.hypot(ends.ax - c3.x, ends.ay - c3.y) < 2 && along > 0.999, 'the arrow lines up with the cells on screen',
    `start ${Math.round(Math.hypot(ends.ax - c3.x, ends.ay - c3.y))}px off, direction ${along.toFixed(4)}`);
  check(who, JSON.stringify(await hexMoves(page)) === before && (await page.locator('[data-dest]').count()) === 0,
    'drawing neither moves nor picks up a piece');
  await rightDrag('e7', 'e7');
  await rightDrag('c2', 'c4', ['Shift']);
  check(who, JSON.stringify(await shapes()) === '["arrow f3 f6 green","circle e7 green","arrow c2 c4 red"]',
    'letting go on the same cell draws a circle, and with Shift the arrow is red', JSON.stringify(await shapes()));
  await rightDrag('f3', 'f6');
  check(who, JSON.stringify(await shapes()) === '["circle e7 green","arrow c2 c4 red"]', 'drawing the same arrow again takes it away', JSON.stringify(await shapes()));
  const menu = await page.evaluate(() => {
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    document.querySelector('#hexboard polygon[data-cell="f6"]').dispatchEvent(e);
    return e.defaultPrevented;
  });
  check(who, menu, 'the browser’s right-click menu doesn’t open over the board');
  await hexTap(page, 'e7', false);   // an empty cell (Black's pawn left it)
  check(who, (await shapes()).length === 0, 'a plain click clears the drawing', JSON.stringify(await shapes()));
}

async function hexFlow(page, who, { touch, mouse, freshPage }) {
  // /hex is the same page as square chess, in hexagonal chess's mode: its home, the four places
  await page.goto('/hex');
  await page.locator('#v-home:not([hidden])').waitFor();
  const tiles = await page.locator('#v-home .tile').allInnerTexts();
  check(who, (await page.locator('#home-title').innerText()) === 'Hexagonal chess' && tiles.length === 4 && /^New game/.test(tiles[0]) && (await page.title()) === 'Hexagonal chess · pacificfish',
    'hex: /hex is the new page, in hexagonal chess’s mode, with the four places', `${await page.locator('#home-title').innerText()} | ${await page.title()}`);
  check(who, (await page.locator('#v-home .tile.primary').getAttribute('href')) === '/hex#new', 'and its links stay in hexagonal chess', await page.locator('#v-home .tile.primary').getAttribute('href'));
  const icons = await iconProblems(page);
  check(who, !icons, 'the site’s icon loads here too', icons);
  // Home shows the mode's board exactly where a game's board goes (on computers; phones hide the menu there)
  const where = sel => page.locator(sel).evaluate(e => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(','); });
  const homeBoard = await where('#home-hexboard');
  check(who, (await page.locator('#home-hexboard polygon[data-cell]').count()) === 91 && (await page.locator('#home-hexboard .hex-pieces piece').count()) === 36 && await page.locator('#home-board').isHidden(),
    'home shows the hex board in its starting position');

  // New game: the same choices as square chess, with the site's bot, and two players on one device
  await page.locator('.tile.primary').click();
  await page.locator('#v-new:not([hidden])').waitFor();
  const against = await page.locator('#ng-against label').allInnerTexts();
  check(who, JSON.stringify(against) === '["A person","The bot","Two players here"]' && (await page.locator('#ng-title').innerText()) === 'New game of hexagonal chess',
    'New game offers a person, the bot, or two players here', JSON.stringify(against));
  await page.locator('input[name=against][value=bot]').check({ force: true });
  const levels = await page.locator('#level').evaluate(l => `${l.min}-${l.max}`);
  check(who, levels === '1-3' && /^How long the bot thinks/.test(await page.locator('#ng-level-label').innerText()) && await page.locator('#ng-eval').isVisible(),
    'the bot has three levels, and the evaluation bar switch', `${levels} ${await page.locator('#ng-level-label').innerText()}`);
  await page.locator('input[name=against][value=local]').check({ force: true });
  check(who, await page.locator('#ng-side').isHidden() && await page.locator('#ng-person').isHidden() && await page.locator('#ng-local').isVisible(), 'two players here needs no side or clock');
  await page.locator('#ng-start').click();
  await page.waitForURL(/\/hex\?g=/);
  await hexPieces(page).first().waitFor();

  check(who, (await page.locator('#hexboard polygon[data-cell]').count()) === 91 && await page.locator('#board').isHidden(), 'the hex board has 91 cells (and the square board is put away)');
  if (!touch) check(who, (await where('#hexboard')) === homeBoard, 'the game’s board is exactly where home’s was (a game with no clock, too)', `${homeBoard} vs ${await where('#hexboard')}`);
  // The test browsers can't double-tap to zoom, so this checks the setting that stops it on phones
  const zoom = await page.evaluate(() => [getComputedStyle(document.documentElement).touchAction, getComputedStyle(document.getElementById('hexboard')).touchAction]);
  check(who, zoom[0] === 'manipulation' && zoom[1] === 'none', 'no double-tap zoom on the page, nor on the board', zoom.join(', '));
  // iPhones zoomed anyway: the board must cancel each touch's end, which is what stops it there
  if (touch) {
    await page.evaluate(() => document.addEventListener('touchend', e => { window.touchEndCancelled = e.defaultPrevented; }, { once: true }));
    await hexTap(page, 'f6', touch);   // an empty cell: nothing happens
    const cancelled = await page.evaluate(() => window.touchEndCancelled);
    check(who, cancelled === true, 'a tap on the board cancels the touch’s end, so iPhones don’t zoom', String(cancelled));
  }
  check(who, (await hexPieces(page).count()) === 36, 'and 36 pieces');
  check(who, (await status(page)) === 'White to move.', 'White moves first', await status(page));
  const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  check(who, over <= 0, 'nothing is wider than the screen', `${over}px over`);
  const box = await page.locator('#hexboard').boundingBox();
  check(who, box.width >= 300, 'the board is big enough', `${Math.round(box.width)}×${Math.round(box.height)}`);
  // Each cell's centre lands on that cell: what a tap there would hit
  const hits = await page.evaluate(() => [...document.querySelectorAll('#hexboard polygon[data-cell]')].filter(p => {
    const r = p.getBoundingClientRect();
    const at = document.elementsFromPoint(r.x + r.width / 2, r.y + r.height / 2).find(e => e.matches('polygon[data-cell]'));
    return at === p;
  }).length);
  check(who, hits === 91, 'every cell is where it’s drawn', `${hits} of 91`);

  // Tapping a piece shows where it can go; a second tap moves it. Both sides move on one device.
  await hexTap(page, 'f5', touch);
  check(who, JSON.stringify(await page.locator('[data-dest]').evaluateAll(d => d.map(e => e.dataset.dest))) === '["f6"]', 'the f5 pawn can only go to f6 (f7 is taken)');
  await hexTap(page, 'f6', touch);
  await plies(page, 1, 'f6');
  await hexMoveNext(page, 'e7', 'e6', touch);
  await plies(page, 2, 'e6');
  check(who, JSON.stringify(await hexMoves(page)) === '["f6","e6"]', 'moves are played and named, both sides on one device', JSON.stringify(await hexMoves(page)));
  if (!touch) await hexArrows(page, who);
  check(who, (await page.evaluate(() => scrollY)) === 0, 'playing a move doesn’t scroll the page', `${await page.evaluate(() => scrollY)}px`);
  // In a long game the list scrolls itself to the latest move, and the page still doesn't move
  {
    const moves = [];
    for (let i = 0; i < 40; i++) {
      const r = hex.replay(hex.start(), moves);
      if (r.result) break;
      moves.push(hex.legal(r.states.at(-1))[0]);
    }
    const lp = await freshPage();
    await hexGame(lp, { moves });
    await lp.locator('#moves button.current').waitFor().catch(() => {});
    const seen = await lp.evaluate(() => {
      const c = (document.querySelector('#moves button.current') || document.querySelector('#moves li:last-child button:last-child')).getBoundingClientRect(), l = document.querySelector('#moves').getBoundingClientRect();
      return { inList: c.top >= l.top - 1 && c.bottom <= l.bottom + 1, scrollY };
    });
    check(who, moves.length > 20 && seen.inList && seen.scrollY === 0, 'in a long game the list shows the latest move, without scrolling the page', `${moves.length} moves, ${JSON.stringify(seen)}`);
    await lp.close();
  }
  check(who, (await page.locator('[data-mark="last e6"]').count()) === 1, 'the last move is lit');
  await hexMove(page, 'f6', 'f7', touch);
  check(who, (await hexMoves(page)).length === 2, 'a pawn can’t move into a piece');

  // Dragging, with a mouse
  if (mouse) {
    await hexTap(page, 'd1', false);
    const dests = await page.locator('[data-dest]').evaluateAll(d => d.map(e => e.dataset.dest));
    await hexTap(page, 'd1', false);   // and put it down again
    const from = await hexCell(page, 'd1'), to = await hexCell(page, dests[0]);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.up();
    await plies(page, 3, 'the drag');
    check(who, (await hexMoves(page)).length === 3 && (await hexMoves(page))[2].startsWith('N'), 'a piece can be dragged', JSON.stringify(await hexMoves(page)));
    await page.locator('#undo').click();
    await plies(page, 2, 'taking the drag back');
  }

  await page.reload();
  await plies(page, 2, 'the reload');
  check(who, JSON.stringify(await hexMoves(page)) === '["f6","e6"]', 'a reload keeps the game (it’s on the server)');
  await page.locator('#undo').click();
  await plies(page, 1, 'Take back');
  check(who, JSON.stringify(await hexMoves(page)) === '["f6"]' && (await status(page)) === 'Black to move.', 'Take back takes back one move', await status(page));
  await page.locator('#first').click();
  check(who, (await page.locator('#hexboard .hex-pieces piece[data-cell="f5"]').count()) === 1 && /Looking at/.test(await status(page)), 'the first-move button shows the start');
  await hexTap(page, 'e7', touch);
  check(who, (await page.locator('[data-dest]').count()) === 0, 'and nothing moves while looking back');
  await page.locator('#last').click();

  // Turning the board: Black at the bottom, so f7 is drawn below f5
  await page.locator('#flip').click();
  const [f5, f7] = [await hexCell(page, 'f5'), await hexCell(page, 'f7')];
  check(who, f7.y > f5.y && (await page.locator('#bottom-player .name').innerText()) === 'Black', 'Flip board puts Black at the bottom');
  await page.locator('#flip').click();
  await page.locator('#auto-turn').check();
  check(who, (await page.locator('#bottom-player .name').innerText()) === 'Black', 'with "turn the board", whoever is to move is at the bottom');
  await hexMoveNext(page, 'e7', 'e6', touch);
  await plies(page, 2, 'e6 again');
  check(who, (await page.locator('#bottom-player .name').innerText()) === 'White', 'and it turns after each move');
  await page.locator('#auto-turn').uncheck();   // White stays at the bottom for what follows

  // From here to Call off, games start from chosen positions, which only the test server allows
  if (!remote) {
  // Promotion: four pieces to choose from, and the pawn becomes the one chosen
  await hexGame(page, { start: hexPosition({ f10: 'P', b1: 'K', k7: 'k' }) });
  await hexMove(page, 'f10', 'f11', touch);
  await page.locator('#promotion[open]').waitFor();
  check(who, (await page.locator('#promotion piece.white').count()) === 4, 'promoting offers four white pieces');
  await page.locator('#promotion button[data-piece="n"]').click();
  await plies(page, 1, 'the promotion');
  check(who, JSON.stringify(await hexMoves(page)) === '["f11=N"]' && (await page.locator('#hexboard .hex-pieces piece[data-cell="f11"].knight').count()) === 1, 'and the pawn becomes a knight');

  // Checkmate, and the result card
  await hexGame(page, { start: hexPosition({ a6: 'k', a1: 'K', b4: 'Q' }) });
  await hexMove(page, 'b4', 'c6', touch);
  await page.locator('#gameover:not([hidden])').waitFor();
  check(who, (await page.locator('#go-title').innerText()) === 'White wins' && (await page.locator('#go-score').innerText()) === '1-0', 'checkmate ends the game: White wins, 1-0', await cardText(page));
  check(who, (await page.locator('[data-mark="check a6"]').count()) === 1, 'with the mated king lit');
  await page.locator('#go-close').click();
  check(who, await page.locator('#gameover').isHidden(), 'View the board puts the card away');

  // Stalemate scores ¾ to the side giving it
  await hexGame(page, { start: hexPosition({ a6: 'k', a2: 'K', d7: 'Q' }) });
  await hexMove(page, 'a2', 'b4', touch);
  await page.locator('#gameover:not([hidden])').waitFor();
  check(who, (await page.locator('#go-title').innerText()) === 'White scores ¾' && (await page.locator('#go-score').innerText()) === '¾–¼', 'stalemate: White scores ¾–¼', await cardText(page));
  check(who, (await page.locator('#moves li.result').innerText()) === '¾–¼', 'and the move list ends with it', await page.locator('#moves li.result').innerText());

  // Play again: a new game on one device, at once
  await page.locator('#go-again').click();
  await page.waitForFunction(() => document.querySelectorAll('#hexboard .hex-pieces piece').length === 36 && !document.querySelector('#moves button'));
  check(who, (await status(page)) === 'White to move.' && /\/hex\?g=/.test(page.url()), 'Play again starts a new game on this device', await status(page));
  // Call off: a game on one device can be called off at any point, and isn't kept
  await hexMove(page, 'f5', 'f6', touch);
  await plies(page, 1, 'a move to call off');
  await page.locator('#ob-abort').click();
  await page.locator('#confirm[open]').waitFor();
  await page.locator('#confirm button[value="no"]').click();
  check(who, (await hexMoves(page)).length === 1 && !(await page.locator('#gameover').isVisible()), 'Call off asks first, and Cancel keeps the game going');
  } else check(who, true, 'hex games from chosen positions skipped on the live site');
  // Done with this page: home, so its game's live stream closes (WebKit allows only a few open
  // connections to one server across all of a browser's pages, and the tests below open many)
  await page.goto('/hex');

  // The chess page's Change game mode: hexagonal chess, with its board, turns the page into hex mode
  const np = await freshPage();
  await np.goto('/');
  await np.locator('#v-home .mode-open').click();
  const hexMode = np.locator('#mode-box[open] button.mode[data-mode=hex]');
  await hexMode.waitFor();
  check(who, (await hexMode.locator('.thumb-hex piece').count()) === 36, 'Change game mode shows hexagonal chess with a small board of its own');
  await hexMode.click();
  await np.waitForURL(u => new URL(u).pathname === '/hex');
  await np.locator('#v-home:not([hidden])').waitFor();
  check(who, (await np.locator('#home-title').innerText()) === 'Hexagonal chess' && (await np.locator('#mode-now').innerText()) === 'Now: Hexagonal chess',
    'and choosing it turns the page into hexagonal chess, at its home', await np.locator('#home-title').innerText());
  await np.locator('#v-home .mode-open').click();
  await np.locator('#mode-box[open] button.mode[data-mode=chess]').click();
  await np.waitForURL(u => new URL(u).pathname === '/');
  check(who, (await np.locator('#home-title').innerText()) === 'Chess', 'and back to chess the same way');
  await np.close();

  // Against the site's bot. On the live site too: it thinks in the browser (the game is kept, as
  // Stockfish games are)
  {
    const bp = await freshPage();
    const me = await nameOf(bp);
    await bp.goto('/hex');
    await hexNewGame(bp, { against: 'bot', side: 'b', level: 1, evalBar: true });
    await plies(bp, 1, 'the bot opening as White');
    // The evaluation bar, asked for in New game: the bot judges the position on the board
    await bp.waitForFunction(() => document.querySelector('#evalbar .score').textContent !== '', null, { timeout: 15000 }).catch(() => {});
    const hexBar = await bp.evaluate(() => [!document.getElementById('evalbar').hidden, document.body.classList.contains('eval-on'), document.querySelector('#evalbar .score').textContent]);
    check(who, hexBar[0] && hexBar[1] && /^(\d+\.\d|M\d+)$/.test(hexBar[2]), 'with the switch on in New game, the evaluation bar shows while playing, with a score', JSON.stringify(hexBar));
    const [c5, c7] = [await hexCell(bp, 'f5'), await hexCell(bp, 'f7')];
    const names = async () => `${await bp.locator('#bottom-player .name').innerText()} / ${await bp.locator('#top-player .name').innerText()}`;
    await waitStatus(bp, /^Your move\.$/, 'the bot’s first move');
    check(who, (await names()) === `${me} (you) / The bot · Quick` && c7.y > c5.y,
      'playing the bot as Black: it moves first, with you at the bottom', `${await status(bp)} | ${await names()}`);
    const engine = await bp.evaluate(() => document.body.dataset.botEngine);
    check(who, engine === 'wasm', 'the bot thinks with the WebAssembly engine', engine);
    const judge = await bp.evaluate(() => document.body.dataset.botJudge);
    check(who, judge === 'net', 'the bot judges by the neural network', judge);
    // A move of yours (the first legal one, whatever the bot played), and its reply
    const id = new URL(bp.url()).searchParams.get('g');
    const sofar = await bp.evaluate(async id => (await (await fetch(`/api/games/${id}`)).json()), id);
    const [, from, to] = hex.legal(hex.replay(sofar.start, sofar.moves).states.at(-1))[0].match(/^([a-l]\d{1,2})([a-l]\d{1,2})/);
    await hexMove(bp, from, to, touch);
    await plies(bp, 3, 'the bot’s reply');
    await waitStatus(bp, /^Your move\.$/, 'after the bot’s reply');
    check(who, true, 'your move, then the bot answers');
    await bp.locator('#undo').click();
    await plies(bp, 1, 'Take back');
    check(who, (await hexMoves(bp)).length === 1 && (await status(bp)) === 'Your move.', 'Take back takes back your move and its reply', JSON.stringify(await hexMoves(bp)));
    await bp.reload();
    await plies(bp, 1, 'the reload');
    check(who, (await names()) === `${me} (you) / The bot · Quick`, 'a reload keeps the game against the bot', await names());
    // Live games lists it under Being played, with a hex picture
    const watch = await freshPage();
    await watch.goto('/hex#live');
    const lc = watch.locator(`#games-live-grid .game-card[data-id="${id}"]`);
    await lc.waitFor();
    const lct = (await lc.innerText()).replace(/\s+/g, ' ').trim();
    check(who, lct === `The bot (Quick) ${me} Hexagonal · vs The bot · 1 move, Black to move` && await lc.locator('.thumb-hex piece').count() === 36,
      'Live games lists a game against the bot, with a hex picture', lct);
    await watch.close();
    // Coming back home offers to resume it
    await bp.goto('/hex');
    const rb = bp.locator('#resume-box[open]');
    await rb.waitFor();
    check(who, /Against the bot \(Quick\)/.test(await rb.innerText()) && /Hexagonal/.test(await rb.innerText()), 'going home offers to resume it', (await rb.innerText()).replace(/\s+/g, ' '));
    await rb.getByRole('button', { name: 'Resume' }).first().click();
    await plies(bp, 1, 'resumed');
    // With a mate in one, it plays it (from a chosen position: not on the live site)
    if (!remote) {
      await hexGame(bp, { against: 'bot', color: 'b', start: hexPosition({ a6: 'k', a1: 'K', b4: 'Q' }) });
      await bp.locator('#gameover:not([hidden])').waitFor({ timeout: 15000 });
      check(who, (await cardText(bp)) === 'The bot wins | By checkmate. Quick, 1 move. | 1-0', 'the bot plays mate in one', await cardText(bp));
    }
    await bp.close();

    // Without the WebAssembly engine (blocked here), the bot still plays, with bot.js
    const nw = await freshPage();
    await nw.route('**/hex-engine.wasm', r => r.fulfill({ status: 404, body: 'gone' }));
    await hexGame(nw, { against: 'bot', color: 'b' });
    await plies(nw, 1, 'bot.js opening');
    await waitStatus(nw, /^Your move\.$/, 'bot.js’s move');
    const fallback = await nw.evaluate(() => document.body.dataset.botEngine);
    check(who, fallback === 'js', 'without the WebAssembly engine, the bot plays with bot.js', fallback);
    await nw.close();

    // Without the network file (blocked here), the WebAssembly engine judges by the weights
    const nn = await freshPage();
    await nn.route('**/hex-net.bin', r => r.fulfill({ status: 404, body: 'gone' }));
    await hexGame(nn, { against: 'bot', color: 'b' });
    await plies(nn, 1, 'the weights opening');
    await waitStatus(nn, /^Your move\.$/, 'the weights’ move');
    const noNet = await nn.evaluate(() => `${document.body.dataset.botEngine} ${document.body.dataset.botJudge}`);
    check(who, noNet === 'wasm weights', 'without the network file, the bot plays judging by the weights', noNet);
    await nn.close();

    await hexReview(await freshPage(), who);
  }

  // Against a person: made from New game in hex mode, found in Live games, joined by its link,
  // watched, resigned. Not on the live site, where it would leave real games behind.
  if (remote) return check(who, true, 'hex against a person skipped on the live site');
  const host = await freshPage();
  const hostName = await nameOf(host);
  await host.goto('/hex');
  const id = await hexNewGame(host, { against: 'person', side: 'w', tc: '5+3' });
  await host.locator('#ob-link-row:not([hidden])').waitFor();
  const link = await host.locator('#ob-link').inputValue();
  const clocks = async p => [await p.locator('#bottom-player .clock').innerText(), await p.locator('#top-player .clock').innerText()];
  check(who, /\/hex\?g=[\w-]{12}$/.test(link) && /^Waiting for an opponent/.test(await status(host)), 'it makes a hex game, with a /hex link', link);
  check(who, JSON.stringify(await clocks(host)) === '["5:00","5:00"]', 'with both clocks', JSON.stringify(await clocks(host)));

  // Live games lists it as hexagonal chess, by its maker's name
  const viewer = await freshPage();
  await viewer.goto('/hex#live');
  const open = viewer.locator(`#live-open [data-id="${id}"]`);
  await open.waitFor();
  check(who, (await open.innerText()).replace(/\s+/g, ' ').trim() === `${hostName} Hexagonal · You’d play Black · 5+3 each Play`, 'Live games says it’s hexagonal chess', (await open.innerText()).replace(/\s+/g, ' '));

  // The link as square chess would give it: the page turns to hex mode, with the invitation
  const guest = await freshPage();
  const guestName = await nameOf(guest);
  await guest.goto(`/?g=${id}`);
  const invite = guest.locator('#confirm[open]');
  await invite.waitFor();
  check(who, new URL(guest.url()).pathname === '/hex' && (await invite.locator('#confirm-text').innerText()) === `${hostName} invites you to play Black in hexagonal chess (5+3 each). Play?`,
    'a hex link opened as chess turns into hex mode, and invites', `${guest.url()} ${await invite.locator('#confirm-text').innerText()}`);
  await invite.getByRole('button', { name: 'Play' }).click();
  await waitStatus(guest, new RegExp(`^${hostName}’s move\\.$`), 'the guest joining');
  const [g5, g7] = [await hexCell(guest, 'f5'), await hexCell(guest, 'f7')];
  check(who, g7.y > g5.y && (await guest.locator('#bottom-player .name').innerText()) === `${guestName} (you)`, 'the guest plays Black, with Black at the bottom');
  await waitStatus(host, /^Your move\.$/, 'the host seeing the guest arrive');

  // Moves cross over, live, and only on your own turn
  await hexMove(host, 'f5', 'f6', touch);
  await plies(guest, 1, 'f6 reaching the guest');
  check(who, JSON.stringify(await hexMoves(guest)) === '["f6"]' && (await status(guest)) === 'Your move.', 'the move reaches the other player');
  check(who, await guest.locator('#bottom-player .clock.running').count() === 1, 'and their clock is the one running');
  await hexTap(host, 'e4', touch);
  check(who, (await host.locator('[data-dest]').count()) === 0, 'nobody can move on the other’s turn');
  await hexMove(guest, 'e7', 'e6', touch);
  await plies(host, 2, 'e6 reaching the host');
  await waitStatus(host, /^Your move\.$/, 'back to the host');

  // Watched from square chess's Live games: its picture is a hex board, and it opens in hex mode
  await viewer.goto('/#live');
  const live = viewer.locator(`#games-live-grid .game-card[data-id="${id}"]`);
  await live.waitFor();
  await viewer.waitForFunction(id => /White to move/.test(document.querySelector(`#games-live-grid .game-card[data-id="${id}"]`)?.textContent || ''), id, { timeout: 20000 }).catch(() => {});
  const lt = (await live.innerText()).replace(/\s+/g, ' ').trim();
  check(who, lt === `${hostName} ${guestName} Hexagonal · 5+3 each · 1 move, White to move` && await live.locator('.thumb-hex piece').count() === 36, 'Live games lists it as being played, with a hex picture', lt);
  await live.click();
  await viewer.waitForURL(/\/hex\?g=/);
  await plies(viewer, 2, 'the watcher opening it');
  check(who, (await status(viewer)) === `${hostName} (White) to move.` && await viewer.locator('#resign').isHidden() && await viewer.locator('#watch-box').isVisible(),
    'and can be watched, with nothing to play and the watching switches', await status(viewer));
  // Games between people have no evaluation bar for the players
  const bars = await Promise.all([host, guest].map(p => p.evaluate(() => !document.getElementById('evalbar').hidden)));
  check(who, bars.join(' ') === 'false false', 'no evaluation bar for the players of a game between people', bars.join(' '));
  // The watcher can ask the bot for its best lines
  await viewer.locator('#watch-lines').check();
  await viewer.waitForFunction(() => document.querySelectorAll('#rv-lines .rv-line').length === 3, null, { timeout: 15000 }).catch(() => {});
  check(who, (await viewer.locator('#rv-lines .rv-line').count()) === 3, 'a watcher’s Best lines are the hex bot’s', String(await viewer.locator('#rv-lines .rv-line').count()));
  await viewer.locator('#watch-lines').uncheck();

  // Black resigns: everyone sees it
  await guest.locator('#resign').click();
  await guest.locator('#confirm[open]').waitFor();
  await guest.locator('#confirm-yes').click();
  for (const p of [host, guest, viewer]) await p.locator('#gameover:not([hidden])').waitFor();
  check(who, (await cardText(host)) === 'You win! | By resignation. 5+3 each, 1 move. | 1-0', 'the winner is told', await cardText(host));
  check(who, (await cardText(guest)) === `${hostName} wins | By resignation. 5+3 each, 1 move. | 1-0`, 'so is the one who resigned', await cardText(guest));
  check(who, (await cardText(viewer)) === `${hostName} wins | By resignation. 5+3 each, 1 move. | 1-0`, 'and the watcher', await cardText(viewer));
  check(who, (await status(host)) === `${guestName} resigned. You win!`, 'the status line says it', await status(host));

  // On the result card, the players' New game is Rematch…; a watcher's is still New game
  const labels = await Promise.all([host, guest, viewer].map(p => p.locator('#go-new').innerText()));
  check(who, labels.join(' | ') === 'Rematch… | Rematch… | New game', 'the players get Rematch… on the result card, a watcher New game', labels.join(' | '));
  // A watcher's New game goes to New game, still in hexagonal chess
  await viewer.locator('#go-new').click();
  await viewer.locator('#v-new:not([hidden])').waitFor();
  check(who, new URL(viewer.url()).pathname === '/hex' && new URL(viewer.url()).hash === '#new', 'New game on the result card goes to New game, in hex mode', viewer.url());

  // A rematch, offered by the guest (Black): the box comes filled in from the last game (hex, they'd
  // play White, 5+3), and they change it to square chess at 3+2
  await guest.locator('#go-new').click();
  const rd = guest.locator('#friend-dialog[open]');
  await rd.waitFor();
  const filled = await rd.evaluate(b => [b.querySelector('h2').textContent, b.querySelector('input[name=fr-variant]:checked').value, b.querySelector('input[name=fr-side]:checked').value,
    b.querySelector('#fr-w-min').value, b.querySelector('#fr-w-inc').value, b.querySelector('#fr-noclock').checked].join(' '));
  check(who, filled === 'Rematch hex w 5 3 false', 'Rematch… opens the box filled in from the last game, sides swapped', filled);
  await rd.locator('input[name=fr-variant][value=chess]').check();
  await rd.locator('[data-preset="3+2"]').click();
  await rd.getByRole('button', { name: 'Offer the rematch' }).click();
  const onChess = u => new URL(u).pathname === '/' && new URL(u).searchParams.has('g');
  await guest.waitForURL(onChess);
  await guest.waitForFunction(() => /accept the rematch/.test(document.getElementById('status').textContent));
  check(who, (await status(guest)) === `Waiting for ${hostName} to accept the rematch.` && await guest.locator('#ob-link-row').isHidden() && await guest.locator('#board').isVisible(),
    'whoever offers waits in the new game, here square chess (the page turned back to chess), with no link to send', `${await status(guest)} ${guest.url()}`);

  // The winner, still on the finished hex game, sees the offer at once, and accepts it from the card
  await host.waitForFunction(() => /offers a rematch/.test(document.getElementById('status').textContent));
  check(who, (await status(host)) === `${guestName} resigned. You win! ${guestName} offers a rematch: Chess, you’d play Black, 3+2 each.`
    && (await host.locator('#go-new').innerText()) === 'Accept rematch' && await host.locator('#go-decline').isVisible() && await host.locator('#ob-rematch-accept').isVisible(),
    'the other player sees the offer, with Accept and Decline', await status(host));
  await host.locator('#go-new').click();
  await host.waitForURL(onChess);
  await host.waitForFunction(() => /move\.$/.test(document.getElementById('status').textContent));
  await guest.waitForFunction(() => document.getElementById('status').textContent === 'Your move.');
  check(who, new URL(host.url()).searchParams.get('g') === new URL(guest.url()).searchParams.get('g') && (await status(host)) === `${guestName}’s move.`
    && (await host.locator('#bottom-player .clock').innerText()) === '3:00' && await host.locator('#board cg-board piece').count() === 32,
    'accepting takes both into the same new game: chess, the host Black, 3+2', `${await status(host)} ${host.url()}`);

  // Declined: the guest calls that one off before a move, the host offers again from it, and the
  // guest declines from the card
  await guest.locator('#ob-abort').click();
  await guest.locator('#confirm[open]').waitFor();
  await guest.locator('#confirm-yes').click();
  for (const p of [host, guest]) await p.locator('#gameover:not([hidden])').waitFor();
  // The page's last copy of the game came from the live stream, which says nobody is "you" (it goes
  // to watchers too): Rematch… must still know your side (it once read it from there, and failed)
  await host.locator('#go-new').click();
  const sides = await host.locator('#friend-dialog[open]').evaluate(b => b.querySelector('input[name=fr-side]:checked').value);
  check(who, sides === 'w', 'Rematch… after a game ended by the other player (from the live stream) still swaps sides', sides);
  await host.locator('#friend-dialog[open]').getByRole('button', { name: 'Offer the rematch' }).click();
  await host.waitForFunction(() => /accept the rematch/.test(document.getElementById('status').textContent));
  await guest.waitForFunction(() => /offers a rematch/.test(document.getElementById('status').textContent));
  await guest.locator('#go-decline').click();
  await host.waitForFunction(() => /declined the rematch/.test(document.getElementById('status').textContent));
  await guest.waitForFunction(() => !/offers a rematch/.test(document.getElementById('status').textContent), null, { timeout: 2000 });
  check(who, (await status(host)) === `${guestName} declined the rematch.` && (await host.locator('#go-new').innerText()) === 'New game',
    'declining tells the one who offered, whose card goes back to New game', await status(host));
  check(who, (await status(guest)) === 'The game was called off.' && await guest.locator('#go-decline').isHidden() && (await guest.locator('#go-new').innerText()) === 'Rematch…',
    'and the one who declined can still offer one themselves', await status(guest));
  for (const p of [host, guest, viewer]) await p.close();
}

// Aura effects: a chess game made with them has its great and cool moves animated
async function auraFlow(page, who, { touch }) {
  // A game on one device, some moves in, opened (as botGame does)
  const open = async (moves, aura = true) => {
    if (!page.url().startsWith('http')) await page.goto('/#new');
    const id = await page.evaluate(async ({ moves, aura }) => {
      const post = async (path, body) => (await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'chess' }, body: JSON.stringify(body) })).json();
      const g = await post('/api/games', { aura, against: 'local', name: 'Tester' });
      for (const move of moves) await post(`/api/games/${g.id}/move`, { seat: g.seat, move });
      const seats = JSON.parse(localStorage.getItem('chess.seats.v1') || '{}');
      seats[g.id] = { seat: g.seat, color: g.color };
      localStorage.setItem('chess.seats.v1', JSON.stringify(seats));
      return g.id;
    }, { moves, aura });
    await page.goto(`/?g=${id}`);
    await waitMoves(page, moves.length, 'opening the game');
    return id;
  };
  const shown = () => page.evaluate(() => chessAura.join(' '));
  const playing = kind => page.locator(`#aura-stage.on[data-aura=${kind}]`).waitFor();
  const settled = () => page.locator('#aura-stage:not(.on)').waitFor();
  const moving = () => page.evaluate(() => getComputedStyle(document.querySelector('.aura-cam')).transform);

  // Chosen in New game, for chess; the old address of aura chess still works
  await page.goto('/aura#new');
  await page.locator('#v-new:not([hidden])').waitFor();
  check(who, new URL(page.url()).pathname === '/' && !(await page.locator('#ng-aura').isChecked()), 'the old /aura address is chess, where aura effects are off unless chosen', page.url());
  await newGame(page, { against: 'bot', side: 'w', level: 1, aura: true });
  check(who, await page.locator('dialog[open]').count() === 0, 'a game with aura effects starts straight away');
  await waitStatus(page, /^Your move\.$/, 'the first move');
  await move(page, 'e2', 'e4', touch);
  await waitMoves(page, 2, 'Stockfish answering with aura effects');
  await waitStatus(page, /^Your move\.$/, 'after the reply');
  check(who, /^book/.test(await shown()) && await page.locator('.aura-page').isHidden() && (await moving()) === 'none', 'an opening move gets only the small book glint', await shown());

  // Checkmate: animated first, then the result (1. f3 e5 2. g4 Qh4#)
  await open(['f2f3', 'e7e5', 'g2g4']);
  await move(page, 'd8', 'h4', touch);
  await playing('mate');
  check(who, await page.locator('#gameover').isHidden(), 'checkmate is animated before the result card covers the board');
  await page.waitForTimeout(700);
  check(who, (await moving()) !== 'none' && await page.locator('.aura-pieces piece.queen.black.hero').count() === 1, 'the camera moves in on the mating queen', await moving());
  check(who, (await page.locator('.aura-earned').getAttribute('data-name')).length > 0 && (await page.locator('#aura-stage').getAttribute('data-end')).length > 0, 'the checkmate has its ending, named');
  // The count is full for its last second only, and a screenshot holds the page up: so that comes after
  await page.evaluate(() => {
    globalThis.drawn = { counts: [], gap: 0, over: 0 };
    let last = performance.now();
    const look = () => {
      const now = performance.now(), e = document.querySelector('.aura-earned');
      drawn.gap = Math.max(drawn.gap, Math.round(now - last));
      last = now;
      drawn.over = Math.max(drawn.over, document.documentElement.scrollWidth - innerWidth);   // (all through: it shakes)
      if (e.checkVisibility() && drawn.counts.at(-1) !== e.textContent) drawn.counts.push(e.textContent);
      requestAnimationFrame(look);
    };
    look();
  });
  const counted = await page.waitForFunction(() => drawn.counts.at(-1) === '+80,000 AURA', null, { timeout: 5000 }).then(() => true, () => false);
  const before = await page.evaluate(() => { const was = { ...drawn }; drawn.gap = 0; return was; });
  await screenshot(page, `${SHOTS}${who}-mate.png`);
  const held = await page.evaluate(() => drawn.gap);
  await page.waitForTimeout(500);
  const extra = await page.evaluate(() => drawn.over);
  check(who, counted && extra <= 0, 'the aura earned is counted up over the page, which gets no wider', `${before.counts.join(' ')}; longest wait for a frame ${before.gap} ms, ${held} ms with the screenshot; ${extra}px over`);
  await page.locator('#gameover:not([hidden])').waitFor();
  check(who, (await moving()) === 'none' && await page.locator('.aura-layer').isHidden(), 'then the board is back as it was, with the result', await moving());
  check(who, await page.locator('.aura-page').isHidden(), 'and nothing is left over the page');

  // The Halloween Gambit: a bold sacrifice, judged by the real Stockfish
  await open(['e2e4', 'e7e5', 'g1f3', 'b8c6', 'b1c3', 'g8f6']);
  await move(page, 'f3', 'e5', touch);
  await playing('bold');
  await page.waitForTimeout(700);
  await screenshot(page, `${SHOTS}${who}-bold.png`);
  // A press ends it, and does nothing else; the next ones play as usual
  const box = await page.locator('#aura-stage').boundingBox();
  if (touch) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2); else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  check(who, await page.locator('#aura-stage.on').count() === 0 && await page.locator('#board square.selected').count() === 0, 'a press on the board ends the animation, picking nothing up');
  await move(page, 'c6', 'e5', touch);
  await waitMoves(page, 8, 'a move straight after');
  check(who, (await page.locator('#moves button').last().innerText()) === 'Nxe5', 'and the next move lands where it’s tapped');

  // Légal's mate: the queen left to be taken is brilliant. Stepping back and forward shows it again
  await open(['e2e4', 'e7e5', 'g1f3', 'd7d6', 'f1c4', 'c8g4', 'b1c3', 'g7g6']);
  await move(page, 'f3', 'e5', touch);
  await playing('brilliant');
  await settled();
  await page.locator('#prev').click();
  await page.locator('#next').click();
  await playing('brilliant');
  check(who, (await shown()) === 'brilliant brilliant', 'a sound sacrifice is brilliant, and stepping forward to it shows it again', await shown());
  await page.locator('#prev').click();
  check(who, await page.locator('#aura-stage.on').count() === 0, 'stepping back stops it');

  // En passant: always the full treatment, the pawn it takes cut in two
  await open(['e2e4', 'a7a6', 'e4e5', 'd7d5']);
  await move(page, 'e5', 'd6', touch);
  await playing('passant');
  check(who, await page.locator('.aura-layer.gold .aura-pieces piece.pawn.black.victim').count() === 2, 'en passant gets the full treatment, the taken pawn in two halves');
  await settled();
  check(who, (await shown()) === 'passant' && await page.locator('.aura-page').isHidden() && (await moving()) === 'none', 'and leaves nothing behind', await shown());

  // A queen won, and a pawn made a queen: the rare ones, judged by the real Stockfish, each once a game
  await open(['e2e4', 'd7d5', 'e4d5', 'd8d5', 'b1c3', 'h7h6']);
  await move(page, 'c3', 'd5', touch);
  await playing('soul');
  await settled();
  check(who, (await shown()) === 'soul', 'a queen won sends her ghost off the board', await shown());
  const pawnHome = ['a2a4', 'b7b5', 'a4b5', 'a7a6', 'b5a6', 'c8b7', 'a6b7', 'h7h6'];
  await open(pawnHome);
  await move(page, 'b7', 'a8', touch);
  await page.locator('#promotion button').first().click();
  await playing('ascend');
  check(who, await page.locator('.aura-scene').isVisible(), 'a pawn made a queen cuts away to her coronation');
  await settled();
  check(who, (await shown()) === 'ascend' && await page.locator('.aura-scene').isHidden() && await page.locator('.aura-page').isHidden() && (await moving()) === 'none', 'and the board comes back as it was', await shown());

  // Less motion asked for: the light, but no camera
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(['f2f3', 'e7e5', 'g2g4']);
  await move(page, 'd8', 'h4', touch);
  await playing('mate');
  check(who, (await moving()) === 'none', 'with reduced motion the camera stays still', await moving());
  await open(pawnHome);
  await move(page, 'b7', 'a8', touch);
  await page.locator('#promotion button').first().click();
  await page.waitForFunction(() => chessAura.length);
  check(who, (await shown()) !== 'ascend' && await page.locator('.aura-scene').isHidden(), 'nor does a scene cover the board', await shown());
  await open(['f2f3', 'e7e5', 'g2g4']);
  await move(page, 'd8', 'h4', touch);
  await page.locator('#gameover:not([hidden])').waitFor();
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  // The other endings, and a check of a different look: nothing left behind by any
  for (const [moves, from, to, kind, end] of [
    [['e2e4', 'e7e5', 'f1c4', 'f8c5', 'd1h5', 'g8f6'], 'h5', 'f7', 'mate', null],
    [['e2e4', 'b8c6', 'd2d4', 'c6d4', 'g1e2', 'd4f3', 'g2f3', 'g8f6', 'e2c3', 'f6e4', 'c3e4', 'e7e6', 'd1e2', 'f8e7'], 'e4', 'f6', null, null],
  ]) {
    await open(moves);
    await move(page, from, to, touch);
    await page.locator('#aura-stage.on').waitFor();
    if (kind) await playing(kind);
    await settled();
    check(who, await page.locator('.aura-page').isHidden() && (await moving()) === 'none', `${from}${to}: over, with nothing left behind`, `${await shown()}${end || ''}`);
  }

  // (Playwright's WebKit has no Web Audio on Windows, though iPhones do: there, a stand-in that only reads the test
  // tune, so that all but the sound itself is tested)
  await page.addInitScript(() => {
    globalThis.OfflineAudioContext ||= class {
      async decodeAudioData(file) {
        const all = new Int16Array(file.slice(44)), samples = Float32Array.from(all, v => v / 32768);
        return { sampleRate: new DataView(file).getUint32(24, true), numberOfChannels: 1, getChannelData: () => samples };
      }
    };
  });
  // An iPhone's audio session (silent switch) stood in for, and the page's audio kept, to cut it off as a phone would
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'audioSession', { value: { type: 'auto' }, configurable: true });
    if (globalThis.AudioContext) globalThis.AudioContext = class extends AudioContext { constructor(...a) { super(...a); globalThis.pageAudio = this; } };
  });
  const session = () => page.evaluate(() => navigator.audioSession.type);
  // The aura replay: a finished game made without aura effects, played to the song, a move on each beat
  await open(['e2e4', 'e7e5', 'f1c4', 'b8c6', 'd1h5', 'g8f6', 'h5f7'], false);
  await page.evaluate(() => { document.querySelector('#go-close').click(); });
  const box2 = page.locator('#aura-replay');
  check(who, (await session()) === 'auto', 'the moves’ own sounds leave the phone’s music and silent switch alone', await session());
  await box2.check();
  check(who, (await session()) === 'playback', 'the replay’s song counts as music, so an iPhone’s silent switch doesn’t mute it', await session());
  await page.waitForFunction(() => chessReplay.length >= 7, null, { timeout: 30000 });
  await playing('mate');
  await screenshot(page, `${SHOTS}${who}-replay.png`);
  const log = await page.evaluate(() => chessReplay.map(m => ({ ...m })));
  check(who, log.map(m => m.ply).join() === '1,2,3,4,5,6,7' && log.at(-1).kind === 'mate', 'the aura replay plays the whole game, to the mate', JSON.stringify(log));
  const credit = page.locator('#aura-song');
  check(who, (await credit.innerText()) === 'Song: Tune by Nobody (CC BY 3.0)' && await credit.locator('a[href="https://creativecommons.org/licenses/by/3.0/"]').count() === 1 && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the song and who made it are named, with its licence', await credit.innerText());
  const beatLong = 60 / 112;   // the test tune's: the moves go at its speed, not the tune at theirs
  const offBeat = log.map(m => { const x = (m.at - 0.2) / beatLong; return Math.abs(x - Math.round(x)) * beatLong; });
  check(who, Math.max(...offBeat) < 0.03, 'at the song’s own speed', offBeat.map(v => v.toFixed(3)).join());
  check(who, log.at(-1).drop, 'with the mate on the song’s drop', JSON.stringify(log.at(-1)));
  check(who, log.every(m => m.late > -30) && log.map(m => m.late).sort((a, b) => a - b)[3] < 120, 'each move on its beat', log.map(m => m.late).join());
  await page.waitForFunction(() => !document.querySelector('#aura-replay').checked, null, { timeout: 15000 });
  check(who, await page.locator('#aura-stage.on').count() === 0 && await page.locator('.aura-page').isHidden() && (await moving()) === 'none', 'and at the end it stops by itself, the board as it was');
  await page.locator('#first').click();
  await box2.check();
  await page.waitForFunction(() => chessReplay.length >= 1, null, { timeout: 15000 });
  // Between the great moves the camera goes with the pieces; the pause holds all of it, then on in time
  const scene = () => page.evaluate(() => ({ moves: chessReplay.length, view: document.querySelector('.aura-cam').style.transform, board: document.querySelector('#aura-stage').getBoundingClientRect().top }));
  const seen = await scene();
  await page.waitForFunction(view => document.querySelector('.aura-cam').style.transform !== view, seen.view, { timeout: 5000 });
  check(who, seen.view !== '' && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the replay’s camera moves with the pieces', seen.view);
  const pause = page.locator('#aura-pause');
  await pause.click();
  await page.waitForTimeout(150);
  const frozen = await scene();
  await page.waitForTimeout(1500);
  const later = await scene();
  check(who, frozen.moves === later.moves && frozen.view === later.view && (await pause.innerText()) === 'Play' && await page.locator('#aura-stage.paused').count() === 1, 'Pause holds the moves and the camera', JSON.stringify([frozen, later]));
  await page.locator('#aura-stage')[touch ? 'tap' : 'click']();   // the board does the same as the button
  await page.waitForFunction(n => chessReplay.length > n, later.moves, { timeout: 15000 });
  const after = await page.evaluate(() => chessReplay.map(m => m.late));
  check(who, (await pause.innerText()) === 'Pause' && after.at(-1) > -30 && after.at(-1) < 400, 'and it goes on from there, still on the beat', after.join());
  if (await page.evaluate(() => globalThis.pageAudio?.state === 'running')) {   // (not Playwright's WebKit: no Web Audio)
    await page.evaluate(() => pageAudio.suspend());
    await page.waitForTimeout(150);
    check(who, (await pause.innerText()) === 'Play', 'when the phone cuts the sound off, the replay pauses');
    await pause.click();
    await page.waitForFunction(() => pageAudio.state === 'running', null, { timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(300);
    check(who, (await pause.innerText()) === 'Pause' && await page.evaluate(() => pageAudio.state) === 'running', 'and Play brings both back');
  }
  await pause.click();
  await box2.uncheck();
  await page.waitForFunction(() => navigator.audioSession.type === 'auto', null, { timeout: 3000 }).catch(() => {});
  check(who, (await session()) === 'auto', 'and afterwards the phone’s sound is as it was', await session());
  check(who, await pause.isHidden() && await page.locator('#aura-stage.film, #aura-stage.paused').count() === 0 && (await moving()) === 'none' && await page.locator('#board cg-board piece').evaluateAll(all => all.every(p => p.style.visibility !== 'hidden')), 'stopped while paused, the board is as it was');
  const stoppedAt = await page.evaluate(() => chessReplay.length);
  await page.waitForTimeout(1600);
  check(who, (await page.evaluate(() => chessReplay.length)) === stoppedAt, 'unticking it stops it there');

  // Ordinary chess is as it was
  await open(['f2f3', 'e7e5', 'g2g4'], false);
  await move(page, 'd8', 'h4', touch);
  await page.locator('#gameover:not([hidden])').waitFor();
  check(who, (await shown()) === '', 'a game made without them has no animations', await shown());
}

// A page with its errors collected: anything the security policy blocks is a failure, as the live
// site would break the same way
async function watchedPage(context) {
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  // WebKit reports a live stream (EventSource) cut off by a reload or by leaving the page as an
  // error, even with the stream closed on pagehide: that is noise from leaving, not a fault (the
  // address is the server's: 127.0.0.1:port here, chess.pacificfish.ca on the live site)
  const leaving = /^\/[\w.:-]+\/api\/(games\/[\w-]+|lobby)\/events due to access control checks\.$/;
  page.on('pageerror', e => { if (!leaving.test(e.message)) errors.push(e.message); });
  await page.addInitScript(() => addEventListener('securitypolicyviolation', e => console.log(`CSP blocked ${e.violatedDirective}: ${e.blockedURI || 'inline'}`)));
  page.on('console', m => { if (!page.shooting && /^CSP blocked|Content Security Policy|Refused to/.test(m.text())) errors.push(m.text()); });
  page.on('dialog', d => { errors.push(`browser popup: ${d.message()}`); d.dismiss(); });
  return { page, errors };
}

// Each test browser is its own visitor to the server, as people are, by the address Cloudflare would
// pass on (the server limits new games per visitor; every browser here comes from 127.0.0.1). Only
// on the test server here: the live site gets the real address from Cloudflare.
let visitors = 0;
const visitor = () => (remote ? {} : { extraHTTPHeaders: { 'CF-Connecting-IP': `10.9.${Math.floor(++visitors / 250)}.${visitors % 250}` } });

// Square chess and hexagonal chess side by side, each in its own browser context (own saved games)
async function onDevice(name) {
  const { engine, device, mouse } = DEVICES[name];
  const browser = await engine.launch();
  // Aura chess in a browser of its own: WebKit allows six connections to a server for the whole
  // browser, every open game holds one, and one more game open starved the other tests' pages (Dec 25)
  const auraBrowser = remote ? null : await engine.launch();
  // Each browser is someone who has been before (a display name kept), except the one the chess
  // test starts with, which is a first visit. Names are 3 to 16 characters.
  let n = 0;
  const named = async (context, name = `${name0} ${++n}`) => { await context.addInitScript(v => { try { if (!localStorage.getItem('chess.name.v1')) localStorage.setItem('chess.name.v1', v); } catch { /* about:blank */ } }, name); return context; };
  const name0 = name.slice(0, 7);
  const run = async (who, test, { fresh = false, on = browser, ...options } = {}) => {
    const context = await on.newContext({ ...device, baseURL: BASE, ...visitor(), ...options });
    if (!fresh) await named(context);
    const { page, errors } = await watchedPage(context);
    try {
      await test(page, who);
      check(who, !errors.length, 'no page errors', errors.join(' | '));
    } catch (e) {
      const where = (e.stack.match(/run\.mjs:\d+/) || ['?'])[0];
      check(who, false, `stopped early at ${where}`, `${e.message.split('\n')[0]}${errors.length ? ` | page errors: ${errors.join(' | ')}` : ''}`);
      await screenshot(page, `${SHOTS}${who.replace(/\W+/g, '-')}-failed.png`).catch(() => {});
    }
  };
  const freshPage = async () => (await named(await browser.newContext({ ...device, baseURL: BASE, acceptDownloads: true, ...visitor() }))).newPage();
  await Promise.all([
    run(name, (page, who) => flow(page, who, { touch: !!device.hasTouch, mouse, freshPage }), { acceptDownloads: true, fresh: true }),
    run(`${name} hex`, (page, who) => hexFlow(page, who, { touch: !!device.hasTouch, mouse, freshPage })),
    ...(remote ? [] : [run(`${name} aura`, (page, who) => auraFlow(page, who, { touch: !!device.hasTouch }), { on: auraBrowser })]),   // (it leaves games behind)
  ]);
  await Promise.all([browser.close(), auraBrowser?.close()]);
}

const started = Date.now();
// --live (npm run test:live) tests the real chess.pacificfish.ca, and SITE_URL any other deployed
// copy, instead of serving site/ here. That's safe: everything the tests do stays in their own
// throwaway browsers; the site stores nothing.
const remote = process.env.SITE_URL || (process.argv.includes('--live') ? 'https://chess.pacificfish.ca' : null);
// Games need a data folder: a throwaway one, removed at the end
const dataDir = remote ? null : mkdtempSync(join(tmpdir(), 'chess-browser-'));
if (!remote) { mkdirSync(join(dataDir, 'songs')); writeFileSync(join(dataDir, 'songs', 'Test tune.wav'), toWav(makeTune({ bpm: 112, seconds: 45, drop: 24, start: 0.2 }))); writeFileSync(join(dataDir, 'songs', 'songs.json'), JSON.stringify({ 'Test tune.wav': { title: 'Tune', artist: 'Nobody', url: 'https://example.com/tune', license: 'CC BY 3.0', licenseUrl: 'https://creativecommons.org/licenses/by/3.0/' } })); }   // (for the aura replay)
const server = remote ? null : await start({ port: 0, host: '127.0.0.1', dataDir, startFrom: true });
const BASE = remote ? remote.replace(/\/$/, '') : `http://127.0.0.1:${server.address().port}`;
console.log(`Testing ${BASE}`);
// ONLY_DEVICES=iPhone (or "Android,Desktop") runs just those: CI gives each device its own machine
const only = (process.env.ONLY_DEVICES || '').split(',').map(s => s.trim()).filter(Boolean);
const unknown = only.filter(d => !DEVICES[d]);
if (unknown.length) { console.error(`No device called ${unknown.join(', ')}. There are: ${Object.keys(DEVICES).join(', ')}`); process.exit(2); }
await Promise.all(Object.keys(DEVICES).filter(d => !only.length || only.includes(d)).map(onDevice));
if (server) {
  const closed = new Promise(r => server.close(r));
  server.closeAllConnections();
  await closed;
  rmSync(dataDir, { recursive: true, force: true });
}
console.log(`\n${passes} passed, ${fails} failed in ${Math.round((Date.now() - started) / 100) / 10}s`);
process.exit(fails ? 1 : 0);
