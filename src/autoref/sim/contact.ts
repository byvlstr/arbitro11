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

/** Exact closest-distance tests between body capsules and the ball, on flat pose arrays. */

export interface Hit {
  d: number;
  nx: number;
  ny: number;
  nz: number;
  x: number;
  y: number;
  z: number;
}
export const newHit = (): Hit => ({ d: 0, nx: 0, ny: 0, nz: 0, x: 0, y: 0, z: 0 });

const c01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Distance from a point to the segment P[a]–P[b]; fills `h` with the normal (segment → point) and the closest point. */
export function pointSegment(px: number, py: number, pz: number, P: Float32Array, a: number, b: number, dy: number, h: Hit): number {
  const ax = P[a],
    ay = P[a + 1] + dy,
    az = P[a + 2];
  const bx = P[b] - ax,
    by = P[b + 1] + dy - ay,
    bz = P[b + 2] - az;
  const l = bx * bx + by * by + bz * bz;
  const t = l > 1e-9 ? c01(((px - ax) * bx + (py - ay) * by + (pz - az) * bz) / l) : 0;
  h.x = ax + bx * t;
  h.y = ay + by * t;
  h.z = az + bz * t;
  h.nx = px - h.x;
  h.ny = py - h.y;
  h.nz = pz - h.z;
  h.d = Math.hypot(h.nx, h.ny, h.nz);
  const k = 1 / (h.d || 1e-6);
  h.nx *= k;
  h.ny *= k;
  h.nz *= k;
  return h.d;
}

/** Closest distance between two segments (Ericson, Real-Time Collision Detection §5.1.9). */
export function segmentSegment(P: Float32Array, a0: number, a1: number, ady: number, Q: Float32Array, b0: number, b1: number, bdy: number, h: Hit): number {
  const p1x = P[a0],
    p1y = P[a0 + 1] + ady,
    p1z = P[a0 + 2];
  const p2x = Q[b0],
    p2y = Q[b0 + 1] + bdy,
    p2z = Q[b0 + 2];
  const d1x = P[a1] - p1x,
    d1y = P[a1 + 1] + ady - p1y,
    d1z = P[a1 + 2] - p1z;
  const d2x = Q[b1] - p2x,
    d2y = Q[b1 + 1] + bdy - p2y,
    d2z = Q[b1 + 2] - p2z;
  const rx = p1x - p2x,
    ry = p1y - p2y,
    rz = p1z - p2z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z,
    e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s = 0,
    t = 0;
  if (a <= 1e-9 && e <= 1e-9) {
    /* two points */
  } else if (a <= 1e-9) t = c01(f / e);
  else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-9) s = c01(-c / a);
    else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const den = a * e - b * b;
      s = den > 1e-9 ? c01((b * f - c * e) / den) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = c01(-c / a);
      } else if (t > 1) {
        t = 1;
        s = c01((b - c) / a);
      }
    }
  }
  const c1x = p1x + d1x * s,
    c1y = p1y + d1y * s,
    c1z = p1z + d1z * s;
  h.nx = p2x + d2x * t - c1x;
  h.ny = p2y + d2y * t - c1y;
  h.nz = p2z + d2z * t - c1z;
  h.d = Math.hypot(h.nx, h.ny, h.nz);
  h.x = c1x + h.nx / 2;
  h.y = c1y + h.ny / 2;
  h.z = c1z + h.nz / 2;
  const k = 1 / (h.d || 1e-6);
  h.nx *= k;
  h.ny *= k;
  h.nz *= k;
  return h.d;
}
