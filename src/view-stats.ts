import { archive, loadOlder, missingMonths, newestGames, refresh } from './archive';
import type { Batch } from './batch';
import { modeFilter, periodFilter, savedMode, savedPeriod } from './filter';
import { formatDate, t } from './i18n';
import type { View } from './main';
import { openingName } from './openings';
import { formatScore, numbered, scoreAt } from './review';
import { inPeriod, playerSide, since } from './results';
import { modeOf, type Mode } from './sources';
import { afterGaps, collect, lastRun, mine, mistakeRate, modesOf, motifOf, sideOf, rate, type Bucket, type Mine, type Motif, type Stats } from './stats';
import { getItem, setItem } from './store';
import type { Color, Game, Review } from './types';
import { badge, fold, h, svg } from './ui';
import { resultsSection } from './view-results';
import { loadProgress, sortOut, today } from './progress';
import { puzzlesFrom, SESSION } from './view-train';
import { describe } from './unite';

type Actions = {
  open: (r: Review, ply?: number) => void;
  train: (motif: Motif, games: Mine[]) => void;
  /** Where an unfinished set about this kind of mistake stopped. */
  step: (motif: Motif) => string | undefined;
  home: () => void;
};

/** When this player's list was last checked for new games, so opening the page twice does not ask twice. */
let checked = { nick: '', at: 0 };
const FRESH = 10 * 60_000;

export function statsView(reviews: Map<string, Review>, batch: Batch, actions: Actions): View {
  const el = h('section', { class: 'stats' });
  const control = h('div', { class: 'batch' });
  const body = h('div', { class: 'cards' });
  const focus = h('div', { class: 'focus' });
  const kinds = h('div', { class: 'kinds' });
  const results = h('div');
  const note = h('p', { class: 'muted' });
  const status = h('p', { class: 'muted', role: 'status' });
  const intro = h('div', { class: 'intro' });
  const filter = h('div');
  const quality = h('section', { class: 'quality' }, h('h2', {}, t.results.quality), body);
  /** What the advice rests on, and how to add to it. */
  const coverage = h('div', { class: 'coverage' }, note, control);
  const amount = h('select', { 'aria-label': t.stats.howMany }, ...[10, 20, 50, 100].map((n) => h('option', { value: n }, t.stats.games(n))));
  amount.value = '20';
  let looking = false;
  let error = '';
  let filling = false;
  let alive = true;

  const nick = () => archive?.nick ?? getItem('nick').toLowerCase();

  /** Without a username the side chosen in the review counts. */
  const sideIn = (g: Game): Color | null => {
    const r = reviews.get(g.id);
    return r ? sideOf(r, nick()) : playerSide(g, nick());
  };

  /** Checks for new games, then loads months until the chosen period is covered. */
  async function fill() {
    if (filling || !archive) return;
    filling = true;
    status.className = 'muted';
    try {
      if (checked.nick !== archive.nick || Date.now() - checked.at > FRESH) {
        status.textContent = t.home.loading;
        await refresh();
        checked = { nick: archive.nick, at: Date.now() };
        draw();
      }
      // The period is read every time: it can change while months are loading.
      for (let left; alive && (left = missingMonths(since(savedPeriod()))); ) {
        status.textContent = t.results.loading(left);
        await loadOlder();
        draw();
      }
      status.textContent = '';
    } catch (e) {
      status.className = 'error';
      status.replaceChildren((e as Error).message, ' ', h('button', { class: 'link', onclick: () => void fill() }, t.loading.retry));
    }
    filling = false;
  }

  async function start() {
    const mode = savedMode('statsMode');
    const from = since(savedPeriod());
    const owner = nick();
    looking = true;
    error = '';
    drawControl();
    let games: Game[] = [];
    try {
      games = await newestGames((g) => !reviews.has(g.id) && inPeriod(g, from) && (!mode || modeOf(g.timeControl) === mode), Number(amount.value), from);
      if (!games.length) error = t.stats.noneLeft;
    } catch (e) {
      error = (e as Error).message;
    }
    looking = false;
    if (games.length) void batch.start(games, owner);
    drawControl();
  }

  function drawControl() {
    if (!archive) {
      // Only pasted games: they are reviewed already and there is no list to take more from.
      control.replaceChildren();
      return;
    }
    if (batch.running) {
      const eta = batch.eta;
      const left = eta === undefined ? '' : eta < 60 ? t.stats.etaSoon : t.stats.eta(Math.round(eta / 60));
      const n = batch.done + batch.failed;
      control.replaceChildren(
        h('progress', { max: batch.total, value: n, 'aria-label': t.stats.progress(n, batch.total) }),
        h('p', { role: 'status' }, `${t.stats.progress(n, batch.total)}${left}. ${t.stats.keepOpen}`),
        h('button', { class: 'btn', onclick: () => batch.stop() }, t.stats.stop),
      );
      return;
    }
    const mode = savedMode('statsMode');
    // Nothing left to review in what is loaded, and nothing older to fetch: no point in offering.
    const from = since(savedPeriod());
    const left = archive.games.some((g) => !reviews.has(g.id) && inPeriod(g, from) && (!mode || modeOf(g.timeControl) === mode));
    if (!left && (from || !archive.older.length) && !looking && !error && !batch.failed) {
      control.replaceChildren();
      return;
    }
    control.replaceChildren(
      amount,
      // With advice on the screen practice comes first.
      h('button', { class: `btn${mine(reviews.values(), nick(), mode, from).length ? '' : ' primary'}`, disabled: looking, onclick: () => void start() }, looking ? t.stats.looking : t.stats.more(mode && t.modes[mode])),
      h('p', { class: 'error', role: 'alert' }, error || (batch.failed ? t.stats.failed(batch.failed) : '')),
    );
  }

  function allTime() {
    setItem('period', 'all');
    draw();
    void fill();
  }

  function draw() {
    describe(reviews);
    drawControl();
    const mode = savedMode('statsMode');
    const from = since(savedPeriod());
    // Every known game of this player: loaded ones, plus reviewed ones that came from elsewhere.
    const known = new Map([...reviews.values()].map((r) => [r.game.id, r.game]));
    for (const g of archive?.games ?? []) known.set(g.id, g);
    const played = [...known.values()].filter((g) => sideIn(g) && inPeriod(g, from));
    const shown = mode ? played.filter((g) => modeOf(g.timeControl) === mode) : played;
    filter.replaceChildren(
      h(
        'div',
        { class: 'filters' },
        modeFilter(played.map((g) => modeOf(g.timeControl)), draw, 'statsMode'),
        periodFilter(() => {
          draw();
          void fill();
        }),
      ),
    );

    // Before the first game there is nothing to count: one sentence and one button.
    const blank = !reviews.size && !archive?.games.length && !archive?.older.length;
    intro.hidden = !blank;
    if (blank) intro.replaceChildren(h('p', {}, t.stats.intro), h('button', { class: 'btn primary', onclick: actions.home }, t.stats.toGames));
    filter.hidden = coverage.hidden = results.hidden = quality.hidden = blank;

    const games = mine(reviews.values(), nick(), mode, from);
    const { run, skipped, later } = lastRun(shown, games);
    const s = collect(games, run);
    results.replaceChildren(resultsSection(shown, sideIn, s.flagged));
    const undated = from ? mine(reviews.values(), nick(), mode).filter((g) => !g.review.game.date).length : 0;
    note.replaceChildren(t.results.qualityNote(games.length, Math.max(shown.length, games.length)));
    if (skipped && !s.change && !s.apart) note.append(' ', t.stats.skipped(skipped));
    if (later && s.change) note.append(' ', t.stats.through(shortDate(run.at(-1)!)));
    if (undated && games.length) note.append(' ', t.stats.undated(undated), ' ', h('button', { class: 'link', onclick: allTime }, t.stats.period.all));
    if (!games.length) {
      focus.hidden = kinds.hidden = true;
      body.replaceChildren(h('p', { class: 'muted' }, t.stats.empty));
      // Nothing in the period but something outside it: only the way there.
      const elsewhere = from ? mine(reviews.values(), nick(), mode).length : 0;
      if (elsewhere && !shown.length) {
        coverage.hidden = results.hidden = quality.hidden = true;
        intro.hidden = false;
        intro.replaceChildren(h('p', {}, t.stats.elsewhere(elsewhere)), h('button', { class: 'btn primary', onclick: allTime }, t.stats.period.all));
      }
      return;
    }
    const buckets = [...s.clock, ...s.thinking];
    const max = Math.max(...buckets.filter((b) => b.moves >= MIN_MOVES).map(rate), 1);
    /** What is practiced stays the target, so that its rate can be followed when another mistake becomes more frequent. */
    const aim = (motif: Motif | '') => setItem('target', motif);
    const pick = (motif: Motif | '') => {
      aim(motif);
      draw();
      focus.scrollIntoView({ block: 'center' });
      focus.querySelector<HTMLElement>('.btn')?.focus({ preventScroll: true });
    };
    const train = (motif: Motif) => {
      aim(motif);
      actions.train(motif, games);
    };
    const only = (modes: Mode[]) => modes.flatMap((m) => [' ', h('button', { class: 'link', onclick: () => (setItem('statsMode', m), draw()) }, t.modes[m])]);
    focus.replaceChildren(...focusOn(s, train, pick, actions, apartNote(s, only)));
    kinds.replaceChildren(motifs(s, pick));
    focus.hidden = kinds.hidden = false;
    const known_ = [...s.clock, ...s.thinking].some((b) => b.moves);
    body.replaceChildren(
      tiles(s),
      phaseTiles(s),
      trend(games, afterGaps(shown, games), actions.open),
      h('section', {}, brilliants(s, actions.open)),
      openings(s),
      known_
        ? fold(
            'clock',
            t.stats.clockTitle,
            h('p', { class: 'muted' }, t.stats.ratesNote),
            h('div', { class: 'cols' }, bars(t.stats.groups.clock, s.clock, max), bars(t.stats.groups.thinking, s.thinking, max)),
          )
        : '',
    );
  }

  el.append(h('h1', {}, t.stats.title), filter, status, intro, coverage, h('div', { class: 'aims' }, focus, kinds), h('div', { class: 'totals' }, results), quality);
  draw();
  void fill();
  return { el, refresh: draw, destroy: () => (alive = false) };
}

/** Below this many moves a rate is mostly luck. */
const MIN_MOVES = 20;

/** The one thing to do next: the chosen mistake or else the most frequent one that can be trained, and whether there is less of it lately. */
function focusOn(s: Stats, train: (m: Motif) => void, pick: (m: Motif | '') => void, { open, step }: Actions, apart: HTMLElement | string): HTMLElement[] {
  const puzzles = puzzlesFrom(s.games);
  const common = s.motifs.find((m) => m.motif !== 'other' && puzzles.some((p) => motifOf(p.move) === m.motif));
  const target = getItem('target') as Motif;
  const chosen = target in t.stats.habits;
  const top = chosen ? (s.motifs.find((m) => m.motif === target) ?? { motif: target, count: 0, games: 0 }) : common;
  if (!top) return [h('h2', {}, t.stats.focus), h('p', { class: 'insight' }, insight(s)), apart].filter((x) => typeof x !== 'string');
  const seen = (games: Mine[]) => mistakeRate(games, top.motif);
  const half = s.change?.games;
  const run = s.change?.run ?? [];
  const same = puzzles.filter((p) => motifOf(p.move) === top.motif);
  const { due, fresh, later } = sortOut(same);
  const ready = due.length + fresh.length;
  const stopped = step(top.motif);
  const worst = same.length ? same.reduce((a, b) => (b.move.loss > a.move.loss ? b : a)) : undefined;
  return [
    h('h2', {}, t.stats.focus),
    h('p', { class: 'insight' }, chosen && !top.count ? t.stats.gone(t.stats.motifs[top.motif], s.games.length) : (chosen ? t.stats.target : t.stats.often)(t.stats.motifs[top.motif], top.count, top.games)),
    h('p', { class: 'cue' }, t.stats.habits[top.motif as Exclude<Motif, 'other'>]),
    h(
      'p',
      {},
      ...(worst ? [t.stats.forExample, ' ', h('button', { class: 'link', onclick: () => open(worst.review, worst.move.ply) }, numbered(worst.move)), '.'] : []),
    ),
    half ? h('p', { class: 'muted' }, t.stats.per100, ' ', halves([seen(run.slice(-2 * half, -half)), seen(run.slice(-half))], half, -1)) : '',
    apart,
    h(
      'p',
      { class: 'muted' },
      [
        half && half < ENOUGH && s.insight.kind !== 'few' && t.stats.smallSample,
        top.count > same.length && t.stats.tooLate(top.count - same.length),
        s.insight.kind !== 'even' && insight(s),
      ].filter(Boolean).join(' '),
    ),
    !same.length ? '' : h('button', { class: `btn${stopped || ready ? ' primary' : ''}`, onclick: () => train(top.motif) }, stopped ? `${t.home.goOn}: ${stopped}` : ready ? t.stats.practice(Math.min(SESSION, ready)) : t.stats.early),
    !same.length ? '' : h('p', { class: 'muted' }, [t.stats.plan(same.length, due.length, fresh.length, later.length), !ready && t.stats.nextOne(t.train.returns(loadProgress()[later[0].id].due - today()))].filter(Boolean).join(' ')),
    chosen && common && common.motif !== target ? h('p', {}, t.stats.common, ' ', h('button', { class: 'link', onclick: () => pick('') }, t.stats.motifs[common.motif]), '.') : '',
  ].filter((x) => typeof x !== 'string');
}

function insight(s: Stats): string {
  const i = s.insight;
  if (i.kind === 'few') return t.stats.fewGames(s.games.length);
  if (i.kind === 'even') return t.stats.even;
  return t.stats.worst(t.stats.where[i.bucket.spot], rate(i.bucket).toFixed(0), s.average.toFixed(0));
}

const tile = (label: string, value: string, note = '', more?: HTMLElement) => h('div', {}, h('small', {}, label), h('b', {}, value), h('small', {}, note), more);

/** Fewer games than this in each half are no trend, so nothing is colored as better or worse. */
const ENOUGH = 10;

/** "7 games before: 69.9 → latest 7: 69.4", apart from the average over everything; `good` is the direction that means improvement. */
function halves([before, now]: [number, number], games: number, good: 1 | -1) {
  const [a, b] = [before, now].map((x) => x.toFixed(1));
  return h('small', { class: 'halves' }, `${t.stats.before(games)} ${a} → ${t.stats.latest(games)} `, h('span', { class: a === b || games < ENOUGH ? '' : (now - before) * good > 0 ? 'up' : 'down' }, b));
}

/** Links that show one time control alone. */
type Only = (modes: Mode[]) => (string | HTMLElement)[];

/** Says why nothing is compared and offers each time control alone. */
const apartNote = (s: Stats, only: Only) => (s.apart ? h('p', { class: 'muted mix' }, t.stats.apart(!!s.apart.length), ...only(s.apart)) : '');

function phaseTiles(s: Stats) {
  return h(
    'section',
    { class: 'phases' },
    h('h3', {}, t.phases.title),
    h(
      'div',
      { class: 'tiles' },
      ...s.phaseAccuracy.map((p) => tile(t.phases[p.phase], p.games ? `${p.accuracy.toFixed(1)}%` : '–', t.stats.games(p.games))),
    ),
  );
}

function tiles(s: Stats) {
  return h(
    'div',
    { class: 'tiles' },
    tile(t.stats.accuracy, `${s.accuracy.toFixed(1)}%`, t.stats.games(s.games.length), s.change && halves(s.change.accuracy, s.change.games, 1)),
    tile(t.stats.rates, s.average.toFixed(1), t.stats.games(s.games.length), s.change && halves(s.change.errors, s.change.games, -1)),
    tile(t.stats.converted, s.winning.had ? t.stats.ofGames(s.winning.won, s.winning.had) : '–', t.stats.convertedNote),
  );
}

function bars(title: string, buckets: Bucket[], max: number) {
  return h(
    'div',
    { class: 'bars' },
    h('h4', {}, title),
    ...buckets.map((b) => {
      const enough = b.moves >= MIN_MOVES;
      return h(
        'div',
        { class: 'bar', title: t.stats.barTitle(t.stats.buckets[b.spot], b.errors, b.moves) },
        h('span', {}, t.stats.buckets[b.spot]),
        h('span', { class: 'track' }, enough ? h('i', { style: `width:${(rate(b) / max) * 100}%` }) : null, enough ? h('b', {}, rate(b).toFixed(1)) : h('small', {}, t.stats.littleData)),
      );
    }),
  );
}

/** The other kinds of mistakes, under the one to start with. */
function motifs(s: Stats, pick: (m: Motif) => void) {
  const known = s.motifs.filter((m) => m.motif !== 'other');
  const rest = s.motifs.find((m) => m.motif === 'other')?.count;
  if (!s.motifs.length) return '';
  const max = Math.max(1, ...known.map((m) => m.count));
  return fold(
    'motifs',
    t.stats.motifsTitle,
    h('p', { class: 'muted' }, t.stats.motifsNote),
    h(
      'div',
      { class: 'bars' },
      ...known.map(({ motif, count }) =>
        h(
          'button',
          { class: 'bar', onclick: () => pick(motif) },
          h('span', {}, t.stats.motifs[motif]),
          h('span', { class: 'track' }, h('i', { style: `width:${(count / max) * 100}%` }), h('b', {}, count)),
        ),
      ),
    ),
    rest && h('p', { class: 'muted' }, t.stats.restNote(rest)),
  );
}

function brilliants(s: Stats, open: Actions['open']) {
  return h(
    'div',
    { class: 'brilliants' },
    h('h3', {}, t.stats.brilliant),
    s.brilliant.length
      ? null
      : h('p', { class: 'muted' }, t.stats.noBrilliant),
    ...s.brilliant.slice(0, 10).map(({ review, move }) =>
      h(
        'button',
        { onclick: () => open(review, move.ply) },
        badge('brilliant', false),
        h('b', {}, numbered(move)),
        h('small', {}, `${review.game.white} – ${review.game.black}`),
      ),
    ),
  );
}

function openings(s: Stats) {
  const shown = s.openings.filter((o) => o.games > 1);
  if (!shown.length) return '';
  return fold(
    'openings',
    t.stats.openings,
    h('p', { class: 'muted' }, t.stats.openingsNote),
    h(
      'div',
      { class: 'tablebox openings' },
      h(
        'table',
        {},
        h('thead', {}, h('tr', {}, ...t.stats.openingCols.map((name) => h('th', {}, name)))),
        h(
          'tbody',
          {},
          ...shown.map((o) =>
            h(
              'tr',
              {},
              h('td', {}, h('i', { class: `disc ${o.side}`, title: o.side === 'w' ? t.players.white : t.players.black }), ' ', openingName(o.name)),
              h('td', {}, o.games),
              h('td', {}, o.scored ? `${((o.points / o.scored) * 100).toFixed(0)}%` : '–'),
              h('td', {}, `${o.accuracy.toFixed(0)}%`),
              h('td', {}, formatScore(scoreAt(o.after))),
            ),
          ),
        ),
      ),
    ),
  );
}

/** Accuracy by game: dots are games, the line is the average of the last five. A game without a date has no place in time. */
const shortDate = (g: Mine) => formatDate(g.review.game.date, { day: 'numeric', month: 'short' });

/** The line breaks and its average starts anew after a game in `gaps`: some before it are not reviewed. */
function trend(all: Mine[], gaps: Set<string>, open: Actions['open']) {
  const games = all.filter((g) => g.review.game.date);
  if (games.length < 3) return '';
  // An average over blitz and rapid would show which of them was played, not how well.
  const { alike } = modesOf(games);
  const values = games.map((g) => g.review.accuracy[g.side]);
  const starts = games.map((g, i) => (!i || gaps.has(g.review.game.id) ? i : -1));
  /** Over five games in a row, so it begins with the fifth after every gap. */
  const average = values.map((_, i) => {
    const w = values.slice(Math.max(0, i - 4, ...starts.slice(0, i + 1)), i + 1);
    return alike && w.length === 5 ? w.reduce((a, b) => a + b, 0) / 5 : undefined;
  });
  const lined = average.some((v) => v !== undefined);
  const low = Math.min(80, Math.floor(Math.min(...values) / 10) * 10);
  const x = (i: number) => (i / (games.length - 1)) * 100;
  const y = (v: number) => 100 - ((v - low) / (100 - low)) * 100;
  const step = 100 - low > 50 ? 20 : 10;
  const ticks: number[] = [];
  for (let v = 100; v >= low; v -= step) ticks.push(v);

  const plot = svg('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, ...(lined ? [svg('path', { d: average.map((v, i) => (v === undefined ? '' : `${average[i - 1] === undefined ? 'M' : 'L'}${x(i)} ${y(v)}`)).join('') })] : []));
  const cross = h('i', { class: 'cross', hidden: true });
  const chosen = h('div', { class: 'row chosen' });
  const tip = h('div', { class: 'tip', hidden: true });
  const area = h(
    'div',
    { class: 'plot', tabindex: 0, role: 'group', 'aria-label': t.stats.trendAria },
    ...ticks.map((v) => h('span', { class: 'tick', style: `top:${y(v)}%` }, h('small', {}, `${v}%`))),
    plot,
    ...values.map((v, i) => h('i', { class: 'dot', style: `left:${x(i)}%;top:${y(v)}%` })),
    // Where the average begins, also when no line follows.
    ...average.map((v, i) => (v === undefined || average[i - 1] !== undefined ? '' : h('i', { class: 'mean', style: `left:${x(i)}%;top:${y(v)}%` }))),
    cross,
    tip,
  );
  let at = -1;
  const pick = (i: number) => {
    at = Math.max(0, Math.min(games.length - 1, i));
    const { review, side } = games[at];
    const date = formatDate(review.game.date);
    const mean = average[at];
    cross.hidden = tip.hidden = false;
    cross.style.left = `${x(at)}%`;
    tip.style.left = `${x(at)}%`;
    tip.classList.toggle('left', x(at) > 50);
    tip.replaceChildren(
      h('b', {}, `${values[at].toFixed(1)}%`),
      h('span', {}, t.stats.against(side === 'w' ? review.game.black : review.game.white)),
      h('small', {}, [mean !== undefined && t.stats.average(mean.toFixed(1)), date].filter(Boolean).join(', ')),
    );
  };
  const hide = () => (cross.hidden = tip.hidden = true);
  const nearest = (e: MouseEvent) => {
    const r = area.getBoundingClientRect();
    return Math.round(((e.clientX - r.left) / r.width) * (games.length - 1));
  };
  area.addEventListener('pointermove', (e) => pick(nearest(e)));
  area.addEventListener('pointerleave', (e) => e.pointerType === 'mouse' && hide());
  area.addEventListener('blur', hide);
  area.addEventListener('focus', () => at < 0 && pick(games.length - 1));
  area.addEventListener('click', (e) => {
    pick(nearest(e));
    const { review, side } = games[at];
    const mean = average[at];
    if ((e as PointerEvent).pointerType !== 'touch') return open(review);
    // Under a finger the tip is hard to read, let alone to press: the game stands under the chart.
    hide();
    cross.hidden = false;
    chosen.replaceChildren(
      h('span', {}, [formatDate(review.game.date), t.stats.against(side === 'w' ? review.game.black : review.game.white), `${values[at].toFixed(1)}%`, mean !== undefined && t.stats.average(mean.toFixed(1))].filter(Boolean).join(', ')),
      h('button', { class: 'btn', onclick: () => open(review) }, t.stats.openGame),
    );
  });
  area.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') pick(at - 1);
    else if (e.key === 'ArrowRight') pick(at + 1);
    else if (e.key === 'Enter' && at >= 0) open(games[at].review);
    else return;
    e.preventDefault();
  });
  return h(
    'section',
    { class: 'trend' },
    h('h3', {}, t.stats.trend),
    h('p', { class: 'muted' }, lined ? t.stats.trendNote : t.stats.trendDots, lined && starts.some((i) => i > 0) && ` ${t.stats.breaks}`, games.length < all.length && ` ${t.stats.timeless(all.length - games.length)}`),
    area,
    h('div', { class: 'ends' }, ...[games[0], games.at(-1)!].map((g) => h('small', {}, shortDate(g)))),
    chosen,
  );
}
