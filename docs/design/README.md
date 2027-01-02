# Screens

Design drafts exist for every screen below (desktop at 1440 px, phone at 390 px). They use
a sample team: Alex and Sam (part-time) and Jordan (lead).

## Navigation

Top bar: product name, team switcher, three sections (**Sprint**, **Rituals**, **Team**),
sync status, Agents inbox (with a badge for pending drafts), Settings, avatar. Each section
shows its pages as tabs underneath. On phones, a bottom tab bar:
**Today · Sprint · Rituals · Team · Inbox**.

## Sprint

- **Roadmap.** Swimlanes by person; one row per ticket; bar from start to due date; a
  hatched tail from a missed due date to today; leave and exams on each person's row;
  today and sprint-end markers. Filter chips: overdue, need dates, no status label, not
  started past start date. Tickets that can't be drawn (no dates) are in their row, saying what to set. Copy as
  Mermaid. Phone: list grouped by person with a mini timeline per ticket.
- **Health.** Per person: reported RAG vs RAG from tickets with reasons; estimated work vs
  available days vs days left; strip of remaining days with time off. "Needs attention"
  table with a suggested fix. The RAG rules are shown and configurable.
- **Calendar.** Month grid with starts, due dates (open-and-past-due highlighted), leave,
  and sprint dates. Subscribe as .ics.

## Rituals

- **Standup.** Pick the tickets you touched; done / next / blockers; "Will your due dates
  hold?" Green / Amber / Red with a suggestion from your tickets; "not working today";
  optional post to team chat and comments on the tickets. Team feed with a five-day record
  where days off are not counted as missed.
- **Planning.** Steps: goal → capacity → pick tickets → assign & dates → drop order →
  write to GitLab. Per-person load bar with an 80% line. Tickets without dates are flagged.
  Checks must pass before closing; all GitLab changes are reviewed before writing.
- **Retro.** Phases (last actions, write, vote, actions), timer, hidden authors, three votes
  each, facts from the sprint's data that can become cards, Keep / Change / Try columns.
  Actions become GitLab issues with an owner and due date.
- **Sprint session.** Timed agenda; planned vs delivered built from GitLab; goal met /
  partly / not; a decision per ticket (close, move, back to backlog); notes; present mode;
  export to the milestone description.

## Team

- **Availability.** People × working days grid: working, not a working day, leave, exam,
  study, course, public holiday. Working patterns (part-time days). Add-time-off form that
  shows the capacity impact. Holiday import.
- **Reviews.** Open MRs with waiting time against the team target, pipeline, open threads,
  size and next step. Reviewer time off pauses the clock; set a backup reviewer.

## Agents and settings

- **Agents.** Drafts waiting for approval (approve / edit / reject), connect command for MCP,
  links to `/openapi.json`, `llms.txt` and `AGENTS.md`, scoped tokens, audit log.
- **Settings.** GitLab connection and detected edition, status label mapping, team rules,
  and the Free vs paid feature table.
- **Today (phone).** Post-your-standup button, items waiting for you, your tickets with the
  suggested RAG, who has posted today.
