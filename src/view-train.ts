import { Chess } from 'chess.js';
import { Board } from './board';
import { Engine } from './engine';
import { leadsTo } from './explain';
import { t } from './i18n';
import type { View } from './main';
import { byLoss, captured, finished, formatScore, isError, numbered, toSan, winFor } from './review';
import { getItem, setItem } from './store';
import type { Cls, Color, Review, ReviewedMove, Score } from './types';
import { badge, h } from './ui';

type Puzzle = { review: Review; move: ReviewedMove; id: string };

/** Losing up to this much win probability still counts as solving it. */
const TOLERANCE = 5;

const NODES = 300_000;

/** A move that was tried or shown, and where it leads. `line` starts with the move itself. */
type Try = { uci: string; san: string; cls: Cls; loss: number; after: Score; line: string[] };

/** The puzzle on the board. Once solved or shown it stays open for trying other moves. */
type Current = { p: Puzzle; tries: Try[]; wrong: number; state: 'open' | 'solved' | 'shown'; searched: boolean };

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
  let now: Current | undefined;
  let alive = true;
  let board: Board | undefined;

  /** The line on the board, and how many of its moves are made. */
  let shown: { line: Try; at: number } | undefined;

  const boardBox = h('div', { class: 'stage' });
  const panel = h('div', { class: 'right' });
  const el = h('section', { class: 'review train' }, h('div', { class: 'left' }, boardBox), panel);

  function next() {
    const p = queue[0];
    shown = now = undefined;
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
    const c: Current = (now = { p, tries: [], wrong: 0, state: 'open', searched: false });
    board = new Board(p.move.color, (uci) => void check(c, uci));
    boardBox.replaceChildren(board.el);
    draw(c, t.train.task(numbered(p.move)));
    toStart(c);
  }

  const save = () => setItem('solved', JSON.stringify([...solved]));

  /** Puts the puzzle back on the board, ready for another move. */
  function toStart(c: Current) {
    const { fenBefore, best } = c.p.move;
    board!.show({ fen: fenBefore, hint: c.state === 'open' && c.wrong > 1 ? best!.uci.slice(0, 2) : undefined });
    if (shown) shown.at = 0;
    mark();
  }

  /** Shows a line after `at` of its moves; before the first one another move can be tried. */
  function go(c: Current, line: Try, at: number) {
    shown = { line, at: Math.max(0, Math.min(line.line.length, at)) };
    if (!shown.at) return toStart(c);
    const chess = new Chess(c.p.move.fenBefore);
    for (const san of line.line.slice(0, shown.at)) chess.move(san);
    board!.show({ fen: chess.fen(), last: chess.history({ verbose: true }).at(-1)!.lan, cls: shown.at === 1 ? line.cls : undefined, locked: true });
    mark();
  }

  function mark() {
    for (const b of panel.querySelectorAll<HTMLElement>('.line button')) {
      const on = shown && shown.at > 0 && b.dataset.at === `${shown.line.uci} ${shown.at}`;
      if (on) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    }
  }

  function draw(c: Current, text: string, kind = '') {
    const { p } = c;
    const { game } = p.review;
    const open = c.state === 'open';
    const btn = (label: string, onclick: () => void, primary = false) => h('button', { class: `btn${primary ? ' primary' : ''}`, onclick }, label);
    panel.replaceChildren(
      h('p', { class: 'muted' }, `${only ? `${only.label}. ` : ''}${t.train.left(queue.length, all.length)}`),
      h('h1', {}, p.move.color === 'w' ? t.train.white : t.train.black),
      h('p', { class: `feedback ${kind}`, role: 'status' }, text),
      h(
        'div',
        { class: 'row' },
        ...(open
          ? [btn(t.train.show, () => reveal(c)), btn(t.train.skip, skip)]
          : [btn(t.train.next, next, true), btn(t.train.another, () => toStart(c)), c.searched ? null : btn(t.train.more, () => void more(c))]),
      ),
      c.tries.length ? h('div', { class: 'tries' }, h('p', { class: 'muted' }, t.train.linesNote), ...c.tries.map((x) => card(c, x))) : '',
      h('button', { class: 'link', onclick: () => openReview(p.review, p.move.ply) }, t.train.open(game.white, game.black)),
    );
    mark();
  }

  function card(c: Current, x: Try) {
    const { move, review } = c.p;
    const chess = new Chess(move.fenBefore);
    chess.move(x.uci);
    const [mine, theirs] = [review.moves[move.ply - 3], review.moves[move.ply - 2]].map((m) => (m ? captured(m) : 0));
    const text = leadsTo({ ...x, color: move.color, fenBefore: move.fenBefore, fenAfter: chess.fen(), before: move.before, owed: Math.max(0, theirs - mine) });
    // Before the answer nothing says which move the engine prefers.
    const tags = [x.uci === move.uci && t.train.fromGame, x.uci === move.best!.uci && t.train.top].filter(Boolean);
    return h(
      'article',
      { class: 'try', 'data-uci': x.uci },
      h('div', { class: 'verdict' }, badge(x.cls), h('b', {}, x.san), h('small', {}, tags.join(', ')), h('span', { class: 'score' }, formatScore(x.after))),
      h('p', {}, text),
      h('div', { class: 'line' }, ...x.line.map((san, i) => h('button', { 'data-at': `${x.uci} ${i + 1}`, onclick: () => go(c, x, i + 1) }, san))),
    );
  }

  /** Adds a move to the list, strongest first. */
  function add(c: Current, x: Try) {
    if (c.tries.some((y) => y.uci === x.uci)) return;
    c.tries.push(x);
    const { best } = c.p.move;
    c.tries.sort((a, b) => Number(b.uci === best!.uci) - Number(a.uci === best!.uci) || a.loss - b.loss);
  }

  const bestTry = ({ move: m }: Puzzle): Try => ({ ...m.best!, cls: 'best', loss: 0, after: m.before, line: m.bestLine });
  const gameTry = ({ move: m }: Puzzle): Try => ({ uci: m.uci, san: m.san, cls: m.cls, loss: m.loss, after: m.after, line: [m.san, ...m.replyLine] });

  function makeTry(p: Puzzle, uci: string, san: string, after: Score, rest: string[]): Try {
    const loss = Math.max(0, winFor(p.move.before, p.move.color) - winFor(after, p.move.color));
    return { uci, san, cls: byLoss(loss), loss, after, line: [san, ...rest] };
  }

  function skip() {
    queue.push(queue.shift()!);
    next();
  }

  /** The puzzle is over: its best move and the one from the game join the list. */
  function finish(c: Current, state: 'solved' | 'shown') {
    c.state = state;
    add(c, bestTry(c.p));
    add(c, gameTry(c.p));
  }

  function reveal(c: Current) {
    // Shown, not solved: it comes back at the end of the queue.
    queue.push(queue.shift()!);
    finish(c, 'shown');
    draw(c, t.train.answer(c.p.move.best!.san));
    go(c, c.tries[0], 1);
  }

  async function check(c: Current, uci: string) {
    const { p } = c;
    const best = p.move.best!;
    let tried = c.tries.find((x) => x.uci === uci) ?? (uci === best.uci ? bestTry(p) : uci === p.move.uci ? gameTry(p) : undefined);
    if (!tried) {
      const chess = new Chess(p.move.fenBefore);
      const san = chess.move(uci).san;
      const fen = chess.fen();
      board!.show({ fen, last: uci, locked: true });
      draw(c, t.train.checking(san));
      const over = finished(chess);
      const found = over ? { score: over, pv: [] } : await search(c, fen, 2).then((lines) => lines?.[0]);
      if (!found || now !== c) return;
      tried = makeTry(p, uci, san, found.score, toSan(fen, found.pv));
    }
    add(c, tried);
    const good = tried.loss <= TOLERANCE;
    if (good && c.state === 'open') {
      solved.add(p.id);
      save();
      queue = queue.filter((x) => x !== p);
      finish(c, 'solved');
    }
    if (!good && c.state === 'open') c.wrong++;
    const { san } = tried;
    const text = good
      ? uci === best.uci ? t.train.right(san) : t.train.alsoGood(san, best.san)
      : c.state !== 'open' ? t.train.weaker(san, best.san)
      : uci === p.move.uci ? t.train.same
      : c.wrong > 1 ? t.train.wrongHint(san) : t.train.wrong(san);
    draw(c, text, good ? 'ok' : 'bad');
    // A good move stays on the board; after a weak one the next try can start at once.
    go(c, tried, good ? 1 : 0);
  }

  /** Runs the engine; on failure says so, puts the puzzle back and returns nothing. */
  async function search(c: Current, fen: string, width: number) {
    try {
      engine ??= new Engine();
      return await engine.analyse({ startFen: fen, moves: [], blackToMove: fen.split(' ')[1] === 'b' }, NODES * (width / 2), undefined, width);
    } catch (e) {
      engine?.dispose();
      engine = undefined;
      if (!alive || now !== c) return;
      draw(c, (e as Error).message, 'bad');
      toStart(c);
    }
  }

  /** Adds the other moves that would have solved it. */
  async function more(c: Current) {
    const { p } = c;
    const { fenBefore } = p.move;
    c.searched = true;
    draw(c, t.train.searching);
    const lines = await search(c, fenBefore, 5);
    if (now !== c) return;
    if (!lines) {
      c.searched = false;
      return draw(c, t.errors.engine, 'bad');
    }
    const before = c.tries.length;
    for (const l of lines) {
      const [san, ...rest] = toSan(fenBefore, l.pv, 7);
      const x = makeTry(p, l.pv[0], san, l.score, rest);
      if (x.loss <= TOLERANCE) add(c, x);
    }
    draw(c, c.tries.length > before ? t.train.found(c.tries.length - before) : t.train.noMore);
  }

  const onKey = (e: KeyboardEvent) => {
    const delta = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!delta || !shown || !now || e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement).tagName === 'SELECT') return;
    e.preventDefault();
    go(now, shown.line, shown.at + delta);
  };
  document.addEventListener('keydown', onKey);

  next();
  return {
    el,
    destroy: () => {
      alive = false;
      now = undefined;
      document.removeEventListener('keydown', onKey);
      engine?.dispose();
      board?.destroy();
    },
  };
}
