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
import { clamp, hyp, pointSegmentDistXZ } from '../../core/math';
import type { Rng } from '../../core/rng';
import type { TeamId } from '../../sim/config';
import { Anim, PlayerCommand } from '../../sim/player';
import type { RefWorld } from './refWorld';

/** What happened under the crossbar, measured. */
export interface GoalLineFacts {
  team: TeamId;
  shooter: number;
  /** Did the whole ball cross the whole line? */
  over: boolean;
  /** By how much, or how much was missing (cm). */
  cm: number;
  x: number;
  z: number;
}

/**
 * The shot off the underside of the bar: down on the line, and out again. From kick to bounce the ball follows
 * a set path, so that it lands within centimetres of the line; whether it was in is then a matter of
 * measurement, and of what the referee saw.
 */
export class GhostGoal {
  onLanded: (f: GoalLineFacts) => void = () => {};
  private due: number[];
  /** One is due and the ball is near goal: time for the referee to get into position. */
  brewing = false;
  private stage: 'wait' | 'armed' | 'fly' | 'drop' | 'out' = 'wait';
  private t = 0;
  private since = 0;
  private shooter = -1;
  private dur = 1;
  private depth = 0;
  private a = { x: 0, y: 0, z: 0 };
  private b = { x: 0, y: 0, z: 0 };

  constructor(
    private w: RefWorld,
    private dice: Rng,
    count: number,
    duration: number,
  ) {
    // Spread over the match, never at the very start or end.
    this.due = Array.from({ length: count }, (_, i) => duration * (0.14 + (0.68 * (i + this.dice.next() * 0.45)) / count));
  }

  /** The ball is on its way to the bar, or coming off it: ordinary goal and out-of-play rules wait. */
  get active(): boolean {
    return this.stage === 'fly' || this.stage === 'drop' || this.stage === 'out';
  }
  /** Time slows from just before the bar until the ball is out again. */
  get slow(): number {
    return this.stage === 'drop' || this.stage === 'out' || (this.stage === 'fly' && this.t > this.dur - 0.12) ? 0.2 : 1;
  }
  /** Where to look while it happens. */
  get spot(): { x: number; z: number } | null {
    return this.active ? { x: this.b.x, z: this.b.z } : null;
  }

  cancel(): void {
    if (this.active) this.w.restrictTouchTo = null;
    this.stage = 'wait';
  }

  /** Call before each step of play. `clock` is match time in seconds. */
  update(cmds: PlayerCommand[], dt: number, clock: number, eye: { x: number; z: number }): void {
    const w = this.w,
      ball = w.ball;
    this.t += dt;
    if (this.stage === 'wait') {
      const c = w.controller;
      this.brewing = this.due.length > 0 && clock >= this.due[0] - 3 && !!c && w.ball.pos.x * w.attackDir(c.team) > 14;
      // Wait until the referee is near enough to judge it, but not for ever.
      if (this.brewing && clock >= this.due[0] && (Math.abs(eye.x) > 35 || clock > this.due[0] + 15)) this.look(cmds);
      return;
    }
    if (this.stage === 'armed') {
      const k = w.lastKick;
      if (k && k.playerId === this.shooter && k.time >= this.since) this.launch(eye);
      else if (w.time - this.since > 1.2) this.stage = 'wait';
      return;
    }
    this.clearView(cmds, eye);
    if (this.stage === 'fly' || this.stage === 'drop') {
      const u = clamp((this.t + dt) / this.dur, 0, 1);
      const arc = this.stage === 'fly' ? 0.5 * 4 * u * (1 - u) : 0;
      const { a, b } = this;
      // Steer to where it should be after this step, allowing for the gravity the step will add.
      ball.vel.set(
        (a.x + (b.x - a.x) * u - ball.pos.x) / dt,
        (a.y + (b.y - a.y) * u + arc - ball.pos.y) / dt + BALL.gravity * dt,
        (a.z + (b.z - a.z) * u - ball.pos.z) / dt,
      );
      ball.spin.scale(0.9);
      if (u < 1) return;
      this.t = 0;
      if (this.stage === 'fly') {
        this.stage = 'drop';
        this.dur = 0.24;
        const dir = Math.sign(b.x);
        this.a = { ...b };
        this.b = { x: (w.pitch.length / 2 + this.depth) * dir, y: BALL.radius, z: b.z + 0.08 };
        w.events.emit('post', { strength: 14 });
      } else this.stage = 'out';
      return;
    }
    const dir = Math.sign(this.b.x);
    if (this.t <= dt * 2.5) {
      ball.pos.set(this.b.x, Math.max(BALL.radius + 0.01, ball.pos.y), this.b.z);
      ball.vel.set(-dir * 4.4, 2.6, this.b.z > 0 ? 1.1 : -1.1);
      this.t = dt * 3;
    }
    if (this.t < 0.45) return;
    this.stage = 'wait';
    this.due.shift();
    w.restrictTouchTo = null;
    const short = this.depth - BALL.radius;
    this.onLanded({
      team: w.players[this.shooter].team,
      shooter: this.shooter,
      over: short > 0,
      cm: Math.max(1, Math.round(Math.abs(short) * 100)),
      x: (w.pitch.length / 2) * dir,
      z: this.b.z,
    });
  }

  /** Someone with a clear sight of goal lets fly. */
  private look(cmds: PlayerCommand[]): void {
    const w = this.w,
      c = w.controller;
    if (!c || c.isGK || c.locked || c.activeKick || c.pendingKick || c.anim !== Anim.Locomotion || w.ball.heldBy !== null || w.ball.pos.y > 0.5) return;
    const gx = (w.attackDir(c.team) * w.pitch.length) / 2;
    const d = hyp(gx - c.pos.x, c.pos.z);
    if (d < 10 || d > 33 || Math.abs(c.pos.z) > 18) return;
    const z = this.aim(c.pos.z);
    // Defenders close in front of him would have the ball go through them.
    for (const o of w.players) {
      if (o === c || o.sentOff) continue;
      const s = pointSegmentDistXZ(o.pos.x, o.pos.z, c.pos.x, c.pos.z, gx, z);
      if (s.t > 0.02 && s.t * d < 9 && s.dist < 0.7) return;
    }
    cmds[c.id].kick = { kind: 'shot', power: 0.85, dir: { x: gx - c.pos.x, z: z - c.pos.z }, height: 2.2, error: 0 };
    this.shooter = c.id;
    this.since = w.time;
    this.stage = 'armed';
  }
  private aim(z: number): number {
    return clamp(z * 0.12, -1.6, 1.6);
  }

  /** Nobody stands between the referee and the line, and the keeper is beaten: he is never on the spot itself. */
  private clearView(cmds: PlayerCommand[], eye: { x: number; z: number }): void {
    const { b } = this;
    for (const p of this.w.players) {
      if (p.sentOff) continue;
      const s = pointSegmentDistXZ(p.pos.x, p.pos.z, b.x, b.z, eye.x, eye.z);
      const room = p.isGK ? 1.5 : 1.3;
      if (s.dist > room || s.t > 0.95) continue;
      const len = hyp(eye.x - b.x, eye.z - b.z) || 1;
      const nx = -(eye.z - b.z) / len,
        nz = (eye.x - b.x) / len;
      // Into the field, not into the net.
      const k = Math.abs(nx) > 0.2 ? -Math.sign(nx * b.x) : (p.pos.x - b.x) * nx + (p.pos.z - b.z) * nz >= 0 ? 1 : -1;
      const c = cmds[p.id];
      c.move.set(nx * k, nz * k);
      c.sprint = true;
      c.dive = null;
      p.pos.x += nx * k * (room - s.dist) * 0.03;
      p.pos.z += nz * k * (room - s.dist) * 0.03;
    }
  }

  private launch(eye: { z: number }): void {
    const w = this.w,
      p = w.pitch,
      ball = w.ball;
    const dir = w.attackDir(w.players[this.shooter].team);
    this.stage = 'fly';
    this.t = 0;
    this.a = { x: ball.pos.x, y: ball.pos.y, z: ball.pos.z };
    // On the referee's side of the keeper, so that he isn't in the way.
    this.b = {
      x: (p.length / 2 - 0.02) * dir,
      y: p.goalHeight - p.postRadius - BALL.radius - 0.01,
      z: (Math.sign(eye.z) || 1) * (0.7 + this.dice.next() * 1.1),
    };
    this.dur = hyp(this.b.x - this.a.x, this.b.z - this.a.z) / 23;
    // 3 to 15 cm either way.
    this.depth = BALL.radius + (this.dice.chance(0.5) ? 1 : -1) * (0.03 + this.dice.next() * 0.12);
    w.restrictTouchTo = -1; // nobody gets a hand to it
  }
}
