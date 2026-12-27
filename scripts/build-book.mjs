// Usage: node scripts/build-book.mjs <dir with a.tsv..e.tsv>
// Source: https://github.com/lichess-org/chess-openings (CC0).
// Every position on the way to a named opening counts as book; only the final one has a name.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Chess } from 'chess.js';

const dir = process.argv[2];
const book = {};
for (const letter of 'abcde') {
  const rows = readFileSync(join(dir, `${letter}.tsv`), 'utf8').trim().split('\n').slice(1);
  for (const row of rows) {
    const [, name, pgn] = row.split('\t');
    const chess = new Chess();
    let key = '';
    for (const token of pgn.split(/\s+/)) {
      if (/^\d+\.+$/.test(token)) continue;
      chess.move(token);
      key = chess.fen().split(' ').slice(0, 4).join(' ');
      book[key] ??= '';
    }
    book[key] = name;
  }
}
writeFileSync(new URL('../public/book.json', import.meta.url), JSON.stringify(book));
console.log(Object.keys(book).length, 'positions');
