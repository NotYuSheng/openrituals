# Draft parity and accessibility check (#78)

Each screen next to its design draft, after the rebuild on the UI kit (#78). The drafts are
the artboards of the design canvas, rendered with their own sample data. The app runs
against the sample GitLab (Alex, Sam, Jordan).

The drafts have phone artboards only for Today, Standup and the Roadmap; the other screens'
390 px images show the app alone. The one deliberate change from the drafts is navigation:
a left sidebar instead of the top bar with page tabs (#88).

- **roadmap**: [1440 px](roadmap-1440.png) · [390 px](roadmap-390.png)
- **health**: [1440 px](health-1440.png) · [390 px](health-390.png)
- **calendar**: [1440 px](calendar-1440.png) · [390 px](calendar-390.png)
- **availability**: [1440 px](availability-1440.png) · [390 px](availability-390.png)
- **planning**: [1440 px](planning-1440.png) · [390 px](planning-390.png)
- **retro**: [1440 px](retro-1440.png) · [390 px](retro-390.png)
- **session**: [1440 px](session-1440.png) · [390 px](session-390.png)
- **settings**: [1440 px](settings-1440.png) · [390 px](settings-390.png)
- **today**: [1440 px](today-1440.png) · [390 px](today-390.png)

## Accessibility

Checked in Chromium on every page at 1440 px and 390 px:

- [axe-core](https://github.com/dequelabs/axe-core) 4.10 with the rules `color-contrast`
  (4.5:1), `target-size`, `label`, `button-name`, `link-name`, `select-name`,
  `aria-allowed-attr`, `aria-required-children`, `duplicate-id-aria`, `nested-interactive`
  and `region`;
- keyboard: Tab from the top through up to 60 stops, checking each focused element shows a
  focus outline or ring.

| Page         | Width   | axe violations | Tab stops | Stops without a ring |
| ------------ | ------- | -------------- | --------- | -------------------- |
| today        | 1440 px | none           | 25        | 0                    |
| roadmap      | 1440 px | none           | 35        | 0                    |
| health       | 1440 px | none           | 26        | 0                    |
| calendar     | 1440 px | none           | 25        | 0                    |
| planning     | 1440 px | none           | 60+       | 0                    |
| retro        | 1440 px | none           | 60+       | 0                    |
| session      | 1440 px | none           | 51        | 0                    |
| availability | 1440 px | none           | 60+       | 0                    |
| settings     | 1440 px | none           | 16        | 0                    |
| today        | 390 px  | none           | 19        | 0                    |
| roadmap      | 390 px  | none           | 30        | 0                    |
| health       | 390 px  | none           | 40        | 0                    |
| calendar     | 390 px  | none           | 19        | 0                    |
| planning     | 390 px  | none           | 60+       | 0                    |
| retro        | 390 px  | none           | 50        | 0                    |
| session      | 390 px  | none           | 45        | 0                    |
| availability | 390 px  | none           | 60+       | 0                    |
| settings     | 390 px  | none           | 20        | 0                    |

44 px targets are also set in the kit itself (`button`, `input`, menu items, dialog close
buttons) and checked per screen in each rebuild PR.
