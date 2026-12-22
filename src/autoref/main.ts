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

import '@fontsource-variable/inter/wght.css';
import './ui/autoref.css';
import { AutoRef } from './game';

const game = new AutoRef(document.getElementById('stage')!, document.getElementById('ui')!);
void game.init();
(window as unknown as { autoref: AutoRef }).autoref = game;
