import { beforeEach, expect, it, vi } from 'vitest';
import { archive, newestGames, refresh } from '../src/archive';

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
