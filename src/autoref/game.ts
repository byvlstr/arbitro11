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

import * as THREE from 'three';
import { AudioEngine } from '../audio/audio';
import { clamp } from '../core/math';
import { AdaptiveController, LADDER, levelIndexFor } from '../game/adaptive';
import { FixedStepClock } from '../game/frames';
import { classifyDevice, profileFor, Quality } from '../game/settings';
import { CharacterAssets, loadCharacterAssets } from '../render/characters/assets';
import { loadSurfaceTextures, SurfaceTextures } from '../render/environment';
import { resolveKits } from '../render/matchView';
import { Renderer } from '../render/renderer';
import { SIM_DT, TeamId } from '../sim/config';
import { nationByCode } from '../sim/nations';
import { Anim } from '../sim/player';
import type { TeamIdentity } from '../sim/teams';
import { shirtWord, Voices } from './audio/voices';
import { t, tk } from './i18n';
import { Action, Input } from './input';
import { RefCamera, VAR_ANGLES, VarAngle, VarCameras } from './render/refCamera';
import { Recorder, RefFrame } from './render/refFrame';
import { RefScene } from './render/scene';
import { callKey, Report, Session, SessionHost } from './session';
import type { Case, LineCall } from './sim/refMatch';
import { RefMatch } from './sim/refMatch';
import { CAREER, LEVELS, MatchLevel, Stage } from './sim/stages';
import { power } from './sim/strength';
import { CALLS } from './sim/verdict';
import { Career, loadCareer, loadPrefs, Prefs, recordStage, savePrefs } from './store';
import { CardSpec, FriendlyChoice, RefUI, UIHost } from './ui/ui';

const RECORD_RATE = 120; // every simulation step, so a replay can stop exactly on the contact
/** Let the browser draw. In a hidden tab there are no frames, so a timer keeps loading going. */
const breathe = (): Promise<void> =>
  new Promise((r) => {
    requestAnimationFrame(() => r());
    setTimeout(r, 120);
  });

/** A review in progress: the recorded clip and where the player is in it. */
interface Review {
  clip: RefFrame[];
  at: number;
  playing: boolean;
  mark: number;
  cams: VarCameras;
  walk: number;
  from: THREE.Vector3;
  fromLook: THREE.Vector3;
  line: LineCall | null;
  involved: number[];
  settle: number;
}
interface Setup {
  stage: Stage | null;
  home: TeamIdentity;
  away: TeamIdentity;
  level: MatchLevel;
  time: 'day' | 'dusk' | 'night';
  title: string;
}

/** Arbitro XI: runs the match, the referee's eyes and ears, and the menus. */
export class AutoRef implements SessionHost, UIHost {
  prefs: Prefs = loadPrefs();
  career: Career = loadCareer();
  session: Session | null = null;
  private ui: RefUI;
  private input: Input;
  private audio = new AudioEngine();
  private voices = new Voices();
  private renderer!: Renderer;
  private cam!: RefCamera;
  private characters!: CharacterAssets;
  private surface: SurfaceTextures | null = null;
  private match!: RefMatch;
  private scene: RefScene | null = null;
  private recorder!: Recorder;
  private setup!: Setup;
  private state: 'loading' | 'menu' | 'playing' | 'paused' | 'done' = 'loading';
  private clock = new FixedStepClock(SIM_DT, 10);
  private prev!: RefFrame;
  private cur!: RefFrame;
  /** The cards on the table and the one picked out. */
  private hand: CardSpec[] = [];
  private picked = 0;
  private time = 0;
  private last = 0;
  private slow = 1;
  private crowd = 0.35;
  private ducked = false;
  private review: Review | null = null;
  private cardUp = 0;
  /** Seconds until a second yellow turns into the red card. */
  private redIn = 0;
  private blink = 0;
  private words: [string, string] = ['red', 'blue'];
  private quality: Quality = 'medium';
  /** Quality the laptop turned out to manage. Changing it rebuilds the stadium, so it waits for the next match. */
  private nextQuality: Quality | null = null;
  /** The last match's graphics, kept until the new ones are ready so they can share compiled shaders. */
  private retired: RefScene | null = null;
  /** Loading: nothing is drawn or simulated. */
  private warming = false;
  private adaptive: AdaptiveController | null = null;
  private fps = 60;
  /** Main-thread milliseconds of the last frame, for the adaptive controller. */
  private cost = 5;
  private pixelCap = 1;
  private chosen: Prefs['graphics'] = 'auto';
  private finishTimer = 0;
  private report: { r: Report; best: boolean } | null = null;
  private look = new THREE.Vector3();
  private tmp = new THREE.Vector3();
  private tmp2 = new THREE.Vector3();

  constructor(
    private stage: HTMLElement,
    uiRoot: HTMLElement,
  ) {
    this.ui = new RefUI(uiRoot, this);
    this.input = new Input(stage);
    this.input.onAction = (a) => this.act2(a);
    this.input.onDevice = (pad) => this.ui.setPad(pad);
    this.voices.onSay = (text) => {
      if (this.state === 'playing') this.ui.subtitle(text);
    };
  }

  // ------------------------------------------------------------------ start-up

  async init(): Promise<void> {
    try {
      this.ui.loading(0.06, t('loading.start'));
      await breathe();
      this.renderer = new Renderer(this.stage);
      this.cam = new RefCamera(innerWidth / innerHeight);
      this.cam.reduceMotion = this.prefs.reduceMotion;
      this.pickQuality();
      this.renderer.applyQuality(this.quality, this.cam.camera);
      const surface = loadSurfaceTextures().catch(() => null);
      this.characters = await loadCharacterAssets((f) => this.ui.loading(0.1 + f * 0.45, t('loading.players')));
      this.surface = await surface;
      this.ui.loading(0.6, t('loading.stadium'));
      await breathe();
      this.backdrop();
      await this.warm(0.7, t('loading.warm'));
    } catch (err) {
      console.error(err);
      this.ui.failed(err instanceof Error ? err.message : String(err));
      return;
    }
    void this.voices.load(import.meta.env.BASE_URL).then(() => this.voices.setVolume(this.prefs.voices * this.prefs.master));
    const unlock = (): void => {
      this.audio.unlock();
      void this.audio.loadSamples(import.meta.env.BASE_URL + 'assets/audio/');
      this.applyVolumes();
      this.audio.startCrowd();
      this.voices.unlock();
    };
    for (const ev of ['pointerdown', 'keydown'] as const) addEventListener(ev, unlock, { passive: true });
    addEventListener('resize', () => {
      this.renderer.resize();
      this.cam.setAspect(innerWidth / Math.max(1, innerHeight));
      this.adaptive?.interrupt();
    });
    const away = (): void => {
      if (this.state === 'playing') this.pause();
    };
    addEventListener('blur', away);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) away();
    });
    this.stage.addEventListener('pointerdown', (e) => this.pick(e.clientX, e.clientY));
    this.state = 'menu';
    this.ui.menu();
    requestAnimationFrame(this.loop);
  }

  private gpu(): string {
    const gl = this.renderer.renderer.getContext();
    const x = gl.getExtension('WEBGL_debug_renderer_info');
    return x ? String(gl.getParameter(x.UNMASKED_RENDERER_WEBGL)) : '';
  }
  private pickQuality(): void {
    const auto = this.prefs.graphics === 'auto';
    this.chosen = this.prefs.graphics;
    // An integrated GPU (Iris Xe and similar) starts on Medium and lets resolution flex to hold 60.
    const cls = classifyDevice(this.gpu());
    const guess = cls === 'laptop-igpu' ? 'medium' : profileFor(cls).quality;
    this.quality = this.prefs.graphics === 'auto' ? guess : this.prefs.graphics;
    this.adaptive = new AdaptiveController(
      { level: levelIndexFor(this.quality), resScale: 1, fpsStep: 0 },
      { autoLevel: auto, topLevel: levelIndexFor(this.quality), dynamicResolution: auto, autoFrameRate: false, maxFpsStep: 0, fpsAt: () => 60 },
    );
    // Integrated graphics share memory with the processor, so pixels are what cost most: a high-density
    // laptop screen is drawn at about full-HD detail and scaled up.
    this.pixelCap = 1;
    if (auto && cls === 'laptop-igpu') {
      const pr = Math.min(devicePixelRatio || 1, 1.25);
      this.pixelCap = clamp(Math.sqrt(2.1e6 / (innerWidth * innerHeight * pr * pr)), 0.6, 1);
    }
    this.renderer.setResolutionScale(this.pixelCap);
  }

  // ------------------------------------------------------------------ matches

  /** Finish loading a freshly built match behind the loading screen. */
  private async warm(from: number, text: string): Promise<void> {
    this.warming = true;
    const show = (f: number): void => this.ui.loading(from + (1 - from) * f, text);
    show(0);
    await breathe();
    this.drawLive(0);
    await this.scene!.warm(this.cam.camera, show, breathe);
    this.retired?.dispose();
    this.retired = null;
    this.cam.cut();
    this.clock.reset();
    this.last = 0;
    this.adaptive?.interrupt(); // loading says nothing about how fast the game runs
    this.warming = false;
  }

  private build(s: Setup, seed: number): void {
    if (this.scene) {
      this.renderer.scene.remove(this.scene.view.root);
      this.retired?.dispose();
      this.retired = this.scene;
    }
    if (this.nextQuality) {
      this.quality = this.nextQuality;
      this.nextQuality = null;
      const lean = this.adaptive ? LADDER[this.adaptive.state.level].overrides : {};
      this.renderer.overrides.bloom = lean.bloom;
      this.renderer.overrides.msaa = lean.msaa;
      this.renderer.applyQuality(this.quality, this.cam.camera);
    }
    this.match?.events.clear();
    this.setup = s;
    this.match = new RefMatch({ seed, teamNames: [s.home.name, s.away.name] }, s.level, [power(s.home.short), power(s.away.short)]);
    this.scene = new RefScene(this.renderer, this.match, [s.home, s.away], s.time, this.quality, this.characters, this.surface);
    const n = this.match.world.players.length;
    this.prev = new RefFrame(n);
    this.cur = new RefFrame(n);
    this.cur.capture(this.match);
    this.prev.copyFrom(this.cur);
    this.recorder = new Recorder(RECORD_RATE * 12, n);
    this.clock.reset();
    this.review = null;
    this.report = null;
    this.finishTimer = this.cardUp = this.redIn = 0;
    this.slow = 1;
    this.crowd = 0.35;
    this.cam.cut();
    const kits = resolveKits(s.home, s.away);
    const w = shirtWord(kits[0].shirt);
    this.voices.avoid = s.level.oldLaws ? /\b(card|screen|var)\b/i : null;
    this.words = [w, shirtWord(kits[1].shirt, w)];
    this.match.onFinale = () => {
      if (this.state !== 'playing') return;
      this.ui.news(t('news.finale'), 3.2);
      this.crowd = 1;
      this.audio.roar(0.7);
    };
    this.match.counter.onStart = () => {
      if (this.state !== 'playing') return;
      this.crowd = 1;
      this.audio.roar(0.4);
    };
    this.sounds();
  }

  /** The match behind the menu, refereed by the assessors. */
  private backdrop(): void {
    const s = CAREER[0];
    this.session = null;
    this.build(
      { stage: null, home: nationByCode('ARG')!, away: nationByCode('NED')!, level: { ...LEVELS.normal, duration: 9999 }, time: 'dusk', title: s.id },
      7,
    );
    const m = this.match;
    m.onCase = (c) =>
      setTimeout(() => {
        if (m === this.match) {
          m.applyDecision(c, c.verdict.call, c.incident.offender);
          m.hold = false;
        }
      }, 500);
    m.onLine = (l) => {
      m.applyLine(l, 'truth');
      m.hold = false;
    };
  }

  playStage(s: Stage): void {
    const home = nationByCode(s.home)!;
    const k = home.away;
    void this.start({
      stage: s,
      home: s.homeKit && k ? { ...home, ...k, ...s.homeKit } : home,
      away: nationByCode(s.away)!,
      level: s.level,
      time: s.time,
      title: `${tk(`stage.${s.id}.title`)}: ${nationByCode(s.home)!.name} v ${nationByCode(s.away)!.name}`,
    });
  }
  playFriendly(c: FriendlyChoice): void {
    const a = nationByCode(c.home)!,
      b = nationByCode(c.away)!;
    void this.start({ stage: null, home: a, away: b, level: LEVELS[c.level], time: c.time, title: `${t('friendly.title')}: ${a.name} v ${b.name}` });
  }
  again(): void {
    void this.start(this.setup);
  }
  private async start(s: Setup): Promise<void> {
    if (this.warming) return;
    this.warming = true;
    this.state = 'loading';
    this.session = null;
    this.ui.hideHud();
    const text = `${s.home.name} v ${s.away.name}. ${t('loading.match')}`;
    this.ui.loading(0.1, text);
    await breathe();
    await breathe();
    this.build(s, Math.floor(Math.random() * 1e9));
    await this.warm(0.4, text);
    this.ui.close();
    this.session = new Session(this.match, this);
    this.ui.showHud(s.home, s.away, s.level.reviews);
    this.state = 'playing';
    this.blink = 1;
    this.audio.whistle('short');
    this.audio.cheer(0.6);
    if (document.hidden) this.pause();
  }
  resume(): void {
    this.ui.close();
    this.state = 'playing';
    this.voices.pause(false);
    this.last = 0;
  }
  private pause(): void {
    this.state = 'paused';
    this.voices.pause(true);
    this.ui.pause();
  }
  quit(): void {
    if (this.warming) return;
    this.voices.pause(false);
    this.warming = true;
    this.state = 'loading';
    this.ui.hideHud();
    this.ui.loading(0.1, t('loading.stadium'));
    void (async () => {
      await breathe();
      await breathe();
      this.backdrop();
      await this.warm(0.4, t('loading.stadium'));
      this.state = 'menu';
      this.ui.menu();
    })();
  }
  click(): void {
    this.audio.unlock();
    this.audio.uiClick();
  }
  prefsChanged(): void {
    savePrefs(this.prefs);
    this.applyVolumes();
    this.cam.reduceMotion = this.prefs.reduceMotion;
    if (!this.prefs.fps) this.ui.fps(null);
    if (this.prefs.graphics === this.chosen || this.warming) return;
    const was = this.quality;
    this.pickQuality();
    const q = this.quality;
    this.quality = was;
    this.nextQuality = null;
    delete this.renderer.overrides.bloom;
    delete this.renderer.overrides.msaa;
    this.setQuality(q);
  }
  private applyVolumes(): void {
    this.audio.setVolumes(this.prefs.master, 0.9, this.prefs.crowd);
    this.voices.setVolume(this.prefs.voices * this.prefs.master);
  }

  // ------------------------------------------------------------------ sound

  private sounds(): void {
    const e = this.match.events,
      live = (): boolean => this.state === 'playing';
    const pan = (x: number, z: number): number => this.panOf(x, z);
    e.on('kick', (k) => {
      const p = this.match.world.players[k.playerId].pos;
      if (live()) this.audio.kick(Math.min(1, k.speed / 28), pan(p.x, p.z));
      if (k.kind === 'shot' || k.kind === 'header') this.crowd = Math.max(this.crowd, 0.75);
    });
    e.on('bounce', (b) => {
      if (live() && b.strength > 2) this.audio.bounce(b.strength);
    });
    e.on('post', (p) => {
      if (live()) {
        this.audio.post(p.strength);
        this.audio.ooh();
      }
    });
    e.on('net', (n) => {
      this.scene?.view.netImpact(n.side, n.x, n.y, n.z, n.strength);
      if (live()) this.audio.net(n.strength);
    });
    e.on('save', (s) => {
      if (live()) {
        this.audio.save(s.caught);
        if (s.speed > 14) this.audio.applause();
      }
    });
    e.on('tackle', (k) => {
      const p = this.match.world.players[k.tacklerId].pos;
      if (k.slide) this.scene?.view.turf.emit(p.x, p.z, 16, 1.3);
      if (live() && (k.won || k.slide)) this.audio.tackle();
    });
    e.on('nearMiss', () => {
      if (live()) this.audio.ooh();
    });
    e.on('cut', () => {
      this.blink = 1;
    });
    e.on('phase', (p) => {
      if (p.phase === 'kickoff' && p.prev !== 'kickoff') {
        this.blink = 1;
        if (live()) this.audio.whistle('short');
      }
    });
    e.on('goal', (g) => {
      const club = g.team === 0 ? this.setup.home : this.setup.away;
      this.crowd = 1;
      this.scene?.view.celebration.burst((this.match.world.attackDir(g.team) * this.match.pitch.length) / 2, [club.primary, club.secondary]);
      if (!live()) return;
      this.audio.whistle('long');
      if (g.team === 0) this.audio.roar(1);
      else {
        this.audio.groan(1);
        this.audio.roar(0.45);
      }
      this.ui.news(t('result.goal', { team: club.name }), 3);
      this.voices.say('assistant', 'goal', { delay: 0.8 });
    });
    e.on('card', (c) => {
      if (!live() || c.card !== 'red') return;
      const p = this.match.world.players[c.playerId];
      this.ui.news(
        t((this.match.cards.get(p.id)?.yellow ?? 0) > 1 ? (this.setup.level.oldLaws ? 'result.secondCaution' : 'result.second') : 'result.sentOff', {
          name: p.name,
        }),
      );
      this.audio.ooh();
    });
    e.on('fullTime', () => {
      if (live()) {
        this.audio.whistle('final');
        this.audio.applause();
      }
    });
  }
  private panOf(x: number, z: number): number {
    const e = this.match.eye,
      a = Math.atan2(z - e.z, x - e.x) - this.cam.yaw;
    return Math.sin(a) * 0.8;
  }
  private shout(line: string, id: number, delay = 0, gain = 1): void {
    const p = this.match.world.players[id];
    const d = Math.hypot(p.pos.x - this.match.eye.x, p.pos.z - this.match.eye.z);
    this.voices.say('player', line, { pan: this.panOf(p.pos.x, p.pos.z), delay, gain: gain * clamp(1.3 - d / 40, 0.6, 1.15) });
  }

  // ------------------------------------------------------------------ what the session asks for

  modeChanged(): void {
    this.dealCards();
  }
  private team(i: TeamId): string {
    return i === 0 ? this.setup.home.name : this.setup.away.name;
  }
  private calls(): CardSpec[] {
    const first = this.session?.reviewing === 'case' ? this.session.firstCall : null;
    if (this.session?.reviewed?.incident.kind === 'backPass')
      return (['playOn', 'foul'] as const).map((c) => ({ id: c, action: c, label: tk(callKey('backPass', c)), given: first === c }));
    const old = this.setup.level.oldLaws;
    return CALLS.map((c) => ({
      id: c,
      action: c,
      label: tk(callKey('phantom', c, old)),
      colour: !old && (c === 'yellow' || c === 'red') ? c : undefined,
      given: first === c,
    }));
  }
  private deal(cards: CardSpec[], picked = 0): void {
    this.hand = cards;
    this.picked = Math.max(0, picked);
    this.ui.deal(cards, this.picked);
  }
  select(i: number): void {
    if (i === this.picked || !this.hand[i]) return;
    this.picked = i;
    this.ui.choose(i);
  }

  /** Put the right hand of cards, question and prompts on screen for the current mode. */
  private dealCards(): void {
    const s = this.session;
    if (!s) return;
    const ui = this.ui;
    ui.reviewOffer(null);
    const monitor: CardSpec = { id: 'var', action: 'var', label: t('call.var'), colour: 'petrol' };
    const line = (): CardSpec[] => [
      { id: 'confirm', action: 'playOn', label: t('call.confirm') },
      { id: 'overrule', action: 'foul', label: t('call.overrule') },
    ];
    const goal = (l: LineCall): CardSpec[] => {
      const yes = this.saysGoal(l);
      return [
        { id: 'confirm', action: 'playOn', label: t(yes ? 'call.goal' : 'call.noGoal') },
        { id: 'overrule', action: 'foul', label: t(yes ? 'call.noGoal' : 'call.goal') },
      ];
    };
    if (s.mode === 'decide' && s.case) {
      ui.ask(tk(`decide.${s.case.incident.kind}`), '', true);
      this.deal(this.calls());
    } else if (s.mode === 'line' && s.line) {
      ui.ask(this.lineText(s.line), t(s.line.goal ? 'line.linesman' : 'line.assistant'), true);
      this.deal([...(s.line.goal ? goal(s.line) : line()), ...(s.canReview ? [monitor] : [])]);
    } else if (s.mode === 'protest' && this.match.protest) {
      const p = this.match.protest;
      ui.ask(
        t(p.kind === 'manager' ? 'protest.manager' : 'protest.players', { team: this.team(p.team) }),
        this.setup.level.backchat && p.count > 1 ? t('protest.again', { n: p.count }) : '',
        true,
      );
      this.deal([
        { id: 'calm', action: 'playOn', label: t('protest.calm') },
        { id: 'warning', action: 'foul', label: t('protest.warn') },
        {
          id: 'yellow',
          action: 'warning',
          label: t(p.kind !== 'manager' ? 'protest.book' : this.match.managerCards[p.team] ? 'protest.sendManager' : 'protest.bookManager'),
          colour: this.setup.level.oldLaws ? undefined : 'yellow',
        },
        ...(s.canReview ? [monitor] : []),
      ]);
    } else if (s.mode === 'review') {
      // The question appears once the referee has reached the monitor.
      ui.ask(null);
      this.deal([]);
    } else {
      ui.ask(null);
      this.deal([]);
    }
  }
  /** Does the linesman think it was in? */
  private saysGoal(l: LineCall): boolean {
    return !!l.goal && (l.claim === 'truth') === l.goal.over;
  }
  private lineText(l: LineCall): string {
    if (l.goal) return t(this.saysGoal(l) ? 'line.goalYes' : 'line.goalNo');
    const r = l.claim === 'truth' ? l.truth : l.other;
    if (l.kind === 'offside') return t('line.offside', { team: this.team(r.team === 0 ? 1 : 0) });
    return tk(`line.${r.type}`, { team: this.team(r.team) });
  }

  appeal(c: Case): void {
    const i = c.incident;
    if (i.kind === 'backPass') {
      this.crowd = Math.max(this.crowd, 0.75);
      this.audio.ooh();
      this.shout('backPass', i.victim, 0.1);
      return;
    }
    if (this.setup.level.bias) this.partisan(c);
    else if (c.flagged) {
      this.crowd = Math.max(this.crowd, 0.85);
      this.audio.ooh();
    }
    this.shout(i.kind === 'handball' ? 'handball' : 'wantFoul', i.kind === 'dive' ? i.offender : i.victim, 0.15);
    if (Math.random() < 0.6) {
      const mate = i.kind === 'dive' ? i.victim : i.offender;
      this.shout(i.kind === 'handball' ? 'noHand' : i.kind === 'dive' ? 'dive' : 'ballOnly', mate, 1.7, 0.9);
    }
    // Shown last, so the crowd's roar isn't hidden behind one player's shout.
    if (this.setup.level.bias && !c.flagged && this.match.world.players[i.kind === 'dive' ? i.offender : i.victim].team === 0)
      this.ui.subtitle(t('crowd.wantsFoul'), 2);
  }
  /** The home crowd only sees fouls on its own players: loud when there's nothing in it, silent when there is. */
  private partisan(c: Case): void {
    const i = c.incident;
    const wronged = i.kind === 'dive' ? i.offender : i.victim;
    if (this.match.world.players[wronged].team !== 0) return;
    this.crowd = 1;
    this.audio.ooh();
    this.audio.groan(1);
  }
  decided(call: string, against: number, c: Case): void {
    if (call === 'playOn') {
      this.crowd = Math.max(this.crowd, 0.7);
      if (this.setup.level.bias && c.flagged && c.incident.kind !== 'phantom' && this.match.world.players[c.incident.victim].team === 0) this.audio.groan(1);
      return;
    }
    this.audio.whistle('short');
    if (this.setup.level.bias) {
      const home = this.match.world.players[against].team === 0;
      this.crowd = 1;
      if (home) this.audio.groan(1);
      else this.audio.cheer(0.9);
    }
    if (c.incident.kind === 'backPass') this.ui.news(t('result.indirect', { team: this.team(this.match.world.players[against].team === 0 ? 1 : 0) }), 2.4);
    if (call === 'yellow' || call === 'red') {
      this.holdUp(call, 2.1);
      const second = call === 'yellow' && (this.match.cards.get(against)?.yellow ?? 0) > 0;
      if (Math.random() < 0.7 || second) this.shout('harsh', against, 0.7);
      if (call === 'red') this.audio.ooh();
    } else if (c.verdict.level > 2.4) this.shout('wantCard', c.incident.victim, 0.6);
  }
  /** Hold up a card, if cards exist yet. */
  private holdUp(card: 'yellow' | 'red', seconds: number): void {
    if (this.setup.level.oldLaws) return;
    this.scene?.showCard(card);
    this.cardUp = seconds;
  }
  lineCalled(l: LineCall): void {
    if (l.goal) {
      const yes = this.saysGoal(l);
      this.crowd = 1;
      this.audio.whistle('short');
      this.audio.ooh();
      this.audio.roar(0.6);
      this.voices.say('assistant', yes ? 'goalYes' : 'goalNo', { cast: l.x >= 0 ? 0 : 1, delay: 0.25 });
      // Both sides know exactly what they saw.
      const near = (team: TeamId): number =>
        this.match.world.players
          .filter((p) => p.team === team && !p.isGK && !p.sentOff)
          .sort((a, b) => Math.hypot(a.pos.x - l.x, a.pos.z - l.z) - Math.hypot(b.pos.x - l.x, b.pos.z - l.z))[0].id;
      const team = l.goal.team;
      this.shout('overLine', near(team), 1.9);
      this.shout('notOver', near(team === 0 ? 1 : 0), 3.3);
      return;
    }
    const r = l.claim === 'truth' ? l.truth : l.other;
    const key = l.kind === 'offside' ? 'offside' : r.type === 'throwIn' ? `throw_${this.words[r.team]}` : r.type;
    this.voices.say('assistant', key, { cast: l.x >= 0 ? 0 : 1, delay: 0.12 });
    if (l.kind === 'offside') this.audio.whistle('short');
    if (l.claim === 'other' && l.kind !== 'offside') {
      const w = this.match.world.players
        .filter((p) => p.team === l.truth.team && !p.isGK)
        .sort((a, b) => Math.hypot(a.pos.x - l.x, a.pos.z - l.z) - Math.hypot(b.pos.x - l.x, b.pos.z - l.z))[0];
      if (w && Math.random() < 0.55) this.shout('argue', w.id, 1.3, 0.8);
    }
  }
  lineResolved(l: LineCall, gave: 'truth' | 'other', confirmed: boolean, points: number): void {
    this.endReview();
    const right = gave === 'truth';
    if (l.goal) {
      const inches = t(l.goal.over ? 'goal.over' : 'goal.short', { n: l.goal.cm });
      this.ui.slip(right ? 'good' : 'bad', t(right ? 'goal.right' : 'goal.wrong'), points, [inches]);
      if (right !== l.goal.over) {
        this.crowd = 1;
        this.audio.groan(1);
      }
      return;
    }
    const k = confirmed ? (right ? 'line.right' : 'line.wrongConfirmed') : right ? 'line.overruled' : 'line.wrongOverruled';
    const r = l.truth;
    const fact =
      l.kind === 'offside' && r.type === 'freeKick' && l.claim === 'other'
        ? ''
        : l.kind === 'offside'
          ? t('line.offside', { team: this.team(r.team === 0 ? 1 : 0) })
          : tk(`line.${r.type}`, { team: this.team(r.team) });
    this.ui.slip(right ? 'good' : 'bad', t(k), points, right ? [] : [fact]);
  }
  reveal(mark: Parameters<SessionHost['reveal']>[0], p: Parameters<SessionHost['reveal']>[1]): void {
    this.endReview();
    const kind = mark.grade === 'perfect' || mark.grade === 'good' ? 'good' : mark.grade === 'debatable' ? 'ok' : 'bad';
    const v = p.case.verdict;
    const reasons = v.reasons
      .slice(0, 2)
      .map((r) => tk(`reason.${r}`))
      .join('. ');
    this.ui.slip(
      kind,
      p.unseen && !p.reviewed ? t(kind === 'good' ? 'unseen.fine' : 'unseen.missed') : p.timedOut ? t('decide.timeout') : tk(`grade.${mark.grade}`),
      mark.points,
      [
        t('verdict.line', { call: tk(callKey(p.case.incident.kind, v.call)).toLowerCase() }),
        `${reasons}.`,
        p.reviewed ? t(p.kept ? 'review.kept' : 'review.lost') : '',
      ],
    );
    if (kind === 'good') this.audio.uiConfirm();
    if (p.reviewed) this.voices.say('booth', p.kept ? 'changed' : 'stands', { quiet: true });
  }
  protestStarted(): void {
    const p = this.match.protest!;
    this.crowd = Math.max(this.crowd, 0.8);
    if (p.kind === 'manager') {
      this.scene?.managerShouts(p.team, 8);
      this.voices.say('manager', 'rant', { delay: 0.2 });
      this.voices.say('manager', 'rant', { delay: 2.5 });
      this.voices.say('manager', 'rant', { delay: 4.9 });
    } else {
      // Everyone at once, over each other.
      p.ids.forEach((id, i) => this.shout(i % 2 ? 'argue' : 'harsh', id, 0.1 + i * 0.75, 1.25));
      p.ids.slice(0, 1 + Math.round(p.heat * 2)).forEach((id, i) => this.shout('argue', id, 2.9 + i * 0.9, 1.25));
    }
  }
  protestAnswered(r: 'calm' | 'warn' | 'book' | 'ignored', fit: number, points: number, sentOff: boolean): void {
    const p = this.match.protest!;
    const good = r !== 'ignored' && fit === 0;
    const title = r === 'ignored' ? 'protest.ignored' : good ? 'protest.good' : fit < 0 ? 'protest.soft' : 'protest.harsh';
    if (points || r === 'ignored') this.ui.subtitle(`${t(title)}${points ? ` (${points > 0 ? '+' : ''}${points})` : ''}`, 1.8);
    if (r === 'book') {
      this.holdUp('yellow', sentOff ? 2.6 : 1.6);
    }
    if (sentOff) {
      // Second yellow, then the red.
      this.redIn = this.setup.level.oldLaws ? 0 : 0.9;
      this.ui.news(t('result.managerOff', { team: this.team(p.team) }), 3);
      this.scene?.managerLeaves(p.team);
      this.crowd = 1;
      this.audio.ooh();
      this.voices.say('manager', 'rant', { delay: 1 });
      return;
    }
    if (good) {
      if (p.kind === 'manager') this.voices.say('manager', 'calmed', { delay: 0.3, quiet: true });
      else if (p.ids.length) this.voices.say('player', 'calmed', { delay: 0.3, quiet: true });
    }
  }
  finished(r: Report): void {
    const best = this.setup.stage ? recordStage(this.career, this.setup.stage.id, r.points, r.rating) : false;
    this.report = { r, best };
    if (r.abandoned) {
      this.match.hold = true;
      this.audio.whistle('final');
      this.ui.news(t('result.abandoned', { team: this.team(this.match.abandoned ?? 0) }), 3.4);
    }
    this.finishTimer = 3.4;
  }

  // ------------------------------------------------------------------ the monitor

  reviewStarted(what: { case?: Case; line?: LineCall }): void {
    const w = this.match.world;
    let mark: number,
      point: THREE.Vector3,
      along: number,
      involved: number[] = [],
      offsideX: number | null = null;
    if (what.case) {
      const i = what.case.incident;
      mark = i.t;
      point = new THREE.Vector3(i.x, Math.max(0.3, i.y), i.z);
      involved = [i.offender, i.passer ?? i.victim];
      along = 0;
    } else {
      const l = what.line!;
      mark = l.t;
      point = new THREE.Vector3(l.x, 0.5, l.z);
      along = Math.PI / 2;
      if (l.kind === 'offside') offsideX = l.lineX ?? null;
    }
    // A back-pass starts with the pass.
    const clip = this.recorder.clip(mark - (what.case?.incident.kind === 'backPass' ? 3.2 : 1.9), mark + 1.3);
    if (!clip.length) {
      this.recorder.push(this.match);
      clip.push(...this.recorder.clip(-1, Infinity).slice(-1));
    }
    const k = clip.reduce((b, f, i) => (Math.abs(f.time - mark) < Math.abs(clip[b].time - mark) ? i : b), 0);
    const P = clip[k].players;
    const at = (id: number): [number, number] => [P[id * 18], P[id * 18 + 2]];
    if (what.case) {
      const [ax, az] = at(involved[0]),
        [bx, bz] = at(involved[1]);
      along = Math.atan2(bz - az, bx - ax);
      if (what.case.incident.kind === 'dive') point.set((ax + bx) / 2, 0.5, (az + bz) / 2);
    } else if (offsideX === null) involved = w.players.filter((p) => Math.hypot(at(p.id)[0] - point.x, at(p.id)[1] - point.z) < 1.6).map((p) => p.id);
    const others = w.players.filter((p) => !p.sentOff).map((p) => ({ x: at(p.id)[0], z: at(p.id)[1], involved: involved.includes(p.id) }));
    const from = this.cam.camera.position.clone();
    this.cam.camera.getWorldDirection(this.tmp);
    this.review = {
      clip,
      at: 0,
      playing: true,
      mark: k,
      cams: new VarCameras(point, along, others, offsideX),
      walk: 0,
      from,
      fromLook: from.clone().addScaledVector(this.tmp, 8),
      line: what.line ?? null,
      involved,
      settle: 0,
    };
    this.scene?.showCard(null);
    this.cardUp = this.redIn = 0;
    this.ui.clearNews();
    this.voices.say('booth', 'start', { quiet: true });
    this.dealCards();
  }
  private endReview(): void {
    if (!this.review) return;
    this.review = null;
    this.ui.monitor(false);
    this.scene?.setOffsideLine(null);
    this.scene?.highlight(null);
    this.cam.cut();
    this.blink = 1;
    this.clock.reset();
  }
  setAngle(a: VarAngle): void {
    const r = this.review;
    if (!r) return;
    r.cams.angle = a;
    r.cams.orbit = 0;
    r.cams.zoom = 1;
  }
  scrubTo(f: number): void {
    const r = this.review;
    if (!r) return;
    r.playing = false;
    r.at = f * (r.clip.length - 1);
    r.settle = 0.4;
  }
  togglePlay(): void {
    const r = this.review;
    if (!r) return;
    r.playing = !r.playing;
    if (r.playing && r.at >= r.clip.length - 1.01) r.at = 0;
  }

  private drawReview(dt: number): void {
    const r = this.review!,
      s = this.session!;
    const WALK = 1.15;
    if (r.walk < WALK) {
      // Jog over to the monitor, then the replay fills the view.
      r.walk += dt;
      const u = clamp(r.walk / WALK, 0, 1),
        k = u * u * (3 - 2 * u);
      const sc = this.scene!;
      this.tmp.lerpVectors(r.from, sc.monitorEye, k);
      if (!this.prefs.reduceMotion) this.tmp.y += Math.sin(r.walk * 16) * 0.03 * (1 - k);
      this.look.lerpVectors(r.fromLook, sc.monitorFace, Math.min(1, k * 1.5));
      this.cam.place(this.tmp, this.look, 52 - 14 * k);
      this.scene!.render(this.prev, this.cur, 1, dt, this.cam.camera, true, this.cam.yaw, this.crowd, this.time);
      if (r.walk >= WALK) {
        this.blink = 1;
        this.ui.monitor(true, !!r.line);
        const first = s.firstCall;
        if (s.reviewing === 'line') {
          this.ui.ask(this.lineText(r.line!), t('line.assistant'));
          this.deal([
            { id: 'confirm', action: 'playOn', label: t('call.confirm') },
            { id: 'overrule', action: 'foul', label: t('call.overrule') },
          ]);
        } else {
          this.ui.ask(t('review.ask'), first ? t('review.first', { call: tk(callKey(s.reviewed!.incident.kind, first)).toLowerCase() }) : '');
          this.deal(this.calls(), first ? CALLS.indexOf(first) : 0);
        }
        if (r.cams.offsideX !== null) this.scene!.setOffsideLine(r.cams.offsideX);
      }
      return;
    }
    const I = this.input,
      n = r.clip.length - 1;
    if (I.scrub.value) {
      r.playing = false;
      r.at = clamp(r.at + I.scrub.value * dt * 52, 0, n);
      r.settle = 0.3;
    } else if (r.playing) {
      // Full speed on the way in, slow through the contact, then loop.
      const near = Math.abs(r.at - r.mark) < 34;
      r.at += dt * RECORD_RATE * (near ? 0.12 : 0.6);
      if (r.at > n) {
        r.at = 0;
        r.settle = 0.2;
      }
    }
    r.cams.orbit += I.mouse.dx * 0.006 + I.stick.rx * dt * 1.8;
    r.cams.zoom = clamp(r.cams.zoom * Math.exp(-I.mouse.wheel * 0.0012 - I.stick.ry * dt * 1.2), 0.6, 3);
    const i = Math.min(n, Math.floor(r.at)),
      f = r.at - i;
    const a = r.clip[i],
      b = r.clip[Math.min(n, i + 1)];
    r.settle -= dt;
    this.tmp2.copy(r.cams.point);
    if (r.line && r.cams.offsideX === null) this.tmp2.set(a.ball[0], Math.max(0.4, a.ball[1]), a.ball[2]).lerp(r.cams.point, 0.4);
    r.cams.place(this.cam, this.tmp2);
    // Poses depend only on the recorded frame, so blend straight to them after a jump.
    this.scene!.render(a, b, f, r.settle > 0 ? 0.2 : r.playing ? dt * 0.4 : 1e-4, this.cam.camera, false, 0, 0.3, this.time);
    this.ui.monitorState(r.at / Math.max(1, n), r.playing, r.cams.angle);
  }

  // ------------------------------------------------------------------ input

  /** Clicking a player on the pitch aims the decision at them. */
  private pick(x: number, y: number): void {
    const s = this.session;
    if (!s || this.state !== 'playing' || (s.mode !== 'decide' && s.reviewing !== 'case')) return;
    const id = this.nearestOnScreen(x, y, 130);
    if (id >= 0) s.chooseTarget(id);
  }
  private project(id: number, out: THREE.Vector3, h: number): boolean {
    const p = this.scene!.view.playerPos[id];
    out.set(p.x, p.y + h, p.z).project(this.cam.camera);
    const vis = out.z < 1;
    out.set((out.x * 0.5 + 0.5) * innerWidth, (0.5 - out.y * 0.5) * innerHeight, 0);
    return vis;
  }
  private nearestOnScreen(x: number, y: number, reach: number): number {
    let best = -1,
      bd = reach;
    for (const p of this.match.world.players) {
      if (p.sentOff || !this.project(p.id, this.tmp, this.lying(p.id) ? 0.3 : 0.95)) continue;
      const d = Math.hypot((this.tmp.x - x) * 1.3, (this.tmp.y - y) * 0.7);
      if (d < bd) {
        bd = d;
        best = p.id;
      }
    }
    return best;
  }
  private lying(id: number): boolean {
    const p = this.match.world.players[id];
    return (p.anim === Anim.Fallen && p.animTime < 1.1) || p.anim === Anim.Slide;
  }
  /** Step the target left or right across the screen. */
  private cycle(d: number): void {
    const s = this.session!;
    const xs = s.candidates
      .filter((id) => this.project(id, this.tmp, 1))
      .map((id) => {
        this.project(id, this.tmp, 1);
        return [id, this.tmp.x] as const;
      })
      .sort((a, b) => a[1] - b[1]);
    const i = xs.findIndex(([id]) => id === s.target);
    const n = xs[i < 0 ? 0 : clamp(i + d, 0, xs.length - 1)];
    if (n) s.chooseTarget(n[0]);
  }

  act(a: Action): void {
    this.session?.act(a);
  }
  private act2(a: Action): boolean {
    if (this.state === 'loading') return false;
    if (this.ui.isOpen) return this.ui.navigate(a);
    if (a === 'pause' && this.state === 'playing') {
      this.pause();
      return true;
    }
    const s = this.session;
    if (!s || this.state !== 'playing') return false;
    // At the VAR screen the triggers step through the replay; everywhere else the right one calls VAR.
    if (a === 'rightTrigger') return s.mode === 'review' ? false : this.act2('var');
    if (this.hand.length && (s.mode !== 'review' || (this.review?.walk ?? 0) >= 1.15)) {
      if (a === 'left' || a === 'right') {
        this.select(clamp(this.picked + (a === 'left' ? -1 : 1), 0, this.hand.length - 1));
        this.audio.uiClick();
        return true;
      }
      // Validating waits a beat, so a key pressed for something else can't answer for you.
      if (a === 'confirm') return s.limit - s.timer < 0.35 && s.mode !== 'review' ? true : s.act(this.hand[this.picked].action);
      if ((a === 'up' || a === 'down') && (s.mode === 'decide' || s.reviewing === 'case')) {
        this.cycle(a === 'up' ? -1 : 1);
        return true;
      }
    }
    if (s.mode === 'review' && this.review) {
      if (this.review.walk < 1.15) return true;
      if (a === 'toggle') {
        this.togglePlay();
        return true;
      }
      if (a === 'prevAngle' || a === 'nextAngle') {
        const i = VAR_ANGLES.indexOf(this.review.cams.angle);
        this.setAngle(VAR_ANGLES[(i + (a === 'nextAngle' ? 1 : 3)) % 4]);
        return true;
      }
      // On a controller the VAR button moves to the next angle once you're there.
      if (a === 'var') {
        this.setAngle(VAR_ANGLES[(VAR_ANGLES.indexOf(this.review.cams.angle) + 1) % 4]);
        return true;
      }
    }
    if (a === 'whistle' && s.mode === 'play') {
      if (s.act(a) && (s.mode as string) === 'decide') this.audio.whistle('short'); // a direct decision blows its own
      return s.mode !== 'play';
    }
    if (a === 'whistle') return false;
    return s.act(a);
  }

  // ------------------------------------------------------------------ the loop

  private loop = (now: number): void => {
    requestAnimationFrame(this.loop);
    const raw = this.last ? (now - this.last) / 1000 : 1 / 60;
    this.last = now;
    this.frame(Math.min(raw, 0.1), raw);
  };

  /** One frame. Public so tests can drive the game without a display clock. */
  frame(dt: number, raw = dt): void {
    if (!this.scene || this.warming) return;
    const began = performance.now();
    this.input.poll(dt);
    if (this.ui.isOpen) this.ui.scroll(this.input.stick.ry * dt);
    this.fps += (1 / Math.max(raw, 1e-3) - this.fps) * 0.05;
    if (this.prefs.fps && this.state !== 'menu') this.ui.fps(this.fps);
    if (this.state !== 'paused') {
      this.time += dt;
      if (!this.session || this.session.mode === 'play') this.adapt(raw);
      this.simulate(dt);
      if (this.review) this.drawReview(dt);
      else this.drawLive(dt);
      this.ui.update(dt);
      this.audio.setCrowdIntensity(this.state === 'playing' ? this.crowd : 0.2);
      // Turn the crowd down under anyone yelling at you.
      if (this.voices.shouting !== this.ducked) {
        this.ducked = this.voices.shouting;
        this.audio.setVolumes(this.prefs.master, 0.9, this.prefs.crowd * (this.ducked ? 0.45 : 1));
      }
      this.audio.update(dt);
      this.crowd +=
        (0.34 + 0.2 * (this.setup.level.bias ?? 0) + Math.max(this.match.anger[0], this.match.anger[1]) * 0.0022 - this.crowd) * (1 - Math.exp(-dt * 0.35));
      this.blink = Math.max(0, this.blink - dt * 4.5);
      this.ui.blink(this.blink);
      this.renderer.render(this.cam.camera);
    }
    this.input.endFrame();
    this.cost = performance.now() - began;
  }

  /** Hold 60 frames a second on laptops: resolution first, then effects, using upstream's controller. */
  private adapt(raw: number): void {
    const a = this.adaptive;
    if (!a?.frame(raw, 1 / 60, this.cost).changed) return;
    const l = LADDER[a.state.level],
      o = this.renderer.overrides;
    this.renderer.setResolutionScale(a.state.resScale * this.pixelCap);
    // A different quality level means rebuilding the stadium. That would freeze play, so until the next match
    // only the cheap savings are made: no glow, no edge smoothing.
    const same = l.quality === this.quality;
    this.nextQuality = same ? null : l.quality;
    const lower = !same && a.state.level > levelIndexFor(this.quality);
    const bloom = lower ? false : same ? l.overrides.bloom : o.bloom,
      msaa = lower ? 0 : same ? l.overrides.msaa : o.msaa;
    if (o.bloom === bloom && o.msaa === msaa) return;
    o.bloom = bloom;
    o.msaa = msaa;
    this.renderer.applyQuality(this.quality, this.cam.camera);
    a.interrupt();
  }

  /** Change quality from the settings: only what's drawn is rebuilt, the match carries on untouched. */
  private setQuality(q: Quality): void {
    const rebuild = q !== this.quality;
    this.quality = q;
    this.renderer.applyQuality(q, this.cam.camera);
    if (!rebuild || !this.scene) return;
    const s = this.setup;
    this.nextQuality = null;
    this.renderer.scene.remove(this.scene.view.root);
    this.retired?.dispose();
    this.retired = this.scene;
    this.scene = new RefScene(this.renderer, this.match, [s.home, s.away], s.time, q, this.characters, this.surface);
    this.drawLive(0);
  }

  private simulate(dt: number): void {
    const s = this.session,
      m = this.match;
    const want = s ? s.timeScale : 1;
    // Ease into slow motion; come out of it quickly.
    this.slow = want === 0 ? 0 : this.slow + (want - this.slow) * (1 - Math.exp(-dt * (want < this.slow ? 9 : 14)));
    if (this.slow > 0) {
      this.clock.advance(dt * this.slow, () => {
        this.prev.copyFrom(this.cur);
        m.step(SIM_DT, null);
        this.cur.capture(m);
        this.recorder.push(m);
      });
    }
    if (!s) return;
    if (this.state === 'playing') s.update(dt);
    if (this.redIn > 0 && (this.redIn -= dt) <= 0) this.scene!.showCard('red');
    if (this.cardUp > 0 && (this.cardUp -= dt) <= 0) this.scene!.showCard(null);
    if (this.finishTimer > 0 && (this.finishTimer -= dt) <= 0 && this.report) {
      this.state = 'done';
      this.ui.report(this.report.r, `${this.setup.title}, ${m.score[0]} – ${m.score[1]}`, this.report.best, this.nextStage());
    }
  }
  /** The career match after this one, if it can be played. */
  private nextStage(): Stage | null {
    const i = CAREER.findIndex((s) => s.id === this.setup.stage?.id);
    const next = i < 0 ? undefined : CAREER[i + 1];
    return next?.available ? next : null;
  }

  private drawLive(dt: number): void {
    const s = this.session,
      m = this.match,
      sc = this.scene!;
    const alpha = clamp(this.clock.acc / SIM_DT, 0, 1);
    const b = this.cur.ball,
      a = this.prev.ball;
    const L = this.look.set(a[0] + (b[0] - a[0]) * alpha, 0.5 + Math.min(3, b[1] * 0.55), a[2] + (b[2] - a[2]) * alpha);
    const e = m.eye;
    const dist = Math.hypot(L.x - e.x, L.z - e.z);
    let height = clamp(6.2 + dist * 0.2, 7, 12),
      tight = 1;
    if (s?.mode === 'decide' && s.case) {
      const i = s.case.incident;
      const o = m.world.players[i.offender].pos;
      // The kicker may be half a pitch away from a handball; only the arm matters.
      const v = i.kind === 'handball' ? o : m.world.players[i.victim].pos;
      L.set((o.x + v.x) / 2, 0.2, (o.z + v.z) / 2);
      height = 3.9 + Math.hypot(o.x - v.x, o.z - v.z) * 0.7;
      tight = 1.25;
    } else if (m.ghost.spot || (s?.mode === 'line' && s.line?.goal)) {
      // Nothing else matters now: the crossbar, the line and the ball.
      const g = m.ghost.spot ?? s!.line!;
      L.set(g.x, 1.05, g.z);
      height = 3.3;
      tight = 1.6;
    } else if (m.protest) {
      const p = m.protest;
      if (p.kind === 'manager') {
        sc.managerHead(p.team, L);
        L.y = 0.75;
        height = 4;
      } else {
        L.set(0, 0, 0);
        for (const id of p.ids) L.add(this.tmp.set(m.world.players[id].pos.x, 1.32, m.world.players[id].pos.z));
        L.multiplyScalar(1 / p.ids.length);
        // Mostly at the ringleader, who is closest and loudest.
        const lead = m.world.players[p.ids[0]].pos;
        L.lerp(this.tmp.set(lead.x, 1.32, lead.z), 0.7);
        L.y = 1.12;
        height = 2.9;
      }
    } else if (s?.mode === 'stand' && s.target >= 0) {
      const p = m.world.players[s.target].pos;
      L.set(p.x, 0.7, p.z);
      height = 4.4;
    }
    // Being shouted at from half a metre away is not a steady experience.
    if (m.protest && m.protest.kind === 'players' && !this.prefs.reduceMotion) {
      const k = 0.012 + m.protest.heat * 0.022;
      L.x += Math.sin(this.time * 17) * k;
      L.y += Math.sin(this.time * 23 + 1) * k;
    }
    this.cam.follow(e, L, height, dt, tight);
    sc.render(this.prev, this.cur, alpha, dt * Math.max(this.slow, 0.05), this.cam.camera, true, this.cam.yaw, this.crowd, this.time);
    if (!s) return;
    if (this.state !== 'playing' && this.state !== 'done') return;
    this.ui.status(m.score, m.minute, s.points, s.reviews, m.anger);
    this.ui.redCards([s.redCards(0), s.redCards(1)]);
    const deciding = s.mode === 'decide';
    if (deciding) {
      if (this.input.mouse.moved && !this.input.usingPad && this.input.mouse.y < innerHeight * 0.74) {
        const id = this.nearestOnScreen(this.input.mouse.x, this.input.mouse.y, 70);
        if (id >= 0 && s.candidates.includes(id)) s.chooseTarget(id);
      }
      this.tagTarget(s.target);
    } else {
      this.ui.tag(null);
      sc.highlight(null);
    }
    if (deciding || s.mode === 'line' || s.mode === 'protest') this.ui.time(s.timer / s.limit);
    const offer = s.canReview && (s.mode === 'stand' || (s.mode === 'play' && s.reviewWindow > 0));
    this.ui.whistleButton(s.mode === 'play' && m.phase === 'playing' && !m.ghost.active);
    this.ui.reviewOffer(offer ? (s.mode === 'stand' ? s.timer / s.limit : s.reviewWindow) : null);
  }
  private tagTarget(id: number): void {
    const p = this.match.world.players[id];
    if (!p) return;
    const pos = this.scene!.view.playerPos[id];
    if (this.project(id, this.tmp, this.lying(id) ? 0.8 : 2.02))
      this.ui.tag({ number: p.number, name: p.name }, clamp(this.tmp.x, 60, innerWidth - 60), clamp(this.tmp.y, 90, innerHeight - 60));
    this.scene!.highlight(pos, this.lying(id) ? '#ffd21a' : '#ffffff');
  }
}
