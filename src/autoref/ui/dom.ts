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

type Child = Node | string | null | false | undefined;
/** Tiny element builder: h('button.btn.go', { onclick }, 'Kick off'). */
export function h<K extends keyof HTMLElementTagNameMap>(
  sel: K | `${K}.${string}`,
  props: Record<string, unknown> | null,
  ...kids: Child[]
): HTMLElementTagNameMap[K] {
  const [tag, ...cls] = sel.split('.');
  const e = document.createElement(tag) as HTMLElementTagNameMap[K];
  if (cls.length) e.className = cls.join(' ');
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on')) (e as unknown as Record<string, unknown>)[k] = v;
    else if (k === 'style') e.setAttribute('style', String(v));
    else if (k in e && k !== 'list') (e as unknown as Record<string, unknown>)[k] = v;
    else e.setAttribute(k, String(v));
  }
  for (const c of kids) if (c) e.append(c);
  return e;
}
const svg = (body: string): string =>
  `<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
export const ICONS: Record<string, string> = {
  playOn: svg('<path d="M4 11c5-3 8-3 11 1s6 5 12 2M22 9l6 5-6 5M4 21c5-3 8-3 11 1"/>'),
  foul: svg('<circle cx="12" cy="19" r="8"/><circle cx="12" cy="19" r="2.4"/><path d="M12 11h17v6l-9 1M22 6l1-4M27 7l3-3"/>'),
  warning: svg('<path d="M4 6h24v16H15l-7 6v-6H4z"/><path d="M16 10v5M16 18.4v.2"/>'),
  yellow: svg('<rect x="9" y="4" width="15" height="22" rx="2" transform="rotate(8 16 15)"/>'),
  red: svg('<rect x="9" y="4" width="15" height="22" rx="2" transform="rotate(8 16 15)"/>'),
  var: svg('<rect x="3" y="6" width="26" height="17" rx="1"/><path d="M11 28h10M14 11v7l5-3.500z"/>'),
  confirm: svg('<path d="M5 17l7 7L27 8"/>'),
  overrule: svg('<path d="M8 8l16 16M24 8L8 24"/>'),
  calm: svg('<path d="M4 12h24M4 20h24M9 6l-5 6 5 6"/><path d="M23 14l5 6-5 6"/>'),
};
ICONS.calm = svg('<path d="M6 13v6a10 10 0 0020 0v-6M11 14V6M16 14V4M21 14V6"/>');
