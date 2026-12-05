#!/usr/bin/env bash
# Sets up a new GitLab CE next to OpenRituals (#227): starts it, registers OpenRituals as its
# OAuth application, and writes the sign-in settings (and any missing secrets) to .env. No
# sample data. Safe to re-run: it replaces the application it made before.
#
# Needs: docker compose v2.20+, and .env with PUBLIC_URL, GITLAB_PUBLIC_URL and
# GITLAB_ROOT_PASSWORD filled in (see .env.example, "GitLab alongside").
# Usage (in this folder): COMPOSE_FILE=compose.yaml:with-gitlab.yaml ./gitlab-setup.sh
set -euo pipefail

ENV_FILE=${ENV_FILE:-.env}
export COMPOSE_FILE=${COMPOSE_FILE:-compose.yaml:with-gitlab.yaml}
NAME="OpenRituals"
[ -f "$ENV_FILE" ] || { echo "No $ENV_FILE here: copy .env.example to .env and fill it in." >&2; exit 1; }

# A key's value in .env; empty when it isn't there (not an error).
value() { { grep -E "^$1=" "$ENV_FILE" || true; } | tail -1 | cut -d= -f2-; }
set_env() {
  if grep -q "^$1=" "$ENV_FILE"; then
    # Values here are generated (no "|" or newlines), so sed is safe.
    sed -i.bak "s|^$1=.*|$1=$2|" "$ENV_FILE" && rm -f "$ENV_FILE.bak"
  else
    echo "$1=$2" >>"$ENV_FILE"
  fi
}
random() { head -c "$1" /dev/urandom | base64 | tr -d '\n/+='; }

for k in PUBLIC_URL GITLAB_PUBLIC_URL GITLAB_ROOT_PASSWORD; do
  [ -n "$(value "$k")" ] || { echo "Set $k in $ENV_FILE first." >&2; exit 1; }
done
# Secrets OpenRituals needs, made here when empty (never printed).
[ -n "$(value POSTGRES_PASSWORD)" ] || set_env POSTGRES_PASSWORD "$(random 24)"
[ -n "$(value SESSION_SECRET)" ] || set_env SESSION_SECRET "$(random 48)"
# OpenRituals reaches GitLab inside the Compose network.
[ -n "$(value GITLAB_URL)" ] || set_env GITLAB_URL "http://gitlab"
# Compose needs these set to start GitLab; the real ones are written below.
[ -n "$(value GITLAB_CLIENT_ID)" ] || set_env GITLAB_CLIENT_ID "pending"
[ -n "$(value GITLAB_CLIENT_SECRET)" ] || set_env GITLAB_CLIENT_SECRET "pending"

echo "== Starting GitLab (its first boot takes a few minutes)"
docker compose up -d gitlab
until [ "$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q gitlab)")" = healthy ]; do
  sleep 15
done

# A short-lived admin token, only for this script; revoked at the end.
token="glpat-$(random 24)"
docker compose exec -T gitlab gitlab-rails runner "
u = User.find_by_username('root')
u.personal_access_tokens.where(name: 'openrituals-setup').each(&:revoke!)
t = u.personal_access_tokens.new(name: 'openrituals-setup', scopes: %w[api admin_mode], expires_at: 1.day.from_now)
t.set_token(ARGV[0]); t.save!
" "$token" >/dev/null
revoke() {
  docker compose exec -T gitlab gitlab-rails runner \
    "User.find_by_username('root').personal_access_tokens.where(name: 'openrituals-setup').each(&:revoke!)" \
    >/dev/null 2>&1 || echo "Couldn't revoke the setup token; it expires within a day." >&2
}
trap revoke EXIT

api() { docker compose exec -T gitlab curl -sS -H "PRIVATE-TOKEN: $token" "$@"; }
apps=$(api "http://localhost/api/v4/applications")
jq -e 'type == "array"' <<<"$apps" >/dev/null || {
  echo "GitLab refused to list applications: $(jq -c '.message // .error // .' <<<"$apps" 2>/dev/null || echo "$apps" | head -c 200)" >&2
  exit 1
}
for id in $(jq -r --arg n "$NAME" '.[] | select(.application_name==$n) | .id' <<<"$apps"); do
  api -X DELETE "http://localhost/api/v4/applications/$id" >/dev/null
done
public=$(value PUBLIC_URL)
scopes=$(value GITLAB_SCOPES)
app=$(api -X POST "http://localhost/api/v4/applications" \
  --data-urlencode "name=$NAME" \
  --data-urlencode "redirect_uri=${public%/}/auth/callback" \
  --data-urlencode "scopes=${scopes:-openid profile email read_api}" \
  -d "confidential=true")
client_id=$(jq -r .application_id <<<"$app")
client_secret=$(jq -r .secret <<<"$app")
[ "$client_id" != null ] && [ -n "$client_id" ] || {
  echo "GitLab didn't create the application: $(jq -c '{message, error} | with_entries(select(.value != null))' <<<"$app" 2>/dev/null || echo unknown error)" >&2
  exit 1
}
set_env GITLAB_CLIENT_ID "$client_id"
set_env GITLAB_CLIENT_SECRET "$client_secret"

echo "Registered \"$NAME\" on GitLab (redirect ${public%/}/auth/callback) and wrote its settings to $ENV_FILE."
echo "Next: docker compose up -d"
echo "Then sign in to GitLab as root, create your team's group and people, and open $public."
