import workletUrl from './pitch-worklet.ts?worker&url';
import { audioContext, setAudioSession } from './context';
import type { AnalysisFrame, AnalyzerConfig as WorkletConfig } from './analyzer';
import type { InputMode, InputProfile } from '../settings/settings';

export interface InputFrame extends AnalysisFrame {
  /** performance.now() timestamp corresponding to `time`. */
  perf: number;
}

export type InputStatus = 'idle' | 'starting' | 'running' | 'disconnected' | 'denied' | 'error';

export interface AppliedSettings {
  deviceId?: string;
  label: string;
  sampleRate?: number;
  channelCount?: number;
  echoCancellation?: boolean | string;
  noiseSuppression?: boolean | string;
  autoGainControl?: boolean | string;
  latency?: number;
}

const NUX_PATTERN = /nux|nme-?300|mg-?300/i;

export function isNuxDevice(label: string): boolean {
  return NUX_PATTERN.test(label);
}

type FrameListener = (f: InputFrame) => void;
type StatusListener = (s: InputStatus, detail?: string) => void;

export class AudioInput {
  status: InputStatus = 'idle';
  applied: AppliedSettings | null = null;
  mode: InputMode = 'none';
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;
  private monitor: GainNode | null = null;
  private workletLoaded = false;
  private frameListeners = new Set<FrameListener>();
  private statusListeners = new Set<StatusListener>();
  private wantedDeviceId = '';
  private profile: InputProfile | null = null;
  private config: Partial<WorkletConfig> = {};
  private reconnecting = false;

  constructor() {
    navigator.mediaDevices?.addEventListener?.('devicechange', () => void this.onDeviceChange());
  }

  onFrame(fn: FrameListener): () => void {
    this.frameListeners.add(fn);
    return () => this.frameListeners.delete(fn);
  }

  onStatus(fn: StatusListener): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  private setStatus(s: InputStatus, detail?: string): void {
    this.status = s;
    this.detail = detail ?? '';
    for (const l of this.statusListeners) l(s, detail);
  }

  /** Human-readable reason for the last error/disconnect. */
  detail = '';

  static async listDevices(): Promise<MediaDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  }

  /** Chooses the device for a mode: saved device, else NUX for USB, else a non-NUX (built-in) mic. */
  static pickDevice(devices: MediaDeviceInfo[], mode: InputMode, savedId: string): MediaDeviceInfo | undefined {
    const saved = devices.find((d) => d.deviceId === savedId && savedId);
    if (saved) return saved;
    if (mode === 'usb') return devices.find((d) => isNuxDevice(d.label)) ?? devices.find((d) => /usb/i.test(d.label));
    return devices.find((d) => !isNuxDevice(d.label) && !/usb/i.test(d.label));
  }

  private queue: Promise<void> = Promise.resolve();

  /** Serialised: overlapping start/stop calls (reconnect + user taps) never interleave. */
  start(mode: InputMode, profile: InputProfile): Promise<void> {
    const run = this.queue.then(() => this.startImpl(mode, profile));
    this.queue = run.catch(() => undefined);
    return run;
  }

  stop(): Promise<void> {
    const run = this.queue.then(() => this.stopImpl());
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async startImpl(mode: InputMode, profile: InputProfile): Promise<void> {
    await this.stopImpl();
    this.mode = mode;
    this.profile = profile;
    if (mode === 'none') {
      this.setStatus('idle');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      this.setStatus('error', 'getUserMedia unavailable (HTTPS required)');
      return;
    }
    this.setStatus('starting');
    setAudioSession('play-and-record');
    const ctx = audioContext();
    try {
      // First call may be needed just to obtain permission (device labels are hidden before).
      let devices = await AudioInput.listDevices();
      if (devices.every((d) => !d.label)) {
        const tmp = await navigator.mediaDevices.getUserMedia({ audio: true });
        tmp.getTracks().forEach((t) => t.stop());
        devices = await AudioInput.listDevices();
      }
      const device = AudioInput.pickDevice(devices, mode, profile.deviceId);
      this.wantedDeviceId = device?.deviceId ?? '';
      const constraints: MediaTrackConstraints = {
        echoCancellation: profile.echoCancellation,
        noiseSuppression: profile.noiseSuppression,
        autoGainControl: profile.autoGainControl,
        channelCount: { ideal: 2 },
        sampleRate: { ideal: ctx.sampleRate },
      };
      if (device?.deviceId) constraints.deviceId = { exact: device.deviceId };
      (constraints as Record<string, unknown>).latency = { ideal: 0 };
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
      const track = this.stream.getAudioTracks()[0];
      const s = track.getSettings() as MediaTrackSettings & { latency?: number };
      this.applied = {
        deviceId: s.deviceId,
        label: track.label || device?.label || 'Microphone',
        sampleRate: s.sampleRate,
        channelCount: s.channelCount,
        echoCancellation: s.echoCancellation,
        noiseSuppression: s.noiseSuppression,
        autoGainControl: s.autoGainControl,
        latency: s.latency,
      };
      track.addEventListener('ended', () => this.handleEnded());
      if (!this.workletLoaded) {
        await ctx.audioWorklet.addModule(workletUrl);
        this.workletLoaded = true;
      }
      if (ctx.state !== 'running') await ctx.resume().catch(() => undefined);
      this.source = ctx.createMediaStreamSource(this.stream);
      this.node = new AudioWorkletNode(ctx, 'gcp-pitch', { numberOfInputs: 1, numberOfOutputs: 1, channelCountMode: 'explicit', channelCount: 2 });
      this.node.port.onmessage = (ev: MessageEvent<AnalysisFrame>) => {
        const f = ev.data as InputFrame;
        f.perf = performance.now() - Math.max(0, ctx.currentTime - f.time) * 1000;
        for (const l of this.frameListeners) l(f);
      };
      this.source.connect(this.node);
      // Keep the analyser pulled by the graph on every engine (WebKit) via a silent sink.
      const sink = ctx.createGain();
      sink.gain.value = 0;
      this.node.connect(sink).connect(ctx.destination);
      this.monitor = ctx.createGain();
      this.monitor.gain.value = 0;
      this.source.connect(this.monitor).connect(ctx.destination);
      this.configure({ gain: 10 ** (profile.gainDb / 20), spectrum: profile.spectral, ...this.config });
      this.setStatus('running');
    } catch (e) {
      const err = e as DOMException;
      this.setStatus(err?.name === 'NotAllowedError' ? 'denied' : 'error', err?.message ?? String(e));
    }
  }

  configure(cfg: Partial<WorkletConfig>): void {
    this.config = { ...this.config, ...cfg };
    this.node?.port.postMessage(this.config);
  }

  setGainDb(db: number): void {
    this.configure({ gain: 10 ** (db / 20) });
  }

  /** Browser-side monitoring. OFF by default: MG-300 direct monitoring avoids double sound/feedback. */
  setMonitoring(on: boolean, volume = 0.8): void {
    if (this.monitor) this.monitor.gain.value = on ? volume : 0;
  }

  private handleEnded(): void {
    if (this.status === 'running') this.setStatus('disconnected', this.applied?.label);
  }

  private async onDeviceChange(): Promise<void> {
    if (this.reconnecting || !this.profile || this.mode === 'none') return;
    const devices = await AudioInput.listDevices();
    const present = !this.wantedDeviceId || devices.some((d) => d.deviceId === this.wantedDeviceId);
    const track = this.stream?.getAudioTracks()[0];
    if (this.status === 'running' && (!present || track?.readyState === 'ended')) {
      this.setStatus('disconnected', this.applied?.label);
      return;
    }
    if (this.status === 'disconnected' && (present || !this.wantedDeviceId)) {
      this.reconnecting = true;
      try {
        await this.start(this.mode, this.profile);
      } finally {
        this.reconnecting = false;
      }
    }
  }

  async reconnect(): Promise<void> {
    if (this.profile) await this.start(this.mode, this.profile);
  }

  private async stopImpl(): Promise<void> {
    this.node?.port.close();
    this.node?.disconnect();
    this.source?.disconnect();
    this.monitor?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.node = null;
    this.source = null;
    this.monitor = null;
    this.stream = null;
    this.applied = null;
    if (this.status !== 'idle') this.setStatus('idle');
  }
}

export const audioInput = new AudioInput();
