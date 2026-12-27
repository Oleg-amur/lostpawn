import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import { Chess, type Square } from 'chess.js';
import { t } from './i18n';
import { boardBadge, h } from './ui';
import type { Cls, Color } from './types';

const full = (c: Color) => (c === 'w' ? 'white' : 'black');

export type View = {
  fen: string;
  last?: string;
  cls?: Cls;
  arrow?: string;
  hint?: string;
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
      drawable: { enabled: true },
    });
    // The board is measured before it is attached; measure again once it has a size.
    this.resize = new ResizeObserver(() => this.el.offsetWidth > 0 && this.api.redrawAll());
    this.resize.observe(this.el);
  }

  private view: View = { fen: '' };
  private get fen() {
    return this.view.fen;
  }

  show(v: View) {
    // The first position should appear in place, not slide in from the starting one.
    const first = !this.fen;
    this.view = v;
    const chess = new Chess(v.fen);
    const dests = new Map<Key, Key[]>();
    if (!v.locked) {
      for (const m of chess.moves({ verbose: true })) dests.set(m.from, [...(dests.get(m.from) ?? []), m.to]);
    }
    const last = v.last ? [v.last.slice(0, 2) as Key, v.last.slice(2, 4) as Key] : undefined;
    const shapes: DrawShape[] = [];
    if (v.arrow) shapes.push({ orig: v.arrow.slice(0, 2) as Key, dest: v.arrow.slice(2, 4) as Key, brush: 'green' });
    if (v.hint) shapes.push({ orig: v.hint as Key, brush: 'green' });
    if (v.cls && last) shapes.push({ orig: last[1], customSvg: { html: boardBadge(v.cls) } });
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
  }

  destroy() {
    this.resize.disconnect();
    // A redraw may still be queued for the next frame; with no arrows it has nothing to misplace.
    this.api.setAutoShapes([]);
    this.api.destroy();
  }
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
