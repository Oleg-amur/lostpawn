import { expect, it, vi } from 'vitest';
import { Batch } from '../src/batch';
import { buildReview, prepare } from '../src/review';
import { fromPgn, modeOf } from '../src/sources';
import { endingOf, inPeriod, playerSide, share, since, tally } from '../src/results';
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
  expect(s).toMatchObject({ errorsPerGame: 1, flagged: { games: 0, notWorse: 0 } });
  expect(s.motifs).toEqual([{ motif: 'forked', count: 1 }]);
  expect(s.phases[0]).toMatchObject({ moves: 7, errors: 1 });
  // 9:20 → 9:01 is 19 seconds of thought, with most of the clock left.
  expect(s.thinking[2].errors).toBe(1);
  expect(s.clock[0].errors).toBe(1);
  const rival = collect(mine(reviews, 'rival', ''));
  expect(rival).toMatchObject({ errorsPerGame: 0, winning: { had: 1, won: 1 } });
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

it('reads how a game ended from the API code, the header or the moves', () => {
  const pgn = (termination: string) => ({ pgn: `[Termination "${termination}"]\n\n1. e4 *` }) as Game;
  expect(endingOf({ ending: 'timeout', pgn: '' } as Game)).toBe('time');
  expect(
    ['rival won on time', 'rival won by resignation', 'x won - game abandoned', 'Game drawn by timeout vs insufficient material', 'Game drawn by 50-move rule', 'Time forfeit', 'Normal'].map((x) => endingOf(pgn(x))),
  ).toEqual(['time', 'resignation', 'abandoned', 'insufficient', 'fifty', 'time', 'other']);
  // Player names may hold the same words.
  expect(endingOf(pgn('CheckmateFan won by resignation'))).toBe('resignation');
  expect(endingOf({ pgn: '1. e4 e5 2. Nf3 (2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7#) Nc6 1-0' } as Game)).toBe('other');
  expect(endingOf({ pgn: '1. f3 e5 2. g4 Qh4 0-1' } as Game)).toBe('checkmate');
  const shuffle = '[Termination "Normal"]\n\n1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8 1/2-1/2';
  expect(endingOf({ pgn: shuffle, result: '½-½' } as Game)).toBe('repetition');
  // A # inside a comment or header is not a mate.
  expect(endingOf({ pgn: '[Event "Game #5"]\n\n1. f3 e5 2. g4 {#} Qh4# 0-1' } as Game)).toBe('checkmate');
  expect(endingOf({ pgn: '[Event "Game #5"]\n\n1. f3 {#} e5 0-1' } as Game)).toBe('other');
});

it('counts results by ending, colour and rating', () => {
  const g = (day: number, white: string, result: string, ending: string, elo: number, timeControl = '600') =>
    ({ id: `${day}`, white, black: white === 'Me' ? 'x' : 'ME', whiteElo: elo, blackElo: elo, result, ending, date: new Date(Date.UTC(2026, 0, day)).toISOString(), timeControl, pgn: '' }) as Game;
  const games = [g(9, 'Me', '1-0', 'checkmated', 1030), g(1, 'Me', '0-1', 'timeout', 1000), g(5, 'x', '1-0', 'timeout', 990), g(7, 'x', '½-½', 'agreed', 700, '60')];
  const r = tally(games, (x) => playerSide(x, 'me'));
  expect(r.all).toEqual({ won: 1, drawn: 1, lost: 2 });
  expect(share(r.all)).toBe(37.5);
  expect(r.byColor.w).toEqual({ won: 1, drawn: 0, lost: 1 });
  expect(r.endings.find((e) => e.ending === 'time')?.tally).toEqual({ won: 0, drawn: 0, lost: 2 });
  expect(r.ratings).toEqual([{ mode: 'bullet', from: 700, to: 700 }, { mode: 'rapid', from: 1000, to: 1030 }]);

  // An unfinished game changes nothing, the rating included.
  expect(tally([...games, g(10, 'Me', '*', '', 1500)], (x) => playerSide(x, 'me'))).toEqual(r);

  const from = since('week', Date.UTC(2026, 0, 10));
  expect(games.filter((x) => inPeriod(x, from)).map((x) => x.id)).toEqual(['9', '5', '7']);
  expect(inPeriod({ pgn: '' } as Game, from)).toBe(false);
  expect(inPeriod({ pgn: '' } as Game, since('all'))).toBe(true);
});
