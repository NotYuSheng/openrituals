# How to run a sprint health check

## What it's for

A health check answers one question: **will we deliver what we planned?** It compares what
people say (the colour they report in their standup) with what the tickets say (overdue work,
load against the days people have left, blocked tickets), so a risk is talked about while
there's still time to act.

|              |                                                               |
| ------------ | ------------------------------------------------------------- |
| **Who**      | The lead, and anyone who wants to see where the sprint stands |
| **When**     | A couple of times a week, and before the sprint session       |
| **How long** | Five minutes                                                  |

## Running it in OpenRituals

1. **Open Health** for the sprint. It shows how many working days are left and when the sprint
   ends.
2. **Read each person's card:** the colour their tickets suggest (from dates and capacity), with
   the reasons, next to the colour they reported.
3. **Look for mismatches.** "Mismatch: worth a check-in" means someone reported green while
   their tickets say amber or red (or the other way round). That's a conversation, not a verdict.
4. **Act on the reasons:** an overdue ticket needs a new date or help; an overloaded person
   needs work moved; a blocked ticket needs the blocker named.
5. **Check standups this sprint:** for each person, how many of the days they were expected they
   posted (and how many late), and which days they missed. Days before the team
   started posting standups in OpenRituals don't count.
6. **Share it** if your team wants it in the standup thread: **Copy summary for standup thread**.

```{image} ../screenshots/health.png
:alt: Health for the sprint: each person's computed colour with reasons, next to the colour they reported
```

## What good looks like

- Mismatches are talked about the same day, kindly: "your tickets look tight, what's up?"
- Reasons lead to a change: a date moved, a ticket reassigned, a blocker cleared.
- By the end of the sprint, nobody is surprised.

## Common pitfalls

| Pitfall                                  | What helps in OpenRituals                                                               |
| ---------------------------------------- | --------------------------------------------------------------------------------------- |
| Using the colours to blame people        | The computed colour comes with its reasons, so the talk is about the work               |
| Tickets without dates or estimates       | They're in their person's row on the Roadmap with what to set, and in Planning's checks |
| Time off not entered, so load looks fine | Capacity comes from working patterns (Availability), time off (Calendar) and holidays   |
| Thresholds that don't fit the team       | Leads set them in Settings → Health signals                                             |

See also: [Computed RAG](../architecture.md#computed-rag).
