import { MODES, type Mode } from './sources';
import { getItem, setItem } from './store';
import { h } from './ui';

export type ModeFilter = Mode | '';

export const savedMode = (): ModeFilter => {
  const m = getItem('mode');
  return m in MODES ? (m as Mode) : '';
};

/** One row of modes with counts. The choice is shared by the game list and the statistics. */
export function modeFilter(modes: (Mode | undefined)[], changed: () => void) {
  const current = savedMode();
  const option = (value: ModeFilter, label: string, count: number) =>
    h(
      'button',
      {
        'aria-pressed': String(value === current),
        onclick: () => {
          setItem('mode', value);
          changed();
        },
      },
      label,
      h('small', {}, count),
    );
  return h(
    'div',
    { class: 'filter', role: 'group', 'aria-label': 'Режим игры' },
    option('', 'Все', modes.length),
    ...(Object.keys(MODES) as Mode[]).map((m) => option(m, MODES[m], modes.filter((x) => x === m).length)),
  );
}
