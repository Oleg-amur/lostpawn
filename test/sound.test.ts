import { Chess } from 'chess.js';
import { expect, test } from 'vitest';
import { bend, soundOf } from '../src/board';
import { bell, SOUNDS } from '../src/sound';

test('the notes made on the spot do not clip and end in silence', () => {
  const notes = Object.values(SOUNDS).flat().filter((n) => 'bell' in n);
  expect(notes.length).toBeGreaterThan(0);
  for (const n of notes) {
    const data = bell(n.bell, n.fade, 44100);
    const peak = data.reduce((max, x) => Math.max(max, Math.abs(x)), 0);
    expect(peak * n.gain).toBeLessThan(1);
    expect(peak).toBeGreaterThan(0.3);
    expect(Math.abs(data.at(-1)!)).toBeLessThan(0.02);
  }
});

test('a move sounds like what it does', () => {
  const after = (moves: string) => {
    const chess = new Chess();
    moves.split(' ').forEach((m) => chess.move(m));
    const last = chess.history({ verbose: true }).at(-1)!;
    return soundOf(chess, last.before, last.lan);
  };
  expect(after('e4')).toBe('move');
  expect(after('e4 d5 exd5')).toBe('capture');
  expect(after('e4 e5 Nf3 Nc6 Bc4 Bc5 O-O')).toBe('castle');
  expect(after('e4 f6 Qh5+')).toBe('check');
  expect(after('f3 e5 g4 Qh4#')).toBe('mate');
});

test('an arrow over a knight move goes two squares, turns and goes one', () => {
  // Chessground ends an arrow 10/64 of a square early.
  const arrow = (dx: number, dy: number) => {
    const k = 1 - 10 / 64 / Math.hypot(dx, dy);
    return bend(0, 0, dx * k, dy * k)?.replace(/-?\d+\.\d+/g, (n) => Number(n).toFixed(2));
  };
  expect(arrow(2, -1)).toBe('M0 0L2 0L2 -0.84');
  expect(arrow(-1, 2)).toBe('M0 0L0 2L-0.84 2');
  for (const [dx, dy] of [[1, 1], [2, 2], [0, 2], [2, 0], [1, 3], [4, 2], [3, 1]]) expect(arrow(dx, dy)).toBeUndefined();
});
