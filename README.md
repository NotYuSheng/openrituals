# OpenRituals

**Open-source sprint rituals for GitLab teams, built for people and coding agents.**

OpenRituals sits on top of your GitLab and runs the routines around the work: the sprint
timeline, daily standups, team availability, planning, retros, the review queue, and the
sprint session. GitLab stays the only place tickets live. OpenRituals stores only what
GitLab has no place for (standups, retro cards, leave and exam days, approvals).

> Status: early development. Sign-in, sprint sync and the roadmap work; see the [roadmap](docs/roadmap.md).

![The roadmap view: one lane per person, bars from start to due date, overdue tails up to today](docs/screenshots/roadmap.png)

## Why

- **GitLab Free has no timeline.** The Roadmap and burndown views are paid features, and
  the free Gantt tools for GitLab are unmaintained.
- **Rituals are scattered.** Standups live in a chat thread, retros on a whiteboard,
  leave in someone's head, and none of it is checked against the tickets.
- **Status signals drift.** People report green while due dates slip. OpenRituals shows the
  RAG people report next to the RAG their tickets suggest.
- **Agents need a front door.** Coding agents can already read GitLab, but there is no safe,
  structured way for them to run a mid-sprint check or draft a standup summary.

## What it does

| Area    | Screens                                                                   |
| ------- | ------------------------------------------------------------------------- |
| Sprint  | Roadmap (swimlanes by person), Health (capacity + computed RAG), Calendar |
| Rituals | Standup, Planning, Retro, Sprint session                                  |
| Team    | Availability (working patterns, leave, exams, holidays), Review queue     |
| Agents  | Drafts inbox with approvals, scoped API tokens, audit log, MCP server     |

Screen-by-screen notes are in [docs/design](docs/design/README.md).

## Principles

1. **GitLab Free first.** Every feature works on the free edition. Premium/Ultimate
   features (iterations, epics, blocking links, health status, weight) are used when
   detected, never required. See [docs/architecture.md](docs/architecture.md#gitlab-editions).
2. **GitLab is the source of truth for tickets.** No second tracker to keep in sync.
3. **API first.** The web UI is just one client of a documented OpenAPI API. Anything a
   person can click, an agent can call.
4. **People approve what reaches people.** Agent writes that post to chat, comment on
   tickets or change dates are drafts until a person approves them.
5. **Works on a phone.** An installable web app (PWA) with a phone layout for the daily
   tasks: standup, approvals, time off, retro voting.

## Sign-in

OpenRituals signs people in with GitLab (OAuth 2.0 with PKCE, available on the free
edition; setup in [docs/setup-gitlab-oauth.md](docs/setup-gitlab-oauth.md)). It calls GitLab as that person, so everyone sees only what GitLab already lets
them see. Agents use a token tied to a person and never get more access than that person.

## Self-hosting

Docker Compose and a Helm chart, with images for amd64 and arm64:
[docs/self-hosting.md](docs/self-hosting.md).

## Quick start (development)

Needs Docker with Compose v2.20+, plus `curl` and `jq` on the host for the seed script
(`sudo apt install curl jq` or `brew install jq`). Node 22+ and pnpm 10 only if you run
apps outside Docker.

```bash
cp .env.example .env
docker compose up -d --build        # API, web app, Postgres and a throwaway GitLab CE
# GitLab's first boot takes a few minutes:
until [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8929/users/sign_in)" = 200 ]; do sleep 10; done
dev/gitlab/seed.sh                  # sample team, projects, a sprint milestone and issues
dev/gitlab/oauth-app.sh             # registers GitLab sign-in and writes .env
docker compose up -d api            # pick up the sign-in settings
```

| Service                                | URL                   |
| -------------------------------------- | --------------------- |
| Web app                                | http://127.0.0.1:8080 |
| API (and `/docs`, `/openapi.json`)     | http://127.0.0.1:3100 |
| GitLab (root / `openrituals-dev-only`) | http://127.0.0.1:8929 |

Point at your own GitLab instead: `docker compose up -d --build web api postgres` with
`GITLAB_URL` set on the `api` service.

Without Docker: `pnpm install`, then `pnpm dev` (API on :3000, web on :5173 with a proxy
to the API; use `PORT=3101 pnpm dev` if 3000 is taken). Checks: `pnpm check` runs lint, typecheck, tests and build, the same as CI.

## Contributing

Not open for outside contributions yet. Watch the repo or browse the [issues](../../issues)
to follow along. Branch, commit and merge conventions are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[GNU AGPL-3.0](LICENSE). You can use, change and self-host OpenRituals freely; if you
run a modified version as a service for others, you must share your changes.
See [docs/decisions/0001-licence.md](docs/decisions/0001-licence.md).
