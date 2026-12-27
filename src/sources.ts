import { Chess } from 'chess.js';
import type { Game } from './types';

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
    throw new Error('Chess.com не ответил. Проверь интернет или вставь PGN партии вручную.');
  }
  if (res.status === 404) throw new Error('Такого ника на chess.com нет.');
  if (res.status === 429) throw new Error('Chess.com просит подождать: слишком много запросов. Попробуй через минуту.');
  if (!res.ok) throw new Error(`Chess.com вернул ошибку ${res.status}. Можно вставить PGN вручную.`);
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
    throw new Error('Не получилось прочитать PGN. Скопируй его целиком, вместе с ходами.');
  }
  if (!chess.history().length) throw new Error('В этом PGN нет ходов.');
  const h = chess.getHeaders();
  const known = (v?: string) => (v && !/^\?/.test(v) ? v : undefined);
  const elo = (v?: string) => Number(v) || undefined;
  const link = known(h.Link) ?? known(h.Site);
  const url = link && /^https:\/\/(www\.)?(chess\.com|lichess\.org)\/./.test(link) ? link : undefined;
  return {
    id: url ?? `pgn:${chess.history().join(' ')}:${h.White}:${h.Black}`,
    url,
    white: known(h.White) ?? 'Белые',
    black: known(h.Black) ?? 'Чёрные',
    whiteElo: elo(h.WhiteElo),
    blackElo: elo(h.BlackElo),
    result: (h.Result ?? '*').replace('1/2-1/2', '½-½'),
    date: known(h.UTCDate ?? h.Date)?.replaceAll('.', '-'),
    timeControl: known(h.TimeControl),
    pgn,
  };
}

/** Accepts a PGN, a lichess link, or a chess.com link (looked up in the player's recent months). */
export async function openInput(input: string, user: string): Promise<Game> {
  const text = input.trim();
  if (!text) throw new Error('Вставь ссылку на партию или PGN.');
  if (!/^https?:\/\/\S+$/.test(text)) return fromPgn(text);

  const lichess = /lichess\.org\/([A-Za-z0-9]{8})/.exec(text);
  if (lichess) {
    const res = await fetch(`https://lichess.org/game/export/${lichess[1]}?clocks=true&evals=false`, {
      headers: { Accept: 'application/x-chess-pgn' },
    }).catch(() => null);
    if (!res?.ok) throw new Error('Lichess не отдал эту партию. Можно вставить PGN вручную.');
    return fromPgn(await res.text());
  }

  const id = /chess\.com\/\S*?(\d{6,})/.exec(text)?.[1];
  if (!id) throw new Error('Не узнаю ссылку. Подойдёт партия с chess.com, lichess или PGN.');
  if (!user) {
    throw new Error('Chess.com не отдаёт партию по одной ссылке. Впиши сверху ник любого из игроков, и я найду её в архиве.');
  }
  for (const month of (await listMonths(user)).slice(0, 6)) {
    const found = (await listGames(month)).find((g) => g.url?.endsWith(`/${id}`));
    if (found) return found;
  }
  throw new Error(`Не нашёл эту партию у ${user} за последние 6 месяцев с играми. Вставь её PGN.`);
}

export type Mode = 'bullet' | 'blitz' | 'rapid' | 'daily';
export const MODES: Record<Mode, string> = { bullet: 'Пуля', blitz: 'Блиц', rapid: 'Рапид', daily: 'Дневные' };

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

/** "600" → "10 мин", "180+2" → "3+2", "1/86400" → "1 дн./ход". */
export function formatTimeControl(tc?: string): string {
  if (!tc) return '';
  const daily = /^1\/(\d+)$/.exec(tc);
  if (daily) return `${Math.round(Number(daily[1]) / 86400)} дн./ход`;
  const clock = parseClock(tc);
  if (!clock) return '';
  const { base, inc } = clock;
  const min = base < 60 ? `${base} сек` : `${+(base / 60).toFixed(1)}`;
  if (inc) return `${min}+${inc}`;
  return base < 60 ? min : `${min} мин`;
}
