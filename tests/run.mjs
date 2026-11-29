// The site in real browsers, on phone and desktop screens, all at once: `npm test`.
// iPhone runs in WebKit (Safari's engine), Android and Desktop in Chromium. Each device is its own
// browser with its own saved game, so they can't affect each other. A failure names the device and
// the test line, and saves a screenshot as tests/shots/<device>-failed.png.
import { chromium, webkit, devices } from 'playwright';
import { mkdirSync, mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
async function newGame(page, { against = 'person', side = 'w', level, evalBar, tc, times } = {}) {
  await page.locator('#menu a[data-view=new]:visible, .tile.primary:visible').first().click();
  const f = page.locator('#new-form');
  await f.waitFor();
  await f.locator(`input[name=against][value=${against}]`).check({ force: true });
  await f.locator(`input[name=side][value=${side}]`).check({ force: true });
  if (level) await f.locator('#level').evaluate((el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }, level);
  if (evalBar !== undefined) await f.locator('#ng-eval').setChecked(evalBar);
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
    await page.mouse.click(board.x + 5, board.y + 5, { delay: 80 });
    await page.waitForTimeout(50);
    check(who, await page.locator('#board svg.cg-shapes line, svg.cg-shapes circle').count() === 0, 'a click clears them');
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
  await card.getByRole('button', { name: 'View the board' }).click();
  check(who, await page.locator('#gameover').isHidden() && (await status(page)) === 'Checkmate. You win!', 'View the board closes the card, and the result stays in the panel');
  await page.reload();
  await card.waitFor();
  check(who, true, 'a finished game shows its card again after a reload');
  await page.locator('#first').click();
  check(who, await page.locator('#gameover').isHidden(), 'and hides it while looking back through the moves');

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
  check(who, !/♟/.test(await page.locator('#top-player .taken').innerText()), 'the promoted pawn isn’t counted as captured', await page.locator('#top-player .taken').innerText());
  await screenshot(page, `${SHOTS}${who}.png`);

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

// --- Hexagonal chess (/hex) -------------------------------------------------------------------------
const HEX_SAVE = 'chess.hex.v1';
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
const hexMoves = page => page.locator('#moves button').allInnerTexts();
async function hexSeed(page, start, extra = {}) {
  await page.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [HEX_SAVE, { variant: 'hex', start, moves: [], ...extra }]);
  await page.reload();
  await page.locator('.hex-pieces piece').first().waitFor();
}

// The game review on the hex page, with the bot as the analyst, on a hex "Fool's Mate": White's
// 1. Kf1?? lets Black mate with Qxh1# (found by searching small positions; White had 22 safe moves)
async function hexReview(rv, who) {
  await rv.goto('/hex');
  await rv.locator('.hex-pieces piece').first().waitFor();
  await hexSeed(rv, hexPosition({ g1: 'K', f11: 'k', a3: 'q', e2: 'R', e1: 'P', h1: 'P', f2: 'P' }), { moves: ['g1f1', 'a3h1'] });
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
  const best = await rv.evaluate(k => JSON.parse(localStorage.getItem(k)).review.positions[0].best, HEX_SAVE);
  const arrow = await rv.locator('[data-shape^="arrow"]').evaluateAll(s => s.map(e => e.dataset.shape));
  const [, bestFrom, bestTo] = (best || '').match(/^([a-l]\d{1,2})([a-l]\d{1,2})[qrbn]?$/) || [];
  check(who, !!bestFrom && JSON.stringify(arrow) === JSON.stringify([`arrow ${bestFrom} ${bestTo} green`]),
    `hex: and draws an arrow for the best move (${best})`, JSON.stringify(arrow));
  // Top lines after Kf1: Black's mate first
  const lines = () => rv.locator('#rv-lines .rv-line').evaluateAll(ls => ls.map(l => ({ score: l.querySelector('.rv-score').textContent, moves: l.querySelector('.rv-pv').textContent })));
  await rv.waitForFunction(() => /depth \d+$/.test(document.querySelector('#rv-lines .rv-lines-head')?.textContent || ''), null, { timeout: 15000 });
  const afterKf1 = await lines();
  check(who, afterKf1.length === 3 && afterKf1[0].score === '−M1' && afterKf1[0].moves === '1… Qxh1#', 'hex: the top line after Kf1 is Black’s mate in one, among three', JSON.stringify(afterKf1));
  // Straight back to the start: the lines must be for the start, never left over from after Kf1
  await rv.locator('#first').click();
  await rv.waitForFunction(() => /depth \d+$/.test(document.querySelector('#rv-lines .rv-lines-head')?.textContent || ''), null, { timeout: 15000 });
  const atStart = await lines();
  const firstNames = new Set(hex.legal(hexPosition({ g1: 'K', f11: 'k', a3: 'q', e2: 'R', e1: 'P', h1: 'P', f2: 'P' }))
    .map(m => hex.replay(hexPosition({ g1: 'K', f11: 'k', a3: 'q', e2: 'R', e1: 'P', h1: 'P', f2: 'P' }), [m]).names[0]));
  const firsts = atStart.map(l => l.moves.replace(/^1\.\s+/, '').split(' ')[0]);
  check(who, atStart.length === 3 && firsts.every(m => firstNames.has(m)) && !firsts.includes('Kf1'),
    'hex: at the start, three lines, each a legal first move, and none of them Kf1', JSON.stringify(atStart));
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
  await rv.reload();   // the result card stays put away (the hex page saves that)
  await rv.locator('#review-game').click();
  check(who, await rv.locator('#rv-progress').isHidden() && (await rv.locator('#moves button[data-rating]').count()) === 2, 'hex: a reload keeps the analysis');
  await rv.locator('#rv-exit').click();
  check(who, await rv.locator('#review').isHidden() && await rv.locator('#evalbar').isHidden() && await rv.locator('.actions').isVisible()
    && (await rv.locator('[data-shape]').count()) === 0, 'hex: Done leaves the review, and its arrow and badge go');

  // A long game: the move list scrolls, and the current move must stay in view as the review steps
  // through (it scrolled before the review was drawn, which then squeezed the list: Nov 8)
  // At 1200 × 900 on a computer the panel is exactly the window's height, so the list is what gives
  // way (where it was seen); on phones the page scrolls instead
  const { moves } = JSON.parse(readFileSync(new URL('data/hex-long-game.json', import.meta.url), 'utf8'));
  if (who.startsWith('Desktop')) await rv.setViewportSize({ width: 1200, height: 900 });
  // With its analysis already saved (as after a reload), so the progress bar is gone: while it
  // shows, the list is at its smallest already and the panel scrolls instead (the squeeze needs a
  // finished analysis). The scores are made up: only the layout is being checked here.
  const states = hex.replay(hex.start(), moves).states;
  const saved = { key: `${hex.start()}|${moves.join(' ')}`, positions: states.map((s, i) => ({ score: { cp: (i % 7) * 10 }, best: null, turn: hex.turn(s), legal: hex.legal(s).length })) };
  await hexSeed(rv, hex.start(), { moves, review: saved });
  await rv.locator('#gameover:not([hidden])').getByRole('button', { name: 'Review this game' }).click();
  check(who, await rv.locator('#rv-progress').isHidden(), 'hex: a saved analysis is used as it is, with nothing left to analyse');
  const inView = () => rv.evaluate(() => {
    const c = document.querySelector('#moves .current'), l = document.getElementById('moves');
    if (!c) return 'no current move';
    const a = c.getBoundingClientRect(), b = l.getBoundingClientRect();
    return a.top >= b.top - 1 && a.bottom <= b.bottom + 1 ? '' : `${Math.round(a.top - b.top)}..${Math.round(a.bottom - b.bottom)} px from the list's edges`;
  });
  const scrolls = await rv.locator('#moves').evaluate(l => l.scrollHeight > l.clientHeight);
  // Checked once the top lines are in: their box grows when they arrive, squeezing the list
  const linesIn = () => rv.waitForFunction(() => /depth \d+$/.test(document.querySelector('#rv-lines .rv-lines-head')?.textContent || ''), null, { timeout: 15000 });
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

// Arrows and circles drawn with the mouse, as on the chess page (chessground): the right button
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
  await page.goto('/hex');
  await page.locator('.hex-pieces piece').first().waitFor();
  check(who, (await page.locator('#hexboard polygon[data-cell]').count()) === 91, 'the hex board has 91 cells');
  // The test browsers can't double-tap to zoom, so this checks the setting that stops it on phones
  const zoom = await page.evaluate(() => [getComputedStyle(document.documentElement).touchAction, getComputedStyle(document.getElementById('hexboard')).touchAction]);
  check(who, zoom[0] === 'manipulation' && zoom[1] === 'none', 'no double-tap zoom on the page, nor on the board', zoom.join(', '));
  const icons = await iconProblems(page);
  check(who, !icons, 'the site’s icon loads here too', icons);
  // iPhones zoomed anyway: the board must cancel each touch's end, which is what stops it there
  if (touch) {
    await page.evaluate(() => document.addEventListener('touchend', e => { window.touchEndCancelled = e.defaultPrevented; }, { once: true }));
    await hexTap(page, 'f6', touch);   // an empty cell: nothing happens
    const cancelled = await page.evaluate(() => window.touchEndCancelled);
    check(who, cancelled === true, 'a tap on the board cancels the touch’s end, so iPhones don’t zoom', String(cancelled));
  }
  check(who, (await page.locator('.hex-pieces piece').count()) === 36, 'and 36 pieces');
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

  // Tapping a piece shows where it can go; a second tap moves it
  await hexTap(page, 'f5', touch);
  check(who, JSON.stringify(await page.locator('[data-dest]').evaluateAll(d => d.map(e => e.dataset.dest))) === '["f6"]', 'the f5 pawn can only go to f6 (f7 is taken)');
  await hexTap(page, 'f6', touch);
  await hexMove(page, 'e7', 'e6', touch);
  check(who, JSON.stringify(await hexMoves(page)) === '["f6","e6"]', 'moves are played and named', JSON.stringify(await hexMoves(page)));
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
    await lp.goto('/hex');
    await lp.evaluate(m => localStorage.setItem('chess.hex.v1', JSON.stringify({ variant: 'hex', start: m.start, moves: m.moves })), { start: hex.start(), moves });
    await lp.reload();
    await lp.locator('#moves button.current').waitFor();
    const seen = await lp.evaluate(() => {
      const c = document.querySelector('#moves button.current').getBoundingClientRect(), l = document.querySelector('#moves').getBoundingClientRect();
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
    await page.waitForTimeout(50);
    check(who, (await hexMoves(page)).length === 3 && (await hexMoves(page))[2].startsWith('N'), 'a piece can be dragged', JSON.stringify(await hexMoves(page)));
    await page.locator('#undo').click();
  }

  await page.reload();
  await page.locator('.hex-pieces piece').first().waitFor();
  check(who, JSON.stringify(await hexMoves(page)) === '["f6","e6"]', 'a reload keeps the game');
  await page.locator('#undo').click();
  check(who, JSON.stringify(await hexMoves(page)) === '["f6"]' && (await status(page)) === 'Black to move.', 'Take back takes back one move');
  await page.locator('#first').click();
  check(who, (await page.locator('.hex-pieces piece[data-cell="f5"]').count()) === 1 && /Looking at the start/.test(await status(page)), 'the first-move button shows the start');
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
  await hexMove(page, 'e7', 'e6', touch);
  check(who, (await page.locator('#bottom-player .name').innerText()) === 'White', 'and it turns after each move');
  await page.locator('#auto-turn').uncheck();   // White stays at the bottom for what follows

  // Promotion: four pieces to choose from, and the pawn becomes the one chosen
  await hexSeed(page, hexPosition({ f10: 'P', b1: 'K', k7: 'k' }));
  await hexMove(page, 'f10', 'f11', touch);
  await page.locator('#promotion[open]').waitFor();
  check(who, (await page.locator('#promotion piece.white').count()) === 4, 'promoting offers four white pieces');
  await page.locator('#promotion button[data-piece="n"]').click();
  check(who, JSON.stringify(await hexMoves(page)) === '["f11=N"]' && (await page.locator('.hex-pieces piece[data-cell="f11"].knight').count()) === 1, 'and the pawn becomes a knight');

  // Checkmate, and the result card
  await hexSeed(page, hexPosition({ a6: 'k', a1: 'K', b4: 'Q' }));
  await hexMove(page, 'b4', 'c6', touch);
  await page.locator('#gameover:not([hidden])').waitFor();
  check(who, (await page.locator('#go-title').innerText()) === 'White wins' && (await page.locator('#go-score').innerText()) === '1–0', 'checkmate ends the game: White wins, 1–0',
    `${await page.locator('#go-title').innerText()} ${await page.locator('#go-score').innerText()}`);
  check(who, (await page.locator('[data-mark="check a6"]').count()) === 1, 'with the mated king lit');
  await page.locator('#go-close').click();
  check(who, await page.locator('#gameover').isHidden(), 'View the board puts the card away');

  // Stalemate scores ¾ to the side giving it
  await hexSeed(page, hexPosition({ a6: 'k', a2: 'K', d7: 'Q' }));
  await hexMove(page, 'a2', 'b4', touch);
  await page.locator('#gameover:not([hidden])').waitFor();
  check(who, (await page.locator('#go-title').innerText()) === 'White scores ¾' && (await page.locator('#go-score').innerText()) === '¾–¼', 'stalemate: White scores ¾–¼',
    `${await page.locator('#go-title').innerText()} ${await page.locator('#go-score').innerText()}`);

  // New game, from the card: no question, as the game is over
  await page.locator('#go-new').click();
  check(who, (await page.locator('.hex-pieces piece').count()) === 36 && (await hexMoves(page)).length === 0 && (await status(page)) === 'New game started. White to move.',
    'New game sets the pieces up again, and says so', await status(page));
  await hexMove(page, 'f5', 'f6', touch);
  check(who, (await status(page)) === 'Black to move.', 'the first move clears that message', await status(page));
  await page.locator('#undo').click();
  // During a game it asks first, in the page's own box
  await hexMove(page, 'f5', 'f6', touch);
  await page.locator('#new-game').click();
  await page.locator('#confirm[open]').waitFor();
  await page.locator('#confirm button[value="no"]').click();
  check(who, (await hexMoves(page)).length === 1, 'and Cancel keeps the game going');

  // The chess page's Change game mode: hexagonal chess, with its board, opens the hex page
  const np = await freshPage();
  await np.goto('/');
  await np.locator('#v-home .mode-open').click();
  const hexMode = np.locator('#mode-box[open] button.mode[data-mode=hex]');
  await hexMode.waitFor();
  check(who, (await hexMode.locator('.thumb-hex piece').count()) === 36, 'Change game mode shows hexagonal chess with a small board of its own');
  await hexMode.click();
  await np.waitForURL(u => new URL(u).pathname === '/hex');
  await np.locator('.hex-pieces piece').first().waitFor();
  check(who, (await np.locator('.hex-pieces piece').count()) === 36, 'and choosing it opens the hex page');
  await np.close();

  // Against the site's bot. On the live site too: it thinks in the browser, and nothing is stored.
  {
    const bp = await freshPage();
    await bp.goto('/hex');
    await bp.locator('.hex-pieces piece').first().waitFor();
    await bp.locator('#play-bot').click();
    const bd = bp.locator('#bot-dialog[open]');
    await bd.waitFor();
    await bd.locator('input[name=bot-side][value=b]').check();
    await bd.locator('input[name=bot-level][value="1"]').check();
    await bd.locator('#bot-eval').check();
    await bd.getByRole('button', { name: 'Start' }).click();
    const plies = n => bp.waitForFunction(n => document.querySelectorAll('#moves button').length === n, n, { timeout: 15000 });
    await plies(1);
    // The evaluation bar, asked for in the Play the bot box: the bot judges the position on the board
    await bp.waitForFunction(() => document.querySelector('#evalbar .score').textContent !== '', null, { timeout: 15000 }).catch(() => {});
    const hexBar = await bp.evaluate(() => [!document.getElementById('evalbar').hidden, document.body.classList.contains('eval-on'), document.querySelector('#evalbar .score').textContent, document.getElementById('eval-on').checked]);
    check(who, hexBar[0] && hexBar[1] && /^(\d+\.\d|M\d+)$/.test(hexBar[2]) && hexBar[3], 'with Play the bot’s box ticked, the evaluation bar shows while playing, with a score', JSON.stringify(hexBar));
    const [c5, c7] = [await hexCell(bp, 'f5'), await hexCell(bp, 'f7')];
    const names = async () => `${await bp.locator('#bottom-player .name').innerText()} / ${await bp.locator('#top-player .name').innerText()}`;
    check(who, (await status(bp)) === 'Your move.' && (await names()) === 'You / The bot (Quick)' && c7.y > c5.y,
      'playing the bot as Black: it moves first, with you at the bottom', `${await status(bp)} | ${await names()}`);
    const engine = await bp.evaluate(() => document.body.dataset.botEngine);
    check(who, engine === 'wasm', 'the bot thinks with the WebAssembly engine', engine);
    const judge = await bp.evaluate(() => document.body.dataset.botJudge);
    check(who, judge === 'net', 'the bot judges by the neural network', judge);
    // A move of yours (the first legal one, whatever the bot played), and its reply
    const saved = await bp.evaluate(k => JSON.parse(localStorage.getItem(k)), HEX_SAVE);
    const [, from, to] = hex.legal(hex.replay(saved.start, saved.moves).states.at(-1))[0].match(/^([a-l]\d{1,2})([a-l]\d{1,2})/);
    await hexMove(bp, from, to, touch);
    await plies(3);
    check(who, (await status(bp)) === 'Your move.', 'your move, then the bot answers', await status(bp));
    await bp.locator('#undo').click();
    check(who, (await hexMoves(bp)).length === 1 && (await status(bp)) === 'Your move.', 'Take back takes back your move and its reply', JSON.stringify(await hexMoves(bp)));
    await bp.reload();
    await bp.locator('.hex-pieces piece').first().waitFor();
    check(who, (await hexMoves(bp)).length === 1 && (await names()) === 'You / The bot (Quick)', 'a reload keeps the game against the bot', await names());
    // With a mate in one, it plays it
    await hexSeed(bp, hexPosition({ a6: 'k', a1: 'K', b4: 'Q' }), { vsBot: { side: 'b', level: 1 }, orientation: 'b' });
    await bp.locator('#gameover:not([hidden])').waitFor({ timeout: 15000 });
    check(who, (await bp.locator('#go-title').innerText()) === 'The bot wins' && (await bp.locator('#go-reason').innerText()) === 'Checkmate.',
      'the bot plays mate in one', `${await bp.locator('#go-title').innerText()} ${await bp.locator('#go-reason').innerText()}`);
    // Back to two players
    await bp.locator('#go-close').click();
    await bp.locator('#bot-off').click();
    check(who, (await names()) === 'Black / White' && await bp.locator('#bot-row').isHidden(), 'Two players instead goes back to two players', await names());
    // Two players on one device: the row below the board turns the bar on and off
    const barShown = () => bp.evaluate(() => !document.getElementById('evalbar').hidden);
    const before = await barShown();
    await bp.locator('#eval-on').check();
    const on = await barShown();
    await bp.locator('#eval-on').uncheck();
    check(who, !before && on && !(await barShown()), 'with two players, the row below the board turns the evaluation bar on and off', `${before} ${on} ${await barShown()}`);
    await bp.close();

    // Without the WebAssembly engine (blocked here), the bot still plays, with bot.js
    const nw = await freshPage();
    await nw.route('**/hex-engine.wasm', r => r.fulfill({ status: 404, body: 'gone' }));
    await nw.goto('/hex');
    await nw.locator('.hex-pieces piece').first().waitFor();
    await nw.locator('#play-bot').click();
    const nd2 = nw.locator('#bot-dialog[open]');
    await nd2.waitFor();
    await nd2.locator('input[name=bot-side][value=b]').check();
    await nd2.locator('input[name=bot-level][value="1"]').check();
    await nd2.getByRole('button', { name: 'Start' }).click();
    await nw.waitForFunction(() => document.querySelectorAll('#moves button').length === 1, null, { timeout: 15000 });
    const fallback = await nw.evaluate(() => document.body.dataset.botEngine);
    check(who, fallback === 'js' && (await status(nw)) === 'Your move.', 'without the WebAssembly engine, the bot plays with bot.js', `${fallback} | ${await status(nw)}`);
    await nw.close();

    // Without the network file (blocked here), the WebAssembly engine judges by the weights
    const nn = await freshPage();
    await nn.route('**/hex-net.bin', r => r.fulfill({ status: 404, body: 'gone' }));
    await nn.goto('/hex');
    await nn.locator('.hex-pieces piece').first().waitFor();
    await nn.locator('#play-bot').click();
    const nd3 = nn.locator('#bot-dialog[open]');
    await nd3.waitFor();
    await nd3.locator('input[name=bot-side][value=b]').check();
    await nd3.locator('input[name=bot-level][value="1"]').check();
    await nd3.getByRole('button', { name: 'Start' }).click();
    await nn.waitForFunction(() => document.querySelectorAll('#moves button').length === 1, null, { timeout: 15000 });
    const noNet = await nn.evaluate(() => `${document.body.dataset.botEngine} ${document.body.dataset.botJudge}`);
    check(who, noNet === 'wasm weights' && (await status(nn)) === 'Your move.', 'without the network file, the bot plays judging by the weights', `${noNet} | ${await status(nn)}`);
    await nn.close();

    await hexReview(await freshPage(), who);
  }

  // Against a person: made from the hex page's Play a friend, joined by its link, watched from View
  // games, resigned. Not on the live site, where it would leave real games behind.
  if (remote) return check(who, true, 'hex against a person skipped on the live site');
  const host = await freshPage();
  await host.goto('/hex');
  await host.locator('.hex-pieces piece').first().waitFor();
  await host.locator('#play-friend').click();
  const fd = host.locator('#friend-dialog[open]');
  await fd.waitFor();
  check(who, await fd.locator('input[name=fr-variant][value=hex]').isChecked(), 'on the hex page, Play a friend starts on hexagonal chess');
  await fd.locator('[data-preset="5+3"]').click();
  await fd.locator('input[name=fr-side][value=w]').check();
  await fd.getByRole('button', { name: 'Make the link' }).click();
  await host.waitForURL(/\/hex\?g=/);
  await host.locator('#ob-link-row:not([hidden])').waitFor();
  const link = await host.locator('#ob-link').inputValue();
  const id = new URL(link).searchParams.get('g');
  const clocks = async p => [await p.locator('#bottom-player .clock').innerText(), await p.locator('#top-player .clock').innerText()];
  check(who, /\/hex\?g=[\w-]{12}$/.test(link) && /^Waiting for an opponent/.test(await status(host)), 'it makes a hex game, on the hex page', link);
  check(who, JSON.stringify(await clocks(host)) === '["5:00","5:00"]', 'with both clocks', JSON.stringify(await clocks(host)));
  const maker = await host.evaluate(() => localStorage.getItem('chess.name.v1'));

  // Live games, on the hex page, lists it as hexagonal chess, by its maker's name
  const viewer = await freshPage();
  await viewer.goto('/hex');
  await viewer.locator('.hex-pieces piece').first().waitFor();
  await viewer.locator('#live-games').click();
  const open = viewer.locator(`#lobby[open] #lobby-open li[data-id="${id}"]`);
  await open.waitFor();
  check(who, (await open.innerText()).replace(/\s+/g, ' ').trim() === `${maker} Hexagonal · You’d play Black · 5+3 each Play`, 'Live games says it’s hexagonal chess', (await open.innerText()).replace(/\s+/g, ' '));
  await viewer.locator('#lobby-close').click();

  // The link as the chess page would give it: it goes to the hex page, with the invitation
  const guest = await freshPage();
  await guest.goto(`/?g=${id}`);
  const invite = guest.locator('#confirm[open]');
  await invite.waitFor();
  check(who, new URL(guest.url()).pathname === '/hex' && /play Black in hexagonal chess \(5\+3 each\)/.test(await invite.locator('#confirm-text').innerText()),
    'a hex link opened on the chess page goes to the hex page, and invites', `${guest.url()} ${await invite.locator('#confirm-text').innerText()}`);
  await invite.getByRole('button', { name: 'Play' }).click();
  await guest.waitForFunction(() => document.querySelector('#status').textContent === 'Your opponent’s move.');
  const [g5, g7] = [await hexCell(guest, 'f5'), await hexCell(guest, 'f7')];
  check(who, g7.y > g5.y && (await guest.locator('#bottom-player .name').innerText()) === 'You', 'the guest plays Black, with Black at the bottom');
  await host.waitForFunction(() => document.querySelector('#status').textContent === 'Your move.');

  // Moves cross over, live, and only on your own turn
  await hexMove(host, 'f5', 'f6', touch);
  await guest.waitForFunction(() => document.querySelectorAll('#moves button').length === 1);
  check(who, JSON.stringify(await hexMoves(guest)) === '["f6"]' && (await status(guest)) === 'Your move.', 'the move reaches the other player');
  check(who, await guest.locator('#bottom-player .clock.running').count() === 1, 'and their clock is the one running');
  await hexTap(host, 'e4', touch);
  check(who, (await host.locator('[data-dest]').count()) === 0, 'nobody can move on the other’s turn');
  await hexMove(guest, 'e7', 'e6', touch);
  await host.waitForFunction(() => document.querySelectorAll('#moves button').length === 2);
  check(who, (await status(host)) === 'Your move.', 'and back');

  // Watched from the chess page's Live games: its picture is a hex board, and it opens on the hex page
  await viewer.goto('/#live');
  const live = viewer.locator(`#games-live-grid .game-card[data-id="${id}"]`);
  await live.waitFor();
  const lt = (await live.innerText()).replace(/\s+/g, ' ').trim();
  check(who, lt.endsWith('Hexagonal · 5+3 each · 1 move, White to move') && await live.locator('.thumb-hex piece').count() === 36, 'Live games lists it as being played, with a hex picture', lt);
  await live.click();
  await viewer.waitForURL(/\/hex\?g=/);
  await viewer.waitForFunction(() => document.querySelectorAll('#moves button').length === 2);
  check(who, (await status(viewer)) === 'White to move.' && await viewer.locator('#ob-resign').isHidden(), 'and can be watched, with nothing to play');
  // Games between people have no evaluation bar, for the players or anyone watching
  const bars = await Promise.all([host, guest, viewer].map(p => p.evaluate(() => `${!document.getElementById('evalbar').hidden}/${document.getElementById('eval-row').hidden}`)));
  check(who, bars.join(' ') === 'false/true false/true false/true', 'no evaluation bar in a game between people', bars.join(' '));

  // Black resigns: everyone sees it
  await guest.locator('#ob-resign').click();
  await guest.locator('#confirm[open]').waitFor();
  await guest.locator('#confirm-yes').click();
  for (const p of [host, guest, viewer]) await p.locator('#gameover:not([hidden])').waitFor();
  const card = async p => `${await p.locator('#go-title').innerText()} | ${await p.locator('#go-reason').innerText()} | ${await p.locator('#go-score').innerText()}`;
  check(who, (await card(host)) === 'You win! | Your opponent resigned. | 1–0', 'the winner is told', await card(host));
  check(who, (await card(guest)) === 'Your opponent wins | You resigned. | 1–0', 'so is the one who resigned', await card(guest));
  check(who, (await card(viewer)) === 'White wins | Black resigned. | 1–0', 'and the watcher', await card(viewer));
  check(who, (await status(host)) === 'You win! Your opponent resigned.', 'the status line says it without a stray full stop', await status(host));

  // On the result card, the players' New game is Rematch…; a watcher's is still New game
  const labels = await Promise.all([host, guest, viewer].map(p => p.locator('#go-new').innerText()));
  check(who, labels.join(' | ') === 'Rematch… | Rematch… | New game', 'the players get Rematch… on the result card, a watcher New game', labels.join(' | '));

  // A watcher's New game leaves the game for a new one on this device
  await viewer.locator('#go-new').click();
  await viewer.locator('#online-box').waitFor({ state: 'hidden' });
  check(who, new URL(viewer.url()).pathname === '/hex' && !new URL(viewer.url()).search && (await hexMoves(viewer)).length === 0 && (await status(viewer)) === 'New game started. White to move.'
    && await viewer.locator('#bottom-player .clock').isHidden(), 'New game on the result card leaves the game, for a new one here', `${viewer.url()} ${await status(viewer)}`);
  // Then New game, on that empty board: it must still show it did something (it changed nothing
  // on screen, so it seemed not to work: found by the user on Nov 7)
  await viewer.locator('#new-game').click();
  check(who, (await status(viewer)) === 'New game started. White to move.', 'New game on an empty board still says it started one', await status(viewer));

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
  check(who, (await status(guest)) === `Waiting for ${maker} to accept the rematch.` && await guest.locator('#ob-link-row').isHidden(),
    'whoever offers waits in the new game, here square chess on its own page, with no link to send', `${await status(guest)} ${guest.url()}`);

  // The winner, still on the finished hex game, sees the offer at once, and accepts it from the card
  await host.waitForFunction(() => /offers a rematch/.test(document.getElementById('status').textContent));
  check(who, (await status(host)) === 'You win! Your opponent resigned. Your opponent offers a rematch: Chess, you’d play Black, 3+2 each.'
    && (await host.locator('#go-new').innerText()) === 'Accept rematch' && await host.locator('#go-decline').isVisible() && await host.locator('#ob-rematch-accept').isVisible(),
    'the other player sees the offer, with Accept and Decline', await status(host));
  const guestName = await guest.evaluate(() => localStorage.getItem('chess.name.v1'));
  await host.locator('#go-new').click();
  await host.waitForURL(onChess);
  await host.waitForFunction(() => /move\.$/.test(document.getElementById('status').textContent));
  await guest.waitForFunction(() => document.getElementById('status').textContent === 'Your move.');
  check(who, new URL(host.url()).searchParams.get('g') === new URL(guest.url()).searchParams.get('g') && (await status(host)) === `${guestName}’s move.`
    && (await host.locator('#bottom-player .clock').innerText()) === '3:00', 'accepting takes both into the same new game: chess, the host Black, 3+2', `${await status(host)} ${host.url()}`);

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

// A page with its errors collected: anything the security policy blocks is a failure, as the live
// site would break the same way
async function watchedPage(context) {
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  // WebKit reports a live stream (EventSource) cut off by a reload or by leaving the page as an
  // error, even with the stream closed on pagehide: that is noise from leaving, not a fault
  const leaving = /^\/[\d.:]+\/api\/(games\/[\w-]+|lobby)\/events due to access control checks\.$/;
  page.on('pageerror', e => { if (!leaving.test(e.message)) errors.push(e.message); });
  await page.addInitScript(() => addEventListener('securitypolicyviolation', e => console.log(`CSP blocked ${e.violatedDirective}: ${e.blockedURI || 'inline'}`)));
  page.on('console', m => { if (!page.shooting && /^CSP blocked|Content Security Policy|Refused to/.test(m.text())) errors.push(m.text()); });
  page.on('dialog', d => { errors.push(`browser popup: ${d.message()}`); d.dismiss(); });
  return { page, errors };
}

// Square chess and hexagonal chess side by side, each in its own browser context (own saved games)
async function onDevice(name) {
  const { engine, device, mouse } = DEVICES[name];
  const browser = await engine.launch();
  // Each browser is someone who has been before (a display name kept), except the one the chess
  // test starts with, which is a first visit. Names are 3 to 16 characters.
  let n = 0;
  const named = async (context, name = `${name0} ${++n}`) => { await context.addInitScript(v => { try { if (!localStorage.getItem('chess.name.v1')) localStorage.setItem('chess.name.v1', v); } catch { /* about:blank */ } }, name); return context; };
  const name0 = name.slice(0, 7);
  const run = async (who, test, { fresh = false, ...options } = {}) => {
    const context = await browser.newContext({ ...device, baseURL: BASE, ...options });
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
  const freshPage = async () => (await named(await browser.newContext({ ...device, baseURL: BASE, acceptDownloads: true }))).newPage();
  await Promise.all([
    run(name, (page, who) => flow(page, who, { touch: !!device.hasTouch, mouse, freshPage }), { acceptDownloads: true, fresh: true }),
    run(`${name} hex`, (page, who) => hexFlow(page, who, { touch: !!device.hasTouch, mouse, freshPage })),
  ]);
  await browser.close();
}

const started = Date.now();
// --live (npm run test:live) tests the real chess.pacificfish.ca, and SITE_URL any other deployed
// copy, instead of serving site/ here. That's safe: everything the tests do stays in their own
// throwaway browsers; the site stores nothing.
const remote = process.env.SITE_URL || (process.argv.includes('--live') ? 'https://chess.pacificfish.ca' : null);
// Games need a data folder: a throwaway one, removed at the end
const dataDir = remote ? null : mkdtempSync(join(tmpdir(), 'chess-browser-'));
const server = remote ? null : await start({ port: 0, host: '127.0.0.1', dataDir });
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
