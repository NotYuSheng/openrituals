<h1 align="center">OpenRituals</h1>

<p align="center">
  <strong>Open-source, self-hosted sprint rituals for GitLab teams that guide you through running them well: a roadmap, standups, availability, planning, sprint reviews and retros on top of the tickets you already have, built for people and coding agents.</strong>
</p>

<p align="center">
  <a href="#rituals-that-teach-themselves">Guided rituals</a> •
  <a href="#quick-start">Quick start</a> •
  <a href="#features">Features</a> •
  <a href="#see-it-in-action">See it in action</a> •
  <a href="#how-it-works">How it works</a> •
  <a href="#documentation">Documentation</a>
</p>

<p align="center">
  <a href="https://notyusheng.github.io/openrituals/"><img src="https://img.shields.io/badge/docs-notyusheng.github.io%2Fopenrituals-2557D6?style=flat&logo=readthedocs&logoColor=white" alt="Docs"/></a>
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=flat&logo=typescript&logoColor=white" alt="TypeScript"/>
  <img src="https://img.shields.io/badge/React-61DAFB?style=flat&logo=react&logoColor=black" alt="React"/>
  <img src="https://img.shields.io/badge/Hono-E36002?style=flat&logo=hono&logoColor=white" alt="Hono"/>
  <img src="https://img.shields.io/badge/PostgreSQL-4169E1?style=flat&logo=postgresql&logoColor=white" alt="PostgreSQL"/>
  <img src="https://img.shields.io/badge/Docker-2496ED?style=flat&logo=docker&logoColor=white" alt="Docker"/>
  <img src="https://img.shields.io/badge/GitLab-FC6D26?style=flat&logo=gitlab&logoColor=white" alt="GitLab"/>
</p>

<div align="center">

![OpenRituals tour: the roadmap switched between person, project and status lanes; Health showing a person who reported amber while their tickets say red; the availability grid; the month calendar with time off in each type's colour; and a standup typed into Today with an amber due-date check](docs/readme/tour.gif)

</div>

---

## Rituals that teach themselves

**OpenRituals guides your team through its sprint rituals.** Standups, planning, reviews and
retros only pay off when they're run well, and most teams are never shown how: the standup turns
into a status read-out, planning ignores who's actually around, the retro produces the same
complaints every sprint. OpenRituals builds good practice into each ritual. It asks the right
questions, starts from sound defaults, and nudges at the moment it matters, so a team new to
Scrum runs its rituals like a seasoned one, and an experienced team keeps them sharp.

What guides you today:

- **[Standup](https://notyusheng.github.io/openrituals/rituals/standup.html):** three plain questions (what got done, what's next, what's blocking you), a
  green/amber/red call on your due dates checked against what your tickets say, and an amber or
  red update that prompts for what would help (required on red if the team chooses), so a
  teammate can offer it the same day.
- **[Health](https://notyusheng.github.io/openrituals/rituals/health.html):** the colour each person reports next to the one their tickets suggest, with the
  reasons, so a risk is talked about before it's late.
- **[Planning](https://notyusheng.github.io/openrituals/rituals/planning.html):** capacity from real working patterns, time off and holidays, load limits and
  spike timeboxes, and a coach that suggests and checks the sprint goal (one focus, an outcome,
  achievable).
- **[Sprint session](https://notyusheng.github.io/openrituals/rituals/session.html):** one agenda with a timer for the review, the delivery numbers and the
  sprint goal, and a decision for every unfinished ticket.
- **[Retro](https://notyusheng.github.io/openrituals/rituals/retro.html):** clear steps (review the last retro's actions, write, vote while a lead groups the
  cards, agree actions), with actions that become GitLab issues once a lead approves them (with
  the `api` scope), so they're followed up.

Most defaults are team settings: OpenRituals guides, the team decides.

Each ritual links to a guide on how to run it well: what it's for, who comes, step by step,
and the common pitfalls. [All the guides](https://notyusheng.github.io/openrituals/rituals/index.html).

**OpenRituals** is for teams whose tickets live in GitLab but whose sprint routines live
everywhere else: standups in a chat thread, retros on a whiteboard, time off in someone's head.
It reads your milestones and issues as each person, and runs the rituals around them: a timeline
of who is doing what, daily standups checked against the tickets, team availability that feeds
capacity, planning against that capacity, and retros whose actions can become GitLab issues. GitLab
stays the only place tickets live; OpenRituals stores only what GitLab has no place for.

Use it for:

- **A sprint timeline on GitLab Free:** the Roadmap and burndown views are paid features, and the free Gantt tools for GitLab are unmaintained.
- **Standups that mean something:** each update is next to the tickets it's about, and the colour people report sits next to the colour their tickets suggest.
- **Planning against real capacity:** working patterns, time off and public holidays turn into days, so a sprint can be planned with what people actually have.
- **Giving coding agents a safe front door:** everything is a documented API, and what reaches people is a draft until a person approves it (in progress).

> **Status: early development.** Everything below runs except where marked "in progress"; there is
> no tagged release yet. See the [roadmap](docs/roadmap.md).

## Quick start

You need **Docker with Docker Compose v2.20+**. Pick where you're starting from:

| You want to…                                  | Do this                                                                  |
| --------------------------------------------- | ------------------------------------------------------------------------ |
| Look around with sample data                  | [Try the demo](#try-the-demo)                                            |
| Use it with GitLab you already have           | [Connect your GitLab](#connect-your-gitlab) (gitlab.com or self-managed) |
| Start from nothing, with a new GitLab as well | [GitLab and OpenRituals together](#gitlab-and-openrituals-together)      |

### Try the demo

A throwaway GitLab CE with a sample team (Alex, Sam and Jordan), on your machine only. Also needs
`curl` and `jq` for the seed script.

```bash
git clone https://github.com/NotYuSheng/openrituals.git
cd openrituals
cp .env.example .env
docker compose up -d --build        # API, web app, PostgreSQL and a throwaway GitLab CE
# GitLab's first boot takes a few minutes:
until [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8929/users/sign_in)" = 200 ]; do sleep 10; done
dev/gitlab/seed.sh                  # sample team, projects, a sprint, issues and a merge request
dev/gitlab/oauth-app.sh             # registers GitLab sign-in and writes .env
docker compose up -d api worker     # pick up the sign-in settings
```

Open **http://127.0.0.1:8080** and sign in with GitLab.

| Service                                | URL                   |
| -------------------------------------- | --------------------- |
| Web app                                | http://127.0.0.1:8080 |
| API (and `/docs`, `/openapi.json`)     | http://127.0.0.1:3100 |
| GitLab (root / `openrituals-dev-only`) | http://127.0.0.1:8929 |

### Connect your GitLab

For your team's real GitLab. Register OpenRituals as an OAuth application on it
([how](docs/setup-gitlab-oauth.md); redirect URI `<PUBLIC_URL>/auth/callback`), then:

```bash
mkdir openrituals && cd openrituals
curl -fsSLO https://raw.githubusercontent.com/NotYuSheng/openrituals/main/deploy/compose/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/NotYuSheng/openrituals/main/deploy/compose/.env.example
# fill in .env: PUBLIC_URL, GITLAB_URL, the OAuth app's ID and secret, SESSION_SECRET, POSTGRES_PASSWORD
docker compose up -d
```

Put a reverse proxy with TLS in front of it. Details, and Helm for Kubernetes:
[Self-hosting](docs/self-hosting.md).

### GitLab and OpenRituals together

For a team starting from nothing: a new GitLab CE next to OpenRituals, with sign-in set up for
you and no sample data. Also needs `jq`, and about 4 GB of memory for GitLab.

```bash
mkdir openrituals && cd openrituals
for f in compose.yaml with-gitlab.yaml gitlab-setup.sh; do
  curl -fsSLO "https://raw.githubusercontent.com/NotYuSheng/openrituals/main/deploy/compose/$f"
done
chmod +x gitlab-setup.sh
curl -fsSL -o .env https://raw.githubusercontent.com/NotYuSheng/openrituals/main/deploy/compose/.env.example
# fill in .env: OPENRITUALS_TAG, PUBLIC_URL, GITLAB_PUBLIC_URL, GITLAB_ROOT_PASSWORD
export COMPOSE_FILE=compose.yaml:with-gitlab.yaml
./gitlab-setup.sh       # starts GitLab, registers sign-in, writes the rest of .env
docker compose up -d
```

Then sign in to GitLab as `root`, create your team's group and invite people. See
[Self-hosting](docs/self-hosting.md#with-a-new-gitlab-alongside).

> No release is published yet, so for the last two, build the images from a clone first
> ([how](docs/self-hosting.md#either-way)).

### Once you're in

1. Pick your team: a team is a GitLab group, and its Maintainers and Owners are its leads.
2. A lead opens **Team settings**: standup days and time, the posting deadline and time zone,
   and any accounts that aren't people (a CI user, say).
3. Everyone sets their working pattern in **Availability** and adds time off in the **Calendar**, so planning sees real
   capacity.

**More**

- **Install it on a phone:** it's a PWA; over HTTPS, add it to the home screen (Settings → GitLab & about). Standup reminders
  also need Web Push keys (`VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`); see
  [Configuration](docs/configuration.md).

<details>
<summary>Developing without Docker</summary>

Node 22+ and pnpm 10: `pnpm install`, then `pnpm dev` (API on :3000, web on :5173 with a proxy to
the API; use `PORT=3101 pnpm dev` if 3000 is taken). `pnpm check` runs lint, typecheck, tests and
build, the same as CI.

</details>

## Features

Each item links to how it works in [docs/architecture.md](docs/architecture.md).

**Sprint: see where the sprint stands**

- [Roadmap](docs/design/README.md#sprint): one lane per person, project or status, with bars from start to due date, overdue tails up to today, time off on each person's lane, and tickets that can't be drawn yet in the same rows, with what they're missing.
- [Health](docs/architecture.md#computed-rag): each person's capacity against the work left, and a [computed RAG](docs/architecture.md#computed-rag) next to the one they reported.
- [Calendar](docs/architecture.md#calendar): starts, due dates, time off, holidays and sprint dates in a month, with private `.ics` feeds for your own calendar app.

**Rituals: run the routines around the work**

- [Standup](docs/architecture.md#standups): what you did, what's next and what's blocking you, with the tickets you touched; optional posting to team chat, and as a comment on the tickets (with the `api` scope).
- [Planning](docs/architecture.md#planning): pick tickets for a sprint against each person's capacity, with load limits and spike timeboxes, then write the plan to GitLab (with the `api` scope).
- [Retro](docs/architecture.md#retro): cards, grouping and voting live, then actions that become GitLab issues when a lead approves them (with the `api` scope).
- [Sprint session](docs/architecture.md#sprint-session): an agenda with a timer for the review, the delivery numbers and the sprint goal; decisions on unfinished tickets and the notes can be written back to GitLab (with the `api` scope).

**Team: who's around, and the team's own rules**

- [Availability](docs/architecture.md#capacity): working patterns, time off of the team's own types (name, mark, colour and pattern), and imported public holidays.
- [Team settings](docs/architecture.md#teams-and-permissions): status labels, planning limits and RAG thresholds per team, changed by Maintainers and Owners.
- [GitLab editions](docs/architecture.md#gitlab-editions): built for Free; the edition is detected and paid features are used only where they exist.

**Agents: the same API, with people in charge (in progress)**

- A documented [OpenAPI](docs/openapi.json) API for everything the web app does.
- Personal API tokens with scopes, tied to a person and never with more access than they have in GitLab.
- [Drafts and approvals](docs/architecture.md#writes-and-approvals): what an agent would post or change in GitLab waits in its person's Inbox; each team chooses, kind by kind, what agents may do at once, only with approval, or not at all.
- An [audit log](docs/architecture.md#audit-log) of every write by people and their agents, to filter and export.
- [`/llms.txt`](docs/agents.md) on every instance: the API in plain words for agents, with example workflows.
- An [MCP server](docs/agents.md#mcp) at `/mcp`: the API as typed tools for Claude Code, Cursor and other agents.

## See it in action

A sprint in thirteen seconds: the roadmap by person, project and status, Health catching a
report that doesn't match the tickets, availability, the calendar, and a standup written.

<div align="center">

![OpenRituals tour: the roadmap switched between person, project and status lanes; Health showing a person who reported amber while their tickets say red; the availability grid; the month calendar with time off in each type's colour; and a standup typed into Today with an amber due-date check](docs/readme/tour.gif)

</div>

<p align="center">
  <img src="docs/readme/today-phone.png" alt="Today on a phone" width="240"/>
  &nbsp;
  <img src="docs/readme/roadmap-phone.png" alt="Roadmap on a phone" width="240"/>
</p>
<p align="center">On a phone, the daily tasks have their own layout.</p>

## How it works

`docker compose` runs the web app (nginx serving React), the API (Node.js with Hono) and
PostgreSQL. The API calls GitLab's REST and GraphQL APIs as the signed-in person.

![OpenRituals containers](docs/c4-container.svg)

- **GitLab is the source of truth for tickets.** OpenRituals reads milestones, issues and labels and
  keeps a short-lived cache per person. It stores only what GitLab has no place for: standups,
  availability, retro boards, plans and team settings.
- **It sees only what you can see.** There is no service account: every GitLab call uses the
  signed-in person's own OAuth token (with PKCE), so a person never sees more through OpenRituals
  than in GitLab.
- **API first.** The web app uses only the public API, described in [`docs/openapi.json`](docs/openapi.json)
  and served at `/docs` on a running instance. Anything a person can click, an agent can call.
- **GitLab Free first.** Every feature works on the free edition; Premium and Ultimate features are
  used only where detected.

More in [Architecture](docs/architecture.md) and the [decisions](docs/decisions/).

## Security

- **Sign-in is GitLab's.** By default OpenRituals asks for `read_api` plus your identity, so it
  can't change anything in GitLab. With the `api` scope it can also write to GitLab, always as the
  person acting and only when they do:
  - a standup comment on the tickets someone picked;
  - an issue for each retro action a lead approves;
  - a committed plan: tickets' milestone, assignees and start and due dates;
  - sprint session decisions: closing tickets or moving them to the next milestone or the backlog,
    and the session summary written
    into the milestone description.
- **Use HTTPS for anything others reach.** Session cookies are `Secure` when `PUBLIC_URL` is
  `https://`. See [Self-hosting](docs/self-hosting.md).
- **Calendar feed addresses are secrets.** Anyone with one can read that feed; revoke it in the
  Calendar if it leaks. Feeds never include time-off notes.
- **Keep `.env` private** and change the development defaults before a real deployment.

## Documentation

The full documentation is at **[notyusheng.github.io/openrituals](https://notyusheng.github.io/openrituals/)**:

- **Getting started:** [quick start](https://notyusheng.github.io/openrituals/quick-start.html), [self-hosting](https://notyusheng.github.io/openrituals/self-hosting.html)
- **Rituals:** [how to run each ritual](https://notyusheng.github.io/openrituals/rituals/index.html)
- **Configuration:** [environment variables](https://notyusheng.github.io/openrituals/configuration.html), [GitLab sign-in](https://notyusheng.github.io/openrituals/setup-gitlab-oauth.html), [LLM assistance](https://notyusheng.github.io/openrituals/llm.html), [push](https://notyusheng.github.io/openrituals/push.html), [team settings](https://notyusheng.github.io/openrituals/team-settings.html)
- **Agents:** [agents and MCP](https://notyusheng.github.io/openrituals/agents.html), [the API](https://notyusheng.github.io/openrituals/api.html)
- **Operations:** [the worker, backups, upgrades](https://notyusheng.github.io/openrituals/operations.html)
- **How it works:** [architecture](https://notyusheng.github.io/openrituals/architecture.html), [roadmap](https://notyusheng.github.io/openrituals/roadmap.html)

The pages are Markdown in [`docs/`](docs/), so they read on GitHub too (start at [`docs/README.md`](docs/README.md)).

The REST API is described at `/docs` on a running instance, and in [`docs/openapi.json`](docs/openapi.json).

## Contributing

Not open for outside contributions yet. Watch the repo or browse the [issues](../../issues) to
follow along. Branch, commit and merge conventions are in [CONTRIBUTING.md](CONTRIBUTING.md).

## License

OpenRituals is licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only), Copyright (c) 2026 Ong Yu Sheng.
If you run a modified OpenRituals as a service, AGPL section 13 requires you to offer the people using it your modified source.
