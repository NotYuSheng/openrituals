# Self-hosting OpenRituals

OpenRituals runs as three containers (API, worker and web) plus PostgreSQL. The worker runs the
background jobs (reminders, deadline notices, sync refresh, updates written ahead); with
`BACKGROUND_JOBS=worker` on the API, as the Compose file sets, it must be running. Images are published to
GitHub Container Registry for `linux/amd64` and `linux/arm64`:

- `ghcr.io/notyusheng/openrituals-api:<version>`
- `ghcr.io/notyusheng/openrituals-web:<version>`

Tags: the full version (`0.1.0`), the minor line (`0.1`), and `sha-<commit>`. Pin a version
in production. (No release has been published yet; until then build the images from this
repository.)

Before you start, register an OAuth application on your GitLab:
[setup-gitlab-oauth.md](setup-gitlab-oauth.md). Its redirect URI is
`<PUBLIC_URL>/auth/callback`.

## Docker Compose

### With the GitLab you already have

For gitlab.com or a self-managed GitLab. Register OpenRituals as an OAuth application on it
first ([setup-gitlab-oauth.md](setup-gitlab-oauth.md); redirect URI `<PUBLIC_URL>/auth/callback`).

```bash
mkdir openrituals && cd openrituals
curl -fsSLO https://raw.githubusercontent.com/NotYuSheng/openrituals/main/deploy/compose/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/NotYuSheng/openrituals/main/deploy/compose/.env.example
# fill in .env (PUBLIC_URL, GITLAB_URL, GITLAB_CLIENT_ID, GITLAB_CLIENT_SECRET,
# SESSION_SECRET, POSTGRES_PASSWORD), then:
docker compose up -d
```

### With a new GitLab alongside

For a team starting from nothing: GitLab CE and OpenRituals from one folder, with sign-in set
up by a script and no sample data. GitLab needs its own address (e.g. `gitlab.example.com`)
behind the same reverse proxy, about 4 GB of memory, and `jq` on the host for the script.

```bash
mkdir openrituals && cd openrituals
for f in compose.yaml with-gitlab.yaml gitlab-setup.sh; do
  curl -fsSLO "https://raw.githubusercontent.com/NotYuSheng/openrituals/main/deploy/compose/$f"
done
chmod +x gitlab-setup.sh
curl -fsSL -o .env https://raw.githubusercontent.com/NotYuSheng/openrituals/main/deploy/compose/.env.example
# fill in .env: OPENRITUALS_TAG, PUBLIC_URL, and under "GitLab alongside" GITLAB_PUBLIC_URL and
# GITLAB_ROOT_PASSWORD; leave the rest empty
export COMPOSE_FILE=compose.yaml:with-gitlab.yaml
./gitlab-setup.sh       # starts GitLab (first boot takes a few minutes), registers sign-in, writes .env
docker compose up -d
```

GitLab is pinned to a version (`GITLAB_IMAGE`); upgrade it along
[GitLab's upgrade path](https://docs.gitlab.com/update/upgrade_paths/), one stop at a time. Git
over SSH uses `GITLAB_SSH_PORT` (default 2222; open it on the host's firewall); HTTPS clone
works through the reverse proxy.

`gitlab-setup.sh` uses a GitLab token that lasts at most a day, for this setup only, and revokes
it when done. It writes the generated secrets to `.env` and never prints them. Then sign in to
GitLab as `root`, create your team's group and invite people, and open OpenRituals.

### Either way

The web container listens on `127.0.0.1:8080` by default. Put a reverse proxy that
terminates TLS (Caddy, Traefik, nginx) in front of it and set `PUBLIC_URL` to the proxy's
`https://` address. Session cookies are `Secure` when `PUBLIC_URL` is https. The `worker`
service runs the background jobs (reminders, deadline notices, updates written ahead).

Until images are published, build them from a clone of this repository and set
`OPENRITUALS_TAG=local`:

```bash
docker build -t ghcr.io/notyusheng/openrituals-api:local -f apps/api/Dockerfile .
docker build -t ghcr.io/notyusheng/openrituals-web:local -f apps/web/Dockerfile .
```

## Kubernetes (Helm)

```bash
helm install rituals deploy/helm/openrituals \
  --set publicUrl=https://rituals.example.com \
  --set gitlab.url=https://gitlab.example.com \
  --set secrets.gitlabClientId=... \
  --set secrets.gitlabClientSecret=... \
  --set secrets.sessionSecret="$(openssl rand -base64 48)" \
  --set postgres.password="$(openssl rand -base64 24)" \
  --set ingress.enabled=true --set ingress.host=rituals.example.com
```

- **Database:** the chart can run a single-replica Postgres (`postgres.enabled=true`, the
  default) for trying it out. In production use a managed or operator-run Postgres:
  `postgres.enabled=false` and `secrets.databaseUrl=postgres://…`.
- **Secrets:** instead of `secrets.*`, point `existingSecret` at a Secret with the keys
  `GITLAB_CLIENT_ID`, `GITLAB_CLIENT_SECRET`, `SESSION_SECRET`, and `DATABASE_URL` (external
  database) or `PGPASSWORD` (bundled one).
- **Rotating secrets** in an `existingSecret` doesn't restart pods; run
  `kubectl rollout restart deploy/<release>-api` afterwards. With `secrets.*`, `helm upgrade`
  restarts them.
- **Numeric values** such as a numeric client ID: pass them with `--set-string`.
- **Probes:** readiness uses `/healthz`, which reports the database. Liveness only checks
  that the process answers, so a database outage doesn't restart the API in a loop.

See `deploy/helm/openrituals/values.yaml` for every option.

## Configuration (API)

| Variable                                                 | Required | Default                         | Meaning                                                                                                                                                                                      |
| -------------------------------------------------------- | -------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_URL`                                             | yes      | `http://localhost:5173`         | Origin people open. Used for the OAuth redirect and cookie security.                                                                                                                         |
| `GITLAB_URL`                                             | yes      |                                 | GitLab as the API reaches it (server to server).                                                                                                                                             |
| `GITLAB_PUBLIC_URL`                                      | no       | `GITLAB_URL`                    | GitLab as browsers reach it, when different (Docker, split DNS).                                                                                                                             |
| `GITLAB_CLIENT_ID`                                       | yes      |                                 | OAuth application ID.                                                                                                                                                                        |
| `GITLAB_CLIENT_SECRET`                                   | yes      |                                 | OAuth application secret.                                                                                                                                                                    |
| `GITLAB_SCOPES`                                          | no       | `openid profile email read_api` | Must match the OAuth application. Add `api` (e.g. `openid profile email api`) to let people comment their standups on tickets; without it OpenRituals only reads.                            |
| `SESSION_SECRET`                                         | yes      |                                 | 32+ characters. Encrypts GitLab tokens at rest; changing it signs everyone out.                                                                                                              |
| `DATABASE_URL`                                           | one of   |                                 | `postgres://user:password@host:5432/db`.                                                                                                                                                     |
| `PGHOST`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`, `PGPORT` | one of   |                                 | Standard libpq variables; use these when the password has special characters.                                                                                                                |
| `DEFAULT_GROUP`                                          | no       |                                 | GitLab group opened by default, e.g. `my-org/my-team`.                                                                                                                                       |
| `OUTSIDE_AVATARS`                                        | no       | `on`                            | People's pictures come from GitLab (#212). `off` (or `false`) hides pictures GitLab links to elsewhere (e.g. Gravatar), so browsers never ask another site; those people show their initial. |
| `SYNC_FRESH_MINUTES`                                     | no       | `5`                             | How long cached GitLab data counts as fresh.                                                                                                                                                 |
| `SYNC_INTERVAL_MINUTES`                                  | no       | `10`                            | Background refresh of recently viewed sprints; `0` turns it off.                                                                                                                             |
| `HOLIDAY_FETCH_ALLOW_PRIVATE`                            | no       | `false`                         | `true` lets leads import holiday calendars from private network addresses (an internal calendar server). Off by default so the API can't be used to reach internal services.                 |
| `CHAT_WEBHOOK_ALLOW_PRIVATE`                             | no       | `false`                         | `true` lets teams post standups to a chat webhook on a private network address (self-hosted Mattermost or Rocket.Chat).                                                                      |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`                  | no       |                                 | Web Push keys for standup reminders; make them with `npx web-push generate-vapid-keys`. Reminders are off without them. Keep the private key secret.                                         |
| `VAPID_SUBJECT`                                          | no       | `PUBLIC_URL` if https           | A `mailto:` or `https:` contact push services can reach you at; required if `PUBLIC_URL` is http.                                                                                            |
| `SESSION_TTL_DAYS`                                       | no       | `30`                            | How long a sign-in lasts.                                                                                                                                                                    |
| `COOKIE_SECURE`                                          | no       | `true` on https                 | Force `Secure` cookies on or off.                                                                                                                                                            |
| `LLM_API_BASE_URL`, `LLM_MODEL`                          | no       | unset (off)                     | Ritual assistance (#145): an OpenAI-compatible endpoint and model (`LLM_PROVIDER=anthropic` for Anthropic). `LLM_API_KEY` if it needs one; `LLM_TIMEOUT` in seconds (120).                   |
| `AUDIT_RETENTION_DAYS`                                   | no       | `365`                           | Days the audit log keeps each write.                                                                                                                                                         |
| `BACKGROUND_JOBS`                                        | no       | `api`                           | Where background jobs run: `api` (in the API) or `worker` (run `node dist/worker.js`, same image, as a second container; it answers `/healthz` on `PORT`). The worker needs Postgres.        |
| `PORT`                                                   | no       | `3000`                          | API listen port inside the container.                                                                                                                                                        |

The published images refuse to start without a database (`NODE_ENV=production`), because
in-memory sessions would be lost on restart and differ between replicas. For a throwaway
demo, `ALLOW_IN_MEMORY=true` overrides this.

The **web** container has one setting: `API_UPSTREAM` (default `api:3000`), the
host and port where it reaches the API.

## Upgrades

1. Read the release notes for the version you're moving to.
2. Back up the database (`pg_dump`).
3. Change the image tag (`OPENRITUALS_TAG` in `.env`, or `image.tag` in Helm) and restart.

Database migrations run automatically when the API starts. They are applied in order,
one transaction each, under a Postgres advisory lock, so several API replicas can start at
once safely. The GitLab cache table can always be emptied: it is rebuilt from GitLab.

Rolling back to an older image after a migration isn't supported. Restore the backup instead.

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
- Data to back up: the Postgres database only.
