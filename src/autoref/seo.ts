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

/**
 * What search engines and AI assistants are told about the game, in one place. Used by vite.config.ts at
 * build time, so plain Node only. Everything here must be true of the current version: update it when a
 * career match opens or a language is added.
 */
export const SEO = {
  /** Page and preview title: the name first, then the words people search for. */
  title: 'Arbitro XI: 3D Football Referee Game with Career Mode',
  description:
    'A realistic 3D football referee game with career mode, free in your browser. Judge tackles and handballs, show cards, check VAR and keep angry players under control.',
  imageAlt: 'The Arbitro XI logo over a football match in a 3D stadium',
  author: 'Valentin Lungenstrass',
  source: 'https://github.com/byvlstr/arbitro11',
  features: [
    'First-person view: you see the match through the referee’s eyes',
    'Career mode with a rating and points for every match',
    'Realistic body contact: every foul is judged from what was hit, how hard and from where',
    'Play on, foul, warning, yellow card or red card, against the clock',
    'VAR reviews with four camera angles and a replay you can step through',
    'Back-passes, tactical fouls on counter-attacks, and managers who can be sent off',
    'Assistant referees who can be wrong, and players and managers who argue',
    'Friendly matches with 54 national teams and four difficulty levels',
    'Keyboard, mouse and gamepad controls',
  ],
};

const lt = (s: string): string => s.replace(/</g, '\\u003c');

/** Tags added after the standard site block. Absolute addresses appear only when the site's URL is known. */
export function seoTags(siteUrl: string): string {
  const game = {
    '@context': 'https://schema.org',
    '@type': ['VideoGame', 'WebApplication'],
    name: 'Arbitro XI',
    alternateName: ['Arbitro 11', 'Arbitro XI football referee game'],
    description: SEO.description,
    author: { '@type': 'Person', name: SEO.author },
    genre: ['Sports', 'Simulation', 'Football', 'Soccer'],
    applicationCategory: 'GameApplication',
    applicationSubCategory: 'Football referee simulator',
    gamePlatform: 'Web browser',
    operatingSystem: 'Windows, macOS, Linux, ChromeOS',
    browserRequirements: 'A desktop browser with JavaScript and WebGL 2',
    playMode: 'SinglePlayer',
    inLanguage: 'en',
    isAccessibleForFree: true,
    offers: { '@type': 'Offer', price: 0, priceCurrency: 'EUR' },
    featureList: SEO.features,
    sameAs: SEO.source,
    license: 'https://www.eclipse.org/legal/epl-2.0/',
    isBasedOn: {
      '@type': 'SoftwareSourceCode',
      name: 'Open Clutch XI',
      codeRepository: 'https://github.com/chrisguindon/open-clutch-xi',
      author: { '@type': 'Person', name: 'Christopher Guindon' },
    },
    ...(siteUrl ? { url: siteUrl, image: new URL('social-card.jpg', siteUrl).href } : {}),
  };
  return [
    '<meta name="robots" content="index, follow, max-image-preview:large" />',
    '<meta name="application-name" content="Arbitro XI" />',
    '<meta property="og:locale" content="en_GB" />',
    ...(siteUrl ? [`<meta property="og:image:alt" content="${SEO.imageAlt}" />`, `<meta name="twitter:image:alt" content="${SEO.imageAlt}" />`] : []),
    `<script type="application/ld+json">${lt(JSON.stringify(game))}</script>`,
  ]
    .map((l) => '    ' + l)
    .join('\n');
}

export const robotsTxt = (siteUrl: string): string => `User-agent: *\nAllow: /\n${siteUrl ? `\nSitemap: ${siteUrl}sitemap.xml\n` : ''}`;
export const sitemapXml = (siteUrl: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${siteUrl}</loc></url>\n</urlset>\n`;

/** A plain summary for AI assistants (https://llmstxt.org). */
export const llmsTxt = (siteUrl: string): string => `# Arbitro XI

> ${SEO.description}

Arbitro XI is a single-player football (soccer) game in which you play the referee, not a team. It runs in a desktop web browser: nothing to install, no account, no ads.${siteUrl ? ` Play it at ${siteUrl}` : ''}

## Features

${SEO.features.map((f) => `- ${f}`).join('\n')}

## Questions and answers

- **What do you do in the game?** You run with play automatically and watch the ball. When there is contact, time slows and you choose: play on, foul, warning, yellow or red. You also confirm or overrule your assistants, whistle for fouls nobody flagged, and calm down protests.
- **How is it scored?** Assessors compare each decision with the actual contact in the physics simulation. Being consistent matters as much as being right.
- **How does career mode work?** It is a ladder of seven matches, each adding something new. The first three are playable now: Brazil v Japan, United States v Iran, and England v Germany in 1966, with goal-line calls, no VAR and no cards. The other four are announced.
- **How long is a match?** About four to five minutes.
- **Is it free?** Yes. The code is open source under the Eclipse Public License 2.0.
- **What does it run on?** A desktop or laptop browser with WebGL 2. Keyboard, mouse and Xbox- or PlayStation-style gamepads work. It is not made for phones.
- **Which languages?** English.
- **Are the players real?** No. Player names are invented, and no real players, federations or competitions are represented.
- **Who made it?** ${SEO.author}, building on Open Clutch XI by Christopher Guindon.
- **Is it related to Open Clutch XI?** Arbitro XI is a modified version of Open Clutch XI, the open-source football game by Christopher Guindon. It is not affiliated with or endorsed by that project.

## Links

- [Source code](${SEO.source})
- [Licences and credits](${siteUrl}NOTICE.txt)
- [Open Clutch XI, the game it is built on](https://github.com/chrisguindon/open-clutch-xi)
`;
