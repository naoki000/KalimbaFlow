/// <reference lib="webworker" />
import { pitchShiftAudio } from '../audio/pitchShift';
import type { DecodedAudio } from './decode';

self.onmessage = (ev: MessageEvent<{ audio: DecodedAudio; semitones: number }>) => {
  try {
    const out = pitchShiftAudio(ev.data.audio, ev.data.semitones);
    (self as unknown as Worker).postMessage({ audio: out }, [out.wav]);
  } catch (e) {
    (self as unknown as Worker).postMessage({ error: String((e as Error)?.message ?? e) });
  }
};
