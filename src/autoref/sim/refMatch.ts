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

import { Match, MatchOptions } from '../../sim/match';
import { PitchConfig, TeamId } from '../../sim/config';
import type { RestartInfo } from '../../sim/ai/tactics';
import { Anim, Player, PlayerCommand } from '../../sim/player';
import { Gesture } from '../../sim/celebration';
import { inOffsidePosition, offsideLine } from '../../sim/rules';
import { Rng } from '../../core/rng';
import { clamp, hyp } from '../../core/math';
import type { InputFrame } from '../../sim/human';
import type { LimbTarget } from './body';
import { RefWorld } from './refWorld';
import { Call, Incident, Verdict, judge } from './verdict';
import type { MatchLevel } from './stages';
import { Attack } from './attack';
import { Counter } from './counter';
import { GhostGoal, GoalLineFacts } from './ghostGoal';
import { profileFor } from './strength';

/** An incident waiting for (or given) a referee's decision. */
export interface Case {
  incident: Incident;
  verdict: Verdict;
  /** Team in possession when it happened. */
  possession: TeamId;
  /** Someone flags it for the referee. If not, only the referee's own whistle stops play. */
  flagged: boolean;
  /** Next to nothing happened, but a partisan crowd is roaring for it anyway. */
  bait?: boolean;
}
export type LineKind = 'throwIn' | 'cornerOrGoalKick' | 'offside' | 'goalLine';
/** A ball-out or offside decision, with what the assistant is signalling. */
export interface LineCall {
  kind: LineKind;
  truth: RestartInfo;
  other: RestartInfo;
  /** What the assistant signals: 'truth' or 'other'. */
  claim: 'truth' | 'other';
  /** Simulation time of the touch or pass that decides it, and where. */
  t: number;
  x: number;
  z: number;
  /** Offside only: x of the offside line at the pass. */
  lineX?: number;
  /** Goal line only: what was measured. */
  goal?: GoalLineFacts;
}
export interface Protest {
  kind: 'players' | 'manager';
  team: TeamId;
  /** 0–1; what the right response is depends on it. */
  heat: number;
  /** How many times this team has come to argue, this one included. */
  count: number;
  ids: number[];
  arms: LimbTarget[][];
  t: number;
}

const opp = (t: TeamId): TeamId => (t === 0 ? 1 : 0);

/**
 * A match with the whistle taken away from the computer. Fouls are reported, never decided; ball-out and
 * offside decisions wait for the referee. Also directs the pace of incidents, the teams' temper, the
 * players who come to argue, and where the referee runs.
 */
export class RefMatch extends Match {
  readonly level: MatchLevel;
  onCase: (c: Case) => void = () => {};
  onLine: (l: LineCall) => void = () => {};
  /** The last quarter of an hour begins (levels with a finale only). */
  onFinale: () => void = () => {};
  /** Red cards shown per team, a goalkeeper's included even though this engine keeps him on. */
  readonly reds: [number, number] = [0, 0];
  private protests: [number, number] = [0, 0];
  private baitAt = 8;
  private stageAt = 0;
  /** When a defender under pressure next plays it back to a keeper who panics. */
  private backAt = 0;
  private panic = false;
  private finale = false;
  /** Hold the current stoppage (the referee is still deciding, or being argued with). */
  hold = false;
  /** An incident is being decided: no new ones, and no full time. */
  busy = false;
  readonly anger: [number, number];
  protest: Protest | null = null;
  /** The most recent contact too slight to stop for; the referee may still whistle it. */
  minor: Case | null = null;
  readonly eye = { x: -6, z: 9, vx: 0, vz: 0 };
  /** Where the referee should move in for a closer look (an open incident). */
  focus: { x: number; z: number } | null = null;
  private since = 6;
  private tick = 0;
  private attack!: Attack;
  counter!: Counter;
  ghost!: GhostGoal;
  /** Yellow cards shown to each manager. The second sends him off. */
  readonly managerCards: [number, number] = [0, 0];
  private dice: Rng;
  private lastTouchAt = 0;
  private touchX = 0;
  private touchZ = 0;
  private lastTouchSeen: number | null = null;
  private pass: { t: number; team: TeamId; lineX: number; margins: Map<number, number> } | null = null;
  private fromLine = false;

  constructor(
    opts: Omit<MatchOptions, 'mode' | 'format' | 'difficulty' | 'duration' | 'aiOnly'>,
    level: MatchLevel,
    /** Team power, 50–95 (see strength.ts). */
    readonly power: readonly [number, number] = [75, 75],
  ) {
    super({ ...opts, mode: 'match', format: '11v11', difficulty: level.ai, duration: level.duration, aiOnly: true, replays: false, rules: 'standard' });
    this.level = level = { ...level, attack: { ...level.attack } }; // the finale changes these
    this.brains[0].profile = profileFor(power[0], power[1]);
    this.brains[1].profile = profileFor(power[1], power[0]);
    this.anger = [level.temper, level.temper];
    this.dice = new Rng((opts.seed ?? 1) ^ 0x5bd1e995);
    this.attack = new Attack(this.refWorld, new Rng((opts.seed ?? 1) ^ 0x2c9277b5), power, level.attack);
    this.counter = new Counter(this.refWorld, new Rng((opts.seed ?? 1) ^ 0x71c3d2a9), level.cynicism ?? 0.75);
    this.ghost = new GhostGoal(this.refWorld, new Rng((opts.seed ?? 1) ^ 0x3a7d11c5), level.ghostGoals ?? 0, level.duration);
    this.ghost.onLanded = (f) => this.goalLine(f);
    this.refWorld.onIncident = (i) => this.reportIncident(i);
    this.refWorld.pickUp = (kicked) => !this.busy && this.phase === 'playing' && this.dice.chance(level.oldLaws ? 0.9 : !kicked ? 0.8 : this.panic ? 0.9 : 0.2);
    this.refWorld.onBackPass = (g, passer, allowed) => this.reportBackPass(g, passer, allowed);
    this.backAt = 25 + this.dice.next() * level.duration * 0.45;
    this.world.events.on('ballTouch', (e) => {
      this.lastTouchAt = this.world.time;
      this.touchX = this.world.ball.pos.x;
      this.touchZ = this.world.ball.pos.z;
      this.lastTouchSeen = e.playerId;
    });
    this.world.events.on('kick', (e) => this.notePass(e.playerId, e.kind));
    this.world.events.on('control', (e) => this.maybeFalseFlag(e.playerId));
  }

  get refWorld(): RefWorld {
    return this.world as RefWorld;
  }
  protected override createWorld(pitch: PitchConfig, rng: Rng): RefWorld {
    // The smallest pitch allowed for internationals (100 × 64 m): play reaches both goals sooner.
    return new RefWorld({ ...pitch, length: 100, width: 64 }, rng);
  }

  override step(dt: number, input: InputFrame | null): void {
    const held = this.hold && this.phase === 'stoppage';
    if (held) {
      this.phaseTime = Math.min(this.phaseTime, 0.3);
      this.clock -= dt * 0.5; // time stands still while the referee decides
    }
    if (this.busy || this.protest) this.clock = Math.min(this.clock, this.options.duration - 0.5);
    super.step(dt, input);
    this.moveReferee(dt);
    if (this.level.finale && !this.finale && this.minute >= 75 && this.phase === 'playing' && !this.busy) this.startFinale();
    for (const t of [0, 1] as const) this.anger[t] = clamp(this.anger[t] - dt * 0.25, 0, 100);
  }

  /** A team with fewer than seven players can't go on (Law 3). */
  get abandoned(): TeamId | null {
    for (const t of [0, 1] as const) if (this.world.players.filter((p) => p.team === t && !p.sentOff).length < 7) return t;
    return null;
  }

  // ------------------------------------------------------------------ incidents

  private reportIncident(incident: Incident): void {
    if (this.phase !== 'playing' || this.busy || this.ghost.active) return;
    // The ball may be a stride ahead of the runner at that moment; it's still his.
    incident.counter = this.counter.breaking && this.counter.runner === incident.victim;
    if (incident.counter) incident.victimHadBall = true;
    const verdict = judge(incident);
    const tactical = incident.counter && verdict.level > 0.75;
    if (tactical) this.counter.stop();
    const c: Case = { incident, verdict, flagged: true, possession: this.world.possessionTeam ?? opp(this.world.players[incident.offender].team) };
    if (this.bait(c)) {
      this.openCase(c);
      return;
    }
    // Worth stopping for? Obvious nothings go to the "minor" slot, where the referee can still whistle them.
    const drama =
      incident.kind === 'handball'
        ? this.refWorld.reaching(incident.offender) || (incident.armOut > 0.55 && this.dice.chance(0.3))
          ? 1
          : 0
        : (incident.victimFell ? 0.6 : 0) +
          incident.impact / 10 +
          (incident.ballFirst ? 0.25 : 0) +
          (incident.kind === 'charge' ? 0.15 : 0) +
          verdict.level * 0.25;
    if (!tactical && (this.since < 4 || drama < 0.7)) {
      this.minor = c;
      return;
    }
    c.flagged = verdict.level > 2.6 || this.dice.chance(this.level.flagged);
    this.openCase(c);
  }

  /** A keeper has picked up a team-mate's ball. Play goes on; the opponents shout, and the referee whistles or doesn't. */
  private reportBackPass(g: Player, passer: number, allowed: 'headed' | 'deflected' | null): void {
    this.panic = false;
    if (this.phase !== 'playing' || this.busy || this.level.oldLaws) return;
    // When it was allowed, opponents only try it on some of the time.
    if (allowed && !this.dice.chance(0.6)) return;
    const w = this.world,
      b = w.ball.pos;
    const rival = w.players
      .filter((p) => p.team !== g.team && !p.isGK && !p.sentOff)
      .sort((p, q) => hyp(p.pos.x - b.x, p.pos.z - b.z) - hyp(q.pos.x - b.x, q.pos.z - b.z))[0];
    const incident: Incident = {
      id: -2,
      t: w.time,
      kind: 'backPass',
      offender: g.id,
      victim: rival.id,
      x: g.pos.x,
      y: 0.9,
      z: g.pos.z,
      touchedBall: true,
      ballFirst: true,
      gapMs: 0,
      part: 'hand',
      tool: 'hand',
      impact: 0,
      behind: 0,
      victimHadBall: false,
      victimFell: false,
      inBox: true,
      promising: false,
      clearChance: false,
      armOut: 0,
      kickDistance: hyp(w.players[passer].pos.x - g.pos.x, w.players[passer].pos.z - g.pos.z),
      passer,
      allowed,
    };
    this.openCase({ incident, verdict: judge(incident), possession: g.team, flagged: false });
  }

  /** A defender with someone closing in rolls it back to his keeper, who forgets himself. */
  private stageBackPass(cmds: PlayerCommand[]): void {
    const w = this.world,
      c = w.controller;
    if (w.time < this.backAt || this.since < 2.5 || !c || c.isGK || c.anim !== Anim.Locomotion || c.activeKick || w.ball.heldBy !== null) return;
    const dir = w.attackDir(c.team);
    const g = w.players.find((p) => p.team === c.team && p.isGK);
    if (!g || c.pos.x * dir > -10 || !w.inPenaltyArea(g.pos.x, g.pos.z, g.team)) return;
    const dx = g.pos.x - c.pos.x,
      dz = g.pos.z - c.pos.z,
      d = hyp(dx, dz);
    if (d < 9 || d > 32) return;
    // Only if nobody could cut it out on the way.
    for (const p of w.players) {
      if (p.team === c.team || p.sentOff) continue;
      const k = clamp(((p.pos.x - c.pos.x) * dx + (p.pos.z - c.pos.z) * dz) / (d * d), 0, 1);
      if (k > 0.08 && hyp(c.pos.x + dx * k - p.pos.x, c.pos.z + dz * k - p.pos.z) < 2.2) return;
    }
    cmds[c.id].kick = { kind: 'pass', power: 0.4, dir: { x: dx / d, z: dz / d }, target: { x: g.pos.x, z: g.pos.z }, receiver: g.id, error: 0.01 };
    this.panic = true;
    this.backAt = w.time + 80 + this.dice.next() * 90;
  }

  /** Will the home crowd make a meal of this slight contact on one of its own? */
  private bait(c: Case): boolean {
    const i = c.incident,
      t = this.world.time;
    if (!this.level.bias || this.since < 2.5 || t < this.baitAt || c.verdict.level >= 0.75 || i.kind === 'handball') return false;
    const down = i.kind === 'dive' ? i.offender : i.victim; // whoever went over
    if (this.world.players[down].team !== 0 || !this.dice.chance(this.level.bias)) return false;
    this.baitAt = t + 12 + this.dice.next() * 12;
    c.flagged = false;
    return (c.bait = true);
  }

  /** Now and then a home player on the ball goes over a fair shoulder, or nothing at all. The stand does the rest. */
  private stageBait(): void {
    const w = this.refWorld,
      c = w.controller;
    if (
      this.phase !== 'playing' ||
      this.since < 2.5 ||
      w.time < Math.max(this.baitAt, this.stageAt) ||
      !c ||
      c.team !== 0 ||
      c.isGK ||
      c.anim !== Anim.Locomotion ||
      c.speed < 2
    )
      return;
    for (const o of w.players) {
      if (o.team === 0 || o.isGK || o.sentOff || o.locked) continue;
      const dx = c.pos.x - o.pos.x,
        dz = c.pos.z - o.pos.z,
        d = hyp(dx, dz);
      if (d > 1.9 || d < 0.6) continue;
      const behind = (Math.cos(c.facing) * dx + Math.sin(c.facing) * dz) / d;
      if (behind < 0.3 && this.dice.chance(0.85)) {
        o.facing = Math.atan2(dz, dx);
        w.startAct('barge', o, c, 3.2, 0.5);
        this.stageAt = w.time + 1.5; // if the shoulder never lands, try again soon
      } else if (this.dice.chance(0.3)) w.dive(c, o);
      else this.stageAt = w.time + 0.8;
      return;
    }
  }

  /** Everything still to play for: quicker attacks, later tackles, shorter tempers. */
  private startFinale(): void {
    this.finale = true;
    const l = this.level;
    l.attack.tempo *= 1.25;
    l.interval *= 0.8;
    l.rash = Math.min(1, l.rash + 0.12);
    for (const t of [0, 1] as const) this.anger[t] = clamp(this.anger[t] + 12, 0, 100);
    this.onFinale();
  }

  /**
   * The referee blows on their own initiative: for the last contact if there was one, however slight,
   * otherwise for whatever they think they saw between the two players nearest the ball.
   */
  whistle(): Case | null {
    if (this.busy || this.phase !== 'playing' || this.ghost.active) return null;
    const w = this.world,
      b = w.ball.pos;
    let c = this.minor;
    if (!c || w.time - c.incident.t > 3) {
      const near = (team: TeamId): Player =>
        w.players
          .filter((p) => p.team === team && !p.sentOff && !p.isGK)
          .sort((p, q) => hyp(p.pos.x - b.x, p.pos.z - b.z) - hyp(q.pos.x - b.x, q.pos.z - b.z))[0];
      const poss = w.possessionTeam ?? 0;
      const off = near(opp(poss)),
        vic = near(poss);
      const incident: Incident = {
        id: -1,
        t: w.time - 0.5,
        kind: 'phantom',
        offender: off.id,
        victim: vic.id,
        x: (off.pos.x + vic.pos.x) / 2,
        y: 0.5,
        z: (off.pos.z + vic.pos.z) / 2,
        touchedBall: false,
        ballFirst: false,
        gapMs: 0,
        part: 'torso',
        tool: 'hand',
        impact: 0,
        behind: 0,
        victimHadBall: true,
        victimFell: false,
        inBox: w.inPenaltyArea(off.pos.x, off.pos.z, off.team),
        promising: false,
        clearChance: false,
        armOut: 0,
        kickDistance: 99,
      };
      c = { incident, verdict: judge(incident), possession: poss, flagged: true };
    }
    c.flagged = true;
    this.openCase(c);
    return c;
  }

  private openCase(c: Case): void {
    this.minor = null;
    this.busy = true;
    if (!c.bait) this.since = 0; // the crowd's appeals come on top of the real incidents
    if (c.flagged) this.focus = { x: c.incident.x, z: c.incident.z };
    this.onCase(c);
  }

  /** Whistle (or don't) for an incident: the restart only. `review` = changing an earlier decision. */
  applyDecision(c: Case, call: Call, against: number, review = false): void {
    this.busy = false;
    this.focus = null;
    const p = this.world.players[against];
    const live = this.phase === 'playing' || this.phase === 'stoppage' || this.phase === 'restart';
    if (call === 'playOn') {
      if (review && live) this.awardRestart(this.freeKick(c.incident, c.possession, true));
      return;
    }
    if (live) {
      const team = opp(p.team);
      if (c.incident.kind === 'backPass') {
        this.awardRestart(this.boxFreeKick(c.incident, team));
        return;
      }
      this.stats[p.team].fouls++;
      const w = this.world;
      const pen = c.incident.kind !== 'dive' && w.inPenaltyArea(c.incident.x, c.incident.z, p.team);
      this.awardRestart(
        pen
          ? { type: 'penalty', team, x: w.attackDir(team) * (this.pitch.length / 2 - this.pitch.penaltySpot), z: 0, takerId: -1 }
          : this.freeKick(c.incident, team, c.incident.kind === 'dive'),
      );
    }
  }

  /** Make a card official. Kept separate from the whistle, so a video review can still change it. */
  showCard(id: number, card: 'yellow' | 'red'): void {
    const p = this.world.players[id];
    const wasOff = p.sentOff;
    // No substitute keepers in this engine, so a keeper's red is shown as a yellow (upstream's rule).
    this.applySanction(id, p.isGK && card === 'red' ? 'yellow' : card);
    // Upstream parks sent-off players beside the pitch, where its AI still sees them as someone to pass to
    // (one match became an endless run of throw-ins to a dismissed player). Down the tunnel instead.
    if (card === 'red' || (p.sentOff && !wasOff)) this.reds[p.team]++;
    if (p.sentOff) p.place(p.team === 0 ? -95 : 95, -95, 0);
  }

  private freeKick(i: { x: number; z: number }, team: TeamId, indirect: boolean): RestartInfo {
    const L = this.pitch.length / 2 - 1,
      W = this.pitch.width / 2 - 1;
    return { type: 'freeKick', team, x: clamp(i.x, -L, L), z: clamp(i.z, -W, W), takerId: -1, indirect };
  }

  /** Indirect, where the keeper handled it. Inside the goal area it moves out to that area's edge (Law 13). */
  private boxFreeKick(i: { x: number; z: number }, team: TeamId): RestartInfo {
    const dir = this.world.attackDir(team),
      edge = this.pitch.length / 2 - this.pitch.goalAreaDepth;
    const r = this.freeKick(i, team, true);
    if (Math.abs(r.z) < this.pitch.goalAreaWidth / 2 && r.x * dir > edge) r.x = edge * dir;
    return r;
  }

  private awardRestart(r: RestartInfo): void {
    this.hold = true;
    this.fromLine = true;
    this.stopPlay(r, '', 'info');
    this.fromLine = false;
  }

  managerOff(t: TeamId): boolean {
    return this.managerCards[t] >= 2;
  }
  /** Caution a manager. True if that was his second, and he has to go. */
  bookManager(t: TeamId): boolean {
    if (this.managerOff(t) || ++this.managerCards[t] < 2) return false;
    return true; // the scoreboard counts players only
  }

  protected override stopPlay(r: RestartInfo, text: string, kind: 'info' | 'big', decision?: string): void {
    this.counter.stop();
    this.ghost.cancel();
    this.refWorld.resetContacts();
    // A keeper holding the ball puts it down; left to himself he would clear it upfield after the whistle.
    const b = this.world.ball;
    if (b.heldBy !== null) {
      const p = this.world.players[b.heldBy];
      b.heldBy = null;
      p.noControl = 1;
      b.vel.set(Math.cos(p.facing) * 1.6, 0.3, Math.sin(p.facing) * 1.6);
    }
    super.stopPlay(r, text, kind, decision);
  }

  protected override beginRestart(r: RestartInfo): void {
    super.beginRestart(r);
    const taker = this.world.players[r.takerId];
    const goalLine = this.pitch.length / 2,
      dir = this.world.attackDir(r.team);
    if (r.type === 'freeKick' && r.x * dir > goalLine - 10) {
      // Too close to goal for the full distance: defenders stand on the line between the posts instead (Law 13).
      const back = this.world.players.filter((p) => p.team !== r.team && !p.sentOff && p.pos.x * dir > goalLine - 0.3);
      back.sort((a, b) => a.pos.z - b.pos.z);
      back.forEach((p, k) => p.place((goalLine - 0.25) * dir, ((k + 0.5) / back.length - 0.5) * (this.pitch.goalWidth - 0.6), dir > 0 ? Math.PI : 0));
    }
    // Throwers start a couple of steps behind the line, for a run-up.
    if (r.type === 'throwIn' && taker) taker.place(r.x, Math.sign(r.z) * (this.pitch.width / 2 + 1.35), taker.facing);
  }

  // ------------------------------------------------------------------ line calls

  protected override ballOut(side: boolean): void {
    if (this.ghost.active) return;
    const ball = this.world.ball;
    super.ballOut(side);
    if (this.fromLine || !this.pendingRestart) return;
    const truth = this.pendingRestart;
    const L2 = this.pitch.length / 2,
      W2 = this.pitch.width / 2;
    const end = Math.sign(ball.pos.x) || 1,
      wide = Math.sign(ball.pos.z) || 1;
    let other: RestartInfo;
    if (truth.type === 'throwIn') other = { ...truth, team: opp(truth.team) };
    else if (truth.type === 'corner')
      other = { type: 'goalKick', team: opp(truth.team), x: end * (L2 - this.pitch.goalAreaDepth), z: wide * this.pitch.goalAreaWidth * 0.25, takerId: -1 };
    else other = { type: 'corner', team: opp(truth.team), x: end * (L2 - 0.4), z: wide * (W2 - 0.4), takerId: -1 };
    // Tight touches are where assistants get it wrong.
    const near = this.world.players.some((p) => {
      const last = this.lastTouchSeen === null ? null : this.world.players[this.lastTouchSeen];
      return !!last && p.team !== last.team && !p.sentOff && hyp(p.pos.x - this.touchX, p.pos.z - this.touchZ) < 3;
    });
    const wrong = this.dice.chance((1 - this.level.assistants) * (near ? 1.7 : 0.35));
    this.openLine({
      kind: truth.type === 'throwIn' ? 'throwIn' : 'cornerOrGoalKick',
      truth,
      other,
      claim: wrong ? 'other' : 'truth',
      t: this.lastTouchAt,
      x: this.touchX,
      z: this.touchZ,
    });
  }

  private openLine(l: LineCall): void {
    this.hold = true;
    this.officials.clearSignals();
    const r = l.claim === 'truth' ? l.truth : l.other;
    const at = this.world.ball.pos.x;
    if (l.kind === 'offside') {
      if (l.claim === 'truth') this.officials.flag('offside', at, l.x, l.z, 6);
    } else if (r.type === 'throwIn') this.officials.flag('throwIn', at, this.world.attackDir(r.team), 0, 6);
    else if (r.type === 'corner') this.officials.flag('corner', at, Math.sign(at), Math.sign(l.z || 1), 6);
    else this.officials.flag('goalKick', at, -Math.sign(at), 0, 6);
    this.onLine(l);
  }

  /** The ball has come down off the bar. The referee stops play and has to say whether it was in. */
  private goalLine(f: GoalLineFacts): void {
    if (this.phase !== 'playing') return;
    const defending = opp(f.team);
    const kick: RestartInfo = {
      type: 'goalKick',
      team: defending,
      x: Math.sign(f.x) * (this.pitch.length / 2 - this.pitch.goalAreaDepth),
      z: Math.sign(f.z || 1) * this.pitch.goalAreaWidth * 0.25,
      takerId: -1,
    };
    this.awardRestart(kick);
    // The linesman was far away, and it was very close.
    const wrong = this.dice.chance(f.cm < 6 ? 0.42 : 0.28);
    this.officials.clearSignals();
    this.onLine({ kind: 'goalLine', truth: kick, other: kick, claim: wrong ? 'other' : 'truth', t: this.world.time - 0.5, x: f.x, z: f.z, goal: f });
  }
  protected override onGoal(team: TeamId): void {
    if (!this.ghost.active) super.onGoal(team);
  }

  /** Award one side of a line call. */
  applyLine(l: LineCall, give: 'truth' | 'other'): void {
    if (this.phase !== 'stoppage') return;
    if (l.goal) {
      if ((give === 'truth') !== l.goal.over) return; // no goal: the goal kick stands
      this.pendingRestart = null;
      this.hold = false;
      this.world.lastTouchId = l.goal.shooter;
      this.world.lastTouchTeam = l.goal.team;
      super.onGoal(l.goal.team);
      return;
    }
    this.pendingRestart = give === 'truth' ? l.truth : l.other;
    this.officials.clearSignals();
  }

  private notePass(id: number, kind: string): void {
    const w = this.world,
      p = w.players[id];
    if (kind === 'touch' || this.phase !== 'playing') return;
    const dir = w.attackDir(p.team);
    const line = Math.max(w.ball.pos.x * dir, offsideLine(w.players, p.team, dir));
    const margins = new Map<number, number>();
    for (const q of w.players) if (q.team === p.team && q !== p && !q.sentOff && !q.isGK && q.pos.x * dir > 0) margins.set(q.id, q.pos.x * dir - line);
    this.pass = { t: w.time, team: p.team, lineX: line * dir, margins };
  }

  protected override offsideOffence(p: Player): void {
    const from = this.pass;
    super.offsideOffence(p);
    const truth = this.pendingRestart;
    if (!truth) return;
    this.openLine({
      kind: 'offside',
      truth,
      other: this.freeKick({ x: p.pos.x, z: p.pos.z }, p.team, true),
      claim: 'truth',
      t: from?.t ?? this.world.time,
      x: p.pos.x,
      z: p.pos.z,
      lineX: from?.lineX,
    });
  }

  /** Now and then the flag goes up for a forward who was just onside. */
  private maybeFalseFlag(id: number): void {
    const f = this.pass,
      w = this.world,
      p = w.players[id];
    if (!f || this.phase !== 'playing' || this.busy || p.team !== f.team || w.time - f.t > 3) return;
    const m = f.margins.get(id);
    if (m === undefined || m > 0.15 || m < -1.3 || !this.dice.chance((1 - this.level.assistants) * 1.6)) return;
    const dir = w.attackDir(p.team);
    if (inOffsidePosition(p, w.players, -99 * dir, dir, 99)) return;
    const offside = this.freeKick({ x: p.pos.x, z: p.pos.z }, opp(p.team), true);
    this.awardRestart(offside);
    this.openLine({ kind: 'offside', truth: { ...offside, team: p.team }, other: offside, claim: 'other', t: f.t, x: p.pos.x, z: p.pos.z, lineX: f.lineX });
  }

  // ------------------------------------------------------------------ the match director

  protected override adjustCommands(cmds: PlayerCommand[], dt: number): void {
    if (this.protest) this.runProtest(cmds, dt);
    const w = this.refWorld;
    // A taker with nobody sensible to aim at would wait forever; after a while he just hits it long.
    if (this.phase === 'restart' && this.phaseTime > 9 && this.restart) {
      const dir = w.attackDir(this.restart.team);
      cmds[this.restart.takerId].kick = { kind: 'lob', power: 0.7, dir: { x: dir, z: this.restart.z > 0 ? -0.3 : 0.3 } };
    }
    if (this.phase !== 'playing') return;
    if (!this.busy) this.since += dt;
    const { interval, rash } = this.level;
    const hunger = clamp((this.since - interval * 0.45) / (interval * 0.55), 0, 1);
    for (const t of [0, 1] as const) w.rashness[t] = this.busy || this.since < 4 ? 0.02 : clamp(rash * 0.6 + this.anger[t] * 0.003 + hunger * 0.45, 0, 1);
    // Sliding in is the exception. Most challenges stay on their feet.
    for (const p of w.players) if (cmds[p.id].tackle === 'slide' && this.dice.chance(0.75)) cmds[p.id].tackle = 'stand';
    if (!this.busy) this.attack.update(cmds, dt);
    if (this.busy) this.counter.stop();
    else this.counter.update(cmds, dt);
    if (this.level.bias && !this.busy) this.stageBait();
    if (!this.busy && !this.level.oldLaws) this.stageBackPass(cmds);
    if (!this.busy) this.ghost.update(cmds, dt, this.clock, this.eye);
    if (this.counter.team !== null) return; // a break is an event of its own
    if (hunger > 0.5 && !this.busy) this.closeDown(cmds);
    this.tick -= dt;
    if (this.tick > 0 || hunger <= 0 || this.busy) return;
    this.tick = 0.12;
    if (this.dice.chance(0.12 + hunger * 0.5)) this.stir(cmds);
  }

  /** In a quiet spell the nearest defender presses hard, so chances for contact keep coming. */
  private closeDown(cmds: PlayerCommand[]): void {
    const w = this.world,
      c = w.controller;
    if (!c || c.isGK) return;
    let o: Player | null = null,
      bd = 14;
    for (const p of w.players) {
      if (p.team === c.team || p.isGK || p.sentOff || p.locked) continue;
      const d = hyp(p.pos.x - c.pos.x, p.pos.z - c.pos.z);
      if (d < bd) {
        bd = d;
        o = p;
      }
    }
    if (!o || bd < 1.2) return;
    cmds[o.id].move.set((c.pos.x + c.vel.x * 0.25 - o.pos.x) / bd, (c.pos.z + c.vel.z * 0.25 - o.pos.z) / bd);
    cmds[o.id].sprint = true;
  }

  /** Look for something that could plausibly happen right now, and nudge a player into it. */
  private stir(cmds: PlayerCommand[]): void {
    const w = this.refWorld,
      ball = w.ball,
      mix = this.level.mix;
    const c = w.controller;
    const options: Array<[number, () => void]> = [];
    if (c && !c.isGK && c.anim === Anim.Locomotion && ball.heldBy === null) {
      for (const o of w.players) {
        if (o.team === c.team || o.isGK || o.sentOff || o.locked) continue;
        const d = hyp(c.pos.x - o.pos.x, c.pos.z - o.pos.z);
        if (d > 3.4) continue;
        const lead = clamp(d / 9, 0.05, 0.35);
        const aim = Math.atan2(c.pos.z + c.vel.z * lead - o.pos.z, c.pos.x + c.vel.x * lead - o.pos.x);
        const behind = Math.cos(c.facing) * Math.cos(aim) + Math.sin(c.facing) * Math.sin(aim);
        const tackle = (kind: 'slide' | 'stand') => () => {
          o.facing = aim;
          cmds[o.id].tackle = kind;
        };
        if (d > 1.6) options.push([mix.slide * (d < 2.6 ? 1 : 0.5), tackle('slide')]);
        if (d < 1.9) options.push([mix.tackle, tackle('stand')]);
        if (d > 0.7 && d < 2.6)
          options.push([
            mix.charge * (behind > 0.6 ? 0.6 : 1),
            () => {
              o.facing = aim;
              w.startAct('barge', o, c, 3 + this.dice.next() * 4, 0.6);
            },
          ]);
        if (d < 1.25 && behind > 0.2) {
          options.push([
            mix.push,
            () => {
              o.facing = aim;
              w.startAct('push', o, c, 3 + this.dice.next() * 6);
            },
          ]);
          options.push([
            mix.hold,
            () => {
              o.facing = aim;
              w.startAct('hold', o, c, 2.5 + this.dice.next() * 4, 0.7);
            },
          ]);
        }
        if (d < 1.1)
          options.push([
            mix.elbow * 0.6,
            () => {
              o.facing = aim;
              w.startAct('elbow', o, c, 3 + this.dice.next() * 6, 0.45);
            },
          ]);
        if (d < 1.5 && d > 0.75 && c.speed > 3) options.push([mix.dive, () => w.dive(c, o)]);
      }
    } else if (this.dice.chance(mix.handball * 0.11) && !c && ball.heldBy === null && ball.speed > 7 && ball.pos.y > 0.35) {
      for (const p of w.players) {
        if (p.isGK || p.sentOff || p.locked || p.team === w.possessionTeam) continue;
        // Will the ball pass within arm's reach in the next few tenths?
        for (let t = 0.06; t < 0.34; t += 0.04) {
          const bx = ball.pos.x + ball.vel.x * t - p.pos.x - p.vel.x * t,
            bz = ball.pos.z + ball.vel.z * t - p.pos.z - p.vel.z * t;
          const by = ball.pos.y + ball.vel.y * t - 4.9 * t * t;
          if (hyp(bx, bz) < 0.85 && by > 0.6 && by < 2.1) {
            options.push([mix.handball * 3, () => w.startAct('arm', p, null, 0, t + 0.25)]);
            break;
          }
        }
      }
    }
    if (!options.length) return;
    let r = this.dice.next() * options.reduce((a, [k]) => a + k, 0);
    for (const [k, run] of options)
      if ((r -= k) <= 0) {
        run();
        return;
      }
  }

  // ------------------------------------------------------------------ arguments

  /** Players of a team surround the referee, or their manager lets rip. */
  startProtest(team: TeamId, heat: number, kind: Protest['kind']): Protest {
    if (kind === 'manager' && this.managerOff(team)) kind = 'players'; // he's in the dressing room
    const e = this.eye;
    const n = kind === 'manager' ? 0 : heat > 0.7 ? 5 : heat > 0.4 ? 4 : 3;
    const ids = this.world.players
      .filter((p) => p.team === team && !p.isGK && !p.sentOff && p.anim !== Anim.Fallen)
      .sort((a, b) => hyp(a.pos.x - e.x, a.pos.z - e.z) - hyp(b.pos.x - e.x, b.pos.z - e.z))
      .slice(0, n)
      .map((p) => p.id);
    const arms = ids.map((id) => {
      const a: LimbTarget[] = [
        { limb: 'armL', x: 0, y: 0, z: 0, w: 0 },
        { limb: 'armR', x: 0, y: 0, z: 0, w: 0 },
      ];
      this.refWorld.limbTargets[id].push(...a);
      return a;
    });
    this.hold = true;
    return (this.protest = { kind, team, heat, count: ++this.protests[team], ids, arms, t: 0 });
  }

  endProtest(): void {
    const p = this.protest;
    if (!p) return;
    p.ids.forEach((id, k) => {
      const l = this.refWorld.limbTargets[id];
      for (const a of p.arms[k]) if (l.includes(a)) l.splice(l.indexOf(a), 1);
    });
    this.protest = null;
  }

  private runProtest(cmds: PlayerCommand[], dt: number): void {
    const pr = this.protest!;
    const e = this.eye;
    pr.t += dt;
    if (!pr.ids.length) return;
    // A fan in front of the referee, centred on where they come from.
    const lead = this.world.players[pr.ids[0]];
    const base = Math.atan2(lead.pos.z - e.z, lead.pos.x - e.x);
    pr.ids.forEach((id, k) => {
      const p = this.world.players[id],
        c = cmds[id];
      const side = k === 0 ? 0 : k % 2 ? 1 : -1;
      const ang = base + side * (0.42 + 0.12 * k);
      // They crowd in, and the front man jabs forward as he shouts.
      const lunge = Math.max(0, Math.sin(pr.t * (2.1 + k * 0.4) + k)) * 0.28 * pr.heat;
      const r = 2.0 + (k > 0 ? 0.3 : 0) - pr.heat * 0.3 - lunge;
      const dx = e.x + Math.cos(ang) * r - p.pos.x,
        dz = e.z + Math.sin(ang) * r - p.pos.z;
      const d = hyp(dx, dz);
      c.kick = c.tackle = null;
      c.sprint = d > 2.5;
      if (d > 0.35) c.move.set((dx / d) * Math.min(1, 0.3 + d * 0.25), (dz / d) * Math.min(1, 0.3 + d * 0.25));
      else c.move.set(0, 0);
      c.face?.set(e.x - p.pos.x, e.z - p.pos.z);
      p.gesture = Gesture.None;
      const fx = Math.cos(p.facing),
        fz = Math.sin(p.facing);
      const near = clamp((3.6 - hyp(e.x - p.pos.x, e.z - p.pos.z)) / 1, 0, 1);
      const beat = pr.t * (5.2 + pr.heat * 4) + k * 2.1;
      pr.arms[k].forEach((a, j) => {
        const s = j ? -1 : 1;
        const wave = Math.sin(beat + j * 0.7) * (0.13 + pr.heat * 0.16);
        if (j === 0 && k % 2 === 0) {
          // A finger pointed in the referee's face.
          const jab = 0.5 + 0.12 * Math.sin(beat * 0.8);
          a.x = p.pos.x + fx * jab;
          a.z = p.pos.z + fz * jab;
          a.y = 1.42 + 0.05 * Math.sin(beat);
          a.w = near;
          return;
        }
        a.x = p.pos.x + fx * 0.42 + fz * s * (0.26 + 0.1 * Math.sin(beat * 0.5));
        a.z = p.pos.z + fz * 0.42 - fx * s * (0.26 + 0.1 * Math.sin(beat * 0.5));
        a.y = 1.12 + pr.heat * 0.12 + wave;
        a.w = near * (k % 2 === 1 && j === 1 ? 0.4 : 0.95);
      });
    });
  }

  // ------------------------------------------------------------------ the referee's legs

  /** Keeps the referee close, side-on to play and out of the passing lanes. */
  private moveReferee(dt: number): void {
    const e = this.eye,
      w = this.world,
      b = w.ball.pos;
    const L2 = this.pitch.length / 2 - 2,
      W2 = this.pitch.width / 2 - 2;
    let tx: number,
      tz: number,
      top = 6.8;
    if (this.ghost.spot) {
      // Get level with the line, wide enough to see along it.
      const g = this.ghost.spot;
      tx = g.x - Math.sign(g.x) * 2;
      tz = g.z + (e.z > g.z ? 1 : -1) * 12;
      top = 10;
      dt = Math.min(dt / this.ghost.slow, dt * 3); // he keeps running while time slows
    } else if (this.protest) {
      tx = e.x;
      tz = e.z;
    } else if (this.ghost.brewing) {
      // A good referee sees the shot coming and is already on his way to the goal line.
      tx = Math.sign(b.x) * (L2 - 1);
      tz = (Math.abs(e.z) > 3 ? Math.sign(e.z) : b.z > 0 ? -1 : 1) * 12.5;
      top = 9;
    } else if (this.focus) {
      const f = this.focus;
      const d = hyp(e.x - f.x, e.z - f.z) || 1;
      const r = 5.2;
      tx = f.x + ((e.x - f.x) / d) * r;
      tz = f.z + ((e.z - f.z) / d) * r;
      top = 8;
    } else {
      const dir = w.possessionTeam === null ? 0 : w.attackDir(w.possessionTeam);
      const side = b.z > 0 ? -1 : 1;
      tx = b.x - dir * 4.5;
      tz = b.z + side * 7.6;
      const far = hyp(tx - e.x, tz - e.z);
      if (far > 14) top = 9;
    }
    tx = clamp(tx, -L2, L2);
    tz = clamp(tz, -W2, W2);
    const dx = tx - e.x,
      dz = tz - e.z,
      d = hyp(dx, dz);
    const want = d < 0.4 ? 0 : Math.min(top, d * 1.1);
    const k = Math.min(1, dt * 3.2);
    e.vx += ((d > 1e-6 ? dx / d : 0) * want - e.vx) * k;
    e.vz += ((d > 1e-6 ? dz / d : 0) * want - e.vz) * k;
    e.x += e.vx * dt;
    e.z += e.vz * dt;
    // Step around players rather than through them.
    if (!this.protest)
      for (const p of w.players) {
        const px = e.x - p.pos.x,
          pz = e.z - p.pos.z,
          pd = hyp(px, pz);
        if (pd < 1.3 && pd > 1e-3) {
          e.x += (px / pd) * (1.3 - pd) * Math.min(1, dt * 8);
          e.z += (pz / pd) * (1.3 - pd) * Math.min(1, dt * 8);
        }
      }
    const r = this.officials.referee;
    r.x = e.x;
    r.z = e.z;
    r.vx = e.vx;
    r.vz = e.vz;
  }
}
