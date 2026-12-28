import { Chess } from 'chess.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadDays, loadProgress, mergeProgress, record, sortOut, streak } from '../src/progress';
import { setItem } from '../src/store';
import { keyMoments, storyOf } from '../src/story';
import type { Cls, Review, Score } from '../src/types';

const cp = (v: number): Score => ({ type: 'cp', v });

/** A game given by its evaluations after every move, from the starting position on. */
function game(scores: number[], result: string, side: 'w' | 'b' = 'w', termination = ''): Review {
  const moves = scores.map((v, i) => {
    const before = i ? scores[i - 1] : 20;
    const color = i % 2 ? 'b' : 'w';
    const lost = (color === 'w' ? before - v : v - before) / 10;
    const cls: Cls = lost >= 20 ? 'blunder' : 'best';
    // The moves themselves do not matter here, but they have to be possible.
    const { san, before: fenBefore, after: fenAfter } = new Chess(i % 2 ? 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1' : undefined).move(i % 2 ? 'a6' : 'a3');
    return { ply: i + 1, san, uci: i % 2 ? 'a7a6' : 'a2a3', fenBefore, fenAfter, color, before: cp(before), after: cp(v), cls, loss: Math.max(0, lost), replyLine: [], bestLine: [] };
  });
  return { game: { result, pgn: `[Termination "${termination}"]` }, side, moves } as unknown as Review;
}

it('shows one tactic once', () => {
  // Black's bishop on b2 falls after both moves: 16...Bxb2 17.Qb3+ and 17...Kh8 18.Qxb2.
  const fen = 'r1b3k1/ppp3bp/2np2p1/8/4P1Pq/4BP1n/PP4K1/RN1Q1R2 b - - 1 16';
  const chess = new Chess(fen);
  const moves = ['Bxb2', 'Qb3+', 'Kh8'].map((san, i) => {
    const m = chess.move(san);
    const reply = [['Qb3+', 'Be6', 'Qxb2'], [], ['Qxb2+']][i];
    return { ply: 32 + i, color: m.color, san, uci: m.lan, fenBefore: m.before, fenAfter: m.after, before: cp(0), after: cp(0), cls: i === 1 ? 'best' : 'blunder', loss: [30, 0, 40][i], replyLine: reply, bestLine: [] };
  });
  const r = { game: { result: '*', pgn: '' }, side: 'b', moves } as unknown as Review;
  expect(keyMoments(r).map((m) => m.san)).toEqual(['Bxb2']);
  // Another piece is another moment.
  moves[2].replyLine = [];
  expect(keyMoments(r).map((m) => m.san)).toEqual(['Bxb2', 'Kh8']);
});

describe('story of a game', () => {
  it('names the mistake that threw a winning position away', () => {
    const s = storyOf(game([20, 20, 30, 600, 600, 600, -500, -600], '0-1', 'w', 'rival won by resignation'));
    expect(s?.kind).toBe('threw');
    expect(s?.move?.ply).toBe(7);
  });

  it('sees the same game from the other side as a comeback', () => {
    const s = storyOf(game([20, 20, 30, 600, 600, 600, -500, -600], '0-1', 'b', 'rival won by resignation'));
    expect(s?.kind).toBe('comeback');
    expect(s?.move?.ply).toBe(7);
  });

  it('tells a loss on time in an equal position from a lost one', () => {
    expect(storyOf(game([20, 10, 20, 15], '0-1', 'w', 'rival won on time'))).toEqual({ kind: 'flagged' });
    const worse = storyOf(game([20, 10, -400, -500], '0-1', 'w', 'rival won on time'));
    expect([worse?.kind, worse?.move?.ply]).toEqual(['flaggedWorse', 3]);
    // Worse, but never lost: no move is blamed.
    expect(storyOf(game([20, 10, -190, -200], '0-1', 'w', 'rival won on time'))).toEqual({ kind: 'flaggedWorse', move: undefined });
    expect(storyOf(game([20, 10, -190, -200], '0-1', 'w', 'rival won by resignation'))).toEqual({ kind: 'resignedEarly' });
  });

  it('does not invent a decisive move', () => {
    expect(storyOf(game([0, -50, -80, -120, -170, -220, -300, -380], '0-1', 'w', 'x won by checkmate'))).toEqual({ kind: 'lostSlowly', move: undefined });
    expect(storyOf(game([20, 10], '*'))).toBeNull();
    expect(storyOf(game([20, 10], '½-½'))?.kind).toBe('evenDraw');
  });

  it('keeps five key moments in the order of play, the decisive one among them', () => {
    const r = game([-300, 300, -300, 300, -300, 300, -300, 300, -900, -900], '0-1', 'w', 'x won by resignation');
    const plies = keyMoments(r).map((m) => m.ply);
    expect(plies).toHaveLength(5);
    expect(plies).toEqual([...plies].sort((a, b) => a - b));
    expect(plies).toContain(storyOf(r)!.move!.ply);
  });
});

describe('repetition', () => {
  beforeEach(() => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
  });

  it('waits longer after every clean solve and starts over after a miss', () => {
    const due = () => loadProgress().a.due;
    record('a', true, 100);
    expect(due()).toBe(103);
    record('a', true, 103);
    expect(due()).toBe(110);
    record('a', false, 110);
    expect(due()).toBe(111);
    record('a', true, 111);
    expect(due()).toBe(114);
    // Solving it again before its day is only practice.
    for (let i = 0; i < 9; i++) record('a', i % 2 === 0, 112);
    expect(due()).toBe(114);
    for (let i = 0; i < 9; i++) record('a', true, 200 * (i + 1));
    expect(due()).toBe(1980);
  });

  it('splits puzzles into due, new and later', () => {
    record('a', false, 100);
    record('b', true, 100);
    const ids = (day: number) => Object.values(sortOut([{ id: 'a' }, { id: 'b' }, { id: 'c' }], day)).map((ps) => ps.map((p) => p.id).join(''));
    expect(ids(100)).toEqual(['', 'c', 'ab']);
    expect(ids(101)).toEqual(['a', 'c', 'b']);
    expect(ids(103)).toEqual(['ab', 'c', '']);
  });

  it('counts days in a row, with today still open', () => {
    expect(streak(10, [])).toBe(0);
    expect(streak(10, [7, 8, 9])).toBe(3);
    expect(streak(10, [7, 8, 9, 10])).toBe(4);
    expect(streak(10, [7, 8])).toBe(0);
  });

  it('keeps puzzles solved before repetition existed', () => {
    setItem('solved', '["old"]');
    expect(loadProgress().old.level).toBe(1);
    expect(loadProgress().old.level).toBe(1);
  });

  it('joins a backup without losing what is further along', () => {
    record('a', true, 100);
    record('a', true, 103);
    mergeProgress({ a: { level: 1, due: 90 }, b: { level: 1, due: 95 } }, [90, 100]);
    expect(loadProgress()).toEqual({ a: { level: 2, due: 110 }, b: { level: 1, due: 95 } });
    expect(loadDays()).toEqual([90, 100, 103]);
  });

  it('keeps the outcome that was scheduled later, whatever its level', () => {
    // Solved for the second time on day 103, then missed on day 110: due the next day.
    record('a', true, 100);
    record('a', true, 103);
    record('a', false, 110);
    mergeProgress({ a: { level: 2, due: 110 } }, []);
    expect(loadProgress().a).toEqual({ level: 0, due: 111 });
    // Another device solved it on day 111.
    mergeProgress({ a: { level: 1, due: 114 } }, []);
    expect(loadProgress().a).toEqual({ level: 1, due: 114 });
  });
});
