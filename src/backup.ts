import { isScore, regrade } from './review';
import { loadDays, loadProgress, mergeProgress, today, type Progress } from './progress';
import type { Review, ReviewedMove } from './types';
import { addSets, packedSets, type PackedSet } from './sets';
import { getItem, setItem } from './store';
import { CLS } from './ui';

/** `solved` is what files from before repetition had instead of `progress`. */
type Backup = { app: 'lostpawn'; version: 1; reviews: Review[]; progress?: Progress; days?: number[]; sets?: PackedSet[]; nick?: string; solved?: string[] };

/** Everything that cannot be downloaded again: reviews, training progress and unfinished sets. */
export function writeBackup(reviews: Iterable<Review>): string {
  const backup: Backup = { app: 'lostpawn', version: 1, reviews: [...reviews], progress: loadProgress(), days: loadDays(), sets: packedSets(), nick: getItem('nick') };
  return JSON.stringify(backup);
}

/** Reads a backup file and adds its training progress and sets. Throws before changing anything when the file is something else. */
export function readBackup(text: string): Review[] {
  const data = JSON.parse(text) as Backup;
  const reviews = readReviews(data);
  // When these were solved is not known, so whatever is known here counts more.
  const known = loadProgress();
  const old = Array.isArray(data.solved) ? data.solved.filter((id) => typeof id === 'string' && !known[id]) : [];
  const progress = Object.entries(data.progress ?? {}).filter(([, e]) => Number.isInteger(e?.level) && Number.isInteger(e.due));
  mergeProgress(
    { ...Object.fromEntries(old.map((id) => [id, { level: 1, due: today() + 3 }])), ...Object.fromEntries(progress) },
    Array.isArray(data.days) ? data.days.filter(Number.isInteger) : [],
  );
  // Sets and statistics belong to a player: a browser without one takes the player from the file.
  if (!getItem('nick') && typeof data.nick === 'string') setItem('nick', data.nick);
  addSets(data.sets);
  return reviews;
}

/** The checked reviews of a backup, brought up to the current rules. */
export function readReviews(data: Backup): Review[] {
  if (data?.app !== 'lostpawn' || data.version !== 1 || !data.reviews.every(isReview)) throw new Error('Not a backup');
  data.reviews.forEach(regrade);
  return data.reviews;
}

const text = (...values: unknown[]) => values.every((v) => typeof v === 'string');
const maybe = (type: string, ...values: unknown[]) => values.every((v) => v === undefined || typeof v === type);

/** The file comes from outside, so everything the screens rely on is checked, links included. */
function isReview(r: Review): boolean {
  const g = r?.game;
  return (
    text(g?.id, g?.white, g?.black, g?.result, g?.pgn, r.startFen) &&
    maybe('string', g.url, g.date, g.timeControl, g.ending, r.opening) &&
    maybe('number', g.whiteElo, g.blackElo, r.rules) &&
    maybe('boolean', r.own) &&
    (g.url === undefined || /^https:\/\//.test(g.url)) &&
    /^[wb]$/.test(r.side) &&
    [r.nodes, r.savedAt, r.accuracy?.w, r.accuracy?.b].every(Number.isFinite) &&
    r.moves?.length > 0 &&
    r.moves.every(isMove)
  );
}

const isMove = (m: ReviewedMove) =>
  text(m?.san, m?.uci, m?.fenBefore, m?.fenAfter) &&
  m.cls in CLS &&
  /^[wb]$/.test(m.color) &&
  [m.ply, m.loss, m.accuracy].every(Number.isFinite) &&
  isScore(m.before) &&
  isScore(m.after) &&
  (m.alt === undefined || isScore(m.alt)) &&
  (m.best === undefined || text(m.best.uci, m.best.san)) &&
  maybe('string', m.clock, m.opening) &&
  [m.bestLine, m.replyLine].every((line) => Array.isArray(line) && text(...line));
