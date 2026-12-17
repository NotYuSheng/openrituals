import { z } from "zod";
import { taskList } from "./session.js";
import { DueDateMeansSchema, PersonSchema } from "./sprints.js";

/**
 * Backlog refinement (#238): which tickets proposed for the next sprint are ready for it, and
 * what each still lacks. What counts as ready is the team's (a `session` setting).
 */
export const READY_CHECKS = ["why", "criteria", "estimate", "priority"] as const;
export const ReadyCheckSchema = z.enum(READY_CHECKS).meta({ id: "ReadyCheck" });
export type ReadyCheck = z.infer<typeof ReadyCheckSchema>;

export const READY_CHECK_NAMES: Record<ReadyCheck, string> = {
  why: "a description saying why",
  criteria: "acceptance criteria (a task list)",
  estimate: "an estimate",
  priority: "a priority",
};

const label = z.string().trim().min(1).max(100);
const readyField = {
  labels: z.array(label).min(1).max(10).meta({
    description:
      "Labels meaning ready for a sprint (any case); the first is the one OpenRituals adds",
  }),
  needs: z.array(ReadyCheckSchema).max(READY_CHECKS.length).meta({
    description: "What a ticket needs before it's ready",
  }),
  priorityLabels: z.array(label).max(20).meta({
    description: "A label starting with any of these (any case) gives a ticket its priority",
  }),
  whyLength: z.number().int().min(1).max(1000).meta({
    description: "How many characters of description, outside the task list, say why",
  }),
  splitDays: z.number().min(0).max(30).meta({
    description:
      "Refinement hints that a ticket estimated over this many days may be worth splitting (#295); 0 for never",
  }),
};
export const ReadySettingsSchema = z
  .object({
    labels: readyField.labels.default(["status::ready", "workflow::ready", "ready"]),
    needs: readyField.needs.default([...READY_CHECKS]),
    priorityLabels: readyField.priorityLabels.default(["priority", "p0", "p1", "p2", "p3", "p4"]),
    whyLength: readyField.whyLength.default(30),
    splitDays: readyField.splitDays.default(3),
  })
  .meta({ id: "ReadySettings" });
export type ReadySettings = z.infer<typeof ReadySettingsSchema>;
export const DEFAULT_READY: ReadySettings = ReadySettingsSchema.parse({});

/** A ticket's description without its task list, on how much it says beyond the criteria. */
const prose = (description: string) =>
  description
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+.*$/gm, "")
    .replace(/^#+\s.*$/gm, "") // headings alone ("## Acceptance criteria") say nothing
    .replace(/\s+/g, " ")
    .trim();

/** Which of the team's checks a ticket passes, and whether it's labelled ready. */
export function readiness(
  t: { description: string | null; labels: string[]; estimate: number },
  s: ReadySettings,
): { ready: boolean; checks: { check: ReadyCheck; ok: boolean }[]; missing: ReadyCheck[] } {
  const mine = t.labels.map((l) => l.toLowerCase());
  const description = t.description ?? "";
  const pass: Record<ReadyCheck, boolean> = {
    why: prose(description).length >= s.whyLength,
    criteria: taskList(description).length > 0,
    estimate: t.estimate > 0,
    priority: s.priorityLabels.some((p) => mine.some((l) => l.startsWith(p.toLowerCase()))),
  };
  const checks = READY_CHECKS.filter((c) => s.needs.includes(c)).map((c) => ({
    check: c,
    ok: pass[c],
  }));
  return {
    ready: s.labels.some((l) => mine.includes(l.toLowerCase())),
    checks,
    missing: checks.filter((c) => !c.ok).map((c) => c.check),
  };
}

export const REFINE_HINTS = ["too_big", "spike_over", "spike_question", "similar"] as const;

/** Advice for a proposed ticket (#295), beside the team's Ready checks. */
export const RefineHintSchema = z
  .object({
    kind: z.enum(REFINE_HINTS),
    text: z.string(),
    refs: z.array(z.string()).meta({ description: "Other tickets it's about (near-identical)" }),
  })
  .meta({ id: "RefineHint" });
export type RefineHint = z.infer<typeof RefineHintSchema>;

/**
 * A title as near-identical tickets share it: a leading [TAG] and a trailing (name) set aside,
 * any script's letters and digits kept, case and punctuation ignored. A trailing version, such as
 * "(v18)", stays: those are different tickets.
 */
const titleKey = (title: string) =>
  title
    .toLowerCase()
    .replace(/^\s*\[[^\]]*\]\s*/u, " ")
    .replace(/\((?!\s*v?\d+(?:\.\d+)*\s*\))[^)]*\)\s*$/u, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Says a question, or names the decision or answer it informs (#295): links aside. */
const asksAQuestion = (description: string) => {
  const prose = description.replace(/https?:\/\/\S+/g, " ");
  return /\?(\s|$)/.test(prose) || /\b(decid|decision|question|answer)/i.test(prose);
};

/**
 * Hints for the proposed tickets (#295): too big for a few days' work; a spike over the team's
 * timebox (its remaining time, as planning counts it), or not saying what question it answers;
 * and tickets near-identical to one another.
 */
export function refineHints(
  tickets: readonly {
    ref: string;
    title: string;
    labels: string[];
    type?: string;
    estimate: number;
    spent?: number;
    description: string | null;
  }[],
  opts: { splitDays: number; spikeCapDays: number | null; hoursPerDay: number },
  isSpike: (t: { title: string; labels: string[]; type: string }) => boolean,
): Map<string, RefineHint[]> {
  const out = new Map<string, RefineHint[]>(tickets.map((t) => [t.ref, []]));
  const day = opts.hoursPerDay * 3600;
  // Compared unrounded; rounded only to say it.
  const shown = (s: number) => Math.round((s / day) * 10) / 10;
  const plural = (n: number) => (n === 1 ? "day" : "days");
  const keys = new Map<string, string[]>();
  for (const t of tickets) {
    const hints = out.get(t.ref) as RefineHint[];
    const spike = isSpike({ title: t.title, labels: t.labels, type: t.type ?? "issue" });
    const left = Math.max(0, t.estimate - (t.spent ?? 0));
    if (spike && opts.spikeCapDays !== null && left > opts.spikeCapDays * day) {
      hints.push({
        kind: "spike_over",
        text: `${shown(left)} ${plural(shown(left))} left on it, over the team's ${opts.spikeCapDays}-day spike timebox: narrow the question, or split it.`,
        refs: [],
      });
    } else if (
      (!spike || opts.spikeCapDays === null) &&
      opts.splitDays > 0 &&
      t.estimate > opts.splitDays * day
    ) {
      // A spike without a timebox is judged by size like any ticket.
      hints.push({
        kind: "too_big",
        text: `Estimated ${shown(t.estimate)} ${plural(shown(t.estimate))}: work this size is hard to finish and review in a sprint; consider splitting it into smaller tickets.`,
        refs: [],
      });
    }
    if (spike && !asksAQuestion(t.description ?? "")) {
      hints.push({
        kind: "spike_question",
        text: "A spike should answer a question or inform a decision: say which, so the team knows when it's done.",
        refs: [],
      });
    }
    const key = titleKey(t.title);
    if (key) keys.set(key, [...(keys.get(key) ?? []), t.ref]);
  }
  for (const refs of keys.values()) {
    if (refs.length < 2) continue;
    for (const ref of refs) {
      const others = refs.filter((r) => r !== ref);
      out.get(ref)?.push({
        kind: "similar",
        text: "Near-identical to another proposed ticket: one ticket with a checklist, or a template, may serve better.",
        refs: others,
      });
    }
  }
  return out;
}

export const RefineTicketSchema = z
  .object({
    ref: z.string().meta({ example: "my-team/core#5" }),
    title: z.string(),
    webUrl: z.string(),
    state: z.enum(["open", "closed"]),
    assignees: z.array(PersonSchema),
    labels: z.array(z.string()),
    description: z.string().default("").meta({
      description: "Its description, as written (#341, cut at 4000 characters)",
    }),
    descriptionCut: z.boolean().default(false).meta({
      description: "The description is longer than shown, so it's edited in GitLab (#349)",
    }),
    estimate: z.number().int().meta({ description: "Seconds" }),
    estimateBy: z.object({ username: z.string(), name: z.string() }).nullable().default(null).meta({
      description:
        "Who last set its estimate (#408), from GitLab's history; looked up only for an assigned, estimated ticket, and null when not looked up, not recorded or unreadable",
    }),
    estimateToConfirm: z.boolean().default(false).meta({
      description:
        "Its estimate was set by someone who isn't its assignee, and they haven't confirmed it since (#408)",
    }),
    priority: z.string().nullable().default(null).meta({
      description: "Its label giving it a priority (#349), as the team's priority labels say",
    }),
    startDate: z.iso.date().nullable().default(null).meta({
      description: "When work on it starts (#355); issues only, from the work item's dates",
    }),
    dueDate: z.iso.date().nullable().default(null),
    proposed: z.boolean().meta({ description: "Proposed for the next sprint" }),
    flagged: z.boolean().meta({ description: "Flagged in the review (#236)" }),
    inBacklog: z.boolean().meta({
      description: "In the backlog to refine (#339): carries the team's backlog label (#335)",
    }),
    ready: z.boolean().meta({ description: "Carries one of the team's Ready labels" }),
    checks: z.array(z.object({ check: ReadyCheckSchema, ok: z.boolean() })),
    missing: z.array(ReadyCheckSchema).meta({ description: "The checks it fails" }),
    hints: z.array(RefineHintSchema).default([]).meta({
      description: "Advice beside the Ready checks (#295); never blocks the ticket",
    }),
  })
  .meta({ id: "RefineTicket" });
export type RefineTicket = z.infer<typeof RefineTicketSchema>;

export const RefinementSchema = z
  .object({
    next: z
      .object({ id: z.string(), title: z.string() })
      .nullable()
      .meta({ description: "The next sprint the tickets are proposed for; null when none" }),
    order: z.enum(["plan", "milestone", "none"]).meta({
      description: "Where the proposed order comes from: its saved plan, or its milestone",
    }),
    tickets: z.array(RefineTicketSchema).meta({
      description:
        "Proposed tickets in the lead's order, then flagged ones not proposed, then (when the team sorts, #339) the backlog's",
    }),
    unread: z
      .array(z.string())
      .meta({ description: "Tickets that couldn't be read from GitLab, so aren't checked" }),
    truncated: z.boolean().meta({ description: "More proposed tickets than are checked (50)" }),
    backlogNote: z.string().nullable().default(null).meta({
      description:
        "About the backlog's issues (#339), when they're not all here: more than are checked, or the backlog couldn't be read",
    }),
    readyLabel: z.string().meta({ description: "The label marking a ticket ready adds" }),
    dueDateMeans: DueDateMeansSchema.default("plan"),
    priorities: z.array(z.string()).default([]).meta({
      description: "The group's labels that give a priority (#349), to pick from",
    }),
    projects: z.array(z.string()).default([]).meta({
      description: "The group's projects a new issue can go in (#349), as paths",
    }),
    people: z
      .array(z.object({ username: z.string(), name: z.string() }))
      .default([])
      .meta({ description: "The team's people, to assign (#349)" }),
    backlogLabel: z.string().nullable().default(null).meta({
      description: "The team's backlog label (#335): a new issue gets it, to be refined",
    }),
    lead: z.boolean(),
    canWrite: z.boolean(),
    me: z.string().default("").meta({
      description: "Your username (#392), so the page knows which tickets are yours to estimate",
    }),
  })
  .meta({ id: "Refinement" });
export type Refinement = z.infer<typeof RefinementSchema>;

/** Estimates to set (#341): a lead's, after reading the suggestions. */
export const EstimatesInputSchema = z
  .object({
    estimates: z
      .array(
        z.object({
          ref: z.string().min(1).max(300),
          days: z
            .number()
            .min(0.125)
            .max(60)
            // GitLab keeps quarter hours: anything finer would be changed when written.
            .refine(
              (d) => Number.isInteger(Math.round(d * 32 * 1e6) / 1e6),
              "In quarter hours (0.03125 days)",
            )
            .meta({ description: "In days of 8 hours, to the quarter hour" }),
          replaces: z.number().int().min(0).optional().meta({
            description:
              "The estimate you're replacing, in seconds, as you saw it (#392): only a ticket's assignee replaces one, and only while GitLab still has that one. Left out: only a ticket without one is set.",
          }),
        }),
      )
      .min(1)
      .max(30),
  })
  .meta({ id: "EstimatesInput" });

/** An assignee confirming the estimate someone else set on their ticket (#408). */
export const ConfirmEstimateSchema = z
  .object({
    ref: z.string().min(1).max(300),
    seconds: z.number().int().positive().meta({
      description:
        "The estimate seen, in seconds: refused (400, conflict) when GitLab's has changed since",
    }),
  })
  .meta({ id: "ConfirmEstimate" });

export const EstimatesResultSchema = z
  .object({
    results: z.array(z.object({ ref: z.string(), ok: z.boolean(), error: z.string().nullable() })),
  })
  .meta({ id: "EstimatesResult" });

export const ReadyInputSchema = z
  .object({
    ref: z.string().min(1).max(300),
    ready: z.boolean().meta({ description: "true adds the Ready label; false takes them all off" }),
  })
  .meta({ id: "ReadyInput" });

export const RefineNoteInputSchema = z
  .object({
    ref: z.string().min(1).max(300),
    text: z.string().trim().min(1).max(5000),
  })
  .meta({ id: "RefineNoteInput" });

export { readyField };

const days = z.number().min(0).max(100).meta({ description: "In days of 8 hours; 0 for none" });

/** Changes to an issue in refinement (#349); only the fields given change. */
export const RefineEditInputSchema = z
  .object({
    ref: z.string().min(1).max(300),
    title: z.string().trim().min(1).max(255).optional(),
    description: z.string().max(50_000).optional(),
    estimateDays: days.optional(),
    priority: label.nullable().optional().meta({ description: "A priority label; null for none" }),
    assignee: z
      .string()
      .min(1)
      .max(255)
      .nullable()
      .optional()
      .meta({ description: "A username in the team; null for nobody" }),
    startDate: z.iso
      .date()
      .nullable()
      .optional()
      .meta({ description: "Issues only (#355); null clears it" }),
    dueDate: z.iso.date().nullable().optional(),
  })
  .refine(
    (e) =>
      [e.title, e.description, e.estimateDays, e.priority, e.assignee, e.startDate, e.dueDate].some(
        (v) => v !== undefined,
      ),
    { message: "Nothing to change" },
  )
  .refine((e) => !(e.startDate && e.dueDate && e.startDate > e.dueDate), {
    message: "The start date is after the due date",
  })
  .meta({ id: "RefineEditInput" });
export type RefineEditInput = z.infer<typeof RefineEditInputSchema>;

/** A new issue from refinement (#349), in one of the group's projects. */
export const RefineNewInputSchema = z
  .object({
    project: z.string().min(1).max(300).meta({ example: "my-team/core" }),
    title: z.string().trim().min(1).max(255),
    description: z.string().max(50_000).default(""),
    priority: label.nullable().optional(),
    estimateDays: days.optional(),
    labels: z.array(label).max(20).optional().meta({
      description: "More labels (#470), only ones the project has in GitLab",
    }),
    place: z.enum(["backlog", "next"]).meta({
      description:
        "Where it goes to be refined: the backlog (the team's backlog label) or the next sprint (its milestone)",
    }),
  })
  .meta({ id: "RefineNewInput" });
export type RefineNewInput = z.infer<typeof RefineNewInputSchema>;

/** How a new issue's description starts (#349): the Ready checks look for both. */
export const NEW_ISSUE_TEMPLATE = "## Why\n\n\n## Acceptance criteria\n\n- [ ] ";
