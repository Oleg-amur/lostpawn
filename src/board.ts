import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import { Chess, type PieceSymbol, type Square } from 'chess.js';
import { t } from './i18n';
import { play, type Sound } from './sound';
import { boardBadge, h, svg } from './ui';
import type { Cls, Color } from './types';

const ROLE = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' } as const;

/** An arrow that spans a knight's move goes round the corner: two squares, then one. Takes the ends of a straight one, where a square is 1; null for any other arrow. */
export function bend(x1: number, y1: number, x2: number, y2: number): string | null {
  const [dx, dy] = [x2 - x1, y2 - y1];
  // Arrows stop a little before the middle of the square.
  const short = Math.hypot(1, 2) - Math.hypot(dx, dy);
  const flat = Math.abs(dx) > Math.abs(dy);
  const [x, y] = [Math.sign(dx) * (flat ? 2 : 1), Math.sign(dy) * (flat ? 1 : 2)];
  if (!x || !y || short < -0.01 || short > 0.4 || Math.abs(dx * y - dy * x) > 0.01) return null;
  const end = flat ? [x1 + x, y1 + y - Math.sign(y) * short] : [x1 + x - Math.sign(x) * short, y1 + y];
  return `M${x1} ${y1}L${flat ? x1 + x : x1} ${flat ? y1 : y1 + y}L${end.join(' ')}`;
}

/** Chessground draws straight arrows only. Bends those it has just drawn, the ones made with the mouse as well. */
function bendArrows(el: HTMLElement) {
  for (const line of el.querySelectorAll('.cg-shapes line')) {
    const d = bend(...(['x1', 'y1', 'x2', 'y2'].map((k) => Number(line.getAttribute(k))) as [number, number, number, number]));
    if (!d) continue;
    const path = svg('path', { d, fill: 'none', 'stroke-linejoin': 'round' });
    for (const { name, value } of line.attributes) if (!/^[xy][12]$/.test(name)) path.setAttribute(name, value);
    line.replaceWith(path);
  }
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
  private drawn = new MutationObserver(() => bendArrows(this.el));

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
          green: { key: 'g', color: '#4f9f35', opacity: 0.9, lineWidth: 12 },
          red: { key: 'r', color: '#d8442f', opacity: 0.85, lineWidth: 12 },
          blue: { key: 'b', color: '#3f7fd0', opacity: 0.9, lineWidth: 12 },
          yellow: { key: 'y', color: '#e0a100', opacity: 0.9, lineWidth: 12 },
        },
      },
    });
    // The board is measured before it is attached; measure again once it has a size.
    this.resize = new ResizeObserver(() => this.el.offsetWidth > 0 && this.api.redrawAll());
    this.resize.observe(this.el);
    this.drawn.observe(this.el, { childList: true, subtree: true });
  }

  private view: View = { fen: '' };
  private get fen() {
    return this.view.fen;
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
    if (v.arrow) shapes.push({ orig: v.arrow.slice(0, 2) as Key, dest: v.arrow.slice(2, 4) as Key, brush: 'green' });
    if (v.arrow && v.ghost) {
      const color = new Chess(v.fen).turn() === 'w' ? 'black' : 'white';
      shapes.push({ orig: v.arrow.slice(0, 2) as Key, piece: { role: ROLE[v.ghost], color } });
    }
    if (v.threat) shapes.push({ orig: v.threat.slice(0, 2) as Key, dest: v.threat.slice(2, 4) as Key, brush: 'red' });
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
  }

  destroy() {
    this.resize.disconnect();
    this.drawn.disconnect();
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
