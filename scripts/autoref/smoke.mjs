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

// Plays the built game in a real browser: loading screen, menus, a match with keyboard and controller, VAR
// and the final report. Fails on any script error or missing file. The files are served from a sub-folder,
// as GitHub Pages does. Screenshots go to ./screenshots/arbitro.
//   npx vite build && node scripts/autoref/smoke.mjs
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import puppeteer from 'puppeteer-core';
import { findChrome } from '../lib/chrome.mjs';

const BASE = '/arbitro11/';
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};
if (!existsSync('dist/index.html')) throw new Error('No dist/: run "npx vite build" first');
const problems = [];
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.startsWith(BASE) ? join('dist', normalize('/' + path.slice(BASE.length)) || '') : '';
  const target = file && existsSync(file) && statSync(file).isDirectory() ? join(file, 'index.html') : file;
  if (!target || !existsSync(target)) {
    if (path !== '/favicon.ico') problems.push(`missing file: ${path}`);
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'content-type': TYPES[extname(target)] ?? 'application/octet-stream' }).end(readFileSync(target));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));

mkdirSync('screenshots/arbitro', { recursive: true });
const browser = await puppeteer.launch({
  executablePath: findChrome(),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
  defaultViewport: { width: 960, height: 540 },
  protocolTimeout: 600000,
});
const page = await browser.newPage();
page.on('pageerror', (e) => problems.push(`script error: ${e.message}`));
page.on('console', (m) => {
  if (m.type() === 'error') problems.push(`console: ${m.text()}`);
});
const check = (ok, what) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`);
  if (!ok) problems.push(what);
};
const mode = () => page.evaluate(() => window.autoref.session?.mode);
const shot = async (name) => {
  await page.evaluate(() => window.draw?.());
  await page.screenshot({ path: `screenshots/arbitro/${name}.png` });
};
const clickText = (text) =>
  page.evaluate((s) => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes(s));
    b?.click();
    return !!b;
  }, text);
/** Advance the game by up to `sec` seconds without drawing, answering whatever comes up, until `cond` holds. */
const play = (sec, cond) =>
  page.evaluate(
    (s, c) => {
      const done = new Function('g', `return ${c}`);
      for (let i = 0; i < s * 60; i++) {
        const g = window.autoref;
        if (done(g)) return true;
        const k = g.session;
        if (k && k.timer < k.limit - 0.6) {
          if (k.mode === 'decide') k.act(k.case.verdict.call);
          else if (k.mode === 'line') k.act('confirm');
          else if (k.mode === 'protest') k.act('foul');
        }
        g.frame(1 / 60);
      }
      return !!done(window.autoref);
    },
    sec,
    cond,
  );

// Count shaders as they are built: none may be left for the moment play is on screen.
await page.evaluateOnNewDocument(() => {
  window.shaders = 0;
  const P = WebGL2RenderingContext.prototype,
    link = P.linkProgram;
  P.linkProgram = function (...a) {
    window.shaders++;
    return link.apply(this, a);
  };
});
const smooth = async (what) => {
  const n = await page.evaluate(() => {
    const before = window.shaders;
    window.autoref.frame(1 / 60);
    window.draw();
    return window.shaders - before;
  });
  check(n === 0, `no shaders left to build ${what} (${n})`);
};
const matchReady = () => page.waitForFunction(() => window.autoref.state === 'playing', { timeout: 240000, polling: 50 });

try {
  await page.goto(`http://127.0.0.1:${server.address().port}${BASE}`, { waitUntil: 'domcontentloaded' });
  check((await page.$eval('h1', (e) => e.getAttribute('aria-label'))) === 'Arbitro XI', 'the logo is in the page before the game loads');
  await page.waitForFunction(() => window.autoref?.state === 'menu', { timeout: 240000 });
  // From here on this script drives time, so slow software rendering can't cause timeouts.
  await page.evaluate(() => {
    const g = window.autoref;
    window.requestAnimationFrame = () => 0;
    const render = g.renderer.render.bind(g.renderer);
    // Loading still draws its warm-up frame; play is only drawn when asked.
    g.renderer.render = (c) => {
      if (g.warming) render(c);
    };
    g.adaptive = null;
    window.draw = () => render(g.cam.camera);
    window.pad = {
      id: 'Test',
      mapping: 'standard',
      connected: true,
      axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
    };
    window.press = (i) => {
      navigator.getGamepads = () => [window.pad];
      window.pad.buttons[i] = { pressed: true, value: 1 };
      g.frame(1 / 60);
      window.pad.buttons[i] = { pressed: false, value: 0 };
      g.frame(1 / 60);
    };
  });
  await smooth('at the menu');
  await shot('1-menu');
  for (const name of ['Friendly match', 'How to referee', 'Settings', 'Credits']) {
    check(await clickText(name), `menu: ${name}`);
    check(await clickText('Back'), `back from ${name}`);
  }

  // First career match, with the keyboard.
  check(await clickText('Career'), 'menu: Career');
  await page.evaluate(() => document.querySelector('.ladder button').click());
  await page.evaluate(() => [...document.querySelectorAll('button.go')].pop().click());
  check(await page.evaluate(() => !!document.querySelector('.loading .mark')), 'a loading screen covers the start of a match');
  await matchReady();
  await smooth('at kick-off');
  check(await play(40, "g.state === 'playing' && g.session.mode === 'play' && g.match.phase === 'playing' && g.match.world.time > 3"), 'the match kicks off');
  await page.keyboard.press('Space');
  await page.evaluate(() => window.autoref.frame(1 / 60));
  check((await mode()) === 'decide', 'Space blows the whistle');
  await play(0.6, 'false');
  await shot('2-decision');
  await page.keyboard.press('Enter');
  await page.evaluate(() => window.autoref.frame(1 / 60));
  check((await mode()) !== 'decide', 'Enter confirms a card');

  // A real incident, then VAR, with a controller.
  check(await play(300, "g.session.mode === 'decide' && g.session.case.incident.kind !== 'phantom'"), 'a foul is flagged');
  await play(0.4, 'false');
  await page.evaluate(() => window.press(0));
  check((await mode()) !== 'decide', 'A confirms a card');
  await page.evaluate(() => {
    for (let i = 0; i < 40; i++) window.autoref.frame(1 / 60);
    window.press(7);
    for (let i = 0; i < 90; i++) window.autoref.frame(1 / 60);
  });
  check((await mode()) === 'review', 'RT opens VAR');
  await shot('3-var');
  await page.evaluate(() => window.press(0));
  check((await mode()) !== 'review', 'A gives the final decision');

  check(await play(900, "g.state === 'done'"), 'the match reaches full time');
  await shot('4-report');
  check(await page.evaluate(() => Object.keys(localStorage).some((k) => k.includes('career'))), 'the career is saved');
  check(await page.evaluate(() => [...document.querySelectorAll('button')].some((b) => b.textContent.startsWith('Next match'))), 'the next match is offered');
} catch (e) {
  problems.push(String(e));
}
await browser.close();
server.close();
if (problems.length) {
  console.error('\n' + [...new Set(problems)].map((p) => `✗ ${p}`).join('\n'));
  process.exit(1);
}
console.log('\n✓ Arbitro XI smoke test passed');
