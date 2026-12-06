# Settings

**Settings** (under Team in the sidebar) is split into sections, listed down the side (a
dropdown on a phone). Each section has its own address (`/team/settings?section=standups`, for
example), so it can be linked, and its own **Save**, which saves only that section. Leaving a
section with unsaved changes asks first.

Team sections are changed by the team's leads: the group's GitLab Maintainers and Owners.
Everyone else sees the same sections, read-only. Settings that shape how people work change only
from a signed-in browser, never from an API token.

| Section             | What it sets                                                                                                                                                                                                                                             |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Team & people       | The team's time zone (standup times, deadlines and updates written ahead follow it), and the accounts that aren't people (a CI user, an integration), left out everywhere. Members that look like bots are marked.                                       |
| Standups            | Standup days and time, written or a meeting, the posting deadline; folded: whether Done and Doing next are required and what amber and red ask, and reactions, read receipts and adding updates to tickets. Leads also set the team chat's webhook here. |
| Sprints             | The product goal, the load limit (how full a sprint may be planned), a timebox for spikes, and what makes a ticket ready for a sprint (Ready labels and what a ticket needs).                                                                            |
| Retros & sessions   | How often retros and sprint sessions are held (every N sprints) and on which day; the [prep checklist](architecture.md#getting-ready-for-the-next-ritual) on Today and how many working days before it shows.                                            |
| Health signals      | The status labels (in progress, review, blocked, done), and the thresholds behind amber and red: overdue tickets, work left against days left, can't fit, blocked.                                                                                       |
| Assistance          | The team's [LLM](llm.md) connection (leads only), which helpers are on, and whether names are sent.                                                                                                                                                      |
| Agents              | What API tokens may do, kind by kind (at once, only with approval, or not at all) and when drafts expire; and your own API tokens.                                                                                                                       |
| Time off & holidays | The kinds of time off people can mark, and the public holiday calendars that count as days off.                                                                                                                                                          |
| Your standups       | Your reminders and the days you post a standup (a lead can set someone else's).                                                                                                                                                                          |
| GitLab & about      | The GitLab instance, its edition and version, and what each edition adds.                                                                                                                                                                                |

Each person also sets their own working pattern and time off in Availability.
