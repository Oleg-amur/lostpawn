import { Chess } from 'chess.js';
import { t } from './i18n';
import type { Game, Review } from './types';

const API = 'https://api.chess.com/pub/player/';

type ApiSide = { username: string; rating: number; result: string };
type ApiGame = {
  url: string;
  pgn?: string;
  end_time: number;
  time_control: string;
  rules: string;
  white: ApiSide;
  black: ApiSide;
};

async function getJson<T>(url: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url);
  } catch {
    throw new Error(t.errors.offline);
  }
  if (res.status === 404) throw new Error(t.errors.noUser);
  if (res.status === 429) throw new Error(t.errors.busy);
  if (!res.ok) throw new Error(t.errors.status(res.status));
  return res.json();
}

/** Month URLs, newest first. */
export async function listMonths(user: string): Promise<string[]> {
  const { archives } = await getJson<{ archives: string[] }>(
    `${API}${encodeURIComponent(user.toLowerCase())}/games/archives`,
  );
  return archives.filter((u) => u.startsWith(API)).reverse();
}

export function fromApi(g: ApiGame): Game {
  const result = g.white.result === 'win' ? '1-0' : g.black.result === 'win' ? '0-1' : '½-½';
  return {
    id: g.url,
    url: g.url,
    white: g.white.username,
    black: g.black.username,
    whiteElo: g.white.rating,
    blackElo: g.black.rating,
    result,
    date: new Date(g.end_time * 1000).toISOString(),
    timeControl: g.time_control,
    // The winner's own result is just "win"; the other side says why.
    ending: g.white.result === 'win' ? g.black.result : g.white.result,
    pgn: g.pgn ?? '',
  };
}

/** Standard-chess games of one month, newest first. */
export async function listGames(monthUrl: string): Promise<Game[]> {
  const { games } = await getJson<{ games: ApiGame[] }>(monthUrl);
  return games
    .filter((g) => g.rules === 'chess' && g.pgn)
    .sort((a, b) => b.end_time - a.end_time)
    .map(fromApi);
}

export function fromPgn(pgn: string): Game {
  const chess = new Chess();
  try {
    chess.loadPgn(pgn);
  } catch {
    throw new Error(t.errors.badPgn);
  }
  if (!chess.history().length) throw new Error(t.errors.noMoves);
  const h = chess.getHeaders();
  const known = (v?: string) => (v && !/^\?/.test(v) ? v : undefined);
  const elo = (v?: string) => Number(v) || undefined;
  const link = known(h.Link) ?? known(h.Site);
  // Only the address of one game will do: a tournament or study page would be shared by many.
  const url = link && gameUrl(link);
  const start = h.FEN ? `:${h.FEN}` : '';
  const result = (h.Result ?? '*').replace('1/2-1/2', '½-½');
  const date = known(h.UTCDate ?? h.Date)?.replaceAll('.', '-');
  const at = time({ pgn } as Game);
  return {
    // The same moves can be played twice: the day, the time and the result tell such games apart.
    id: url ?? `pgn:${chess.history().join(' ')}:${h.White}:${h.Black}${start} @${date ?? ''}${at ? `T${at}` : ''} ${result}`,
    url,
    white: known(h.White) ?? t.players.white,
    black: known(h.Black) ?? t.players.black,
    whiteElo: elo(h.WhiteElo),
    blackElo: elo(h.BlackElo),
    result,
    date,
    timeControl: known(h.TimeControl),
    pgn,
  };
}

/** One address for a game, the one the chess.com list uses, whichever of its pages a link leads to. */
export function gameUrl(link: string): string | undefined {
  // Lichess ids are random letters and digits; an all-lowercase word such as /analysis is a page.
  const lichess = /^https:\/\/(?:www\.)?lichess\.org\/(?=[a-z]*[A-Z0-9])([A-Za-z0-9]{8})(?:[A-Za-z0-9]{4})?(?:[/#?]|$)/.exec(link);
  if (lichess) return `https://lichess.org/${lichess[1]}`;
  const chesscom = /^https:\/\/(?:www\.)?chess\.com\/([^?#]*\bgame\/(?:[^?#]*\/)?)(\d{6,})/.exec(link);
  return chesscom ? `https://www.chess.com/game/${chesscom[1].includes('daily') ? 'daily' : 'live'}/${chesscom[2]}` : undefined;
}

/** What names a pasted game without an address, apart from its day, time and result. */
const moves = (id: string) => id.replace(/ @\S* \S+$/, '');
const time = (g: Game) => /\[UTCTime "([\d:]+)"\]/.exec(g.pgn)?.[1];

/** The same game as it was saved before, perhaps under another address or an older kind of name. */
export function asSaved(game: Game, saved: Iterable<Review>): Game {
  const games = [...saved].map((r) => r.game);
  const same = (g: Game) =>
    game.id.startsWith('pgn:')
      ? moves(g.id) === moves(game.id) && g.date === game.date && g.result === game.result && time(g) === time(game)
      : gameUrl(g.id) === game.id;
  return games.find((g) => g.id === game.id) ?? games.find(same) ?? game;
}

/** Accepts a PGN, a lichess link, or a chess.com link (looked up in the player's recent months). */
export async function openInput(input: string, user: string): Promise<Game> {
  const text = input.trim();
  if (!text) throw new Error(t.errors.emptyInput);
  if (!/^https?:\/\/\S+$/.test(text)) return fromPgn(text);

  const lichess = /lichess\.org\/([A-Za-z0-9]{8})/.exec(text);
  if (lichess) {
    const res = await fetch(`https://lichess.org/game/export/${lichess[1]}?clocks=true&evals=false`, {
      headers: { Accept: 'application/x-chess-pgn' },
    }).catch(() => null);
    if (!res?.ok) throw new Error(t.errors.lichess);
    return fromPgn(await res.text());
  }

  const id = /chess\.com\/\S*?(\d{6,})/.exec(text)?.[1];
  if (!id) throw new Error(t.errors.unknownLink);
  if (!user) throw new Error(t.errors.needNick);
  for (const month of (await listMonths(user)).slice(0, 6)) {
    const found = (await listGames(month)).find((g) => g.url?.endsWith(`/${id}`));
    if (found) return found;
  }
  throw new Error(t.errors.notFound(user));
}

export type Mode = 'bullet' | 'blitz' | 'rapid' | 'daily';
export const MODES: Mode[] = ['bullet', 'blitz', 'rapid', 'daily'];

/** Base time and increment in seconds; null for daily and unknown controls. */
export function parseClock(tc?: string): { base: number; inc: number } | null {
  const live = /^(\d+)(?:\+(\d+))?$/.exec(tc ?? '');
  return live ? { base: Number(live[1]), inc: Number(live[2] ?? 0) } : null;
}

/** Chess.com rule: a game is expected to last base + 40 increments. */
export function modeOf(tc?: string): Mode | undefined {
  if (tc?.startsWith('1/')) return 'daily';
  const clock = parseClock(tc);
  if (!clock) return undefined;
  const length = clock.base + 40 * clock.inc;
  return length < 180 ? 'bullet' : length < 600 ? 'blitz' : 'rapid';
}

/** "600" → "10 min", "180+2" → "3+2", "1/86400" → "1 day/move". */
export function formatTimeControl(tc?: string): string {
  if (!tc) return '';
  const daily = /^1\/(\d+)$/.exec(tc);
  if (daily) return t.time.daily(Math.round(Number(daily[1]) / 86400));
  const clock = parseClock(tc);
  if (!clock) return '';
  const { base, inc } = clock;
  const min = base < 60 ? t.time.sec(base) : `${+(base / 60).toFixed(1)}`;
  if (inc) return `${min}+${inc}`;
  return base < 60 ? min : t.time.min(min);
}
