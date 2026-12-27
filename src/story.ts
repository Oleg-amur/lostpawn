import { endingOf } from './results';
import { isError, winFor } from './review';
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
  return r.moves
    .filter((m) => worth(m))
    .sort((a, b) => worth(b) - worth(a))
    .slice(0, MOMENTS)
    .sort((a, b) => a.ply - b.ply);
}
