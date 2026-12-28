import '@fontsource-variable/golos-text';
import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.cburnett.css';
import './style.css';
import { archive, onGames, restore } from './archive';
import { adopt, unite } from './unite';
import { readReviews } from './backup';
import { Batch } from './batch';
import { analyseAll } from './engine';
import { APP, lang, LANGS, setLang, t, type Lang } from './i18n';
import { savedMode, savedPeriod } from './filter';
import { gameView } from './view-game';
import { homeView } from './view-home';
import { statsView } from './view-stats';
import { play, setSound, soundOn } from './sound';
import { fits, keepSet, loadSets, newSet, openSet, otherSets, renew, sameStep, type TrainSet } from './sets';
import { nextDay, stepOf, trainView, unfinished, waiting, weigh, type Source } from './view-train';
import { buildReview, prepare, regrade } from './review';
import { motifOf, sideOf, type Motif } from './stats';
import { today } from './progress';
import { getItem, loadReview, loadReviews, saveReview, setItem } from './store';
import { h, svg, toast } from './ui';
import type { Color, Game, Review, ReviewedMove } from './types';

export type View = { el: HTMLElement; destroy?: () => void; refresh?: () => void };

const FAST = 300_000;
const DEEP = 1_000_000;

type Tab = 'home' | 'train' | 'stats';

const app = document.getElementById('app')!;
const main = h('main');
const header = h('header', { class: 'top' });
const running = h('button', { class: 'running', hidden: true, onclick: () => showStats() });
app.append(header, main);

function drawHeader(tab?: Tab) {
  document.documentElement.lang = lang;
  document.title = APP;
  const link = (name: Tab, open: () => void) => h('button', { 'aria-current': name === tab ? 'page' : 'false', onclick: open }, t.nav[name]);
  const language = h(
    'select',
    {
      class: 'lang',
      'aria-label': t.nav.language,
      onchange: () => {
        setLang(language.value as Lang);
        drawHeader(tab);
        drawRunning();
        const y = scrollY;
        if (reopen) redraw(reopen);
        scrollTo(0, y);
      },
    },
    ...Object.entries(LANGS).map(([code, name]) => h('option', { value: code }, name)),
  );
  language.value = lang;
  header.replaceChildren(
    h('button', { class: 'logo', onclick: () => (showHome(), scrollTo(0, 0)), 'aria-label': `${APP}, ${t.nav.logo}` }, APP, h('i', { 'aria-hidden': 'true' }, '??')),
    h('nav', {}, link('home', showHome), link('train', openTrain), link('stats', showStats)),
    h('div', { class: 'end' }, running, sound(), language),
  );
}

function sound() {
  const on = soundOn();
  return h(
    'button',
    {
      class: 'sound',
      'aria-pressed': String(on),
      'aria-label': t.nav.sound,
      title: t.nav.sound,
      onclick: (e: Event) => {
        setSound(!on);
        play('move');
        (e.currentTarget as HTMLElement).replaceWith(sound());
      },
    },
    svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, svg('path', { d: `M4 9v6h4l5 4V5L8 9z ${on ? 'M16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11' : 'm17 9.5 5 5m0-5-5 5'}` })),
  );
}

function drawRunning() {
  running.hidden = !batch.running;
  running.textContent = t.stats.running(batch.done + batch.failed, batch.total);
}

const reviews = new Map<string, Review>();
const batch = new Batch(
  async (game, signal) => {
    // Opened by hand while it waited in the queue, perhaps with a deeper search.
    if (reviews.has(game.id)) return;
    await review(game, sideFor(game, batch.nick), FAST, () => {}, signal);
  },
  () => {
    drawRunning();
    current?.refresh?.();
  },
);
let current: View | undefined;
/** The set on the screen, or the game under review. */
let training: TrainSet | undefined;
let viewing = '';
/** Draws the current screen again, for a language switch. Unset while a game is being analysed. */
let reopen: (() => void) | undefined;

/** Screens behind the browser's Back button: how to draw each again and how far it was scrolled. */
const trail: { again: () => void; y: number; passing: boolean }[] = [];
let here = -1;
/** Set while a screen is drawn again in its own place instead of being opened. */
let redrawing = false;
/** Whether the list of games is on the screen, and how far down it was left. */
let inList = false;
let listY = 0;

function leave() {
  if (trail[here]) trail[here].y = scrollY;
  if (inList) listY = scrollY;
  inList = false;
}

history.scrollRestoration = 'manual';

/** `again` draws the same screen anew. A screen without it is only passed through: Back does not return to it. */
function show(view: View, tab?: Tab, again?: () => void) {
  if (!redrawing) {
    leave();
    const passed = trail[here]?.passing;
    trail.length = passed ? here : here + 1;
    trail.push({ again: again ?? showHome, y: 0, passing: !again });
    here = trail.length - 1;
    history[passed || !here ? 'replaceState' : 'pushState']({ at: here }, '');
  }
  current?.destroy?.();
  current = view;
  training = undefined;
  viewing = '';
  reopen = again;
  main.replaceChildren(view.el);
  drawHeader(tab);
  scrollTo(0, 0);
}

function redraw(again: () => void) {
  redrawing = true;
  again();
  redrawing = false;
}

addEventListener('popstate', (e) => {
  const at = (e.state as { at?: number } | null)?.at;
  // Entries from before a reload are known to the browser only.
  const screen = at === undefined ? undefined : trail[at];
  leave();
  here = screen ? at! : 0;
  if (!screen) trail.length = 1;
  redraw(screen?.again ?? showHome);
  scrollTo(0, trail[here].y);
});

function showHome() {
  const plan = () => {
    const set = daily();
    return { ...waiting(allSources()), next: nextDay(allSources()), open: nameOf(set), done: doneToday(), others: others(set) };
  };
  const actions = { open: openGame, add: restoreReviews, example: showExample, train: trainMore, plan };
  // Coming from a game, the list is where it was left; pressing "Games" in the list goes to its top.
  const y = inList ? 0 : listY;
  show(homeView(reviews, actions), 'home', showHome);
  weigh(allSources());
  inList = true;
  scrollTo(0, y);
}

/** Adds reviews from a backup file, keeping the deeper one where both exist. Returns how many were added. */
async function restoreReviews(found: Review[]): Promise<number> {
  adopt(found, reviews);
  const added = new Map<string, Review>();
  for (const r of found) {
    if (r.nodes <= (reviews.get(r.game.id)?.nodes ?? 0)) continue;
    reviews.set(r.game.id, r);
    added.set(r.game.id, r);
  }
  await Promise.all([...added.values()].map(async (r) => (await saveReview(r)) && tabs.postMessage(r.game.id)));
  // Sets from the same backup can need them.
  loadSets();
  return added.size;
}

const allSources = (): Source[] => {
  const nick = archive?.nick ?? getItem('nick').toLowerCase();
  return [...reviews.values()].flatMap((review) => {
    const side = sideOf(review, nick);
    return side ? [{ review, side }] : [];
  });
};

/** A club game reviewed in advance, so that the app can be tried at once. It never joins the user's own games. */
async function withExample(show: (r: Review) => void) {
  try {
    const [review] = readReviews(await (await fetch('example.json', { signal: AbortSignal.timeout(20_000) })).json());
    [review.game.white, review.game.black] = t.game.exampleNames;
    show(review);
  } catch {
    toast(t.errors.generic);
  }
}

/** It opens on the move the first page asks about. */
const showExample = () => withExample((r) => showReview(r, 19, true));

/** The set of all games. */
const DAILY = 'all';

const stepIn = (set?: TrainSet) => set && stepOf(set.session).toLowerCase();
/** What a set is about and where it stopped: "Lost a piece, position 2 of 5". */
function nameOf(set?: TrainSet) {
  if (!set) return undefined;
  const game = set.from === 'review' && set.games?.[0]?.review.game;
  return `${game ? `${game.white} – ${game.black}` : set.motif ? t.stats.motifs[set.motif] : t.train.anyGame}, ${stepIn(set)}`;
}

const others = (set?: TrainSet) => (!set?.example ? otherSets(set).map((s) => ({ name: nameOf(s)!, go: () => showTrain(s) })) : []);

/** The mistakes of one game. */
function trainGame(r: Review, example = false) {
  const key = `game:${r.game.id}`;
  showTrain((!example && openSet(key)) || newSet(key, { games: [{ review: r, side: r.side }], from: 'review', example }));
}
/** One position of a game to try before the walk through its key moments. */
function guessFirst(r: Review, example = false) {
  const key = `one:${r.game.id}`;
  showTrain((!example && openSet(key)) || newSet(key, { games: [{ review: r, side: r.side }], from: 'review', example }));
}
/** The mix of the day was finished today: more is an offer, not a task. */
const doneToday = () => getItem('daily') === String(today());

/** Training goes on with the mix of the day. A set begun elsewhere takes its place only when nothing waits today. */
function daily() {
  if (doneToday()) return openSet(DAILY);
  const { due, fresh } = waiting(allSources());
  return openSet(DAILY) ?? (due + fresh ? undefined : openSet());
}
const openTrain = () => showTrain(daily() ?? newSet(DAILY));
/** The first page asks for more in so many words, so it starts at once. */
const trainMore = () => showTrain(daily() ?? newSet(DAILY), true);

function showTrain(set: TrainSet, more = false) {
  const { games, motif, from, example, session } = set;
  const resume = () => {
    // Another tab may have gone on with it meanwhile, or finished it.
    loadSets();
    renew(set);
    const { puzzles, outcomes } = session;
    const now = example || (puzzles.length && outcomes.length >= puzzles.length) ? set : openSet(set.key);
    if (now) showTrain(now);
    else if (fits(set)) unfinished(session) ? finishedElsewhere() : showTrain(set);
    else if (from === 'review') back.review();
    else openTrain();
  };
  const back = { review: () => showReview(games![0].review, 0, example), stats: showStats };
  show(
    trainView(games ?? allSources(), session, {
      openReview: (r, ply, label) => showReview(r, ply, example, { label, go: resume }),
      home: showHome,
      sample: () => void withExample((r) => trainGame(r, true)),
      chosen: !!games,
      only: motif && { label: t.stats.motifs[motif], cue: t.stats.habits[motif as Exclude<Motif, 'other'>], test: (m: ReviewedMove) => motifOf(m) === motif },
      from,
      then: set.key.startsWith('one:') ? (m: ReviewedMove) => showReview(games![0].review, m.ply, example) : undefined,
      back: from && back[from],
      example,
      done: set.key === DAILY && !more && doneToday(),
      changed: () => {
        keepSet(set);
        const { puzzles, outcomes } = session;
        // Looking at the result again on another day does not finish that day.
        if (set.key === DAILY && !set.done && puzzles.length && outcomes.length >= puzzles.length) {
          set.done = true;
          setItem('daily', String(today()));
        }
      },
      others: () => others(set),
    }),
    'train',
    resume,
  );
  training = set;
}

function showStats() {
  // The same kind of mistake in other games is another set.
  const key = (motif: Motif) => `stats:${motif}:${savedMode('statsMode')}:${savedPeriod()}`;
  const train = (motif: Motif, games: Source[]) => showTrain(openSet(key(motif)) ?? newSet(key(motif), { games, motif, from: 'stats' }));
  show(statsView(reviews, batch, { open: showReview, train, step: (motif) => stepIn(openSet(key(motif))), home: showHome }), 'stats', showStats);
}

/** Tells the other tabs which review is new or changed. */
const tabs = new BroadcastChannel('zevok');
tabs.onmessage = async ({ data }: MessageEvent<string>) => {
  const r = await loadReview(data);
  if (!r) return;
  const known = reviews.get(data);
  const same = known && known.nodes === r.nodes && known.side === r.side && known.own === r.own;
  // Open screens hold on to the review, so it is changed in place.
  reviews.set(data, known ? Object.assign(known, r) : r);
  loadSets();
  // What is offered depends on whose moves they are and on the analysis.
  const affected = !same && (viewing === data || (training && !training.example && (!fits(training) || training.session.puzzles.slice(training.session.outcomes.length).some((p) => p.review.game.id === data))));
  if (!affected || !reopen) return current?.refresh?.();
  const y = scrollY;
  redraw(reopen);
  scrollTo(0, y);
};

let warned = false;

/** Stores a review; says so once if the browser refuses. */
async function keep(r: Review) {
  const kept = await saveReview(r);
  if (kept) {
    if (kept !== r) Object.assign(r, kept);
    tabs.postMessage(kept.game.id);
  }
  if (kept || warned) return;
  warned = true;
  toast(t.errors.storage, 10_000);
}

function showReview(r: Review, ply = 0, example = false, back?: { label: () => string; go: () => void }) {
  // Another tab may have searched deeper since this screen was last open.
  if (!example) r = reviews.get(r.game.id) ?? r;
  show(
    gameView(r, ply, {
      book: loadBook,
      deeper: r.nodes < DEEP && !example ? () => analyse(r.game, r.side, DEEP, r.own) : undefined,
      changed: () => {
        if (example) return;
        const known = reviews.get(r.game.id) ?? r;
        void keep(Object.assign(known, { side: r.side, own: r.own }));
      },
      example,
      moved: (to) => (ply = to),
      train: () => trainGame(r, example),
      guess: () => guessFirst(r, example),
      guessing: () => !example && !!openSet(`one:${r.game.id}`),
      step: () => (example ? undefined : stepIn(openSet(`game:${r.game.id}`))),
      back,
    }),
    undefined,
    () => showReview(r, ply, example, back),
  );
  viewing = example ? '' : r.game.id;
}

/** `played`: the side the user named, or null for a game of other people. */
function openGame(game: Game, played?: Color | null) {
  const saved = reviews.get(game.id);
  if (saved) return showReview(saved);
  void analyse(game, played ?? sideFor(game), FAST, played === undefined ? undefined : played !== null);
}

const sideFor = (game: Game, nick = getItem('nick')): Color => (game.black.toLowerCase() === nick.toLowerCase() ? 'b' : 'w');

let book: Promise<Record<string, string>> | undefined;
const loadBook = () =>
  (book ??= fetch('book.json', { signal: AbortSignal.timeout(20_000) })
    .then((r) => (r.ok ? r.json() : {}))
    // Without the book the review still works, opening moves are just judged like any other.
    .catch(() => {
      book = undefined;
      return {};
    }));

/** Runs the engine over a game and keeps the result. */
async function review(game: Game, side: Color, nodes: number, onProgress: (done: number, total: number) => void, signal: AbortSignal, own?: boolean) {
  const prepared = prepare(game.pgn);
  const total = prepared.positions.length;
  const [lines, openings] = await Promise.all([
    analyseAll(prepared.positions, nodes, (done) => onProgress(done, total), signal),
    loadBook(),
  ]);
  signal.throwIfAborted();
  // A deeper one may have come from a backup meanwhile.
  const saved = reviews.get(game.id);
  if (saved && saved.nodes > nodes) return saved;
  const result = buildReview(game, prepared, lines, openings, side, nodes);
  if (own !== undefined) result.own = own;
  reviews.set(game.id, result);
  void keep(result);
  return result;
}

async function analyse(game: Game, side: Color, nodes: number, own?: boolean) {
  const abort = new AbortController();
  const bar = h('progress', { max: 1, value: 0 });
  const status = h('p', { class: 'muted', role: 'status' }, t.loading.engine);
  const actions = h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => showHome() }, t.loading.cancel));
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
        status.textContent = t.loading.position(done, total);
      },
      abort.signal,
      own,
    );
    if (!abort.signal.aborted) showReview(result);
  } catch (e) {
    if (abort.signal.aborted) return;
    console.error(e);
    bar.remove();
    status.textContent = e instanceof Error ? e.message : t.errors.review;
    actions.replaceChildren(
      h('button', { class: 'btn primary', onclick: () => analyse(game, side, nodes, own) }, t.loading.retry),
      h('button', { class: 'btn', onclick: () => showHome() }, t.loading.toGames),
    );
  } finally {
    batch.resume();
  }
}

for (const r of await loadReviews()) {
  if (regrade(r)) void saveReview(r);
  reviews.set(r.game.id, r);
}
await restore(getItem('nick'));
await unite(reviews);
loadSets(reviews);
onGames(async () => {
  await unite(reviews);
  loadSets();
});
function finishedElsewhere() {
  showHome();
  toast(t.train.elsewhere);
}

/** Another tab may have gone on with the set on the screen: this one follows instead of answering from behind. */
function follow() {
  loadSets();
  const mine = training;
  if (!mine) return current?.refresh?.();
  if (mine.example || mine.session.outcomes.length >= mine.session.puzzles.length) return;
  const theirs = openSet(mine.key);
  if (theirs ? sameStep(mine, theirs) : !unfinished(mine.session)) return;
  redraw(theirs ? () => showTrain(theirs) : finishedElsewhere);
  trail[here].again = reopen!;
}
addEventListener('storage', (e) => e.key?.startsWith('zevok:set:') && follow());
// A sleeping tab can miss the message.
document.addEventListener('visibilitychange', () => !document.hidden && training && follow());
showHome();
