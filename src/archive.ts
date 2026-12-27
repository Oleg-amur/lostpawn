import { listGames, listMonths } from './sources';
import { loadArchive, saveArchive } from './store';
import type { Game } from './types';

/** Games of one chess.com player loaded so far, kept on this device. */
export type Archive = {
  nick: string;
  /** Newest first. */
  games: Game[];
  /** Month URLs not loaded yet, newest first. */
  older: string[];
  /** The latest month already loaded. */
  newest?: string;
};

export let archive: Archive | undefined;

export async function restore(nick: string): Promise<void> {
  archive = nick ? await loadArchive(nick.toLowerCase()) : undefined;
}

/** Gets new games. For a known player only the months since the last visit are requested. */
export async function refresh(name: string): Promise<void> {
  const nick = name.toLowerCase();
  if (archive?.nick !== nick) await restore(nick);
  const known = archive;
  const months = await listMonths(nick);
  const newest = known?.newest;
  // Month URLs end in YYYY/MM, so they sort as text. The last loaded month may have new games.
  const fetchNow = newest ? months.filter((m) => m >= newest) : months.slice(0, 1);
  const fresh: Game[] = [];
  for (const m of fetchNow) fresh.push(...(await listGames(m)));
  const ids = new Set(fresh.map((g) => g.id));
  archive = {
    nick,
    games: [...fresh, ...(known?.games ?? []).filter((g) => !ids.has(g.id))],
    // A copy: a month still loading for the old object must not vanish from this one.
    older: known ? [...known.older] : months.slice(1),
    newest: months[0] ?? newest,
  };
  void saveArchive(archive);
}

let loading: Promise<boolean> | undefined;

/** Loads one more month back. Returns false when there is nothing older. */
export function loadOlder(): Promise<boolean> {
  // Two screens may ask at once; both get the same month.
  return (loading ??= older().finally(() => (loading = undefined)));
}

async function older(): Promise<boolean> {
  const target = archive;
  if (!target?.older.length) return false;
  const games = await listGames(target.older[0]);
  target.older.shift();
  target.games.push(...games);
  void saveArchive(target);
  return true;
}

/** How many months between now and `since` are not loaded yet. */
export function missingMonths(since: Date | null): number {
  return (archive?.older ?? []).filter((url) => {
    const [, year, month] = /(\d{4})\/(\d{2})$/.exec(url) ?? [];
    // Date.UTC counts months from zero, so this is the first moment after that month.
    return !since || Date.UTC(Number(year), Number(month), 1) > since.getTime();
  }).length;
}

/** The `count` newest games that pass the test, loading older months as needed. */
export async function newestGames(test: (g: Game) => boolean, count: number): Promise<Game[]> {
  for (;;) {
    const found = archive?.games.filter(test) ?? [];
    if (found.length >= count || !(await loadOlder())) return found.slice(0, count);
  }
}
