import { audioInput, type InputFrame } from '../audio/input';
import { unlockAudio } from '../audio/context';
import { settings, type InputMode } from '../settings/settings';
import { freqToMidi, noteName } from '../audio/notes';
import { toDb } from '../audio/dsp';
import { t } from '../i18n';
import { h } from './dom';

export function modeLabel(m: InputMode): string {
  return t(m === 'usb' ? 'modeUsb' : m === 'acoustic' ? 'modeAcoustic' : m === 'unplugged' ? 'modeUnplugged' : 'modeNone');
}

/** Starts (or restarts) the input for the current mode. Call from a user gesture on iOS. */
export async function ensureInput(force = false): Promise<void> {
  await unlockAudio();
  const s = settings.get();
  const profile = settings.profile();
  if (s.inputMode === 'none' || !profile) {
    await audioInput.stop();
    return;
  }
  if (!force && audioInput.status === 'running' && audioInput.mode === s.inputMode) return;
  await audioInput.start(s.inputMode, profile);
  audioInput.setMonitoring(s.browserMonitoring, s.monitorVolume);
}

/** Level (dBFS) to 0..1 meter position over -80..0 dB. */
const levelPos = (db: number) => Math.max(0, Math.min(1, (db + 80) / 80));

export interface MonitorHandle {
  el: HTMLElement;
  destroy(): void;
  /** Externally supplied values (player screen knows the song bleed). */
  setBleedWarning(on: boolean): void;
}

/** Live input status: mode, device, level, pitch, confidence, noise, song-bleed warning. */
export function inputMonitor(compact: boolean): MonitorHandle {
  const meterFill = h('div');
  const gateMark = h('i');
  const meter = h('div', { class: 'meter' }, meterFill, gateMark);
  const note = h('b', null, '–');
  const freq = h('span', { class: 'muted' }, '');
  const conf = h('span', { class: 'muted' }, '');
  const noise = h('span', { class: 'muted' }, '');
  const status = h('span', { class: 'muted small' }, '');
  const warn = h('div', { class: 'warn small', style: 'display:none' }, t('bleedWarn'));
  const wave = h('canvas', { class: 'wave', width: 600, height: 90 });
  const rmsHist: number[] = [];
  let lastUi = 0;
  let lastWave: Float32Array | null = null;

  const el = compact
    ? h('div', { class: 'inputpill' }, status, meter, note, conf, warn)
    : h('div', { class: 'col' }, h('div', { class: 'row' }, status), h('div', { class: 'row' }, h('span', null, t('level')), meter, noise), wave, h('div', { class: 'row', style: 'font-size:22px' }, h('span', null, `${t('pitch')}:`), note, freq, conf), warn);
  if (compact) warn.textContent = '⚠';

  const renderStatus = () => {
    const s = settings.get();
    const dev = audioInput.applied?.label ?? '';
    const st = audioInput.status;
    const stText = st === 'running' ? '●' : st === 'disconnected' ? t('disconnected') : st === 'denied' ? t('denied') : st === 'starting' ? '…' : st === 'error' ? `⚠ ${audioInput.detail}` : '○';
    status.textContent = compact ? `${stText} ${s.inputMode.toUpperCase()}` : `${modeLabel(s.inputMode)} — ${dev} ${stText}`;
    status.className = st === 'running' ? 'ok small' : st === 'idle' ? 'muted small' : 'bad small';
  };

  const onFrame = (f: InputFrame) => {
    rmsHist.push(f.rms);
    if (rmsHist.length > 280) rmsHist.shift();
    if (f.wave) lastWave = f.wave;
    const now = performance.now();
    if (now - lastUi < 66) return; // ~15 fps UI updates; analysis itself runs on the audio thread
    lastUi = now;
    const p = settings.profile();
    const db = toDb(f.rms);
    meterFill.style.width = `${levelPos(db) * 100}%`;
    if (p) gateMark.style.left = `${levelPos(p.gateDb) * 100}%`;
    const voiced = p ? f.freq > 0 && f.clarity >= p.clarity && db >= p.gateDb : false;
    note.textContent = voiced ? noteName(freqToMidi(f.freq, settings.get().a4)) : '–';
    freq.textContent = voiced ? `${f.freq.toFixed(1)} Hz` : '';
    conf.textContent = f.clarity > 0 ? `${Math.round(f.clarity * 100)}%` : '';
    const sorted = [...rmsHist].sort((a, b) => a - b);
    noise.textContent = `${t('noise')} ${toDb(sorted[Math.floor(sorted.length * 0.1)] ?? 0).toFixed(0)} dB`;
    if (!compact && lastWave) {
      const c = wave.getContext('2d')!;
      c.fillStyle = '#0a0d14';
      c.fillRect(0, 0, wave.width, wave.height);
      c.strokeStyle = '#4cc9f0';
      c.beginPath();
      lastWave.forEach((v, i) => {
        const x = (i / lastWave!.length) * wave.width;
        const y = wave.height / 2 - v * wave.height * 0.45 * 4;
        if (i) c.lineTo(x, y);
        else c.moveTo(x, y);
      });
      c.stroke();
    }
  };
  const offFrame = audioInput.onFrame(onFrame);
  const offStatus = audioInput.onStatus(renderStatus);
  const offSettings = settings.subscribe(renderStatus);
  renderStatus();
  return {
    el,
    destroy() {
      offFrame();
      offStatus();
      offSettings();
    },
    setBleedWarning(on: boolean) {
      warn.style.display = on ? '' : 'none';
    },
  };
}
