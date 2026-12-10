export type InputMode = 'usb' | 'acoustic' | 'unplugged' | 'none';
export type ViewMode = 'hybrid' | 'highway' | 'tab';
export type Lang = 'ja' | 'en';

/** Everything that depends on the input path is kept per mode (requirement: separate profiles). */
export interface InputProfile {
  deviceId: string;
  deviceLabel: string;
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
  /** Software input gain in dB. */
  gainDb: number;
  /** Measured ambient noise RMS (dBFS) and the gate derived from it. */
  noiseFloorDb: number;
  gateDb: number;
  /** Minimum MPM clarity for a pitch to count. */
  clarity: number;
  pitchToleranceCents: number;
  hitWindowMs: number;
  earlyWindowMs: number;
  lateWindowMs: number;
  /** End-to-end judgement latency (song output -> ears -> guitar -> input -> detector). */
  inputOffsetMs: number;
  /** Use FFT/harmonic analysis (needed for mic modes and chords). */
  spectral: boolean;
  /** Subtract the known song signal (reference) from the input spectrum. */
  bleedSuppression: boolean;
  bleedDelayMs: number;
  /** Coupling gain from song PCM spectrum to input spectrum (measured). */
  bleedGain: number;
  /** Salience over (noise + predicted bleed) required for a note to count. */
  salienceRatio: number;
  calibratedAt: number;
}

export interface Settings {
  version: 1;
  lang: Lang;
  inputMode: InputMode;
  profiles: Record<Exclude<InputMode, 'none'>, InputProfile>;
  outputOffsetMs: number;
  visualOffsetMs: number;
  viewMode: ViewMode;
  highwaySplit: number;
  tabZoom: number;
  tabPaged: boolean;
  noteSpeed: number;
  songVolume: number;
  playbackRate: number;
  countIn: boolean;
  metronome: boolean;
  metronomeVolume: number;
  judgeEnabled: boolean;
  chordJudge: boolean;
  autoPause: boolean;
  browserMonitoring: boolean;
  monitorVolume: number;
  a4: number;
  leftHanded: boolean;
  /** Highway: false = low string on top (looking down at the guitar); true = TAB order. */
  invertStrings: boolean;
  /** Chord diagrams: visible + size multiplier (base = 15 % of the stage width). */
  showDiagrams: boolean;
  diagramScale: number;
  /** Real-time judging debug panel. */
  debug: boolean;
  onboarded: boolean;
}

const baseProfile: InputProfile = {
  deviceId: '',
  deviceLabel: '',
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  gainDb: 0,
  noiseFloorDb: -70,
  gateDb: -55,
  clarity: 0.85,
  pitchToleranceCents: 50,
  hitWindowMs: 90,
  earlyWindowMs: 200,
  lateWindowMs: 220,
  inputOffsetMs: 60,
  spectral: true,
  bleedSuppression: false,
  bleedDelayMs: 40,
  bleedGain: 0,
  salienceRatio: 3,
  calibratedAt: 0,
};

export function defaultSettings(): Settings {
  return {
    version: 1,
    lang: typeof navigator !== 'undefined' && navigator.language?.startsWith('ja') ? 'ja' : 'en',
    inputMode: 'usb',
    profiles: {
      usb: { ...baseProfile },
      // Raw (unamplified) instruments through the built-in mic: quieter, noisier, song bleed.
      acoustic: { ...baseProfile, gainDb: 6, gateDb: -58, clarity: 0.75, inputOffsetMs: 70, bleedSuppression: true, salienceRatio: 3.5 },
      unplugged: { ...baseProfile, gainDb: 18, gateDb: -62, clarity: 0.7, inputOffsetMs: 70, bleedSuppression: true, salienceRatio: 3 },
    },
    outputOffsetMs: 0,
    visualOffsetMs: 0,
    viewMode: 'hybrid',
    highwaySplit: 0.68,
    tabZoom: 1,
    tabPaged: false,
    noteSpeed: 1,
    songVolume: 0.9,
    playbackRate: 1,
    countIn: true,
    metronome: false,
    metronomeVolume: 0.6,
    judgeEnabled: true,
    chordJudge: true,
    autoPause: false,
    browserMonitoring: false,
    monitorVolume: 0.8,
    a4: 440,
    leftHanded: false,
    invertStrings: false,
    showDiagrams: true,
    diagramScale: 1,
    debug: false,
    onboarded: false,
  };
}

// Namespaced: GitHub Pages serves every project of a user from the same origin.
const KEY = 'gcp.settings.v1';

function merge<T extends object>(base: T, saved: unknown): T {
  if (!saved || typeof saved !== 'object') return base;
  const out = { ...base } as Record<string, unknown>;
  for (const [k, v] of Object.entries(saved as Record<string, unknown>)) {
    const b = (base as Record<string, unknown>)[k];
    if (b === undefined) continue;
    if (b && typeof b === 'object' && !Array.isArray(b)) out[k] = merge(b as object, v);
    else if (typeof v === typeof b) out[k] = v;
  }
  return out as T;
}

type Listener = (s: Settings) => void;

class SettingsStore {
  private value: Settings;
  private listeners = new Set<Listener>();

  constructor() {
    let saved: unknown = null;
    try {
      saved = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? 'null');
    } catch {
      saved = null;
    }
    this.value = merge(defaultSettings(), saved);
  }

  get(): Settings {
    return this.value;
  }

  profile(mode: InputMode = this.value.inputMode): InputProfile | null {
    return mode === 'none' ? null : this.value.profiles[mode];
  }

  update(patch: Partial<Settings>): void {
    this.value = { ...this.value, ...patch };
    this.save();
  }

  updateProfile(mode: Exclude<InputMode, 'none'>, patch: Partial<InputProfile>): void {
    this.value = { ...this.value, profiles: { ...this.value.profiles, [mode]: { ...this.value.profiles[mode], ...patch } } };
    this.save();
  }

  replace(s: unknown): void {
    this.value = merge(defaultSettings(), s);
    this.save();
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private save(): void {
    try {
      globalThis.localStorage?.setItem(KEY, JSON.stringify(this.value));
    } catch {
      /* storage full / private mode */
    }
    for (const l of this.listeners) l(this.value);
  }
}

export const settings = new SettingsStore();
