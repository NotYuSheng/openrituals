# How to run a retro

## What it's for

A retro is how a team gets better at working together: **what to keep, what to change, what to
try**, then a few concrete actions that someone owns. The point isn't the conversation; it's the
actions that come out of it, and checking next time that they happened.

|              |                                                                                        |
| ------------ | -------------------------------------------------------------------------------------- |
| **Who**      | The team only (no managers watching, unless they're part of the team)                  |
| **When**     | Every sprint, or every few (the team's cadence sets it); usually in the sprint session |
| **How long** | About 30 minutes                                                                       |

## Before you start

Write your cards beforehand (it's on the [prep checklist](../architecture.md#getting-ready-for-the-next-ritual)
on Today), so the time together is spent on what matters, not on writing. Not sure where to start? The write step
has a few prompts for each column, and if your team turned on assistance for retros, **Help me
write my notes** drafts cards from your own standups and tickets: only you see them, and you
edit, add or discard each one.

Agreeing on how the team uses its issues is a common topic: the Retro page links to
[what each status means](issues.md), to open together.

## Running it in OpenRituals

A team can **write first** instead (Settings → Retros & sessions → "The retro's first two
steps", #374): the retro opens on **Write**, so everyone writes their cards on their own before
the session, and the session starts with **last retro's actions**, together. A lead opens the
retro early for that (Get ready reminds leads). The other steps are the same either way.

For such a retro the steps are grouped as **Before the session · on your own** (Write) and **In
the session · together** (the rest), and the current step's guide starts with a banner saying
which, with the retro's day ("by the retro on Tue 8 Dec", #376). Before that day, a lead moving
the retro from Write into the session's steps is asked first, and those steps say they're meant
to be done together then; they still work, for a team that starts early on purpose.

One retro at a time (#457): while the earlier sprint's retro isn't committed and that sprint's
milestone is still open, a later sprint's retro takes no cards. It says which retro comes first,
with a button to open it, and the Retro page opens on the oldest retro still to be run. So on
the day the next sprint starts, nobody writes in the wrong one.

The steps show in order at the top, numbered; under them, the open step says what it is, what
it's for and what to do (#289).

By default the steps are **tabs** (#413): anyone opens any step, and nobody else's screen
changes, as for a team in one room or on a shared screen. Each step's actions work on it until
the retro is committed: write your cards, or remove one nobody has voted on, decided, or
grouped yet, go through last retro's actions, group,
decide or vote, propose actions. Only what has to happen for everyone at once is a lead's
button: **Reveal the cards** (when cards are hidden while written), **End voting** (dot votes,
to show the totals) and committing. In the sidebar, **Before the session → Retro** opens Write
and **In the session → Retro** opens the session's first step.

A team on its own screens can have **the lead move everyone's screen from step to step**
instead (Settings → Retros & sessions); each retro keeps the way it opened with. Then the steps
show the done ones ticked, each step's actions work only on the step the retro is on, and the
lead moves the retro on by pressing a step. To keep a step from running over, the lead can **timebox** it with a shared
timer, which starts at that step's suggested length (last actions 5 minutes, write 7, vote 3,
actions 10): start it, then pause, resume, add or take five seconds, change its length (the time
already used still counts) or stop it. Everyone sees the time left. The steps:

1. **Last retro's actions.** What was agreed last time, each as a card with its owner and the
   card it came from, and whether its GitLab issue is done now. Before the retro, everyone says in
   Get ready how each one went (done, partly, not done or not sure, with a note, #594); the card
   shows who said what, in an anonymous retro too. Talk about the ones that aren't done;
   the lead marks each **Done**, **Bring forward** (it joins this retro's actions) or **Drop**.
2. **Write.** Everyone adds cards to **Keep**, **Change** and **Try**. Cards show their author
   unless the team makes retros anonymous (Settings → Retros & sessions; a lead can change it
   during a retro), and others' cards stay hidden until voting (unless the team shows them while
   writing: Settings → Retros & sessions, #394), so nobody is
   swayed by what's already there. Under the board, **What happened in <sprint>** (#459, #589)
   sums the sprint up, to give ideas for cards: planned tickets finished, tickets added after it started (when the sprint's plan is committed:
   a plan saved again after committing goes back to draft, and then it isn't shown until it's
   committed again), tickets carrying over, and days logged of estimated. Then **Questions to
   think about** asks only about what stands out, each question folded over what's behind it: tickets
   that took at least half as long again as estimated, tickets added during the sprint, the
   unfinished ones, standup days marked amber or red with what the person said would help, and
   blockers raised in standups, and each of Health's warnings with the tickets behind it. In an
   anonymous retro, the rough days and blockers don't say whose they were. **Mine** shows the same for your own tickets and standups. Nothing
   in it says who didn't post a standup. **Start a card** opens one in the column you pick, as What
   (the fact) / So what / Now what, for you to finish.
3. **Vote.** Each person has three votes for the cards that matter most. Meanwhile the lead
   groups cards that say the same thing.

   Or, for a team in one room (Settings → Retros & sessions → **Decide together**, #345), the
   step is **Decide**: someone presents each card, the team talks it through, and the facilitator
   presses **Commit** or **Drop** for what the team decided (#458): whether the team acts on the
   card, not whether it agrees with it. Everyone sees it at once, and committed cards come first.
   A committed card's Now what (else its words) is the action, so it isn't repeated: the card
   shows who owns it (whoever wrote it when the board shows writers, else the team) and its due
   date (#476). An action reworded since (through the API, say) shows its own words.
   The actions brought forward at **Last retro's actions** are on the board too, as cards in the
   column of the card each came from (Change when it came from none), marked **Brought forward**:
   the team commits to each again or drops it. Each card's footer holds grouping and the
   decision; **Edit** is the pencil at its corner.

4. **Actions** (dot votes only). Turn the top cards into actions, each with an owner and a due
   date.

   A team that decides together does this at **Decide** instead (#398): a lead (or the card's
   author) refines a card's words with **Edit**, and pressing **Commit** makes the card's
   "Now what" its action (#409). Whoever wrote the card owns it (#411); an anonymous card's
   action is the team's. There is nothing to fill in. Dropping or clearing the decision
   takes the action back, unless its words were changed: then it stays in the **Commit** box
   for the team to drop. Every action comes from a card or from the last retro, so there's no
   adding one that no card says. The Commit box under the board says what committing keeps
   ("Committing keeps 3 actions: 2 from cards, 1 brought forward") and holds the commit button.
   Brought-forward actions keep their owner.
5. **Done.** A lead presses **Commit to these actions and finish**: the actions are kept, with
   their owners, and the retro says it's complete, with a link to the sprint
   session. They come back at the start of the next retro, to say how each went. A team can
   also have them filed as GitLab issues, labelled `retro` (Settings → Retros & sessions; off by
   default, and it needs the `api` scope). A team that votes with dots and files issues approves each action at the Actions
   step (**Approve: create the issue**, or **Drop**), then moves to **Done**, which waits until
   every action is approved or dropped.

```{image} ../screenshots/retro.png
:alt: The retro board with Keep, Change and Try columns, votes, and actions with owners
```

## Writing a good card

A useful card says what happened, what it meant, and what to do about it: the **What / So
what / Now what** debrief from [Liberating Structures](https://www.liberatingstructures.com/what-so-what-now-what/).

- **What:** an observable fact, specific enough that others recognise it. "Reviews of the
  parser waited two days", not "reviews were slow".
- **So what:** its effect on the team, the work or the sprint. "So the parser slipped to the
  next sprint."
- **Now what:** the next step. For Keep, what to keep doing; for Change, what to change; for
  Try, what to try. "Book review time at Planning."
- **One point per card**, so cards can be grouped and voted on.
- **Blameless:** about the work and the process, never a person's fault.

OpenRituals frames cards this way: a card started from the sprint's data fills in What, and
with assistance on, **Refine** and **Help me write my notes** write all three from what you
gave them, leaving a part empty rather than making it up.

## What good looks like

- **Two or three actions**, not ten, each with an owner and a date.
- Next retro **starts with them**, and most are done.
- People say what's actually bothering them, which anonymous cards make easier.

## Common pitfalls

| Pitfall                                           | What helps in OpenRituals                                    |
| ------------------------------------------------- | ------------------------------------------------------------ |
| The same complaints every sprint, nothing changes | Actions become GitLab issues; the next retro opens with them |
| A few voices dominate                             | Anonymous cards and everyone's own three votes               |
| Too many actions, none done                       | Voting picks the few that matter; each action needs an owner |
| Writing cards eats the meeting                    | Cards written beforehand, from the prep checklist            |

See also: [Retro](../architecture.md#retro).
