import { t } from './i18n';
import { tally, total, type Tally } from './results';
import type { Stats } from './stats';
import type { Color, Game } from './types';
import { fold, h } from './ui';

const KINDS = ['won', 'drawn', 'lost'] as const;
const percent = (n: number) => `${n.toFixed(0)}%`;

/** Wins, draws and losses: how many, how they came about, by colour, and what they did to the rating. */
export function resultsSection(games: Game[], sideOf: (g: Game) => Color | null, flagged: Stats['flagged']): HTMLElement {
  const r = tally(games, sideOf);
  const n = total(r.all);
  if (!n) return h('section', {}, h('h2', {}, t.results.title), h('p', { class: 'muted' }, t.results.none));
  return h(
    'section',
    { class: 'results' },
    h('h2', {}, `${t.results.title}: ${t.stats.games(n)}`),
    bar(r.all),
    h(
      'div',
      { class: 'key' },
      ...KINDS.map((k) => h('div', { class: `k-${k}` }, h('i', { class: k }), h('b', {}, r.all[k]), h('span', {}, `${t.results[k]}, ${percent((r.all[k] / n) * 100)}`))),
    ),
    fold(
      'results',
      t.results.more,
      h(
      'div',
      { class: 'cols top-aligned' },
      h(
        'div',
        {},
        h('h3', {}, t.results.endings),
        h(
          'table',
          { class: 'endings' },
          h('thead', {}, h('tr', {}, h('th', {}, t.results.reason), ...KINDS.map((k) => h('th', {}, t.results[k])))),
          h(
            'tbody',
            {},
            ...r.endings.map(({ ending, tally: x }) =>
              h('tr', { 'data-ending': ending }, h('td', {}, t.results.ending[ending]), ...KINDS.map((k) => h('td', {}, x[k] || '–'))),
            ),
          ),
        ),
        flagged.notWorse ? h('p', { class: 'muted note' }, t.results.flagged(flagged.notWorse, flagged.games)) : null,
      ),
      h(
        'div',
        {},
        h('h3', {}, t.results.byColor),
        ...(['w', 'b'] as const).map((c) => {
          const x = r.byColor[c];
          return total(x)
            ? h('div', { class: 'side' }, h('b', {}, c === 'w' ? t.results.asWhite : t.results.asBlack), h('small', {}, t.stats.games(total(x))), bar(x, true), h('div', { class: 'key' }, ...KINDS.map((k) => h('div', {}, h('i', { class: k }), h('b', {}, percent((x[k] / total(x)) * 100)), h('span', {}, t.results[k])))))
            : null;
        }),
        r.ratings.length ? h('h3', {}, t.results.rating) : null,
        h(
          'div',
          { class: 'ratings' },
          ...r.ratings.flatMap(({ mode, from, to }) => [
            h('span', {}, t.modes[mode]),
            h('span', {}, `${from} → ${to}`),
            h('b', {}, to === from ? '0' : `${to > from ? '+' : '−'}${Math.abs(to - from)}`),
          ]),
        ),
      ),
      ),
    ),
  );
}

function bar(x: Tally, small = false) {
  const label = KINDS.map((k) => `${t.results[k]}: ${x[k]}`).join(', ');
  return h(
    'div',
    { class: `wdl${small ? ' small' : ''}`, role: 'img', 'aria-label': label, title: label },
    ...KINDS.map((k) => (x[k] ? h('i', { class: k, style: `flex:${x[k]}` }) : null)),
  );
}
