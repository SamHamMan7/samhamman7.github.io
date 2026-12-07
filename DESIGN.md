---
name: my site
world: split-finish-minimal-glass (pinned by the owner's brief)
---
# Design

The site wears Split Finish's "Minimal" dashboard with its Glass finish (dash.splitfinish.com), reused
with permission. Tokens and primitives: `web/look.css`; layout and components: `web/site.css`;
theme boot: `web/look.js`; optics and motion: `web/glass.js`; Settings: `web/settings.js`.

## Colour

- Six tones (`html[data-tone]`): Slate (default, accent #8b9dff dark / #3b55d9 light), Moss, Tide,
  Plum, Honey, Mono. Each sets `--mn-bg/--mn-panel/--mn-surface/--mn-well/--mn-accent/--mn-on-accent`.
- Light or dark (`html[data-time]` day/night) from Settings: Device, Follow the sun (computed sunrise
  and sunset), Light, Dark.
- Glass and Clear ground: #0a0b12 (dark) or #e6e9f2 (light) with two tone glows (`--wp-1`, `--wp-2`)
  and a low light whose colour follows the time of day (`html[data-sky]`).
- Accent: primary actions, the selected segment and nav item, today, pane-header icons (as in the
  reference dashboard). Data colours: AP Chem `--chem`, AP Lang `--lang`, AP World `--world`; grade
  letters `--g-a/--g-b/--g-c/--g-f`; state `--danger/--warn/--ok/--info`.

## Type

Segoe UI Variable Display for headings and numbers, Segoe UI Variable Text for body (system-ui
fallbacks elsewhere). Page titles 30px/650, pane titles 16.5px/650, body 15-16px, notes 13px.
Numbers use tabular figures.

## Surfaces

- Pane (`.panel`, `.glass`): radius 26px (glass) / 14px (flat), translucent tint with a sheen, backdrop
  blur, a rim lit from one light (`--light-a`, turned by the pointer), a soft glow under the pointer.
  Flat: solid `--mn-panel` with a hairline.
- Inside a pane everything is a fill (`--raised`, `--well`), never another pane.
- Controls are pills (999px): ghost by default, tinted accent glass for primary; segmented controls
  on a well track with a sliding highlight.
- Windows (Settings, profile): thicker blur, 0.97 scale-in.

## Layout

Desktop: a sticky glass rail (236px: brand, six pages, profile, Settings, credits) beside a 12-column
board of panes (gap 16px). Under 1000px the rail becomes a top row and the pages a glass bar at the
bottom (thumb reach); under 700px one column.

## Motion

Ease-out `cubic-bezier(0.22, 1, 0.36, 1)`; panes rise in once on load; windows fade and scale; the
segment highlight glides. Reduce motion stops movement; Save battery (When unplugged / Always / Never)
stops the pointer light, the lens and the entrance.
