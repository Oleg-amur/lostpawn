import { Chess } from 'chess.js';
import { Board } from './board';
import { Engine } from './engine';
import type { View } from './main';
import { chatPrompt, finished, formatScore, isError, numbered, toSan, winWhite } from './review';
import type { Cls, Color, Review, ReviewedMove, Score } from './types';
import { badge, CLS, copy, h, LOUD, setEvalBar, svg } from './ui';

type Actions = { deeper?: () => void; changed: () => void; train: () => void };

/** A side line: `base` is the ply of the game position it starts from. */
type Variation = { base: number; sans: string[] };

const LIVE_NODES = 500_000;

export function gameView(r: Review, startPly: number, actions: Actions): View {
  let ply = startPly;
  let variation: Variation | null = null;
  let flipped = r.side === 'b';
  let engine: Engine | undefined;
  let request = 0;

  const board = new Board(r.side, onBoardMove);
  const bar = h('div', { class: 'evalbar', role: 'img' }, h('span'));
  const topName = h('div', { class: 'name' });
  const bottomName = h('div', { class: 'name' });
  const coach = h('div', { class: 'coach' });
  const moves = h('div', { class: 'moves' });
  const { el: graph, setCursor } = drawGraph(r, go);

  const fenAt = (p: number) => (p ? r.moves[p - 1].fenAfter : r.startFen);
  const scoreAt = (p: number): Score => (p ? r.moves[p - 1].after : r.moves[0].before);

  // ---------- navigation ----------

  function go(to: number) {
    variation = null;
    ply = Math.max(0, Math.min(r.moves.length, to));
    render();
  }

  function step(delta: number) {
    if (!variation) return go(ply + delta);
    if (delta > 0) return;
    variation.sans.pop();
    if (!variation.sans.length) return go(variation.base);
    render();
  }

  function explore(base: number, sans: string[]) {
    variation = { base, sans };
    render();
  }

  function onBoardMove(uci: string) {
    if (!variation && r.moves[ply]?.uci === uci) return go(ply + 1);
    const line = variation ?? { base: ply, sans: [] };
    const chess = play(line);
    explore(line.base, [...line.sans, chess.move(uci).san]);
  }

  function play(v: Variation): Chess {
    const chess = new Chess(fenAt(v.base));
    for (const san of v.sans) chess.move(san);
    return chess;
  }

  // ---------- drawing ----------

  function render() {
    request++;
    engine?.stop();
    if (variation) renderVariation(variation);
    else renderMove();
    setCursor(variation ? variation.base : ply);
    const top: Color = flipped ? 'w' : 'b';
    drawName(topName, top);
    drawName(bottomName, top === 'w' ? 'b' : 'w');
    for (const b of moves.querySelectorAll<HTMLElement>('button')) {
      const on = !variation && Number(b.dataset.ply) === ply;
      b.setAttribute('aria-current', String(on));
      // Scroll only the list itself, never the page.
      if (on) moves.scrollTop = b.offsetTop - moves.clientHeight / 2;
    }
    if (!ply && !variation) moves.scrollTop = 0;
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
    const better = m.best && m.best.uci !== m.uci && (isError(m.cls) || m.cls === 'inaccuracy' || m.cls === 'good');
    board.show({ fen: m.fenAfter, last: m.uci, cls: m.cls, arrow: better ? m.best!.uci : undefined });
    coach.replaceChildren(
      h(
        'div',
        { class: 'verdict' },
        badge(m.cls, false),
        h('b', {}, numbered(m)),
        h('span', { style: `color:${CLS[m.cls].color}` }, CLS[m.cls].name),
        h('span', { class: 'score' }, formatScore(m.after)),
      ),
      h('p', {}, m.opening ? `${m.opening}.` : m.text),
      better ? line('Лучше', ply - 1, m.bestLine) : '',
      m.replyLine.length ? line('Дальше', ply, m.replyLine) : '',
    );
  }

  /** Engine line whose moves can be clicked to see them on the board. */
  function line(label: string, base: number, sans: string[]) {
    return h(
      'div',
      { class: 'line' },
      h('small', {}, label),
      ...sans.map((san, i) => h('button', { onclick: () => explore(base, sans.slice(0, i + 1)) }, san)),
    );
  }

  function renderVariation(v: Variation) {
    const chess = play(v);
    const fen = chess.fen();
    const last = chess.history({ verbose: true }).at(-1)!.lan;
    board.show({ fen, last });
    const score = h('span', { class: 'score' }, '…');
    const next = h('div', { class: 'line' });
    coach.replaceChildren(
      h('div', { class: 'verdict' }, h('b', {}, 'Свой вариант'), score),
      h('p', { class: 'played' }, v.sans.join(' ')),
      next,
      h('button', { class: 'btn', onclick: () => go(v.base) }, 'Вернуться к партии'),
    );
    const over = finished(chess);
    if (over) {
      score.textContent = formatScore(over);
      setEvalBar(bar, over, flipped);
      return;
    }
    const id = request;
    engine ??= new Engine();
    const uci = chess.history({ verbose: true }).map((m) => m.lan);
    engine
      .analyse({ startFen: fenAt(v.base), moves: uci, blackToMove: chess.turn() === 'b' }, LIVE_NODES, ([best]) => {
        if (id !== request) {
          // A newer position is waiting in the queue.
          engine?.stop();
          return;
        }
        score.textContent = formatScore(best.score);
        setEvalBar(bar, best.score, flipped);
        board.show({ fen, last, arrow: best.pv[0] });
        next.replaceChildren(...line('Дальше', v.base, toSan(fen, best.pv)).childNodes);
        next.querySelectorAll('button').forEach((b, i) => {
          b.replaceWith(h('button', { onclick: () => explore(v.base, [...v.sans, ...toSan(fen, best.pv).slice(0, i + 1)]) }, b.textContent));
        });
      })
      .catch((e: Error) => {
        if (id === request) score.textContent = e.message;
      });
  }

  function summary() {
    const count = (c: Color, cls: Cls) => r.moves.filter((m) => m.color === c && m.cls === cls).length;
    const rows = (Object.keys(CLS) as Cls[]).filter((cls) => cls === 'brilliant' || (cls !== 'forced' && (count('w', cls) || count('b', cls))));
    const jump = (c: Color, cls: Cls) => {
      const n = count(c, cls);
      const first = r.moves.find((m) => m.color === c && m.cls === cls);
      return h('button', { disabled: !first, onclick: () => first && go(first.ply) }, n);
    };
    const mine = r.moves.filter((m) => m.color === r.side && isError(m.cls)).length;
    return h(
      'div',
      { class: 'summary' },
      h(
        'div',
        { class: 'accuracy' },
        h('div', { class: 'w' }, h('b', {}, `${r.accuracy.w.toFixed(1)}`), h('small', {}, r.game.white)),
        h('span', {}, 'точность'),
        h('div', { class: 'b' }, h('b', {}, `${r.accuracy.b.toFixed(1)}`), h('small', {}, r.game.black)),
      ),
      h(
        'div',
        { class: 'counts' },
        ...rows.flatMap((cls) => [jump('w', cls), h('span', {}, badge(cls, false), CLS[cls].name), jump('b', cls)]),
      ),
      h('p', { class: 'muted' }, r.opening ?? 'Дебют не из базы'),
      h(
        'div',
        { class: 'row' },
        h('button', { class: 'btn primary', onclick: () => nextMoment(1) }, 'Пройти по моментам'),
        mine ? h('button', { class: 'btn', onclick: actions.train }, 'Перерешать ошибки') : null,
      ),
    );
  }

  function nextMoment(dir: 1 | -1) {
    const from = variation ? variation.base : ply;
    const loud = r.moves.filter((m) => LOUD.includes(m.cls));
    const target = dir > 0 ? loud.find((m) => m.ply > from) : loud.findLast((m) => m.ply < from);
    go(target ? target.ply : dir > 0 ? r.moves.length : 0);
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
              'aria-label': `${numbered(m)}, ${CLS[m.cls].name}`,
            },
            m.san,
            LOUD.includes(m.cls) ? h('i', {}, CLS[m.cls].mark) : null,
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

  const btn = (label: string, text: string, fn: () => void) =>
    h('button', { class: 'btn', 'aria-label': label, title: label, onclick: fn }, text);

  const side = h(
    'select',
    {
      'aria-label': 'За кого я играл',
      onchange: () => {
        r.side = side.value as Color;
        actions.changed();
        if (!ply && !variation) render();
      },
    },
    h('option', { value: 'w' }, 'Я играл белыми'),
    h('option', { value: 'b' }, 'Я играл чёрными'),
  );
  side.value = r.side;

  const el = h(
    'section',
    { class: 'review' },
    h(
      'div',
      { class: 'left' },
      topName,
      h('div', { class: 'stage' }, bar, board.el),
      bottomName,
      h(
        'div',
        { class: 'controls' },
        btn('В начало', '⏮', () => go(0)),
        btn('Назад', '◀', () => step(-1)),
        btn('Вперёд', '▶', () => step(1)),
        btn('Следующий важный момент', '??▶', () => nextMoment(1)),
        btn('Перевернуть доску', '⇅', () => {
          flipped = !flipped;
          board.orient(flipped ? 'b' : 'w');
          render();
        }),
      ),
    ),
    h(
      'div',
      { class: 'right' },
      coach,
      graph,
      moves,
      h(
        'div',
        { class: 'row tools' },
        h('button', { class: 'btn', onclick: () => void copy(chatPrompt(r), 'Скопировано. Вставляй в ChatGPT.') }, 'Скопировать для ChatGPT'),
        actions.deeper ? h('button', { class: 'btn', onclick: actions.deeper }, 'Пересчитать глубже') : null,
        side,
        r.game.url ? h('a', { href: r.game.url, target: '_blank', rel: 'noreferrer' }, 'Открыть оригинал') : null,
      ),
    ),
  );

  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName)) return;
    const act = {
      ArrowLeft: () => step(-1),
      ArrowRight: () => step(1),
      ArrowDown: () => nextMoment(1),
      ArrowUp: () => nextMoment(-1),
      Home: () => go(0),
      End: () => go(r.moves.length),
      Escape: () => variation && go(variation.base),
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
      document.removeEventListener('keydown', onKey);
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
    { viewBox: `0 0 ${W} ${H}`, class: 'graph', preserveAspectRatio: 'none', role: 'img', 'aria-label': 'График оценки по ходам' },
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
        title: `${numbered(m)} ${CLS[m.cls].name}`,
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
