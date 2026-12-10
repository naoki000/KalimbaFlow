import type { DecodedAudio } from '../workers/decode';

type MediaWithPitch = HTMLAudioElement & { preservesPitch?: boolean; webkitPreservesPitch?: boolean; mozPreservesPitch?: boolean };

/**
 * Plays the decoded song and provides THE single song timeline used by the renderer, the judge
 * and the metronome (no independent timers). The media element's coarse currentTime is
 * smoothed with performance.now() extrapolation.
 */
export class SongPlayer {
  readonly el: MediaWithPitch;
  private url: string;
  private anchorSong = 0;
  private anchorPerf = 0;
  private playingState = false;
  private rate = 1;
  private lastRaw = -1;
  /** performance.now() of the last discontinuity (seek/loop); older input frames are discarded. */
  lastDiscontinuity = 0;
  onEnded: (() => void) | null = null;

  constructor(readonly audio: DecodedAudio) {
    this.url = URL.createObjectURL(new Blob([audio.wav], { type: 'audio/wav' }));
    this.el = new Audio() as MediaWithPitch;
    this.el.preload = 'auto';
    this.el.src = this.url;
    this.el.preservesPitch = true;
    this.el.webkitPreservesPitch = true;
    this.el.mozPreservesPitch = true;
    this.el.setAttribute('playsinline', '');
    this.el.addEventListener('playing', () => this.reanchor());
    this.el.addEventListener('pause', () => {
      this.playingState = false;
      this.anchorSong = this.el.currentTime;
      this.anchorPerf = performance.now();
    });
    this.el.addEventListener('seeked', () => this.reanchor());
    this.el.addEventListener('ended', () => {
      this.playingState = false;
      this.onEnded?.();
    });
  }

  get duration(): number {
    return this.audio.frames / this.audio.sampleRate;
  }

  get playing(): boolean {
    return this.playingState;
  }

  get playbackRate(): number {
    return this.rate;
  }

  private reanchor(): void {
    this.anchorSong = this.el.currentTime;
    this.anchorPerf = performance.now();
    this.playingState = !this.el.paused;
  }

  async ready(): Promise<void> {
    if (this.el.readyState >= 2) return;
    await new Promise<void>((resolve, reject) => {
      const ok = () => {
        cleanup();
        resolve();
      };
      const bad = () => {
        cleanup();
        reject(new Error('Audio element could not load the decoded song'));
      };
      const cleanup = () => {
        this.el.removeEventListener('canplay', ok);
        this.el.removeEventListener('error', bad);
      };
      this.el.addEventListener('canplay', ok);
      this.el.addEventListener('error', bad);
      this.el.load();
    });
  }

  async play(): Promise<void> {
    await this.el.play();
    this.reanchor();
    this.playingState = true;
  }

  pause(): void {
    this.el.pause();
  }

  seek(t: number): void {
    const clamped = Math.max(0, Math.min(this.duration - 0.05, t));
    this.el.currentTime = clamped;
    this.anchorSong = clamped;
    this.anchorPerf = performance.now();
    this.lastDiscontinuity = this.anchorPerf;
  }

  setRate(r: number): void {
    this.anchorSong = this.time();
    this.anchorPerf = performance.now();
    this.rate = r;
    this.el.playbackRate = r;
    this.el.defaultPlaybackRate = r;
  }

  setVolume(v: number): void {
    this.el.volume = Math.max(0, Math.min(1, v));
  }

  /** Song time at a performance.now() timestamp (default: now). */
  time(perf = performance.now()): number {
    if (!this.playingState) return this.anchorSong;
    return this.anchorSong + ((perf - this.anchorPerf) / 1000) * this.rate;
  }

  /** Call once per animation frame: gently slews the extrapolated clock toward the media clock. */
  tick(): void {
    if (!this.playingState) return;
    const raw = this.el.currentTime;
    if (raw === this.lastRaw) return;
    this.lastRaw = raw;
    const now = performance.now();
    const pred = this.time(now);
    const err = raw - pred;
    if (Math.abs(err) > 0.12) {
      this.anchorSong = raw;
      this.anchorPerf = now;
    } else {
      this.anchorSong = pred + err * 0.08;
      this.anchorPerf = now;
    }
  }

  destroy(): void {
    this.el.pause();
    this.el.removeAttribute('src');
    this.el.load();
    URL.revokeObjectURL(this.url);
  }
}
