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

import { Frame } from '../../game/frames';
import type { Match } from '../../sim/match';
import type { RefMatch } from '../sim/refMatch';
import { LIMBS, POSE, limbEnds } from '../sim/body';

export const LIMB_STRIDE = 9; // player, limb, weight, middle xyz, end xyz
const MAX_LIMBS = 28;
/** Pseudo-limb: the weight slot holds how far the back is arched (radians). */
export const SPINE = 4;
const ENDS = LIMBS.map(limbEnds);

/** A frame that also remembers where every steered limb was, so replays show the exact contact. */
export class RefFrame extends Frame {
  readonly limbs = new Float32Array(MAX_LIMBS * LIMB_STRIDE);
  limbCount = 0;

  override capture(m: Match): void {
    super.capture(m);
    const w = (m as RefMatch).refWorld;
    let n = 0;
    for (const p of w.players) {
      const bend = w.arch[p.id];
      if (bend && n < MAX_LIMBS) {
        const k = n++ * LIMB_STRIDE;
        this.limbs.fill(0, k, k + LIMB_STRIDE);
        this.limbs[k] = p.id;
        this.limbs[k + 1] = SPINE;
        this.limbs[k + 2] = bend;
      }
      const targets = w.limbTargets[p.id];
      if (!targets?.length) continue;
      const P = w.poseOf(p);
      const o = p.id * POSE;
      for (const t of targets) {
        if (n >= MAX_LIMBS || t.w <= 0.02) continue;
        const l = LIMBS.indexOf(t.limb);
        const [b, c] = ENDS[l];
        const k = n++ * LIMB_STRIDE;
        const L = this.limbs;
        L[k] = p.id;
        L[k + 1] = l;
        L[k + 2] = t.w;
        L[k + 3] = P[o + b];
        L[k + 4] = P[o + b + 1];
        L[k + 5] = P[o + b + 2];
        L[k + 6] = P[o + c];
        L[k + 7] = P[o + c + 1];
        L[k + 8] = P[o + c + 2];
      }
    }
    this.limbCount = n;
  }
  override copyFrom(f: Frame): void {
    super.copyFrom(f);
    const r = f as RefFrame;
    if (r.limbs) this.limbs.set(r.limbs);
    this.limbCount = r.limbCount ?? 0;
  }
}

/** The last few seconds of play, for the VAR monitor. */
export class Recorder {
  private ring: RefFrame[] = [];
  private head = 0;
  private count = 0;
  constructor(
    readonly capacity: number,
    players: number,
  ) {
    for (let i = 0; i < capacity; i++) this.ring.push(new RefFrame(players));
  }
  push(m: Match): void {
    this.ring[this.head].capture(m);
    this.head = (this.head + 1) % this.capacity;
    this.count = Math.min(this.capacity, this.count + 1);
  }
  /** Copies of the frames recorded between two simulation times. */
  clip(from: number, to: number): RefFrame[] {
    const out: RefFrame[] = [];
    for (let i = this.count; i > 0; i--) {
      const f = this.ring[(this.head - i + this.capacity) % this.capacity];
      if (f.time < from || f.time > to) continue;
      const c = new RefFrame(f.playerCount);
      c.copyFrom(f);
      out.push(c);
    }
    return out;
  }
}
