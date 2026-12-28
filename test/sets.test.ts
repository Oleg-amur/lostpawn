import { beforeEach, expect, it } from 'vitest';
import { addSets, keepSet, loadSets, newSet, openSet, packedSets } from '../src/sets';
import { keysOf, removeItem, setItem } from '../src/store';
import type { Review } from '../src/types';
import type { Puzzle } from '../src/view-train';

const move = (ply: number) => ({ ply, color: 'w', san: 'a3', cls: 'blunder' });
const review = (id: string) => ({ game: { id, white: 'Me', black: 'You' }, side: 'w', moves: [move(1), move(2), move(3)] }) as unknown as Review;
const reviews = new Map(['a', 'b'].map((id) => [id, review(id)]));

/** A set with one position solved out of two. */
function begun(key: string, id = 'a') {
  const r = reviews.get(id)!;
  const set = newSet(key);
  set.session.puzzles = [1, 3].map((ply) => ({ id: `${id}#${ply}`, review: r, move: r.moves[ply - 1] }) as Puzzle);
  set.session.outcomes = ['clean'];
  return set;
}

beforeEach(() => {
  for (const k of keysOf('set:')) removeItem(k);
  setItem('nick', 'Me');
  loadSets(reviews);
});

it('keeps the sets of two tabs apart', () => {
  keepSet(begun('one'));
  // The other tab knows nothing about it and stores its own.
  const [kept] = packedSets();
  setItem('set:me:two', JSON.stringify({ ...kept, key: 'two', at: kept.at + 1 }));
  keepSet(begun('three', 'b'));
  loadSets();
  expect(['one', 'two', 'three'].map((k) => openSet(k)?.session.outcomes)).toEqual([['clean'], ['clean'], ['clean']]);
  const done = openSet('one')!;
  done.session.outcomes.push('missed');
  keepSet(done);
  loadSets();
  expect(openSet('one')).toBeUndefined();
  expect(openSet('two')).toBeDefined();
});

it('passes over a set whose review is missing, until it is back', () => {
  keepSet(begun('one'));
  loadSets(new Map());
  expect(openSet()).toBeUndefined();
  loadSets(reviews);
  expect(openSet('one')).toBeDefined();
});

it('takes sets from a backup, but only sound ones, and leaves its own alone', () => {
  const set = begun('one');
  set.session.outcomes = [];
  set.session.current = { p: set.session.puzzles[0], tries: [], wrong: 0, state: 'open', searched: false, hinted: true, turn: 0 };
  keepSet(set);
  const file = JSON.parse(JSON.stringify(packedSets()));
  removeItem('set:me:one');
  addSets([...file, null, {}, { ...file[0], key: 'bad', session: { ...file[0].session, outcomes: ['<b>'] } }]);
  loadSets();
  expect(openSet('one')?.session.current).toMatchObject({ hinted: true, state: 'open' });
  expect(openSet('bad')).toBeUndefined();
  addSets([{ ...file[0], session: { ...file[0].session, outcomes: ['missed'] } }]);
  loadSets();
  expect(openSet('one')?.session.outcomes).toEqual([]);
});

it('brings an answered position back answered, with moves that can be played', () => {
  const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const cp = { type: 'cp', v: 0 } as const;
  const played = { ...move(1), uci: 'g2g4', san: 'g4', loss: 30, before: cp, after: cp, fenBefore: fen, best: { uci: 'e2e4', san: 'e4' }, bestLine: ['e4', 'e5'], replyLine: ['d5'] };
  const r = { ...review('c'), moves: [played, move(2), move(3)] } as unknown as Review;
  loadSets(new Map([...reviews, ['c', r]]));
  const set = newSet('answered');
  const p = { id: 'c#1', review: r, move: r.moves[0] } as Puzzle;
  set.session.puzzles = [p];
  const tried = { uci: 'd2d4', san: 'd4', cls: 'excellent', loss: 1, after: cp, line: ['d4', 'd5'] } as const;
  set.session.current = { p, tries: [{ ...tried, line: [...tried.line] }], wrong: 1, state: 'solved', by: 'd2d4', searched: false, hinted: false, turn: 4 };
  keepSet(set);
  const file = JSON.parse(JSON.stringify(packedSets()));
  file[0].session.current.tries.push({ ...tried, uci: 'a1a8', san: 'Ra8', line: ['Ra8'] });
  removeItem('set:me:answered');
  addSets(file);
  loadSets();
  const back = openSet('answered')!.session.current!;
  expect(back).toMatchObject({ state: 'solved', wrong: 1, by: 'd2d4' });
  expect(back.tries.map((x) => x.san)).toEqual(['e4', 'd4', 'g4']);
});
