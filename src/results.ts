import { Chess } from 'chess.js';
import { MODES, modeOf, type Mode } from './sources';
import type { Color, Game } from './types';

export const PERIODS = { week: 7, month: 30, quarter: 90, year: 365, all: 0 } as const;
export type Period = keyof typeof PERIODS;

/** Start of the period, or null for all time. */
export function since(period: Period, now = Date.now()): Date | null {
  return PERIODS[period] ? new Date(now - PERIODS[period] * 86_400_000) : null;
}

/** Games without a date only belong to "all time". */
export const inPeriod = (g: Game, from: Date | null) => !from || (!!g.date && new Date(g.date) >= from);

export const playerSide = (g: Game, nick: string): Color | null =>
  g.white.toLowerCase() === nick ? 'w' : g.black.toLowerCase() === nick ? 'b' : null;

export const ENDINGS = [
  'checkmate', 'resignation', 'time', 'abandoned', 'agreement', 'repetition', 'stalemate', 'insufficient', 'fifty', 'other',
] as const;
export type Ending = (typeof ENDINGS)[number];

/** Result codes of the chess.com API. */
const CODES: Record<string, Ending> = {
  checkmated: 'checkmate',
  resigned: 'resignation',
  timeout: 'time',
  abandoned: 'abandoned',
  agreed: 'agreement',
  repetition: 'repetition',
  stalemate: 'stalemate',
  insufficient: 'insufficient',
  timevsinsufficient: 'insufficient',
  '50move': 'fifty',
};

/** For games saved before the code was kept, and for pasted ones: the Termination header. Whole phrases, as it also holds a player name. */
const WORDS: [RegExp, Ending][] = [
  [/insufficient material/i, 'insufficient'],
  [/ on time|^time forfeit/i, 'time'],
  [/by checkmate/i, 'checkmate'],
  [/by resignation/i, 'resignation'],
  [/game abandoned|^abandoned/i, 'abandoned'],
  [/by agreement/i, 'agreement'],
  [/by repetition/i, 'repetition'],
  [/by stalemate/i, 'stalemate'],
  [/by 50/i, 'fifty'],
];

/** Replaying a game takes a millisecond or more and the statistics are redrawn often. */
const replayed = new WeakMap<Game, Ending>();

function finalPosition(g: Game): Ending {
  const chess = new Chess();
  try {
    chess.loadPgn(g.pgn);
  } catch {
    return 'other';
  }
  if (chess.isCheckmate()) return 'checkmate';
  if (chess.isStalemate()) return 'stalemate';
  // These positions can also be played on, so they only explain a draw.
  if (g.result !== '½-½') return 'other';
  if (chess.isInsufficientMaterial()) return 'insufficient';
  if (chess.isThreefoldRepetition()) return 'repetition';
  return chess.isDrawByFiftyMoves() ? 'fifty' : 'other';
}

export function endingOf(g: Game): Ending {
  if (g.ending && CODES[g.ending]) return CODES[g.ending];
  const header = /\[Termination "([^"]*)"\]/.exec(g.pgn)?.[1] ?? '';
  const found = WORDS.find(([words]) => words.test(header));
  if (found) return found[1];
  const ending = replayed.get(g) ?? finalPosition(g);
  replayed.set(g, ending);
  return ending;
}

export type Tally = { won: number; drawn: number; lost: number };
export const total = (x: Tally) => x.won + x.drawn + x.lost;
/** Share of points, draws counting half. */
export const share = (x: Tally) => (total(x) ? ((x.won + x.drawn / 2) / total(x)) * 100 : 0);

export type Results = {
  all: Tally;
  byColor: Record<Color, Tally>;
  endings: { ending: Ending; tally: Tally }[];
  /** First and last rating in the period, per mode. */
  ratings: { mode: Mode; from: number; to: number }[];
};

const empty = (): Tally => ({ won: 0, drawn: 0, lost: 0 });

/** Win, draw and loss counts. Needs no engine, so it covers every loaded game. */
export function tally(games: Game[], sideOf: (g: Game) => Color | null): Results {
  const all = empty();
  const byColor = { w: empty(), b: empty() };
  const endings = new Map<Ending, Tally>();
  const ratings = new Map<Mode, { from: number; to: number }>();

  for (const g of [...games].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''))) {
    const side = sideOf(g);
    if (!side) continue;
    const key = g.result === '½-½' ? 'drawn' : g.result === '1-0' ? (side === 'w' ? 'won' : 'lost') : g.result === '0-1' ? (side === 'b' ? 'won' : 'lost') : null;
    if (!key) continue; // Unfinished.
    const mode = modeOf(g.timeControl);
    const elo = side === 'w' ? g.whiteElo : g.blackElo;
    if (mode && elo) ratings.set(mode, { from: ratings.get(mode)?.from ?? elo, to: elo });

    const ending = endingOf(g);
    if (!endings.has(ending)) endings.set(ending, empty());
    for (const t of [all, byColor[side], endings.get(ending)!]) t[key]++;
  }
  return {
    all,
    byColor,
    endings: ENDINGS.filter((e) => endings.has(e)).map((ending) => ({ ending, tally: endings.get(ending)! })),
    ratings: MODES.filter((m) => ratings.has(m)).map((mode) => ({ mode, ...ratings.get(mode)! })),
  };
}
