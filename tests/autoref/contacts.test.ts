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

import { describe, expect, test } from 'vitest';
import { newHit, pointSegment, segmentSegment } from '../../src/autoref/sim/contact';
import { J, POSE, poseBody } from '../../src/autoref/sim/body';
import { RefMatch, Case, LineCall } from '../../src/autoref/sim/refMatch';
import { LEVELS } from '../../src/autoref/sim/stages';
import { Incident, judge } from '../../src/autoref/sim/verdict';
import { Style, markDecision } from '../../src/autoref/sim/scoring';
import { Anim, Player } from '../../src/sim/player';
import { SIM_DT } from '../../src/sim/config';

const base: Incident = {
  id: 1,
  t: 0,
  kind: 'tackle',
  offender: 3,
  victim: 14,
  x: 0,
  y: 0.2,
  z: 0,
  touchedBall: false,
  ballFirst: false,
  gapMs: 0,
  part: 'shin',
  tool: 'foot',
  impact: 5,
  behind: 0,
  victimHadBall: true,
  victimFell: true,
  inBox: false,
  promising: false,
  clearChance: false,
  armOut: 0,
  kickDistance: 99,
};
const run = (m: RefMatch, s: number, until?: () => boolean): void => {
  for (let i = 0; i < s / SIM_DT; i++) {
    m.step(SIM_DT, null);
    if (until?.()) return;
  }
};
/** A match in open play with everyone but two players out of the way. */
function duel(seed: number): { m: RefMatch; a: Player; b: Player } {
  const m = new RefMatch({ seed }, LEVELS.easy);
  run(m, 20, () => m.phase === 'playing');
  const a = m.world.players.find((p) => p.team === 0 && p.role === 'MID')!,
    b = m.world.players.find((p) => p.team === 1 && p.role === 'MID')!;
  for (const p of m.world.players) if (p !== a && p !== b) p.place(p.team === 0 ? -48 : 48, (p.id % 11) * 5 - 25, 0);
  return { m, a, b };
}

describe('contact geometry', () => {
  test('distances are exact', () => {
    const P = Float32Array.of(0, 0, 0, 0, 1, 0),
      Q = Float32Array.of(0.5, 0.5, -1, 0.5, 0.5, 1),
      h = newHit();
    expect(pointSegment(0.3, 0.5, 0.4, P, 0, 3, 0, h)).toBeCloseTo(0.5, 5);
    expect(segmentSegment(P, 0, 3, 0, Q, 0, 3, 0, h)).toBeCloseTo(0.5, 5);
    expect(h.nx).toBeCloseTo(1, 5);
  });
  test('a standing body has feet on the ground, a head at head height, and reaches where it is told', () => {
    const p = new Player(0, 0, 'MID', 8, 'Test', 0),
      out = new Float32Array(POSE);
    poseBody(p, out, 0, []);
    expect(out[J.ToeL * 3 + 1]).toBeLessThan(0.06);
    expect(out[J.Head * 3 + 1]).toBeGreaterThan(1.45);
    poseBody(p, out, 0, [{ limb: 'legR', x: 0.45, y: 0.12, z: 0.1, w: 1 }]);
    expect(Math.hypot(out[J.AnkleR * 3] - 0.45, out[J.AnkleR * 3 + 1] - 0.12, out[J.AnkleR * 3 + 2] - 0.1)).toBeLessThan(0.22);
  });
});

describe('tackles', () => {
  test('which came first, ball or man, is measured, and both orders happen', () => {
    let ballFirst = 0,
      manOnly = 0,
      clean = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const { m, a, b } = duel(seed);
      const w = m.refWorld;
      a.place(0, 0, 0);
      b.place(1.9, 0.5, Math.atan2(-0.5, -1.9));
      a.vel.set(3, 0);
      w.ball.reset(0.55, 0);
      w.controllerId = a.id;
      w.possessionTeam = 0;
      let seen: Incident | null = null;
      w.onIncident = (i) => {
        seen ??= i;
      };
      w.rashness[1] = 0.6;
      b.setAnim(Anim.Slide, 1);
      b.vel.set(Math.cos(b.facing) * 7, Math.sin(b.facing) * 7);
      b.tackleHit = false;
      run(m, 0.75);
      const i = seen as Incident | null;
      if (!i) clean++;
      else if (i.ballFirst) {
        ballFirst++;
        expect(i.gapMs).toBeGreaterThanOrEqual(0);
        expect(i.touchedBall).toBe(true);
      } else manOnly++;
      if (i) {
        expect(i.impact).toBeGreaterThan(1);
        expect(i.impact).toBeLessThanOrEqual(12);
        expect(i.y).toBeLessThan(1);
      }
    }
    expect(ballFirst).toBeGreaterThan(4);
    expect(manOnly).toBeGreaterThan(8);
    expect(ballFirst + manOnly + clean).toBe(60);
  });
  test('the ball bounces off the leg it hits, and off an outstretched arm it is a handball', () => {
    let hands = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const { m, a, b } = duel(seed);
      const w = m.refWorld;
      a.place(-30, 20, 0);
      b.place(0, 0, Math.PI);
      w.controllerId = null;
      b.fooled = 1; // stands his ground
      w.ball.reset(-5, 0.6, 1.25);
      w.ball.vel.set(19, 1.2, 0);
      w.lastKick = { playerId: a.id, team: 0, kind: 'shot', time: w.time - 1, power: 1, fromX: -14, fromZ: 0, onTarget: false } as never;
      let arm: Incident | null = null;
      w.onIncident = (i) => {
        if (i.kind === 'handball') arm = i;
      };
      w.startAct('arm', b, null, 0, 0.6);
      run(m, 0.45);
      const i = arm as Incident | null;
      if (i) {
        hands++;
        expect(i.offender).toBe(b.id);
        expect(i.armOut).toBeGreaterThan(0.2);
      }
    }
    expect(hands).toBeGreaterThan(5);
  });
});

describe('verdicts and marks', () => {
  test('the facts decide', () => {
    expect(judge({ ...base, ballFirst: true, touchedBall: true, impact: 3 }).call).toBe('playOn');
    expect(['foul', 'warning']).toContain(judge({ ...base, impact: 4 }).call);
    expect(judge({ ...base, impact: 9, kind: 'slide', behind: 1, part: 'knee' }).level).toBeGreaterThan(3);
    expect(judge({ ...base, impact: 5, clearChance: true }).call).toBe('red');
    expect(judge({ ...base, kind: 'handball', armOut: 0 }).call).toBe('playOn');
    expect(judge({ ...base, kind: 'handball', armOut: 1 }).call).toBe('foul');
  });
  test('a red for a tap is a disaster; one step strict is forgiven when it is your style', () => {
    const tap = { ...base, impact: 3 },
      v = judge(tap);
    expect(markDecision('red', 3, tap, v, new Style(), 1).points).toBeLessThanOrEqual(-300);
    const strict = new Style();
    for (let k = 0; k < 4; k++) strict.add(0.9);
    const fresh = markDecision('warning', 3, base, { ...v, level: 1.05 }, new Style(), 0).points;
    expect(markDecision('warning', 3, base, { ...v, level: 1.05 }, strict, 0).points).toBeGreaterThan(fresh);
  });
});

describe('decisions reach the pitch', () => {
  const open = (seed: number): { m: RefMatch; c: Case } => {
    const m = new RefMatch({ seed }, LEVELS.easy);
    run(m, 12, () => m.phase === 'playing');
    const off = m.world.players.find((p) => p.team === 1 && p.role === 'DEF')!,
      vic = m.world.players.find((p) => p.team === 0 && p.role === 'FWD')!;
    const i = { ...base, offender: off.id, victim: vic.id, x: m.world.attackDir(0) * 45, z: 3, inBox: true };
    return { m, c: { incident: i, verdict: judge(i), possession: 0, flagged: true } };
  };
  test('a foul in the box is a penalty, and it gets taken', () => {
    const { m, c } = open(3);
    m.applyDecision(c, 'foul', c.incident.offender);
    m.hold = false;
    run(m, 3, () => m.phase === 'restart');
    expect(m.restart?.type).toBe('penalty');
    expect(m.restart?.team).toBe(0);
    run(m, 15, () => m.phase !== 'restart');
    expect(m.phase).not.toBe('restart');
  });
  test('a second yellow sends the player off', () => {
    const { m, c } = open(4);
    m.showCard(c.incident.offender, 'yellow');
    expect(m.world.players[c.incident.offender].sentOff).toBe(false);
    m.showCard(c.incident.offender, 'yellow');
    expect(m.world.players[c.incident.offender].sentOff).toBe(true);
    expect(m.world.players[c.incident.offender].pos.z).toBeLessThan(-60); // out of passing range
  });
  test('offside waits for the referee, who can overrule it', () => {
    const m = new RefMatch({ seed: 5 }, LEVELS.easy);
    let line: LineCall | null = null;
    m.onLine = (l) => {
      line = l;
    };
    run(m, 12, () => m.phase === 'playing');
    const fwd = m.world.players.find((p) => p.team === 0 && p.role === 'FWD')!;
    (m as unknown as { offsideOffence(p: Player): void }).offsideOffence(fwd);
    const l = line as LineCall | null;
    expect(l?.kind).toBe('offside');
    run(m, 2);
    expect(m.phase).toBe('stoppage'); // still waiting
    m.applyLine(l!, 'other');
    m.hold = false;
    run(m, 3, () => m.phase === 'restart');
    expect(m.restart?.team).toBe(0);
  });
  test('the same seed always gives the same match', () => {
    const play = (): string => {
      const m = new RefMatch({ seed: 21 }, LEVELS.normal);
      const seen: string[] = [];
      m.onCase = (c) => {
        seen.push(`${c.incident.kind}${c.incident.impact.toFixed(4)}`);
        m.applyDecision(c, 'playOn', c.incident.offender);
      };
      m.onLine = (l) => {
        m.applyLine(l, 'truth');
        m.hold = false;
      };
      run(m, 60);
      return seen.join() + m.world.ball.pos.x.toFixed(6);
    };
    expect(play()).toBe(play());
  });
});
