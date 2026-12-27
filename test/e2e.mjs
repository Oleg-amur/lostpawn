// Usage: npm run build && node test/e2e.mjs [screenshot dir]
// Real Stockfish in a headless browser; chess.com is mocked.
import assert from 'node:assert/strict';
import { preview } from 'vite';
import { chromium } from 'playwright';
import { CLUB, OPERA } from './games.ts';

const shots = process.argv[2];
const port = Number(process.env.PORT ?? 4179);
const server = await preview({ preview: { port, strictPort: true } });
const browser = await chromium.launch();
const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1280, height: 860 } });
page.setDefaultTimeout(8000);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
const shot = (name) => shots && page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });

const api = 'https://api.chess.com/pub/player/tester/games';
await page.route('https://api.chess.com/**', (route) => {
  const url = route.request().url();
  if (url === `${api}/archives`) return route.fulfill({ json: { archives: [`${api}/2026/11`, `${api}/2026/12`] } });
  if (url === `${api}/2026/12`) {
    return route.fulfill({
      json: {
        games: [
          {
            url: 'https://www.chess.com/game/live/123456789', pgn: CLUB, end_time: 1766238000, time_control: '600', rules: 'chess',
            white: { username: 'Tester', rating: 812, result: 'resigned' }, black: { username: 'rival', rating: 840, result: 'win' },
          },
        ],
      },
    });
  }
  return route.fulfill({ status: 404, json: {} });
});

const moveOnBoard = async (from, to, flipped = false) => {
  const box = await page.locator('cg-board').boundingBox();
  const at = (sq) => {
    let f = sq.charCodeAt(0) - 97;
    let r = 8 - Number(sq[1]);
    if (flipped) [f, r] = [7 - f, 7 - r];
    return { x: box.x + ((f + 0.5) * box.width) / 8, y: box.y + ((r + 0.5) * box.height) / 8 };
  };
  await page.mouse.click(at(from).x, at(from).y);
  await page.mouse.click(at(to).x, at(to).y);
};

try {
  await page.goto(`http://localhost:${port}/`);
  // Unknown nick explains itself.
  await page.fill('#nick', 'nobody');
  await page.click('text=Show games');
  await page.waitForSelector('text=no such username');
  errors.length = 0; // the 404 above is logged by the browser

  await page.fill('#nick', 'tester');
  await page.click('text=Show games');
  await page.waitForSelector('.game.loss');
  await shot('home');
  let t = Date.now();
  await page.click('.game');
  await page.waitForSelector('.summary', { timeout: 120_000 });
  console.log('club game, 14 plies:', Date.now() - t, 'ms');
  await shot('summary');
  // The opening has its own part, and its moves lead to the board.
  await page.waitForSelector('.theory li');
  assert.match(await page.textContent('.phases'), /^Accuracy by phase\d+Opening\d+$/);
  const start = await page.textContent('.opening');
  console.log('opening:', start);
  assert.match(start, /Book moves up to move \d.*left the book first: 3\.\.\.g6.*The book continues with:3\.\.\..*costliest opening move: [56]\.\w+\. Better: /);
  const slip = page.locator('.opening .link').last();
  const slipName = await slip.textContent();
  await slip.click();
  assert.equal(await page.textContent('.verdict b'), slipName);
  await page.click('[aria-label="To the start"]');

  await page.click('.moves button[data-ply="11"]');
  await page.waitForSelector('.verdict');
  console.log('6.Qe3:', (await page.textContent('.coach')).trim());
  await shot('blunder');
  assert.match(await page.textContent('.verdict'), /Qe3.*(Blunder|Mistake|Miss)/);

  // Explore a side line and come back.
  await page.click('.line button');
  await page.waitForFunction(() => /[+\-M#]?\d/.test(document.querySelector('.score')?.textContent ?? ''));
  await page.waitForTimeout(800);
  await shot('variation');
  await page.click('text=Back to the game');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.getAttribute('.moves button[aria-current="true"]', 'data-ply'), '11');

  // Training: a wrong try, then the answer.
  await page.click('nav >> text=Training');
  await page.waitForSelector('.feedback');
  await shot('train');
  await moveOnBoard('a2', 'a3');
  await page.waitForSelector('.feedback.bad');
  console.log('wrong try:', await page.textContent('.feedback'));
  await shot('train-wrong');
  await page.click('text=Show the answer');
  await page.waitForSelector('.train .btn.primary');
  // The answer comes with lines: click a move or walk with the arrows.
  console.log('answer:', await page.textContent('.feedback'));
  await shot('train-answer');
  const current = () => page.locator('.lines [aria-current]').allTextContents();
  const firstLine = await page.locator('.line').first().locator('button').allTextContents();
  assert.deepEqual(await current(), [firstLine[0]]);
  await page.keyboard.press('ArrowRight');
  assert.deepEqual(await current(), [firstLine[1]]);
  await page.locator('.line').last().locator('button').nth(1).click();
  assert.equal((await current()).length, 1);
  await page.click('.train .btn.primary');

  // Paste a PGN.
  await page.click('nav >> text=Games');
  await page.click('summary');
  await page.fill('#pgn', OPERA);
  t = Date.now();
  await page.click('.paste .btn');
  await page.waitForSelector('.summary', { timeout: 120_000 });
  console.log('opera, 33 plies:', Date.now() - t, 'ms');
  await shot('opera');
  for (const ply of [18, 25, 31]) {
    await page.click(`.moves button[data-ply="${ply}"]`);
    console.log(await page.textContent('.verdict b'), await page.textContent('.coach p'));
  }
  await page.waitForTimeout(300);
  await shot('brilliant');
  const layout = await page.evaluate(() => {
    const box = (q) => document.querySelector(q).getBoundingClientRect();
    const list = box('.moves');
    const now = box('.moves [aria-current="true"]');
    return {
      gap: box('.right').left - box('cg-board').right,
      barDiff: Math.abs(box('.evalbar').height - box('cg-board').height),
      cut: Math.max(list.top - now.top, now.bottom - list.bottom),
      scroll: [document.querySelector('.moves').scrollTop, document.querySelector('.moves').scrollHeight, list.height],
    };
  });
  console.log('layout', JSON.stringify(layout));
  assert.ok(layout.gap > 0, 'board overlaps the panel');
  assert.ok(layout.barDiff < 1, 'eval bar and board differ in height');
  assert.ok(layout.cut <= 0, 'current move is cut off in the list');
  // The prompt for ChatGPT goes to the clipboard.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.click('text=Copy for ChatGPT');
  await page.waitForSelector('.toast');
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /Paul Morphy/);
  // Flip the board, then play a move on it: starts a side line.
  await page.click('[aria-label="Flip the board"]');
  await page.click('[aria-label="To the start"]');
  await page.waitForTimeout(250);
  await moveOnBoard('d2', 'd4', true);
  await page.waitForSelector('text=Your line');
  await page.waitForTimeout(800);
  await shot('flipped');
  const texts = [];
  for (const b of await page.locator('.moves button').all()) texts.push(await b.getAttribute('aria-label'));
  console.log(texts.join(' | '));
  // The search alone sometimes calls 15.Bxd7+ a blunder; the queen sacrifice must stand out.
  assert.doesNotMatch(texts[28], /Blunder|Mistake|Miss|Inaccuracy/);
  assert.match(texts[30], /Brilliant/);

  // Saved reviews survive a reload.
  await page.reload();
  await page.waitForSelector('.game');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('.game');
  await page.waitForSelector('.summary');
  await page.click('text=Go through key moments');
  await page.waitForTimeout(400);
  await shot('mobile');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 0, `page is ${overflow}px too wide on a phone`);
  assert.deepEqual(errors, []);
  console.log('ok');
} catch (e) {
  await shot('failure');
  console.log('page errors:', errors);
  throw e;
} finally {
  await browser.close();
  await server.close();
}
