import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';
import { parseInfo } from '../src/engine';
import { bestCapture, buildReview, chatPrompt, classify, prepare, reconcile, winFor, winWhite } from '../src/review';
import { formatTimeControl, fromApi, fromPgn, openInput } from '../src/sources';
import type { Line, Score } from '../src/types';
import { CLUB, OPERA } from './games';

const cp = (v: number): Score => ({ type: 'cp', v });
const line = (v: number, ...pv: string[]): Line => ({ score: cp(v), pv, depth: 10 });

describe('scores', () => {
  it('flips the engine score when Black is to move', () => {
    const text = 'info depth 12 seldepth 18 multipv 2 score cp 35 nodes 100 nps 1 time 1 pv e7e5 g1f3';
    expect(parseInfo(text, true)).toEqual({ index: 2, depth: 12, score: cp(-35), pv: ['e7e5', 'g1f3'] });
    expect(parseInfo('info depth 5 score cp 10 lowerbound nodes 1 pv e2e4', false)).toBeNull();
  });
  it('maps scores to win probability', () => {
    expect(winWhite(cp(0))).toBe(50);
    expect(winWhite({ type: 'mate', v: -3 })).toBe(0);
    expect(winFor({ type: 'over', v: -1 }, 'b')).toBe(100);
  });
});

describe('material', () => {
  it('counts recaptures', () => {
    // Queen can take a pawn defended by a pawn: not a profit. Undefended knight: profit.
    expect(bestCapture('4k3/2p5/3p4/8/8/8/3Q4/4K3 w - - 0 1').gain).toBe(0);
    expect(bestCapture('4k3/8/3n4/8/8/8/3Q4/4K3 w - - 0 1').gain).toBe(3);
  });
});

describe('classify', () => {
  const facts = (fen: string, san: string, lines: Line[], after: Score, extra = {}) => {
    const chess = new Chess(fen);
    const legalMoves = chess.moves().length;
    const move = chess.move(san);
    const color = move.color;
    const isBest = lines[0].pv[0] === move.lan;
    const loss = isBest ? 0 : Math.max(0, winFor(lines[0].score, color) - winFor(after, color));
    return { color, uci: move.lan, move, prevLoss: 0, legalMoves, fenBefore: fen, fenAfter: move.after, lines, after, loss, inBook: false, ...extra };
  };
  const start = new Chess().fen();

  it('grades by lost win probability', () => {
    const grade = (after: number) => classify(facts(start, 'a3', [line(0, 'e2e4'), line(0, 'd2d4')], cp(after)));
    expect([0, -40, -80, -150, -400].map(grade)).toEqual(['excellent', 'good', 'inaccuracy', 'mistake', 'blunder']);
  });
  it('calls a wasted gift a miss, not a blunder', () => {
    expect(classify(facts(start, 'a3', [line(400, 'e2e4')], cp(0), { prevLoss: 30 }))).toBe('miss');
  });
  it('sees a sound queen sacrifice as brilliant and a plain good move as best', () => {
    const fen = '4kb1r/p2n1ppp/4q3/4p1B1/4P3/1Q6/PPP2PPP/2KR4 w k - 1 16';
    const mate: Line = { score: { type: 'mate', v: 2 }, pv: ['b3b8'], depth: 10 };
    expect(classify(facts(fen, 'Qb8+', [mate, line(100, 'b3e6')], { type: 'mate', v: 1 }))).toBe('brilliant');
    // A queen given up for mate counts even when another move wins too.
    expect(classify(facts(fen, 'Qb8+', [mate, line(1500, 'b3e6')], { type: 'mate', v: 1 }))).toBe('brilliant');
    expect(classify(facts(start, 'e4', [line(30, 'e2e4'), line(25, 'd2d4')], cp(30)))).toBe('best');
  });
});

describe('reconcile', () => {
  const mate = (v: number, ...pv: string[]): Line => ({ score: { type: 'mate', v }, pv, depth: 10 });
  const moves = [{ lan: 'b5d7', color: 'w' }, { lan: 'f6d7', color: 'b' }, { lan: 'b3b8', color: 'w' }];

  it('repairs a sacrifice the search overlooked', () => {
    // Real case: after 15.Bxd7+ the engine called 15...Nxd7 fine and missed 16.Qb8+ with mate.
    const evals = [
      [line(1147, 'b5d7'), line(794, 'g5f6')],
      [line(344, 'f6d7'), line(1332, 'e6d7')],
      [mate(2, 'b3b8'), line(900, 'b3b7')],
      [mate(1, 'd7b8')],
    ];
    const fixed = reconcile(moves, evals);
    expect(fixed[1][0]).toEqual(line(1332, 'e6d7'));
    expect(fixed[1][1].score).toEqual({ type: 'mate', v: 2 });
    expect(fixed[0][0].score).toEqual(cp(1332));
  });
  it('credits a move better than the engine found, but ignores noise', () => {
    const evals = (after: number) => [[line(0, 'a2a3')], [line(after, 'a7a6')]];
    expect(reconcile(moves.slice(0, 1), evals(300))[0][0].pv[0]).toBe('b5d7');
    expect(reconcile(moves.slice(0, 1), evals(10))[0][0].pv[0]).toBe('a2a3');
  });
});

it('does not praise a block in a game that is long won', () => {
  // Byrne - Fischer, 29...Bf8: the rook on e1 hangs, but Black is up everything anyway.
  const chess = new Chess();
  chess.loadPgn(
    '1. Nf3 Nf6 2. c4 g6 3. Nc3 Bg7 4. d4 O-O 5. Bf4 d5 6. Qb3 dxc4 7. Qxc4 c6 8. e4 Nbd7 9. Rd1 Nb6 10. Qc5 Bg4 11. Bg5 Na4 12. Qa3 Nxc3 13. bxc3 Nxe4 14. Bxe7 Qb6 15. Bc4 Nxc3 16. Bc5 Rfe8+ 17. Kf1 Be6 18. Bxb6 Bxc4+ 19. Kg1 Ne2+ 20. Kf1 Nxd4+ 21. Kg1 Ne2+ 22. Kf1 Nc3+ 23. Kg1 axb6 24. Qb4 Ra4 25. Qxb6 Nxd1 26. h3 Rxa2 27. Kh2 Nxf2 28. Re1 Rxe1 29. Qd8+ Bf8',
  );
  const move = chess.history({ verbose: true }).at(-1)!;
  const verdict = classify({
    color: 'b', uci: move.lan, move, prevLoss: 0, legalMoves: 2, fenBefore: move.before, fenAfter: move.after,
    lines: [line(-850, move.lan), { score: { type: 'mate', v: 3 }, pv: ['g7f6'], depth: 10 }], after: cp(-850), loss: 0, inBook: false,
  });
  expect(verdict).not.toBe('brilliant');
});

describe('games', () => {
  it('reads a chess.com PGN with clocks', () => {
    const game = fromPgn(CLUB);
    expect(game).toMatchObject({ id: 'https://www.chess.com/game/live/123456789', white: 'tester', whiteElo: 812, result: '0-1' });
    const p = prepare(game.pgn);
    expect(p.moves).toHaveLength(14);
    expect(p.clocks[0]).toBe('0:09:58.1');
    expect(p.clocks[1]).toBe('0:09:57');
  });
  it('knows the result of a finished position without the engine', () => {
    const p = prepare(OPERA);
    expect(p.positions.at(-1)).toEqual([{ score: { type: 'over', v: 1 }, pv: [], depth: 0 }]);
  });
  it('builds a review and a prompt', () => {
    const p = prepare(CLUB);
    const evals = p.positions.map((_, i) => [line(i < 11 ? 0 : -900, 'a2a3')]);
    const r = buildReview(fromPgn(CLUB), p, evals, {}, 'w', 1);
    expect(r.moves[10]).toMatchObject({ san: 'Qe3', cls: 'blunder' });
    expect(r.moves[10].loss).toBeGreaterThan(40);
    expect(r.accuracy.w).toBeLessThan(r.accuracy.b);
    expect(chatPrompt(r)).toContain('6.Qe3 [blunder] 0.0 → -9.0');
  });
  it('explains bad input', async () => {
    expect(() => fromPgn('hello')).toThrow();
    await expect(openInput('https://www.chess.com/game/live/123456789', '')).rejects.toThrow('ник');
    await expect(openInput('https://example.com/x', '')).rejects.toThrow('Не узнаю');
  });
  it('formats time controls and API results', () => {
    expect(['600', '180+2', '30', '1/86400', '-'].map(formatTimeControl)).toEqual(['10 мин', '3+2', '30 сек', '1 дн./ход', '']);
    const side = (result: string) => ({ username: 'x', rating: 1, result });
    const g = { url: 'u', end_time: 0, time_control: '600', rules: 'chess', white: side('agreed'), black: side('agreed') };
    expect(fromApi(g).result).toBe('½-½');
  });
});
