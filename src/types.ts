export type Color = 'w' | 'b';

/** Always from White's point of view. `over` is a finished game: 1 White won, -1 Black won, 0 draw. */
export type Score = { type: 'cp' | 'mate' | 'over'; v: number };

export type Line = { score: Score; pv: string[]; depth: number };

export type Game = {
  id: string;
  white: string;
  black: string;
  whiteElo?: number;
  blackElo?: number;
  result: string;
  date?: string;
  timeControl?: string;
  /** How the game ended, as chess.com names it: `timeout`, `resigned`, `agreed`… */
  ending?: string;
  url?: string;
  pgn: string;
};

export type Cls =
  | 'brilliant'
  | 'great'
  | 'best'
  | 'excellent'
  | 'good'
  | 'book'
  | 'forced'
  | 'inaccuracy'
  | 'mistake'
  | 'miss'
  | 'blunder';

export type ReviewedMove = {
  ply: number;
  color: Color;
  san: string;
  uci: string;
  fenBefore: string;
  fenAfter: string;
  clock?: string;
  cls: Cls;
  /** Win probability lost by the mover, in percentage points. */
  loss: number;
  accuracy: number;
  before: Score;
  after: Score;
  best?: { uci: string; san: string };
  /** Score of the engine's second choice. Missing in reviews saved by early versions. */
  alt?: Score;
  /** What the engine wanted instead, in SAN, starting with the best move. */
  bestLine: string[];
  /** What the engine expects after the played move, in SAN. */
  replyLine: string[];
  opening?: string;
};

export type Review = {
  game: Game;
  startFen: string;
  nodes: number;
  moves: ReviewedMove[];
  accuracy: { w: number; b: number };
  opening?: string;
  /** Which side the user played. */
  side: Color;
  /** Said by the user when the names do not tell: true for an own game, false for someone else's. */
  own?: boolean;
  savedAt: number;
  /** Version of the grading rules, so saved reviews can follow when the rules change. */
  rules?: number;
};
