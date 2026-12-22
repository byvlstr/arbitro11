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
import type { Player, PlayerCommand } from '../../sim/player';
import type { RefWorld } from './refWorld';

/** Seconds a break lasts at most, and the least time from one to the next all-out attack. */
const LONGEST = 9;
const REST = 15;

/**
 * Counter-attacks. Every so often a team pours men forward and leaves two at the back. If it loses the ball
 * then, the other side goes straight to a forward who stayed near halfway, and he runs at those two. That is
 * hard to stop fairly, so sometimes one of them just takes hold of his shirt.
 */
export class Counter {
  /** The team breaking away. */
  team: TeamId | null = null;
  /** The man on the ball is running at two defenders at most. Only then is stopping him a tactical foul. */
  get breaking(): boolean {
    return this.w.time < this.runningUntil;
  }
  /** Who is running. */
  runner = -1;
  private runningUntil = 0;
  /** Called once per break, when the runner is away. */
  onStart: (t: TeamId) => void = () => {};
  /** The team throwing men forward. */
  private allOut: TeamId | null = null;
  private outTime = 0;
  private t = 0;
  private restUntil = 6;
  private cynical = false;
  private outlets: number[] = [];
  private home: number[] = [];
  private served = false;
  private began = 0;
  private away = false;

  constructor(
    private w: RefWorld,
    private dice: Rng,
    /** Chance that a break ends in a tactical foul rather than a chase. */
    private cynicism: number,
  ) {}

  stop(): void {
    this.runningUntil = 0;
    if (this.team !== null || this.allOut !== null) this.restUntil = this.w.time + (this.away ? REST : REST / 3);
    this.team = this.allOut = null;
    this.away = false;
  }

  update(cmds: PlayerCommand[], dt: number): void {
    if (this.team !== null) this.runBreak(cmds, dt);
    else this.pushUp(cmds, dt);
  }

  private men(t: TeamId): Player[] {
    return this.w.players.filter((p) => p.team === t && !p.isGK && !p.sentOff);
  }
  /** Opponents between him and the goal, the keeper not counted. */
  private inFront(c: Player, dir: number): number {
    return this.men(c.team === 0 ? 1 : 0).filter((q) => (q.pos.x - c.pos.x) * dir > 0.4).length;
  }
  private go(cmds: PlayerCommand[], p: Player, x: number, z: number, sprint: boolean): void {
    const dx = x - p.pos.x,
      dz = z - p.pos.z,
      d = hyp(dx, dz);
    const k = clamp(d / 2, 0, 1) / (d || 1);
    cmds[p.id].move.set(dx * k, dz * k);
    cmds[p.id].sprint = sprint && d > 3;
  }

  /** One side attacks with everybody but two; the other leaves two forwards up. */
  private pushUp(cmds: PlayerCommand[], dt: number): void {
    const w = this.w,
      c = w.controller,
      has = w.possessionTeam;
    if (this.allOut === null) {
      if (!c || c.isGK || w.time < this.restUntil || c.pos.x * w.attackDir(c.team) < -4) return;
      this.allOut = c.team;
      this.outTime = 0;
      const dir = w.attackDir(c.team);
      this.home = this.men(c.team)
        .filter((p) => p !== c)
        .sort((a, b) => a.pos.x * dir - b.pos.x * dir)
        .slice(0, 2)
        .map((p) => p.id);
      this.outlets = this.men(c.team === 0 ? 1 : 0)
        .sort((a, b) => a.pos.x * dir - b.pos.x * dir)
        .slice(0, 2)
        .map((p) => p.id);
    }
    const t = this.allOut,
      dir = w.attackDir(t);
    this.outTime += dt;
    const keeper = w.ball.heldBy !== null ? w.players[w.ball.heldBy] : null;
    const winner = keeper && keeper.team !== t ? keeper : c && c.team !== t ? c : null;
    if (winner) {
      // A real break needs the others caught upfield: two back, perhaps a third on his way.
      if (w.ball.pos.x * dir > 2 && this.caught(t, dir) && !this.outlets.includes(winner.id)) this.start(winner);
      else {
        this.stop();
      }
      return;
    }
    if (this.outTime > 18 || (has !== null && has !== t)) {
      this.stop();
      return;
    }
    // The other side drops off and lets them come.
    if (this.outTime < 8 && !this.caught(t, dir))
      for (const q of this.men(t === 0 ? 1 : 0)) {
        cmds[q.id].tackle = null;
        q.noControl = Math.max(q.noControl, 0.1);
      }
    // With everyone forward and space tight, the next heavy touch is the one that costs them.
    if (c && c.pos.x * dir > 6 && !c.activeKick && this.caught(t, dir)) {
      const near = this.men(t === 0 ? 1 : 0).some((q) => !this.outlets.includes(q.id) && hyp(q.pos.x - c.pos.x, q.pos.z - c.pos.z) < 2.6);
      if (near && this.dice.chance(dt * 2.2)) c.noControl = 1.2;
    }
    const L2 = w.pitch.length / 2;
    for (const p of this.men(t)) {
      if (p === c || p.locked || p.activeKick) continue;
      const k = this.home.indexOf(p.id);
      if (k >= 0) this.go(cmds, p, -9 * dir, k ? 7 : -7, true);
      else if (p.pos.x * dir < L2 * 0.42) this.go(cmds, p, L2 * 0.5 * dir, p.pos.z * 0.9, true);
    }
    this.outlets.forEach((id, k) => {
      const p = w.players[id];
      if (!p.locked) this.go(cmds, p, 1.5 * dir, k ? 11 : -11, true);
    });
  }

  /** Two at the back, perhaps a third on his way: everybody else is upfield of the forwards waiting to break. */
  private caught(t: TeamId, dir: number): boolean {
    const line = Math.min(...this.outlets.map((id) => this.w.players[id].pos.x * dir));
    return this.men(t).filter((p) => p.pos.x * dir < line + 3).length <= 3;
  }

  private start(p: Player): void {
    this.team = p.team;
    this.allOut = null;
    this.t = 0;
    this.began = this.w.time;
    this.served = this.away = false;
    this.cynical = this.dice.chance(this.cynicism);
    // The side that lost it is caught the wrong way round: they can chase, not win it straight back.
    for (const q of this.men(p.team === 0 ? 1 : 0)) {
      if (this.home.includes(q.id)) continue;
      q.fooled = 0.4 + this.dice.next() * 0.5;
      if (hyp(q.pos.x - p.pos.x, q.pos.z - p.pos.z) < 8) q.noControl = Math.max(q.noControl, 1.6);
    }
  }

  private runBreak(cmds: PlayerCommand[], dt: number): void {
    const w = this.w,
      team = this.team!,
      dir = w.attackDir(team),
      L2 = w.pitch.length / 2;
    const c = w.controller;
    this.t += dt;
    // The pass counts once it has really been played.
    const lk = w.lastKick;
    if (lk && lk.time > this.began && lk.receiver !== null && this.outlets.includes(lk.receiver)) this.served = true;
    if (this.t > LONGEST || (this.t > 0.1 && c && c.team !== team) || w.ball.pos.x * dir > L2 * 0.76) {
      this.stop();
      return;
    }
    // Nobody lunges in: the two at the back give ground, the rest are chasing.
    // For a moment the men upfield just watch it go over their heads.
    for (const q of this.men(team === 0 ? 1 : 0)) {
      cmds[q.id].tackle = null;
      if (this.home.includes(q.id)) {
        if (!this.away) q.noControl = Math.max(q.noControl, 0.3);
      } else {
        if (this.t < 1.8) cmds[q.id].move.set(0, 0);
        if (this.t < 2.6) q.noControl = Math.max(q.noControl, 0.1);
      }
    }
    // His partner keeps up on the other side.
    for (const id of this.outlets) {
      const p = w.players[id];
      if (p === c || p.locked || (this.served && w.lastKick?.receiver === id && !c)) continue;
      if (this.served) this.go(cmds, p, Math.min(L2 - 13, w.ball.pos.x * dir + 5) * dir, Math.sign(p.pos.z || 1) * 11, true);
      else this.go(cmds, p, -1 * dir, p.pos.z, false);
    }
    if (!c || c.locked) return;
    const cmd = cmds[c.id];
    if (!this.served && !this.outlets.includes(c.id)) {
      this.serve(c, cmd, dir);
      return;
    }
    this.served = true;
    if (c.isGK) return;
    // Straight at them: nothing square or backwards, and no stopping for tricks.
    if (cmd.kick && cmd.kick.kind !== 'shot' && (this.t < 3 || cmd.kick.dir.x * dir < 0.35 * hyp(cmd.kick.dir.x, cmd.kick.dir.z))) cmd.kick = null;
    cmd.skill = null;
    const drift = clamp(-c.pos.z, -12, 12) * 0.03,
      n = hyp(1, drift);
    cmd.move.set(dir / n, drift / n);
    cmd.sprint = true;
    // Holds for a moment longer, so being slowed by the foul itself doesn't change what it was.
    if (c.vel.x * dir > 3 && this.inFront(c, dir) <= 2) {
      this.runningUntil = w.time + 0.7;
      this.runner = c.id;
    }
    if (this.breaking && !this.away) {
      this.away = true;
      this.onStart(team);
    }
    this.defend(c, cmds, dir);
  }

  /** Straight up to the better-placed forward. */
  private serve(c: Player, cmd: PlayerCommand, dir: number): void {
    const w = this.w,
      b = w.ball.pos;
    if (c.activeKick || c.pendingKick || (w.ball.heldBy === null && this.t < 0.25)) return;
    const near = (p: Player): number => Math.min(...this.men(c.team === 0 ? 1 : 0).map((q) => hyp(q.pos.x - p.pos.x, q.pos.z - p.pos.z)));
    const to = this.outlets.map((id) => w.players[id]).filter((p) => p !== c && !p.sentOff && !p.locked);
    if (!to.length) return this.stop();
    const p = to.reduce((a, q) => (near(q) > near(a) ? q : a));
    const x = p.pos.x + dir * 2.5,
      z = p.pos.z;
    const d = hyp(x - b.x, z - b.z);
    cmd.kick = {
      kind: d > 26 || c.isGK ? 'lob' : 'through',
      power: 0.6,
      dir: { x: (x - b.x) / d, z: (z - b.z) / d },
      target: { x, z },
      receiver: p.id,
      error: 0.02,
    };
  }

  /** The last men: one shepherds him, and one of them may decide that a yellow card is a fair price. */
  private defend(c: Player, cmds: PlayerCommand[], dir: number): void {
    const men = this.men(c.team === 0 ? 1 : 0).filter((q) => !q.locked);
    men.sort((a, b) => hyp(a.pos.x - c.pos.x, a.pos.z - c.pos.z) - hyp(b.pos.x - c.pos.x, b.pos.z - c.pos.z));
    const o = men[0];
    if (!o || !this.cynical || !this.breaking) return;
    const d = hyp(o.pos.x - c.pos.x, o.pos.z - c.pos.z);
    if (d > 12) return;
    o.noControl = Math.max(o.noControl, 0.2); // he's after the shirt, not the ball
    // Let him come alongside, then grab from behind his shoulder.
    this.go(cmds, o, c.pos.x + c.vel.x * 0.25 - dir * 0.5, c.pos.z + c.vel.z * 0.25 + Math.sign(o.pos.z - c.pos.z || 1) * 0.55, true);
    if (d < 2.4) cmds[c.id].sprint = false; // the ball at his feet slows him down
    if (d > 1.35 || (c.pos.x - o.pos.x) * dir < -0.1) return;
    o.facing = Math.atan2(c.pos.z - o.pos.z, c.pos.x - o.pos.x);
    if (this.w.startAct('hold', o, c, 2.2 + this.dice.next() * 1.6, 0.9)) this.cynical = false;
  }
}
