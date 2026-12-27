import { getItem, setItem } from './store';
import type { Review, ReviewedMove } from './types';
import { CLS } from './ui';

type Backup = { app: 'lostpawn'; version: 1; reviews: Review[]; solved: string[] };

/** Everything that cannot be downloaded again: reviews and solved puzzles. */
export function writeBackup(reviews: Iterable<Review>): string {
  const backup: Backup = { app: 'lostpawn', version: 1, reviews: [...reviews], solved: solved() };
  return JSON.stringify(backup);
}

/** Reads a backup file and adds its solved puzzles. Throws when the file is something else. */
export function readBackup(text: string): Review[] {
  const data = JSON.parse(text) as Backup;
  if (data?.app !== 'lostpawn' || data.version !== 1 || !data.reviews.every(isReview)) throw new Error('Not a backup');
  const extra = Array.isArray(data.solved) ? data.solved.filter((id) => typeof id === 'string') : [];
  setItem('solved', JSON.stringify([...new Set([...solved(), ...extra])]));
  return data.reviews;
}

function solved(): string[] {
  try {
    return JSON.parse(getItem('solved') || '[]');
  } catch {
    return [];
  }
}

const text = (...values: unknown[]) => values.every((v) => typeof v === 'string');
const isScore = (s?: { type: string; v: number }) => !!s && /^(cp|mate|over)$/.test(s.type) && Number.isFinite(s.v);

/** The file comes from outside, so everything the screens rely on is checked, links included. */
function isReview(r: Review): boolean {
  const g = r?.game;
  return (
    text(g?.id, g?.white, g?.black, g?.result, g?.pgn, r.startFen) &&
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
  Array.isArray(m.bestLine) &&
  Array.isArray(m.replyLine);
