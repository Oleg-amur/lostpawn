import { archive } from './archive';
import { renameProgress } from './progress';
import { renameSets } from './sets';
import { asSaved, gameUrl } from './sources';
import { deleteReview, saveReview } from './store';
import type { Game, Review } from './types';

// One game has one name, whichever link or file it came by. Puzzles, their schedule and unfinished sets hang on that name.

/** Moves what was trained in a game to its other name. */
function rename(from: string, to: string) {
  renameProgress(from, to);
  renameSets(from, to);
}

/** Reviews saved under another address of their game, or without one, move to the one address with all that was trained in them. */
export async function unite(reviews: Map<string, Review>): Promise<void> {
  for (const [id, r] of [...reviews]) {
    const to = gameUrl(id) ?? asSaved(r.game, archive?.games ?? []).id;
    if (to === id) continue;
    const other = reviews.get(to);
    const best = other && other.nodes >= r.nodes ? other : { ...r, game: { ...r.game, id: to, url: to } };
    // Without room for the new one the old one stays as it is, for the next time.
    if (best !== other && !(await saveReview(best))) continue;
    rename(id, to);
    await deleteReview(id);
    reviews.delete(id);
    reviews.set(to, best);
  }
}

/** Gives reviews from a file the names their games have here, and what came with them as well. */
export function adopt(found: Review[], reviews: Map<string, Review>): void {
  const known = new Map([...[...reviews.values()].map((r) => r.game), ...(archive?.games ?? [])].map((g) => [g.id, g]));
  for (const r of found) {
    const from = r.game.id;
    const to = gameUrl(from) ?? asSaved(r.game, known.values()).id;
    if (to === from) continue;
    rename(from, to);
    r.game = { ...r.game, id: to };
  }
}

/** What the list knows about a game counts: a pasted copy may lack its time control or its hour. */
export function describe(reviews: Map<string, Review>): void {
  for (const g of archive?.games ?? []) {
    const r = reviews.get(g.id);
    if (!r) continue;
    const { pgn: _, ...known } = g;
    for (const [k, v] of Object.entries(known) as [keyof Game, never][]) if (v !== undefined) (r.game as Game)[k] = v;
  }
}
