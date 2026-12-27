import { Chess } from 'chess.js';
import { Board } from './board';
import { Engine } from './engine';
import { explain } from './explain';
import { t } from './i18n';
import type { View } from './main';
import { finished, isError, numbered, toSan, winFor } from './review';
import { getItem, setItem } from './store';
import type { Color, Review, ReviewedMove } from './types';
import { h } from './ui';

type Puzzle = { review: Review; move: ReviewedMove; id: string };

/** Losing up to this much win probability still counts as solving it. */
const TOLERANCE = 5;

/** A review and the side whose mistakes to train. */
export type Source = { review: Review; side: Color };

export function puzzlesFrom(sources: Source[]): Puzzle[] {
  return [...sources]
    .sort((a, b) => b.review.savedAt - a.review.savedAt)
    .flatMap(({ review, side }) =>
      review.moves
        // Lost positions teach little: skip those where even the best move does not help.
        .filter((m) => m.color === side && isError(m.cls) && m.best && winFor(m.before, m.color) >= 25)
        .map((move) => ({ review, move, id: `${review.game.id}#${move.ply}` })),
    );
}

export function trainView(
  sources: Source[],
  openReview: (r: Review, ply: number) => void,
  home: () => void,
  only?: { label: string; test: (m: ReviewedMove) => boolean },
): View {
  const all = puzzlesFrom(sources).filter((p) => !only || only.test(p.move));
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
        h('h1', {}, only ? t.train.noneTitle : t.train.emptyTitle),
        h('p', {}, only ? t.train.noneText : t.train.emptyText),
        h('button', { class: 'btn primary', onclick: home }, t.train.pick),
      ),
    };
  }

  let queue = all.filter((p) => !solved.has(p.id));
  let engine: Engine | undefined;
  let tries = 0;
  let alive = true;
  let board: Board | undefined;

  /** The line being looked at after the answer, and how many of its moves are on the board. */
  let shown: { go: (at: number) => void; at: number } | undefined;

  const boardBox = h('div', { class: 'stage' });
  const panel = h('div', { class: 'right' });
  const el = h('section', { class: 'review train' }, h('div', { class: 'left' }, boardBox), panel);

  function next() {
    const p = queue[0];
    shown = undefined;
    board?.destroy();
    board = undefined;
    if (!p) {
      boardBox.replaceChildren();
      panel.replaceChildren(
        h('h1', {}, t.train.doneTitle),
        h('p', {}, t.train.doneText(all.length)),
        h(
          'div',
          { class: 'row' },
          h('button', { class: 'btn primary', onclick: home }, t.train.toGames),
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
            t.train.again,
          ),
        ),
      );
      return;
    }
    tries = 0;
    board = new Board(p.move.color, (uci) => void check(p, uci));
    boardBox.replaceChildren(board.el);
    ask(p, t.train.task(numbered(p.move)));
  }

  const save = () => setItem('solved', JSON.stringify([...solved]));

  function ask(p: Puzzle, text: string, kind = '') {
    board!.show({ fen: p.move.fenBefore, hint: tries > 1 ? p.move.best!.uci.slice(0, 2) : undefined });
    draw(p, text, kind, [
      h('button', { class: 'btn', onclick: () => reveal(p) }, t.train.show),
      h('button', { class: 'btn', onclick: () => skip() }, t.train.skip),
    ]);
  }

  function draw(p: Puzzle, text: string, kind: string, buttons: HTMLElement[], lines: HTMLElement[] = []) {
    const { game } = p.review;
    panel.replaceChildren(
      h('p', { class: 'muted' }, `${only ? `${only.label}. ` : ''}${t.train.left(queue.length, all.length)}`),
      h('h1', {}, p.move.color === 'w' ? t.train.white : t.train.black),
      h('p', { class: `feedback ${kind}`, role: 'status' }, text),
      ...lines,
      h('div', { class: 'row' }, ...buttons),
      h('button', { class: 'link', onclick: () => openReview(p.review, p.move.ply) }, t.train.open(game.white, game.black)),
    );
  }

  function skip() {
    queue.push(queue.shift()!);
    next();
  }

  /** A line whose moves can be clicked, or walked with the arrow keys, to see them on the board. */
  function line(label: string, fenBefore: string, sans: string[]) {
    const go = (at: number) => {
      const chess = new Chess(fenBefore);
      for (const san of sans.slice(0, at)) chess.move(san);
      board!.show({ fen: chess.fen(), last: chess.history({ verbose: true }).at(-1)?.lan, locked: true });
      panel.querySelectorAll('.line [aria-current]').forEach((b) => b.removeAttribute('aria-current'));
      buttons[at - 1]?.setAttribute('aria-current', 'true');
      shown = { go: (to) => go(Math.max(0, Math.min(sans.length, to))), at };
    };
    const buttons = sans.map((san, i) => h('button', { onclick: () => go(i + 1) }, san));
    return { el: h('div', { class: 'line' }, h('small', {}, label), ...buttons), go };
  }

  /** `own` is the line after a good move that is not the engine's first choice. */
  function finish(p: Puzzle, uci: string, text: string, kind: string, own?: string[]) {
    const { fenBefore, bestLine, san, replyLine } = p.move;
    const lines = [
      ...(own ? [line(t.train.yourLine, fenBefore, own)] : []),
      line(t.game.better, fenBefore, bestLine),
      line(t.train.gameLine, fenBefore, [san, ...replyLine]),
    ];
    draw(p, text, kind, [h('button', { class: 'btn primary', onclick: next }, t.train.next)], [
      h('div', { class: 'lines' }, ...lines.map((l) => l.el), h('p', { class: 'muted' }, t.train.linesNote)),
    ]);
    lines[0].go(1);
    const chess = new Chess(fenBefore);
    chess.move(uci);
    board!.show({ fen: chess.fen(), last: uci, cls: 'best', locked: true });
  }

  const played = (p: Puzzle) => `${t.train.inGame(numbered(p.move))} ${explain(p.move)}`;

  function reveal(p: Puzzle) {
    // Shown, not solved: it comes back at the end of the queue.
    queue.push(queue.shift()!);
    finish(p, p.move.best!.uci, `${t.train.answer(p.move.best!.san)}\n${played(p)}`, '');
  }

  function success(p: Puzzle, uci: string, text: string, own?: string[]) {
    solved.add(p.id);
    save();
    queue = queue.filter((x) => x !== p);
    finish(p, uci, text, 'ok', own);
  }

  async function check(p: Puzzle, uci: string) {
    const best = p.move.best!;
    if (uci === best.uci) return success(p, uci, `${t.train.right(best.san)}\n${played(p)}`);
    const chess = new Chess(p.move.fenBefore);
    const san = chess.move(uci).san;
    if (uci !== p.move.uci) {
      board!.show({ fen: chess.fen(), last: uci, locked: true });
      draw(p, t.train.checking(san), '', []);
      try {
        const over = finished(chess);
        engine ??= new Engine();
        const found = over ? null : (await engine.analyse({ startFen: chess.fen(), moves: [], blackToMove: chess.turn() === 'b' }, 300_000))[0];
        const score = over ?? found!.score;
        if (!alive || queue[0] !== p) return;
        if (winFor(p.move.before, p.move.color) - winFor(score, p.move.color) <= TOLERANCE) {
          return success(p, uci, `${t.train.alsoGood(san, best.san)}\n${played(p)}`, [san, ...toSan(chess.fen(), found?.pv ?? [], 5)]);
        }
      } catch (e) {
        engine?.dispose();
        engine = undefined;
        if (alive) ask(p, (e as Error).message, 'bad');
        return;
      }
    }
    tries++;
    ask(p, uci === p.move.uci ? t.train.same : tries > 1 ? t.train.wrongHint(san) : t.train.wrong(san), 'bad');
  }

  const onKey = (e: KeyboardEvent) => {
    const delta = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!delta || !shown || e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement).tagName === 'SELECT') return;
    e.preventDefault();
    shown.go(shown.at + delta);
  };
  document.addEventListener('keydown', onKey);

  next();
  return {
    el,
    destroy: () => {
      alive = false;
      document.removeEventListener('keydown', onKey);
      engine?.dispose();
      board?.destroy();
    },
  };
}
