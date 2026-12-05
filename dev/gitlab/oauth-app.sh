#!/usr/bin/env bash
# Register OpenRituals as an OAuth application on the dev GitLab and write the
# credentials into .env (dev only). Safe to re-run: it replaces the previous app.
# Needs: a running, seeded dev GitLab (dev/gitlab/seed.sh), curl, jq.
# Usage: dev/gitlab/oauth-app.sh
set -euo pipefail

GL=${GL:-http://127.0.0.1:${GITLAB_PORT:-8929}}
TOKEN=${TOKEN:-glpat-openrituals-dev-spike-0001}   # created by dev/gitlab/seed.sh
PUBLIC_URL=${PUBLIC_URL:-http://127.0.0.1:8080}
ENV_FILE=${ENV_FILE:-.env}
NAME="OpenRituals (dev)"
h=(-sS -H "PRIVATE-TOKEN: $TOKEN")

[ -f "$ENV_FILE" ] || cp .env.example "$ENV_FILE"

for id in $(curl "${h[@]}" "$GL/api/v4/applications" | jq -r --arg n "$NAME" '.[] | select(.application_name==$n) | .id'); do
  curl "${h[@]}" -X DELETE "$GL/api/v4/applications/$id" >/dev/null
done

app=$(curl "${h[@]}" -X POST "$GL/api/v4/applications" \
  --data-urlencode "name=$NAME" \
  --data-urlencode "redirect_uri=$PUBLIC_URL/auth/callback" \
  --data-urlencode "scopes=openid profile email read_api" \
  -d "confidential=true")
client_id=$(jq -r .application_id <<<"$app")
client_secret=$(jq -r .secret <<<"$app")
[ "$client_id" != null ] || { echo "Failed to create the application: $app" >&2; exit 1; }

set_env() {
  if grep -q "^$1=" "$ENV_FILE"; then
    sed -i.bak "s|^$1=.*|$1=$2|" "$ENV_FILE" && rm -f "$ENV_FILE.bak"
  else
    echo "$1=$2" >>"$ENV_FILE"
  fi
}
set_env GITLAB_CLIENT_ID "$client_id"
set_env GITLAB_CLIENT_SECRET "$client_secret"
grep -q "^SESSION_SECRET=." "$ENV_FILE" || set_env SESSION_SECRET "$(head -c 48 /dev/urandom | base64 | tr -d '\n/+=')"

echo "Registered \"$NAME\" (redirect $PUBLIC_URL/auth/callback) and wrote credentials to $ENV_FILE."
echo "Restart the API and the worker: docker compose up -d api worker"
