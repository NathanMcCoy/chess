# Chess

A chess site for chess.pacificfish.ca: play a friend by link, anyone from Live games, or Stockfish at
ten levels; watch games being played; and review any finished game move by move, trying your own lines
against Stockfish's.

## Plan

1. Play against Stockfish at different strengths: board with drawn arrows, move list, PGN download.
2. Game review: every move rated by how much it changed your chances.
3. Challenge links and open games (live Nov 6). Since Nov 28 there are no accounts: you choose a
   display name (kept in your browser), every game is kept on the server for 90 days, Stockfish games
   too, and anyone can watch games being played or look through past ones.
4. A bot that starts out terrible and learns from the games it plays.

Stockfish runs in the player's browser, which sends its moves to the server like a player's.
Gliński's hexagonal chess is at /hex. A chess game can be made with aura effects, which animate great and cool moves: `site/js/aura.js` judges them, `site/js/boards/aurafx.js` and
`aurasigns.js` draw them.

## License

GPL-3.0 (see LICENSE). Stockfish is GPL-3.0, and this site sends it to your browser.
