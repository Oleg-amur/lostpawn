import { Chess, type Color as ChessColor, type Move, type PieceSymbol, type Square } from 'chess.js';
import type { Position } from './engine';
import type { Cls, Color, Game, Line, Review, ReviewedMove, Score } from './types';

const VALUE: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
const PIECE_ACC: Record<PieceSymbol, string> = {
  p: 'пешку',
  n: 'коня',
  b: 'слона',
  r: 'ладью',
  q: 'ферзя',
  k: 'короля',
};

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

export function formatScore(s: Score): string {
  if (s.type === 'over') return s.v === 0 ? '½' : '#';
  if (s.type === 'mate') return `${s.v < 0 ? '-' : ''}M${Math.abs(s.v)}`;
  const pawns = s.v / 100;
  return `${pawns > 0 ? '+' : ''}${pawns.toFixed(1)}`;
}

/** Mate length for `c`, or 0 when that side has no forced mate. */
const mateFor = (s: Score, c: Color) => (s.type === 'mate' && s.v > 0 === (c === 'w') ? Math.abs(s.v) : 0);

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

/** Material the side to move wins by capturing on `sq`, both sides using the cheapest attacker. */
function exchange(chess: Chess, sq: Square): number {
  const captures = chess
    .moves({ verbose: true })
    .filter((m) => m.to === sq && m.captured)
    .sort((a, b) => VALUE[a.piece] - VALUE[b.piece]);
  return captures.length ? captureGain(chess, captures[0]) : 0;
}

function captureGain(chess: Chess, m: Move): number {
  const taken = VALUE[m.captured!] + (m.promotion ? VALUE[m.promotion] - 1 : 0);
  chess.move(m);
  const back = exchange(chess, m.to);
  chess.undo();
  return Math.max(0, taken - back);
}

/** The most profitable capture for the side to move, counting recaptures. */
export function bestCapture(fen: string): { gain: number; move?: Move } {
  const chess = new Chess(fen);
  let best: { gain: number; move?: Move } = { gain: 0 };
  for (const m of chess.moves({ verbose: true })) {
    if (!m.captured) continue;
    const gain = captureGain(chess, m);
    if (gain > best.gain) best = { gain, move: m };
  }
  return best;
}

/** Pieces the just-moved piece attacks profitably at once, when there are at least two. */
function forkTargets(fen: string, from: Square, by: Color): PieceSymbol[] {
  const chess = new Chess(fen);
  const attacker = chess.get(from);
  if (!attacker) return [];
  const targets: PieceSymbol[] = [];
  for (const row of chess.board()) {
    for (const p of row) {
      if (!p || p.color === by || p.type === 'p') continue;
      if (!chess.attackers(p.square, by as ChessColor).includes(from)) continue;
      const defended = chess.attackers(p.square, p.color).length > 0;
      if (p.type === 'k' || VALUE[p.type] > VALUE[attacker.type] || !defended) targets.push(p.type);
    }
  }
  // A fork by a piece that can simply be taken is not a fork.
  if (exchange(chess, from) > 0) return [];
  return targets.length > 1 ? targets.sort((a, b) => VALUE[b] - VALUE[a]) : [];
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

// ---------- classification ----------

type Facts = {
  color: Color;
  uci: string;
  move: Move;
  prev?: Move;
  prevLoss: number;
  legalMoves: number;
  fenBefore: string;
  fenAfter: string;
  lines: Line[];
  after: Score;
  loss: number;
  inBook: boolean;
};

export function classify(f: Facts): Cls {
  if (f.inBook) return 'book';
  if (f.legalMoves === 1) return 'forced';

  const before = winFor(f.lines[0].score, f.color);
  const after = winFor(f.after, f.color);
  const isBest = f.lines[0].pv[0] === f.uci;
  const second = f.lines[1] ? winFor(f.lines[1].score, f.color) : before;

  if (isBest || f.loss < 2) {
    // Brilliant: gives up at least two pawns of material on purpose, still stands fine,
    // and the game was not already won without it. Giving up a rook or a queen to force
    // mate always counts, however good the alternatives were.
    if (after >= 50 && f.after.type !== 'over' && !f.move.promotion) {
      const offered = bestCapture(f.fenAfter).gain - (f.move.captured ? VALUE[f.move.captured] : 0);
      const mates = mateFor(f.after, f.color) > 0;
      const alternative = isBest ? second : before;
      if (offered >= 2 && alternative < 95 && (before < 95 || mates)) return 'brilliant';
      if (offered >= 5 && mates) return 'brilliant';
    }
    // Great: the only move that holds the evaluation, and not an obvious capture.
    if (isBest && before - second >= 15 && after >= 40 && f.after.type !== 'over') {
      const recapture = f.move.captured && f.prev?.captured && f.prev.to === f.move.to;
      const obvious = f.move.captured && captureGain(new Chess(f.fenBefore), f.move) > 0;
      if (!recapture && !obvious) return 'great';
    }
    return isBest ? 'best' : 'excellent';
  }

  if (f.loss < 5) return 'good';
  if (f.loss < 10) return 'inaccuracy';
  // Miss: the opponent has just slipped and the chance went by, but nothing was lost.
  if (f.prevLoss >= 10 && after >= 45) return 'miss';
  return f.loss < 20 ? 'mistake' : 'blunder';
}

// ---------- explanations ----------

function explain(f: Facts, cls: Cls, bestSan: string | undefined, reply: string | undefined): string {
  const best = f.lines[0];

  if (f.after.type === 'over') return f.after.v === 0 ? 'Партия заканчивается вничью.' : 'Мат.';
  switch (cls) {
    case 'book':
      return 'Теоретический ход.';
    case 'forced':
      return 'Единственный возможный ход.';
    case 'brilliant': {
      const { move } = bestCapture(f.fenAfter);
      const what = move?.captured ? `Отдаёт ${PIECE_ACC[move.captured]}` : 'Жертвует материал';
      const mate = mateFor(f.after, f.color);
      return mate ? `${what}, а взамен форсированный мат в ${mate}.` : `${what}, и позиция это оправдывает.`;
    }
    case 'great':
      return f.lines[1]
        ? `Единственный сильный ход: следующий по силе уже ${formatScore(f.lines[1].score)}.`
        : 'Единственный сильный ход.';
    case 'best':
      return 'Лучший ход по мнению движка.';
    case 'excellent':
      return `Почти не уступает лучшему${bestSan ? ` (${bestSan})` : ''}.`;
    case 'good':
      return `Нормальный ход, но ${bestSan ?? 'другой'} чуть точнее.`;
  }

  // Something went wrong: say what the opponent gets, then what was missed.
  const m = findMotifs({ ...f, before: best.score, bestSan, reply });
  const names = (pieces: PieceSymbol[]) => pieces.slice(0, 2).map((p) => PIECE_ACC[p]).join(' и ');
  const parts: string[] = [];
  if (m.allowedMate) parts.push(`Пропускает мат в ${m.allowedMate}${reply ? `: ${reply}` : ''}.`);
  else if (m.forked) parts.push(`Попадает под двойной удар ${reply}: сразу на ${names(m.forked)}.`);
  else if (m.lost) parts.push(`Теряет ${PIECE_ACC[m.lost]}: ${reply}.`);

  if (m.missedMate) parts.push(`Был мат в ${m.missedMate}: ${bestSan}.`);
  else if (m.missedCapture) parts.push(`Можно было забрать ${PIECE_ACC[m.missedCapture]}: ${bestSan}.`);
  else if (m.missedFork) parts.push(`Был двойной удар ${bestSan}: на ${names(m.missedFork)}.`);
  else if (bestSan) parts.push(`Сильнее было ${bestSan}.`);

  parts.push(`Оценка: ${formatScore(best.score)} → ${formatScore(f.after)}.`);
  return parts.join(' ');
}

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
}): Motifs {
  const opp = other(e.color);
  const out: Motifs = {};

  const allowed = mateFor(e.after, opp);
  if (allowed && !mateFor(e.before, opp)) {
    out.allowedMate = allowed;
  } else if (e.reply) {
    const captured = new Chess(e.fenBefore).move(e.uci).captured;
    const chess = new Chess(e.fenAfter);
    const r = chess.move(e.reply);
    const net = r.captured ? captureGain(new Chess(e.fenAfter), r) - (captured ? VALUE[captured] : 0) : 0;
    const fork = forkTargets(chess.fen(), r.to, opp);
    // A pawn grabbed with a fork is about the fork; a whole piece speaks for itself.
    if (fork.length && net < 3) out.forked = fork;
    else if (r.captured && net >= 1) out.lost = r.captured;
  }

  if (e.bestSan) {
    const chess = new Chess(e.fenBefore);
    const b = chess.move(e.bestSan);
    const mate = mateFor(e.before, e.color);
    if (mate && !mateFor(e.after, e.color)) {
      out.missedMate = mate;
    } else if (b.captured && captureGain(new Chess(e.fenBefore), b) >= 1) {
      out.missedCapture = b.captured;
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
  if (!moves.length) throw new Error('В этой партии нет ходов.');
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
    const color = move.color as Color;
    const lines = evals[i];
    const after = evals[i + 1][0].score;
    const isBest = lines[0].pv[0] === move.lan;
    const loss = isBest ? 0 : Math.max(0, winFor(lines[0].score, color) - winFor(after, color));

    const known = book[epd(move.after)];
    bookOpen &&= known !== undefined;
    if (bookOpen && known) opening = known;

    const facts: Facts = {
      color,
      uci: move.lan,
      move,
      prev: moves[i - 1],
      prevLoss: reviewed[i - 1]?.loss ?? 0,
      legalMoves: new Chess(move.before).moves().length,
      fenBefore: move.before,
      fenAfter: move.after,
      lines,
      after,
      loss,
      inBook: bookOpen,
    };
    const cls = classify(facts);
    const bestLine = toSan(move.before, lines[0].pv);
    const replyLine = toSan(move.after, evals[i + 1][0].pv);
    reviewed.push({
      ply: i + 1,
      color,
      san: move.san,
      uci: move.lan,
      fenBefore: move.before,
      fenAfter: move.after,
      clock: clocks[i],
      cls,
      loss,
      accuracy: moveAccuracy(loss),
      before: lines[0].score,
      after,
      best: lines[0].pv[0] ? { uci: lines[0].pv[0], san: bestLine[0] } : undefined,
      bestLine,
      replyLine,
      opening: bookOpen && known ? known : undefined,
      text: explain(facts, cls, bestLine[0], replyLine[0]),
    });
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
  };
}

export const isError = (c: Cls) => c === 'mistake' || c === 'miss' || c === 'blunder';

/** "12.Nf3" for White, "12...Nf6" for Black. Uses the FEN counter, so custom starts work too. */
export function numbered(m: ReviewedMove): string {
  const n = m.fenBefore.split(' ')[5];
  return `${n}${m.color === 'w' ? '.' : '...'}${m.san}`;
}

/** Text for ChatGPT: the game plus engine facts, so the model explains instead of guessing. */
export function chatPrompt(r: Review): string {
  const { game } = r;
  const me = r.side === 'w' ? 'белыми' : 'чёрными';
  const facts = r.moves
    .filter((m) => m.color === r.side && (isError(m.cls) || m.cls === 'inaccuracy' || m.cls === 'brilliant'))
    .map(
      (m) =>
        `- ${numbered(m)} [${m.cls}] ${formatScore(m.before)} → ${formatScore(m.after)}. ` +
        `Лучше: ${m.bestLine.join(' ') || '-'}. Ответ соперника: ${m.replyLine.join(' ') || '-'}.` +
        `${m.clock ? ` На часах: ${m.clock}.` : ''}\n  FEN: ${m.fenBefore}`,
    );
  return [
    `Разбери мою партию. Я играл ${me}. Объясняй простым языком, под мой рейтинг.`,
    'Оценки и варианты ниже посчитал Stockfish (плюс значит, что лучше у белых). Опирайся на них и не придумывай своих вариантов.',
    'Скажи: 1) почему ошибочные ходы плохие и что я не заметил; 2) что у этих ошибок общего; 3) что мне потренировать.',
    '',
    `Белые: ${game.white} (${game.whiteElo ?? '?'}), чёрные: ${game.black} (${game.blackElo ?? '?'}), результат ${game.result}.`,
    `Дебют: ${r.opening ?? 'неизвестен'}. Точность: белые ${r.accuracy.w.toFixed(0)}%, чёрные ${r.accuracy.b.toFixed(0)}%.`,
    '',
    `Ходы: ${r.moves.map((m, i) => (m.color === 'w' || i === 0 ? numbered(m) : m.san)).join(' ')}`,
    '',
    'Мои важные моменты:',
    ...(facts.length ? facts : ['- заметных ошибок нет']),
  ].join('\n');
}
