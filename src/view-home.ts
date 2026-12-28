import { Chess } from 'chess.js';
import { archive, loadOlder, refresh } from './archive';
import { modeFilter, savedMode } from './filter';
import { readBackup, writeBackup } from './backup';
import { formatDate, t } from './i18n';
import type { View } from './main';
import { asSaved, gameUrl, formatTimeControl, modeOf, openInput } from './sources';
import { playerSide } from './results';
import { sideOf } from './stats';
import { saveSets, setsSaved } from './sets';
import { getItem, refused, saveReview, setItem } from './store';
import type { Color, Game, Review } from './types';
import { Board } from './board';
import { progressSaved, saveProgress, streak } from './progress';
import { alsoOpen, badge, h, says, toast } from './ui';
import { describe } from './unite';

const PAGE = 50;

type Actions = {
  /** `played` is the side the user named, or null for a game of other people. */
  open: (g: Game, played?: Color | null) => void;
  /** Takes reviews from a backup and returns how many are new here. */
  add: (reviews: Review[]) => Promise<number>;
  example: () => void;
  train: () => void;
  /** The next training session and, when nothing waits today, the day the next puzzle returns. */
  plan: () => { due: number; fresh: number; next?: number; /** Where an unfinished set stopped. */ open?: string; /** The set of the day is finished. */ done: boolean; /** The other unfinished ones. */ others: { name: string; go: () => void }[] };
};

/** A position from the example game where both players missed a free queen. */
const TEASER = { fen: 'r3kb1r/p1p2ppp/1pn1b3/4p1NQ/2P1q3/8/PP1P1PPP/RNB2RK1 w kq - 1 10', last: 'd5e4', best: 'g5e4' } as const;

/** How many rows of the list are shown: kept while the user looks at a game. */
let shown = PAGE;

/** What was pasted, kept until its review is there: cancelling or a failure must not lose it. */
let draft = { text: '', id: '' };

export function homeView(reviews: Map<string, Review>, { open, add, example, train, plan }: Actions): View {
  if (reviews.has(draft.id)) draft = { text: '', id: '' };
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
  /** What is not saved yet and what to train today. */
  const top = h('div', { role: 'status' });
  const list = h('div', { class: 'games' });
  /** How the search goes, right under its field. */
  const status = h('p', { class: 'found', role: 'status' });
  /** What the list has to say. */
  const note = h('p', { class: 'muted', role: 'status' });
  const more = h('button', { class: 'btn', hidden: true, onclick: () => void showMore() }, t.home.more);
  let alive = true;

  const input = h('textarea', { id: 'pgn', rows: 4, placeholder: t.home.pasteHint, spellcheck: 'false', value: draft.text });
  input.addEventListener('input', () => {
    draft = { text: input.value, id: '' };
    who.replaceChildren();
  });
  /** Asks which side the user played when the names do not say it. */
  const who = h('div', { class: 'who' });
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

  /** Nothing to list yet: the first visit, or a player without games. */
  const isEmpty = () => !reviews.size && !archive?.games.length && !archive?.older.length;

  function draw() {
    if (first && !isEmpty()) layout();
    describe(reviews);
    top.replaceChildren(unsavedNote(), todayCard());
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
    note.textContent = first && archive ? t.home.noGames(archive.nick) : all.length && !games.length ? t.home.emptyMode : '';
  }

  function row(g: Game) {
    const mine = archive?.nick ?? getItem('nick').toLowerCase();
    const r = reviews.get(g.id);
    const played = r ? sideOf(r, mine) : playerSide(g, mine);
    const black = played === 'b';
    const isMine = played !== null;
    const won = g.result === (black ? '0-1' : '1-0');
    const outcome = g.result === '½-½' ? 'draw' : !isMine || g.result === '*' ? 'none' : won ? 'win' : 'loss';
    const label = { draw: t.home.draw, none: g.result, win: t.home.win, loss: t.home.loss }[outcome];
    const mySide = r && (played ?? r.side);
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
        note.textContent = message(e);
      }
      more.disabled = false;
      more.textContent = t.home.more;
    }
  }

  async function search() {
    const name = nick.value.trim();
    if (!name) return nick.focus();
    load.disabled = true;
    status.classList.remove('error');
    status.textContent = t.home.loading;
    let error = '';
    try {
      if (!(await refresh(name))) return;
      shown = PAGE;
      setItem('nick', name);
      load.textContent = t.home.refresh;
    } catch (e) {
      error = message(e);
    }
    load.disabled = false;
    draw();
    status.classList.toggle('error', !!error);
    status.textContent = error;
  }

  async function openPasted() {
    openBtn.disabled = true;
    inputStatus.textContent = '';
    try {
      // What is on this device needs neither the network nor a username.
      const url = gameUrl(input.value.trim());
      const here = url && allGames().find((g) => g.id === url);
      const game = here || asSaved(await openInput(input.value, nick.value.trim()), allGames());
      // The user may have gone elsewhere while the link was loading.
      if (!alive) return;
      draft.id = game.id;
      const known = playerSide(game, nick.value.trim().toLowerCase());
      if (known || reviews.has(game.id)) return open(game, known ?? undefined);
      const side = (label: string, played: Color | null) => h('button', { class: 'btn', onclick: () => open(game, played) }, label);
      who.replaceChildren(
        h('p', {}, t.home.who),
        h('div', { class: 'row' }, side(`${game.white} (${t.players.white})`, 'w'), side(`${game.black} (${t.players.black})`, 'b'), side(t.home.nobody, null)),
      );
      who.querySelector('button')!.focus();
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
      const added = await add(readBackup(await picked.text()));
      nick.value ||= getItem('nick');
      draw();
      toast(t.backup.done(added));
    } catch {
      toast(t.backup.bad);
    }
    file.value = '';
  }

  const search_ = h(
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
  );
  const paste = h(
    'details',
    { class: 'paste', open: !!draft.text },
    h('summary', {}, t.home.paste),
    h('label', { for: 'pgn', class: 'sr' }, t.home.pasteLabel),
    input,
    inputStatus,
    openBtn,
    who,
  );
  const backup = h(
    'details',
    { class: 'paste' },
    h('summary', {}, t.backup.title),
    h('p', { class: 'muted' }, t.backup.text),
    h('div', { class: 'row' }, h('button', { class: 'btn', onclick: saveBackup }, t.backup.save), h('button', { class: 'btn', onclick: () => file.click() }, t.backup.load)),
    file,
  );

  /** The first visit: what this is, one field, and an example for those who only want to look. */
  let board: Board | undefined;
  function welcome() {
    const task = h('p', { role: 'status' }, t.home.puzzle);
    const answer = h('div', { class: 'teaser' }, says('calm', task));
    board = new Board('w', (uci) => {
      const chess = new Chess(TEASER.fen);
      const { san } = chess.move(uci);
      const right = uci === TEASER.best;
      board!.show({ fen: chess.fen(), last: uci, cls: right ? 'best' : 'miss', locked: true });
      task.textContent = right ? t.home.puzzleRight : t.home.puzzleWrong(san);
      if (right) answer.append(h('button', { class: 'btn primary', onclick: example }, t.home.puzzleOpen));
      else setTimeout(() => board?.show(TEASER), 900);
    });
    board.show(TEASER);
    return h(
      'div',
      { class: 'welcome' },
      h(
        'div',
        {},
        h('h1', {}, t.home.welcome),
        h('p', { class: 'lead' }, t.home.lead),
        search_,
        status,
        note,
        h('div', { class: 'row other' }, h('button', { class: 'btn', onclick: example }, t.home.example), paste),
      ),
      h('figure', {}, board.el, h('figcaption', {}, answer)),
      h('ol', { class: 'steps' }, ...t.home.steps.map(([title, text]) => h('li', {}, h('b', {}, title), h('span', { class: 'muted' }, text)))),
    );
  }

  /** Stays until the browser has everything, so that leaving the page does not hide a loss. */
  function unsavedNote() {
    const saved = progressSaved() && setsSaved();
    if (!refused.size && saved) return '';
    const again = async () => {
      saveProgress();
      saveSets();
      await Promise.all([...refused.values()].map(saveReview));
      draw();
      if (!refused.size && progressSaved() && setsSaved()) toast(t.backup.saved);
    };
    return h('div', { class: 'today unsaved' }, h('p', { class: 'error' }, t.backup.refused(refused.size, saved)), h('div', { class: 'row' }, h('button', { class: 'btn', onclick: again }, t.backup.again), h('button', { class: 'btn', onclick: saveBackup }, t.backup.save)));
  }

  /** What to do today; nothing to show until there are own mistakes. */
  function todayCard() {
    const days = streak();
    const { due, fresh, next, open: step, done, others } = plan();
    if (step) {
      return h(
        'div',
        { class: 'today' },
        h(
          'div',
          {},
          h('b', {}, t.home.unfinished),
          h('span', { class: 'muted' }, step),
          alsoOpen(others),
        ),
        h('button', { class: 'btn primary', onclick: train }, t.home.goOn),
      );
    }
    const count = due + fresh;
    if (!count && next === undefined) return '';
    if (!count) {
      const date = formatDate(new Date(next! * 86_400_000).toISOString(), { day: 'numeric', month: 'long', timeZone: 'UTC' });
      if (!done) return h('p', { class: 'today muted' }, [t.train.comeBack(date), days > 1 && t.train.streak(days)].filter(Boolean).join(' '));
    }
    if (done) {
      const date = next === undefined ? '' : t.train.nextReturn(formatDate(new Date(next * 86_400_000).toISOString(), { day: 'numeric', month: 'long', timeZone: 'UTC' }));
      return h(
        'div',
        { class: 'today done' },
        h('div', {}, h('b', {}, t.home.done), h('span', { class: 'muted' }, [date, days > 1 && `${t.train.streak(days)}.`].filter(Boolean).join(' ')), alsoOpen(others)),
        count ? h('button', { class: 'btn', onclick: train }, t.home.more5) : '',
      );
    }
    return h(
      'div',
      { class: 'today' },
      h('div', {}, h('b', {}, t.home.today(count)), h('span', { class: 'muted' }, [due ? t.home.todayMix(due, fresh) : t.home.todayNote, days > 1 && `${t.train.streak(days)}.`].filter(Boolean).join(' ')), alsoOpen(others)),
      h('button', { class: 'btn primary', onclick: train }, t.home.trainNow),
    );
  }

  const el = h('section', { class: 'home' });
  let first = false;
  function layout() {
    first = isEmpty();
    board?.destroy();
    board = undefined;
    el.classList.toggle('first', first);
    if (first) el.replaceChildren(welcome(), backup);
    else el.replaceChildren(h('h1', {}, t.home.title), search_, status, paste, top, filter, list, note, more, backup);
  }

  layout();
  draw();
  return {
    refresh: draw,
    destroy: () => {
      alive = false;
      board?.destroy();
    },
    el,
  };
}
