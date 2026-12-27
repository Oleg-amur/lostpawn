// Usage: npm run build && node test/e2e-stats.mjs [screenshot dir]
// Filter, saved game list, batch review and statistics. Real Stockfish, mocked chess.com.
import assert from 'node:assert/strict';
import { preview } from 'vite';
import { chromium } from 'playwright';
import { CLUB, OPERA } from './games.ts';

const shots = process.argv[2];
const port = Number(process.env.PORT ?? 4189);
const server = await preview({ preview: { port, strictPort: true } });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
page.setDefaultTimeout(8000);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
const shot = (name) => shots && page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });

const api = 'https://api.chess.com/pub/player/tester/games';
const game = (n, day, pgn, time_control, won) => ({
  url: `https://www.chess.com/game/live/${100000000 + n}`, pgn, end_time: Date.UTC(2026, 11, day) / 1000, time_control, rules: 'chess',
  white: { username: 'Tester', rating: 812, result: won ? 'win' : 'resigned' }, black: { username: `rival${n}`, rating: 840, result: won ? 'checkmated' : 'win' },
});
const requests = [];
await page.route('https://api.chess.com/**', (route) => {
  const path = route.request().url().slice(api.length + 1);
  requests.push(path);
  if (path === 'archives') return route.fulfill({ json: { archives: [`${api}/2026/11`, `${api}/2026/12`] } });
  const games = path === '2026/12'
    ? [game(1, 1, CLUB, '600', false), game(2, 5, OPERA, '180+2', true), game(3, 9, CLUB, '600', false)]
    : [game(4, -10, OPERA, '600', true), game(5, -12, CLUB, '60', false)];
  return route.fulfill({ json: { games } });
});

try {
  await page.goto(`http://localhost:${port}/`);
  await page.fill('#nick', 'tester');
  await page.click('text=Показать партии');
  await page.waitForSelector('.game');
  assert.equal(await page.locator('.game').count(), 3);
  await page.click('.filter >> text=Рапид');
  assert.equal(await page.locator('.game').count(), 2);
  await shot('home-filter');

  // The list and the filter are there after a reload, without asking chess.com.
  requests.length = 0;
  await page.reload();
  await page.waitForSelector('.game');
  assert.equal(await page.locator('.game').count(), 2);
  assert.deepEqual(requests, []);

  // Three rapid games exist, one of them in the older month: the batch finds it.
  await page.click('nav >> text=Статистика');
  await page.click('text=Начать');
  await page.waitForSelector('.running:not([hidden])');
  await shot('stats-running');
  await page.waitForFunction(() => document.querySelector('.tiles b')?.textContent === '3', null, { timeout: 60_000 });
  await page.waitForSelector('.running', { state: 'hidden' });
  await page.click('.filter >> text=Все');
  await page.click('text=Начать');
  await page.waitForFunction(() => document.querySelector('.tiles b')?.textContent === '5', null, { timeout: 60_000 });
  await page.waitForSelector('.running', { state: 'hidden' });
  assert.ok((await page.locator('.brilliants button').count()) >= 2, 'brilliant moves are listed');
  await page.hover('.plot', { position: { x: 200, y: 60 } });
  await page.waitForSelector('.tip:not([hidden])');
  await shot('stats');

  await page.click('.brilliants button');
  await page.waitForSelector('text=Блестящий');
  await page.click('nav >> text=Статистика');
  await page.click('button.bar');
  await page.waitForSelector('.feedback, .empty');
  await page.click('nav >> text=Партии');
  await page.waitForSelector('.game .badge');
  await shot('home-reviewed');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('nav >> text=Статистика');
  await page.waitForSelector('.tiles');
  assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, 'too wide on a phone');
  await shot('stats-mobile');
  assert.deepEqual(errors, []);
  console.log('ok');
} catch (e) {
  await shot('failure-stats');
  console.log('page errors:', errors);
  throw e;
} finally {
  await browser.close();
  await server.close();
}
