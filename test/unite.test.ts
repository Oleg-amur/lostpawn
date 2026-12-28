import { beforeEach, expect, it } from 'vitest';
import { loadProgress, today } from '../src/progress';
import { packedSets } from '../src/sets';
import { fromPgn } from '../src/sources';
import { getItem, keysOf, removeItem, setItem } from '../src/store';
import type { Review } from '../src/types';
import { adopt } from '../src/unite';

const url = 'https://www.chess.com/game/live/123456789';
const other = `${url}?move=4`;
const review = (id: string) => ({ game: { id, white: 'Me', black: 'You' } }) as unknown as Review;
const set = (key: string, id: string, at: number) => ({ nick: 'Me', key, at, games: [[id, 'w']], session: { puzzles: [`${id}#3`, `${id}#5`], outcomes: ['clean'], returned: [`${id}#3`] } });

beforeEach(() => {
  for (const k of keysOf('')) removeItem(k);
});

it('brings a copy of a game under the name it has here, with its schedule and its sets', () => {
  const day = today();
  setItem('progress', JSON.stringify({ [`${other}#3`]: { level: 2, due: day + 7 }, [`${url}#3`]: { level: 0, due: day - 5 }, [`${url}?move=42#3`]: { level: 1, due: day } }));
  setItem('set:me:one:' + other, JSON.stringify(set(`one:${other}`, other, 5)));
  const found = [review(other)];
  adopt(found, new Map([[url, review(url)]]));
  expect(found[0].game.id).toBe(url);
  // The newer outcome counts; another link that only starts the same is left alone.
  expect(loadProgress()).toEqual({ [`${url}#3`]: { level: 2, due: day + 7 }, [`${url}?move=42#3`]: { level: 1, due: day } });
  expect(packedSets()).toEqual([set(`one:${url}`, url, 5)]);
  expect(getItem('set:me:one:' + other)).toBe('');
});

it('keeps the set used last when both names have one', () => {
  for (const [here, copy, left] of [[7, 5, 7], [5, 7, 7]]) {
    setItem('set:me:game:' + url, JSON.stringify(set(`game:${url}`, url, here)));
    setItem('set:me:game:' + other, JSON.stringify(set(`game:${other}`, other, copy)));
    adopt([review(other)], new Map());
    expect(packedSets()).toEqual([set(`game:${url}`, url, left)]);
  }
});

it('knows a pasted game by its older name', () => {
  const game = fromPgn('[White "A"]\n[Black "B"]\n[Date "2026.12.01"]\n[Result "1-0"]\n\n1. e4 e5 1-0');
  const old = { game: { ...game, id: 'pgn:e4 e5:A:B' } } as Review;
  const found = [{ game }] as Review[];
  adopt(found, new Map([[old.game.id, old]]));
  expect(found[0].game.id).toBe(old.game.id);
});
