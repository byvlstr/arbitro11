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

/** Real turf is matt and a little olive; without this it glares under low sun and floodlights. */
const TURF_LIGHT = '\nreflectedLight.directSpecular *= 0.12;\nreflectedLight.indirectSpecular *= 0.25;\n';
const TURF_COLOUR = '\ndiffuseColor.rgb = mix(vec3(dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11))), diffuseColor.rgb, 0.8) * vec3(1.06, 0.93, 0.86);\n';

/** Give upstream's pitch the same matt, natural turf. */
export function mattTurf(stadium: THREE.Object3D): void {
  stadium.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (!m || Array.isArray(m) || !m.customProgramCacheKey().startsWith('pitch')) return;
    const base = m.onBeforeCompile,
      key = m.customProgramCacheKey();
    m.onBeforeCompile = (sh, gl) => {
      base.call(m, sh, gl);
      sh.fragmentShader = sh.fragmentShader
        .replace('diffuseColor.rgb = grass;', 'diffuseColor.rgb = grass;' + TURF_COLOUR)
        .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>' + TURF_LIGHT);
    };
    m.customProgramCacheKey = () => key + '-matt';
    m.needsUpdate = true;
  });
}

/**
 * Real blades of grass around the referee's feet and out towards play. One instanced draw call; the patch
 * wraps around the camera in the vertex shader, so nothing is uploaded per frame.
 */
export class NearGrass {
  readonly mesh: THREE.Mesh;
  private centre = { value: new THREE.Vector2() };
  private time = { value: 0 };

  constructor(tufts: number, pitch: { length: number; width: number }) {
    const size = 15;
    const g = new THREE.InstancedBufferGeometry();
    // Three blades per tuft, each a slim triangle.
    const pos: number[] = [],
      nor: number[] = [],
      tip: number[] = [];
    for (let i = 0; i < 3; i++) {
      const an = (i / 3) * Math.PI * 2 + 0.4,
        c = Math.cos(an),
        s = Math.sin(an),
        o = 0.012;
      pos.push(c * o - s * 0.0042, 0, s * o + c * 0.0042, c * o + s * 0.0042, 0, s * o - c * 0.0042, c * o * 2.6, 1, s * o * 2.6);
      nor.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
      tip.push(0, 0, 1);
    }
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('aTip', new THREE.Float32BufferAttribute(tip, 1));
    const off = new Float32Array(tufts * 4);
    for (let i = 0; i < tufts; i++) off.set([Math.random() * size * 2, Math.random() * size * 2, Math.random() * 6.283, 0.65 + Math.random() * 0.6], i * 4);
    g.setAttribute('aOff', new THREE.InstancedBufferAttribute(off, 4));
    g.instanceCount = tufts;
    const stripes = Math.max(10, Math.round(pitch.length / 5.5));
    const mat = new THREE.MeshStandardMaterial({ color: 0x4f9a3c, roughness: 0.95, side: THREE.DoubleSide });
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, { uCentre: this.centre, uTime: this.time, uStripeW: { value: pitch.length / stripes } });
      sh.vertexShader = sh.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          attribute vec4 aOff; attribute float aTip; uniform vec2 uCentre; uniform float uTime, uStripeW; varying float vShade;`,
        )
        .replace(
          '#include <begin_vertex>',
          `
          vec2 world = uCentre + mod(aOff.xy - uCentre, ${(size * 2).toFixed(1)}) - ${size.toFixed(1)};
          float far = length(world - uCentre);
          float keep = 1.0 - smoothstep(${(size * 0.55).toFixed(1)}, ${size.toFixed(1)}, far);
          float ca = cos(aOff.z), sa = sin(aOff.z);
          vec3 transformed = vec3(position.x * ca - position.z * sa, 0.0, position.x * sa + position.z * ca) * (1.0 + far * 0.16);
          float parity = mod(floor(world.x / uStripeW), 2.0) * 2.0 - 1.0;
          transformed.y = position.y * 0.036 * aOff.w * keep;
          transformed.x += aTip * keep * (parity * 0.012 + 0.004 * sin(uTime * 1.7 + world.x * 0.9 + world.y));
          transformed.xz += world;
          vShade = mix(0.62, 1.22, aTip) * (1.0 + parity * 0.12) * (0.88 + 0.24 * fract(aOff.w * 7.31));`,
        );
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vShade;')
        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= vShade;' + TURF_COLOUR)
        .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>' + TURF_LIGHT)
        // Blades face every way; light them all from above, like the turf they stand in.
        .replace(
          '#include <normal_fragment_begin>',
          'vec3 normal = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);\nvec3 nonPerturbedNormal = normal;',
        );
    };
    mat.customProgramCacheKey = () => 'autoref-grass';
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
  }
  update(x: number, z: number, dt: number): void {
    this.centre.value.set(x, z);
    this.time.value += dt;
  }
  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
