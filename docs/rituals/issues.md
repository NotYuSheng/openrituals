# How to use issues

## What they're for

An issue says what someone is working on, why, and how you'll know it's done. Its **status** says
where it stands. When both are right, nobody has to ask: the standup, the Roadmap, the review and
planning all read from them.

|                    |                                                                                 |
| ------------------ | ------------------------------------------------------------------------------- |
| **Who**            | Whoever is assigned keeps the issue up to date                                  |
| **When**           | As the work moves: when you start, when it's ready to check, when it's finished |
| **How long**       | A few seconds each time                                                         |
| **What needs one** | Any work that takes more than a moment, so the work and its time have a home    |

(the-statuses)=

## The statuses

An open issue has **one** status at a time, as a label in GitLab.

| Status          | It means                                                                                         | Sprint and assignee     | It moves on when                                                       |
| --------------- | ------------------------------------------------------------------------------------------------ | ----------------------- | ---------------------------------------------------------------------- |
| **Draft**       | Not refined: just created, or what's wanted isn't clear yet                                      | No sprint               | Refinement agrees what's wanted and how you'd know it's done → Backlog |
| **Backlog**     | Refined and clear, not planned into a sprint                                                     | No sprint, nobody on it | Planning picks it → To Do                                              |
| **To Do**       | Planned into this sprint and assigned, not started                                               | In a sprint, assigned   | The assignee starts → In Progress                                      |
| **In Progress** | Being worked on                                                                                  | In a sprint, assigned   | The work is finished and needs checking → Review                       |
| **Review**      | Finished, with the merge request or result waiting to be checked. Spikes are presented from here | In a sprint, assigned   | The review passes and it's merged → Done                               |
| **Done**        | Finished, reviewed and merged. Every box ticked, or marked as not needed                         | Stays as it was         | It doesn't: close the issue                                            |
| **Closed**      | Not needed any more: obsolete, a duplicate, or carried elsewhere                                 | Stays as it was         | It doesn't: close the issue, with a comment saying why                 |

**Blocked isn't a status.** It goes on top of one: the issue stays In Progress (or To Do) and gets the
Blocked label too, with a comment saying what it's waiting for. Take it off when the work can go on.

## Day to day

1. **Create it as Draft.** Say why it matters, and list what "done" looks like as boxes (`- [ ]`).
2. **Starting?** Change To Do to In Progress, and set the **start date**. The Roadmap draws the
   issue from that day.
3. **Log your time** as you go (`/spend 2h` in a comment).
4. **Ready to check?** Change it to Review and link the merge request or the result.
5. **Finished?** Tick the boxes, change it to Done and close it.
6. **Not doing it after all?** Mark the open boxes as not needed, change it to Closed, say why in a
   comment, and close it.

To mark a box as not needed, write `- [~]` in place of `- [ ]`. GitLab strikes it through and leaves
it out of its count.

**Moved an issue to another project?** GitLab closes the original and leaves its labels as they were.
Change the original to Closed: the work was carried elsewhere.

**Epics** span several sprints, so the sprint rules above don't fit them. Assign
whoever is leading the epic. Use Draft for
one that's not started or is paused, In Progress while its issues are being worked on, and Done or
Closed at the end.

## What OpenRituals checks

Every issue on the **Roadmap** shows its status, with Blocked beside it. Above the chart,
**"3 tickets' statuses need fixing"** opens a list of the ones whose status doesn't fit, each with what
to do. It points out an issue that's:

- Draft or Backlog, but planned into a sprint
- To Do, In Progress or Review, but in no sprint or with nobody assigned
- To Do, but with time logged on it
- in a sprint with no status, or carrying two
- Done or Closed, but still open in GitLab
- closed in GitLab, but still labelled as open work
- Done or Closed, with boxes neither ticked nor marked as not needed
- Closed as not needed, with no comment saying why. It names who closed it, and shows on that person's
  roadmap. An issue moved to another project or closed as a duplicate isn't listed: GitLab says so itself
- an epic In Progress with nobody assigned (the other checks don't apply to epics)

It's advice: nothing is changed in GitLab. Agents get the same list from the `ticket_checks` tool.
For Closed issues it looks at the sprint's, and at those in no sprint closed since the sprint started. It
sees whether there's a comment, not what the comment says.

## Setting it up

A lead creates the labels in the GitLab group (`status::Draft`, `status::Backlog` and so on), then tells
OpenRituals which is which:

- **Settings → Sprints:** the Backlog label, the "Not sorted yet" labels (Draft), and under **Status
  checks** To Do, Closed, and the labels of epics (`epic` to begin with). The checks can be
  turned off there, all of them or some.
- **Settings → Health signals:** In progress, Review, Blocked, Waiting and Done.

The names are the team's own: a team that says "New" or "In Refinement" sees those words.
GitLab Free doesn't stop an issue from carrying two `status::` labels, so take the old one off when
you add the new one; on Premium and Ultimate, GitLab does it for you.

## Common pitfalls

| Pitfall                                            | What helps                                                                        |
| -------------------------------------------------- | --------------------------------------------------------------------------------- |
| Work happens with no issue                         | The standup asks for a ticket for what got done and what's next                   |
| Everything stays In Progress until the sprint ends | Change it the moment it's ready to check: Review tells others it's their turn     |
| An issue is planned, but still says Backlog        | Plan it in OpenRituals: writing the plan changes it to To Do                      |
| Closed issues still say Draft or Backlog           | Change the status before you close; the Roadmap lists those in the sprint         |
| Nobody knows why something was dropped             | One comment when you close it: "Duplicate of core#12", "No longer needed since …" |

See also: [Sprint planning](planning.md), [Retro](retro.md), and [Team settings](../team-settings.md).
