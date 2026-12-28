import { beforeEach, expect, it } from 'vitest';
import { addSets, keepSet, loadSets, newSet, openSet, packedSets, renew } from '../src/sets';
import { keysOf, removeItem, setItem } from '../src/store';
import type { Review } from '../src/types';
import type { Puzzle } from '../src/view-train';

const move = (ply: number) => ({ ply, color: 'w', san: 'a3', cls: 'blunder', best: { uci: 'e2e4', san: 'e4' }, before: { type: 'cp', v: 0 }, bestLine: ['e4'], replyLine: [] });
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

it('takes sets from a backup, but only sound ones, and keeps the one used last', () => {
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
  const again = (at: number) => (addSets([{ ...file[0], at, session: { ...file[0].session, outcomes: ['missed'] } }]), loadSets(), openSet('one')?.session.outcomes);
  expect(again(file[0].at)).toEqual([]);
  expect(again(file[0].at + 1)).toEqual(['missed']);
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

it('takes over a deeper analysis and passes over what it cleared', () => {
  const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const played = (ply: number, after: number, cls = 'blunder') => ({ ...move(ply), uci: 'g2g4', san: 'g4', cls, loss: 30, after: { type: 'cp', v: after }, fenBefore: fen, fenAfter: fen, bestLine: ['e4'], replyLine: [] });
  const r = { ...review('d'), moves: [played(1, -300), played(2, -300), played(3, -300)] } as unknown as Review;
  loadSets(new Map([['d', r]]));
  const set = newSet('deep');
  set.session.puzzles = r.moves.map((m) => ({ id: `d#${m.ply}`, review: r, move: m }) as Puzzle);
  set.session.outcomes = ['missed'];
  set.session.returned = new Set(set.session.puzzles);
  // The second position is open with the move from the game tried; nothing says yet that it is no mistake.
  set.session.current = { p: set.session.puzzles[1], tries: [{ uci: 'g2g4', san: 'g4', cls: 'blunder', loss: 30, after: { type: 'cp', v: -300 }, line: ['g4'] }], wrong: 1, state: 'open', searched: false, hinted: false, turn: 0 };
  Object.assign(r, { moves: [played(1, 0, 'good'), played(2, -500), played(3, 0, 'good')] });
  renew(set);
  expect(set.session.puzzles.map((p) => p.id)).toEqual(['d#1', 'd#2']);
  expect(set.session.current!.tries.map((x) => x.after.v)).toEqual([-500]);
  Object.assign(r, { moves: [played(1, 0, 'good'), played(2, 0, 'good'), played(3, -300)] });
  set.session.puzzles.push({ id: 'd#3', review: r, move: r.moves[2] } as Puzzle);
  renew(set);
  expect(set.session).toMatchObject({ outcomes: ['missed'], current: undefined });
  expect(set.session.puzzles.map((p) => p.id)).toEqual(['d#1', 'd#3']);
  // What is gone is not referred to any more: the set can be stored and read again.
  expect([...set.session.returned].map((p) => p.id)).toEqual(['d#1']);
  keepSet(set);
  loadSets();
  expect(openSet('deep')?.session.outcomes).toEqual(['missed']);
});
