# What GitLab's API gives OpenRituals (Free first)

Findings from spikes #3 (dates, time, status) and #4 (version and edition), run on
2026-11-29 against three throwaway instances seeded with the sample team:

| Instance                                                  | Image                          | Port |
| --------------------------------------------------------- | ------------------------------ | ---- |
| CE 19.6.2 (latest)                                        | `gitlab/gitlab-ce:latest`      | 8929 |
| CE 18.5.4 (an older install)                              | `gitlab/gitlab-ce:18.5.4-ce.0` | 8930 |
| EE 19.6.2 without a licence (= Free tier on the EE image) | `gitlab/gitlab-ee:latest`      | 8931 |

Raw output: [`scripts/gitlab-probe/results-*.txt`](https://github.com/NotYuSheng/openrituals/tree/main/scripts/gitlab-probe).
Reproduce: start [`dev/gitlab`](https://github.com/NotYuSheng/openrituals/blob/main/dev/gitlab/docker-compose.yml), then run
`dev/gitlab/seed.sh` and `probe.sh` (see [`scripts/gitlab-probe/README.md`](https://github.com/NotYuSheng/openrituals/blob/main/scripts/gitlab-probe/README.md)).

## Summary

| Need                                             | CE 18.5       | CE 19.6          | EE 19.6, no licence | OpenRituals approach                                                                                                    |
| ------------------------------------------------ | ------------- | ---------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Issue **start date**                             | GraphQL only  | REST and GraphQL | REST and GraphQL    | Read and write through GraphQL work items                                                                               |
| Due date                                         | Yes           | Yes              | Yes                 | GraphQL work items                                                                                                      |
| Time estimate / spent                            | Yes (seconds) | Yes              | Yes                 | GraphQL `TimeTracking` widget                                                                                           |
| Status history                                   | Label events  | Label events     | Label events        | REST `resource_label_events`                                                                                            |
| Whole sprint in one call                         | Yes           | Yes              | Yes                 | [`sprint-query.graphql`](https://github.com/NotYuSheng/openrituals/blob/main/scripts/gitlab-probe/sprint-query.graphql) |
| Scoped labels exclusive                          | No            | No               | No                  | OpenRituals enforces one status                                                                                         |
| `plan` in `/version`                             | **Missing**   | `free`           | `free`              | Use it when present, probe otherwise                                                                                    |
| Weight, health status, iteration, epic on issues | Absent        | Absent           | Absent              | Paid adapters only                                                                                                      |

## Dates

- **CE 18.5:** the REST issue has **no `start_date` field**, and `start_date` sent on create
  is silently ignored. The GraphQL work item has a `START_AND_DUE_DATE` widget, and
  `workItemUpdate(startAndDueDateWidget: {startDate, dueDate})` sets it. A start date set
  through GraphQL still **does not appear in REST** on 18.5.
- **19.6 (CE and EE):** REST issues have `start_date` (settable on create), and GraphQL
  shows the same value.
- `WorkItemWidgetStartAndDueDate.isFixed` exists on EE only; asking for it on CE fails
  the whole query. Only request `startDate` and `dueDate`.
- Introspecting `__type(name: "WorkItemWidgetStartAndDueDate")` returned `null` on 19.6
  even though the fragment works, so **don't detect features by introspection**; send
  the real query and handle errors.

**Decision:** read and write dates through GraphQL work items on every version. Fallback
when `startDate` is empty: the first time the ticket got the "in progress" status label
(from label events), shown as an estimated start.

## Time tracking

- Values are in **seconds**. GitLab's default units are **1d = 8h** and **1w = 5d**: an
  estimate of `3d` is stored as 86 400 s (24 h), not 259 200 s.
- OpenRituals converts seconds to working days with a configurable hours-per-day
  (default 8) so capacity maths matches what people typed in GitLab.

## Status labels and history

- `GET /projects/:id/issues/:iid/resource_label_events` returns every add/remove with a
  timestamp and user: enough for "when did this go in progress / to review".
- On all three instances, adding `status::In Progress` then `status::Review` left **all
  three** `status::` labels on the issue. Scoped-label exclusivity is a paid feature, and it
  is also off on the EE image without a licence.
- **Decision:** a status mapping in Settings; when a ticket has several status labels, use
  the most recently added one (from label events) and flag the conflict.

## Fetching a sprint

- GraphQL `group.workItems(milestoneTitle:, includeDescendants: true)` returns every
  ticket in the milestone across the group's projects with dates, assignees, labels,
  milestone and time tracking in one request. Identical result on all three instances.
- REST alternative: `GET /groups/:id/issues?milestone=<title>&state=all` (total in the
  `X-Total` header). REST lacks the start date on 18.5.
- `GET /groups/:id/milestones/:id/issues` omits `references`; don't use it for display.
- No `RateLimit-*` headers were returned by default; the sync worker should still back off
  on HTTP 429 and respect `Retry-After`.

## Review requests (#516)

Checked on CE 19.6 (Free):

- `GET /groups/:id/merge_requests?state=opened&scope=all&reviewer_id=<id>` lists the group's
  open merge requests with that person as a reviewer (`reviewer_username` works too).
- `GET /projects/:id/merge_requests/:iid/reviewers` gives each reviewer's `state`
  (`unreviewed`, `review_started`, `reviewed`, `requested_changes`, `approved`, `unapproved`)
  and `created_at`, when their review was asked for. Asking again sets `unreviewed`.

## Planning: backlog and writes (#26)

Checked on CE 19.6 with a Maintainer's token:

- `group.workItems(state: opened, includeDescendants: true, milestoneWildcardId: NONE)`
  lists open tickets with no milestone (the backlog) across the group's projects.
- `group.workItems(state: opened, assigneeUsernames: [$username], includeDescendants: true)`
  lists someone's open tickets in any milestone or none, and `updatedAt` says when each last
  changed (#273; checked on CE 18.5).
- One `workItemUpdate(input: { id, milestoneWidget: { milestoneId }, assigneesWidget:
{ assigneeIds }, startAndDueDateWidget: { startDate, dueDate } })` sets the milestone,
  assignees and both dates together; `null` / `[]` clears them. Assignee IDs are user global
  IDs (`gid://gitlab/User/<id>`), so the numeric IDs from group members are enough.
- Writes need the `api` scope; `read_api` tokens get an error from the mutation.
- `workItemUpdate(input: { id, stateEvent: CLOSE })` closes a ticket (`REOPEN` reopens it).
- A milestone's description is set with REST `PUT /groups/:group/milestones/:id`, where `:id`
  is the number in its global ID (`gid://gitlab/Milestone/1` → `1`) and `:group` comes from
  its `webPath` (`/groups/my-team/-/milestones/1`). Project milestones use
  `/projects/:project/milestones/:id` the same way.

## Edition and version (#4)

What we saw, with an ordinary developer's `read_api` token as well as an admin token:

| Signal                                    | CE 18.5             | CE 19.6             | EE 19.6, no licence                                  |
| ----------------------------------------- | ------------------- | ------------------- | ---------------------------------------------------- |
| `GET /api/v4/version` → `version`         | `18.5.4`            | `19.6.2`            | `19.6.2-ee`                                          |
| → `enterprise`                            | `false`             | `false`             | `true`                                               |
| → `plan`                                  | (missing)           | `free`              | `free`                                               |
| GraphQL `metadata { version enterprise }` | same                | same                | same                                                 |
| `GET /license` (admin)                    | 404                 | 404                 | 200, `null` (no licence)                             |
| GraphQL `group.iterations`                | field doesn't exist | field doesn't exist | error: "does not exist or you don't have permission" |
| GraphQL `group.epics`                     | field doesn't exist | field doesn't exist | **no error, empty list**                             |

`/version` needs a token (401 without one); `read_api` is enough.

**Detection algorithm**

1. `GET /api/v4/version` with the person's token. Record `version`.
2. `enterprise == false` → **Free**. Done.
3. `plan` present → use it (`free`, `premium`, `ultimate`).
4. `plan` missing (older EE) → probe each paid feature we use, one by one, with a real
   query, e.g. `group.iterations(first: 1)`. A permission/"does not exist" error means
   unavailable. Don't trust `epics`: on the EE image without a licence it answers with an
   empty list and no error.
5. Anything fails or is unclear → **assume Free**. Free behaviour must always work.
6. Re-run on start-up, daily, and from Settings → "Detect again".

Adapters are switched on per feature (iterations, epics, blocking links, health status,
weight), not only by plan name, so partial or unusual setups still work.

**Not verified:** a licensed Premium or Ultimate instance (no licence available for the
spike). Confirm `plan: "premium"` / `"ultimate"` and the feature probes before building the
M5 adapters.

## Gotchas found while setting up

- GitLab rejects common passwords on user creation ("must not contain commonly used
  combinations"); the seed script generates random ones.
- `/-/readiness` returns 404 to clients outside GitLab's monitoring allowlist, so don't use
  it as a readiness check from the host; poll `/users/sign_in` instead.
- With Omnibus, `external_url` with a port makes nginx listen on that port inside the
  container, so the published port must match it.
