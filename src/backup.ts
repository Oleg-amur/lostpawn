import { regrade } from './review';
import { getItem, setItem } from './store';
import type { Review, ReviewedMove } from './types';
import { CLS } from './ui';

type Backup = { app: 'lostpawn'; version: 1; reviews: Review[]; solved: string[] };

/** Everything that cannot be downloaded again: reviews and solved puzzles. */
export function writeBackup(reviews: Iterable<Review>): string {
  const backup: Backup = { app: 'lostpawn', version: 1, reviews: [...reviews], solved: solved() };
  return JSON.stringify(backup);
}

/** Reads a backup file and adds its solved puzzles. Throws before changing anything when the file is something else. */
export function readBackup(text: string): Review[] {
  const data = JSON.parse(text) as Backup;
  if (data?.app !== 'lostpawn' || data.version !== 1 || !data.reviews.every(isReview)) throw new Error('Not a backup');
  data.reviews.forEach(regrade);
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
const maybe = (type: string, ...values: unknown[]) => values.every((v) => v === undefined || typeof v === type);
const isScore = (s?: { type: string; v: number }) => !!s && /^(cp|mate|over)$/.test(s.type) && Number.isFinite(s.v);

/** The file comes from outside, so everything the screens rely on is checked, links included. */
function isReview(r: Review): boolean {
  const g = r?.game;
  return (
    text(g?.id, g?.white, g?.black, g?.result, g?.pgn, r.startFen) &&
    maybe('string', g.url, g.date, g.timeControl, g.ending, r.opening) &&
    maybe('number', g.whiteElo, g.blackElo, r.rules) &&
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
