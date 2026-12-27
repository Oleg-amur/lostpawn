// Puts the Stockfish build next to the page so the browser can load it as a worker.
import { copyFileSync, mkdirSync } from 'node:fs';

const root = new URL('..', import.meta.url);
mkdirSync(new URL('public/engine/', root), { recursive: true });
for (const ext of ['js', 'wasm']) {
  copyFileSync(
    new URL(`node_modules/stockfish/bin/stockfish-19-lite-single.${ext}`, root),
    new URL(`public/engine/stockfish.${ext}`, root),
  );
}
