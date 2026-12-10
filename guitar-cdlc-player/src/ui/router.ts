import type { SongRecord } from '../storage/db';

export type Route =
  | { name: 'library' }
  | { name: 'player'; song: SongRecord; arrangementId?: string }
  | { name: 'tuner'; tuning?: number[]; capo?: number; isBass?: boolean; centOffset?: number; back?: Route }
  | { name: 'input'; back?: Route; calibrate?: boolean }
  | { name: 'settings' };

let handler: (r: Route) => void = () => {};

export function setRouteHandler(fn: (r: Route) => void): void {
  handler = fn;
}

export function navigate(r: Route): void {
  handler(r);
}
