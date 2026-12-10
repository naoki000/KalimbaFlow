import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { Tech, type PlayChart, type PlayEvent, type NoteGem } from '../types/song';
import { STRING_COLORS, VERDICT_COLORS, chordLabel, lowerBound, lowerBoundBy } from './theme';

const FW = 1; // fret width (world units)
const MAX_FRET = 24;
const FAR = 70;
const LOOKAHEAD = 3; // seconds visible ahead at noteSpeed 1 (longer = far notes bunch up)
const GAP = 0.42;
const BASE = 0.5;
const INLAYS = [3, 5, 7, 9, 12, 15, 17, 19, 21, 24];

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d')!);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function labelTexture(text: string, color: string, weight = 800): THREE.CanvasTexture {
  const fs = 64;
  const probe = document.createElement('canvas').getContext('2d')!;
  probe.font = `${weight} ${fs}px system-ui, sans-serif`;
  const w = Math.max(72, Math.ceil(probe.measureText(text).width + 28));
  const tex = canvasTexture(w, 88, (g) => {
    g.font = `${weight} ${fs}px system-ui, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.lineWidth = 10;
    g.strokeStyle = 'rgba(0,0,0,0.85)';
    g.strokeText(text, w / 2, 46);
    g.fillStyle = color;
    g.fillText(text, w / 2, 46);
  });
  tex.userData = { aspect: w / 88 };
  return tex;
}

const glowTexture = () =>
  canvasTexture(128, 128, (g) => {
    const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    r.addColorStop(0, 'rgba(255,255,255,1)');
    r.addColorStop(0.25, 'rgba(255,255,255,0.55)');
    r.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = r;
    g.fillRect(0, 0, 128, 128);
  });

const ringTexture = () =>
  canvasTexture(128, 128, (g) => {
    g.strokeStyle = 'rgba(255,255,255,1)';
    g.lineWidth = 10;
    g.shadowColor = '#fff';
    g.shadowBlur = 16;
    g.beginPath();
    g.arc(64, 64, 44, 0, Math.PI * 2);
    g.stroke();
  });

const backdropTexture = () =>
  canvasTexture(4, 512, (g) => {
    const l = g.createLinearGradient(0, 0, 0, 512);
    l.addColorStop(0, '#05060c');
    l.addColorStop(0.45, '#0c1022');
    l.addColorStop(0.75, '#141a36');
    l.addColorStop(1, '#090b14');
    g.fillStyle = l;
    g.fillRect(0, 0, 4, 512);
  });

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
  /** false (default): low string on top, as seen when looking down at the guitar. */
  invertStrings?: boolean;
}

/**
 * Original 3D "note highway": the neck sits at the bottom of the screen, notes fly toward it
 * along fret lanes, each gem stands on a stem above its lane at the height of its string.
 */
export class HighwayRenderer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(45, 1, 0.1, 200);
  private world = new THREE.Group();
  private stat = new THREE.Group();
  private gemGeo = new RoundedBoxGeometry(FW * 0.72, 0.3, 0.26, 3, 0.08);
  private gemMats: THREE.MeshStandardMaterial[];
  private muteMat = new THREE.MeshStandardMaterial({ color: '#9aa0b4', emissive: '#30343f', roughness: 0.5 });
  private verdictMats = new Map<string, THREE.MeshStandardMaterial>();
  private stemMats: THREE.MeshBasicMaterial[];
  private markMats: THREE.MeshBasicMaterial[];
  private tailMats: THREE.MeshBasicMaterial[];
  private stringMats: THREE.MeshBasicMaterial[] = [];
  private strings: THREE.Mesh[] = [];
  private gems: Pool<THREE.Mesh>;
  private stems: Pool<THREE.Mesh>;
  private marks: Pool<THREE.Mesh>;
  private tails: Pool<THREE.Mesh>;
  private labels: Pool<THREE.Sprite>;
  private glows: Pool<THREE.Sprite>;
  private frames: Pool<THREE.Mesh>;
  private beatLines: Pool<THREE.Mesh>;
  private texCache = new Map<string, THREE.CanvasTexture>();
  private glowTex = glowTexture();
  private ringTex = ringTexture();
  private anchorZone: THREE.Mesh;
  private anchorEdgeL: THREE.Mesh;
  private anchorEdgeR: THREE.Mesh;
  private fretNums: THREE.Sprite[] = [];
  private camX = 6;
  private camW = 4;
  private feedback: { text: string; color: string; until: number } | null = null;
  private feedbackSprite: THREE.Sprite;
  private bursts: { x: number; y: number; color: string; start: number }[] = [];
  private flash = new Float64Array(6);
  private struck = new Set<number>();
  private stringCount = 6;
  results = new Map<number, string>();

  constructor(readonly canvas: HTMLCanvasElement, private chart: PlayChart, public opts: HighwayOptions) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.scene.background = backdropTexture();
    this.scene.fog = new THREE.Fog('#0c1022', 22, 44);
    this.scene.add(new THREE.AmbientLight('#ffffff', 1.4));
    const dir = new THREE.DirectionalLight('#ffffff', 1.6);
    dir.position.set(2, 8, 8);
    this.scene.add(dir);
    this.scene.add(this.world, this.stat);
    this.gemMats = STRING_COLORS.map((c) => new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.45, roughness: 0.3, metalness: 0.1 }));
    this.stemMats = STRING_COLORS.map((c) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.55, depthWrite: false }));
    this.markMats = STRING_COLORS.map((c) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.32, depthWrite: false }));
    this.tailMats = STRING_COLORS.map((c) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.6, depthWrite: false }));
    for (const [k, c] of Object.entries(VERDICT_COLORS)) this.verdictMats.set(k, new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.8 }));
    const unitBox = new THREE.BoxGeometry(1, 1, 1);
    const unitPlane = new THREE.PlaneGeometry(1, 1);
    this.gems = new Pool(() => new THREE.Mesh(this.gemGeo, this.gemMats[0]), this.world);
    this.stems = new Pool(() => new THREE.Mesh(unitBox, this.stemMats[0]), this.world);
    this.marks = new Pool(() => {
      const m = new THREE.Mesh(unitPlane, this.markMats[0]);
      m.rotation.x = -Math.PI / 2;
      return m;
    }, this.world);
    this.tails = new Pool(() => new THREE.Mesh(unitBox, this.tailMats[0]), this.world);
    this.labels = new Pool(() => new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, transparent: true })), this.world);
    this.glows = new Pool(() => new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true })), this.world);
    this.frames = new Pool(() => new THREE.Mesh(unitPlane, new THREE.MeshBasicMaterial({ color: '#ffe08a', transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false })), this.world);
    this.beatLines = new Pool(() => new THREE.Mesh(unitBox, new THREE.MeshBasicMaterial({ color: '#2b3352', transparent: true, opacity: 0.9 })), this.world);
    const zoneMat = new THREE.MeshBasicMaterial({ color: '#3a4d8f', transparent: true, opacity: 0.35, depthWrite: false });
    this.anchorZone = new THREE.Mesh(unitPlane, zoneMat);
    this.anchorZone.rotation.x = -Math.PI / 2;
    const edgeMat = new THREE.MeshBasicMaterial({ color: '#8fb4ff', transparent: true, opacity: 0.8 });
    this.anchorEdgeL = new THREE.Mesh(unitBox, edgeMat);
    this.anchorEdgeR = new THREE.Mesh(unitBox, edgeMat);
    this.world.add(this.anchorZone, this.anchorEdgeL, this.anchorEdgeR);
    this.feedbackSprite = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, transparent: true }));
    this.scene.add(this.feedbackSprite);
    this.buildStatic();
    this.resize();
  }

  setChart(chart: PlayChart): void {
    this.chart = chart;
    this.results.clear();
    this.struck.clear();
    this.buildStatic();
  }

  setInvert(v: boolean): void {
    this.opts.invertStrings = v;
    this.buildStatic();
  }

  private yOf(s: number): number {
    const n = this.stringCount;
    return BASE + (this.opts.invertStrings ? s : n - 1 - s) * GAP;
  }

  private get topY(): number {
    return BASE + (this.stringCount - 1) * GAP;
  }

  private buildStatic(): void {
    this.stat.clear();
    this.stringCount = this.chart.isBass ? 4 : 6;
    const add = (o: THREE.Object3D) => this.stat.add(o);
    const box = new THREE.BoxGeometry(1, 1, 1);
    const plane = new THREE.PlaneGeometry(1, 1);
    // Fret lanes (alternating shades) on the highway floor
    for (let f = 1; f <= MAX_FRET; f++) {
      const lane = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ color: f % 2 ? '#10152a' : '#0d1124' }));
      lane.rotation.x = -Math.PI / 2;
      lane.scale.set(FW, FAR, 1);
      lane.position.set((f - 0.5) * FW, -0.001, -FAR / 2 + 0.5);
      add(lane);
      if (INLAYS.includes(f)) {
        const dot = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ color: '#1b2244' }));
        dot.rotation.x = -Math.PI / 2;
        dot.scale.set(FW * 0.5, FAR, 1);
        dot.position.set((f - 0.5) * FW, 0, -FAR / 2 + 0.5);
        add(dot);
      }
    }
    // Fret wires: on the floor and up the neck
    for (let f = 0; f <= MAX_FRET; f++) {
      const col = f === 0 ? '#e9ecf5' : '#56608a';
      const wire = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ color: col }));
      wire.scale.set(f === 0 ? 0.08 : 0.03, 0.01, FAR);
      wire.position.set(f * FW, 0.002, -FAR / 2 + 0.5);
      add(wire);
      const up = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.55 }));
      up.scale.set(f === 0 ? 0.08 : 0.03, this.topY + 0.25, 0.02);
      up.position.set(f * FW, (this.topY + 0.25) / 2, -0.05);
      add(up);
    }
    // Neck backboard
    const board = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ color: '#05070e', transparent: true, opacity: 0.55, depthWrite: false }));
    board.scale.set(MAX_FRET * FW, this.topY + 0.3, 1);
    board.position.set((MAX_FRET * FW) / 2, (this.topY + 0.3) / 2, -0.08);
    add(board);
    // Strings
    this.strings = [];
    this.stringMats = [];
    for (let s = 0; s < this.stringCount; s++) {
      const mat = new THREE.MeshBasicMaterial({ color: STRING_COLORS[s] });
      const th = 0.03 + (this.stringCount - 1 - s) * 0.008;
      const str = new THREE.Mesh(box, mat);
      str.scale.set(MAX_FRET * FW, th, th);
      str.position.set((MAX_FRET * FW) / 2, this.yOf(s), 0);
      add(str);
      this.strings.push(str);
      this.stringMats.push(mat);
    }
    // Fret number row in front of the neck
    this.fretNums = [];
    for (let f = 1; f <= MAX_FRET; f++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.tex(String(f), '#8d96b4'), depthTest: false, transparent: true }));
      sp.scale.set(0.42, 0.3, 1);
      sp.position.set((f - 0.5) * FW, 0.05, 0.55);
      add(sp);
      this.fretNums.push(sp);
    }
  }

  private tex(text: string, color: string): THREE.CanvasTexture {
    const k = `${text}|${color}`;
    let t = this.texCache.get(k);
    if (!t) this.texCache.set(k, (t = labelTexture(text, color)));
    return t;
  }

  private label(text: string, color: string, x: number, y: number, z: number, h = 0.36, opacity = 1): void {
    const s = this.labels.next();
    const t = this.tex(text, color);
    if (s.material.map !== t) {
      s.material.map = t;
      s.material.needsUpdate = true;
    }
    s.material.opacity = opacity;
    s.scale.set(h * (t.userData.aspect as number), h, 1);
    s.position.set(x, y, z);
  }

  private glow(x: number, y: number, z: number, color: string, size: number, opacity: number, ring = false): void {
    const g = this.glows.next();
    const tex = ring ? this.ringTex : this.glowTex;
    if (g.material.map !== tex) {
      g.material.map = tex;
      g.material.needsUpdate = true;
    }
    g.material.color.set(color);
    g.material.opacity = opacity;
    g.scale.set(size, size, 1);
    g.position.set(x, y, z);
  }

  resize(): void {
    const r = this.canvas.getBoundingClientRect();
    const w = Math.max(1, r.width), h = Math.max(1, r.height);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  showFeedback(verdict: string, text: string): void {
    this.feedback = { text, color: VERDICT_COLORS[verdict] ?? '#fff', until: performance.now() + 500 };
  }

  private techLabel(g: NoteGem): string {
    const parts: string[] = [];
    if (g.tech & Tech.HammerOn) parts.push('H');
    if (g.tech & Tech.PullOff) parts.push('P');
    if (g.tech & Tech.Tap) parts.push('T');
    if (g.tech & Tech.Bend) parts.push(g.bend >= 1 ? `↑${g.bend === 1 ? 'full' : g.bend}` : '↑½');
    if (g.tech & Tech.Vibrato) parts.push('~');
    if (g.tech & Tech.PalmMute) parts.push('PM');
    if (g.tech & Tech.PinchHarmonic) parts.push('PH');
    if (g.tech & Tech.Tremolo) parts.push('≈');
    if (g.tech & Tech.Accent) parts.push('>');
    if (g.tech & Tech.Slap) parts.push('S');
    if (g.tech & Tech.Pluck) parts.push('P');
    return parts.join(' ');
  }

  draw(now: number): void {
    const chart = this.chart;
    const pnow = performance.now();
    const speed = 12 * this.opts.noteSpeed;
    const ahead = LOOKAHEAD / this.opts.noteSpeed;
    const zOf = (t: number) => -(t - now) * speed;
    for (const p of [this.gems, this.stems, this.marks, this.tails, this.labels, this.glows, this.frames, this.beatLines]) p.begin();

    // Anchor (fret-hand position): lit lanes + camera follows it.
    const ai = Math.max(0, lowerBoundBy(chart.anchors, now + 0.5, (a) => a.start) - 1);
    const anchor = chart.anchors[ai];
    const aFret = anchor ? Math.max(1, anchor.fret) : 1;
    const aWidth = anchor ? Math.max(4, anchor.width) : 4;
    const x0 = (aFret - 1) * FW, x1 = (aFret - 1 + aWidth) * FW;
    this.anchorZone.scale.set(x1 - x0, FAR, 1);
    this.anchorZone.position.set((x0 + x1) / 2, 0.003, -FAR / 2 + 0.5);
    this.anchorEdgeL.scale.set(0.05, 0.02, FAR);
    this.anchorEdgeL.position.set(x0, 0.006, -FAR / 2 + 0.5);
    this.anchorEdgeR.scale.set(0.05, 0.02, FAR);
    this.anchorEdgeR.position.set(x1, 0.006, -FAR / 2 + 0.5);
    this.fretNums.forEach((sp, i) => {
      const f = i + 1;
      const inAnchor = f >= aFret && f < aFret + aWidth;
      const t = this.tex(String(f), inAnchor ? '#ffffff' : INLAYS.includes(f) ? '#c4a95c' : '#6d7594');
      if (sp.material.map !== t) {
        sp.material.map = t;
        sp.material.needsUpdate = true;
      }
      const sc = inAnchor ? 0.42 : 0.3;
      sp.scale.set(sc * (t.userData.aspect as number), sc, 1);
    });
    // Frame the anchor plus every fret used in the next 1.5 s (auto-fit the visible fret range).
    let fLo = aFret, fHi = aFret + aWidth - 1;
    for (let i = lowerBound(chart.events, now); i < chart.events.length && chart.events[i].time < now + 1.5; i++) {
      for (const g of chart.events[i].gems) {
        if (g.fret <= 0) continue;
        fLo = Math.min(fLo, g.fret);
        fHi = Math.max(fHi, g.fret);
      }
    }
    const tx = ((fLo - 1 + fHi) / 2) * FW;
    this.camX += (tx - this.camX) * 0.05;
    this.camW += (Math.max(4, fHi - fLo + 1) - this.camW) * 0.05;
    const dist = 7.2 + this.camW * 0.35;
    this.camera.position.set(this.camX, 4.2 + this.camW * 0.1, dist);
    this.camera.lookAt(this.camX, 2.0, -12);

    // Beat / measure lines across the highway
    const bi = lowerBound(chart.beats, now - 0.2);
    for (let i = bi; i < chart.beats.length && chart.beats[i].time < now + ahead; i++) {
      const b = chart.beats[i];
      const m = this.beatLines.next();
      m.scale.set(MAX_FRET * FW, 0.01, b.downbeat ? 0.09 : 0.035);
      m.position.set((MAX_FRET * FW) / 2, 0.004, zOf(b.time));
      (m.material as THREE.MeshBasicMaterial).color.set(b.downbeat ? '#4a5891' : '#262d4a');
    }

    // Notes
    const i0 = lowerBound(chart.events, now - 3);
    for (let i = i0; i < chart.events.length; i++) {
      const e = chart.events[i];
      if (e.time > now + ahead) break;
      if (e.time + e.sustain < now - 0.3) continue;
      if (e.time <= now && !this.struck.has(e.index)) {
        this.struck.add(e.index);
        for (const g of e.gems) {
          this.flash[g.string] = pnow;
          this.bursts.push({ x: this.gemX(g, anchor ? { fret: aFret, width: aWidth } : null), y: this.yOf(g.string), color: STRING_COLORS[g.string], start: pnow });
        }
      }
      this.drawEvent(e, now, zOf, anchor ? { fret: aFret, width: aWidth } : null, ahead);
    }
    if (this.struck.size > 4000) this.struck.clear();

    // Strings light up when notes reach them
    this.stringMats.forEach((m, s) => {
      const k = Math.max(0, 1 - (pnow - this.flash[s]) / 260);
      m.color.set(STRING_COLORS[s]).lerp(new THREE.Color('#ffffff'), k * 0.75);
      const th = (0.03 + (this.stringCount - 1 - s) * 0.008) * (1 + k * 1.4);
      this.strings[s].scale.y = this.strings[s].scale.z = th;
    });

    // Strike bursts
    this.bursts = this.bursts.filter((b) => pnow - b.start < 350);
    for (const b of this.bursts) {
      const k = (pnow - b.start) / 350;
      this.glow(b.x, b.y, 0.05, b.color, 0.5 + k * 1.1, (1 - k) * 0.9, true);
      this.glow(b.x, b.y, 0.06, '#ffffff', 0.9, (1 - k) * 0.6);
    }

    if (this.feedback && pnow < this.feedback.until) {
      const t = this.tex(this.feedback.text, this.feedback.color);
      const k = 1 - (this.feedback.until - pnow) / 500;
      this.feedbackSprite.visible = true;
      this.feedbackSprite.material.map = t;
      this.feedbackSprite.material.opacity = 1 - k * k;
      this.feedbackSprite.material.needsUpdate = true;
      const h = 0.75 + 0.15 * (1 - k);
      this.feedbackSprite.scale.set(h * (t.userData.aspect as number), h, 1);
      this.feedbackSprite.position.set(this.camX, this.topY + 0.9 + k * 0.3, 0.2);
    } else this.feedbackSprite.visible = false;

    for (const p of [this.gems, this.stems, this.marks, this.tails, this.labels, this.glows, this.frames, this.beatLines]) p.end();
    this.renderer.render(this.scene, this.camera);
  }

  private gemX(g: NoteGem, anchor: { fret: number; width: number } | null): number {
    if (g.fret === 0) return ((anchor?.fret ?? 1) - 1 + (anchor?.width ?? 4) / 2) * FW;
    return (g.fret - 0.5) * FW;
  }

  private drawEvent(e: PlayEvent, now: number, zOf: (t: number) => number, anchor: { fret: number; width: number } | null, ahead: number): void {
    const z = zOf(e.time);
    const passed = e.time < now;
    const verdict = this.results.get(e.index);
    // Distance factor: 0 at the strings, 1 at the horizon.
    const near = Math.max(0, Math.min(1, (e.time - now) / ahead));
    if (e.isChord && !passed) {
      const fretted = e.gems.filter((g) => g.fret > 0).map((g) => g.fret);
      const lo = fretted.length ? Math.min(...fretted) : anchor?.fret ?? 1;
      const hi = fretted.length ? Math.max(...fretted) : (anchor?.fret ?? 1) + 3;
      const top = Math.max(...e.gems.map((g) => this.yOf(g.string))) + 0.28;
      const cx = (lo - 1 + (hi - lo + 1) / 2) * FW;
      const fr = this.frames.next();
      fr.scale.set((hi - lo + 1.1) * FW, top, 1);
      fr.position.set(cx, top / 2, z - 0.14);
      this.label(chordLabel(this.chart.chordTemplates[e.chordId]?.name), '#ffe08a', cx, top + 0.32, z, 0.5);
    }
    for (const g of e.gems) {
      if (g.string >= this.stringCount) continue;
      const y = this.yOf(g.string);
      const open = g.fret === 0;
      const x = this.gemX(g, anchor);
      // Sustain / slide tail at string height
      if (g.sustain > 0.05) {
        const z1 = zOf(e.time + g.sustain);
        if (z1 < 0.3) {
          const z0 = Math.min(0, z);
          let xEnd = x;
          if (g.tech & Tech.Slide && g.slideTo > 0) xEnd = (g.slideTo - 0.5) * FW;
          else if (g.tech & Tech.UnpitchedSlide && g.slideUnpitchTo > 0) xEnd = (g.slideUnpitchTo - 0.5) * FW;
          const k = passed ? Math.min(1, (now - e.time) / g.sustain) : 0;
          const startX = x + (xEnd - x) * k;
          const dx = xEnd - startX, dz = z1 - z0;
          const tail = this.tails.next();
          tail.material = this.tailMats[g.string];
          tail.scale.set(open ? (anchor?.width ?? 4) * FW * 0.9 : 0.16, 0.06, Math.hypot(dx, dz));
          tail.position.set(startX + dx / 2, y, z0 + dz / 2);
          tail.rotation.set(0, Math.atan2(dx, dz), 0);
          if (g.tech & Tech.Vibrato || g.tech & Tech.Tremolo) tail.position.y += Math.sin(now * 30 + g.string) * 0.03;
        }
      }
      const showAfter = verdict ? 0.22 : 0.04;
      if (passed && now - e.time > showAfter) continue;
      const gz = Math.min(z, 0.02);
      const muted = (g.tech & Tech.FretHandMute) !== 0;
      const color = verdict ? VERDICT_COLORS[verdict] : muted ? '#9aa0b4' : STRING_COLORS[g.string];
      // Lane marker on the floor + stem up to the gem
      const mark = this.marks.next();
      mark.material = this.markMats[g.string];
      mark.scale.set(open ? (anchor?.width ?? 4) * FW : FW * 0.92, 0.5, 1);
      mark.position.set(x, 0.008, gz);
      if (!open) {
        const stem = this.stems.next();
        stem.material = this.stemMats[g.string];
        stem.scale.set(0.05, y - 0.15, 0.05);
        stem.position.set(x, (y - 0.15) / 2, gz);
      }
      const m = this.gems.next();
      m.material = verdict ? this.verdictMats.get(verdict)! : muted ? this.muteMat : this.gemMats[g.string];
      if (open) m.scale.set(((anchor?.width ?? 4) * FW * 0.95) / (FW * 0.72), 0.55, 0.7);
      else if (g.tech & Tech.Harmonic) m.scale.set(0.7, 1.25, 1);
      else m.scale.set(1, 1, 1);
      m.rotation.set(0, 0, g.tech & Tech.Harmonic && !open ? Math.PI / 4 : 0);
      m.position.set(x, y, gz);
      // Approach glow grows as the note nears the strings
      this.glow(x, y, gz + 0.05, color, (open ? 1.2 : 0.9) + (1 - near) * 0.5, 0.15 + (1 - near) * 0.45);
      this.label(open ? '0' : muted ? 'X' : String(g.fret), '#ffffff', x, y + 0.01, gz + 0.16, 0.28);
      const tl = this.techLabel(g);
      if (tl) this.label(tl, '#f1f4ff', x, y + 0.36, gz, 0.26);
    }
  }

  dispose(): void {
    this.renderer.dispose();
    for (const t of this.texCache.values()) t.dispose();
    this.glowTex.dispose();
    this.ringTex.dispose();
  }
}
