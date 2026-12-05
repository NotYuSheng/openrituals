# Draft parity and accessibility check (#78)

Each screen next to its design draft after the rebuild on the UI kit (#78). The drafts are
the design canvas's artboards, rendered with their own sample data. The app runs against
the sample GitLab (Alex, Sam, Jordan). Phone captures set the bottom tab bar and the sticky
post bar static, so they cover nothing.

- **today**: [1440 px](today-1440.png) · [390 px](today-390.png)
- **standup**: [1440 px](standup-1440.png) · [390 px](standup-390.png)
- **roadmap**: [1440 px](roadmap-1440.png) · [390 px](roadmap-390.png)
- **health**: [1440 px](health-1440.png) · [390 px](health-390.png)
- **calendar**: [1440 px](calendar-1440.png) · [390 px](calendar-390.png)
- **availability**: [1440 px](availability-1440.png) · [390 px](availability-390.png)
- **planning**: [1440 px](planning-1440.png) · [390 px](planning-390.png)
- **retro**: [1440 px](retro-1440.png) · [390 px](retro-390.png)
- **session**: [1440 px](session-1440.png) · [390 px](session-390.png)
- **settings**: [1440 px](settings-1440.png) · [390 px](settings-390.png)

Today and Standup are one page (`/today` and `/rituals/standup` render the same standup);
both are captured, and both sit next to the Standup draft on desktop.

## Known differences from the drafts

- **Navigation:** a left sidebar with every page replaces the top bar with page tabs (#88).
- **Phone Today:** the draft is a dashboard ("Post your standup", "Waiting for you", "Your
  tickets"); the app shows the standup form until the dashboard's "Waiting for you" can
  be built on drafts (#31) and #35.
- **Standup "Not working today":** the draft's checkbox is gone. Being away comes from
  Availability, and the form says so (#92).
- **Settings:** the draft's Edition features table waits on edition detection (#4).
- **Phone drafts** exist only for Today, Standup and the Roadmap; the other screens' 390 px
  images show the app alone.

## Accessibility

[`scripts/ui-audit.mjs`](https://github.com/NotYuSheng/openrituals/blob/main/scripts/ui-audit.mjs) makes these captures and checks, in
Chromium, every page at 1440 px and 390 px:

- **axe-core 4.10:** `color-contrast` (4.5:1), `label`, `button-name`, `link-name`,
  `select-name`, `aria-allowed-attr`, `aria-required-children`, `duplicate-id-aria`,
  `nested-interactive` and `region`.
- **44 px targets:** every visible control measured against 44 x 44 px; a control's label
  counts toward its target, and links inside running text are exempt (as in WCAG).
  (axe's own `target-size` rule only checks 24 px, so it isn't used for this.)
- **Focus visibility:** Tab from the top until focus comes back round, checking every stop
  shows a focus outline or ring.

| Page         | Width   | axe violations | Under 44 px | Tab stops | Stops without a ring |
| ------------ | ------- | -------------- | ----------- | --------- | -------------------- |
| today        | 1440 px | none           | 0           | 25        | 0                    |
| standup      | 1440 px | none           | 0           | 25        | 0                    |
| roadmap      | 1440 px | none           | 0           | 35        | 0                    |
| health       | 1440 px | none           | 0           | 26        | 0                    |
| calendar     | 1440 px | none           | 0           | 25        | 0                    |
| planning     | 1440 px | none           | 0           | 98        | 0                    |
| retro        | 1440 px | none           | 0           | 56        | 0                    |
| session      | 1440 px | none           | 0           | 51        | 0                    |
| availability | 1440 px | none           | 0           | 106       | 0                    |
| settings     | 1440 px | none           | 0           | 16        | 0                    |
| today        | 390 px  | none           | 0           | 19        | 0                    |
| standup      | 390 px  | none           | 0           | 19        | 0                    |
| roadmap      | 390 px  | none           | 0           | 30        | 0                    |
| health       | 390 px  | none           | 0           | 20        | 0                    |
| calendar     | 390 px  | none           | 0           | 38        | 0                    |
| planning     | 390 px  | none           | 0           | 92        | 0                    |
| retro        | 390 px  | none           | 0           | 50        | 0                    |
| session      | 390 px  | none           | 0           | 45        | 0                    |
| availability | 390 px  | none           | 0           | 200       | 0                    |
| settings     | 390 px  | none           | 0           | 10        | 0                    |

The focus pass shows focus is visible everywhere; it does not test operating each control.
Using controls from the keyboard (dialogs and Escape, the menu drawer, radio groups with the
arrow keys) was checked per screen in each rebuild PR.
