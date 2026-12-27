import { archive, loadOlder, refresh } from './archive';
import { modeFilter, savedMode } from './filter';
import { readBackup, writeBackup } from './backup';
import { formatDate, t } from './i18n';
import type { View } from './main';
import { formatTimeControl, modeOf, openInput } from './sources';
import { sideOf } from './stats';
import { getItem, setItem } from './store';
import type { Game, Review } from './types';
import { badge, h, toast } from './ui';

const PAGE = 50;

export function homeView(reviews: Map<string, Review>, open: (g: Game) => void, add: (reviews: Review[]) => void): View {
  const nick = h('input', {
    id: 'nick',
    value: getItem('nick'),
    placeholder: t.home.nick,
    autocomplete: 'off',
    autocapitalize: 'none',
    spellcheck: 'false',
  });
  const load = h('button', { class: 'btn primary' }, archive ? t.home.refresh : t.home.show);
  nick.addEventListener('input', () => {
    load.textContent = nick.value.trim().toLowerCase() === archive?.nick ? t.home.refresh : t.home.show;
  });
  const filter = h('div');
  const list = h('div', { class: 'games' });
  const status = h('p', { class: 'muted', role: 'status' });
  const more = h('button', { class: 'btn', hidden: true, onclick: () => void showMore() }, t.home.more);
  let shown = PAGE;
  let alive = true;

  const input = h('textarea', { id: 'pgn', rows: 4, placeholder: t.home.pasteHint, spellcheck: 'false' });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void openPasted();
  });
  const inputStatus = h('p', { class: 'error', role: 'alert' });
  const openBtn = h('button', { class: 'btn', onclick: () => void openPasted() }, t.home.review);

  const message = (e: unknown) => (e instanceof Error ? e.message : t.errors.generic);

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
    status.textContent = all.length && !games.length ? t.home.emptyMode : '';
  }

  function row(g: Game) {
    const mine = archive?.nick ?? getItem('nick').toLowerCase();
    const black = g.black.toLowerCase() === mine;
    const isMine = black || g.white.toLowerCase() === mine;
    const won = g.result === (black ? '0-1' : '1-0');
    const outcome = g.result === '½-½' ? 'draw' : !isMine || g.result === '*' ? 'none' : won ? 'win' : 'loss';
    const label = { draw: t.home.draw, none: g.result, win: t.home.win, loss: t.home.loss }[outcome];
    const r = reviews.get(g.id);
    const mySide = r && (sideOf(r, mine) ?? r.side);
    const brilliant = r?.moves.some((m) => m.color === mySide && m.cls === 'brilliant');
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
        [formatTimeControl(g.timeControl), formatDate(g.date, { day: 'numeric', month: 'short' })].filter(Boolean).join(' · '),
      ),
      h('span', { class: 'acc' }, brilliant ? badge('brilliant') : null, r ? `${r.accuracy[mySide!].toFixed(0)}%` : t.home.review),
    );
  }

  async function showMore() {
    shown += PAGE;
    draw();
    // Everything on hand is visible: fetch the month before.
    if (list.childElementCount < shown && archive?.older.length) {
      more.disabled = true;
      more.textContent = t.home.moreLoading;
      try {
        await loadOlder();
        draw();
      } catch (e) {
        status.textContent = message(e);
      }
      more.disabled = false;
      more.textContent = t.home.more;
    }
  }

  async function search() {
    const name = nick.value.trim();
    if (!name) return nick.focus();
    load.disabled = true;
    status.textContent = t.home.loading;
    let error = '';
    try {
      if (!(await refresh(name))) return;
      setItem('nick', name);
      load.textContent = t.home.refresh;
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
      const game = await openInput(input.value, nick.value.trim());
      // The user may have gone elsewhere while the link was loading.
      if (alive) open(game);
    } catch (e) {
      inputStatus.textContent = message(e);
    } finally {
      openBtn.disabled = false;
    }
  }

  function saveBackup() {
    const url = URL.createObjectURL(new Blob([writeBackup(reviews.values())], { type: 'application/json' }));
    h('a', { href: url, download: `lostpawn-${new Date().toISOString().slice(0, 10)}.json` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: () => void loadBackup() });
  async function loadBackup() {
    const picked = file.files?.[0];
    if (!picked) return;
    try {
      const found = readBackup(await picked.text());
      add(found);
      toast(t.backup.done(found.length));
      draw();
    } catch {
      toast(t.backup.bad);
    }
    file.value = '';
  }

  draw();
  return {
    refresh: draw,
    destroy: () => (alive = false),
    el: h(
      'section',
      { class: 'home' },
      h('h1', {}, t.home.title),
      h(
        'form',
        {
          class: 'search',
          onsubmit: (e: Event) => {
            e.preventDefault();
            void search();
          },
        },
        h('label', { for: 'nick', class: 'sr' }, t.home.nick),
        nick,
        load,
      ),
      h(
        'details',
        { class: 'paste' },
        h('summary', {}, t.home.paste),
        h('label', { for: 'pgn', class: 'sr' }, t.home.pasteLabel),
        input,
        inputStatus,
        openBtn,
      ),
      filter,
      list,
      status,
      more,
      h(
        'details',
        { class: 'paste' },
        h('summary', {}, t.backup.title),
        h('p', { class: 'muted' }, t.backup.text),
        h(
          'div',
          { class: 'row' },
          h('button', { class: 'btn', onclick: saveBackup }, t.backup.save),
          h('button', { class: 'btn', onclick: () => file.click() }, t.backup.load),
        ),
        file,
      ),
    ),
  };
}
