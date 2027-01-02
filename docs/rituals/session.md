# How to run a sprint session

## What it's for

The sprint session closes one sprint and opens the next, in one sitting: **review** what was
delivered against the plan, **decide** what happens to unfinished work, hold the **retro**, and
**plan**. Refinement happens before the session, as Scrum has it (see part 3). Doing them
together, with the prep done beforehand, keeps the whole thing to about an hour and a half.

|              |                                                                                                                                                                  |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Who**      | The whole team; stakeholders join the review if they can                                                                                                         |
| **When**     | At the end of a sprint or the first day of the next (Settings → Retros & sessions); when it has to move, the lead schedules it for another day and Today follows |
| **How long** | About 1½ hours by default: Sprint Review 30, Retro 30, Sprint Planning 30 minutes; a team that refines in the session adds Backlog refinement (20 minutes)       |

## Before you start

The **Sprint session** page is the run sheet (#406). Before the session it shows who on the team
is ready: whether each person has said so, and when (#434), their Get ready items ticked, and their
retro cards. Done with your items? Press **I'm ready** on
Get ready (it comes first, before the checklist, with who's ready right under it, #468); **Not ready
after all** takes it back. During the session,
the page runs the agenda (timers and steps) and links to each part's own page, where that part's
work is done: Review (with refinement as its second step), Retro, Planning.

In the days before, Today shows each person a [checklist to get ready](../architecture.md#getting-ready-for-the-next-ritual),
grouped by the part it prepares. Anything that can be done alone is done beforehand:

- **Everyone:** tickets' status up to date (done means merged; dropped work closed with a
  comment) and time logged; done tickets' acceptance criteria ticked, deployed where they'll be
  shown, deviations noted; unfinished tickets commented with where they stand, the blocker and
  what's left; retro notes written and the last retro's actions answered for; the technical tickets
  you know the next sprint needs added; next sprint's likely tickets commented and roughly
  estimated; availability updated for the next sprint.
- **Leads:** first, the next sprint's likely tickets put in order; the review prepared (delivery
  numbers, roadmap impact) and stakeholders invited or a summary planned; the backlog refined
  (background, acceptance criteria, priority, in order); a draft sprint goal (Planning sets it)
  checked against the product goal; capacity looked over. See [Roles and the order of
things](roles.md) for who does what, and in what order.

```{image} ../screenshots/guide-prep.png
:alt: Today's checklist to get ready for the retro, with each item linking to where it's done
```

## Running it in OpenRituals

The Rituals pages are grouped by when they happen (#293), following your team's agenda:

- **Every day:** Standup.
- **Before the session:** **Get ready** (everything to do beforehand, by the part it prepares;
  you can tick items off as soon as the next session is set), **Refinement** (the next sprint's
  proposed tickets, checked for what makes them ready, with hints for tickets too big to finish
  in a few days, spikes over their timebox or without a question, and near-identical tickets) and
  the **Retro**, when your agenda doesn't hold them.
- **In the session:** the session itself (agenda, timers, notes), then its parts in your agenda's
  order: **Review** (open to stakeholders), and Retro, Refinement and **Planning** as your agenda
  has them.

Some teams hold the retro the day before (the retro on the sprint's last day, the session on the
next sprint's first) and keep the session to review and planning, so stakeholders sit in for one
block. Set it in Settings → Retros & sessions: the days, and the session's agenda.

Open **Sprint session**. The agenda is its parts (by default review, retro and planning), each with its time and its steps; start a
part and its timer runs (showing any overrun), and its steps show beside the agenda for the lead
to tick as the team goes. **Present mode** puts it on a shared screen. The lead sets when the
session is held; if it has to move (a day off), schedule it for another day and Today follows.
They also give the **slot** booked (in minutes) and whether **stakeholders are coming**: the
agenda shows its total against the slot, warning before it overruns, and suggests the
Review's time (15 minutes, about 3 more per person with finished work to show, at most 45;
10 more with stakeholders). **Use** takes the suggestion. It shows to the lead before the
session starts (not in present mode), once someone has finished work to show, and when the
Review's time differs from it. After the session starts, change times with **Edit agenda**;
saving an edited agenda stops the running part.

**1. Sprint Review (~30 min).** Stakeholders join if they can.

The Review ends looking ahead: **What's next** (#305) shows the product goal and the next sprint's
proposed tickets in priority order, each with its estimate and whether it's Ready, against the
team's capacity (people's available days at the load limit), with a line where they stop fitting.
Stakeholders say what matters most; a lead moves tickets up or down, and that order becomes the
next sprint's plan order, which Refinement and Planning follow. Nothing changes in GitLab.
**Copy what's next for stakeholders** puts it as text, with a line asking what matters most to
them, for those who couldn't come (#307).

Each part of the agenda says who it's for (#307): **Team and stakeholders** for the review, **Team
only** for the rest by default, so the lead knows when to bring stakeholders in and when to ask
them to leave. A lead changes it when editing the agenda.

The Review page runs in steps (#417), shaped like the retro's: each is a tab anyone opens.
In the sidebar, **Before the session → Review** opens step 1 and **In the session → Review**
opens Each person's work (step 3). A team whose agenda refines together in the session has the
Refine step there, after Close the sprint.

1. **Your tickets** (before the session, on your own). Your done tickets in the sprint, the
   ones you'll show: tick their acceptance criteria and have them running where you'll show
   them. For each unfinished one, recommend what happens to it (move it to the next sprint,
   back to the backlog, or close it) and say why. Get ready lists the ones you haven't
   recommended for yet. New ticket ideas from your work (a follow-up, a bug you found, tech
   debt) are proposed here too, with a title, what it's for and one of the sprint's projects
   (#424); nothing is created in GitLab until the team agrees. A new ticket can start from one of
   the project's GitLab issue templates (Bug, Story, Task…), and with the team's planning
   assistance on, **Draft it** turns a sentence or two into a title and description that follow
   the chosen template (#438), to edit before proposing. The draft also suggests an estimate in
   days, with what it assumes (calibrated on the sprint's finished tickets and the time they
   took), and the labels that fit, picked only from the project's own labels in GitLab (#470);
   change either before proposing. A proposal's estimate and labels are set in GitLab when a
   lead creates it. The same help is on the New tickets step and on refinement's new issue.
   Under **Your notes to present**, write what you want to say on your turn and attach files: a
   screenshot, a PDF, slides, a Markdown file (.md) to show as a page. Only you can change yours; the team can read them. Notes are kept with
   the session and aren't posted to GitLab or in the summary. Something the team needs to keep,
   such as a decision or a design, belongs in the repository.
2. **Refine next sprint** (before the session, on your own; #428). The next sprint's tickets,
   as described under part 3 below: fix what each is missing, estimate your own, confirm
   estimates others set on yours, and create the ones that don't exist yet. This used to be its
   own Refinement page; old links to it open this step.
3. **Each person's work** (#456). The delivery numbers, then one person at a time, picked by
   their picture and name: everything of theirs together, so each person talks once. Their
   notes and files to present come first, if they wrote any (someone with notes and no tickets gets
   a turn too); images show as pictures, a Markdown file (.md)
   opens in the app, formatted and in large type, and other files download. Then their done tickets: **Show it** opens the criteria from its task list, to show against; note
   any deviation from the requirements, flag what needs refining, and take feedback on it as a
   comment on the ticket. Then the partly done and not started ones, each with its blocker from
   standups and the developer's recommendation: a lead takes it with **Use it**, or all of them
   at once, or picks something else; closed means dropped, never "done". Choose the next sprint
   for moved tickets. Tickets with no one assigned come last.
4. **New tickets.** First the ones proposed before the session, each with who proposed it: a
   lead presses **Create** (the issue is made in GitLab, as the lead) or **Skip** (#424). Then
   any the demo brought up, created now in one of the sprint's projects, so Planning has them.
5. **Was the goal met?** Met, partly met or not met, and what happened in a line. A goal with
   parts (set in Planning, #480) has each part judged on its own, with **What's left**: the
   work still to do ("a retest on the deployment"), never who fell short; the why is for the
   retro, without blame. Once every part is judged, they suggest the goal's outcome (all met:
   met; none met: not met; otherwise partly), and **Use it** takes it. The next sprint's
   Planning shows each part with what's left, to carry into its goal. With the
   team's planning assistance on, a lead can ask the assistant (#419): it reads the goal and
   the tickets done and not done, and suggests an outcome with a reason; **Use it** fills both
   in, still editable. What was sent to the model is shown.
6. **Close the sprint.** Carry out the decisions in GitLab, then **Close <sprint> in GitLab**
   (#448), once nothing's left open in it: the milestone is closed, and every page (Get ready,
   Retro, Review, the Roadmap, Health) moves on to the next sprint, yours at once and
   teammates' when their sprint list next refreshes (a few minutes). A milestone closed in
   GitLab directly does the same. A milestone of a parent group is shared with other teams,
   so it's closed there, not from here. See what slipped on the roadmap,
   and copy the written summary for stakeholders who weren't there (or export it into the
   milestone's description). What's next follows.

Follow-ups with owners and dates are the retro's (#417): who does what next is agreed there.
The agenda's follow-ups step and the summary's follow-ups section are gone with them.

**2. Retro (~30 min).** The team only. The session page has no steps to tick for it (#450): the
retro page runs its own. See [How to run a retro](retro.md): check last retro's
actions, read the notes written beforehand, group and vote, discuss the top few, agree actions
with owners.

**3. Backlog refinement (optional, ~20 min).** Not in the default agenda (#357): refinement is
the team's work during the sprint, and the panel below is in every session anyway. A team that
refines in the session adds it back: **Edit agenda → Add Backlog refinement** (as it ships, with its steps; save it as the team's agenda to keep it).

The **Backlog refinement** panel lists the tickets proposed for the next sprint (its plan's
order, or its milestone's tickets), those flagged in the review, and (when your team sorts issues
into the backlog, #339) the backlog's issues, and says plainly what each
still lacks: a description saying why, acceptance criteria (a task list), an estimate, a
priority. What counts as ready is the team's (Settings → Sprints → Ready for a sprint).

Most of refinement happens **before the session** (#349), on the Review's **Refine next sprint** step (Rituals → Review, step 2; #428): everyone
in the team goes through the issues and fixes what each lacks (**Edit**: title, description,
estimate, priority, assignee, due date), and creates the ones that don't exist yet (**New
issue**, in the backlog or the next sprint, its description started as Why / Acceptance
criteria). Everything is saved to GitLab as the person, so GitLab's own permissions apply. In the
session, this part is a short check of what's still not ready.

1. Present the tickets proposed for the next sprint.
2. For each: why we're doing it, its link to the goal and roadmap, acceptance criteria (its
   definition of done), actions needed (**Add a note** comments on the ticket), an estimate
   from whoever will do it.
3. Ask for other tickets to discuss or add.
4. Set priorities; **Mark ready** the ones that are (it adds the team's Ready label).
5. No estimate yet? With planning assistance on, each such ticket has **Suggest an estimate**
   (#380), and **Suggest estimates** above the tickets asks about all of them at once (#341),
   from each ticket and how long this sprint's finished ones took. Each suggestion shows on its
   own ticket: adjust the days if you disagree, then **Set in GitLab**, or **Discard** it. The
   person doing the work has the last word: a ticket's assignee can ask about and set their
   own, picking from two or three options (each with what it assumes) or typing their own, and
   confirms they can meet it before it's set (#392). Through the API an assignee may also
   replace an estimate already there, by saying which one they saw (`replaces`), so one set
   meanwhile is never overwritten; a lead sets only tickets without one.
6. An estimate someone else set (in GitLab or here) is flagged on the ticket for its assignee
   to confirm (#408): "Estimate 2 days set by Jordan: yours to confirm, if you can meet it".
   OpenRituals reads who set it from the ticket's history in GitLab. The assignee presses
   **Confirm 2 days**, or sets their own; Get ready lists the ones waiting on you. A confirmed
   estimate changed again by someone else is flagged again. Nothing is written to GitLab.

**4. Sprint Planning (~30 min).** See [How to run sprint planning](planning.md): recap the product
goal, close the last sprint (rollovers and accomplishments), set the sprint goal, check
capacity, pick from Ready within capacity, then estimate, assign, check the workload and start
the sprint (written to GitLab).

The lead can change the parts, times and steps (**Edit agenda**), and make that agenda the
team's for new sessions.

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
