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

## Next

- [Configuration](configuration.md): every environment variable.
- [Operations](operations.md): upgrades, backups, the worker, health.
