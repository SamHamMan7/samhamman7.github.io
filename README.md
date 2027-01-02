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

**Ladder positions** (`puzzle.html?set=ladder` and `puzzle.html`) shows real Reg M-D turns from our
openVGC bots’ vgc.bot losses and close games. It favours endgames, turns where
the bot Protected or failed to KO, and turns where its choice and the Discharge
search disagree. After you answer, the page shows what the bot played, the
search scores and the real turn that followed. Ladder feedback goes into the
same export. Each entry keeps the room, turn, side and record: run, game file,
decision and public-log hash. Use the bot checkout to rebuild the set
(`web/ladder-puzzles.json`) or to regrade “My move is better” entries with a
deeper search:

```powershell
node build-ladder-puzzles.mjs C:\path\to\PokemonShowdownOfflineBot
node build-ladder-puzzles.mjs C:\path\to\PokemonShowdownOfflineBot --regrade path/to/puzzle-feedback.json
```

Use Games → Download for offline on Wi-Fi and wait for Ready for offline.
About 182 MiB includes the three games, the neural model, sprites, and the rest of the site. Browser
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
opponent. Champions practice uses the [local openVGCengine neural policy](openvgc/README.md).
Puzzles and postgame review still use a separate search for option scores. Random Battle uses the
browser Foul Play port and its poke-engine WebAssembly build. OU uses
the bundled offline OU policy. Ratings are local practice ratings.

The OU bot picks its team for each game from 28 gen9ou teams: the 3
original teams plus 25 curated pkmn/teams gen9ou teams. Each team passes
the gen9ou validator and the team coherence filter. Rematches vary: each
game draws a fresh random seed (`src/core/policy-seed.js` in
`bot-updates/discharge-regmd-variety.zip`). The OU and Random Battle bots
sample among their near-best moves with that seed, and OU also varies
near-equal leads. Champions seeds its sampling from each game's random
battle seed. `tests/bot-variety.test.mjs` replays the same matchup with
fresh seeds and checks that the choices differ.

The Champions worker bundles the Showdown simulator at `71f3f31`
(smogon/pokemon-showdown, 16 Dec 2026). The
website verifies the prebuilt worker's SHA-256 in
`bot-updates/current.json`. Its source is in `bot-updates/practice` and the
source download. The same worker runs damage practice and new puzzles.

**Reg M-D legality (16 Dec 2026).** Champions v1.3.0 made 32 species and
formes legal in Reg M-D, among them Tatsugiri and its Megas, Dondozo,
Heatran and Heatran-Mega, Latias, Latios and the Regis. It also made
12 items legal, such as Choice Band, Choice Specs, Assault Vest and
Weakness Policy, and 10 moves, such as Order Up and Magma Storm. The
simulator already accepted them, but the teambuilder data
(`dist/data/*.js`) was the September 2026 snapshot and marked them Past
or Illegal. Seven data files were rebuilt with the pinned client's own
`build-tools/build-indexes` (client `1e3b209`) against Showdown
`71f3f31`. `typechart.js` and the mini dexes are unchanged. Sprites
were added for Heatran-Mega and the three Tatsugiri Megas.
`bot-updates/client-data.json` records the sources and SHA-256 hashes, and
`verify-offline.mjs` checks them.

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

**Sample teams (18 Dec 2026).** `web/sample-teams.js` holds Discharge's Regidrago and
Mega Charizard Y sun team, then 133 of the 269 Champions Reg M-D teams from the
[VGCPastes Repository](https://docs.google.com/spreadsheets/d/1axlwmzPA49rYkqXh7zHvAtSP-TKbM0ijGYBPRflLSWw/edit?gid=1931060032)
(Champions M-D sheet), newest first. Only teams whose paste has EVs are kept, then one per group of
teams sharing 4 or more of their 6 Pokemon: the best tournament placing, then the newest.
Each is named like `MD268 - michaelsgvgc, Singapore PBL 2027 Top 8`
and credits the player, event, date, paste and post. All pass the Champions worker's Reg M-D
validator. MD262's paste spells Lightning Rod as "Lighting Rod"; it is read as Lightning Rod. The earlier
pkmn/teams samples were removed, including the gen9ou ones. The OU bot's own 28-team pool is
unchanged. The battle page loads the same file. Samples show in its team selector and Teambuilder
under the folders "Sample teams" and "VGCPastes M-D". They are not saved to your teams unless you
edit one. `battle.html?team=MD268` opens with that team selected; "Play it" on the Games tab links
there. For Champions, "Opponent team" picks the team Discharge plays: a sample or one of yours. The
default rotates through 126 complete Reg M-D teams from this collection in shuffled order.
Each opponent keeps all six sets together with their original stat spreads. The automatic rotation
skips eight teams that need Mega-Z artwork missing from the offline archive. You can still choose
any of the 134 samples. The Champions worker validates a chosen team and plays it unchanged.

**Team builder (26 Dec 2026).** `web/team.html` builds a Champions Reg M-D team: usual sets, partners,
matchups, similar published teams, Showdown text, and the rules check from the Champions worker. It shares saved
teams with the battle page. **Save and play** opens the battle page with
the team selected (`battle.html?saved=NAME`). `team.html?sample=MD268` opens a sample team and `?saved=NAME` a saved one.
`web/team-logic.js` holds the scoring, and `web/team-data.json` is a snapshot of 3,953 public Limitless team sheets
(10 to 26 Dec 2026, no player names) plus VGCPastes spreads. To refresh it, download the sheets, then build the
file with a built Pokemon Showdown checkout that has the format:

```powershell
node fetch-team-sheets.mjs sheets.json
node build-team-data.mjs PATH_TO_POKEMON_SHOWDOWN sheets.json
```

**Evolve** (the builder's last tab) tries one-slot changes: another Pokemon, another usual set, or one move. First the
practice bot's team preview model guesses how each change does against common teams, and only the best few go on.
Those and the current team then play the same opponents with the same seeds, bot against bot, in up to three Web
Workers (`web/evolve.worker.js`). "Better" and "Worse" appear only when a margin that allows for looking after
every batch and for testing several changes excludes zero (at most a 5% chance of any wrong call per run); otherwise it
says "Not sure". The weakest changes are set aside after 120, 240 and 360 games. `web/evolve-logic.js` has the changes, opponents and margin, `web/evolve-games.js` the games,
`web/evolve-run.js` the search and `web/team-evolve.js` the tab. The
results are the bot's games, not a person's.

**Evolve** improves a team in about five minutes: it scores every idea with the team-preview network against every ready-made team (in 30 sampled changes those estimates correlated 0.71 with 300-game results, about 0.96 after allowing for luck in the games), then plays real games to check the final team.
**Test** plays the team against the ready-made teams and gives a plan (leads, bring, what to expect) for any one of them
(`web/team-test.js`). Evolve shows one game live, builds on each clear win for up to six rounds, and also tries published spreads.

**Offline updates.** Offline packs are named by their contents (`finalize` in `assemble.py`), so a release makes devices fetch
only changed files; `web/sw-template.js` rebuilds changed packs from the old copy, checks them, then deletes the old files.

**Battle page.** Its source is `bot-updates/practice/showdown-main.js`. Reg M-D has two formats over one team list: OTS (open team sheets)
and CTS (closed). *Back* withdraws your choice until the bot has made its own: the Champions worker (or the page, in singles)
holds the choice and the bot never sees it. On closed sheets, *Predicted sets* (`web/predict-sets.js`) guesses each foe's set from
`web/team-data.json` and the public battle lines only.

**Ratings and levels.** `bot-updates/practice/ps-rating.js` follows Showdown's ladder formulas (Elo from 1000, Glicko-1, GXE; no
inactivity decay). The bot is paired within 60 points of you. Its full strength is placed at 1650, which is an estimate. Below
that, some choices are swapped for what players of that rating tend to click (`web/openvgc/skill.js`, rates from 1,417 public rated
replays). The Elo cost of each level was measured in bot games for Champions; the singles levels are rough.

**Look-ahead.** At full strength the bot plays its likeliest options out one turn (`Thinker` in `web/openvgc/lookahead.js`) after
replacing everything it has not been shown with guesses from public usage. It won 316 of 536 games against the network alone.

**3D sprites** (`web/sprites3d.js`) are streamed from play.pokemonshowdown.com when online, with the bundled 2D ones as fallback.

**Sandbox.** `web/sandbox.html` and `web/openvgc/sandbox.js`: play one side against the network, set crits, rolls, hits and side
effects, type exact HP to set up a position, see its move chances, and go back a turn.

**Game review.** `web/openvgc/analysis.js` replays the record and asks the practice network for both sides' move chances. Each of your
options is played out one turn in the simulator (`web/openvgc/lookahead.js`) against the likely replies and scored by the network,
averaged over both seats. On 310 decisions from 35 bot games its first guess at the reply was the move played 89% of the time; the old
search managed 24%. Win-chance accuracy was about the same (Brier 0.18). To rebuild `web/champions.worker.js`, see openvgc/README.md, step 4.

Tests: `node --test tests/team-builder.test.mjs tests/team-evolve.test.mjs`. `node preview-local.mjs` serves `web/` over `dist/` on this
computer without a build. It skips the lock screen, so use it only for local work.

## Who can get in (the gate)

`web/gate.js` loads first in every page's `<head>` (the Showdown page gets it from `assemble.py`)
and hides the page until this browser is let in. Two ways in:

- **Owner:** type the owner passphrase on the lock screen. The browser derives an Ed25519 key from it
  (PBKDF2-SHA256, 600000 rounds, the salt in `gate.js`) and lets you in only if its public key is the
  one in `gate.js`. Only the public key, the salt and the round count are in the code; the passphrase
  and private key are never stored. The device then keeps a signed owner pass (one year).
- **Invite:** as the owner, open Settings → Access → Invite someone, give a name or note and an expiry
  (7, 30, 90 days or a year), enter the passphrase to sign, then copy the link
  (`https://samhamman7.github.io/#invite=CODE`) or the code. A visitor who opens the link, or presses
  "I have an invite code" on the lock screen and pastes it, is let in; the invite is remembered in that
  browser, checked again on every load, and stops working when it expires. Settings → Access →
  "Invites made on this device" lists each invite's id.

**To withdraw an invite**, add its id to `web/gate-revoked.json`, then rebuild and publish:

```json
{
  "revoked": ["Ab3dE5fG7hI9", {"id": "Xy8wV6uT4sR2", "note": "lost phone"}]
}
```

Browsers fetch that file fresh whenever they're online (the service worker never serves a stale copy
while the network is up) and lock out a withdrawn invite on the next visit.

**Be honest about what this is:** a static site in a public GitHub repository cannot truly restrict
access. Every file, this gate included, can be downloaded and read, and someone determined can skip
the lock in their own browser. The gate keeps casual visitors out; don't put secrets on the site.
Browsers without Ed25519 in Web Crypto (very old ones) see a message saying so and stay locked.
Tests: `node --test tests/gate.test.mjs` (a throwaway key is derived in the test; the shipped key
is never changed).

The owner passphrase opens the Home dashboard directly in every browser. Sam's profile carries
the class calendar and school links. Invited visitors can still set up a separate local profile.

## Look

The design follows Split Finish's dashboard (dash.splitfinish.com) and reuses its CSS and
JavaScript with its author's permission (credited in `credits.html`): `web/look.css` (tokens, glass
panes, controls), `web/look.js` (applies the look before the page draws), `web/glass.js` (the lens,
the pointer light, sliding highlights, the entrance), `web/settings.js` (Settings: colours Slate,
Moss, Tide, Plum, Honey, Mono; Glass, Clear or Flat panels; light or dark by device, by the sun, or
fixed; Save battery). Look settings are kept per device. `DESIGN.md` records the system.

## Owner sync (optional)

`web/sync.js` lets the owner's browser data (dashboard, profiles, tasks, notes, grades, teams,
puzzle progress, look) follow the owner to another computer. It is encrypted in the browser
(AES-GCM, key from the owner passphrase with its own salt) and stored by a small Cloudflare Worker
(`sync-worker/`, free plan) that requires the owner key for reads and writes. While `SYNC_URL`
in `web/sync.js` is empty, sync is off and Settings → Sync says "Sync not set up yet". Deploy steps are
in `sync-worker/README.md`. Invited visitors never sync. Tests: `node --test tests/sync.test.mjs`.
