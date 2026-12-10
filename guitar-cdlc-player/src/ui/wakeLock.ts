/** Screen Wake Lock (Safari 16.4+/Chrome); silently ignored where unsupported. */
export class WakeLock {
  private sentinel: { release(): Promise<void> } | null = null;
  private wanted = false;
  private readonly onVis = () => {
    if (this.wanted && document.visibilityState === 'visible' && !this.sentinel) void this.acquire();
  };

  constructor() {
    document.addEventListener('visibilitychange', this.onVis);
  }

  async acquire(): Promise<void> {
    this.wanted = true;
    const wl = (navigator as unknown as { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void>; addEventListener(t: string, f: () => void): void }> } }).wakeLock;
    if (!wl || this.sentinel) return;
    try {
      const s = await wl.request('screen');
      s.addEventListener('release', () => (this.sentinel = null));
      this.sentinel = s;
    } catch {
      /* not allowed (e.g. low power mode) */
    }
  }

  release(): void {
    this.wanted = false;
    void this.sentinel?.release();
    this.sentinel = null;
  }
}
