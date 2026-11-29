import type { Sprint, SprintItem } from "@openrituals/shared";
import { statusOf } from "./roadmapLayout.js";

/**
 * A Mermaid gantt chart of the sprint, grouped by person, for pasting into a GitLab milestone
 * description (GitLab renders ```mermaid blocks natively, on Free too).
 *
 * Task states: closed/done → `done`; in progress or review → `active`; open and past due →
 * `crit` (combined with `active` when work has started). Tickets without a due date are left
 * out; tickets without a start date start at the sprint start.
 */
export function toMermaid(sprint: Sprint, today: string): string {
  const lines = [
    "```mermaid",
    "gantt",
    `  title ${clean(`${sprint.milestone.title} (${sprint.group})`)}`,
    "  dateFormat YYYY-MM-DD",
    "  axisFormat %d %b",
  ];

  const byPerson = new Map<string, SprintItem[]>();
  for (const item of sprint.items) {
    if (!item.dueDate) continue;
    const name = item.assignees[0]?.name ?? "Unassigned";
    byPerson.set(name, [...(byPerson.get(name) ?? []), item]);
  }
  const people = [...byPerson.keys()].sort((a, b) =>
    a === "Unassigned" ? 1 : b === "Unassigned" ? -1 : a.localeCompare(b),
  );

  let n = 0;
  for (const person of people) {
    lines.push(`  section ${clean(person)}`);
    const items = (byPerson.get(person) ?? []).sort((a, b) =>
      (a.startDate ?? "").localeCompare(b.startDate ?? ""),
    );
    for (const item of items) {
      const due = item.dueDate as string;
      const start = item.startDate ?? earlier(sprint.milestone.startDate, due);
      const tags = taskTags(item, today);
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

function taskTags(item: SprintItem, today: string): string[] {
  const status = statusOf(item);
  if (status === "done") return ["done"];
  const tags: string[] = [];
  if (item.dueDate && item.dueDate < today) tags.push("crit");
  if (status === "in_progress" || status === "review") tags.push("active");
  return tags;
}

/** "core#5" rather than "my-team/core#5", to keep labels short. */
const shortRef = (item: SprintItem) => `${item.projectPath.split("/").at(-1)}#${item.iid}`;

/**
 * Mermaid gantt treats ":" as the task/metadata separator, and "#123;" as an entity code.
 * Dropping ":" and ";" handles both.
 */
const clean = (s: string) => s.replace(/[:;]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);

const earlier = (a: string | null, b: string) => (a && a <= b ? a : b);

function addDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
