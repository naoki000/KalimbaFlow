import { h, select } from './dom';
import { t } from '../i18n';
import { navigate, type Route } from './router';
import { settings } from '../settings/settings';
import { audioInput } from '../audio/input';
import { centsBetween, midiToFreq, noteName, openStringMidi, tuningName } from '../audio/notes';
import { fromDb } from '../audio/dsp';
import { ensureInput, inputMonitor } from './inputMonitor';

const PRESETS: [string, number[]][] = [
  ['E Standard', [0, 0, 0, 0, 0, 0]],
  ['Drop D', [-2, 0, 0, 0, 0, 0]],
  ['Eb Standard', [-1, -1, -1, -1, -1, -1]],
  ['D Standard', [-2, -2, -2, -2, -2, -2]],
  ['Drop C', [-4, -2, -2, -2, -2, -2]],
  ['C Standard', [-4, -4, -4, -4, -4, -4]],
  ['Open G', [-2, -2, 0, 0, 0, -2]],
  ['DADGAD', [-2, 0, 0, 0, -2, -2]],
];

export function tunerScreen(root: HTMLElement, route: Extract<Route, { name: 'tuner' }>): () => void {
  let tuning = route.tuning ?? [0, 0, 0, 0, 0, 0];
  const capo = route.capo ?? 0;
  const isBass = route.isBass ?? false;
  const centOffset = route.centOffset ?? 0;
  const strings = isBass ? 4 : 6;
  const monitor = inputMonitor(false);
  const big = h('div', { class: 'tuner-big' }, '–');
  const info = h('div', { class: 'row', style: 'justify-content:center;font-size:20px' });
  const needle = h('div');
  needle.style.left = '50%';
  const needleBox = h('div', { class: 'needle' }, needle);
  const grid = h('div', { class: 'strings', style: `grid-template-columns:repeat(${strings},1fr)` });
  const done = new Array(strings).fill(false);
  let inTuneSince = 0;
  let cells: HTMLElement[] = [];

  const targets = () => openStringMidi(tuning, isBass).slice(0, strings).map((m) => m + capo);
  const renderGrid = () => {
    grid.replaceChildren();
    cells = targets().map((m, i) => {
      const c = h('div', { class: `s${done[i] ? ' done' : ''}` }, h('span', { class: 'small muted' }, `${strings - i}`), h('b', null, noteName(m)), h('span', { class: 'small muted' }, `${midiToFreq(m, settings.get().a4, centOffset).toFixed(1)} Hz`));
      grid.append(c);
      return c;
    });
  };

  const offFrame = audioInput.onFrame((f) => {
    const p = settings.profile() ?? settings.get().profiles.usb;
    if (f.freq <= 0 || f.clarity < 0.85 || f.rms < fromDb(p.gateDb)) return;
    const a4 = settings.get().a4;
    const tg = targets();
    let best = 0, bestCents = Infinity;
    tg.forEach((m, i) => {
      const c = centsBetween(f.freq, midiToFreq(m, a4, centOffset));
      if (Math.abs(c) < Math.abs(bestCents)) {
        best = i;
        bestCents = c;
      }
    });
    // Larger than a fourth away from every string: show the raw note instead.
    if (Math.abs(bestCents) > 250) {
      big.textContent = noteName(12 * Math.log2(f.freq / a4) + 69);
      info.textContent = `${f.freq.toFixed(1)} Hz`;
      return;
    }
    const target = midiToFreq(tg[best], a4, centOffset);
    big.textContent = noteName(tg[best]);
    big.style.color = Math.abs(bestCents) < 5 ? '#5cff9d' : '#e8ecf4';
    info.textContent = `${t('target')} ${target.toFixed(2)} Hz · ${f.freq.toFixed(2)} Hz · ${bestCents > 0 ? '+' : ''}${bestCents.toFixed(1)} ${t('cents')}`;
    needle.style.left = `${50 + Math.max(-50, Math.min(50, bestCents))}%`;
    cells.forEach((c, i) => c.classList.toggle('active', i === best));
    if (Math.abs(bestCents) < 5) {
      if (!inTuneSince) inTuneSince = performance.now();
      if (performance.now() - inTuneSince > 600 && !done[best]) {
        done[best] = true;
        cells[best].classList.add('done');
      }
    } else inTuneSince = 0;
  });

  renderGrid();
  const presetSel = select<string>([['', route.tuning ? `CDLC: ${tuningName(tuning, isBass)}` : '—'], ...PRESETS.map(([n]) => [n, n] as [string, string])], '', (v) => {
    const p = PRESETS.find(([n]) => n === v);
    if (p) tuning = p[1];
    else if (route.tuning) tuning = route.tuning;
    done.fill(false);
    renderGrid();
  });
  root.append(
    h('div', { class: 'topbar' },
      h('button', { onclick: () => navigate(route.back ?? { name: 'library' }) }, `‹ ${t('back')}`),
      h('h1', null, t('tuner')),
      presetSel,
      h('span', { class: 'muted' }, `${tuningName(tuning, isBass)}${capo ? ` · capo ${capo}` : ''}${centOffset ? ` · ${centOffset}¢` : ''}`),
      h('span', { class: 'spacer' }),
      h('button', { class: 'primary', onclick: () => void ensureInput(true) }, t('startInput')),
    ),
    h('div', { class: 'screen pad col' }, big, needleBox, info, grid, h('div', { class: 'card' }, monitor.el)),
  );
  void ensureInput();
  return () => {
    offFrame();
    monitor.destroy();
  };
}
