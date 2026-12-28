import { isScore } from './review';
import { sideOf, type Motif } from './stats';
import { getItem, isStored, keysOf, removeItem, setItem } from './store';
import type { Color, Review } from './types';
import { CLS } from './ui';
import { newSession, packSession, unfinished, unpackSession, type Session, type Source } from './view-train';

/** A set of puzzles and where it was started. */
export type TrainSet = {
  /** Which mistakes it is about; the same choice goes on with the same set. */
  key: string;
  games?: Source[];
  motif?: Motif;
  from?: 'review' | 'stats';
  example?: boolean;
  /** Finished in this tab. */
  done?: boolean;
  session: Session;
  nick: string;
};
/** The same as text. Every set has an entry of its own, so that two tabs do not overwrite each other. */
export type PackedSet = Omit<TrainSet, 'games' | 'session'> & { at: number; games?: [string, Color][]; session: ReturnType<typeof packSession> };

const PREFIX = 'set:';
const entry = (s: { nick: string; key: string }) => `${PREFIX}${s.nick.toLowerCase()}:${s.key}`;

let reviews = new Map<string, Review>();
/** Unfinished sets, the last one used first. They wait until they are finished, also over days. */
let sets: TrainSet[] = [];

export const newSet = (key: string, rest: Partial<TrainSet> = {}): TrainSet => ({ key, session: newSession(), nick: getItem('nick'), ...rest });

/** Whose moves a set is about can be corrected in the review: what was the user's mistake may now be the rival's. */
export const fits = (s: TrainSet) =>
  s.session.puzzles.every((p) => {
    const r = reviews.get(p.review.game.id);
    return r && r.own !== false && p.move.color === (s.from === 'review' ? r.side : sideOf(r, s.nick.toLowerCase()));
  });
const goesOn = (s: TrainSet) => s.nick === getItem('nick') && unfinished(s.session) && fits(s);

export const openSet = (key?: string) => sets.find((s) => goesOn(s) && (!key || s.key === key));
export const otherSets = (than?: TrainSet) => sets.filter((s) => s.key !== than?.key && goesOn(s));
/** Whether both stand at the same place. */
export const sameStep = (a: TrainSet, b: TrainSet) => JSON.stringify(packSession(a.session)) === JSON.stringify(packSession(b.session));

/** Called whenever a set changes: a begun one is kept, a finished one forgotten. */
export function keepSet(set: TrainSet) {
  if (set.example) return;
  sets = sets.filter((s) => entry(s) !== entry(set));
  if (!goesOn(set)) return removeItem(entry(set));
  sets.unshift(set);
  const { games, session, ...rest } = set;
  const packed: PackedSet = { ...rest, at: Date.now(), games: games?.map((g) => [g.review.game.id, g.side]), session: packSession(session) };
  setItem(entry(set), JSON.stringify(packed));
}

/** What is in the storage, newest first. Anything that is not a set is left out. */
export const packedSets = (): PackedSet[] =>
  keysOf(PREFIX)
    .flatMap((k) => {
      try {
        return [JSON.parse(getItem(k)) as PackedSet];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.at - a.at);

let split = false;
/** All sets once shared one entry, the last one used first. It goes only when each has its own. */
function splitOld() {
  if (split) return;
  split = true;
  let old: Omit<PackedSet, 'at'>[] = [];
  try {
    old = JSON.parse(getItem('sets') || '[]');
  } catch {
    // Damaged: nothing to take over.
  }
  old.forEach((s, i) => getItem(entry(s)) || setItem(entry(s), JSON.stringify({ ...s, at: Date.now() - i })));
  if (setsSaved()) removeItem('sets');
}

/** Reads all sets anew. One that needs a missing review is passed over. */
export function loadSets(from = reviews) {
  reviews = from;
  splitOld();
  sets = packedSets().flatMap(({ games, session, at: _, ...rest }) => {
    try {
      return [
        {
          ...rest,
          games: games?.flatMap(([id, side]) => (reviews.has(id) ? [{ review: reviews.get(id)!, side }] : [])),
          session: unpackSession(session, reviews),
        },
      ];
    } catch {
      return [];
    }
  });
}

/** A game goes by another name now. Of two sets about the same thing the one used last stays. */
export function renameSets(from: string, to: string) {
  const name = (_: string, v: unknown) =>
    typeof v !== 'string' ? v : v === from ? to : v.startsWith(`${from}#`) ? to + v.slice(from.length) : /^(one|game):/.test(v) && v.endsWith(`:${from}`) ? v.slice(0, -from.length) + to : v;
  splitOld();
  for (const s of packedSets()) {
    const old = JSON.stringify(s);
    const text = JSON.stringify(s, name);
    if (text === old) continue;
    const key = entry(JSON.parse(text));
    if (key !== entry(s)) removeItem(entry(s));
    if (key === entry(s) || usedAt(key) < s.at) setItem(key, text);
  }
}

/** Takes over what the reviews say now, for a set that is open and perhaps not stored. */
export function renew({ session, example }: TrainSet) {
  if (example || !session.puzzles.every((p) => reviews.has(p.review.game.id))) return;
  Object.assign(session, unpackSession(packSession(session), reviews));
}

const unsavedSets = () => keysOf(PREFIX).filter((k) => !isStored(k));
export const setsSaved = () => !unsavedSets().length;
/** Tries again to store what the browser refused. */
export const saveSets = () => unsavedSets().forEach((k) => setItem(k, getItem(k)));

/** When the set of an entry was used last; before everything when there is none. */
function usedAt(name: string): number {
  try {
    return Number((JSON.parse(getItem(name)) as PackedSet).at) || 0;
  } catch {
    return -1;
  }
}

/** Adds sets from a backup file; of two about the same thing the one used last stays. The file comes from outside, so all of it is checked. */
export function addSets(found: unknown) {
  const texts = (x: unknown): x is string[] => Array.isArray(x) && x.every((v) => typeof v === 'string');
  for (const s of Array.isArray(found) ? (found as PackedSet[]) : []) {
    const { puzzles, outcomes, returned, current } = s?.session ?? {};
    const known = texts([s?.key, s?.nick]) && texts(puzzles) && texts(outcomes) && outcomes.every((o) => /^(clean|helped|missed)$/.test(o)) && texts(returned);
    const games = s?.games === undefined || (Array.isArray(s.games) && s.games.every((g) => texts(g) && /^[wb]$/.test(g[1])));
    if (!known || !games || (s.motif !== undefined && typeof s.motif !== 'string') || usedAt(entry(s)) >= (Number(s.at) || 0)) continue;
    const { key, nick, motif, from } = s;
    // Whether the moves are legal is checked with the review at hand.
    const c = current && {
      p: undefined,
      tries: (Array.isArray(current.tries) ? current.tries : []).filter((x) => texts([x?.uci, x?.san]) && x.cls in CLS && Number.isFinite(x.loss) && isScore(x.after) && texts(x.line)),
      wrong: Number(current.wrong) || 0,
      state: current.state === 'solved' || current.state === 'shown' ? current.state : ('open' as const),
      searched: !!current.searched,
      hinted: !!current.hinted,
      asked: !!current.asked,
      pointed: !!current.pointed,
      turn: 0,
      by: typeof current.by === 'string' ? current.by : undefined,
    };
    const session = { puzzles, outcomes, returned, before: undefined, current: c };
    setItem(entry(s), JSON.stringify({ key, nick, motif, from: from === 'review' || from === 'stats' ? from : undefined, games: s.games, at: Number(s.at) || 0, session }));
  }
}
