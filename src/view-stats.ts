import { archive, newestGames } from './archive';
import type { Batch } from './batch';
import { modeFilter, savedMode } from './filter';
import type { View } from './main';
import { numbered } from './review';
import { MODES, modeOf } from './sources';
import { collect, mine, MOTIFS, rate, type Bucket, type Mine, type Motif, type Stats } from './stats';
import { getItem } from './store';
import type { Game, Review } from './types';
import { badge, h, svg } from './ui';

type Actions = {
  open: (r: Review, ply?: number) => void;
  train: (motif: Motif) => void;
  home: () => void;
};

export function statsView(reviews: Map<string, Review>, batch: Batch, actions: Actions): View {
  const el = h('section', { class: 'stats' });
  const control = h('div', { class: 'batch' });
  const body = h('div');
  const filter = h('div');
  const amount = h('select', { 'aria-label': 'Сколько партий' }, ...[10, 20, 50, 100].map((n) => h('option', { value: n }, `${n} партий`)));
  amount.value = '20';
  let looking = false;
  let error = '';

  const nick = () => archive?.nick ?? getItem('nick').toLowerCase();

  async function start() {
    const mode = savedMode();
    looking = true;
    error = '';
    drawControl();
    let games: Game[] = [];
    try {
      games = await newestGames((g) => !reviews.has(g.id) && (!mode || modeOf(g.timeControl) === mode), Number(amount.value));
      if (!games.length) error = 'Неразобранных партий в этом режиме не осталось.';
    } catch (e) {
      error = (e as Error).message;
    }
    looking = false;
    if (games.length) void batch.start(games);
    drawControl();
  }

  function drawControl() {
    if (!archive) {
      control.replaceChildren(
        h('p', {}, 'Сначала загрузи свои партии по нику.'),
        h('button', { class: 'btn primary', onclick: actions.home }, 'К партиям'),
      );
      return;
    }
    if (batch.running) {
      const eta = batch.eta;
      const left = eta === undefined ? '' : eta < 60 ? ', меньше минуты' : `, ещё около ${Math.round(eta / 60)} мин`;
      const n = batch.done + batch.failed;
      control.replaceChildren(
        h('progress', { max: batch.total, value: n, 'aria-label': 'Разбор партий' }),
        h('p', { role: 'status' }, `Разобрано ${n} из ${batch.total}${left}. Вкладку можно свернуть, но не закрывать.`),
        h('button', { class: 'btn', onclick: () => batch.stop() }, 'Остановить'),
      );
      return;
    }
    const mode = savedMode();
    control.replaceChildren(
      h('label', {}, `Разобрать ещё${mode ? ` (${MODES[mode].toLowerCase()})` : ''}`),
      amount,
      h('button', { class: 'btn primary', disabled: looking, onclick: () => void start() }, looking ? 'Ищу партии…' : 'Начать'),
      h('p', { class: 'error', role: 'alert' }, error || (batch.failed ? `Не удалось разобрать партий: ${batch.failed}.` : '')),
    );
  }

  function draw() {
    drawControl();
    const everyone = mine(reviews.values(), nick(), '');
    filter.replaceChildren(modeFilter(everyone.map((g) => modeOf(g.review.game.timeControl)), draw));
    const games = mine(reviews.values(), nick(), savedMode());
    if (!games.length) {
      body.replaceChildren(h('p', { class: 'muted' }, 'Здесь пока нет разобранных партий. Запусти разбор, и цифры появятся по ходу дела.'));
      return;
    }
    const s = collect(games);
    const buckets = [...s.phases, ...s.clock, ...s.thinking];
    const max = Math.max(...buckets.filter((b) => b.moves >= MIN_MOVES).map(rate), 1);
    body.replaceChildren(
      h('p', { class: 'insight' }, s.insight),
      tiles(s),
      trend(games, actions.open),
      h(
        'div',
        { class: 'cols' },
        h(
          'section',
          {},
          h('h2', {}, 'Ошибок на 100 ходов'),
          h('p', { class: 'muted' }, 'Ошибки, упущенные шансы и зевки. Теория и вынужденные ходы не считаются.'),
          bars('По стадии партии', s.phases, max),
          s.clock.some((b) => b.moves) ? bars('Сколько времени оставалось', s.clock, max) : null,
          s.thinking.some((b) => b.moves) ? bars('Сколько думал над ходом', s.thinking, max) : null,
        ),
        h('section', {}, motifs(s, actions.train), brilliants(s, actions.open)),
      ),
      openings(s),
    );
  }

  el.append(h('h1', {}, 'Статистика'), filter, control, body);
  draw();
  return { el, refresh: draw };
}

/** Below this many moves a rate is mostly luck. */
const MIN_MOVES = 20;

function tiles(s: Stats) {
  const tile = (label: string, value: string, note = '') => h('div', {}, h('small', {}, label), h('b', {}, value), h('small', {}, note));
  return h(
    'div',
    { class: 'tiles' },
    tile('Партий', String(s.games.length), `победы ${s.won}, ничьи ${s.drawn}, поражения ${s.lost}`),
    tile('Средняя точность', `${s.accuracy.toFixed(1)}%`),
    tile('Ошибок за партию', s.errorsPerGame.toFixed(1)),
    tile('Довёл до победы', s.winning.had ? `${s.winning.won} из ${s.winning.had}` : '–', 'партий с выигранной позицией'),
  );
}

function bars(title: string, buckets: Bucket[], max: number) {
  return h(
    'div',
    { class: 'bars' },
    h('h3', {}, title),
    ...buckets.map((b) => {
      const enough = b.moves >= MIN_MOVES;
      return h(
        'div',
        { class: 'bar', title: `${b.label}: ошибок ${b.errors}, ходов ${b.moves}` },
        h('span', {}, b.label),
        h('span', { class: 'track' }, enough ? h('i', { style: `width:${(rate(b) / max) * 100}%` }) : null, enough ? h('b', {}, rate(b).toFixed(1)) : h('small', {}, 'мало данных')),
      );
    }),
  );
}

function motifs(s: Stats, train: (m: Motif) => void) {
  const max = Math.max(1, ...s.motifs.map((m) => m.count));
  return h(
    'div',
    { class: 'bars' },
    h('h2', {}, 'Что именно случается'),
    h('p', { class: 'muted' }, s.motifs.length ? 'Нажми на строку, чтобы перерешать такие позиции.' : 'Ошибок пока нет.'),
    ...s.motifs.map(({ motif, count }) =>
      h(
        'button',
        { class: 'bar', onclick: () => train(motif) },
        h('span', {}, MOTIFS[motif]),
        h('span', { class: 'track' }, h('i', { style: `width:${(count / max) * 100}%` }), h('b', {}, count)),
      ),
    ),
  );
}

function brilliants(s: Stats, open: Actions['open']) {
  return h(
    'div',
    { class: 'brilliants' },
    h('h2', {}, 'Блестящие ходы'),
    s.brilliant.length
      ? null
      : h('p', { class: 'muted' }, 'Пока ни одного. Нужна жертва хотя бы на две пешки, после которой позиция не хуже, в ещё не выигранной партии.'),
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
  if (!s.openings.length) return '';
  return h(
    'section',
    {},
    h('h2', {}, 'Дебюты'),
    h(
      'div',
      { class: 'tablebox' },
      h(
        'table',
        {},
        h('thead', {}, h('tr', {}, ...['Дебют', 'Партий', 'Очков', 'Точность'].map((t) => h('th', {}, t)))),
        h(
          'tbody',
          {},
          ...s.openings.map((o) =>
            h(
              'tr',
              {},
              h('td', {}, h('i', { class: `disc ${o.side}`, title: o.side === 'w' ? 'Белыми' : 'Чёрными' }), ' ', o.name),
              h('td', {}, o.games),
              h('td', {}, `${((o.points / o.games) * 100).toFixed(0)}%`),
              h('td', {}, `${o.accuracy.toFixed(0)}%`),
            ),
          ),
        ),
      ),
    ),
  );
}

/** Accuracy by game: dots are games, the line is the average of the last five. */
function trend(games: Mine[], open: Actions['open']) {
  if (games.length < 3) return '';
  const values = games.map((g) => g.review.accuracy[g.side]);
  const average = values.map((_, i) => {
    const w = values.slice(Math.max(0, i - 4), i + 1);
    return w.reduce((a, b) => a + b, 0) / w.length;
  });
  const low = Math.min(80, Math.floor(Math.min(...values) / 10) * 10);
  const x = (i: number) => (i / (games.length - 1)) * 100;
  const y = (v: number) => 100 - ((v - low) / (100 - low)) * 100;
  const step = 100 - low > 50 ? 20 : 10;
  const ticks: number[] = [];
  for (let t = 100; t >= low; t -= step) ticks.push(t);

  const line = svg('polyline', { points: average.map((v, i) => `${x(i)},${y(v)}`).join(' ') });
  const plot = svg('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, line);
  const cross = h('i', { class: 'cross', hidden: true });
  const tip = h('div', { class: 'tip', hidden: true });
  const area = h(
    'div',
    { class: 'plot', tabindex: 0, role: 'group', 'aria-label': 'Точность по партиям. Стрелки выбирают партию, Enter открывает.' },
    ...ticks.map((t) => h('span', { class: 'tick', style: `top:${y(t)}%` }, h('small', {}, `${t}%`))),
    plot,
    ...values.map((v, i) => h('i', { class: 'dot', style: `left:${x(i)}%;top:${y(v)}%` })),
    cross,
    tip,
  );
  let at = -1;
  const pick = (i: number) => {
    at = Math.max(0, Math.min(games.length - 1, i));
    const { review, side } = games[at];
    const date = review.game.date ? new Date(review.game.date) : undefined;
    cross.hidden = tip.hidden = false;
    cross.style.left = `${x(at)}%`;
    tip.style.left = `${x(at)}%`;
    tip.classList.toggle('left', x(at) > 50);
    tip.replaceChildren(
      h('b', {}, `${values[at].toFixed(1)}%`),
      h('span', {}, `против ${side === 'w' ? review.game.black : review.game.white}`),
      h('small', {}, `среднее за пять: ${average[at].toFixed(1)}%${date && !isNaN(+date) ? `, ${date.toLocaleDateString('ru')}` : ''}`),
    );
  };
  const hide = () => (cross.hidden = tip.hidden = true);
  const nearest = (e: MouseEvent) => {
    const r = area.getBoundingClientRect();
    return Math.round(((e.clientX - r.left) / r.width) * (games.length - 1));
  };
  area.addEventListener('pointermove', (e) => pick(nearest(e)));
  area.addEventListener('pointerleave', hide);
  area.addEventListener('blur', hide);
  area.addEventListener('focus', () => at < 0 && pick(games.length - 1));
  area.addEventListener('click', (e) => {
    pick(nearest(e));
    open(games[at].review);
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
    h('h2', {}, 'Точность по партиям'),
    h('p', { class: 'muted' }, 'Точки - партии от старых к новым, линия - среднее за последние пять.'),
    area,
  );
}
