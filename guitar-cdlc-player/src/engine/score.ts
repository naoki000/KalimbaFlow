import type { NoteResult } from './judge';
import type { PlayChart } from '../types/song';

export interface SectionStat {
  name: string;
  start: number;
  end: number;
  judged: number;
  hits: number;
  misses: number;
}

export interface SessionStats {
  hit: number;
  early: number;
  late: number;
  partial: number;
  miss: number;
  unjudged: number;
  combo: number;
  maxCombo: number;
  score: number;
  sections: SectionStat[];
  /** chord name -> misses */
  weakChords: Record<string, number>;
  /** "string:fret" -> misses */
  weakFrets: Record<string, number>;
}

const POINTS = { hit: 100, early: 60, late: 60, partial: 50, miss: 0, unjudged: 0 } as const;

export class ScoreKeeper {
  stats: SessionStats;

  constructor(private readonly chart: PlayChart) {
    this.stats = ScoreKeeper.empty(chart);
  }

  static empty(chart: PlayChart): SessionStats {
    const sections = chart.sections.map((s) => ({ name: s.name, start: s.start, end: s.end, judged: 0, hits: 0, misses: 0 }));
    return { hit: 0, early: 0, late: 0, partial: 0, miss: 0, unjudged: 0, combo: 0, maxCombo: 0, score: 0, sections, weakChords: {}, weakFrets: {} };
  }

  reset(): void {
    this.stats = ScoreKeeper.empty(this.chart);
  }

  add(r: NoteResult): void {
    const s = this.stats;
    s[r.verdict]++;
    s.score += POINTS[r.verdict];
    if (r.verdict === 'unjudged') return; // never counted as a miss
    const good = r.verdict === 'hit' || r.verdict === 'early' || r.verdict === 'late';
    s.combo = good ? s.combo + 1 : 0;
    s.maxCombo = Math.max(s.maxCombo, s.combo);
    const sec = s.sections.find((x) => r.event.time >= x.start && r.event.time < x.end);
    if (sec) {
      sec.judged++;
      if (good) sec.hits++;
      else if (r.verdict === 'miss') sec.misses++;
      else sec.hits += 0.5;
    }
    if (r.verdict === 'miss') {
      if (r.event.isChord) {
        const name = this.chart.chordTemplates[r.event.chordId]?.name || '?';
        s.weakChords[name] = (s.weakChords[name] ?? 0) + 1;
      }
      for (const g of r.event.gems) {
        const k = `${g.string}:${g.fret}`;
        s.weakFrets[k] = (s.weakFrets[k] ?? 0) + 1;
      }
    }
  }
}

export function judgedCount(s: SessionStats): number {
  return s.hit + s.early + s.late + s.partial + s.miss;
}

/** Accuracy over judged notes only (unjudged notes are excluded, not counted as misses). */
export function accuracy(s: SessionStats): number {
  const n = judgedCount(s);
  return n === 0 ? 0 : (s.hit + s.early + s.late + 0.5 * s.partial) / n;
}
