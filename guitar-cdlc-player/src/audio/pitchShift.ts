import type { DecodedAudio } from '../workers/decode';

/** Splits a 16-bit interleaved WAV into float channels. */
export function wavToChannels(a: DecodedAudio): Float32Array[] {
  const pcm = new Int16Array(a.wav, a.dataOffset, a.frames * a.channels);
  const chs = Array.from({ length: a.channels }, () => new Float32Array(a.frames));
  for (let i = 0; i < a.frames; i++) for (let c = 0; c < a.channels; c++) chs[c][i] = pcm[i * a.channels + c] / 32768;
  return chs;
}

/** Encodes float channels as a canonical 16-bit WAV (same layout vgmstream produces). */
export function channelsToWav(chs: Float32Array[], sampleRate: number): DecodedAudio {
  const channels = chs.length;
  const frames = chs[0].length;
  const dataBytes = frames * channels * 2;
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
  const pcm = new Int16Array(buf, 44, frames * channels);
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      const v = chs[c][i];
      pcm[i * channels + c] = v >= 1 ? 32767 : v <= -1 ? -32768 : Math.round(v * 32767);
    }
  }
  return { wav: buf, sampleRate, channels, frames, dataOffset: 44 };
}

/**
 * WSOLA time-stretch (pitch preserved). `alpha` = output length / input length.
 * Frames of N samples are overlap-added at a fixed output hop; each analysis frame is chosen
 * within +/-delta of its nominal position to best continue the previous frame (waveform
 * similarity), which avoids the phasiness of plain overlap-add.
 */
export function wsola(chs: Float32Array[], alpha: number, N = 2048, delta = 512): Float32Array[] {
  const L = chs[0].length;
  const Hs = N / 2;
  const Ha = Hs / alpha;
  const outLen = Math.ceil(L * alpha);
  const out = chs.map(() => new Float32Array(outLen + N));
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const mono = new Float32Array(L);
  for (const c of chs) for (let i = 0; i < L; i++) mono[i] += c[i] / chs.length;
  const maxPos = Math.max(0, L - N);
  let prev = 0;
  for (let k = 0; k * Hs < outLen; k++) {
    let pos = Math.min(maxPos, Math.round(k * Ha));
    if (k > 0) {
      const natural = prev + Hs;
      let best = -Infinity;
      const lo = Math.max(0, pos - delta), hi = Math.min(maxPos, pos + delta);
      for (let p = lo; p <= hi; p += 4) {
        let xy = 0, yy = 1e-9;
        for (let j = 0; j < N - Hs; j += 4) {
          const a = mono[natural + j] ?? 0, b = mono[p + j];
          xy += a * b;
          yy += b * b;
        }
        const score = xy / Math.sqrt(yy);
        if (score > best) {
          best = score;
          pos = p;
        }
      }
    }
    const o = k * Hs;
    for (let c = 0; c < chs.length; c++) {
      const src = chs[c], dst = out[c];
      for (let j = 0; j < N && pos + j < L; j++) dst[o + j] += src[pos + j] * win[j];
    }
    prev = pos;
  }
  return out.map((x) => x.subarray(0, outLen));
}

/** Cubic (Catmull-Rom) resampling: reads input at `step` samples per output sample. */
export function resample(x: Float32Array, step: number, outLen: number): Float32Array {
  const y = new Float32Array(outLen);
  const n = x.length;
  const at = (i: number) => x[i < 0 ? 0 : i >= n ? n - 1 : i];
  for (let i = 0; i < outLen; i++) {
    const p = i * step;
    const j = Math.floor(p);
    const f = p - j;
    const p0 = at(j - 1), p1 = at(j), p2 = at(j + 1), p3 = at(j + 2);
    y[i] = p1 + 0.5 * f * (p2 - p0 + f * (2 * p0 - 5 * p1 + 4 * p2 - p3 + f * (3 * (p1 - p2) + p3 - p0)));
  }
  return y;
}

/** Shifts pitch by `semitones` while keeping the duration (so the chart stays in sync). */
export function pitchShift(chs: Float32Array[], semitones: number): Float32Array[] {
  if (semitones === 0) return chs.map((c) => c.slice());
  const r = 2 ** (semitones / 12);
  const L = chs[0].length;
  return wsola(chs, r).map((s) => resample(s, r, L));
}

export function pitchShiftAudio(a: DecodedAudio, semitones: number): DecodedAudio {
  return channelsToWav(pitchShift(wavToChannels(a), semitones), a.sampleRate);
}
