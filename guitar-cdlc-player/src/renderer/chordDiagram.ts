import type { ChordTemplate } from '../types/song';
import { STRING_COLORS, THEME, chordLabel } from './theme';

export interface DiagramLabels {
  unknownName: string;
  unknownFingers: string;
  next: string;
}

/**
 * Draws a chord box from the CDLC chord template exactly as authored (no substitution with
 * "standard" shapes). Strings left-to-right = low to high.
 */
export function drawChordDiagram(
  ctx: CanvasRenderingContext2D,
  tpl: ChordTemplate | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
  labels: DiagramLabels,
  strings = 6,
  small = false,
): void {
  ctx.save();
  ctx.fillStyle = THEME.panel;
  ctx.fillRect(x, y, w, h);
  if (!tpl) {
    ctx.restore();
    return;
  }
  const name = chordLabel(tpl.name);
  const titleSize = small ? 14 : 22;
  ctx.fillStyle = name === '?' ? THEME.dim : THEME.accent;
  ctx.font = `800 ${titleSize}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText(name === '?' ? labels.unknownName : name, x + w / 2, y + 4);

  const frets = tpl.frets.slice(0, strings);
  const fingers = tpl.fingers.slice(0, strings);
  const fretted = frets.filter((f) => f > 0);
  const maxF = fretted.length ? Math.max(...fretted) : 0;
  const minF = fretted.length ? Math.min(...fretted) : 1;
  const rows = Math.max(4, maxF - (maxF > 4 ? minF : 1) + 1);
  const base = maxF > 4 ? minF : 1;

  const gx = x + w * 0.18, gw = w * 0.7;
  const gy = y + titleSize + (small ? 18 : 28), gh = h - (gy - y) - (small ? 8 : 26);
  const sx = (s: number) => gx + (gw * s) / (strings - 1);
  const fy = (r: number) => gy + (gh * r) / rows;

  ctx.strokeStyle = THEME.line;
  ctx.lineWidth = 1;
  for (let r = 0; r <= rows; r++) {
    ctx.lineWidth = r === 0 && base === 1 ? 4 : 1;
    ctx.beginPath();
    ctx.moveTo(gx, fy(r));
    ctx.lineTo(gx + gw, fy(r));
    ctx.stroke();
  }
  ctx.lineWidth = 1;
  for (let s = 0; s < strings; s++) {
    ctx.strokeStyle = STRING_COLORS[s] + 'aa';
    ctx.beginPath();
    ctx.moveTo(sx(s), gy);
    ctx.lineTo(sx(s), gy + gh);
    ctx.stroke();
  }
  if (base > 1) {
    ctx.fillStyle = THEME.text;
    ctx.font = `700 ${small ? 10 : 13}px system-ui, sans-serif`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${base}fr`, gx - 6, fy(0.5));
  }

  // Barre: the same finger on the same fret across >= 2 strings.
  const dot = Math.min(gw / (strings - 1), gh / rows) * 0.36;
  const barres = new Map<string, number[]>();
  frets.forEach((f, s) => {
    if (f > 0 && fingers[s] > 0) {
      const k = `${fingers[s]}:${f}`;
      barres.set(k, [...(barres.get(k) ?? []), s]);
    }
  });
  for (const [k, ss] of barres) {
    if (ss.length < 2) continue;
    const f = Number(k.split(':')[1]);
    const cy = fy(f - base + 0.5);
    ctx.fillStyle = '#e8ecf4';
    ctx.fillRect(sx(Math.min(...ss)), cy - dot * 0.7, sx(Math.max(...ss)) - sx(Math.min(...ss)), dot * 1.4);
  }

  let anyFingerUnknown = false;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  frets.forEach((f, s) => {
    const cx = sx(s);
    if (f < 0) {
      ctx.fillStyle = THEME.miss;
      ctx.font = `800 ${small ? 11 : 15}px system-ui, sans-serif`;
      ctx.fillText('×', cx, gy - (small ? 8 : 12));
      return;
    }
    if (f === 0) {
      ctx.strokeStyle = THEME.hit;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, gy - (small ? 8 : 12), small ? 4 : 6, 0, Math.PI * 2);
      ctx.stroke();
      return;
    }
    const cy = fy(f - base + 0.5);
    ctx.fillStyle = STRING_COLORS[s];
    ctx.beginPath();
    ctx.arc(cx, cy, dot, 0, Math.PI * 2);
    ctx.fill();
    const finger = fingers[s];
    if (finger >= 0) {
      ctx.fillStyle = '#0d1018';
      ctx.font = `800 ${Math.round(dot * 1.2)}px system-ui, sans-serif`;
      ctx.fillText(finger === 0 ? 'T' : String(finger), cx, cy + 1);
    } else anyFingerUnknown = true;
  });
  if (!small) {
    ctx.fillStyle = THEME.dim;
    ctx.font = '11px system-ui, sans-serif';
    ctx.textBaseline = 'bottom';
    const fr = frets.map((f) => (f < 0 ? 'x' : String(f))).join(' ');
    ctx.fillText(anyFingerUnknown ? `${fr}  (${labels.unknownFingers})` : fr, x + w / 2, y + h - 4);
  }
  ctx.restore();
}
