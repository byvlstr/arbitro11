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

import en from './en.json';

/**
 * Every word the player reads comes from a language file. To add a language: copy en.json to e.g. fr.json,
 * translate the values, and register it in LANGUAGES (missing keys fall back to English). For spoken lines
 * see scripts/autoref/build-voices.py.
 */
export type Key = keyof typeof en;
type Dictionary = Partial<Record<Key, string>>;
export const LANGUAGES: Record<string, { name: string; text: Dictionary }> = { en: { name: 'English', text: en } };

let current = 'en';
export const language = (): string => current;
export function setLanguage(code: string): void {
  if (!LANGUAGES[code]) return;
  current = code;
  document.documentElement.lang = code;
}
export function t(key: Key, values?: Record<string, string | number>): string {
  const s = LANGUAGES[current].text[key] ?? en[key] ?? key;
  return values ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? String(values[k]) : m)) : s;
}
/** For keys built at run time, such as `reason.${id}`. */
export const tk = (key: string, values?: Record<string, string | number>): string => t(key as Key, values);
