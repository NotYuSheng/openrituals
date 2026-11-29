# Roadmap

Milestones are ordered; each one is usable on its own. Issues carry a priority label
(`P0` must-have for the milestone, `P1` should-have, `P2` nice-to-have) and a size
(`size:S` ≤1 day, `size:M` 2–3 days, `size:L` ~1 week).

The live, prioritised view is the [OpenRituals roadmap project](https://github.com/users/NotYuSheng/projects/22).

## M0 · Foundations

Decisions and plumbing every later milestone depends on.

- Choose the licence (AGPL-3.0 vs MIT)
- Choose the backend and frontend stack
- Spike: what GitLab Free's API gives us (issue start dates, time tracking, label events)
- Spike: detecting the GitLab edition and version
- Repo scaffolding, dev environment (Docker Compose with a local GitLab CE), CI
- GitLab sign-in (OAuth / OIDC) and session handling
- OpenAPI spec generated from code, published at `/openapi.json`

## M1 · Timeline (first usable release)

Replaces the missing GitLab Roadmap view on the free edition.

- GitLab sync and cache (milestones, issues, assignees, labels, dates, time)
- Roadmap view: swimlanes by person, today line, overdue tails, filter chips
- "Can't be placed" tray for tickets without dates
- Group by person / project / status
- Copy as Mermaid (paste a Gantt into a milestone description)
- Phone layout: roadmap as a list
- Container image and a Helm chart / compose file for self-hosting

## M2 · Team and health

- Availability: working patterns, time off (leave, exam, study, course), half days
- Public holidays import (.ics)
- Capacity per person per sprint
- Rules engine: computed RAG (configurable thresholds)
- Health view and "needs attention" list
- Calendar view and per-person .ics feed
- Status labels on Free: map `status::*` labels and flag tickets with two statuses

## M3 · Rituals

- Standup: form, team feed, missed/off tracking, RAG suggestion from tickets
- Standup: post a digest to team chat (incoming webhook) and comment on tickets
- Planning: capacity bars, assign and set dates, drop order, checks, write to GitLab
- Retro board: phases, timer, anonymous cards, voting, actions → GitLab issues
- Sprint session: agenda, planned vs delivered, decisions, export to milestone
- PWA: install, offline cache, push reminders

## M4 · Agents

- Scoped API tokens tied to a person
- Drafts and approvals for outward writes
- Audit log (person, agent, action, result)
- MCP server over the public API
- `AGENTS.md`, `llms.txt`, and examples for Claude Code and other agents

## M5 · Reviews and paid-edition adapters

- Review queue: waiting time, target, reviewer time off, backup reviewer
- Iterations as the sprint container (Premium)
- Epics as roadmap rows (Premium)
- Blocking links drawn as dependencies (Premium)
- Read/write GitLab health status; weight as the estimate (Premium/Ultimate)

## Later / ideas

- Drag bars on the roadmap to change dates
- Reported RAG imported from other standup tools
- Other forges (GitHub, Forgejo) behind the same adapter interface
