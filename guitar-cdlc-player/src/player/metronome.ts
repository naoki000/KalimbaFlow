import { audioContext } from '../audio/context';

/** Short synthesized click (no samples / third-party assets). */
export function click(when: number, accent: boolean, volume: number): void {
  const ctx = audioContext();
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = accent ? 1760 : 1175;
  gain.gain.setValueAtTime(0, when);
  gain.gain.linearRampToValueAtTime(volume, when + 0.002);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.06);
  osc.connect(gain).connect(ctx.destination);
  osc.start(when);
  osc.stop(when + 0.08);
}

/** Converts a song time to AudioContext time using the shared song clock. */
export function songToCtxTime(songTime: number, songNow: number, rate: number): number {
  return audioContext().currentTime + (songTime - songNow) / rate;
}

/** Schedules clicks for chart beats slightly ahead of time, driven by the song clock. */
export class Metronome {
  private scheduledUntil = -Infinity;

  constructor(private beats: { time: number; downbeat: boolean }[]) {}

  reset(from: number): void {
    this.scheduledUntil = from - 0.001;
  }

  update(songNow: number, rate: number, volume: number, outputOffsetSec: number): void {
    const horizon = songNow + 0.15 * rate;
    for (const b of this.beats) {
      if (b.time <= this.scheduledUntil) continue;
      if (b.time > horizon) break;
      const when = songToCtxTime(b.time, songNow, rate) + outputOffsetSec;
      if (when > audioContext().currentTime) click(when, b.downbeat, volume);
      this.scheduledUntil = b.time;
    }
  }
}
