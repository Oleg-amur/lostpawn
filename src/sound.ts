import { getItem, setItem } from './store';

export const soundOn = () => getItem('sound') !== 'off';
export const setSound = (on: boolean) => setItem('sound', on ? '' : 'off');

/** Every sound is made on the spot, so there is nothing to download: a struck piece of wood or a bar of a marimba. */
type Note = { at?: number; gain: number } & ({ wood: number; long?: number; bright?: number; deep?: number } | { bell: number; fade: number });
const SOUNDS = {
  move: [{ wood: 430, gain: 0.8 }],
  capture: [{ wood: 620, bright: 1.3, deep: 0.3, gain: 0.6 }, { at: 0.045, wood: 330, long: 0.2, deep: 0.9, gain: 0.95 }],
  castle: [{ wood: 430, gain: 0.75 }, { at: 0.11, wood: 385, gain: 0.8 }],
  check: [{ wood: 430, gain: 0.7 }, { at: 0.03, bell: 880, fade: 0.07, gain: 0.28 }],
  mate: [{ wood: 300, long: 0.25, deep: 1, gain: 0.9 }, { at: 0.05, bell: 392, fade: 0.18, gain: 0.3 }, { at: 0.17, bell: 523.25, fade: 0.22, gain: 0.3 }],
  brilliant: [783.99, 987.77, 1174.66, 1567.98].map((bell, i) => ({ at: 0.12 + i * 0.065, bell, fade: 0.17, gain: 0.3 })),
  right: [{ at: 0.12, bell: 659.25, fade: 0.1, gain: 0.42 }, { at: 0.21, bell: 987.77, fade: 0.15, gain: 0.42 }],
  wrong: [{ at: 0.12, bell: 233.08, fade: 0.08, gain: 0.55 }, { at: 0.22, bell: 207.65, fade: 0.09, gain: 0.5 }],
  done: [523.25, 659.25, 783.99].map((bell, i) => ({ at: i * 0.1, bell, fade: 0.2, gain: 0.32 })),
} satisfies Record<string, Note[]>;

export type Sound = keyof typeof SOUNDS;

/** Samples of a sound from -1 to 1. A partial is a sine that dies out; the higher it is, the sooner. */
export function samples(name: Sound, rate: number): Float32Array<ArrayBuffer> {
  const notes: Note[] = SOUNDS[name];
  const lasts = (n: Note) => ('wood' in n ? (n.long ?? 0.16) : n.fade * 4);
  const out = new Float32Array(Math.ceil(Math.max(...notes.map((n) => (n.at ?? 0) + lasts(n))) * rate));
  for (const n of notes) {
    const from = Math.floor((n.at ?? 0) * rate);
    const length = Math.min(Math.floor(lasts(n) * rate), out.length - from);
    const { wood: f, bright = 1, deep = 0.6 } = 'wood' in n ? n : { wood: 0 };
    const partials: [number, number, number][] =
      'wood' in n
        ? [[f, 1, 0.03], [f * 2.41, 0.5 * bright, 0.016], [f * 3.9, 0.28 * bright, 0.009], [f * 5.7, 0.14 * bright, 0.005], [f * 0.32, deep, 0.035]]
        : [[n.bell, 1, n.fade], [n.bell * 3.93, 0.25, n.fade * 0.22]];
    const part = new Float32Array(length);
    let contact = 0;
    let peak = 1;
    for (let i = 0; i < length; i++) {
      const s = i / rate;
      let x = 0;
      for (const [hz, loud, fade] of partials) x += loud * Math.sin(2 * Math.PI * hz * s) * Math.exp(-s / fade);
      if ('wood' in n) {
        // The touch itself: a few milliseconds of dull noise.
        contact += 0.37 * (Math.random() * 2 - 1 - contact);
        x += 0.9 * contact * Math.exp(-s / 0.0035);
      }
      // Without a soft start and end there would be clicks.
      part[i] = x * Math.min(1, i / 30, (length - i) / 300);
      peak = Math.max(peak, Math.abs(part[i]));
    }
    for (let i = 0; i < length; i++) out[from + i] += (0.8 * n.gain * part[i]) / peak;
  }
  return out;
}

let audio: AudioContext | undefined;
const made = new Map<Sound, AudioBuffer>();

export function play(name: Sound) {
  if (!soundOn()) return;
  try {
    audio ??= new AudioContext();
    // Browsers keep sound off until the first click; a late knock would only confuse.
    if (audio.state !== 'running') return void audio.resume();
    let buffer = made.get(name);
    if (!buffer) {
      const data = samples(name, audio.sampleRate);
      buffer = audio.createBuffer(1, data.length, audio.sampleRate);
      buffer.copyToChannel(data, 0);
      made.set(name, buffer);
    }
    const source = audio.createBufferSource();
    source.buffer = buffer;
    source.connect(audio.destination);
    source.start();
  } catch {
    // No sound on this device.
  }
}
