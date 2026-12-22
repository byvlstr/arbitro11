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

import type { Difficulty } from '../../sim/config';
import type { AttackLevel } from './attack';

/** Everything that makes a match harder. Career stages and friendlies are both just values of this. */
export interface MatchLevel {
  /** Playing time in seconds (stoppages run the clock at a crawl). */
  duration: number;
  ai: Difficulty;
  attack: AttackLevel;
  /** Average seconds of play between incidents. */
  interval: number;
  /** Base recklessness of tackling, 0–1. */
  rash: number;
  /** Seconds to decide on a foul, and on a line call. */
  decide: number;
  line: number;
  /** Share of borderline fouls that someone flags; the others are yours to spot. */
  flagged: number;
  /** How often the assistants are right (0–1). */
  assistants: number;
  reviews: number;
  /** How readily players and managers argue, 0–1. */
  protest: number;
  /** Starting temper of both teams, 0–100. */
  temper: number;
  /**
   * A partisan home crowd, 0–1: it roars for every home player who goes down, foul or not, and stays quiet
   * when the home side commits one.
   */
  bias?: number;
  /** Chance that a counter-attack is stopped by a tactical foul (0.75 if not given). */
  cynicism?: number;
  /** Players answer back: too soft a response brings them straight back, and repeat protests need a firmer hand. */
  backchat?: boolean;
  /** Shots off the underside of the bar that land on or near the goal line, per match. */
  ghostGoals?: number;
  /** Laws of the game before 1970: no cards to show, and keepers may pick up back-passes. */
  oldLaws?: boolean;
  /** The last quarter of an hour gets faster and rougher. */
  finale?: boolean;
  /** Relative frequency of each kind of incident. */
  mix: { slide: number; tackle: number; charge: number; push: number; hold: number; elbow: number; handball: number; dive: number };
}
export interface Stage {
  id: string;
  home: string;
  away: string;
  year?: number;
  time: 'day' | 'dusk' | 'night';
  available: boolean;
  /** The home side wears its away kit, with these changes. */
  homeKit?: { shorts?: string; socks?: string };
  level: MatchLevel;
}

export type DifficultyName = 'easy' | 'normal' | 'hard' | 'extreme';
export const LEVELS: Record<DifficultyName, MatchLevel> = {
  easy: {
    duration: 170,
    ai: 'medium',
    attack: { tempo: 1.45 },
    interval: 12.5,
    rash: 0.22,
    decide: 6,
    line: 5,
    flagged: 0.8,
    assistants: 0.9,
    reviews: 2,
    protest: 0.45,
    temper: 10,
    mix: { slide: 0.7, tackle: 5, charge: 5, push: 2.5, hold: 2, elbow: 0.3, handball: 1.2, dive: 0.5 },
  },
  normal: {
    duration: 220,
    ai: 'medium',
    attack: { tempo: 1.45 },
    interval: 12.5,
    rash: 0.34,
    decide: 5,
    line: 4.2,
    flagged: 0.65,
    assistants: 0.86,
    reviews: 2,
    protest: 0.6,
    temper: 25,
    mix: { slide: 0.8, tackle: 5, charge: 5, push: 2.5, hold: 2.5, elbow: 1, handball: 1.2, dive: 1 },
  },
  hard: {
    duration: 270,
    ai: 'hard',
    attack: { tempo: 1.45 },
    interval: 12,
    rash: 0.48,
    decide: 4,
    line: 3.5,
    flagged: 0.55,
    assistants: 0.8,
    reviews: 1,
    protest: 0.8,
    temper: 45,
    mix: { slide: 1, tackle: 5, charge: 5, push: 2.5, hold: 2.5, elbow: 1.5, handball: 1.2, dive: 2 },
  },
  extreme: {
    duration: 330,
    ai: 'hard',
    attack: { tempo: 1.45 },
    interval: 11,
    rash: 0.62,
    decide: 3.2,
    line: 3,
    flagged: 0.45,
    assistants: 0.74,
    reviews: 1,
    protest: 1,
    temper: 65,
    mix: { slide: 1.2, tackle: 5, charge: 5, push: 2.5, hold: 2.5, elbow: 2.2, handball: 1.2, dive: 3 },
  },
};

/** Match 2: the crowd and the players work on you. */
const GROUP_DECIDER: MatchLevel = {
  ...LEVELS.normal,
  flagged: 0.68,
  protest: 1,
  temper: 32,
  bias: 1,
  backchat: true,
  finale: true,
  mix: { slide: 0.8, tackle: 5, charge: 5, push: 3, hold: 2.5, elbow: 0.8, handball: 1, dive: 2 },
};

/** Match 3: did it cross the line? No cards, no VAR, and nobody to ask but the linesman. */
const WEMBLEY: MatchLevel = {
  ...LEVELS.normal,
  duration: 230,
  reviews: 0,
  protest: 0.7,
  temper: 35,
  flagged: 0.62,
  ghostGoals: 2,
  oldLaws: true,
  finale: true,
};

/**
 * Career mode. The first three matches are playable in this version; the rest are announced so the ladder is
 * visible. Each match adds something the ones before didn't have, not just higher numbers.
 */
export const CAREER: Stage[] = [
  { id: 'friendly', home: 'BRA', away: 'JPN', time: 'day', available: true, level: LEVELS.easy },
  { id: 'usa-iran', home: 'USA', away: 'IRN', time: 'night', available: true, level: GROUP_DECIDER },
  { id: 'eng-ger-1966', home: 'ENG', away: 'GER', year: 1966, time: 'day', available: true, homeKit: { shorts: '#f8fafc' }, level: WEMBLEY },
  { id: 'arg-eng-1986', home: 'ARG', away: 'ENG', year: 1986, time: 'day', available: false, level: { ...LEVELS.normal, reviews: 0 } },
  { id: 'uru-gha-2010', home: 'URU', away: 'GHA', year: 2010, time: 'night', available: false, level: LEVELS.hard },
  { id: 'por-ned-2006', home: 'POR', away: 'NED', year: 2006, time: 'dusk', available: false, level: LEVELS.hard },
  { id: 'arg-fra-2022', home: 'ARG', away: 'FRA', year: 2022, time: 'night', available: false, level: LEVELS.extreme },
];
