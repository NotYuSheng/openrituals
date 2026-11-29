# Spike: GitLab Free API (#3) and edition detection (#4)

Findings: [`docs/gitlab-free-api.md`](../../docs/gitlab-free-api.md).

## Reproduce

```bash
# 1. Start a throwaway GitLab (first boot takes a few minutes)
docker compose -f dev/gitlab/docker-compose.yml up -d
until [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8929/users/sign_in)" = 200 ]; do sleep 10; done

# 2. Seed the sample team (creates a dev-only root token inside the container)
CONTAINER=openrituals-gitlab-gitlab-1 dev/gitlab/seed.sh

# 3. Probe
spikes/gitlab-free-api/probe.sh > spikes/gitlab-free-api/results-mine.txt
```

Other versions or the EE image, side by side:

```bash
GITLAB_PORT=8930 GITLAB_IMAGE=gitlab/gitlab-ce:18.5.4-ce.0 docker compose -p or-ce185 -f dev/gitlab/docker-compose.yml up -d
GL=http://127.0.0.1:8930 CONTAINER=or-ce185-gitlab-1 dev/gitlab/seed.sh
GL=http://127.0.0.1:8930 spikes/gitlab-free-api/probe.sh
```

Clean up: `docker compose -p <name> -f dev/gitlab/docker-compose.yml down -v`.

## Files

- `dev/gitlab/seed.sh` (moved there for local dev): users Alex, Sam, Jordan; group `my-team`; projects `core`, `infra`, `app`,
  `docs`; `status::` labels; milestone "Sprint 2"; eight issues with dates, estimates and
  time spent; a status history on one issue; one closed issue.
- `probe.sh`: prints what the API returns for each question.
- `sprint-query.graphql`: the one-call sprint query OpenRituals will use.
- `results-*.txt`: output from CE 19.6.2, CE 18.5.4 and EE 19.6.2 without a licence.

The tokens and passwords here are for throwaway local instances only.
