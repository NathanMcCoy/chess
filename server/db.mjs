// The server's data: one SQLite file (chess.db) in the data folder, through Node's own node:sqlite.
// On the server the folder is /data in the container (the pool2/apps/chess dataset); the tests use a
// throwaway folder. The schema has a version number (SQLite's user_version): each step in STEPS
// runs once, in order, so later stages add tables without touching what's there.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export const STEPS = [
  // 1: accounts, sessions, and each account's current game
  `CREATE TABLE accounts (
     id INTEGER PRIMARY KEY,
     name TEXT NOT NULL UNIQUE COLLATE NOCASE,   -- shown as typed, matched ignoring case
     secret_variant TEXT NOT NULL,                -- which game the secret opening is played in
     secret_salt BLOB NOT NULL,
     secret_hash BLOB NOT NULL,                   -- scrypt of the opening; the opening itself is never kept
     created INTEGER NOT NULL,                    -- milliseconds since 1970, as JavaScript counts
     fails INTEGER NOT NULL DEFAULT 0,            -- wrong openings in a row
     locked_until INTEGER NOT NULL DEFAULT 0
   );
   CREATE TABLE sessions (
     token_hash TEXT PRIMARY KEY,                 -- SHA-256 of the cookie's token; the token itself is never kept
     account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
     created INTEGER NOT NULL,
     expires INTEGER NOT NULL
   );
   CREATE INDEX sessions_account ON sessions(account_id);
   CREATE TABLE current_games (
     account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
     data TEXT NOT NULL,                          -- the game as the browser saves it (JSON)
     updated INTEGER NOT NULL
   );`,
  // 2: games between people (challenge links), with their clocks. Times are in milliseconds.
  `CREATE TABLE games (
     id TEXT PRIMARY KEY,                         -- the code in the game's link
     variant TEXT NOT NULL,
     start TEXT NOT NULL,                         -- the starting position, in the variant's own form
     moves TEXT NOT NULL DEFAULT '[]',            -- JSON list of moves in the variant's notation
     status TEXT NOT NULL,                        -- 'waiting' (for the friend), 'playing', 'over', 'aborted'
     result TEXT,                                 -- JSON { winner: 'w' | 'b' | null, reason } once over
     draw_offer TEXT,                             -- 'w' or 'b' while one side offers a draw
     w_seat TEXT, b_seat TEXT,                    -- SHA-256 of each side's seat key (the key stays in their browser)
     w_account INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
     b_account INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
     w_base INTEGER NOT NULL, w_inc INTEGER NOT NULL,   -- each side's own time control
     b_base INTEGER NOT NULL, b_inc INTEGER NOT NULL,
     w_left INTEGER NOT NULL, b_left INTEGER NOT NULL,  -- time left when the current turn began
     turn_started INTEGER,                        -- when the side to move's clock started (null: no clock running yet)
     created INTEGER NOT NULL,
     updated INTEGER NOT NULL
   );
   CREATE INDEX games_status ON games(status);`,
  // 3: games listed in Live games (open to anyone to join, and shown to watch); the rest are by link only
  `ALTER TABLE games ADD COLUMN listed INTEGER NOT NULL DEFAULT 0;`,
  // 4: rematches. On the finished game, the rematch offered from it (the new game's id); on the new
  // game, the game it's a rematch of and which side of that game offered it (only the other may join)
  `ALTER TABLE games ADD COLUMN rematch TEXT;
   ALTER TABLE games ADD COLUMN rematch_of TEXT;
   ALTER TABLE games ADD COLUMN rematch_by TEXT;`,
  // 5: the evaluation bar shown during the game, to both players and anyone watching (its maker's choice)
  `ALTER TABLE games ADD COLUMN eval_bar INTEGER NOT NULL DEFAULT 0;`,
  // 6: no more accounts: players are a display name per seat. Games against Stockfish are kept too
  // (bot: the side Stockfish plays, level its strength). A game without a clock has 0 for its times.
  // active: when a player last moved or had the game open (the idle rules go by it); ended: when it
  // finished (kept 90 days after). Games are rebuilt without the account columns, keeping the names
  // the accounts had; then the accounts, their sessions and their saved games are deleted.
  `CREATE TABLE games_new (
     id TEXT PRIMARY KEY,
     variant TEXT NOT NULL,
     start TEXT NOT NULL,
     moves TEXT NOT NULL DEFAULT '[]',
     status TEXT NOT NULL,                        -- 'waiting', 'playing', 'over', 'aborted'
     result TEXT,
     draw_offer TEXT,
     w_seat TEXT, b_seat TEXT,
     w_name TEXT, b_name TEXT,                    -- the display name each player chose (null: nobody yet, or Stockfish)
     bot TEXT,                                    -- 'w' or 'b': the side Stockfish plays; null between people
     level INTEGER,                               -- Stockfish's level, 1 to 10
     w_base INTEGER NOT NULL, w_inc INTEGER NOT NULL,
     b_base INTEGER NOT NULL, b_inc INTEGER NOT NULL,
     w_left INTEGER NOT NULL, b_left INTEGER NOT NULL,
     turn_started INTEGER,
     created INTEGER NOT NULL,
     updated INTEGER NOT NULL,
     active INTEGER NOT NULL,
     ended INTEGER,
     rematch TEXT, rematch_of TEXT, rematch_by TEXT,
     eval_bar INTEGER NOT NULL DEFAULT 0          -- a Stockfish game shows its player the evaluation bar
   );
   INSERT INTO games_new (id, variant, start, moves, status, result, draw_offer, w_seat, b_seat, w_name, b_name,
       w_base, w_inc, b_base, b_inc, w_left, b_left, turn_started, created, updated, active, ended, rematch, rematch_of, rematch_by)
     SELECT g.id, g.variant, g.start, g.moves, g.status, g.result, g.draw_offer, g.w_seat, g.b_seat,
       COALESCE((SELECT name FROM accounts WHERE id = g.w_account), CASE WHEN g.w_seat IS NOT NULL THEN 'Guest' END),
       COALESCE((SELECT name FROM accounts WHERE id = g.b_account), CASE WHEN g.b_seat IS NOT NULL THEN 'Guest' END),
       g.w_base, g.w_inc, g.b_base, g.b_inc, g.w_left, g.b_left, g.turn_started, g.created, g.updated, g.updated,
       CASE WHEN g.status = 'over' THEN g.updated END, g.rematch, g.rematch_of, g.rematch_by
     FROM games g;
   DROP TABLE games;
   ALTER TABLE games_new RENAME TO games;
   CREATE INDEX games_status ON games(status, active);
   CREATE INDEX games_ended ON games(ended) WHERE status = 'over';
   DROP TABLE current_games;
   DROP TABLE sessions;
   DROP TABLE accounts;`,
  // 7: two players on one device: one seat plays both sides (both seat columns hold its hash)
  `ALTER TABLE games ADD COLUMN local INTEGER NOT NULL DEFAULT 0;`,
  // 8: aura effects are a choice made with a chess game (aura = 1), no longer a game of their own
  `ALTER TABLE games ADD COLUMN aura INTEGER NOT NULL DEFAULT 0;
   UPDATE games SET aura = 1, variant = 'chess' WHERE variant = 'aura';`,
];

export function openDb(dir, { upTo = STEPS.length } = {}) {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'chess.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA temp_store = MEMORY;');
  const version = db.prepare('PRAGMA user_version').get().user_version;
  for (let v = version; v < upTo; v++) {
    db.exec('BEGIN');
    try {
      db.exec(STEPS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  return db;
}
