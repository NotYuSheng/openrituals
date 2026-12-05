# Team settings

Each team (a GitLab group) has its own settings, changed by its leads: the group's GitLab
Maintainers and Owners. Open **Settings → Edit team settings**. Settings that shape how people
work (standups, ritual rhythm, who counts as a person, agents, assistance, the prep checklist)
change only from a signed-in browser, never from an API token.

| Section                                     | What it sets                                                                                                                                                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| When the tickets say amber or red           | The thresholds behind the colour each person's tickets suggest: overdue tickets, load, can't fit, blocked.                                                                                             |
| Planning                                    | The load limit (how full a sprint may be planned) and a timebox for spikes.                                                                                                                            |
| Assistance                                  | [LLM assistance](llm.md) per ritual, and whether names are sent.                                                                                                                                       |
| Retros and sprint sessions                  | How often each is held (every N sprints) and on which day.                                                                                                                                             |
| Getting ready for the next retro or session | The [prep checklist](architecture.md#getting-ready-for-the-next-ritual) on Today and how many working days before it shows.                                                                            |
| Standups                                    | Standup days, time and time zone, written or meeting, the posting deadline, whether Done and Doing next are required, what amber and red ask, read receipts, reactions, and adding updates to tickets. |
| Members                                     | Accounts that aren't people (a CI user, an integration), left out everywhere.                                                                                                                          |
| Agents                                      | What API tokens may do, kind by kind: at once, only with approval, or not at all; and when drafts expire.                                                                                              |
| Status labels                               | The labels that mean in progress, in review and blocked.                                                                                                                                               |

Each person also sets their own working pattern, time off and standup days in Availability.
