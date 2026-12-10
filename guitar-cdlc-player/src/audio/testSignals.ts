import type { DecodedAudio } from '../workers/decode';

/** Builds an in-memory 16-bit stereo WAV (same format vgmstream outputs) from mono samples. */
export function makeWav(mono: Float32Array, sampleRate: number): DecodedAudio {
  const channels = 2;
  const dataBytes = mono.length * channels * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const dv = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  dv.setUint32(4, 36 + dataBytes, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, channels, true);
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * channels * 2, true);
  dv.setUint16(32, channels * 2, true);
  dv.setUint16(34, 16, true);
  str(36, 'data');
  dv.setUint32(40, dataBytes, true);
  for (let i = 0; i < mono.length; i++) {
    const v = Math.max(-1, Math.min(1, mono[i])) * 32767;
    dv.setInt16(44 + i * 4, v, true);
    dv.setInt16(46 + i * 4, v, true);
  }
  return { wav: buf, sampleRate, channels, frames: mono.length, dataOffset: 44 };
}

function addTone(x: Float32Array, sr: number, start: number, freq: number, amp: number, dur: number): void {
  const s0 = Math.floor(start * sr);
  for (let i = 0; i < dur * sr && s0 + i < x.length; i++) {
    const t = i / sr;
    const env = Math.min(1, i / 64) * Math.exp(-t * 2.5);
    let v = 0;
    for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * freq * h * t) / (h * 1.3);
    x[s0 + i] += amp * env * v;
  }
}

const f = (m: number) => 440 * 2 ** ((m - 69) / 12);

/** A short band-like passage (guitar chords + bass + hats) used to measure speaker bleed. */
export function bleedTestPassage(sr = 48000): { audio: DecodedAudio; notes: { time: number; midi: number }[] } {
  const dur = 8;
  const x = new Float32Array(sr * dur);
  const notes: { time: number; midi: number }[] = [];
  const chords = [[52, 56, 59, 64], [57, 61, 64, 69], [55, 59, 62, 67], [50, 57, 62, 66]];
  for (let bar = 0; bar < 4; bar++) {
    const t0 = 0.5 + bar * 1.8;
    chords[bar].forEach((m) => {
      addTone(x, sr, t0, f(m), 0.08, 1.7);
      notes.push({ time: t0, midi: m });
    });
    addTone(x, sr, t0, f(chords[bar][0] - 12), 0.18, 0.8);
    addTone(x, sr, t0 + 0.9, f(chords[bar][0] - 12), 0.15, 0.8);
    for (let k = 0; k < 4; k++) {
      const s0 = Math.floor((t0 + k * 0.45) * sr);
      let seed = 7 + k;
      for (let i = 0; i < 2000 && s0 + i < x.length; i++) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        x[s0 + i] += 0.05 * Math.exp(-i / 300) * ((seed / 0x7fffffff) * 2 - 1);
      }
    }
  }
  return { audio: makeWav(x, sr), notes };
}

/** Click track for the latency test: `count` clicks every `interval` s after a 1.5 s lead-in. */
export function clickTrack(count = 8, interval = 0.8, sr = 48000): { audio: DecodedAudio; clicks: number[] } {
  const clicks = Array.from({ length: count }, (_, i) => 1.5 + i * interval);
  const x = new Float32Array(Math.ceil((clicks[clicks.length - 1] + 1.5) * sr));
  for (const c of clicks) {
    const s0 = Math.floor(c * sr);
    for (let i = 0; i < 1500; i++) x[s0 + i] += 0.6 * Math.exp(-i / 250) * Math.sin((2 * Math.PI * 1500 * i) / sr);
  }
  return { audio: makeWav(x, sr), clicks };
}
