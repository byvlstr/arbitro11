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

// Samples the real footballer (clips + procedural layers) into src/autoref/sim/bodyTable.json: where every
// joint is, for each running speed and action. The contact physics reads this table, so the limb it
// judges is the limb you see. Run after changing player models or animation: node scripts/autoref/build-body-table.mjs
import { createServer } from 'vite';
import puppeteer from 'puppeteer-core';
import { writeFileSync } from 'node:fs';
const server = await createServer({ server: { port: 5199, host: '127.0.0.1' }, logLevel: 'error' });
await server.listen();
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  protocolTimeout: 300000,
});
const page = await browser.newPage();
page.on('pageerror', (e) => console.error('page:', e.message));
await page.goto('http://127.0.0.1:5199/NOTICE.txt');
const table = await page.evaluate(async () => {
  const { loadCharacterAssets } = await import('/src/render/characters/assets.ts');
  const { Footballer } = await import('/src/render/characters/footballer.ts');
  const THREE = await import('/node_modules/three/build/three.module.js');
  const assets = await loadCharacterAssets();
  const JOINTS = [
    'Head',
    'neck_01',
    'pelvis',
    'upperarm_l',
    'lowerarm_l',
    'hand_l',
    'upperarm_r',
    'lowerarm_r',
    'hand_r',
    'thigh_l',
    'calf_l',
    'foot_l',
    'ball_l',
    'thigh_r',
    'calf_r',
    'foot_r',
    'ball_r',
  ];
  const kit = { shirt: '#fff', shirt2: '#fff', trim: '#fff', shorts: '#fff', socks: '#fff', boots: '#fff', pattern: 'solid', keeper: false, gloves: '#fff' };
  const look = { body: 'm', skin: 'light', skinTint: '#fff', hair: 'Hair_Buzzed', beard: false, hairColour: '#000', height: 1, build: 1 };
  const mk = () => new Footballer(assets, kit, new THREE.Texture(), 0, look, 1);
  const base = {
    anim: 0,
    animTime: 0,
    speed: 0,
    lean: 0,
    mood: 0,
    y: 0,
    diveSide: 0,
    isGK: false,
    sprint: false,
    hasBall: false,
    gait: 0,
    fwd: 0,
    lat: 0,
    touchAge: 10,
    touchFoot: 1,
    accFwd: 0,
    accLat: 0,
    kickFoot: -1,
    reach: null,
    gesture: 0,
  };
  const names = [];
  mk().root.traverse((o) => o.isBone && names.push(o.name));
  for (const j of JOINTS) if (!names.includes(j)) throw new Error('missing bone ' + j + ' in ' + names.join(' '));
  const v = new THREE.Vector3();
  const sample = (f) => {
    f.root.updateMatrixWorld(true);
    const out = [];
    for (const j of JOINTS) {
      f.root.getObjectByName(j).getWorldPosition(v);
      out.push(+v.x.toFixed(3), +v.y.toFixed(3), +v.z.toFixed(3));
    }
    return out;
  };
  const settle = (f, s) => {
    for (let i = 0; i < 4; i++) f.update({ ...base, ...s }, 0.5, 1);
    return sample(f);
  };
  const speeds = [0, 1.5, 3, 4.5, 6, 8.1],
    phases = 24;
  const loco = speeds.map((sp) => {
    const f = mk();
    return Array.from({ length: phases }, (_, i) => settle(f, { speed: sp, fwd: sp, gait: (i / phases) * Math.PI * 2 }));
  });
  const act = (anim, dur, n, extra = {}) => ({
    dur,
    frames: Array.from({ length: n }, (_, i) => settle(mk(), { anim, animTime: (i / (n - 1)) * dur, ...extra })),
  });
  return {
    joints: JOINTS,
    speeds,
    phases,
    loco,
    actions: {
      1: act(1, 0.5, 12),
      2: act(2, 0.42, 12),
      3: act(3, 0.42, 10),
      4: act(4, 1.0, 21),
      5: act(5, 0.5, 8),
      10: act(10, 0.5, 8),
      13: act(13, 0.1, 2, { isGK: true }),
      14: act(14, 1.45, 24),
    },
  };
});
await browser.close();
await server.close();
writeFileSync('src/autoref/sim/bodyTable.json', JSON.stringify(table));
const s = table.loco[0][0],
  show = (n) => {
    const i = table.joints.indexOf(n) * 3;
    return s.slice(i, i + 3).join(',');
  };
console.log('bytes', JSON.stringify(table).length, 'head', show('Head'), 'hand_l', show('hand_l'), 'foot_l', show('foot_l'), 'ball_l', show('ball_l'));
const sl = table.actions[4].frames;
for (const k of [2, 6, 10])
  console.log(
    'slide',
    k,
    ['pelvis', 'foot_l', 'foot_r', 'calf_r', 'Head']
      .map((n) => {
        const i = table.joints.indexOf(n) * 3;
        return n + ':' + sl[k].slice(i, i + 3);
      })
      .join(' '),
  );
const fa = table.actions[14].frames;
for (const k of [4, 10, 14, 23])
  console.log(
    'fallen',
    k,
    ['pelvis', 'foot_l', 'Head']
      .map((n) => {
        const i = table.joints.indexOf(n) * 3;
        return n + ':' + fa[k].slice(i, i + 3);
      })
      .join(' '),
  );
