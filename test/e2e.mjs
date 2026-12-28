// Usage: npm run build && node test/e2e.mjs [screenshot dir]
// Real Stockfish in a headless browser; chess.com is mocked.
import assert from 'node:assert/strict';
import { preview } from 'vite';
import { chromium } from 'playwright';
import { CLUB, OPERA } from './games.ts';
import { offline } from './offline.mjs';

const shots = process.argv[2];
const port = Number(process.env.PORT ?? 4179);
const server = await preview({ preview: { port, strictPort: true } });
const browser = await chromium.launch();
const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1280, height: 860 } });
const refused = await offline(page.context());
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
  assert.ok((await page.locator('.moments button').count()) > 0);
  // Details are folded; once opened they stay open.
  assert.equal(await page.locator('.phases').isVisible(), false);
  await page.click('.summary .fold summary');
  // The opening has its own part, and its moves lead to the board.
  await page.waitForSelector('.theory li');
  assert.match(await page.textContent('.phases'), /^Accuracy by phaseOpening\d+\d+$/);
  const start = await page.textContent('.opening');
  console.log('opening:', start);
  assert.match(start, /Book moves up to move \d.*left the book first: 3\.\.\.g6.*The book continues with:3\.\.\..*costliest opening move: [56]\.\w+\. Better: /);
  const slip = page.locator('.opening .link').last();
  const slipName = await slip.textContent();
  await slip.click();
  assert.equal(await page.textContent('.verdict b'), slipName);
  await page.click('.moves button[data-ply="11"]');
  await page.waitForSelector('.verdict');
  console.log('6.Qe3:', (await page.textContent('.coach')).trim());
  await shot('blunder');
  assert.match(await page.textContent('.verdict'), /Qe3.*(Blunder|Mistake|Miss)/);

  // Both lines play on the board while the text stays, and the way back leads to the same move.
  const at = () => page.locator('.coach [aria-current="true"]').getAttribute('data-at');
  const here = () => page.getAttribute('.moves button[aria-current="true"]', 'data-ply');
  await page.click('.play:has-text("Better")');
  await page.waitForSelector('[data-at="better 1"][aria-current="true"]');
  assert.match(await page.textContent('.verdict'), /Qe3/);
  // Back stops at the position both lines start from, with the comparison still open.
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.locator('.undo').isVisible(), true);
  assert.equal(await page.locator('.coach [aria-current="true"]').count(), 0);
  await page.keyboard.press('ArrowRight');
  assert.equal(await at(), 'better 1');
  await page.click('.undo');
  assert.equal(await here(), '11');
  assert.equal(await page.locator('.undo').isVisible(), false);
  await page.locator('.line [data-at="played 1"]').click();
  assert.equal(await at(), 'played 1');
  await shot('variation');
  // Turning the board leaves the line where it is.
  const row = () => page.locator('.moves [aria-current="true"]').count();
  await page.click('[aria-label="Flip the board"]');
  assert.deepEqual([await at(), await page.locator('.undo').isVisible(), await row()], ['played 1', true, 0]);
  await page.click('[aria-label="Flip the board"]');
  await page.click('.undo');
  assert.equal(await page.locator('.coach [aria-current="true"]').count(), 0);
  // An own move from inside a line starts a side line; leaving it returns to the move as well.
  await page.locator('.line [data-at="better 1"]').click();
  await moveOnBoard('a7', 'a6');
  await page.waitForSelector('text=Your line');
  // The move gets a grade of its own, on the board as well.
  await page.waitForSelector('.coach .verdict .badge', { timeout: 60_000 });
  assert.match(await page.textContent('.coach .verdict'), /\.a6|\.\.\.a6/);
  assert.ok(await page.locator('.cg-custom-svgs circle').count());
  assert.ok(await page.locator('.line.mine button').count());
  await page.click('text=Back to the game');
  assert.equal(await here(), '11');

  // Training: every tried move is kept with where it leads.
  await page.click('nav >> text=Training');
  await page.waitForSelector('.feedback');
  // The rival's move is played out before the board opens.
  await page.waitForTimeout(700);
  await shot('train');
  const tries = () => page.locator('.try').evaluateAll((els) => els.map((x) => x.dataset.uci));
  const current = () => page.locator('.try [aria-current]').getAttribute('data-at');
  await moveOnBoard('a2', 'a3');
  await page.waitForSelector('.feedback.bad');
  console.log('wrong try:', await page.textContent('.feedback'), await page.textContent('.try'));
  await shot('train-wrong');
  assert.deepEqual(await tries(), ['a2a3']);
  assert.doesNotMatch(await page.textContent('.tries'), /engine’s choice/);
  // The board is back at once: the arrow walks the refutation, another move can be made.
  await page.keyboard.press('ArrowRight');
  assert.equal(await current(), 'a2a3 1');
  // On a narrow phone the way back takes the place of the hint, and both buttons fit in every language.
  const size = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 568 });
  for (const code of ['uk', 'ru', 'en']) {
    await page.selectOption('.lang', code);
    await page.locator('.try .line button').first().click();
    assert.equal(await page.locator('.way .btn >> visible=true').count(), 2);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    assert.ok(await page.locator('.way').evaluate((b) => [...b.children].every((x) => x.hidden || (x.scrollWidth <= x.clientWidth && x.getBoundingClientRect().right <= 320))), code);
  }
  await page.setViewportSize({ width: 568, height: 320 });
  await page.locator('.try .line button').first().click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 568);
  await page.setViewportSize(size);
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.locator('.try [aria-current]').count(), 0);
  await moveOnBoard('g2', 'g4');
  await page.waitForSelector('text=That is the move from the game');
  await page.click('text=Show answer');
  await page.waitForSelector('text=The answer is');
  const [best] = await tries();
  assert.equal(await current(), `${best} 1`);
  assert.equal((await tries()).length, 3);
  await page.locator('.try').last().locator('.line [data-at]').last().click();
  assert.match(await current(), / [2-9]$/);
  // The puzzle stays open for more moves after the answer.
  await page.click('text=Try another move');
  await moveOnBoard('h2', 'h3');
  await page.waitForSelector('.try[data-uci="h2h3"]');
  await page.click('text=Other strong moves');
  await page.waitForSelector('text=/more strong moves? below|no other strong moves/');
  console.log('tries:', (await page.locator('.try').allTextContents()).join('\n  '));
  await shot('train-answer');
  // The end of the session says how it went and what comes next.
  for (let i = 0; i < 6 && !(await page.locator('.train.over').count()); i++) {
    if (await page.locator('text=Show answer').count()) await page.click('text=Show answer');
    await page.click('.train .btn.primary');
  }
  await page.waitForSelector('text=/^On your own: 0 of \\d$/');
  await page.click('nav >> text=Training');
  await page.waitForSelector('text=Done for today');

  // Paste a PGN.
  await page.click('nav >> text=Games');
  await page.click('summary');
  await page.fill('#pgn', OPERA);
  t = Date.now();
  await page.click('.paste .btn');
  await page.click('.who >> text=Paul Morphy (White)');
  await page.waitForSelector('.summary', { timeout: 120_000 });
  console.log('opera, 33 plies:', Date.now() - t, 'ms');
  await shot('opera');
  // The report comes first, the list of moves with the first of them.
  await page.keyboard.press('ArrowRight');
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
  // The game can be copied in several forms.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const copied = async (name) => {
    await page.click('.menu summary');
    if (name === 'PGN') await shot('copy-menu');
    await page.click(`.menu button:has-text("${name}") >> nth=0`);
    assert.equal(await page.getAttribute('.menu', 'open'), null);
    return page.evaluate(() => navigator.clipboard.readText());
  };
  assert.equal(await copied('PGN'), OPERA);
  assert.match(await copied('PGN with the review'), /16\. Qb8\+ \$3 \{ \[%eval #1\] Brilliant/);
  assert.match(await copied('Moves only'), /^1\. e4 e5 .* 17\. Rd8# 1-0$/);
  assert.match(await copied('FEN'), /^1Q2kb1r\/p2n1ppp\/4q3\//);
  assert.match(await copied('For an AI chat'), /Paul Morphy/);
  await page.click('.menu summary');
  await page.mouse.click(5, 400);
  assert.equal(await page.getAttribute('.menu', 'open'), null);

  // The graph stays where it is, in view, while the moves are paged through.
  await page.setViewportSize({ width: 1280, height: 720 });
  const places = new Set();
  await page.keyboard.press('Home');
  assert.ok(await page.evaluate(() => document.querySelector('.graphbox').getBoundingClientRect().bottom < innerHeight));
  for (const key of [...Array(9).fill('ArrowRight'), 'End']) {
    await page.keyboard.press(key);
    places.add(await page.evaluate(() => {
      const box = document.querySelector('.graphbox').getBoundingClientRect();
      const right = document.querySelector('.right').getBoundingClientRect().bottom - document.querySelector('.left').getBoundingClientRect().bottom;
      return `${box.top} ${box.bottom < innerHeight} ${right < 1} ${scrollY}`;
    }));
  }
  console.log('graph:', [...places]);
  assert.equal(places.size, 1);
  assert.match([...places][0], /true true 0$/);
  await page.keyboard.press('Home');
  await shot('summary-720');
  await page.setViewportSize({ width: 1280, height: 860 });
  // Flip the board, then play a move on it: starts a side line.
  await page.click('[aria-label="Flip the board"]');
  await page.click('[aria-label="To the start"]');
  await page.waitForTimeout(250);
  // Arrows drawn with the right button: a knight's move turns a corner, already on the way there, whatever stands on the square.
  const box = await page.locator('cg-board').boundingBox();
  const over = (square) => page.mouse.move(box.x + (7.5 - (square.charCodeAt(0) - 97)) * (box.width / 8), box.y + (Number(square[1]) - 0.5) * (box.height / 8));
  const arrows = () => page.evaluate(() => ['path', 'line'].map((tag) => document.querySelectorAll(`.cg-shapes g > ${tag}`).length));
  for (const [from, to, ...seen] of [['d3', 'e5', 1, 0], ['a2', 'a4', 1, 1], ['d3', 'e5', 0, 1]]) {
    await over(from);
    await page.mouse.down({ button: 'right' });
    await over(to);
    await page.waitForTimeout(100);
    if (to === 'e5' && seen[0]) assert.deepEqual(await arrows(), seen);
    await page.mouse.up({ button: 'right' });
    await page.waitForTimeout(100);
    assert.deepEqual(await arrows(), seen);
  }
  await shot('arrows');
  await moveOnBoard('d2', 'd4', true);
  await page.waitForSelector('.coach .verdict .badge', { timeout: 60_000 });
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
  await page.click('text=Go through key moments >> visible=true');
  await page.waitForTimeout(400);
  await shot('mobile');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 0, `page is ${overflow}px too wide on a phone`);
  // On its side the phone shows the whole board with the text next to it.
  for (const [width, height] of [[844, 390], [568, 320]]) {
    await page.setViewportSize({ width, height });
    await page.click('.logo');
    await page.click('.game');
    await page.click('text=Go through key moments >> visible=true');
    for (const [where, text] of [['review', '.play'], ['training', '.feedback']]) {
      if (where === 'training') {
        await page.click('nav >> text=Training');
        if (await page.locator('.over').count()) await page.click('text=Train anyway');
      }
      await page.waitForTimeout(400);
      const [board, words] = [await page.locator('.board').boundingBox(), await page.locator(text).first().boundingBox()];
      await shot(`side-${where}-${width}`);
      assert.ok(await page.locator('.stage cg-board piece').evaluateAll((men) => men.length > 2 && men.every((x) => x.getBoundingClientRect().width > 10)), 'every piece is seen');
      assert.ok(board.height > height * 0.65 && board.y >= 0 && board.y + board.height <= height, `${where} board ${JSON.stringify(board)} at ${width}x${height}`);
      assert.ok(words.x >= board.x + board.width && words.y + words.height <= height, `${where} text is beside the board`);
    }
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(refused, []);
  console.log('ok');
} catch (e) {
  await shot('failure');
  console.log('page errors:', errors);
  throw e;
} finally {
  await browser.close();
  await server.close();
}
