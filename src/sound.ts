import { getItem, setItem } from './store';

let audio: AudioContext | undefined;

export const soundOn = () => getItem('sound') !== 'off';
export const setSound = (on: boolean) => setItem('sound', on ? '' : 'off');

/** A wooden knock, made on the spot: a short burst of noise through a filter. A capture is lower and louder. */
export function knock(capture: boolean) {
  if (!soundOn()) return;
  try {
    audio ??= new AudioContext();
    // Browsers keep sound off until the first click; a late knock would only confuse.
    if (audio.state !== 'running') return void audio.resume();
    const length = 0.06;
    const buffer = audio.createBuffer(1, Math.ceil(audio.sampleRate * length), audio.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * Math.exp((-7 * i) / data.length);
    const source = audio.createBufferSource();
    source.buffer = buffer;
    const filter = audio.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = capture ? 650 : 1100;
    filter.Q.value = 1.4;
    const gain = audio.createGain();
    gain.gain.value = capture ? 0.9 : 0.55;
    source.connect(filter).connect(gain).connect(audio.destination);
    source.start();
  } catch {
    // No sound on this device.
  }
}
