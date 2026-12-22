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

import { describe, expect, test } from 'vitest';
import { SEO, llmsTxt, robotsTxt, seoTags } from '../../src/autoref/seo';
import { CAREER, LEVELS } from '../../src/autoref/sim/stages';
import { NATIONS } from '../../src/sim/nations';

const json = (html: string): Record<string, unknown> => JSON.parse(/ld\+json">(.*?)<\/script>/s.exec(html)![1]) as Record<string, unknown>;
describe('search and AI metadata', () => {
  test('fits what search engines display', () => {
    expect(SEO.title.length).toBeLessThanOrEqual(60);
    expect(SEO.description.length).toBeLessThanOrEqual(170);
  });
  test('structured data is valid, and names a URL only when there is one', () => {
    expect(json(seoTags('')).name).toBe('Arbitro XI');
    expect(json(seoTags('')).url).toBeUndefined();
    expect(json(seoTags('https://example.org/')).image).toBe('https://example.org/social-card.jpg');
    expect(robotsTxt('')).not.toContain('Sitemap');
  });
  test('the facts still match the game', () => {
    expect(SEO.features.join()).toContain(`${NATIONS.length} national teams`);
    expect(Object.keys(LEVELS).length).toBe(4);
    expect(CAREER.length).toBe(7);
    expect(CAREER.filter((s) => s.available).map((s) => s.id)).toEqual(['friendly', 'usa-iran', 'eng-ger-1966']); // or update llmsTxt
    expect(llmsTxt('')).toContain('first three are playable');
  });
});
