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

import { CALLS, Call, Incident, Verdict } from './verdict';

/**
 * Scoring rewards consistency. Being a step stricter or softer than the assessors costs little if you are
 * the same all match; swinging between strict and soft, or a wild call, costs a lot.
 */
export type Grade = 'perfect' | 'good' | 'debatable' | 'poor' | 'shocking';
export interface Mark {
  points: number;
  grade: Grade;
  speed: number;
  delta: number;
}

/** Running style: positive = stricter than the assessors, negative = more tolerant. */
export class Style {
  private deltas: number[] = [];
  add(d: number): void {
    this.deltas.push(Math.max(-2, Math.min(2, d)));
  }
  get count(): number {
    return this.deltas.length;
  }
  get mean(): number {
    return this.deltas.length ? this.deltas.reduce((a, b) => a + b, 0) / this.deltas.length : 0;
  }
  /** 0–100: how alike your calls are to each other. */
  get consistency(): number {
    if (this.deltas.length < 2) return 100;
    const m = this.mean;
    const sd = Math.sqrt(this.deltas.reduce((a, b) => a + (b - m) ** 2, 0) / this.deltas.length);
    return Math.round(100 * Math.max(0, 1 - sd / 1.5));
  }
  get label(): 'strict' | 'balanced' | 'tolerant' {
    return this.mean > 0.45 ? 'strict' : this.mean < -0.45 ? 'tolerant' : 'balanced';
  }
}

/** Mark one decision. `quick` is the share of the decision time left (0–1). */
export function markDecision(call: Call, against: number, incident: Incident, verdict: Verdict, style: Style, quick: number): Mark {
  let level = CALLS.indexOf(call);
  if (incident.kind === 'phantom') {
    // The whistle went for nothing. Waving play on admits it; punishing someone makes it worse.
    const points = [0, -80, -100, -200, -300][level];
    return { points, grade: level === 0 ? 'debatable' : level < 3 ? 'poor' : 'shocking', speed: 0, delta: level };
  }
  if (incident.kind === 'backPass') {
    // Yes or no, so it says nothing about how strict you are.
    const right = level > 0 === verdict.level > 0;
    const speed = right ? Math.round(30 * Math.max(0, Math.min(1, quick))) : 0;
    return { points: right ? 100 + speed : -60, grade: right ? 'perfect' : 'poor', speed, delta: 0 };
  }
  let truth = verdict.level;
  if (incident.kind === 'dive') {
    if (against === incident.offender && level > 0)
      truth = 3; // booking the diver is the ideal call
    else if (level > 0) level += 1; // punishing an innocent defender is worse than it looks
  } else if (level > 0 && against !== incident.offender) {
    if (incident.counter) return { points: -100, grade: 'poor', speed: 0, delta: 0 };
    return { points: -250, grade: 'shocking', speed: 0, delta: 0 };
  }
  // Within half a step is the same call; your own established leaning is forgiven up to 0.6 of a step.
  const delta = level - truth;
  const lean = style.count >= 2 ? Math.max(-0.6, Math.min(0.6, style.mean)) : 0;
  const err = Math.max(0, Math.abs(delta) - 0.5);
  const adjusted = Math.max(0, Math.min(err, Math.abs(delta - lean) - 0.4));
  const crossed = (level === 0) !== truth < 0.5; // foul v no foul is the big line
  let points: number, grade: Grade;
  if (adjusted <= 0.1) {
    points = 100;
    grade = 'perfect';
  } else if (adjusted <= 0.75) {
    points = 60;
    grade = 'good';
  } else if (adjusted <= 1.3) {
    points = 0;
    grade = 'debatable';
  } else if (adjusted <= 2.1) {
    points = -100;
    grade = 'poor';
  } else {
    points = -300;
    grade = 'shocking';
  }
  // Few people expect a card for a small pull, so misjudging a tactical foul is a mistake, never a scandal.
  if (incident.counter && grade === 'shocking') {
    points = -100;
    grade = 'poor';
  }
  if (crossed && points > 0 && Math.abs(delta) > 0.6) {
    points = 20;
    grade = 'debatable';
  }
  const speed = points > 0 ? Math.round(30 * Math.max(0, Math.min(1, quick))) : 0;
  return { points: points + speed, grade, speed, delta };
}

export const LINE_POINTS = { confirmRight: 20, overruleRight: 80, confirmWrong: -40, overruleWrong: -60 } as const;
/** Goal or no goal: the biggest call there is. */
export const GOAL_POINTS = { confirmRight: 100, overruleRight: 160, confirmWrong: -120, overruleWrong: -160 } as const;
export const VAR_SAVED = 40;

/** Final match rating out of 10, like a referee assessor's report. All inputs but points are 0–100. */
export function matchRating(points: number, decisions: number, consistency: number, control: number, accuracy: number): number {
  const avg = decisions ? points / decisions : 0; // about −300…130
  const r = 2.6 + accuracy / 18.5 + Math.max(-3.4, Math.min(1.1, avg / 65)) + (consistency - 75) / 60 + (control - 70) / 60;
  return Math.round(Math.max(1, Math.min(10, r)) * 10) / 10;
}
