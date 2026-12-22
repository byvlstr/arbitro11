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

import type { AIProfile } from '../../sim/config';

/**
 * How strong each team is, from the FIFA men's world ranking points (no opinions of our own).
 * Ranks 1–40: December 2026 table. The rest: the latest 2026 table that lists them, so treat those as
 * approximate. To refresh, replace the numbers; everything else follows.
 */
export const RANKING_POINTS: Record<string, number> = {
  ESP: 2004,
  ARG: 1966,
  FRA: 1951,
  ENG: 1939,
  POR: 1801,
  BRA: 1801,
  MAR: 1791,
  BEL: 1790,
  NED: 1774,
  COL: 1736,
  GER: 1730,
  SUI: 1726,
  MEX: 1724,
  CRO: 1714,
  USA: 1714,
  JPN: 1685,
  SEN: 1680,
  NOR: 1651,
  URU: 1644,
  DEN: 1622,
  AUT: 1602,
  IRN: 1598,
  ECU: 1593,
  CAN: 1586,
  EGY: 1580,
  AUS: 1577,
  CIV: 1566,
  TUN: 1563,
  CRC: 1562,
  PAR: 1560,
  ALG: 1558,
  TUR: 1556,
  SWE: 1549,
  POL: 1506,
  COD: 1503,
  KOR: 1599,
  PAN: 1538,
  WAL: 1530,
  SCO: 1507,
  SRB: 1506,
  CZE: 1487,
  CMR: 1482,
  UZB: 1462,
  QAT: 1455,
  IRQ: 1437,
  RSA: 1433,
  KSA: 1421,
  JOR: 1391,
  BIH: 1386,
  CPV: 1366,
  GHA: 1346,
  CUW: 1295,
  HAI: 1292,
  NZL: 1282,
};
const LOW = 1280,
  HIGH = 2005;

/** Team power, 50 (weakest in the game) to 95 (strongest). */
export function power(code: string): number {
  const p = RANKING_POINTS[code] ?? 1500;
  return Math.round(50 + (45 * (Math.max(LOW, Math.min(HIGH, p)) - LOW)) / (HIGH - LOW));
}

/** The two ends of the scale. Both like to attack; what differs is how well they do it. */
const WEAK: AIProfile = {
  reaction: 0.36,
  decisionInterval: 0.46,
  decisionNoise: 0.2,
  passError: 0.07,
  shotError: 0.08,
  press: 0.3,
  intercept: 0.32,
  tackle: 0.35,
  gkReaction: 0.36,
  gkPositioning: 0.5,
  vision: 0.6,
  markDistance: 3.6,
  runs: 0.85,
  shotThreshold: 0.12,
};
const STRONG: AIProfile = {
  reaction: 0.13,
  decisionInterval: 0.2,
  decisionNoise: 0.05,
  passError: 0.02,
  shotError: 0.032,
  press: 0.6,
  intercept: 0.62,
  tackle: 0.75,
  gkReaction: 0.24,
  gkPositioning: 0.78,
  vision: 0.95,
  markDistance: 2.4,
  runs: 1.3,
  shotThreshold: 0.09,
};

/** How a team plays against a given opponent. The gap between them counts as much as the level itself. */
export function profileFor(own: number, other: number): AIProfile {
  const t = Math.max(0, Math.min(1, (own - 50) / 45 + ((own - other) / 45) * 0.45));
  const out = { ...WEAK };
  for (const k of Object.keys(out) as Array<keyof AIProfile>) out[k] = WEAK[k] + (STRONG[k] - WEAK[k]) * t;
  return out;
}
