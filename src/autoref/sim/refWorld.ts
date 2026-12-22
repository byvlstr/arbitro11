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

import { World } from '../../sim/world';
import { BALL, PitchConfig } from '../../sim/config';
import { Rng } from '../../core/rng';
import { Anim, KickRequest, Player, PlayerCommand } from '../../sim/player';
import { clamp, hyp } from '../../core/math';
import { CAPSULES, Capsule, J, Limb, LimbTarget, POSE, Part, isArm, isLeg, poseBody } from './body';
import { newHit, pointSegment, segmentSegment } from './contact';
import { BOOT, FOOT_REACH, footFor, footToBall } from './touch';
import type { Incident, IncidentKind } from './verdict';

/** One tackle in progress, tracked limb by limb until its outcome is known. */
interface Challenge {
  tackler: Player;
  victim: Player | null;
  slide: boolean;
  t: number;
  aim: 'ball' | 'man' | 'short';
  limb: Limb;
  height: number;
  /** Carries on into the man after playing the ball. */
  follow: boolean;
  offset: number;
  target: LimbTarget;
  victimHadBall: boolean;
  promising: boolean;
  clearChance: boolean;
  ballT: number;
  manT: number;
  hit: Player | null;
  part: Part;
  tool: Part;
  impact: number;
  x: number;
  y: number;
  z: number;
  behind: number;
  fell: boolean;
  /** Joint nearest the contact, its direction from the boot, and the thickness between them. */
  joint: number;
  nx: number;
  nz: number;
  gap: number;
}
/** A deliberate act with the arms: a push, a shirt pull, an elbow, or an arm out to the ball. */
interface Act {
  kind: 'push' | 'hold' | 'elbow' | 'arm' | 'barge';
  p: Player;
  victim: Player | null;
  t: number;
  dur: number;
  force: number;
  targets: LimbTarget[];
  done: boolean;
}

/** A foot (or pair of hands) on its way to the ball, on it, or coming away again. */
interface Touch {
  p: Player;
  kind: 'dribble' | 'trap' | 'kick' | 'hands' | 'follow' | 'release';
  t: number;
  targets: LimbTarget[];
  /** Dribble: where the ball goes once the boot meets it. */
  vx: number;
  vz: number;
  /** Closest the ball has been, to notice it getting away. */
  near: number;
  kickTime: number;
}
/** A struck leg being knocked away, relative to its owner. */
interface Recoil {
  p: Player;
  target: LimbTarget;
  t: number;
  x: number;
  y: number;
  z: number;
  dx: number;
  dz: number;
}
/** Throw-in timing (s): feet planted, ball released, arms down. */
const THROW = { plant: 0.62, release: 0.86, end: 1.25 };
/** The ball's path in the thrower's hands: time, forward of the body, height, arch of the back. */
const THROW_KEYS: Array<[number, number, number, number]> = [
  [0, 0.34, 1.16, 0],
  [0.34, 0.1, 2.02, 0.05],
  [0.62, -0.25, 1.86, 0.42],
  [0.76, -0.08, 2.1, 0.22],
  [0.86, 0.28, 2.06, -0.12],
  [1.0, 0.5, 1.62, -0.34],
  [1.25, 0.36, 1.05, -0.05],
];
function throwPath(t: number): [number, number, number] {
  const K = THROW_KEYS;
  if (t <= 0) return [K[0][1], K[0][2], K[0][3]];
  let i = 0;
  while (i < K.length - 2 && t > K[i + 1][0]) i++;
  const u = clamp((t - K[i][0]) / (K[i + 1][0] - K[i][0]), 0, 1);
  const e = i === 3 ? u * u : i === 4 ? u : u * u * (3 - 2 * u); // whip through the release, ease elsewhere
  const m = (k: 1 | 2 | 3): number => K[i][k] + (K[i + 1][k] - K[i][k]) * e;
  return [m(1), m(2), m(3)];
}

/** Half-widths of a body seen from above: broad at the shoulders, thin front to back. */
const SHOULDER = 0.265,
  CHEST = 0.185;

const SUB = 4;
const LEG_TOOLS = CAPSULES.filter((c) => c.part === 'foot' || c.part === 'shin');
const LEGS = CAPSULES.filter((c) => isLeg(c.part));
const ARM_TOOLS = CAPSULES.filter((c) => c.part === 'hand' || c.part === 'forearm');
const TORSO = CAPSULES.filter((c) => c.part === 'torso');
const HEAD = CAPSULES.filter((c) => c.part === 'head');
const NO_TARGETS: LimbTarget[] = [];
const isDown = (p: Player): boolean => p.anim === Anim.Fallen;

/**
 * The world with real body-part contacts. Replaces Open Clutch XI's cylinder collisions and dice-rolled
 * tackles with swept capsule tests at 480 Hz: which part touched what, in which order, how fast.
 */
export class RefWorld extends World {
  /** How rash each team's tackling is, 0 (clean) to 1 (wild). Set by the match director. */
  readonly rashness: [number, number] = [0.2, 0.2];
  onIncident: (i: Incident) => void = () => {};
  /** Limb steering shared with the renderer, by player id. */
  readonly limbTargets: LimbTarget[][] = [];
  private cur = new Float32Array(0);
  private prev = new Float32Array(0);
  private stamp = new Int32Array(0);
  private stepNo = 0;
  private challenges: Challenge[] = [];
  private acts: Act[] = [];
  private touches: Touch[] = [];
  private recoils: Recoil[] = [];
  /** A throw-in being taken: run-up, ball back behind the head, release, follow-through. */
  private throwIn: { p: Player; t: number; kick: KickRequest | null; done: boolean } | null = null;
  /** How far each player is arching back (+) or folding forwards (−), for the renderer (radians). */
  readonly arch: number[] = [];
  /** Each player's drawn height and build, so the physics matches the body on screen. */
  readonly shape: Array<{ height: number; build: number }> = [];
  private incidentId = 1;
  private lastDt = 1 / 120;
  private ballPrev = { x: 0, y: 0, z: 0 };
  private chargeCool = 0;
  private handCool = 0;
  private hit = newHit();
  private A = new Float32Array(POSE);
  private B = new Float32Array(POSE);

  constructor(pitch: PitchConfig, rng: Rng) {
    super(pitch, rng);
  }

  override step(dt: number, commands: Parameters<World['step']>[1]): void {
    const n = this.players.length;
    if (this.stamp.length !== n) {
      this.cur = new Float32Array(n * POSE);
      this.prev = new Float32Array(n * POSE);
      this.stamp = new Int32Array(n).fill(-9);
      for (let i = 0; i < n; i++) this.limbTargets[i] = [];
    }
    this.stepNo++;
    this.lastDt = dt;
    this.chargeCool -= dt;
    this.handCool -= dt;
    this.ballPrev.x = this.ball.pos.x;
    this.ballPrev.y = this.ball.pos.y;
    this.ballPrev.z = this.ball.pos.z;
    this.prepareKicks(dt);
    this.prepareThrow(dt, commands);
    super.step(dt, commands);
    this.carryThrow();
    this.followThrough(dt);
    // Final poses for this step: limbs meet the ball and bodies where those ended up.
    for (const p of this.players) if (this.limbTargets[p.id].length) this.repose(p);
  }

  private repose(p: Player): void {
    this.poseOf(p);
    const f = this.shape[p.id];
    poseBody(p, this.cur, p.id * POSE, this.limbTargets[p.id], f?.height, f?.build);
  }

  /** Joints of a player this step, posed on demand (only players in or near a contact are ever posed). */
  poseOf(p: Player): Float32Array {
    const o = p.id * POSE;
    const at = this.stamp[p.id];
    if (at !== this.stepNo) {
      const fresh = at === this.stepNo - 1;
      if (fresh) this.prev.set(this.cur.subarray(o, o + POSE), o);
      poseBody(p, this.cur, o, this.limbTargets[p.id] ?? NO_TARGETS, this.shape[p.id]?.height, this.shape[p.id]?.build);
      if (!fresh) this.prev.set(this.cur.subarray(o, o + POSE), o);
      this.stamp[p.id] = this.stepNo;
    }
    return this.cur;
  }

  private lerpPose(p: Player, u: number, out: Float32Array): void {
    this.poseOf(p);
    const o = p.id * POSE;
    for (let i = 0; i < POSE; i++) out[i] = this.prev[o + i] + (this.cur[o + i] - this.prev[o + i]) * u;
  }

  /** Speed of a body part (m/s), from its movement over the last step. */
  private partVel(p: Player, c: Capsule): [number, number, number] {
    this.poseOf(p);
    const a = p.id * POSE + c.a * 3,
      b = p.id * POSE + c.b * 3,
      k = 0.5 / this.lastDt;
    const v = (i: number): number => (this.cur[a + i] - this.prev[a + i] + this.cur[b + i] - this.prev[b + i]) * k;
    const x = v(0),
      y = v(1),
      z = v(2);
    const s = Math.hypot(x, y, z);
    const f = s > 16 ? 16 / s : 1; // a limb never moves faster than this; guards animation cuts
    return [x * f, y * f, z * f];
  }

  // ------------------------------------------------------------------ feet on the ball

  private touchOf(p: Player): Touch | undefined {
    return this.touches.find((t) => t.p === p && t.kind !== 'release');
  }
  private beginTouch(p: Player, kind: Touch['kind'], limbs: Limb[]): Touch {
    const old = this.touches.findIndex((t) => t.p === p);
    if (old >= 0) this.endTouch(old);
    const targets = limbs.map((limb): LimbTarget => ({ limb, x: p.pos.x, y: 0.1, z: p.pos.z, w: 0 }));
    this.limbTargets[p.id].push(...targets);
    const t: Touch = { p, kind, t: 0, targets, vx: 0, vz: 0, near: Infinity, kickTime: this.lastKick?.time ?? -1 };
    this.touches.push(t);
    return t;
  }
  private endTouch(i: number): void {
    for (const T of this.touches[i].targets) this.clearTarget(this.touches[i].p, T);
    this.touches.splice(i, 1);
  }
  private letGo(t: Touch): void {
    t.kind = 'release';
    t.t = 0;
  }
  /** Air between boot and ball right now (m); negative when they press together. */
  private footGap(p: Player, limb: Limb): number {
    this.repose(p);
    const o = p.id * POSE,
      b = this.ball.pos;
    const [a, c] = limb === 'legL' ? [J.AnkleL, J.ToeL] : [J.AnkleR, J.ToeR];
    return pointSegment(b.x, b.y, b.z, this.cur, o + a * 3, o + c * 3, 0, this.hit) - BOOT - BALL.radius;
  }
  /** A last half-step towards the ball when it is just out of the foot's reach. */
  private stepIn(p: Player, reach: number, speed: number): void {
    const dx = this.ball.pos.x - p.pos.x,
      dz = this.ball.pos.z - p.pos.z,
      d = hyp(dx, dz);
    if (d <= reach || d > 1.5) return;
    const k = Math.min(d - reach, speed * this.lastDt) / d;
    p.pos.x += dx * k;
    p.pos.z += dz * k;
  }

  /**
   * Dribbling. Upstream changes the ball's direction the moment the ball is near enough; here that only
   * decides the touch. The foot then goes to the ball, and the ball moves when the boot reaches it.
   */
  protected override dribble(p: Player, cmd: PlayerCommand, dt: number): void {
    const ball = this.ball;
    const now = this.touchOf(p);
    if (now?.kind === 'dribble' && !p.activeKick) {
      now.t += dt;
      const T = now.targets[0];
      footToBall(p, T, ball.pos.x, ball.pos.y, ball.pos.z);
      T.w = clamp(now.t / 0.055, 0, 1);
      this.stepIn(p, FOOT_REACH - 0.12, 2.2);
      if (this.footGap(p, T.limb) < 0.008 || now.t > 0.2) {
        ball.vel.set(now.vx, 0, now.vz);
        p.touchTime = this.time;
        this.letGo(now);
      }
      return;
    }
    const vx = ball.vel.x,
      vy = ball.vel.y,
      vz = ball.vel.z,
      before = p.touchTime;
    super.dribble(p, cmd, dt);
    if (p.activeKick || p.touchTime === before || p.touchTime !== this.time) return;
    const t = this.beginTouch(p, 'dribble', [footFor(p, ball.pos.x, ball.pos.z)]);
    t.vx = ball.vel.x;
    t.vz = ball.vel.z;
    ball.vel.set(vx, vy, vz);
    p.touchFoot = t.targets[0].limb === 'legL' ? 1 : -1;
    p.touchTime = before; // the touch hasn't happened yet
    p.touchCooldown += 0.06;
  }

  // ------------------------------------------------------------------ back-passes

  /** Will the keeper use his hands on a team-mate's ball? `kicked` = it was deliberately kicked to him. */
  pickUp: (kicked: boolean) => boolean = () => false;
  onBackPass: (keeper: Player, passer: number, allowed: 'headed' | 'deflected' | null) => void = () => {};
  private back: { kick: number; hands: boolean } | null = null;

  /** The keeper a team-mate's ball has reached in his own area, if it isn't on its way into the goal. */
  private backPassTo(): { g: Player; passer: number; allowed: 'headed' | 'deflected' | null } | null {
    const lk = this.lastKick,
      ball = this.ball;
    if (!lk || ball.heldBy !== null || this.restrictTouchTo !== null || this.lastTouchTeam !== lk.team || this.lastTouchId === null) return null;
    const g = this.players.find((p) => p.isGK && p.team === lk.team);
    if (!g || lk.playerId === g.id || this.lastTouchId === g.id || !this.inPenaltyArea(g.pos.x, g.pos.z, g.team)) return null;
    if (hyp(ball.pos.x - g.pos.x, ball.pos.z - g.pos.z) > 3) return null;
    // Rolling into his own net: he saves it like any other ball.
    const goal = (-this.attackDir(g.team) * this.pitch.length) / 2;
    const t = (goal - ball.pos.x) / (ball.vel.x || 1e-6);
    if (lk.receiver !== g.id && t > 0 && t < 2 && Math.abs(ball.pos.z + ball.vel.z * t) < this.pitch.goalWidth / 2 + 0.3) return null;
    const allowed = this.lastTouchId !== lk.playerId || (lk.receiver !== g.id && lk.kind !== 'header') ? 'deflected' : lk.kind === 'header' ? 'headed' : null;
    return { g, passer: this.lastTouchId, allowed };
  }
  /** Decided once for each ball played back. */
  private usesHands(allowed: boolean): boolean {
    const kick = this.lastKick!.time;
    if (this.back?.kick !== kick) this.back = { kick, hands: this.pickUp(!allowed) };
    return this.back.hands;
  }
  protected override keeperSaves(): void {
    const b = this.backPassTo();
    if (b && !this.usesHands(!!b.allowed)) return; // he'll play it with his feet
    super.keeperSaves();
    if (b && this.ball.heldBy === b.g.id) this.onBackPass(b.g, b.passer, b.allowed);
  }

  /** Receiving. The ball is only under control once a foot is on it. */
  protected override takeControl(p: Player, cmd: PlayerCommand | undefined): boolean {
    const keeper = p.isGK && this.inPenaltyArea(p.pos.x, p.pos.z, p.team);
    if (keeper) {
      const b = this.backPassTo();
      if (b?.g === p && this.usesHands(!!b.allowed)) {
        this.lastTouchTeam = null; // lets the original code pick it up
        const held = super.takeControl(p, cmd);
        this.onBackPass(p, b.passer, b.allowed);
        return held;
      }
    }
    if (keeper || this.restrictTouchTo !== null) return super.takeControl(p, cmd);
    if (this.touches.some((t) => t.kind === 'trap')) return false;
    this.beginTouch(p, 'trap', [footFor(p, this.ball.pos.x, this.ball.pos.z)]);
    return false;
  }

  protected override updateControl(dt: number, commands: PlayerCommand[]): void {
    const trap = this.touches.find((t) => t.kind === 'trap');
    if (trap) {
      const p = trap.p,
        ball = this.ball;
      trap.t += dt;
      const d = hyp(ball.pos.x - p.pos.x, ball.pos.z - p.pos.z);
      const same = trap.kickTime === (this.lastKick?.time ?? -1);
      if (ball.heldBy === null && this.controllerId === null && same && p.noControl <= 0 && !p.locked && this.canTouch(p) && ball.pos.y < 0.9 && d < 1.6) {
        const T = trap.targets[0];
        // Meet the ball where it will be in a moment, not where it was.
        const lead = 0.02;
        footToBall(p, T, ball.pos.x + ball.vel.x * lead, Math.min(0.55, ball.pos.y), ball.pos.z + ball.vel.z * lead);
        T.w = clamp(trap.t / 0.04, 0, 1);
        this.stepIn(p, FOOT_REACH - 0.14, 4.5);
        const gap = this.footGap(p, T.limb);
        const leaving = gap > trap.near + 0.004;
        trap.near = Math.min(trap.near, gap);
        if (gap < 0.02 || (leaving && trap.near < 0.16) || trap.t > 0.4) {
          this.letGo(trap);
          super.takeControl(p, commands[p.id]);
        }
        return;
      }
      this.letGo(trap);
    }
    super.updateControl(dt, commands);
  }

  /** Before the step: the kicking foot (or the head) goes to the ball, and the kick waits for it. */
  private prepareKicks(dt: number): void {
    const ball = this.ball;
    for (const p of this.players) {
      const k = p.activeKick;
      if (!k || p.kickDone || ball.heldBy !== null) continue;
      const left = p.kickContactAt - p.animTime;
      const late = p.animTime - 0.24;
      if (k.kind === 'header') {
        this.stepIn(p, 0.12, 5);
        const top = this.shape[p.id]?.height ?? 1;
        const want = clamp(ball.pos.y - 1.79 * top, 0, 0.75);
        if (p.y < want) p.vy = Math.max(p.vy, Math.min(4.2, (want - p.y) / Math.max(0.05, left + 0.05)));
        this.repose(p);
        const o = p.id * POSE + J.Head * 3;
        const gap = pointSegment(ball.pos.x, ball.pos.y, ball.pos.z, this.cur, o, o, 0.1, this.hit) - 0.115 - BALL.radius;
        if (left <= dt && gap > 0.03 && late < 0) p.kickContactAt += dt;
        continue;
      }
      let t = this.touchOf(p);
      if (t?.kind !== 'kick') t = this.beginTouch(p, 'kick', [p.kickFoot > 0 ? 'legL' : 'legR']);
      const T = t.targets[0];
      footToBall(p, T, ball.pos.x + ball.vel.x * dt, ball.pos.y, ball.pos.z + ball.vel.z * dt);
      T.w = clamp(1 - (left - 0.01) / 0.06, 0, 1);
      this.stepIn(p, FOOT_REACH - 0.16, 4);
      if (left <= dt && late < 0 && this.footGap(p, T.limb) > 0.02) p.kickContactAt += dt;
    }
  }

  /** The thrower doesn't let go the moment he decides to: he steps up, takes the ball back, and throws. */
  private prepareThrow(dt: number, commands: PlayerCommand[]): void {
    const th = this.throwIn;
    const held = this.ball.heldBy !== null && this.holdStyle === 'throw' ? this.players[this.ball.heldBy] : null;
    if (th) {
      th.t += dt;
      const p = th.p;
      if (th.done) {
        if (th.t > THROW.end) {
          this.arch[p.id] = 0;
          this.throwIn = null;
        }
      } else if (held !== p) {
        this.arch[p.id] = 0;
        this.throwIn = null;
      } else {
        const cmd = commands[p.id];
        cmd.kick = null;
        // Two or three steps to the line, then both feet stay down.
        const line = Math.sign(p.pos.z) * (this.pitch.width / 2 + 0.12);
        const left = Math.abs(p.pos.z - line);
        const pace = th.t < THROW.plant && left > 0.05 ? Math.min(2.6, left * 5) : 0;
        p.vel.set(0, -Math.sign(p.pos.z) * pace);
        if (th.t >= THROW.release && th.kick) {
          const k = th.kick,
            r = k.receiver === undefined ? null : this.players[k.receiver];
          if (r && k.target) {
            k.target = { x: r.pos.x + r.vel.x * 0.35, z: r.pos.z + r.vel.z * 0.35 };
            k.dir = { x: k.target.x - this.ball.pos.x, z: k.target.z - this.ball.pos.z };
          }
          cmd.kick = k;
          th.done = true;
        }
      }
      return;
    }
    if (held && commands[held.id].kick) {
      this.throwIn = { p: held, t: 0, kick: commands[held.id].kick ?? null, done: false };
      commands[held.id].kick = null;
    }
  }

  /** Where the ball is in the thrower's hands. */
  private carryThrow(): void {
    const ball = this.ball,
      th = this.throwIn;
    const p = ball.heldBy !== null && this.holdStyle === 'throw' ? this.players[ball.heldBy] : th?.p;
    if (!p || (!th && ball.heldBy === null)) return;
    const h = this.shape[p.id]?.height ?? 1;
    const [fwd, up, arch] = throwPath(th ? th.t : -1);
    this.arch[p.id] = arch;
    const fx = Math.cos(p.facing),
      fz = Math.sin(p.facing);
    const x = p.pos.x + fx * fwd,
      y = p.y + up * h,
      z = p.pos.z + fz * fwd;
    if (ball.heldBy === p.id) ball.pos.set(x, y, z);
    if (!th?.done) return;
    // The original's one-handed throwing clip would fight the two-handed follow-through.
    if (p.anim === Anim.Throw) p.setAnim(Anim.Locomotion, 0);
    let t = this.touches.find((k) => k.p === p && k.kind === 'follow');
    if (!t) t = this.beginTouch(p, 'follow', ['armL', 'armR']);
    for (const T of t.targets) {
      const s = T.limb === 'armL' ? 0.15 : -0.15;
      T.x = x + fz * s;
      T.y = y;
      T.z = z - fx * s;
      T.w = clamp((THROW.end - th.t) / 0.15, 0, 1);
    }
    if (th.t > THROW.end - 0.01) this.letGo(t);
  }

  /** After the step: feet come away, hands stay on a held ball, struck legs give. */
  private followThrough(dt: number): void {
    const ball = this.ball;
    const holder = ball.heldBy === null ? null : this.players[ball.heldBy];
    if (holder && this.touchOf(holder)?.kind !== 'hands') this.beginTouch(holder, 'hands', ['armL', 'armR']);
    for (let i = this.touches.length - 1; i >= 0; i--) {
      const t = this.touches[i];
      if (t.kind === 'kick' && !t.p.activeKick) this.letGo(t);
      if (t.kind === 'dribble' && this.controllerId !== t.p.id) this.letGo(t);
      if (t.kind === 'hands') {
        if (t.p !== holder) this.letGo(t);
        else {
          t.t += dt;
          for (const T of t.targets) {
            const s = T.limb === 'armL' ? 1 : -1;
            T.x = ball.pos.x + Math.sin(t.p.facing) * 0.13 * s - Math.cos(t.p.facing) * 0.09;
            T.z = ball.pos.z - Math.cos(t.p.facing) * 0.13 * s - Math.sin(t.p.facing) * 0.09;
            T.y = ball.pos.y - 0.05;
            T.w = clamp(t.t / 0.12, 0, 1);
          }
        }
      }
      if (t.kind !== 'release') continue;
      t.t += dt;
      for (const T of t.targets) T.w = Math.min(T.w, clamp(1 - (t.t - 0.02) / 0.09, 0, 1));
      if (t.t > 0.12) this.endTouch(i);
    }
    for (let i = this.recoils.length - 1; i >= 0; i--) {
      const r = this.recoils[i];
      r.t += dt;
      const give = 1 - (1 - clamp(r.t / 0.13, 0, 1)) ** 2;
      r.target.x = r.p.pos.x + r.x + r.dx * give;
      r.target.y = r.y + 0.05 * give;
      r.target.z = r.p.pos.z + r.z + r.dz * give;
      r.target.w = clamp((0.34 - r.t) / 0.14, 0, 1);
      if (r.t > 0.34) {
        this.clearTarget(r.p, r.target);
        this.recoils.splice(i, 1);
      }
    }
  }

  // ------------------------------------------------------------------ tackles

  protected override resolveTackles(): void {
    for (const t of this.players) {
      if ((t.anim === Anim.Tackle || t.anim === Anim.Slide) && !t.tackleHit && t.animTime < 0.02 && !this.challenges.some((c) => c.tackler === t))
        this.begin(t);
    }
    for (let i = this.challenges.length - 1; i >= 0; i--) {
      if (this.advance(this.challenges[i])) {
        const c = this.challenges[i];
        if (!c) break; // the whistle went in the middle of it
        this.clearTarget(c.tackler, c.target);
        this.challenges.splice(i, 1);
      }
    }
    this.runActs();
  }

  private begin(t: Player): void {
    const slide = t.anim === Anim.Slide;
    const ctrl = this.controller;
    let victim = ctrl && ctrl.team !== t.team ? ctrl : null;
    if (!victim) {
      let bd = 2.2;
      for (const o of this.players) {
        if (o.team === t.team || o.sentOff) continue;
        const d = hyp(o.pos.x - t.pos.x, o.pos.z - t.pos.z);
        if (d < bd) {
          bd = d;
          victim = o;
        }
      }
    }
    const fx = Math.cos(t.facing),
      fz = Math.sin(t.facing);
    const rash = this.rashness[t.team];
    let won = true;
    if (victim && victim === ctrl) {
      const e = this.exposure(victim);
      const front = Math.max(0, -(Math.cos(victim.facing) * fx + Math.sin(victim.facing) * fz));
      let chance = slide ? 0.62 + 0.3 * e : 0.24 + 0.56 * e + 0.15 * front - Math.min(0.2, victim.speed * 0.022);
      if (this.isShielded(victim, t)) chance -= 0.3;
      if (victim.evade > 0) chance -= 0.45;
      won = this.rng.next() < clamp(chance - rash * 0.14, 0.05, 0.95);
    }
    // Rash tacklers follow through on the man, or never get near the ball at all.
    let aim: Challenge['aim'] = won ? 'ball' : victim && this.rng.next() < 0.22 + 0.75 * rash ? 'man' : 'short';
    let follow = won && this.rng.next() < 0.1 + rash * 0.6;
    if (rash > 0.3 && victim && victim === ctrl) {
      // A committed challenge always arrives. A third reach the ball first, and what follows is the dilemma.
      const r = this.rng.next();
      if (r < 0.38) {
        aim = 'ball';
        follow = true;
      } else if (r < 0.85) aim = 'man';
    }
    const bx = this.ball.pos.x - t.pos.x,
      bz = this.ball.pos.z - t.pos.z;
    // Lunge: enough push for the foot to actually get there.
    if (!slide) {
      const goal = aim === 'man' && victim ? hyp(victim.pos.x - t.pos.x, victim.pos.z - t.pos.z) - 0.2 : hyp(bx, bz);
      const v = clamp((goal - 0.45) * 9, 0, 6.5) * (aim === 'short' ? 0.35 : 1);
      t.vel.x = t.vel.x * 0.4 + fx * v;
      t.vel.z = t.vel.z * 0.4 + fz * v;
    }
    const limb: Limb = bx * fz - bz * fx > 0 && !slide ? 'legL' : 'legR'; // +x of the body is its left
    const target: LimbTarget = { limb, x: 0, y: 0, z: 0, w: 0 };
    (this.limbTargets[t.id] ??= []).push(target);
    const g = victim ? this.chance(victim) : { promising: false, clear: false };
    this.challenges.push({
      tackler: t,
      victim,
      slide,
      t: 0,
      aim,
      limb,
      height: 0.07 + rash * this.rng.next() * 0.5,
      follow,
      offset: this.rng.gaussian() * 0.05,
      target,
      victimHadBall: victim !== null && victim === ctrl,
      promising: g.promising,
      clearChance: g.clear,
      ballT: -1,
      manT: -1,
      hit: null,
      part: 'shin',
      tool: 'foot',
      impact: 0,
      x: 0,
      y: 0,
      z: 0,
      behind: 0,
      fell: false,
      joint: 0,
      nx: 0,
      nz: 0,
      gap: 0,
    });
  }

  /** One step of a tackle. Returns true when it is over. */
  private advance(c: Challenge): boolean {
    const t = c.tackler;
    c.t += this.lastDt;
    const end = c.slide ? 0.7 : 0.4;
    const acting = t.anim === (c.slide ? Anim.Slide : Anim.Tackle);
    // Steer the striking foot. It follows the ball (or the man) until contact, as a real tackler's does.
    const fx = Math.cos(t.facing),
      fz = Math.sin(t.facing);
    const T = c.target;
    if (c.manT >= 0 && c.hit) {
      // The boot stays against the leg it hit while the leg gives way.
      const P = this.poseOf(c.hit);
      const j = c.hit.id * POSE + c.joint * 3;
      T.x = P[j] - c.nx * (c.gap + 0.02) - fx * 0.05;
      T.y = Math.max(0.09, P[j + 1]);
      T.z = P[j + 2] - c.nz * (c.gap + 0.02) - fz * 0.05;
    } else {
      const onBall = c.aim === 'ball' && c.ballT < 0;
      const onMan = c.aim === 'man' || (c.follow && c.ballT >= 0);
      if (onBall) {
        T.x = this.ball.pos.x - fx * 0.13 - fz * c.offset;
        T.z = this.ball.pos.z - fz * 0.13 + fx * c.offset;
        T.y = 0.12;
      } else if (onMan && c.victim) {
        const P = this.poseOf(c.victim),
          o = c.victim.id * POSE;
        const nearer = (a: number, b: number): number =>
          hyp(P[o + a * 3] - t.pos.x, P[o + a * 3 + 2] - t.pos.z) < hyp(P[o + b * 3] - t.pos.x, P[o + b * 3 + 2] - t.pos.z) ? a : b;
        const j = o + (c.height > 0.36 ? nearer(J.KneeL, J.KneeR) : nearer(J.AnkleL, J.AnkleR)) * 3;
        T.x = P[j];
        T.z = P[j + 2];
        T.y = Math.max(0.08, Math.min(0.55, c.height));
      } else if (c.aim === 'short') {
        T.x = t.pos.x + fx * 0.5;
        T.z = t.pos.z + fz * 0.5;
        T.y = 0.12;
      }
    }
    T.w = acting ? clamp(c.t / (c.slide ? 0.14 : 0.1), 0, 1) * clamp((end + 0.06 - c.t) / 0.08, 0, 1) : 0;
    if (acting && c.t > 0.03) this.sweep(c);
    if (c.manT >= 0 && (this.time - c.manT > 0.16 || c.t >= end)) {
      this.report(c);
      return true;
    }
    if (!acting || c.t >= end) {
      if (c.ballT < 0) {
        t.tackleHit = true;
        t.lockTime += c.slide ? 0.2 : 0.25;
        if (c.victimHadBall && c.victim) c.victim.burst = Math.max(c.victim.burst, 0.35);
        this.events.emit('tackle', { tacklerId: t.id, victimId: c.victim?.id ?? null, won: false, slide: c.slide });
      }
      return true;
    }
    return false;
  }

  /** Continuous test of the tackling leg against the ball and every nearby opponent's legs. */
  private sweep(c: Challenge): void {
    const t = c.tackler;
    const h = this.hit;
    const near: Player[] = [];
    for (const o of this.players) {
      if (o.team === t.team || o.sentOff || o.anim === Anim.Fallen || o.anim === Anim.Dive) continue;
      if (hyp(o.pos.x - t.pos.x, o.pos.z - t.pos.z) < 1.9 && c.manT < 0) near.push(o);
    }
    const ball = this.ball;
    const ballOk = c.ballT < 0 && ball.heldBy === null && this.canTouch(t) && c.aim !== 'short';
    if (!near.length && !ballOk) return;
    const tools = c.slide ? LEG_TOOLS : LEG_TOOLS.filter((k) => (k.side === 'l') === (c.limb === 'legL'));
    for (let s = 1; s <= SUB; s++) {
      const u = s / SUB;
      const now = this.time - this.lastDt * (1 - u);
      this.lerpPose(t, u, this.A);
      if (ballOk && c.ballT < 0) {
        const bx = this.ballPrev.x + (ball.pos.x - this.ballPrev.x) * u,
          by = this.ballPrev.y + (ball.pos.y - this.ballPrev.y) * u,
          bz = this.ballPrev.z + (ball.pos.z - this.ballPrev.z) * u;
        for (const k of tools) {
          if (pointSegment(bx, by, bz, this.A, k.a * 3, k.b * 3, 0, h) < k.r + BALL.radius) {
            c.ballT = now;
            this.playBall(c);
            break;
          }
        }
      }
      for (const o of near) {
        if (c.manT >= 0) break;
        this.lerpPose(o, u, this.B);
        for (const k of tools) {
          for (const q of LEGS) {
            if (segmentSegment(this.A, k.a * 3, k.b * 3, 0, this.B, q.a * 3, q.b * 3, 0, h) >= k.r + q.r) continue;
            this.strike(c, o, k, q, now);
            break;
          }
          if (c.manT >= 0) break;
        }
      }
    }
  }

  private playBall(c: Challenge): void {
    const t = c.tackler,
      ball = this.ball;
    const fx = Math.cos(t.facing),
      fz = Math.sin(t.facing);
    const victim = this.controller && this.controller.team !== t.team ? this.controller : null;
    if (victim) {
      victim.noControl = 0.5;
      if (victim.anim === Anim.Locomotion && c.manT < 0) victim.setAnim(Anim.Stumble, 0.3);
    }
    this.controllerId = null;
    t.tackleHit = true;
    this.events.emit('tackle', { tacklerId: t.id, victimId: victim?.id ?? null, won: true, slide: c.slide });
    if (!c.slide && this.rng.next() < 0.45) {
      ball.vel.set(t.vel.x * 0.4 + fx * 1.2, 0, t.vel.z * 0.4 + fz * 1.2);
      t.noControl = 0;
      this.takeControlAfterTackle(t);
    } else {
      const sp = c.slide ? Math.max(5.5, t.speed * 0.95) : 4.4;
      const side = clamp(this.rng.gaussian() * 0.55, -1.1, 1.1);
      ball.vel.set((fx - fz * side) * sp, c.slide ? 0.9 : 0.3, (fz + fx * side) * sp);
      // Near a line, the safe option is to put it out.
      const W2 = this.pitch.width / 2,
        L2 = this.pitch.length / 2;
      const own = -this.attackDir(t.team);
      if (W2 - Math.abs(ball.pos.z) < 15 && this.rng.chance(0.65)) ball.vel.set(fx * 2.5, 0.8, Math.sign(ball.pos.z) * 10);
      else if (L2 - ball.pos.x * own < 15 && this.rng.chance(0.6)) ball.vel.set(own * 10, 0.8, Math.sign(ball.pos.z || 1) * 4);
      t.noControl = c.slide ? 0.25 : 0.08;
      this.markTouch(t);
    }
  }

  private strike(c: Challenge, o: Player, tool: Capsule, part: Capsule, now: number): void {
    const t = c.tackler,
      h = this.hit;
    const a = this.partVel(t, tool),
      b = this.partVel(o, part);
    // Closing speed along the contact normal counts fully, scraping past counts a third.
    const rx = a[0] - b[0],
      ry = a[1] - b[1],
      rz = a[2] - b[2];
    const limb = Math.max(0, rx * h.nx + ry * h.ny + rz * h.nz);
    // The weight of the challenge is the whole body arriving; the swing of the leg adds to it.
    const bx = t.vel.x - o.vel.x,
      bz = t.vel.z - o.vel.z;
    const body = Math.max(0, bx * h.nx + bz * h.nz) * 0.6 + hyp(bx, bz) * 0.4;
    const impact = Math.min(12, body * 0.85 + limb * 0.22) * (c.ballT >= 0 ? 0.8 : 1);
    c.manT = now;
    c.hit = o;
    c.part = part.part;
    c.tool = tool.part;
    c.impact = impact;
    c.x = h.x;
    c.y = h.y;
    c.z = h.z;
    const n = hyp(h.nx, h.nz) || 1;
    c.nx = h.nx / n;
    c.nz = h.nz / n;
    c.gap = tool.r + part.r;
    c.joint = part.part === 'thigh' ? part.b : part.part === 'shin' && h.y > 0.32 ? part.a : part.part === 'foot' ? part.a : part.b;
    this.knock(o, part.side === 'l' ? 'legL' : 'legR', c.nx, c.nz, impact);
    c.behind = Math.cos(o.facing) * Math.cos(t.facing) + Math.sin(o.facing) * Math.sin(t.facing);
    this.bringDown(o, impact, c.slide ? 3.4 : 4.6);
    c.fell = o.anim === Anim.Fallen;
    t.tackleHit = true;
  }

  /** A struck leg is knocked away in the direction it was hit. */
  private knock(p: Player, limb: Limb, nx: number, nz: number, impact: number): void {
    const P = this.poseOf(p),
      o = p.id * POSE + (limb === 'legL' ? J.AnkleL : J.AnkleR) * 3;
    const target: LimbTarget = { limb, x: P[o], y: P[o + 1], z: P[o + 2], w: 1 };
    const push = clamp(impact * 0.045, 0.08, 0.32);
    this.limbTargets[p.id].push(target);
    this.recoils.push({ p, target, t: 0, x: P[o] - p.pos.x, y: Math.max(0.1, P[o + 1]), z: P[o + 2] - p.pos.z, dx: nx * push, dz: nz * push });
  }

  /** The victim's reaction follows the impact: stagger, or go down. */
  private bringDown(o: Player, impact: number, threshold: number): void {
    if (o.anim === Anim.Fallen) return;
    if (impact > threshold) {
      o.setAnim(Anim.Fallen, 1.45);
      o.vel.scale(0.35);
      o.noControl = 1.1;
      if (this.controllerId === o.id) this.controllerId = null;
    } else if (impact > 1.6 && o.anim === Anim.Locomotion) {
      o.setAnim(Anim.Stumble, 0.4);
      o.noControl = Math.max(o.noControl, 0.3);
      if (this.controllerId === o.id && impact > 2.6) this.controllerId = null;
    }
  }

  private report(c: Challenge): void {
    if (!c.hit || c.impact < 1.2) return;
    this.emitIncident({
      t: c.manT,
      kind: c.slide ? 'slide' : 'tackle',
      offender: c.tackler.id,
      victim: c.hit.id,
      x: c.x,
      y: c.y,
      z: c.z,
      touchedBall: c.ballT >= 0,
      ballFirst: c.ballT >= 0 && c.ballT <= c.manT,
      gapMs: c.ballT >= 0 ? Math.round(Math.abs(c.ballT - c.manT) * 1000) : 0,
      part: c.part,
      tool: c.tool,
      impact: c.impact,
      behind: c.behind,
      victimHadBall: c.victimHadBall && c.hit === c.victim,
      victimFell: c.fell,
      promising: c.promising && c.hit === c.victim,
      clearChance: c.clearChance && c.hit === c.victim,
    });
  }

  private emitIncident(i: Omit<Incident, 'id' | 'inBox' | 'armOut' | 'kickDistance'> & Partial<Incident>): void {
    const off = this.players[i.offender];
    this.onIncident({ armOut: 0, kickDistance: 99, ...i, id: this.incidentId++, inBox: this.inPenaltyArea(i.x, i.z, off.team) });
  }

  /** How good an attack this player is leading (Law 12: promising attack, obvious goal-scoring opportunity). */
  chance(p: Player): { promising: boolean; clear: boolean } {
    if (this.possessionTeam !== p.team) return { promising: false, clear: false };
    const dir = this.attackDir(p.team);
    const goalX = (dir * this.pitch.length) / 2;
    const dist = hyp(goalX - p.pos.x, p.pos.z);
    const moving = p.vel.x * dir > 1.5;
    let ahead = 0;
    for (const o of this.players) if (o.team !== p.team && !o.isGK && !o.sentOff && (o.pos.x - p.pos.x) * dir > 0.4 && Math.abs(o.pos.z) < 24) ahead++;
    return { promising: moving && dist < 48 && ahead <= 2, clear: moving && dist < 28 && ahead === 0 && Math.abs(p.pos.z) < 15 };
  }

  // ------------------------------------------------------------------ arms: pushes, pulls, elbows, handballs

  /** Start a deliberate act. Whether it lands is decided by the same contact tests as everything else. */
  startAct(kind: Act['kind'], p: Player, victim: Player | null, force: number, dur = 0.55): boolean {
    if (this.acts.some((a) => a.p === p) || p.locked) return false;
    // One arm acts: the one on the ball's (or the victim's) side of the body.
    const at = kind === 'arm' || !victim ? this.ball.pos : victim.pos;
    const left = (at.x - p.pos.x) * Math.sin(p.facing) - (at.z - p.pos.z) * Math.cos(p.facing) > 0;
    const limbs: Limb[] = kind === 'barge' ? [] : kind === 'push' ? ['armL', 'armR'] : [left ? 'armL' : 'armR'];
    const targets = limbs.map((limb) => ({ limb, x: 0, y: 1.2, z: 0, w: 0 }));
    (this.limbTargets[p.id] ??= []).push(...targets);
    this.acts.push({ kind, p, victim, t: 0, dur, force, targets, done: false });
    return true;
  }

  /** Is this player throwing an arm out at the ball? */
  reaching(id: number): boolean {
    return this.acts.some((a) => a.kind === 'arm' && a.p.id === id);
  }

  private runActs(): void {
    for (let i = this.acts.length - 1; i >= 0; i--) {
      const a = this.acts[i];
      a.t += this.lastDt;
      const w = clamp(a.t / 0.12, 0, 1) * clamp((a.dur - a.t) / 0.12, 0, 1);
      for (const T of a.targets) {
        T.w = w;
        const left = T.limb === 'armL' ? 1 : -1;
        if (a.kind === 'arm') {
          // Out to where the ball is about to pass, at arm's length: the body makes itself bigger.
          const b = this.ball,
            v = b.vel;
          const dx = b.pos.x - a.p.pos.x,
            dz = b.pos.z - a.p.pos.z;
          const eta = clamp(-(dx * v.x + dz * v.z) / Math.max(1, v.x * v.x + v.z * v.z), 0, 0.4);
          const px = dx + v.x * eta,
            pz = dz + v.z * eta;
          const k = clamp(hyp(px, pz), 0.5, 0.68) / (hyp(px, pz) || 1);
          T.x = a.p.pos.x + px * k;
          T.z = a.p.pos.z + pz * k;
          T.y = clamp(b.pos.y + v.y * eta - 4.9 * eta * eta, 0.7, 2.1);
        } else if (a.victim) {
          const P = this.poseOf(a.victim),
            o = a.victim.id * POSE;
          const j = o + (a.kind === 'elbow' ? J.Head : J.Neck) * 3;
          const sx = Math.sin(a.p.facing) * 0.12 * left,
            sz = -Math.cos(a.p.facing) * 0.12 * left;
          // Palms on the surface of the body, on the near side.
          const nx = a.p.pos.x - P[j],
            nz = a.p.pos.z - P[j + 2],
            nd = hyp(nx, nz) || 1,
            skin = a.kind === 'elbow' ? 0.13 : 0.19;
          T.x = P[j] + sx + (nx / nd) * skin;
          T.z = P[j + 2] + sz + (nz / nd) * skin;
          T.y = P[j + 1] + (a.kind === 'elbow' ? 0.08 : a.kind === 'hold' ? -0.35 : -0.18);
        }
      }
      if (a.kind === 'barge' && a.victim && !a.done) {
        // Close the last metre and lean in with the shoulder; the collision itself decides the rest.
        const v = a.victim;
        const dx = v.pos.x + v.vel.x * 0.06 - a.p.pos.x,
          dz = v.pos.z + v.vel.z * 0.06 - a.p.pos.z,
          d = hyp(dx, dz) || 1;
        a.p.vel.set(v.vel.x + (dx / d) * a.force, v.vel.z + (dz / d) * a.force);
      }
      if (a.kind === 'hold' && a.victim && !a.done && !isDown(a.p)) {
        // Keep pace, close enough to get a hand on the shirt.
        const v = a.victim;
        const dx = v.pos.x - a.p.pos.x,
          dz = v.pos.z - a.p.pos.z,
          d = hyp(dx, dz) || 1,
          pull = clamp((d - 0.6) * 6, -1, 3);
        a.p.vel.set(v.vel.x + (dx / d) * pull, v.vel.z + (dz / d) * pull);
      }
      if (!a.done && a.victim && a.kind !== 'arm' && a.kind !== 'barge') this.testAct(a);
      if (a.t >= a.dur || a.p.sentOff) {
        for (const T of a.targets) this.clearTarget(a.p, T);
        this.acts.splice(i, 1);
      }
    }
  }

  private testAct(a: Act): void {
    const v = a.victim!;
    if (v.anim === Anim.Fallen) return;
    this.lerpPose(a.p, 1, this.A);
    this.lerpPose(v, 1, this.B);
    const h = this.hit;
    for (const T of a.targets) {
      const side = T.limb === 'armL' ? 'l' : 'r';
      for (const k of ARM_TOOLS) {
        if (k.side !== side) continue;
        for (const q of a.kind === 'elbow' ? HEAD : TORSO) {
          if (segmentSegment(this.A, k.a * 3, k.b * 3, 0, this.B, q.a * 3, q.b * 3, q.dy ?? 0, h) >= k.r + q.r + 0.02) continue;
          a.done = true;
          const behind = Math.cos(v.facing) * Math.cos(a.p.facing) + Math.sin(v.facing) * Math.sin(a.p.facing);
          const g = this.chance(v);
          const had = this.controllerId === v.id;
          if (a.kind === 'push') {
            v.vel.x += Math.cos(a.p.facing) * a.force * 0.35;
            v.vel.z += Math.sin(a.p.facing) * a.force * 0.35;
          } else v.vel.scale(0.45);
          this.bringDown(v, a.force, a.kind === 'elbow' ? 4 : 5);
          this.emitIncident({
            t: this.time,
            kind: a.kind as IncidentKind,
            offender: a.p.id,
            victim: v.id,
            x: h.x,
            y: h.y,
            z: h.z,
            touchedBall: false,
            ballFirst: false,
            gapMs: 0,
            part: q.part,
            tool: k.part,
            impact: a.force,
            behind,
            victimHadBall: had,
            victimFell: isDown(v),
            promising: had && g.promising,
            clearChance: had && g.clear,
          });
          return;
        }
      }
    }
  }

  /** A player goes down with nobody touching him. */
  dive(p: Player, blame: Player): void {
    p.setAnim(Anim.Fallen, 1.45);
    p.vel.scale(0.5);
    p.noControl = 1.1;
    if (this.controllerId === p.id) this.controllerId = null;
    this.emitIncident({
      t: this.time,
      kind: 'dive',
      offender: p.id,
      victim: blame.id,
      x: p.pos.x,
      y: 0.3,
      z: p.pos.z,
      touchedBall: false,
      ballFirst: false,
      gapMs: 0,
      part: 'shin',
      tool: 'foot',
      impact: 0,
      behind: 0,
      victimHadBall: true,
      victimFell: true,
      promising: false,
      clearChance: false,
    });
  }

  private clearTarget(p: Player, T: LimbTarget): void {
    const l = this.limbTargets[p.id];
    const i = l.indexOf(T);
    if (i >= 0) l.splice(i, 1);
  }

  /** Drop everything in progress (a stoppage or restart). */
  resetContacts(): void {
    for (const c of this.challenges) this.clearTarget(c.tackler, c.target);
    for (const a of this.acts) for (const T of a.targets) this.clearTarget(a.p, T);
    for (let i = this.touches.length - 1; i >= 0; i--) this.endTouch(i);
    for (const r of this.recoils) this.clearTarget(r.p, r.target);
    if (this.throwIn) this.arch[this.throwIn.p.id] = 0;
    this.throwIn = null;
    this.challenges.length = this.acts.length = this.recoils.length = 0;
  }

  // ------------------------------------------------------------------ ball against bodies

  protected override ballBodyCollisions(): void {
    const ball = this.ball;
    if (ball.heldBy !== null) return;
    const lk = this.lastKick;
    const h = this.hit;
    const mx = ball.pos.x - this.ballPrev.x,
      my = ball.pos.y - this.ballPrev.y,
      mz = ball.pos.z - this.ballPrev.z;
    if (mx * mx + mz * mz > 4) return; // the ball was placed, not played
    for (const p of this.players) {
      if (p.id === this.controllerId || p.sentOff) continue;
      if (this.restrictTouchTo !== null && !this.canTouch(p)) continue;
      if (lk && lk.playerId === p.id && this.time - lk.time < 0.3) continue;
      if (hyp(ball.pos.x - p.pos.x, ball.pos.z - p.pos.z) > (p.anim === Anim.Slide || p.anim === Anim.Fallen ? 1.5 : 1.1)) continue;
      if (this.challenges.some((c) => c.tackler === p)) continue; // the tackle sweep owns this contact
      let hit: Capsule | null = null;
      let u = 0;
      for (let s = 1; s <= SUB && !hit; s++) {
        u = s / SUB;
        this.lerpPose(p, u, this.A);
        let best = 0;
        for (const k of CAPSULES) {
          // A player bringing a team-mate's ball down keeps his arms out of it.
          if (isArm(k.part) && lk && lk.team === p.team) continue;
          const gap =
            pointSegment(this.ballPrev.x + mx * u, this.ballPrev.y + my * u, this.ballPrev.z + mz * u, this.A, k.a * 3, k.b * 3, k.dy ?? 0, h) -
            k.r -
            BALL.radius;
          if (gap < best) {
            best = gap;
            hit = k;
          }
        }
      }
      if (!hit) continue;
      pointSegment(this.ballPrev.x + mx * u, this.ballPrev.y + my * u, this.ballPrev.z + mz * u, this.A, hit.a * 3, hit.b * 3, hit.dy ?? 0, h);
      const v = this.partVel(p, hit);
      const rvx = ball.vel.x - v[0],
        rvy = ball.vel.y - v[1],
        rvz = ball.vel.z - v[2];
      const rel = Math.hypot(rvx, rvy, rvz);
      const vn = rvx * h.nx + rvy * h.ny + rvz * h.nz;
      const reach = hit.r + BALL.radius + 0.002;
      ball.pos.set(h.x + h.nx * reach, Math.max(BALL.radius, h.y + h.ny * reach), h.z + h.nz * reach);
      if (vn >= 0) continue;
      const incoming = Math.hypot(ball.vel.x, ball.vel.y, ball.vel.z);
      const bounce = isArm(hit.part) ? 0.25 : hit.part === 'head' ? 0.55 : hit.part === 'torso' ? 0.2 : 0.38;
      const soft = isArm(hit.part) ? 0.75 : 1; // an arm gives way, so it takes less out of the ball
      ball.vel.x -= (1 + bounce) * vn * h.nx * soft;
      ball.vel.y -= (1 + bounce) * vn * h.ny * soft;
      ball.vel.z -= (1 + bounce) * vn * h.nz * soft;
      ball.vel.scale(0.92);
      ball.spin.scale(0.4);
      if (rel > 1.5) this.markTouch(p);
      if (rel > 6) this.events.emit('deflect', { playerId: p.id, speed: rel });
      if (isArm(hit.part) && rel > 4 && this.handCool <= 0) this.handball(p, hit, incoming);
      return;
    }
  }

  private handball(p: Player, part: Capsule, speed: number): void {
    if (p.isGK && this.inPenaltyArea(p.pos.x, p.pos.z, p.team)) return;
    this.handCool = 1.5;
    const o = p.id * POSE,
      P = this.cur;
    const hand = o + (part.side === 'l' ? J.HandL : J.HandR) * 3;
    const lateral = hyp(P[hand] - p.pos.x, P[hand + 2] - p.pos.z);
    const raised = Math.max(0, P[hand + 1] - (P[o + J.ShoulderL * 3 + 1] + 0.05));
    const armOut = clamp((lateral - 0.36) / 0.34 + raised * 1.5, 0, 1);
    const lk = this.lastKick;
    const kickDistance = lk ? hyp(lk.fromX - p.pos.x, lk.fromZ - p.pos.z) : 99;
    const goalX = (-this.attackDir(p.team) * this.pitch.length) / 2;
    const denied = !!lk && lk.kind === 'shot' && lk.onTarget && lk.team !== p.team && Math.abs(goalX - p.pos.x) < 9;
    let victim = lk && lk.team !== p.team ? lk.playerId : -1;
    if (victim < 0) {
      let bd = Infinity;
      for (const q of this.players) {
        const d = hyp(q.pos.x - p.pos.x, q.pos.z - p.pos.z);
        if (q.team !== p.team && !q.sentOff && d < bd) {
          bd = d;
          victim = q.id;
        }
      }
    }
    this.emitIncident({
      t: this.time,
      kind: 'handball',
      offender: p.id,
      victim,
      x: P[hand],
      y: P[hand + 1],
      z: P[hand + 2],
      touchedBall: true,
      ballFirst: false,
      gapMs: 0,
      part: part.part,
      tool: part.part,
      impact: speed,
      behind: 0,
      victimHadBall: false,
      victimFell: false,
      promising: false,
      clearChance: denied,
      armOut,
      kickDistance,
    });
  }

  // ------------------------------------------------------------------ bodies

  /** How far a body reaches from its centre in a direction (seen from above). */
  private girth(p: Player, x: number, z: number): number {
    const f = x * Math.cos(p.facing) + z * Math.sin(p.facing);
    const side = 1 - Math.min(1, f * f);
    return Math.sqrt((1 - side) * CHEST * CHEST + side * SHOULDER * SHOULDER) * (this.shape[p.id]?.build ?? 1);
  }

  /** Bodies are ovals that really meet, shoulder to shoulder or chest to back, instead of wide cylinders. */
  protected override resolvePlayerCollisions(): void {
    const ps = this.players;
    for (let i = 0; i < ps.length; i++) {
      const a = ps[i];
      if (a.sentOff || a.anim === Anim.Fallen) continue;
      for (let j = i + 1; j < ps.length; j++) {
        const b = ps[j];
        const dx = b.pos.x - a.pos.x,
          dz = b.pos.z - a.pos.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > 0.36 || d2 < 1e-8 || b.sentOff || b.anim === Anim.Fallen) continue;
        // A sliding body is on the ground: its legs meet the other player's legs, which the tackle handles.
        if ((a.anim === Anim.Slide) !== (b.anim === Anim.Slide) && a.team !== b.team && d2 > 0.04) continue;
        const d = Math.sqrt(d2),
          nx = dx / d,
          nz = dz / d;
        const min = this.girth(a, nx, nz) + this.girth(b, nx, nz);
        if (d >= min) continue;
        const rv = (b.vel.x - a.vel.x) * nx + (b.vel.z - a.vel.z) * nz;
        if (a.team !== b.team && -rv > 2.6) this.charge(a, b, nx, nz, -rv);
        const wa = this.controllerId === a.id ? 0.35 : this.controllerId === b.id ? 0.65 : 0.5;
        const push = min - d;
        a.pos.x -= nx * push * wa;
        a.pos.z -= nz * push * wa;
        b.pos.x += nx * push * (1 - wa);
        b.pos.z += nz * push * (1 - wa);
        if (rv < 0) {
          a.vel.x += nx * rv * 0.5;
          a.vel.z += nz * rv * 0.5;
          b.vel.x -= nx * rv * 0.5;
          b.vel.z -= nz * rv * 0.5;
        }
      }
    }
  }

  /** Two opponents collide hard. (nx, nz) points from a to b. */
  private charge(a: Player, b: Player, nx: number, nz: number, closing: number): void {
    const act = this.acts.find((k) => k.kind === 'barge' && !k.done && ((k.p === a && k.victim === b) || (k.p === b && k.victim === a)));
    const c = this.controller;
    // Only a deliberate barge, or running into the man on the ball, is worth a referee's attention.
    if (!act && (this.chargeCool > 0 || !c || (c !== a && c !== b) || closing < 3.8)) return;
    const o = act ? act.p : c === a ? b : a,
      v = o === a ? b : a;
    if (act) act.done = true;
    if (v.anim !== Anim.Locomotion || o.anim !== Anim.Locomotion) return;
    this.chargeCool = 2;
    const s = o === a ? 1 : -1;
    const behind = (Math.cos(v.facing) * nx + Math.sin(v.facing) * nz) * s;
    const g = this.chance(v);
    const had = c === v;
    const fell = closing > 4.9;
    v.vel.x += nx * s * closing * 0.35;
    v.vel.z += nz * s * closing * 0.35;
    this.bringDown(v, closing, 4.9);
    this.emitIncident({
      t: this.time,
      kind: 'charge',
      offender: o.id,
      victim: v.id,
      x: (a.pos.x + b.pos.x) / 2,
      y: 1.3,
      z: (a.pos.z + b.pos.z) / 2,
      touchedBall: false,
      ballFirst: false,
      gapMs: 0,
      part: 'torso',
      tool: 'upperArm',
      impact: closing,
      behind,
      victimHadBall: had,
      victimFell: fell,
      promising: had && g.promising,
      clearChance: had && g.clear,
    });
  }
}
