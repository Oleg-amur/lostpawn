import { t } from './i18n';
import { PERIODS, type Period } from './results';
import { MODES, type Mode } from './sources';
import { getItem, setItem } from './store';
import { h } from './ui';

export type ModeFilter = Mode | '';

export const savedMode = (): ModeFilter => {
  const m = getItem('mode') as Mode;
  return MODES.includes(m) ? m : '';
};

export const savedPeriod = (): Period => {
  const p = getItem('period') as Period;
  return p in PERIODS ? p : 'quarter';
};

export function periodFilter(changed: () => void) {
  const select = h(
    'select',
    { 'aria-label': t.stats.period.label },
    ...(Object.keys(PERIODS) as Period[]).map((p) => h('option', { value: p }, t.stats.period[p])),
  );
  select.value = savedPeriod();
  select.addEventListener('change', () => {
    setItem('period', select.value);
    changed();
  });
  return select;
}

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
    // Modes without games are left out, unless one of them is the current choice.
    ...MODES.map((m) => [m, modes.filter((x) => x === m).length] as const)
      .filter(([m, n]) => n || m === current)
      .map(([m, n]) => option(m, t.modes[m], n)),
  );
}
