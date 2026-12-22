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

import { NATIONS, nationByCode } from '../../sim/nations';
import type { TeamIdentity } from '../../sim/teams';
import { Action, KEY_LABEL, PAD_LABEL } from '../input';
import { t, tk } from '../i18n';
import type { Report } from '../session';
import { CAREER, DifficultyName, LEVELS, Stage } from '../sim/stages';
import { Career, Prefs, careerTotal } from '../store';
import { VAR_ANGLES, VarAngle } from '../render/refCamera';
import { power } from '../sim/strength';
import { ICONS, h } from './dom';

export interface CardSpec {
  id: string;
  action: Action;
  label: string;
  colour?: 'yellow' | 'red' | 'petrol';
  given?: boolean;
}
export interface FriendlyChoice {
  home: string;
  away: string;
  level: DifficultyName;
  time: 'day' | 'dusk' | 'night';
}
export interface UIHost {
  prefs: Prefs;
  career: Career;
  act(a: Action): void;
  /** The mouse is over a card. */
  select(i: number): void;
  playStage(s: Stage): void;
  playFriendly(c: FriendlyChoice): void;
  prefsChanged(): void;
  resume(): void;
  quit(): void;
  again(): void;
  click(): void;
  setAngle(a: VarAngle): void;
  scrubTo(f: number): void;
  togglePlay(): void;
}
const base = import.meta.env?.BASE_URL ?? './';
const flag = (n: TeamIdentity): HTMLElement => h('img.flag', { src: base + (n.flag ?? '').replace(/^\.?\//, ''), alt: '' });
/** Team power as a number and a bar. */
const powerBar = (code: string): HTMLElement => {
  const v = power(code);
  return h('span.power', { title: t('power.note') }, h('b', null, String(v)), h('u', null, h('i', { style: `width:${Math.round(((v - 40) / 60) * 100)}%` })));
};
const GAMEPAD =
  '<svg viewBox="0 0 32 22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 2h13c4.2 0 6 3 7 8.5.8 4.6.6 9.3-2.3 9.5-2.5.2-3.7-4.5-6.2-4.5H11c-2.5 0-3.7 4.7-6.2 4.5C1.900 19.8 1.7 15.1 2.5 10.5 3.5 5 5.3 2 9.5 2Z"/><path d="M10.5 6v5M8 8.5h5"/><g fill="currentColor" stroke="none"><circle cx="20" cy="10" r="1.5"/><circle cx="23.5" cy="7" r="1.5"/></g></svg>';
const wordmark = (): HTMLElement => {
  const m = h('h1.mark', { ariaLabel: 'Arbitro XI' }, 'Arbitro');
  m.append(h('i', null, 'XI'));
  return m;
};

/** All menus and the on-pitch interface, as plain HTML over the 3D view. */
export class RefUI {
  private screen: HTMLElement | null = null;
  private backTo: (() => void) | null = null;
  private hud: HTMLElement;
  private el: Record<string, HTMLElement> = {};
  private pad = false;
  private cards: CardSpec[] = [];
  private chosen = 0;
  private slipTimer = 0;
  private subTimer = 0;
  private newsTimer = 0;
  private friendly: FriendlyChoice = { home: 'FRA', away: 'BRA', level: 'normal', time: 'night' };
  private text = new WeakMap<HTMLElement, string>();

  constructor(
    private root: HTMLElement,
    private host: UIHost,
  ) {
    this.hud = h('div', { className: 'hidden' });
    root.append(this.hud);
  }

  // ------------------------------------------------------------------ screens

  private open(el: HTMLElement | null, back: (() => void) | null = null, focus = true): void {
    this.screen?.remove();
    this.screen = el;
    this.backTo = back;
    if (!el) return;
    this.root.append(el);
    if (focus) el.querySelector<HTMLElement>('[data-first], button, select')?.focus({ preventScroll: true });
  }
  close(): void {
    this.open(null);
  }
  get isOpen(): boolean {
    return !!this.screen;
  }
  private btn(cls: string, label: string, onclick: () => void, first = false): HTMLElement {
    return h(
      'button',
      {
        className: cls,
        onclick: () => {
          this.host.click();
          onclick();
        },
        ...(first ? { 'data-first': '1' } : {}),
      },
      label,
    );
  }

  private splash: HTMLElement | null = null;
  loading(f: number, text: string): void {
    // index.html already holds this screen, so the logo shows before any script has loaded. Later loads reuse it.
    this.splash ??= this.root.querySelector<HTMLElement>('.loading');
    if (this.screen !== this.splash) {
      if (this.splash!.isConnected) this.screen = this.splash;
      else this.open(this.splash, null, false);
    }
    this.screen!.querySelector<HTMLElement>('.bar b')!.style.width = `${Math.round(f * 100)}%`;
    this.screen!.querySelector('.bar + p')!.textContent = text;
  }
  failed(message: string): void {
    this.open(
      h(
        'div.screen.loading',
        null,
        h('div', null, h('h2', { style: 'font-size:3em' }, t('loading.failed')), h('p', { style: 'margin-top:.8em;max-width:36em' }, message)),
      ),
    );
  }

  menu(): void {
    this.hideHud();
    const nav = h(
      'nav',
      null,
      this.btn('', t('menu.career'), () => this.careerScreen(), true),
      this.btn('', t('menu.friendly'), () => this.friendlyScreen()),
      this.btn('', t('menu.how'), () => this.how(() => this.menu())),
      this.btn('', t('menu.settings'), () => this.settings(() => this.menu())),
      this.btn('', t('menu.credits'), () => this.credits()),
    );
    this.open(
      h(
        'div.screen.menu',
        null,
        h('div', null, wordmark(), h('p.tag-line', null, t('app.tagline')), nav),
        h('p.pad-hint', null, h('span', { innerHTML: GAMEPAD, ariaHidden: 'true' }), t('menu.gamepad')),
      ),
    );
  }

  careerScreen(): void {
    const c = this.host.career;
    const open = CAREER.filter((s) => s.available);
    const fresh = open.find((s) => !c.stages[s.id]) ?? open[open.length - 1];
    const list = h(
      'ol.ladder',
      null,
      ...CAREER.map((s, i) => {
        const a = nationByCode(s.home)!,
          b = nationByCode(s.away)!;
        const best = c.stages[s.id];
        const state = s.available
          ? h(
              'div.state',
              null,
              best
                ? h('p', { style: 'margin-bottom:.4em' }, `${t('report.points')} ${best.points}, ${t('career.best', { rating: best.rating }).toLowerCase()}`)
                : null,
              this.btn(best ? 'btn' : 'btn go', t('career.play'), () => this.brief(s), s === fresh),
            )
          : h('div.state', null, t('career.locked'));
        return h(
          'li',
          { className: s.available ? '' : 'locked' },
          h('span.n', null, String(i + 1)),
          h('span.teams', null, flag(a), `${a.short} v ${b.short}`, flag(b), h('small.pw', null, `${power(a.short)} – ${power(b.short)}`)),
          h('div.what', null, h('b', null, tk(`stage.${s.id}.title`) + (s.year ? `, ${s.year}` : '')), tk(`stage.${s.id}.new`)),
          state,
        );
      }),
    );
    const said = h('p', { role: 'status' });
    const share = this.btn('btn plain', t('career.share'), () => {
      const text = t('career.shareText', { points: careerTotal(c), rating: c.lastRating });
      const fallback = (): void => {
        said.textContent = t('career.copyFailed', { text });
        said.style.userSelect = 'text';
      };
      try {
        navigator.clipboard.writeText(text).then(() => {
          said.textContent = t('career.copied');
        }, fallback);
      } catch {
        fallback();
      }
    });
    const played = Object.keys(c.stages).length > 0;
    this.open(
      h(
        'div.screen.dim',
        null,
        h(
          'div.sheet',
          null,
          h('h2', null, t('career.title')),
          h('p.intro', null, t('career.intro')),
          list,
          h('div.total', null, h('b', null, String(careerTotal(c))), h('span', null, t('career.total'))),
          h(
            'div.row',
            { style: 'margin-top:1em' },
            played && share,
            this.btn('btn plain', t('menu.back'), () => this.menu()),
            said,
          ),
        ),
      ),
      () => this.menu(),
    );
  }

  private brief(s: Stage): void {
    const a = nationByCode(s.home)!,
      b = nationByCode(s.away)!;
    const n = s.level.reviews;
    this.open(
      h(
        'div.screen.dim',
        null,
        h(
          'div.sheet.narrow',
          null,
          h('h2', null, `${a.name} v ${b.name}`),
          h('div.duel', { 'aria-label': t('power.label') }, flag(a), powerBar(a.short), h('span', null, t('power.label')), powerBar(b.short), flag(b)),
          h('p.intro', null, tk(`stage.${s.id}.new`)),
          h(
            'ul.bul',
            null,
            // Later matches say what's new; the basics were covered in the first.
            !!s.level.ghostGoals && h('li', null, t('brief.goalLine')),
            s.level.oldLaws && h('li', null, t('brief.oldLaws')),
            s.level.bias ? h('li', null, t('brief.bias', { team: a.name })) : !s.level.oldLaws && h('li', null, t('brief.fouls')),
            s.level.backchat && h('li', null, t('brief.backchat')),
            s.level.finale && h('li', null, t('brief.finale')),
            h('li', null, t('brief.whistle', { key: (this.pad ? PAD_LABEL : KEY_LABEL).whistle ?? '' })),
            !s.level.bias && !s.level.oldLaws && h('li', null, t('brief.lines')),
            h('li', null, n ? t('brief.var', { n }) : t('brief.noVar')),
            h('li', null, t('brief.style')),
          ),
          h(
            'div.row',
            null,
            this.btn('btn go', t('brief.ready'), () => this.host.playStage(s), true),
            this.btn('btn plain', t('menu.back'), () => this.careerScreen()),
          ),
        ),
      ),
      () => this.careerScreen(),
    );
  }

  private select<T extends string>(label: string, value: T, options: Array<[T, string]>, set: (v: T) => void): HTMLElement {
    const sel = h('select', { onchange: () => set(sel.value as T) }, ...options.map(([v, text]) => h('option', { value: v, selected: v === value }, text)));
    return h('label', null, label, sel);
  }
  private range(label: string, value: number, set: (v: number) => void): HTMLElement {
    const i = h('input', { type: 'range', min: '0', max: '100', value: String(Math.round(value * 100)), oninput: () => set(Number(i.value) / 100) });
    return h('label', null, label, i);
  }

  friendlyScreen(): void {
    const f = this.friendly;
    const nations = [...NATIONS].sort((a, b) => a.name.localeCompare(b.name)).map((n) => [n.short, `${n.name} (${power(n.short)})`] as [string, string]);
    const err = h('p.err', { role: 'alert' });
    const levels = (Object.keys(LEVELS) as DifficultyName[]).map((l) => [l, tk(`level.${l}`)] as [DifficultyName, string]);
    this.open(
      h(
        'div.screen.dim',
        null,
        h(
          'div.sheet.narrow',
          null,
          h('h2', null, t('friendly.title')),
          h('p.intro', null, t('friendly.intro')),
          h(
            'div.fields',
            null,
            this.select(t('friendly.home'), f.home, nations, (v) => {
              f.home = v;
            }),
            this.select(t('friendly.away'), f.away, nations, (v) => {
              f.away = v;
            }),
            this.select(t('friendly.level'), f.level, levels, (v) => {
              f.level = v;
            }),
            this.select(
              t('friendly.time'),
              f.time,
              (['day', 'dusk', 'night'] as const).map((k) => [k, tk(`time.${k}`)]),
              (v) => {
                f.time = v;
              },
            ),
          ),
          err,
          h(
            'div.row',
            { style: 'margin-top:.6em' },
            this.btn('btn go', t('friendly.start'), () => {
              if (f.home === f.away) err.textContent = t('friendly.sameTeam');
              else this.host.playFriendly({ ...f });
            }),
            this.btn('btn plain', t('menu.back'), () => this.menu()),
          ),
        ),
      ),
      () => this.menu(),
    );
  }

  how(back: () => void): void {
    const row = (what: string, a: Action, mouse: string): HTMLElement =>
      h(
        'tr',
        null,
        h('td', null, what),
        h('td', null, KEY_LABEL[a] ? h('kbd', null, KEY_LABEL[a]) : null),
        h('td', null, PAD_LABEL[a] ? h('kbd', null, PAD_LABEL[a]) : null),
        h('td', null, mouse),
      );
    const card = t('how.mouseCard');
    this.open(
      h(
        'div.screen.dim',
        null,
        h(
          'div.sheet',
          null,
          h('h2', null, t('how.title')),
          h('p.intro', null, t('how.move')),
          h(
            'table.keys',
            null,
            h('tr', null, h('th', null, t('how.action')), h('th', null, t('how.keyboard')), h('th', null, t('how.pad')), h('th', null, t('how.mouse'))),
            row(t('call.playOn'), 'playOn', card),
            row(t('call.foul'), 'foul', card),
            row(t('call.warning'), 'warning', card),
            row(t('call.yellow'), 'yellow', card),
            row(t('call.red'), 'red', card),
            row(t('review.offer'), 'var', card),
            h(
              'tr',
              null,
              h('td', null, t('how.choose')),
              h('td', null, h('kbd', null, t('how.arrows'))),
              h('td', null, h('kbd', null, t('how.dpad'))),
              h('td', null, t('how.mouseHover')),
            ),
            row(t('how.confirm'), 'confirm', card),
            h(
              'tr',
              null,
              h('td', null, t('how.pointAt')),
              h('td', null, h('kbd', null, t('how.arrowsPlayer'))),
              h('td', null, h('kbd', null, t('how.dpadPlayer'))),
              h('td', null, t('how.mousePlayer')),
            ),
            row(t('how.whistle'), 'whistle', ''),
            row(t('how.pause'), 'pause', ''),
          ),
          h('h3', null, t('how.scoring')),
          h(
            'ul.bul',
            null,
            h('li', null, t('how.scoring1')),
            h('li', null, t('how.scoring2')),
            h('li', null, t('how.scoring3')),
            h('li', null, t('how.scoring4')),
            h('li', null, t('how.scoring5')),
            h('li', null, t('how.scoring6')),
          ),
          h('div.row', null, this.btn('btn', t('menu.back'), back, true)),
        ),
      ),
      back,
    );
  }

  settings(back: () => void): void {
    const p = this.host.prefs;
    const set =
      <K extends keyof Prefs>(k: K) =>
      (v: Prefs[K]): void => {
        p[k] = v;
        this.host.prefsChanged();
      };
    const onoff = (k: 'reduceMotion' | 'fps'): HTMLElement =>
      this.select(
        t(k === 'fps' ? 'settings.fps' : 'settings.motion'),
        p[k] ? '1' : '0',
        [
          ['0', t('settings.off')],
          ['1', t('settings.on')],
        ],
        (v) => set(k)(v === '1'),
      );
    this.open(
      h(
        'div.screen.dim',
        null,
        h(
          'div.sheet.narrow',
          null,
          h('h2', { style: 'margin-bottom:.6em' }, t('settings.title')),
          h(
            'div.fields',
            null,
            this.select(
              t('settings.graphics'),
              p.graphics,
              (['auto', 'low', 'medium', 'high', 'ultra'] as const).map((q) => [q, tk(`settings.${q}`)]),
              set('graphics'),
            ),
            onoff('reduceMotion'),
            this.range(t('settings.master'), p.master, set('master')),
            this.range(t('settings.crowd'), p.crowd, set('crowd')),
            this.range(t('settings.voices'), p.voices, set('voices')),
            onoff('fps'),
          ),
          h(
            'div.row',
            null,
            this.btn('btn', t('menu.back'), back),
            this.btn('btn plain', t('settings.fullscreen'), () => {
              if (document.fullscreenElement) void document.exitFullscreen();
              else document.documentElement.requestFullscreen().catch(() => {});
            }),
          ),
        ),
      ),
      back,
    );
  }

  credits(): void {
    const li = (k: Parameters<typeof t>[0]): HTMLElement => h('li', null, t(k));
    const link = (href: string, text: string): HTMLElement =>
      h('a', { href, target: '_blank', rel: 'noopener', style: 'color:var(--petrol);font-weight:600' }, text);
    this.open(
      h(
        'div.screen.dim',
        null,
        h(
          'div.sheet.narrow',
          null,
          h('h2', null, t('credits.title')),
          h('p', { style: 'margin:.6em 0' }, t('credits.engine')),
          h('p', null, link('https://github.com/byvlstr/arbitro11', t('credits.source'))),
          h('p', { style: 'margin-top:.3em' }, link('https://github.com/chrisguindon/open-clutch-xi', t('credits.engineLink'))),
          h('p', { style: 'margin:.9em 0 .3em' }, t('credits.changes')),
          h('p', null, t('credits.licence'), ' ', link(`${base}NOTICE.txt`, t('credits.notice'))),
          h(
            'ul.bul',
            { style: 'margin-top:1.2em' },
            li('credits.characters'),
            li('credits.turf'),
            li('credits.sounds'),
            li('credits.voices'),
            li('credits.flags'),
            li('credits.type'),
            li('credits.three'),
          ),
          h('p', { style: 'margin-top:.9em' }, t('credits.people')),
          h(
            'div.row',
            null,
            this.btn('btn', t('menu.back'), () => this.menu(), true),
          ),
        ),
      ),
      () => this.menu(),
    );
  }

  pause(): void {
    const back = (): void => this.pause();
    this.open(
      h(
        'div.screen.dim',
        null,
        h(
          'div.sheet.narrow',
          null,
          h('h2', null, t('pause.title')),
          h(
            'div.row',
            null,
            this.btn('btn go', t('pause.resume'), () => this.host.resume(), true),
            this.btn('btn', t('menu.how'), () => this.how(back)),
            this.btn('btn', t('menu.settings'), () => this.settings(back)),
            this.btn('btn plain', t('pause.quit'), () => this.host.quit()),
          ),
        ),
      ),
      () => this.host.resume(),
    );
  }

  report(r: Report, title: string, best: boolean, next: Stage | null = null): void {
    this.hideHud();
    const fact = (k: string, v: string): HTMLElement[] => [h('div', null, h('dt', null, k), h('dd', null, v))];
    const sum = r.rating >= 8.3 ? 'great' : r.rating >= 6.5 ? 'good' : r.rating >= 4.5 ? 'mixed' : 'bad';
    const text = (k: string): string => (k ? tk(k).replace('?', '') : '');
    this.open(
      h(
        'div.screen.dim',
        null,
        h(
          'div.sheet',
          null,
          h('h2', null, t('report.title')),
          h('p', { style: 'margin-bottom:1.6em' }, title),
          h(
            'div.report-top',
            null,
            h('div.rating', { 'aria-label': `${t('report.rating')} ${r.rating}` }, r.rating.toFixed(1), h('small', null, '/10')),
            h(
              'div',
              null,
              h('p', { style: 'font-size:1.15em;margin-bottom:1em' }, tk(`report.summary.${sum}`), best ? ` ${t('report.newBest')}.` : ''),
              h(
                'dl.facts',
                { style: 'margin:0' },
                ...fact(t('report.points'), String(r.points)),
                ...fact(t('report.accuracy'), `${r.accuracy}%`),
                ...fact(t('report.consistency'), `${r.consistency}%`),
                ...fact(t('report.control'), `${r.control}%`),
                ...fact(t('report.style'), tk(`report.style.${r.style}`)),
              ),
            ),
          ),
          h(
            'table',
            null,
            h(
              'tr',
              null,
              h('th', null, t('report.minute')),
              h('th', null, t('report.incident')),
              h('th', null, t('report.you')),
              h('th', null, t('report.them')),
              h('th.num', null, t('report.points')),
            ),
            ...r.log.map((l) =>
              h(
                'tr',
                null,
                h('td', null, `${l.minute}'`),
                h('td', null, text(l.kind)),
                h('td', null, text(l.you)),
                h('td', null, text(l.them)),
                h('td.num', null, h('span', { className: `pts ${l.grade}` }, (l.points > 0 ? '+' : '') + l.points)),
              ),
            ),
          ),
          h(
            'div.row',
            null,
            next && this.btn('btn go', t('report.next', { teams: `${next.home} v ${next.away}` }), () => this.brief(next), true),
            this.btn(next ? 'btn' : 'btn go', t('report.again'), () => this.host.again(), !next),
            this.btn('btn', t('menu.career'), () => this.careerScreen()),
            this.btn('btn plain', t('report.menu'), () => this.menu()),
          ),
        ),
      ),
      () => this.menu(),
    );
    this.screen!.querySelector('.sheet')!.scrollTop = 0;
  }

  private scrollRest = 0;
  /** Scroll the open screen with the right stick; `f` is stick position × seconds. */
  scroll(f: number): void {
    const sheet = this.screen?.querySelector<HTMLElement>('.sheet');
    if (!sheet || !f) return;
    // Whole pixels only, carrying the rest over, or a gentle push would round away to nothing.
    const want = f * innerHeight * 1.5 + this.scrollRest;
    const px = Math.trunc(want);
    this.scrollRest = want - px;
    sheet.scrollTop += px;
  }

  /** Controller and keyboard movement through whatever screen is open. */
  navigate(a: Action): boolean {
    if (!this.screen) return false;
    if (a === 'back' || a === 'pause') {
      this.backTo?.();
      return true;
    }
    const items = [...this.screen.querySelectorAll<HTMLElement>('button, select, input')];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const cur = items[at];
    if (a === 'confirm') {
      if (cur instanceof HTMLButtonElement) cur.click();
      return true;
    }
    if ((a === 'left' || a === 'right') && (cur instanceof HTMLSelectElement || cur instanceof HTMLInputElement)) {
      const d = a === 'left' ? -1 : 1;
      if (cur instanceof HTMLSelectElement) {
        cur.selectedIndex = (cur.selectedIndex + d + cur.length) % cur.length;
        cur.dispatchEvent(new Event('change'));
      } else {
        cur.value = String(Number(cur.value) + d * 5);
        cur.dispatchEvent(new Event('input'));
      }
      return true;
    }
    if (a !== 'up' && a !== 'down' && a !== 'left' && a !== 'right') return false;
    const d = a === 'up' || a === 'left' ? -1 : 1;
    const next = items[(at + d + items.length) % items.length];
    next?.focus();
    next?.scrollIntoView({ block: 'nearest' });
    return true;
  }

  // ------------------------------------------------------------------ on the pitch

  showHud(home: TeamIdentity, away: TeamIdentity, reviews: number): void {
    const e = this.el;
    const mk = (k: string, el: HTMLElement): HTMLElement => (e[k] = el);
    const bar = (k: string): HTMLElement => h('u', null, mk(k, h('b', null)));
    this.hud.replaceChildren(
      h(
        'div.board',
        null,
        h('span', null, mk('reds0', h('i.reds', null)), flag(home), home.short),
        mk('score', h('span.sc', null, '0 – 0')),
        h('span', null, mk('reds1', h('i.reds', null)), away.short, flag(away)),
        mk('min', h('span.min', null, "0'")),
      ),
      h(
        'div.mine',
        null,
        h('div', null, h('span.lab', null, t('hud.points')), mk('points', h('span.val', null, '0'))),
        h(
          'div',
          { className: reviews ? '' : 'hidden' },
          h('span.lab', null, t('hud.reviews')),
          mk('reviews', h('div.rev', null, ...Array.from({ length: reviews }, () => h('i.on', null)))),
        ),
        h('div', null, h('span.lab', null, t('hud.temper')), h('div.temper', null, home.short, bar('temper0'), away.short, bar('temper1'))),
      ),
      mk('tag', h('div.name-tag.hidden', null)),
      mk('slip', h('div.slip.hidden', { role: 'status' })),
      mk('news', h('div.news.hidden', { role: 'status' })),
      mk('tv', h('div.tv.hidden', null)),
      mk('sub', h('div.sub.hidden', null)),
      mk(
        'whistle',
        h(
          'button.whistle.hidden',
          { tabIndex: -1, onclick: () => this.host.act('whistle') },
          h('span', { innerHTML: ICONS.foul }),
          t('hud.whistle'),
          h('kbd', null, (this.pad ? PAD_LABEL : KEY_LABEL).whistle ?? ''),
        ),
      ),
      h(
        'div.play-area',
        null,
        mk('ask', h('div.ask.hidden', null)),
        mk('scrub', h('div.scrub.hidden', null)),
        mk('hand', h('div.hand.hidden', null)),
        mk('pill', h('div.hidden', null)),
      ),
      mk('blink', h('div.blink', null)),
      mk('fps', h('div.fps.hidden', null)),
    );
    this.hud.className = '';
  }
  hideHud(): void {
    this.hud.className = 'hidden';
    this.hud.replaceChildren();
    this.el = {};
  }
  private put(k: string, s: string): void {
    const el = this.el[k];
    if (!el || this.text.get(el) === s) return;
    this.text.set(el, s);
    el.textContent = s;
  }
  status(score: [number, number], minute: number, points: number, reviews: number, anger: readonly [number, number]): void {
    if (!this.el.score) return;
    this.put('score', `${score[0]} – ${score[1]}`);
    this.put('min', `${Math.min(90, Math.floor(minute))}'`);
    this.put('points', String(points));
    [...this.el.reviews.children].forEach((c, i) => c.classList.toggle('on', i < reviews));
    for (const i of [0, 1] as const) {
      const b = this.el[`temper${i}`];
      b.style.width = `${Math.round(anger[i])}%`;
      b.className = anger[i] > 66 ? 'hot' : anger[i] > 33 ? 'warm' : '';
    }
  }

  /** A tiny red card above a team's name for each one it has been shown. */
  redCards(n: [number, number]): void {
    for (const i of [0, 1] as const) {
      const el = this.el[`reds${i}`];
      if (!el || el.childElementCount === n[i]) continue;
      el.replaceChildren(...Array.from({ length: n[i] }, () => h('b', null)));
      el.setAttribute('role', 'img');
      el.setAttribute('aria-label', n[i] ? t('hud.reds', { n: n[i] }) : '');
    }
  }

  setPad(pad: boolean): void {
    this.pad = pad;
    if (this.cards.length) this.deal(this.cards, this.chosen);
    if (this.el.whistle) this.el.whistle.querySelector('kbd')!.textContent = (pad ? PAD_LABEL : KEY_LABEL).whistle ?? '';
    const offer = this.el.pill?.querySelector('kbd');
    if (offer) offer.textContent = this.key('var', 0);
  }
  private key(a: Action, i: number): string {
    // Two- and three-card hands always use the first keys, whatever the cards say.
    return this.pad ? (PAD_LABEL[a] ?? '') : (KEY_LABEL[a] ?? String(i + 1));
  }
  /** Show a hand of cards to choose from (empty = none), one of them picked out. */
  deal(cards: CardSpec[], chosen = 0): void {
    this.cards = cards;
    this.chosen = chosen;
    const hand = this.el.hand;
    if (!hand) return;
    hand.classList.toggle('hidden', !cards.length);
    const mid = (cards.length - 1) / 2;
    hand.replaceChildren(
      ...cards.map((c, i) => {
        const key = this.key(c.action, i);
        const b = h(
          'button',
          {
            className: `card ${c.colour ?? ''} ${c.given ? 'given' : ''}`,
            tabIndex: -1,
            style: `--a:${((i - mid) * 3.4).toFixed(1)}deg`,
            onclick: () => this.host.act(c.action),
            onpointermove: () => {
              if (this.chosen !== i) this.host.select(i);
            },
          },
          key ? h('kbd', null, key) : null,
        );
        b.insertAdjacentHTML('beforeend', ICONS[c.id] ?? '');
        b.append(h('b', null, c.label));
        return b;
      }),
    );
    this.choose(chosen);
  }
  /** Move the highlight to another card. */
  choose(i: number): void {
    this.chosen = i;
    const hand = this.el.hand;
    if (!hand) return;
    [...hand.children].forEach((c, k) => {
      c.classList.toggle('chosen', k === i);
      c.querySelector('.ok')?.remove();
      if (k === i) c.append(h('span.ok', null, (this.pad ? PAD_LABEL : KEY_LABEL).confirm ?? ''));
    });
  }
  ask(title: string | null, detail = '', timed = false): void {
    const a = this.el.ask;
    if (!a) return;
    a.classList.toggle('hidden', title === null);
    if (title === null) return;
    a.replaceChildren(h('h2', null, title), detail ? h('p', null, detail) : '', timed ? h('div.time', null, (this.el.time = h('b', null))) : '');
  }
  time(f: number): void {
    const b = this.el.time;
    if (!b) return;
    b.style.transform = `scaleX(${Math.max(0, f).toFixed(3)})`;
    b.className = f < 0.3 ? 'low' : '';
  }
  /** The referee's own whistle, there whenever play is live. */
  whistleButton(on: boolean): void {
    this.el.whistle?.classList.toggle('hidden', !on);
  }
  /** The "check the monitor" prompt; `f` is the share of its time left, or null to hide it. */
  reviewOffer(f: number | null): void {
    const p = this.el.pill;
    if (!p) return;
    if (f === null) {
      if (p.firstChild) p.replaceChildren();
      p.className = 'hidden';
      return;
    }
    if (!p.firstChild) {
      p.className = '';
      p.append(h('button.pill', { onclick: () => this.host.act('var') }, t('review.offer'), h('kbd', null, this.key('var', 0)), h('b', null)));
    }
    p.querySelector<HTMLElement>('.pill b')!.style.transform = `scaleX(${f.toFixed(3)})`;
  }
  /** Label over the chosen player, at screen position (px), or hidden. */
  tag(text: { number: number; name: string } | null, x = 0, y = 0): void {
    const g = this.el.tag;
    if (!g) return;
    g.classList.toggle('hidden', !text);
    if (!text) return;
    const s = `${text.number}${text.name}`;
    if (this.text.get(g) !== s) {
      this.text.set(g, s);
      g.replaceChildren(h('span.n', null, String(text.number)), text.name);
    }
    g.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -135%)`;
  }
  slip(kind: 'good' | 'ok' | 'bad', title: string, points: number, lines: string[]): void {
    const s = this.el.slip;
    if (!s) return;
    s.className = `slip show ${kind}`;
    s.replaceChildren(
      h('h3', null, title, h('span', { className: `pts ${points < 0 ? 'bad' : 'good'}` }, (points > 0 ? '+' : '') + points)),
      ...lines.filter(Boolean).map((l) => h('p', null, l)),
    );
    this.slipTimer = 4.6;
  }
  subtitle(text: string, seconds = 2.4): void {
    const s = this.el.sub;
    if (!s || !text) return;
    s.textContent = text;
    s.className = `sub${this.cards.length ? '' : ' low'}`;
    s.style.bottom = this.cards.length ? '37vh' : '';
    this.subTimer = seconds;
  }
  news(text: string, seconds = 2.6): void {
    const n = this.el.news;
    if (!n) return;
    n.textContent = text;
    n.className = 'news show';
    this.newsTimer = seconds;
  }
  clearNews(): void {
    this.newsTimer = 0;
    if (this.el.news) this.el.news.className = 'news';
  }
  blink(f: number): void {
    if (this.el.blink) this.el.blink.style.opacity = f.toFixed(2);
  }
  fps(v: number | null): void {
    this.el.fps?.classList.toggle('hidden', v === null);
    if (v !== null) this.put('fps', `${Math.round(v)} fps`);
  }
  update(dt: number): void {
    const fade = (k: 'slip' | 'sub' | 'news', left: number): number => {
      if (left <= 0) return 0;
      const n = left - dt;
      if (n <= 0) this.el[k]?.classList.add('hidden');
      return n;
    };
    this.slipTimer = fade('slip', this.slipTimer);
    this.subTimer = fade('sub', this.subTimer);
    this.newsTimer = fade('news', this.newsTimer);
  }

  // ------------------------------------------------------------------ the monitor

  monitor(on: boolean, line = false, angle: VarAngle = 'close'): void {
    const { tv, scrub } = this.el;
    if (!tv) return;
    tv.classList.toggle('hidden', !on);
    scrub.classList.toggle('hidden', !on);
    this.hud.className = on ? 'reviewing' : '';
    if (!on) return;
    const cap = (a: string): string => a[0].toUpperCase() + a.slice(1);
    const angles = VAR_ANGLES.map((a) =>
      h(
        'button',
        { onclick: () => this.host.setAngle(a), 'aria-pressed': String(a === angle), 'data-angle': a },
        tk(line ? `review.angle.line${cap(a)}` : `review.angle.${a}`),
      ),
    );
    tv.replaceChildren(h('div.top', null, h('h2', null, t('review.title')), h('div.angles', { role: 'group' }, ...angles)));
    const play = (this.el.play = h('button', { onclick: () => this.host.togglePlay() }, t('review.pause')));
    const track = h('input', {
      type: 'range',
      min: '0',
      max: '1000',
      value: '0',
      tabIndex: -1,
      'aria-label': t('review.title'),
      oninput: () => this.host.scrubTo(Number(track.value) / 1000),
    });
    this.el.track = track;
    scrub.replaceChildren(play, track, h('span', null, t(this.pad ? 'review.helpPad' : 'review.help')));
  }
  monitorState(f: number, playing: boolean, angle: VarAngle): void {
    const tr = this.el.track as HTMLInputElement | undefined;
    if (!tr) return;
    if (document.activeElement !== tr || playing) tr.value = String(Math.round(f * 1000));
    this.put('play', t(playing ? 'review.pause' : 'review.play'));
    for (const b of this.el.tv.querySelectorAll<HTMLElement>('[data-angle]')) b.setAttribute('aria-pressed', String(b.dataset.angle === angle));
  }
}
