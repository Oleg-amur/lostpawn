import '@fontsource-variable/golos-text';
import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.cburnett.css';
import './style.css';
import { restore } from './archive';
import { Batch } from './batch';
import { analyseAll } from './engine';
import { gameView } from './view-game';
import { homeView } from './view-home';
import { statsView } from './view-stats';
import { trainView } from './view-train';
import { buildReview, prepare } from './review';
import { MOTIFS, motifOf, type Motif } from './stats';
import { getItem, loadReviews, saveReview } from './store';
import { h } from './ui';
import type { Color, Game, Review, ReviewedMove } from './types';

export type View = { el: HTMLElement; destroy?: () => void; refresh?: () => void };

const FAST = 300_000;
const DEEP = 1_000_000;

const app = document.getElementById('app')!;
const main = h('main');
const nav = {
  home: h('button', { onclick: () => showHome() }, 'Партии'),
  train: h('button', { onclick: () => showTrain() }, 'Тренировка'),
  stats: h('button', { onclick: () => showStats() }, 'Статистика'),
};
const running = h('button', { class: 'running', hidden: true, onclick: () => showStats() });
app.append(
  h(
    'header',
    { class: 'top' },
    h('button', { class: 'logo', onclick: () => showHome(), 'aria-label': 'Зевок, на главную' }, 'Зевок', h('i', { 'aria-hidden': 'true' }, '??')),
    h('nav', {}, nav.home, nav.train, nav.stats),
    running,
  ),
  main,
);

const reviews = new Map<string, Review>();
const batch = new Batch(
  async (game, signal) => {
    await review(game, sideFor(game), FAST, () => {}, signal);
  },
  () => {
    running.hidden = !batch.running;
    running.textContent = `Разбор ${batch.done + batch.failed} из ${batch.total}`;
    current?.refresh?.();
  },
);
let current: View | undefined;

function show(view: View, tab?: keyof typeof nav) {
  current?.destroy?.();
  current = view;
  main.replaceChildren(view.el);
  for (const [k, b] of Object.entries(nav)) b.setAttribute('aria-current', k === tab ? 'page' : 'false');
  scrollTo(0, 0);
}

function showHome() {
  show(homeView(reviews, openGame), 'home');
}

function showTrain(motif?: Motif) {
  const only = motif && { label: MOTIFS[motif], test: (m: ReviewedMove) => motifOf(m) === motif };
  show(trainView([...reviews.values()], showReview, showHome, only), 'train');
}

function showStats() {
  show(statsView(reviews, batch, { open: showReview, train: showTrain, home: showHome }), 'stats');
}

function showReview(r: Review, ply = 0) {
  show(
    gameView(r, ply, {
      deeper: r.nodes < DEEP ? () => analyse(r.game, r.side, DEEP) : undefined,
      changed: () => void saveReview(r),
      train: () => showTrain(),
    }),
  );
}

function openGame(game: Game) {
  const saved = reviews.get(game.id);
  if (saved) return showReview(saved);
  void analyse(game, sideFor(game), FAST);
}

const sideFor = (game: Game): Color => (game.black.toLowerCase() === getItem('nick').toLowerCase() ? 'b' : 'w');

let book: Promise<Record<string, string>> | undefined;
const loadBook = () =>
  (book ??= fetch('book.json')
    .then((r) => (r.ok ? r.json() : {}))
    // Without the book the review still works, opening moves are just judged like any other.
    .catch(() => ({})));

/** Runs the engine over a game and keeps the result. */
async function review(game: Game, side: Color, nodes: number, onProgress: (done: number, total: number) => void, signal: AbortSignal) {
  const prepared = prepare(game.pgn);
  const total = prepared.positions.length;
  const [lines, openings] = await Promise.all([
    analyseAll(prepared.positions, nodes, (done) => onProgress(done, total), signal),
    loadBook(),
  ]);
  const result = buildReview(game, prepared, lines, openings, side, nodes);
  reviews.set(game.id, result);
  void saveReview(result);
  return result;
}

async function analyse(game: Game, side: Color, nodes: number) {
  const abort = new AbortController();
  const bar = h('progress', { max: 1, value: 0 });
  const status = h('p', { class: 'muted', role: 'status' }, 'Запускаю Stockfish…');
  const actions = h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => showHome() }, 'Отмена'));
  show({
    el: h('section', { class: 'loading' }, h('h1', {}, `${game.white} – ${game.black}`), bar, status, actions),
    destroy: () => abort.abort(),
  });
  batch.pause();
  try {
    const result = await review(
      game,
      side,
      nodes,
      (done, total) => {
        bar.max = total;
        bar.value = done;
        status.textContent = `Позиция ${done} из ${total}`;
      },
      abort.signal,
    );
    if (!abort.signal.aborted) showReview(result);
  } catch (e) {
    if (abort.signal.aborted) return;
    console.error(e);
    bar.remove();
    status.textContent = e instanceof Error ? e.message : 'Разбор не удался.';
    actions.replaceChildren(
      h('button', { class: 'btn primary', onclick: () => analyse(game, side, nodes) }, 'Повторить'),
      h('button', { class: 'btn', onclick: () => showHome() }, 'К партиям'),
    );
  } finally {
    batch.resume();
  }
}

for (const r of await loadReviews()) reviews.set(r.game.id, r);
await restore(getItem('nick'));
showHome();
