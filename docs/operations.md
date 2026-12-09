# Operations

## The worker

The `worker` container runs the background jobs: the GitLab sync refresh, standup reminders,
deadline notices, posting updates written ahead, and cleanup. It's the API's image started
with `node dist/worker.js`, takes the same environment, and answers `GET /healthz` on its own
port with when each job last ran. With `BACKGROUND_JOBS=worker` on the API (as the Compose file
and Helm chart set) the API only serves requests, so the worker must be running; without it,
set `BACKGROUND_JOBS=api` and the API runs the jobs itself. Each job runs in one place at a
time (a Postgres advisory lock), so several workers are safe.

## Backups

Back up the Postgres database (`pg_dump`) and, with attachments on (#506), the bucket that keeps
their files: the compose stacks' `storage` volume, or your S3 provider's own backups or
versioning. Back them up together; a file whose row is missing is never served, and a row whose
file is missing shows as gone. Tickets, milestones and people live in GitLab.

## Upgrades

1. Read the release notes for the version you're moving to.
2. Back up the database (`pg_dump`).
3. Change the image tag (`OPENRITUALS_TAG` in `.env`, or `image.tag` in Helm) and restart.

Database migrations run automatically when the API starts. They are applied in order,
one transaction each, under a Postgres advisory lock, so several API replicas can start at
once safely. The GitLab cache table can always be emptied: it is rebuilt from GitLab.

Rolling back to an older image after a migration isn't supported. Restore the backup instead.

### Changed defaults

- **`LLM_ALLOW_PRIVATE` is now `true` (#266).** Teams' own LLM connections may use plain
  `http://` and addresses on the instance's network, for a model run alongside it. Anyone who
  can change a team's settings (on GitLab Free, anyone who can create a group) can then make
  the server call addresses on its network; link-local and cloud metadata addresses are refused
  either way. If you relied on the old https-only default, set `LLM_ALLOW_PRIVATE=false`
  before upgrading.

## Releasing

Maintainers: bump `appVersion` (and `version`) in `deploy/helm/openrituals/Chart.yaml` and
the default `OPENRITUALS_TAG` in `deploy/compose/.env.example`, then push a `vX.Y.Z` tag. The
release workflow publishes the images. To test a multi-arch build without publishing, run
the workflow by hand with `push` unticked.

## Health and operations

- `GET /healthz`: `200 {"status":"ok","database":"ok"}`, or `503` with `database:
"unreachable"` while Postgres is down or migrations haven't finished.
- `GET /api/v1/meta`: version, GitLab URL, and whether sign-in is configured.
- Logs go to stdout.
