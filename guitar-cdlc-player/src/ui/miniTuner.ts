import { h } from './dom';
import { t } from '../i18n';
import { audioInput } from '../audio/input';
import { settings } from '../settings/settings';
import { centsBetween, fretMidi, midiToFreq, noteName, tuningName } from '../audio/notes';
import { fromDb } from '../audio/dsp';
import type { PlayChart } from '../types/song';

/**
 * Compact pre-song tuner. Targets are the open strings of the chart's tuning (incl. transpose)
 * with the capo applied, computed by the same fretMidi() the judge uses.
 */
export function miniTuner(chart: PlayChart): { el: HTMLElement; destroy(): void } {
  const { tuning, capo, centOffset } = chart.info;
  const n = chart.isBass ? 4 : 6;
  const targets = Array.from({ length: n }, (_, s) => fretMidi(s, 0, tuning, capo, chart.isBass));
  const done = new Array(n).fill(false);
  const cells = targets.map((m, s) =>
    h('div', { class: 's' },
      h('span', { class: 'small muted' }, `${n - s}`),
      h('b', null, noteName(m)),
      h('span', { class: 'small muted' }, `${midiToFreq(m, settings.get().a4, centOffset).toFixed(1)}`),
      h('span', { class: 'cents' }, '')));
  const needle = h('div');
  needle.style.left = '50%';
  const readout = h('div', { class: 'small' }, '');
  let since = 0;
  const off = audioInput.onFrame((f) => {
    const p = settings.profile() ?? settings.get().profiles.usb;
    if (f.freq <= 0 || f.clarity < 0.85 || f.rms < fromDb(p.gateDb)) return;
    const a4 = settings.get().a4;
    let best = 0, bc = Infinity;
    targets.forEach((m, i) => {
      const c = centsBetween(f.freq, midiToFreq(m, a4, centOffset));
      if (Math.abs(c) < Math.abs(bc)) {
        best = i;
        bc = c;
      }
    });
    if (Math.abs(bc) > 250) {
      readout.textContent = `${f.freq.toFixed(1)} Hz`;
      return;
    }
    readout.textContent = `${noteName(targets[best])} · ${f.freq.toFixed(1)} Hz · ${bc > 0 ? '+' : ''}${bc.toFixed(0)} ${t('cents')}`;
    needle.style.left = `${50 + Math.max(-50, Math.min(50, bc))}%`;
    cells.forEach((c, i) => c.classList.toggle('active', i === best));
    (cells[best].lastChild as HTMLElement).textContent = `${bc > 0 ? '+' : ''}${bc.toFixed(0)}`;
    if (Math.abs(bc) < 5) {
      since ||= performance.now();
      if (performance.now() - since > 600 && !done[best]) {
        done[best] = true;
        cells[best].classList.add('done');
      }
    } else since = 0;
  });
  const el = h('div', { class: 'minituner' },
    h('div', { class: 'row' }, h('b', null, `${t('tuner')}: ${tuningName(tuning, chart.isBass)}${capo ? ` · capo ${capo}` : ''}${centOffset ? ` · ${centOffset}¢` : ''}`), readout),
    h('div', { class: 'needle small-needle' }, needle),
    h('div', { class: 'strings', style: `grid-template-columns:repeat(${n},1fr)` }, ...cells),
  );
  return { el, destroy: off };
}
