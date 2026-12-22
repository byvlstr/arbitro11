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

import { hyp } from '../core/math';
import type { TeamId } from '../sim/config';
import type { Action } from './input';
import type { Case, LineCall, RefMatch } from './sim/refMatch';
import { GOAL_POINTS, LINE_POINTS, Mark, Style, VAR_SAVED, markDecision, matchRating } from './sim/scoring';
import { CALLS, Call, IncidentKind } from './sim/verdict';

export type Mode = 'play' | 'decide' | 'stand' | 'protest' | 'line' | 'review' | 'over';
export type Response = 'calm' | 'warn' | 'book';
export interface LogEntry {
  minute: number;
  kind: string;
  you: string;
  them: string;
  points: number;
  grade: 'good' | 'ok' | 'bad';
}
export interface Report {
  points: number;
  rating: number;
  /** Ended early because a team had too few players left. */
  abandoned: boolean;
  consistency: number;
  control: number;
  accuracy: number;
  style: 'strict' | 'balanced' | 'tolerant';
  log: LogEntry[];
}
/** A decision made on the pitch that can still be reviewed. */
interface Pending {
  case: Case;
  call: Call;
  against: number;
  first: { call: Call; against: number };
  quick: number;
  timedOut: boolean;
  reviewed: boolean;
  /** Nobody flagged it and the referee didn't whistle. */
  unseen: boolean;
}
/** What the session asks of the screen and speakers. */
export interface SessionHost {
  modeChanged(mode: Mode): void;
  appeal(c: Case): void;
  decided(call: Call, against: number, c: Case): void;
  lineCalled(l: LineCall): void;
  lineResolved(l: LineCall, gave: 'truth' | 'other', confirmed: boolean, points: number): void;
  reveal(mark: Mark, p: { case: Case; call: Call; timedOut: boolean; reviewed: boolean; kept: boolean; unseen: boolean }): void;
  protestStarted(): void;
  /** `sentOff`: that was the manager's second yellow. */
  protestAnswered(r: Response | 'ignored', fit: number, points: number, sentOff: boolean): void;
  reviewStarted(what: { case?: Case; line?: LineCall }): void;
  finished(r: Report): void;
}

/** Seconds to decide whether the ball crossed the line. */
const GOAL_LINE_TIME = 8;
/** Language key for a call. A back-pass is never a plain foul. */
export const callKey = (kind: IncidentKind, call: Call, oldLaws = false): string =>
  kind === 'backPass' && call === 'foul' ? 'call.indirect' : oldLaws && (call === 'yellow' || call === 'red') ? `call.old.${call}` : `call.${call}`;

const SLOW = 0.11;
const REVIEW_WINDOW = 4.5;
/** How long the referee has to whistle for something nobody flagged (s). */
const SPOT_WINDOW = 3.2;
/** A little longer for a keeper's hands on a back-pass: you have to remember who played it. */
const BACK_PASS_WINDOW = 4.5;

/**
 * The referee's side of a match: which decision is being asked for, how long is left, what it scored.
 * No rendering and no timers of its own, so whole matches can be played by a test.
 */
export class Session {
  mode: Mode = 'play';
  points = 0;
  reviews: number;
  readonly style = new Style();
  readonly log: LogEntry[] = [];
  case: Case | null = null;
  line: LineCall | null = null;
  /** Player the decision is aimed at, and who else could be chosen. */
  target = -1;
  candidates: number[] = [];
  timer = 0;
  limit = 1;
  private pending: Pending | null = null;
  private spotted: Case | null = null;
  private spotTimer = 0;
  private queued: LineCall | null = null;
  private window = 0;
  private release = 0;
  private protestIn = 0;
  private calmSum = 0;
  private calmTime = 0;
  private good = 0;
  private judged = 0;
  private cameBack = false;
  private answeredLine: { line: LineCall; confirmed: boolean } | null = null;

  constructor(
    readonly match: RefMatch,
    private host: SessionHost,
    private rand: () => number = Math.random,
  ) {
    this.reviews = match.level.reviews;
    match.onCase = (c) => this.openCase(c);
    match.onLine = (l) => this.openLine(l);
  }

  /** How fast the match runs right now: slow motion while deciding, frozen at the monitor. */
  get timeScale(): number {
    return this.mode === 'review' ? 0 : this.mode === 'decide' ? SLOW : this.mode === 'play' ? this.match.ghost.slow : 1;
  }
  get canReview(): boolean {
    if (this.reviews <= 0) return false;
    if (this.mode === 'line') return true;
    return !!this.pending && !this.pending.reviewed && (this.mode === 'stand' || this.mode === 'protest' || (this.mode === 'play' && this.window > 0));
  }
  /** Share of the review window left (0–1), for the prompt shown during play. */
  get reviewWindow(): number {
    return this.mode === 'play' && this.pending ? this.window / REVIEW_WINDOW : 0;
  }
  /** The on-pitch decision being reviewed. */
  get firstCall(): Call | null {
    return this.pending?.first.call ?? null;
  }

  /** The incident at the VAR screen. */
  get reviewed(): Case | null {
    return this.mode === 'review' ? (this.pending?.case ?? null) : null;
  }

  private set(mode: Mode, limit = 0): void {
    this.mode = mode;
    this.limit = Math.max(0.01, limit);
    this.timer = limit;
    this.host.modeChanged(mode);
  }

  // ------------------------------------------------------------------ incidents

  private openCase(c: Case): void {
    if (this.pending) this.settle();
    if (this.mode === 'over') return;
    if (!c.flagged) {
      // Play goes on. Only the players' shouts give it away.
      this.spotted = c;
      this.spotTimer = c.incident.kind === 'backPass' ? BACK_PASS_WINDOW : SPOT_WINDOW;
      this.host.appeal(c);
      return;
    }
    const seen = this.spotted === c;
    this.spotted = null;
    this.case = c;
    const i = c.incident;
    this.candidates = this.match.world.players
      .filter((p) => !p.sentOff && (p.id === i.offender || p.id === i.victim || hyp(p.pos.x - i.x, p.pos.z - i.z) < 3.5))
      .map((p) => p.id);
    // Suspicion falls on the opponent, even when the man on the ground is the guilty one.
    this.target = i.kind === 'dive' ? i.victim : i.offender;
    this.set('decide', this.match.level.decide);
    if (!seen && c.incident.kind !== 'phantom') this.host.appeal(c);
  }

  private decide(call: Call, timedOut = false, unseen = false): void {
    const c = this.case!;
    this.pending = {
      case: c,
      call,
      against: this.target,
      first: { call, against: this.target },
      quick: this.timer / this.limit,
      timedOut,
      reviewed: false,
      unseen,
    };
    this.case = null;
    this.match.applyDecision(c, call, this.target);
    this.host.decided(call, this.target, c);
    if (call === 'playOn') {
      this.window = REVIEW_WINDOW;
      this.set('play');
      const l = this.queued;
      this.queued = null;
      if (l) this.openLine(l);
      return;
    }
    this.queued = null;
    this.window = 0;
    this.protestIn = this.rollProtest() ? 1.1 : 0;
    this.set('stand', call === 'foul' ? 2.6 : 3.4);
  }

  /** The referee whistles: for what the players are shouting about, or for something only they saw. */
  private whistle(): boolean {
    const c = this.spotted;
    if (!c) return !!this.match.whistle();
    if (c.incident.kind === 'backPass') {
      // Nothing to weigh up: the whistle is the decision. Indirect free kick.
      this.spotted = null;
      this.case = c;
      this.target = c.incident.offender;
      this.limit = BACK_PASS_WINDOW;
      this.timer = this.spotTimer;
      this.decide('foul');
      return true;
    }
    c.flagged = true;
    this.match.focus = { x: c.incident.x, z: c.incident.z };
    this.openCase(c);
    return true;
  }
  /** Nobody whistled, so play on it was. */
  private letGo(): void {
    this.case = this.spotted;
    this.spotted = null;
    this.target = this.case!.incident.offender;
    this.decide('playOn', false, true);
  }

  /** Does anyone come to argue? More likely when they have a point, and when tempers are up. */
  private rollProtest(): boolean {
    const p = this.pending!;
    const err = CALLS.indexOf(p.call) - p.case.verdict.level;
    const team = this.match.world.players[p.against].team;
    const chance = this.match.level.protest * (0.45 + Math.abs(err) * 0.28 + this.match.anger[team] / 220);
    return this.rand() < chance;
  }
  private beginProtest(): void {
    const p = this.pending!;
    const err = CALLS.indexOf(p.call) - p.case.verdict.level;
    const accused = this.match.world.players[p.against].team;
    const team: TeamId = err >= -0.6 ? accused : accused === 0 ? 1 : 0;
    const heat = Math.max(0.08, Math.min(1, 0.22 + Math.abs(err) * 0.24 + this.match.anger[team] / 140 + this.rand() * 0.38));
    this.match.startProtest(team, heat, this.rand() < (this.match.managerCards[team] === 1 ? 0.55 : 0.32) ? 'manager' : 'players');
    this.set('protest', 7);
    this.host.protestStarted();
  }
  /** Red cards per team, counting one just shown that isn't official yet (VAR may still take it back). */
  redCards(team: TeamId): number {
    const p = this.pending;
    return this.match.reds[team] + (p?.call === 'red' && this.match.world.players[p.against].team === team ? 1 : 0);
  }

  private answer(r: Response | null): void {
    const pr = this.match.protest;
    if (!pr) return;
    // Where players answer back, a team that keeps coming needs a firmer hand each time.
    const backchat = this.match.level.backchat ?? false;
    const heat = pr.heat + (backchat ? Math.min(0.3, 0.15 * (pr.count - 1)) : 0);
    const want = heat < 0.42 ? 0 : heat < 0.72 ? 1 : 2;
    let points = 0,
      fit = 0,
      sentOff = false;
    if (r === null) this.match.anger[pr.team] += 8;
    else {
      const got = r === 'calm' ? 0 : r === 'warn' ? 1 : 2;
      fit = got - want;
      points = fit === 0 ? 40 : Math.abs(fit) === 1 ? 0 : -60;
      this.match.anger[pr.team] += fit === 0 ? -14 : fit > 0 ? 9 * fit : 5;
      if (r === 'book' && pr.kind === 'manager') sentOff = this.match.bookManager(pr.team);
      else if (r === 'book' && pr.ids.length) this.match.showCard(pr.ids[0], 'yellow');
    }
    this.points += points;
    this.host.protestAnswered(r ?? 'ignored', fit, points, sentOff);
    this.match.endProtest();
    if (backchat && !this.cameBack && (r === null || fit < 0) && this.match.phase === 'stoppage') {
      // Too soft: they smell it, and turn round for another go.
      this.cameBack = true;
      this.match.startProtest(pr.team, Math.min(1, pr.heat + 0.2), pr.kind);
      this.set('protest', 6);
      this.host.protestStarted();
      return;
    }
    this.cameBack = false;
    this.settle();
  }

  /** The decision is final: score it, make cards official, and let play restart. */
  private settle(): void {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    this.window = 0;
    const m = this.match;
    const { incident, verdict } = p.case;
    const mark = markDecision(p.call, p.against, incident, verdict, this.style, p.timedOut ? 0 : p.quick);
    if (p.timedOut) mark.points = Math.min(mark.points, 0) - 20;
    if (p.unseen && !p.reviewed) {
      // Rightly ignoring something small earns a little; missing a real foul costs, more so the worse it was.
      if (verdict.level < 0.75) mark.points = Math.min(mark.points, 40);
      else {
        mark.points = Math.min(mark.points, -Math.round(30 * verdict.level));
        mark.grade = verdict.level > 2.5 && !incident.counter ? 'shocking' : 'poor';
      }
    }
    let kept = false;
    if (p.reviewed) {
      const before = markDecision(p.first.call, p.first.against, incident, verdict, this.style, 0).points;
      const changed = p.first.call !== p.call || p.first.against !== p.against;
      kept = changed && mark.points > before;
      if (kept) mark.points += VAR_SAVED;
      else this.reviews--;
    }
    this.style.add(mark.delta);
    this.points += mark.points;
    this.judged++;
    const ok = mark.grade === 'perfect' || mark.grade === 'good';
    if (ok) this.good++;
    const off = m.world.players[incident.offender].team,
      vic = m.world.players[incident.victim].team;
    const err = CALLS.indexOf(p.call) - verdict.level;
    if (ok) {
      m.anger[0] -= 4;
      m.anger[1] -= 4;
    } else if (err > 0) {
      // A partisan crowd winds its own team up.
      const t = m.world.players[p.against].team;
      m.anger[t] += 7 * err * (t === 0 ? 1 + 0.5 * (m.level.bias ?? 0) : 1);
    } else m.anger[vic] += 8 * -err;
    m.anger[off] += verdict.level > 2.5 ? 3 : 0;
    if (p.call === 'yellow' || p.call === 'red') m.showCard(p.against, p.call);
    this.log.push({
      minute: Math.max(1, Math.ceil(m.minute)),
      kind: `decide.${incident.kind}`,
      you: callKey(incident.kind, p.call, m.level.oldLaws),
      them: incident.kind === 'dive' ? 'reason.noContact' : callKey(incident.kind, verdict.call, m.level.oldLaws),
      points: mark.points,
      grade: ok ? 'good' : mark.grade === 'debatable' ? 'ok' : 'bad',
    });
    this.host.reveal(mark, { case: p.case, call: p.call, timedOut: p.timedOut, reviewed: p.reviewed, kept, unseen: p.unseen });
    if (this.mode === 'stand' || this.mode === 'protest' || this.mode === 'review') {
      this.release = 1.3;
      this.set('play');
    }
  }

  // ------------------------------------------------------------------ line calls

  private openLine(l: LineCall): void {
    if (this.mode === 'over') return;
    if (this.spotted) this.letGo();
    if (this.mode === 'decide') {
      this.queued = l;
      return;
    }
    if (this.pending) this.settle();
    this.release = 0;
    this.match.hold = true;
    this.line = l;
    this.answeredLine = null;
    this.set('line', l.goal ? GOAL_LINE_TIME : this.match.level.line);
    this.host.lineCalled(l);
  }
  private callLine(confirm: boolean, reviewed = false, timedOut = false): void {
    const l = this.line!;
    const gave = confirm ? l.claim : l.claim === 'truth' ? 'other' : 'truth';
    const right = gave === 'truth';
    const worth = l.goal ? GOAL_POINTS : LINE_POINTS;
    let points: number = confirm ? (right ? (timedOut ? 5 : worth.confirmRight) : worth.confirmWrong) : right ? worth.overruleRight : worth.overruleWrong;
    if (reviewed) {
      if (right && !confirm) points += VAR_SAVED / 2;
      else this.reviews--;
    }
    this.points += points;
    // Nodding through a correct flag is routine; it counts for less than judging a tackle.
    const weight = right && confirm && !l.goal ? 0.35 : 1;
    this.judged += weight;
    if (right) this.good += weight;
    else if (l.goal) this.match.anger[l.goal.over ? l.goal.team : l.goal.team === 0 ? 1 : 0] += 30;
    else this.match.anger[l.truth.team] += 9;
    this.log.push({
      minute: Math.max(1, Math.ceil(this.match.minute)),
      kind: `kind.${l.kind}`,
      you: l.goal ? ((gave === 'truth') === l.goal.over ? 'call.goal' : 'call.noGoal') : right ? 'report.correct' : 'report.wrong',
      them: l.goal ? (l.goal.over ? 'call.goal' : 'call.noGoal') : '',
      points,
      grade: right ? 'good' : 'bad',
    });
    this.match.applyLine(l, gave);
    this.line = null;
    this.host.lineResolved(l, gave, confirm, points);
    this.release = 0.55;
    this.set('play');
  }

  // ------------------------------------------------------------------ video review

  private startReview(): void {
    if (this.mode === 'line') this.answeredLine = { line: this.line!, confirmed: true };
    else {
      this.match.endProtest();
      this.pending!.reviewed = true;
      this.target = this.pending!.against;
    }
    const what = this.mode === 'line' ? { line: this.line! } : { case: this.pending!.case };
    this.set('review');
    this.host.reviewStarted(what);
  }
  get reviewing(): 'case' | 'line' | null {
    return this.mode !== 'review' ? null : this.answeredLine ? 'line' : 'case';
  }
  private reviewCall(call: Call): void {
    const p = this.pending!;
    const from = p.call,
      was = p.against;
    p.call = call;
    p.against = this.target;
    const stopped = this.match.phase === 'stoppage';
    if (call !== from && (call === 'playOn' || from === 'playOn')) this.match.applyDecision(p.case, call, p.against, true);
    else if (p.against !== was) this.match.applyDecision(p.case, call, p.against, true);
    else if (!stopped && call !== 'playOn') this.match.applyDecision(p.case, call, p.against, true);
    if (call !== 'playOn') this.host.decided(call, p.against, p.case);
    this.settle();
  }

  // ------------------------------------------------------------------ input and time

  chooseTarget(id: number): void {
    if ((this.mode === 'decide' || this.reviewing === 'case') && this.match.world.players[id] && !this.match.world.players[id].sentOff) {
      this.target = id;
      if (!this.candidates.includes(id)) this.candidates.push(id);
    }
  }

  act(a: Action): boolean {
    const call = (CALLS as readonly string[]).includes(a) ? (a as Call) : null;
    switch (this.mode) {
      case 'decide':
        if (call && this.timer < this.limit - 0.12) {
          this.decide(call);
          return true;
        }
        return call !== null;
      case 'line':
      case 'review': {
        if (this.mode === 'line' && a === 'var' && this.canReview) {
          this.startReview();
          return true;
        }
        if (this.mode === 'line' || this.reviewing === 'line') {
          const yes = a === 'playOn' || a === 'confirm',
            no = a === 'foul' || a === 'red' || a === 'back';
          if (!yes && !no) return false;
          const reviewed = this.mode === 'review';
          this.answeredLine = null;
          this.callLine(yes, reviewed);
          return true;
        }
        if (call) {
          this.reviewCall(call);
          return true;
        }
        return false;
      }
      case 'stand':
        if (a === 'var' && this.canReview) {
          this.startReview();
          return true;
        }
        return false;
      case 'protest':
        if (a === 'var' && this.canReview) {
          this.startReview();
          return true;
        }
        if (this.timer > this.limit - 0.6) return call !== null; // don't let the last press answer this one
        if (a === 'playOn' || a === 'confirm') this.answer('calm');
        else if (a === 'foul') this.answer('warn');
        else if (a === 'warning' || a === 'yellow') this.answer('book');
        else return false;
        return true;
      case 'play':
        if (a === 'var' && this.canReview) {
          this.startReview();
          return true;
        }
        if (a === 'whistle') return this.whistle();
        return false;
      default:
        return false;
    }
  }

  /** Advance by real seconds (not match time). */
  update(dt: number): void {
    const m = this.match;
    this.calmSum += (100 - (m.anger[0] + m.anger[1]) / 2) * dt;
    this.calmTime += dt;
    if (this.mode === 'over' || this.mode === 'review') return;
    if (this.mode === 'play') {
      if (this.spotted && ((this.spotTimer -= dt) <= 0 || m.phase !== 'playing')) this.letGo();
      if (this.release > 0 && (this.release -= dt) <= 0) m.hold = false;
      if (this.pending && (this.window -= dt) <= 0) this.settle();
      if (!this.pending && !this.spotted && (m.phase === 'fullTime' || m.abandoned !== null)) this.finish();
      return;
    }
    if (m.phase === 'goal' || m.phase === 'fullTime') {
      // The ball went in while the referee was thinking: whatever was being decided no longer stops play.
      if (this.mode === 'stand' || this.mode === 'protest') {
        m.endProtest();
        this.settle();
        return;
      }
    }
    this.timer -= dt;
    if (this.mode === 'stand' && this.protestIn > 0 && (this.protestIn -= dt) <= 0 && m.phase === 'stoppage') {
      this.beginProtest();
      return;
    }
    if (this.timer > 0) return;
    if (this.mode === 'decide') this.decide('playOn', true);
    else if (this.mode === 'line') this.callLine(true, false, true);
    else if (this.mode === 'protest') this.answer(null);
    else if (this.mode === 'stand') this.settle();
  }

  private finish(): void {
    const control = Math.round(this.calmTime ? this.calmSum / this.calmTime : 100);
    const consistency = this.style.consistency;
    const accuracy = this.judged ? Math.round((100 * this.good) / this.judged) : 100;
    this.set('over');
    const abandoned = this.match.phase !== 'fullTime';
    this.host.finished({
      abandoned,
      points: this.points,
      rating: Math.min(abandoned ? 2 : 10, matchRating(this.points, Math.max(1, this.judged), consistency, control, accuracy)),
      consistency,
      control,
      accuracy,
      style: this.style.label,
      log: this.log,
    });
  }
}
