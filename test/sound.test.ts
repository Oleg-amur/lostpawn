import { Chess } from 'chess.js';
import { expect, test } from 'vitest';
import { knightArrow, soundOf } from '../src/board';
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

test('the arrow of a knight goes two squares, turns and goes one', () => {
  const [, corner, tip] = [/M50 50L(\S+ \S+)L/, /L(\S+ \S+)z/].reduce<string[]>((all, re) => [...all, re.exec(knightArrow('f3h4', 'red', false))![1]], ['']);
  expect([corner, tip]).toEqual(['250 50', '250 -68']);
  expect(knightArrow('g1f3', 'red', false)).toContain('M50 50L50 -150L');
  expect(knightArrow('g1f3', 'red', true)).toContain('M50 50L50 250L');
});
