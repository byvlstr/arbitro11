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

import type { Part } from './body';

/** What happened, measured by the physics. The assessors judge from this and nothing else. */
export type IncidentKind = 'tackle' | 'slide' | 'push' | 'hold' | 'charge' | 'elbow' | 'handball' | 'dive' | 'backPass' | 'phantom';
export interface Incident {
  id: number;
  /** Simulation time of the first contact (s). */
  t: number;
  kind: IncidentKind;
  offender: number;
  victim: number;
  x: number;
  y: number;
  z: number;
  /** Did the tackler reach the ball, and was that before touching the player? */
  touchedBall: boolean;
  ballFirst: boolean;
  /** Milliseconds between the ball and the body contact (0 when only one happened). */
  gapMs: number;
  /** Which part of the victim was hit, by what, and how fast the two were closing (m/s). */
  part: Part;
  tool: Part;
  impact: number;
  /** −1 head-on … +1 from behind. */
  behind: number;
  victimHadBall: boolean;
  victimFell: boolean;
  inBox: boolean;
  /** Stopped a promising attack / an obvious goal-scoring chance. */
  promising: boolean;
  clearChance: boolean;
  /** It broke up a counter-attack. */
  counter?: boolean;
  /** Handball only: how far the arm was from the body (0 tucked … 1 fully out), and distance from the kick (m). */
  armOut: number;
  kickDistance: number;
  /** Back-pass only: who played it to the keeper, and why handling it was allowed after all (null = offence). */
  passer?: number;
  allowed?: 'headed' | 'deflected' | null;
}

/** The referee's ladder, in order of severity. */
export const CALLS = ['playOn', 'foul', 'warning', 'yellow', 'red'] as const;
export type Call = (typeof CALLS)[number];

export interface Verdict {
  /** Continuous position on the ladder: 0 play on … 4 red card. */
  level: number;
  call: Call;
  /** Keys into the language file, most important first. */
  reasons: string[];
}

const LADDER: Array<[number, number]> = [
  [0, 0],
  [18, 0.49],
  [22, 0.75],
  [34, 1],
  [48, 1.7],
  [56, 2.2],
  [66, 2.75],
  [78, 3.1],
  [92, 3.6],
  [105, 4],
];
export function ladderFor(severity: number): number {
  for (let i = 1; i < LADDER.length; i++) {
    const [s1, l1] = LADDER[i];
    if (severity <= s1) {
      const [s0, l0] = LADDER[i - 1];
      return l0 + ((l1 - l0) * (severity - s0)) / (s1 - s0);
    }
  }
  return 4;
}
export const callFor = (level: number): Call => CALLS[Math.max(0, Math.min(4, Math.round(level)))];

const PART_WEIGHT: Record<Part, number> = { foot: 2, shin: 8, knee: 18, thigh: 8, torso: 3, upperArm: 0, forearm: 0, hand: 0, head: 30 };

/** The assessors' judgement of an incident. Pure: the same facts always give the same verdict. */
export function judge(i: Incident): Verdict {
  const reasons: string[] = [];
  let s = 0;
  if (i.kind === 'phantom') return { level: 0, call: 'playOn', reasons: ['nothing'] };
  if (i.kind === 'dive') return { level: 0, call: 'playOn', reasons: ['noContact', 'simulation'] };
  // Law 12: a keeper may not handle a ball a team-mate has deliberately kicked to him. Headers and deflections are fine.
  if (i.kind === 'backPass') return i.allowed ? { level: 0, call: 'playOn', reasons: [i.allowed] } : { level: 1, call: 'foul', reasons: ['backPass'] };
  if (i.kind === 'handball') {
    if (i.armOut > 0.45) {
      s = 30 + i.armOut * 8;
      reasons.push('armOut');
    } else {
      s = 8;
      reasons.push('armTucked');
    }
    if (i.kickDistance < 2.2 && i.armOut < 0.75) {
      s -= 16;
      reasons.push('noTime');
    }
    if (s > 22 && i.clearChance) {
      s = 74;
      reasons.push('deniedGoal');
    }
    const level = ladderFor(Math.max(0, s));
    return { level, call: callFor(level), reasons };
  }
  const force = Math.min(1, i.impact / 10);
  if (i.kind === 'tackle' || i.kind === 'slide') {
    s = 11 + 50 * force + PART_WEIGHT[i.part];
    if (i.kind === 'slide') s += 6;
    if (i.behind > 0.5) {
      s += 9;
      reasons.push('fromBehind');
    }
    if (i.ballFirst) {
      s *= 0.42;
      reasons.unshift('ballFirst');
    } else if (i.touchedBall) {
      s *= 0.9;
      reasons.unshift('manFirst');
    } else {
      s += 5;
      reasons.unshift('missedBall');
    }
    if (i.part === 'knee') reasons.push('onKnee');
    if (!i.victimHadBall) {
      s += 8;
      reasons.push('late');
    }
  } else if (i.kind === 'push' || i.kind === 'hold') {
    s = 20 + 14 * force + (i.victimFell ? 8 : -4);
    reasons.push(i.kind === 'push' ? 'pushed' : 'held');
  } else if (i.kind === 'charge') {
    // Law 12: shoulder to shoulder, with the ball there to be won, is fair. From behind, away from the
    // ball, or with too much force, it isn't.
    if (i.behind > 0.45) {
      s = 22 + 36 * force;
      reasons.push('chargeBehind');
    } else {
      s = 4 + 12 * force + Math.max(0, i.impact - 5) * 9;
      reasons.push(i.impact > 5.6 ? 'chargeHard' : 'shoulder');
    }
    if (!i.victimHadBall) {
      s += 16;
      if (reasons[0] === 'shoulder') reasons.pop();
      reasons.unshift('noBall');
    }
  } else if (i.kind === 'elbow') {
    s = 34 + 52 * force;
    reasons.push('elbow');
  }
  if (force > 0.66 && !i.ballFirst && i.kind !== 'charge') reasons.push('force');
  // A tactical foul: however small, pulling back a man on the break is a yellow card.
  if (i.counter && (i.kind === 'hold' || i.kind === 'push')) s = Math.max(s, 24);
  if (s > 22 && i.clearChance) {
    const playedForBall = i.kind === 'tackle' || i.kind === 'slide';
    s = Math.max(s, i.inBox && playedForBall ? 72 : 96);
    reasons.unshift('clearChance');
  } else if (s > 22 && i.counter && !i.ballFirst) {
    s = Math.max(s + 6, 75);
    reasons.unshift('counter');
  } else if (s > 24 && i.promising) {
    s = Math.max(s + 8, 64);
    reasons.push('promising');
  }
  const level = ladderFor(s);
  return { level, call: callFor(level), reasons: reasons.slice(0, 3) };
}
