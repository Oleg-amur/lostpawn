import { DEFAULT_POSITION } from 'chess.js';
import { epd, findMotifs, gameAccuracy, isError, lineGap, winFor, winWhite } from './review';
import { endingOf, inPeriod } from './results';
import { MODES, modeOf, parseClock, type Mode } from './sources';
import type { Color, Game, Review, ReviewedMove, Score } from './types';

export type Spot = 'opening' | 'middlegame' | 'endgame' | 'plenty' | 'half' | 'low' | 'fast' | 'normal' | 'slow';
export type Bucket = { spot: Spot; moves: number; errors: number };

export type Motif = 'allowedMate' | 'lostPiece' | 'forked' | 'missedMate' | 'missedCapture' | 'missedFork' | 'lostPawn' | 'lostLater' | 'missedLater' | 'other';

export type Mine = { review: Review; side: Color; score: 0 | 0.5 | 1 | null };

export type Insight = { kind: 'few' } | { kind: 'even' } | { kind: 'worst'; bucket: Bucket };

export type Stats = {
  games: Mine[];
  accuracy: number;
  phases: Bucket[];
  /** Average accuracy by phase over the games that reached it. */
  phaseAccuracy: { phase: Phase; games: number; accuracy: number }[];
  clock: Bucket[];
  thinking: Bucket[];
  motifs: { motif: Motif; count: number; /** In how many games. */ games: number }[];
  /** Games with a winning position at some point, and how many of them were won. */
  winning: { had: number; won: number };
  /** Games lost on time, and how many of them were not worse on the board. */
  flagged: { games: number; notWorse: number };
  /**
   * `scored` leaves out unfinished games. `accuracy` covers the opening only, and `after` is the
   * player's average win probability at its end.
   */
  openings: { name: string; side: Color; games: number; scored: number; points: number; accuracy: number; after: number }[];
  brilliant: { review: Review; move: ReviewedMove }[];
  /** Later half of the last unbroken run of reviewed games against the earlier half; missing until both have enough games. */
  change?: { games: number; /** The earlier half and the later one. */ accuracy: [number, number]; errors: [number, number]; /** What was compared, oldest first. */ run: Mine[]; /** Games by time control in each half, when these differ so much that the figures say little about the play. */ mixed?: [Tally, Tally] };
  /** Mistakes per 100 moves over everything. */
  average: number;
  insight: Insight;
};

/** Which side of a review the user played: as they said themselves, or else by name. */
export function sideOf(r: Review, nick: string): Color | null {
  if (r.own !== undefined) return r.own ? r.side : null;
  if (r.game.white.toLowerCase() === nick) return 'w';
  if (r.game.black.toLowerCase() === nick) return 'b';
  return nick ? null : r.side;
}

/** Reviewed games of this player, oldest first. */
export function mine(reviews: Iterable<Review>, nick: string, mode: Mode | '', since: Date | null = null): Mine[] {
  const out: Mine[] = [];
  for (const review of reviews) {
    const side = sideOf(review, nick.toLowerCase());
    if (!side || !inPeriod(review.game, since) || (mode && modeOf(review.game.timeControl) !== mode)) continue;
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

/** Accuracy of each side, missing when it made too few moves to tell. */
export type Accuracy = { w?: number; b?: number };

const PHASES = ['opening', 'middlegame', 'endgame'] as const;
export type Phase = (typeof PHASES)[number];

/** Below this a single move decides the number. */
const PHASE_MOVES = 3;

/**
 * Splits a game in three. The opening is the first ten moves, or longer while the book lasts;
 * a game set up from another position has none. Once the endgame starts, it lasts to the end.
 */
function split(r: Review): Record<Phase, ReviewedMove[]> {
  const find = (test: (m: ReviewedMove) => boolean) => {
    const i = r.moves.findIndex(test);
    return i < 0 ? r.moves.length : i;
  };
  const standard = epd(r.startFen) === epd(DEFAULT_POSITION);
  const middle = standard ? find((m) => m.cls !== 'book' && phaseOf(m.fenBefore) !== 0) : 0;
  const end = Math.max(middle, find((m) => phaseOf(m.fenBefore) === 2));
  return { opening: r.moves.slice(0, middle), middlegame: r.moves.slice(middle, end), endgame: r.moves.slice(end) };
}

function accuracyOf(moves: ReviewedMove[]): Accuracy {
  if (!moves.length) return {};
  const wins = [moves[0].before, ...moves.map((m) => m.after)].map(winWhite);
  const accuracies = moves.map((m) => m.accuracy);
  const colors = moves.map((m) => m.color);
  const side = (c: Color) => (colors.filter((x) => x === c).length < PHASE_MOVES ? undefined : gameAccuracy(wins, accuracies, colors, c));
  return { w: side('w'), b: side('b') };
}

/** The phases the game reached, with the accuracy of both sides in each. */
export function phasesOf(r: Review): { phase: Phase; accuracy: Accuracy }[] {
  const parts = split(r);
  return PHASES.filter((phase) => parts[phase].length).map((phase) => ({ phase, accuracy: accuracyOf(parts[phase]) }));
}

export type Opening = {
  /** The last book move, and the move that left the book. */
  book?: ReviewedMove;
  left?: ReviewedMove;
  /** The costliest inaccuracy or error of each side. */
  slip: { w?: ReviewedMove; b?: ReviewedMove };
  after: Score;
  /** The game ended before the opening did. */
  whole: boolean;
};

export function openingOf(r: Review): Opening | null {
  const moves = split(r).opening;
  if (!moves.length) return null;
  const slip = (c: Color) =>
    moves.filter((m) => m.color === c && (isError(m.cls) || m.cls === 'inaccuracy')).sort((a, b) => b.loss - a.loss)[0];
  const book = moves.findLast((m) => m.cls === 'book');
  return {
    book,
    left: book && r.moves[book.ply],
    slip: { w: slip('w'), b: slip('b') },
    after: moves.at(-1)!.after,
    whole: moves.length === r.moves.length,
  };
}

/** Working out a motif takes milliseconds and the page is redrawn often. A review never changes its moves. */
const known = new WeakMap<ReviewedMove, Motif>();

const seconds = (clock: string) => clock.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);

export function motifOf(m: ReviewedMove): Motif {
  const motif = known.get(m) ?? findMotif(m);
  known.set(m, motif);
  return motif;
}

function findMotif(m: ReviewedMove): Motif {
  const f = findMotifs({ ...m, bestSan: m.best?.san, reply: m.replyLine[0] });
  if (f.allowedMate) return 'allowedMate';
  if (f.lost && f.lost !== 'p') return 'lostPiece';
  if (f.forked) return 'forked';
  if (f.missedMate) return 'missedMate';
  if (f.missedCapture) return 'missedCapture';
  if (f.missedFork) return 'missedFork';
  if (f.lost) return 'lostPawn';
  const { wins, loses } = lineGap(m);
  return loses ? 'lostLater' : wins ? 'missedLater' : 'other';
}

export const rate = (b: { moves: number; errors: number }) => (b.moves ? (b.errors / b.moves) * 100 : 0);

const buckets = (...spots: Spot[]): Bucket[] => spots.map((spot) => ({ spot, moves: 0, errors: 0 }));

export function collect(games: Mine[], run = games): Stats {
  const phases = buckets('opening', 'middlegame', 'endgame');
  const phaseAccuracy = PHASES.map((phase) => ({ phase, games: 0, accuracy: 0 }));
  const clock = buckets('plenty', 'half', 'low');
  const thinking = buckets('fast', 'normal', 'slow');
  const motifs = new Map<Motif, { count: number; games: Set<Review> }>();
  const openings = new Map<string, Stats['openings'][number]>();
  const brilliant: Stats['brilliant'] = [];
  const winning = { had: 0, won: 0 };
  const flagged = { games: 0, notWorse: 0 };
  const all = { moves: 0, errors: 0 };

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
      const add = (b: { moves: number; errors: number }) => {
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
        const known = motifs.get(motif) ?? { count: 0, games: new Set() };
        motifs.set(motif, { count: known.count + 1, games: known.games.add(review) });
      }
    }
    if (hadWin && score !== null) {
      winning.had++;
      if (score === 1) winning.won++;
    }
    if (score === 0 && endingOf(review.game) === 'time') {
      flagged.games++;
      if (winFor(review.moves.at(-1)!.after, side) >= 50) flagged.notWorse++;
    }
    const byPhase = phasesOf(review);
    for (const { phase, accuracy } of byPhase) {
      const value = accuracy[side];
      const sum = phaseAccuracy.find((p) => p.phase === phase)!;
      if (value !== undefined) sum.accuracy = (sum.accuracy * sum.games + value) / ++sum.games;
    }
    const start = review.opening ? openingOf(review) : null;
    const accuracy = byPhase.find((p) => p.phase === 'opening')?.accuracy[side];
    if (review.opening && start && accuracy !== undefined) {
      const name = review.opening.split(':')[0];
      const key = `${side}${name}`;
      const o = openings.get(key) ?? { name, side, games: 0, scored: 0, points: 0, accuracy: 0, after: 0 };
      o.accuracy = (o.accuracy * o.games + accuracy) / (o.games + 1);
      o.after = (o.after * o.games + winFor(start.after, side)) / (o.games + 1);
      o.games++;
      if (score !== null) {
        o.scored++;
        o.points += score;
      }
      openings.set(key, o);
    }
  }

  return {
    games,
    accuracy: games.length ? games.reduce((sum, g) => sum + g.review.accuracy[g.side], 0) / games.length : 0,
    phases,
    phaseAccuracy,
    clock,
    thinking,
    motifs: [...motifs].map(([motif, { count, games }]) => ({ motif, count, games: games.size })).sort((a, b) => Number(a.motif === 'other') - Number(b.motif === 'other') || b.count - a.count),
    winning,
    flagged,
    openings: [...openings.values()].sort((a, b) => b.games - a.games).slice(0, 6),
    brilliant: brilliant.reverse(),
    change: change(run.filter((g) => g.review.game.date)),
    average: rate(all),
    insight: insight(games.length, rate(all), [...phases, ...clock, ...thinking]),
  };
}

/** Mistakes per 100 moves, all or of one kind. Games differ in length several times over, so counts per game mislead. */
export function mistakeRate(games: Mine[], motif?: Motif): number {
  const moves = games.flatMap(({ review, side }) => review.moves.filter((m) => m.color === side && m.cls !== 'book' && m.cls !== 'forced'));
  return rate({ moves: moves.length, errors: moves.filter((m) => isError(m.cls) && (!motif || motifOf(m) === motif)).length });
}

/** Fewer games than this in each half say more about luck than about progress. */
const HALF = 5;

/**
 * The latest reviewed games with no unreviewed one between them, oldest first. Comparing across gaps would
 * measure which games were picked for a review. `skipped` counts the gaps that keep the run too short,
 * `later` tells that newer games are not reviewed yet.
 */
export function lastRun(played: Game[], games: Mine[]): { run: Mine[]; skipped: number; later: boolean } {
  const reviewed = new Map(games.map((g) => [g.review.game.id, g]));
  const order = played.filter((g) => g.date).sort((a, b) => b.date!.localeCompare(a.date!));
  const from = order.findIndex((g) => reviewed.has(g.id));
  if (from < 0) return { run: [], skipped: 0, later: false };
  const gap = order.findIndex((g, i) => i > from && !reviewed.has(g.id));
  const last = order.slice(from, gap < 0 ? undefined : gap);
  const oldest = order.findLastIndex((g) => reviewed.has(g.id));
  const skipped = order.slice(from, Math.min(oldest, from + 2 * HALF)).filter((g) => !reviewed.has(g.id)).length;
  return { run: last.map((g) => reviewed.get(g.id)!).reverse(), skipped, later: from > 0 };
}

/** Reviewed games with an unreviewed one right before them. */
export function afterGaps(played: Game[], games: Mine[]): Set<string> {
  const reviewed = new Set(games.map((g) => g.review.game.id));
  const order = played.filter((g) => g.date).sort((a, b) => a.date!.localeCompare(b.date!));
  return new Set(order.filter((g, i) => i && reviewed.has(g.id) && !reviewed.has(order[i - 1].id)).map((g) => g.id));
}

type Tally = Partial<Record<Mode | 'unknown', number>>;
const MIXED = 0.3;
/** Blitz has more mistakes than rapid, so a half with more blitz looks worse with the same play. */
function mixed(a: Mine[], b: Mine[]): [Tally, Tally] | undefined {
  const [x, y] = [a, b].map((games) => {
    const sum: Tally = {};
    for (const { review } of games) {
      const mode = modeOf(review.game.timeControl) ?? 'unknown';
      sum[mode] = (sum[mode] ?? 0) + 1;
    }
    return sum;
  });
  const moved = ([...MODES, 'unknown'] as const).reduce((sum, m) => sum + Math.max(0, (x[m] ?? 0) - (y[m] ?? 0)), 0);
  return moved / a.length >= MIXED ? [x, y] : undefined;
}

function change(games: Mine[]): Stats['change'] {
  const half = Math.min(20, Math.floor(games.length / 2));
  if (half < HALF) return undefined;
  const mean = (list: Mine[], of: (g: Mine) => number) => list.reduce((sum, g) => sum + of(g), 0) / list.length;
  const both = (of: (list: Mine[]) => number): [number, number] => [of(games.slice(-2 * half, -half)), of(games.slice(-half))];
  return { games: half, run: games, mixed: mixed(games.slice(-2 * half, -half), games.slice(-half)), accuracy: both((list) => mean(list, (g) => g.review.accuracy[g.side])), errors: both((list) => mistakeRate(list)) };
}

/** Names the weakest spot, but only when there is enough data to mean something. */
function insight(games: number, average: number, spots: Bucket[]): Insight {
  if (games < 10) return { kind: 'few' };
  const worst = spots.filter((b) => b.moves >= 40 && b.errors >= 5).sort((a, b) => rate(b) - rate(a))[0];
  return worst && rate(worst) >= average * 1.25 ? { kind: 'worst', bucket: worst } : { kind: 'even' };
}
