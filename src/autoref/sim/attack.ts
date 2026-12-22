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

import { PLAYER, TeamId } from '../../sim/config';
import { Anim, Player, PlayerCommand } from '../../sim/player';
import { evaluateShot } from '../../sim/ai/evaluate';
import { lastDefenderDepth } from './lines';
import type { RefWorld } from './refWorld';
import type { Rng } from '../../core/rng';
import { clamp, hyp, pointSegmentDistXZ } from '../../core/math';

/** How often and how well teams attack. */
export interface AttackLevel {
  /** Attacking intent of the match, about 0.6 (cagey) to 1.4 (end to end). */
  tempo: number;
}
interface Run {
  id: number;
  x: number;
  z: number;
  until: number;
}

/**
 * Attacking patterns on top of the original AI, which keeps the ball well but in 11-a-side rarely gets it
 * near goal: balls played in behind for a runner, taking defenders on, driving at goal, squaring it to a
 * better-placed team-mate, and shooting. The better the team, the more often it tries and succeeds.
 * Everything goes through ordinary commands, so passes, tackles, offsides and saves work as always.
 */
export class Attack {
  private run: Run | null = null;
  private tick = 0;
  private dribbleCool = 0;
  private launchCool = 3;
  private held = 0;
  private carrier = -1;

  constructor(
    private w: RefWorld,
    private dice: Rng,
    private power: readonly [number, number],
    private level: AttackLevel,
  ) {}

  private skill(t: TeamId): number {
    return clamp((this.power[t] - 50) / 45 + (this.power[t] - this.power[t === 0 ? 1 : 0]) / 110, 0, 1.2);
  }

  update(cmds: PlayerCommand[], dt: number): void {
    const w = this.w;
    this.dribbleCool -= dt;
    this.launchCool -= dt;
    this.followRun(cmds);
    const c = w.controller;
    if (!c || c.isGK || w.ball.heldBy !== null || w.ball.pos.y > 0.5) return;
    this.held = c.id === this.carrier ? this.held + dt : 0;
    this.carrier = c.id;
    if (c.locked || c.activeKick || c.pendingKick) return;
    const dir = w.attackDir(c.team);
    const goalX = (dir * w.pitch.length) / 2;
    const depth = (c.pos.x * dir) / (w.pitch.length / 2);
    const toGoal = hyp(goalX - c.pos.x, c.pos.z);
    if (toGoal < 34 && depth > 0.3) this.drive(c, cmds, dir, goalX, toGoal);
    this.tick -= dt;
    if (this.tick <= 0) {
      this.tick = 0.1;
      if (toGoal < 27 && this.held > 0.25 && this.finish(c, cmds, goalX, toGoal)) return;
      if (depth > -0.75 && depth < 0.5 && this.launchCool <= 0 && this.held > 0.35 && this.launch(c, cmds, dir)) return;
    }
    if (depth > -0.15) this.takeOn(c, cmds, dir, dt);
  }

  /** In sight of goal, go at it instead of turning back. */
  private drive(c: Player, cmds: PlayerCommand[], dir: number, goalX: number, toGoal: number): void {
    const cmd = cmds[c.id];
    if (cmd.kick) return;
    // Head for the near corner of the six-yard box, bending inside from wide positions.
    const tx = goalX - dir * 5,
      tz = c.pos.z * (toGoal > 22 ? 0.5 : 0.25);
    let dx = tx - c.pos.x,
      dz = tz - c.pos.z;
    const d = hyp(dx, dz) || 1;
    dx /= d;
    dz /= d;
    // Lean away from the nearest man in the way.
    for (const o of this.w.players) {
      if (o.team === c.team || o.isGK || o.sentOff) continue;
      const ox = o.pos.x - c.pos.x,
        oz = o.pos.z - c.pos.z,
        od = hyp(ox, oz);
      if (od > 4 || (ox * dx + oz * dz) / (od || 1) < 0.3) continue;
      dz -= (Math.sign(oz * dx - ox * dz) || 1) * dx * 0.7 * (1 - od / 4);
    }
    const n = hyp(dx, dz) || 1;
    cmd.move.set(dx / n, dz / n);
    cmd.sprint = this.space(c) > 2;
  }
  private space(p: Player): number {
    let best = 99;
    for (const o of this.w.players) if (o.team !== p.team && !o.sentOff) best = Math.min(best, hyp(o.pos.x - p.pos.x, o.pos.z - p.pos.z));
    return best;
  }

  /** Shoot, or square it to someone with a clearly better chance. */
  private finish(c: Player, cmds: PlayerCommand[], goalX: number, toGoal: number): boolean {
    const w = this.w,
      b = w.ball.pos;
    const skill = this.skill(c.team);
    const shot = evaluateShot(w, c.team, b.x, b.z, c.id);
    let mate: Player | null = null,
      best = shot.quality + 0.16;
    for (const q of w.players) {
      if (q.team !== c.team || q === c || q.isGK || q.sentOff || q.anim !== Anim.Locomotion) continue;
      const d = hyp(q.pos.x - c.pos.x, q.pos.z - c.pos.z);
      if (d < 4 || d > 24 || (q.pos.x - b.x) * w.attackDir(c.team) > 6) continue;
      const v = evaluateShot(w, c.team, q.pos.x, q.pos.z, q.id);
      if (v.quality > best && this.lane(c.team, b.x, b.z, q.pos.x, q.pos.z) > 1.3) {
        best = v.quality;
        mate = q;
      }
    }
    if (mate && this.dice.chance(0.3 + skill * 0.3)) {
      const t = hyp(mate.pos.x - b.x, mate.pos.z - b.z) / 14;
      const x = mate.pos.x + mate.vel.x * t,
        z = mate.pos.z + mate.vel.z * t;
      cmds[c.id].kick = { kind: 'pass', power: 0.55, dir: { x: x - b.x, z: z - b.z }, target: { x, z }, receiver: mate.id, error: 0.07 - skill * 0.045 };
      return true;
    }
    // The closer and clearer, the quicker the trigger; from range only now and then.
    const clear = this.lane(c.team, b.x, b.z, goalX, shot.aimZ) > 0.7 ? 1 : 0.35;
    const want = toGoal < 12 ? 0.6 : toGoal < 18 ? 0.26 : toGoal < 23 ? 0.1 : 0.04;
    if (!this.dice.chance(want * clear * (0.6 + skill * 0.7) * this.level.tempo)) return false;
    cmds[c.id].kick = {
      kind: 'shot',
      power: clamp(0.45 + toGoal / 45 + this.dice.next() * 0.12, 0.45, 0.92),
      dir: { x: goalX - b.x, z: shot.aimZ - b.z },
      height: 0.2 + this.dice.next() * 1.7,
      curl: toGoal > 14 && this.dice.chance(0.4) ? (this.dice.chance(0.5) ? 0.5 : -0.5) : 0,
      error: 0.095 - skill * 0.055,
    };
    return true;
  }

  /** Width of the free corridor between two points (m to the nearest opponent). */
  private lane(team: TeamId, x0: number, z0: number, x1: number, z1: number): number {
    let best = 99;
    for (const o of this.w.players) {
      if (o.team === team || o.sentOff || o.isGK) continue;
      const s = pointSegmentDistXZ(o.pos.x, o.pos.z, x0, z0, x1, z1);
      if (s.t > 0.05) best = Math.min(best, s.dist);
    }
    return best;
  }

  /** A ball in behind for someone running on to it. */
  private launch(c: Player, cmds: PlayerCommand[], dir: number): boolean {
    const w = this.w,
      b = w.ball.pos,
      skill = this.skill(c.team);
    if (!this.dice.chance((0.05 + skill * 0.05) * this.level.tempo)) return false;
    const L2 = w.pitch.length / 2,
      W2 = w.pitch.width / 2;
    const line = Math.max(lastDefenderDepth(w.players, c.team, dir), b.x * dir);
    let runner: Player | null = null,
      best = -Infinity;
    for (const q of w.players) {
      if (q.team !== c.team || q === c || q.isGK || q.role === 'DEF' || q.sentOff || q.anim !== Anim.Locomotion) continue;
      const ahead = (q.pos.x - b.x) * dir,
        d = hyp(q.pos.x - b.x, q.pos.z - b.z);
      // Weaker teams mistime it now and then, which is what the flag is for.
      const onside = q.pos.x * dir < line + (this.dice.chance(0.1 - skill * 0.05) ? 1.6 : -0.1) || q.pos.x * dir < 0;
      if (ahead < 5 || d > 44 || !onside) continue;
      const score = ahead * 0.4 - Math.abs(q.pos.z) * 0.12 + this.space(q) * 1.4 + (q.role === 'FWD' ? 5 : 0) + this.dice.next() * 5;
      if (score > best) {
        best = score;
        runner = q;
      }
    }
    if (!runner) return false;
    const x = clamp(Math.max(runner.pos.x * dir + 9, Math.min(line + 7, runner.pos.x * dir + 15)), -L2, L2 - 9) * dir;
    const z = clamp(runner.pos.z * 0.8 + (this.dice.next() - 0.5) * 6, -W2 + 5, W2 - 5);
    const d = hyp(x - b.x, z - b.z);
    const ground = d < 32 && this.lane(c.team, b.x, b.z, x, z) > 1.8;
    cmds[c.id].kick = {
      kind: ground ? 'through' : 'lob',
      power: 0.6,
      dir: { x: x - b.x, z: z - b.z },
      target: { x, z },
      receiver: runner.id,
      error: 0.08 - skill * 0.05,
    };
    this.run = { id: runner.id, x, z, until: w.time + 3.4 };
    this.launchCool = 4.5 / this.level.tempo;
    // Defenders caught flat-footed: the timing of the run.
    for (const o of w.players)
      if (o.team !== c.team && !o.isGK && hyp(o.pos.x - runner.pos.x, o.pos.z - runner.pos.z) < 7 && this.dice.chance(0.25 + skill * 0.45))
        o.fooled = 0.35 + skill * 0.35;
    return true;
  }

  private followRun(cmds: PlayerCommand[]): void {
    const r = this.run,
      w = this.w;
    if (!r) return;
    const p = w.players[r.id];
    if (w.time > r.until || w.controllerId === r.id || p.sentOff || (w.controller && w.controller.team !== p.team)) {
      this.run = null;
      return;
    }
    // Run to the target, then on to wherever the ball really went.
    const b = w.ball,
      near = hyp(b.pos.x - p.pos.x, b.pos.z - p.pos.z) < 7;
    const tx = near ? b.pos.x + b.vel.x * 0.35 : r.x,
      tz = near ? b.pos.z + b.vel.z * 0.35 : r.z;
    const dx = tx - p.pos.x,
      dz = tz - p.pos.z,
      d = hyp(dx, dz);
    if (d < 0.4) return;
    cmds[p.id].move.set(dx / d, dz / d);
    cmds[p.id].sprint = d > 2 && p.speed < PLAYER.sprintSpeed + 1;
    cmds[p.id].kick = null;
  }

  /** Go past a defender who stands in the way. It makes chances, and it is what defenders foul people for. */
  private takeOn(c: Player, cmds: PlayerCommand[], dir: number, dt: number): void {
    if (this.dribbleCool > 0) return;
    const skill = this.skill(c.team);
    for (const o of this.w.players) {
      if (o.team === c.team || o.isGK || o.sentOff) continue;
      const dx = o.pos.x - c.pos.x,
        dz = o.pos.z - c.pos.z,
        d = hyp(dx, dz);
      if (d > 2.8 || d < 0.9 || dx * dir < 0.2) continue;
      if (!this.dice.chance(dt * (0.8 + skill * 1.8) * this.level.tempo)) return;
      cmds[c.id].kick = null;
      cmds[c.id].skill = { x: dir * 0.85, z: (dz > 0 ? -1 : 1) * 0.55 };
      if (this.dice.chance(0.3 + skill * 0.5)) o.fooled = 0.6;
      this.dribbleCool = 1.5;
      return;
    }
  }
}
