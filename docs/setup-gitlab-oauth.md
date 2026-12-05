# Set up GitLab sign-in

OpenRituals signs people in with GitLab (OAuth 2.0 authorization code flow with PKCE). It
then calls GitLab **as that person**, so everyone sees only what GitLab already lets them
see. There is no shared service token.

Works on GitLab Free and paid editions, self-managed or gitlab.com: the endpoints
(`/oauth/authorize`, `/oauth/token`, `/oauth/revoke`) are the same.

## 1. Register an OAuth application on GitLab

Pick one owner for the application:

| Where                                        | Who can do it | Path in GitLab                                 |
| -------------------------------------------- | ------------- | ---------------------------------------------- |
| Instance-wide (recommended for self-managed) | Administrator | **Admin → Applications → Add new application** |
| A group                                      | Group owner   | **Group → Settings → Applications**            |
| Your user                                    | Anyone        | **Avatar → Edit profile → Applications**       |

Fill in:

- **Name:** `OpenRituals`
- **Redirect URI:** `<PUBLIC_URL>/auth/callback`, e.g. `https://rituals.example.com/auth/callback`.
  It must match exactly, including the scheme and port.
- **Confidential:** yes (the secret stays on the OpenRituals server).
- **Scopes:** `openid`, `profile`, `email`, `read_api`.
  Later milestones that write to GitLab (planning, retro actions) will need `api` instead of
  `read_api`; you will be told in the release notes.

Save, then copy the **Application ID** and **Secret**.

## 2. Configure OpenRituals

| Variable               | Example                         | Notes                                                                                                       |
| ---------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `PUBLIC_URL`           | `https://rituals.example.com`   | The origin people open. Used for the redirect URI.                                                          |
| `GITLAB_URL`           | `https://gitlab.example.com`    | How the API server reaches GitLab.                                                                          |
| `GITLAB_PUBLIC_URL`    | `https://gitlab.example.com`    | How browsers reach GitLab. Only set it if it differs from `GITLAB_URL` (e.g. inside Docker).                |
| `GITLAB_CLIENT_ID`     | Application ID                  |                                                                                                             |
| `GITLAB_CLIENT_SECRET` | Secret                          | Keep out of version control.                                                                                |
| `SESSION_SECRET`       | 32+ random characters           | Encrypts stored GitLab tokens. Changing it signs everyone out. Generate one with `openssl rand -base64 48`. |
| `GITLAB_SCOPES`        | `openid profile email read_api` | Optional; must match the application's scopes.                                                              |
| `SESSION_TTL_DAYS`     | `30`                            | Optional.                                                                                                   |
| `COOKIE_SECURE`        | `true`                          | Optional; defaults to `true` when `PUBLIC_URL` is https.                                                    |

For gitlab.com, set `GITLAB_URL=https://gitlab.com`.

Restart the API. `GET /api/v1/meta` reports `"signIn": {"gitlab": true}` when everything is set.

## What is stored

- The browser gets an `HttpOnly`, `SameSite=Lax` session cookie holding a random id.
  The database stores only its SHA-256.
- GitLab access and refresh tokens are encrypted (AES-256-GCM) with a key derived from
  `SESSION_SECRET` before they reach the database.
- Access tokens (2 hours on GitLab) are refreshed automatically. If GitLab refuses the
  refresh (for example, the person revoked access), the session ends and they sign in again.
- Signing out deletes the session and revokes both tokens at GitLab.

## Local development

With the dev stack (`docker compose up`), run:

```bash
dev/gitlab/seed.sh        # once, after GitLab's first boot
dev/gitlab/oauth-app.sh   # registers the app on the dev GitLab and writes .env
docker compose up -d api worker
```

Then open http://127.0.0.1:8080 and sign in as a sample user. The seed gives them random
passwords; set one with
`docker compose exec gitlab gitlab-rails runner "u=User.find_by_username('sam'); u.password=u.password_confirmation='<new password>'; u.save!"`.

## Troubleshooting

| Symptom                                              | Likely cause                                                                         |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------ |
| GitLab says "The redirect URI included is not valid" | The application's Redirect URI doesn't exactly match `<PUBLIC_URL>/auth/callback`.   |
| Back on OpenRituals with `signin_error=gitlab_error` | Wrong client ID/secret, or the API can't reach `GITLAB_URL`. Check the API logs.     |
| `signin_error=expired`                               | The sign-in took over 10 minutes, or cookies are blocked for the OpenRituals origin. |
| Signed out after changing `SESSION_SECRET`           | Expected: stored tokens can no longer be decrypted.                                  |
