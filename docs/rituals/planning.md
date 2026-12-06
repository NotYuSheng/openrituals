# How to run sprint planning

## What it's for

Planning decides **what the next sprint is for** (its goal) and **what work fits** in the days
people actually have. A good plan is one the team believes it can deliver; a plan that ignores
time off and holidays is a wish.

|              |                                                                          |
| ------------ | ------------------------------------------------------------------------ |
| **Who**      | The whole team; the lead runs it                                         |
| **When**     | At the start of each sprint, usually the last part of the sprint session |
| **How long** | About 30 minutes, if the backlog was refined beforehand                  |

## Before you start

- Everyone has entered **time off** for the coming sprint (Calendar → Add).
- The backlog is **refined**: the next sprint's tickets have acceptance criteria, an estimate
  and a priority. (Both are on the [prep checklist](../architecture.md#getting-ready-for-the-next-ritual)
  on Today.)

## Running it in OpenRituals

1. **Open Planning** for the next sprint (its GitLab milestone). It shows the dates and the
   working days after public holidays. No milestone for it yet? **New sprint** creates it in
   GitLab, suggested from the last one (the weekday after it ends, the same length, the next
   number); change anything before creating it.
2. **Close the last sprint**: the **Closing** card above the goal shows what the sprint before
   delivered, its goal and how it went, and where its unfinished tickets went by its sprint
   session's decisions: moved here, back to the backlog, or dropped. Tickets still open there
   with no decision are flagged, with a link to decide them.
3. **Write the sprint goal**: what this sprint is for, in a sentence. A good one is **one
   objective**, an **outcome** (not a list of tickets), **attainable** with the days there are,
   leaves **scope flexible** (tickets can be traded and it still holds), and says how you'll
   know it's met: "Our focus is reliable imports; we'll know when a 10k-row import survives a
   network drop." It should serve the **product goal** (Settings → Sprints). If your team
   turned on assistance, the **goal coach** asks what it needs to know (the product goal, what
   matters most, anything fixed in time) and then suggests goals with the tickets that serve
   them; the **goal check** rates the one you wrote.
   If your team sorts issues (a backlog label in Settings → Sprints, #335), Planning first lays
   out the open issues nobody has sorted under **Unsorted**. Drag each one you accept into the
   **Backlog**, into **Blocked** (it can't move until something outside changes), or straight
   onto someone; the ⋯ menu does the same. Sorting is saved with the plan and written to GitLab
   with it, as labels (for example `status::In Refinement`, `status::Blocked`).
4. **Pick tickets**, **Ready** ones first: those marked ready in backlog refinement come
   first; estimated tickets not marked ready are listed under **Not ready**, and ones with no
   estimate are folded away. Assign them: drag a ticket onto a person, then on to someone else
   or back to the list to take it out (#319); each planned ticket's **⋯** menu does the same
   without dragging (on a phone, or by keyboard) and marks it **Drop first**. Assigning here
   only changes the plan, not GitLab (see step 7). Each person's load (planned days against
   available days) shows as you go; the team's **load limit** keeps a margin for the unexpected.
5. **Set a drop order**: if the sprint runs short, what goes first.
6. **Check "Before closing planning"**: availability entered for everyone, every planned ticket
   has dates, nobody over their load, spikes within their timebox.
7. **Save the plan**, then **write it to GitLab**: tickets added to or taken out of the
   sprint's milestone, assignees and dates. Nothing changes in GitLab until you do. While a planned ticket has no dates or
   someone is over their load, it asks for a reason to go ahead, so that's a decision, not an
   accident.

```{image} ../screenshots/plan.png
:alt: Planning: the sprint goal, each person's load against their available days, and the checks before closing
```

## What good looks like

- **One goal** the team can say in a sentence, and every ticket either serves it or is
  knowingly extra.
- **Nobody over their load limit**, with a margin for bugs and reviews.
- **A drop order agreed up front**, so a short sprint is a decision, not a scramble.

## Common pitfalls

| Pitfall                                     | What helps in OpenRituals                                            |
| ------------------------------------------- | -------------------------------------------------------------------- |
| Planning to everyone's full week            | Capacity comes from working patterns, time off and holidays          |
| A goal that's a list of tickets             | The goal coach and check (with assistance on)                        |
| Tickets without estimates or dates          | "Before closing planning" lists them                                 |
| Research that never ends                    | Spikes have a timebox (Settings → Sprints)                           |
| The plan lives in a spreadsheet, not GitLab | Writing the plan sets milestones, assignees and dates on the tickets |

See also: [Planning](../architecture.md#planning).
