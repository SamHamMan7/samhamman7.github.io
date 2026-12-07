<!-- impeccable:product-schema 1 -->
# Product

Inferred from the owner's brief and this repository (no interview was possible); confirm or correct.

## Platform

web

## Users and job

- The owner, a high-school student: a daily dashboard (apps, week of classes, tasks, focus timer,
  countdowns, scratch pad, grades from Home Access Center) plus his own projects (an offline Pokémon
  Showdown bot with puzzles, damage guess and game review; two card games; contest and Chem Olympiad
  practice). Used on a home PC and on school computers and a phone.
- Invited friends: get in with a signed invite, use the games and practice, keep their data in their
  own browser.

## Constraints

- Static site on GitHub Pages from a public repository: no server of its own; the gate keeps casual
  visitors out but cannot truly restrict access.
- Works offline after "Download for offline" (service worker plus packed files).
- The battle and AI workers and the bot-update pipeline are not touched by site work.
- Keep the AGPL source ZIP, third-party notices and artwork notices.
- Owner sync goes through an optional Cloudflare Worker; everything works without it.

## Brand commitments

- The look follows Split Finish's dashboard (dash.splitfinish.com), with its author's permission;
  credited in credits.html.
- The grades view takes its cues from GradeWay (per-class cards, trend, category weights).
