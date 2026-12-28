import { getItem, setItem } from './store';
import clack from './sounds/clack.mp3';
import fall from './sounds/fall.mp3';
import place1 from './sounds/place1.mp3';
import place2 from './sounds/place2.mp3';
import place3 from './sounds/place3.mp3';
import slam from './sounds/slam.mp3';

export const soundOn = () => getItem('sound') !== 'off';
export const setSound = (on: boolean) => setItem('sound', on ? '' : 'off');

/** Recordings of real chess pieces (CC0, see the README). */
const CLIPS = { place1, place2, place3, clack, slam, fall };
type Clip = keyof typeof CLIPS;

/** A recorded piece, or a bar of a marimba made on the spot. Several clips: any of them, so that moves do not all sound the same. */
type Note = { at?: number; gain: number } & ({ clip: Clip[] } | { bell: number; fade: number });

const PLACE: Clip[] = ['place1', 'place2', 'place3'];

export type Sound = 'move' | 'capture' | 'castle' | 'check' | 'mate' | 'brilliant' | 'right' | 'wrong' | 'done';

export const SOUNDS: Record<Sound, Note[]> = {
  move: [{ clip: PLACE, gain: 0.8 }],
  // The taken piece is knocked, then the taking one is put down.
  capture: [{ clip: ['clack'], gain: 0.6 }, { at: 0.08, clip: PLACE, gain: 0.9 }],
  castle: [{ clip: ['place1'], gain: 0.8 }, { at: 0.16, clip: ['place2'], gain: 0.8 }],
  check: [{ clip: ['slam'], gain: 0.9 }, { at: 0.03, bell: 880, fade: 0.07, gain: 0.12 }],
  // The king falls over.
  mate: [{ clip: ['slam'], gain: 0.9 }, { at: 0.2, clip: ['fall'], gain: 0.8 }, { at: 0.25, bell: 392, fade: 0.2, gain: 0.16 }],
  brilliant: [783.99, 987.77, 1174.66, 1567.98].map((bell, i) => ({ at: 0.12 + i * 0.065, bell, fade: 0.17, gain: 0.3 })),
  right: [{ at: 0.12, bell: 659.25, fade: 0.1, gain: 0.42 }, { at: 0.21, bell: 987.77, fade: 0.15, gain: 0.42 }],
  wrong: [{ at: 0.12, bell: 233.08, fade: 0.08, gain: 0.55 }, { at: 0.22, bell: 207.65, fade: 0.09, gain: 0.5 }],
  done: [523.25, 659.25, 783.99].map((bell, i) => ({ at: i * 0.1, bell, fade: 0.2, gain: 0.32 })),
};

/** A struck bar: two sines that die out, the higher one sooner. */
export function bell(hz: number, fade: number, rate: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(Math.floor(fade * 4 * rate));
  for (let i = 0; i < out.length; i++) {
    const s = i / rate;
    const x = Math.sin(2 * Math.PI * hz * s) * Math.exp(-s / fade) + 0.25 * Math.sin(2 * Math.PI * hz * 3.93 * s) * Math.exp(-s / fade / 0.22);
    // Without a soft start and end there would be clicks.
    out[i] = 0.8 * x * Math.min(1, i / 30, (out.length - i) / 300);
  }
  return out;
}

let audio: AudioContext | undefined;
let loaded: Promise<void> | undefined;
const clips = new Map<Clip, AudioBuffer>();

/** The recordings are read as soon as sound is allowed, so that the first move is not late. */
async function load(context: AudioContext) {
  for (const [name, url] of Object.entries(CLIPS)) {
    clips.set(name as Clip, await context.decodeAudioData(await (await fetch(url)).arrayBuffer()));
  }
}

const start = () => {
  if (audio || !soundOn()) return;
  try {
    audio = new AudioContext();
    loaded = load(audio).catch(() => {});
  } catch {
    // No sound on this device.
  }
};
// Browsers keep sound off until the first press.
if (typeof document !== 'undefined') for (const e of ['pointerdown', 'keydown']) document.addEventListener(e, start, { capture: true });

export function play(name: Sound) {
  if (!soundOn()) return;
  start();
  if (!audio) return;
  // A late knock would only confuse.
  if (audio.state !== 'running') return void audio.resume();
  if (!clips.size) return void loaded?.then(() => clips.size && play(name));
  for (const n of SOUNDS[name]) {
    const source = audio.createBufferSource();
    if ('clip' in n) source.buffer = clips.get(n.clip[Math.floor(Math.random() * n.clip.length)]) ?? null;
    else {
      const data = bell(n.bell, n.fade, audio.sampleRate);
      source.buffer = audio.createBuffer(1, data.length, audio.sampleRate);
      source.buffer.copyToChannel(data, 0);
    }
    const gain = audio.createGain();
    gain.gain.value = n.gain;
    source.connect(gain).connect(audio.destination);
    source.start(audio.currentTime + (n.at ?? 0));
  }
}
