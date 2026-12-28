// Usage: npm run build && node test/e2e-stats.mjs [screenshot dir]
// Filter, saved game list, batch review and statistics. Real Stockfish, mocked chess.com.
import assert from 'node:assert/strict';
import { preview } from 'vite';
import { chromium } from 'playwright';
import { CLUB, OPERA } from './games.ts';
import { offline } from './offline.mjs';

const shots = process.argv[2];
const port = Number(process.env.PORT ?? 4189);
const server = await preview({ preview: { port, strictPort: true } });
const browser = await chromium.launch();
const page = await (await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 860 } })).newPage();
const refused = await offline(page.context());
page.setDefaultTimeout(8000);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
const shot = (name) => shots && page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });

const api = 'https://api.chess.com/pub/player/tester/games';
const game = (n, day, pgn, time_control, won, why = 'resigned') => ({
  url: `https://www.chess.com/game/live/${100000000 + n}`, pgn, end_time: Date.UTC(2026, 11, day) / 1000, time_control, rules: 'chess',
  white: { username: 'Tester', rating: 812, result: won ? 'win' : why }, black: { username: `rival${n}`, rating: 840, result: won ? 'checkmated' : 'win' },
});
// The periods count back from now, so now has to stand still.
await page.clock.setFixedTime(new Date('2026-12-27T12:00:00Z'));
const requests = [];
await page.context().route('https://api.chess.com/**', (route) => {
  if (route.request().url().includes('/nobody/')) return route.fulfill({ status: 404, json: {} });
  const path = route.request().url().slice(api.length + 1);
  requests.push(path);
  if (path === 'archives') return route.fulfill({ json: { archives: [`${api}/2025/10`, `${api}/2026/11`, `${api}/2026/12`] } });
  const games = path === '2026/12'
    ? [game(1, 1, CLUB, '600', false), game(2, 5, OPERA, '180+2', true), game(3, 9, CLUB, '600', false)]
    : path === '2026/11'
      ? [game(4, -10, OPERA, '600', true), game(5, -12, CLUB, '60', false, 'timeout')]
      : [game(6, -400, CLUB, '600', false, 'timeout')];
  return route.fulfill({ json: { games } });
});

try {
  await page.goto(`http://localhost:${port}/`);
  await page.fill('#nick', 'tester');
  await page.click('text=Show games');
  await page.waitForSelector('.game');
  assert.equal(await page.locator('.game').count(), 3);
  await page.click('.filter >> text=Rapid');
  assert.equal(await page.locator('.game').count(), 2);
  await shot('home-filter');

  // The list and the filter are there after a reload, without asking chess.com.
  requests.length = 0;
  await page.reload();
  await page.waitForSelector('.game');
  assert.equal(await page.locator('.game').count(), 2);
  assert.deepEqual(requests, []);

  // Three rapid games exist, one of them in the older month: the batch finds it.
  await page.click('nav >> text=Statistics');
  // The statistics have a choice of their own.
  await page.click('.filter >> text=Rapid');
  // Results need no engine. 90 days reach into November but not into last year.
  const row = (ending) => page.locator(`[data-ending="${ending}"] td`).allTextContents();
  const lastRequest = () => requests.at(-1);
  await page.waitForFunction(() => document.querySelector('.key b')?.textContent === '1');
  assert.deepEqual(await row('resignation'), ['Resignation', '–', '–', '2']);
  assert.deepEqual(await row('checkmate'), ['Checkmate', '1', '–', '–']);
  assert.equal(lastRequest(), '2026/11');
  await page.click('.batch .btn');
  await page.waitForSelector('.running:not([hidden])');
  await shot('stats-running');
  await page.waitForFunction(() => document.body.textContent.includes('Based on reviewed games: 3 of 3'), null, { timeout: 60_000 });
  await page.waitForSelector('.running', { state: 'hidden' });
  await page.click('.filter >> text=All');
  await page.click('.batch .btn');
  await page.waitForFunction(() => document.body.textContent.includes('Based on reviewed games: 5 of 5'), null, { timeout: 60_000 });
  await page.waitForSelector('.running', { state: 'hidden' });
  assert.ok((await page.locator('.brilliants button').count()) >= 2, 'brilliant moves are listed');
  assert.deepEqual(await row('time'), ['Time ran out', '–', '–', '1']);
  // A longer period fetches the missing month by itself; a short one hides older games.
  await page.selectOption('.filters select', 'all');
  await page.waitForFunction(() => document.querySelector('[data-ending="time"]')?.textContent.endsWith('2'));
  assert.equal(lastRequest(), '2025/10');
  await shot('stats-all');
  await page.selectOption('.filters select', 'month');
  await page.waitForSelector('text=Based on reviewed games: 3 of 3');
  await page.selectOption('.filters select', 'quarter');
  await page.waitForSelector('text=Based on reviewed games: 5 of 5');
  await page.hover('.plot', { position: { x: 200, y: 60 } });
  await page.waitForSelector('.tip:not([hidden])');
  await shot('stats');
  // A finger puts the game under the chart instead of opening it.
  await page.locator('.plot').evaluate((el) => el.dispatchEvent(new PointerEvent('click', { pointerType: 'touch', clientX: 400, clientY: 300, bubbles: true })));
  await page.waitForSelector('.chosen >> text=Open the game');
  const openings = await page.locator('.openings tbody tr').allTextContents();
  console.log(openings.join(' | '));
  assert.ok(openings.length && openings.every((x) => /%[+-]?\d+\.\d$/.test(x)), 'openings end with the evaluation after them');

  await page.click('.brilliants button');
  await page.waitForSelector('text=Brilliant');
  // Whether a mistake was made in a game already lost, and so is not trained, depends on the engine: here none was.
  await page.evaluate(() => new Promise((done) => {
    const open = indexedDB.open('zevok');
    open.onsuccess = () => {
      const store = open.result.transaction('reviews', 'readwrite').objectStore('reviews');
      store.getAll().onsuccess = (e) => {
        for (const r of e.target.result) {
          for (const m of r.moves) if (m.color === 'w' && m.before.type === 'cp' && m.before.v < 0) m.before.v = 0;
          store.put(r);
        }
        store.transaction.oncomplete = done;
      };
    };
  }));
  await page.reload();
  await page.click('nav >> text=Statistics');
  await page.click('text=All kinds of mistakes');
  // The chosen kind is what to work on, and it stays that even when it no longer happens.
  const seen = await page.locator('.bars button.bar span:first-child').allTextContents();
  await page.click('button.bar');
  assert.ok((await page.textContent('.focus .insight')).includes(seen[0].toLowerCase()));
  const [kind] = Object.entries({ allowedMate: 'Allowed mate', missedFork: 'Missed a double attack', forked: 'Walked into a double attack' }).find(([, name]) => !seen.includes(name));
  await page.evaluate((k) => localStorage.setItem('zevok:target', k), kind);
  await page.reload();
  await page.click('nav >> text=Statistics');
  await page.waitForSelector('text=/^Working on: .* Not once in 5 games/');
  await page.click('.focus p:has-text("Most frequent now") button');
  await page.waitForSelector('text=/^To train first: /');
  // A set that was begun is offered again where it was opened and on the first page, with its hint.
  await page.click('nav >> text=Statistics');
  await page.click('text=/^Practice [0-9] position/');
  await page.click('text=Hint');
  await page.click('nav >> text=Statistics');
  await page.click('text=/^Continue: position 1 of/');
  await page.waitForSelector('.feedback');
  assert.equal(await page.locator('text=Hint').count(), 0);
  await page.click('nav >> text=Games');
  // It stands beside today's mix and does not take its place.
  await page.waitForSelector('text=/^Today: /');
  await page.waitForSelector('text=/^Continue: .*, position 1 of/');
  // Another set does not push it out, and neither does a reload.
  await page.locator('.game').first().click();
  while (!(await page.locator('.coach >> text=Retry mistakes').count())) await page.keyboard.press('ArrowDown');
  await page.click('.coach >> text=Retry mistakes');
  await page.click('text=Hint');
  await page.click('nav >> text=Games');
  await page.click('text=Also unfinished: 2');
  assert.equal(await page.locator('.today .also button').count(), 2);
  await page.reload();
  await page.click('nav >> text=Statistics');
  await page.click('text=/^Continue: position 1 of/');
  await page.waitForSelector('.feedback');
  assert.equal(await page.locator('text=Hint').count(), 0);
  // Other games are another set.
  await page.click('nav >> text=Statistics');
  await page.locator('.filter button', { hasText: 'Rapid' }).click();
  await page.waitForSelector('.tiles');
  assert.equal(await page.locator('text=/^Continue: position/').count(), 0);
  await page.locator('.filter button', { hasText: 'All' }).click();
  await page.waitForSelector('text=/^Continue: position 1 of/');
  // Two tabs keep their sets apart, and each sees what the other began.
  const tab = await page.context().newPage();
  tab.setDefaultTimeout(8000);
  await tab.goto(`http://localhost:${port}/`);
  await tab.waitForSelector('.game');
  const stored = () => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('zevok:set:')).sort());
  const before = await stored();
  await tab.click('nav >> text=Statistics');
  // Which games hold the chosen mistake depends on the engine.
  let mode;
  for (mode of ['Rapid', 'Blitz', 'Bullet']) {
    await tab.locator('.filter button', { hasText: mode }).click();
    await tab.waitForSelector('.tiles');
    if (await tab.locator('text=/^Practice [0-9] position/').count()) break;
  }
  await tab.click('text=/^Practice [0-9] position/');
  await tab.click('text=Hint');
  const both = await stored();
  assert.equal(both.length, before.length + 1, both.join());
  // This tab knows it as well.
  await page.locator('.filter button', { hasText: mode }).click();
  await page.click('text=/^Continue: position 1 of/');
  await page.click('text=Show answer');
  assert.deepEqual(await stored(), both);
  // The other tab stands at the same position: it follows instead of answering from behind.
  await tab.waitForSelector('text=/^The answer is/');
  const size = await tab.locator('.dots li').count();
  console.log('positions in the shared set:', size);
  // The way back from a review leads to where the set stands now, not to where it was left.
  await tab.click('text=/open the review$/');
  await page.click('.train .btn.primary >> visible=true');
  await tab.click('.return');
  // How many there are depends on the engine; when that was the last one, the other tab has nothing to go on with.
  if (size > 1) {
    await tab.waitForSelector('.dots li.missed');
    await tab.waitForSelector('.search >> text=Show answer');
  } else await tab.waitForSelector('.toast >> text=finished in another tab');
  await page.click('nav >> text=Statistics');
  await page.locator('.filter button', { hasText: 'All' }).click();
  await tab.close();
  // Sets saved the way an earlier version did, all in one entry, get their own.
  const kept = await stored();
  await page.evaluate(() => {
    const keys = Object.keys(localStorage).filter((k) => k.startsWith('zevok:set:'));
    localStorage.setItem('zevok:sets', JSON.stringify(keys.map((k) => ({ ...JSON.parse(localStorage.getItem(k)), at: undefined }))));
    for (const k of keys) localStorage.removeItem(k);
  });
  await page.reload();
  await page.waitForSelector('.also');
  assert.deepEqual(await stored(), kept);
  assert.equal(await page.evaluate(() => localStorage.getItem('zevok:sets')), null);
  await page.click('nav >> text=Games');
  await page.waitForSelector('.game .badge');
  await shot('home-reviewed');

  // The list is where it was left, by the menu and by the browser's Back button; Back also walks through the screens.
  await page.setViewportSize({ width: 390, height: 500 });
  const y = () => page.evaluate(() => Math.round(scrollY));
  await page.locator('.game').last().scrollIntoViewIfNeeded();
  const left = await y();
  assert.ok(left > 100, `the list scrolls: ${left}`);
  const reviewed = page.locator('.game:has(.acc:text("%"))').last();
  await reviewed.click();
  await page.waitForSelector('.summary');
  await page.goBack();
  await page.waitForSelector('.game');
  const back = await y();
  await page.goForward();
  await page.waitForSelector('.summary');
  await page.click('nav >> text=Games');
  await page.waitForSelector('.game');
  assert.deepEqual([back > 100, await y()], [true, back]);
  await page.click('nav >> text=Games');
  assert.equal(await y(), 0);
  await page.setViewportSize({ width: 1280, height: 860 });

  // A review saved under another address of its game moves to the one address with its puzzles, and its link opens it without the network.
  await page.click('.filter >> text=All');
  const rows = await page.locator('.game').count();
  const trained = () => page.evaluate(() => Object.entries(localStorage).filter(([k]) => /^zevok:(progress|set:)/.test(k)).map(([k, v]) => [k, k.includes(':set:') ? JSON.parse(v).session : Object.entries(JSON.parse(v)).sort()]).sort());
  const history = await trained();
  const link = await page.evaluate(() => new Promise((done) => {
    const open = indexedDB.open('zevok');
    open.onsuccess = () => {
      const store = open.result.transaction('reviews', 'readwrite').objectStore('reviews');
      store.getAll().onsuccess = (e) => {
        // The newest one: its mistakes were trained. A pasted copy may lack the time control as well.
        const review = e.target.result.find((r) => localStorage.getItem('zevok:progress').includes(r.game.id));
        const { id } = review.game;
        store.delete(id);
        review.game.id = `${id}?move=4`;
        delete review.game.timeControl;
        for (const [k, v] of Object.entries(localStorage)) {
          if (!v.includes(id)) continue;
          localStorage.removeItem(k);
          localStorage.setItem(k.replace(id, review.game.id), v.replaceAll(id, review.game.id));
        }
        store.put(review).onsuccess = () => done(id);
      };
    };
  }));
  await page.reload();
  await page.waitForSelector('.game');
  assert.equal(await page.locator('.game').count(), rows);
  assert.equal(await page.locator('.game .acc:text("%")').count(), 5);
  assert.deepEqual(await trained(), history);
  // A file with another copy of that game changes neither.
  const copy = await page.evaluate(() => new Promise((done) => {
    const open = indexedDB.open('zevok');
    open.onsuccess = () => {
      open.result.transaction('reviews').objectStore('reviews').getAll().onsuccess = (e) => done(JSON.stringify({ app: 'lostpawn', version: 1, reviews: e.target.result }));
    };
  }));
  await page.locator('input[type=file]').setInputFiles({ name: 'copy.json', mimeType: 'application/json', buffer: Buffer.from(copy.replaceAll(`"id":"${link}"`, `"id":"${link}?move=7"`)) });
  await page.waitForSelector('.toast');
  assert.equal(await page.locator('.game').count(), rows);
  assert.deepEqual(await trained(), history);
  await page.click('nav >> text=Statistics');
  await page.waitForSelector('text=Based on reviewed games: 5 of 5');
  // Its time control is known from the list.
  await page.locator('.filter button', { hasText: 'Rapid' }).click();
  await page.waitForSelector('text=Based on reviewed games: 3 of 3');
  await page.click('nav >> text=Games');
  assert.equal(await page.locator('.game').count(), rows, 'the choice in the statistics is not that of the list');
  await page.locator('.paste summary').first().click();
  await page.fill('#pgn', link.replace('/game/', '/analysis/game/'));
  await page.fill('#nick', '');
  requests.length = 0;
  await page.click('.paste >> text=Review');
  await page.waitForSelector('.summary');
  assert.deepEqual(requests, []);

  // Every language draws every screen, and the choice survives a reload.
  for (const [code, word] of [['uk', 'Статистика'], ['ru', 'Точность'], ['en', 'Accuracy']]) {
    await page.selectOption('.lang', code);
    await page.click('nav button >> nth=2');
    await page.waitForSelector(`text=${word}`);
    await shot(`stats-${code}`);
  }
  await page.selectOption('.lang', 'uk');
  await page.reload();
  await page.waitForSelector('nav >> text=Партії');
  await page.selectOption('.lang', 'en');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('nav >> text=Statistics');
  await page.waitForSelector('.tiles');
  assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, 'too wide on a phone');
  await shot('stats-mobile');
  // A name that is not found is said under the field, not below the list, and the list stays.
  await page.click('nav >> text=Games');
  await page.fill('#nick', 'nobody');
  await page.press('#nick', 'Enter');
  await page.waitForSelector('.found.error');
  const said = await page.evaluate(() => document.querySelector('.found').getBoundingClientRect().top - document.querySelector('#nick').getBoundingClientRect().bottom);
  assert.ok(said >= 0 && said < 40, `the error is ${said}px under the field`);
  assert.ok(await page.locator('.game').count());
  errors.length = 0; // the browser logs the 404
  // After switching to another player nothing of the first one is left, in training as in statistics.
  await page.evaluate(() => localStorage.setItem('zevok:nick', 'someone'));
  await page.reload();
  await page.waitForSelector('.home');
  await page.click('nav button >> nth=1');
  await page.waitForSelector('.empty');
  assert.deepEqual(errors, []);
  assert.deepEqual(refused, []);
  console.log('ok');
} catch (e) {
  await shot('failure-stats');
  console.log('on the screen:', (await page.innerText('body')).slice(0, 900));
  console.log('page errors:', errors);
  throw e;
} finally {
  await browser.close();
  await server.close();
}
