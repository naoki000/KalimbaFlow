import { centsBetween } from '../audio/notes';
import { bandPeak, fromDb, harmonicSalience } from '../audio/dsp';
import type { InputMode, InputProfile } from '../settings/settings';
import { Tech, type PlayChart, type PlayEvent } from '../types/song';
import { expectedPitch, gemKind, type ExpectedPitch } from './expected';

export type Verdict = 'hit' | 'early' | 'late' | 'partial' | 'miss' | 'unjudged';
export type UnjudgedReason = 'technique' | 'bleed' | 'chord-off' | 'no-spectrum';
/** Why an expected note was not found (debug mode shows these; never inferred from mere input presence). */
export type MissReason = 'quiet' | 'unclear' | 'wrong-pitch' | 'octave' | 'no-attack' | 'weak-evidence' | 'chord-incomplete';

export interface NoteResult {
  event: PlayEvent;
  verdict: Verdict;
  /** Real-time milliseconds (negative = early). */
  offsetMs?: number;
  matched?: number;
  expected?: number;
  confidence: number;
  reason?: UnjudgedReason;
  missReason?: MissReason;
  /** Closest confident detection during the window (Hz) and its cent difference to the target. */
  detectedFreq?: number;
  detectedCents?: number;
  expectedFreq?: number;
}

export interface JudgeFrame {
  /** Chart time at which the detected sound was produced (offset-corrected). */
  songTime: number;
  rms: number;
  freq: number;
  clarity: number;
  spectrum?: Float32Array;
  binHz?: number;
  /** Predicted song bleed in the same bins (already scaled by the coupling gain). */
  bleed?: Float32Array;
}

export interface JudgeConfig {
  mode: InputMode;
  profile: InputProfile;
  a4: number;
  rate: number;
  chordJudge: boolean;
}

interface Target {
  event: PlayEvent;
  kind: 'single' | 'chord' | 'muted' | 'unsupported';
  pitches: ExpectedPitch[];
  baseline: number[];
  bestMatched: number;
  bestConfidence: number;
  bleedDominated: number;
  /** Consecutive spectrum frames with evidence (attack frames smear the spectrum). */
  streak: number;
  prevMatched: number;
  frames: number;
  loudFrames: number;
  confidentFrames: number;
  closestFreq: number;
  closestDt: number;
  closestCents: number;
  matchedNoAttack: number;
  maxRatio: number;
  done: boolean;
}

const SALIENCE_FLOOR_WEIGHT = 3;

export function spectralFloor(spec: Float32Array, binHz: number): number {
  const lo = Math.max(1, Math.floor(70 / binHz));
  const hi = Math.min(spec.length - 1, Math.ceil(2500 / binHz));
  const step = Math.max(1, Math.floor((hi - lo) / 256));
  const vals: number[] = [];
  for (let i = lo; i < hi; i += step) vals.push(spec[i]);
  vals.sort((a, b) => a - b);
  return vals[Math.floor(vals.length / 2)] ?? 0;
}

/**
 * Evidence ratio for a pitch, after spectral subtraction of the predicted song bleed:
 * residual harmonic salience over (spectral floor + uncertainty of the bleed estimate).
 * With `octaveCheck`, energy at f/2 and 3f/2 that is not explained by bleed (i.e. a lower
 * note an octave below is actually sounding) suppresses the evidence (octave-error guard).
 */
export function pitchEvidence(f: JudgeFrame, p: ExpectedPitch, floor: number, octaveCheck = false): { ratio: number; bleedShare: number; fundamental: boolean } {
  if (!f.spectrum || !f.binHz) return { ratio: 0, bleedShare: 0, fundamental: false };
  const spec = f.spectrum, hz = f.binHz;
  const resid = (fr: number, cents = 35) => Math.max(0, bandPeak(spec, hz, fr, cents) - (f.bleed ? bandPeak(f.bleed, hz, fr, cents) : 0));
  const salAt = (fr: number) => harmonicSalience(spec, hz, fr);
  let sal = salAt(p.freq);
  let freq = p.freq;
  if (p.max > p.freq * 1.01) {
    const s2 = salAt(p.max);
    if (s2 > sal) {
      sal = s2;
      freq = p.max;
    }
  }
  const bleed = f.bleed ? harmonicSalience(f.bleed, hz, freq) : 0;
  // A single shared overtone is not evidence: at least 2 of the first 3 harmonics must be real
  // (bleed-subtracted) peaks, relative to the strongest peak in the frame.
  const strongest = maxPeak(spec, hz);
  const need = Math.max(4 * floor, 0.04 * strongest);
  const h = [resid(freq, 45), resid(freq * 2), resid(freq * 3)];
  if (h.filter((v) => v > need).length < 2) return { ratio: 0, bleedShare: bleed / (sal + 1e-7), fundamental: h[0] > need };
  const noise = SALIENCE_FLOOR_WEIGHT * floor;
  const residual = Math.max(0, sal - bleed);
  let ratio = residual / (noise + 0.5 * bleed + 1e-7);
  if (octaveCheck) {
    const fund = h[0];
    const sub = Math.min(resid(freq / 2), resid(freq * 1.5));
    if (fund > 0 && sub > 0.35 * fund) ratio = 0; // the lower octave is what is actually sounding
  }
  return { ratio, bleedShare: bleed / (sal + 1e-7), fundamental: h[0] > need };
}

function maxPeak(spec: Float32Array, binHz: number): number {
  const hi = Math.min(spec.length, Math.ceil(5000 / binHz));
  let m = 0;
  for (let i = Math.floor(50 / binHz); i < hi; i++) if (spec[i] > m) m = spec[i];
  return m;
}

export function pitchMatches(freq: number, p: ExpectedPitch, tolCents: number): boolean {
  if (freq <= 0) return false;
  if (freq >= p.min / 2 ** (tolCents / 1200) && freq <= p.max * 2 ** (tolCents / 1200)) return true;
  return Math.abs(centsBetween(freq, p.freq)) <= tolCents;
}

/**
 * Note judge driven by the chart: for every expected event it looks for evidence of the
 * expected pitch(es) in the input frames that fall inside the event's timing window.
 */
export class Judge {
  private targets: Target[] = [];
  private next = 0;
  private rmsHistory: { t: number; rms: number }[] = [];
  private lastOnset = -Infinity;
  private lastPitchOnset = -Infinity;
  private lastMidi = NaN;
  private blockUntil = new Map<number, number>();
  private readonly listeners = new Set<(r: NoteResult) => void>();

  constructor(private readonly chart: PlayChart, private cfg: JudgeConfig) {
    this.build();
  }

  onResult(fn: (r: NoteResult) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  setConfig(cfg: Partial<JudgeConfig>): void {
    this.cfg = { ...this.cfg, ...cfg };
  }

  private build(): void {
    this.targets = [];
    for (const event of this.chart.events) {
      const gems = event.gems.filter((g) => !(g.tech & (Tech.LinkedChild | Tech.Ignore)));
      if (gems.length === 0) continue; // linked continuations are not struck
      const kinds = gems.map(gemKind);
      const pitched = gems.filter((_, i) => kinds[i] === 'pitched');
      let kind: Target['kind'];
      if (kinds.every((k) => k === 'muted')) kind = 'muted';
      else if (pitched.length === 0) kind = 'unsupported';
      else kind = pitched.length >= 2 ? 'chord' : 'single';
      const pitches = pitched.map((g) => expectedPitch(g, this.chart, this.cfg.a4));
      this.targets.push({ event, kind, pitches, baseline: pitches.map(() => Infinity), bestMatched: 0, bestConfidence: 0, bleedDominated: 0, streak: 0, prevMatched: 0, frames: 0, loudFrames: 0, confidentFrames: 0, closestFreq: 0, closestDt: Infinity, closestCents: Infinity, matchedNoAttack: 0, maxRatio: 0, done: false });
    }
  }

  /** Restart judging from a song position (seek / loop). */
  reset(fromTime: number): void {
    this.build();
    this.next = 0;
    while (this.next < this.targets.length && this.targets[this.next].event.time < fromTime) {
      this.targets[this.next].done = true;
      this.next++;
    }
    this.rmsHistory = [];
    this.lastOnset = -Infinity;
    this.lastPitchOnset = -Infinity;
    this.lastMidi = NaN;
    this.blockUntil.clear();
  }

  get windows() {
    const r = this.cfg.rate;
    const p = this.cfg.profile;
    return { early: (p.earlyWindowMs / 1000) * r, late: (p.lateWindowMs / 1000) * r, hit: (p.hitWindowMs / 1000) * r };
  }

  feed(f: JudgeFrame): void {
    const p = this.cfg.profile;
    const gate = fromDb(p.gateDb);
    // Onset tracking on input energy.
    this.rmsHistory.push({ t: f.songTime, rms: f.rms });
    const horizon = 0.12 * this.cfg.rate;
    while (this.rmsHistory.length && this.rmsHistory[0].t < f.songTime - horizon) this.rmsHistory.shift();
    const recentMin = Math.min(...this.rmsHistory.map((h) => h.rms));
    if (f.rms >= gate && f.rms > recentMin * 1.8) this.lastOnset = f.songTime;
    // Pitch-change onsets catch legato notes and note changes without a new pick attack.
    if (f.rms >= gate && f.clarity >= p.clarity && f.freq > 0) {
      const m = Math.round(12 * Math.log2(f.freq / 440));
      if (m !== this.lastMidi) {
        this.lastMidi = m;
        this.lastPitchOnset = f.songTime;
      }
    } else if (f.rms < gate) this.lastMidi = NaN;

    const { early, late } = this.windows;
    const floor = f.spectrum && f.binHz ? spectralFloor(f.spectrum, f.binHz) : 0;
    const mic = this.cfg.mode === 'acoustic' || this.cfg.mode === 'unplugged';
    const recentOnset = f.songTime - this.lastOnset < 0.1 * this.cfg.rate;
    const recentPitchOnset = f.songTime - this.lastPitchOnset < 0.1 * this.cfg.rate;

    for (let i = this.next; i < this.targets.length; i++) {
      const t = this.targets[i];
      if (t.event.time - early > f.songTime) break;
      if (t.done || f.songTime > t.event.time + late) continue;
      t.frames++;
      if (f.rms >= gate) t.loudFrames++;
      if (f.rms >= gate && f.clarity >= p.clarity && f.freq > 0 && t.pitches[0]) {
        t.confidentFrames++;
        // Report what was sounding right after the expected attack (not the "closest" pitch,
        // which could be a neighbouring note still ringing).
        const dt = Math.abs(f.songTime - (t.event.time + 0.04 * this.cfg.rate));
        if (dt < t.closestDt) {
          t.closestDt = dt;
          t.closestFreq = f.freq;
          t.closestCents = t.pitches.map((pp) => centsBetween(f.freq, pp.freq)).reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a));
        }
      }
      if (t.kind === 'unsupported') continue;
      if (t.kind === 'muted') {
        if (recentOnset && f.rms >= gate) this.finish(t, 'match', this.lastOnset, 1, 1, 1);
        continue;
      }
      const key = Math.round(t.pitches[0].midi);
      if ((this.blockUntil.get(key) ?? -Infinity) > f.songTime) continue;
      // Mic modes decide only on frames that carry a spectrum (bleed must be checked).
      if (mic && p.spectral && !f.spectrum) continue;

      if (t.kind === 'single') {
        const pitch = t.pitches[0];
        const tol = p.pitchToleranceCents;
        const ev = pitchEvidence(f, pitch, floor, true);
        if (ev.bleedShare > 0.6) t.bleedDominated++;
        t.baseline[0] = Math.min(t.baseline[0], ev.ratio);
        const loud = f.rms >= gate;
        const confident = loud && f.clarity >= p.clarity && f.freq > 0;
        const mpm = confident && pitchMatches(f.freq, pitch, tol);
        // MPM hears an octave below: the player is playing the lower octave.
        const mpmLower = confident && !mpm && pitchMatches(f.freq * 2, pitch, tol);
        // MPM an octave above: a detector error only if the expected fundamental is really present.
        const octave = confident && !mpm && pitchMatches(f.freq / 2, pitch, tol) && ev.fundamental && ev.ratio >= p.salienceRatio;
        // In a clean (USB) signal a confident reading of a different note outranks spectral evidence.
        const otherNote = confident && !mpm && !octave && (!mic || ev.bleedShare < 0.3);
        const vetoed = mpmLower || otherNote;
        const spectralNow = loud && !vetoed && ev.ratio >= p.salienceRatio && (!mic || recentOnset || ev.ratio >= 1.6 * t.baseline[0]);
        if (f.spectrum || vetoed) t.streak = spectralNow ? t.streak + 1 : 0;
        const spectral = spectralNow && t.streak >= 2;
        const legato = t.event.gems.some((g) => g.tech & (Tech.HammerOn | Tech.PullOff | Tech.Slide | Tech.Tap));
        const attacked = recentOnset || recentPitchOnset || legato;
        let match: boolean;
        if (mic) match = spectral || (mpm && ev.bleedShare < 0.3 && attacked);
        else match = ((mpm || octave) && attacked) || (p.spectral && spectral && recentOnset);
        const at = recentOnset ? this.lastOnset : recentPitchOnset ? this.lastPitchOnset : f.songTime;
        t.maxRatio = Math.max(t.maxRatio, ev.ratio);
        if (!match && (mpm || spectralNow) && !attacked) t.matchedNoAttack++;
        if (match) this.finish(t, 'match', at, 1, 1, Math.min(1, Math.max(f.clarity, ev.ratio / (2 * p.salienceRatio))));
        continue;
      }

      // Chord (experimental): count expected pitches with spectral evidence.
      if (!this.cfg.chordJudge) continue;
      if (!f.spectrum) {
        if (f.rms >= gate && f.clarity >= p.clarity && t.pitches.some((x) => pitchMatches(f.freq, x, p.pitchToleranceCents))) {
          t.bestMatched = Math.max(t.bestMatched, 1);
          t.bestConfidence = Math.max(t.bestConfidence, 0.3);
        }
        continue;
      }
      if (f.rms < gate) continue;
      let matched = 0, conf = 0, bleedShare = 0;
      t.pitches.forEach((pp, k) => {
        const ev = pitchEvidence(f, pp, floor);
        t.baseline[k] = Math.min(t.baseline[k], ev.ratio);
        bleedShare += ev.bleedShare / t.pitches.length;
        const present = ev.ratio >= p.salienceRatio * 0.7 && (!mic || recentOnset || ev.ratio >= 1.5 * t.baseline[k]);
        if (present) matched++;
        conf += Math.min(1, ev.ratio / (p.salienceRatio * 1.5)) / t.pitches.length;
      });
      if (bleedShare > 0.6) t.bleedDominated++;
      // Only counts that persist over two spectrum frames (attack transients are broadband).
      const stable = Math.min(matched, t.prevMatched);
      t.prevMatched = matched;
      if (stable > t.bestMatched || (stable === t.bestMatched && stable > 0 && conf > t.bestConfidence)) {
        t.bestMatched = stable;
        t.bestConfidence = conf;
      }
      t.streak = matched === t.pitches.length ? t.streak + 1 : 0;
      if (t.streak >= 2 && (f.songTime - this.lastOnset < 0.15 * this.cfg.rate || !mic)) this.finish(t, 'match', recentOnset || mic ? this.lastOnset : f.songTime, matched, t.pitches.length, conf);
    }
  }

  /** Finalises events whose window has passed. Call every animation frame with the judge-time clock. */
  update(songTime: number): void {
    const { late } = this.windows;
    while (this.next < this.targets.length) {
      const t = this.targets[this.next];
      if (!t.done) {
        if (songTime <= t.event.time + late) break;
        this.finishMissed(t);
      }
      this.next++;
    }
  }

  private finishMissed(t: Target): void {
    if (t.kind === 'unsupported') return this.emit(t, { verdict: 'unjudged', reason: 'technique', confidence: 0 });
    if (t.kind === 'chord' && !this.cfg.chordJudge) return this.emit(t, { verdict: 'unjudged', reason: 'chord-off', confidence: 0 });
    const bleedy = t.frames > 0 && t.bleedDominated / t.frames > 0.5;
    if (t.kind === 'chord' && t.bestMatched >= Math.ceil(t.pitches.length / 2)) {
      return this.emit(t, { verdict: 'partial', matched: t.bestMatched, expected: t.pitches.length, confidence: t.bestConfidence });
    }
    if (bleedy) return this.emit(t, { verdict: 'unjudged', reason: 'bleed', confidence: 0 });
    this.emit(t, { verdict: 'miss', matched: t.bestMatched, expected: t.pitches.length, confidence: t.bestConfidence, ...this.missDiagnosis(t) });
  }

  /** Concrete reason for a MISS, based on what the detector actually saw during the window. */
  private missDiagnosis(t: Target): Pick<NoteResult, 'missReason' | 'detectedFreq' | 'detectedCents' | 'expectedFreq'> {
    const tol = this.cfg.profile.pitchToleranceCents;
    const base = { expectedFreq: t.pitches[0]?.freq, detectedFreq: t.closestFreq || undefined, detectedCents: Number.isFinite(t.closestCents) ? t.closestCents : undefined };
    let missReason: MissReason;
    if (t.kind === 'chord') missReason = 'chord-incomplete';
    else if (t.loudFrames === 0) missReason = 'quiet';
    else if (t.matchedNoAttack > 0) missReason = 'no-attack';
    else if (t.confidentFrames === 0) missReason = 'unclear';
    else if (Math.abs(Math.abs(t.closestCents) - 1200) < tol) missReason = 'octave';
    else if (Math.abs(t.closestCents) > tol) missReason = 'wrong-pitch';
    else missReason = 'weak-evidence';
    return { ...base, missReason };
  }

  /** First target still waiting for a verdict at `songTime` (debug read-out). */
  pending(songTime: number): { event: PlayEvent; pitches: ExpectedPitch[] } | null {
    const { late } = this.windows;
    for (let i = this.next; i < this.targets.length; i++) {
      const t = this.targets[i];
      if (t.done || t.event.time + late < songTime) continue;
      return { event: t.event, pitches: t.pitches };
    }
    return null;
  }

  private finish(t: Target, _kind: 'match', time: number, matched: number, expected: number, confidence: number): void {
    const { hit, early } = this.windows;
    time = Math.max(time, t.event.time - early);
    const off = time - t.event.time;
    const offsetMs = (off / this.cfg.rate) * 1000;
    const verdict: Verdict = Math.abs(off) <= hit ? 'hit' : off < 0 ? 'early' : 'late';
    // A detection can only satisfy one strike of the same pitch: block re-use until
    // halfway to the next event (or 80 ms).
    const nextEvent = this.chart.events[t.event.index + 1];
    const gap = nextEvent ? (nextEvent.time - t.event.time) / 2 : 0.08;
    if (t.pitches[0]) this.blockUntil.set(Math.round(t.pitches[0].midi), Math.max(time, t.event.time) + Math.min(gap, 0.08 * this.cfg.rate));
    this.emit(t, { verdict, offsetMs, matched, expected, confidence, expectedFreq: t.pitches[0]?.freq, detectedFreq: t.closestFreq || undefined, detectedCents: Number.isFinite(t.closestCents) ? t.closestCents : undefined });
  }

  private emit(t: Target, r: Omit<NoteResult, 'event'>): void {
    t.done = true;
    const result: NoteResult = { event: t.event, ...r };
    for (const l of this.listeners) l(result);
  }

  /** True when the frame contains the event's pitches (used by auto-pause "wait for note"). */
  frameSatisfies(event: PlayEvent, f: JudgeFrame): boolean {
    const p = this.cfg.profile;
    if (f.rms < fromDb(p.gateDb)) return false;
    const pitches = event.gems
      .filter((g) => gemKind(g) === 'pitched' && !(g.tech & (Tech.LinkedChild | Tech.Ignore)))
      .map((g) => expectedPitch(g, this.chart, this.cfg.a4));
    if (pitches.length === 0) return true;
    if (pitches.length === 1 && f.clarity >= p.clarity && pitchMatches(f.freq, pitches[0], p.pitchToleranceCents)) return true;
    if (!f.spectrum) return pitches.some((x) => pitchMatches(f.freq, x, p.pitchToleranceCents));
    const floor = spectralFloor(f.spectrum, f.binHz!);
    const ok = pitches.filter((x) => pitchEvidence(f, x, floor).ratio >= p.salienceRatio * 0.7).length;
    return ok >= Math.ceil(pitches.length * 0.75);
  }
}
