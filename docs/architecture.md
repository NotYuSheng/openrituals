# Architecture (draft)

```
 browser / phone (PWA)      coding agent (MCP or HTTP)
           \                    /
            \                  /
         OpenRituals API  (OpenAPI, scoped tokens, drafts, audit)
            |          \
            |           Postgres  (standups, retro, availability, drafts, cache)
            |
         GitLab API  (as the signed-in person)
```

## Components

- **API service.** Holds the GitLab sign-in, calls GitLab on behalf of the person, caches
  GitLab data, stores ritual data, and generates the OpenAPI spec from code.
- **Web app.** The UI. Uses only the public API. Installable as a PWA. Open pages catch up
  with GitLab by themselves (#486): every 3 minutes while the tab is in view, and when you
  come back to it after a minute or more, each page reads its sprints and tickets again,
  quietly, keeping what's typed, chosen and shown (a read that fails keeps the last copy).
  The API's cache still answers (5 minutes fresh), so GitLab isn't asked more often.
- **Worker.** Background jobs (#194): the GitLab sync refresh of recently viewed sprints,
  standup reminders, deadline notices, and session and audit cleanup. Same image as the API
  (`node dist/worker.js`); each job runs in one place at a time (a Postgres advisory lock per
  job), so several workers are safe. With `BACKGROUND_JOBS=worker` the API leaves the jobs to
  it; by default (`api`) the API runs them itself, so a single container is enough. Chat
  posts and GitLab writes are carried out by the API when a draft is approved, and
  notifications are pushed as they're made.
- **MCP server.** A thin wrapper over the public API so agents get typed tools
  (`get_sprint_health`, `list_overdue`, `draft_standup_summary`, …).
- **Postgres.** Only data GitLab cannot hold. Tickets are never copied as a source of truth;
  the cache can be dropped and rebuilt.

Stack: TypeScript on Node.js (Hono + zod for the API, React + Vite for the PWA), PostgreSQL,
one Docker image per container. See [decisions/0002-stack.md](decisions/0002-stack.md).

C4 container view ([source](https://github.com/NotYuSheng/openrituals/blob/main/docs/c4-container.puml),
rendered to SVG with `scripts/render-diagrams.sh`; CI checks the two match):

![OpenRituals containers: the web app, API, worker and PostgreSQL, with GitLab](c4-container.svg)

## Navigation

The web app has three sections: **Sprint** (Roadmap `/`, Health `/health`, Calendar
`/calendar`), **Rituals** (Standup `/rituals/standup`, Planning `/rituals/planning`, Retro
`/rituals/retro`, Sprint session `/rituals`) and **Team** (Availability `/team`, Settings
`/team/settings`, Audit log `/team/audit`), plus **Today** (`/today`), the phone's home. Every link carries `?group=`;
links from before the sections (`?view=plan`, `?view=retro`, `?view=calendar`) still open the
right page.

The Roadmap's view is in its link too: `?by=` (person, project, status), `?filter=`, and the
range (#140): by default it fits the sprint, today and the tickets (up to 120 days); `?range=`
`sprint`, `2w`, `4w` or `8w` (from this Monday), or `?from=&to=` (up to 186 days, what one
availability request covers). ‹ › move the window by its length. Columns are days or weeks
(`?cols=days|weeks`); by default days up to 120, then weeks (Monday to Sunday, labelled by
their Monday). Tickets outside the window show as clipped bars or edge markers.

On screens 768 px and wider, a left sidebar (#88) lists every page under its section, so any
page is one click away. It also has the team switcher (your groups from `GET /api/v1/groups`,
or any path typed in), the Inbox (drafts from agents, #31, and notifications, #554), how long ago GitLab
was read (the cached milestones' sync time), and your name with sign-out. Phones get a slim
top bar with the page name, team and avatar; its menu button opens the same list as a
drawer. Below 768 px they keep the bottom tab bar (Today, Sprint, Rituals, Team, Inbox). A skip link comes
first in tab order.

## Data ownership

| Data                                                          | Lives in                            |
| ------------------------------------------------------------- | ----------------------------------- |
| Tickets, dates, assignees, labels, estimates, time spent, MRs | GitLab                              |
| Milestones / iterations                                       | GitLab                              |
| Standups, retro cards and votes, session notes                | OpenRituals                         |
| Working patterns, time off, holidays                          | OpenRituals                         |
| Team rules (RAG thresholds, review target, spike timebox)     | OpenRituals                         |
| Drafts, tokens, audit log                                     | OpenRituals                         |
| Attached files (#506)                                         | An S3-compatible bucket, private    |
| Retro actions                                                 | GitLab issues (created on approval) |

## Teams and permissions

A team is a GitLab group. Its people are the group's active members, including inherited
ones, as the signed-in person sees them (bots and blocked users are left out). Roles come
from GitLab: **Maintainers and Owners are leads**, everyone else is a member. Membership is
cached for a minute per person for reads.

Bots are left out by what GitLab says: its bot flag, and project, group and service-account
token users (`project_12_bot_…`). Integrations that sign in as ordinary users (SonarQube,
Renovate, a CI user) can't be told apart, so a lead lists them in Settings → Team & people
("accounts that aren't people", #132): ticked from the group's accounts (#68,
`GET /api/v1/team-settings/accounts`, leads only), each marked when its username or name looks like an
integration (a "bot" at the end, or a well-known tool such as SonarQube, Renovate or
Dependabot), or typed as usernames. They're then left out of the team everywhere
OpenRituals lists people (Availability, capacity, Health, standups, reminders); nothing changes
in GitLab. Such an account can still sign in and read its team, but isn't one of its people
(no availability or standups of its own, no reminders); names on what it wrote before, and
tickets still assigned to it, are kept. Other API replicas see a change within a minute (the
membership cache).

Availability (working pattern, time off) is stored per person **within an organisation**:
the top-level group. Someone in two teams under `my-org/` has one calendar, visible to the
members of each of those teams, notes included. Anyone can change their own; leads can
change anyone's in their group. A group created under another top-level namespace gets a
separate calendar, so a person who creates a group and adds you to it can't change what your
real teams see. Membership is re-read from GitLab before every write.

Scopes are named by GitLab group IDs, never paths, so renaming a group changes nothing and a
group created at an old path can't reach the old data. A member of only a subgroup of a
private group can't see the top-level group; until someone who can has opened that subgroup,
its availability is kept on its own, then merged into the organisation's.

Time-off **types** (#95) belong to the same organisation-wide scope: each has a name, a one-
or two-character mark for calendar cells, a colour from a fixed palette (every colour keeps
its mark at 4.5:1) and a pattern (solid, hatched, crossed, dotted, outline or dashed), so types never depend on colour
alone. A new organisation starts with Leave, Sick leave, Training and Other; organisations
from before #95 keep the six fixed kinds they had. Leads of the group that owns the scope
(the top-level group) change them in Settings or with `PUT
/api/v1/availability/time-off-types`; removing a type that time off uses needs a type to
move that time off to. When a subgroup's availability merges into its organisation, its
types come along, and one whose name the organisation already has is folded into that type.

Public holidays belong to a **group** and apply to it and every group below it, so an
organisation imports its holidays once at the top. Only leads of that group can import,
refresh or remove its calendars; a team sees its parents' calendars but changes them from
the parent. Holidays come from an `.ics` file or an https address. The API fetches addresses
itself, so it refuses private network addresses (checked as it connects, after DNS), limits
size, time and redirects, and doesn't expand repeating events (`RRULE`): holiday feeds list
each year's dates, and a partial expansion would give wrong days. Self-hosters with an
internal calendar server can set `HOLIDAY_FETCH_ALLOW_PRIVATE=true`. Holiday calendars are managed on
the Calendar page (#141), where people look for dates; Availability shows a one-line summary
with a link, since holidays count as days off in capacity. A lead can also add days by hand (#599:
`PUT /api/v1/availability/holidays/{date}`), whole or half (`off`: `all`, `am` or `pm`), kept in a
calendar of the group's own; a half day counts as half a day for everyone, a standup is still due, and
where calendars differ on a date the whole day wins. The roadmap shades and names them all.

## Capacity

`GET /api/v1/capacity` puts each person's available days in a sprint against their work:

- **Available days**: the working pattern between the milestone's start and due dates, less
  time off and public holidays. **Days left** counts from today (the caller's date, `today=`)
  or the start, whichever is later.
- **Work** comes from GitLab time tracking on the sprint's tickets: estimate, time spent, and
  remaining (estimate not yet spent, on open tickets only). A ticket with several assignees
  counts an equal share for each, since GitLab doesn't record who estimated what. Values are
  seconds; the response gives `hoursPerDay` (8, GitLab's default day) to turn them into days.
- Assignees who aren't group members are listed with their work but no days.
- **Patterns over time** (#315): a working pattern applies from a date until the next one
  (`changes` on each person; a person's first, or one set without a date, applies from the
  start). Each day counts with the pattern in effect that day, so setting a pattern for the next
  sprint leaves past sprints' numbers as they were. `PUT /api/v1/availability/patterns/{id}` takes
  an optional `from`; without it the pattern replaces the others, as before.

Where it's entered (#264): **Team availability** is for working patterns (each person's usual
week; your own, or anyone's as a lead) with a read-only grid of who's in, whose days open the
Calendar. Time off is added and changed in the **Calendar**: Add asks who it's for, the whole
team (a team event) or particular people (time off; a lead can add it for several at once, one
entry each, and anyone for themselves). With one person chosen in the Calendar's people filter,
the days they don't usually work are shaded and half days marked, and a day's details list who
isn't working and why (pattern, holiday or time off).

## Computed RAG

`GET /api/v1/health` adds what the tickets say to the capacity numbers, per person, for the
team, and per open ticket, each with its reasons:

| Rule          | Level       | When                                                                                                            |
| ------------- | ----------- | --------------------------------------------------------------------------------------------------------------- |
| `overdue`     | amber       | At least `amberOverdueTickets` open tickets are past their due date                                             |
| `overloaded`  | amber / red | Remaining work is over `amberLoad` / `redLoad` times the days left                                              |
| `unfit`       | red         | A ticket's remaining estimate can't fit in its assignee's days before it's due (time off and holidays counted)  |
| `blocked`     | red         | A ticket has one of `blockedLabels`                                                                             |
| `waiting`     | amber       | A ticket labelled Waiting has had no change in GitLab for `amberWaitingDays` (5; 0 for never)                   |
| `unestimated` | amber       | An open ticket has no time estimate `amberUnestimatedHours` after it was created (4; 0 at once, null for never) |

Green means none apply. A waiting ticket (#273: the next step is with someone outside the team)
is never overdue or unfit, since its dates wait on someone else; it only asks for a follow-up
once it goes quiet. An unestimated ticket (#532) counts as no work, so Health would otherwise
look better than it is; the grace from its creation in GitLab (`createdAt`) leaves time to
estimate tickets made at planning (a ticket read before creation times were kept waits for the next read), and the assignee sees the list as a to-do on Today. Overdue tickets aren't also called unfit, and a shared ticket counts as
unfit only for the assignee who can't fit their share. Thresholds are per team
(`GET`/`PATCH /api/v1/team-settings`, leads only; a change names only the fields it changes), stored by GitLab group ID.

**What the due date means** (#533, `planning.dueDateMeans`): `plan` (the default), when a ticket
should be finished; or `finished`, the day it was, set once it's done. With `finished` no due date
is ever read as a plan: nothing is overdue or past due, work is fitted into the sprint, and the
calendar shows no due dates. An open ticket needs only a start date, and only once it's being worked
on (an in-progress, review, waiting or done label, or time logged). The Roadmap and its Mermaid copy draw it
from its start to today, and a closed one from its start to its due date, else the day it was
closed. Open tickets not started yet are listed below the chart. Planning shows no due date and
leaves GitLab's as it is. A retro action's due date is still a deadline, also on the issue it's filed as.

**Ticket stages and their checks** (`packages/shared/src/stage.ts`). The Roadmap tags each ticket with
where it is in the team's workflow: Draft (`planning.unsortedLabels`), Backlog (`backlogLabel`), Ready,
To Do (`todoLabels`), In progress, Review and Done (`statusLabels`), or Closed (`closedLabels`, not needed
any more), with Blocked and Waiting beside it. `stageAdvice` says what doesn't fit and what to do: a Draft
or Backlog ticket in a sprint, one being worked on in no sprint or with nobody assigned, two stages at
once, a closed ticket still labelled as open work, or Done with boxes not ticked (GitLab's own count; ones
marked `[~]` aren't in it). `GET /api/v1/ticket-checks` gives the same for agents, with open tickets in no
sprint. It's advice: nothing is written. `checkStatuses` turns it off, and
`backlogUnassigned` is whether a backlog ticket should have nobody assigned. Epics (the type, or an
`uncheckedLabels` label) are only checked for somebody assigned while in progress (`epicsAssigned`).
A ticket closed with the Closed status and no comment is listed with who closed it
(`closedNeedsComment`): the sprint's, and those in no sprint closed since it started. That's up to two
REST reads, skipping issues GitLab says were moved or are duplicates; if one fails, the other checks
still answer.

**Status labels.** Ticket status (in progress, review, blocked, waiting, done) comes from labels the team
maps in its settings (`statusLabels`; defaults cover `status::…`, `workflow::…` and plain
words). GitLab Free has no scoped labels, so a ticket can carry two status labels; Health
flags it (`status_conflict`, amber) with the fix "keep one status label", and shows the most
urgent (blocked, then waiting, review, in progress, done). Teams from before #273 get Waiting's
default labels less any they had already given another status. The roadmap and the
`blocked` rule use the same mapping. On Premium, scoped labels make such conflicts impossible;
telling editions apart is still open (#4), so nothing switches on Premium behaviour yet.

The Health page (`/health`) shows this per person next to what they **reported**
(`PUT /api/v1/health/report`, your own only, per sprint), with bars of work left against days
left, a strip of the days they have left, a "needs attention" table with a suggested fix per
ticket, and a plain-text summary to copy into a standup thread. With the health assistance
switch on, an amber or red person's card can ask the model what to do (#384,
`POST /api/v1/assist/health`, leads or the person themselves; see [LLM](llm.md)).

## Calendar

`GET /api/v1/calendar` lists sprint dates, rituals, team events, open tickets' starts and due
dates, time off and holidays for up to 62 days. With `?spans=true` (the Calendar page), an open ticket
with both dates is one `ticket` event from start to due; feeds keep separate starts and dues.
The page draws each week as a grid with events as bars across their days (#136), packed into
rows so none overlap (sprints first, then longer ones), wrapping across weeks with a "goes on"
mark; three rows show, and "+N more" opens the day. Sprints, tickets, time off, events and
holidays can each be hidden (remembered in this browser). Phones get an agenda: each item once,
with its dates.

Rituals (#361) are `ritual` events, one day each, saying which ritual (`retro`, `session` or
`refinement`) and which sprint: they follow the team's cadence settings as the Next line on
Today does (every N sprints, on the chosen day, skipping holidays; a session a lead scheduled
on its day, with a same-day retro moving along). The page sends its `today` and `timeZone`, as
Today does; a feed goes by the team's time zone. Retros and sessions that were held always
show, a session on the day it was first started (`first_started_at`, kept when the timer
stops); the cadence adds the planned ones from today, counting from the last one held however
long ago, and a session scheduled far from its sprint still shows. Refinement meetings show
from today on, and only when the team set a day for them: nothing records which
past ones took place. Rituals are the team's, so they stay when one person is picked, and
they're in personal feeds too, linked to their page in the app when `PUBLIC_URL` is set. On the
Calendar page they link to that page, open on their sprint (or on the sprint's retro once it
is open), and can be hidden as Rituals. If they can't be worked out, the rest of the Calendar
still shows.

Team events (#111) are a team's own dates: a release, a demo, an offsite. They're stored per
team by GitLab group ID (`/api/v1/calendar/events`), up to 31 days long. Any member adds one;
its author or a Maintainer or Owner changes or removes it. Everyone in the team sees them,
also in a personal feed; their notes stay in the app.

An event is for the whole of each day, the morning or the afternoon (#601). A lead, signed in
to the website, can also say nobody works during it. `store.holidays` then gives each of its
days as a holiday of that team (`calendarId` is `event:` and its ID), so everything that counts
holidays counts it; the Calendar leaves those out and shows the event. Only leads change or
remove such an event.

Calendar apps subscribe to private `.ics` feeds (`POST /api/v1/calendar/feeds`: your own
events, or the team's). The address carries a random token, shown once; only its hash is
stored, and the owner can revoke it. Calendar apps send no cookie, so a feed reads GitLab as
its owner through their most recent sign-in, re-checks membership by group ID (renames keep
working), and stops (410) when they leave the group or have no sign-in left. Feeds cover a
month back and six months ahead, and never include time-off or event notes.

## Standups

The Today page (`/today`) is the standup: pick the tickets you touched; done, next and
blockers; and "will your due dates hold?", with the rules engine's answer suggested. One per
person, team and day (`PUT /api/v1/standups/mine`), and its answer becomes your reported RAG
for the sprint in Health. Days someone doesn't work (time off, holidays, their pattern, all
from Availability) are marked off, never missed; on those days the form says so but still
takes a post from anyone working anyway (#92). Older posts marked "not working" still show. `GET /api/v1/standups`
gives the team's updates and a posted / missed / off record for the team's last five working
days.

`GET /api/v1/standups/history` (#321) covers a whole sprint (`milestone`) or dates (`from`, `to`,
up to 186 days): per person, the days they were expected (their standup days they were working,
each with that day's pattern, time off and holidays), posted, posted late, missed (which days),
not working, and their RAG counts. Days after today don't count and today is never missed.
Days before the team's first standup in OpenRituals (`countedFrom`) aren't counted
(`countBeforeFirst=true` counts them), so a team that starts mid-sprint isn't marked as missing
the days before; from then on everyone counts, including someone who has never posted. With
`entries=true` it returns the standups and their replies and reactions too: the
`standup_history` agent tool reads it to give advice on a sprint. Health shows it as
**Standups this sprint**.

**Team conversation** (#323). Messages to the whole team, outside anyone's standup, per sprint,
on their own page, Sprint → Team conversation (`/conversation`, #557), and in a pop-up from a
round button at the bottom right of every other page, which counts others' messages since you
last read the current sprint's (checked every 30 seconds while the tab is shown, and when it comes back), shown on the sidebar's item too; a message from someone else that arrives meanwhile is announced in a notice (who, how it starts, Open; #559). A
half-written message is kept while the app is open. The box to write in is there whichever sprint is
shown (#627): a new message goes to the current one, which is then shown. Links to a message (`?message=`) open the
page; old ones to Today or Standup are sent there:
`GET /api/v1/team-conversation` (`milestone` for one sprint), `POST …/messages` (Markdown up to
10000 characters, `replyTo` to answer; threads have one level, so an answer to an answer is in the first's thread,
and `quotes` says exactly which it answers),
`PATCH` and `DELETE …/messages/{id}` (yours; a lead can delete any, and answers stay), and
`PUT …/messages/{id}/reactions` (the team's reaction emoji). @mentions get a `team_mention`
notification and the author of the message answered a `team_reply`, each linking to the
message (`message` on the notification). The sprint's standup history with `entries=true`
includes the conversation, the agent tools `team_conversation` and `post_team_message` read and
write it, and the import takes `messages` (with keys, answers and reactions; back-dated, telling
nobody).

**The conversation's panel** (#538). `GET /api/v1/team-conversation` gives whole threads, newest last:
`limit` how many, `before` (a page's `start`) the ones before it, `from` to read again all that's
loaded, `message` to reach back to a linked one in its own sprint. Without any, it gives everything.
`by=message` counts single messages instead, in the order written, with what they answer from further
back in `quoted` (#623): the panel reads it so. Reply there is written in the box at the bottom, and an
answer shows what it quotes, which goes to it.
The page scrolls in a panel of its own that keeps the reader's place as messages arrive
(`useMessageScroll`). Up to where you've read is kept in the browser only.

**Pinned messages** (#520): `PUT` and `DELETE …/messages/{id}/pin` pin a message or answer for
the whole team, or unpin it. Who may is the team setting `standup.pinning` (`everyone`, the
default, or `leads`); the conversation says whether you may (`canPin`). Pins carry across sprints:
the conversation lists the team's `pinned` messages, newest pin first, whatever the sprint asked
for, and each message carries `pinned` (by whom, when). At most 25 per team; deleting a message
removes its pin. The agent tools `pin_team_message` and `unpin_team_message` do the same.

**Importing standups** (#322). A team moving to OpenRituals can bring its standups along:
`POST /api/v1/standups/import` (Maintainers and Owners) takes each standup for one of the team's
people on its own day and time (`postedAt`, for lateness), with its text, RAG, sprint, and
optionally replies and reactions. Nothing is notified, pushed, posted to chat or commented on
tickets. A standup already there for that person and day is left alone (or replaced, with
`"existing": "replace"`), and its imported replies and reactions are added either way; give
replies a `key` (and `replyTo`, `on` refer to keys) so importing again adds nothing twice.
`"dryRun": true` reports exactly what would happen (checked against what's there) and changes
nothing. Each request (up to 500 standups) is all or nothing, so a failure leaves nothing half
done; replies without a `key` still get an ID from where they are and what they say, so
importing again adds nothing twice. Imported text follows the rules a post does (a RAG on a
working day, one emoji per reaction, replies up to 5000 characters); replies and reactions by
someone not in the team are left out (`left`). The import is in the audit log.

```json
{
  "standups": [
    {
      "person": "sam",
      "date": "2026-11-16",
      "postedAt": "2026-11-16T09:55:00+08:00",
      "milestone": "gid://gitlab/Milestone/4",
      "done": "Set up the load test",
      "next": "Run the compatibility checks",
      "blockers": "",
      "rag": "green",
      "replies": [
        {
          "key": "c1",
          "author": "jordan",
          "text": "Share the findings when ready?"
        },
        { "key": "c2", "author": "sam", "text": "Will do", "replyTo": "c1" }
      ],
      "reactions": [{ "author": "jordan", "emoji": "👍" }]
    }
  ],
  "dryRun": true
}
```

Each post can also, if the person ticks it, go to the team's chat (a Slack-compatible
incoming webhook that only leads can see or set, posted through the same private-address
guard as calendar fetches; or, when a lead has set one, a Slack app (#543) whose bot token is
sealed at rest and never returned, posting with `chat.postMessage`; see `team/chat.ts`) and
become a comment on the picked tickets. Comments need the
`api` scope (`GITLAB_SCOPES`); without it the option is off. These are the person's own,
explicit actions from the browser; writes by agent tokens will go through drafts (#31).

References in standup text (#112): `#12`, `!34`, `core#12` and `my-team/core!34` link to GitLab
in the app and in chat posts (`<url|ref>`). They resolve against the group's projects (the same
list for everyone, so a post links alike for every viewer and in chat): a short `core#12` means
the group's own `core` first, else a unique project of that name; a full path links if known or
under the group, never with `.`/`..` segments; a bare `#12` only when the poster's picked
tickets share one project. Code spans, fenced blocks and URLs are left as written. Typing `#` or
`!` in a standup field suggests the sprint's issues or the person's merge requests (an ARIA
combobox: arrows choose and Enter picks, otherwise Enter is a new line). Merge requests can be
picked like tickets (`GET /api/v1/standups/references`: open ones they wrote or are assigned,
ones merged in the last three days, and the group's projects), and a standup can be posted as a
comment on them too.

In the app, each reference shows its title next to its number, as GitHub does (#221):
`core#12` then a small label "Fix the parser retries", with "closed" or "merged" when it is.
Titles are read from GitLab as the reader (`GET /api/v1/refs/titles?refs=`, up to 50 full
references at once, one GitLab request per project and kind), so nobody sees a title they
couldn't see in GitLab; one GitLab doesn't know, or the reader can't see, stays a plain number.
The API keeps each person's answers for a minute and asks GitLab at most four at a time; what
GitLab couldn't answer just then (an error, a rate limit) comes back as `unresolved`, not as
"none", and an expired sign-in is a 401. The page gathers every reference it shows into one
request, keeps confirmed titles for ten minutes, and once a minute asks again for references
still on screen that were unanswered or have gone stale. Long titles are cut short, in full on hover and to screen readers.
Titles are shown, never stored: the text stays as written, and chat posts and ticket comments
keep plain references.

An update needs **Done** and **Doing next** on a working day (#157); Blockers (What would help,
when amber or red) is optional. A team can turn the requirement off (Settings →
Standups); "not working" is exempt.

### Asking for help

Amber and red mean someone could use support (#134). When they pick one, the third field
becomes "What would help", with the team's prompt (Settings → Standups; editable, with
defaults asking what's at risk, what would help, from whom and by when), and the tickets behind
the suggested colour as quick picks. `@username` of a team member links to them (in the app and
in chat posts). Someone mentioned in an amber or red standup from the last two record days sees
it at the top of their Today. The team's list puts red, then amber, first, and the chat post
puts what would help right under its first line. A team can require red standups to say what
would help before they're posted (off by default).

### Replies, help and seen

Teammates respond to each other's updates in Team today (#146): a reply (a short thread, with
the same links and @mentions), **I'll help** on an amber or red update (shown to the asker and
the team as "Helping: …"; once per person, and can be taken back) and **Seen**, a read receipt
(#171). The team chooses read receipts in Settings → Standups: **automatic** (the default:
opening someone's update on its page, or having it on screen in Team today for two seconds,
records that you saw it), **manual** (a Mark as seen button) or **off** (none are recorded or
shown, and the API refuses new ones). Your own updates and days off are never marked seen. As
in email, the action says what it will do: **Mark as seen** or **Mark as unseen** (#193), and
"Seen by" says when each person saw it ("Jordan at 14:40", with the day when it wasn't the
update's own). Anyone in the team can
**react** with an emoji to an update or to a reply on it (#172): once per emoji per person,
clicked again to take back, each showing who reacted. The add button offers the team's quick
set (Settings → Standups, default 👍 🎉 👀 🙏 ❤️ 😄; any single emoji is accepted from the
API); an empty set turns reactions off. Accounts the team lists as not people can't react.
Deleting a reply removes its reactions.

A reply can answer a particular comment (#206): **Reply** on a comment starts one, and the box
shows what it answers until it's sent or cancelled. The reply (`replyTo` on
`POST /api/v1/standups/responses`: another reply on the same update) shows a compact quote
above its text, the author and the first line of what it answers; activating the quote moves
to that comment (showing earlier ones if needed) and focuses it. If the comment is deleted,
the reply stays and its quote says so. Both the update's page and Team today's reading pane
show it.

Team today is a roster and a reading pane (#199): the team grouped by what's needed (asking
for help, posted, not posted yet with Late past the deadline, and those off on one line), each
row with a one-line summary, its level or Late, and New; picking someone shows their update and
its whole conversation beside the roster (as on the update's page, and counting as opening it).
The first person asking for help is picked to start, and the choice is kept in the address
(`?who=`). On a phone the roster shows alone and each person opens their update's page. What's new to you is marked **New** (or **Edited**): someone else's update or reply
posted or changed since you last opened that update's page, or all of it if you never have. It
stays marked however long it's on screen, until you open the page (`POST
/api/v1/standups/views`, recorded per person and update; the feed returns yours as `views`).
Each card's record row names its days, and the legend above the cards says what the squares
mean (posted, missed, no update expected, not posted yet): it's the standup record, not time
off.

A team can set a **standup deadline** (#183): Settings → Standups → Post by, a time in
the team's time zone (none by default). After it, Team today shows anyone due to post who
hasn't (a standup day they work) as **Late**, and an update posted after it says "late"; the
feed returns this per person and day. A team can turn the second off (#261, "Mark updates
posted after the deadline as late"): then once someone posts they aren't flagged, though until
they do they're still late. The choice applies to how every day is shown, past ones included.
Either way Today tells you, above the form, once your own update is
past the deadline (within a minute, not only on load). The **usual standup time** is
different: when the team stands up (a meeting's time), shown on Today; it never makes anyone
late. At the deadline, a job on the API (every minute, each
team once a day, claimed so replicas don't repeat it) tells each person who hasn't posted, and,
if the team asks, its leads who is late. Because that runs when nobody may be signed in, each
team's people are kept as last seen (refreshed when someone loads the team, at most every ten
minutes).

A lead can also set a **chat reminder** time (#93, `standup.chatReminderAt`, team time zone). At
that time, the same kind of job posts one message to the team's chat webhook naming who works
that day and hasn't posted: "Standup: still waiting on Alex and Sam (due by 09:30)." People away
(time off, holidays, not their standup day) are never named, and nothing is sent when nobody is
missing. It needs the team's time zone. A new time starts today if it hasn't passed yet, else
tomorrow (`chatReminderFrom`), so setting one doesn't post at once; the job sends within half an
hour of the time, on the same day. Once a team a day, claimed in `standup_chat_reminder_runs`; a
failed post isn't repeated, since it may have reached the chat. A lead setting the time is the
team's say-so for this one system message a day, so it isn't a draft (the drafts rule is about
agents and people's own writes). It needs neither https nor anyone's browser.

**Today** is a list to clear (#189): a card only for what needs you now (your standup when
it's due and not posted, asks for help that mention you and you haven't answered or opened,
unread notifications, drafts waiting for your approval, and your overdue tickets in the
sprint), each gone once it's done. **Waiting on others** (#273, `GET /api/v1/waiting`) lists
your open tickets labelled Waiting, in a sprint or not, with how long since each changed in
GitLab; it counts as something to do only once one needs a follow-up, and those tickets are
never listed as overdue. **To review** (#516, `GET /api/v1/reviews/mine`) lists the open
merge requests in the team's group where you're a reviewer: those waiting on you (not reviewed
yet, started, or an approval taken back) count as things to do, longest asked first, with the
author and whether threads are unresolved or there are conflicts; those you've reviewed that
are still open are folded underneath. Nothing is posted for you. A posted standup is one line with Edit. With nothing left
it says **All clear** and names the next ritual. Team today stays beside the list. Rituals →
Standup keeps the full standup page and the standup settings (reminders, your standup days,
team chat), with
replies and offers of help on your update; on Today they come as notifications. A "not
working today" answer counts as done, and nothing is counted twice (an ask's mention, or a
late notice for a standup already listed).

### Notifications

People hear about conversations on standups (#173): a reply, an offer of help or a reaction
on their update (or a reaction to their reply), a reply in a conversation they've replied in,
and an @mention of them in an update or a reply. Each response notifies each person once, the
most specific reason winning (a mention over an answer to your comment, #206, over a reply to
your update over a reply in a conversation you're in); you're never told about your own, accounts the team lists as not
people aren't told, and an update's mentions notify once a day however often it's edited.
Taking a response back (deleting a reply, undoing help or a reaction) removes what it
notified. They are listed in the **Inbox** (#554; `/notifications` opens it), below any drafts
waiting, across teams, newest first, each linking to the update; the Inbox's one count (sidebar
and phone tab bar) is unread notifications plus drafts waiting. Opening one (its link or its
update) reads it, as do Mark read and Mark all as read; Mark unread makes one unread again to
come back to (#549). `GET /api/v1/notifications`, `POST /api/v1/notifications/read` (some ids,
all, all up to a time, or one update), `POST /api/v1/notifications/unread` (some ids). Mark all
as read sends the newest shown, so one arriving meanwhile stays unread. A browser can also take them as push notifications (Settings → Your standups,
or Today's reminder banner, #497: "Also send my notifications to this browser"), per team and separately from the
standup reminder; a subscription carries either or both (`activity`, `standupTime` null for no
reminder). Each new notification is pushed once to the recipient's browsers that take them,
worded as in the Inbox and leading to the same place. The author sees
new replies and offers of help at the top of their Today; leads see which of the day's asks
nobody is helping with yet. Responses stay in OpenRituals (nothing goes to chat or GitLab), so a
token with `write:drafts` can add them without a draft; each is in the audit log. Each update has its own page
(`/rituals/standup/update?person=&date=`, #162; `GET /api/v1/standups/entry`): the update in
full and its whole conversation, laid out like an issue thread (#178): the update as its own
card (author, when it was posted, due dates, reactions), each reply as a card below it, offers
of help and who has seen it as small events between them, and a comment box at the end with
I'll help and Seen. Authors edit their update in place on any day (`PATCH
/api/v1/standups/mine/text`: the text only, under the same rules as posting; due dates and
tickets stay) and their replies (`PATCH /api/v1/standups/responses/{id}`); an edited one says
"edited" with when, and someone an edit newly @mentions is told once. Authors can also delete
their update for a day, after confirming, from its page or Today's posted line (`DELETE
/api/v1/standups/mine`, #203): its replies, help, reactions, read receipts and the
notifications about its conversation and mentions go with it (a "late" notice for the day
stays), and the day shows as not posted again. If it was the newest update in its sprint to set
the reported status, the status goes back to the update before it (or is cleared when there's
none); deleting an older one, or a status changed in Health since, is left alone. Chat posts and
ticket comments already sent stay; drafts of them made by an agent can no longer be approved.
The audit log records it ("standup <day> deleted").

**Remind me** (#518): the bell on an update, a reply or comment, or a team message offers in 1
hour, in 3 hours, tomorrow morning, next Monday morning (09:00 in your own time) or a time you
pick, up to a year ahead and 50 at once. Only you see your reminders: the item shows the bell
with the time, and Notifications lists **Upcoming reminders** with Cancel
(`GET/POST /api/v1/reminders`, `DELETE /api/v1/reminders/{id}`). Each minute the worker turns
the due ones into notifications from OpenRituals ("a reminder about Sam's update", with the
start of its text), pushed like any other and never folded into another about the same item;
each is taken once, in one statement, and one whose item was deleted meanwhile, or whose
person has left the team, is dropped. A
reminder is personal, not an outward write, so a token with `write:drafts` can set one.

People can also write their update ahead (#214), for any of their standup days in the next two
weeks (#253): a day after today that they work, one of the team's standup days or their own
(#478: someone whose own standup days are none still has the next working day), and not off for
time off, a holiday or their pattern. When one is due from them is still their own days alone. Today offers them in a list, the next one first; so
does the Standup page, under today's form while today's is still due (#474), and once it's done
the next day's form shows there by itself. Writing ahead never waits for today's update.
`PUT /api/v1/standups/mine` takes those dates too, and any other day in the next two weeks with
`anyway: true` (#513): kept with `offDay`, it posts on its day all the same (the window is
`me.aheadFrom` to `me.aheadUntil`). Today or earlier, or further ahead, is refused, and so is
"not working" (that's time off). Updates written ahead are kept apart
(`standups_ahead`, one per person per team per day), so nobody else sees them or is told about
them before their day; the feed shows them to their author only (`me.aheads`, with the days
they can write for in `me.aheadDays`; `me.ahead` and `me.nextDay` are the first of each). They can change it (write it again) or delete it until then. When its day starts, in the team's time zone (or the
author's, for a team without one), the worker posts it as the author, through their latest
sign-in: the same as posting on the day, so @mentions are told, the sprint's reported status is
set, and the chat post and ticket comments asked for go out then. Signed out everywhere, it's
still posted (for the team as last seen) but not shared. If the day stops being a working
standup day for them (time off since), it isn't posted: it's kept while the day lasts and then
dropped, and Today says so. An agent can write ahead only with sharing off (a draft or a direct
write can't wait for a day); the audit entry on the day names it. Posting on the day replaces
what was written ahead. Deleting it is `DELETE /api/v1/standups/mine?ahead=true`, which never
touches a posted update.

Standups and replies are Markdown (#179): lists, bold, italics, links, inline code and code
blocks, with #tickets, !merge requests and @people still linked (never inside code or a link).
Raw HTML is shown as text, links open in a new tab without the page as referrer, headings show
as bold lines and images as links, so nothing is loaded from elsewhere. Every box that takes
Markdown has **Write** and **Preview** tabs. An update can also have **Notes**: an optional
free-form section for anything beyond the three fields, shown after them, and carried into
chat posts and ticket comments (where a leading `/` is escaped, so it can't run a GitLab
quick action). Names in Team today, the asks for you
and the notices on your update link to it.

### Assistance (an LLM)

An instance can configure a model (#145): any OpenAI-compatible chat endpoint (OpenAI, vLLM,
Ollama, LM Studio…) or Anthropic, over plain HTTP. Each team turns it on per ritual (Team
settings → Assistance; leads, from a browser) and chooses whether people's names are sent
(by default they're replaced: Person A, Person B). It only suggests; nothing is written for
anyone. Planning has a **sprint goal coach** (two or three goals from the plan's tickets,
carry-over and capacity) and a **goal check** (one focus, an outcome, verifiable, achievable,
aligned with the tickets; with a clearer wording). The standup form has **Tidy up**: a
clearer version side by side to use or discard, and for amber or red what the ask doesn't say
yet; a suggestion that changes any reference (`#12`, `!34`) or mention (`@name`) is dropped.
Replies and comments on updates, and team conversation messages, have **Refine** (#507,
`assist.messages`, on by default, `POST /api/v1/assist/message/refine`): only the text is sent,
and the same reference and mention check applies.
The retro's write step has **Help me write my notes** (#237, `assist.retros`,
`POST /api/v1/assist/retro/notes`): it sends only the caller's own sprint (their standups in the
retro's sprint, and the tickets they're on with done, slipped, blocked or added) and answers
with draft cards for Keep, Change and Try. The drafts live in that person's page alone: they
edit, add or discard each, and nothing is posted until they add it. Without assistance, the
same panel shows a few prompts per column ("A ticket that went well, and why").
At the Decide step, a lead sees **Suggested groups** (#372, `assist.retros`,
`POST /api/v1/assist/retro/groups`): checked once when the step opens, and again on **Check
again**. Only the ungrouped cards' texts and columns are sent, numbered, never who wrote them;
the answer is kept to cards that exist, each in one suggestion at most, two or more each. Each
suggestion has **Group these** (the cards go under the first, as "Group with…" does) and
**Dismiss**; nothing is grouped until the lead presses.
Each answer carries exactly what was sent. The routes read the plan through the public API as
the caller, and are POSTs, so each use is in the audit log.

### Attachments

Files on updates, replies and comments, and the team conversation (#506) are kept in an
S3-compatible bucket the instance sets (`S3_*`); without one, attachments are off and the API
says so. The bucket stays private: browsers upload to `POST /api/v1/attachments`, which checks
the team's limits (Settings → Attachments: size, kinds, space per person and team) and stores the
file, and download from `GET /api/v1/attachments/{id}/{name}`, for the team's people only (checked
against GitLab by the group's ID). Only images (PNG, JPEG, GIF, WebP) are served inline; anything
else downloads (`Content-Disposition: attachment`, `nosniff`, a sandboxing CSP). A file's kind is
judged by its name, never by what the browser says; SVG and HTML are never allowed. The web app reads
a Markdown file (up to 200 KB) through the same download and shows it as the team's own text is shown:
raw HTML stays text, and images from elsewhere stay links.

An upload answers the Markdown that links it, which the form puts in the text; that link is what
attaches it. A write that links more files than the team allows in one update, reply or message
is refused (counted over the body, so forms, the API and MCP alike). The worker's hourly sweep
marks a file attached once any of the team's texts link it (updates, written ahead, drafts,
replies, team messages); removes an upload nothing linked within a day, and a file whose item
went or dropped its link, an hour after; and past the team's retention (from upload; 0 keeps
them) deletes the bytes but keeps the row, so the link says the file expired (410).

## Planning

**New sprint** (Roadmap and Planning, #175) creates the next sprint as a milestone in the
team's GitLab group (`POST /api/v1/milestones`), with the person's own access, so GitLab's
permissions decide (Reporter or higher) and its refusals are shown in words. The form starts
from `suggestNextSprint`: the weekday after the latest sprint ends (milestones with both dates
and at most six weeks long, those called sprints first), the same length with a weekend end
moved back to the Friday, and the next number in its title ("Sprint 14" after "Sprint 13",
"Sprint 14 (2026)" after "Sprint 13 (2026)"); weekdays, not the team's pattern or holidays,
since it's only a starting point and everything is editable, and dates overlapping another sprint are warned about first (GitLab allows it). The
milestone list is read again from GitLab, so the sprint shows at once. From an API token it's a
draft of its own kind, `gitlab_milestone` ("New sprints" in Settings → Agents), for any
member whose sign-in can write (GitLab decides who may create milestones), unless the team
lets agents create sprints at once. GitLab outages and rate limits are answered as such (502,
429), so an approved draft that meets one can be approved again. Works on GitLab Free (group milestones).

Sprint → **Plan** walks through the goal, picking tickets (the milestone's open
tickets and the group's backlog), assignees and dates, and drop order (the last are dropped
first). Each person's planned work is measured against their available days and the team's
load limit (`planning.loadLimit`, default 80%). The same checks and the list of GitLab changes
(added to or taken out of the sprint, assignees, dates) update as the plan is edited, from the
shared `planChecks` and `planChanges`. The board follows the design draft: the backlog to
drag onto a person (or assign from each ticket's menu), Ready first (#239: tickets with one of
the team's `session.ready` labels, then estimated ones marked "not ready", then unestimated
ones folded away), a column per
person with their availability in words and load line, badges (carry-over from the previous
sprint, needs dates, drop first, spike over `planning.spikeCapDays`), and advisory checks
(working patterns entered, a "drop first" ticket per person) that don't block writing.

Availability is entered before the session (#415), so capacity isn't a step: each person's
load shows while picking. The last sprint is closed at its Review; Planning only warns when
tickets there still need a decision or one carried out in GitLab, with a link to that Review
(#415). `lastSprint` on `GET /api/v1/plans` (#239) gives the team's milestone that ended last
before this one starts, with its committed goal and the
outcome its session gave it, what it delivered (closed, and not dropped by a "close"
decision; one finished after a move or backlog decision stays delivered), and where its
unfinished tickets went, by where each is now: moved here (only when its session moved
tickets to this sprint), back to the backlog, dropped. Decisions not carried out in GitLab yet,
and tickets still open there with no decision, are listed apart with a link to its session.

Plans are saved as drafts (`PUT /api/v1/plans`, leads only) and written with
`POST /api/v1/plans/commit`: refused while a planned ticket has no dates or someone is over
the limit unless a reason is given, needs the `api` scope, and makes one `workItemUpdate` per
changed ticket, each reporting its own result. The plan is marked written only when every
change went through.

## Retro

Rituals → Retro runs a team's retro for a milestone through its phases: last retro's actions
(with their issues' state in GitLab now), write, vote, actions, done. A team can write first
instead (#374, Settings → Retros & sessions, `cadence.retroOrder: "write_first"`): cards are
written on your own before the session, and the session starts by going through last retro's
actions together; cards stay hidden until the vote or decide step either way, unless the retro shows them while writing (#394: from the team's setting when it opens; a lead can change it on the retro). The order is
fixed when a retro opens (`retro.order`), and a new retro opens on its first step. Last retro's actions show
as cards (#368): whose each is (avatar and name, or the team), the card and column it came from,
its due date and issue. A lead marks each Done, Bring forward or Drop
(`PUT /api/v1/retros/{id}/last-actions/{actionId}`, at the Last actions step; at Decide a team
deciding together commits to or drops the ones brought forward, on the board, with `decision`, kept
as the action's `decided`, #458); bringing one forward
adds it to this retro's actions once (a unique index, so two leads at once can't add it twice),
with its owner if still in the team, and with its issue if it had one (approved already, so the
work keeps one issue); otherwise it's proposed. Changing that takes the copy back while it's
proposed or still that issue, and is refused once it's an issue of its own; deleting the copy
at the Actions step clears what was said of last retro's action. Leads move the phases
and run a shared timer (#281: a length of 1 to 30 minutes set with a slider, then pause, resume,
five seconds more or less, and stop; paused, it keeps the time left; everyone sees the time and
a progress bar; another phase stops it); a lead moves to any phase by pressing its name in the row of phases
(#279), and a retro can be held for any of the group's milestones, closed ones included. New
retros show who wrote each card, unless the team ticks "New retros hide who wrote each card"
(Settings → Retros & sessions, `cadence.retroAnonymous`). Authors are always stored (to edit
your own and count votes), but returned only as below. A lead can untick "Hide authors"; then cards written
from that moment carry their author's name (each card records whether it was written while
names were shown), and ticking it again hides every name. Turning names on never reveals a
card written anonymously. Others' cards stay hidden until voting (unless the retro shows them while writing, #394), and vote totals (three
each) until voting ends. Leads group cards; facts from the sprint's data, each with the tickets behind it (#284: unfinished, furthest from their estimate, behind each Health reason), start a card framed What / So what / Now what for its writer to finish. Actions have an owner and a due date, which leads can change until the action is
approved; approved actions become GitLab issues (assignee and due date set) in one of the
group's projects (needs the `api` scope).

Everyone in a retro sees changes as they happen: `GET /api/v1/retros/{id}/events` is a
server-sent event stream that says `changed`, and clients read the state again through the
normal API and permissions. Between API instances the news travels by Postgres
LISTEN/NOTIFY (in memory without a database). The stream sends `X-Accel-Buffering: no` so
proxies pass events straight through, and a `ping` every 25 seconds.

## Sprint session

Rituals → Sprint session runs review, retro, refinement and planning from one timed agenda
(leads edit it and start each item; its timer shows the overrun). By default the agenda is
three parts (#235, #357), each with its steps: Sprint Review (30 min), Retro (30), Sprint
Planning (30). Backlog refinement (20) is a fourth built-in part, left out by default since
refinement is the team's work before the session (#349); editing the agenda offers to add back
any built-in part it doesn't hold, with its steps. The running part's steps (before it starts, the first part's) show
beside the agenda, in present mode too; leads tick them as the team goes (kept per session,
`step` on `PATCH /api/v1/sessions`), and each links to where it's done. Leads change the parts,
times and steps for a session, and can make that agenda the team's for new sessions (the
`session` team setting). Planned vs delivered comes
from GitLab, read fresh: "planned" is the plan written in Plan (#26), or the milestone's
tickets when there was none; tickets added during the sprint and taken out of it are counted
apart. The lead sets when the session is held (its length is the agenda's total), the slot
booked (`slotMinutes`; the agenda's total is shown against it, with the overrun) and whether
stakeholders are coming (#240). The Review's suggested time (`suggestedReview`) is
`suggestReviewMinutes`: 15 minutes plus 3 per presenter, at most 45, and 10 more with
stakeholders. Presenters are the team's own people on the sprint's closed tickets, each counted
once; assignees outside the team aren't. The lead takes it with **Use** (sent with
`ifNotStarted`, so it's refused if the session has started meanwhile) or leaves the agenda as
it is. Tiles
show committed tickets done, time logged against estimates, tickets moving to the next
sprint and tickets that went past due; the sprint's goal (its plan's, committed or not, else a **Goal:** line in its milestone's
description, #309) gets an outcome (met,
partly, not met) and a note. A table lists each committed ticket with its owner, estimate
and time logged, and an outcome: done (closed), partly (open with time logged or a status
label) or not started. Every ticket still in the milestone gets a decision (close, move to
the next milestone, back to the backlog), carried out in GitLab per ticket; done tickets
stay closed unless the review sends one back, which reopens it. Notes, a present mode for a
shared screen, and an export that writes the summary (goal and outcome included) into the
milestone's description between OpenRituals' markers, so the rest of the description is
kept and a later export replaces the earlier one.

The Sprint Review panel (#236) walks the done tickets one at a time: each shows its owners and
the acceptance criteria read from the ticket's task list (`GET /api/v1/sessions/criteria`,
ticked or not). Leads note a deviation from the requirements and flag tickets for refinement;
unfinished tickets show the blocker last said in a standup since the sprint started, and a
"blocked" status label, beside their close / move / backlog decision. A link opens the
roadmap on the sprint's overdue tickets (the roadmap takes `?milestone=`), and the tickets
being moved on are listed. Feedback is taken as a comment on the shown ticket or as a new ticket
in its project (`POST /api/v1/sessions/feedback`, by a lead, with the api scope; audited).
From an API token it's drafted for approval like other GitLab writes (a comment as a ticket
comment, a new ticket as an issue, each under the team's setting for agents), unless the team
lets agents write that at once. Follow-ups get an owner from the team and a date, and are ticked off. All of
it is kept with the session (`review`, changed under the session's lock) and goes in the
summary, which the panel also copies for stakeholders who weren't there.

The Backlog refinement panel (#238, `GET /api/v1/sessions/refinement`) lists the tickets
proposed for the next sprint (the milestone the session moves tickets to, else the team's
first one starting after this one starts): in its saved plan's order, or its open tickets (the
first 50), then every one flagged in the review. They're read from GitLab as the person only
when refinement is running or someone asks, and checked against the team's
`session.ready` setting: a description saying why (enough characters outside the task list),
acceptance criteria (a task list), an estimate, a priority label; which checks apply, the
Ready labels and the priority label prefixes are the team's. Leads mark a ticket ready (the
first Ready label added, or every Ready label taken off: `POST …/refinement/ready`, which
answers with that ticket alone, read again) and add
notes as comments (`POST …/refinement/note`), only for tickets refinement shows. From an API
token both are drafted for approval (a label change as a GitLab change, a note as a ticket
comment) unless the team lets agents write them at once.

## Phones: install, offline, reminders

The web app is installable (web manifest, icons, iOS home-screen tags; it opens on Today).
A service worker (`apps/web/public/sw.js`, no build step) caches the app shell as it loads,
and every API read as it's answered; when the network is down it serves the last answer,
marked `X-OpenRituals-Offline`, and the page says it's showing saved data and from when.
Sign-in, event streams and calendar feeds are never cached, and signing out deletes the
cached API data, for shared devices.

Standup reminders use Web Push (VAPID keys and a `mailto:` or `https:` subject from the
self-hoster; off without them). People opt in per browser and team with a time in their own
time zone; a job checks every minute (one run at a time) and reminds each subscription at
most once a day, skipping days they've posted or don't work. Each reminder is claimed in the
database before it's worked out, so replicas can't both send it, and given back if sending
fails. Endpoints must be public https addresses, checked again as each connection is made.
Push services' "gone" answers (and 403, a subscription made with other keys) drop dead
subscriptions; so does signing out, which forgets the browser's subscriptions in every team,
and so does the job for people signed out everywhere or no longer in the team. Reminders
about drafts to approve come with the drafts flow (#31).

## Authentication

- **People:** GitLab as the OAuth 2.0 / OpenID Connect provider (free edition). The API
  stores a refresh token per person and calls GitLab as them.
- **Agents (#30):** a personal OpenRituals token, sent as `Authorization: Bearer or_pat_…`,
  made and revoked in Settings → API tokens (`/api/v1/tokens`, from a browser sign-in only, so
  a token can't make or see others). Only its hash is stored; it's shown once and expires in
  1–365 days, or never where the instance sets `TOKENS_NEVER_EXPIRE=true` (#522). It acts through its person's most recent sign-in, as calendar feeds do, so it
  never sees more than they can in GitLab and stops when they have no sign-in left. Scopes:
  `read` (only reads), `write:drafts` (changes inside OpenRituals), `write:direct` (also
  writes that reach GitLab or chat: comments, issues, plan and session changes, chat posts).
  Whether those outward writes go at once is also the team's choice (below). A GitLab personal
  access token works too and is resolved to its person: `read_api` reads, `api` gives
  `write:drafts`. Device-code sign-in for CLIs, if the GitLab version supports it, is still to come.
- An agent never has more access than the person it acts for.

## Writes and approvals

Every write that reaches people or changes GitLab is a **draft** unless the token has
`write:direct` and the team allows it for that kind. Drafts carry a preview, the author (person and
agent), and an approve / edit / reject action. Every write is in the audit log (below).

Built so far (#31): an API token's chat posts and ticket comments become drafts for its person
(`/api/v1/drafts`), unless it has `write:direct` and the team lets agents do that kind at once.

How far agents may go is the team's choice, kind by kind (#128): Settings → Agents sets
chat posts, ticket comments, GitLab issues and other GitLab changes each to **at once**
(tokens with `write:direct` act straight away; other tokens still draft), **wait for
approval** (always a draft; the default) or **not allowed** (refused with why, no draft). Only
a lead in a browser can change it. The token's scopes are its person's limit; this is the
team's.
The person sees them in the Inbox (`/inbox`, with a count on its nav item): a preview, the
agent's name, the team, and when it expires (after the team's set days, 7 by default).
Approving sends it at once as them, from their browser session; it can be sent only once
(a claim guards against two approvals racing). Text can be edited first; an edited comment's
quick actions (`/close`…) are escaped. Approving, editing and rejecting are browser-only, so an
agent can't approve its own drafts.

GitLab changes from tokens (plan commits, session decisions and exports, issues from retro
actions) are drafted the same way: a middleware in front of those four routes saves the
request (with a readable preview from the stored plan, session or action) and answers 202 with
the draft. Approving replays the very same request as the approver, from their browser
session, so the route's own checks (lead, api scope, plan rules) apply at that moment. A
failed send that's worth retrying (network, GitLab 5xx or 429) leaves the draft waiting with
the reason; a claim older than ten minutes lapses, so a crash can't strand a draft.

A GitLab change's text isn't edited in the Inbox: it's read from the stored plan, session or
retro action, so the draft carries `changeIn` (the page, and the sprint or retro), and the
Inbox links there ("Change in Planning"). The Inbox lists drafts with `?current=true`, which
shows a waiting change as it would be sent now (shown only, never saved), and approving sends
back the preview the person saw: if what would be sent differs, nothing is sent and the draft
comes back with the newer preview to approve again.

## Lists and pagination

Lists that grow over time are paged the same way (#207): newest first, `limit` per page (each
list has a maximum) and an opaque `cursor`; every answer carries `next`, the cursor for the
following page, or null on the last. The cursor names the last item shown (its time and id),
so a page never repeats or skips one when new items arrive; a cursor from elsewhere is refused
(400). Paged: the audit log (`GET /api/v1/audit`, Load older entries; CSV export still takes
everything the filters match, up to 10,000), notifications (`GET /api/v1/notifications`, Load
older notifications) and drafts (`GET /api/v1/drafts`, with `status=decided` for the Inbox's
history: waiting drafts are all shown, decided ones ten at a time with Load older). A long
conversation on an update shows its latest twenty replies and events, with Show earlier.

Bounded by design, so not paged: Team today (the team), the standup feed (five working days),
sprint tickets, Health and planning (one sprint), Availability, the calendar and the roadmap (a
date range), a retro (its cards), and holiday calendars, API tokens and calendar feeds (a few
per team or person).

## Audit log

Every write through the API (anything but GET, HEAD and OPTIONS under `/api/v1`) by a signed-in
person or one of their tokens is recorded once it's answered (#32): when, who, how (browser,
OpenRituals token or GitLab token, and the token's name), the team, the method and path, the
action in words (the route's summary in the OpenAPI spec), the status, and the outcome
(done, drafted, refused or failed). Request bodies are never kept; a few writes add a detail
such as the draft approved. Writes refused before a route runs (a read-only token) are
recorded too; anonymous requests aren't, as there's nobody to trace them to.

Team → Audit log (`GET /api/v1/audit`) shows a team's leads everyone's entries for the team,
and everyone else their own, filtered by person, agents or people, outcome and dates; it
exports as CSV (cells that a spreadsheet would read as a formula are escaped). Entries are
kept for `AUDIT_RETENTION_DAYS` (365 by default).

## GitLab editions

Built for **GitLab Free**. On start-up and on demand the API detects version and edition
and switches on adapters for paid features. Nothing requires a paid edition.

| Need                | Free (default)                                       | Premium / Ultimate (if detected)     |
| ------------------- | ---------------------------------------------------- | ------------------------------------ |
| Sprint container    | Milestones                                           | Iterations and cadences              |
| Start and due dates | Issue dates; missing start → first day "in progress" | Same, plus epic dates                |
| Rows above tickets  | Person, project, label                               | Epics                                |
| Dependencies        | "Relates to" (info only)                             | "Blocks / blocked by" arrows         |
| Ticket health       | Computed by OpenRituals                              | Also read/write GitLab health status |
| Estimates           | Time estimate and time spent                         | Weight                               |
| Assignees           | One                                                  | Several, capacity split              |
| Burndown            | Computed from issue events                           | Link to GitLab's chart               |
| Status labels       | Plain labels; OpenRituals enforces one status        | Scoped labels                        |

Scoped labels are Premium-only, so on Free a ticket can carry two `status::` labels.
OpenRituals treats them as one status and flags conflicts.

Do not copy code from GitLab's proprietary `ee/` directory. Reimplement behaviour
independently.

## Standup cadence

Each team sets its standups (#133, Settings → Standups): which weekdays (Mon–Fri by
default), the usual time and the team's time zone (optional), async or a meeting, and whether
standups may be added as ticket comments. Anyone can set their own standup days in Settings → Your standups, or
none (a stakeholder, or a lead who facilitates); a lead can set anyone's. When the team keeps
standups and capacity to developers (`members.developersOnly`, #313), someone without the
developer role has no standup days unless they choose some, and isn't counted in capacity
(`doesTheWork`). A day that isn't
someone's standup day is "off" in the record (never missed), gets no reminder, and Today says so
(posting still works). The record shows the days someone works; days without a standup show
as off.

Retros and sprint sessions follow the team's cadence too: every N sprints (1 by default), on
the sprint's last day, a weekday of its last week, or the first day of the next sprint (#242:
the next milestone's start date, else the first working day after the sprint ends). A session
a lead schedules for a particular day is held then, whatever the cadence says, and a retro on
the session's day moves with it; Today's "Next: …" and the prep checklist follow that date. Counting goes on from the last sprint that
had one (a retro opened, a session run), so a skipped sprint doesn't shift the rhythm.
`GET /api/v1/rituals/next` says when each is next due; the Retro and Sprint session pages show
it.

A team can also hold a refinement meeting during the sprint (#358, Settings → Retros &
sessions → Refinement meeting; none by default). It falls on the sprint's middle working day,
or on the last given weekday (Monday to Friday) on or before the sprint's last day; a team
picks a day a few days before its session, which isn't enforced. A day off moves it to the
working day before, never before the sprint starts; with none, the one after, never after it
ends. It's every sprint. `rituals/next` returns it as
`refinement` (null when there's none); Today's "Next: …" names it when it's the soonest, and
the Review's Refine next sprint step says when it is (#428). The prep checklist stays with the retro and the session.

### Getting ready for the next ritual

In the working days before the next retro or sprint session (2 by default), counted per person
(#579: their working pattern, time off and public holidays; weekdays for someone with no working
days set; days off right before the first one show it too), Today shows a
checklist for getting ready (#204), which each person ticks off on their own: prep done
beforehand keeps the session short. On the day a retro and the session share, it's the sprint session's (#235), and items are
grouped by the part they prepare (Sprint Review, Retro, Backlog refinement, Sprint Planning).
Once the session has started on its day (its first agenda item started), getting ready for it
is over (#488): the checklist, Get ready and Who's ready move on to the next ritual, and so
does a retro held in that session the same day. A session started earlier, to try it, doesn't
count. The Session page and the Next line keep to the session until its day has passed.
While items are left, the Get ready card says when to finish them by (#618): blue from the day
the checklist shows, yellow on someone's last working day before the session and red on its day
(#581), until everything's done or they say they're ready. On those last days the card also comes
first on Today; where it is doesn't change as items are ticked. A team that shows the checklist only on
the day (0 working days before) gets only the red one.
The suggested items, so anything that can be done alone is done beforehand:

- everyone: tickets' status up to date (done means merged; dropped work is closed with a
  comment, never done) and time logged on work that has started (a waiting ticket is up to
  date until it needs a follow-up, #273); done tickets' acceptance criteria ticked, deployed
  where they'll be shown, deviations noted; unfinished tickets commented with where they stand,
  the blocker and what's left; retro notes written; last retro's actions answered for; the
  technical tickets the next sprint needs added (#297); next sprint's likely tickets commented
  and roughly estimated; availability updated;
- leads: the next sprint's likely tickets put in order, first (#297); the review prepared (delivery
  numbers, roadmap impact) and stakeholders invited or a written summary planned; the backlog
  refined (background, acceptance criteria, priority, in order, flagged items in); a draft sprint
  goal checked against the product goal, and capacity.

Each item says who it's for and, where OpenRituals has a page for it (your tickets, the retro,
Availability, Planning, the sprint session), links there. Ticking is always the person's own.

The built-in items are also checked from the sprint's data (#254, `check` on each item of
`GET /api/v1/prep`), read as the person while the checklist shows, and list what's left with
links: your tickets in the sprint open past their due date, open with no status label, or
estimated with no time logged; your done tickets whose acceptance criteria (task list) aren't
all ticked, or that have none; your unfinished tickets, to comment on; the cards you've written
in the sprint's retro (listed, but ticked by hand: only you know you've nothing more to add, #351); every action agreed at the last retro, with the whole card it came from and who wrote it unless anonymous (#597), to answer done, partly, not done or not sure with a note (`PUT /api/v1/prep/last-actions/{id}`, #594), which is done once all are answered (never by a tick, here or in who's ready) and shows by name at the retro;
your tickets in the next sprint not started yet that miss any of the team's ready checks (why,
criteria, your own estimate, priority, #390); whether your working pattern is entered, and
your time off in the next sprint; and for the backlog's owner (leads, or a product owner), the
next sprint's tickets not started and not marked Ready, split into those that pass every check
(theirs to mark Ready) and those waiting on their assignee (said, not counted as theirs to do),
and whether its plan has a goal. Tickets already in progress, in review or done are left out. A check that finds nothing left counts the item as done by itself
(`done` without `ticked`); one that lists what only the person can judge (`info`: comments,
time off), a team's own items (and built-in ones it has reworded), and any check that can't be
worked out are ticked by hand. A check that couldn't read everything (GitLab refused a ticket,
or more than 12 to read) never says done: it says how many it couldn't check. Merge requests
aren't your tickets here; only issues are. Ticking answers with the checklist checked again.
A lead changes the list and the number of days in Settings → Retros & sessions; an empty list turns it off.
Ticks are kept per person per sprint (`prep_ticks`), against each item's ID, so rewording an
item keeps them. Until everything is ticked the card counts in Today's "things need you"; done,
it folds to one line. `GET /api/v1/prep` gives your checklist for the next ritual (with
`shown` for whether it's in its days), and `PUT /api/v1/prep/ticks` ticks one item of it;
only the next ritual's sprint and your own items (leads' items for leads) can be ticked.

Standup settings, retro and session cadence, the prep checklist, who counts as a person, and
other people's standup days change only from a signed-in browser by a lead; an API token gets 403 `browser_only`.
