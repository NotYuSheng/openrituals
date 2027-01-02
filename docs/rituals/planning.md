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

- Everyone has entered their **availability** for the coming sprint before the session (Availability, under Before the session in the sidebar): time off and working pattern (#415).
- The last sprint is closed at the **Review** (its unfinished tickets moved, sent back or dropped); Planning is for the next one only.
- The backlog is **refined**: the next sprint's tickets have acceptance criteria, an estimate
  and a priority. (Both are on the [prep checklist](../architecture.md#getting-ready-for-the-next-ritual)
  on Today.)

## Running it in OpenRituals

1. **Open Planning** for the next sprint (its GitLab milestone). It shows the dates and the
   working days after public holidays. No milestone for it yet? **New sprint** creates it in
   GitLab, suggested from the last one (the weekday after it ends, the same length, the next
   number); change anything before creating it.
2. **Write the sprint goal**: what this sprint is for, in a sentence. A good one is **one
   objective**, an **outcome** (not a list of tickets), **attainable** with the days there are,
   leaves **scope flexible** (tickets can be traded and it still holds), and says how you'll
   know it's met: "Our focus is reliable imports; we'll know when a 10k-row import survives a
   network drop." It should serve the **product goal** (Settings → Sprints). If your team
   turned on assistance, the **goal coach** asks what it needs to know (the product goal, what
   matters most, anything fixed in time) and then suggests goals with the tickets that serve
   them; the **goal check** rates the one you wrote.
   Above the goal, Planning shows how the last sprint's goal went, as its Review recorded it
   (#480): met, partly or not, the note, and each of its parts with what's left. A part not
   fully met has **Carry into this sprint**, which adds what's left of it to this goal's parts.
   **Parts of the goal** are optional: use them only when the goal has separate outcomes, each
   met or not on its own ("Path A works end to end", "Path B is retested on the deployment").
   Say each as an outcome, not as whose it is: a goal split by person turns its review into a
   judgement of people. Two unrelated parts are often two goals, or one too broad; one goal
   with parts that serve it is better.
   If your team sorts issues (a backlog label in Settings → Sprints, #335), Planning first lays
   out the open issues nobody has sorted under **Unsorted**. Drag each one you accept into the
   **Backlog**, into **Blocked** (it can't move until something outside changes), or straight
   onto someone; the ⋯ menu does the same. Sorting is saved with the plan and written to GitLab
   with it, as labels (for example `status::In Refinement`, `status::Blocked`).
   Tickets you plan into the sprint get the group's **To Do** label in place of Backlog (or "not
   sorted yet"), and one you take out goes back to Backlog
   (so does one the Review sends to the backlog). One that's been started keeps its
   status, and so do epics and tickets whose status is Ready (`status::ready`). Without a To Do label in the GitLab group, labels stay as they are.
3. **Pick tickets**, **Ready** ones first: those marked ready in backlog refinement come
   first; estimated tickets not marked ready are listed under **Not ready**, and ones with no
   estimate are folded away. Assign them: drag a ticket onto a person, then on to someone else
   or back to the list to take it out (#319); each planned ticket's **⋯** menu does the same
   without dragging (on a phone, or by keyboard) and marks it **Drop first**. Assigning here
   only changes the plan, not GitLab (see step 6). Each person's load (planned days against
   available days) shows as you go; the team's **load limit** keeps a margin for the unexpected.
4. **Set a drop order**: if the sprint runs short, what goes first.
5. **Check "Before closing planning"**: availability entered for everyone, every planned ticket
   has dates, nobody over their load, spikes within their timebox.
6. **Save the plan**, then **write it to GitLab**: tickets added to or taken out of the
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
