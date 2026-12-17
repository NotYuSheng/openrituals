import {
  DEFAULT_STATUS_LABELS,
  type DueDateMeans,
  type Sprint,
  type SprintItem,
  type StatusLabels,
} from "@openrituals/shared";
import { hiddenSet, isOverdue, personOf, spanOf, statusOf } from "./roadmapLayout.js";

/**
 * A Mermaid gantt chart of the sprint, grouped by person, for pasting into a GitLab milestone
 * description (GitLab renders ```mermaid blocks natively, on Free too).
 *
 * Task states: closed/done → `done`; in progress or review → `active`; open and past due →
 * `crit` (combined with `active` when work has started). Tickets without a due date are left
 * out; tickets without a start date start at the sprint start. Where the due date means finished
 * (#533), open tickets run from their start date to today, as on the Roadmap.
 */
export function toMermaid(
  sprint: Sprint,
  today: string,
  items: SprintItem[] = sprint.items,
  statusLabels: StatusLabels = DEFAULT_STATUS_LABELS,
  /** Accounts that aren't people (#132): grouped as the Roadmap groups them. */
  notPeople: readonly string[] = [],
  dueDateMeans: DueDateMeans = "plan",
): string {
  const span = (i: SprintItem) => spanOf(i, sprint.milestone.startDate, today, dueDateMeans);
  const hidden = hiddenSet(notPeople);
  const lines = [
    "```mermaid",
    "gantt",
    `  title ${clean(`${sprint.milestone.title} (${sprint.group})`)}`,
    "  dateFormat YYYY-MM-DD",
    "  axisFormat %d %b",
  ];

  // Keyed by username (unique), shown by name; "" = unassigned, listed last.
  const byPerson = new Map<string, { name: string; items: SprintItem[] }>();
  for (const item of items) {
    if (!span(item)) continue;
    const person = personOf(item, hidden);
    const key = person ? `@${person.username}` : "";
    const entry = byPerson.get(key) ?? {
      name: person?.name || person?.username || "Unassigned",
      items: [],
    };
    entry.items.push(item);
    byPerson.set(key, entry);
  }
  const people = [...byPerson.entries()].sort(([ka, a], [kb, b]) =>
    ka === "" ? 1 : kb === "" ? -1 : a.name.localeCompare(b.name) || ka.localeCompare(kb),
  );

  let n = 0;
  for (const [, person] of people) {
    lines.push(`  section ${clean(person.name)}`);
    const sorted = person.items.sort((a, b) =>
      (a.startDate ?? "").localeCompare(b.startDate ?? ""),
    );
    for (const item of sorted) {
      const s = span(item);
      if (!s) continue;
      const due = s.to;
      // Never start after the due date: Mermaid can't draw a negative bar.
      const start = earlier(s.from, due);
      const tags = taskTags(item, today, statusLabels, dueDateMeans);
      const label = clean(`${shortRef(item)} ${item.title}`);
      // Mermaid end dates are exclusive: add a day so the due date is included.
      lines.push(`    ${label} :${[...tags, `t${++n}`, start, addDay(due)].join(", ")}`);
    }
  }
  if (n === 0)
    lines.push(
      "  section No dated tickets",
      "    Nothing to show :milestone, m0, " + today + ", 0d",
    );
  lines.push("```");
  return lines.join("\n");
}

function taskTags(
  item: SprintItem,
  today: string,
  map: StatusLabels,
  means: DueDateMeans,
): string[] {
  const status = statusOf(item, map);
  if (status === "done") return ["done"];
  const tags: string[] = [];
  // Blocked work is critical too: Mermaid has no "blocked" tag. Waiting work past its date
  // isn't (#273): its date waits on someone else.
  if (isOverdue(item, today, map, means) || status === "blocked") tags.push("crit");
  if (status === "in_progress" || status === "review") tags.push("active");
  return tags;
}

/** "core#5" rather than "my-team/core#5", to keep labels short. */
const shortRef = (item: SprintItem) => `${item.projectPath.split("/").at(-1)}#${item.iid}`;

/**
 * Mermaid gantt treats ":" as the task/metadata separator and "#123;" as an entity code, and a
 * backtick could close the Markdown fence. Dropping ":", ";" and "`" handles all three.
 */
const clean = (s: string) => s.replace(/[:;`]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);

const earlier = (a: string | null, b: string) => (a && a <= b ? a : b);

function addDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
