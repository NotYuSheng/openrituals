# Configuration

OpenRituals is configured with environment variables on the API (and the worker, which takes
the same ones). In Docker Compose they come from `.env`; in Helm, from `values.yaml`.

## Environment variables (API)

| Variable                                                 | Required | Default                                     | Meaning                                                                                                                                                                                      |
| -------------------------------------------------------- | -------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_URL`                                             | yes      | `http://localhost:5173`                     | Origin people open. Used for the OAuth redirect and cookie security.                                                                                                                         |
| `GITLAB_URL`                                             | yes      |                                             | GitLab as the API reaches it (server to server).                                                                                                                                             |
| `GITLAB_PUBLIC_URL`                                      | no       | `GITLAB_URL`                                | GitLab as browsers reach it, when different (Docker, split DNS).                                                                                                                             |
| `GITLAB_CLIENT_ID`                                       | yes      |                                             | OAuth application ID.                                                                                                                                                                        |
| `GITLAB_CLIENT_SECRET`                                   | yes      |                                             | OAuth application secret.                                                                                                                                                                    |
| `GITLAB_SCOPES`                                          | no       | `openid profile email read_api`             | Must match the OAuth application. Add `api` (e.g. `openid profile email api`) to let people comment their standups on tickets; without it OpenRituals only reads.                            |
| `SESSION_SECRET`                                         | yes      |                                             | 32+ characters. Encrypts GitLab tokens at rest; changing it signs everyone out.                                                                                                              |
| `DATABASE_URL`                                           | one of   |                                             | `postgres://user:password@host:5432/db`.                                                                                                                                                     |
| `PGHOST`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`, `PGPORT` | one of   |                                             | Standard libpq variables; use these when the password has special characters.                                                                                                                |
| `DEFAULT_GROUP`                                          | no       |                                             | GitLab group opened by default, e.g. `my-org/my-team`.                                                                                                                                       |
| `LLM_ALLOW_PRIVATE`                                      | no       | `false`                                     | `true` lets teams point their own LLM connection (#202) at private network addresses, and plain `http://`, e.g. a model on the local network.                                                |
| `DOCS_URL`                                               | no       | `https://notyusheng.github.io/openrituals/` | Where the documentation is; the ritual guides link there. Point it at docs matching the version you run, or your own copy.                                                                   |
| `OUTSIDE_AVATARS`                                        | no       | `on`                                        | People's pictures come from GitLab (#212). `off` (or `false`) hides pictures GitLab links to elsewhere (e.g. Gravatar), so browsers never ask another site; those people show their initial. |
| `SYNC_FRESH_MINUTES`                                     | no       | `5`                                         | How long cached GitLab data counts as fresh.                                                                                                                                                 |
| `SYNC_INTERVAL_MINUTES`                                  | no       | `10`                                        | Background refresh of recently viewed sprints; `0` turns it off.                                                                                                                             |
| `HOLIDAY_FETCH_ALLOW_PRIVATE`                            | no       | `false`                                     | `true` lets leads import holiday calendars from private network addresses (an internal calendar server). Off by default so the API can't be used to reach internal services.                 |
| `CHAT_WEBHOOK_ALLOW_PRIVATE`                             | no       | `false`                                     | `true` lets teams post standups to a chat webhook on a private network address (self-hosted Mattermost or Rocket.Chat).                                                                      |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`                  | no       |                                             | Web Push keys for standup reminders; make them with `npx web-push generate-vapid-keys`. Reminders are off without them. Keep the private key secret.                                         |
| `VAPID_SUBJECT`                                          | no       | `PUBLIC_URL` if https                       | A `mailto:` or `https:` contact push services can reach you at; required if `PUBLIC_URL` is http.                                                                                            |
| `SESSION_TTL_DAYS`                                       | no       | `30`                                        | How long a sign-in lasts.                                                                                                                                                                    |
| `COOKIE_SECURE`                                          | no       | `true` on https                             | Force `Secure` cookies on or off.                                                                                                                                                            |
| `LLM_API_BASE_URL`, `LLM_MODEL`                          | no       | unset (off)                                 | Ritual assistance (#145): an OpenAI-compatible endpoint and model (`LLM_PROVIDER=anthropic` for Anthropic). `LLM_API_KEY` if it needs one; `LLM_TIMEOUT` in seconds (120).                   |
| `AUDIT_RETENTION_DAYS`                                   | no       | `365`                                       | Days the audit log keeps each write.                                                                                                                                                         |
| `BACKGROUND_JOBS`                                        | no       | `api`                                       | Where background jobs run: `api` (in the API) or `worker` (run `node dist/worker.js`, same image, as a second container; it answers `/healthz` on `PORT`). The worker needs Postgres.        |
| `PORT`                                                   | no       | `3000`                                      | API listen port inside the container.                                                                                                                                                        |

The published images refuse to start without a database (`NODE_ENV=production`), because
in-memory sessions would be lost on restart and differ between replicas. For a throwaway
demo, `ALLOW_IN_MEMORY=true` overrides this.

The **web** container has one setting: `API_UPSTREAM` (default `api:3000`), the
host and port where it reaches the API.

## More

- [GitLab sign-in](setup-gitlab-oauth.md): the OAuth application.
- [LLM assistance](llm.md), [push notifications](push.md), [team settings](team-settings.md).
