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

import { BALL } from '../../sim/config';
import type { Player } from '../../sim/player';
import { clamp, hyp } from '../../core/math';
import type { Limb, LimbTarget } from './body';

/** Boot half-thickness: with this, the drawn leather meets the drawn ball. */
export const BOOT = 0.058;
/** How far in front of the ankle the toe of the boot is. */
const TOE = 0.15;
/** Furthest the ball can be from the body (m, on the ground) for a foot to reach it. */
export const FOOT_REACH = 0.74;

/** Which foot is on the ball's side of the body (+x of a body is its left). */
export function footFor(p: Player, x: number, z: number): Limb {
  const left = (x - p.pos.x) * Math.sin(p.facing) - (z - p.pos.z) * Math.cos(p.facing);
  return left > 0.02 ? 'legL' : left < -0.02 ? 'legR' : Math.sin(p.gaitPhase) >= 0 ? 'legL' : 'legR';
}

/** Put a foot target where the boot just touches the ball, coming from the player's side of it. */
export function footToBall(p: Player, t: LimbTarget, x: number, y: number, z: number): void {
  let dx = x - p.pos.x,
    dz = z - p.pos.z;
  const d = hyp(dx, dz);
  if (d > 1e-3) {
    dx /= d;
    dz /= d;
  }
  // Boots point where the player faces, so back off along the facing, blended with the approach.
  const fx = Math.cos(p.facing),
    fz = Math.sin(p.facing);
  // Straight ahead the toe meets the ball; square to the side, the inside of the boot does.
  const cos = clamp(dx * fx + dz * fz, 0, 1);
  const mix = cos > 0.85 ? 1 : cos / 0.85;
  let ux = fx * mix + dx * (1 - mix),
    uz = fz * mix + dz * (1 - mix);
  const u = hyp(ux, uz) || 1;
  ux /= u;
  uz /= u;
  // How far back the ankle must be for the boot (ankle to toe) to be exactly touching.
  const c = clamp(ux * fx + uz * fz, 0, 1),
    sin2 = 1 - c * c,
    gap = BALL.radius + BOOT;
  const past = TOE * c + Math.sqrt(Math.max(0, gap * gap - TOE * TOE * sin2));
  const back = past * c > TOE ? past : gap / Math.sqrt(Math.max(0.05, sin2));
  t.x = x - ux * back;
  t.z = z - uz * back;
  t.y = Math.max(0.095, y - 0.02);
}
