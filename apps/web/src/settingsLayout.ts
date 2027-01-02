/**
 * Settings (#258): sections with a side menu, each at its own address (?section=) and edited in
 * place with its own Save.
 */
export type SettingsSection =
  | "team"
  | "standups"
  | "sprints"
  | "rituals"
  | "health"
  | "assistance"
  | "agents"
  | "attachments"
  | "time-off"
  | "you"
  | "about";

export interface SettingsSectionInfo {
  id: SettingsSection;
  name: string;
  /** Where it sits in the menu. */
  heading: "Team" | "You" | "This instance";
  /** One line under the section's title. */
  blurb: string;
}

export const SETTINGS_SECTIONS: readonly SettingsSectionInfo[] = [
  {
    id: "team",
    name: "Team & people",
    heading: "Team",
    blurb: "Who counts as the team, and the time zone it works in.",
  },
  {
    id: "standups",
    name: "Standups",
    heading: "Team",
    blurb: "When the team posts its update, what an update says, and where it's shared.",
  },
  {
    id: "sprints",
    name: "Sprints",
    heading: "Team",
    blurb: "Planning limits, the product goal, and what makes a ticket ready for a sprint.",
  },
  {
    id: "rituals",
    name: "Retros & sessions",
    heading: "Team",
    blurb: "How often retros and sprint sessions happen, and the checklist to get ready for them.",
  },
  {
    id: "health",
    name: "Health signals",
    heading: "Team",
    blurb: "Which labels mean which status, and when a ticket or person turns amber or red.",
  },
  {
    id: "assistance",
    name: "Assistance",
    heading: "Team",
    blurb: "An LLM that suggests; people decide, and nothing is written for them.",
  },
  {
    id: "agents",
    name: "Agents",
    heading: "Team",
    blurb:
      "Two parts: the team's agent rules, set by leads, and your own API tokens, the keys your agents use. An agent acts at once only when both allow it.",
  },
  {
    id: "attachments",
    name: "Attachments",
    heading: "Team",
    blurb: "Files on updates, replies and the team conversation: limits, kinds and space.",
  },
  {
    id: "time-off",
    name: "Time off & holidays",
    heading: "Team",
    blurb: "The kinds of time off people can mark, and the public holidays that count.",
  },
  {
    id: "you",
    name: "Your standups",
    heading: "You",
    blurb: "Your reminders and the days you post a standup.",
  },
  {
    id: "about",
    name: "GitLab & about",
    heading: "This instance",
    blurb:
      "The GitLab this instance uses, its edition and versions, the API docs, and installing the app.",
  },
];

const IDS = new Set<string>(SETTINGS_SECTIONS.map((s) => s.id));

/** The section in ?section=, else the first. Unknown names fall back too, so old links work. */
export function settingsSectionOf(search: string): SettingsSection {
  const wanted = new URLSearchParams(search).get("section") ?? "";
  return IDS.has(wanted) ? (wanted as SettingsSection) : "team";
}

export const settingsSectionInfo = (id: SettingsSection): SettingsSectionInfo =>
  SETTINGS_SECTIONS.find((s) => s.id === id) ?? (SETTINGS_SECTIONS[0] as SettingsSectionInfo);

/** The menu's headings, each with its sections, in order. */
export function settingsMenu(): { heading: string; sections: SettingsSectionInfo[] }[] {
  const out: { heading: string; sections: SettingsSectionInfo[] }[] = [];
  for (const s of SETTINGS_SECTIONS) {
    const last = out.at(-1);
    if (last?.heading === s.heading) last.sections.push(s);
    else out.push({ heading: s.heading, sections: [s] });
  }
  return out;
}

/** A section's draft differs from what's saved: compared as data, so key order doesn't matter. */
export function changed(draft: unknown, saved: unknown): boolean {
  return canonical(draft) !== canonical(saved);
}

function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b)))
      : x,
  );
}

/**
 * First-time setup (#299): the sections a new team goes through, in order, each with its own
 * Save; any can be skipped. Settings with `?setup=1` shows them as steps.
 */
export const SETUP_STEPS: readonly SettingsSection[] = [
  "team",
  "standups",
  "rituals",
  "sprints",
  "assistance",
];

/** What each setup step is for, in a line. */
export const SETUP_STEP_HINT: Record<string, string> = {
  team: "Your time zone, and who's who: roles come from GitLab, and you can change them.",
  standups: "Which days the team posts its update, when, and what it asks.",
  rituals:
    "When retros and sprint sessions happen, and the session's agenda (hold the retro the day before to keep stakeholders for one block).",
  sprints: "Your product goal, and what makes a ticket ready for a sprint.",
  assistance: "Optionally, a language model that suggests; people decide.",
};

/** Whether Settings is in setup mode (#299). */
export const inSetup = (search: string) => new URLSearchParams(search).get("setup") === "1";
