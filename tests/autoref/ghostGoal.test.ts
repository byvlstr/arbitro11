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
import { type LineCall, RefMatch } from '../../src/autoref/sim/refMatch';
import { CAREER } from '../../src/autoref/sim/stages';
import { BALL, SIM_DT } from '../../src/sim/config';

const stage = CAREER.find((s) => s.id === 'eng-ger-1966')!;

/** Play the 1966 match, always giving the same answer to goal-line calls. */
function play(seed: number, give: 'truth' | 'other'): { calls: LineCall[]; kinds: string[]; tops: number[] } {
  const m = new RefMatch({ seed }, stage.level);
  const calls: LineCall[] = [],
    kinds: string[] = [],
    tops: number[] = [];
  let deepest = 0,
    top = 0;
  m.onCase = (c) => {
    kinds.push(c.incident.kind);
    m.applyDecision(c, c.verdict.call, c.incident.offender);
    m.hold = false;
  };
  m.onLine = (l) => {
    const before = [...m.score];
    if (l.goal) {
      calls.push(l);
      tops.push(top);
      // What was reported is what the ball really did.
      const depth = (deepest - m.pitch.length / 2 - BALL.radius) * 100;
      expect(Math.abs(depth - (l.goal.over ? l.goal.cm : -l.goal.cm))).toBeLessThan(1.5);
    }
    m.applyLine(l, l.goal ? give : 'truth');
    m.hold = false;
    if (l.goal) {
      const given = (give === 'truth') === l.goal.over;
      expect(m.score[l.goal.team] - before[l.goal.team]).toBe(given ? 1 : 0);
      expect(m.phase).toBe(given ? 'goal' : 'stoppage');
    }
  };
  for (let i = 0; i < 120 * 420 && m.phase !== 'fullTime'; i++) {
    m.step(SIM_DT, null);
    if (m.ghost.active) {
      deepest = Math.max(deepest, Math.abs(m.world.ball.pos.x));
      top = Math.max(top, m.world.ball.pos.y);
    } else deepest = top = 0;
  }
  return { calls, kinds, tops };
}

describe('off the crossbar', () => {
  test('goal-line calls come up, land within centimetres, and the referee decides the score', () => {
    const all = [1, 2, 3, 4, 5, 6].map((s) => play(s, s % 2 ? 'truth' : 'other'));
    const calls = all.flatMap((a) => a.calls);
    expect(calls.length).toBeGreaterThanOrEqual(9);
    for (const c of calls) {
      expect(c.goal!.cm).toBeGreaterThanOrEqual(2);
      expect(c.goal!.cm).toBeLessThanOrEqual(16);
    }
    expect(new Set(calls.map((c) => c.goal!.over)).size).toBe(2);
    // Keepers could still pick up back-passes in 1966.
    expect(all.flatMap((a) => a.kinds)).not.toContain('backPass');
  }, 200000);
});
