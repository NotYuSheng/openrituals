# GitLab API probe

Asks a GitLab instance what its API gives OpenRituals (dates, time tracking, status labels,
the whole sprint in one GraphQL call, and the version and edition signals) and prints it.
The recorded `results-*.txt` are what Community Edition 18.5 and 19.6 and an unlicensed
Enterprise Edition answered; the findings are in
[`docs/gitlab-free-api.md`](../../docs/gitlab-free-api.md) (from issues #3 and #4).

Run it again against a new GitLab version, or a licensed Premium or Ultimate one, to check the
findings still hold. Always on a **throwaway local GitLab** (the dev compose file, or the EE
image with a trial licence): `dev/gitlab/seed.sh` gives root a known dev token and writes sample
data, so never point it at a real instance.

## Reproduce

```bash
# 1. Start a throwaway GitLab (first boot takes a few minutes)
docker compose -f dev/gitlab/docker-compose.yml up -d
until [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8929/users/sign_in)" = 200 ]; do sleep 10; done

# 2. Seed the sample team (creates a dev-only root token inside the container)
CONTAINER=openrituals-gitlab-gitlab-1 dev/gitlab/seed.sh

# 3. Probe
scripts/gitlab-probe/probe.sh > scripts/gitlab-probe/results-local.txt   # git-ignored
```

Other versions or the EE image, side by side:

```bash
GITLAB_PORT=8930 GITLAB_IMAGE=gitlab/gitlab-ce:18.5.4-ce.0 docker compose -p or-ce185 -f dev/gitlab/docker-compose.yml up -d
GL=http://127.0.0.1:8930 CONTAINER=or-ce185-gitlab-1 dev/gitlab/seed.sh
GL=http://127.0.0.1:8930 scripts/gitlab-probe/probe.sh
```

Clean up: `docker compose -p <name> -f dev/gitlab/docker-compose.yml down -v`.

## Files

- `dev/gitlab/seed.sh` (moved there for local dev): users Alex, Sam, Jordan; group `my-team`; projects `core`, `infra`, `app`,
  `docs`; `status::` labels; milestone "Sprint 2"; eight issues with dates, estimates and
  time spent; a status history on one issue; one closed issue; and in `core`, a repository
  (`main`), a `retry-timeouts` branch and an open merge request assigned to Sam.
- `probe.sh`: prints what the API returns for each question.
- `sprint-query.graphql`: the one-call sprint query OpenRituals will use.
- `results-*.txt`: output from CE 19.6.2, CE 18.5.4 and EE 19.6.2 without a licence.

The tokens and passwords here are for throwaway local instances only.
