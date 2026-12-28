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

export const CLS: Record<Cls, { mark: string; color: string }> = {
  brilliant: { mark: '!!', color: '#1fb8a6' },
  great: { mark: '!', color: '#5a93d6' },
  best: { mark: '★', color: '#6fae4a' },
  excellent: { mark: '✓', color: '#7fae62' },
  good: { mark: '✓', color: '#8a9f86' },
  book: { mark: '≡', color: '#a98a68' },
  forced: { mark: '→', color: '#84908b' },
  inaccuracy: { mark: '?!', color: '#e3b341' },
  mistake: { mark: '?', color: '#e98a3a' },
  miss: { mark: '✕', color: '#e0708a' },
  blunder: { mark: '??', color: '#e5533d' },
};

/** Classes worth a coloured mark in the move list and on the graph. */
export const LOUD: Cls[] = ['brilliant', 'great', 'inaccuracy', 'mistake', 'miss', 'blunder'];

export function badge(cls: Cls, title = true) {
  const c = CLS[cls];
  return h('span', { class: 'badge', style: `--c:${c.color}`, title: title && t.cls[cls], 'aria-hidden': 'true' }, c.mark);
}

/** Badge for chessground, drawn in the top right corner of a square. */
export function boardBadge(cls: Cls): string {
  const c = CLS[cls];
  return (
    `<g transform="translate(80 20)"><circle r="21" fill="${c.color}" stroke="#fff" stroke-width="3"/>` +
    `<text y="9" font-size="25" font-weight="800" text-anchor="middle" fill="#fff" ` +
    `font-family="'Golos Text Variable',sans-serif">${c.mark}</text></g>`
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
