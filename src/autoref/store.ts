/*
 * Copyright (c) 2026 Christopher Guindon
 * Arbitro XI additions: Copyright (c) 2026 Valentin Lungenstrass
 *
 * This program and the accompanying materials are made available
 * under the terms of the Eclipse Public License 2.0,
 * which is available at https://www.eclipse.org/legal/epl-2.0/.
 *
 * SPDX-License-Identifier: EPL-2.0
 */

/** What Arbitro XI remembers on this device: settings and the career. Separate from Open Clutch XI's keys. */
export interface Prefs {
  graphics: 'auto' | 'low' | 'medium' | 'high' | 'ultra';
  master: number;
  crowd: number;
  voices: number;
  reduceMotion: boolean;
  fps: boolean;
}
export interface Career {
  /** Best result per stage. */
  stages: Record<string, { points: number; rating: number }>;
  lastRating: number;
}
// These keys keep the game's first name, AutoRef XI: changing them would wipe everyone's career.
const PREFS = 'autoref-xi.prefs.v1',
  CAREER = 'autoref-xi.career.v1';
const defaults = (): Prefs => ({
  graphics: 'auto',
  master: 0.8,
  crowd: 0.65,
  voices: 0.9,
  fps: false,
  reduceMotion: typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches,
});
function read<T extends object>(key: string, base: T): T {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    return v && typeof v === 'object' ? { ...base, ...(v as Partial<T>) } : base;
  } catch {
    return base;
  }
}
function write(key: string, v: object): void {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* private browsing or a sandbox: play on without saving */
  }
}
export const loadPrefs = (): Prefs => read(PREFS, defaults());
export const savePrefs = (p: Prefs): void => write(PREFS, p);
export const loadCareer = (): Career => read(CAREER, { stages: {}, lastRating: 0 });
export const careerTotal = (c: Career): number => Object.values(c.stages).reduce((a, s) => a + s.points, 0);
/** Keep the best points for a stage. Returns true for a new best. */
export function recordStage(c: Career, id: string, points: number, rating: number): boolean {
  const old = c.stages[id];
  const best = !old || points > old.points;
  if (best) c.stages[id] = { points, rating: Math.max(rating, old?.rating ?? 0) };
  c.lastRating = rating;
  write(CAREER, c);
  return best;
}
