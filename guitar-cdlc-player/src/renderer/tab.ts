import { Tech, type PlayChart, type PlayEvent, type NoteGem } from '../types/song';
import { STRING_COLORS, THEME, VERDICT_COLORS, chordLabel, lowerBound } from './theme';
import { TabLayout, gemText } from './tabLayout';

export { gemText };

export interface TabOptions {
  /** Horizontal zoom (1 = 170 px per second). */
  zoom: number;
  paged: boolean;
  leftHanded?: boolean;
}

/** Text annotations for techniques under a TAB number. */
function techMarks(g: NoteGem): string {
  const m: string[] = [];
  if (g.tech & Tech.HammerOn) m.push('h');
  if (g.tech & Tech.PullOff) m.push('p');
  if (g.tech & Tech.Tap) m.push('T');
  if (g.tech & Tech.Slide && g.slideTo >= 0) m.push(g.slideTo > g.fret ? '/' : '\\');
  if (g.tech & Tech.UnpitchedSlide) m.push(g.slideUnpitchTo > g.fret ? '/~' : '\\~');
  if (g.tech & Tech.Bend) m.push(`b${g.bend === 0.5 ? '½' : g.bend === 1 ? 'full' : g.bend.toFixed(1)}`);
  if (g.tech & Tech.Vibrato) m.push('~');
  if (g.tech & Tech.PalmMute) m.push('PM');
  if (g.tech & Tech.Tremolo) m.push('tr');
  if (g.tech & Tech.PinchHarmonic) m.push('PH');
  if (g.tech & Tech.Slap) m.push('S');
  if (g.tech & Tech.Pluck) m.push('P');
  return m.join(' ');
}

export class TabRenderer {
  private ctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private layout: TabLayout | null = null;
  private layoutKey = '';
  /** Event indices whose chord name is drawn (first of a run, never twice at one spot). */
  private namedChords = new Set<number>();
  results = new Map<number, string>();

  constructor(readonly canvas: HTMLCanvasElement, private chart: PlayChart, public opts: TabOptions) {
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    this.indexChordNames();
    this.resize();
  }

  setChart(chart: PlayChart): void {
    this.chart = chart;
    this.results.clear();
    this.layoutKey = '';
    this.indexChordNames();
  }

  private indexChordNames(): void {
    this.namedChords.clear();
    const hsStarts = this.chart.handShapes.map((h) => ({ t: h.start, id: h.chordId }));
    let prev: PlayEvent | null = null;
    for (const e of this.chart.events) {
      if (!e.isChord) continue;
      const repeated = prev && prev.chordId === e.chordId && e.time - prev.time < 2.5;
      const coveredByShape = hsStarts.some((h) => h.id === e.chordId && Math.abs(h.t - e.time) < 0.05);
      if (!repeated && !coveredByShape) this.namedChords.add(e.index);
      prev = e;
    }
  }

  resize(): void {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(3, window.devicePixelRatio || 1);
    this.w = Math.max(1, r.width);
    this.h = Math.max(1, r.height);
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
  }

  private geometry() {
    const strings = this.chart.isBass ? 4 : 6;
    const top = Math.max(50, this.h * 0.2);
    const bottom = this.h - Math.max(22, this.h * 0.1);
    const gap = (bottom - top) / (strings - 1);
    const fontSize = Math.max(13, Math.min(22, gap * 0.62));
    const key = `${this.opts.zoom}|${fontSize.toFixed(1)}|${this.chart.events.length}`;
    if (key !== this.layoutKey || !this.layout) {
      this.layoutKey = key;
      this.layout = new TabLayout(this.chart, 170 * this.opts.zoom, fontSize * 0.64, 10);
    }
    return { strings, top, bottom, gap, fontSize, L: this.layout };
  }

  /** Screen x of layout x for the current view. */
  private view(now: number, L: TabLayout) {
    const xNow = L.x(now);
    if (!this.opts.paged) {
      const origin = this.w * 0.22;
      return { sx: (X: number) => origin + (X - xNow), X0: xNow - origin, X1: xNow - origin + this.w };
    }
    const margin = 40;
    const pageW = this.w - margin * 2;
    const start = Math.floor(xNow / pageW) * pageW;
    return { sx: (X: number) => margin + (X - start), X0: start - margin, X1: start - margin + this.w };
  }

  /** Maps a client x coordinate to song time (tap-to-seek). */
  timeAt(clientX: number, now: number): number {
    const { L } = this.geometry();
    const v = this.view(now, L);
    const x = clientX - this.canvas.getBoundingClientRect().left;
    return L.t(v.X0 + x);
  }

  draw(now: number): void {
    const { ctx, w, h, chart } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = THEME.bg;
    ctx.fillRect(0, 0, w, h);
    const { strings, top, bottom, gap, fontSize, L } = this.geometry();
    const yOf = (s: number) => top + (strings - 1 - s) * gap; // TAB: highest string on top
    const v = this.view(now, L);
    const xOf = (t: number) => v.sx(L.x(t));
    const t0 = L.t(v.X0), t1 = L.t(v.X1);

    ctx.font = '600 12px system-ui, sans-serif';
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    for (const s of chart.sections) {
      if (s.end < t0 || s.start > t1) continue;
      ctx.fillStyle = THEME.dim;
      ctx.fillText(s.name.toUpperCase(), Math.max(4, xOf(s.start) + 3), 4);
    }

    const bi = Math.max(0, lowerBound(chart.beats, t0) - 1);
    for (let i = bi; i < chart.beats.length && chart.beats[i].time <= t1; i++) {
      const b = chart.beats[i];
      const x = xOf(b.time);
      ctx.strokeStyle = b.downbeat ? '#59627a' : '#232939';
      ctx.lineWidth = b.downbeat ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, bottom);
      ctx.stroke();
      if (b.downbeat && b.measure >= 0) {
        ctx.fillStyle = THEME.dim;
        ctx.font = '11px system-ui, sans-serif';
        ctx.fillText(String(b.measure), x + 3, top - 14);
      }
    }

    for (let s = 0; s < strings; s++) {
      ctx.strokeStyle = STRING_COLORS[s] + '88';
      ctx.lineWidth = 1 + (strings - 1 - s) * 0.25;
      ctx.beginPath();
      ctx.moveTo(0, yOf(s));
      ctx.lineTo(w, yOf(s));
      ctx.stroke();
    }

    ctx.textBaseline = 'alphabetic';
    for (const hs of chart.handShapes) {
      if (hs.end < t0 || hs.start > t1) continue;
      const x0 = xOf(hs.start), x1 = xOf(hs.end);
      ctx.fillStyle = 'rgba(255,207,92,0.07)';
      ctx.fillRect(x0 - fontSize * 0.6, top - 6, Math.max(2, x1 - x0 + fontSize * 0.6), bottom - top + 12);
      ctx.fillStyle = THEME.accent;
      ctx.font = '700 15px system-ui, sans-serif';
      ctx.fillText(chordLabel(chart.chordTemplates[hs.chordId]?.name) + (hs.arpeggio ? ' (arp)' : ''), x0 - fontSize * 0.5, top - 22);
    }

    const i0 = lowerBound(chart.events, t0 - 4);
    const nextIdx = lowerBound(chart.events, now);
    // Draw back-to-front by time so that even if boxes touched, later notes never hide earlier digits.
    for (let i = i0; i < chart.events.length; i++) {
      const e = chart.events[i];
      if (e.time > t1) break;
      if (e.time + e.sustain < t0) continue;
      const current = Math.abs(e.time - now) < 0.12;
      const isNext = i === nextIdx || i === nextIdx + 1;
      this.drawSustains(e, xOf, yOf, fontSize);
      this.drawEvent(e, xOf(e.time), yOf, fontSize, current, isNext, top);
    }

    const px = xOf(now);
    ctx.strokeStyle = THEME.accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, top - 24);
    ctx.lineTo(px, bottom + 10);
    ctx.stroke();
  }

  private drawSustains(e: PlayEvent, xOf: (t: number) => number, yOf: (s: number) => number, fontSize: number): void {
    const ctx = this.ctx;
    const x = xOf(e.time);
    for (const g of e.gems) {
      if (g.sustain <= 0.2) continue;
      const y = yOf(g.string);
      const xe = xOf(e.time + g.sustain);
      ctx.strokeStyle = STRING_COLORS[g.string] + 'aa';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(x + fontSize * 0.6, y);
      if (g.tech & Tech.Slide && g.slideTo >= 0) ctx.lineTo(xe, y + (g.slideTo > g.fret ? -fontSize * 0.4 : fontSize * 0.4));
      else if (g.tech & Tech.Vibrato) for (let k = x + fontSize * 0.6; k < xe; k += 3) ctx.lineTo(k, y + Math.sin(k / 3) * 2);
      else ctx.lineTo(xe, y);
      ctx.stroke();
    }
  }

  private drawEvent(e: PlayEvent, x: number, yOf: (s: number) => number, fontSize: number, current: boolean, isNext: boolean, top: number): void {
    const ctx = this.ctx;
    const verdict = this.results.get(e.index);
    if (e.isChord) {
      const ys = e.gems.map((g) => yOf(g.string));
      const maxW = Math.max(...e.gems.map((g) => gemText(g).length)) * fontSize * 0.64 + 8;
      ctx.strokeStyle = current ? THEME.accent : '#5b6480';
      ctx.lineWidth = current ? 2 : 1;
      ctx.strokeRect(x - maxW / 2 - 2, Math.min(...ys) - fontSize * 0.7, maxW + 4, Math.max(...ys) - Math.min(...ys) + fontSize * 1.4);
      if (this.namedChords.has(e.index)) {
        ctx.fillStyle = current ? THEME.accent : '#d9dde8';
        ctx.font = `700 ${Math.round(fontSize * 0.8)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText(chordLabel(this.chart.chordTemplates[e.chordId]?.name), x, Math.max(top - 4, Math.min(...ys) - fontSize * 0.85));
      }
    }
    for (const g of e.gems) {
      const y = yOf(g.string);
      const text = gemText(g);
      ctx.font = `700 ${fontSize}px ui-monospace, Menlo, monospace`;
      const tw = ctx.measureText(text).width;
      ctx.fillStyle = verdict ? VERDICT_COLORS[verdict] : current ? '#ffffff' : isNext ? '#202638' : THEME.bg;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x - tw / 2 - 3, y - fontSize * 0.6, tw + 6, fontSize * 1.2, 4);
      else ctx.rect(x - tw / 2 - 3, y - fontSize * 0.6, tw + 6, fontSize * 1.2);
      ctx.fill();
      if (isNext && !verdict) {
        ctx.strokeStyle = THEME.accent;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      ctx.fillStyle = verdict || current ? '#0d1018' : STRING_COLORS[g.string];
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x, y + 1);
      const marks = techMarks(g);
      if (marks) {
        ctx.font = `600 ${Math.round(fontSize * 0.55)}px system-ui, sans-serif`;
        ctx.fillStyle = THEME.dim;
        ctx.fillText(marks, x, y + fontSize * 0.95);
      }
      ctx.textBaseline = 'alphabetic';
    }
    ctx.textAlign = 'left';
  }
}
