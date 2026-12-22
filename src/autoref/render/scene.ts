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
import { MatchView } from '../../render/matchView';
import { QUALITY, QualityPreset, Renderer } from '../../render/renderer';
import { Footballer } from '../../render/characters/footballer';
import { createKitAtlas } from '../../render/characters/kitMaterial';
import type { CharacterAssets } from '../../render/characters/assets';
import type { SurfaceTextures } from '../../render/environment';
import type { PoseInput } from '../../render/playerModel';
import type { TeamIdentity } from '../../sim/teams';
import type { TeamId } from '../../sim/config';
import type { Quality } from '../../game/settings';
import type { RefMatch } from '../sim/refMatch';
import { applyLimbs, bonesOf, pointHand, poseLimb, straightenFingers } from './limbPoser';
import { loosenKit, roundNeck } from './cloth';
import { NearGrass, mattTurf } from './grass';
import { RefFrame } from './refFrame';
import { EYE_HEIGHT } from './refCamera';

type TimeOfDay = 'day' | 'dusk' | 'night';
const blankPose = (): PoseInput => ({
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
});
const TUFTS: Record<Quality, number> = { low: 0, medium: 26000, high: 48000, ultra: 80000 };

interface Manager {
  rig: Footballer;
  pose: PoseInput;
  x: number;
  home: number;
  walk: number;
  shout: number;
  /** Sent off: walking away, then gone. */
  off: boolean;
}

/** Everything drawn for a refereed match: Open Clutch XI's match view plus the parts a referee sees. */
export class RefScene {
  readonly view: MatchView;
  readonly monitor = new THREE.Group();
  /** Where to stand to look at the monitor, and what to look at. */
  readonly monitorEye = new THREE.Vector3();
  readonly monitorFace = new THREE.Vector3();
  private grass: NearGrass | null = null;
  private managers: Manager[] = [];
  private offsideLine: THREE.Mesh;
  private rings: THREE.Mesh;
  private own: Array<{ dispose(): void }> = [];
  private card: 'yellow' | 'red' | null = null;
  private cardT = 0;
  private cardMesh!: THREE.Mesh;
  private v = new THREE.Vector3();
  private e1 = new THREE.Vector3();
  private e2 = new THREE.Vector3();
  private e3 = new THREE.Vector3();

  constructor(
    private r: Renderer,
    readonly match: RefMatch,
    clubs: [TeamIdentity, TeamIdentity],
    private time: TimeOfDay,
    quality: Quality,
    characters: CharacterAssets,
    surface: SurfaceTextures | null,
  ) {
    const preset: QualityPreset = { ...QUALITY[quality] };
    this.view = new MatchView(match, clubs, preset, time, characters, { renderer: r.renderer, surface }, 'men');
    // The physics uses each player's drawn height and build.
    this.view.rigs.forEach((rig, i) => {
      const model = rig.root.children[0]?.children[0];
      if (model) match.refWorld.shape[i] = { height: model.scale.y, build: model.scale.x };
    });
    if (match.level.oldLaws) this.view.ball.material = this.leather(this.view.ball.material);
    this.view.ball.scale.setScalar(1 / 1.2); // true size: what you see is what the physics measures
    const L = match.pitch.length,
      W = match.pitch.width;
    if (TUFTS[quality]) {
      this.grass = new NearGrass(TUFTS[quality], { length: L, width: W });
      this.view.root.add(this.grass.mesh);
      this.own.push(this.grass);
    }
    mattTurf(this.view.stadium.group);
    for (const rig of [...this.view.rigs, ...this.view.officialRigs]) {
      loosenKit(rig.root);
      straightenFingers(rig.root);
    }
    this.buildMonitor(W);
    for (const t of [0, 1] as TeamId[]) this.addManager(t, clubs[t], characters, preset, W);
    const line = new THREE.PlaneGeometry(0.1, W).rotateX(-Math.PI / 2);
    const lineMat = new THREE.MeshBasicMaterial({ color: 0xffd21a, transparent: true, opacity: 0.85, depthWrite: false });
    this.offsideLine = new THREE.Mesh(line, lineMat);
    this.offsideLine.position.y = 0.02;
    this.offsideLine.visible = false;
    const ring = new THREE.RingGeometry(0.46, 0.54, 40).rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false });
    this.rings = new THREE.Mesh(ring, ringMat);
    this.rings.position.y = 0.045;
    this.rings.visible = false;
    this.view.root.add(this.offsideLine, this.rings);
    this.own.push(line, lineMat, ring, ringMat);
    const cardGeo = new THREE.BoxGeometry(0.082, 0.115, 0.0015);
    const cardMat = new THREE.MeshStandardMaterial({ roughness: 0.55, emissiveIntensity: 0.35 });
    this.cardMesh = new THREE.Mesh(cardGeo, cardMat);
    this.cardMesh.visible = false;
    this.view.root.add(this.cardMesh);
    this.own.push(cardGeo, cardMat);
    const ref = this.view.officialRigs[0];
    if (ref) {
      // First person: the referee's own body, without the head the camera sits in.
      const head = bonesOf(ref.root).get('Head');
      head?.scale.setScalar(0.0001);
      ref.root.traverse((o) => {
        if (/^(Hair|Eye)/.test(o.name)) o.scale.setScalar(0.0001);
      });
    }
    r.scene.add(this.view.root);
    this.environment();
  }

  /** Run `work` with everything switched on, hidden cards and lines included. */
  private revealed<T>(work: () => T): T {
    const hidden: THREE.Object3D[] = [];
    const culled: THREE.Object3D[] = [];
    this.r.scene.traverse((o) => {
      if (!o.visible) {
        hidden.push(o);
        o.visible = true;
      }
      if (o.frustumCulled) {
        culled.push(o);
        o.frustumCulled = false;
      }
    });
    const out = work();
    for (const o of hidden) o.visible = false;
    for (const o of culled) o.frustumCulled = true;
    return out;
  }

  /**
   * Get everything onto the graphics card before the match is shown: shaders, textures, then one full frame.
   * Shaders depend on what they draw into. The game draws into a render target, so they are compiled for one;
   * compiled for the screen (as three.js does by default) nearly all of them were built twice, the second time
   * during the first visible frame.
   */
  async warm(camera: THREE.PerspectiveCamera, progress: (f: number) => void, breathe: () => Promise<void>): Promise<void> {
    const gl = this.r.renderer;
    const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
    gl.setRenderTarget(target);
    const compiled = this.revealed(() => gl.compileAsync(this.r.scene, camera));
    gl.setRenderTarget(null);
    await Promise.race([compiled, new Promise((r) => setTimeout(r, 15000))]);
    target.dispose();
    progress(0.5);
    await breathe();
    const textures = new Set<THREE.Texture>();
    const add = (x: unknown): void => {
      if (x instanceof THREE.Texture && !x.isRenderTargetTexture && x.image) textures.add(x);
    };
    this.r.scene.traverse((o) => {
      const m = (o as THREE.Mesh).material;
      for (const mat of Array.isArray(m) ? m : m ? [m] : []) {
        Object.values(mat).forEach(add);
        const kit = mat.userData.kit as Record<string, { value: unknown }> | undefined;
        for (const u of Object.values({ ...(mat as THREE.ShaderMaterial).uniforms, ...kit })) add(u?.value);
      }
    });
    let since = performance.now(),
      done = 0;
    for (const x of textures) {
      gl.initTexture(x);
      done++;
      if (performance.now() - since < 12) continue;
      progress(0.5 + (0.35 * done) / textures.size);
      await breathe();
      since = performance.now();
    }
    progress(0.85);
    await breathe();
    // The rest (shadows, effects, geometry) only gets built by drawing it.
    this.revealed(() => this.r.render(camera));
    const ctx = gl.getContext();
    ctx.readPixels(0, 0, 1, 1, ctx.RGBA, ctx.UNSIGNED_BYTE, new Uint8Array(4)); // wait for the graphics card to finish
    progress(1);
  }

  private environment(): void {
    const s = this.r.scene,
      tod = this.time,
      env = this.view.env;
    s.environment = env?.envMap ?? null;
    s.environmentIntensity = (env?.envIntensity ?? 1) * 1.15;
    s.fog = new THREE.FogExp2(tod === 'day' ? 0xb9cde6 : tod === 'dusk' ? 0x6a4a52 : 0x101a2e, tod === 'day' ? 0.0022 : tod === 'dusk' ? 0.0036 : 0.0038);
    this.r.setBloom(tod === 'day' ? 0.12 : tod === 'dusk' ? 0.3 : 0.38);
    this.r.setGrade(this.match.level.oldLaws ? 'retro' : tod);
    this.r.setExposure(tod === 'day' ? 0.85 : tod === 'dusk' ? 1.05 : 1.12);
  }

  private buildMonitor(width: number): void {
    const g = this.monitor;
    const dark = new THREE.MeshStandardMaterial({ color: 0x15191c, roughness: 0.5, metalness: 0.3 });
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 288;
    const x = c.getContext('2d')!;
    x.fillStyle = '#0f3b43';
    x.fillRect(0, 0, 512, 288);
    x.strokeStyle = '#f4f8f5';
    x.lineWidth = 7;
    x.strokeRect(176, 74, 160, 104);
    x.beginPath();
    x.moveTo(226, 210);
    x.lineTo(286, 210);
    x.stroke();
    x.beginPath();
    x.moveTo(240, 104);
    x.lineTo(240, 148);
    x.lineTo(280, 126);
    x.closePath();
    x.fillStyle = '#ffd21a';
    x.fill();
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const screen = new THREE.MeshBasicMaterial({ map: tex });
    const box = (w: number, h: number, d: number, y: number, z = 0): THREE.Mesh => {
      const geo = new THREE.BoxGeometry(w, h, d);
      const m = new THREE.Mesh(geo, dark);
      m.position.set(0, y, z);
      m.castShadow = true;
      this.own.push(geo);
      return m;
    };
    const face = new THREE.PlaneGeometry(1.0, 0.56);
    const s = new THREE.Mesh(face, screen);
    s.position.set(0, 1.42, 0.071);
    g.add(box(1.1, 0.68, 0.12, 1.42), box(0.12, 1.1, 0.12, 0.55), box(0.7, 0.06, 0.5, 0.03), s);
    const z = -(width / 2 + 2.6);
    g.position.set(0, 0, z);
    this.monitorEye.set(0, 1.6, z + 0.95);
    this.monitorFace.set(0, 1.42, z);
    this.view.root.add(g);
    this.own.push(dark, tex, screen, face);
  }

  private addManager(t: TeamId, club: TeamIdentity, characters: CharacterAssets, preset: QualityPreset, width: number): void {
    const suit = t === 0 ? '#1d2836' : '#3a3f45';
    const atlas = createKitAtlas([], [], '#ffffff', '#00000055', { primary: club.primary, secondary: club.secondary, short: club.short });
    const skin = t === 0 ? '#e0ac69' : '#c68642';
    const rig = new Footballer(
      characters,
      { shirt: suit, shirt2: suit, trim: '#f4f8f5', shorts: suit, socks: suit, boots: '#0c0c0c', pattern: 'solid', keeper: true, gloves: skin },
      atlas,
      0,
      {
        body: 'm',
        skin: 'light',
        skinTint: '#d9b89a',
        hair: 'Hair_SimpleParted',
        beard: t === 1,
        hairColour: t === 0 ? '#5b5b5b' : '#2b1a10',
        height: 1.0,
        build: 1.05,
      },
      90 + t,
    );
    straightenFingers(rig.root);
    // The kit shader dresses footballers; long trousers just mean socks that go all the way up.
    rig.root.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (!m?.userData.kit || m.userData.suit) return;
      m.userData.suit = true;
      const base = m.onBeforeCompile;
      m.onBeforeCompile = (sh, gl) => {
        base.call(m, sh, gl);
        const long = (s: string): string =>
          s
            .replace('if (p.y < 0.475 && ax < 0.3) return 3.0;', 'if (p.y < 0.66 && ax < 0.3) return 3.0;')
            .replace('if (p.y > 0.43 && p.y < 0.45) c = uTrim;', '');
        sh.vertexShader = roundNeck(long(sh.vertexShader));
        sh.fragmentShader = roundNeck(long(sh.fragmentShader));
      };
      m.customProgramCacheKey = () => 'autoref-suit';
      m.needsUpdate = true;
    });
    rig.setShadows(preset.shadows);
    const home = t === 0 ? -8 : 8;
    rig.root.position.set(home, 0, -(width / 2 + 2.2));
    this.view.root.add(rig.root);
    this.managers.push({ rig, pose: blankPose(), x: home, home, walk: 0, shout: 0, off: false });
    this.own.push(atlas, rig);
  }
  managerHead(t: TeamId, out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.managers[t].rig.root.position).setY(1.5);
  }
  managerLeaves(t: TeamId): void {
    this.managers[t].off = true;
    this.managers[t].shout = 0;
  }
  managerShouts(t: TeamId, seconds: number): void {
    this.managers[t].shout = seconds;
  }

  /** The orange-brown ball of the sixties. */
  private leather(from: THREE.Material | THREE.Material[]): THREE.Material {
    const m = (Array.isArray(from) ? from[0] : from).clone() as THREE.MeshStandardMaterial;
    m.color.set('#d8752c');
    this.own.push(m);
    return m;
  }

  /** Hold up a card (or lower it with null). */
  showCard(c: 'yellow' | 'red' | null): void {
    this.card = c;
    this.cardT = 0;
  }
  highlight(at: { x: number; z: number } | null, colour = '#ffffff'): void {
    this.rings.visible = !!at;
    if (!at) return;
    this.rings.position.set(at.x, 0.045, at.z);
    (this.rings.material as THREE.MeshBasicMaterial).color.set(colour);
  }
  setOffsideLine(x: number | null): void {
    this.offsideLine.visible = x !== null;
    if (x !== null) this.offsideLine.position.x = x;
  }

  /** Draw one frame. `live` is false at the monitor, where officials and managers aren't shown. */
  render(a: RefFrame, b: RefFrame, alpha: number, dt: number, camera: THREE.PerspectiveCamera, live: boolean, yaw: number, crowd: number, clock: number): void {
    const v = this.view;
    const ref = this.match.officials.referee;
    ref.signal = 'none';
    ref.facing = yaw;
    v.interpolate(a, b, alpha);
    v.render(a, b, alpha, dt, { humanId: null, passTarget: null, penAim: null, time: clock, showIndicator: false }, camera, crowd, 0);
    applyLimbs(v.rigs, a, b, alpha);
    if (this.grass) this.grass.update(camera.position.x, camera.position.z, dt);
    v.officialRigs.forEach((o, i) => {
      o.root.visible = live && (i > 0 || this.card !== null);
    });
    this.monitor.visible = live && !this.match.level.oldLaws; // not invented yet
    this.cardMesh.visible = live && this.card !== null;
    if (live) this.ownArm(dt, camera, yaw);
    this.updateManagers(dt, camera, live);
  }

  private ownArm(dt: number, camera: THREE.PerspectiveCamera, yaw: number): void {
    const rig = this.view.officialRigs[0];
    if (!rig || !this.card) return;
    this.cardT += dt;
    rig.showProp('yellow', false);
    rig.showProp('red', false);
    const f = this.v.set(Math.cos(yaw), 0, Math.sin(yaw));
    const rx = -f.z,
      rz = f.x; // the referee's right
    rig.root.position.set(camera.position.x - f.x * 0.12, 0, camera.position.z - f.z * 0.12);
    rig.root.updateWorldMatrix(true, true);
    // Raise the arm into view: elbow out to the right, hand up in front.
    const up = Math.min(1, this.cardT / 0.28),
      k = 1 - (1 - up) ** 3;
    const zoom = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / Math.tan(THREE.MathUtils.degToRad(26));
    const side = 0.2 * zoom + 0.02,
      high = EYE_HEIGHT - 0.55 + (0.36 + 0.03 * zoom) * k;
    this.e2.set(camera.position.x + f.x * 0.52 + rx * side, high, camera.position.z + f.z * 0.52 + rz * side);
    this.e1.set(camera.position.x + f.x * 0.24 + rx * 0.27, high - 0.24, camera.position.z + f.z * 0.24 + rz * 0.27);
    poseLimb(rig.root, 'armR', this.e1, this.e2, 1);
    // Card between the fingertips, upright and square to the player.
    this.e3.copy(this.e2).add(this.e1.set(-rx * 0.03, 1, -rz * 0.03));
    pointHand(rig.root, 'r', this.e3);
    const m = this.cardMesh,
      mat = m.material as THREE.MeshStandardMaterial;
    const tip = bonesOf(rig.root).get('index_03_r') ?? bonesOf(rig.root).get('hand_r')!;
    tip.getWorldPosition(m.position);
    m.position.y += 0.045;
    m.rotation.set(0, Math.PI / 2 - yaw, 0.08, 'YXZ');
    mat.color.set(this.card === 'red' ? '#e3193b' : '#ffd21a');
    mat.emissive.copy(mat.color);
  }

  private updateManagers(dt: number, camera: THREE.PerspectiveCamera, live: boolean): void {
    this.managers.forEach((m, t) => {
      const gone = m.off && Math.abs(m.x) > 27;
      m.rig.root.visible = live && !gone;
      if (!live || gone) return;
      m.walk += dt;
      const b = this.view.ballPos,
        p = m.rig.root.position;
      const want = m.off ? Math.sign(m.home) * 30 : m.shout > 0 ? m.x : m.home + Math.sin(m.walk * 0.23 + t * 2) * 2.4;
      const top = m.off ? 1.9 : 1.3;
      const vx = Math.max(-top, Math.min(top, (want - m.x) * 1.5));
      m.x += vx * dt;
      p.x = m.x;
      const look = m.shout > 0 ? this.match.eye : b;
      const face = m.off ? (m.home < 0 ? Math.PI : 0) : Math.atan2(look.z - p.z, look.x - p.x);
      m.rig.root.rotation.y = Math.PI / 2 - face;
      const ps = m.pose;
      ps.speed = Math.abs(vx);
      ps.fwd = vx * Math.cos(face);
      ps.lat = vx * Math.sin(face);
      ps.gait += dt * ps.speed * 5;
      m.rig.update(ps, dt, camera.position.distanceTo(p));
      if (m.shout <= 0) return;
      m.shout -= dt;
      m.rig.root.updateWorldMatrix(true, true);
      const c = Math.cos(face),
        s = Math.sin(face),
        beat = m.walk * 7;
      for (const [limb, side] of [
        ['armL', 1],
        ['armR', -1],
      ] as const) {
        const y = 1.25 + 0.16 * Math.sin(beat + side),
          out = 0.3 + 0.08 * Math.sin(beat * 0.6);
        this.e2.set(p.x + c * 0.4 + s * side * out, y, p.z + s * 0.4 - c * side * out);
        this.e1.set(p.x + c * 0.12 + s * side * 0.3, 1.12, p.z + s * 0.12 - c * side * 0.3);
        poseLimb(m.rig.root, limb, this.e1, this.e2, 0.9);
      }
    });
  }

  /** World position above a player's head, for labels. */
  headOf(id: number, out: THREE.Vector3): THREE.Vector3 {
    return this.e3.copy(this.view.playerPos[id]).setY(this.view.playerPos[id].y + 2.02) && out.copy(this.e3);
  }
  dispose(): void {
    this.r.scene.remove(this.view.root);
    for (const o of this.own) o.dispose();
    this.view.dispose();
  }
}
