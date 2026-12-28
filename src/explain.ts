import { Chess, type PieceSymbol, type Square } from 'chess.js';
import { t } from './i18n';
import { openingName } from './openings';
import { captureOn, findMotifs, forked, forkTargets, formatScore, isError, lineGain, lineGap, mateFor, numbered, passed, sacrifice, threat, VALUE } from './review';
import type { Color, Review, ReviewedMove, Score } from './types';

/** One or two sentences about a move, built from engine facts in the current language. `scored` adds the numbers. */
export function explain(m: ReviewedMove, scored = true): string {
  const wrong = m.after.type !== 'over' && (isError(m.cls) || m.cls === 'inaccuracy');
  return [why(m, scored), (wrong || isError(m.cls)) && !vague(m) && shift(m.before, m.after, scored)].filter(Boolean).join(' ');
}

/** The reason alone, without the change of the evaluation. `paired`: the better move stands next to it with its own words, so only what this one costs is said. */
export function why(m: ReviewedMove, scored = false, paired = false): string {
  const e = t.explain;
  const best = m.best?.san;
  const wrong = isError(m.cls) || m.cls === 'inaccuracy';
  if (m.after.type === 'over' && !wrong) return m.after.v === 0 ? e.draw : e.mate;
  switch (m.cls) {
    case 'book':
      return m.opening ? `${openingName(m.opening)}.` : e.book;
    case 'forced':
      return e.forced;
    case 'brilliant': {
      const given = sacrifice(m);
      const mate = mateFor(m.after, m.color);
      if (!given) return e.best;
      return mate ? e.givesForMate(given.piece, mate) : e.gives(given.piece, standing(m.after));
    }
    case 'great':
      return m.alt ? e.greatAlt(formatScore(m.alt)) : e.great;
    case 'best':
      return e.best;
    case 'excellent':
      return best ? e.excellent(best) : e.best;
    case 'good':
      return best ? e.good(best) : e.best;
  }

  // Something went wrong: say what the opponent gets, then what was missed.
  const reply = m.replyLine[0];
  const f = findMotifs({ ...m, bestSan: best, reply });
  const parts: string[] = [];
  // Without a tactic to name, what changed comes first.
  if (vague(m)) parts.push(shift(m.before, m.after, scored));
  if (m.after.type === 'over') parts.push(e.draw);
  else if (f.allowedMate) parts.push(e.allowsMate(f.allowedMate, reply ?? '…'));
  else if (f.forked) parts.push(e.forked(reply, f.forked.slice(0, 2)));
  else if (f.lost) parts.push(e.loses(f.lost, reply));

  if (best) {
    if (paired && (f.missedMate || f.missedCapture || f.missedFork)) return [...parts, ...(f.missedCapture && takenBack(m) ? [e.takenBack(m.san, reply)] : [])].join(' ');
    if (f.missedMate) parts.push(e.missedMate(f.missedMate, best));
    else if (f.missedCapture) parts.push(e.missedCapture(f.missedCapture, best), ...(takenBack(m) ? [e.takenBack(m.san, reply)] : []));
    else if (f.missedFork) parts.push(e.missedFork(best, f.missedFork.slice(0, 2)));
    else {
      const help = helps(m)?.text;
      const { better, played, none } = reasons(m);
      const why = parts.length && !vague(m) ? [] : [...better, ...played, ...none];
      parts.push(...(paired ? why.filter((x) => !better.includes(x)) : help ? [...why, help] : [e.stronger(best), ...why]));
    }
  }
  return parts.filter(Boolean).join(' ');
}

/** The move took something and the answer takes it back, so nothing is won. */
function takenBack(m: ReviewedMove): boolean {
  if (!m.san.includes('x') || !m.replyLine.length) return false;
  const answer = new Chess(m.fenAfter).move(m.replyLine[0]);
  return !!answer.captured && answer.to === m.uci.slice(2, 4) && lineGain(m.fenBefore, [m.san, ...m.replyLine], m.color).gain <= 0;
}

/** A pawn of `by` that promotes in a line or gets one step from it and stays there: the move and its number in the line. */
function runner(fen: string, line: string[], by: Color): { at: number; promotes: boolean } | null {
  const chess = new Chess(fen);
  let found: { at: number; promotes: boolean; square: string } | null = null;
  line.forEach((san, i) => {
    const m = chess.move(san);
    if (m.color !== by) {
      if (found?.square === m.to) found = null;
    } else if (found?.square === m.from && !m.promotion) found = { ...found, square: m.to };
    else if (m.piece === 'p' && (m.promotion || /[27]/.test(m.to[1])) && !found?.promotes && m.from[1] !== (by === 'w' ? '2' : '7')) found = { at: i + 1, promotes: !!m.promotion, square: m.to };
  });
  return found;
}

/** A pawn that gets through in one of the two lines only. */
function runners(m: ReviewedMove): { theirs: ReturnType<typeof runner>; mine: ReturnType<typeof runner> } {
  const played = [m.san, ...m.replyLine];
  const opp: Color = m.color === 'w' ? 'b' : 'w';
  const only = (by: Color, line: string[], other: string[]) => (runner(m.fenBefore, other, by) ? null : runner(m.fenBefore, line, by));
  return { theirs: only(opp, played, m.bestLine), mine: only(m.color, m.bestLine, played) };
}

/** What the better move does about the piece that is lost after the mistake. */
function keeps(m: ReviewedMove): string | null {
  const e = t.explain;
  const sq = new Chess(m.fenAfter).move(m.replyLine[0]).to;
  const before = new Chess(m.fenBefore);
  const piece = before.get(sq);
  if (piece?.color !== m.color || before.inCheck()) return null;
  const attacked = captureOn(passed(m.fenBefore), sq).gain > 0;
  const move = before.move(m.best!.uci);
  // A check only puts the capture off.
  if (before.inCheck()) return null;
  const { possible, gain } = captureOn(before.fen(), move.from === sq ? move.to : sq);
  if (gain > 0) return null;
  if (move.from === sq) return attacked ? e.movesAway(move.san, piece.type) : null;
  return attacked && possible ? e.protects(move.san, piece.type) : e.safe(move.san, piece.type);
}

/** Whether the double attack that punishes the mistake is gone after the better move. */
function escapesFork(m: ReviewedMove): boolean {
  const chess = new Chess(m.fenBefore);
  chess.move(m.best!.uci);
  const { lan, to, color } = new Chess(m.fenAfter).move(m.replyLine[0]);
  try {
    chess.move(lan);
  } catch {
    return true;
  }
  return !forkTargets(chess.fen(), to, color).length;
}

/** What the better move does about the trouble the mistake runs into; nothing when it wins something itself, which is said elsewhere. */
function helps(m: ReviewedMove): { text: string; point: Point } | null {
  const e = t.explain;
  if (!m.best || !m.replyLine.length) return null;
  const f = findMotifs({ ...m, bestSan: m.best.san, reply: m.replyLine[0] });
  const { wins, loses } = lineGap(m);
  if (f.missedMate || f.missedCapture || f.missedFork) return null;
  const { san } = m.best;
  const said = (text: string, until = 1, real = false) => ({ text, point: point(m.bestLine, until, real) });
  if (f.allowedMate) return said(e.noMate(san));
  if (f.forked || f.lost) {
    const text = f.forked ? escapesFork(m) && e.noFork(san, m.replyLine[0]) : keeps(m);
    if (text) return said(text);
    const next = threat(m.fenBefore, m.best.uci);
    return next && { text: e.threatens(san, next.piece, next.san), point: answered(m.bestLine, 1, next.next) };
  }
  if (wins) return null;
  if (loses) {
    const { gain, line } = lineGain(m.fenBefore, m.bestLine, m.color);
    if (gain < 0) return said(e.losesLess(san, -gain, endOf(m.fenBefore, line)), line.length, true);
    const even = evens(m, loses.line.length);
    return even && said(even.then ? e.evens(san, even.first!, even.then) : e.losesNothing(san), even.until, !!even.then);
  }
  const { theirs } = answerThreat(m) ? { theirs: null } : runners(m);
  if (!theirs) return null;
  const taken = pawnTaken(m, theirs.at);
  return taken ? said(e.stopsPawn(san, endOf(m.fenBefore, m.bestLine.slice(0, taken))), taken, true) : m.bestLine.length >= theirs.at ? said(e.holdsPawn(san), theirs.at) : null;
}

/** How a better line that loses nothing keeps the material: the capture that upsets the balance and the one that restores it for good, or none for as long as the mistake takes to cost something. */
function evens(m: ReviewedMove, long: number): { until: number; first?: string; then?: string } | null {
  const chess = new Chess(m.fenBefore);
  let sum = 0;
  const sums = m.bestLine.map((san) => {
    const { captured, promotion, color } = chess.move(san);
    const gain = (captured ? VALUE[captured] : 0) + (promotion ? VALUE[promotion] - 1 : 0);
    return (sum += color === m.color ? gain : -gain);
  });
  // A piece that is taken back at once was never lost; the line can also stop in between.
  const safe = (from: number) => sums.every((v, i) => i < from || v >= 0 || (sums[i + 1] ?? 0) >= 0);
  let upset = 0;
  for (const [i, v] of sums.entries()) {
    const until = i + 1;
    if (v) upset ||= until;
    else {
      if (upset && safe(i)) return { until, first: endOf(m.fenBefore, m.bestLine.slice(0, upset)), then: endOf(m.fenBefore, m.bestLine.slice(0, until)) };
      upset = 0;
      if (until >= long && safe(i)) return { until };
    }
  }
  return null;
}

/** The move of the better line that takes the pawn which gets through after the mistake. */
function pawnTaken(m: ReviewedMove, at: number): number {
  const played = new Chess(m.fenBefore);
  for (const san of [m.san, ...m.replyLine].slice(0, at)) played.move(san);
  const moves = played.history({ verbose: true });
  let sq = moves.at(-1)!.from;
  for (const x of moves.slice(0, -1).reverse()) if (x.to === sq && x.piece === 'p') sq = x.from;
  const better = new Chess(m.fenBefore);
  for (const [i, san] of m.bestLine.entries()) {
    const x = better.move(san);
    if (x.color === m.color && x.to === sq && x.captured === 'p') return i + 1;
    if (x.from === sq) sq = x.to;
  }
  return 0;
}

/** What the opponent's best answer attacks, when the mistake loses nothing at once. */
export function answerThreat(m: ReviewedMove): { uci: string; answer: string; piece: PieceSymbol; san: string; next: string } | null {
  if (!m.replyLine.length) return null;
  const uci = new Chess(m.fenAfter).move(m.replyLine[0]).lan;
  const found = threat(m.fenAfter, uci);
  return found && { uci, answer: m.replyLine[0], ...found };
}

/** Cuts a line at its point. A mate counts only when the line reaches it. */
function point(line: string[], until: number, real: boolean): Point {
  const at = Math.max(1, Math.min(line.length, until));
  return { until: at, real: until > line.length ? !!line.at(-1)?.endsWith('#') : real };
}

/** Whether the lines show what the mistake costs, or only the evaluation does. */
export function concrete(m: ReviewedMove): boolean {
  const known = shown.get(m) ?? shows(m);
  shown.set(m, known);
  return known;
}
const shown = new WeakMap<ReviewedMove, boolean>();
function shows(m: ReviewedMove): boolean {
  if (Object.keys(findMotifs({ ...m, bestSan: m.best?.san, reply: m.replyLine[0] })).length) return true;
  const { wins, loses } = lineGap(m);
  const { theirs, mine } = runners(m);
  return !!(wins || loses || theirs || mine || answerThreat(m) || (m.best && threat(m.fenBefore, m.best.uci)));
}

/** How many moves of each line it takes to see the point, both from the position before the move; `real` when there is one: a capture or a mate. */
export type Point = { until: number; real: boolean; /** A threat: the move that would take something, seen after `at` moves of the line. */ target?: { at: number; uci: string } };
/** A threat made by move `at` of a line, and the move that answers it. */
const answered = (line: string[], at: number, uci: string): Point => ({ until: Math.min(line.length, at + 1), real: false, target: { at, uci } });

export function proof(m: ReviewedMove): { played: Point; better: Point } {
  const f = findMotifs({ ...m, bestSan: m.best?.san, reply: m.replyLine[0] });
  const { wins, loses } = lineGap(m);
  const quiet = !Object.keys(f).length && !wins && !loses && !answerThreat(m);
  const { theirs, mine } = quiet ? runners(m) : { theirs: null, mine: null };
  const back = !!f.missedCapture && takenBack(m);
  // When the reason is a threat, the line goes on to the move that answers it.
  const plain = !Object.keys(f).length && !wins && !loses;
  const theirThreat = plain ? answerThreat(m) : null;
  const ownThreat = plain && !theirThreat && !theirs && m.best ? threat(m.fenBefore, m.best.uci) : null;
  const opp: Color = m.color === 'w' ? 'b' : 'w';
  const all = 12;
  const wrong = isError(m.cls) || m.cls === 'inaccuracy';
  // A double attack makes its point when one of the attacked pieces is taken. If the opponent gives up
  // something else instead, the line stops at the attack itself.
  const fork = (fen: string, line: string[]) => {
    const chess = new Chess(fen);
    const attack = chess.move(line[0]);
    if (line.length < 3) return 1;
    const targets = forked(chess.fen(), attack.to as Square, attack.color).map((p) => p.square);
    const answer = chess.move(line[1]);
    const taken = chess.move(line[2]);
    return taken.captured && taken.to !== answer.to && targets.includes(taken.to) ? 3 : 1;
  };
  const help = helps(m);
  const played = mateFor(m.after, opp) || mateFor(m.after, m.color) ? all : f.lost ? 1 : f.forked ? fork(m.fenAfter, m.replyLine) : loses ? loses.line.length - 1 : theirs ? theirs.at - 1 : 1;
  const better = f.missedMate ? all : f.missedCapture ? 1 : f.missedFork ? fork(m.fenBefore, m.bestLine) : wins ? wins.line.length : mine ? mine.at : 1;
  return {
    played: theirThreat ? answered([m.san, ...m.replyLine], 2, theirThreat.next) : point([m.san, ...m.replyLine], 1 + Math.max(1, played), wrong && !!(f.lost || f.forked || loses || theirs || back)),
    better: help ? help.point : ownThreat ? answered(m.bestLine, 1, ownThreat.next) : point(m.bestLine, better, !!(f.missedCapture || f.missedFork || wins || mine)),
  };
}

/** The last move of a line with its number, such as 45...Rxc3. */
export function endOf(fen: string, sans: string[]): string {
  const chess = new Chess(fen);
  for (const san of sans) chess.move(san);
  const { before, color, san } = chess.history({ verbose: true }).at(-1)!;
  return `${before.split(' ')[5]}${color === 'w' ? '.' : '...'}${san}`;
}

/** What a good move threatens, unless it already attacks two pieces at once. */
function aim(fen: string, san: string, color: Color) {
  const chess = new Chess(fen);
  const { lan, to } = chess.move(san);
  return forkTargets(chess.fen(), to, color).length ? null : threat(fen, lan);
}

/** How many moves of a line in training it takes to see where it leads. */
export function pointOf(fen: string, line: string[], after: Score, color: Color, weak: boolean): Point {
  if (after.type === 'mate') return point(line, 99, false);
  const { gain, line: to } = lineGain(fen, line, color);
  const next = weak ? null : aim(fen, line[0], color);
  return { until: gain ? to.length : Math.min(2, line.length), real: weak ? gain < 0 : gain > 0, target: next ? { at: 1, uci: next.next } : undefined };
}

/** What a mistake is about when no motif names it; the same order as in the explanation. */
export function idea(m: ReviewedMove): 'theirThreat' | 'theirPawn' | 'ownThreat' | 'ownPawn' | null {
  if (!m.best) return null;
  if (answerThreat(m)) return 'theirThreat';
  const { theirs, mine } = runners(m);
  return theirs ? 'theirPawn' : threat(m.fenBefore, m.best.uci) ? 'ownThreat' : mine ? 'ownPawn' : null;
}

/** Why the best move is better when no single tactic says it: compares where the two lines lead, each with its own words. */
function reasons(m: ReviewedMove): { better: string[]; played: string[]; none: string[] } {
  const e = t.explain;
  const { wins, loses } = lineGap(m);
  const say = (better: string | false, played: string | false = false, none: string | false = false) => ({ better: better ? [better] : [], played: played ? [played] : [], none: none ? [none] : [] });
  if (wins || loses) return say(!!wins && e.lineWins(wins.line, wins.gain, endOf(m.fenBefore, wins.line)), !!loses && e.lineLoses(loses.line, -loses.gain, endOf(m.fenBefore, loses.line)));
  const attack = answerThreat(m);
  if (attack) return say(false, e.answerThreatens(attack.answer, attack.piece, attack.san));
  const next = threat(m.fenBefore, m.best!.uci);
  const { theirs, mine } = runners(m);
  if (theirs) return say(false, e.theirPawn(m.san, endOf(m.fenBefore, [m.san, ...m.replyLine].slice(0, theirs.at)), theirs.promotes));
  if (next) return say(e.threatens(m.best!.san, next.piece, next.san));
  if (mine) return say(e.ownPawn(m.best!.san, endOf(m.fenBefore, m.bestLine.slice(0, mine.at)), mine.promotes));
  // Saves the reader from looking for a tactic that is not there.
  return say(false, false, m.replyLine.length >= 2 && e.quiet);
}

/** The reasons of a mistake split between the two lines that show them; nothing when only the evaluation tells the moves apart. */
export function beside(m: ReviewedMove): { played: string; better: string } | null {
  if (!m.best || !m.replyLine.length || !(isError(m.cls) || m.cls === 'inaccuracy') || vague(m)) return null;
  const e = t.explain;
  const { san } = m.best;
  const f = findMotifs({ ...m, bestSan: san, reply: m.replyLine[0] });
  const help = whyBest(m);
  const better = f.missedMate ? e.missedMate(f.missedMate, san) : f.missedCapture ? e.missedCapture(f.missedCapture, san) : f.missedFork ? e.missedFork(san, f.missedFork.slice(0, 2)) : help && !help.bare ? help.text : reasons(m).better.join(' ');
  // With nothing to tell about a line its outcome is said, unless it is the same for both.
  const outcome = (move: string, s: Score) => (sameSide(m) ? '' : e.leaves(move, standing(s, false)));
  return { played: why(m, false, true) || outcome(m.san, m.after), better: better || outcome(san, m.before) };
}

/**
 * Where a move leads, without a word about better ones, so it can be shown before a puzzle is solved.
 * `line` starts with the move itself; `owed` is what the opponent is ahead by in an exchange that
 * the move before it was part of, in pawns.
 */
export function leadsTo(m: { color: Color; uci: string; fenBefore: string; fenAfter: string; before: Score; after: Score; loss: number; line: string[]; owed: number }): string {
  const e = t.explain;
  if (m.after.type === 'over') return m.after.v === 0 ? e.draw : e.mate;
  const [san, reply] = m.line;
  const parts: string[] = [];
  const { gain, line } = lineGain(m.fenBefore, m.line, m.color);
  const by = line.length > 1 ? line.at(-1)! : '';
  // Taking back what was just taken wins nothing.
  const won = Math.max(0, gain - m.owed);
  const f = findMotifs({ ...m, reply, replyLine: m.line.slice(1) });
  const mate = mateFor(m.after, m.color);
  const mated = mateFor(m.after, m.color === 'w' ? 'b' : 'w');

  if (mate) parts.push(e.forcesMate(mate));
  else if (mated) parts.push(reply ? e.allowsMate(mated, reply) : e.getsMated(mated));
  else if (m.loss >= 5) {
    if (f.forked) parts.push(e.forked(reply, f.forked.slice(0, 2)));
    else if (f.lost) parts.push(e.loses(f.lost, reply));
    else if (gain < 0) parts.push(e.losesBy(-gain, by));
  } else {
    if (won) parts.push(e.winsBy(won, by));
    else if (gain > 0) parts.push(e.takesBack);
    else if (gain < 0) parts.push(e.losesBy(-gain, by), e.worthIt);
    const fork = forkTargets(m.fenAfter, m.uci.slice(2, 4) as Square, m.color);
    const next = aim(m.fenBefore, san, m.color);
    if (fork.length) parts.push(e.forks(fork.slice(0, 2)));
    else if (next) parts.push(e.threatens(san, next.piece, next.san));
  }
  // The score stands next to the move, so it is put into words only when there is nothing else to say.
  if (!parts.length) parts.push(m.loss >= 5 ? shift(m.before, m.after) : e.outcome(standing(m.after)));
  return parts.join(' ');
}

/** What the best move brings when its line wins nothing that the mistake would not win as well: a threat, a pawn or the evaluation. */
export function whyBest(m: ReviewedMove): { text: string; point: Point; /** Only the evaluation says it. */ bare?: boolean } | null {
  const f = findMotifs({ ...m, bestSan: m.best?.san, reply: m.replyLine[0] });
  if (mateFor(m.before, m.color) || f.missedCapture || f.missedFork || lineGap(m).wins) return null;
  const help = helps(m);
  if (help) return help;
  const next = threat(m.fenBefore, m.best!.uci);
  if (next) return { text: t.explain.threatens(m.best!.san, next.piece, next.san), point: answered(m.bestLine, 1, next.next) };
  const { mine } = runners(m);
  return mine
    ? { text: t.explain.ownPawn(m.best!.san, endOf(m.fenBefore, m.bestLine.slice(0, mine.at)), mine.promotes), point: point(m.bestLine, mine.at, true) }
    : { text: t.explain.outcome(standing(m.before)), point: point(m.bestLine, 1, false), bare: true };
}

/** Who stands better and how much: 0 for equal up to 3 for winning. */
function level(s: Score): { side: Color; size: number } {
  const v = Math.abs(s.v);
  return { side: s.v > 0 ? 'w' : 'b', size: s.type !== 'cp' ? (s.v ? 3 : 0) : v < 50 ? 0 : v < 150 ? 1 : v < 300 ? 2 : 3 };
}

/** A score in words, with the number after it. */
function standing(s: Score, scored = true): string {
  const { side, size } = level(s);
  return t.explain.standing(side, size) + (scored ? ` (${formatScore(s)})` : '');
}

/** Whether the same side stands as much better after the move as before: worth saying even when the lines explain the rest. */
/** A mistake that only the evaluation shows. */
const vague = (m: ReviewedMove) => m.after.type !== 'over' && (isError(m.cls) || m.cls === 'inaccuracy') && !concrete(m);

/** What a mistake did to the standing of the side that made it. */
export function drift({ before, after, color }: ReviewedMove): 'gone' | 'behind' | 'smaller' | 'worse' {
  const [a, b] = [before, after].map(level).map((x) => (x.side === color ? x.size : -x.size));
  return b < 0 ? (a < 0 ? 'worse' : 'behind') : a > 0 && b > 0 ? 'smaller' : 'gone';
}

export function sameSide({ before, after }: ReviewedMove): boolean {
  const [a, b] = [level(before), level(after)];
  return !!a.size && a.size === b.size && a.side === b.side;
}

/** How a move changed the evaluation; the same words are not said twice. */
export function shift(before: Score, after: Score, scored = true): string {
  const [a, b] = [level(before), level(after)];
  return a.size && a.size === b.size && a.side === b.side
    ? t.explain.still(t.explain.standing(a.side, a.size), scored ? `, ${formatScore(before)} → ${formatScore(after)}` : '')
    : t.explain.scores(standing(before, scored), standing(after, scored));
}

/** Text for an AI chat: the game plus engine facts, so the model explains instead of guessing. */
export function chatPrompt(r: Review): string {
  const p = t.prompt;
  const { game } = r;
  const others = r.own === false;
  const facts = r.moves
    .filter((m) => (others || m.color === r.side) && (isError(m.cls) || m.cls === 'inaccuracy' || m.cls === 'brilliant'))
    .map(
      (m) =>
        `- ${numbered(m)} [${m.cls}] ${formatScore(m.before)} → ${formatScore(m.after)}. ` +
        `${p.better}: ${m.bestLine.join(' ') || '-'}. ${p.reply}: ${m.replyLine.join(' ') || '-'}.` +
        `${m.clock ? ` ${p.clock}: ${m.clock}.` : ''}\n  FEN: ${m.fenBefore}`,
    );
  return [
    others ? p.introOther : p.intro(r.side),
    p.facts,
    p.ask,
    '',
    p.players(game.white, String(game.whiteElo ?? '?'), game.black, String(game.blackElo ?? '?'), game.result),
    p.opening(r.opening ?? p.unknown, r.accuracy.w.toFixed(0), r.accuracy.b.toFixed(0)),
    '',
    `${p.moves}: ${r.moves.map((m, i) => (m.color === 'w' || i === 0 ? numbered(m) : m.san)).join(' ')}`,
    '',
    others ? p.momentsOther : p.moments,
    ...(facts.length ? facts : [p.none]),
  ].join('\n');
}
