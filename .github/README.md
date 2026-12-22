<p align="center">
  <img src="../docs/images/banner.png" alt="Arbitro XI. You have the whistle. Everyone has an opinion." width="100%">
</p>

<p align="center">
  <b>A realistic 3D football referee game with career mode, free in your browser.</b>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/licence-EPL--2.0-0f3b43" alt="Licence: EPL-2.0">
  <img src="https://img.shields.io/badge/TypeScript-three.js-0f3b43" alt="Built with TypeScript and three.js">
  <img src="https://img.shields.io/badge/gamepad-supported-ffd21a" alt="Gamepad supported">
</p>

<p align="center">
  <b><a href="https://byvlstr.github.io/arbitro11/">Play now</a></b>
</p>

![A player lies on the pitch after a tackle while the referee chooses between play on, foul, warning, yellow and red](../docs/images/decision.jpg)

You don't play for a team. You run with play, watch the ball and decide, with 22 players and two managers ready to tell you that you're wrong.

## What's in the game

- **Decide in seconds.** Play on, foul, warning, yellow or red. Every contact is simulated, so there is a right answer.
- **Spot what nobody flags.** Whistle for yourself, but whistling for nothing costs you.
- **Know the finer laws.** Back-passes to the keeper, tactical fouls on the counter-attack, managers who talk themselves into a second yellow.
- **Go to VAR.** Four angles, a limited number of reviews, and the chance to change your mind.
- **Survive the protests.** Calm them down, warn them or book the ringleader.
- **Build a career.** Seven matches, each with something new. The first three are playable now, including a 1966 England v Germany where you decide whether the ball crossed the line.
- **Play friendlies.** 54 national teams and four difficulty levels.

| Check VAR | Face the players |
|---|---|
| ![The VAR screen, paused at the moment of contact](../docs/images/var.jpg) | ![Four players surround the referee to protest](../docs/images/protest.jpg) |

## Controls

| | Keyboard | Gamepad |
|---|---|---|
| Whistle | `Space` | `RB` |
| Choose a card | `←` `→` then `Enter` | Stick or D-pad, then `A` |
| VAR | `V` | `RT` |

Made for desktop and laptop browsers with WebGL 2.

## Run it yourself

```bash
npm ci
npm run dev      # http://localhost:5173
npm run build    # a static site in dist/, ready for any web host
```

Set `SITE_URL=https://your-domain/` when you build to add the canonical link, preview image and sitemap. The code is explained in [docs/autoref](../docs/autoref/README.md).

## Credits and licence

Arbitro XI is made by **Valentin Lungenstrass**. It is a modified version of [Open Clutch XI](https://github.com/chrisguindon/open-clutch-xi) by Christopher Guindon, whose stadium, players, ball physics and football AI it builds on. It isn't affiliated with or endorsed by that project. [Its original README](../README.md) is kept here.

Licensed under the [Eclipse Public License 2.0](../LICENSE). Models, sounds, voices and fonts are credited in [NOTICE.md](../NOTICE.md). Player names are invented.
