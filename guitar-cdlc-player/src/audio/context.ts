let ctx: AudioContext | null = null;

/** Single shared AudioContext (metronome, input analysis, test tones). */
export function audioContext(): AudioContext {
  if (!ctx || ctx.state === 'closed') {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx = new AC({ latencyHint: 'interactive' });
  }
  return ctx;
}

/** Must be called from a user gesture on iOS. */
export async function unlockAudio(): Promise<AudioContext> {
  const c = audioContext();
  if (c.state !== 'running') await c.resume().catch(() => undefined);
  return c;
}

/** Safari 17+: request play-and-record so playback and mic capture can run together. */
export function setAudioSession(type: 'playback' | 'play-and-record' | 'auto'): void {
  const s = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
  if (s) {
    try {
      s.type = type;
    } catch {
      /* unsupported */
    }
  }
}
