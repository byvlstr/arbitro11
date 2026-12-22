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

import * as THREE from 'three';
import { clamp } from '../../core/math';

export const EYE_HEIGHT = 1.74;
const v = new THREE.Vector3();

/** Smoothed first-person view: the referee's eyes, always on the ball unless something needs attention. */
export class RefCamera {
  readonly camera: THREE.PerspectiveCamera;
  reduceMotion = false;
  private look = new THREE.Vector3(0, 1, 0);
  private vel = new THREE.Vector3();
  private stride = 0;
  private fov = 52;
  private started = false;

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(this.fov, aspect, 0.06, 1200);
  }
  setAspect(a: number): void {
    this.camera.aspect = a;
    this.camera.updateProjectionMatrix();
  }
  cut(): void {
    this.started = false;
  }
  get yaw(): number {
    this.camera.getWorldDirection(v);
    return Math.atan2(v.z, v.x);
  }

  /** `frameHeight`: how many metres of the scene should fit vertically around the target (sets the zoom). */
  follow(eye: { x: number; z: number; vx: number; vz: number }, target: THREE.Vector3, frameHeight: number, dt: number, tight = 1): void {
    const speed = Math.hypot(eye.vx, eye.vz);
    this.stride += dt * (2.2 + speed * 1.55);
    const bob = this.reduceMotion ? 0 : Math.min(1, speed / 6);
    const y = EYE_HEIGHT + Math.sin(this.stride * 2) * 0.022 * bob;
    const c = this.camera;
    if (!this.started) {
      this.look.copy(target);
      this.vel.set(0, 0, 0);
    } else {
      // Critically damped spring: quick to follow, never overshoots.
      const w = 9 * tight,
        h = Math.min(dt, 0.05);
      v.copy(target)
        .sub(this.look)
        .multiplyScalar(w * w)
        .addScaledVector(this.vel, -2 * w);
      this.vel.addScaledVector(v, h);
      this.look.addScaledVector(this.vel, h);
    }
    c.position.set(eye.x, y, eye.z);
    const dist = Math.max(1, c.position.distanceTo(this.look));
    const want = clamp(THREE.MathUtils.radToDeg(2 * Math.atan(frameHeight / 2 / dist)), 8, 58);
    this.fov = this.started ? this.fov + (want - this.fov) * (1 - Math.exp(-dt * 3.2)) : want;
    this.started = true;
    this.apply();
    if (bob) c.rotateZ(Math.sin(this.stride) * 0.0035 * bob);
  }

  /** Place the camera directly (VAR angles, the walk to the monitor). */
  place(pos: THREE.Vector3, look: THREE.Vector3, fov: number): void {
    this.camera.position.copy(pos);
    this.look.copy(look);
    this.vel.set(0, 0, 0);
    this.fov = fov;
    this.apply();
  }
  private apply(): void {
    const c = this.camera;
    if (Math.abs(c.fov - this.fov) > 0.01) {
      c.fov = this.fov;
      c.updateProjectionMatrix();
    }
    c.lookAt(this.look);
  }
}

export const VAR_ANGLES = ['close', 'reverse', 'behind', 'high'] as const;
export type VarAngle = (typeof VAR_ANGLES)[number];

/** Camera positions round a point of interest, chosen so other players don't block the view. */
export class VarCameras {
  angle: VarAngle = 'close';
  orbit = 0;
  zoom = 1;
  private az: Record<VarAngle, number> = { close: 0, reverse: Math.PI, behind: Math.PI / 2, high: 0 };
  private pos = new THREE.Vector3();
  private at = new THREE.Vector3();
  constructor(
    readonly point: THREE.Vector3,
    /** Direction of the challenge (radians). */
    along: number,
    players: ReadonlyArray<{ x: number; z: number; involved: boolean }>,
    /** Offside reviews look straight along the line. */
    readonly offsideX: number | null = null,
  ) {
    const clear = (a: number): number => {
      let s = 0;
      for (const p of players) {
        const dx = p.x - point.x,
          dz = p.z - point.z,
          d = Math.hypot(dx, dz);
        if (d > 5 || (p.involved && d < 0.35)) continue;
        const f = (dx * Math.cos(a) + dz * Math.sin(a)) / (d || 1);
        s += Math.max(0, f - 0.55) * (p.involved ? 0.7 : 2.4);
      }
      return s;
    };
    const best = (base: number, spread: number): number => {
      let b = base,
        c = Infinity;
      for (let k = -4; k <= 4; k++) {
        const a = base + (k / 4) * spread;
        const s = clear(a) + Math.abs(k) * 0.03;
        if (s < c) {
          c = s;
          b = a;
        }
      }
      return b;
    };
    const side = clear(along + Math.PI / 2) <= clear(along - Math.PI / 2) ? 1 : -1;
    this.az.close = best(along + (side * Math.PI) / 2, 0.7);
    this.az.reverse = best(along - (side * Math.PI) / 2, 0.7);
    this.az.behind = best(along + Math.PI, 0.6);
    this.az.high = best(along + side * 0.9, 0.8);
  }
  place(cam: RefCamera, focus: THREE.Vector3): void {
    if (this.offsideX !== null && this.angle !== 'behind') {
      const s = this.angle === 'reverse' ? 1 : -1;
      this.pos.set(this.offsideX + Math.sin(this.orbit) * 14, this.angle === 'high' ? 30 : 11, s * (this.angle === 'high' ? 20 : 41));
      this.at.set(this.offsideX, 0.4, focus.z * 0.6);
      cam.place(this.pos, this.at, (this.angle === 'high' ? 40 : 30) / this.zoom);
      return;
    }
    const a = this.az[this.angle] + this.orbit;
    const [r, h, fov] = this.angle === 'high' ? [7, 6.5, 27] : this.angle === 'behind' ? [4.6, 1.25, 38] : [4.2, 0.8, 38];
    this.pos.set(focus.x + Math.cos(a) * r, h, focus.z + Math.sin(a) * r);
    this.at.set(focus.x, this.angle === 'high' ? -0.3 : Math.max(0.22, focus.y * 0.55), focus.z);
    cam.place(this.pos, this.at, fov / this.zoom);
  }
}
