import { h, clear, fmtTime, select, slider, toggle, toast } from './dom';
import { t } from '../i18n';
import { navigate } from './router';
import { settings, type ViewMode } from '../settings/settings';
import { openSongArchive, addHistory } from '../library/library';
import type { SongRecord } from '../storage/db';
import type { Psarc } from '../cdlc/psarc';
import type { Sng } from '../cdlc/sng';
import { buildChart, readSongSng, toEStandardShift, transposeChart } from '../cdlc/loader';
import { decodeWem, shiftInWorker, type DecodedAudio } from '../workers/decode';
import { SongPlayer } from '../player/songPlayer';
import { SongReference } from '../audio/bleed';
import { Metronome, click } from '../player/metronome';
import { audioContext, unlockAudio } from '../audio/context';
import { audioInput, type InputFrame } from '../audio/input';
import { InputPipeline } from '../audio/pipeline';
import { Judge, type NoteResult } from '../engine/judge';
import { ScoreKeeper, accuracy } from '../engine/score';
import { TabRenderer } from '../renderer/tab';
import { HighwayRenderer } from '../renderer/highway';
import { drawChordDiagram } from '../renderer/chordDiagram';
import { chordLabel, lowerBound, lowerBoundBy } from '../renderer/theme';
import { centsBetween, freqToMidi, noteName, tuningName } from '../audio/notes';
import { toDb } from '../audio/dsp';
import type { ArrangementInfo, PlayChart, PlayEvent } from '../types/song';
import { ensureInput, inputMonitor, modeLabel } from './inputMonitor';
import { miniTuner } from './miniTuner';
import type { InputMode } from '../settings/settings';
import { showResults } from './results';
import { WakeLock } from './wakeLock';

const SPEEDS = [50, 60, 70, 80, 90, 100];

/**
 * Game-style play screen: while playing only the highway/TAB and a minimal HUD are shown;
 * tapping anywhere pauses and opens a large touch-friendly pause menu.
 */
export function playerScreen(root: HTMLElement, song: SongRecord, arrangementId?: string): () => void {
  let disposed = false;
  let psarc: Psarc | null = null;
  let player: SongPlayer | null = null;
  let reference: SongReference | null = null;
  let chart: PlayChart | null = null;
  let judge: Judge | null = null;
  let score: ScoreKeeper | null = null;
  let metronome: Metronome | null = null;
  let tab: TabRenderer | null = null;
  let highway: HighwayRenderer | null = null;
  let raf = 0;
  let loaded = false;
  let arr: ArrangementInfo = song.arrangements.find((a) => a.id === arrangementId) ?? song.arrangements[0];
  let difficulty = 100;
  /** Semitones the song audio is shifted by (0 = original). */
  let transpose = 0;
  let originalAudio: DecodedAudio | null = null;
  let lastFrame: InputFrame | null = null;
  let lastResult: NoteResult | null = null;
  let lastMiss: NoteResult | null = null;
  let falseTest: { until: number; hits: number } | null = null;
  let falseTestResult: number | null = null;
  let tunerWidget: { el: HTMLElement; destroy(): void } | null = null;
  const loop = { a: null as number | null, b: null as number | null };
  let waiting: PlayEvent | null = null;
  let resultsShown = false;
  let countingIn = false;
  let currentSection = -1;
  const sngCache = new Map<string, Sng>();
  const wake = new WakeLock();
  const monitor = inputMonitor(true);
  const pipeline = new InputPipeline(null, null, () => settings.profile());

  // ---------- stage ----------
  const overlay = h('div', { class: 'overlay-msg' }, t('loading'));
  const hwCanvas = h('canvas');
  const tabCanvas = h('canvas');
  const hwPane = h('div', { class: 'pane' }, hwCanvas);
  const tabPane = h('div', { class: 'pane tabpane' }, tabCanvas);
  const splitter = h('div', { class: 'splitter' });
  const diag = h('canvas', { class: 'cd-cur' });
  const diagNext = h('canvas', { class: 'cd-next' });
  const diagrams = h('div', { class: 'diagrams' }, diagNext, diag);
  const debugPanel = h('div', { class: 'debugpanel', style: 'display:none' });
  const sectionLabel = h('div', { class: 'section' }, '');
  const hudTl = h('div', { class: 'hud-tl' }, h('div', { class: 'title' }, song.title), h('div', { class: 'artist' }, `${song.artist} · ${arr.name}`), sectionLabel);
  const hudAcc = h('div', { class: 'acc' }, '');
  const hudStreak = h('div', { class: 'streak' }, '');
  const hudCounts = h('div', { class: 'counts' }, '');
  const hudTr = h('div', { class: 'hud-tr' }, hudAcc, hudStreak, hudCounts);
  const chordNow = h('div', { class: 'chordnow' }, '');
  const banner = h('div', { class: 'banner' }, '');
  const progFill = h('div', { class: 'fill' });
  const progAB = h('div', { class: 'ab' });
  const progMarks = h('div', { class: 'marks' });
  const progress = h('div', { class: 'progress' }, progMarks, progAB, progFill);
  const pauseHost = h('div', { class: 'pause', style: 'display:none' });
  const pill = h('div', { class: 'hud-input' }, monitor.el);
  if (settings.get().inputMode === 'none') pill.style.display = 'none';
  const stage = h('div', { class: 'stage' }, hwPane, splitter, tabPane, diagrams, hudTl, hudTr, pill, chordNow, banner, debugPanel, progress, overlay, pauseHost);
  root.append(h('div', { class: 'player game' }, stage));

  // ---------- layout ----------
  const applyLayout = () => {
    const s = settings.get();
    const m = s.viewMode;
    hwPane.style.display = m === 'tab' ? 'none' : '';
    tabPane.style.display = m === 'highway' ? 'none' : '';
    splitter.style.display = m === 'hybrid' ? '' : 'none';
    hwPane.style.flex = m === 'hybrid' ? `${s.highwaySplit} 1 0` : '1 1 0';
    tabPane.style.flex = m === 'hybrid' ? `${1 - s.highwaySplit} 1 0` : '1 1 0';
    if (m !== 'tab' && chart && !highway) {
      try {
        highway = new HighwayRenderer(hwCanvas, chart, { noteSpeed: s.noteSpeed, invertStrings: s.invertStrings });
      } catch (e) {
        toast(`WebGL unavailable: ${(e as Error).message}`);
      }
    }
    requestAnimationFrame(() => {
      highway?.resize();
      tab?.resize();
    });
  };
  const setView = (m: ViewMode) => {
    settings.update({ viewMode: m });
    applyLayout();
    renderPause();
  };
  splitter.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    splitter.setPointerCapture(e.pointerId);
    const rect = stage.getBoundingClientRect();
    const move = (ev: PointerEvent) => {
      settings.update({ highwaySplit: Math.max(0.3, Math.min(0.85, (ev.clientY - rect.top) / rect.height)) });
      applyLayout();
    };
    const up = () => {
      splitter.removeEventListener('pointermove', move);
      splitter.removeEventListener('pointerup', up);
    };
    splitter.addEventListener('pointermove', move);
    splitter.addEventListener('pointerup', up);
  });
  splitter.addEventListener('click', (e) => e.stopPropagation());
  const ro = new ResizeObserver(() => {
    highway?.resize();
    tab?.resize();
  });
  ro.observe(stage);

  // Tap anywhere on the stage = pause (and open the menu).
  stage.addEventListener('click', (e) => {
    if (!loaded || pauseHost.contains(e.target as Node)) return;
    if (player?.playing) {
      player.pause();
      wake.release();
      showPause();
    } else if (!countingIn && !waiting && pauseHost.style.display === 'none') showPause();
  });
  const onKey = (e: KeyboardEvent) => {
    if (e.code === 'Space' && loaded) {
      e.preventDefault();
      if (player?.playing) {
        player.pause();
        showPause();
      } else void resume();
    }
  };
  window.addEventListener('keydown', onKey);

  // ---------- chart ----------
  const configureInput = () => {
    if (!chart) return;
    const p = settings.profile();
    audioInput.configure({
      spectrum: !!p && (p.spectral || settings.get().chordJudge),
      windowSize: chart.isBass ? 4096 : 2048,
      minFreq: chart.isBass ? 25 : 55,
      maxFreq: 1600,
    });
  };

  const loadChart = async (a: ArrangementInfo, pct: number) => {
    if (!psarc) return;
    let sng = sngCache.get(a.id);
    if (!sng) {
      sng = await readSongSng(psarc, song, a);
      sngCache.set(a.id, sng);
    }
    chart = transposeChart(buildChart(sng, a, pct), transpose);
    const s = settings.get();
    if (!tab) tab = new TabRenderer(tabCanvas, chart, { zoom: s.tabZoom, paged: s.tabPaged, leftHanded: s.leftHanded });
    else tab.setChart(chart);
    highway?.setChart(chart);
    const p = settings.profile() ?? settings.get().profiles.usb;
    judge = new Judge(chart, { mode: s.inputMode, profile: p, a4: s.a4, rate: player?.playbackRate ?? 1, chordJudge: s.chordJudge });
    judge.onResult(onResult);
    judge.reset(player?.time() ?? 0);
    score = new ScoreKeeper(chart);
    metronome = new Metronome(chart.beats);
    metronome.reset(player?.time() ?? 0);
    (hudTl.children[1] as HTMLElement).textContent = `${song.artist} · ${a.name} · ${tuningName(chart.info.tuning, chart.isBass)}${chart.info.capo ? ` capo ${chart.info.capo}` : ''}`;
    clear(progMarks);
    const dur = player?.duration ?? chart.songLength;
    for (const sec of chart.sections) progMarks.append(h('span', { style: `left:${(sec.start / dur) * 100}%` }));
    configureInput();
    applyLayout();
    lastHudKey = '';
    updateHud();
  };

  const switchArrangement = async (id: string) => {
    const a = song.arrangements.find((x) => x.id === id);
    if (!a) return;
    arr = a;
    await loadChart(arr, difficulty);
    renderPause();
  };

  const setDifficulty = async (pct: number) => {
    difficulty = pct;
    await loadChart(arr, pct);
    renderPause();
  };

  // ---------- judging ----------
  // Keep the judge in sync with live setting changes (mode, sensitivity, tolerance, A4...).
  const offSettings = settings.subscribe((s) => {
    const p = settings.profile();
    judge?.setConfig({ mode: s.inputMode, profile: p ?? s.profiles.usb, a4: s.a4, chordJudge: s.chordJudge });
    pill.style.display = s.inputMode === 'none' ? 'none' : '';
    debugPanel.style.display = s.debug ? '' : 'none';
  });
  debugPanel.style.display = settings.get().debug ? '' : 'none';

  function onResult(r: NoteResult): void {
    if (!score) return;
    lastResult = r;
    if (r.verdict === 'miss') lastMiss = r;
    if (falseTest && ['hit', 'early', 'late', 'partial'].includes(r.verdict)) falseTest.hits++;
    score.add(r);
    tab?.results.set(r.event.index, r.verdict);
    highway?.results.set(r.event.index, r.verdict);
    const label = r.verdict === 'partial' ? `${r.matched}/${r.expected}` : r.verdict === 'unjudged' ? '–' : t(r.verdict as 'hit');
    if (r.verdict !== 'unjudged' && r.verdict !== 'hit') highway?.showFeedback(r.verdict, label);
    updateHud();
    if (r.verdict === 'miss' && settings.get().autoPause && player?.playing) {
      player.pause();
      waiting = r.event;
      seekTo(Math.max(0, r.event.time - 1));
      overlay.textContent = t('waitingForNote');
      overlay.style.display = '';
    }
  }

  const offFrame = audioInput.onFrame((f) => {
    lastFrame = f;
    if (!player || !judge) return;
    const jf = pipeline.toJudgeFrame(f);
    monitor.setBleedWarning(pipeline.bleedWarning());
    if (!jf) return;
    if (waiting) {
      if (judge.frameSatisfies(waiting, jf)) {
        waiting = null;
        overlay.style.display = 'none';
        judge.reset(player.time());
        void player.play();
        void wake.acquire();
      }
      return;
    }
    if (player.playing && settings.get().judgeEnabled && settings.get().inputMode !== 'none') judge.feed(jf);
  });

  // ---------- transport ----------
  const seekTo = (time: number) => {
    if (!player) return;
    player.seek(time);
    judge?.reset(time);
    metronome?.reset(time);
    if (chart) for (const e of chart.events) if (e.time >= time) {
      tab?.results.delete(e.index);
      highway?.results.delete(e.index);
    }
  };

  const restart = () => {
    seekTo(loop.a ?? 0);
    score?.reset();
    tab?.results.clear();
    highway?.results.clear();
    resultsShown = false;
    lastHudKey = '';
    updateHud();
  };

  const setRate = (r: number) => {
    settings.update({ playbackRate: r });
    player?.setRate(r);
    judge?.setConfig({ rate: r });
    renderPause();
  };

  const setTranspose = async (n: number) => {
    if (!player || !originalAudio || n === transpose) return;
    const at = player.time();
    player.pause();
    overlay.textContent = t('transposing');
    overlay.style.display = '';
    hidePause();
    try {
      const audio = n === 0 ? originalAudio : await shiftInWorker(originalAudio, n);
      if (disposed) return;
      const next = new SongPlayer(audio);
      next.setVolume(settings.get().songVolume);
      next.setRate(settings.get().playbackRate);
      await next.ready();
      next.onEnded = player.onEnded;
      player.destroy();
      player = next;
      reference = new SongReference(audio);
      pipeline.setSong(player, reference);
      transpose = n;
      await loadChart(arr, difficulty);
      seekTo(at);
    } catch (e) {
      toast(`${t('error')}: ${(e as Error).message}`);
    } finally {
      overlay.style.display = 'none';
      showPause();
    }
  };

  const runFalseTest = async () => {
    falseTest = { until: 0, hits: 0 };
    falseTestResult = null;
    await resume();
    if (!player?.playing) return;
    falseTest.until = performance.now() + 10000;
  };

  const renderLoopBar = () => {
    if (loop.a !== null && loop.b !== null && player) {
      progAB.style.display = '';
      progAB.style.left = `${(loop.a / player.duration) * 100}%`;
      progAB.style.width = `${((loop.b - loop.a) / player.duration) * 100}%`;
    } else progAB.style.display = 'none';
  };
  const setLoopPoint = (which: 'a' | 'b') => {
    if (!player) return;
    loop[which] = player.time();
    if (loop.a !== null && loop.b !== null && loop.b < loop.a) [loop.a, loop.b] = [loop.b, loop.a];
    renderLoopBar();
    renderPause();
  };
  const clearLoop = () => {
    loop.a = loop.b = null;
    renderLoopBar();
    renderPause();
  };
  const practiceRange = (a: number, b: number) => {
    loop.a = Math.max(0, a - 0.5);
    loop.b = b;
    renderLoopBar();
    seekTo(loop.a);
  };

  const resume = async () => {
    if (!player || countingIn || player.playing) return;
    hidePause();
    await unlockAudio();
    if (settings.get().inputMode !== 'none') {
      await ensureInput();
      configureInput();
    }
    overlay.style.display = 'none';
    waiting = null;
    const s = settings.get();
    if (s.countIn && chart) {
      countingIn = true;
      const now = player.time();
      const bi = Math.max(0, lowerBound(chart.beats, now) - 1);
      const interval = Math.max(0.25, Math.min(1.5, (chart.beats[bi + 1]?.time ?? now + 0.5) - (chart.beats[bi]?.time ?? now))) / player.playbackRate;
      const t0 = audioContext().currentTime + 0.1;
      for (let k = 0; k < 4; k++) {
        click(t0 + k * interval, k === 0, s.metronomeVolume);
        setTimeout(() => {
          if (disposed) return;
          overlay.style.display = '';
          overlay.innerHTML = `<span class="countin">${4 - k}</span>`;
        }, (0.1 + k * interval) * 1000);
      }
      await new Promise((r) => setTimeout(r, (0.1 + 4 * interval) * 1000 - 30));
      countingIn = false;
      overlay.style.display = 'none';
      if (disposed) return;
    }
    judge?.reset(player.time());
    metronome?.reset(player.time());
    try {
      await player.play();
      void wake.acquire();
    } catch (e) {
      toast(String((e as Error).message ?? e));
      showPause();
    }
  };

  // ---------- pause menu ----------
  const pauseSeek = h('input', { type: 'range', min: '0', max: '100', step: '0.01', value: '0' });
  const pauseTime = h('span', { class: 'time' }, '');
  pauseSeek.addEventListener('input', () => {
    if (!player) return;
    seekTo((Number(pauseSeek.value) / 100) * player.duration);
    pauseTime.textContent = `${fmtTime(player.time())} / ${fmtTime(player.duration)}`;
  });
  const chip = (label: string, active: boolean, onclick: () => void) => h('button', { class: `chip${active ? ' active' : ''}`, onclick }, label);
  let showMore = false;

  const showPause = () => {
    renderPause();
    pauseHost.style.display = '';
  };
  const hidePause = () => {
    pauseHost.style.display = 'none';
    tunerWidget?.destroy();
    tunerWidget = null;
  };

  function renderPause(): void {
    if (!player || !chart) return;
    const s = settings.get();
    clear(pauseHost);
    pauseSeek.value = String((player.time() / player.duration) * 100);
    pauseTime.textContent = `${fmtTime(player.time())} / ${fmtTime(player.duration)}`;
    const stats = score?.stats.sections ?? [];
    const sections = chart.sections.map((sec, i) => {
      const st = stats[i];
      const acc = st && st.judged ? `${Math.round((st.hits / st.judged) * 100)}%` : '';
      const inLoop = loop.a !== null && loop.b !== null && Math.abs(loop.b - sec.end) < 0.01;
      return h('button', { class: `sec${inLoop ? ' active' : ''}`, onclick: () => { practiceRange(sec.start, sec.end); renderPause(); } },
        h('b', null, sec.name), h('span', null, `${fmtTime(sec.start)} ${acc}`));
    });
    const left = h('div', { class: 'pause-left' },
      h('div', { class: 'ptitle' }, t('paused')),
      h('button', { class: 'big primary', onclick: () => void resume() }, `▶ ${t('resume')}`),
      h('button', { class: 'big', onclick: () => { restart(); renderPause(); } }, `⏮ ${t('restart')}`),
      h('button', { class: 'big', onclick: () => chart && navigate({ name: 'tuner', tuning: chart.info.tuning, capo: chart.info.capo, isBass: chart.isBass, centOffset: chart.info.centOffset, back: { name: 'player', song, arrangementId: arr.id } }) }, `🎸 ${t('tuner')}`),
      h('button', { class: 'big', onclick: () => navigate({ name: 'input', back: { name: 'player', song, arrangementId: arr.id } }) }, `🎤 ${t('input')}`),
      h('button', { class: 'big', onclick: () => navigate({ name: 'library' }) }, `‹ ${t('toLibrary')}`),
    );
    const rate = Math.round((player.playbackRate ?? 1) * 100);
    tunerWidget?.destroy();
    tunerWidget = miniTuner(chart);
    const p = settings.profile();
    const eShift = toEStandardShift(chart.info.tuning.map((v) => v - transpose), chart.isBass);
    const modes: InputMode[] = ['usb', 'acoustic', 'unplugged', 'none'];
    const right = h('div', { class: 'pause-right' },
      h('div', { class: 'prow seekrow' }, pauseTime, pauseSeek,
        chip('A', loop.a !== null, () => setLoopPoint('a')),
        chip('B', loop.b !== null, () => setLoopPoint('b')),
        loop.a !== null || loop.b !== null ? chip('✕ A-B', false, clearLoop) : null),
      tunerWidget.el,
      h('div', { class: 'prow' },
        audioInput.status !== 'running' && s.inputMode !== 'none' ? chip(`🎤 ${t('startInput')}`, false, () => void ensureInput(true).then(renderPause)) : null,
        h('span', { class: 'small muted' }, `${t('transpose')}:`),
        chip(t('original'), transpose === 0, () => void setTranspose(0)),
        eShift !== null ? chip(`${t('toEStandard')} (${eShift > 0 ? '+' : ''}${eShift})`, transpose === eShift, () => void setTranspose(eShift)) : null,
        ...[-2, -1, 1, 2].filter((v) => v !== eShift).map((v) => chip(`${v > 0 ? '+' : ''}${v}`, transpose === v, () => void setTranspose(v)))),
      h('div', { class: 'plabel' }, t('inputMode')),
      h('div', { class: 'prow' }, ...modes.map((m) => chip(modeLabel(m), s.inputMode === m, () => {
        settings.update({ inputMode: m });
        void ensureInput(true).then(() => { configureInput(); renderPause(); });
      }))),
      p && s.inputMode !== 'none'
        ? h('div', { class: 'prow sens' },
            slider(`${t('gain')} (${t('sensitivity')})`, -12, 36, 1, p.gainDb, (v) => { settings.updateProfile(s.inputMode as Exclude<InputMode, 'none'>, { gainDb: v }); audioInput.setGainDb(v); }, (v) => `${v} dB`),
            slider(t('gate'), -80, -20, 1, p.gateDb, (v) => settings.updateProfile(s.inputMode as Exclude<InputMode, 'none'>, { gateDb: v }), (v) => `${v} dB`))
        : null,
      h('div', { class: 'plabel' }, t('speed')),
      h('div', { class: 'prow' },
        ...SPEEDS.map((v) => chip(`${v}%`, rate === v, () => setRate(v / 100))),
        select(Array.from({ length: 16 }, (_, i) => 25 + i * 5).map((v) => [String(v), `${v}%`] as [string, string]), String(rate), (v) => setRate(Number(v) / 100))),
      h('div', { class: 'plabel' }, t('arrangement')),
      h('div', { class: 'prow' }, ...song.arrangements.map((a) => chip(`${a.name}${a.bonus ? ' ★' : ''}`, a.id === arr.id, () => void switchArrangement(a.id)))),
      h('div', { class: 'plabel' }, `${t('difficulty')} ${difficulty}%`),
      h('div', { class: 'prow' }, ...[100, 75, 50, 25, 0].map((v) => chip(v === 100 ? '100% (Master)' : `${v}%`, difficulty === v, () => void setDifficulty(v)))),
      h('div', { class: 'plabel' }, t('view')),
      h('div', { class: 'prow' },
        ...(['hybrid', 'highway', 'tab'] as ViewMode[]).map((m) => chip(t(m), s.viewMode === m, () => setView(m))),
        toggle(t('invertStrings'), s.invertStrings, (v) => { settings.update({ invertStrings: v }); highway?.setInvert(v); })),
      h('div', { class: 'prow' },
        h('span', { class: 'small muted' }, t('noteSpeed')),
        ...[0.75, 1, 1.25, 1.5, 2].map((v) => chip(`${v}x`, s.noteSpeed === v, () => { settings.update({ noteSpeed: v }); if (highway) highway.opts.noteSpeed = v; renderPause(); })),
        h('span', { class: 'small muted' }, t('hzoom')),
        ...[0.75, 1, 1.5, 2].map((v) => chip(`${v}x`, s.tabZoom === v, () => { settings.update({ tabZoom: v }); if (tab) tab.opts.zoom = v; renderPause(); }))),
      h('div', { class: 'prow' },
        toggle(t('showDiagrams'), s.showDiagrams, (v) => { settings.update({ showDiagrams: v }); lastDiagKey = ''; }),
        h('span', { class: 'small muted' }, t('diagramSize')),
        ...[0.75, 1, 1.25, 1.5].map((v) => chip(`${v}x`, s.diagramScale === v, () => { settings.update({ diagramScale: v }); lastDiagKey = ''; renderPause(); })),
        toggle(t('debugMode'), s.debug, (v) => settings.update({ debug: v })),
        s.debug && s.inputMode !== 'none' ? chip(t('falseTest'), false, () => void runFalseTest()) : null,
        falseTestResult !== null ? h('b', { class: falseTestResult === 0 ? 'ok' : 'bad' }, `${t('falseTestResult')}: ${falseTestResult}`) : null),
      h('div', { class: 'plabel' }, t('sections')),
      h('div', { class: 'secgrid' }, ...sections),
      h('div', { class: 'prow' }, chip(`⚙ ${t('moreSettings')}`, showMore, () => { showMore = !showMore; renderPause(); })),
      showMore ? moreSettings() : null,
    );
    pauseHost.append(h('div', { class: 'pause-card' }, left, right));
  }

  const moreSettings = () => {
    const s = settings.get();
    const mode = s.inputMode;
    const p = settings.profile();
    return h('div', { class: 'card col' },
      toggle(t('countIn'), s.countIn, (v) => settings.update({ countIn: v })),
      toggle(t('metronome'), s.metronome, (v) => settings.update({ metronome: v })),
      slider(t('metronome'), 0, 1, 0.05, s.metronomeVolume, (v) => settings.update({ metronomeVolume: v }), (v) => `${Math.round(v * 100)}%`),
      toggle(t('judge'), s.judgeEnabled, (v) => { settings.update({ judgeEnabled: v }); lastHudKey = ''; updateHud(); }),
      toggle(t('chordJudge'), s.chordJudge, (v) => {
        settings.update({ chordJudge: v });
        judge?.setConfig({ chordJudge: v });
        configureInput();
      }),
      toggle(t('autoPause'), s.autoPause, (v) => settings.update({ autoPause: v })),
      slider(t('volume'), 0, 1, 0.05, s.songVolume, (v) => { settings.update({ songVolume: v }); player?.setVolume(v); }, (v) => `${Math.round(v * 100)}%`),
      slider(t('noteSpeed'), 0.5, 2, 0.1, s.noteSpeed, (v) => { settings.update({ noteSpeed: v }); if (highway) highway.opts.noteSpeed = v; }, (v) => `${v.toFixed(1)}x`),
      slider(t('tabZoom'), 0.5, 2.5, 0.1, s.tabZoom, (v) => { settings.update({ tabZoom: v }); if (tab) tab.opts.zoom = v; }, (v) => `${v.toFixed(1)}x`),
      toggle(t('tabPaged'), s.tabPaged, (v) => { settings.update({ tabPaged: v }); if (tab) tab.opts.paged = v; }),
      p && mode !== 'none' ? slider(t('inputOffset'), -100, 400, 5, p.inputOffsetMs, (v) => settings.updateProfile(mode, { inputOffsetMs: v }), (v) => `${v}`) : null,
      slider(t('outputOffset'), -200, 400, 5, s.outputOffsetMs, (v) => settings.update({ outputOffsetMs: v }), (v) => `${v}`),
      slider(t('visualOffset'), -200, 200, 5, s.visualOffsetMs, (v) => settings.update({ visualOffsetMs: v }), (v) => `${v}`),
      h('button', { onclick: () => toggleFullscreen() }, '⛶ Fullscreen'),
    );
  };

  const toggleFullscreen = () => {
    const d = document as Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => void };
    const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
    if (document.fullscreenElement || d.webkitFullscreenElement) (document.exitFullscreen ?? d.webkitExitFullscreen)?.call(document);
    else (el.requestFullscreen ?? el.webkitRequestFullscreen)?.call(el);
  };

  // ---------- HUD ----------
  let lastHudKey = '';
  function updateHud(): void {
    if (!score) return;
    const st = score.stats;
    const judging = settings.get().judgeEnabled && settings.get().inputMode !== 'none';
    const key = `${judging}|${st.hit}|${st.miss}|${st.early}|${st.late}|${st.partial}|${st.unjudged}|${st.combo}`;
    if (key === lastHudKey) return;
    lastHudKey = key;
    hudTr.style.display = judging ? '' : 'none';
    hudAcc.textContent = `${Math.round(accuracy(st) * 100)}%`;
    hudStreak.textContent = st.combo > 1 ? `${st.combo} ${t('streak')}` : '';
    hudStreak.classList.remove('pop');
    void hudStreak.offsetWidth;
    if (st.combo > 1 && st.combo % 10 === 0) hudStreak.classList.add('pop');
    hudCounts.textContent = `${t('hit')} ${st.hit + st.early + st.late} · ${t('miss')} ${st.miss}${st.unjudged ? ` · ${t('unjudged')} ${st.unjudged}` : ''}`;
  }

  let bannerTimer = 0;
  const updateSection = (now: number) => {
    if (!chart) return;
    const i = Math.max(-1, lowerBoundBy(chart.sections, now + 0.001, (s) => s.start) - 1);
    if (i === currentSection) return;
    currentSection = i;
    const name = i >= 0 ? chart.sections[i].name : '';
    sectionLabel.textContent = name ? name.toUpperCase() : '';
    if (name && player?.playing) {
      banner.textContent = name.toUpperCase();
      banner.classList.remove('show');
      void banner.offsetWidth;
      banner.classList.add('show');
      clearTimeout(bannerTimer);
      bannerTimer = window.setTimeout(() => banner.classList.remove('show'), 1600);
    }
  };

  let lastDiagKey = '';
  const drawDiagrams = (now: number) => {
    if (!chart) return;
    let cur = -1;
    const hs = chart.handShapes;
    const hi = lowerBoundBy(hs, now + 0.05, (x) => x.start);
    const active = hs[hi - 1] && hs[hi - 1].end > now ? hs[hi - 1] : null;
    if (active) cur = active.chordId;
    else {
      const e = chart.events[lowerBound(chart.events, now + 0.05) - 1];
      if (e?.isChord && now - e.time < 1.5) cur = e.chordId;
    }
    const nh = hs[hi];
    let ne: PlayEvent | undefined;
    for (let i = lowerBound(chart.events, now + 0.05); i < chart.events.length; i++) {
      const e = chart.events[i];
      if (e.isChord && e.chordId !== cur) {
        ne = e;
        break;
      }
    }
    let next = nh && (!ne || nh.start <= ne.time) ? nh.chordId : ne?.chordId ?? -1;
    if (next === cur) next = -1;
    const s = settings.get();
    // Base size: 15 % of the stage width (current chord), next chord at 70 %. Canvas bitmaps use
    // devicePixelRatio so text stays sharp on Retina displays.
    const cw = Math.round(Math.max(110, Math.min(320, stage.clientWidth * 0.15 * s.diagramScale)));
    const key = `${cur}|${next}|${s.lang}|${cw}|${s.showDiagrams}`;
    if (key === lastDiagKey) return;
    lastDiagKey = key;
    diagrams.style.display = s.showDiagrams ? '' : 'none';
    // The diagram already carries the chord name; the big centre label is only used without it.
    chordNow.style.display = s.showDiagrams ? 'none' : '';
    chordNow.textContent = cur >= 0 ? chordLabel(chart.chordTemplates[cur]?.name) : '';
    if (!s.showDiagrams) return;
    const labels = { unknownName: t('chordUnknown'), unknownFingers: t('fingersUnknown'), next: t('next') };
    const strings = chart.isBass ? 4 : 6;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const paint = (cv: HTMLCanvasElement, id: number, w: number, small: boolean) => {
      const hgt = Math.round(w * 1.24);
      cv.style.width = `${w}px`;
      cv.style.height = `${hgt}px`;
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(hgt * dpr);
      const c = cv.getContext('2d')!;
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.clearRect(0, 0, w, hgt);
      drawChordDiagram(c, chart!.chordTemplates[id], 0, 0, w, hgt, labels, strings, small);
      cv.style.visibility = id >= 0 ? 'visible' : 'hidden';
    };
    paint(diag, cur, cw, false);
    paint(diagNext, next, Math.round(cw * 0.7), true);
  };

  const fmtHz = (f: number) => `${f.toFixed(1)} Hz`;
  const updateDebug = (judgeTime: number) => {
    const s = settings.get();
    if (!s.debug) return;
    const p = settings.profile();
    const f = lastFrame;
    const rows: [string, string, string?][] = [];
    rows.push([t('inputMode'), modeLabel(s.inputMode)]);
    rows.push([t('inputDevice'), `${audioInput.applied?.label ?? '—'} (${audioInput.status})`]);
    const pend = judge?.pending(judgeTime);
    rows.push([t('expected'), pend && pend.pitches.length ? pend.pitches.map((x) => `${noteName(x.midi)} ${fmtHz(x.freq)}`).join(', ') + ` @${pend.event.time.toFixed(2)}s` : '—']);
    if (f && p) {
      const db = toDb(f.rms);
      rows.push([t('level'), `${db.toFixed(1)} dB / gate ${p.gateDb} dB`, db < p.gateDb ? 'bad' : 'ok']);
      // Only a confident, gated reading counts as a detection — mere input presence does not.
      const ok = f.freq > 0 && f.clarity >= p.clarity && db >= p.gateDb;
      rows.push([t('detected'), ok ? `${fmtHz(f.freq)} ${noteName(freqToMidi(f.freq, s.a4))}` : db < p.gateDb ? t('belowGate') : t('noDetection'), ok ? 'ok' : 'bad']);
      rows.push([t('confidence'), `${Math.round(f.clarity * 100)}% (≥${Math.round(p.clarity * 100)}%)`]);
      if (ok && pend && pend.pitches.length) {
        const c = pend.pitches.map((x) => centsBetween(f.freq, x.freq)).reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a));
        rows.push([t('centsDiff'), `${c > 0 ? '+' : ''}${c.toFixed(0)}`, Math.abs(c) <= p.pitchToleranceCents ? 'ok' : 'bad']);
      }
      rows.push([t('noise'), `${pipeline.noiseDb.toFixed(0)} dB · bleed ${pipeline.bleedDb.toFixed(0)} dB`, pipeline.bleedWarning() ? 'bad' : undefined]);
      if (s.inputMode !== 'usb' && p.bleedGain <= 0) rows.push(['⚠', t('uncalibrated'), 'bad']);
    }
    if (lastResult) rows.push([t('timing'), `${t(lastResult.verdict === 'partial' ? 'partial' : (lastResult.verdict as 'hit'))}${lastResult.offsetMs !== undefined ? ` ${lastResult.offsetMs > 0 ? '+' : ''}${Math.round(lastResult.offsetMs)} ms` : ''}`]);
    if (lastMiss?.missReason) {
      const m = lastMiss;
      const det = m.detectedFreq ? ` — ${t('detected')} ${fmtHz(m.detectedFreq)} (${(m.detectedCents ?? 0) > 0 ? '+' : ''}${Math.round(m.detectedCents ?? 0)}¢)` : '';
      const exp = m.expectedFreq ? ` / ${t('expected')} ${fmtHz(m.expectedFreq)}` : '';
      rows.push([t('lastMiss'), `${t(`miss.${m.missReason}` as 'hit')}${det}${exp}`, 'bad']);
    }
    if (falseTest) rows.push([t('falseTestResult'), `${falseTest.hits} (${Math.max(0, Math.ceil((falseTest.until - performance.now()) / 1000))} s)`]);
    debugPanel.replaceChildren(...rows.map(([k, v, cls]) => h('div', null, h('span', { class: 'k' }, k), h('span', { class: cls ?? '' }, v))));
  };

  // ---------- render loop ----------
  let lastUi = 0;
  const frame = () => {
    raf = requestAnimationFrame(frame);
    if (!player || !chart) return;
    player.tick();
    const s = settings.get();
    const now = player.time();
    const rate = player.playbackRate;
    if (loop.a !== null && loop.b !== null && player.playing && now >= loop.b) seekTo(loop.a);
    const p = settings.profile();
    if (player.playing && judge && s.judgeEnabled && p) judge.update(now - (p.inputOffsetMs / 1000) * rate);
    if (player.playing && s.metronome) metronome?.update(now, rate, s.metronomeVolume, s.outputOffsetMs / 1000);
    const disp = now - ((s.outputOffsetMs - s.visualOffsetMs) / 1000) * rate;
    if (s.viewMode !== 'tab') highway?.draw(disp);
    if (s.viewMode !== 'highway') tab?.draw(disp);
    drawDiagrams(disp);
    updateSection(disp);
    const pnow = performance.now();
    if (pnow - lastUi > 100) {
      lastUi = pnow;
      progFill.style.width = `${(now / player.duration) * 100}%`;
      updateDebug(now - ((p?.inputOffsetMs ?? 0) / 1000) * rate);
    }
    if (falseTest && falseTest.until > 0 && pnow > falseTest.until) {
      falseTestResult = falseTest.hits;
      falseTest = null;
      player.pause();
      showPause();
    }
    if (!player.playing && player.el.ended && !resultsShown && loop.b === null) void finish();
  };

  const finish = async () => {
    resultsShown = true;
    wake.release();
    if (!score || !chart) return;
    const s = settings.get();
    const judged = s.judgeEnabled && s.inputMode !== 'none';
    const prevBest = song.bestAccuracy[arr.id] ?? 0;
    const acc = accuracy(score.stats);
    if (judged) {
      await addHistory({ songId: song.id, arrangementId: arr.id, date: Date.now(), accuracy: acc, score: score.stats.score, difficulty, rate: player?.playbackRate ?? 1, inputMode: s.inputMode, stats: score.stats });
      song.bestAccuracy = { ...song.bestAccuracy, [arr.id]: Math.max(prevBest, acc) };
    }
    showResults(root, { song, arrangement: arr, chart, stats: score.stats, previousBest: prevBest, judged }, {
      practice: (a, b) => {
        practiceRange(a, b);
        score?.reset();
        resultsShown = false;
        showPause();
      },
      retry: () => {
        restart();
        void resume();
      },
    });
  };

  // ---------- init ----------
  const init = async () => {
    try {
      psarc = await openSongArchive(song);
      overlay.textContent = t('decoding');
      const wem = await psarc.read(song.audioPath);
      const decoded = await decodeWem(wem);
      if (disposed) return;
      player = new SongPlayer(decoded);
      originalAudio = decoded;
      reference = new SongReference(decoded);
      pipeline.setSong(player, reference);
      player.setVolume(settings.get().songVolume);
      player.setRate(settings.get().playbackRate);
      await player.ready();
      await loadChart(arr, difficulty);
      overlay.style.display = 'none';
      loaded = true;
      showPause();
      raf = requestAnimationFrame(frame);
    } catch (e) {
      overlay.textContent = `${t('error')}: ${(e as Error).message ?? e}`;
    }
  };
  applyLayout();
  void init();

  const onVis = () => {
    if (document.hidden && player?.playing) {
      player.pause();
      showPause();
    }
  };
  document.addEventListener('visibilitychange', onVis);

  return () => {
    disposed = true;
    cancelAnimationFrame(raf);
    clearTimeout(bannerTimer);
    offFrame();
    offSettings();
    tunerWidget?.destroy();
    monitor.destroy();
    ro.disconnect();
    window.removeEventListener('keydown', onKey);
    document.removeEventListener('visibilitychange', onVis);
    wake.release();
    player?.destroy();
    highway?.dispose();
  };
}
