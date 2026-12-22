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

import { clamp, hyp } from '../../core/math';
import type { Rng } from '../../core/rng';
import type { TeamId } from '../../sim/config';
import { Anim, Player, PlayerCommand } from '../../sim/player';
import type { RefWorld } from './refWorld';

/** Seconds a break lasts at most, and the least time between two. */
const LONGEST = 7;
const REST = 24;

/**
 * Counter-attacks. A team that wins the ball deep with the other side committed forward goes straight for
 * goal: the man on the ball runs, two or three others sprint ahead of him. And because that is hard to stop
 * fairly, sometimes the nearest chaser just takes hold of his shirt.
 */
export class Counter {
  team: TeamId | null = null;
  onStart: (t: TeamId) => void = () => {};
  private t = 0;
  private restUntil = 8;
  /** Whoever last had the ball under control, also while it was loose. */
  private had: TeamId | null = null;
  private cynical = false;
  private runners: number[] = [];

  constructor(
    private w: RefWorld,
    private dice: Rng,
    /** Chance that a break ends in a tactical foul rather than a chase. */
    private cynicism: number,
  ) {
    w.events.on('control', (e) => {
      const before = this.had;
      this.had = w.players[e.playerId].team;
      this.maybeStart(e.playerId, before);
    });
  }

  private maybeStart(id: number, before: TeamId | null): void {
    const w = this.w,
      p = w.players[id];
    if (this.team !== null || before === null || before === p.team || p.isGK || w.time < this.restUntil) return;
    const dir = w.attackDir(p.team),
      depth = (p.pos.x * dir) / (w.pitch.length / 2);
    if (depth < -0.85 || depth > 0.35) return;
    // Only a real break: most of the other side has to be behind the ball or level with it.
    const ahead = w.players.filter((q) => q.team !== p.team && !q.isGK && !q.sentOff && (q.pos.x - p.pos.x) * dir > 3).length;
    if (ahead > 8 || !this.dice.chance(ahead > 5 ? 0.55 : 1)) return;
    this.team = p.team;
    this.t = 0;
    this.cynical = this.dice.chance(this.cynicism);
    this.runners = w.players
      .filter((q) => q.team === p.team && q !== p && !q.isGK && !q.sentOff && q.role !== 'DEF')
      .sort((a, b) => (b.pos.x - a.pos.x) * dir)
      .slice(0, 3)
      .map((q) => q.id);
    // The side that lost it is caught the wrong way round for a moment: they can chase, not win it straight back.
    for (const q of w.players) {
      if (q.team === p.team || q.isGK) continue;
      const d = hyp(q.pos.x - p.pos.x, q.pos.z - p.pos.z);
      if (d > 4) q.fooled = 0.3 + this.dice.next() * 0.4;
      if (d < 7) q.noControl = Math.max(q.noControl, 1.5);
    }
    this.onStart(p.team);
  }

  stop(): void {
    if (this.team === null) return;
    this.team = null;
    this.restUntil = this.w.time + REST;
  }

  update(cmds: PlayerCommand[], dt: number): void {
    if (this.team === null) return;
    const w = this.w,
      c = w.controller,
      dir = w.attackDir(this.team),
      L2 = w.pitch.length / 2;
    this.t += dt;
    if (this.t < 0.1) return; // the ball is still settling at his feet
    if (this.t > LONGEST || (c && c.team !== this.team) || (w.possessionTeam !== null && w.possessionTeam !== this.team) || w.ball.pos.x * dir > L2 * 0.72) {
      this.stop();
      return;
    }
    this.runners.forEach((id, k) => {
      const p = w.players[id];
      if (p.id === c?.id || p.anim !== Anim.Locomotion || p.pos.x * dir > L2 - 14) return;
      // Spread across the pitch, and stay level with the last defender rather than run offside.
      const lane = (k - 1) * 13;
      const dz = clamp(lane - p.pos.z, -10, 10) * 0.05;
      const n = hyp(1, dz);
      if (p.pos.x * dir - w.ball.pos.x * dir > 24) return;
      cmds[id].move.set(dir / n, dz / n);
      cmds[id].sprint = true;
    });
    if (!c || c.isGK || c.locked) return;
    const cmd = cmds[c.id];
    // Straight at them: nothing square or backwards.
    if (cmd.kick && cmd.kick.dir.x * dir < 0.35 * hyp(cmd.kick.dir.x, cmd.kick.dir.z)) cmd.kick = null;
    if (this.t < 1.6 && cmd.kick?.kind !== 'shot') cmd.kick = null;
    cmd.skill = null;
    const drift = clamp(-c.pos.z, -12, 12) * 0.02;
    const n = hyp(1, drift);
    cmd.move.set(dir / n, drift / n);
    cmd.sprint = true;
    // Caught out, the others back off at first; when someone is about to pull him down, they leave him to it.
    if (this.t < 1.3 || (this.cynical && this.t < 4.5)) for (const q of w.players) if (q.team !== c.team) cmds[q.id].tackle = null;
    if (this.cynical) this.pullBack(c, cmds, dir);
  }

  /** The nearest man gets close enough from behind or alongside to grab a handful of shirt. */
  private pullBack(c: Player, cmds: PlayerCommand[], dir: number): void {
    const w = this.w;
    let o: Player | null = null,
      best = 9;
    for (const q of w.players) {
      if (q.team === c.team || q.isGK || q.sentOff || q.locked) continue;
      const d = hyp(q.pos.x - c.pos.x, q.pos.z - c.pos.z);
      if (d < best) {
        best = d;
        o = q;
      }
    }
    if (!o) return;
    o.noControl = Math.max(o.noControl, 0.2); // he's after the shirt, not the ball
    const cmd = cmds[o.id];
    cmd.tackle = null;
    // Aim for a spot just behind the runner's shoulder, not for the ball.
    const tx = c.pos.x - dir * 0.6 + c.vel.x * 0.2 - o.pos.x,
      tz = c.pos.z + c.vel.z * 0.2 - o.pos.z,
      d = hyp(tx, tz) || 1;
    cmd.move.set(tx / d, tz / d);
    cmd.sprint = true;
    if (best < 2.4) cmds[c.id].sprint = false; // the ball at his feet slows him down
    if (this.t < 0.7 || best > 1.35 || (c.pos.x - o.pos.x) * dir < -0.2) return;
    o.facing = Math.atan2(c.pos.z - o.pos.z, c.pos.x - o.pos.x);
    if (w.startAct('hold', o, c, 2.2 + this.dice.next() * 1.6, 0.9)) this.cynical = false;
  }
}
