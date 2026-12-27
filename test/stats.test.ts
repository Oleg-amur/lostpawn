import { expect, it, vi } from 'vitest';
import { Batch } from '../src/batch';
import { buildReview, prepare } from '../src/review';
import { fromPgn, modeOf } from '../src/sources';
import { collect, mine, phaseOf } from '../src/stats';
import type { Game, Line } from '../src/types';
import { CLUB } from './games';

const club = (side: 'w' | 'b' = 'w') => {
  const p = prepare(CLUB);
  // Even until White's 6.Qe3 drops the queen to a fork.
  const evals = p.positions.map((_, i): Line[] => [
    { score: { type: 'cp', v: i < 11 ? 0 : -900 }, pv: [i === 11 ? 'd4c2' : 'a2a3'], depth: 1 },
  ]);
  return buildReview(fromPgn(CLUB), p, evals, {}, side, 1);
};

it('sorts time controls into chess.com modes', () => {
  expect(['60', '120+1', '180', '180+2', '300', '600', '900+10', '1/86400', undefined].map(modeOf)).toEqual([
    'bullet', 'bullet', 'blitz', 'blitz', 'blitz', 'rapid', 'rapid', 'daily', undefined,
  ]);
});

it('tells phases apart', () => {
  expect(phaseOf('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')).toBe(0);
  expect(phaseOf('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 15')).toBe(1);
  expect(phaseOf('4k3/4r3/8/8/8/8/4R3/4K3 w - - 0 9')).toBe(2);
});

it('collects errors of the right player only', () => {
  const reviews = [club()];
  expect(mine(reviews, 'stranger', '')).toHaveLength(0);
  expect(mine(reviews, 'Tester', 'blitz')).toHaveLength(0);
  const s = collect(mine(reviews, 'Tester', 'rapid'));
  expect(s).toMatchObject({ won: 0, lost: 1, errorsPerGame: 1 });
  expect(s.motifs).toEqual([{ motif: 'forked', count: 1 }]);
  expect(s.phases[0]).toMatchObject({ moves: 7, errors: 1 });
  // 9:20 → 9:01 is 19 seconds of thought, with most of the clock left.
  expect(s.thinking[2].errors).toBe(1);
  expect(s.clock[0].errors).toBe(1);
  const rival = collect(mine(reviews, 'rival', ''));
  expect(rival).toMatchObject({ won: 1, errorsPerGame: 0, winning: { had: 1, won: 1 } });
});

it('runs a batch, survives a pause and a bad game', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const log: string[] = [];
  const game = (id: string) => ({ id }) as Game;
  const batch = new Batch(
    (g, signal) =>
      new Promise((resolve, reject) => {
        log.push(g.id);
        if (g.id === 'bad') return reject(new Error('bad'));
        signal.addEventListener('abort', () => reject(new Error('aborted')));
        setTimeout(resolve, 10);
      }),
    () => {},
  );
  const run = batch.start([game('a'), game('bad'), game('b')]);
  batch.pause();
  await new Promise((r) => setTimeout(r, 30));
  expect(log).toEqual(['a']);
  batch.resume();
  await run;
  expect(log).toEqual(['a', 'a', 'bad', 'b']);
  expect(batch).toMatchObject({ done: 2, failed: 1, running: false });
});
