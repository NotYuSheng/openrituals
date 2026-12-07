# Settings

**Settings** (under Team in the sidebar) is split into sections, listed down the side (a
dropdown on a phone). Each section has its own address (`/team/settings?section=standups`, for
example), so it can be linked, and its own **Save**, which saves only that section. Leaving a
section with unsaved changes asks first.

**First-time setup** (#299): a team still on OpenRituals' defaults gets an offer on Today, for its
leads, to set it up: Team & people, Standups, Retros & sessions, Sprints and Assistance as five
steps, each saved with its own Save and any skipped. **Run setup** at the top of Settings walks
through them again. Everyone else is told a lead can set it up.

Team sections are changed by the team's leads: the group's GitLab Maintainers and Owners.
Everyone else sees the same sections, read-only. Settings that shape how people work change only
from a signed-in browser, never from an API token.

| Section             | What it sets                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Team & people       | The team's time zone (standup times, deadlines and updates written ahead follow it); people's roles (product owner, facilitator, developer, stakeholder; from GitLab by default, see [Roles](rituals/roles.md)); and the accounts that aren't people (a CI user, an integration), left out everywhere. Members that look like bots are marked.                                                                    |
| Standups            | Standup days and time (when the team stands up; it never makes anyone late), written or a meeting, the posting deadline (after it, people who haven't posted are late) and whether updates posted after it are marked late; folded: whether Done and Doing next are required and what amber and red ask, and reactions, read receipts and adding updates to tickets. Leads also set the team chat's webhook here. |
| Sprints             | The product goal (one long-term objective for the whole team, with a guide to writing it and, with assistance on, a check), the load limit (how full a sprint may be planned), a timebox for spikes, and what makes a ticket ready for a sprint (Ready labels, what a ticket needs, and the size over which refinement suggests splitting it).                                                                    |
| Retros & sessions   | How often retros and sprint sessions are held (every N sprints) and on which day; an optional refinement meeting during the sprint (mid-sprint, or the sprint's last Monday to Friday, #358); whether new retros hide who wrote each card (off by default); the retro's first two steps (last retro's actions then write, or write first before the session, #374) and its third (dot votes or decide together, #345); the [prep checklist](architecture.md#getting-ready-for-the-next-ritual) on Today and how many working days before it shows.                           |
| Health signals      | The status labels (in progress, review, blocked, waiting, done; waiting means the next step is with someone outside the team), and the thresholds behind amber and red: overdue tickets, work left against days left, days a waiting ticket can go without a change, can't fit, blocked.                                                                                                                          |
| Assistance          | The team's [LLM](llm.md) connection (leads only), which helpers are on, and whether names are sent.                                                                                                                                                                                                                                                                                                               |
| Agents              | What API tokens may do, kind by kind (at once, only with approval, or not at all) and when drafts expire; and your own API tokens.                                                                                                                                                                                                                                                                                |
| Time off & holidays | The kinds of time off people can mark, and the public holiday calendars that count as days off.                                                                                                                                                                                                                                                                                                                   |
| Your standups       | Your reminders and the days you post a standup (a lead can set someone else's).                                                                                                                                                                                                                                                                                                                                   |
| GitLab & about      | The GitLab instance, its edition and version, and what each edition adds.                                                                                                                                                                                                                                                                                                                                         |

Each person also sets their own working pattern in Availability, and adds time off in the Calendar.
Sorting into the backlog (Sprints, optional, #335): a backlog label, a blocked label, and the
labels a new issue has before it's sorted. With a backlog label set, Planning lists unsorted
issues on their own, and sorting them writes these labels with the plan.
A change to a working pattern applies from a date (today by default), so past sprints keep the
pattern they had; choose "from the start" only to correct a mistake.
