# Arbitro XI

The game was first called AutoRef XI. Folders, the `AutoRef` class and saved-data keys keep that name, so careers survive and history stays readable.

A game where you are the referee. It is a fork of [Open Clutch XI](https://github.com/chrisguindon/open-clutch-xi) by Christopher Guindon (EPL-2.0), whose stadium, players, ball physics and football AI it uses.

```bash
npm ci
npm run dev                     # http://localhost:5173
npx vitest run tests/autoref    # the game's own tests (about 2 minutes: they play whole matches)
npx vite build && node scripts/autoref/smoke.mjs   # play it in a real browser
npm run build                   # static site in dist/, host it anywhere
```

## Where things are

Everything new is in `src/autoref/`, `tests/autoref/`, `scripts/autoref/` and `public/autoref/`.

| File | What it does |
|---|---|
| `sim/body.ts`, `sim/bodyTable.json` | Joint positions of each player, sampled from the real animated model |
| `sim/contact.ts`, `sim/refWorld.ts` | Body-part contacts at 480 Hz: tackles, pushes, elbows, handballs, the ball against bodies |
| `sim/touch.ts` | Feet meeting the ball: kicks, dribbling and first touches wait for the boot |
| `sim/counter.ts` | Counter-attacks, and the tactical fouls that stop them |
| `sim/attack.ts` | Attacking patterns on top of the original AI (tempo is set per level) |
| `sim/strength.ts` | Team power, from FIFA men's ranking points (sources and dates in the file) |
| `sim/verdict.ts` | The assessors' judgement of an incident, from its measured facts |
| `sim/scoring.ts` | Points, style and consistency, match rating |
| `sim/refMatch.ts` | The match without its own referee: open incidents, line calls, pace, tempers, arguments |
| `sim/ghostGoal.ts` | Shots off the crossbar that land on the goal line, for the referee to judge |
| `sim/stages.ts` | Career stages and difficulty levels (tune the game here) |
| `seo.ts` | Title, description, structured data, robots.txt, llms.txt and sitemap. Keep it true to the current version |
| `session.ts` | What the referee is being asked, timers, reviews. No rendering, so tests can play it |
| `render/` | First-person camera, VAR angles, near grass, looser kits, managers, limb posing |
| `game.ts`, `ui/`, `input.ts`, `audio/` | Main loop, interface, controls, voices |
| `i18n/en.json` | Every word on screen |

## Loading without stutter

`RefScene.warm()` builds every shader, texture and shadow behind the loading screen. Shaders must be compiled for the kind of target they draw into, or they are built a second time on the first visible frame. The old match's graphics are kept until the new ones are ready, so shared shaders are reused. Automatic quality never rebuilds the stadium during play: it waits for the next match. `scripts/autoref/smoke.mjs` fails if anything is still compiled during play.

## Adding a career match

Set `available: true` for its entry in `sim/stages.ts`. Its texts are already in `i18n/en.json`. The special situations announced for later stages (such as goal-line decisions) still need building.

## Adding a language

1. Copy `src/autoref/i18n/en.json` to e.g. `fr.json`, translate the values, register it in `i18n/index.ts` (missing keys fall back to English).
2. Optional voices: copy `src/autoref/audio/lines.en.json` to `lines.fr.json`, translate, choose voices and set the voice language in `scripts/autoref/build-voices.py`, then run it.

There is no language menu yet; call `setLanguage('fr')` in `main.ts`.

## Pulling in Open Clutch XI updates

```bash
git fetch upstream
git merge upstream/main
npm test
```

Upstream files we changed, and why (keep this list short):

| File | Change |
|---|---|
| `src/sim/match.ts` | Two extension points (`createWorld`, `adjustCommands`); seven members `private` → `protected` |
| `src/sim/world.ts` | Ten methods `private` → `protected` |
| `src/render/matchView.ts` | `rigs`, `officialRigs` and `ball` readable |
| `src/brand.ts` | The game's name |
| `index.html` | Entry point is `src/autoref/main.ts` |
| `vite.config.ts` | Adds what `src/autoref/seo.ts` produces |
| `NOTICE.md`, `public/NOTICE.txt`, `README.md` | Arbitro XI section at the top |
| `public/favicon.svg`, `public/apple-touch-icon.png`, `public/social-card.jpg` | Arbitro XI images |

`src/autoref/render/cloth.ts` and `grass.ts` patch upstream's kit and pitch shaders by replacing pieces of text. If upstream rewrites those shaders the patches silently stop applying: the game still runs, but kits look tighter and the pitch glossier.

If player models or animations change, run `node scripts/autoref/build-body-table.mjs` so the physics matches them.

## Upstream bugs found along the way

Worked around in `src/autoref`, worth reporting upstream:

- The AI passes to players who have been sent off, which can cause endless throw-ins.
- A goalkeeper with too few team-mates never takes a goal kick.
- The number and crest on the front of shirts are drawn mirrored.

## Adding a career match

Stages live in `sim/stages.ts` (`CAREER`), with titles and briefings in `i18n/<lang>.json` under `stage.<id>`. Set `available: true` to open one. Give each match something new: `bias` (a partisan crowd), `ghostGoals` (did it cross the line?), `oldLaws` (before cards and the back-pass rule), `backchat` (players answer back) and `finale` (a frantic last quarter of an hour) were added for match 2 and can be reused.

The project's front page on GitHub is `.github/README.md`, so upstream's `README.md` stays mergeable.

## Publishing on GitHub Pages

`.github/workflows/pages.yml` builds the site, plays a match in a browser and puts it online each time `main` changes. Switch it on once in Settings → Pages → Source: **GitHub Actions**, then run "Publish website" from the Actions tab. After setting a custom domain on the same Settings page, run it again so links, previews and the sitemap use the new address.

Upstream's Welcome workflow and its browser checks in CI were removed: they serve the original project and its menus.
