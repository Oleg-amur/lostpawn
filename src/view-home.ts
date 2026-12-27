import type { View } from './main';
import { formatTimeControl, listGames, listMonths, openInput } from './sources';
import { getItem, setItem } from './store';
import type { Game, Review } from './types';
import { h } from './ui';

// Survives switching tabs, so coming back does not hit chess.com again.
let cache: { nick: string; months: string[]; games: Game[] } | undefined;

export function homeView(reviews: Map<string, Review>, open: (g: Game) => void): View {
  const nick = h('input', {
    id: 'nick',
    value: getItem('nick'),
    placeholder: 'Ник на chess.com',
    autocomplete: 'off',
    autocapitalize: 'none',
    spellcheck: 'false',
  });
  const load = h('button', { class: 'btn primary' }, 'Показать партии');
  const list = h('div', { class: 'games' });
  const status = h('p', { class: 'muted', role: 'status' });
  const more = h('button', { class: 'btn', hidden: true, onclick: () => void nextMonth() }, 'Более ранние');

  const input = h('textarea', { id: 'pgn', rows: 4, placeholder: '1. e4 e5 2. Nf3 …  или  https://www.chess.com/game/live/…', spellcheck: 'false' });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void openPasted();
  });
  const inputStatus = h('p', { class: 'error', role: 'alert' });
  const openBtn = h('button', { class: 'btn', onclick: () => void openPasted() }, 'Разобрать');

  const message = (e: unknown) => (e instanceof Error ? e.message : 'Что-то пошло не так.');

  function draw() {
    const mine = cache?.nick.toLowerCase() ?? getItem('nick').toLowerCase();
    const games = cache?.games ?? [...reviews.values()].sort((a, b) => b.savedAt - a.savedAt).map((r) => r.game);
    list.replaceChildren(...games.map((g) => row(g, mine)));
    more.hidden = !cache?.months.length;
    if (cache && !games.length) status.textContent = 'Обычных партий пока не видно. Попробуй более ранние.';
    else status.textContent = !cache && games.length ? 'Уже разобранные на этом устройстве:' : '';
  }

  function row(g: Game, mine: string) {
    const black = g.black.toLowerCase() === mine;
    const isMine = black || g.white.toLowerCase() === mine;
    const won = g.result === (black ? '0-1' : '1-0');
    const outcome = g.result === '½-½' ? 'draw' : !isMine ? 'none' : won ? 'win' : 'loss';
    const label = { draw: 'Ничья', none: g.result, win: 'Победа', loss: 'Поражение' }[outcome];
    const r = reviews.get(g.id);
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
      h('span', { class: 'acc' }, r ? `${r.accuracy[r.side].toFixed(0)}%` : 'Разобрать'),
    );
  }

  async function nextMonth() {
    if (!cache) return;
    const target = cache;
    more.disabled = true;
    more.textContent = 'Загружаю…';
    try {
      const month = target.months[0];
      const games = month ? await listGames(month) : [];
      target.months.shift();
      target.games.push(...games);
      if (cache === target) draw();
    } catch (e) {
      status.textContent = message(e);
    } finally {
      more.disabled = false;
      more.textContent = 'Более ранние';
    }
  }

  async function search() {
    const name = nick.value.trim();
    if (!name) return nick.focus();
    setItem('nick', name);
    load.disabled = true;
    status.textContent = 'Загружаю партии…';
    try {
      cache = { nick: name, months: await listMonths(name), games: [] };
      list.replaceChildren();
      await nextMonth();
    } catch (e) {
      cache = undefined;
      draw();
      status.textContent = message(e);
    } finally {
      load.disabled = false;
    }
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
      status,
      list,
      more,
    ),
  };
}
