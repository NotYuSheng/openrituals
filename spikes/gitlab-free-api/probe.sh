#!/usr/bin/env bash
# Probe what a GitLab instance's API exposes for OpenRituals' needs (#3, #4).
# Prints a plain-text report. Run after seed.sh.
# Usage: spikes/gitlab-free-api/probe.sh > spikes/gitlab-free-api/results-<edition>.txt
set -uo pipefail

GL=${GL:-http://127.0.0.1:8929}
TOKEN=${TOKEN:-glpat-openrituals-dev-spike-0001}
API="$GL/api/v4"
h=(-sS -H "PRIVATE-TOKEN: $TOKEN")
get() { curl "${h[@]}" "$API/$1"; }
gql() { curl "${h[@]}" -H "Content-Type: application/json" "$GL/api/graphql" -d "$(jq -n --arg q "$1" '{query:$q}')"; }
section() { printf '\n### %s\n' "$1"; }

CORE=$(get "projects/my-team%2Fcore" | jq .id)
GID=$(get "groups/my-team" | jq .id)
MID=$(get "groups/$GID/milestones?title=Sprint%202" | jq '.[0].id')
HARNESS=$(get "projects/$CORE/issues?search=Load-test%20harness&in=title" | jq '.[0].iid')

section "Edition and version (REST /metadata, /version)"
get metadata | jq -c '{version, revision, enterprise, kas: .kas.enabled}'
get version | jq -c .

section "Edition (GraphQL metadata)"
gql '{ metadata { version revision enterprise } }' | jq -c .

section "Licence endpoint (admin only; EE only)"
curl "${h[@]}" -o /dev/null -w 'GET /license -> HTTP %{http_code}\n' "$API/license"
get license | jq -c 'if type=="object" then {plan, expired, message} else . end' 2>/dev/null

section "Paid-feature probes (GraphQL)"
gql '{ group(fullPath:"my-team") { iterations(first:1) { nodes { id } } } }' | jq -c '{data, errors: [.errors[]?.message]}'
gql '{ group(fullPath:"my-team") { epics(first:1) { nodes { id } } } }' | jq -c '{data, errors: [.errors[]?.message]}'
gql '{ group(fullPath:"my-team") { iterationCadences(first:1) { nodes { id } } } }' | jq -c '{data, errors: [.errors[]?.message]}'

section "REST issue: which planning fields exist"
get "projects/$CORE/issues/$HARNESS" | jq -c '{
  has_start_date: has("start_date"), start_date,
  due_date, milestone: .milestone.title, assignees: [.assignees[].username], labels,
  has_weight: has("weight"), weight, has_health_status: has("health_status"), health_status,
  has_iteration: has("iteration"), has_epic: has("epic"),
  time_stats, task_completion_status }'

section "REST time stats"
get "projects/$CORE/issues/$HARNESS/time_stats" | jq -c .

section "REST resource label events (status history)"
get "projects/$CORE/issues/$HARNESS/resource_label_events" | jq -c '.[] | {created_at, action, label: .label.name, user: .user.username}'

section "Scoped label exclusivity (labels left on the issue after adding In Progress then Review)"
get "projects/$CORE/issues/$HARNESS" | jq -c '.labels'

section "Group milestone issues (REST)"
get "groups/$GID/milestones/$MID/issues?per_page=100" | jq -c '[.[] | {ref: .references.full, state, due_date, assignee: .assignee.username}]'

section "Group issues filtered by milestone (REST, one call)"
curl "${h[@]}" -D - -o /tmp/or-issues.json "$API/groups/$GID/issues?milestone=Sprint%202&state=all&per_page=100" \
  | grep -iE '^(x-total|ratelimit-limit|ratelimit-remaining):' | tr -d '\r'
jq 'length' /tmp/or-issues.json

section "GraphQL: does WorkItemWidgetStartAndDueDate exist?"
gql '{ __type(name:"WorkItemWidgetStartAndDueDate") { name fields { name } } }' | jq -c '{type: .data.__type, errors: [.errors[]?.message]}'

section "GraphQL: work item dates for the harness issue"
gql "{ namespace(fullPath:\"my-team/core\") { workItem(iid:\"$HARNESS\") { iid title widgets { type ... on WorkItemWidgetStartAndDueDate { startDate dueDate } } } } }" \
  | jq -c '{item: (.data.namespace.workItem // {} | {iid, title, dates: [.widgets[]? | select(.type=="START_AND_DUE_DATE")]}), errors: [.errors[]?.message]}'

section "GraphQL: set a start date via workItemUpdate"
WI=$(gql "{ namespace(fullPath:\"my-team/core\") { workItem(iid:\"$HARNESS\") { id } } }" | jq -r '.data.namespace.workItem.id')
gql "mutation { workItemUpdate(input:{ id:\"$WI\", startAndDueDateWidget:{ startDate:\"2026-11-12\", dueDate:\"2026-11-18\" } }) { workItem { widgets { type ... on WorkItemWidgetStartAndDueDate { startDate dueDate } } } errors } }" \
  | jq -c '{dates: [.data.workItemUpdate.workItem.widgets[]? | select(.type=="START_AND_DUE_DATE")], errors: ((.data.workItemUpdate.errors // []) + [.errors[]?.message])}'

section "REST after GraphQL update: does start_date appear?"
get "projects/$CORE/issues/$HARNESS" | jq -c '{has_start_date: has("start_date"), start_date, due_date}'

section "GraphQL: one query for a sprint (group issues by milestone with time and labels)"
gql '{ group(fullPath:"my-team") { issues(milestoneTitle:["Sprint 2"], includeSubgroups:true, first:100) { count nodes { reference(full:true) state dueDate timeEstimate totalTimeSpent assignees { nodes { username } } labels { nodes { title } } } } } }' \
  | jq -c '{count: .data.group.issues.count, first: .data.group.issues.nodes[0], errors: [.errors[]?.message]}'

section "GraphQL: work items in a group by milestone, with start dates"
gql '{ group(fullPath:"my-team") { workItems(milestoneTitle:["Sprint 2"], includeDescendants:true, first:100) { count nodes { iid title widgets { type ... on WorkItemWidgetStartAndDueDate { startDate dueDate } } } } } }' \
  | jq -c '{count: .data.group.workItems.count, sample: [.data.group.workItems.nodes[]? | {iid, title, dates: ([.widgets[] | select(.type=="START_AND_DUE_DATE")][0])}][0:3], errors: [.errors[]?.message]}'
