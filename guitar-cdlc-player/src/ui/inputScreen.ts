import { h, clear, select, slider, toggle, toast } from './dom';
import { t } from '../i18n';
import { navigate, type Route } from './router';
import { settings, type InputMode, type InputProfile } from '../settings/settings';
import { AudioInput, audioInput, isNuxDevice, type InputFrame } from '../audio/input';
import { toDb } from '../audio/dsp';
import { centsBetween, midiToFreq, noteName, GUITAR_OPEN_MIDI } from '../audio/notes';
import { ensureInput, inputMonitor, modeLabel } from './inputMonitor';
import { SongPlayer } from '../player/songPlayer';
import { SongReference } from '../audio/bleed';
import { bleedTestPassage, clickTrack } from '../audio/testSignals';
import { bleedFalsePositiveRate, estimateBleed, latencyFromFrames, noiseFromFrames, suggestGainDb, type CollectedFrame } from '../audio/calibration';
import { unlockAudio } from '../audio/context';

export function inputScreen(root: HTMLElement, route: Extract<Route, { name: 'input' }>): () => void {
  const monitor = inputMonitor(false);
  const body = h('div', { class: 'screen pad col' });
  const applied = h('div', { class: 'small muted' });
  const cleanups: (() => void)[] = [];

  const profile = (): InputProfile | null => settings.profile();
  const mode = (): InputMode => settings.get().inputMode;
  const patch = (p: Partial<InputProfile>) => {
    const m = mode();
    if (m !== 'none') settings.updateProfile(m, p);
  };

  const renderApplied = () => {
    const a = audioInput.applied;
    applied.textContent = a
      ? `${t('applied')}: ${a.label} · ${a.sampleRate ?? '?'} Hz · ch ${a.channelCount ?? '?'} · EC ${a.echoCancellation ?? '?'} · NS ${a.noiseSuppression ?? '?'} · AGC ${a.autoGainControl ?? '?'}${a.latency !== undefined ? ` · latency ${(a.latency * 1000).toFixed(1)} ms` : ''}`
      : '';
  };
  cleanups.push(audioInput.onStatus(() => renderApplied()));

  const render = async () => {
    clear(body);
    const m = mode();
    const p = profile();
    const modeRow = h('div', { class: 'row' },
      h('b', null, t('inputMode')),
      ...(['usb', 'acoustic', 'unplugged', 'none'] as InputMode[]).map((x) =>
        h('button', { class: x === m ? 'active' : '', onclick: async () => {
          settings.update({ inputMode: x });
          await ensureInput(true);
          void render();
        } }, modeLabel(x)),
      ),
    );
    body.append(modeRow);
    if (!p) {
      await audioInput.stop();
      body.append(h('div', { class: 'muted' }, t('modeNone')));
      return;
    }
    const devices = await AudioInput.listDevices();
    const devSel = select<string>(
      [['', '(auto)'], ...devices.map((d) => [d.deviceId, `${d.label || d.deviceId.slice(0, 8)}${isNuxDevice(d.label) ? ' ★NUX' : ''}`] as [string, string])],
      p.deviceId,
      async (id) => {
        patch({ deviceId: id, deviceLabel: devices.find((d) => d.deviceId === id)?.label ?? '' });
        await ensureInput(true);
      },
    );
    const restart = async () => {
      await ensureInput(true);
      renderApplied();
    };
    const usbMonitoring = toggle(t('monitoring'), settings.get().browserMonitoring, (v) => {
      settings.update({ browserMonitoring: v });
      audioInput.setMonitoring(v, settings.get().monitorVolume);
    });
    body.append(
      h('div', { class: 'card col' },
        h('div', { class: 'row' }, h('b', null, t('device')), devSel,
          h('button', { onclick: () => void render() }, '↻'),
          h('button', { class: 'primary', onclick: () => void restart() }, t('startInput')),
          h('button', { onclick: () => void audioInput.stop() }, t('stopInput')),
          audioInput.status === 'disconnected' ? h('button', { onclick: () => void audioInput.reconnect() }, t('reconnect')) : null,
        ),
        h('div', { class: 'row' },
          toggle(t('echoCancellation'), p.echoCancellation, (v) => { patch({ echoCancellation: v }); void restart(); }),
          toggle(t('noiseSuppression'), p.noiseSuppression, (v) => { patch({ noiseSuppression: v }); void restart(); }),
          toggle(t('autoGainControl'), p.autoGainControl, (v) => { patch({ autoGainControl: v }); void restart(); }),
        ),
        applied,
        slider(t('gain'), -12, 36, 1, p.gainDb, (v) => { patch({ gainDb: v }); audioInput.setGainDb(v); }, (v) => `${v} dB`),
        slider(t('gate'), -80, -20, 1, p.gateDb, (v) => patch({ gateDb: v }), (v) => `${v} dB`),
        slider(t('inputOffset'), -100, 400, 5, p.inputOffsetMs, (v) => patch({ inputOffsetMs: v }), (v) => `${v}`),
        slider('Pitch tolerance (cents)', 15, 100, 5, p.pitchToleranceCents, (v) => patch({ pitchToleranceCents: v }), (v) => `±${v}`),
        slider('HIT window (ms)', 30, 200, 5, p.hitWindowMs, (v) => patch({ hitWindowMs: v }), (v) => `±${v}`),
        slider('Clarity', 0.5, 0.98, 0.01, p.clarity, (v) => patch({ clarity: v }), (v) => v.toFixed(2)),
        slider('Spectral threshold', 1.5, 8, 0.25, p.salienceRatio, (v) => patch({ salienceRatio: v }), (v) => v.toFixed(2)),
        toggle('Bleed suppression (song reference)', p.bleedSuppression, (v) => patch({ bleedSuppression: v })),
        m === 'usb' ? usbMonitoring : h('div', { class: 'small muted' }, 'Built-in mic: speaker playback leaks into the mic. Run the calibration (step 4) or use headphones.'),
      ),
      h('div', { class: 'card' }, monitor.el),
      h('div', { class: 'card col' },
        h('div', { class: 'row' }, h('b', null, t('calibTitle')), h('span', { class: 'small muted' }, p.calibratedAt ? new Date(p.calibratedAt).toLocaleString() : ''), h('span', { class: 'spacer' }), h('button', { class: 'primary', onclick: () => void wizard() }, t('calibrate'))),
        h('div', { class: 'small muted' }, `noise ${p.noiseFloorDb.toFixed(0)} dB · gate ${p.gateDb} dB · gain ${p.gainDb} dB · latency ${p.inputOffsetMs} ms · bleed ${p.bleedGain.toFixed(3)} @ ${p.bleedDelayMs} ms`),
      ),
    );
    renderApplied();
  };

  // ---------- calibration wizard ----------
  const collect = (ms: number, map: (f: InputFrame) => CollectedFrame | null = (f) => ({ songTime: f.time, rms: f.rms, freq: f.freq, clarity: f.clarity, spectrum: f.spectrum, binHz: f.binHz })) =>
    new Promise<CollectedFrame[]>((resolve) => {
      const frames: CollectedFrame[] = [];
      const off = audioInput.onFrame((f) => {
        const c = map(f);
        if (c) frames.push(c);
      });
      setTimeout(() => {
        off();
        resolve(frames);
      }, ms);
    });

  const wizard = async () => {
    const m = mode();
    if (m === 'none') return;
    await unlockAudio();
    await ensureInput(true);
    audioInput.configure({ spectrum: true, windowSize: 2048, minFreq: 55 });
    if (audioInput.status !== 'running') {
      toast(audioInput.status);
      return;
    }
    const sheet = h('div', { class: 'sheet' });
    const card = h('div', { class: 'card col' });
    sheet.append(card);
    document.body.append(sheet);
    let cancelled = false;
    const step = (title: string, ...content: (Node | string)[]) => {
      clear(card);
      card.append(h('h2', { style: 'margin:0' }, t('calibTitle')), h('b', null, title), ...content, h('div', { class: 'row' }, h('span', { class: 'spacer' }), h('button', { onclick: () => { cancelled = true; sheet.remove(); } }, t('close'))));
    };
    const waitButton = (label: string) => new Promise<void>((res) => card.querySelector('.row:last-child')!.prepend(h('button', { class: 'primary', onclick: () => res() }, label)));
    const result: Partial<InputProfile> = {};

    // 1. Ambient noise
    step(t('calibStep1'), h('div', null, t('calibRunning')));
    const quiet = await collect(3000);
    if (cancelled) return;
    const n = noiseFromFrames(quiet.map((f) => f.rms), m === 'usb' ? 10 : 8);
    result.noiseFloorDb = n.floorDb;
    result.gateDb = Math.round(n.gateDb);
    settings.updateProfile(m, result);

    // 2. Open strings
    const cells = GUITAR_OPEN_MIDI.map((midi, i) => h('div', { class: 's' }, h('span', { class: 'small muted' }, `${6 - i}`), h('b', null, noteName(midi)), h('span', { class: 'small' }, '…')));
    step(t('calibStep2'), h('div', { class: 'strings' }, ...cells), h('div', { class: 'small muted' }, 'E Standard'));
    const played: number[] = [];
    const found = new Array(6).fill(false);
    const offStr = audioInput.onFrame((f) => {
      const db = toDb(f.rms);
      if (db < (result.gateDb ?? -60) || f.clarity < 0.8 || f.freq <= 0) return;
      GUITAR_OPEN_MIDI.forEach((midi, i) => {
        const c = centsBetween(f.freq, midiToFreq(midi, settings.get().a4));
        const octaveErr = Math.abs(Math.abs(c) - 1200) < 60;
        if (Math.abs(c) < 60 || octaveErr) {
          played.push(db);
          if (!found[i]) {
            found[i] = true;
            cells[i].classList.add('done');
            (cells[i].lastChild as HTMLElement).textContent = octaveErr ? `${t('detected')} (8va)` : t('detected');
          }
        }
      });
    });
    await waitButton(t('calibNext'));
    offStr();
    if (cancelled) return;
    result.gainDb = suggestGainDb(profile()!.gainDb, played);
    settings.updateProfile(m, { gainDb: result.gainDb });
    audioInput.setGainDb(result.gainDb);

    // 3. Sensitivity
    const mon = inputMonitor(false);
    step(t('calibStep3'),
      slider(t('gain'), -12, 36, 1, result.gainDb, (v) => { settings.updateProfile(m, { gainDb: v }); audioInput.setGainDb(v); }, (v) => `${v} dB`),
      slider(t('gate'), -80, -20, 1, result.gateDb!, (v) => settings.updateProfile(m, { gateDb: v }), (v) => `${v} dB`),
      mon.el,
    );
    await waitButton(t('calibNext'));
    mon.destroy();
    if (cancelled) return;

    // 4. Song bleed (mic modes; USB carries only the guitar signal)
    if (m !== 'usb') {
      step(t('calibStep4'), h('div', null, t('calibRunning')));
      const { audio, notes } = bleedTestPassage();
      const test = new SongPlayer(audio);
      const ref = new SongReference(audio);
      test.setVolume(settings.get().songVolume);
      await test.ready();
      await test.play();
      const frames = await collect(audio.frames / audio.sampleRate * 1000 + 300, (f) => (test.playing ? { songTime: test.time(f.perf), rms: f.rms, freq: f.freq, clarity: f.clarity, spectrum: f.spectrum, binHz: f.binHz } : null));
      test.destroy();
      if (cancelled) return;
      const est = estimateBleed(frames, ref);
      const gain = est.gain / Math.max(0.05, settings.get().songVolume);
      const p = profile()!;
      const fpRaw = bleedFalsePositiveRate(frames, notes, () => undefined, p.salienceRatio);
      const fpSup = bleedFalsePositiveRate(frames, notes, (f) => {
        const size = f.spectrum!.length * 2;
        return ref.spectrumAt(f.songTime - est.delayMs / 1000, size, f.binHz! * size).map((v) => v * est.gain);
      }, p.salienceRatio);
      result.bleedDelayMs = est.delayMs;
      result.bleedGain = gain;
      settings.updateProfile(m, { bleedDelayMs: est.delayMs, bleedGain: gain });
      const okBleed = fpSup < 0.05;
      step(t('calibStep4'),
        h('div', null, `delay ${est.delayMs} ms · coupling ${gain.toFixed(3)} · corr ${est.correlation.toFixed(2)}`),
        h('div', null, `${t('falseHits')}: ${Math.round(fpRaw * 100)}% → ${Math.round(fpSup * 100)}% (suppressed)`),
        h('div', { class: okBleed ? 'ok' : 'warn' }, okBleed ? t('bleedOk') : t('bleedHigh')),
      );
      await waitButton(t('calibNext'));
      if (cancelled) return;
    }

    // 5. Latency (click track through the same playback path as songs)
    step(t('calibStep5'), h('div', null, t('calibRunning')));
    const { audio: clickAudio, clicks } = clickTrack();
    const cp = new SongPlayer(clickAudio);
    cp.setVolume(Math.max(0.6, settings.get().songVolume));
    await cp.ready();
    await cp.play();
    const lf = await collect(clickAudio.frames / clickAudio.sampleRate * 1000 + 300, (f) => (cp.playing ? { songTime: cp.time(f.perf), rms: f.rms, freq: f.freq, clarity: f.clarity } : null));
    cp.destroy();
    if (cancelled) return;
    const lat = latencyFromFrames(lf, clicks, profile()!.gateDb);
    const okLat = lat.matched >= 4;
    if (okLat) result.inputOffsetMs = Math.max(-50, Math.min(400, lat.offsetMs));
    step(t('calibStep5'), h('div', { class: okLat ? 'ok' : 'bad' }, okLat ? `${t('measuredLatency')}: ${lat.offsetMs} ms (${lat.matched}/${clicks.length})` : `${t('notDetected')} (${lat.matched}/${clicks.length})`));
    await waitButton(t('calibSave'));
    settings.updateProfile(m, { ...result, calibratedAt: Date.now() });
    sheet.remove();
    void render();
  };

  root.append(
    h('div', { class: 'topbar' },
      h('button', { onclick: () => navigate(route.back ?? { name: 'library' }) }, `‹ ${t('back')}`),
      h('h1', null, `${t('input')}`),
      h('span', { class: 'spacer' }),
      h('button', { onclick: () => navigate({ name: 'tuner', back: { name: 'input', back: route.back } }) }, t('tuner')),
    ),
    body,
  );
  void (async () => {
    await render();
    if (route.calibrate) await wizard();
  })();
  return () => {
    monitor.destroy();
    cleanups.forEach((c) => c());
  };
}
