import { Tech, type PlayChart, type PlayEvent, type NoteGem } from '../types/song';
import { STRING_COLORS, THEME, VERDICT_COLORS, chordLabel, lowerBound } from './theme';

export interface TabOptions {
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
  if (g.tech & Tech.Bend) m.push(`b${g.bend >= 1 ? (g.bend === 1 ? 'full' : g.bend.toFixed(1)) : g.bend === 0.5 ? '½' : g.bend.toFixed(1)}`);
  if (g.tech & Tech.Vibrato) m.push('~');
  if (g.tech & Tech.PalmMute) m.push('PM');
  if (g.tech & Tech.Tremolo) m.push('tr');
  if (g.tech & Tech.PinchHarmonic) m.push('PH');
  if (g.tech & Tech.Slap) m.push('S');
  if (g.tech & Tech.Pluck) m.push('P');
  return m.join(' ');
}

export function gemText(g: NoteGem): string {
  if (g.tech & Tech.FretHandMute) return 'x';
  if (g.tech & Tech.Harmonic) return `<${g.fret}>`;
  return String(g.fret);
}

export class TabRenderer {
  private ctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private dpr = 1;
  results = new Map<number, string>();

  constructor(readonly canvas: HTMLCanvasElement, private chart: PlayChart, public opts: TabOptions) {
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    this.resize();
  }

  setChart(chart: PlayChart): void {
    this.chart = chart;
    this.results.clear();
  }

  resize(): void {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = Math.max(1, r.width);
    this.h = Math.max(1, r.height);
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
  }

  /** Maps a client x coordinate to song time (for tap-to-seek). */
  timeAt(clientX: number, now: number): number {
    const r = this.canvas.getBoundingClientRect();
    const x = clientX - r.left;
    const { pps, origin, start } = this.layout(now);
    return start + (x - origin) / pps;
  }

  private layout(now: number) {
    const pps = 170 * this.opts.zoom;
    if (!this.opts.paged) return { pps, origin: this.w * 0.22, start: now };
    const margin = 40;
    const pageDur = (this.w - margin * 2) / pps;
    const pageStart = Math.floor(now / pageDur) * pageDur;
    return { pps, origin: margin, start: pageStart };
  }

  draw(now: number): void {
    const { ctx, w, h, chart } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = THEME.bg;
    ctx.fillRect(0, 0, w, h);
    const strings = chart.isBass ? 4 : 6;
    const top = Math.max(46, h * 0.2);
    const bottom = h - Math.max(18, h * 0.08);
    const gap = (bottom - top) / (strings - 1);
    // TAB convention: highest string on top.
    const yOf = (s: number) => top + (strings - 1 - s) * gap;
    const { pps, origin, start } = this.layout(now);
    const xOf = (t: number) => origin + (t - start) * pps;
    const t0 = start - origin / pps;
    const t1 = start + (w - origin) / pps;

    // Sections
    ctx.font = '600 12px system-ui, sans-serif';
    ctx.textBaseline = 'top';
    for (const s of chart.sections) {
      if (s.end < t0 || s.start > t1) continue;
      const x = xOf(s.start);
      ctx.fillStyle = THEME.dim;
      ctx.fillText(s.name.toUpperCase(), Math.max(4, x + 3), 4);
    }

    // Bar lines (measure starts) and beat ticks
    const bi = Math.max(0, lowerBound(chart.beats, t0) - 1);
    for (let i = bi; i < chart.beats.length && chart.beats[i].time <= t1; i++) {
      const b = chart.beats[i];
      const x = xOf(b.time);
      if (b.downbeat) {
        ctx.strokeStyle = '#59627a';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, bottom);
        ctx.stroke();
        ctx.fillStyle = THEME.dim;
        ctx.font = '11px system-ui, sans-serif';
        if (b.measure >= 0) ctx.fillText(String(b.measure), x + 3, top - 14);
      } else {
        ctx.strokeStyle = '#262c3b';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, bottom);
        ctx.stroke();
      }
    }

    // Strings
    for (let s = 0; s < strings; s++) {
      ctx.strokeStyle = STRING_COLORS[s] + '88';
      ctx.lineWidth = 1 + (strings - 1 - s) * 0.25;
      ctx.beginPath();
      ctx.moveTo(0, yOf(s));
      ctx.lineTo(w, yOf(s));
      ctx.stroke();
    }

    // Hand-shape chord names (covers arpeggios where notes are single).
    ctx.textBaseline = 'alphabetic';
    for (const hs of chart.handShapes) {
      if (hs.end < t0 || hs.start > t1) continue;
      const x0 = xOf(hs.start), x1 = xOf(hs.end);
      ctx.fillStyle = 'rgba(255,207,92,0.07)';
      ctx.fillRect(x0, top - 6, Math.max(2, x1 - x0), bottom - top + 12);
      ctx.fillStyle = THEME.accent;
      ctx.font = '700 15px system-ui, sans-serif';
      ctx.fillText(chordLabel(chart.chordTemplates[hs.chordId]?.name) + (hs.arpeggio ? ' (arp)' : ''), x0 + 2, top - 20);
    }

    // Notes
    const fontSize = Math.max(13, Math.min(22, gap * 0.62));
    const i0 = lowerBound(chart.events, t0 - 4);
    const nextIdx = lowerBound(chart.events, now);
    for (let i = i0; i < chart.events.length; i++) {
      const e = chart.events[i];
      if (e.time > t1) break;
      if (e.time + e.sustain < t0) continue;
      const x = xOf(e.time);
      const current = Math.abs(e.time - now) < 0.12;
      const isNext = i === nextIdx || i === nextIdx + 1;
      this.drawEvent(e, x, yOf, fontSize, pps, current, isNext);
    }

    // Playhead
    const px = xOf(now);
    ctx.strokeStyle = THEME.accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, top - 24);
    ctx.lineTo(px, bottom + 10);
    ctx.stroke();
  }

  private drawEvent(e: PlayEvent, x: number, yOf: (s: number) => number, fontSize: number, pps: number, current: boolean, isNext: boolean): void {
    const ctx = this.ctx;
    const verdict = this.results.get(e.index);
    if (e.isChord) {
      const ys = e.gems.map((g) => yOf(g.string));
      ctx.strokeStyle = current ? THEME.accent : '#5b6480';
      ctx.lineWidth = current ? 2 : 1;
      ctx.strokeRect(x - fontSize * 0.6, Math.min(...ys) - fontSize * 0.7, fontSize * 1.2, Math.max(...ys) - Math.min(...ys) + fontSize * 1.4);
      ctx.fillStyle = current ? THEME.accent : '#d9dde8';
      ctx.font = `700 ${Math.round(fontSize * 0.8)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(chordLabel(this.chart.chordTemplates[e.chordId]?.name), x, Math.min(...ys) - fontSize * 0.85);
    }
    for (const g of e.gems) {
      const y = yOf(g.string);
      if (g.sustain > 0.2) {
        const len = g.sustain * pps;
        ctx.strokeStyle = STRING_COLORS[g.string] + 'aa';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(x + fontSize * 0.5, y);
        if (g.tech & Tech.Slide && g.slideTo >= 0) ctx.lineTo(x + len, y + (g.slideTo > g.fret ? -fontSize * 0.4 : fontSize * 0.4));
        else ctx.lineTo(x + len, y);
        ctx.stroke();
        if (g.tech & Tech.Vibrato) {
          ctx.beginPath();
          for (let k = 0; k < len - fontSize * 0.5; k += 4) ctx.lineTo(x + fontSize * 0.5 + k, y - 5 + Math.sin(k / 3) * 2);
          ctx.stroke();
        }
      }
      const text = gemText(g);
      ctx.font = `700 ${fontSize}px ui-monospace, Menlo, monospace`;
      const tw = ctx.measureText(text).width;
      ctx.fillStyle = verdict ? VERDICT_COLORS[verdict] : current ? '#ffffff' : isNext ? '#202638' : THEME.bg;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x - tw / 2 - 4, y - fontSize * 0.6, tw + 8, fontSize * 1.2, 4);
      else ctx.rect(x - tw / 2 - 4, y - fontSize * 0.6, tw + 8, fontSize * 1.2);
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
