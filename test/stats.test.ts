import { expect, it, vi } from 'vitest';
import { Batch } from '../src/batch';
import { bookMoves, buildReview, epd, prepare, scoreAt, winWhite } from '../src/review';
import { fromPgn, modeOf } from '../src/sources';
import { endingOf, inPeriod, playerSide, share, since, tally } from '../src/results';
import { afterGaps, collect, lastRun, mine, mistakeRate, openingOf, phaseOf, phasesOf } from '../src/stats';
import type { Game, Line } from '../src/types';
import { CLUB, OPERA } from './games';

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
  expect(s).toMatchObject({ flagged: { games: 0, notWorse: 0 } });
  expect(s.motifs).toEqual([{ motif: 'forked', count: 1, games: 1 }]);
  expect(s.phases[0]).toMatchObject({ moves: 7, errors: 1 });
  // 9:20 → 9:01 is 19 seconds of thought, with most of the clock left.
  expect(s.thinking[2].errors).toBe(1);
  expect(s.clock[0].errors).toBe(1);
  const rival = collect(mine(reviews, 'rival', ''));
  expect(rival).toMatchObject({ average: 0, winning: { had: 1, won: 1 } });
});

it('compares halves by mistakes per 100 moves, so that long games do not look worse', () => {
  const games = (n: number, side: 'w' | 'b') => Array.from({ length: n }, () => ({ review: club(side), side, score: 0 as const }));
  const one = games(1, 'w');
  expect(mistakeRate(one)).toBeCloseTo(100 / 7);
  expect(mistakeRate(one, 'forked')).toBeCloseTo(100 / 7);
  expect(mistakeRate(one, 'lostPiece')).toBe(0);
  expect(collect(games(4, 'w')).change).toBeUndefined();
  expect(collect([...games(5, 'b'), ...games(5, 'w')]).change).toMatchObject({ games: 5, errors: [0, expect.closeTo(100 / 7)] });
  // Blitz before and rapid after is a change of games, not of play.
  const timed = (...modes: string[]) => collect(games(modes.length, 'w').map((g, i) => ({ ...g, review: { ...g.review, game: { ...g.review.game, timeControl: modes[i] } } }))).change!.mixed;
  expect(timed('180', '180', '180', '180', '600', '180', '600', '600', '600', '600')).toEqual([{ blitz: 4, rapid: 1 }, { blitz: 1, rapid: 4 }]);
  expect(timed('180', '600', '600', '180', '600', '180', '600', '600', '600', '600')).toBeUndefined();
  // Pasted games may not say how long they were.
  expect(timed('600', '600', '600', '600', '600', '-', '-', '600', '600', '600')).toEqual([{ rapid: 5 }, { unknown: 2, rapid: 3 }]);
});

it('compares only games in a row, not those picked for a review', () => {
  const one = club('w');
  const played = Array.from({ length: 14 }, (_, i) => ({ ...one.game, id: `g${i}`, date: `2026-12-${10 + i}` }));
  const reviewed = (skip: number[]) => played.filter((_, i) => !skip.includes(i)).map((game) => ({ review: { ...one, game }, side: 'w' as const, score: null }));
  const ids = (skip: number[]) => lastRun(played, reviewed(skip)).run.map((g) => g.review.game.id);
  expect(ids([])).toHaveLength(14);
  // The newest one is not reviewed yet, number 2 is missing: ten in a row are left.
  expect(ids([2, 13])).toEqual(played.slice(3, 13).map((g) => g.id));
  expect(lastRun(played, reviewed([2, 13])).later).toBe(true);
  expect([...afterGaps(played, reviewed([0, 6, 9]))]).toEqual(['g1', 'g7', 'g10']);
  const { run, skipped } = lastRun(played, reviewed([6, 9]));
  expect([run.length, skipped]).toEqual([4, 2]);
  expect(collect(reviewed([6, 9]), run).change).toBeUndefined();
  // Older games without a review are not between the reviewed ones.
  expect(lastRun(played, reviewed([0, 1, 2, 3, 4, 5])).skipped).toBe(0);
});

it('judges the opening apart from the rest of the game', () => {
  const p = prepare(OPERA);
  const review = (bookPlies: number, score: (i: number) => number) => {
    const book = Object.fromEntries(p.moves.slice(0, bookPlies).map((m) => [epd(m.after), 'Philidor Defense: Main']));
    const evals = p.positions.map((_, i): Line[] => [{ score: { type: 'cp', v: score(i) }, pv: ['a2a3'], depth: 1 }]);
    return buildReview(fromPgn(OPERA), p, evals, book, 'w', 1);
  };
  // White slips on 8.Nc3 (ply 15), and throws the game away on 13.Rxd7 (ply 25).
  const r = review(5, (i) => (i < 15 ? 100 : i < 25 ? -50 : -900));
  const o = openingOf(r)!;
  expect(o.book!.san).toBe('d4');
  expect(o.left!.san).toBe('Bg4');
  expect(o.slip.w!.san).toBe('Nc3');
  expect(o.slip.b).toBeUndefined();
  expect(o).toMatchObject({ after: { type: 'cp', v: -50 }, whole: false });
  const [opening, middlegame, endgame] = phasesOf(r);
  expect(opening.accuracy.b).toBeCloseTo(100, 0);
  expect(opening.accuracy.w!).toBeGreaterThan(r.accuracy.w + 5);
  expect(middlegame.accuracy.w!).toBeLessThan(opening.accuracy.w!);
  // The endgame has too few moves to be judged.
  expect(endgame).toEqual({ phase: 'endgame', accuracy: {} });
  const s = collect([{ review: r, side: 'w', score: null }]);
  expect(s.phaseAccuracy.map((x) => [x.games, x.accuracy])).toEqual([[1, opening.accuracy.w], [1, middlegame.accuracy.w], [0, 0]]);

  // The table takes the opening's numbers, seen from the player's side.
  const row = (side: 'w' | 'b') => collect([{ review: r, side, score: null }]).openings[0];
  expect(row('w')).toMatchObject({ name: 'Philidor Defense', accuracy: opening.accuracy.w });
  expect(row('w').after).toBeCloseTo(winWhite({ type: 'cp', v: -50 }));
  expect(row('b').after).toBeCloseTo(100 - winWhite({ type: 'cp', v: -50 }));

  // The book can run past move 10, and a game can end inside it.
  expect(openingOf(review(24, (i) => (i < 24 ? 0 : 70)))).toMatchObject({ after: { v: 70 }, book: { ply: 24 }, left: { ply: 25 } });
  expect(openingOf(review(99, () => 0))).toMatchObject({ whole: true, left: undefined });
  expect(openingOf(review(0, () => 0))).toMatchObject({ book: undefined, left: undefined });
  const setUp = { ...r, startFen: '4k3/8/8/8/8/8/4R3/4K3 w - - 0 1' };
  expect(openingOf(setUp)).toBeNull();
  expect(phasesOf(setUp).map((x) => x.phase)).toEqual(['middlegame', 'endgame']);
  expect(scoreAt(winWhite({ type: 'cp', v: 130 })).v).toBeCloseTo(130);
});

it('lists what the book has in a position', () => {
  const after = (pgn: string) => epd(prepare(pgn).moves.at(-1)!.after);
  const book = { [after('1. e4 c5')]: 'Sicilian', [after('1. e4 e5')]: '', [after('1. e4 e5 2. Nf3')]: 'Open' };
  const moves = bookMoves(prepare('1. e4 e5').moves[1].before, book);
  // 1...e5 goes on in the book, so it comes first.
  expect(moves).toEqual([{ uci: 'e7e5', san: 'e5', name: '' }, { uci: 'c7c5', san: 'c5', name: 'Sicilian' }]);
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
