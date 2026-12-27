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

export function svg(tag: string, attrs: Record<string, string | number>, ...children: Node[]): SVGElement {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.append(...children);
  return el;
}

export const CLS: Record<Cls, { name: string; mark: string; color: string }> = {
  brilliant: { name: 'Блестящий', mark: '!!', color: '#1fb8a6' },
  great: { name: 'Сильный', mark: '!', color: '#5a93d6' },
  best: { name: 'Лучший', mark: '★', color: '#6fae4a' },
  excellent: { name: 'Отличный', mark: '✓', color: '#7fae62' },
  good: { name: 'Хороший', mark: '✓', color: '#8a9f86' },
  book: { name: 'Теория', mark: '≡', color: '#a98a68' },
  forced: { name: 'Вынужденный', mark: '→', color: '#84908b' },
  inaccuracy: { name: 'Неточность', mark: '?!', color: '#e3b341' },
  mistake: { name: 'Ошибка', mark: '?', color: '#e98a3a' },
  miss: { name: 'Упущено', mark: '✕', color: '#e0708a' },
  blunder: { name: 'Зевок', mark: '??', color: '#e5533d' },
};

/** Classes worth a coloured mark in the move list and on the graph. */
export const LOUD: Cls[] = ['brilliant', 'great', 'inaccuracy', 'mistake', 'miss', 'blunder'];

export function badge(cls: Cls, title = true) {
  const c = CLS[cls];
  return h('span', { class: 'badge', style: `--c:${c.color}`, title: title && c.name, 'aria-hidden': 'true' }, c.mark);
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
  bar.setAttribute('aria-label', `Оценка ${formatScore(s)}`);
}

let toastTimer = 0;
export function toast(text: string) {
  document.querySelector('.toast')?.remove();
  const el = h('div', { class: 'toast', role: 'status' }, text);
  document.body.append(el);
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.remove(), 3500);
}

export async function copy(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    // Plain http on a phone has no clipboard access: show the text to copy by hand.
    const area = h('textarea', { readonly: true, rows: 12, value: text });
    const dialog = h('dialog', {}, h('p', {}, 'Скопируй текст:'), area, h('button', { class: 'btn', onclick: () => dialog.close() }, 'Закрыть'));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    area.select();
  }
}
