#!/usr/bin/env bash
# Seed a throwaway GitLab with the sample team, for local development and the GitLab API probe
# (scripts/gitlab-probe, from #3 and #4).
# Needs: a running dev GitLab (dev/gitlab/docker-compose.yml), curl, jq.
# Usage: dev/gitlab/seed.sh
set -euo pipefail

GL=${GL:-http://127.0.0.1:${GITLAB_PORT:-8929}}
CONTAINER=${CONTAINER:-openrituals-gitlab-1}
TOKEN=${TOKEN:-glpat-openrituals-dev-spike-0001}   # dev-only token, created below
API="$GL/api/v4"

echo "== root token"
docker exec "$CONTAINER" gitlab-rails runner "
u = User.find_by_username('root')
t = u.personal_access_tokens.find_by(name: 'openrituals-spike') ||
    u.personal_access_tokens.new(name: 'openrituals-spike', scopes: %w[api admin_mode], expires_at: 30.days.from_now)
t.set_token('$TOKEN'); t.save!
" >/dev/null

h=(-sS -H "PRIVATE-TOKEN: $TOKEN")
post() { curl "${h[@]}" -X POST "$API/$1" "${@:2}"; }
put()  { curl "${h[@]}" -X PUT  "$API/$1" "${@:2}"; }
get()  { curl "${h[@]}" "$API/$1"; }

echo "== users"
declare -A UID_
for u in alex sam jordan; do
  id=$(get "users?username=$u" | jq '.[0].id // empty')
  if [ -z "$id" ]; then
    id=$(post users -d "username=$u" -d "name=${u^}" -d "email=$u@example.test" \
         -d "password=Or-dev-$(head -c 12 /dev/urandom | base64 | tr -dc A-Za-z0-9)-9!" -d "skip_confirmation=true" | jq .id)
  fi
  UID_[$u]=$id
done
echo "  alex=${UID_[alex]} sam=${UID_[sam]} jordan=${UID_[jordan]}"

echo "== group and projects"
GID=$(get "groups/my-team" | jq '.id // empty')
[ -z "$GID" ] && GID=$(post groups -d "name=my-team" -d "path=my-team" -d "visibility=private" | jq .id)
for u in alex sam; do post "groups/$GID/members" -d "user_id=${UID_[$u]}" -d "access_level=30" >/dev/null; done
post "groups/$GID/members" -d "user_id=${UID_[jordan]}" -d "access_level=40" >/dev/null
declare -A PID_
for p in core infra app docs; do
  id=$(get "projects/my-team%2F$p" | jq '.id // empty')
  [ -z "$id" ] && id=$(post projects -d "name=$p" -d "path=$p" -d "namespace_id=$GID" | jq .id)
  PID_[$p]=$id
done

echo "== group labels"
for l in "status::New:#8A94A3" "status::In Progress:#2557D6" "status::Review:#9DB6F2" "status::Done:#1F7A45"; do
  post "groups/$GID/labels" --data-urlencode "name=${l%:*}" --data-urlencode "color=${l##*:}" >/dev/null || true
done

echo "== group milestone"
MID=$(get "groups/$GID/milestones?title=Sprint%202" | jq '.[0].id // empty')
[ -z "$MID" ] && MID=$(post "groups/$GID/milestones" -d "title=Sprint 2" -d "start_date=2026-11-11" -d "due_date=2026-12-07" | jq .id)
echo "  group=$GID milestone=$MID"

# issue <project> <assignee> <title> <due> <start> <estimate> <spent> <labels>
issue() {
  local p=$1 a=$2 title=$3 due=$4 start=$5 est=$6 spent=$7 labels=$8
  local existing; existing=$(get "projects/${PID_[$p]}/issues?search=$(jq -rn --arg t "$title" '$t|@uri')&in=title" | jq '.[0].iid // empty')
  if [ -n "$existing" ]; then
    put "projects/${PID_[$p]}/issues/$existing" -d "assignee_ids[]=${UID_[$a]}" >/dev/null
    echo "  $p#$existing exists (assignee set): $title"; return
  fi
  # start_date is not a documented REST field for issues; we send it to see if it is accepted.
  local iid; iid=$(post "projects/${PID_[$p]}/issues" --data-urlencode "title=$title" \
    -d "assignee_ids[]=${UID_[$a]}" -d "milestone_id=$MID" -d "due_date=$due" -d "start_date=$start" \
    --data-urlencode "labels=$labels" | jq .iid)
  post "projects/${PID_[$p]}/issues/$iid/time_estimate" -d "duration=$est" >/dev/null
  [ "$spent" != 0 ] && post "projects/${PID_[$p]}/issues/$iid/add_spent_time" -d "duration=$spent" >/dev/null
  echo "  $p#$iid $title"
}

echo "== issues"
issue core alex "Spike: webhooks"                   2026-11-19 2026-11-11 2d 1d "status::Review"
issue core alex "Developer onboarding guide"        2026-11-25 2026-11-19 2d 1d "status::Review"
issue core alex "Alerts via webhooks"               ""         ""         4d 0  "status::In Progress"
issue core alex "Spike: outbound integrations"      ""         ""         3d 0  "status::New"
issue core sam  "Load-test harness"                 2026-11-18 2026-11-12 3d 3d "status::New"
issue core sam  "Spike: single-node load ceiling"   2026-11-19 2026-11-17 2d 2d "status::New"
issue infra alex "Enable webhooks in staging"       2026-11-19 2026-11-13 2d 1d "status::Review"
issue app  sam  "Clustering prototype"              2026-12-04 2026-11-17 8d 0  "status::New"

echo "== label history on core 'Load-test harness' (New -> In Progress -> Review)"
CORE=${PID_[core]}
IID=$(get "projects/$CORE/issues?search=Load-test%20harness&in=title" | jq '.[0].iid')
put "projects/$CORE/issues/$IID" --data-urlencode "add_labels=status::In Progress" >/dev/null
sleep 1
put "projects/$CORE/issues/$IID" --data-urlencode "add_labels=status::Review" >/dev/null

echo "== closed issue for planned-vs-delivered"
DIID=$(get "projects/$CORE/issues?search=Spike:%20webhooks&in=title" | jq '.[0].iid')
put "projects/$CORE/issues/$DIID" -d "state_event=close" >/dev/null


echo "== merge request (standups can pick and mention it, #112)"
# Each step stops the script with a message rather than carrying on with "null".
die() { echo "seed: $*" >&2; exit 1; }
# A repository first: the sample projects start empty.
BRANCHES=$(get "projects/$CORE/repository/branches" | jq -e 'if type == "array" then length else error end') ||
  die "couldn't list core's branches"
if [ "$BRANCHES" = 0 ]; then
  post "projects/$CORE/repository/commits" -H "Content-Type: application/json" -d '{
    "branch": "main", "commit_message": "Start the core project",
    "actions": [{"action": "create", "file_path": "README.md", "content": "# core\n"}]}' |
    jq -e '.id' >/dev/null || die "couldn't make core's first commit"
fi
MAIN=$(get "projects/$CORE" | jq -er '.default_branch // empty') || die "core has no default branch"
# Any state: a merged MR is done, a closed one is reopened, only a missing one is made.
read -r MR MR_STATE < <(get "projects/$CORE/merge_requests?state=all&source_branch=retry-timeouts" |
  jq -r '(map(select(.state == "opened")) + map(select(.state == "merged")) + .)[0] // {} | "\(.iid // "") \(.state // "")"')
case "$MR_STATE" in
  opened) put "projects/$CORE/merge_requests/$MR" -d "assignee_id=${UID_[sam]}" >/dev/null ;;
  merged) echo "  my-team/core!$MR was merged; leaving it" ;;
  closed)
    put "projects/$CORE/merge_requests/$MR" -d "state_event=reopen" -d "assignee_id=${UID_[sam]}" |
      jq -e '.state == "opened"' >/dev/null || die "couldn't reopen my-team/core!$MR"
    ;;
  *)
    if [ -z "$(get "projects/$CORE/repository/branches/retry-timeouts" | jq -r '.name // empty')" ]; then
      post "projects/$CORE/repository/commits" -H "Content-Type: application/json" -d "{
        \"branch\": \"retry-timeouts\", \"start_branch\": \"$MAIN\",
        \"commit_message\": \"Retry the parser on timeouts\",
        \"actions\": [{\"action\": \"create\", \"file_path\": \"RETRY.md\", \"content\": \"Retry on timeouts, three times.\\n\"}]}" |
        jq -e '.id' >/dev/null || die "couldn't create the retry-timeouts branch"
    fi
    MR=$(post "projects/$CORE/merge_requests" -d "source_branch=retry-timeouts" -d "target_branch=$MAIN" \
         --data-urlencode "title=Retry the parser on timeouts" -d "assignee_id=${UID_[sam]}" | jq -e '.iid') ||
      die "couldn't open the merge request"
    ;;
esac
[ "$MR_STATE" = merged ] || echo "  my-team/core!$MR, open, assigned to Sam"

echo "done: group=$GID milestone=$MID core=$CORE"
