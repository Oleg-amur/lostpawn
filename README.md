# Lost Pawn

Free chess game review that runs entirely in the browser. Enter a chess.com username, a lichess link or a PGN and get every move graded and explained, puzzles from your own mistakes, and statistics over many games. Interface in English, Ukrainian and Russian.

There is no server: Stockfish 19 (lite) runs on your device, and games and reviews stay in the browser (IndexedDB), tied to the site's address. A backup file on the Games page moves them and the training progress elsewhere.

```
npm install
npm run dev                                # http://localhost:5173
npm run build                              # static site in dist/
npm test                                   # logic
npm run build && node test/e2e.mjs         # review and training in a headless browser
npm run build && node test/e2e-stats.mjs   # filter, batch review, statistics, languages
npm run build && node test/e2e-edge.mjs    # broken downloads, promotions, backup
```

When the names in a pasted game do not match the username, the app asks which side was yours; games of other people count neither in statistics nor in training.

## How moves are graded

Engine scores become win probability (the Lichess curve). A move loses the difference between the best move and the move played, in percentage points. The limits are the ones [chess.com publishes](https://support.chess.com/en/articles/8572705-how-are-moves-classified-what-is-a-blunder-or-brilliant-etc); chess.com also adjusts for rating, this project does not.

| Label | Rule |
|---|---|
| Best | the engine's first choice |
| Excellent / Good | loses under 2 / under 5 |
| Inaccuracy / Mistake / Blunder | loses 5–10 / 10–20 / 20 or more. A loss of 20–30 stays a mistake while the player is still better (about +0.5 or more) |
| Miss | loses 10 or more right after the opponent's own mistake, without ending up worse |
| Great | the best move when the second best loses 15 or more, except obvious captures, answers to a check and an attacked piece stepping to its only safe square |
| Brilliant | best or nearly best, really gives up a piece, does not leave you worse, and you were not already winning without it (about +7.5 for the best move, +5 for one of several good ones). Two limits: giving up the moved rook or queen for mate in 5 or less also counts in a won game, unless mate was as near without it, and a sacrifice that only keeps a draw counts when other moves lose it |

Opening moves from the book are labelled Book unless they lose 20 or more: the book also names traps.

A piece does not count as given up when taking it loses as much elsewhere (a piece that already hung before the move does not count here), when it was lost anyway, or when the move answers a check. The rules are in `classify` and `sacrifice` in `src/review.ts`; bump `RULES` after changing them so that saved reviews are regraded.

## Training

Puzzles are your own mistakes, unless the position was already lost, in sessions of five. One solved at the first try returns after 3, 7, 21, 60 and then every 180 days; a missed one returns the next day. Repeating a puzzle before its day is practice and does not move the schedule. The intervals are in `src/progress.ts`.

`public/example.json` is the game offered on the first visit, a club game from the CC0 Lichess database without the names: a backup with one review, loaded without saving it.

## Credits

Pieces: MPChess by Maxime Chupin (GPL-3.0-or-later), with black made softer. Sounds of the pieces: recordings from Freesound, all CC0: [Chess Pieces Move (Close)](https://freesound.org/s/733927/) by JJTaynos, [Chess_foley](https://freesound.org/s/629181/) and [Chess_foley_1](https://freesound.org/s/629182/) by Amatsuuu; the other sounds are made in `src/sound.ts`.

Openings: [lichess-org/chess-openings](https://github.com/lichess-org/chess-openings) (CC0), built with `scripts/build-book.mjs`. Stockfish and Chessground are GPL-3.0, so this project is GPL-3.0-or-later.
