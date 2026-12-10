import { h, clear, fmtTime, select, slider, toggle, toast } from './dom';
import { t } from '../i18n';
import { navigate } from './router';
import { settings, type ViewMode } from '../settings/settings';
import { openSongArchive, addHistory } from '../library/library';
import type { SongRecord } from '../storage/db';
import type { Psarc } from '../cdlc/psarc';
import type { Sng } from '../cdlc/sng';
import { buildChart, readSongSng } from '../cdlc/loader';
import { decodeWem } from '../workers/decode';
import { SongPlayer } from '../player/songPlayer';
import { SongReference } from '../audio/bleed';
import { Metronome, click } from '../player/metronome';
import { audioContext, unlockAudio } from '../audio/context';
import { audioInput } from '../audio/input';
import { InputPipeline } from '../audio/pipeline';
import { Judge, type NoteResult } from '../engine/judge';
import { ScoreKeeper, accuracy } from '../engine/score';
import { TabRenderer } from '../renderer/tab';
import { HighwayRenderer } from '../renderer/highway';
import { drawChordDiagram } from '../renderer/chordDiagram';
import { chordLabel, lowerBound, lowerBoundBy } from '../renderer/theme';
import { tuningName } from '../audio/notes';
import type { ArrangementInfo, PlayChart, PlayEvent } from '../types/song';
import { ensureInput, inputMonitor } from './inputMonitor';
import { showResults } from './results';
import { WakeLock } from './wakeLock';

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
  let arr: ArrangementInfo = song.arrangements.find((a) => a.id === arrangementId) ?? song.arrangements[0];
  let difficulty = 100;
  const loop = { a: null as number | null, b: null as number | null };
  let waiting: PlayEvent | null = null;
  let resultsShown = false;
  let countingIn = false;
  const sngCache = new Map<string, Sng>();
  const wake = new WakeLock();
  const monitor = inputMonitor(true);
  const pipeline = new InputPipeline(null, null, () => settings.profile());

  // ---------- DOM ----------
  const overlay = h('div', { class: 'overlay-msg' }, t('loading'));
  const hwCanvas = h('canvas');
  const tabCanvas = h('canvas');
  const hwPane = h('div', { class: 'pane' }, hwCanvas);
  const tabPane = h('div', { class: 'pane' }, tabCanvas);
  const splitter = h('div', { class: 'splitter' });
  const diag = h('canvas', { class: 'diagram', width: 340, height: 420 });
  const diagNext = h('canvas', { class: 'diagram next', width: 220, height: 260 });
  const hudAcc = h('span', { class: 'acc' }, '');
  const hudCombo = h('span', { class: 'combo' }, '');
  const hudCounts = h('span', { class: 'counts' }, '');
  const hud = h('div', { class: 'hud' }, hudAcc, hudCombo, hudCounts);
  const chordNow = h('div', { class: 'chordnow' }, '');
  const stage = h('div', { class: 'stage' }, hwPane, splitter, tabPane, diag, diagNext, hud, chordNow, overlay);
  const playBtn = h('button', { class: 'bigbtn primary', onclick: () => void togglePlay() }, '▶');
  const seek = h('input', { type: 'range', min: '0', max: '100', step: '0.01', value: '0' });
  const marks = h('div', { class: 'marks' });
  const abBar = h('div', { class: 'ab', style: 'display:none' });
  const timeLabel = h('span', { class: 'small', style: 'min-width:90px;text-align:center' }, '0:00');
  const speedSel = select(
    Array.from({ length: 16 }, (_, i) => 25 + i * 5).map((v) => [String(v), `${v}%`] as [string, string]),
    String(Math.round(settings.get().playbackRate * 100)),
    (v) => setRate(Number(v) / 100),
  );
  const aBtn = h('button', { onclick: () => setLoopPoint('a') }, 'A');
  const bBtn = h('button', { onclick: () => setLoopPoint('b') }, 'B');
  const popoverHost = h('div');
  const transport = h('div', { class: 'transport' },
    playBtn,
    h('button', { onclick: () => restart(), title: t('restart') }, '⏮'),
    timeLabel,
    h('div', { class: 'seek' }, marks, seek, abBar),
    h('span', { class: 'small muted' }, t('speed')),
    speedSel,
    aBtn, bBtn,
    h('button', { onclick: () => clearLoop() }, '✕AB'),
    h('button', { onclick: () => openSections() }, t('sections')),
    h('button', { onclick: () => openOptions() }, '⚙'),
    popoverHost,
  );
  const arrSel = select(song.arrangements.map((a) => [a.id, `${a.name}${a.bonus ? ' (bonus)' : ''}`] as [string, string]), arr.id, (id) => void switchArrangement(id));
  const diffLabel = h('span', { class: 'small' }, '100%');
  const diffInput = h('input', { type: 'range', min: '0', max: '100', step: '10', value: '100', disabled: true, style: 'width:110px;accent-color:#ffcf5c' });
  diffInput.addEventListener('change', () => void setDifficulty(Number(diffInput.value)));
  const lockToggle = toggle('100%', true, (v) => {
    diffInput.disabled = v;
    if (v) void setDifficulty(100);
  });
  const viewBtns = (['hybrid', 'highway', 'tab'] as ViewMode[]).map((m) => h('button', { onclick: () => setView(m) }, t(m)));
  const tuningInfo = h('span', { class: 'small muted' }, '');
  const topbar = h('div', { class: 'topbar' },
    h('button', { onclick: () => navigate({ name: 'library' }) }, `‹ ${t('back')}`),
    h('div', { class: 'col', style: 'gap:0' }, h('b', null, song.title), h('span', { class: 'small muted' }, song.artist)),
    arrSel,
    h('span', { class: 'small muted' }, t('difficulty')), lockToggle, diffInput, diffLabel,
    ...viewBtns,
    tuningInfo,
    h('span', { class: 'spacer' }),
    monitor.el,
    h('button', { onclick: () => chart && navigate({ name: 'tuner', tuning: chart.info.tuning, capo: chart.info.capo, isBass: chart.isBass, centOffset: chart.info.centOffset, back: { name: 'player', song, arrangementId: arr.id } }) }, t('tuner')),
    h('button', { onclick: () => toggleFullscreen() }, '⛶'),
  );
  root.append(h('div', { class: 'player' }, topbar, stage, transport));

  // ---------- layout ----------
  const applyLayout = () => {
    const s = settings.get();
    const m = s.viewMode;
    viewBtns.forEach((b, i) => (b.className = ['hybrid', 'highway', 'tab'][i] === m ? 'active' : ''));
    hwPane.style.display = m === 'tab' ? 'none' : '';
    tabPane.style.display = m === 'highway' ? 'none' : '';
    splitter.style.display = m === 'hybrid' ? '' : 'none';
    hwPane.style.flex = m === 'hybrid' ? `${s.highwaySplit} 1 0` : '1 1 0';
    tabPane.style.flex = m === 'hybrid' ? `${1 - s.highwaySplit} 1 0` : '1 1 0';
    diag.style.display = diagNext.style.display = m === 'tab' && !s.tabPaged ? 'none' : '';
    if (m !== 'tab' && chart && !highway) {
      try {
        highway = new HighwayRenderer(hwCanvas, chart, { noteSpeed: s.noteSpeed });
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
  };
  splitter.addEventListener('pointerdown', (e) => {
    splitter.setPointerCapture(e.pointerId);
    const rect = stage.getBoundingClientRect();
    const move = (ev: PointerEvent) => {
      const v = Math.max(0.2, Math.min(0.8, (ev.clientY - rect.top) / rect.height));
      settings.update({ highwaySplit: v });
      applyLayout();
    };
    const up = () => {
      splitter.removeEventListener('pointermove', move);
      splitter.removeEventListener('pointerup', up);
    };
    splitter.addEventListener('pointermove', move);
    splitter.addEventListener('pointerup', up);
  });
  const ro = new ResizeObserver(() => {
    highway?.resize();
    tab?.resize();
  });
  ro.observe(stage);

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
    chart = buildChart(sng, a, pct);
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
    tuningInfo.textContent = `${tuningName(chart.info.tuning, chart.isBass)}${chart.info.capo ? ` · capo ${chart.info.capo}` : ''}${chart.info.centOffset ? ` · ${chart.info.centOffset}¢` : ''}`;
    clear(marks);
    const dur = player?.duration ?? chart.songLength;
    for (const sec of chart.sections) marks.append(h('span', { style: `left:${(sec.start / dur) * 100}%` }));
    configureInput();
    applyLayout();
    updateHud();
  };

  const switchArrangement = async (id: string) => {
    const a = song.arrangements.find((x) => x.id === id);
    if (!a) return;
    arr = a;
    await loadChart(arr, difficulty);
  };

  const setDifficulty = async (pct: number) => {
    difficulty = pct;
    diffInput.value = String(pct);
    diffLabel.textContent = `${pct}%`;
    await loadChart(arr, pct);
  };

  // ---------- judging ----------
  function onResult(r: NoteResult): void {
    if (!score) return;
    score.add(r);
    tab?.results.set(r.event.index, r.verdict);
    highway?.results.set(r.event.index, r.verdict);
    const label = r.verdict === 'partial' ? `${r.matched}/${r.expected}` : r.verdict === 'unjudged' ? '–' : t(r.verdict as 'hit');
    if (r.verdict !== 'unjudged') highway?.showFeedback(r.verdict, label);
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
    updateHud();
  };

  const setRate = (r: number) => {
    settings.update({ playbackRate: r });
    player?.setRate(r);
    judge?.setConfig({ rate: r });
  };

  const setLoopPoint = (which: 'a' | 'b') => {
    if (!player) return;
    loop[which] = player.time();
    if (loop.a !== null && loop.b !== null && loop.b < loop.a) [loop.a, loop.b] = [loop.b, loop.a];
    renderLoop();
  };
  const clearLoop = () => {
    loop.a = loop.b = null;
    renderLoop();
  };
  const renderLoop = () => {
    aBtn.className = loop.a !== null ? 'active' : '';
    bBtn.className = loop.b !== null ? 'active' : '';
    if (loop.a !== null && loop.b !== null && player) {
      abBar.style.display = '';
      abBar.style.left = `${(loop.a / player.duration) * 100}%`;
      abBar.style.width = `${((loop.b - loop.a) / player.duration) * 100}%`;
    } else abBar.style.display = 'none';
  };

  const togglePlay = async () => {
    if (!player || countingIn) return;
    if (player.playing) {
      player.pause();
      wake.release();
      return;
    }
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
      const ctx = audioContext();
      const t0 = ctx.currentTime + 0.1;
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
    }
  };

  seek.addEventListener('input', () => {
    if (!player) return;
    seekTo((Number(seek.value) / 100) * player.duration);
  });

  // ---------- popovers ----------
  const closePopover = () => clear(popoverHost);
  const openSections = () => {
    if (popoverHost.firstChild) return closePopover();
    if (!chart || !score) return;
    const stats = score.stats.sections;
    const list = h('div', { class: 'card popover sectionlist' });
    chart.sections.forEach((sec, i) => {
      const st = stats[i];
      const acc = st && st.judged ? ` · ${Math.round((st.hits / st.judged) * 100)}%` : '';
      list.append(h('div', { class: 'row' },
        h('button', { style: 'flex:1', onclick: () => { seekTo(sec.start); closePopover(); } }, `${fmtTime(sec.start)}  ${sec.name}${acc}`),
        h('button', { onclick: () => { practiceRange(sec.start, sec.end); closePopover(); } }, `⟲ ${t('practiceSection')}`),
      ));
    });
    popoverHost.append(list);
  };

  const practiceRange = (a: number, b: number) => {
    loop.a = Math.max(0, a - 0.5);
    loop.b = b;
    renderLoop();
    seekTo(loop.a);
  };

  const openOptions = () => {
    if (popoverHost.firstChild) return closePopover();
    const s = settings.get();
    const mode = s.inputMode;
    const p = settings.profile();
    const card = h('div', { class: 'card popover col' },
      toggle(t('countIn'), s.countIn, (v) => settings.update({ countIn: v })),
      toggle(t('metronome'), s.metronome, (v) => settings.update({ metronome: v })),
      slider(t('metronome'), 0, 1, 0.05, s.metronomeVolume, (v) => settings.update({ metronomeVolume: v }), (v) => `${Math.round(v * 100)}%`),
      toggle(t('judge'), s.judgeEnabled, (v) => settings.update({ judgeEnabled: v })),
      toggle(t('chordJudge'), s.chordJudge, (v) => {
        settings.update({ chordJudge: v });
        judge?.setConfig({ chordJudge: v });
        configureInput();
      }),
      toggle(t('autoPause'), s.autoPause, (v) => settings.update({ autoPause: v })),
      slider(t('volume'), 0, 1, 0.05, s.songVolume, (v) => {
        settings.update({ songVolume: v });
        player?.setVolume(v);
      }, (v) => `${Math.round(v * 100)}%`),
      slider(t('noteSpeed'), 0.5, 2, 0.1, s.noteSpeed, (v) => {
        settings.update({ noteSpeed: v });
        if (highway) highway.opts.noteSpeed = v;
      }, (v) => `${v.toFixed(1)}x`),
      slider(t('tabZoom'), 0.5, 2.5, 0.1, s.tabZoom, (v) => {
        settings.update({ tabZoom: v });
        if (tab) tab.opts.zoom = v;
      }, (v) => `${v.toFixed(1)}x`),
      toggle(t('tabPaged'), s.tabPaged, (v) => {
        settings.update({ tabPaged: v });
        if (tab) tab.opts.paged = v;
        applyLayout();
      }),
      p && mode !== 'none'
        ? slider(t('inputOffset'), -100, 400, 5, p.inputOffsetMs, (v) => settings.updateProfile(mode, { inputOffsetMs: v }), (v) => `${v}`)
        : null,
      slider(t('outputOffset'), -200, 400, 5, s.outputOffsetMs, (v) => settings.update({ outputOffsetMs: v }), (v) => `${v}`),
      slider(t('visualOffset'), -200, 200, 5, s.visualOffsetMs, (v) => settings.update({ visualOffsetMs: v }), (v) => `${v}`),
      h('button', { onclick: () => navigate({ name: 'input', back: { name: 'player', song, arrangementId: arr.id } }) }, `🎤 ${t('input')} / ${t('calibrate')}`),
    );
    popoverHost.append(card);
  };

  const toggleFullscreen = () => {
    const d = document as Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => void };
    const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
    if (document.fullscreenElement || d.webkitFullscreenElement) (document.exitFullscreen ?? d.webkitExitFullscreen)?.call(document);
    else (el.requestFullscreen ?? el.webkitRequestFullscreen)?.call(el);
  };

  // ---------- render loop ----------
  let lastHudKey = '';
  function updateHud(): void {
    if (!score) return;
    const st = score.stats;
    const key = `${st.hit}|${st.miss}|${st.early}|${st.late}|${st.partial}|${st.unjudged}|${st.combo}`;
    if (key === lastHudKey) return;
    lastHudKey = key;
    const judging = settings.get().judgeEnabled && settings.get().inputMode !== 'none';
    hud.style.display = judging ? '' : 'none';
    hudAcc.textContent = `${Math.round(accuracy(st) * 100)}%`;
    hudCombo.textContent = st.combo > 1 ? `${st.combo} ${t('combo')}` : '';
    hudCounts.textContent = `${t('hit')} ${st.hit}  ${t('early')} ${st.early}  ${t('late')} ${st.late}  ${t('miss')} ${st.miss}  ${t('unjudged')} ${st.unjudged}`;
  }

  let lastDiagKey = '';
  const drawDiagrams = (now: number) => {
    if (!chart) return;
    let cur = -1, next = -1;
    const hs = chart.handShapes;
    const hi = lowerBoundBy(hs, now + 0.05, (x) => x.start);
    const active = hs[hi - 1] && hs[hi - 1].end > now ? hs[hi - 1] : null;
    if (active) cur = active.chordId;
    else {
      const ei = lowerBound(chart.events, now + 0.05) - 1;
      const e = chart.events[ei];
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
    next = nh && (!ne || nh.start <= ne.time) ? nh.chordId : ne?.chordId ?? -1;
    if (next === cur) next = -1;
    const key = `${cur}|${next}|${settings.get().lang}`;
    if (key === lastDiagKey) return;
    lastDiagKey = key;
    const labels = { unknownName: t('chordUnknown'), unknownFingers: t('fingersUnknown'), next: t('next') };
    const strings = chart.isBass ? 4 : 6;
    const c1 = diag.getContext('2d')!;
    c1.setTransform(2, 0, 0, 2, 0, 0);
    c1.clearRect(0, 0, 170, 210);
    drawChordDiagram(c1, chart.chordTemplates[cur], 0, 0, 170, 210, labels, strings);
    diag.style.visibility = cur >= 0 ? 'visible' : 'hidden';
    const c2 = diagNext.getContext('2d')!;
    c2.setTransform(2, 0, 0, 2, 0, 0);
    c2.clearRect(0, 0, 110, 130);
    drawChordDiagram(c2, chart.chordTemplates[next], 0, 0, 110, 130, labels, strings, true);
    diagNext.style.visibility = next >= 0 ? 'visible' : 'hidden';
    chordNow.textContent = cur >= 0 ? chordLabel(chart.chordTemplates[cur]?.name) : '';
  };

  let lastSeekUi = 0;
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
    const pnow = performance.now();
    if (pnow - lastSeekUi > 150) {
      lastSeekUi = pnow;
      seek.value = String((now / player.duration) * 100);
      timeLabel.textContent = `${fmtTime(now)} / ${fmtTime(player.duration)}`;
      playBtn.textContent = player.playing ? '❚❚' : '▶';
    }
    if (!player.playing && player.el.ended && !resultsShown && !loop.b) finish();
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
      },
      retry: () => restart(),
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
      reference = new SongReference(decoded);
      pipeline.setSong(player, reference);
      player.setVolume(settings.get().songVolume);
      player.setRate(settings.get().playbackRate);
      await player.ready();
      await loadChart(arr, difficulty);
      overlay.style.display = 'none';
      raf = requestAnimationFrame(frame);
    } catch (e) {
      overlay.textContent = `${t('error')}: ${(e as Error).message ?? e}`;
    }
  };
  applyLayout();
  void init();

  const onVis = () => {
    if (document.hidden && player?.playing) player.pause();
  };
  document.addEventListener('visibilitychange', onVis);

  return () => {
    disposed = true;
    cancelAnimationFrame(raf);
    offFrame();
    monitor.destroy();
    ro.disconnect();
    document.removeEventListener('visibilitychange', onVis);
    wake.release();
    player?.destroy();
    highway?.dispose();
  };
}
