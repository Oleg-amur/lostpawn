import { Chess } from 'chess.js';
import { expect, test } from 'vitest';
import { soundOf } from '../src/board';
import { samples, type Sound } from '../src/sound';

test('every sound is short, does not clip and ends in silence', () => {
  for (const name of ['move', 'capture', 'castle', 'check', 'mate', 'brilliant', 'right', 'wrong', 'done'] satisfies Sound[]) {
    const data = samples(name, 44100);
    const peak = data.reduce((max, x) => Math.max(max, Math.abs(x)), 0);
    expect(data.length / 44100, name).toBeLessThan(1.2);
    expect(peak, name).toBeGreaterThan(0.2);
    expect(peak, name).toBeLessThan(1);
    expect(Math.abs(data.at(-1)!), name).toBeLessThan(0.02);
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
