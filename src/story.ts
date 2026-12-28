import { endingOf } from './results';
import { Chess } from 'chess.js';
import { concrete } from './explain';
import { isError, lineGain, winFor } from './review';
import type { Color, Review, ReviewedMove } from './types';

export type StoryKind =
  | 'flagged' | 'flaggedWorse' | 'resignedEarly' | 'threw' | 'lost' | 'lostSlowly'
  | 'rivalFlagged' | 'rivalFlaggedWorse' | 'rivalResigned' | 'comeback' | 'won' | 'wonSlowly'
  | 'missedWin' | 'saved' | 'evenDraw';

export type Story = { kind: StoryKind; move?: ReviewedMove };

const WINNING = 85;
const LOSING = 15;

/** The game in one sentence, from the user's side: how it was decided and by which move. */
export function storyOf(r: Review): Story | null {
  const { result } = r.game;
  if (result === '*') return null;
  const wins = [r.moves[0].before, ...r.moves.map((m) => m.after)].map((s) => winFor(s, r.side));
  // The final position of a finished game is the result itself, not a chance someone had.
  const played = r.moves.at(-1)!.after.type === 'over' ? wins.slice(0, -1) : wins;
  const peak = Math.max(...played);
  const low = Math.min(...played);
  const last = wins.at(-1)!;
  const rival: Color = r.side === 'w' ? 'b' : 'w';

  if (result === '½-½') {
    if (peak >= WINNING) return { kind: 'missedWin', move: turningPoint(r, wins, r.side, 75, 60) };
    return { kind: low <= LOSING ? 'saved' : 'evenDraw' };
  }
  const ending = endingOf(r.game);
  if (result === (r.side === 'w' ? '1-0' : '0-1')) {
    if (ending === 'time' && last <= 50) return { kind: 'rivalFlagged' };
    const move = turningPoint(r, wins.map((w) => 100 - w), rival, 45, 25);
    if (ending === 'time') return { kind: 'rivalFlaggedWorse', move };
    if (last <= 75) return ending === 'resignation' ? { kind: 'rivalResigned' } : null;
    return { kind: low <= LOSING ? 'comeback' : move ? 'won' : 'wonSlowly', move };
  }
  if (ending === 'time' && last >= 50) return { kind: 'flagged' };
  const move = turningPoint(r, wins, r.side, 45, 25);
  if (ending === 'time') return { kind: 'flaggedWorse', move };
  if (last >= 25) return ending === 'resignation' ? { kind: 'resignedEarly' } : null;
  return { kind: move ? (peak >= WINNING ? 'threw' : 'lost') : 'lostSlowly', move };
}

/**
 * The costliest move of `who` between the last time they stood at `from` and the moment they fell
 * below `to`. Nothing when they never fell that low or slid down without one serious mistake.
 */
function turningPoint(r: Review, wins: number[], who: Color, from: number, to: number): ReviewedMove | undefined {
  const start = wins.findLastIndex((w) => w >= from);
  if (start < 0) return undefined;
  const fell = wins.findIndex((w, i) => i > start && w < to);
  if (fell < 0) return undefined;
  const span = r.moves.slice(start, fell);
  return span.filter((m) => m.color === who && isError(m.cls)).sort((a, b) => b.loss - a.loss)[0];
}

const MOMENTS = 5;
const ENOUGH = 3;

type Capture = { piece: string; square: string; ply: number };

const lineOf = (m: ReviewedMove, lost: boolean) => (!lost ? m.bestLine : m.replyLine.length ? [m.san, ...m.replyLine] : []);

function captures(m: ReviewedMove, line: string[]): Capture[] {
  const chess = new Chess(m.fenBefore);
  return line.map((san) => chess.move(san)).flatMap((x, i) => (x.captured ? [{ piece: x.captured, square: x.to, ply: m.ply + i }] : []));
}

/** The later mistake is the one before it once more: the piece it loses, or fails to take, falls the same way in the earlier line. */
function repeats(a: ReviewedMove, b: ReviewedMove): boolean {
  if (a.color !== b.color || b.ply - a.ply > 6 || !isError(a.cls) || !isError(b.cls)) return false;
  return [true, false].some((lost) => {
    const [gainA, gainB] = [a, b].map((m) => lineGain(m.fenBefore, lineOf(m, lost), m.color));
    if (lost ? gainA.gain >= 0 || gainB.gain >= 0 : gainA.gain <= 0 || gainB.gain <= 0) return false;
    const end = captures(b, gainB.line).at(-1);
    return !!end && captures(a, lineOf(a, lost)).some((x) => x.ply === end.ply && x.square === end.square && x.piece === end.piece);
  });
}

/** The few moves worth looking at: what decided the game, then the user's own errors and finds, then the rival's errors. */
export function keyMoments(r: Review): ReviewedMove[] {
  const decisive = storyOf(r)?.move;
  const worth = (m: ReviewedMove) => {
    if (m === decisive) return 1000;
    if (m.cls === 'brilliant') return 500;
    const mine = r.own === false || m.color === r.side;
    if (isError(m.cls)) return mine ? 100 + m.loss : m.loss;
    return m.cls === 'great' && mine ? 5 : 0;
  };
  // Of one tactic only the first move is shown, unless a later one decided the game.
  const picked: ReviewedMove[] = [];
  for (const m of r.moves) {
    if (!worth(m)) continue;
    const same = picked.findIndex((p) => repeats(p, m));
    if (same < 0) picked.push(m);
    else if (m === decisive) picked[same] = m;
  }
  // A swing that only the evaluation shows teaches little: it is left to the list of moves when enough others explain themselves.
  const clear = picked.filter((m) => m === decisive || !isError(m.cls) || concrete(m));
  return (clear.length >= ENOUGH ? clear : picked)
    .sort((a, b) => worth(b) - worth(a))
    .slice(0, MOMENTS)
    .sort((a, b) => a.ply - b.ply);
}
