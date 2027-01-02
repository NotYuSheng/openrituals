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
  in the OpenAPI spec first. After changing a route or schema, run `pnpm openapi` and commit
  `docs/openapi.json`; a test fails when it is out of date. A new route is an agent tool
  (`apps/api/src/mcp.ts`) or is listed in `apps/api/src/not-tools.ts` with why not.
- **Outward writes are drafts.** Posting to chat, commenting on tickets or changing GitLab
  data goes through the drafts flow unless the token has `write:direct` and the team lets
  agents do that kind of write at once (Team settings → Agents, #128). A message a lead
  schedules for the team (the chat standup reminder, #93) is the team's own, not a draft.
- **What's new.** A change users would notice adds an entry to `WHATS_NEW` in
  `packages/shared/src/whats-new.ts` (see `CONTRIBUTING.md`).
- **No real team data in fixtures.** Use the sample team (Alex, Sam, Jordan; projects
  `core`, `infra`, `app`, `docs`).
- **Accessibility:** real buttons, links and labels; text contrast 4.5:1; touch targets
  44px; colours that must be told apart also differ in lightness.

## Issues

Each issue has acceptance criteria as checkboxes. Every must-have is a box; do not tick a
box unless it is met as written, with evidence linked (PR, screenshot, test).

## Stack

TypeScript on Node.js, pnpm workspaces: `apps/api` (Hono + `@hono/zod-openapi`; also serves
the MCP server at `/mcp`), `apps/web` (React + Vite PWA, shadcn/ui on Tailwind CSS; see
`docs/decisions/0003-ui-kit.md`), `packages/shared` (zod schemas).
PostgreSQL. One Docker image per app. See `docs/decisions/0002-stack.md` and
`docs/c4-container.puml` (render with `scripts/render-diagrams.sh`; CI checks the SVG matches).

Licence: AGPL-3.0. Only add dependencies with licences compatible with AGPL-3.0.

## Branches, commits, merging

Follow `CONTRIBUTING.md`: branches `<type>/<issue>-<slug>`, Conventional Commit PR titles
(`feat(api): add availability endpoints`), squash merge only. Run `pnpm check` (lint,
typecheck, test, build) before opening a PR.

## Status

M0–M2 (timeline, team and health) are done, except edition-dependent bits waiting on #4; M3 (rituals) is in progress. See `docs/roadmap.md`.
