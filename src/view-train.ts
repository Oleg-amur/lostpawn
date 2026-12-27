import { Chess } from 'chess.js';
import { Board } from './board';
import { Engine } from './engine';
import type { View } from './main';
import { finished, isError, numbered, winFor } from './review';
import { getItem, setItem } from './store';
import type { Review, ReviewedMove } from './types';
import { h } from './ui';

type Puzzle = { review: Review; move: ReviewedMove; id: string };

/** Losing up to this much win probability still counts as solving it. */
const TOLERANCE = 5;

export function puzzlesFrom(reviews: Review[]): Puzzle[] {
  return reviews
    .sort((a, b) => b.savedAt - a.savedAt)
    .flatMap((review) =>
      review.moves
        // Lost positions teach little: skip those where even the best move does not help.
        .filter((m) => m.color === review.side && isError(m.cls) && m.best && winFor(m.before, m.color) >= 25)
        .map((move) => ({ review, move, id: `${review.game.id}#${move.ply}` })),
    );
}

export function trainView(
  reviews: Review[],
  openReview: (r: Review, ply: number) => void,
  home: () => void,
  only?: { label: string; test: (m: ReviewedMove) => boolean },
): View {
  const all = puzzlesFrom(reviews).filter((p) => !only || only.test(p.move));
  let solved = new Set<string>();
  try {
    solved = new Set(JSON.parse(getItem('solved') || '[]'));
  } catch {
    // Damaged storage: start over.
  }
  if (!all.length) {
    return {
      el: h(
        'section',
        { class: 'empty' },
        h('h1', {}, only ? 'Таких задач нет' : 'Здесь будут твои ошибки'),
        h('p', {}, only ? 'Эти ошибки были в уже проигранных позициях, их перерешивать нет смысла.' : 'Разбери партию, и каждый твой зевок станет задачей: та же позиция, но ход можно выбрать заново.'),
        h('button', { class: 'btn primary', onclick: home }, 'Выбрать партию'),
      ),
    };
  }

  let queue = all.filter((p) => !solved.has(p.id));
  let engine: Engine | undefined;
  let tries = 0;
  let alive = true;
  let board: Board | undefined;

  const boardBox = h('div', { class: 'stage' });
  const panel = h('div', { class: 'right' });
  const el = h('section', { class: 'review train' }, h('div', { class: 'left' }, boardBox), panel);

  function next() {
    const p = queue[0];
    board?.destroy();
    board = undefined;
    if (!p) {
      boardBox.replaceChildren();
      panel.replaceChildren(
        h('h1', {}, 'Всё перерешал'),
        h('p', {}, `Задач решено: ${all.length}. Разбери ещё партию или пройди эти заново.`),
        h(
          'div',
          { class: 'row' },
          h('button', { class: 'btn primary', onclick: home }, 'К партиям'),
          h(
            'button',
            {
              class: 'btn',
              onclick: () => {
                for (const x of all) solved.delete(x.id);
                save();
                queue = [...all];
                next();
              },
            },
            'Пройти заново',
          ),
        ),
      );
      return;
    }
    tries = 0;
    board = new Board(p.move.color, (uci) => void check(p, uci));
    boardBox.replaceChildren(board.el);
    ask(p, `Ты сыграл ${numbered(p.move)}. Найди ход сильнее.`);
  }

  const save = () => setItem('solved', JSON.stringify([...solved]));

  function ask(p: Puzzle, text: string, kind = '') {
    board!.show({ fen: p.move.fenBefore, hint: tries > 1 ? p.move.best!.uci.slice(0, 2) : undefined });
    draw(p, text, kind, [
      h('button', { class: 'btn', onclick: () => reveal(p) }, 'Показать ответ'),
      h('button', { class: 'btn', onclick: () => skip() }, 'Пропустить'),
    ]);
  }

  function draw(p: Puzzle, text: string, kind: string, buttons: HTMLElement[]) {
    const { game } = p.review;
    panel.replaceChildren(
      h('p', { class: 'muted' }, `${only ? `${only.label}. ` : ''}Осталось ${queue.length} из ${all.length}`),
      h('h1', {}, p.move.color === 'w' ? 'Ход белых' : 'Ход чёрных'),
      h('p', { class: `feedback ${kind}`, role: 'status' }, text),
      h('div', { class: 'row' }, ...buttons),
      h('button', { class: 'link', onclick: () => openReview(p.review, p.move.ply) }, `${game.white} – ${game.black}: открыть в разборе`),
    );
  }

  function skip() {
    queue.push(queue.shift()!);
    next();
  }

  function finish(p: Puzzle, uci: string, text: string, kind: string) {
    const chess = new Chess(p.move.fenBefore);
    chess.move(uci);
    board!.show({ fen: chess.fen(), last: uci, cls: 'best', locked: true });
    draw(p, text, kind, [h('button', { class: 'btn primary', onclick: next }, 'Дальше')]);
  }

  function reveal(p: Puzzle) {
    // Shown, not solved: it comes back at the end of the queue.
    queue.push(queue.shift()!);
    finish(p, p.move.best!.uci, `${p.move.bestLine.join(' ')}. ${p.move.text}`, '');
  }

  function success(p: Puzzle, uci: string, text: string) {
    solved.add(p.id);
    save();
    queue = queue.filter((x) => x !== p);
    finish(p, uci, text, 'ok');
  }

  async function check(p: Puzzle, uci: string) {
    const best = p.move.best!;
    // The board always promotes to a queen; trust the engine if it wanted another piece.
    if (uci.slice(0, 4) === best.uci.slice(0, 4)) return success(p, best.uci, `Да, ${best.san}! ${p.move.text}`);
    const chess = new Chess(p.move.fenBefore);
    const san = chess.move(uci).san;
    if (uci !== p.move.uci) {
      board!.show({ fen: chess.fen(), last: uci, locked: true });
      draw(p, `Проверяю ${san}…`, '', []);
      try {
        const over = finished(chess);
        engine ??= new Engine();
        const score = over ?? (await engine.analyse({ startFen: chess.fen(), moves: [], blackToMove: chess.turn() === 'b' }, 300_000))[0].score;
        if (!alive || queue[0] !== p) return;
        if (winFor(p.move.before, p.move.color) - winFor(score, p.move.color) <= TOLERANCE) {
          return success(p, uci, `${san} тоже хорош. Движок выбрал бы ${best.san}.`);
        }
      } catch (e) {
        if (alive) ask(p, (e as Error).message, 'bad');
        return;
      }
    }
    tries++;
    ask(p, uci === p.move.uci ? 'Это тот же ход, что и в партии.' : `${san} не помогает. ${tries > 1 ? 'Подсказка на доске.' : 'Попробуй ещё.'}`, 'bad');
  }

  next();
  return {
    el,
    destroy: () => {
      alive = false;
      engine?.dispose();
      board?.destroy();
    },
  };
}
