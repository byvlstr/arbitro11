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

/** Keyboard, mouse and controller, reduced to the few things a referee does. */
export type Action =
  | 'playOn'
  | 'foul'
  | 'warning'
  | 'yellow'
  | 'red'
  | 'var'
  | 'whistle'
  | 'rightTrigger'
  | 'pause'
  | 'confirm'
  | 'back'
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'prevAngle'
  | 'nextAngle'
  | 'toggle';

const KEYS: Record<string, Action[]> = {
  Digit1: ['playOn'],
  Digit2: ['foul'],
  Digit3: ['warning'],
  Digit4: ['yellow'],
  Digit5: ['red'],
  Numpad1: ['playOn'],
  Numpad2: ['foul'],
  Numpad3: ['warning'],
  Numpad4: ['yellow'],
  Numpad5: ['red'],
  KeyV: ['var'],
  Space: ['whistle', 'toggle', 'confirm'],
  Enter: ['confirm'],
  Escape: ['pause', 'back'],
  KeyP: ['pause'],
  ArrowUp: ['up'],
  ArrowDown: ['down'],
  ArrowLeft: ['left'],
  ArrowRight: ['right'],
  KeyQ: ['prevAngle'],
  KeyE: ['nextAngle'],
  Tab: ['nextAngle'],
};
// Standard mapping: A/Cross, B/Circle, X/Square, Y/Triangle. On an Xbox pad the button colours match the cards.
const PAD: Record<number, Action[]> = {
  0: ['confirm'],
  1: ['red', 'back'],
  2: ['foul'],
  3: ['yellow'],
  // RB whistles in play and is the warning card while deciding.
  5: ['warning', 'whistle'],
  7: ['rightTrigger'],
  4: ['var'],
  9: ['pause'],
  8: ['toggle', 'pause'],
  11: ['toggle'],
  12: ['up'],
  13: ['down'],
  14: ['left'],
  15: ['right'],
};
/**
 * Controllers the browser doesn't recognise number their buttons their own way: an Xbox pad over Bluetooth
 * can report RB where RT belongs. Position in each list = standard button, value = the pad's own number.
 */
const XBOX_RAW = [0, 1, 3, 4, 6, 7, -1, -1, 10, 11, 13, 14];
const SONY_RAW = [1, 2, 0, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const isSony = (id: string): boolean => /054c|dualsense|dualshock|playstation/i.test(id);

/** Any pad as standard buttons (0–15) and sticks, so the rest of the game needs only one layout. */
export function standardPad(pad: Gamepad): { buttons: number[]; axes: number[] } {
  const value = (i: number): number => (pad.buttons[i] ? (pad.buttons[i].pressed ? Math.max(0.5, pad.buttons[i].value) : pad.buttons[i].value * 0.49) : 0);
  if (pad.mapping === 'standard') return { buttons: Array.from({ length: 16 }, (_, i) => value(i)), axes: [0, 1, 2, 3].map((i) => pad.axes[i] ?? 0) };
  const sony = isSony(pad.id);
  // 15 or more raw buttons means the Bluetooth layout, which leaves gaps in the numbering.
  const xbox = !sony && pad.buttons.length >= 15;
  const map = sony ? SONY_RAW : xbox ? XBOX_RAW : null;
  const buttons = Array.from({ length: 16 }, (_, i) => (map ? (i < 12 && map[i] >= 0 ? value(map[i]) : 0) : value(i)));
  // On both, the right stick is axes 2 and 5, or 2 and 3 when the triggers come last.
  const axes = [pad.axes[0] ?? 0, pad.axes[1] ?? 0, pad.axes[2] ?? 0, (sony ? pad.axes[5] : pad.axes[3]) ?? 0];
  // Bluetooth Xbox triggers are axes resting at −1 (and reading exactly 0 until first touched).
  if (xbox) {
    const trigger = (v: number | undefined): number => (v ? Math.max(0, (v + 1) / 2) : 0);
    buttons[7] = trigger(pad.axes[4]);
    buttons[6] = trigger(pad.axes[5]);
  }
  // The direction pad arrives as one axis turning clockwise from up (−1) in steps of 2/7; at rest it is out of range.
  const hat = pad.axes[9];
  if (map && hat !== undefined && Math.abs(hat) <= 1.01) {
    const step = Math.round(((hat + 1) * 7) / 2);
    if ([7, 0, 1].includes(step)) buttons[12] = 1;
    if ([1, 2, 3].includes(step)) buttons[15] = 1;
    if ([3, 4, 5].includes(step)) buttons[13] = 1;
    if ([5, 6, 7].includes(step)) buttons[14] = 1;
  }
  return { buttons, axes };
}

export const PAD_LABEL: Partial<Record<Action, string>> = {
  confirm: 'A',
  foul: 'X',
  warning: 'RB',
  yellow: 'Y',
  red: 'B',
  var: 'RT',
  whistle: 'RB',
  pause: 'Menu',
};
const XBOX_LABEL = { ...PAD_LABEL };
const SONY_LABEL: typeof XBOX_LABEL = {
  ...PAD_LABEL,
  confirm: '✕',
  foul: '□',
  warning: 'R1',
  yellow: '△',
  red: '○',
  var: 'R2',
  whistle: 'R1',
  pause: 'Options',
};
export const KEY_LABEL: Partial<Record<Action, string>> = {
  confirm: 'Enter',
  playOn: '1',
  foul: '2',
  warning: '3',
  yellow: '4',
  red: '5',
  var: 'V',
  whistle: 'Space',
  pause: 'Esc',
};

export class Input {
  /** Returns true when the action was used, so only its first meaning fires. */
  onAction: (a: Action) => boolean = () => false;
  onDevice: (pad: boolean) => void = () => {};
  /** Held state, for scrubbing and orbiting: −1 … 1. */
  readonly scrub = { value: 0 };
  readonly stick = { lx: 0, ly: 0, rx: 0, ry: 0 };
  readonly mouse = { x: -1, y: -1, dx: 0, dy: 0, wheel: 0, down: false, moved: false };
  usingPad = false;
  private held = new Set<string>();
  private buttons: boolean[] = [];
  private padId = '';
  private stickNav = 0;

  constructor(stage: HTMLElement) {
    addEventListener('keydown', (e) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'SELECT' || (el.tagName === 'INPUT' && e.code !== 'Escape'))) return;
      const acts = KEYS[e.code];
      if (!acts) return;
      e.preventDefault();
      this.held.add(e.code);
      this.device(false);
      if (!e.repeat || acts.some((a) => a === 'up' || a === 'down' || a === 'left' || a === 'right')) this.fire(acts);
    });
    addEventListener('keyup', (e) => this.held.delete(e.code));
    addEventListener('blur', () => this.held.clear());
    addEventListener('pointermove', (e) => {
      if (this.mouse.down) {
        this.mouse.dx += e.movementX;
        this.mouse.dy += e.movementY;
      }
      this.mouse.x = e.clientX;
      this.mouse.y = e.clientY;
      if (Math.abs(e.movementX) + Math.abs(e.movementY) > 2) {
        this.mouse.moved = true;
        this.device(false);
      }
    });
    stage.addEventListener('pointerdown', () => {
      this.mouse.down = true;
    });
    addEventListener('pointerup', () => {
      this.mouse.down = false;
    });
    addEventListener(
      'wheel',
      (e) => {
        this.mouse.wheel += e.deltaY;
      },
      { passive: true },
    );
  }
  private device(pad: boolean): void {
    if (this.usingPad === pad) return;
    this.usingPad = pad;
    this.onDevice(pad);
  }
  private fire(acts: Action[]): void {
    for (const a of acts) if (this.onAction(a)) return;
  }
  poll(dt: number): void {
    const key = (a: string, b: string): number => (this.held.has(b) ? 1 : 0) - (this.held.has(a) ? 1 : 0);
    this.scrub.value = key('KeyA', 'KeyD');
    let pad: Gamepad | null = null;
    try {
      pad = [...navigator.getGamepads()].find((p) => p?.connected) ?? null;
    } catch {
      /* blocked by the page that embeds the game */
    }
    const S = this.stick;
    if (!pad) {
      S.lx = S.ly = S.rx = S.ry = 0;
      return;
    }
    if (pad.id !== this.padId) {
      this.padId = pad.id;
      const sony = isSony(pad.id);
      Object.assign(PAD_LABEL, sony ? SONY_LABEL : XBOX_LABEL);
      if (this.usingPad) this.onDevice(true);
    }
    const { buttons, axes } = standardPad(pad);
    const dz = (v: number): number => (Math.abs(v) < 0.18 ? 0 : v);
    S.lx = dz(axes[0]);
    S.ly = dz(axes[1]);
    S.rx = dz(axes[2]);
    S.ry = dz(axes[3]);
    buttons.forEach((v, i) => {
      const was = this.buttons[i] ?? false;
      const down = v >= (was ? 0.35 : 0.5);
      this.buttons[i] = down;
      if (down && !was) {
        this.device(true);
        if (PAD[i]) this.fire(PAD[i]);
      }
    });
    const trig = buttons[7] - buttons[6];
    if (Math.abs(trig) > 0.15) this.scrub.value = trig;
    // The left stick also moves through menus, one step per push.
    this.stickNav -= dt;
    if (Math.max(Math.abs(S.lx), Math.abs(S.ly)) > 0.6) {
      this.device(true);
      if (this.stickNav <= 0) {
        this.stickNav = 0.26;
        this.fire([Math.abs(S.lx) > Math.abs(S.ly) ? (S.lx > 0 ? 'right' : 'left') : S.ly > 0 ? 'down' : 'up']);
      }
    } else this.stickNav = 0;
  }
  endFrame(): void {
    this.mouse.dx = this.mouse.dy = this.mouse.wheel = 0;
    this.mouse.moved = false;
  }
}
