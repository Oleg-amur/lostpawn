import { explain } from './explain';
import { t } from './i18n';
import { isError } from './review';
import type { Cls, Review, ReviewedMove, Score } from './types';

/** The standard PGN codes behind !!, !, ?!, ? and ??. */
const NAG: Partial<Record<Cls, number>> = { brilliant: 3, great: 1, inaccuracy: 6, mistake: 2, miss: 2, blunder: 4 };

const resultOf = (r: Review) => r.game.result.replace('½-½', '1/2-1/2');

/** Move numbers go before White's moves and wherever Black's move starts a new run of text. */
function number(fen: string, always: boolean): string {
  const [, turn, , , , n] = fen.split(' ');
  return turn === 'w' ? `${n}. ` : always ? `${n}... ` : '';
}

/** Just the moves: "1. e4 e5 2. Nf3 1-0". */
export function movesText(r: Review): string {
  return [...r.moves.map((m, i) => number(m.fenBefore, !i) + m.san), resultOf(r)].join(' ');
}

const evalTag = (s: Score) => (s.type === 'over' ? '' : `[%eval ${s.type === 'mate' ? `#${s.v}` : (s.v / 100).toFixed(2)}]`);

/** The engine's line as a PGN variation. */
function variation(m: ReviewedMove): string {
  const [, turn, , , , n] = m.fenBefore.split(' ');
  const first = Number(n) * 2 + (turn === 'w' ? 0 : 1);
  const moves = m.bestLine.map((san, i) => {
    const ply = first + i;
    return `${ply % 2 ? (i ? '' : `${(ply - 1) / 2}... `) : `${ply / 2}. `}${san}`;
  });
  return `(${moves.join(' ')})`;
}

/** The game with marks, evaluations, explanations and better lines; other chess programs can open it. */
export function reviewPgn(r: Review): string {
  const headers = r.game.pgn.match(/^\s*\[\w+\s+".*"\]\s*$/gm)?.map((line) => line.trim()) ?? [];
  const body = r.moves.map((m) => {
    const wrong = isError(m.cls) || m.cls === 'inaccuracy';
    const say = wrong || m.cls === 'brilliant' || m.cls === 'great' ? `${t.cls[m.cls]}. ${explain(m)}` : '';
    const comment = [evalTag(m.after), m.clock && `[%clk ${m.clock}]`, say].filter(Boolean).join(' ');
    return [
      number(m.fenBefore, true) + m.san,
      NAG[m.cls] && `$${NAG[m.cls]}`,
      comment && `{ ${comment} }`,
      wrong && m.bestLine.length && m.best?.uci !== m.uci && variation(m),
    ].filter(Boolean).join(' ');
  });
  return `${headers.join('\n')}\n\n${body.join(' ')} ${resultOf(r)}\n`.trimStart();
}
