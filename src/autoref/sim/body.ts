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

import table from './bodyTable.json';
import { Anim, Player } from '../../sim/player';

/**
 * Where a footballer's joints are, for contact physics. Joint positions come from a table sampled from
 * the real animated character (scripts/autoref/build-body-table.mjs), so the knee that gets judged is the
 * knee on screen. Limbs doing something specific (a tackling foot, an arm to the ball) are placed by a
 * two-bone solver, and the renderer is given the same solved positions.
 */
export const J = {
  Head: 0,
  Neck: 1,
  Pelvis: 2,
  ShoulderL: 3,
  ElbowL: 4,
  HandL: 5,
  ShoulderR: 6,
  ElbowR: 7,
  HandR: 8,
  HipL: 9,
  KneeL: 10,
  AnkleL: 11,
  ToeL: 12,
  HipR: 13,
  KneeR: 14,
  AnkleR: 15,
  ToeR: 16,
} as const;
export const JOINTS = 17;
export const POSE = JOINTS * 3;

export type Limb = 'legL' | 'legR' | 'armL' | 'armR';
export const LIMBS: Limb[] = ['legL', 'legR', 'armL', 'armR'];
const CHAIN: Record<Limb, [number, number, number]> = {
  legL: [J.HipL, J.KneeL, J.AnkleL],
  legR: [J.HipR, J.KneeR, J.AnkleR],
  armL: [J.ShoulderL, J.ElbowL, J.HandL],
  armR: [J.ShoulderR, J.ElbowR, J.HandR],
};

export type Part = 'foot' | 'shin' | 'knee' | 'thigh' | 'torso' | 'upperArm' | 'forearm' | 'hand' | 'head';
/** Body volumes: a capsule from joint `a` to joint `b` (a sphere when they match). */
export interface Capsule {
  part: Part;
  a: number;
  b: number;
  r: number;
  side: 'l' | 'r' | '';
  dy?: number;
}
export const CAPSULES: Capsule[] = [
  { part: 'foot', a: J.AnkleL, b: J.ToeL, r: 0.055, side: 'l' },
  { part: 'foot', a: J.AnkleR, b: J.ToeR, r: 0.055, side: 'r' },
  { part: 'shin', a: J.KneeL, b: J.AnkleL, r: 0.058, side: 'l' },
  { part: 'shin', a: J.KneeR, b: J.AnkleR, r: 0.058, side: 'r' },
  { part: 'knee', a: J.KneeL, b: J.KneeL, r: 0.075, side: 'l' },
  { part: 'knee', a: J.KneeR, b: J.KneeR, r: 0.075, side: 'r' },
  { part: 'thigh', a: J.HipL, b: J.KneeL, r: 0.085, side: 'l' },
  { part: 'thigh', a: J.HipR, b: J.KneeR, r: 0.085, side: 'r' },
  { part: 'torso', a: J.Pelvis, b: J.Neck, r: 0.16, side: '' },
  { part: 'upperArm', a: J.ShoulderL, b: J.ElbowL, r: 0.05, side: 'l' },
  { part: 'upperArm', a: J.ShoulderR, b: J.ElbowR, r: 0.05, side: 'r' },
  { part: 'forearm', a: J.ElbowL, b: J.HandL, r: 0.043, side: 'l' },
  { part: 'forearm', a: J.ElbowR, b: J.HandR, r: 0.043, side: 'r' },
  { part: 'hand', a: J.HandL, b: J.HandL, r: 0.065, side: 'l' },
  { part: 'hand', a: J.HandR, b: J.HandR, r: 0.065, side: 'r' },
  { part: 'head', a: J.Head, b: J.Head, r: 0.115, side: '', dy: 0.1 },
];
export const isArm = (p: Part): boolean => p === 'hand' || p === 'forearm' || p === 'upperArm';
export const isLeg = (p: Part): boolean => p === 'foot' || p === 'shin' || p === 'knee' || p === 'thigh';

/** A limb being steered to a world point; `w` blends 0 (animation) to 1 (fully on target). */
export interface LimbTarget {
  limb: Limb;
  x: number;
  y: number;
  z: number;
  w: number;
}

interface Table {
  speeds: number[];
  phases: number;
  loco: number[][][];
  actions: Record<string, { dur: number; frames: number[][] }>;
}
const T = table as unknown as Table;

const local = new Float32Array(POSE);
const SWAP = [0, 1, 2, 6, 7, 8, 3, 4, 5, 13, 14, 15, 16, 9, 10, 11, 12];
const mirror = new Float32Array(POSE);

function mix(out: Float32Array, a: number[], b: number[], t: number, w: number): void {
  for (let i = 0; i < POSE; i++) out[i] += (a[i] + (b[i] - a[i]) * t) * w;
}

function locomotion(p: Player, out: Float32Array): void {
  const sp = Math.min(p.speed, T.speeds[T.speeds.length - 1]);
  let k = 0;
  while (k < T.speeds.length - 2 && sp > T.speeds[k + 1]) k++;
  const u = (sp - T.speeds[k]) / (T.speeds[k + 1] - T.speeds[k]);
  let f = (p.gaitPhase / (Math.PI * 2)) % 1;
  if (f < 0) f += 1;
  const g = f * T.phases;
  const i0 = Math.floor(g) % T.phases,
    i1 = (i0 + 1) % T.phases;
  mix(out, T.loco[k][i0], T.loco[k][i1], g - Math.floor(g), 1 - u);
  mix(out, T.loco[k + 1][i0], T.loco[k + 1][i1], g - Math.floor(g), u);
}

/** Write the player's joints (world space, metres) into `out` at offset `o`. */
export function poseBody(p: Player, out: Float32Array, o: number, targets: readonly LimbTarget[], height = 1, build = 1): void {
  local.fill(0);
  const act = T.actions[String(p.anim)];
  if (act && p.animTime < act.dur + 0.1) {
    const n = act.frames.length - 1;
    const g = Math.min(n, (p.animTime / act.dur) * n);
    const i = Math.min(n - 1, Math.floor(g));
    mix(local, act.frames[i], act.frames[i + 1], g - i, 1);
    if ((p.anim === Anim.Kick || p.anim === Anim.Pass) && p.kickFoot > 0) {
      for (let j = 0; j < JOINTS; j++) {
        const s = SWAP[j] * 3;
        mirror[j * 3] = -local[s];
        mirror[j * 3 + 1] = local[s + 1];
        mirror[j * 3 + 2] = local[s + 2];
      }
      local.set(mirror);
    }
  } else locomotion(p, local);
  const c = Math.cos(p.facing),
    s = Math.sin(p.facing);
  for (let j = 0; j < JOINTS; j++) {
    const x = local[j * 3] * build,
      z = local[j * 3 + 2] * build;
    out[o + j * 3] = p.pos.x + x * s + z * c;
    out[o + j * 3 + 1] = p.y + local[j * 3 + 1] * height;
    out[o + j * 3 + 2] = p.pos.z - x * c + z * s;
  }
  for (const t of targets) solveLimb(out, o, t, c, s);
}

/** Two-bone solve: put the ankle (or hand) at the target, knee bending forwards, elbow down and back. */
function solveLimb(P: Float32Array, o: number, t: LimbTarget, fx: number, fz: number): void {
  if (t.w <= 0) return;
  const [ia, ib, ic] = CHAIN[t.limb].map((i) => o + i * 3);
  const ax = P[ia],
    ay = P[ia + 1],
    az = P[ia + 2];
  const l1 = Math.hypot(P[ib] - ax, P[ib + 1] - ay, P[ib + 2] - az);
  const l2 = Math.hypot(P[ic] - P[ib], P[ic + 1] - P[ib + 1], P[ic + 2] - P[ib + 2]);
  let dx = P[ic] + (t.x - P[ic]) * t.w - ax,
    dy = P[ic + 1] + (t.y - P[ic + 1]) * t.w - ay,
    dz = P[ic + 2] + (t.z - P[ic + 2]) * t.w - az;
  const dist = Math.hypot(dx, dy, dz) || 1e-6;
  const d = Math.max(Math.abs(l1 - l2) + 0.01, Math.min((l1 + l2) * 0.995, dist));
  dx /= dist;
  dy /= dist;
  dz /= dist;
  const leg = t.limb === 'legL' || t.limb === 'legR';
  // Knees bend forwards. Elbows hang down and back, or point forwards and out when the hand is overhead.
  const overhead = !leg && t.y > ay + 0.1;
  const out = t.limb === 'armL' ? 0.55 : -0.55;
  let px = leg ? fx : overhead ? fx * 0.9 + fz * out : -fx * 0.4,
    py = leg ? 0.35 : overhead ? -0.1 : -1,
    pz = leg ? fz : overhead ? fz * 0.9 - fx * out : -fz * 0.4;
  const dot = px * dx + py * dy + pz * dz;
  px -= dot * dx;
  py -= dot * dy;
  pz -= dot * dz;
  const pl = Math.hypot(px, py, pz) || 1;
  const x = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - x * x)) / pl;
  P[ib] = ax + dx * x + px * h;
  P[ib + 1] = ay + dy * x + py * h;
  P[ib + 2] = az + dz * x + pz * h;
  P[ic] = ax + dx * d;
  P[ic + 1] = ay + dy * d;
  P[ic + 2] = az + dz * d;
  if (leg) {
    const toe = ic + 3;
    P[toe] = P[ic] + fx * 0.15 + dx * 0.03;
    P[toe + 1] = Math.max(0.03, P[ic + 1] - 0.06);
    P[toe + 2] = P[ic + 2] + fz * 0.15 + dz * 0.03;
  }
}
/** Joint offsets of a limb's middle and end (knee and ankle, or elbow and hand). */
export const limbEnds = (l: Limb): [number, number] => [CHAIN[l][1] * 3, CHAIN[l][2] * 3];
