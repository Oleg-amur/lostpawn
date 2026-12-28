import { t } from './i18n';
import { getItem, setItem } from './store';
import type { Cls, Score } from './types';
import { formatScore, winWhite } from './review';

type Child = Node | string | number | null | undefined | false;
type Props = Record<string, unknown>;

/** Tiny DOM builder. Text always goes in as text, so names from a PGN cannot inject markup. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false || v === null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'value') (el as HTMLInputElement).value = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

/**
 * A line of moves in one row: the first move, the one that makes the point, the rest on request.
 * `until` counts the moves up to the point, `real` marks it; every move carries `key` and its number in `data-at`.
 */
export function lineRow(sans: string[], { until, real, target }: { until: number; real: boolean; target?: object }, key: string, show: (at: number) => void) {
  const move = (i: number) => h('button', { 'data-at': `${key} ${i + 1}`, class: i > 0 && i === until - 1 && real && 'point', onclick: () => show(i + 1) }, sans[i]);
  const all = () => more.parentElement!.replaceChildren(...sans.map((_, i) => move(i)));
  const more = h('button', { class: 'rest', 'aria-label': t.game.wholeLine, title: t.game.wholeLine, onclick: all }, '…');
  // A threat is seen from the move that makes it to the answer, so nothing between them is left out.
  if (target && until <= 3) return h('span', { class: 'sans' }, ...sans.slice(0, until).map((_, i) => move(i)), sans.length > until && more);
  return h('span', { class: 'sans' }, move(0), until > 2 && more, until > 1 && move(until - 1), until <= 2 && sans.length > until && more);
}

/** On a phone the board stays at the top while the text scrolls under it. New text starts where it can be seen. */
export function uncover(text: HTMLElement) {
  const board = text.previousElementSibling;
  if (!board || getComputedStyle(board).position !== 'sticky') return;
  const hidden = board.getBoundingClientRect().bottom - text.getBoundingClientRect().top;
  if (hidden > 0) scrollBy(0, -hidden);
}

/** A section that folds away; the choice is remembered. */
export function fold(key: string, title: string, ...children: Child[]) {
  const el = h('details', { class: 'fold', open: getItem(`open:${key}`) === 'yes' }, h('summary', {}, title), ...children);
  el.addEventListener('toggle', () => setItem(`open:${key}`, el.open ? 'yes' : ''));
  return el;
}

export function svg(tag: string, attrs: Record<string, string | number>, ...children: Node[]): SVGElement {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.append(...children);
  return el;
}

const exclaim = (x: number) => `M${x} 5.500v7.600M${x} 18h.01`;
const ask = (x: number) => `M${x - 2.8} 8.800c.2-3.8 6-3.6 5.5 0-.3 1.9-2.7 2-2.7 4.500M${x} 18h.01`;

/** Every grade: its colour and its sign, drawn in a square of 24. */
export const CLS: Record<Cls, { path: string; color: string }> = {
  brilliant: { path: exclaim(8.4) + exclaim(15.6), color: '#17b3a3' },
  great: { path: exclaim(12), color: '#4f8fd9' },
  best: { path: 'M12 5.500l1.9 4.1 4.5.6-3.3 3.1.8 4.500L12 15.600l-3.9 2.2.8-4.5-3.3-3.1 4.5-.6z', color: '#62a83f' },
  excellent: { path: 'M6.5 12.500l3.7 3.7 7.3-7.7', color: '#62a83f' },
  good: { path: 'M7 12h10', color: '#7f9a78' },
  book: { path: 'M12 8c-1.8-1.5-3.8-1.8-6-1.600v9.800c2.2-.2 4.2.1 6 1.6 1.8-1.5 3.8-1.8 6-1.600V6.400c-2.2-.2-4.2.1-6 1.600zv9.6', color: '#a8835c' },
  forced: { path: 'M6.5 12h11M13 7.500l4.5 4.5-4.5 4.5', color: '#85829a' },
  inaccuracy: { path: ask(8.6) + exclaim(16.4), color: '#d9a21b' },
  mistake: { path: ask(12), color: '#ee8a35' },
  miss: { path: 'M8 8l8 8M16 8l-8 8', color: '#e2647f' },
  blunder: { path: ask(7.5) + ask(16.1), color: '#e0432e' },
};

/** A line icon in a square of 24. */
export const icon = (path: string) => svg('svg', { viewBox: '0 0 24 24', class: 'icon', 'aria-hidden': 'true' }, svg('path', { d: path }));

export const ICONS = {
  first: 'M6 5v14M18 5l-8 7 8 7',
  prev: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  last: 'M18 5v14M6 5l8 7-8 7',
  flip: 'M8 20V4M4 8l4-4 4 4M16 4v16M12 16l4 4 4-4',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  arrow: 'M4 12h15M13 6l6 6-6 6',
};

type Mood = 'glad' | 'sad' | 'calm';
const FACE: Record<Mood, string> = {
  glad: 'M41 45q7 7 14 0',
  sad: 'M42 49q6-5 12 0M35 29.500l7-3.500M61 29.500l-7-3.5',
  calm: 'M42 47h12',
};

/** The lost pawn itself explains the game. */
export const pawn = (mood: Mood) =>
  svg(
    'svg',
    { viewBox: '0 0 96 104', class: 'mascot', 'aria-hidden': 'true' },
    svg('path', { class: 'body', d: 'M48 8a27 27 0 0 1 17 48c1 14 6 24 16 31 5 4 6 9 6 15H9c0-6 1-11 6-15 10-7 15-17 16-31A27 27 0 0 1 48 8z' }),
    svg('path', { class: 'shade', d: 'M65 56c1 14 6 24 16 31 5 4 6 9 6 15H66c2-16-4-30-9-43a27 27 0 0 0 1-49 27 27 0 0 1 7 46z' }),
    svg('circle', { cx: 40, cy: 36, r: 3.6 }),
    svg('circle', { cx: 56, cy: 36, r: 3.6 }),
    svg('path', { class: 'face', d: FACE[mood] }),
  );

/** What the pawn says. */
export const says = (mood: Mood, ...words: Child[]) => h('div', { class: 'guide' }, pawn(mood), h('div', { class: 'bubble' }, ...words));

/** Classes worth a coloured mark in the move list and on the graph. */
export const LOUD: Cls[] = ['brilliant', 'great', 'inaccuracy', 'mistake', 'miss', 'blunder'];

export function badge(cls: Cls, title = true) {
  const c = CLS[cls];
  return h('span', { class: `badge ${cls}`, style: `--c:${c.color}`, title: title && t.cls[cls], 'aria-hidden': 'true' }, icon(c.path));
}

/** Badge for chessground, drawn in the top right corner of a square. */
export function boardBadge(cls: Cls): string {
  const c = CLS[cls];
  return (
    `<g transform="translate(82 18)"><circle r="23" fill="${c.color}"/>` +
    `<path transform="scale(1.750) translate(-12 -12)" d="${c.path}" fill="${cls === 'best' ? '#fff' : 'none'}" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></g>`
  );
}

export function setEvalBar(bar: HTMLElement, s: Score, flipped: boolean) {
  const white = winWhite(s);
  bar.style.setProperty('--white', `${white}%`);
  bar.classList.toggle('flipped', flipped);
  const label = bar.querySelector('span')!;
  label.textContent = formatScore(s).replace(/[+-]/, '');
  label.className = white >= 50 ? 'on-white' : 'on-black';
  bar.setAttribute('aria-label', `${t.game.evaluation} ${formatScore(s)}`);
}

let toastTimer = 0;
export function toast(text: string, ms = 3500) {
  document.querySelector('.toast')?.remove();
  const el = h('div', { class: 'toast', role: 'status' }, text);
  document.body.append(el);
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.remove(), ms);
}

export async function copy(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    // Plain http on a phone has no clipboard access: show the text to copy by hand.
    const area = h('textarea', { readonly: true, rows: 12, value: text });
    const dialog = h('dialog', {}, h('p', {}, t.game.copyManual), area, h('button', { class: 'btn', onclick: () => dialog.close() }, t.game.close));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    area.select();
  }
}

/** Unfinished sets besides the one offered first; a single one needs no unfolding. */
export const alsoOpen = (sets: { name: string; go: () => void }[]) =>
  sets.length === 1 ? h('p', { class: 'also' }, h('button', { class: 'link', onclick: sets[0].go }, `${t.home.goOn}: ${sets[0].name}`)) : sets.length ? h('details', { class: 'also' }, h('summary', {}, t.home.others(sets.length)), ...sets.map(({ name, go }) => h('button', { class: 'link', onclick: go }, name))) : '';
