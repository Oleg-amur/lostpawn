import { beforeEach, expect, it, vi } from 'vitest';
import { adopt, archive, newestGames, refresh } from '../src/archive';
import type { Review } from '../src/types';

const API = 'https://api.chess.com/pub/player';
let answers: Record<string, () => Promise<unknown>>;
let asked: string[];

beforeEach(() => {
  asked = [];
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url.slice(API.length + 1));
    return { ok: true, status: 200, json: await answers[url.slice(API.length + 1)]().then((x) => () => x) };
  });
});

const months = (nick: string, ...list: string[]) => async () => ({ archives: list.map((m) => `${API}/${nick}/games/${m}`) });
const none = async () => ({ games: [] });

it('ignores a slow answer about a player who is no longer wanted', async () => {
  let release = () => {};
  const slow = new Promise<void>((r) => (release = r));
  answers = {
    'first/games/archives': () => slow.then(months('first', '2026/12')),
    'second/games/archives': months('second', '2026/12'),
    'first/games/2026/12': none,
    'second/games/2026/12': none,
  };
  const first = refresh('First');
  expect(await refresh('second')).toBe(true);
  release();
  expect(await first).toBe(false);
  expect(archive?.nick).toBe('second');
});

it('does not search months before the chosen period', async () => {
  answers = {
    'third/games/archives': months('third', '2020/01', '2026/11', '2026/12'),
    'third/games/2026/12': none,
    'third/games/2026/11': none,
  };
  await refresh('third');
  expect(await newestGames(() => true, 20, new Date('2026-11-20'))).toEqual([]);
  expect(asked.at(-1)).toBe('third/games/2026/11');
});

it('returns nothing when the player changes during the search', async () => {
  let release = () => {};
  const slow = new Promise<void>((r) => (release = r));
  answers = {
    'alice/games/archives': months('alice', '2026/11', '2026/12'),
    'alice/games/2026/12': none,
    'alice/games/2026/11': () => slow.then(none),
    'bob/games/archives': months('bob', '2026/12'),
    'bob/games/2026/12': async () => ({ games: [{ url: 'u', pgn: '1. e4', end_time: 1, rules: 'chess', time_control: '600', white: { result: 'win' }, black: {} }] }),
  };
  await refresh('alice');
  const search = newestGames(() => true, 5, null);
  await refresh('bob');
  release();
  expect(archive?.games).toHaveLength(1);
  expect(await search).toEqual([]);
});

it('calls a game by the name of its review, also one saved under another address', async () => {
  const url = 'https://www.chess.com/game/live/123456789';
  answers = {
    'carol/games/archives': months('carol', '2026/12'),
    'carol/games/2026/12': async () => ({ games: [{ url, pgn: '1. e4', end_time: 1, rules: 'chess', time_control: '600', white: { result: 'win' }, black: {} }] }),
  };
  await refresh('carol');
  const ids = () => archive!.games.map((g) => g.id);
  expect(ids()).toEqual([url]);
  const saved = (...names: string[]) => new Map(names.map((id) => [id, { game: { id } } as Review]));
  adopt(saved(`${url}?move=4`));
  expect(ids()).toEqual([`${url}?move=4`]);
  await refresh('carol');
  expect(ids()).toEqual([`${url}?move=4`]);
  // Two reviews of one game: one stays.
  const both = saved(`${url}?move=4`, url);
  adopt(both);
  expect([[...both.keys()], ids()]).toEqual([[url], [url]]);
});
