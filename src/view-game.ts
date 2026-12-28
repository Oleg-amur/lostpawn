import { Chess, type Square } from 'chess.js';
import { Board } from './board';
import { Engine } from './engine';
import { beside, answerThreat, chatPrompt, concrete, explain, drift, idea, proof, sameSide, shift, why, type Point } from './explain';
import { movesText, reviewPgn } from './export';
import { t } from './i18n';
import type { View } from './main';
import { openingName } from './openings';
import { endingOf } from './results';
import { bookMoves, epd, findMotifs, finished, formatScore, isError, judgeTry, numbered, toSan, toUci, winWhite } from './review';
import { motifOf, openingOf, phasesOf } from './stats';
import { keyMoments, storyOf } from './story';
import type { Cls, Color, Line, Review, ReviewedMove, Score } from './types';
import { puzzlesFrom } from './view-train';
import { badge, CLS, copy, fold, h, icon, ICONS, lineRow, LOUD, says, setEvalBar, svg, uncover } from './ui';

type Actions = { book: () => Promise<Record<string, string>>; deeper?: () => void; changed: () => void; moved: (ply: number) => void; train: () => void; /** One position to try before the walk through the moments. */ guess: () => void; /** That position is open and unfinished. */ guessing: () => boolean; /** Where an unfinished set about this game stopped. */ step: () => string | undefined; example: boolean   /** Where the review was opened from in the middle of something. */
  back?: { label: () => string; go: () => void };
};

/** A side line: `base` is the ply of the game position it starts from. */
type Variation = { base: number; sans: string[] };

/** A line of the engine shown in place, next to the text about the move. */
type Demo = { kind: 'played' | 'better'; at: number };

const LIVE_NODES = 500_000;
/** Between the moves of a line that plays by itself. */
const PACE = 800;

/** Where the board stands above the text and not beside it, or the screen is too low for a panel. */
const NARROW = '(max-width: 860px), (max-height: 500px) and (min-aspect-ratio: 1/1)';

/** Grades shown at once; the rest folds away with the phases and the opening. */
const MAIN: Cls[] = ['brilliant', 'great', 'best', 'inaccuracy', 'mistake', 'miss', 'blunder'];

const hasBetter = (m: ReviewedMove) => !!m.best && m.best.uci !== m.uci && (isError(m.cls) || m.cls === 'inaccuracy' || m.cls === 'good');

export function gameView(r: Review, startPly: number, actions: Actions): View {
  let ply = startPly;
  let variation: Variation | null = null;
  let demo: Demo | null = null;
  let playing = 0;
  let shownFen = '';
  let flipped = r.side === 'b';
  let engine: Engine | undefined;
  let request = 0;
  let drawn = false;
  /** Side lines: finished searches and graded moves, by the moves that lead there. */
  const searched = new Map<string, Line[]>();
  const tried = new Map<string, ReviewedMove>();
  /** On the way through the moments a mistake is shown from the position where it was made; stepping through the game shows the move. */
  let guided = true;

  const board = new Board(r.side, onBoardMove);
  const bar = h('div', { class: 'evalbar', role: 'img' }, h('span'));
  const topName = h('div', { class: 'name' });
  const bottomName = h('div', { class: 'name' });
  const coach = h('div', { class: 'coach' });
  const moves = h('div', { class: 'moves' });
  /** What to press next: at the bottom of the panel, on a phone at the bottom of the screen. */
  const way = h('div', { class: 'way' });
  let moments = keyMoments(r);
  const { el: graph, setCursor } = drawGraph(r, go);

  const scoreAt = (p: number): Score => (p ? r.moves[p - 1].after : r.moves[0].before);

  // ---------- navigation ----------

  function go(to: number, asMoment = false) {
    guided = asMoment;
    variation = demo = null;
    ply = Math.max(0, Math.min(r.moves.length, to));
    actions.moved(ply);
    render();
  }

  function step(delta: number) {
    if (demo) {
      const at = demo.at + delta;
      // Both lines start from the position before the move, so that is a stop as well.
      if (at >= 0 && at <= sansOf(demo.kind).length) return showDemo(demo.kind, at);
      return go(at > 0 ? ply + 1 : ply - 1);
    }
    if (!variation) return go(atChoice() && delta > 0 ? ply : ply + delta);
    if (delta > 0) return;
    variation.sans.pop();
    if (!variation.sans.length) return go(ply);
    render();
  }

  const sansOf = (kind: Demo['kind']) => (kind === 'better' ? r.moves[ply - 1].bestLine : [r.moves[ply - 1].san, ...r.moves[ply - 1].replyLine]);

  /** The board after `at` moves of a line; the text beside it stays. */
  function showDemo(kind: Demo['kind'], at: number) {
    clearTimeout(playing);
    const m = r.moves[ply - 1];
    demo = { kind, at };
    const chess = new Chess(m.fenBefore);
    for (const san of sansOf(kind).slice(0, at)) chess.move(san);
    shownFen = chess.fen();
    const point = proof(m)[kind];
    const last = at ? chess.history({ verbose: true }).at(-1)! : undefined;
    board.show({ fen: shownFen, last: last?.lan, point: last && point.real && at === point.until ? { square: last.to, good: kind === 'better' } : undefined, [kind === 'better' ? 'arrow' : 'threat']: point.target?.at === at ? point.target.uci : undefined });
    setEvalBar(bar, kind === 'better' || !at ? m.before : m.after, flipped);
    for (const b of coach.querySelectorAll<HTMLElement>('[data-at]')) b.setAttribute('aria-current', String(b.dataset.at === `${kind} ${at}`));
    coach.querySelector<HTMLElement>('.undo')!.hidden = false;
    for (const row of coach.querySelectorAll<HTMLElement>('[data-kind]')) row.classList.toggle('on', row.dataset.kind === kind);
    // The board has left the game, so no move of the list is the current one.
    moves.querySelector('[aria-current="true"]')?.setAttribute('aria-current', 'false');
  }

  /** Plays a line on the board up to the move that makes the point. */
  function playDemo(kind: Demo['kind'], until: number) {
    const next = (at: number) => {
      showDemo(kind, at);
      if (at < until) playing = window.setTimeout(() => next(at + 1), PACE);
    };
    next(0);
    uncover(panel);
  }

  function explore(base: number, sans: string[]) {
    demo = null;
    variation = { base, sans };
    render();
  }

  /** The board stands at the position before the mistake, with both moves as arrows. */
  const atChoice = () => guided && !variation && !demo && ply > 0 && isError(r.moves[ply - 1].cls) && hasBetter(r.moves[ply - 1]);

  function onBoardMove(uci: string) {
    if (atChoice()) variation = { base: ply - 1, sans: [] };
    if (demo) variation = { base: ply - 1, sans: sansOf(demo.kind).slice(0, demo.at) };
    if (!variation && r.moves[ply]?.uci === uci) return go(ply + 1);
    const line = variation ?? { base: ply, sans: [] };
    const chess = play(line);
    explore(line.base, [...line.sans, chess.move(uci).san]);
  }

  /** Starts from the first move, so that repetitions are counted. */
  function play(v: Variation): Chess {
    const chess = new Chess(r.startFen);
    for (const m of r.moves.slice(0, v.base)) chess.move(m.uci);
    for (const san of v.sans) chess.move(san);
    return chess;
  }

  // ---------- drawing ----------

  function render() {
    clearTimeout(playing);
    demo = null;
    request++;
    engine?.stop();
    coach.scrollTop = panel.scrollTop = 0;
    if (ply || variation) panel.insertBefore(graph, controls.parentElement === panel ? controls : way);
    if (variation) renderVariation(variation);
    else renderMove();
    const atSummary = !variation && !ply;
    // On a phone the summary stands above the board, so leaving it moves the page to the board.
    if (!drawn || el.classList.contains('at-summary') !== atSummary) {
      drawn = true;
      el.classList.toggle('at-summary', atSummary);
      scrollTo(0, atSummary || !matchMedia(NARROW).matches ? 0 : el.offsetTop);
      // The board remembers where it is on the page until something scrolls.
      document.dispatchEvent(new Event('scroll'));
    } else uncover(panel);
    setCursor(variation ? variation.base : ply);
    drawNames();
    for (const b of moves.querySelectorAll<HTMLElement>('button')) {
      const on = !variation && Number(b.dataset.ply) === ply;
      b.setAttribute('aria-current', String(on));
      // Scroll only the list itself, never the page.
      if (on) moves.scrollTop = b.offsetTop - moves.clientHeight / 2;
    }
    if (!ply && !variation) moves.scrollTop = 0;
  }

  function drawNames() {
    const top: Color = flipped ? 'w' : 'b';
    drawName(topName, top);
    drawName(bottomName, top === 'w' ? 'b' : 'w');
  }

  function drawName(el: HTMLElement, c: Color) {
    const shown = r.moves.slice(0, variation ? variation.base : ply).findLast((m) => m.color === c);
    el.replaceChildren(
      h('i', { class: `disc ${c}` }),
      h('b', {}, c === 'w' ? r.game.white : r.game.black),
      h('small', {}, (c === 'w' ? r.game.whiteElo : r.game.blackElo) ?? ''),
      h('span', { class: 'clock' }, shown?.clock?.replace(/^0:/, '') ?? ''),
    );
  }

  function renderMove() {
    const m = r.moves[ply - 1];
    setEvalBar(bar, scoreAt(ply), flipped);
    if (!m) {
      board.show({ fen: r.startFen });
      coach.replaceChildren(summary());
      return;
    }
    const better = hasBetter(m);
    const moved = better && m.best!.uci.slice(0, 2) === m.uci.slice(0, 2);
    // The answer is drawn only where it proves something: a loss, a double attack or a mate.
    const f = isError(m.cls) && m.replyLine.length ? findMotifs({ ...m, bestSan: m.best?.san, reply: m.replyLine[0] }) : {};
    const punish = f.lost || f.forked || f.allowedMate ? new Chess(m.fenAfter).move(m.replyLine[0]).lan : undefined;
    const reply = punish ?? (isError(m.cls) && !f.missedMate && !f.missedCapture && !f.missedFork ? answerThreat(m)?.uci : undefined);
    if (atChoice()) {
      setEvalBar(bar, m.before, flipped);
      board.show({ fen: m.fenBefore, arrow: m.best!.uci, threat: m.uci, mark: { square: m.uci.slice(2, 4), cls: m.cls } });
    } else board.show({
      fen: m.fenAfter,
      last: m.uci,
      cls: m.cls,
      // The same piece to the same square is a promotion to another piece: an arrow would say nothing.
      arrow: better && m.best!.uci.slice(0, 4) !== m.uci.slice(0, 4) ? m.best!.uci : undefined,
      ghost: moved ? new Chess(m.fenBefore).get(m.uci.slice(0, 2) as Square)?.type : undefined,
      threat: reply,
    });
    const at = moments.indexOf(m);
    const points = proof(m);
    const parts = better ? beside(m) : null;
    onward();
    coach.replaceChildren(
      says(
        isError(m.cls) ? (m.color === r.side || r.own === false ? 'sad' : 'glad') : LOUD.includes(m.cls) && m.cls !== 'inaccuracy' ? 'glad' : 'calm',
        h(
          'div',
          { class: 'verdict' },
          badge(m.cls, false),
          h('b', {}, numbered(m)),
          h('span', { class: 'cls', style: `--c:${CLS[m.cls].color}` }, t.cls[m.cls]),
          // With lines below, each of them carries its own score.
          m.replyLine.length ? null : h('span', { class: 'score' }, formatScore(m.after)),
        ),
        h('p', {}, parts ? [`${gist(m)}.`, sameSide(m) && shift(m.before, m.after, false)].filter(Boolean).join(' ') : m.replyLine.length ? why(m) : explain(m)),
      ),
      h('div', { class: 'lines' }, m.replyLine.length ? replay('played', t.game.played, points.played, parts?.played) : '', better ? replay('better', t.game.better, points.better, parts?.better) : '', h('button', { class: 'link undo', hidden: true, title: t.game.undo(numbered(m)), onclick: () => go(ply, guided) }, h('span', {}, t.game.undo(numbered(m))))),
      // The numbers stand next to the lines.
      !parts && m.replyLine.length && (isError(m.cls) || m.cls === 'inaccuracy') && concrete(m) && sameSide(m) ? h('p', { class: 'muted' }, shift(m.before, m.after, false)) : '',
      at < 0 ? '' : h('div', { class: 'step' }, ...moments.map((_, i) => h('i', { class: i === at && 'now' })), h('small', {}, t.game.moment(at + 1, moments.length))),
      actions.example ? exampleNote() : '',
    );
  }

  function retry() {
    const step = actions.step();
    return step ? `${t.home.goOn}: ${step}` : t.game.retry;
  }

  /** Where to go from here: the next moment, then the mistakes as puzzles, then the summary. */
  function onward() {
    const at = moments.findIndex((m) => m.ply === ply);
    const next = moments.find((m) => m.ply > ply);
    const [label, act]: [string, () => void] = next ? [t.game.nextMoment, () => nextMoment(1)] : at >= 0 && mistakes() ? [retry(), actions.train] : [t.game.toSummary, () => go(0)];
    const on = () => h('button', { class: `btn advance${at < 0 && !next ? '' : ' primary'}`, onclick: act }, label, next ? icon(ICONS.arrow) : '');
    const out = () => (act === actions.train || next ? h('button', { class: 'btn', onclick: () => go(0) }, t.game.toSummary) : null);
    const back = actions.back && h('button', { class: 'btn out', onclick: actions.back.go }, actions.back.label());
    way.replaceChildren(...[back ?? out(), on()].filter((b) => !!b));
  }

  /** A line that plays on the board: first only as far as the point, the rest on request; `says`: what it shows. */
  function replay(kind: Demo['kind'], label: string, point: Point, says?: string) {
    const score = kind === 'better' ? r.moves[ply - 1].before : r.moves[ply - 1].after;
    return h(
      'div',
      { class: 'line', 'data-kind': kind },
      h('button', { class: 'play', onclick: () => playDemo(kind, point.until) }, label),
      lineRow(sansOf(kind), point, kind, (at) => showDemo(kind, at)),
      h('span', { class: 'score' }, formatScore(score)),
      says ? h('p', {}, h('small', {}, label), ' ', says) : null,
    );
  }

  /** A move tried on the board gets a grade like the moves of the game, so the position before it is searched as well. */
  function renderVariation(v: Variation) {
    const chess = play(v);
    const fen = chess.fen();
    const line = chess.history({ verbose: true });
    const move = line.at(-1)!;
    const id = request;
    const key = (n: number) => line.slice(0, n).map((m) => m.lan).join(' ');
    const n = line.length;
    /** The game itself was searched already. */
    const known = (k: number): Line[] | undefined => {
      const m = k === v.base ? r.moves[k] : undefined;
      if (!m?.best) return searched.get(key(k));
      return [{ score: m.before, pv: toUci(m.fenBefore, m.bestLine), depth: 0 }, ...(m.alt ? [{ score: m.alt, pv: [], depth: 0 }] : [])];
    };

    const draw = (now?: Line, m = tried.get(key(n))) => {
      const score = now && formatScore(now.score);
      const next = now ? toSan(fen, now.pv) : [];
      if (now) setEvalBar(bar, now.score, flipped);
      board.show({ fen, last: move.lan, cls: m?.cls, arrow: now?.pv[0] });
      const better = m && hasBetter(m) ? m.bestLine.slice(0, 6) : [];
      const before = v.sans.slice(0, -1);
      coach.replaceChildren(
        says(
          !m ? 'calm' : isError(m.cls) ? 'sad' : ['brilliant', 'great', 'best'].includes(m.cls) ? 'glad' : 'calm',
          h(
            'div',
            { class: 'verdict' },
            m ? badge(m.cls, false) : null,
            h('b', {}, numbered({ fenBefore: move.before, color: move.color, san: move.san })),
            m ? h('span', { class: 'cls', style: `--c:${CLS[m.cls].color}` }, t.cls[m.cls]) : null,
            h('span', { class: 'score' }, score ?? '…'),
          ),
          h('p', {}, m ? explain(m, false) : t.game.checking),
        ),
        // The way here: every move of it can be returned to.
        before.length ? links(t.game.line, before, (i) => explore(v.base, v.sans.slice(0, i + 1)), 'mine') : '',
        better.length ? links(t.game.better, better, (i) => explore(v.base, [...before, ...better.slice(0, i + 1)])) : '',
        next.length ? links(t.game.next, next, (i) => explore(v.base, [...v.sans, ...next.slice(0, i + 1)])) : '',
      );
    };
    way.replaceChildren(h('button', { class: 'btn primary', onclick: () => go(ply, guided) }, t.game.back));

    /** Searches the position after `k` moves unless that is known. Nothing when another position is on the board by then. */
    const search = async (used: Engine, k: number, onUpdate?: (l: Line) => void) => {
      const done = known(k);
      if (done) return done;
      const lines = await used.analyse({ startFen: r.startFen, moves: line.slice(0, k).map((m) => m.lan), blackToMove: (chess.turn() === 'b') === ((n - k) % 2 === 0) }, LIVE_NODES, ([best]) => {
        // A newer position is waiting in the queue.
        if (id !== request) used.stop();
        else onUpdate?.(best);
      });
      if (id !== request) return;
      searched.set(key(k), lines);
      return lines;
    };

    const over = finished(chess);
    if (over) searched.set(key(n), [{ score: over, pv: [], depth: 0 }]);
    draw(known(n)?.[0]);
    if (tried.has(key(n))) return;
    const used = (engine ??= new Engine());
    void (async () => {
      const next = await search(used, n, draw);
      const lines = next && (await search(used, n - 1));
      const book = lines && (await actions.book().catch(() => ({}) as Record<string, string>));
      if (!book || id !== request) return;
      const inBook = book[epd(move.before)] !== undefined || n === 1 ? book[epd(move.after)] : undefined;
      tried.set(key(n), judgeTry(move, n, lines, next, tried.get(key(n - 1)) ?? (n - 1 === v.base ? r.moves[n - 2] : undefined), inBook));
      draw(next[0]);
    })().catch((e: Error) => {
      // A failed engine never recovers; the next line gets a new one.
      used.dispose();
      if (engine === used) engine = undefined;
      if (id === request) coach.querySelector('.bubble p')!.textContent = e.message;
    });
  }

  /** Moves in a row; each leads to the position after it. */
  const links = (label: string, sans: string[], show: (i: number) => void, cls = '') =>
    h('div', { class: `line ${cls}` }, h('small', {}, label), h('span', { class: 'sans' }, ...sans.map((san, i) => h('button', { onclick: () => show(i) }, san))));

  /** Score, how it ended and who stood better: a loss on time looks different from a lost position. */
  function outcome() {
    if (r.game.result === '*') return null;
    const ending = endingOf(r.game);
    const last = r.moves.at(-1)!.after;
    return h(
      'p',
      { class: 'outcome' },
      h('b', {}, r.game.result),
      ending === 'other' ? '' : ` · ${t.results.ending[ending]}`,
      last.type === 'over' ? '' : ` · ${t.game.evaluation} ${formatScore(last)}`,
    );
  }

  /** How the game was decided, said by the pawn. In a game of other people nobody is "you". */
  function headline() {
    const won = r.game.result === (r.side === 'w' ? '1-0' : '0-1');
    const drawn = r.game.result === '½-½';
    if (r.own === false || r.game.result === '*') return says('calm', h('h1', {}, r.game.result === '*' ? t.game.accuracy : r.game.result), outcome());
    const kind = storyOf(r)?.kind;
    return says(won ? 'glad' : drawn ? 'calm' : 'sad', h('h1', {}, won ? t.game.won : drawn ? t.home.draw : t.game.lost), kind && t.story.kinds[kind] ? h('p', { class: 'story' }, t.story.kinds[kind]) : null, outcome());
  }

  /** The move that decided it, on a card of its own. */
  function turning() {
    const m = storyOf(r)?.move;
    if (!m) return null;
    const words = concrete(m) ? t.story.turn : t.story.swing;
    return h(
      'button',
      { class: 'turning', style: `--c:${CLS[m.cls].color}`, onclick: () => go(m.ply, true) },
      h('small', {}, r.own === false ? words.any : m.color === r.side ? words.me : words.rival),
      badge(m.cls, false),
      h('b', {}, numbered(m)),
      h('span', {}, isError(m.cls) ? gist(m) : t.cls[m.cls]),
      icon(ICONS.next),
    );
  }

  /** A mistake in a few words, the same in the list of moments and above its lines. */
  function gist(m: ReviewedMove) {
    const motif = motifOf(m);
    const about = idea(m);
    return motif !== 'other' ? t.stats.motifs[motif] : about ? t.game.ideas[about] : t.game.drifts[drift(m)];
  }

  function momentRows() {
    if (!moments.length) return null;
    return h(
      'div',
      { class: 'moments' },
      h('h3', {}, t.game.keyMoments),
      ...moments.map((m) => {
        return h(
          'button',
          { onclick: () => go(m.ply, true) },
          badge(m.cls, false),
          h('b', {}, numbered(m)),
          h('span', {}, isError(m.cls) ? gist(m) : t.cls[m.cls]),
          h('small', {}, `${formatScore(m.before)} → ${formatScore(m.after)}`),
          icon(ICONS.next),
        );
      }),
    );
  }

  function phaseRows() {
    const percent = (n?: number) => h('b', {}, n?.toFixed(0) ?? '–');
    return h(
      'div',
      { class: 'phases' },
      h('h3', {}, t.phases.title),
      h(
        'div',
        { class: 'counts' },
        ...phasesOf(r).flatMap(({ phase, accuracy }) => [h('span', {}, t.phases[phase]), percent(accuracy.w), h('i'), percent(accuracy.b)]),
      ),
    );
  }

  const exampleNote = () => h('p', { class: 'muted example' }, t.game.example);
  const jumpTo = (m: ReviewedMove) => h('button', { class: 'link', onclick: () => go(m.ply, true) }, numbered(m));

  /** How the opening went, and what the user could have done better in it. */
  function openingPart() {
    const o = openingOf(r);
    const name = r.opening ? openingName(r.opening) : t.game.noOpening;
    if (!o) return h('p', { class: 'muted' }, name);
    const slip = r.own === false ? undefined : o.slip[r.side];
    const left = h('div', { class: 'theory' });
    if (o.left) void actions.book().then((book) => left.replaceChildren(...theory(o.left!, book)));
    return h(
      'div',
      { class: 'opening' },
      h('h3', {}, name),
      o.book ? h('p', {}, t.game.theory(Number(o.book.fenBefore.split(' ')[5]))) : null,
      o.left ? left : null,
      slip ? h('p', {}, t.game.slip, ' ', jumpTo(slip), slip.best ? `. ${t.game.better}: ${slip.best.san}` : '') : null,
      o.whole ? null : h('p', {}, t.game.afterOpening, ' ', h('b', {}, formatScore(o.after))),
    );
  }

  /** Who left the book, whether that was bad, and what the book has instead. */
  function theory(m: ReviewedMove, book: Record<string, string>): Node[] {
    const known = bookMoves(m.fenBefore, book).filter((b) => b.uci !== m.uci);
    // With no book moves left nobody deviated: the line simply ends.
    if (!known.length && Object.keys(book).length) return [h('p', {}, t.game.bookEnds, ' ', jumpTo(m))];
    const family = `${r.opening?.split(':')[0]}: `;
    const out: Node[] = [h('p', {}, r.own === false ? t.game.left : m.color === r.side ? t.game.leftMe : t.game.leftRival, ' ', jumpTo(m), `. ${explain(m)}`)];
    if (known.length) {
      out.push(
        h('p', {}, t.game.inBook),
        h(
          'ul',
          {},
          ...known.slice(0, 4).map((b) =>
            h(
              'li',
              {},
              h('button', { class: 'link', onclick: () => explore(m.ply - 1, [b.san]) }, numbered({ ...m, san: b.san })),
              b.name ? h('small', {}, ` ${b.name.replace(family, '')}`) : null,
            ),
          ),
        ),
      );
    }
    return out;
  }

  const mistakes = () => r.own !== false && puzzlesFrom([{ review: r, side: r.side }]).length;

  function summary() {
    const count = (c: Color, cls: Cls) => r.moves.filter((m) => m.color === c && m.cls === cls).length;
    const jump = (c: Color, cls: Cls) => {
      const n = count(c, cls);
      const first = r.moves.find((m) => m.color === c && m.cls === cls);
      return h('button', { disabled: !first, style: `--c:${CLS[cls].color}`, onclick: () => first && go(first.ply) }, n);
    };
    const rows = (list: Cls[]) => list.flatMap((cls) => [h('span', {}, t.cls[cls]), jump('w', cls), badge(cls, false), jump('b', cls)]);
    const rest = (Object.keys(CLS) as Cls[]).filter((cls) => !MAIN.includes(cls) && cls !== 'forced' && (count('w', cls) || count('b', cls)));
    // One thing to press: the walk through the moments. The set of all mistakes is offered after it; one that was begun goes on from here.
    const walk = moments.length ? h('button', { class: 'btn primary advance', onclick: () => nextMoment(1) }, t.game.moments, icon(ICONS.arrow)) : null;
    const kind = `btn${walk ? '' : ' primary'}`;
    const practice = !mistakes() ? null : actions.step() || !walk ? h('button', { class: kind, onclick: actions.train }, retry()) : h('button', { class: kind, onclick: actions.guess }, actions.guessing() ? t.game.guessOn : t.game.guess);
    way.replaceChildren(...[walk, practice].filter((b) => !!b));
    return h(
      'div',
      { class: 'summary' },
      headline(),
      actions.example ? exampleNote() : null,
      graph,
      turning(),
      h(
        'div',
        { class: 'counts main' },
        h('i'),
        h('b', { class: 'who' }, r.game.white),
        h('i'),
        h('b', { class: 'who' }, r.game.black),
        h('span', {}, t.game.accuracy),
        h('b', { class: 'accuracy w' }, r.accuracy.w.toFixed(1)),
        h('i'),
        h('b', { class: 'accuracy b' }, r.accuracy.b.toFixed(1)),
        ...rows(MAIN),
      ),
      momentRows(),
      fold('review', t.game.details, rest.length ? h('div', { class: 'counts' }, ...rows(rest)) : null, phaseRows(), openingPart()),
    );
  }

  function nextMoment(dir: 1 | -1) {
    const target = dir > 0 ? moments.find((m) => m.ply > ply) : moments.findLast((m) => m.ply < ply);
    go(target ? target.ply : dir > 0 ? r.moves.length : 0, true);
  }

  function drawMoves() {
    const cell = (m?: ReviewedMove) =>
      m
        ? h(
            'button',
            {
              'data-ply': m.ply,
              onclick: () => go(m.ply),
              style: LOUD.includes(m.cls) ? `--c:${CLS[m.cls].color}` : undefined,
              class: LOUD.includes(m.cls) ? 'loud' : undefined,
              'aria-label': `${numbered(m)}, ${t.cls[m.cls]}`,
            },
            LOUD.includes(m.cls) ? badge(m.cls, false) : h('i'),
            m.san,
          )
        : h('span', {}, '…');
    const list = [...r.moves];
    const cells: Node[] = [];
    let first = true;
    while (list.length) {
      const n = list[0].fenBefore.split(' ')[5];
      const white = first && list[0].color === 'b' ? undefined : list.shift();
      first = false;
      cells.push(h('small', {}, n), cell(white), list.length ? cell(list.shift()) : h('span'));
    }
    moves.replaceChildren(...cells);
  }

  // ---------- page ----------

  const btn = (label: string, path: string, fn: () => void) => h('button', { class: 'btn', 'aria-label': label, title: label, onclick: fn }, icon(path));

  const side = h(
    'select',
    {
      'aria-label': t.game.side,
      onchange: () => {
        copyMenu.open = false;
        r.own = side.value !== 'none';
        if (r.own) r.side = side.value as Color;
        moments = keyMoments(r);
        flipped = r.side === 'b';
        board.orient(r.side);
        actions.changed();
        if (!variation) render();
      },
    },
    h('option', { value: 'w' }, t.game.playedWhite),
    h('option', { value: 'b' }, t.game.playedBlack),
    h('option', { value: 'none' }, t.game.playedNone),
  );
  side.value = r.own === false ? 'none' : r.side;

  const position = () => (demo ? shownFen : variation ? play(variation).fen() : ply ? r.moves[ply - 1][atChoice() ? 'fenBefore' : 'fenAfter'] : r.startFen);
  const copyItem = ([name, note]: string[], text: () => string) =>
    h(
      'button',
      {
        onclick: () => {
          copyMenu.open = false;
          void copy(text(), t.game.copied);
        },
      },
      name,
      h('small', {}, note),
    );
  /** What is needed now and then: copying, a deeper look, whose game it is. */
  const copyMenu: HTMLDetailsElement = h(
    'details',
    { class: 'menu' },
    h('summary', { class: 'btn', 'aria-label': t.game.menu, title: t.game.menu }, icon(ICONS.more)),
    h(
      'div',
      {},
      actions.deeper ? h('button', { onclick: actions.deeper }, t.game.deeper) : null,
      r.game.url ? h('a', { href: r.game.url, target: '_blank', rel: 'noreferrer' }, t.game.original) : null,
      side,
      h('small', { class: 'group' }, t.game.copy),
      copyItem(t.game.copyAs.pgn, () => r.game.pgn),
      copyItem(t.game.copyAs.review, () => reviewPgn(r)),
      copyItem(t.game.copyAs.moves, () => movesText(r)),
      copyItem(t.game.copyAs.fen, position),
      copyItem(t.game.copyAs.ai, () => chatPrompt(r)),
    ),
  );

  const controls = h(
    'div',
    { class: 'controls' },
    btn(t.game.start, ICONS.first, () => go(0)),
    btn(t.game.prev, ICONS.prev, () => step(-1)),
    btn(t.game.forward, ICONS.next, () => step(1)),
    h('button', { class: 'btn end', 'aria-label': t.game.end, title: t.game.end, onclick: () => go(r.moves.length) }, icon(ICONS.last)),
    btn(t.game.flip, ICONS.flip, () => {
      flipped = !flipped;
      // Only the view turns: a line that is being replayed or searched goes on.
      board.orient(flipped ? 'b' : 'w');
      bar.classList.toggle('flipped', flipped);
      drawNames();
    }),
    copyMenu,
  );
  const left = h('div', { class: 'left' }, topName, h('div', { class: 'stage' }, bar, board.el), bottomName);
  const panel = h('div', { class: 'right' }, actions.back ? h('button', { class: 'btn return', onclick: actions.back.go }, actions.back.label()) : null, coach, moves, way);
  const el = h('section', { class: 'review game-review' }, left, panel);

  /** The buttons that step through the game stand under the board where it stays in sight, otherwise in the panel. */
  const narrow = matchMedia(NARROW);
  const place = () => {
    if (narrow.matches) left.append(controls);
    else panel.insertBefore(controls, way);
  };
  narrow.addEventListener('change', place);
  place();

  const closeMenu = (e: Event) => {
    if (!copyMenu.contains(e.target as Node)) copyMenu.open = false;
  };
  document.addEventListener('pointerdown', closeMenu);

  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName) || document.querySelector('dialog[open]')) return;
    const act = {
      ArrowLeft: () => step(-1),
      ArrowRight: () => step(1),
      ArrowDown: () => nextMoment(1),
      ArrowUp: () => nextMoment(-1),
      Home: () => go(0),
      End: () => go(r.moves.length),
      Escape: () => (copyMenu.open ? (copyMenu.open = false) : (variation || demo) && go(ply, guided)),
    }[e.key];
    if (!act) return;
    e.preventDefault();
    act();
  };
  document.addEventListener('keydown', onKey);

  drawMoves();
  // Scrolling to the current move needs real sizes, so the first draw waits for layout.
  requestAnimationFrame(render);
  return {
    el,
    destroy: () => {
      request++;
      clearTimeout(playing);
      narrow.removeEventListener('change', place);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', closeMenu);
      engine?.dispose();
      board.destroy();
    },
  };
}

function drawGraph(r: Review, go: (ply: number) => void) {
  const W = 600;
  const H = 110;
  const n = r.moves.length;
  const x = (p: number) => (p / n) * W;
  const y = (s: Score) => H - (winWhite(s) / 100) * H;
  const points = [r.moves[0].before, ...r.moves.map((m) => m.after)].map((s, i) => `${x(i).toFixed(1)},${y(s).toFixed(1)}`);
  const cursor = svg('line', { y1: 0, y2: H, class: 'cursor' });
  const el = svg(
    'svg',
    { viewBox: `0 0 ${W} ${H}`, class: 'graph', preserveAspectRatio: 'none', role: 'img', 'aria-label': t.game.graph },
    svg('polygon', { points: `0,${H} ${points.join(' ')} ${W},${H}`, class: 'area' }),
    svg('line', { x1: 0, x2: W, y1: H / 2, y2: H / 2, class: 'mid' }),
    cursor,
  );
  // Dots are HTML: the stretched SVG would squash circles.
  const dots = r.moves
    .filter((m) => LOUD.includes(m.cls) && m.cls !== 'inaccuracy')
    .map((m) =>
      h('i', {
        style: `left:${(m.ply / n) * 100}%;top:${100 - winWhite(m.after)}%;--c:${CLS[m.cls].color}`,
        title: `${numbered(m)} ${t.cls[m.cls]}`,
      }),
    );
  const box = h('div', { class: 'graphbox' }, el, ...dots);
  box.addEventListener('click', (e) => {
    const rect = box.getBoundingClientRect();
    go(Math.round(((e.clientX - rect.left) / rect.width) * n));
  });
  return {
    el: box,
    setCursor: (p: number) => {
      cursor.setAttribute('x1', String(x(p)));
      cursor.setAttribute('x2', String(x(p)));
    },
  };
}
