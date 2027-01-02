# How to run a standup

## What it's for

A standup keeps the team in step day to day: what moved, what's next, and above all **who needs
help**. It isn't a status report to a manager; it's how teammates find out, early, where they
can unblock each other. In OpenRituals the standup is **written**, so it works across time zones
and part-time days, and nobody has to sit through a meeting to read three lines.

|              |                                                                  |
| ------------ | ---------------------------------------------------------------- |
| **Who**      | Everyone in the team, on their standup days                      |
| **When**     | Each working morning, before the team's deadline (if it has one) |
| **How long** | Two minutes to write; a few to read the team's                   |

## Running it in OpenRituals

1. **Open Today.** Your update is the first thing there when it's due. On days you're off (time
   off, a holiday, not one of your standup days) it says so and doesn't count as missed.
   Interrupted halfway? **Save as draft** keeps what you've written for the day, seen only by
   you; it comes back when you open the form again, on any device, and posting removes it
   (#440). **Discard draft** throws it away.
2. **Tick the tickets you touched.** They come from GitLab: your issues in the sprint and your
   merge requests. Typing `#` or `!` in any field suggests them too. Mark each **Last update**,
   **Doing next** or both. By default (#491) an update needs a ticket for each: what got done
   and what's next. Post without one and you're asked (#493): **Pick a ticket**, or **Post
   anyway** for work that isn't on a ticket (a meeting, support, training), and the team sees
   **Not on a ticket** on that part. A lead can turn the rule off in Settings → Standups →
   What an update must say.
3. **Answer three questions:**
   - _Done since last update_: what you finished or moved forward ("Merged the login fix
     (core#12); load test ran").
   - _Doing next_: what you'll work on before the next update.
   - _Blockers_: anything in the way. Leave it empty if nothing is.

   Each field shows how much you've written against its limit (10,000 characters; 20,000 for
   notes; 5,000 for replies and comments), and turns red when you reach it (#504).

4. **Say whether your due dates will hold:** green (they hold), amber (one may slip, or you're
   unsure), red (a commitment won't make it). Your tickets' own colour is shown next to it, so a
   difference is easy to spot.
5. **Amber or red? Say what would help.** The third field becomes _What would help_, and the
   update shows on everyone's Today as an ask. Name who and by when: "Review of core#6 from
   @jordan by Monday".
6. **Post.** Optionally to the team's chat, and as a comment on the tickets you picked.

Off tomorrow morning, or want the next update ready now? Go to that day with the **next** arrow
or the date box (#482): they reach two weeks ahead whatever days you work (#513), and a day
you work opens your update for it. A day you don't work says so, with **Write one anyway**: that
update posts on its day all the same. Or pick a day under today's update and press **Write it now**: it takes
you to that day, the same form. That works even before today's is posted (#474), and even when
your own standup days are none (#478). Only you see it until that day starts; then it posts.
Today and the Standup page both list what you've written ahead, to edit or delete; on its day,
the update has its Delete too. What you type for one day stays while you look at another.

On a day that isn't one of your standup days, the page doesn't show an empty form for today:
just a line with **Post one anyway**, beside the offer to write ahead.

Forgot a day, or need to correct an update? Go back with the arrows, or pick the day in the
date box next to them (#452). Within the team's days back (14 unless a lead changes it in
Settings → Standups) you can post for that day or change what you posted. It shows when it was
posted and isn't sent to chat or the tickets, and your newest update stays what Health shows
for the sprint.

Then read the team's: **Team today** lists who's blocked or asking for help first (anyone whose
update names a blocker, with a red **Blocked** tag, whatever their status; "None" or "n/a" doesn't
count), then who posted and who hasn't. In an update, a blocker comes first, in a coloured box
(#564). Open an update to reply, react, or offer help.

Something for the whole team rather than one person's update (start writing retros, a mid-sprint
check)? Write it in the **Team conversation**, its own page under Sprint or the round button at the
bottom right of any page (#323, #557). Everyone can answer and react; @mention someone and they're told, and
whoever you answer is told too. Each sprint has its own conversation: go back to a day in an
earlier sprint and the panel shows that sprint's, to read back, answer and react (#484). A new
message goes to the current sprint's conversation: its form shows only there.

A screenshot or a log helps? **Attach a file** by the box (#506), or paste or drop it in: an
image shows as a picture that opens full size, a Markdown file (.md) opens in the app to read, and
anything else is a file to download. It works in
updates, replies and comments, and the team conversation, where the instance has storage and the
team allows it (Settings → Attachments says how large, how many and which kinds). Only the
team's people can open them. Files are kept for the team's set time, then show as expired.

```{image} ../screenshots/guide-update.png
:alt: Sam's update on its own page: the update, then Jordan's replies, offers of help and who has seen it
```

```{image} ../screenshots/guide-standup.png
:alt: The Standup page for Sam: the guide's link, replies on Sam's update, Sam's posted update, and the update for the next standup day
```

## What good looks like

- **Specific:** tickets by number, outcomes not activity ("core#12 merged", not "worked on
  the parser").
- **Honest colours:** amber early beats red late. Amber is a normal, useful thing to say.
- **Asks get answered the same day.** When Sam is amber and asks Jordan for a review, Jordan
  offers help (**I'll help**) or replies, and Sam sees it on Today.
- **Short.** Three lines and the tickets. Detail goes in the ticket or a reply.

## Common pitfalls

| Pitfall                                          | What helps in OpenRituals                                                                               |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| The standup becomes a status report nobody reads | Updates show on teammates' Today with what's new to them; asks for help come first                      |
| Everything is always green                       | Your tickets' colour sits next to yours; Health shows a mismatch as worth a check-in                    |
| Asks for help get lost in a chat thread          | An amber or red update is an ask on everyone's Today until someone offers help                          |
| People forget, or post late                      | Reminders on your phone or in the team chat, a posting deadline with late notices (Settings → Standups) |
| A busy morning means no update                   | Write it the day before for your next standup day; it posts when that day starts                        |
| Vague updates ("worked on stuff")                | Picking tickets links them; **Tidy up** (if your team turned on assistance) suggests a clearer version  |

See also: [Standups](../architecture.md#standups) in the architecture notes.
