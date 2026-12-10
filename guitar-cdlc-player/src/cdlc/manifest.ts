import type { ArrangementInfo, ArrangementKind } from '../types/song';

/** Attributes found in Rocksmith 2014 arrangement manifests (manifests/songs_dlc_x/x_lead.json). */
export interface ManifestAttributes {
  ArrangementName?: string;
  ArrangementProperties?: Record<string, number>;
  ArtistName?: string;
  AlbumName?: string;
  AlbumArt?: string;
  SongName?: string;
  SongYear?: number;
  SongLength?: number;
  SongKey?: string;
  DLCKey?: string;
  SongAsset?: string;
  SongBank?: string;
  PreviewBankPath?: string;
  SongAverageTempo?: number;
  PersistentID?: string;
  CapoFret?: number;
  CentOffset?: number;
  MaxPhraseDifficulty?: number;
  Score_MaxNotes?: number;
  Tuning?: Record<string, number>;
}

export function parseManifest(bytes: Uint8Array): ManifestAttributes | null {
  try {
    const json = JSON.parse(new TextDecoder().decode(bytes));
    const entries = json?.Entries ? Object.values(json.Entries) : [];
    const first = entries[0] as { Attributes?: ManifestAttributes } | undefined;
    return first?.Attributes ?? null;
  } catch {
    return null;
  }
}

export function isVocals(a: ManifestAttributes): boolean {
  const n = (a.ArrangementName ?? '').toLowerCase();
  return n.includes('vocals') || n === 'showlights' || !a.ArrangementProperties;
}

export function arrangementKind(a: ManifestAttributes): ArrangementKind {
  const p = a.ArrangementProperties ?? {};
  const name = (a.ArrangementName ?? '').toLowerCase();
  if (p.pathBass) return 'bass';
  if (name === 'combo') return 'combo';
  if (p.pathRhythm) return 'rhythm';
  if (p.pathLead) return 'lead';
  return 'other';
}

/** "urn:application:musicgame-song:foo_lead" -> "foo_lead" */
export const urnName = (urn: string | undefined): string => (urn ?? '').split(':').pop() ?? '';

export function tuningArray(t: Record<string, number> | undefined): number[] {
  return [0, 1, 2, 3, 4, 5].map((i) => Number(t?.[`string${i}`] ?? 0) || 0);
}

export function arrangementFromManifest(a: ManifestAttributes, sngPath: string): ArrangementInfo {
  const p = a.ArrangementProperties ?? {};
  return {
    id: a.PersistentID ?? sngPath,
    name: a.ArrangementName ?? 'Arrangement',
    kind: arrangementKind(a),
    represent: p.represent === 1,
    bonus: p.bonusArr === 1,
    tuning: tuningArray(a.Tuning),
    capo: Math.max(0, a.CapoFret ?? 0),
    centOffset: a.CentOffset ?? 0,
    sngPath,
    maxDifficulty: a.MaxPhraseDifficulty ?? 0,
    noteCount: a.Score_MaxNotes ?? 0,
  };
}
