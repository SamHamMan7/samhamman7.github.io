# My personal website

A simple site with Home, Games, Practice, Calendar, and Accomplishments tabs.
Games: the offline Pokémon Showdown bot, Tessera, and Spin & Freeze.
Practice: live practice sites (USNCO quizzes, AMC Trivial) load inside the page; no preset questions.

Intended address: https://samhamman7.github.io/

## Edit and preview

Run `node serve.mjs` and open http://127.0.0.1:4175.
The ready-to-host website is in `dist/`. The personal page source is in `web/`.
Use `node verify-practice.mjs` to check the study notes and source links.
The games in `web/games/` are single files; Tessera has a size control and Spin & Freeze
turns to fill an upright phone. Git keeps their bytes exactly (`-text`).

Rebuild from the prepared bot with `python assemble.py PATH_TO_BOT` using
Python/Pillow and the bot's installed esbuild. Then `python assemble.py --refresh`
updates page files and offline packs. The packaged bot source is linked from
`dist/credits.html` and can be extracted for development.

## Publish

This repository must be named `samhamman7.github.io` under SamHamMan7 for the
site's root-relative game URLs. GitHub Pages should use GitHub Actions.
The workflow publishes only `dist/`, with no build or paid service required.

## Offline play

### Puzzle feedback

After a puzzle is graded, **Your take** saves a verdict and optional comment
on this device. **Export feedback** downloads the feedback and its replay
records. From the website checkout, run the command below to regrade entries
marked “My move is better” with the current puzzle worker.

```powershell
node audit-puzzle-feedback.mjs path/to/puzzle-feedback.json
```

Use Games → Download for offline on Wi-Fi and wait for Ready for offline.
About 63 MB includes all three games, sprites, and the rest of the site. Browser
storage can be cleared by the device; check readiness before a trip.
Physical phone performance has not been verified.

## Source and attribution

The Pokémon bot was built with AI assistance. Preserve its AGPL-3.0 license,
third-party notices, artwork notices, and corresponding-source ZIP. Pokémon
artwork retains its respective owners' rights. See `dist/credits.html`, which
also credits Foul Play and poke-engine (Very Strong Random Battle bot).

## November 2026 bot update

The battle workers now include the validated Very Strong RandBats controller
from bot commit `fbe416b`. The personal pages, static/silent browser adapter,
prepared media and other games are preserved. No Arena credentials or neural
weights are hosted.

**December 2026 format update.** The Showdown menu offers Champions VGC
Reg M-D, Gen 9 OU and Gen 9 Random Battle. Each format has one fixed
opponent. Champions uses Discharge v2 search. Random Battle uses the
browser Foul Play port and its poke-engine WebAssembly build. OU uses
the bundled offline OU policy. Ratings are local practice ratings.

The Champions worker bundles the released M-D Showdown simulator. The
website verifies the prebuilt worker's SHA-256 in
`bot-updates/current.json`. Its source is in the overlay archive and
source download. The same worker runs damage practice and new puzzles.

To update the workers again, use a fresh checkout and an existing committed bot:

```powershell
python assemble.py C:\path\to\PokemonShowdownOfflineBot --update-bot
```

This restores the previous corresponding source and overlays only committed
AI/core/data/worker files plus dependency manifests, rebuilds the browser
workers, then regenerates matching source/offline packs and version metadata.
Use `python assemble.py --refresh` for later page edits in the same checkout.

Pages now rebuilds the reviewed source update with `python3 apply-bot-update.py`
before publishing. It verifies both worker fingerprints against the local
browser-tested build. A failed build leaves the previous deployment live. The
committed `dist` remains the prepared base assets; the deployed artifact and
its source ZIP/offline packs are regenerated together. For a fresh local clone:

```powershell
python apply-bot-update.py C:\path\to\PokemonShowdownOfflineBot\node_modules
node serve.mjs
```

Games tab: "My teams" lists the teams saved in the Showdown teambuilder (same browser storage), adds teams from pasted export text, and backs them up to a file.

The site opens on an intro where you sign in or create an account. Accounts live in the browser only (no server); Sam's account is built in and carries the class calendar and school links.
