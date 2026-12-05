# How to run a sprint session

## What it's for

The sprint session closes one sprint and opens the next, in one sitting: **review** what was
delivered against the plan, **decide** what happens to unfinished work, hold the **retro**,
**refine** the next sprint's tickets, and **plan**. Doing them together, with the prep done
beforehand, keeps the whole thing to about two hours.

|              |                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Who**      | The whole team; stakeholders join the review if they can                                                                                          |
| **When**     | At the end of a sprint or the first day of the next (Team settings); when it has to move, the lead schedules it for another day and Today follows |
| **How long** | About 2 hours: review 20, decisions 10, retro 30, refinement 20, planning 30 minutes                                                              |

## Before you start

In the days before, Today shows each person a [checklist to get ready](../architecture.md#getting-ready-for-the-next-ritual):
tickets' status up to date, retro notes written, finished work ready to show, time off entered
for the next sprint. Leads also refine the backlog, draft the next sprint goal and invite
stakeholders.

```{image} ../screenshots/guide-prep.png
:alt: Today's checklist to get ready for the retro, with each item linking to where it's done
```

## Running it in OpenRituals

1. **Open Sprint session.** The lead sets when it's held; the agenda shows each part's time.
   Start an item and its timer runs, showing any overrun. **Present mode** puts it on a screen.
2. **Review: planned vs delivered.** The delivery numbers for the sprint and its goal. Show the
   finished tickets against their acceptance criteria; take feedback as new tickets.
3. **Decide on unfinished tickets.** For each: close it, move it to the next sprint, or send it
   back to the backlog. Closed means dropped, never "done".
4. **Retro.** See [How to run a retro](retro.md).
5. **Refinement.** Make sure the next sprint's tickets are ready: why we're doing each,
   acceptance criteria, an estimate.
6. **Planning.** See [How to run sprint planning](planning.md).
7. **Write it back.** Decisions and notes can be written to GitLab (the summary goes in the
   milestone's description), with the `api` scope.

```{image} ../screenshots/session.png
:alt: The sprint session: the agenda with its timer, the delivery numbers, and decisions on unfinished tickets
```

## What good looks like

- It **ends on time**, because prep was done beforehand.
- Every unfinished ticket has a **decision**, written to GitLab.
- Stakeholders saw real, working results, or got a written summary.

## Common pitfalls

| Pitfall                             | What helps in OpenRituals                                           |
| ----------------------------------- | ------------------------------------------------------------------- |
| The session runs for hours          | The agenda's timers; the prep checklist on Today in the days before |
| Unfinished work silently rolls over | Each unfinished ticket gets a decision: close, move or backlog      |
| Dropped work marked as done         | Close is its own decision; the review shows planned vs delivered    |
| Stakeholders never see the work     | The review comes first, and the summary can go in the milestone     |

See also: [Sprint session](../architecture.md#sprint-session).
