import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';
import { parseInfo } from '../src/engine';
import { beside, chatPrompt, drift, explain, leadsTo, proof, why } from '../src/explain';
import { movesText, reviewPgn } from '../src/export';
import { setLang } from '../src/i18n';
import { bestCapture, buildReview, classify, epd, findMotifs, judgeTry, lineGain, prepare, reconcile, regrade, sacrifice, threat, winFor, winWhite } from '../src/review';
import { asSaved, formatTimeControl, fromApi, fromPgn, openInput } from '../src/sources';
import type { Line, ReviewedMove, Score } from '../src/types';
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
  const grade = (fen: string, san: string, lines: Line[], after: Score, prev?: { loss: number; uci: string; fenBefore: string }) => {
    const move = new Chess(fen).move(san);
    const color = move.color;
    const best = lines[0].pv[0];
    const loss = best === move.lan ? 0 : Math.max(0, winFor(lines[0].score, color) - winFor(after, color));
    return classify(
      { ply: 1, color, san, uci: move.lan, fenBefore: fen, fenAfter: move.after, before: lines[0].score, after, best: { uci: best, san: '' }, alt: lines[1]?.score, loss },
      prev,
    );
  };
  const start = new Chess().fen();
  const opera = '4kb1r/p2n1ppp/4q3/4p1B1/4P3/1Q6/PPP2PPP/2KR4 w k - 1 16';

  it('grades by lost win probability', () => {
    const played = (after: number) => grade(start, 'a3', [line(0, 'e2e4'), line(0, 'd2d4')], cp(after));
    expect([0, -40, -80, -150, -400].map(played)).toEqual(['excellent', 'good', 'inaccuracy', 'mistake', 'blunder']);
  });
  it('calls a wasted gift a miss, not a blunder', () => {
    const before = new Chess(start);
    before.move('f3');
    const slip = { loss: 30, uci: 'e7e5', fenBefore: before.fen() };
    before.move('e5');
    expect(grade(before.fen(), 'a3', [line(400, 'e2e4')], cp(0), slip)).toBe('miss');
  });
  it('praises a queen given up for mate, however good the rest was', () => {
    const mate: Line = { score: { type: 'mate', v: 2 }, pv: ['b3b8'], depth: 10 };
    expect(grade(opera, 'Qb8+', [mate, line(100, 'b3e6')], { type: 'mate', v: 1 })).toBe('brilliant');
    expect(grade(opera, 'Qb8+', [mate, line(1500, 'b3e6')], { type: 'mate', v: 1 })).toBe('brilliant');
    expect(grade(start, 'e4', [line(30, 'e2e4'), line(25, 'd2d4')], cp(30))).toBe('best');
    // Another mate just as near makes the queen a detour.
    expect(grade(opera, 'Qb8+', [mate, { ...mate, pv: ['b3b7'] }], { type: 'mate', v: 1 })).toBe('best');
  });
  // Three moves of one game that chess.com grades as well: brilliant, no praise, mistake.
  it('praises a rook given up for a guarded bishop, though a knight hung elsewhere all along', () => {
    const fen = '3r2k1/2q2ppp/p2b4/1p6/8/1BP2Q1P/PP3nP1/3RR1K1 w - - 0 22';
    expect(grade(fen, 'Rxd6', [line(786, 'd1d6'), line(654, 'f3f2')], cp(786))).toBe('brilliant');
    // Winning as easily without it, or with another move just as strong, it was not needed.
    expect(grade(fen, 'Rxd6', [line(1200, 'd1d6'), line(900, 'f3f2')], cp(1200))).toBe('best');
    expect(grade(fen, 'Rxd6', [line(654, 'f3f2'), line(650, 'd1d6')], cp(650))).toBe('excellent');
  });
  it('does not praise a bishop for stepping to its only safe square', () => {
    expect(grade('r1bq1rk1/5ppp/p1nb1n2/1p2p3/B7/2N2N1P/PPPP1PP1/R1BQ1RK1 w - - 0 10', 'Bb3', [line(-60, 'a4b3'), line(-437, 'c3b5')], cp(-60))).toBe('best');
  });
  it('calls it a mistake, not a blunder, while the mover still stands better', () => {
    const fen = 'r2qr1k1/5ppp/p1nb4/1p6/4b3/1B3N1P/PPP2PP1/R1BQR1K1 w - - 0 15';
    expect(grade(fen, 'Bg5', [line(430, 'f3g5')], cp(119))).toBe('mistake');
    expect(grade(fen, 'Bg5', [line(430, 'f3g5')], cp(20))).toBe('blunder');
    expect(grade(fen, 'Bg5', [line(1000, 'f3g5')], cp(119))).toBe('blunder');
  });
  it('grades a move tried on the board', () => {
    const move = new Chess(start).move('e4');
    expect(judgeTry(move, 1, [line(30, 'e2e4', 'e7e5'), line(28, 'd2d4')], [line(10, 'c7c5')])).toMatchObject({ cls: 'best', loss: 0, after: cp(10), replyLine: ['c5'] });
    expect(judgeTry(move, 1, [line(200, 'd2d4')], [line(-200, 'c7c5')])).toMatchObject({ cls: 'blunder', best: { san: 'd4' } });
    // Better than anything the first search saw.
    expect(judgeTry(move, 1, [line(0, 'd2d4')], [line(200, 'c7c5')]).cls).toBe('great');
    expect(judgeTry(move, 1, [line(0, 'd2d4')], [line(-60, 'c7c5')], undefined, 'King\'s Pawn')).toMatchObject({ cls: 'book', opening: "King's Pawn" });
  });
  it('does not praise a rook given up in a game that is won anyway', () => {
    // From a real game: queen and rook against a pawn, and a long mate after the rook takes it.
    const fen = '2r5/p2K4/2P5/8/P7/5k2/8/6q1 b - - 1 58';
    const mate = (v: number, move: string): Line => ({ score: { type: 'mate', v }, pv: [move], depth: 10 });
    expect(grade(fen, 'Rxc6', [mate(-9, 'c8c6'), line(-1200, 'c8a8')], { type: 'mate', v: -8 })).toBe('best');
    expect(grade(fen, 'Rxc6', [mate(-7, 'g1d4'), mate(-9, 'c8c6')], { type: 'mate', v: -8 })).toBe('excellent');
  });
});

describe('sacrifice', () => {
  it('is not brilliant when it only keeps a draw that other moves keep too', () => {
    const fenBefore = '8/8/8/3k4/8/1N6/8/1N2K3 w - - 0 1';
    const m = { ply: 1, color: 'w' as const, san: 'Nd4', uci: 'b3d4', fenBefore, fenAfter: new Chess(fenBefore).move('Nd4').after, before: cp(0), after: cp(0), best: { uci: 'b3d4', san: 'Nd4' }, loss: 0 };
    expect(sacrifice(m)).not.toBeNull();
    expect(classify({ ...m, alt: cp(0) })).toBe('best');
    expect(classify({ ...m, alt: cp(-500) })).toBe('brilliant');
  });
  const after = (moves: string) => {
    const chess = new Chess();
    chess.loadPgn(moves);
    const m = chess.history({ verbose: true }).at(-1)!;
    return sacrifice({ fenBefore: m.before, fenAfter: m.after, uci: m.lan });
  };
  const byrne = '1. Nf3 Nf6 2. c4 g6 3. Nc3 Bg7 4. d4 O-O 5. Bf4 d5 6. Qb3 dxc4 7. Qxc4 c6 8. e4 Nbd7 9. Rd1 Nb6 10. Qc5 Bg4 11. Bg5 Na4';

  it('finds the famous ones', () => {
    expect(after(byrne)?.piece).toBe('n');
    expect(after(`${byrne} 12. Qa3 Nxc3 13. bxc3 Nxe4 14. Bxe7 Qb6 15. Bc4 Nxc3 16. Bc5 Rfe8+ 17. Kf1 Be6`)?.piece).toBe('q');
  });
  it('ignores a piece that cannot be taken because more is hanging', () => {
    // From a real game: 9.d4 leaves the knight on d5 attacked, but also attacks the queen on c5.
    const fenBefore = 'rnb1kb1r/ppppn1pp/5p2/2qNP3/5p2/1B3N2/PPPP2PP/R1BQK2R w KQkq - 3 9';
    const fenAfter = new Chess(fenBefore).move('d4').after;
    expect(sacrifice({ fenBefore, fenAfter, uci: 'd2d4' })).toBeNull();
  });
  it('ignores answers to a check and pieces that were lost anyway', () => {
    expect(
      after(
        `${byrne} 12. Qa3 Nxc3 13. bxc3 Nxe4 14. Bxe7 Qb6 15. Bc4 Nxc3 16. Bc5 Rfe8+ 17. Kf1 Be6 18. Bxb6 Bxc4+ 19. Kg1 Ne2+ 20. Kf1 Nxd4+ 21. Kg1 Ne2+ 22. Kf1 Nc3+ 23. Kg1 axb6 24. Qb4 Ra4 25. Qxb6 Nxd1 26. h3 Rxa2 27. Kh2 Nxf2 28. Re1 Rxe1 29. Qd8+ Bf8`,
      ),
    ).toBeNull();
    // The knight on a8 has no way out; moving the king does not make it a sacrifice.
    const fenBefore = 'Nr6/p2k4/1p6/8/8/8/8/4K3 w - - 0 1';
    expect(sacrifice({ fenBefore, fenAfter: new Chess(fenBefore).move('Kd1').after, uci: 'e1d1' })).toBeNull();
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

describe('games', () => {
  it('reads a chess.com PGN with clocks', () => {
    const game = fromPgn(CLUB);
    expect(game).toMatchObject({ id: 'https://www.chess.com/game/live/123456789', white: 'tester', whiteElo: 812, result: '0-1' });
    const p = prepare(game.pgn);
    expect(p.moves).toHaveLength(14);
    expect(p.clocks[0]).toBe('0:09:58.1');
    expect(p.clocks[1]).toBe('0:09:57');
  });
  it('tells games from different positions apart', () => {
    const id = (fen: string, site = '?') => fromPgn(`[Site "${site}"]\n[SetUp "1"]\n[FEN "${fen}"]\n\n1. c8=Q *`).id;
    const a = '8/k1P5/2K5/8/8/8/8/8 w - - 0 1';
    const b = '8/2P5/2K5/k7/8/8/8/8 w - - 0 1';
    expect(id(a)).not.toBe(id(b));
    expect(id(a, 'https://lichess.org/tournament/abc')).not.toBe(id(b, 'https://lichess.org/tournament/abc'));
    expect(id(a, 'https://lichess.org/analysis')).not.toBe('https://lichess.org/analysis');
    expect(id(a, 'https://lichess.org/abcdEf12')).toBe('https://lichess.org/abcdEf12');
  });
  it('tells games with the same moves apart by day and result, and still finds those saved without them', () => {
    const paste = (date: string, result: string) => fromPgn(`[White "A"]\n[Black "B"]\n[Date "${date}"]\n[Result "${result}"]\n\n1. e4 e5 ${result}`);
    const [first, second, lost] = [paste('2026.12.01', '1-0'), paste('2026.12.02', '1-0'), paste('2026.12.01', '0-1')];
    expect(new Set([first.id, second.id, lost.id]).size).toBe(3);
    const old = { ...first, id: 'pgn:e4 e5:A:B' };
    const saved = [old];
    expect([first, second, lost].map((g) => asSaved(g, saved).id)).toEqual([old.id, second.id, lost.id]);
    // Two of them on one day differ by the hour.
    const at = (time: string) => fromPgn(`[White "A"]\n[Black "B"]\n[UTCDate "2026.12.01"]\n[UTCTime "${time}"]\n[Result "1-0"]\n\n1. e4 e5 1-0`);
    const [noon, night] = [at('12:00:00'), at('23:00:00')];
    expect(noon.id).not.toBe(night.id);
    const before = [{ ...noon, id: first.id }];
    expect([noon, night].map((g) => asSaved(g, before).id)).toEqual([first.id, night.id]);
    // A copy without its link is the game it was copied from, when there is only one like it.
    const copy = fromPgn('[White "a"]\n[Black "B"]\n\n1. e4 e5 1-0');
    const listed = [noon, night].map((g, i) => ({ ...g, id: `https://www.chess.com/game/live/12345678${i}` }));
    expect(asSaved(copy, listed.slice(0, 1)).id).toBe(listed[0].id);
    expect(asSaved(copy, listed).id).toBe(copy.id);
    expect(asSaved({ ...copy, black: 'C' }, listed.slice(0, 1)).id).toBe(copy.id);
  });
  it('knows a game by any of its addresses', () => {
    const paste = (link: string) => fromPgn(`[Link "${link}"]\n\n1. e4 e5 *`).id;
    const live = 'https://www.chess.com/game/live/123456789';
    for (const link of [live, `${live}?move=4`, 'https://www.chess.com/analysis/game/live/123456789?tab=review', 'https://chess.com/live/game/123456789', 'https://www.chess.com/game/123456789']) expect(paste(link)).toBe(live);
    expect(paste('https://www.chess.com/analysis/game/daily/123456789')).toBe('https://www.chess.com/game/daily/123456789');
    expect(paste('https://lichess.org/abcdEf12wxyz/black#7')).toBe('https://lichess.org/abcdEf12');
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
    // The same review speaks every language.
    const say = (lang: 'en' | 'ru' | 'uk') => {
      setLang(lang);
      return explain({ ...r.moves[10], replyLine: ['Nxc2+'] });
    };
    expect(say('ru')).toContain('двойной удар Nxc2+: сразу на короля и ферзя');
    expect(say('uk')).toContain('подвійний удар Nxc2+: одразу на короля і ферзя');
    expect(say('en')).toContain('double attack, Nxc2+, on the king and queen');
  });
  it('explains a better move by where the lines lead', () => {
    setLang('en');
    const fenBefore = 'r2q1rk1/pp3pb1/2pp2pp/2nPp3/2P2P2/4B2P/PP2B1P1/R2Q1RK1 b - - 0 16';
    expect(lineGain(fenBefore, ['exf4', 'Bxf4', 'Bxb2', 'Rb1', 'a6'], 'b').gain).toBe(0); // Rxb2 is next.
    expect(lineGain(fenBefore, ['exf4', 'Bxf4', 'Qb6', 'Kh2', 'Qxb2', 'Rb1'], 'b')).toMatchObject({ gain: 1, line: ['exf4', 'Bxf4', 'Qb6', 'Kh2', 'Qxb2'] });
    // The bishop could take more, but that is not on the board, and the engine calls it even.
    expect(lineGain(fenBefore, ['cxd5', 'Qxd5', 'exf4', 'Bxf4', 'Qb6', 'Bxd6', 'Rad8'], 'b').gain).toBe(-1);
    // Bxb2 leaves h6 hanging, so the pawn is not won yet.
    expect(lineGain(fenBefore, ['exf4', 'Bxf4', 'Bxb2'], 'b').gain).toBe(0);
    // Cut in the middle of an exchange: the recapture still counts.
    expect(lineGain(fenBefore, ['exf4'], 'b').gain).toBe(0);
    expect(threat(fenBefore, 'e5f4')).toEqual({ piece: 'b', san: 'fxe3', next: 'f4e3' });
    expect(threat(fenBefore, 'a7a6')).toBeNull();
    const m = {
      color: 'b', san: 'cxd5', uci: 'c6d5', cls: 'mistake', fenBefore, fenAfter: 'r2q1rk1/pp3pb1/3p2pp/2npp3/2P2P2/4B2P/PP2B1P1/R2Q1RK1 w - - 0 17',
      best: { uci: 'e5f4', san: 'exf4' }, before: { type: 'cp', v: -160 }, after: { type: 'cp', v: -20 }, replyLine: [],
    } as unknown as ReviewedMove;
    expect(explain({ ...m, bestLine: ['exf4', 'Bxf4', 'Qb6', 'Kh2', 'Qxb2', 'Rb1'] })).toBe(
      'exf4 was stronger. exf4 wins a pawn a few moves later: 18...Qxb2. Evaluation: Black is clearly better (-1.6) → about equal (-0.2).',
    );
  });
  it('ends a line about a double attack on a piece that was attacked, or on the attack', () => {
    // Qb3+ attacks the king on g8 and the bishop on b2.
    const until = (...replyLine: string[]) =>
      proof({
        color: 'b', san: 'Bxb2', uci: 'g7b2', cls: 'blunder', best: { uci: 'c8g4', san: 'Bxg4' }, bestLine: ['Bxg4'], replyLine, before: cp(-570), after: cp(-190),
        fenBefore: 'r1b3k1/ppp3bp/2np2p1/8/4P1Pq/4BP1n/PP4K1/RN1Q1R2 b - - 1 16', fenAfter: 'r1b3k1/ppp4p/2np2p1/8/4P1Pq/4BP1n/Pb4K1/RN1Q1R2 w - - 0 17',
      } as unknown as ReviewedMove).played;
    expect(until('Qb3+', 'Be6', 'Qxb2')).toEqual({ until: 4, real: true });
    // The bishop that blocks the check is another one.
    expect(until('Qb3+', 'Be6', 'Qxe6+')).toEqual({ until: 2, real: true });
  });
  it('follows a threat up to the move that answers it', () => {
    // 2.Bb5+ c6 attacks the bishop, and it steps back.
    const m = {
      color: 'w', san: 'Bb5+', uci: 'f1b5', cls: 'mistake', before: cp(60), after: cp(-60), best: { uci: 'e4d5', san: 'exd5' }, bestLine: ['exd5', 'Qxd5', 'Nc3'], replyLine: ['c6', 'Bd3', 'dxe4', 'Bxe4'],
      fenBefore: 'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2', fenAfter: 'rnbqkbnr/ppp1pppp/8/1B1p4/4P3/8/PPPP1PPP/RNBQK1NR b KQkq - 1 2',
    } as unknown as ReviewedMove;
    expect(proof(m).played).toEqual({ until: 3, real: false, target: { at: 2, uci: 'c6b5' } });
  });
  it('says what the answer to a mistake attacks, or that nothing is lost at once', () => {
    const said = (moves: string[], best: string[], reply: string[], before: number, after: number, cls: 'mistake' | 'blunder') => {
      const chess = new Chess();
      for (const m of moves.slice(0, -1)) chess.move(m);
      const fenBefore = chess.fen();
      const uci = new Chess(fenBefore).move(best[0]).lan;
      const move = chess.move(moves.at(-1)!);
      return explain({
        ply: moves.length, color: move.color, san: move.san, uci: move.lan, fenBefore, fenAfter: move.after, before: cp(before), after: cp(after),
        best: { uci, san: best[0] }, bestLine: best, replyLine: reply, loss: 15, cls, accuracy: 50,
      });
    };
    expect(said(['e4', 'e5', 'Bc4', 'Nf6', 'g4'], ['d3', 'c6'], ['d5', 'exd5'], 10, -290, 'mistake')).toBe(
      'd3 was stronger. The answer d5 threatens to take the bishop: dxc4. Evaluation: about equal (+0.1) → Black is clearly better (-2.9).',
    );
    const quiet = [['e4', 'e5', 'h4'], ['Nf3', 'Nc6'], ['Nc6', 'd3'], -160, -290] as const;
    const say = (cls: 'mistake' | 'blunder') => said([...quiet[0]], [...quiet[1]], [...quiet[2]], quiet[3], quiet[4], cls);
    const drifted = (color: 'w' | 'b', before: number, after: number) => drift({ color, before: cp(before), after: cp(after) } as ReviewedMove);
    expect([drifted('w', 230, 0), drifted('w', 230, -80), drifted('w', 410, 100), drifted('w', -80, -400), drifted('b', -170, 0)]).toEqual(['gone', 'behind', 'smaller', 'worse', 'gone']);
    expect(say('mistake')).toMatch(/^Evaluation: Black is still clearly better, -1\.6 → -2\.9\. Nf3 was stronger\. Material does not explain it/);
  });
  it('shows a pawn that gets through, and a capture that is taken back', () => {
    setLang('en');
    const move = (fenBefore: string, san: string, best: string[], reply: string[], before: number, after: number) => {
      const chess = new Chess(fenBefore);
      const bestMove = new Chess(fenBefore).move(best[0]);
      const m = chess.move(san);
      return {
        ply: 116, color: m.color, san: m.san, uci: m.lan, fenBefore, fenAfter: m.after, before: cp(before), after: cp(after),
        best: { uci: bestMove.lan, san: bestMove.san }, bestLine: best, replyLine: reply, loss: 40, cls: 'blunder', accuracy: 30,
      } as unknown as ReviewedMove;
    };
    const king = move('8/R6K/5k1P/7r/8/8/8/8 b - - 2 58', 'Kg5', ['Rh1', 'Ra6+'], ['Ra5+', 'Kg4', 'Rxh5', 'Kxh5', 'Kg7', 'Kg5', 'h7'], 0, 900);
    expect(explain(king)).toMatch(/After Kg5 the opponent’s pawn gets one step from promotion: 62\.h7\./);
    expect(explain({ ...king, best: { uci: 'h5b5', san: 'Rb5' }, bestLine: ['Rb5', 'Ra6+', 'Kf5', 'Rd6', 'Rb7+', 'Kg8', 'Rb8+', 'Kg7', 'Rb7+'] })).toContain('In the line after Rb5 the pawn does not get that far.');
    expect(proof(king).played).toEqual({ until: 8, real: true });
    // The pawn is taken there: it did not get through.
    expect(explain({ ...king, replyLine: ['Ra5+', 'Kg4', 'Rxh5', 'Kxh5'] })).not.toContain('promotion');
    // White takes on f6 and the knight takes back; the queen was there for free.
    const back = move('4k1n1/8/5p2/6P1/8/2q5/3P4/4K3 w - - 0 10', 'gxf6', ['dxc3', 'fxg5'], ['Nxf6', 'dxc3'], 900, 0);
    expect(explain(back)).not.toContain('takes back');
    expect(explain({ ...back, replyLine: ['Nxf6'] })).toContain('gxf6 wins nothing: Nxf6 takes back.');
  });
  it('says what the better move does about the trouble', () => {
    setLang('en');
    const say = (fenBefore: string, san: string, best: string[], reply: string[]) => {
      const m = new Chess(fenBefore).move(san);
      const better = new Chess(fenBefore).move(best[0]);
      return why({ color: m.color, san, uci: m.lan, fenBefore, fenAfter: m.after, before: cp(0), after: cp(m.color === 'w' ? -300 : 300), best: { uci: better.lan, san: best[0] }, bestLine: best, replyLine: reply, loss: 30, cls: 'blunder' } as unknown as ReviewedMove);
    };
    const bishop = 'r6r/ppp1kp2/2qb1np1/3p1B2/5PPp/2P1P3/PPQB3P/R3R1K1 w - - 0 18';
    expect(say(bishop, 'g5', ['Bd3', 'h3'], ['gxf5'])).toBe('Loses the bishop: gxf5. Bd3 takes the bishop out of attack.');
    // Moving it to another attacked square helps nothing.
    expect(say(bishop, 'g5', ['Be6', 'fxe6'], ['gxf5'])).toBe('Loses the bishop: gxf5. Be6 was stronger.');
    expect(say('r1bq2k1/pppp1nbp/2n3p1/8/3PP3/8/PP3PPP/RNBQK2R w KQ - 0 10', 'O-O', ['Be3', 'd5'], ['Nxd4'])).toMatch(/Be3 protects the pawn\.$/);
    expect(say('r1b1kbnr/pppp1ppp/2q5/4p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 5', 'Nxe5', ['O-O', 'd6'], ['Qxe4+'])).toMatch(/After O-O there is no double attack Qxe4\+\.$/);
  });
  it('plays the better line up to the move that restores the balance', () => {
    setLang('en');
    const fenBefore = '8/R7/6k1/2pp4/P7/2P1r3/1P4KP/8 w - - 0 39';
    const m = {
      color: 'w', san: 'a5', uci: 'a4a5', cls: 'mistake', loss: 20, before: cp(390), after: cp(120), fenBefore, fenAfter: new Chess(fenBefore).move('a5').after, best: { uci: 'a7d7', san: 'Rd7' },
      bestLine: ['Rd7', 'Re2+', 'Kg3', 'Rxb2', 'Rd6+', 'Kf7', 'Rxd5', 'Ra2', 'Rxc5', 'Rxa4'], replyLine: ['Re2+', 'Kg3', 'Rxb2', 'Rc7', 'd4', 'Rxc5', 'Rb3', 'Kf4', 'dxc3'],
    } as unknown as ReviewedMove;
    expect(why(m)).toMatch(/After Rd7 nothing is lost in the end: 40\.\.\.Rxb2, then 42\.Rxd5\.$/);
    expect(proof(m).better).toEqual({ until: 7, real: true });
  });
  it('says what the better line still loses, also when a capture is made up for before that', () => {
    setLang('en');
    const fenBefore = 'r3r1k1/1ppqbpp1/p1np1n1p/8/4PP1P/2NP4/PPP4N/R1BQK2R w Q - 1 13';
    const m = {
      color: 'w', san: 'f5', uci: 'f4f5', cls: 'mistake', loss: 20, before: cp(0), after: cp(-300), fenBefore, fenAfter: new Chess(fenBefore).move('f5').after, best: { uci: 'd1e2', san: 'Qe2' },
      bestLine: ['Qe2', 'd5', 'e5', 'd4', 'Ne4', 'Nxe4', 'Qxe4', 'Bxh4+', 'Kd1'], replyLine: ['d5', 'Nxd5', 'Nxd5', 'Rg1', 'Kf8', 'Rxg7', 'Kxg7'],
    } as unknown as ReviewedMove;
    expect(why(m)).toMatch(/Qe2 loses less: a pawn, 16\.\.\.Bxh4\+\.$/);
    expect(proof(m).better).toEqual({ until: 8, real: true });
  });
  it('does not blame a capture when both lines end with the same balance', () => {
    const fenBefore = 'rnbqkb1r/pppp1ppp/5n2/4p3/4P1P1/8/PPPP1P1P/RNBQKBNR w KQkq - 0 3';
    const m = { color: 'w', san: 'Na3', uci: 'b1a3', fenBefore, fenAfter: 'rnbqkb1r/pppp1ppp/5n2/4p3/4P1P1/N7/PPPP1P1P/R1BQKBNR b KQkq - 1 3', before: cp(-160), after: cp(-480), bestSan: 'Nc3', reply: 'Nxe4', replyLine: ['Nxe4', 'd3', 'Nf6'] };
    const lost = (...bestLine: string[]) => findMotifs({ ...m, bestLine } as unknown as Parameters<typeof findMotifs>[0]).lost;
    expect(lost('Nc3', 'Bb4', 'a3')).toBe('p');
    expect(lost('h3', 'Nxe4', 'd3', 'Nf6')).toBeUndefined();
  });
  it('does not call a piece won when the line gives it back', () => {
    // White takes the knight on d5, Black then takes the one on f7: an even trade.
    const fenBefore = 'rnb1k2r/ppppbNpp/5q2/3np3/2B5/8/PPPP1PPP/RNBQK2R w KQkq - 0 7';
    const m = { color: 'w', san: 'Nxh8', uci: 'f7h8', cls: 'miss', fenBefore, fenAfter: 'rnb1k2N/ppppb1pp/5q2/3np3/2B5/8/PPPP1PPP/RNBQK2R b KQq - 0 7', before: cp(530), after: cp(330), best: { uci: 'c4d5', san: 'Bxd5' }, bestSan: 'Bxd5' };
    const missed = (...bestLine: string[]) => findMotifs({ ...m, bestLine } as unknown as Parameters<typeof findMotifs>[0]).missedCapture;
    expect(missed('Bxd5', 'c6', 'Bb3', 'Qxf7')).toBeUndefined();
    expect(missed('Bxd5', 'h6', 'Nxh8')).toBe('n');
  });
  it('says where a tried move leads without naming a better one', () => {
    setLang('en');
    const say = (fenBefore: string, uci: string, line: string[], v: number, loss: number, owed = 0, type: Score['type'] = 'cp') => {
      const chess = new Chess(fenBefore);
      const { color } = chess.move(uci);
      return leadsTo({ color, uci, fenBefore, fenAfter: chess.fen(), before: { type: 'cp', v: 0 }, after: { type, v }, loss, line, owed });
    };
    const club = 'r2q1rk1/pp3pb1/2pp2pp/2nPp3/2P2P2/4B2P/PP2B1P1/R2Q1RK1 b - - 0 16';
    expect(say(club, 'e5f4', ['exf4', 'Bxf4', 'Qb6', 'Kh2', 'Qxb2', 'Rb1'], -160, 0)).toBe(
      'Wins a pawn, by Qxb2. exf4 threatens to take the bishop: fxe3.',
    );
    expect(say(club, 'c6d5', ['cxd5', 'Qxd5', 'exf4', 'Bxf4', 'Qb6', 'Bxd6', 'Rad8'], -20, 12)).toBe('Gives up a pawn, by Bxd6.');
    // White can still take on e5, so nothing is said about material.
    expect(say(club, 'g8h7', ['Kh7', 'fxe5'], 100, 25)).toBe('Evaluation: about equal (0.0) → White is slightly better (+1.0).');
    // Taking a knight wins it, unless the opponent has just taken one.
    const knight = '4k3/8/8/3n4/8/8/8/3RK3 w - - 0 1';
    expect(say(knight, 'd1d5', ['Rxd5'], 500, 0)).toMatch(/^Wins material worth 3 pawns\./);
    expect(say(knight, 'd1d5', ['Rxd5'], 500, 0, 3)).toMatch(/^Takes the material back\./);
    expect(say('6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1', 'a1a8', ['Ra8#'], 1, 0, 0, 'over')).toBe('Checkmate.');
  });
  it('exports a PGN with the review that chess programs can read back', () => {
    setLang('en');
    const p = prepare(CLUB);
    const evals = p.positions.map((_, i) => [line(i < 11 ? 30 : -900, i === 10 ? 'b1c3' : i === 11 ? 'd4c2' : 'a2a3')]);
    const r = buildReview(fromPgn(CLUB), p, evals, {}, 'w', 1);
    const pgn = reviewPgn(r);
    expect(pgn).toContain('[White "tester"]');
    expect(pgn).toMatch(/6\. Qe3 \$4 \{ \[%eval -9\.00\] \[%clk 0:09:01\] Blunder\. .*? \} \(6\. Nc3\) 6\.\.\. Nxc2\+/);
    const back = new Chess();
    back.loadPgn(pgn);
    expect(back.history()).toEqual(p.moves.map((m) => m.san));
    expect(back.getHeaders().Result).toBe('0-1');
    // Reviewing the exported file gives the same game with its clocks.
    expect(prepare(pgn).clocks).toEqual(p.clocks);
    expect(movesText(r)).toBe('1. e4 e5 2. Bc4 Nc6 3. Qh5 g6 4. Qf3 Nf6 5. g4 Nd4 6. Qe3 Nxc2+ 7. Kd1 Nxe3+ 0-1');
  });
  it('withdraws undeserved praise from saved reviews', () => {
    const p = prepare(CLUB);
    const r = buildReview(fromPgn(CLUB), p, p.positions.map(() => [line(0, 'a2a3')]), {}, 'w', 1);
    for (const m of r.moves) delete m.alt;
    r.moves[2].cls = 'brilliant';
    delete r.rules;
    expect(regrade(r)).toBe(true);
    expect(r.moves[2].cls).toBe('excellent');
    expect(regrade(r)).toBe(false);
  });
  it('withdraws a saved brilliant that only kept a draw', () => {
    const pgn = '[SetUp "1"]\n[FEN "8/8/8/3k4/8/1N6/8/1N2K3 w - - 0 1"]\n\n1. Nd4 *';
    const p = prepare(pgn);
    const r = buildReview(fromPgn(pgn), p, [[line(0, 'b3d4')], [line(0, 'd5d4')]], {}, 'w', 1);
    r.moves[0].cls = 'brilliant';
    r.rules = 3;
    expect(regrade(r)).toBe(true);
    expect(r.moves[0].cls).toBe('best');
  });
  it('does not hide a blunder behind the opening book', () => {
    const pgn = '1. f3 e5 2. g4 Qh4# 0-1';
    const p = prepare(pgn);
    const evals: Line[][] = [[line(20, 'e2e4')], [line(-30, 'e7e5')], [line(-40, 'd2d4')], [{ score: { type: 'mate', v: -1 }, pv: ['d8h4'], depth: 9 }], p.positions[4] as Line[]];
    const book = Object.fromEntries(p.moves.map((m) => [epd(m.after), 'Barnes Opening']));
    const r = buildReview(fromPgn(pgn), p, evals, book, 'w', 1);
    expect(r.moves.map((m) => m.cls)).toEqual(['book', 'book', 'blunder', 'best']);
    expect(r.opening).toBe('Barnes Opening');
    for (const m of r.moves) m.cls = 'book';
    r.rules = 2;
    regrade(r);
    expect(r.moves.map((m) => m.cls)).toEqual(['book', 'book', 'blunder', 'best']);
  });
  it('explains a stalemate that threw away the win', () => {
    const pgn = '[SetUp "1"]\n[FEN "8/k1P5/2K5/8/8/8/8/8 w - - 0 1"]\n\n1. c8=Q *';
    const p = prepare(pgn);
    const r = buildReview(fromPgn(pgn), p, [[{ score: { type: 'mate', v: 4 }, pv: ['c7c8r'], depth: 9 }], p.positions[1] as Line[]], {}, 'w', 1);
    expect(r.moves[0].cls).toBe('blunder');
    expect(explain(r.moves[0])).toMatch(/draw.*c8=R/);
  });
  it('explains bad input', async () => {
    expect(() => fromPgn('hello')).toThrow();
    await expect(openInput('https://www.chess.com/game/live/123456789', '')).rejects.toThrow('username');
    await expect(openInput('https://example.com/x', '')).rejects.toThrow('Unknown link');
  });
  it('formats time controls and API results', () => {
    expect(['600', '180+2', '30', '1/86400', '-'].map(formatTimeControl)).toEqual(['10 min', '3+2', '30 sec', '1 day/move', '']);
    const side = (result: string) => ({ username: 'x', rating: 1, result });
    const g = { url: 'u', end_time: 0, time_control: '600', rules: 'chess', white: side('agreed'), black: side('agreed') };
    expect(fromApi(g).result).toBe('½-½');
  });
});

it('puts what each line shows beside that line', () => {
  setLang('en');
  const fenBefore = '8/R7/6k1/2pp4/P7/2P1r3/1P4KP/8 w - - 0 39';
  const m = {
    color: 'w', san: 'a5', uci: 'a4a5', cls: 'mistake', loss: 20, before: cp(390), after: cp(120), fenBefore, fenAfter: new Chess(fenBefore).move('a5').after, best: { uci: 'a7d7', san: 'Rd7' },
    bestLine: ['Rd7', 'Re2+', 'Kg3', 'Rxb2', 'Rd6+', 'Kf7', 'Rxd5', 'Ra2', 'Rxc5', 'Rxa4'], replyLine: ['Re2+', 'Kg3', 'Rxb2', 'Rc7', 'd4', 'Rxc5', 'Rb3', 'Kf4', 'dxc3'],
  } as unknown as ReviewedMove;
  expect(beside(m)).toEqual({ played: 'After a5 it costs a pawn: 43...dxc3.', better: 'After Rd7 nothing is lost in the end: 40...Rxb2, then 42.Rxd5.' });
  // Where only the evaluation differs there is nothing to put beside them.
  expect(beside({ ...m, bestLine: ['Rd7'], replyLine: ['Kf6'] })).toBeNull();
});
