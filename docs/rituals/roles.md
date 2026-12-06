# Roles and the order of things

Rituals work when everyone knows what's theirs to do, and what has to happen before what. This
page says both. It follows Scrum's roles, kept light for small teams.

## Who does what

| Role                                       | Responsible for                                                                                                                                                                                                                            |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Lead** (product owner and facilitator)   | The product goal, and the backlog: what's in it and in what order. Facilitating the rituals: the sprint session, the retro's steps, approving actions. Preparing the review, and inviting stakeholders or summarising for them.            |
| **Developers** (everyone else in the team) | Refining and estimating the likely tickets, and adding the technical tickets they know are needed (follow-ups, tech debt, a spike's next step). Planning how the work gets done, and doing it. Their own standups, ticket status and time. |
| **Stakeholders** (people the work is for)  | The review: seeing what was delivered and saying what matters most next. They don't take part in the retro.                                                                                                                                |

In OpenRituals each person has **roles** (#298): product owner, facilitator, developer,
stakeholder. By default they come from GitLab: Maintainers and Owners are product owner and
facilitator, everyone else is a developer. A team can count its GitLab Reporters and Guests as
stakeholders instead (one setting), and a lead can set anyone's roles, both in
**Settings → Team & people**: for a team where the product owner and the facilitator are
different people, say. Roles choose who's asked to do what: the get-ready checklist's product
owner items go to the product owner. **Stakeholders** are left out of standups, capacity and the
retro, and can still sign in and see the review.

A lead who doesn't build (an opportunistic product owner, a facilitator from another team) is
still asked for standups and counted in capacity by default. Turn on **Standups and capacity are
for developers only** (Settings → Team & people, #313) and anyone without the developer role isn't
asked for standups (unless they choose their own standup days) or counted in capacity; work
assigned to them still shows. Give a lead who also builds the developer role too. For one person
alone, set their standup days to none and a working pattern with no days instead.

What people may do stays GitLab's: changing the team's settings, moving the retro and the session
on, marking tickets Ready and approving actions take a GitLab Maintainer or Owner. Anyone can add
tickets to the backlog; the product owner decides their order.

## What comes before what

1. **The backlog in order** (lead). The likely tickets for the next sprint, most important at the
   top, about one or two sprints' worth. In OpenRituals: the next sprint's milestone, or its
   plan, in order.
2. **Refinement** (developers, with the lead). The tickets near the top made ready: why it
   matters, acceptance criteria, a rough estimate, split if too big. Developers add the
   technical tickets they know are needed. **Refinement** lists the proposed tickets with what
   each still lacks, and hints.
3. **A draft sprint goal** (lead), from the product goal and the top of the backlog. It's a
   draft: it helps focus refinement, and Planning sets the real one.
4. **The review** (everyone, stakeholders invited). What was delivered, then what's next: the
   refined candidates, in order, against the team's capacity. Stakeholders say what matters most;
   the lead decides the order.
5. **The retro** (the team only). Its actions are known before planning when it's held first
   (the day before the session, say).
6. **Planning** (the team). The sprint goal is set here, from the ordered, ready tickets and the
   retro's actions, and the team commits to what fits.

The sprint goal doesn't need to exist before refinement: refinement needs the product goal and the
backlog's order. The get-ready checklist on Today (and **Get ready** under Rituals) puts these
steps in front of whoever they're for in the days before the session.
