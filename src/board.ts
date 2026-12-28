import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import { Chess, type PieceSymbol, type Square } from 'chess.js';
import { t } from './i18n';
import { play, type Sound } from './sound';
import { boardBadge, h } from './ui';
import type { Cls, Color } from './types';

const ROLE = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' } as const;

const BRUSH = { green: '#4f9f35', red: '#d8442f' };

/** Chessground draws straight arrows only. A knight's goes round the corner: two squares, then one. `customSvg` counts a square as 100. */
export function knightArrow(uci: string, color: string, turned: boolean): string {
  const at = (i: number) => (uci.charCodeAt(i + 2) - uci.charCodeAt(i)) * 100 * (turned ? -1 : 1);
  const [x, y] = [at(0), -at(1)];
  const long = Math.abs(x) > Math.abs(y);
  const [cx, cy] = long ? [x, 0] : [0, y];
  const [ux, uy] = long ? [0, Math.sign(y)] : [Math.sign(x), 0];
  // The head: its base is 38 before the middle of the square, its tip 18 beyond it.
  const p = (along: number, aside: number) => `${50 + x + ux * along + uy * aside} ${50 + y + uy * along + ux * aside}`;
  return (
    `<g opacity=".8"><path d="M50 50L${50 + cx} ${50 + cy}L${p(-37, 0)}" fill="none" stroke="${color}" stroke-width="18.75" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="M${p(-38, -37)}L${p(-38, 37)}L${p(18, 0)}z" fill="${color}"/></g>`
  );
}

const full = (c: Color) => (c === 'w' ? 'white' : 'black');

export type View = {
  fen: string;
  last?: string;
  cls?: Cls;
  /** A move that was better. When its piece has already left the square, a pale copy shows where it stood. */
  arrow?: string;
  ghost?: PieceSymbol;
  /** The rival's answer that makes the point. */
  threat?: string;
  hint?: string;
  /** The square where a line makes its point. */
  point?: { square: string; good: boolean };
  /** A grade on a square where nothing stands yet: the move is only being talked about. */
  mark?: { square: string; cls: Cls };
  locked?: boolean;
};

/** Chessground plus the rules: only legal moves can be made, and they come back as UCI. */
export class Board {
  readonly el = h('div', { class: 'board' });
  private api: Api;
  private resize: ResizeObserver;

  constructor(orientation: Color, onMove: (uci: string) => void) {
    this.api = Chessground(this.el, {
      orientation: full(orientation),
      animation: { duration: 180 },
      highlight: { lastMove: true, check: true },
      movable: {
        free: false,
        showDests: true,
        events: {
          after: (from, to) => {
            const chess = new Chess(this.fen);
            if (chess.get(from as Square)?.type !== 'p' || !/[18]$/.test(to)) return onMove(from + to);
            void choosePromotion(chess.turn()).then((piece) => (piece ? onMove(from + to + piece) : this.show(this.view)));
          },
        },
      },
      premovable: { enabled: false },
      drawable: {
        enabled: true,
        brushes: {
          green: { key: 'g', color: BRUSH.green, opacity: 0.9, lineWidth: 12 },
          red: { key: 'r', color: BRUSH.red, opacity: 0.85, lineWidth: 12 },
          blue: { key: 'b', color: '#3f7fd0', opacity: 0.9, lineWidth: 12 },
          yellow: { key: 'y', color: '#e0a100', opacity: 0.9, lineWidth: 12 },
        },
      },
    });
    // The board is measured before it is attached; measure again once it has a size.
    this.resize = new ResizeObserver(() => this.el.offsetWidth > 0 && this.api.redrawAll());
    this.resize.observe(this.el);
  }

  private view: View = { fen: '' };
  private get fen() {
    return this.view.fen;
  }

  private arrow(uci: string, brush: keyof typeof BRUSH): DrawShape {
    const [orig, dest] = [uci.slice(0, 2) as Key, uci.slice(2, 4) as Key];
    const [dx, dy] = [0, 1].map((i) => Math.abs(uci.charCodeAt(i) - uci.charCodeAt(i + 2)));
    // Only a knight moves like this.
    return dx * dy === 2 ? { orig, customSvg: { html: knightArrow(uci, BRUSH[brush], this.api.state.orientation === 'black') } } : { orig, dest, brush };
  }

  show(v: View) {
    // The first position should appear in place, not slide in from the starting one.
    const first = !this.fen;
    const chess = new Chess(v.fen);
    if (!first && v.last && v.fen !== this.fen) {
      play(soundOf(chess, this.fen, v.last));
      if (v.cls === 'brilliant') play('brilliant');
    }
    this.view = v;
    const dests = new Map<Key, Key[]>();
    if (!v.locked) {
      for (const m of chess.moves({ verbose: true })) dests.set(m.from, [...(dests.get(m.from) ?? []), m.to]);
    }
    const last = v.last ? [v.last.slice(0, 2) as Key, v.last.slice(2, 4) as Key] : undefined;
    const shapes: DrawShape[] = [];
    if (v.arrow) shapes.push(this.arrow(v.arrow, 'green'));
    if (v.arrow && v.ghost) {
      const color = new Chess(v.fen).turn() === 'w' ? 'black' : 'white';
      shapes.push({ orig: v.arrow.slice(0, 2) as Key, piece: { role: ROLE[v.ghost], color } });
    }
    if (v.threat) shapes.push(this.arrow(v.threat, 'red'));
    if (v.point) shapes.push({ orig: v.point.square as Key, brush: v.point.good ? 'green' : 'red' });
    if (v.hint) shapes.push({ orig: v.hint as Key, brush: 'green' });
    if (v.cls && last) shapes.push({ orig: last[1], customSvg: { html: boardBadge(v.cls) } });
    if (v.mark) shapes.push({ orig: v.mark.square as Key, customSvg: { html: boardBadge(v.mark.cls) } });
    const turn = full(chess.turn());
    this.api.set({
      animation: { enabled: !first },
      fen: v.fen,
      turnColor: turn,
      check: chess.inCheck(),
      lastMove: last,
      movable: { color: turn, dests },
      highlight: { custom: new Map(v.cls && last ? last.map((k) => [k, `sq-${v.cls}`]) : []) },
    });
    // Sizes cached before the board was attached would put the arrows nowhere.
    this.api.state.dom.bounds.clear();
    this.api.setAutoShapes(shapes);
  }

  orient(c: Color) {
    this.api.set({ orientation: full(c) });
    // A knight's arrow is drawn for one side of the board. All shapes are drawn anew, so that the grade stays on top.
    this.api.setAutoShapes([]);
    this.api.state.dom.redrawNow();
    if (this.fen) this.show(this.view);
  }

  destroy() {
    this.resize.disconnect();
    // A redraw may still be queued for the next frame; with no arrows it has nothing to misplace.
    this.api.setAutoShapes([]);
    this.api.destroy();
  }
}

/** What the move that led here sounds like. */
export function soundOf(now: Chess, before: string, last: string): Sound {
  const men = (fen: string) => fen.split(' ')[0].replace(/[^a-z]/gi, '').length;
  if (now.isCheckmate()) return 'mate';
  if (now.inCheck()) return 'check';
  if (now.get(last.slice(2, 4) as Square)?.type === 'k' && Math.abs(last.charCodeAt(0) - last.charCodeAt(2)) === 2) return 'castle';
  return men(now.fen()) < men(before) ? 'capture' : 'move';
}

const PROMOTIONS = { q: '♛', r: '♜', b: '♝', n: '♞' } as const;

/** Asks which piece the pawn becomes; an empty answer takes the move back. */
function choosePromotion(color: Color): Promise<string> {
  return new Promise((resolve) => {
    const dialog = h(
      'dialog',
      { class: `promotion ${color}`, 'aria-label': t.promotion.title },
      ...(Object.keys(PROMOTIONS) as (keyof typeof PROMOTIONS)[]).map((p) =>
        h('button', { 'aria-label': t.promotion[p], title: t.promotion[p], onclick: () => dialog.close(p) }, PROMOTIONS[p]),
      ),
    );
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(dialog.returnValue);
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}
