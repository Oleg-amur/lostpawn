import { t } from './i18n';
import { MODES, type Mode } from './sources';
import { getItem, setItem } from './store';
import { h } from './ui';

export type ModeFilter = Mode | '';

export const savedMode = (): ModeFilter => {
  const m = getItem('mode') as Mode;
  return MODES.includes(m) ? m : '';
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
    { class: 'filter', role: 'group', 'aria-label': t.modeFilter },
    option('', t.modes.all, modes.length),
    ...MODES.map((m) => option(m, t.modes[m], modes.filter((x) => x === m).length)),
  );
}
