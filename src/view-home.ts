import { archive, loadOlder, refresh } from './archive';
import { modeFilter, savedMode } from './filter';
import type { View } from './main';
import { formatTimeControl, modeOf, openInput } from './sources';
import { sideOf } from './stats';
import { getItem, setItem } from './store';
import type { Game, Review } from './types';
import { badge, h } from './ui';

const PAGE = 50;

export function homeView(reviews: Map<string, Review>, open: (g: Game) => void): View {
  const nick = h('input', {
    id: 'nick',
    value: getItem('nick'),
    placeholder: 'Ник на chess.com',
    autocomplete: 'off',
    autocapitalize: 'none',
    spellcheck: 'false',
  });
  const load = h('button', { class: 'btn primary' }, archive ? 'Обновить' : 'Показать партии');
  nick.addEventListener('input', () => {
    load.textContent = nick.value.trim().toLowerCase() === archive?.nick ? 'Обновить' : 'Показать партии';
  });
  const filter = h('div');
  const list = h('div', { class: 'games' });
  const status = h('p', { class: 'muted', role: 'status' });
  const more = h('button', { class: 'btn', hidden: true, onclick: () => void showMore() }, 'Показать ещё');
  let shown = PAGE;

  const input = h('textarea', { id: 'pgn', rows: 4, placeholder: '1. e4 e5 2. Nf3 …  или  https://www.chess.com/game/live/…', spellcheck: 'false' });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void openPasted();
  });
  const inputStatus = h('p', { class: 'error', role: 'alert' });
  const openBtn = h('button', { class: 'btn', onclick: () => void openPasted() }, 'Разобрать');

  const message = (e: unknown) => (e instanceof Error ? e.message : 'Что-то пошло не так.');

  /** Loaded games plus reviewed ones that came from elsewhere, such as a pasted PGN. */
  function allGames(): Game[] {
    const loaded = archive?.games ?? [];
    const ids = new Set(loaded.map((g) => g.id));
    const extra = [...reviews.values()].map((r) => r.game).filter((g) => !ids.has(g.id));
    return [...loaded, ...extra].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  }

  function draw() {
    const all = allGames();
    const mode = savedMode();
    const games = mode ? all.filter((g) => modeOf(g.timeControl) === mode) : all;
    filter.replaceChildren(
      ...(all.length
        ? [
            modeFilter(all.map((g) => modeOf(g.timeControl)), () => {
              shown = PAGE;
              draw();
            }),
          ]
        : []),
    );
    list.replaceChildren(...games.slice(0, shown).map(row));
    more.hidden = games.length <= shown && !archive?.older.length;
    status.textContent = all.length && !games.length ? 'В этом режиме партий пока не видно. Попробуй показать ещё.' : '';
  }

  function row(g: Game) {
    const mine = archive?.nick ?? getItem('nick').toLowerCase();
    const black = g.black.toLowerCase() === mine;
    const isMine = black || g.white.toLowerCase() === mine;
    const won = g.result === (black ? '0-1' : '1-0');
    const outcome = g.result === '½-½' ? 'draw' : !isMine ? 'none' : won ? 'win' : 'loss';
    const label = { draw: 'Ничья', none: g.result, win: 'Победа', loss: 'Поражение' }[outcome];
    const r = reviews.get(g.id);
    const mySide = r && (sideOf(r, mine) ?? r.side);
    const brilliant = r?.moves.some((m) => m.color === mySide && m.cls === 'brilliant');
    const date = g.date ? new Date(g.date) : undefined;
    const side = (name: string, elo: number | undefined, color: string) =>
      h('span', { class: 'player' }, h('i', { class: `disc ${color}` }), h('b', {}, name), elo ? h('small', {}, elo) : null);
    return h(
      'button',
      { class: `game ${outcome}`, onclick: () => open(g) },
      h('span', { class: 'players' }, side(g.white, g.whiteElo, 'w'), side(g.black, g.blackElo, 'b')),
      h('span', { class: 'outcome' }, label),
      h(
        'span',
        { class: 'meta' },
        [formatTimeControl(g.timeControl), date && !isNaN(+date) ? date.toLocaleDateString('ru', { day: 'numeric', month: 'short' }) : '']
          .filter(Boolean)
          .join(' · '),
      ),
      h('span', { class: 'acc' }, brilliant ? badge('brilliant') : null, r ? `${r.accuracy[mySide!].toFixed(0)}%` : 'Разобрать'),
    );
  }

  async function showMore() {
    shown += PAGE;
    draw();
    // Everything on hand is visible: fetch the month before.
    if (list.childElementCount < shown && archive?.older.length) {
      more.disabled = true;
      more.textContent = 'Загружаю…';
      try {
        await loadOlder();
        draw();
      } catch (e) {
        status.textContent = message(e);
      }
      more.disabled = false;
      more.textContent = 'Показать ещё';
    }
  }

  async function search() {
    const name = nick.value.trim();
    if (!name) return nick.focus();
    load.disabled = true;
    status.textContent = 'Загружаю партии…';
    let error = '';
    try {
      await refresh(name);
      setItem('nick', name);
      load.textContent = 'Обновить';
    } catch (e) {
      error = message(e);
    }
    load.disabled = false;
    draw();
    if (error) status.textContent = error;
  }

  async function openPasted() {
    openBtn.disabled = true;
    inputStatus.textContent = '';
    try {
      open(await openInput(input.value, nick.value.trim()));
    } catch (e) {
      inputStatus.textContent = message(e);
    } finally {
      openBtn.disabled = false;
    }
  }

  draw();
  return {
    refresh: draw,
    el: h(
      'section',
      { class: 'home' },
      h('h1', {}, 'Найди, где ты зевнул'),
      h(
        'form',
        {
          class: 'search',
          onsubmit: (e: Event) => {
            e.preventDefault();
            void search();
          },
        },
        h('label', { for: 'nick', class: 'sr' }, 'Ник на chess.com'),
        nick,
        load,
      ),
      h(
        'details',
        { class: 'paste' },
        h('summary', {}, 'Вставить ссылку или PGN'),
        h('label', { for: 'pgn', class: 'sr' }, 'Ссылка или PGN'),
        input,
        inputStatus,
        openBtn,
      ),
      filter,
      list,
      status,
      more,
    ),
  };
}
