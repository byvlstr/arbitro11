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
import { type Case, RefMatch } from '../../src/autoref/sim/refMatch';
import { CAREER, LEVELS, DifficultyName } from '../../src/autoref/sim/stages';
import { Report, Session, SessionHost } from '../../src/autoref/session';
import { CALLS, Call } from '../../src/autoref/sim/verdict';
import { SIM_DT } from '../../src/sim/config';
import { NATIONS } from '../../src/sim/nations';
import { standardPad } from '../../src/autoref/input';
import { Incident, judge } from '../../src/autoref/sim/verdict';
import { markDecision, Style } from '../../src/autoref/sim/scoring';
import { RANKING_POINTS, power } from '../../src/autoref/sim/strength';
import type { Action } from '../../src/autoref/input';

type Bot = (s: Session, truth: Call, rnd: () => number) => Action;
/** Play a whole match with a scripted referee. */
function referee(seed: number, level: DifficultyName, bot: Bot, useVar = false): { report: Report; steps: number; session: Session; modes: Set<string> } {
  let r = seed * 7919;
  const rnd = (): number => (r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const match = new RefMatch({ seed }, LEVELS[level]);
  let report: Report | null = null;
  const modes = new Set<string>();
  const nop = (): void => {};
  const host: SessionHost = {
    modeChanged: (m) => void modes.add(m),
    appeal: nop,
    decided: nop,
    lineCalled: nop,
    lineResolved: nop,
    reveal: nop,
    protestStarted: nop,
    protestAnswered: nop,
    reviewStarted: nop,
    finished: (x) => {
      report = x;
    },
  };
  const s = new Session(match, host, rnd);
  let steps = 0,
    wait = 0;
  while (!report && steps < 120 * 1500) {
    steps++;
    if (s.timeScale === 1 || steps % 5 === 0) match.step(SIM_DT, null);
    s.update(SIM_DT);
    // Referees who know what they're doing also whistle what nobody flagged.
    const seen = (s as unknown as { spotted: Case | null }).spotted;
    if (s.mode === 'play' && seen && (bot === perfect || bot === strict) && seen.verdict.level >= 0.75) s.act('whistle');
    wait = s.mode === 'play' ? 0 : wait + SIM_DT;
    if (wait < 0.9) continue;
    wait = 0;
    if (useVar && s.canReview && rnd() < 0.5) {
      s.act('var');
      continue;
    }
    if (s.mode === 'decide' || s.reviewing === 'case') {
      const c = s.case;
      if (c && c.incident.kind === 'dive' && bot === perfect) {
        s.act('playOn');
        continue;
      }
      s.act(bot(s, c?.verdict.call ?? 'foul', rnd));
    } else if (s.mode === 'line' || s.reviewing === 'line') s.act(bot === perfect && s.line?.claim === 'other' ? 'foul' : 'confirm');
    else if (s.mode === 'protest') s.act(rnd() < 0.5 ? 'playOn' : 'foul');
  }
  expect(report, `match ${seed} never finished (mode ${s.mode}, phase ${match.phase})`).not.toBeNull();
  return { report: report!, steps, session: s, modes };
}
const perfect: Bot = (_s, truth) => truth;
const strict: Bot = (_s, truth) => CALLS[Math.min(4, CALLS.indexOf(truth) + 1)];
const random: Bot = (_s, _t, rnd) => CALLS[Math.floor(rnd() * 5)];
const redHappy: Bot = () => 'red';

describe('whole matches', () => {
  test('better refereeing earns better ratings', () => {
    const avg = (b: Bot): number => [1, 2, 3, 4, 5, 6, 7, 8].reduce((a, s) => a + referee(s, 'easy', b).report.rating, 0) / 8;
    const [p, s, r, red] = [avg(perfect), avg(strict), avg(random), avg(redHappy)];
    expect(p).toBeGreaterThan(s);
    expect(s).toBeGreaterThan(r);
    expect(r).toBeGreaterThan(red);
    expect(p).toBeGreaterThan(8);
    expect(red).toBeLessThan(3.5);
  }, 400000);
  test('every match finishes at every level, with reviews and arguments', () => {
    const seen = new Set<string>();
    for (const lv of Object.keys(LEVELS) as DifficultyName[])
      for (let seed = 11; seed < 15; seed++) {
        const { report, modes, session } = referee(seed, lv, random, true);
        modes.forEach((m) => seen.add(m));
        expect(report.log.length).toBeGreaterThan(3);
        expect(session.reviews).toBeGreaterThanOrEqual(0);
      }
    for (const m of ['decide', 'stand', 'protest', 'line', 'review', 'over']) expect(seen).toContain(m);
  }, 200000);
});

describe("the referee's own whistle", () => {
  const setup = (seed: number): { m: RefMatch; s: Session; shown: number[] } => {
    const m = new RefMatch({ seed }, { ...LEVELS.easy, flagged: 0 });
    const shown: number[] = [];
    const nop = (): void => {};
    const s = new Session(
      m,
      {
        modeChanged: nop,
        appeal: nop,
        decided: nop,
        lineCalled: nop,
        lineResolved: nop,
        reveal: (k) => void shown.push(k.points),
        protestStarted: nop,
        protestAnswered: nop,
        reviewStarted: nop,
        finished: nop,
      },
      () => 0.99,
    );
    return { m, s, shown };
  };
  const play = (m: RefMatch, s: Session, secs: number, until: () => boolean): boolean => {
    for (let i = 0; i < secs / SIM_DT; i++) {
      m.step(SIM_DT, null);
      s.update(SIM_DT);
      if (s.mode === 'line') s.act('confirm');
      if (until()) return true;
    }
    return false;
  };
  const spotted = (s: Session): unknown => (s as unknown as { spotted: unknown }).spotted;

  test('works at any time in play, and whistling for nothing costs points', () => {
    const { m, s, shown } = setup(3);
    play(m, s, 20, () => m.phase === 'playing' && m.world.time > 3 && !m.busy);
    m.minor = null;
    expect(s.act('whistle')).toBe(true);
    expect(s.mode).toBe('decide');
    expect(s.case?.incident.kind).toBe('phantom');
    s.timer -= 1;
    s.act('foul');
    play(m, s, 6, () => shown.length > 0);
    expect(shown[0]).toBeLessThan(0);
  });
  test('an unflagged foul can be whistled, or missed', () => {
    let caught = 0,
      missed = 0;
    for (let seed = 1; seed < 9; seed++) {
      for (const blow of [true, false]) {
        const { m, s, shown } = setup(seed);
        if (!play(m, s, 90, () => !!spotted(s))) continue;
        expect(s.mode).toBe('play');
        const level = (spotted(s) as { verdict: { level: number } }).verdict.level;
        if (blow) {
          s.act('whistle');
          expect(s.mode).toBe('decide');
          expect(s.case?.incident.kind).not.toBe('phantom');
          caught++;
        } else {
          play(m, s, 12, () => shown.length > 0);
          if (level >= 0.75) {
            expect(shown[0]).toBeLessThan(0);
            missed++;
          }
        }
      }
    }
    expect(caught).toBeGreaterThan(4);
    expect(missed).toBeGreaterThan(1);
  }, 120000);
});

describe('team strength', () => {
  test('better teams win more, and there are goals', () => {
    const count = { strong: 0, weak: 0 };
    for (let seed = 1; seed <= 8; seed++) {
      const m = new RefMatch({ seed }, LEVELS.normal, [92, 60]);
      m.onCase = (c) => m.applyDecision(c, 'playOn', c.incident.offender);
      m.onLine = (l) => {
        m.applyLine(l, 'truth');
        m.hold = false;
      };
      for (let i = 0; i < 120 * 600 && m.phase !== 'fullTime'; i++) m.step(SIM_DT, null);
      count.strong += m.score[0];
      count.weak += m.score[1];
    }
    expect(count.strong).toBeGreaterThan(count.weak * 1.5);
    expect(count.strong + count.weak).toBeGreaterThan(10);
  }, 200000);
  test('every team in the game has a rating', () => {
    for (const n of NATIONS) expect(RANKING_POINTS[n.short], n.name).toBeGreaterThan(1000);
    expect(power('FRA')).toBeGreaterThan(power('JPN'));
    expect(power('BRA')).toBeGreaterThan(power('JPN'));
    expect(power('JPN')).toBeGreaterThan(power('IRQ'));
  });
});

describe('controllers', () => {
  const pad = (id: string, mapping: string, n: number, down: number[], hat = 9): Gamepad =>
    ({
      id,
      mapping,
      connected: true,
      axes: [0, 0, 0, 0, 0, 0, 0, 0, 0, hat],
      buttons: Array.from({ length: n }, (_, i) => ({ pressed: down.includes(i), touched: false, value: down.includes(i) ? 1 : 0 })),
    }) as unknown as Gamepad;
  const down = (p: Gamepad): number[] => standardPad(p).buttons.flatMap((v, i) => (v >= 0.5 ? [i] : []));
  test('a recognised pad is passed through', () => {
    expect(down(pad('Xbox 360 Controller', 'standard', 17, [5]))).toEqual([5]);
    expect(down(pad('Xbox 360 Controller', 'standard', 17, [7]))).toEqual([7]);
  });
  test('raw layouts are put in the standard order', () => {
    expect(down(pad('045e-0b13-Xbox Wireless Controller', '', 16, [7]))).toEqual([5]); // RB
    expect(down(pad('045e-0b13-Xbox Wireless Controller', '', 16, [3]))).toEqual([2]); // X
    expect(down(pad('054c-0ce6-Wireless Controller', '', 15, [1]))).toEqual([0]); // cross
    expect(down(pad('045e-0b13-Xbox Wireless Controller', '', 16, [], -1 + 4 / 7))).toEqual([15]); // right
  });
});

describe('career match 2', () => {
  const level = CAREER[1].level;
  const nop = (): void => {};
  const play = (seed: number, answer: Action): { s: Session; m: RefMatch; baits: number[]; protests: number; finale: number; report: Report | null } => {
    let r = seed * 7919;
    const rnd = (): number => (r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const m = new RefMatch({ seed }, level, [77, 70]);
    const out = { m, baits: [] as number[], protests: 0, finale: 0, report: null as Report | null };
    m.onFinale = () => out.finale++;
    const s = new Session(
      m,
      {
        modeChanged: nop,
        appeal: nop,
        decided: nop,
        lineCalled: nop,
        lineResolved: nop,
        reveal: (k, p) => void (p.case.bait && out.baits.push(k.points)),
        protestStarted: () => void out.protests++,
        protestAnswered: nop,
        reviewStarted: nop,
        finished: (x) => void (out.report = x),
      },
      rnd,
    );
    for (let i = 0; i < 120 * 1500 && !out.report; i++) {
      if (s.timeScale === 1 || i % 5 === 0) m.step(SIM_DT, null);
      s.update(SIM_DT);
      if (s.mode === 'decide' && s.limit - s.timer > 0.9 && s.case) s.act(s.case.verdict.call);
      else if (s.mode === 'line' && s.limit - s.timer > 0.9) s.act('confirm');
      else if (s.mode === 'protest' && s.limit - s.timer > 0.9) s.act(answer);
    }
    return { s, ...out };
  };
  test('plays to the end, with a crowd that lies and one finale', () => {
    let baits = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const g = play(seed, 'foul');
      expect(g.report, `seed ${seed}`).not.toBeNull();
      expect(g.finale).toBe(1);
      // Ignoring the crowd when nothing happened never costs points.
      for (const p of g.baits) expect(p).toBeGreaterThanOrEqual(0);
      baits += g.baits.length;
    }
    expect(baits).toBeGreaterThan(5);
    expect(level.attack.tempo).toBe(LEVELS.normal.attack.tempo); // the finale must not leak into the next match
    expect(level.interval).toBe(LEVELS.normal.interval);
  }, 200000);
  test('soft answers bring the players back', () => {
    let soft = 0,
      firm = 0;
    for (let seed = 1; seed <= 5; seed++) {
      soft += play(seed, 'playOn').protests;
      firm += play(seed, 'warning').protests;
    }
    expect(soft).toBeGreaterThan(firm);
  }, 300000);
  test('red cards are counted for the scoreboard', () => {
    const m = new RefMatch({ seed: 1 }, level);
    const ids = m.world.players.filter((p) => p.team === 1 && !p.isGK).map((p) => p.id);
    const keeper = m.world.players.find((p) => p.team === 0 && p.isGK)!.id;
    m.showCard(ids[0], 'red');
    m.showCard(ids[1], 'yellow');
    expect(m.reds).toEqual([0, 1]);
    m.showCard(ids[1], 'yellow');
    expect(m.reds).toEqual([0, 2]);
    m.showCard(keeper, 'red');
    expect(m.reds).toEqual([1, 2]);
  });
});

describe('back-passes, tactical fouls and managers', () => {
  const nop = (): void => {};
  const make = (seed: number, onReveal: (points: number, kind: string) => void = nop): { m: RefMatch; s: Session } => {
    const m = new RefMatch({ seed }, LEVELS.normal, [80, 72]);
    const s = new Session(
      m,
      {
        modeChanged: nop,
        appeal: nop,
        decided: nop,
        lineCalled: nop,
        lineResolved: nop,
        reveal: (k, p) => onReveal(k.points, p.case.incident.kind),
        protestStarted: nop,
        protestAnswered: nop,
        reviewStarted: nop,
        finished: nop,
      },
      () => 0.99,
    );
    return { m, s };
  };
  /** Play until a keeper handles a ball that was kicked to him. */
  const untilBackPass = (m: RefMatch, s: Session): Incident | null => {
    (m as unknown as { backAt: number }).backAt = 4;
    for (let i = 0; i < 120 * 200 && m.phase !== 'fullTime'; i++) {
      m.step(SIM_DT, null);
      s.update(SIM_DT);
      if (s.mode === 'line') s.act('confirm');
      if (s.mode === 'decide') s.act('playOn');
      const c = (s as unknown as { spotted: { incident: Incident } | null }).spotted;
      if (c?.incident.kind === 'backPass' && !c.incident.allowed) return c.incident;
    }
    return null;
  };
  test('whistling a back-pass gives an indirect free kick in the box; letting it go costs points', () => {
    let given = 0,
      ignored = 0;
    for (let seed = 1; seed <= 8; seed++) {
      for (const blow of [true, false]) {
        const marks: number[] = [];
        const { m, s } = make(seed, (p, k) => void (k === 'backPass' && marks.push(p)));
        const i = untilBackPass(m, s);
        if (!i) continue;
        marks.length = 0; // earlier ones may have been headers
        expect(s.mode).toBe('play'); // nobody stops the match but the referee
        const keeper = m.world.players[i.offender];
        if (blow) expect(s.act('whistle')).toBe(true);
        let kick: typeof m.restart = null;
        for (let k = 0; k < 120 * 9 && !(marks.length && (kick || !blow)); k++) {
          m.step(SIM_DT, null);
          s.update(SIM_DT);
          if (m.phase === 'restart') kick ??= m.restart;
        }
        if (blow) {
          expect(marks[0]).toBeGreaterThanOrEqual(100);
          expect(kick).toMatchObject({ type: 'freeKick', indirect: true, team: keeper.team === 0 ? 1 : 0 });
          expect(m.world.inPenaltyArea(kick!.x, kick!.z, keeper.team)).toBe(true);
          given++;
        } else {
          expect(marks[0]).toBeLessThan(0);
          ignored++;
        }
      }
    }
    expect(given).toBeGreaterThan(2);
    expect(ignored).toBeGreaterThan(2);
  }, 200000);
  const facts: Incident = {
    id: 0,
    t: 0,
    kind: 'hold',
    offender: 1,
    victim: 12,
    x: 0,
    y: 1,
    z: 0,
    touchedBall: false,
    ballFirst: false,
    gapMs: 0,
    part: 'torso',
    tool: 'hand',
    impact: 2,
    behind: 0.9,
    victimHadBall: true,
    victimFell: false,
    inBox: false,
    promising: false,
    clearChance: false,
    armOut: 0,
    kickDistance: 0,
  };
  test('a small pull is nothing much, unless it stops a counter-attack', () => {
    expect(judge(facts).level).toBeLessThan(1.5);
    expect(judge({ ...facts, counter: true })).toMatchObject({ call: 'yellow' });
    expect(judge({ ...facts, counter: true }).reasons[0]).toBe('counter');
  });
  test('a keeper may handle a header or a deflection', () => {
    for (const allowed of ['headed', 'deflected'] as const) {
      const i: Incident = { ...facts, kind: 'backPass', allowed };
      expect(judge(i).call).toBe('playOn');
      expect(markDecision('foul', 1, i, judge(i), new Style(), 1).points).toBeLessThan(0);
      expect(markDecision('playOn', 1, i, judge(i), new Style(), 1).points).toBeGreaterThan(0);
    }
  });
  test('forwards break away against two defenders at most, and pulling them back is never a shocking miss', () => {
    let breaks = 0,
      stopped = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const { m, s } = make(seed);
      m.counter.onStart = () => void breaks++;
      const open = m.onCase;
      m.onCase = (c) => {
        if (c.incident.counter) {
          stopped++;
          const runner = m.world.players[c.incident.victim];
          const dir = m.world.attackDir(runner.team);
          const ahead = m.world.players.filter((p) => p.team !== runner.team && !p.isGK && !p.sentOff && (p.pos.x - runner.pos.x) * dir > 1.5);
          expect(ahead.length).toBeLessThanOrEqual(2);
          expect(['yellow', 'red']).toContain(c.verdict.call);
          for (const call of CALLS)
            for (const against of [c.incident.offender, c.incident.victim])
              expect(markDecision(call, against, c.incident, c.verdict, new Style(), 0.5).grade).not.toBe('shocking');
        }
        open(c);
      };
      for (let i = 0; i < 120 * 400 && m.phase !== 'fullTime'; i++) {
        m.step(SIM_DT, null);
        s.update(SIM_DT);
        if (s.mode === 'line') s.act('confirm');
        if (s.mode === 'decide') s.act('playOn');
      }
    }
    expect(breaks).toBeGreaterThan(5);
    expect(stopped).toBeGreaterThan(0);
  }, 300000);
  test('a second yellow sends the manager off, and he does not come back', () => {
    const { m } = make(1);
    m.step(SIM_DT, null);
    expect(m.bookManager(1)).toBe(false);
    expect(m.reds).toEqual([0, 0]);
    expect(m.bookManager(1)).toBe(true);
    expect(m.reds).toEqual([0, 0]); // the scoreboard's red cards are for players
    expect(m.bookManager(1)).toBe(false);
    expect(m.startProtest(1, 0.5, 'manager').kind).toBe('players');
  });
});
