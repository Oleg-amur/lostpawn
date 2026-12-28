import { getItem, isStored, setItem } from './store';

// What was trained: every puzzle remembers how often it was solved at once and when to show it again.
type Entry = { level: number; due: number };
export type Progress = Record<string, Entry>;

/** Days until a solved puzzle returns, by how many times in a row it was solved. */
const INTERVALS = [3, 7, 21, 60, 180];

/** Local calendar day as a number, so that "tomorrow" starts at midnight and not 24 hours later. */
export function today(now = new Date()): number {
  return Math.round(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000);
}

function read<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(getItem(key) || 'null') as T) ?? fallback;
  } catch {
    // Damaged storage: start over.
    return fallback;
  }
}

export function loadProgress(): Progress {
  const progress = read<Progress>('progress', {});
  // Before repetition there was only a list of solved puzzles.
  const old = read<string[]>('solved', []);
  if (old.length) {
    for (const id of old) progress[id] ??= { level: 1, due: today() + INTERVALS[0] };
    setItem('progress', JSON.stringify(progress));
    setItem('solved', '');
  }
  return progress;
}

/** Puzzles whose outcome is not in the browser's storage yet. */
export const unsaved = new Set<string>();

function save(progress: Progress, changed: string[]): boolean {
  if (setItem('progress', JSON.stringify(progress))) unsaved.clear();
  else for (const id of changed) unsaved.add(id);
  return progressSaved();
}

/** Whether both the schedule and the days of training are in the browser's storage. */
export const progressSaved = () => isStored('progress') && isStored('days');

/** Tries again to store what the browser refused. */
export function saveProgress(): boolean {
  setItem('days', getItem('days'));
  return save(loadProgress(), []);
}

/**
 * Notes the outcome: solved at once waits longer every time, anything else returns tomorrow.
 * Solving it again before its day is practice and moves nothing. Returns whether it was saved.
 */
export function record(id: string, clean: boolean, day = today()): boolean {
  const days = loadDays();
  if (!days.includes(day)) setItem('days', JSON.stringify([...days, day]));
  const progress = loadProgress();
  if (progress[id]?.due > day) return progressSaved();
  const level = clean ? (progress[id]?.level ?? 0) + 1 : 0;
  progress[id] = { level, due: day + (clean ? INTERVALS[Math.min(level, INTERVALS.length) - 1] : 1) };
  return save(progress, [id]);
}

export const loadDays = () => read<number[]>('days', []);

/** Days in a row with training, counting today or, while today is still open, up to yesterday. */
export function streak(day = today(), days = loadDays()): number {
  const done = new Set(days);
  let n = 0;
  for (let d = done.has(day) ? day : day - 1; done.has(d); d--) n++;
  return n;
}

/** The day a puzzle was last put on the schedule. */
const planned = ({ level, due }: Entry) => due - (level ? INTERVALS[Math.min(level, INTERVALS.length) - 1] : 1);

/** Joins progress from a backup: the newer outcome of every puzzle counts. */
export function mergeProgress(more: Progress, days: number[]) {
  const progress = loadProgress();
  for (const [id, e] of Object.entries(more)) {
    const mine = progress[id];
    const later = mine ? planned(e) - planned(mine) || e.level - mine.level : 1;
    if (later > 0) progress[id] = { level: e.level, due: e.due };
  }
  setItem('days', JSON.stringify([...new Set([...loadDays(), ...days])].sort((a, b) => a - b)));
  save(progress, Object.keys(more));
}

/** A game goes by another name now, and so do its puzzles. */
export function renameProgress(from: string, to: string) {
  const all = Object.entries(loadProgress());
  const moved = all.filter(([id]) => id.startsWith(`${from}#`));
  if (!moved.length) return;
  save(Object.fromEntries(all.filter((e) => !moved.includes(e))), []);
  mergeProgress(Object.fromEntries(moved.map(([id, e]) => [to + id.slice(from.length), e])), []);
}

export type Pick<T> = { due: T[]; fresh: T[]; later: T[] };

/** Splits puzzles into those to repeat now, new ones, and those whose day has not come. */
export function sortOut<T extends { id: string }>(puzzles: T[], day = today()): Pick<T> {
  const progress = loadProgress();
  const out: Pick<T> = { due: [], fresh: [], later: [] };
  for (const p of puzzles) {
    const e = progress[p.id];
    (e ? (e.due <= day ? out.due : out.later) : out.fresh).push(p);
  }
  const byDue = (a: T, b: T) => progress[a.id].due - progress[b.id].due;
  out.due.sort(byDue);
  out.later.sort(byDue);
  return out;
}
