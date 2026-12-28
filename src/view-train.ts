import { Chess } from 'chess.js';
import { Board } from './board';
import { Engine } from './engine';
import { concrete, endOf, idea, leadsTo, pointOf, proof, whyBest, why, type Point } from './explain';
import { formatDate, t } from './i18n';
import type { View } from './main';
import { byLoss, captured, finished, formatScore, isError, numbered, toSan, winFor } from './review';
import { loadProgress, progressSaved, record, saveProgress, sortOut, streak, today, unsaved } from './progress';
import { play as sound } from './sound';
import { motifOf } from './stats';
import type { Cls, Color, Review, ReviewedMove, Score } from './types';
import { alsoOpen, badge, h, icon, ICONS, lineRow, pawn, says, toast, uncover } from './ui';
import { keyMoments, storyOf } from './story';

export type Puzzle = { review: Review; move: ReviewedMove; id: string };

/** Losing up to this much win probability still counts as solving it. */
const TOLERANCE = 5;

const NODES = 300_000;

/** Moves of a line on a card, as many as the review has: with fewer the two could disagree on what a line wins. */
const SHOWN = 11;

/** A move that was tried or shown, and where it leads. `line` starts with the move itself. */
type Try = { uci: string; san: string; cls: Cls; loss: number; after: Score; line: string[] };

/** The puzzle on the board. Once solved or shown it stays open for trying other moves. */
type Current = { p: Puzzle; tries: Try[]; wrong: number; state: 'open' | 'solved' | 'shown'; searched: boolean; hinted: boolean; /** The hint gave a question, which stays in sight. */ asked?: boolean; /** The hint marked the piece. */ pointed?: boolean; /** The move that solved it. */ by?: string; /** Goes up when a move still being checked no longer matters. */ turn: number };

/** A review and the side whose mistakes to train. */
export type Source = { review: Review; side: Color };

/** Lost positions teach little: those where even the best move does not help are skipped. */
const teaches = (m: ReviewedMove) => isError(m.cls) && !!m.best && winFor(m.before, m.color) >= 25;

export function puzzlesFrom(sources: Source[]): Puzzle[] {
  return [...sources]
    .sort((a, b) => b.review.savedAt - a.review.savedAt)
    .flatMap(({ review, side }) =>
      review.moves
        .filter((m) => m.color === side && teaches(m))
        .map((move) => ({ review, move, id: `${review.game.id}#${move.ply}` })),
    );
}

export const SESSION = 5;

/** Finding the reason of a mistake takes milliseconds, so only the newest are weighed. */
const WEIGHED = 40;
const reason = (m: ReviewedMove) => (motifOf(m) !== 'other' ? 30 : concrete(m) ? 15 : 0);

/** Finds the reasons for the next set one by one while nothing else happens, so that training opens at once. */
export function weigh(sources: Source[]) {
  clearTimeout(preparing);
  const moves = puzzlesFrom(sources).slice(0, WEIGHED).map((p) => p.move);
  const step = () => {
    const m = moves.shift();
    if (!m) return;
    reason(m);
    preparing = setTimeout(step, 20);
  };
  preparing = setTimeout(step, 300);
}
let preparing: ReturnType<typeof setTimeout> | undefined;

/** New puzzles, the most telling first: a mistake with a clear reason beats a vague one, a recent game an old one. */
function worthFirst(puzzles: Puzzle[]): Puzzle[] {
  const games = [...new Set(puzzles.map((p) => p.review))];
  const rated = puzzles.slice(0, WEIGHED).map((p) => ({
    p,
    worth: reason(p.move) + Math.min(p.move.loss, 50) - games.indexOf(p.review) * 2,
  }));
  const taken = new Map<Review, number>();
  const first: Puzzle[] = [];
  const rest: Puzzle[] = [];
  for (const { p } of rated.sort((x, y) => y.worth - x.worth)) {
    const n = taken.get(p.review) ?? 0;
    taken.set(p.review, n + 1);
    (n < 2 ? first : rest).push(p);
  }
  return [...first, ...rest, ...puzzles.slice(WEIGHED)];
}

/** How many of the next session return today and how many are new. */
export function waiting(sources: Source[]): { due: number; fresh: number } {
  const { due, fresh } = sortOut(puzzlesFrom(sources));
  const back = Math.min(due.length, SESSION);
  return { due: back, fresh: Math.min(fresh.length, SESSION - back) };
}

/** The day the first of the solved puzzles returns. */
export function nextDay(sources: Source[]): number | undefined {
  const [first] = sortOut(puzzlesFrom(sources)).later;
  return first && loadProgress()[first.id].due;
}

type Outcome = 'clean' | 'helped' | 'missed';

/** A set of puzzles being solved. It outlives the screen, so that a look at the game or another page does not lose it. */
export type Session = {
  puzzles: Puzzle[];
  outcomes: Outcome[];
  current?: Current;
  /** Those that came back today: what was remembered since the last time. */
  returned: Set<Puzzle>;
  /** How they went the time before, when the same ones are tried again at once. */
  before?: Map<Puzzle, Outcome>;
};
export const newSession = (): Session => ({ puzzles: [], outcomes: [], returned: new Set() });
/** Begun but not finished: something was solved, tried or hinted at. */
export const unfinished = ({ puzzles, outcomes, current: c }: Session) =>
  outcomes.length < puzzles.length && (!!outcomes.length || !!c && (c.hinted || !!c.tries.length || c.state !== 'open'));

/** A session as text for the browser's storage, and back. */
export const packSession = ({ puzzles, outcomes, returned, before, current }: Session) => ({
  puzzles: puzzles.map((p) => p.id),
  outcomes,
  returned: [...returned].map((p) => p.id),
  before: before && [...before].map(([p, o]) => [p.id, o] as const),
  current: current && { ...current, p: undefined, turn: 0 },
});
export function unpackSession(data: ReturnType<typeof packSession>, reviews: Map<string, Review>): Session {
  const found = new Map(
    data.puzzles.map((id) => {
      const cut = id.lastIndexOf('#');
      const review = reviews.get(id.slice(0, cut))!;
      return [id, { id, review, move: review.moves[Number(id.slice(cut + 1)) - 1] }] as const;
    }),
  );
  // A deeper analysis may have cleared a move that is still to come.
  const puzzles = [...found.values()].filter(({ move }, i) => i < data.outcomes.length || teaches(move));
  const kept = new Map(puzzles.map((x) => [x.id, x]));
  const p = puzzles[data.outcomes.length];
  const same = p?.id === data.puzzles[data.outcomes.length];
  return {
    puzzles,
    outcomes: data.outcomes,
    returned: new Set(data.returned.flatMap((id) => kept.get(id) ?? [])),
    before: data.before && new Map(data.before.flatMap(([id, o]) => (kept.has(id) ? [[kept.get(id)!, o] as const] : []))),
    current: data.current && same ? restored({ ...data.current, p }) : undefined,
  };
}

/** Only moves that can be played are kept, graded by the review as it is now, and an answered position has its answer. */
function restored(c: Current): Current {
  const { fenBefore, best } = c.p.move;
  c.tries = c.tries.filter(({ uci, line }) => {
    try {
      const chess = new Chess(fenBefore);
      return line.map((san) => chess.move(san))[0].lan === uci;
    } catch {
      return false;
    }
  });
  const known = [bestTry(c.p), gameTry(c.p)];
  c.tries = c.tries.map((x) => known.find((k) => k.uci === x.uci) ?? makeTry(c.p, x.uci, x.san, x.after, x.line.slice(1)));
  if (c.state === 'open') return c;
  add(c, bestTry(c.p));
  add(c, gameTry(c.p));
  if (c.state === 'solved' && !c.tries.some((x) => x.uci === c.by)) c.by = best!.uci;
  return c;
}

function makeTry(p: Puzzle, uci: string, san: string, after: Score, rest: string[]): Try {
  const left = winFor(after, p.move.color);
  const loss = Math.max(0, winFor(p.move.before, p.move.color) - left);
  return { uci, san, cls: byLoss(loss, left), loss, after, line: [san, ...rest] };
}

/** Adds a move to the list, strongest first. */
function add(c: Current, x: Try) {
  if (c.tries.some((y) => y.uci === x.uci)) return;
  c.tries.push(x);
  const { best } = c.p.move;
  c.tries.sort((a, b) => Number(b.uci === best!.uci) - Number(a.uci === best!.uci) || a.loss - b.loss);
}

const bestTry = ({ move: m }: Puzzle): Try => ({ ...m.best!, cls: 'best', loss: 0, after: m.before, line: m.bestLine.slice(0, SHOWN) });
const gameTry = ({ move: m }: Puzzle): Try => ({ uci: m.uci, san: m.san, cls: m.cls, loss: m.loss, after: m.after, line: [m.san, ...m.replyLine].slice(0, SHOWN) });

export const stepOf = ({ puzzles, outcomes }: Session) => t.train.step(Math.min(outcomes.length + 1, puzzles.length), puzzles.length);

/** Whether the piece to move is marked on the board. */
const marked = (c: Current) => c.pointed || (c.hinted && !c.asked) || c.wrong > 1;

/** What to ask oneself in such a position, when the lines or the board show what the mistake is about; `at`: after how many moves of the game's line the position comes that it asks about. */
export function question(m: ReviewedMove): { text: string; at: number } | null {
  const motif = motifOf(m);
  const rival = m.color === 'w' ? 'b' : 'w';
  if (motif !== 'other') return { text: t.train.ask[motif](m.san, rival, m.replyLine[0]), at: motif.startsWith('missed') ? 0 : motif === 'lostLater' ? 2 : 1 };
  return idea(m) === 'theirThreat' ? { text: t.train.askThreat(m.san, rival, m.replyLine[0]), at: 2 } : null;
}

type Options = {
  /** `label` names the way back. */
  openReview: (r: Review, ply: number, label: () => string) => void;
  home: () => void;
  /** The user asked for exactly these mistakes, so they are shown even when their day has not come. */
  chosen?: boolean;
  only?: { label: string; /** What to look for. */ cue: string; test: (m: ReviewedMove) => boolean };
  /** Where the last answer leads, instead of the results. */
  then?: (m: ReviewedMove) => void;
  /** Back to where this training was started from. */
  back?: () => void;
  from?: 'review' | 'stats';
  /** The example game: nothing is written down. */
  example?: boolean;
  /** Puzzles from the example game, for those who have none of their own yet. */
  sample?: () => void;
  /** The set of the day is done: the next one starts only when asked for. */
  done?: boolean;
  /** Called after every change of the session. */
  changed: () => void;
  /** Other sets that were left unfinished. */
  others: () => { name: string; go: () => void }[];
};

export function trainView(sources: Source[], session: Session, { openReview, home, sample, chosen = false, only, then, back, from, example, done, changed, others }: Options): View {
  const all = puzzlesFrom(sources).filter((p) => !only || only.test(p.move));
  if (!all.length) {
    return {
      el: h(
        'section',
        { class: 'empty' },
        pawn('calm'),
        h('h1', {}, chosen ? t.train.noneTitle : t.train.emptyTitle),
        h('p', {}, chosen ? t.train.noneText : t.train.emptyText),
        h('div', { class: 'row' }, chosen || !sample ? '' : h('button', { class: 'btn primary', onclick: sample }, t.train.sample), h('button', { class: `btn${chosen || !sample ? ' primary' : ''}`, onclick: home }, t.train.pick)),
      ),
    };
  }

  let engine: Engine | undefined;
  let now: Current | undefined;
  let alive = true;
  let playing = 0;
  let board: Board | undefined;

  /** The line on the board, and how many of its moves are made. */
  let shown: { line: Try; at: number } | undefined;

  const boardBox = h('div', { class: 'stage' });
  const panel = h('div', { class: 'body' });
  /** What to press next: at the bottom of the panel, on a phone at the bottom of the screen. */
  const bar = h('div', { class: 'way' });
  const side = h('div', { class: 'right' }, panel, bar);
  const el = h('section', { class: 'review train' }, h('div', { class: 'left' }, boardBox), side);

  function choose(anyway = chosen): Puzzle[] {
    const { due, fresh, later } = sortOut(all);
    return [...due, ...(sources.length > 1 ? worthFirst(fresh) : fresh), ...(anyway && !(from === 'stats' && due.length + fresh.length) ? later : [])].slice(0, SESSION);
  }

  function begin(puzzles: Puzzle[], again = false) {
    const before = again ? new Map(session.puzzles.map((p, i) => [p, session.outcomes[i]])) : undefined;
    Object.assign(session, { puzzles, outcomes: [], current: undefined, returned: new Set(example ? [] : sortOut(puzzles).due), before });
    next();
  }

  function next() {
    shown = now = undefined;
    board?.destroy();
    board = undefined;
    const p = session.puzzles[session.outcomes.length];
    if (!p) return summary();
    el.classList.remove('over');
    const saved = session.current;
    const c: Current = (now = session.current = saved ?? { p, tries: [], wrong: 0, state: 'open', searched: false, hinted: false, turn: 0 });
    board = new Board(p.move.color, (uci) => void check(c, uci));
    boardBox.replaceChildren(board.el);
    const solved = c.tries.find((x) => x.uci === c.by);
    if (saved && solved) {
      draw(c, praise(c, solved), 'ok');
      return go(c, solved, 1);
    }
    if (saved && c.state !== 'open') {
      draw(c, `${t.train.answer(p.move.best!.san)} ${meaning(c, c.tries[0])}`);
      return go(c, c.tries[0], 1);
    }
    draw(c, marked(c) ? t.train.hinted : t.train.task(numbered(p.move)));
    if (saved) return toStart(c);
    // The rival's move is played out first: it is part of the question.
    const before = p.review.moves[p.move.ply - 2];
    if (!before) return toStart(c);
    board.show({ fen: before.fenBefore, locked: true });
    setTimeout(() => now === c && !shown && !c.tries.length && toStart(c), 450);
  }

  function summary() {
    boardBox.replaceChildren();
    bar.replaceChildren();
    changed();
    const { puzzles, outcomes, returned, before } = session;
    const missed = puzzles.filter((_, i) => outcomes[i] !== 'clean');
    const count = (kind: Outcome) => outcomes.filter((o) => o === kind).length;
    const clean = count('clean');
    const row: [string, () => void][] = [];
    const { due, fresh } = sortOut(example ? [] : choose(false));
    const more = [...due, ...fresh];
    if (!progressSaved() && !example) row.push([t.train.saveAgain, () => (saveProgress() ? summary() : toast(t.errors.progress, 10_000))]);
    if (example) row.push([t.train.ownGame, home]);
    if (more.length) row.push([t.train.more5(due.length, fresh.length), () => begin(more)]);
    for (const { name, go } of others().slice(0, 1)) row.push([`${t.home.goOn}: ${name}`, go]);
    if (!puzzles.length && !more.length) row.push([t.train.anyway, () => begin(choose(true))]);
    if (back) row.push([from === 'stats' ? t.train.toStats : t.train.toReview, back]);
    else if (!example) row.push([t.train.toGames, home]);
    // When most of them needed help, the same positions teach more than new ones.
    if (missed.length) row[missed.length * 2 > puzzles.length ? 'unshift' : 'push']([t.train.again(missed.length), () => begin(missed, true)]);
    const days = example ? 0 : streak();
    const kept = puzzles.filter((p, i) => returned.has(p) && outcomes[i] === 'clean').length;
    const better = puzzles.filter((p, i) => before && before.get(p) !== 'clean' && outcomes[i] === 'clean').length;
    // Nothing returns when the games it came from are no longer the user's.
    const returns = nextDay(sources);
    const text = puzzles.length
      ? better ? t.train.improved(better, puzzles.length) : example ? t.train.exampleDone : clean || returned.size ? '' : t.train.noneSolved
      : returns === undefined ? '' : (more.length ? t.train.nextReturn : t.train.comeBack)(formatDate(new Date(returns * 86_400_000).toISOString(), { day: 'numeric', month: 'long', timeZone: 'UTC' }));
    el.classList.add('over');
    side.scrollTop = panel.scrollTop = 0;
    const title = h('h1', { tabindex: -1 }, puzzles.length ? t.train.result(clean, puzzles.length) : t.train.doneTitle);
    panel.replaceChildren(
      pawn(puzzles.length && !clean ? 'calm' : 'glad'),
      puzzles.length ? dots() : '',
      title,
      // What came back shows whether training stays: it is said even when nothing did.
      returned.size ? h('p', { class: 'insight' }, t.train.kept(kept, returned.size)) : '',
      missed.length ? h('p', {}, t.train.rest(count('helped'), count('missed'))) : '',
      text && h('p', { class: better ? 'insight' : '' }, text),
      h('div', { class: 'row' }, ...row.map(([label, onclick], i) => h('button', { class: `btn${i ? '' : ' primary'}`, onclick }, label))),
      puzzles.length ? results() : '',
      days > 1 ? h('p', { class: 'streak' }, t.train.streak(days)) : '',
    );
    // The last answer may have been far down the page.
    scrollTo(0, 0);
    if (puzzles.length) requestAnimationFrame(() => title.focus({ preventScroll: true }));
  }

  /** Every position of the session with the day it returns. */
  function results() {
    const progress = loadProgress();
    return h(
      'ul',
      { class: 'outcomes' },
      ...session.puzzles.map((p, i) => {
        const { game } = p.review;
        const days = (progress[p.id]?.due ?? today() + 1) - today();
        return h(
          'li',
          {},
          h(
            'button',
            { onclick: () => openReview(p.review, p.move.ply, () => t.train.toResults) },
            h('i', { class: session.outcomes[i] }),
            h('b', {}, numbered(p.move)),
            h('span', {}, p.move.color === 'w' ? game.black : game.white),
            h('small', {}, [t.train.outcome[session.outcomes[i]], !example && (unsaved.has(p.id) ? t.train.unsaved : t.train.returns(days))].filter(Boolean).join(', ')),
          ),
        );
      }),
    );
  }

  const step = () => stepOf(session);
  const dots = () =>
    h(
      'ol',
      { class: 'dots', 'aria-label': step() },
      ...session.puzzles.map((_, i) => h('li', { class: session.outcomes[i] ?? (i === session.outcomes.length ? 'now' : '') })),
    );

  /** Puts the puzzle back on the board, ready for another move. */
  function toStart(c: Current) {
    clearTimeout(playing);
    const { move, review } = c.p;
    board!.show({
      fen: move.fenBefore,
      last: review.moves[move.ply - 2]?.uci,
      hint: c.state === 'open' && marked(c) ? move.best!.uci.slice(0, 2) : undefined,
    });
    if (shown) shown.at = 0;
    mark();
  }

  /** Shows a line after `at` of its moves; before the first one another move can be tried. */
  function go(c: Current, line: Try, at: number) {
    clearTimeout(playing);
    shown = { line, at: Math.max(0, Math.min(line.line.length, at)) };
    if (!shown.at) return toStart(c);
    const chess = new Chess(c.p.move.fenBefore);
    for (const san of line.line.slice(0, shown.at)) chess.move(san);
    const last = chess.history({ verbose: true }).at(-1)!;
    const { until, real, target: aim } = point(c, line);
    const uci = aim?.at === shown.at ? aim.uci : undefined;
    const target = real && shown.at > 1 && shown.at === until ? { square: last.to, good: line.loss <= TOLERANCE } : undefined;
    board!.show({ fen: chess.fen(), last: last.lan, cls: shown.at === 1 ? line.cls : undefined, point: target, [line.loss <= TOLERANCE ? 'arrow' : 'threat']: uci, locked: true });
    mark();
  }

  /** With the answer open the two moves show what their words say. */
  function point(c: Current, x: Try): Point {
    const { move } = c.p;
    const told = c.state === 'open' ? undefined : x.uci === move.uci ? proof(move).played : x.uci === move.best!.uci ? whyBest(move)?.point : undefined;
    if (told) return told.until > x.line.length ? { until: x.line.length, real: false } : told;
    return pointOf(move.fenBefore, x.line, x.after, move.color, x.loss >= 5);
  }

  /** Plays a line from the position of the puzzle, if not told otherwise up to the move that makes the point. */
  function play(c: Current, x: Try, until = point(c, x).until) {
    const next = (at: number) => {
      if (now !== c) return;
      go(c, x, at);
      if (at < until) playing = window.setTimeout(() => next(at + 1), 800);
    };
    next(0);
  }

  function mark() {
    // While a line stands on the board the puzzle does not, and nothing asks for a move.
    const away = shown?.at ? shown.line : undefined;
    const title = panel.querySelector('h1');
    if (title && now) title.textContent = away ? t.train.after(endOf(now.p.move.fenBefore, away.line.slice(0, shown!.at))) : now.p.move.color === 'w' ? t.train.white : t.train.black;
    if (title) panel.querySelector<HTMLElement>('.feedback')!.hidden = !!away;
    // The way back to the puzzle takes the place of the hint: a phone has room for two buttons.
    for (const back of el.querySelectorAll<HTMLElement>('.back')) back.hidden = !shown?.at;
    for (const b of el.querySelectorAll<HTMLElement>('.hint')) b.hidden = !!shown?.at;
    for (const x of panel.querySelectorAll<HTMLElement>('.try')) x.classList.toggle('playing', !!shown && shown.at > 1 && x.dataset.uci === shown.line.uci);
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
    const again = () => {
      c.turn++;
      toStart(c);
    };
    const btn = (label: string, onclick: () => void, kind = '') => h('button', { class: `btn ${kind}`, onclick }, label, kind.includes('advance') ? icon(ICONS.arrow) : '');
    const last = then && session.outcomes.length + 1 >= session.puzzles.length;
    const goOn = () => btn(last ? t.train.reviewMove(numbered(p.move)) : t.train.next, () => leave(c), 'primary advance');
    const search = () => [
      marked(c) ? null : btn(c.asked ? t.train.showPiece : t.train.hint, () => hint(c), 'hint'),
      h('button', { class: 'btn primary back', hidden: true, onclick: again }, t.train.toPuzzle),
      btn(t.train.show, () => reveal(c)),
    ];
    bar.replaceChildren(...(open ? search().filter((b) => b !== null) : [btn(t.train.another, again), goOn()]));
    side.scrollTop = panel.scrollTop = 0;
    requestAnimationFrame(() => uncover(side));
    panel.replaceChildren(
      h('div', { class: 'row session' }, dots(), only ? h('span', { class: 'muted' }, only.label) : null),
      open && only ? h('p', { class: 'cue' }, only.cue) : '',
      says(kind === 'ok' ? 'glad' : kind === 'bad' ? 'sad' : 'calm', open ? h('h1', {}) : '', h('p', { class: `feedback ${kind}`, role: 'status' }, text)),
      open ? asking(c) : '',
      c.tries.length ? h('div', { class: 'tries' }, ...c.tries.map((x) => card(c, x, text))) : '',
      open || c.searched ? '' : h('div', { class: 'row' }, btn(t.train.more, () => void more(c))),
      open || last ? '' : h('button', { class: 'link', onclick: () => openReview(p.review, p.move.ply, () => (session.puzzles.length > 1 ? t.train.backTo(step()) : t.train.toPuzzle)) }, t.train.open(game.white, game.black)),
      alsoOpen(others()),
    );
    mark();
    changed();
  }

  /** Where a tried move leads, in words. */
  function meaning(c: Current, x: Try): string {
    const { move, review } = c.p;
    // With the answer open, the two moves are compared in the words of the review.
    if (c.state !== 'open' && x.uci === move.uci) return why(move, false, true);
    const plain = c.state !== 'open' && x.uci === move.best!.uci && whyBest(move);
    if (plain) return plain.text;
    const chess = new Chess(move.fenBefore);
    chess.move(x.uci);
    const [mine, theirs] = [review.moves[move.ply - 3], review.moves[move.ply - 2]].map((m) => (m ? captured(m) : 0));
    return leadsTo({ ...x, color: move.color, fenBefore: move.fenBefore, fenAfter: chess.fen(), before: move.before, owed: Math.max(0, theirs - mine) });
  }

  /** `said` stands above the cards already and is not repeated. */
  function card(c: Current, x: Try, said: string) {
    const { move } = c.p;
    // Before the answer nothing says which move the engine prefers.
    const tags = [x.uci === move.uci && t.train.fromGame, x.uci === move.best!.uci && t.train.top].filter(Boolean);
    return h(
      'article',
      { class: 'try', 'data-uci': x.uci },
      h('div', { class: 'verdict' }, badge(x.cls), h('b', {}, x.san), h('small', {}, tags.join(', ')), h('span', { class: 'score' }, formatScore(x.after)), h('button', { class: 'play', 'aria-label': t.train.play, title: t.train.play, onclick: () => play(c, x) })),
      said.includes(meaning(c, x)) ? null : h('p', {}, meaning(c, x)),
      h('div', { class: 'line' }, lineRow(x.line, point(c, x), x.uci, (at) => go(c, x, at))),
    );
  }

  function leave(c: Current) {
    session.current = undefined;
    session.outcomes.push(c.state === 'shown' ? 'missed' : c.wrong || c.hinted ? 'helped' : 'clean');
    if (session.outcomes.length === session.puzzles.length) sound('done');
    if (then && session.outcomes.length >= session.puzzles.length) {
      changed();
      return then(c.p.move);
    }
    next();
  }

  /** The puzzle is over: its best move and the one from the game join the list. */
  function finish(c: Current, state: 'solved' | 'shown') {
    // On a phone the header gives its place to the explanation.
    if (matchMedia('(max-width: 860px)').matches) scrollTo(0, el.offsetTop);
    c.state = state;
    c.turn++;
    const known = progressSaved();
    if (!example && !record(c.p.id, state === 'solved' && !c.wrong && !c.hinted) && known) toast(t.errors.progress, 10_000);
    add(c, bestTry(c.p));
    add(c, gameTry(c.p));
  }

  /** Asks what to look for, then shows which piece to move. The puzzle counts as solved with help. */
  function hint(c: Current) {
    if (!c.hinted && question(c.p.move)) c.asked = true;
    else c.pointed = true;
    c.hinted = true;
    draw(c, c.pointed ? t.train.hinted : t.train.task(numbered(c.p.move)));
    toStart(c);
  }

  /** The question of the hint, with the position it is about. */
  function asking(c: Current): HTMLElement | string {
    const q = c.asked && question(c.p.move);
    if (!q) return '';
    const game = gameTry(c.p);
    const show = () => play(c, { ...game, line: game.line.slice(0, q.at) }, q.at);
    return h('div', { class: 'ask' }, h('p', {}, q.text), q.at ? h('button', { class: 'play', onclick: show }, t.train.onBoard) : null);
  }

  function reveal(c: Current) {
    finish(c, 'shown');
    draw(c, `${t.train.answer(c.p.move.best!.san)} ${meaning(c, c.tries[0])}`);
    go(c, c.tries[0], 1);
  }

  function praise(c: Current, x: Try) {
    const { uci, san } = c.p.move.best!;
    return `${x.uci === uci ? t.train.right(san) : t.train.alsoGood(x.san, san)} ${meaning(c, x)}`;
  }

  async function check(c: Current, uci: string) {
    const { p } = c;
    const best = p.move.best!;
    const turn = ++c.turn;
    let tried = c.tries.find((x) => x.uci === uci) ?? (uci === best.uci ? bestTry(p) : uci === p.move.uci ? gameTry(p) : undefined);
    if (!tried) {
      const chess = new Chess(p.move.fenBefore);
      const san = chess.move(uci).san;
      const fen = chess.fen();
      board!.show({ fen, last: uci, locked: true });
      draw(c, t.train.checking(san));
      const over = finished(chess);
      const found = over ? { score: over, pv: [] } : await search(c, fen, 2).then((lines) => lines?.[0]);
      // The answer was shown or another move made meanwhile.
      if (!found || now !== c || c.turn !== turn) return;
      tried = makeTry(p, uci, san, found.score, toSan(fen, found.pv));
    }
    add(c, tried);
    const good = tried.loss <= TOLERANCE;
    sound(good ? 'right' : 'wrong');
    if (good && c.state === 'open') {
      c.by = uci;
      finish(c, 'solved');
    }
    if (!good && c.state === 'open') c.wrong++;
    const { san } = tried;
    const text = good
      ? praise(c, tried)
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

  /** After a walk through one game its key moments come first, and before them the one that decided it or else cost the most. */
  function first(): Puzzle[] {
    if (from !== 'review') return choose();
    const { review } = sources[0];
    const moments = new Set(keyMoments(review));
    const seen = all.filter((p) => moments.has(p.move));
    const decisive = storyOf(review)?.move;
    const costly = [...seen].sort((a, b) => b.move.loss - a.move.loss);
    const main = seen.find((p) => p.move === decisive) ?? costly[0];
    // A single position should have an answer that can be seen on the board.
    if (then) return [[main, ...costly].find((p) => p && !whyBest(p.move)?.bare) ?? main ?? all[0]];
    // What was solved already, perhaps right before the walk, comes last.
    const solved = new Set(sortOut(all).later);
    const rest = [...new Set([...(main ? [main] : []), ...seen, ...choose(true)])];
    return [...rest.filter((p) => !solved.has(p)), ...rest.filter((p) => solved.has(p))].slice(0, SESSION);
  }

  if (session.puzzles.length) next();
  else if (done) summary();
  else begin(first());
  return {
    el,
    destroy: () => {
      alive = false;
      clearTimeout(playing);
      now = undefined;
      document.removeEventListener('keydown', onKey);
      engine?.dispose();
      board?.destroy();
    },
  };
}
