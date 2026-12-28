import { Chess, type Color as ChessColor, type Move, type PieceSymbol, type Square } from 'chess.js';
import type { Position } from './engine';
import { t } from './i18n';
import type { Cls, Color, Game, Line, Review, ReviewedMove, Score } from './types';

export const VALUE: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
export const epd = (fen: string) => fen.split(' ').slice(0, 4).join(' ');
const other = (c: Color): Color => (c === 'w' ? 'b' : 'w');

// ---------- scores ----------

/** White's win probability in percent. Same curve Lichess uses. */
export function winWhite(s: Score): number {
  if (s.type === 'over') return 50 + 50 * s.v;
  if (s.type === 'mate') return s.v > 0 ? 100 : 0;
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * s.v)) - 1);
}

export const winFor = (s: Score, c: Color) => (c === 'w' ? winWhite(s) : 100 - winWhite(s));

/** The score that gives White this win probability, for showing averages. Ends at ten pawns. */
export function scoreAt(win: number): Score {
  const w = Math.max(2.5, Math.min(97.5, win));
  return { type: 'cp', v: Math.log(w / (100 - w)) / 0.00368208 };
}

export function formatScore(s: Score): string {
  if (s.type === 'over') return s.v === 0 ? '½' : '#';
  if (s.type === 'mate') return `${s.v < 0 ? '-' : ''}M${Math.abs(s.v)}`;
  const pawns = s.v / 100;
  return `${pawns > 0 ? '+' : ''}${pawns.toFixed(1)}`;
}

/** Mate length for `c`, or 0 when that side has no forced mate. */
export const mateFor = (s: Score, c: Color) => (s.type === 'mate' && s.v > 0 === (c === 'w') ? Math.abs(s.v) : 0);

function moveAccuracy(loss: number): number {
  const raw = 103.1668100711649 * Math.exp(-0.04354415386753951 * loss) - 3.166924740191411 + 1;
  return Math.max(0, Math.min(100, raw));
}

/** Lichess game accuracy: mean of a volatility-weighted average and a harmonic one. */
export function gameAccuracy(wins: number[], accuracies: number[], colors: Color[], c: Color): number {
  const size = Math.max(2, Math.min(8, Math.floor(accuracies.length / 10)));
  let weighted = 0;
  let weights = 0;
  let inverse = 0;
  let n = 0;
  accuracies.forEach((acc, i) => {
    if (colors[i] !== c) return;
    const end = Math.max(size, i + 2);
    const window = wins.slice(end - size, end);
    const mean = window.reduce((a, b) => a + b, 0) / window.length;
    const sd = Math.sqrt(window.reduce((a, b) => a + (b - mean) ** 2, 0) / window.length);
    const w = Math.max(0.5, Math.min(12, sd));
    weighted += acc * w;
    weights += w;
    inverse += 1 / Math.max(1, acc);
    n++;
  });
  return n ? (weighted / weights + n / inverse) / 2 : 0;
}

// ---------- tactics ----------

/** Captures in short notation. chess.js works out every move again for each detailed one, so only those that are needed get details. */
const captures = (chess: Chess, sq: Square | '' = '') => chess.moves().filter((san) => san.includes(`x${sq}`));

/** Material the side to move wins by capturing on `sq`, both sides using the cheapest attacker. */
function exchange(chess: Chess, sq: Square): number {
  const worth = (san: string) => VALUE[(/^[KQRBN]/.test(san) ? san[0].toLowerCase() : 'p') as PieceSymbol];
  const [cheapest] = captures(chess, sq).sort((a, b) => worth(a) - worth(b));
  return cheapest ? captureGain(chess, cheapest).gain : 0;
}

function captureGain(chess: Chess, take: Move | string): { gain: number; move: Move } {
  const move = chess.move(take);
  const taken = VALUE[move.captured!] + (move.promotion ? VALUE[move.promotion] - 1 : 0);
  const back = exchange(chess, move.to);
  chess.undo();
  return { gain: Math.max(0, taken - back), move };
}

/** What the side to move wins on a square; `possible` when anything can be taken there at all. */
export function captureOn(fen: string, sq: Square): { possible: boolean; gain: number } {
  const chess = new Chess(fen);
  return { possible: captures(chess, sq).length > 0, gain: exchange(chess, sq) };
}

/** The same position with the other side to move. */
export function passed(fen: string): string {
  const parts = fen.split(' ');
  parts[1] = parts[1] === 'w' ? 'b' : 'w';
  parts[3] = '-';
  return parts.join(' ');
}

/** The most profitable capture for the side to move, counting recaptures. */
export function bestCapture(fen: string): { gain: number; move?: Move } {
  const chess = new Chess(fen);
  let best: { gain: number; move?: Move } = { gain: 0 };
  for (const san of captures(chess)) {
    const found = captureGain(chess, san);
    if (found.gain > best.gain) best = found;
  }
  return best;
}

/** Pieces the just-moved piece attacks profitably at once, when there are at least two, the most valuable first. */
export function forked(fen: string, from: Square, by: Color): { type: PieceSymbol; square: Square }[] {
  const chess = new Chess(fen);
  const attacker = chess.get(from);
  if (!attacker) return [];
  const targets: { type: PieceSymbol; square: Square }[] = [];
  for (const row of chess.board()) {
    for (const p of row) {
      if (!p || p.color === by || p.type === 'p') continue;
      if (!chess.attackers(p.square, by as ChessColor).includes(from)) continue;
      const defended = chess.attackers(p.square, p.color).length > 0;
      if (p.type === 'k' || VALUE[p.type] > VALUE[attacker.type] || !defended) targets.push({ type: p.type, square: p.square });
    }
  }
  // A fork by a piece that can simply be taken is not a fork.
  if (exchange(chess, from) > 0) return [];
  return targets.length > 1 ? targets.sort((a, b) => VALUE[b.type] - VALUE[a.type]) : [];
}

export const forkTargets = (fen: string, from: Square, by: Color): PieceSymbol[] => forked(fen, from, by).map((p) => p.type);

function material(chess: Chess, c: Color): number {
  let sum = 0;
  for (const p of chess.board().flat()) if (p && p.type !== 'k') sum += p.color === c ? VALUE[p.type] : -VALUE[p.type];
  return sum;
}

/**
 * Material `c` wins (or loses, below zero) by the end of a line, in pawns, and the moves it takes.
 * Only what is off the board counts, and only as far as the next capture does not undo it: a line
 * can stop in the middle of an exchange.
 */
export function lineGain(fen: string, sans: string[], c: Color): Gain {
  const key = `${fen}|${sans.join(' ')}|${c}`;
  let gain = gains.get(key);
  if (!gain) {
    if (gains.size >= 50) gains.clear();
    gains.set(key, (gain = countGain(fen, sans, c)));
  }
  return gain;
}

type Gain = { readonly gain: number; readonly line: string[] };
/** The reasons for one move ask about the same two lines several times over. */
const gains = new Map<string, Gain>();

function countGain(fen: string, sans: string[], c: Color): Gain {
  const chess = new Chess(fen);
  const start = material(chess, c);
  const raw: number[] = [];
  for (const san of sans) {
    chess.move(san);
    raw.push(material(chess, c) - start);
  }
  if (!raw.length) return { gain: 0, line: [] };
  const open = bestCapture(chess.fen()).gain;
  const last = raw.at(-1)!;
  const next = last + (chess.turn() === c ? open : -open);
  const gain = last > 0 ? Math.max(0, Math.min(last, next)) : Math.min(0, Math.max(last, next));
  // The point from which the material on the board stays won or lost.
  let end = raw.length;
  while (end > 1 && (gain > 0 ? raw[end - 2] >= gain : raw[end - 2] <= gain)) end--;
  return { gain, line: sans.slice(0, end) };
}

/** Material that parts the better line from the one played, when no single tactic explains the mistake. */
export function lineGap(m: ReviewedMove): { wins?: ReturnType<typeof lineGain>; loses?: ReturnType<typeof lineGain> } {
  const better = lineGain(m.fenBefore, m.bestLine, m.color);
  const played = lineGain(m.fenBefore, [m.san, ...m.replyLine], m.color);
  if (better.gain <= played.gain) return {};
  return { wins: better.gain > 0 ? better : undefined, loses: played.gain < 0 ? played : undefined };
}

/** What a move threatens to win next, unless that could be taken already. */
export function threat(fenBefore: string, uci: string): { piece: PieceSymbol; san: string; next: string } | null {
  const chess = new Chess(fenBefore);
  chess.move(uci);
  if (chess.inCheck()) return null;
  const { gain, move } = bestCapture(passed(chess.fen()));
  return move && gain > Math.max(1, bestCapture(fenBefore).gain) ? { piece: move.captured!, san: move.san, next: move.lan } : null;
}

/** Book moves in a position, the ones with the most book continuations first. */
export function bookMoves(fen: string, book: Record<string, string>): { uci: string; san: string; name: string }[] {
  const next = (from: string) => new Chess(from).moves({ verbose: true }).filter((m) => book[epd(m.after)] !== undefined);
  return next(fen)
    .map((m) => ({ uci: m.lan, san: m.san, name: book[epd(m.after)], weight: next(m.after).length }))
    .sort((a, b) => b.weight - a.weight)
    .map(({ uci, san, name }) => ({ uci, san, name }));
}

export function toSan(fen: string, pv: string[], max = 6): string[] {
  const chess = new Chess(fen);
  const out: string[] = [];
  for (const uci of pv.slice(0, max)) {
    try {
      out.push(chess.move(uci).san);
    } catch {
      break;
    }
  }
  return out;
}

/** The same line as the engine writes it. */
export function toUci(fen: string, sans: string[]): string[] {
  const chess = new Chess(fen);
  return sans.map((san) => chess.move(san).lan);
}

// ---------- classification ----------

/** Bump when the rules below change: saved reviews are regraded on load. */
export const RULES = 6;

/** Standing this well (about +5) the game is won. */
const WON = 86;

/** With this much (about +7.5) without the sacrifice it was not needed, even as the best move. */
const EASY = 94;

/** Still better than this (about +0.5) after the move: a mistake that threw away less than `GIFT` is no blunder yet. */
const BETTER = 55;
const GIFT = 30;

/** In a won game only a short mating attack is worth praise; a longer mate is just winning. */
const SHORT_MATE = 5;

/** The book also names traps. A move that loses this much is a blunder there too; dubious gambits lose 5-15. */
const TRAP = 20;

/** The moves of a piece the opponent already wins that lose less than `price`; null when it is not in danger. */
function escapes(fen: string, sq: Square, price: number): Move[] | null {
  const chess = new Chess(fen);
  const piece = chess.get(sq);
  if (!piece) return null;
  // Ask what the opponent could take if it were their move now.
  let threatened: number;
  try {
    threatened = exchange(new Chess(passed(fen)), sq);
  } catch {
    return null; // The opponent's king would be in check: not a position to ask this in.
  }
  if (threatened < 2) return null;
  return chess.moves({ square: sq, verbose: true }).filter((m) => {
    const taken = m.captured ? VALUE[m.captured] : 0;
    chess.move(m);
    const lost = exchange(chess, m.to);
    chess.undo();
    return lost - taken < price;
  });
}

/**
 * The piece a move really gives up, if any. A piece that can be taken is not a sacrifice when
 * taking it loses as much elsewhere, when it was lost anyway, or when the move merely answers a check.
 * What could be won before the move as well pays for nothing: giving up a piece for it is a choice.
 */
export function sacrifice(m: { fenBefore: string; fenAfter: string; uci: string }): { piece: PieceSymbol; square: Square } | null {
  const before = new Chess(m.fenBefore);
  if (before.inCheck()) return null;
  const move = before.move(m.uci);
  if (move.promotion) return null;
  const won = move.captured ? VALUE[move.captured] : 0;

  /** What the mover then wins back. A piece that hung before the move just as well is no part of it. */
  const back = (fen: string) => {
    const { gain, move: next } = bestCapture(fen);
    if (!next || next.to === move.to) return gain;
    const hung = new Chess(m.fenBefore);
    const same = hung.get(next.to)?.type === next.captured && hung.get(next.to)?.color !== next.color;
    return same ? Math.max(0, gain - exchange(hung, next.to)) : gain;
  };
  const chess = new Chess(m.fenAfter);
  let best: { piece: PieceSymbol; square: Square; net: number } | null = null;
  for (const take of chess.moves({ verbose: true })) {
    if (!take.captured || take.captured === 'p') continue;
    const taken = VALUE[take.captured];
    if (taken - won < 2) continue;
    const net = taken - won - back(take.after);
    if (net >= 2 && net > (best?.net ?? 0)) best = { piece: take.captured, square: take.to, net };
  }
  if (!best) return null;
  const from = best.square === move.to ? move.from : best.square;
  return escapes(m.fenBefore, from, 2)?.length === 0 ? null : { piece: best.piece, square: best.square };
}

type Gradable = Omit<ReviewedMove, 'cls' | 'accuracy' | 'bestLine' | 'replyLine'>;

/** Grades a move from its scores. `prev` is the opponent's move before it. */
export function classify(m: Gradable, prev?: { loss: number; uci: string; fenBefore: string }): Cls {
  const chess = new Chess(m.fenBefore);
  if (chess.moves().length === 1) return 'forced';
  if (m.after.type === 'over' && m.after.v !== 0) return 'best';

  const before = winFor(m.before, m.color);
  const after = winFor(m.after, m.color);
  const isBest = m.best?.uci === m.uci;

  if (isBest || m.loss < 2) {
    const second = m.alt ? winFor(m.alt, m.color) : before;
    if (after >= 50) {
      const given = sacrifice(m);
      const mate = mateFor(m.after, m.color);
      // What was on offer without the sacrifice.
      const without = isBest ? second : before;
      // Holding a draw is only worth it when nothing else held it.
      const matters = after >= 55 || after - without >= 5;
      if (given && matters && without < (isBest ? EASY : WON)) return 'brilliant';
      // Giving up the moved rook or queen for a quick mate counts in a won game too, unless the
      // game was about to end just as quickly without it.
      const other = isBest ? m.alt : m.before;
      const otherMate = other ? mateFor(other, m.color) : 0;
      const quick = mate > 0 && mate <= SHORT_MATE && (!otherMate || otherMate > mate + 2);
      if (given && quick && VALUE[given.piece] >= 5 && given.square === m.uci.slice(2, 4)) return 'brilliant';
    }
    if (isBest && before - second >= 15 && second < WON && after >= 40 && !chess.inCheck()) {
      const move = chess.move(m.uci);
      const taken = prev && new Chess(prev.fenBefore).move(prev.uci);
      const recapture = move.captured && taken?.captured && taken.to === move.to;
      const obvious = move.captured && captureGain(new Chess(m.fenBefore), move).gain > 0;
      // An attacked piece that steps to the only safe square finds nothing.
      const flees = !move.captured && !/[+#]/.test(move.san) && escapes(m.fenBefore, move.from, 1)?.length === 1;
      if (!recapture && !obvious && !flees) return 'great';
    }
    return isBest ? 'best' : 'excellent';
  }

  // Miss: the opponent has just slipped and the chance went by, but nothing was lost.
  if (m.loss >= 10 && prev && prev.loss >= 10 && after >= 45) return 'miss';
  return byLoss(m.loss, after);
}

/** The grade a move gets for what it lost and what is left, both in win probability. */
export function byLoss(loss: number, left: number): Cls {
  if (loss >= 20) return left >= BETTER && loss < GIFT ? 'mistake' : 'blunder';
  return loss < 2 ? 'excellent' : loss < 5 ? 'good' : loss < 10 ? 'inaccuracy' : 'mistake';
}

/** Whether something read from a file is a score. */
export const isScore = (s?: { type: string; v: number }) => !!s && /^(cp|mate|over)$/.test(s.type) && Number.isFinite(s.v);

/** What a move captured, in pawns. */
export const captured = (m: { fenBefore: string; uci: string }) => {
  const taken = new Chess(m.fenBefore).move(m.uci).captured;
  return taken ? VALUE[taken] : 0;
};

/** Brings a saved review up to the current rules. Returns false when it already was. */
export function regrade(r: Review): boolean {
  if (r.rules === RULES) return false;
  let bookOpen = true;
  r.moves.forEach((m, i) => {
    if (m.cls === 'book') {
      bookOpen &&= m.loss < TRAP;
      if (!bookOpen) m.cls = classify(m, r.moves[i - 1]);
      return;
    }
    // Early reviews lack the second choice, so praise in them can be withdrawn but not added.
    if (m.alt) m.cls = classify(m, r.moves[i - 1]);
    else if (m.cls === 'brilliant' && (winFor(m.after, m.color) < 55 || mateFor(m.after, m.color) > SHORT_MATE || !sacrifice(m))) m.cls = m.best?.uci === m.uci ? 'best' : 'excellent';
  });
  r.rules = RULES;
  return true;
}

// ---------- motifs ----------

export type Motifs = {
  allowedMate?: number;
  forked?: PieceSymbol[];
  lost?: PieceSymbol;
  missedMate?: number;
  missedCapture?: PieceSymbol;
  missedFork?: PieceSymbol[];
};

/** What a bad move allowed and what it missed. At most one of each kind. */
export function findMotifs(e: {
  color: Color;
  uci: string;
  fenBefore: string;
  fenAfter: string;
  before: Score;
  after: Score;
  bestSan?: string;
  reply?: string;
  san?: string;
  bestLine?: string[];
  replyLine?: string[];
}): Motifs {
  const opp = other(e.color);
  const out: Motifs = {};
  // Taking a piece is not winning it when the engine's own line gives the material back. A pawn less is still the same story.
  const stays = (line: string[], net: number) => line.length < 3 || lineGain(e.fenBefore, line, e.color).gain * Math.sign(net) >= Math.max(1, Math.abs(net) - 1);
  // The same balance at the end of both lines: material is not what tells the moves apart.
  const lines = [e.san ? [e.san, ...(e.replyLine ?? [])] : [], e.bestLine ?? []];
  const [played, better] = lines.map((line) => lineGain(e.fenBefore, line, e.color).gain);
  const same = lines.every((line) => line.length >= 3) && better <= played;

  const allowed = mateFor(e.after, opp);
  if (allowed && !mateFor(e.before, opp)) {
    out.allowedMate = allowed;
  } else if (e.reply) {
    const captured = new Chess(e.fenBefore).move(e.uci).captured;
    const chess = new Chess(e.fenAfter);
    const r = chess.move(e.reply);
    const net = r.captured ? captureGain(new Chess(e.fenAfter), r).gain - (captured ? VALUE[captured] : 0) : 0;
    const fork = forkTargets(chess.fen(), r.to, opp);
    // A pawn grabbed with a fork is about the fork; a whole piece speaks for itself.
    if (fork.length && net < 3) out.forked = fork;
    else if (r.captured && net >= 1 && !same && stays(lines[0], -net)) out.lost = r.captured;
  }

  if (e.bestSan) {
    const chess = new Chess(e.fenBefore);
    const b = chess.move(e.bestSan);
    const mate = mateFor(e.before, e.color);
    if (mate && !mateFor(e.after, e.color)) {
      out.missedMate = mate;
    } else if (b.captured && captureGain(new Chess(e.fenBefore), b).gain >= 1) {
      if (!same && stays(lines[1], captureGain(new Chess(e.fenBefore), b).gain)) out.missedCapture = b.captured;
    } else {
      const fork = forkTargets(chess.fen(), b.to, e.color);
      if (fork.length) out.missedFork = fork;
    }
  }
  return out;
}

// ---------- building a review ----------

export type Prepared = {
  startFen: string;
  moves: Move[];
  clocks: (string | undefined)[];
  /** Positions to search; finished ones already carry their result. */
  positions: (Position | Line[])[];
};

export function prepare(pgn: string): Prepared {
  const chess = new Chess();
  chess.loadPgn(pgn);
  const moves = chess.history({ verbose: true });
  if (!moves.length) throw new Error(t.errors.noMoves);
  const comments = new Map(chess.getComments().map((c) => [c.fen, c.comment]));
  const clocks = moves.map((m) => /\[%clk ([\d:.]+)\]/.exec(comments.get(m.after) ?? '')?.[1]);

  const startFen = moves[0].before;
  const replay = new Chess(startFen);
  const played: string[] = [];
  const positions: Prepared['positions'] = [];
  const add = () => {
    // A repetition nobody claimed is not the end while moves remain.
    const over = played.length === moves.length ? finished(replay) : null;
    positions.push(
      over
        ? [{ score: over, pv: [], depth: 0 }]
        : { startFen, moves: [...played], blackToMove: replay.turn() === 'b' },
    );
  };
  add();
  for (const m of moves) {
    replay.move(m);
    played.push(m.lan);
    add();
  }
  return { startFen, moves, clocks, positions };
}

export function finished(chess: Chess): Score | null {
  if (chess.isCheckmate()) return { type: 'over', v: chess.turn() === 'w' ? -1 : 1 };
  if (chess.isDraw()) return { type: 'over', v: 0 };
  return null;
}

/** The score one ply earlier, given that `mover` then made the move leading to `after`. */
function stepBack(after: Score, mover: Color): Score {
  const sign = mover === 'w' ? 1 : -1;
  if (after.type === 'over') return after.v === 0 ? { type: 'cp', v: 0 } : { type: 'mate', v: sign };
  if (after.type === 'mate' && after.v * sign > 0) return { type: 'mate', v: after.v + sign };
  return after;
}

/**
 * A short search can overlook a sacrifice that the game itself then proves. Walking back from the
 * end, each position learns from the next one: the played move is worth what came after it.
 */
export function reconcile(moves: { lan: string; color: string }[], evals: Line[][]): Line[][] {
  const out = [...evals];
  for (let i = moves.length - 1; i >= 0; i--) {
    const { lan, color } = moves[i];
    const mover = color as Color;
    const next = out[i + 1][0];
    const [first, ...rest] = out[i];
    if (!first.pv.length) continue;
    const played: Line = { score: stepBack(next.score, mover), pv: [lan, ...next.pv], depth: next.depth };
    const win = (l: Line) => winFor(l.score, mover);
    if (first.pv[0] === lan) {
      out[i] = rest[0] && win(rest[0]) > win(played) ? [rest[0], played] : [played, ...rest];
    } else if (win(played) - win(first) >= 3) {
      // Clearly better than anything the search found; smaller gaps are just noise.
      out[i] = [played, first];
    }
  }
  return out;
}

/** Moves kept of every engine line: enough to see what a mistake costs a few moves later. */
const LINE = 10;

/** Grades a move from the search before it and the one after it. `known`: its name in the book, as long as the game follows it. */
function judge(move: Move, ply: number, lines: Line[], next: Line[], prev?: ReviewedMove, known?: string, clock?: string): ReviewedMove {
  const color = move.color as Color;
  const after = next[0].score;
  const best = lines[0].pv[0];
  const loss = best === move.lan ? 0 : Math.max(0, winFor(lines[0].score, color) - winFor(after, color));
  const book = known !== undefined && loss < TRAP;
  const bestLine = toSan(move.before, lines[0].pv, LINE);
  const graded = {
    ply,
    color,
    san: move.san,
    uci: move.lan,
    fenBefore: move.before,
    fenAfter: move.after,
    clock,
    loss,
    before: lines[0].score,
    after,
    best: best ? { uci: best, san: bestLine[0] } : undefined,
    alt: lines[1]?.score,
    opening: (book && known) || undefined,
  };
  return {
    ...graded,
    cls: book ? 'book' : classify(graded, prev),
    accuracy: moveAccuracy(loss),
    bestLine,
    replyLine: toSan(move.after, next[0].pv, LINE),
  };
}

/** Grades a move tried on the board. The two searches are separate, so the engine's own choice stays the best move whatever the second one says. */
export function judgeTry(move: Move, ply: number, lines: Line[], next: Line[], prev?: ReviewedMove, known?: string): ReviewedMove {
  const own = lines[0].pv[0] === move.lan;
  return judge(move, ply, own ? [{ ...lines[0], score: next[0].score }, ...lines.slice(1)] : reconcile([move], [lines, next])[0], next, prev, known);
}

export function buildReview(
  game: Game,
  prepared: Prepared,
  searched: Line[][],
  book: Record<string, string>,
  side: Color,
  nodes: number,
): Review {
  const { moves, clocks, startFen } = prepared;
  const evals = reconcile(moves, searched);
  const wins = evals.map((lines) => winWhite(lines[0].score));
  const reviewed: ReviewedMove[] = [];
  let opening: string | undefined;
  let bookOpen = true;

  moves.forEach((move, i) => {
    const known = book[epd(move.after)];
    bookOpen &&= known !== undefined;
    if (bookOpen && known) opening = known;
    const m = judge(move, i + 1, evals[i], evals[i + 1], reviewed[i - 1], bookOpen ? known : undefined, clocks[i]);
    bookOpen = m.cls === 'book';
    reviewed.push(m);
  });

  const accuracies = reviewed.map((m) => m.accuracy);
  const colors = reviewed.map((m) => m.color);
  return {
    game,
    startFen,
    nodes,
    moves: reviewed,
    accuracy: {
      w: gameAccuracy(wins, accuracies, colors, 'w'),
      b: gameAccuracy(wins, accuracies, colors, 'b'),
    },
    opening,
    side,
    savedAt: Date.now(),
    rules: RULES,
  };
}

export const isError = (c: Cls) => c === 'mistake' || c === 'miss' || c === 'blunder';

/** "12.Nf3" for White, "12...Nf6" for Black. Uses the FEN counter, so custom starts work too. */
export function numbered(m: Pick<ReviewedMove, 'fenBefore' | 'san'> & { color: string }): string {
  const n = m.fenBefore.split(' ')[5];
  return `${n}${m.color === 'w' ? '.' : '...'}${m.san}`;
}
