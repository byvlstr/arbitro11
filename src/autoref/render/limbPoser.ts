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
import { LIMBS, Limb } from '../sim/body';
import { LIMB_STRIDE, RefFrame, SPINE } from './refFrame';

const CHAINS: Record<Limb, [string, string, string]> = {
  legL: ['thigh_l', 'calf_l', 'foot_l'],
  legR: ['thigh_r', 'calf_r', 'foot_r'],
  armL: ['upperarm_l', 'lowerarm_l', 'hand_l'],
  armR: ['upperarm_r', 'lowerarm_r', 'hand_r'],
};
const a = new THREE.Vector3(),
  b = new THREE.Vector3(),
  to = new THREE.Vector3();
const q = new THREE.Quaternion(),
  pq = new THREE.Quaternion(),
  id = new THREE.Quaternion();
const s0 = new THREE.Vector3(),
  s1 = new THREE.Vector3(),
  s2 = new THREE.Vector3(),
  dir = new THREE.Vector3(),
  pole = new THREE.Vector3(),
  joint = new THREE.Vector3();
const mid = new THREE.Vector3(),
  end = new THREE.Vector3();

type Bones = Map<string, THREE.Object3D>;
const cache = new WeakMap<THREE.Object3D, Bones>();
export function bonesOf(root: THREE.Object3D): Bones {
  let m = cache.get(root);
  if (!m) {
    m = new Map();
    root.traverse((o) => {
      if ((o as THREE.Bone).isBone) m!.set(o.name, o);
    });
    cache.set(root, m);
  }
  return m;
}

/** Turn `bone` so that `child` points at a world position. */
function aim(bone: THREE.Object3D, child: THREE.Object3D, target: THREE.Vector3, w: number): void {
  bone.getWorldPosition(a);
  child.getWorldPosition(b);
  b.sub(a).normalize();
  to.copy(target).sub(a).normalize();
  q.setFromUnitVectors(b, to);
  if (w < 1) q.slerp(id, 1 - w);
  bone.parent!.getWorldQuaternion(pq);
  bone.quaternion.premultiply(pq.clone().invert().multiply(q).multiply(pq));
  bone.updateWorldMatrix(false, true);
}

/**
 * Bend a rendered arm or leg so its tip (ankle or wrist) lands exactly on a world position. `middle` only
 * says which way the knee or elbow points. Solved on the drawn skeleton, whose hips lean and twist with the
 * animation, so what the physics touches is what the player sees touched.
 */
export function poseLimb(root: THREE.Object3D, limb: Limb, middle: THREE.Vector3, tip: THREE.Vector3, w: number): void {
  const bones = bonesOf(root);
  const [n0, n1, n2] = CHAINS[limb];
  const b0 = bones.get(n0),
    b1 = bones.get(n1),
    b2 = bones.get(n2);
  if (!b0 || !b1 || !b2) return;
  b0.getWorldPosition(s0);
  b1.getWorldPosition(s1);
  b2.getWorldPosition(s2);
  const l1 = s0.distanceTo(s1),
    l2 = s1.distanceTo(s2);
  dir.copy(tip).sub(s0);
  const far = dir.length();
  const d = Math.min(Math.max(far, Math.abs(l1 - l2) + 0.01), (l1 + l2) * 0.998);
  dir.divideScalar(far || 1);
  pole.copy(middle).sub(s0);
  pole.addScaledVector(dir, -pole.dot(dir));
  if (pole.lengthSq() < 1e-6) pole.copy(s1).sub(s0).addScaledVector(dir, -s1.sub(s0).dot(dir));
  pole.normalize();
  const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  joint
    .copy(s0)
    .addScaledVector(dir, along)
    .addScaledVector(pole, Math.sqrt(Math.max(0, l1 * l1 - along * along)));
  aim(b0, b1, joint, w);
  joint.copy(s0).addScaledVector(dir, d);
  aim(b1, b2, joint, w);
}

/** Boots point where the player faces, sole level, just as the physics assumes. */
function levelBoot(root: THREE.Object3D, side: 'l' | 'r', tip: THREE.Vector3, w: number): void {
  const bones = bonesOf(root);
  const foot = bones.get(`foot_${side}`),
    toe = bones.get(`ball_${side}`),
    hip = bones.get(`thigh_${side}`);
  if (!foot || !toe || !hip) return;
  hip.getWorldPosition(s0);
  foot.getWorldPosition(s1);
  const yaw = root.rotation.y;
  dir.copy(s1).sub(s0).normalize();
  joint.set(s1.x + Math.sin(yaw) * 0.15 + dir.x * 0.03, Math.max(0.03, tip.y - 0.06), s1.z + Math.cos(yaw) * 0.15 + dir.z * 0.03);
  aim(foot, toe, joint, w);
}

/**
 * Open hands with straight fingers. The base model leaves each finger curled; nothing animates them, so this
 * is done once per player. Every finger runs on in a line from its knuckle, level with the back of the hand.
 */
export function straightenFingers(root: THREE.Object3D): void {
  const bones = bonesOf(root);
  root.updateWorldMatrix(true, true);
  for (const side of ['l', 'r'] as const) {
    const hand = bones.get(`hand_${side}`),
      middle = bones.get(`middle_01_${side}`);
    if (!hand || !middle) continue;
    hand.getWorldPosition(s0);
    middle.getWorldPosition(s1);
    dir.copy(s1).sub(s0).normalize();
    for (const finger of ['index', 'middle', 'ring', 'pinky', 'thumb']) {
      const chain = ['01', '02', '03', '04_leaf'].map((n) => bones.get(`${finger}_${n}_${side}`));
      if (chain.some((c) => !c)) continue;
      const [k0, k1] = chain as THREE.Object3D[];
      k0.getWorldPosition(s1);
      if (finger === 'thumb') {
        // The thumb keeps its own angle to the palm and only loses its bends.
        k1.getWorldPosition(s2);
        pole.copy(s2).sub(s1).normalize();
      } else {
        // A slight fan, following each knuckle's own direction from the wrist.
        pole.copy(s1).sub(s0).normalize().lerp(dir, 0.55).normalize();
      }
      for (let i = 0; i < 3; i++) {
        const bone = chain[i]!;
        bone.getWorldPosition(joint);
        joint.addScaledVector(pole, 1);
        aim(bone, chain[i + 1]!, joint, 1);
      }
    }
  }
}

/** Point a hand (wrist to knuckles) at a world position. */
export function pointHand(root: THREE.Object3D, side: 'l' | 'r', target: THREE.Vector3): void {
  const bones = bonesOf(root);
  const hand = bones.get(`hand_${side}`),
    knuckle = bones.get(`middle_01_${side}`);
  if (hand && knuckle) aim(hand, knuckle, target, 1);
}

/** Arch the back (positive) or fold forwards, spread along the spine. */
function bendSpine(root: THREE.Object3D, angle: number): void {
  const bones = bonesOf(root);
  root.getWorldQuaternion(q);
  a.set(1, 0, 0).applyQuaternion(q); // the player's left–right axis
  for (const [name, share] of [
    ['spine_01', 0.35],
    ['spine_02', 0.4],
    ['spine_03', 0.25],
    ['neck_01', -0.3],
  ] as const) {
    const bone = bones.get(name);
    if (!bone?.parent) continue;
    bone.parent.getWorldQuaternion(pq);
    b.copy(a).applyQuaternion(pq.invert());
    bone.quaternion.premultiply(q.setFromAxisAngle(b, -angle * share));
    bone.updateWorldMatrix(false, true);
  }
}

/** Put the physics' limb positions onto the drawn players, between two frames. */
export function applyLimbs(rigs: ReadonlyArray<{ root: THREE.Object3D }>, fa: RefFrame, fb: RefFrame, alpha: number): void {
  for (let i = 0; i < fb.limbCount; i++) {
    const k = i * LIMB_STRIDE,
      L = fb.limbs;
    const rig = rigs[L[k]];
    if (!rig) continue;
    if (L[k + 1] === SPINE) {
      rig.root.updateWorldMatrix(true, true);
      bendSpine(rig.root, L[k + 2]);
      continue;
    }
    mid.set(L[k + 3], L[k + 4], L[k + 5]);
    end.set(L[k + 6], L[k + 7], L[k + 8]);
    let w = L[k + 2];
    for (let j = 0; j < fa.limbCount; j++) {
      const m = j * LIMB_STRIDE,
        A = fa.limbs;
      if (A[m] !== L[k] || A[m + 1] !== L[k + 1]) continue;
      a.set(A[m + 3], A[m + 4], A[m + 5]);
      mid.lerpVectors(a, mid, alpha);
      a.set(A[m + 6], A[m + 7], A[m + 8]);
      end.lerpVectors(a, end, alpha);
      w = A[m + 2] + (w - A[m + 2]) * alpha;
      break;
    }
    rig.root.updateWorldMatrix(true, true);
    const limb = LIMBS[L[k + 1]];
    const blend = Math.min(1, w * 4);
    poseLimb(rig.root, limb, mid, end, blend);
    if (limb === 'legL' || limb === 'legR') levelBoot(rig.root, limb === 'legL' ? 'l' : 'r', end, blend);
  }
}
