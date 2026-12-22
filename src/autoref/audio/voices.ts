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

import { language } from '../i18n';

interface Clip {
  at: number;
  len: number;
  voice: string;
  text: string;
}
type Role = 'assistant' | 'player' | 'manager' | 'booth';

/** Spoken lines, cut from one sound file. Assistants come through a radio earpiece, everyone else in the open. */
export class Voices {
  private ctx: AudioContext | null = null;
  private buffer: AudioBuffer | null = null;
  private index: Record<string, Clip[]> = {};
  private out!: GainNode;
  private volume = 0.9;
  private last = new Map<string, number>();
  private playing = new Map<Role, AudioBufferSourceNode>();
  private loudUntil = 0;
  /** Is somebody yelling right now? The crowd is turned down under them. */
  get shouting(): boolean {
    return !!this.ctx && this.ctx.currentTime < this.loudUntil;
  }
  /** Shows what was said (subtitles). */
  onSay: (text: string, role: Role) => void = () => {};

  async load(base: string): Promise<void> {
    const dir = `${base}autoref/voice/${language()}/`;
    try {
      this.index = (await (await fetch(dir + 'index.json', { cache: 'no-cache' })).json()) as Record<string, Clip[]>;
      const data = await (await fetch(dir + 'voices.mp3', { cache: 'no-cache' })).arrayBuffer();
      this.ctx = new AudioContext({ latencyHint: 'interactive' });
      this.out = this.ctx.createGain();
      this.out.gain.value = this.volume;
      // Several people can yell at once: a limiter keeps that loud without crackling.
      const limit = this.ctx.createDynamicsCompressor();
      limit.threshold.value = -5;
      limit.knee.value = 3;
      limit.ratio.value = 16;
      limit.attack.value = 0.002;
      limit.release.value = 0.12;
      this.out.connect(limit);
      limit.connect(this.ctx.destination);
      this.buffer = await this.ctx.decodeAudioData(data);
    } catch (err) {
      console.warn('Voices unavailable; subtitles only.', err);
    }
  }
  unlock(): void {
    if (this.ctx?.state === 'suspended') void this.ctx.resume();
  }
  pause(on: boolean): void {
    if (this.ctx) void (on ? this.ctx.suspend() : this.ctx.resume());
  }
  setVolume(v: number): void {
    this.volume = v;
    if (this.ctx) this.out.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }

  /** Say a line. `cast` keeps one speaker sounding like themselves; `pan` is −1 left … 1 right. */
  /** Lines with these words are not said (nobody asks for a card before cards existed). */
  avoid: RegExp | null = null;
  say(role: Role, line: string, opts: { cast?: number; pan?: number; gain?: number; delay?: number; quiet?: boolean } = {}): string {
    const id = `${role}.${line}`;
    const clips = this.index[id];
    if (!clips?.length) return '';
    let pool = this.avoid ? clips.filter((c) => !this.avoid!.test(c.text)) : clips;
    if (!pool.length) return '';
    if (opts.cast !== undefined && role === 'assistant') {
      const names = [...new Set(pool.map((c) => c.voice))];
      pool = pool.filter((c) => c.voice === names[opts.cast! % names.length]);
    }
    let i = Math.floor(Math.random() * pool.length);
    if (pool.length > 1 && pool[i].at === this.last.get(id)) i = (i + 1) % pool.length;
    const clip = pool[i];
    this.last.set(id, clip.at);
    if (!opts.quiet) this.onSay(clip.text, role);
    const ctx = this.ctx;
    if (!ctx || !this.buffer || ctx.state !== 'running') return clip.text;
    if (role === 'assistant') this.playing.get(role)?.stop();
    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    src.playbackRate.value = role === 'player' ? 0.97 + Math.random() * 0.08 : 1;
    const g = ctx.createGain();
    g.gain.value = (opts.gain ?? 1) * (role === 'assistant' ? 1.5 : role === 'manager' ? 1.7 : 1.35);
    let node: AudioNode = src;
    const pipe = (n: AudioNode): void => {
      node.connect(n);
      node = n;
    };
    const filter = (type: BiquadFilterType, f: number, q = 0.7): void => {
      const b = ctx.createBiquadFilter();
      b.type = type;
      b.frequency.value = f;
      b.Q.value = q;
      pipe(b);
    };
    if (role === 'assistant' || role === 'booth') {
      filter('highpass', 480);
      filter('lowpass', 3300);
      filter('peaking', 1800, 1.2);
      const s = ctx.createWaveShaper();
      s.curve = Float32Array.from({ length: 257 }, (_, k) => Math.tanh(((k - 128) / 128) * 3.2));
      pipe(s);
    } else {
      filter('highpass', 170);
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, opts.pan ?? 0));
      pipe(p);
      // A short slap off the stands.
      const d = ctx.createDelay(0.5),
        w = ctx.createGain();
      d.delayTime.value = 0.16;
      w.gain.value = role === 'manager' ? 0.28 : 0.13;
      node.connect(d);
      d.connect(w);
      w.connect(this.out);
    }
    pipe(g);
    g.connect(this.out);
    const at = ctx.currentTime + (opts.delay ?? 0);
    src.start(at, clip.at, clip.len);
    if (role === 'player' || role === 'manager') this.loudUntil = Math.max(this.loudUntil, at + clip.len);
    this.playing.set(role, src);
    return clip.text;
  }
}

const NAMED: Array<[string, string]> = [
  ['red', '#d61f2c'],
  ['red', '#ef3340'],
  ['maroon', '#7a1230'],
  ['blue', '#1d4ed8'],
  ['blue', '#0055a4'],
  ['navy', '#10204a'],
  ['sky', '#74b5e4'],
  ['white', '#ffffff'],
  ['yellow', '#ffd100'],
  ['yellow', '#facc15'],
  ['green', '#16803c'],
  ['green', '#00a859'],
  ['black', '#111418'],
  ['orange', '#f36c21'],
  ['purple', '#7c3aed'],
];
/** The spoken colour closest to a shirt; `avoid` keeps the two teams from sharing a word. */
export function shirtWord(hex: string, avoid = ''): string {
  const rgb = (h: string): number[] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const a = rgb(hex);
  let best = 'white',
    bd = Infinity;
  for (const [name, h] of NAMED) {
    if (name === avoid) continue;
    const b = rgb(h);
    const d = 2 * (a[0] - b[0]) ** 2 + 4 * (a[1] - b[1]) ** 2 + 3 * (a[2] - b[2]) ** 2;
    if (d < bd) {
      bd = d;
      best = name;
    }
  }
  return best;
}
