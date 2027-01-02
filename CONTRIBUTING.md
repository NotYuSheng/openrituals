# Contributing

Thanks for helping. Read `AGENTS.md` for the project rules (GitLab Free first, API first,
sample data only); this file covers how changes get in.

## Branches

`<type>/<issue>-<short-slug>`, from an up-to-date `main`:

- `feat/17-availability-api`
- `fix/52-roadmap-weekend-shading`
- `docs/self-hosting-tls` (no issue: `<type>/<slug>`)

Types are the same as for commits (below), plus `spike/` for throwaway experiments.

## Commits and pull request titles

[Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<optional scope>): <lowercase imperative summary, no full stop>
```

| Type       | For                                     |
| ---------- | --------------------------------------- |
| `feat`     | Something new a user or agent can do    |
| `fix`      | A bug fix                               |
| `docs`     | Documentation only                      |
| `refactor` | Code change that neither fixes nor adds |
| `perf`     | Faster or lighter                       |
| `test`     | Tests only                              |
| `build`    | Dockerfiles, packaging, dependencies    |
| `ci`       | GitHub Actions                          |
| `chore`    | Anything else (tooling, repo settings)  |
| `revert`   | Reverting an earlier commit             |

Scopes are optional; use the area touched: `api`, `web`, `shared`, `deploy`, `dev`, `deps`.
Mark breaking changes with `!` (`feat(api)!: rename /api/v1/sprint`) and explain them in the
body.

Examples:

- `feat(api): add availability endpoints`
- `fix(web): keep the filter when switching milestones`
- `chore(deps): bump hono to 4.12`

## Merging

Pull requests are **squash-merged**: the PR title becomes the single commit on `main` and
the PR description its body. So the PR title must follow the format above (a check enforces
it, and the branch name), and commits inside a PR can be as messy as you like.

The PR description says what changed and why, how it was tested, and which issue it
closes (`Closes #17`). Before opening it, run `pnpm check`; after changing an API route or
schema, run `pnpm openapi` and commit `docs/openapi.json`.

A new route is also a choice about agents (#604): make it a tool in `apps/api/src/mcp.ts`, or list
it in `apps/api/src/not-tools.ts` under the reason it isn't one. A test fails until you do.

## What's new

A change people using the app would notice adds an entry at the top of `WHATS_NEW` in
`packages/shared/src/whats-new.ts`: the date, a short title, a sentence or two in plain words
saying what changed and where to find it, and the area of the app. Everyone sees the entries
they haven't seen yet when they next open the app (#511). Don't change an entry's id once
released.

## Code comments

Explain _why_, not _what_: the constraint, the GitLab quirk, the bug a line prevents. Don't
narrate the code or leave commented-out code. Every exported function and schema gets a
one-line doc comment saying what it is for.

## README images

The README's tour and screenshots show the sample team the quick start creates (never real
team data). Re-record them after a UI change with
[`scripts/record-demo.sh`](scripts/record-demo.sh) (Playwright drives, ffmpeg encodes).

## Licence

OpenRituals is [AGPL-3.0-only](LICENSE), and contributions are accepted under the same licence.
Only add dependencies whose licences are compatible with it. Before taking outside
contributions, the project will settle on a CLA or a DCO sign-off and say so here.
