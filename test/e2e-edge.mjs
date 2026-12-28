// Usage: npm run build && node test/e2e-edge.mjs [screenshot dir]
// Failures and rare cases: broken engine download, promotions, no username, training scope, backup.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { preview } from 'vite';
import { chromium } from 'playwright';
import { offline } from './offline.mjs';

/** Whose game it is stands in the menu of the review. */
const pickSide = async (page, side) => {
  await page.click('.menu summary');
  await page.selectOption('.menu select', side);
  await page.keyboard.press('Escape');
  if ((await page.getAttribute('.menu', 'open')) !== null) await page.click('.menu summary');
};
const shots = process.argv[2];
const port = Number(process.env.PORT ?? 4199);
const server = await preview({ preview: { port, strictPort: true } });
const browser = await chromium.launch();
const LONG = 'W'.repeat(20);
const MATE = `[White "Me"]\n[Black "${LONG}"]\n[WhiteElo "1200"]\n[BlackElo "1200"]\n[Date "2026.12.20"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1`;
const NAMED = '[White "Other"]\n[Black "Rival"]\n[Date "2026.12.22"]\n[Result "1-0"]\n\n1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0';
const STALEMATE = '[White "Me"]\n[Black "Rival"]\n[Date "2026.12.21"]\n[Result "1/2-1/2"]\n[SetUp "1"]\n[FEN "8/k1P5/2K5/8/8/8/8/8 w - - 0 1"]\n\n1. c8=Q 1/2-1/2';

/** All mistakes of a game are offered at the end of the walk through its key moments. */
const retry = async (page) => {
  while (!(await page.locator('.way >> text=Retry mistakes').count())) await page.keyboard.press('ArrowDown');
  await page.click('.way >> text=Retry mistakes');
};

const refused = [];
async function open(viewport = { width: 1280, height: 860 }) {
  const page = await (await browser.newContext({ locale: 'en-US', viewport })).newPage();
  page.setDefaultTimeout(30_000);
  refused.push(await offline(page.context()));
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.clock.setFixedTime(new Date('2026-12-27T12:00:00Z'));
  /** `side`: 0 White, 1 Black, 2 neither. */
  const paste = async (pgn, side = 0) => {
    await page.click('nav >> text=Games');
    await page.click('text=Paste a link or PGN');
    await page.fill('#pgn', pgn);
    await page.click('.paste .btn >> nth=0');
    await page.click(`.who .btn >> nth=${side}`);
  };
  return { page, errors, paste, shot: (name) => shots && page.screenshot({ path: `${shots}/${name}.png`, fullPage: true }) };
}

async function brokenEngine() {
  const { page, paste } = await open();
  await page.route('**/stockfish.wasm', (r) => r.fulfill({ status: 404, body: '' }));
  await page.goto(`http://localhost:${port}/`);
  await paste(MATE);
  await page.waitForSelector('text=Stockfish did not load');
  await page.unroute('**/stockfish.wasm');
  await page.click('.loading .btn.primary');
  await page.waitForSelector('.summary');
}

async function rareCases() {
  const { page, errors, paste, shot } = await open();
  await page.goto(`http://localhost:${port}/`);
  await paste(MATE);
  await page.waitForSelector('.summary');
  assert.match(await page.textContent('.summary .outcome'), /0-1 · Checkmate/);
  assert.match(await page.getAttribute('.moves button[data-ply="3"]', 'aria-label'), /Blunder|Miss/);
  await paste(STALEMATE);
  await page.waitForSelector('.summary');
  await shot('edge-summary');

  // Only this game's mistake; the queen is the wrong piece, the rook the right one.
  await retry(page);
  await page.waitForSelector('.dots');
  assert.equal(await page.locator('.dots li').count(), 1);
  await page.waitForTimeout(700);
  const promote = async (piece) => {
    const box = await page.locator('cg-board').boundingBox();
    const at = (rank) => [box.x + (2.5 * box.width) / 8, box.y + ((8.5 - rank) * box.height) / 8];
    await page.mouse.click(...at(7));
    await page.mouse.click(...at(8));
    await page.waitForSelector('.promotion');
    await shot('edge-promotion');
    if (piece) await page.click(`.promotion [aria-label="${piece}"]`);
    else await page.keyboard.press('Escape');
    // Until the dialog is gone it swallows the next click on the board.
    await page.waitForSelector('.promotion', { state: 'detached' });
  };
  await promote('');
  await page.waitForSelector('text=Find a stronger move');
  await promote('Queen');
  await page.waitForSelector('text=That is the move from the game');
  await promote('Rook');
  await page.waitForSelector('.feedback.ok');
  assert.match(await page.textContent('.feedback'), /Yes, c8=R/);
  assert.match(await page.textContent('.try[data-uci="c7c8r"]'), /engine’s choice/);
  assert.match(await page.textContent('.try[data-uci="c7c8q"]'), /played in the game.*ends in a draw/);

  // Statistics agree with each other when no username is known.
  await page.click('nav >> text=Statistics');
  await page.waitForSelector('text=Based on reviewed games: 2 of 2');
  assert.match(await page.textContent('.results h2'), /2 games/);
  await page.click('text=All kinds of mistakes');
  await page.click('button.bar');
  await page.click('.focus .btn');
  await page.waitForSelector('.train');

  // A backup moves everything to another browser.
  await page.click('nav >> text=Games');
  await page.click('text=Backup');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('text=Save to a file')]);
  const json = await readFile(await download.path(), 'utf8');
  assert.deepEqual(errors, []);

  const other = await open({ width: 320, height: 640 });
  await other.page.goto(`http://localhost:${port}/`);
  await other.page.click('text=Backup');
  const load = (text) => other.page.setInputFiles('input[type=file]', { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await load(json.replace('"id":', '"url":"javascript:alert(1)","id":'));
  await other.page.waitForSelector('text=not a Lost Pawn backup');
  assert.equal(await other.page.locator('.game').count(), 0);
  // Fields of the wrong type must not get in: they would break every later start.
  for (const bad of [json.replace('"id":', '"timeControl":600,"id":'), json.replace(/"replyLine":\[[^\]]*\]/, '"replyLine":"e5"')]) {
    assert.notEqual(bad, json);
    await other.page.evaluate(() => document.querySelector('.toast')?.remove());
    await load(bad);
    await other.page.waitForSelector('text=not a Lost Pawn backup');
  }
  await other.page.reload();
  await other.page.click('text=Backup');
  assert.equal(await other.page.locator('.game').count(), 0);
  // A browser that refuses to store them says so, and saving can be tried again.
  await other.page.evaluate(() => { window.put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = () => { throw new Error('full'); }; });
  await load(json);
  await other.page.waitForSelector('text=2 reviews could not be saved');
  await other.page.evaluate(() => (IDBObjectStore.prototype.put = window.put));
  // The warning is still there after a visit elsewhere.
  await other.page.click('nav >> text=Training');
  await other.page.click('nav >> text=Games');
  await other.page.click('text=Save again');
  await other.page.waitForSelector('.toast >> text=Everything is saved');
  assert.equal(await other.page.locator('.unsaved').count(), 0);
  await load(json);
  await other.page.waitForSelector('text=Loaded: 0 reviews');
  await other.page.reload();
  // The long name must not push a phone screen wide; the language switch must not lose the move.
  await other.page.click(`.game >> text=${LONG}`);
  await other.page.click('text=Go through key moments >> visible=true');
  await other.page.waitForSelector('.verdict');
  const move = await other.page.textContent('.verdict b');
  await other.shot('edge-mobile');
  assert.ok((await other.page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, 'too wide on a phone');
  await other.page.selectOption('.lang', 'uk');
  await other.page.waitForSelector('.verdict');
  assert.equal(await other.page.textContent('.verdict b'), move);
  assert.deepEqual(other.errors, []);
}

/** A deeper review that arrives from a backup during the search must win. */
async function importDuringSearch() {
  const { page, paste } = await open({ width: 320, height: 640 });
  await page.goto(`http://localhost:${port}/`);
  await paste(MATE);
  await page.waitForSelector('.summary');
  await page.click('nav >> text=Games');
  await page.click('text=Backup');
  const save = async () => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('text=Save to a file')]);
    return readFile(await download.path(), 'utf8');
  };
  const deep = (await save()).replaceAll(/"nodes":\d+/g, '"nodes":1000000');
  await page.evaluate(() => new Promise((done) => (indexedDB.deleteDatabase('zevok').onsuccess = done)));
  await page.reload();

  let release;
  const held = new Promise((r) => (release = r));
  await page.route('**/stockfish.wasm', async (r) => { await held; await r.continue(); });
  await page.click('text=Paste a link or PGN');
  await page.fill('#pgn', MATE);
  // Leave the file picker at hand: the loading screen replaces the page.
  const picker = await page.$('input[type=file]');
  await page.click('.paste .btn >> nth=0');
  await page.click('.who .btn >> nth=0');
  await page.waitForSelector('.loading');
  assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, 'loading screen too wide');
  await picker.setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(deep) });
  await page.waitForSelector('text=Loaded: 1 review');
  release();
  await page.waitForSelector('.summary');
  await page.click('nav >> text=Games');
  await page.click('text=Backup');
  assert.match(await save(), /"nodes":1000000/);
}

async function cancelWhileTheBookLoads() {
  const { page, paste } = await open();
  let release;
  const held = new Promise((r) => (release = r));
  await page.route('**/book.json', async (r) => { await held; await r.continue(); });
  await page.goto(`http://localhost:${port}/`);
  await paste(MATE);
  await page.waitForFunction(() => { const p = document.querySelector('.loading progress'); return p && p.value === p.max && p.max > 1; });
  await page.click('text=Cancel');
  const answered = page.waitForResponse('**/book.json');
  release();
  await answered;
  await page.waitForTimeout(500);
  // What was pasted is still there to try again.
  assert.equal(await page.inputValue('#pgn'), MATE);
  await page.reload();
  await page.waitForSelector('.home');
  assert.equal(await page.locator('.game').count(), 0, 'a cancelled review was saved');
}

/** The example opens at once, can be trained, and leaves no trace among the user's games. */
async function example() {
  const { page, errors, shot } = await open();
  await page.goto(`http://localhost:${port}/`);
  // The first page asks one question from the same game: a wrong move goes back, the right one opens the review.
  const box = await page.locator('cg-board').boundingBox();
  const click = (file, rank) => page.mouse.click(box.x + ((file + 0.5) * box.width) / 8, box.y + ((8.5 - rank) * box.height) / 8);
  await click(6, 5);
  await click(4, 6);
  await page.waitForSelector('.teaser >> text=Nxe6 misses it too');
  await page.waitForTimeout(1200);
  await click(6, 5);
  await click(4, 4);
  await page.waitForSelector('.teaser >> text=the queen was free');
  await page.click('.teaser .btn');
  await page.waitForSelector('text=/^Moment 4 of 5/');
  assert.match(await page.textContent('.verdict'), /Nxe6.*Miss/);
  await shot('example');
  // One position can be tried before the walk; its answer leads into the walk.
  await page.click('.way >> text=Summary');
  await page.click('text=Try one of your mistakes');
  await page.click('text=Show answer');
  // The way on leads to the move just tried.
  const tried = (await page.textContent('.train .btn.primary >> visible=true')).replace('Review ', '');
  await page.click('.train .btn.primary >> visible=true');
  await page.waitForSelector('text=/^Moment [1-5] of 5/');
  assert.ok((await page.textContent('.verdict')).includes(tried), tried);
  // On a phone the way out stands beside the next step.
  await page.setViewportSize({ width: 320, height: 568 });
  await page.click('.way >> text=Summary');
  await page.waitForSelector('.summary');
  await page.setViewportSize({ width: 1280, height: 860 });
  await retry(page);
  for (let n = await page.locator('.dots li').count(); n; n--) {
    await page.click('text=Show answer');
    await page.click('.train .btn.primary');
  }
  await shot('example-end');
  await page.click('text=Review your own game');
  await page.waitForSelector('.welcome');
  await page.click('nav >> text=Statistics');
  await page.waitForSelector('.intro');
  await page.click('.intro .btn');
  await page.waitForSelector('.welcome');
  assert.deepEqual(await page.evaluate(() => ['progress', 'days'].map((k) => localStorage.getItem(`zevok:${k}`))), [null, null]);
  assert.deepEqual(errors, []);
}

/** The first attempt to open the storage fails; saving works again as soon as the browser allows it. */
async function closedStorage() {
  const { page, paste } = await open();
  await page.addInitScript(() => {
    const real = indexedDB.open.bind(indexedDB);
    window.blocked = true;
    IDBFactory.prototype.open = function (...args) {
      if (!window.blocked) return real(...args);
      const req = {};
      setTimeout(() => req.onerror?.());
      return req;
    };
  });
  await page.goto(`http://localhost:${port}/`);
  await paste(STALEMATE);
  await page.waitForSelector('.summary');
  await page.click('.logo');
  await page.waitForSelector('text=1 review could not be saved');
  await page.evaluate(() => (window.blocked = false));
  await page.click('text=Save again');
  await page.waitForSelector('text=Everything is saved');
  const stored = await page.evaluate(() => new Promise((ok) => {
    const db = indexedDB.open('zevok');
    db.onsuccess = () => (db.result.transaction('reviews').objectStore('reviews').count().onsuccess = (e) => ok(e.target.result));
  }));
  assert.equal(stored, 1);
}

/** A puzzle solved today returns after three days, a missed one tomorrow. */
async function repetition() {
  const { page, paste } = await open();
  await page.goto(`http://localhost:${port}/`);
  await paste(MATE);
  await page.waitForSelector('.summary');
  await retry(page);
  const count = await page.locator('.dots li').count();
  for (let i = 0; i < count; i++) {
    await page.click('text=Show answer');
    await page.click('.train .btn.primary');
  }
  // Going over them again the same day changes nothing in the schedule.
  const saved = () => page.evaluate(() => localStorage.getItem('zevok:progress'));
  const before = await saved();
  await page.waitForSelector('.outcomes >> text=returns tomorrow');
  await page.click('text=/^Retry \\d for practice/');
  for (let i = 0; i < count; i++) {
    await page.click('text=Show answer');
    await page.click('.train .btn.primary');
  }
  assert.equal(await saved(), before);
  await page.click('text=Back to the review');
  await page.waitForSelector('.summary');
  await page.click('nav >> text=Training');
  await page.waitForSelector('text=Done for today');
  await page.clock.setFixedTime(new Date('2026-12-28T12:00:00Z'));
  await page.reload();
  await page.click('.today .btn');
  assert.equal(await page.locator('.dots li').count(), count);
  // One of them is solved at once: that is what was remembered.
  const best = await page.evaluate(() => new Promise((ok) => {
    const db = indexedDB.open('zevok');
    db.onsuccess = () => (db.result.transaction('reviews').objectStore('reviews').getAll().onsuccess = (e) => ok(e.target.result[0].moves.map((m) => m.best?.uci)));
  }));
  await page.waitForTimeout(700);
  const task = await page.textContent('.feedback');
  const uci = best[(Number(task.match(/(\d+)\./)[1]) - 1) * 2];
  const box = await page.locator('cg-board').boundingBox();
  for (const sq of [uci.slice(0, 2), uci.slice(2, 4)])
    await page.mouse.click(box.x + ((sq.charCodeAt(0) - 96.5) * box.width) / 8, box.y + ((8.5 - Number(sq[1])) * box.height) / 8);
  await page.waitForSelector('text=/^Yes, /');
  await page.click('.train .btn.primary');
  for (let i = 1; i < count; i++) {
    await page.click('text=Show answer');
    await page.click('.train .btn.primary');
  }
  await page.waitForSelector(`text=/^Remembered without help: 1 of ${count} /`);
}

/** A check that is still running must not overwrite the answer the user asked for. */
async function answerDuringCheck() {
  const { page, paste } = await open();
  await page.goto(`http://localhost:${port}/`);
  await paste(MATE);
  await page.waitForSelector('.summary');
  let release;
  const held = new Promise((r) => (release = r));
  await page.route('**/stockfish.wasm', async (r) => { await held; await r.continue(); });
  await retry(page);
  await page.waitForTimeout(700);
  const box = await page.locator('cg-board').boundingBox();
  const click = (file, rank) => page.mouse.click(box.x + ((file + 0.5) * box.width) / 8, box.y + ((8.5 - rank) * box.height) / 8);
  await click(0, 2);
  await click(0, 3);
  await page.waitForSelector('text=Checking a3');
  await page.click('text=Show answer');
  const answer = await page.textContent('.feedback');
  assert.match(answer, /^The answer is/);
  release();
  await page.waitForTimeout(3000);
  assert.equal(await page.textContent('.feedback'), answer);
}

/** A deeper review from one tab reaches the others, and a tab that missed it cannot put its own shallow one back. */
async function otherTab() {
  const { page, paste, errors } = await open();
  await page.goto(`http://localhost:${port}/`);
  await paste(MATE);
  await page.waitForSelector('.summary');
  const second = async (deaf) => {
    const tab = await page.context().newPage();
    if (deaf) await tab.addInitScript(() => (window.BroadcastChannel = class { postMessage() {} }));
    await tab.goto(`http://localhost:${port}/`);
    await tab.waitForSelector('.game');
    return tab;
  };
  const [tab, deaf] = [await second(false), await second(true)];
  await page.click('.menu summary');
  await page.click('text=Analyze deeper');
  await page.waitForSelector('.loading');
  // Slow on a busy machine; stuck only after a minute.
  await page.waitForSelector('.summary', { timeout: 60_000 });
  await tab.click('.game');
  await tab.waitForSelector('.summary');
  assert.equal(await tab.locator('text=Analyze deeper').count(), 0);
  await deaf.click('.game');
  await pickSide(deaf, 'b');
  const saved = () => page.evaluate(() => new Promise((ok) => {
    const db = indexedDB.open('zevok');
    db.onsuccess = () => (db.result.transaction('reviews').objectStore('reviews').getAll().onsuccess = (e) => ok(e.target.result.map((r) => [r.nodes, r.side])));
  }));
  await deaf.waitForTimeout(300);
  assert.deepEqual(await saved(), [[1_000_000, 'b']]);

  // The set of the day ends the day: more is offered, not asked for.
  await pickSide(tab, 'w');
  await tab.click('nav >> text=Training');
  for (let n = await tab.locator('.dots li').count(); n; n--) {
    await tab.click('text=Show answer');
    await tab.click('.train .btn.primary');
  }
  await tab.click('nav >> text=Games');
  await tab.waitForSelector('text=Today’s set is done');
  await tab.click('nav >> text=Training');
  await tab.waitForSelector('h1 >> text=Done for today');

  // An open review follows when another tab says whose moves they are, and training does not promise a day without games.
  await page.click('.controls button >> nth=0');
  await page.waitForSelector('text=/^(Try one of your mistakes|Continue: )/');
  await tab.click('nav >> text=Games');
  await tab.click('.game');
  await pickSide(tab, 'none');
  await page.waitForFunction(() => document.querySelector('.right select').value === 'none');
  assert.equal(await page.locator('text=/^(Try one of your mistakes|Retry mistakes|Continue: )/').count(), 0);
  await tab.click('nav >> text=Training');
  await tab.waitForSelector('text=Your mistakes will appear here');
  // Without puzzles of one's own there are those of the example.
  await tab.click('text=Try a sample puzzle');
  await tab.waitForSelector('.feedback >> text=Find a stronger move');
  assert.deepEqual(errors, []);
}

/** Without a date a game is in no recent period, and the page says where it is. */
async function undated() {
  const { page, paste } = await open();
  await page.goto(`http://localhost:${port}/`);
  await paste('1. e4 *');
  await page.waitForSelector('.summary');
  assert.equal(await page.locator('text=Go through key moments').count(), 0);
  await page.click('nav >> text=Statistics');
  await page.click('.intro >> text=All time');
  await page.waitForSelector('text=Based on reviewed games: 1 of 1');
}

/** An engine that starts and then falls silent ends in a message, not in endless waiting. */
async function silentEngine() {
  const { page, paste } = await open();
  await page.clock.install();
  await page.route('**/stockfish.js', (r) => r.fulfill({ contentType: 'text/javascript', body: "onmessage = (e) => { if (e.data === 'uci') postMessage('uciok'); if (e.data === 'isready') postMessage('readyok'); if (e.data.startsWith('go')) console.log('searching'); };" }));
  await page.goto(`http://localhost:${port}/`);
  const searching = page.waitForEvent('console', (m) => m.text() === 'searching');
  await paste(MATE);
  // The clock moves only once the search has begun: on a busy machine it would outrun the engine's start.
  await searching;
  for (let i = 0; i < 20 && !(await page.locator('text=Stockfish stopped answering').count()); i++) {
    await page.waitForTimeout(300);
    await page.clock.runFor(10_000);
  }
  await page.waitForSelector('text=Stockfish stopped answering');
  await page.click('text=To games');
  assert.equal(await page.inputValue('#pgn'), MATE);
}

/** A pasted game counts for the side the user names, whatever the username is; other people's games count for nobody. */
async function whoseGame() {
  const { page, paste } = await open();
  await page.goto(`http://localhost:${port}/`);
  await page.evaluate(() => localStorage.setItem('zevok:nick', 'tester'));
  await page.reload();
  await paste(MATE, 1);
  await page.waitForSelector('.summary');
  assert.match(await page.textContent('.turning'), /your opponent’s move:2\.g4/);
  await paste(STALEMATE, 2);
  await page.waitForSelector('.summary');
  assert.equal(await page.locator('text=/Retry mistakes|Try one of your/').count(), 0);
  // A name typed but never searched still says whose side it is.
  await page.click('.logo');
  await page.fill('#nick', 'Rival');
  await page.click('.paste summary');
  await page.fill('#pgn', NAMED);
  await page.click('.paste .btn');
  await page.waitForSelector('.summary');
  await page.waitForSelector('.orientation-black');
  await pickSide(page, 'w');
  await page.waitForSelector('.orientation-white');
  await pickSide(page, 'none');
  await page.click('nav >> text=Statistics');
  await page.waitForSelector('text=Based on reviewed games: 1 of 1');
  await page.waitForFunction(() => document.querySelector('.key b')?.textContent === '1');
}

/** A hint counts as help, and a full storage is reported. */
async function hint() {
  const { page, paste } = await open();
  await page.goto(`http://localhost:${port}/`);
  await paste(STALEMATE);
  await page.waitForSelector('.summary');
  await retry(page);
  // First a question, when there is something to ask about, then the piece.
  await page.click('text=Hint');
  if (await page.locator('.way >> text=Show the piece').count()) {
    assert.match(await page.textContent('.ask p'), /\?$/);
    assert.equal(await page.locator('.cg-shapes circle').count(), 0, 'the piece is not marked yet');
    // The position the question is about can be seen, and the question stays.
    if (await page.locator('.ask .play').count()) {
      await page.click('.ask .play');
      await page.click('.way >> text=Back to puzzle');
      assert.equal(await page.locator('.ask p').count(), 1);
    }
    await page.click('.way >> text=Show the piece');
  }
  await page.waitForSelector('text=The highlighted piece');
  // A visit to another page does not lose the place in the set.
  await page.click('nav >> text=Statistics');
  await page.click('nav >> text=Training');
  assert.equal(await page.locator('.way >> text=Hint').count(), 1, 'the mix of the day is another set');
  await page.click('.also button');
  assert.equal(await page.locator('text=Hint').count(), 0, 'the hint is still given');
  // A set is about one side: after a correction it is not offered, neither in the game nor on the first page.
  await page.click('nav >> text=Games');
  await page.locator('.game').first().click();
  const goOn = page.locator('text=/^Continue/');
  await page.waitForSelector('.way >> text=/^Continue: position 1 of/');
  await pickSide(page, 'b');
  assert.equal(await goOn.count(), 0);
  await page.click('nav >> text=Games');
  await page.waitForSelector('.game');
  assert.equal(await goOn.count(), 0);
  // The same for a game of other people, and the way back leads to the review.
  await page.locator('.game').first().click();
  await pickSide(page, 'w');
  await page.click('.way >> text=/^Continue: position 1 of/');
  await page.click('text=Show answer');
  await page.click('text=/open the review$/');
  await pickSide(page, 'none');
  await page.click('.way .out');
  await page.waitForSelector('.summary');
  await page.reload();
  await page.waitForSelector('.game');
  assert.equal(await goOn.count(), 0);
  await page.locator('.game').first().click();
  await pickSide(page, 'w');
  // A new set waits over midnight.
  await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('zevok:set:')).forEach((k) => localStorage.removeItem(k)));
  await page.reload();
  await page.locator('.game').first().click();
  await retry(page);
  await page.click('text=Hint');
  const midnight = () => page.clock.setFixedTime(new Date(Date.now() + 86_400_000));
  await midnight();
  await page.reload();
  await page.waitForSelector('text=/, position 1 of/');
  await page.locator('.game').first().click();
  await page.click('.way >> text=/^Continue: position 1 of/');
  await page.waitForSelector('.dots');
  await page.evaluate(() => { window.setItem = Storage.prototype.setItem; Storage.prototype.setItem = () => { throw new Error('full'); }; });
  await page.click('text=Show answer');
  await page.waitForSelector('text=did not save your training progress');
  // The summary promises no return day for what was not saved, and saves it when there is room again.
  for (let n = await page.locator('.dots li').count(); n > 1; n--) {
    await page.click('.train .btn.primary');
    await page.click('text=Show answer');
  }
  await page.click('.train .btn.primary');
  await page.waitForSelector('.outcomes >> text=not saved');
  assert.equal(await page.locator('text=returns tomorrow').count(), 0);
  await page.click('text=Save the results again');
  await page.waitForSelector('.outcomes >> text=not saved');
  // What was refused is still known in this tab: nothing counts as new again, and it can be saved later.
  assert.equal(await page.locator('.right >> text=/new position/').count(), 0);
  await page.click('nav >> text=Training');
  await page.waitForSelector('text=Done for today');
  await page.evaluate(() => (Storage.prototype.setItem = window.setItem));
  await page.click('text=Save the results again');
  await page.waitForSelector('text=Save the results again', { state: 'detached' });
  assert.match(await page.evaluate(() => localStorage.getItem('zevok:progress')), /"level":0/);
}

try {
  // Four at a time: every page starts several engines, and with all at once one can wait too long for its turn.
  const left = [otherTab, rareCases, repetition, hint, whoseGame, closedStorage, silentEngine, answerDuringCheck, undated, example, brokenEngine, importDuringSearch, cancelWhileTheBookLoads];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let next; (next = left.shift()); ) await next();
  }));
  assert.deepEqual(refused.flat(), []);
  console.log('ok');
} finally {
  await browser.close();
  await server.close();
}
