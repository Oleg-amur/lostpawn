import { t } from './i18n';
import { findMotifs, formatScore, isError, mateFor, numbered, sacrifice } from './review';
import type { Review, ReviewedMove } from './types';

/** One or two sentences about a move, built from engine facts in the current language. */
export function explain(m: ReviewedMove): string {
  const e = t.explain;
  const best = m.best?.san;
  const wrong = isError(m.cls) || m.cls === 'inaccuracy';
  if (m.after.type === 'over' && !wrong) return m.after.v === 0 ? e.draw : e.mate;
  switch (m.cls) {
    case 'book':
      return m.opening ? `${m.opening}.` : e.book;
    case 'forced':
      return e.forced;
    case 'brilliant': {
      const given = sacrifice(m);
      const mate = mateFor(m.after, m.color);
      if (!given) return e.best;
      return mate ? e.givesForMate(given.piece, mate) : e.gives(given.piece);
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
  if (m.after.type === 'over') parts.push(e.draw);
  else if (f.allowedMate) parts.push(e.allowsMate(f.allowedMate, reply ?? '…'));
  else if (f.forked) parts.push(e.forked(reply, f.forked.slice(0, 2)));
  else if (f.lost) parts.push(e.loses(f.lost, reply));

  if (best) {
    if (f.missedMate) parts.push(e.missedMate(f.missedMate, best));
    else if (f.missedCapture) parts.push(e.missedCapture(f.missedCapture, best));
    else if (f.missedFork) parts.push(e.missedFork(best, f.missedFork.slice(0, 2)));
    else parts.push(e.stronger(best));
  }
  parts.push(e.scores(formatScore(m.before), formatScore(m.after)));
  return parts.join(' ');
}

/** Text for ChatGPT: the game plus engine facts, so the model explains instead of guessing. */
export function chatPrompt(r: Review): string {
  const p = t.prompt;
  const { game } = r;
  const facts = r.moves
    .filter((m) => m.color === r.side && (isError(m.cls) || m.cls === 'inaccuracy' || m.cls === 'brilliant'))
    .map(
      (m) =>
        `- ${numbered(m)} [${m.cls}] ${formatScore(m.before)} → ${formatScore(m.after)}. ` +
        `${p.better}: ${m.bestLine.join(' ') || '-'}. ${p.reply}: ${m.replyLine.join(' ') || '-'}.` +
        `${m.clock ? ` ${p.clock}: ${m.clock}.` : ''}\n  FEN: ${m.fenBefore}`,
    );
  return [
    p.intro(r.side),
    p.facts,
    p.ask,
    '',
    p.players(game.white, String(game.whiteElo ?? '?'), game.black, String(game.blackElo ?? '?'), game.result),
    p.opening(r.opening ?? p.unknown, r.accuracy.w.toFixed(0), r.accuracy.b.toFixed(0)),
    '',
    `${p.moves}: ${r.moves.map((m, i) => (m.color === 'w' || i === 0 ? numbered(m) : m.san)).join(' ')}`,
    '',
    p.moments,
    ...(facts.length ? facts : [p.none]),
  ].join('\n');
}
