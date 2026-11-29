# AGENTS.md

Guidance for coding agents working on this repository.

## Project

OpenRituals: open-source sprint rituals on top of GitLab. Read `README.md`,
`docs/architecture.md` and `docs/roadmap.md` before changing anything.

## Rules

- **GitLab Free first.** A feature must work on the free edition. Paid-edition behaviour
  goes behind an adapter that is enabled only when the edition is detected.
- **Never copy GitLab `ee/` code** (proprietary licence). Reimplement from docs and API
  behaviour.
- **API first.** The UI may only use the public API. New UI behaviour needs an API endpoint
  in the OpenAPI spec first.
- **Outward writes are drafts.** Posting to chat, commenting on tickets or changing GitLab
  data goes through the drafts flow unless a token has `write:direct`.
- **No real team data in fixtures.** Use the sample team (Alex, Sam, Jordan; projects
  `core`, `infra`, `app`, `docs`).
- **Accessibility:** real buttons, links and labels; text contrast 4.5:1; touch targets
  44px; colours that must be told apart also differ in lightness.

## Issues

Each issue has acceptance criteria as checkboxes. Every must-have is a box; do not tick a
box unless it is met as written, with evidence linked (PR, screenshot, test).

## Status

Early design (M0). Stack not chosen yet; do not add framework code until the stack issue
is closed.
