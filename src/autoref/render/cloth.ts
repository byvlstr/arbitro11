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

/**
 * A plain round neck in place of upstream's low V: the opening is an oval standing around the neck, so it
 * sits at the base of the throat, over the shoulders and up the nape, with an even collar band.
 */
export function roundNeck(glsl: string): string {
  return glsl
    .replaceAll(
      'float neckY = 1.485 - (p.z > 0.0 ? max(0.0, 0.055 - ax) * 1.6 : 0.0);',
      `float ring = length(vec2(p.x / 0.074, (p.z + 0.037) / (p.z > -0.037 ? 0.083 : 0.069)));
          float scoop = 1.509 + ax * ax * 6.5; // a level curve in front, ignoring the hollow of the throat
          float nape = mix(1.556, 1.578, smoothstep(-0.085, -0.045, p.z));
          float neckY = ring < 1.0 && p.y > scoop ? 0.0 : nape;`,
    )
    .replace(
      'if (p.y > neckY - 0.022 && !sleeve) c = uTrim;',
      'if (p.y > scoop - 0.017 && ring < 1.21 && p.z > -0.075 || p.z < -0.06 && p.y > nape - 0.018 && ring < 1.45) c = uTrim;',
    );
}

/**
 * Up close, painted-on kits look like body paint. This loosens upstream's kit shader into cloth: shirts and
 * shorts hang off the body and flare at the hem, with soft folds and a sheen, for no extra draw calls.
 */
export function loosenKit(root: THREE.Object3D): void {
  root.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (!m?.userData.kit || m.userData.cloth) return;
    m.userData.cloth = true;
    const base = m.onBeforeCompile;
    const key = m.customProgramCacheKey();
    m.onBeforeCompile = (sh, gl) => {
      base.call(m, sh, gl);
      // Shirts worn out over the shorts.
      const untuck = (g: string): string => g.replace('p.y >= 0.985 && p.y < neckY', 'p.y >= 0.915 && p.y < neckY');
      sh.vertexShader = roundNeck(untuck(sh.vertexShader));
      sh.fragmentShader = roundNeck(untuck(sh.fragmentShader))
        // Upstream draws the chest number and crest mirrored, with the player's name above the number.
        .replace(
          'vec4 n = sampleCell(uCell, vec2(0.5 - (p.x + 0.085) / 0.075, (p.y - uChestY) / 0.1 * 0.75));',
          'vec4 n = p.y < uChestY + 0.095 ? sampleCell(uCell, vec2(0.5 + (p.x + 0.085) / 0.085, (p.y - uChestY) / 0.1 * 0.75)) : vec4(0.0);',
        )
        .replace('vec2(0.5 - (p.x - 0.085) / 0.075, (p.y - uChestY - 0.015) / 0.075)', 'vec2(0.5 + (p.x - 0.085) / 0.075, (p.y - uChestY - 0.015) / 0.075)');
      // Chest number and crest sit on the flat of the chest, above the fold under the muscle.
      sh.fragmentShader = sh.fragmentShader.replace(/uChestY(?!;)/g, '(uChestY + 0.042)');
      sh.vertexShader = sh.vertexShader.replace(
        'transformed += normal * inflate;',
        `transformed += normal * inflate;
          // Cloth falls straight from the widest point instead of following the body underneath.
          if (r == 2.0 && vBind.z < 0.0) transformed.z = min(transformed.z, mix(-0.118, -0.150, smoothstep(0.66, 0.9, vBind.y)) + ax * 0.25);
          if (r == 1.0 && ax < 0.19 && vBind.y < 1.22) {
            float fall = smoothstep(1.22, 1.02, vBind.y);
            if (vBind.z < 0.0) transformed.z = min(transformed.z, mix(transformed.z, -0.150 + ax * 0.32, fall));
            else transformed.z = max(transformed.z, mix(transformed.z, 0.138 - ax * 0.3, fall));
          }`,
      );
      sh.vertexShader = sh.vertexShader.replace(
        /float inflate = [^;]+;/,
        `
          float hem = r == 2.0 ? smoothstep(1.0, 0.66, vBind.y) : 0.0;
          float ax = abs(vBind.x);
          float sleeve = r == 1.0 ? smoothstep(0.24, 0.385, ax) * step(1.3, vBind.y) * (1.0 - uKeeper) : 0.0;
          float waist = r == 1.0 && ax < 0.25 ? smoothstep(1.32, 1.0, vBind.y) : 0.0;
          float fold = sin(vBind.x * 38.0 + vBind.y * 17.0) * sin(vBind.y * 23.0 - vBind.z * 31.0);
          float inflate = r == 1.0 ? 0.012 + 0.02 * waist + 0.018 * sleeve + 0.0022 * fold
            : r == 2.0 ? 0.02 + 0.026 * hem + 0.003 * fold
            : r == 3.0 ? 0.005 : r == 4.0 ? 0.011 : r == 5.0 ? 0.008 : 0.0;`,
      );
      // Contact shade where one garment hangs over another.
      sh.fragmentShader = sh.fragmentShader.replace(
        '#include <roughnessmap_fragment>',
        `
        if (kitR == 2.0) diffuseColor.rgb *= mix(0.5, 1.0, smoothstep(0.915, 0.87, vBind.y));
        if (kitR == 0.0 && vBind.y > 0.56 && vBind.y < 0.66 && abs(vBind.x) < 0.3) diffuseColor.rgb *= mix(1.0, 0.45, smoothstep(0.585, 0.655, vBind.y));
        #include <roughnessmap_fragment>`,
      );
      sh.fragmentShader = sh.fragmentShader.replace(
        'mapN.xy *= 0.3;',
        `
            mapN.xy *= kitR < 2.5 ? 0.1 : 0.25;
            if (kitR < 2.5) {
              // Folds: a few warped waves, pulled diagonally from shoulder and hip.
              float s = sign(vBind.x);
              float w1 = sin(vBind.y * 46.0 + s * vBind.x * 60.0 + sin(vBind.y * 13.0) * 2.4);
              float w2 = sin(vBind.y * 21.0 - s * vBind.x * 74.0 + sin(vBind.z * 28.0) * 1.8);
              float loose = kitR == 2.0 ? 1.0 : smoothstep(1.42, 1.1, vBind.y) * 0.8 + 0.25;
              mapN.xy += vec2(w1 * 0.14 + w2 * 0.1, w1 * 0.1 - w2 * 0.08) * loose;
            }`,
      );
    };
    m.customProgramCacheKey = () => key + '-cloth';
    m.needsUpdate = true;
  });
}
