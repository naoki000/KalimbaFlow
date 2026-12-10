/** Original palette, index 0 = lowest string. */
export const STRING_COLORS = ['#ff4d6d', '#ffd166', '#4cc9f0', '#f8961e', '#80ed99', '#c77dff'];

export const THEME = {
  bg: '#0d1018',
  panel: '#151a26',
  line: '#3a4256',
  text: '#e8ecf4',
  dim: '#8a93a8',
  accent: '#ffcf5c',
  hit: '#5cff9d',
  miss: '#ff5c7a',
  early: '#5cc8ff',
  late: '#ffa45c',
  unjudged: '#9aa0b0',
};

export const VERDICT_COLORS: Record<string, string> = {
  hit: THEME.hit,
  early: THEME.early,
  late: THEME.late,
  partial: '#d6ff5c',
  miss: THEME.miss,
  unjudged: THEME.unjudged,
};

/** Display label for a chord (unknown names are explicit, never invented). */
export function chordLabel(name: string | undefined): string {
  const n = (name ?? '').trim();
  return n.length ? n : '?';
}

/** Binary search: first index with events[i].time >= t. */
export function lowerBound<T extends { time: number }>(arr: T[], t: number): number {
  return lowerBoundBy(arr, t, (x) => x.time);
}

export function lowerBoundBy<T>(arr: T[], t: number, key: (x: T) => number): number {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (key(arr[mid]) < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
