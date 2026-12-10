import { Tech, type NoteGem, type PlayChart } from '../types/song';

export function gemText(g: NoteGem): string {
  if (g.tech & Tech.FretHandMute) return 'x';
  if (g.tech & Tech.Harmonic) return `<${g.fret}>`;
  return String(g.fret);
}

/**
 * Monotonic time -> x mapping for TAB. Spacing follows real time (pixels per second) but every
 * pair of neighbouring notes gets at least enough room for their fret numbers, so dense passages
 * never overlap (overlapping number boxes used to hide the second digit: "12 12 12" -> "1 1 1").
 * Bar lines and the playhead use the same mapping, so TAB stays exactly in sync with the song.
 */
export class TabLayout {
  readonly times: Float64Array;
  readonly xs: Float64Array;

  constructor(chart: PlayChart, readonly pps: number, charWidth: number, pad = 8) {
    type K = { t: number; w: number };
    const keys: K[] = [];
    for (const e of chart.events) {
      const w = Math.max(...e.gems.map((g) => gemText(g).length)) * charWidth + pad;
      const last = keys[keys.length - 1];
      if (last && Math.abs(last.t - e.time) < 0.001) last.w = Math.max(last.w, w);
      else keys.push({ t: e.time, w });
    }
    for (const b of chart.beats) keys.push({ t: b.time, w: 0 });
    keys.sort((a, b) => a.t - b.t || b.w - a.w);
    const merged: K[] = [];
    for (const k of keys) {
      const last = merged[merged.length - 1];
      if (last && Math.abs(last.t - k.t) < 0.001) last.w = Math.max(last.w, k.w);
      else merged.push({ ...k });
    }
    this.times = new Float64Array(merged.length);
    this.xs = new Float64Array(merged.length);
    let x = 0;
    let prevNote: K | null = null;
    let prevNoteX = 0;
    merged.forEach((k, i) => {
      if (i > 0) x += (k.t - merged[i - 1].t) * pps;
      if (k.w > 0) {
        if (prevNote) x = Math.max(x, prevNoteX + (prevNote.w + k.w) / 2);
        prevNote = k;
        prevNoteX = x;
      }
      this.times[i] = k.t;
      this.xs[i] = x;
    });
  }

  x(t: number): number {
    const { times, xs, pps } = this;
    const n = times.length;
    if (n === 0) return t * pps;
    if (t <= times[0]) return xs[0] + (t - times[0]) * pps;
    if (t >= times[n - 1]) return xs[n - 1] + (t - times[n - 1]) * pps;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (times[m] <= t) lo = m;
      else hi = m;
    }
    const f = (t - times[lo]) / (times[hi] - times[lo]);
    return xs[lo] + (xs[hi] - xs[lo]) * f;
  }

  t(x: number): number {
    const { times, xs, pps } = this;
    const n = xs.length;
    if (n === 0) return x / pps;
    if (x <= xs[0]) return times[0] + (x - xs[0]) / pps;
    if (x >= xs[n - 1]) return times[n - 1] + (x - xs[n - 1]) / pps;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (xs[m] <= x) lo = m;
      else hi = m;
    }
    const span = xs[hi] - xs[lo];
    return span > 0 ? times[lo] + ((x - xs[lo]) / span) * (times[hi] - times[lo]) : times[lo];
  }
}
