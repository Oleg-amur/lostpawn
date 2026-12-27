import { findMotifs, isError, winFor } from './review';
import { modeOf, parseClock, type Mode } from './sources';
import type { Color, Review, ReviewedMove } from './types';

export type Bucket = { label: string; moves: number; errors: number };

export const MOTIFS = {
  allowedMate: 'Пропустил мат',
  lostPiece: 'Отдал фигуру',
  forked: 'Попал под двойной удар',
  missedMate: 'Не увидел свой мат',
  missedCapture: 'Не забрал материал',
  missedFork: 'Не увидел свой двойной удар',
  lostPawn: 'Отдал пешку',
  other: 'Остальное',
} as const;
export type Motif = keyof typeof MOTIFS;

export type Mine = { review: Review; side: Color; score: 0 | 0.5 | 1 | null };

export type Stats = {
  games: Mine[];
  won: number;
  drawn: number;
  lost: number;
  accuracy: number;
  errorsPerGame: number;
  phases: Bucket[];
  clock: Bucket[];
  thinking: Bucket[];
  motifs: { motif: Motif; count: number }[];
  /** Games with a winning position at some point, and how many of them were won. */
  winning: { had: number; won: number };
  openings: { name: string; side: Color; games: number; points: number; accuracy: number }[];
  brilliant: { review: Review; move: ReviewedMove }[];
  insight: string;
};

export function sideOf(r: Review, nick: string): Color | null {
  if (!nick) return r.side;
  if (r.game.white.toLowerCase() === nick) return 'w';
  if (r.game.black.toLowerCase() === nick) return 'b';
  return null;
}

/** Reviewed games of this player, oldest first. */
export function mine(reviews: Iterable<Review>, nick: string, mode: Mode | ''): Mine[] {
  const out: Mine[] = [];
  for (const review of reviews) {
    const side = sideOf(review, nick.toLowerCase());
    if (!side || (mode && modeOf(review.game.timeControl) !== mode)) continue;
    const { result } = review.game;
    const score = result === '½-½' ? 0.5 : result === '1-0' ? (side === 'w' ? 1 : 0) : result === '0-1' ? (side === 'b' ? 1 : 0) : null;
    out.push({ review, side, score });
  }
  return out.sort((a, b) => (a.review.game.date ?? '').localeCompare(b.review.game.date ?? ''));
}

export function phaseOf(fen: string): 0 | 1 | 2 {
  const [board, , , , , move] = fen.split(' ');
  // Six pieces or fewer besides kings and pawns: the endgame, same border Lichess uses.
  if ((board.match(/[nbrq]/gi) ?? []).length <= 6) return 2;
  return Number(move) <= 10 ? 0 : 1;
}

const seconds = (clock: string) => clock.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);

export function motifOf(m: ReviewedMove): Motif {
  const f = findMotifs({ ...m, bestSan: m.best?.san, reply: m.replyLine[0] });
  if (f.allowedMate) return 'allowedMate';
  if (f.lost && f.lost !== 'p') return 'lostPiece';
  if (f.forked) return 'forked';
  if (f.missedMate) return 'missedMate';
  if (f.missedCapture) return 'missedCapture';
  if (f.missedFork) return 'missedFork';
  return f.lost ? 'lostPawn' : 'other';
}

export const rate = (b: { moves: number; errors: number }) => (b.moves ? (b.errors / b.moves) * 100 : 0);

const buckets = (...labels: string[]): Bucket[] => labels.map((label) => ({ label, moves: 0, errors: 0 }));

export function collect(games: Mine[]): Stats {
  const phases = buckets('Дебют', 'Миттельшпиль', 'Эндшпиль');
  const clock = buckets('Больше половины', 'От 20% до половины', 'Меньше 20%');
  const thinking = buckets('До 3 секунд', '3–15 секунд', 'Дольше 15 секунд');
  const motifs = new Map<Motif, number>();
  const openings = new Map<string, { name: string; side: Color; games: number; points: number; accuracy: number }>();
  const brilliant: Stats['brilliant'] = [];
  const winning = { had: 0, won: 0 };
  const all: Bucket = { label: '', moves: 0, errors: 0 };

  for (const { review, side, score } of games) {
    const tc = parseClock(review.game.timeControl);
    let left = tc?.base;
    let hadWin = false;
    for (const m of review.moves) {
      if (m.color !== side) continue;
      hadWin ||= winFor(m.before, side) >= 85;
      if (m.cls === 'brilliant') brilliant.push({ review, move: m });
      const before = left;
      const after = m.clock && tc ? seconds(m.clock) : undefined;
      left = after;
      // Theory and only moves say nothing about how someone plays.
      if (m.cls === 'book' || m.cls === 'forced') continue;
      const error = isError(m.cls);
      const add = (b: Bucket) => {
        b.moves++;
        if (error) b.errors++;
      };
      add(all);
      add(phases[phaseOf(m.fenBefore)]);
      if (tc && before !== undefined && after !== undefined) {
        const share = before / tc.base;
        add(clock[share > 0.5 ? 0 : share >= 0.2 ? 1 : 2]);
        const spent = before - after + tc.inc;
        add(thinking[spent < 3 ? 0 : spent <= 15 ? 1 : 2]);
      }
      if (error) {
        const motif = motifOf(m);
        motifs.set(motif, (motifs.get(motif) ?? 0) + 1);
      }
    }
    if (hadWin && score !== null) {
      winning.had++;
      if (score === 1) winning.won++;
    }
    if (review.opening) {
      const name = review.opening.split(':')[0];
      const key = `${side}${name}`;
      const o = openings.get(key) ?? { name, side, games: 0, points: 0, accuracy: 0 };
      o.accuracy = (o.accuracy * o.games + review.accuracy[side]) / (o.games + 1);
      o.games++;
      o.points += score ?? 0;
      openings.set(key, o);
    }
  }

  const count = (s: number) => games.filter((g) => g.score === s).length;
  return {
    games,
    won: count(1),
    drawn: count(0.5),
    lost: count(0),
    accuracy: games.length ? games.reduce((sum, g) => sum + g.review.accuracy[g.side], 0) / games.length : 0,
    errorsPerGame: games.length ? all.errors / games.length : 0,
    phases,
    clock,
    thinking,
    motifs: [...motifs].map(([motif, n]) => ({ motif, count: n })).sort((a, b) => Number(a.motif === 'other') - Number(b.motif === 'other') || b.count - a.count),
    winning,
    openings: [...openings.values()].sort((a, b) => b.games - a.games).slice(0, 6),
    brilliant: brilliant.reverse(),
    insight: insight(games.length, all, [
      ...phases.map((b, i) => ({ ...b, where: ['в дебюте', 'в миттельшпиле', 'в эндшпиле'][i] })),
      ...clock.map((b, i) => ({ ...b, where: ['пока времени ещё много', 'когда осталось меньше половины времени', 'когда осталось меньше 20% времени'][i] })),
      ...thinking.map((b, i) => ({ ...b, where: ['когда ходишь быстрее 3 секунд', 'когда думаешь 3–15 секунд', 'когда думаешь дольше 15 секунд'][i] })),
    ]),
  };
}

/** Names the weakest spot, but only when there is enough data to mean something. */
function insight(games: number, all: Bucket, spots: (Bucket & { where: string })[]): string {
  if (games < 10) return `Разобрано партий: ${games}. Выводам можно верить примерно с десяти.`;
  const worst = spots.filter((b) => b.moves >= 40 && b.errors >= 5).sort((a, b) => rate(b) - rate(a))[0];
  if (!worst || rate(worst) < rate(all) * 1.25) return 'Явного слабого места нет: ошибки распределены ровно.';
  return `Чаще всего ошибаешься ${worst.where}: ${rate(worst).toFixed(0)} ошибок на 100 ходов, а в среднем ${rate(all).toFixed(0)}.`;
}
