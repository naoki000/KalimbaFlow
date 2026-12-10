import * as THREE from 'three';
import { Tech, type PlayChart, type PlayEvent, type NoteGem } from '../types/song';
import { STRING_COLORS, THEME, VERDICT_COLORS, chordLabel, lowerBound, lowerBoundBy } from './theme';

const FW = 1; // fret width (world units)
const MAX_FRET = 24;
const LOOKAHEAD = 4.5; // seconds visible ahead at noteSpeed 1

function makeLabelTexture(text: string, color: string, bg?: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  const fs = 56;
  const ctx = c.getContext('2d')!;
  ctx.font = `800 ${fs}px system-ui, sans-serif`;
  const w = Math.max(64, Math.ceil(ctx.measureText(text).width + 24));
  c.width = w;
  c.height = 80;
  const g = c.getContext('2d')!;
  if (bg) {
    g.fillStyle = bg;
    g.beginPath();
    if (g.roundRect) g.roundRect(0, 0, w, 80, 16);
    else g.rect(0, 0, w, 80);
    g.fill();
  }
  g.font = `800 ${fs}px system-ui, sans-serif`;
  g.fillStyle = color;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 8;
  g.strokeStyle = 'rgba(0,0,0,0.8)';
  g.strokeText(text, w / 2, 42);
  g.fillText(text, w / 2, 42);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.userData = { aspect: w / 80 };
  return tex;
}

class Pool<T extends THREE.Object3D> {
  private items: T[] = [];
  private used = 0;
  constructor(private readonly create: () => T, private readonly parent: THREE.Object3D) {}
  begin(): void {
    this.used = 0;
  }
  next(): T {
    let o = this.items[this.used];
    if (!o) {
      o = this.create();
      this.items.push(o);
      this.parent.add(o);
    }
    this.used++;
    o.visible = true;
    return o;
  }
  end(): void {
    for (let i = this.used; i < this.items.length; i++) this.items[i].visible = false;
  }
}

export interface HighwayOptions {
  noteSpeed: number;
}

export class HighwayRenderer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(48, 1, 0.1, 200);
  private world = new THREE.Group();
  private gemGeo = new THREE.BoxGeometry(FW * 0.78, 0.3, 0.28);
  private gemMats: THREE.MeshStandardMaterial[];
  private muteMat = new THREE.MeshStandardMaterial({ color: '#8b90a0', roughness: 0.5 });
  private verdictMats = new Map<string, THREE.MeshStandardMaterial>();
  private tailMats: THREE.MeshBasicMaterial[];
  private gems: Pool<THREE.Mesh>;
  private tails: Pool<THREE.Mesh>;
  private labels: Pool<THREE.Sprite>;
  private frames: Pool<THREE.Mesh>;
  private beatLines: Pool<THREE.Mesh>;
  private texCache = new Map<string, THREE.CanvasTexture>();
  private anchorZone: THREE.Mesh;
  private camX = 6;
  private feedback: { text: string; color: string; until: number }[] = [];
  private feedbackSprite: THREE.Sprite;
  results = new Map<number, string>();
  private stringCount = 6;

  constructor(readonly canvas: HTMLCanvasElement, private chart: PlayChart, public opts: HighwayOptions) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.scene.background = new THREE.Color(THEME.bg);
    this.scene.fog = new THREE.Fog(THEME.bg, 30, 62);
    this.scene.add(new THREE.AmbientLight('#ffffff', 1.6));
    const dir = new THREE.DirectionalLight('#ffffff', 1.4);
    dir.position.set(3, 10, 6);
    this.scene.add(dir);
    this.scene.add(this.world);
    this.gemMats = STRING_COLORS.map((c) => new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.25, roughness: 0.4 }));
    this.tailMats = STRING_COLORS.map((c) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.55 }));
    for (const [k, c] of Object.entries(VERDICT_COLORS)) this.verdictMats.set(k, new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.6 }));
    const tailGeo = new THREE.BoxGeometry(1, 1, 1);
    this.gems = new Pool(() => new THREE.Mesh(this.gemGeo, this.gemMats[0]), this.world);
    this.tails = new Pool(() => new THREE.Mesh(tailGeo, this.tailMats[0]), this.world);
    this.labels = new Pool(() => new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, transparent: true })), this.world);
    this.frames = new Pool(() => new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: THEME.accent, transparent: true, opacity: 0.18, side: THREE.DoubleSide })), this.world);
    this.beatLines = new Pool(() => new THREE.Mesh(new THREE.BoxGeometry(1, 0.02, 0.05), new THREE.MeshBasicMaterial({ color: '#3a4256' })), this.world);
    this.anchorZone = new THREE.Mesh(new THREE.PlaneGeometry(1, 70), new THREE.MeshBasicMaterial({ color: '#2a3350', transparent: true, opacity: 0.55 }));
    this.anchorZone.rotation.x = -Math.PI / 2;
    this.anchorZone.position.set(0, 0.005, -34);
    this.world.add(this.anchorZone);
    this.feedbackSprite = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, transparent: true }));
    this.scene.add(this.feedbackSprite);
    this.buildStatic();
    this.resize();
  }

  setChart(chart: PlayChart): void {
    this.chart = chart;
    this.results.clear();
    this.buildStatic();
  }

  private yOf(s: number): number {
    return 0.35 + s * 0.42;
  }

  private buildStatic(): void {
    this.world.children.filter((c) => c.userData.static).forEach((c) => this.world.remove(c));
    const add = (o: THREE.Object3D) => {
      o.userData.static = true;
      this.world.add(o);
    };
    this.stringCount = this.chart.isBass ? 4 : 6;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(MAX_FRET * FW + 2, 70), new THREE.MeshBasicMaterial({ color: '#141927' }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.set((MAX_FRET * FW) / 2, 0, -34);
    add(floor);
    for (let f = 0; f <= MAX_FRET; f++) {
      const wire = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.02, 70), new THREE.MeshBasicMaterial({ color: f === 0 ? '#c8ccd8' : '#4a5370' }));
      wire.position.set(f * FW, 0.01, -34);
      add(wire);
      if (f > 0) {
        const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.tex(String(f), [3, 5, 7, 9, 12, 15, 17, 19, 21, 24].includes(f) ? '#ffcf5c' : '#9aa3b8'), depthTest: false }));
        s.scale.set(0.5, 0.36, 1);
        s.position.set((f - 0.5) * FW, 0.02, 0.9);
        add(s);
      }
    }
    for (let s = 0; s < this.stringCount; s++) {
      const str = new THREE.Mesh(new THREE.BoxGeometry(MAX_FRET * FW, 0.035 + (this.stringCount - s) * 0.006, 0.035), new THREE.MeshBasicMaterial({ color: STRING_COLORS[s] }));
      str.position.set((MAX_FRET * FW) / 2, this.yOf(s), 0);
      add(str);
    }
  }

  private tex(text: string, color: string, bg?: string): THREE.CanvasTexture {
    const k = `${text}|${color}|${bg ?? ''}`;
    let t = this.texCache.get(k);
    if (!t) this.texCache.set(k, (t = makeLabelTexture(text, color, bg)));
    return t;
  }

  private label(text: string, color: string, x: number, y: number, z: number, h = 0.36, bg?: string): void {
    const s = this.labels.next();
    const t = this.tex(text, color, bg);
    s.material.map = t;
    s.material.needsUpdate = true;
    s.scale.set(h * (t.userData.aspect as number), h, 1);
    s.position.set(x, y, z);
  }

  resize(): void {
    const r = this.canvas.getBoundingClientRect();
    const w = Math.max(1, r.width), h = Math.max(1, r.height);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  showFeedback(verdict: string, text: string): void {
    this.feedback = [{ text, color: VERDICT_COLORS[verdict] ?? '#fff', until: performance.now() + 550 }];
  }

  private techLabel(g: NoteGem): string {
    const parts: string[] = [];
    if (g.tech & Tech.HammerOn) parts.push('H');
    if (g.tech & Tech.PullOff) parts.push('P');
    if (g.tech & Tech.Tap) parts.push('T');
    if (g.tech & Tech.Bend) parts.push(g.bend >= 1 ? `↑${g.bend === 1 ? 'full' : g.bend}` : '↑½');
    if (g.tech & Tech.Vibrato) parts.push('~');
    if (g.tech & Tech.PalmMute) parts.push('PM');
    if (g.tech & Tech.Harmonic) parts.push('◇');
    if (g.tech & Tech.PinchHarmonic) parts.push('PH');
    if (g.tech & Tech.Tremolo) parts.push('≈');
    if (g.tech & Tech.Accent) parts.push('>');
    return parts.join(' ');
  }

  draw(now: number): void {
    const chart = this.chart;
    const speed = 9 * this.opts.noteSpeed;
    const ahead = LOOKAHEAD / this.opts.noteSpeed;
    const zOf = (t: number) => -(t - now) * speed;
    this.gems.begin();
    this.tails.begin();
    this.labels.begin();
    this.frames.begin();
    this.beatLines.begin();

    // Anchor (fret-hand position) drives the camera.
    const ai = Math.max(0, lowerBoundBy(chart.anchors, now + 0.6, (a) => a.start) - 1);
    const anchor = chart.anchors[ai];
    const aFret = anchor ? Math.max(1, anchor.fret) : 1;
    const aWidth = anchor ? Math.max(4, anchor.width) : 4;
    this.anchorZone.scale.x = aWidth * FW;
    this.anchorZone.position.x = (aFret - 1 + aWidth / 2) * FW;
    const target = (aFret - 1 + aWidth / 2) * FW;
    this.camX += (target - this.camX) * 0.06;
    this.camera.position.set(this.camX, 4.6, 6.2);
    this.camera.lookAt(this.camX, 0.6, -9);

    // Beat lines
    const bi = lowerBound(chart.beats, now - 0.3);
    for (let i = bi; i < chart.beats.length && chart.beats[i].time < now + ahead; i++) {
      const b = chart.beats[i];
      const m = this.beatLines.next();
      m.scale.set(MAX_FRET * FW, b.downbeat ? 2.5 : 1, b.downbeat ? 1.6 : 1);
      m.position.set((MAX_FRET * FW) / 2, 0.02, zOf(b.time));
    }

    // Notes, back-to-front is not needed (opaque).
    const i0 = lowerBound(chart.events, now - 3);
    for (let i = i0; i < chart.events.length; i++) {
      const e = chart.events[i];
      if (e.time > now + ahead) break;
      if (e.time + e.sustain < now - 0.25) continue;
      this.drawEvent(e, now, zOf, anchor ? { fret: aFret, width: aWidth } : null);
    }

    // Current chord name over the strike line.
    const fb = this.feedback[0];
    if (fb && performance.now() < fb.until) {
      const t = this.tex(fb.text, fb.color);
      this.feedbackSprite.visible = true;
      this.feedbackSprite.material.map = t;
      this.feedbackSprite.material.needsUpdate = true;
      this.feedbackSprite.scale.set(0.9 * (t.userData.aspect as number), 0.9, 1);
      this.feedbackSprite.position.set(this.camX, this.yOf(this.stringCount - 1) + 1.1, 0.2);
    } else this.feedbackSprite.visible = false;

    this.gems.end();
    this.tails.end();
    this.labels.end();
    this.frames.end();
    this.beatLines.end();
    this.renderer.render(this.scene, this.camera);
  }

  private drawEvent(e: PlayEvent, now: number, zOf: (t: number) => number, anchor: { fret: number; width: number } | null): void {
    const z = zOf(e.time);
    const passed = e.time < now;
    const verdict = this.results.get(e.index);
    if (e.isChord) {
      const fretted = e.gems.filter((g) => g.fret > 0).map((g) => g.fret);
      const lo = fretted.length ? Math.min(...fretted) : anchor?.fret ?? 1;
      const hi = fretted.length ? Math.max(...fretted) : (anchor?.fret ?? 1) + 3;
      const top = this.yOf(Math.max(...e.gems.map((g) => g.string))) + 0.3;
      if (!passed) {
        const fr = this.frames.next();
        fr.scale.set((hi - lo + 1.2) * FW, top, 1);
        fr.position.set((lo - 1 + (hi - lo + 1) / 2) * FW, top / 2, z - 0.15);
        fr.rotation.set(0, 0, 0);
        this.label(chordLabel(this.chart.chordTemplates[e.chordId]?.name), THEME.accent, (lo - 1 + (hi - lo + 1) / 2) * FW, top + 0.35, z, 0.5);
      }
    }
    for (const g of e.gems) {
      if (g.string >= this.stringCount) continue;
      const y = this.yOf(g.string);
      const open = g.fret === 0;
      const x = open ? ((anchor?.fret ?? 1) - 1 + (anchor?.width ?? 4) / 2) * FW : (g.fret - 0.5) * FW;
      // Sustain / slide tail
      if (g.sustain > 0.05) {
        const z0 = Math.min(0, z), z1 = zOf(e.time + g.sustain);
        if (z1 < 0.5) {
          const tail = this.tails.next();
          tail.material = this.tailMats[g.string];
          let x1 = x;
          if (g.tech & Tech.Slide && g.slideTo > 0) x1 = (g.slideTo - 0.5) * FW;
          else if (g.tech & Tech.UnpitchedSlide && g.slideUnpitchTo > 0) x1 = (g.slideUnpitchTo - 0.5) * FW;
          const startX = passed ? x + (x1 - x) * Math.min(1, (now - e.time) / g.sustain) : x;
          const dx = x1 - startX, dz = z1 - z0;
          const len = Math.hypot(dx, dz);
          tail.scale.set(0.12, 0.05, len);
          tail.position.set(startX + dx / 2, y - 0.08, z0 + dz / 2);
          tail.rotation.set(0, Math.atan2(dx, dz), 0);
        }
      }
      if (passed && !(verdict && now - e.time < 0.25)) continue;
      const m = this.gems.next();
      const muted = (g.tech & Tech.FretHandMute) !== 0;
      m.material = verdict ? this.verdictMats.get(verdict)! : muted ? this.muteMat : this.gemMats[g.string];
      if (open) m.scale.set(((anchor?.width ?? 4) * FW) / (FW * 0.78), 0.45, 0.8);
      else if (g.tech & Tech.Harmonic) m.scale.set(0.75, 1.2, 1);
      else m.scale.set(1, 1, 1);
      m.rotation.set(0, 0, g.tech & Tech.Harmonic ? Math.PI / 4 : 0);
      m.position.set(x, y, Math.min(z, 0.3));
      if (!open) this.label(muted ? 'X' : String(g.fret), '#ffffff', x, y + 0.02, Math.min(z, 0.3) + 0.16, 0.3);
      else this.label('0', '#ffffff', x, y + 0.02, Math.min(z, 0.3) + 0.4, 0.3);
      const tl = this.techLabel(g);
      if (tl) this.label(tl, '#e8ecf4', x, y + 0.34, z, 0.26);
    }
  }

  dispose(): void {
    this.renderer.dispose();
    for (const t of this.texCache.values()) t.dispose();
  }
}
