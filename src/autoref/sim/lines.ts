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

import type { TeamId } from '../../sim/config';
import { offsideLine } from '../../sim/rules';
import type { Player } from '../../sim/player';

/** Depth of the offside line for a team attacking in `dir` (larger = nearer the goal it attacks). */
export const lastDefenderDepth = (players: readonly Player[], attacking: TeamId, dir: number): number => offsideLine(players, attacking, dir as 1 | -1);
