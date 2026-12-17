import {
  HOURS_PER_DAY,
  NEW_ISSUE_TEMPLATE,
  type Refinement,
  type RefineTicket,
  RefineTicketSchema,
} from "@openrituals/shared";
import { type ChangeEvent, useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { send } from "./api.js";
import { mergeLabels, TicketExtras } from "./TicketExtras.js";
import { TicketHelper } from "./TicketHelper.js";
import { Field } from "./ui.js";

/**
 * Refinement before the session (#349): the team fixes what an issue lacks, and creates the
 * ones that don't exist yet, without leaving the list. Everything is written to GitLab as the
 * person, so GitLab's own permissions apply.
 */

const SELECT = "h-11 rounded-md border border-input bg-card px-3";

/** Seconds of estimate as days of 8 hours, to a quarter day. */
export const estimateDays = (seconds: number) =>
  Math.round((seconds / 3600 / HOURS_PER_DAY) * 4) / 4;

type Draft = {
  title: string;
  description: string;
  estimate: string;
  priority: string;
  assignee: string;
  startDate: string;
  dueDate: string;
};

const draftOf = (t: RefineTicket): Draft => ({
  title: t.title,
  description: t.description,
  estimate: t.estimate ? String(estimateDays(t.estimate)) : "",
  priority: t.priority ?? "",
  assignee: t.assignees[0]?.username ?? "",
  startDate: t.startDate ?? "",
  dueDate: t.dueDate ?? "",
});

/** What the form changes, as the edit API takes it; only fields that differ. */
export function editBody(t: RefineTicket, d: Draft): Record<string, unknown> {
  const was = draftOf(t);
  const body: Record<string, unknown> = {};
  if (d.title.trim() !== was.title) body.title = d.title.trim();
  if (!t.descriptionCut && d.description !== was.description) body.description = d.description;
  if (d.estimate !== was.estimate) body.estimateDays = Number(d.estimate || 0);
  if (d.priority !== was.priority) body.priority = d.priority || null;
  if (d.assignee !== was.assignee) body.assignee = d.assignee || null;
  if (d.startDate !== was.startDate) body.startDate = d.startDate || null;
  if (d.dueDate !== was.dueDate) body.dueDate = d.dueDate || null;
  return body;
}

/**
 * Why the edit can't be sent as is, or null. The dates' order only matters when one of them
 * changes: dates already out of order in GitLab never block an edit of something else.
 */
export function editProblem(
  body: Record<string, unknown>,
  d: Draft,
  /** Date fields holding a date only partly typed: the browser reports those as empty. */
  partial: readonly ("startDate" | "dueDate")[] = [],
): string | null {
  if (body.title === "") return "The title can't be empty.";
  // Never read as clearing it (review): finished or cleared on purpose first.
  if (partial.length) {
    return `The ${partial[0] === "startDate" ? "start" : "due"} date isn't complete: finish it, or clear it.`;
  }
  const dated = "startDate" in body || "dueDate" in body;
  if (dated && d.startDate && d.dueDate && d.startDate > d.dueDate) {
    return "The start date is after the due date.";
  }
  return null;
}

/** The choices plus the current value, when the list doesn't hold it. */
const withCurrent = (list: readonly string[], current: string) =>
  current && !list.includes(current) ? [current, ...list] : list;

export function RefineEditForm({
  t,
  r,
  q,
  onSaved,
  onCancel,
}: {
  t: RefineTicket;
  r: Refinement;
  q: string;
  onSaved: (t: RefineTicket, said: string) => void;
  onCancel: () => void;
}) {
  // The ticket as it was when the form opened: only what the person changed is sent, so a
  // reload meanwhile never sends a teammate's change back (review).
  const [base] = useState(t);
  const [d, setD] = useState(() => draftOf(t));
  const isMr = t.ref.includes("!");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (k: keyof Draft) => (v: string) => setD((x) => ({ ...x, [k]: v }));
  const [partial, setPartial] = useState<("startDate" | "dueDate")[]>([]);
  const setDate = (k: "startDate" | "dueDate") => (e: ChangeEvent<HTMLInputElement>) => {
    set(k)(e.target.value);
    const bad = e.target.validity.badInput;
    setPartial((p) => (bad ? [...p.filter((x) => x !== k), k] : p.filter((x) => x !== k)));
  };
  const people =
    r.people.some((p) => p.username === d.assignee) || !d.assignee
      ? r.people
      : [{ username: d.assignee, name: d.assignee }, ...r.people];
  return (
    <form
      aria-label={`Edit ${t.ref}`}
      // The dates' order is checked by editProblem, and only when one changes.
      noValidate
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3"
      onSubmit={(e) => {
        e.preventDefault();
        const body = editBody(base, d);
        if (!Object.keys(body).length && !partial.length) {
          onCancel();
          return;
        }
        const problem = editProblem(body, d, partial);
        if (problem) {
          setError(problem);
          return;
        }
        setBusy(true);
        setError("");
        send("PATCH", `/api/v1/sessions/refinement/issue?${q}`, { ref: t.ref, ...body })
          .then((v) => onSaved(RefineTicketSchema.parse(v), `Saved ${t.ref} to GitLab.`))
          .catch((err: Error) => setError(err.message))
          .finally(() => setBusy(false));
      }}
    >
      <Field label="Title">
        {(id) => (
          <Input
            id={id}
            value={d.title}
            maxLength={255}
            onChange={(e) => set("title")(e.target.value)}
          />
        )}
      </Field>
      {t.descriptionCut ? (
        <p className="text-sm text-ink-2">
          The description is long, so it's edited{" "}
          <a
            href={t.webUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="text-primary underline"
          >
            in GitLab<span className="sr-only"> (opens in a new tab)</span>
          </a>
          .
        </p>
      ) : (
        <Field label="Description: why, and the acceptance criteria as a task list">
          {(id) => (
            <Textarea
              id={id}
              rows={8}
              className="font-mono text-sm"
              value={d.description}
              onChange={(e) => set("description")(e.target.value)}
            />
          )}
        </Field>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Estimate (days)">
          {(id) => (
            <Input
              id={id}
              type="number"
              min={0}
              step={0.25}
              inputMode="decimal"
              value={d.estimate}
              onChange={(e) => set("estimate")(e.target.value)}
            />
          )}
        </Field>
        <Field label="Priority">
          {(id) => (
            <select
              id={id}
              className={SELECT}
              value={d.priority}
              onChange={(e) => set("priority")(e.target.value)}
            >
              <option value="">None</option>
              {withCurrent(r.priorities, d.priority).map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          )}
        </Field>
        {/* A merge request has no start or due date. */}
        {!isMr && (
          <Field label="Start date">
            {(id) => (
              <Input
                id={id}
                type="date"
                value={d.startDate}
                max={d.dueDate || undefined}
                onChange={setDate("startDate")}
              />
            )}
          </Field>
        )}
        {!isMr && (
          <Field label={r.dueDateMeans === "finished" ? "Finished on" : "Due date"}>
            {(id) => (
              <Input
                id={id}
                type="date"
                value={d.dueDate}
                min={d.startDate || undefined}
                onChange={setDate("dueDate")}
              />
            )}
          </Field>
        )}
        <Field
          label={
            t.assignees.length > 1
              ? `Assignee (first of ${t.assignees.length}; the others stay)`
              : "Assignee"
          }
        >
          {(id) => (
            <select
              id={id}
              className={SELECT}
              value={d.assignee}
              onChange={(e) => set("assignee")(e.target.value)}
            >
              <option value="">Nobody</option>
              {people.map((p) => (
                <option key={p.username} value={p.username}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11" disabled={busy}>
          {busy ? "Saving…" : "Save to GitLab"}
        </Button>
        <Button type="button" variant="ghost" className="min-h-11" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function NewIssueForm({
  r,
  q,
  onMade,
  onCancel,
}: {
  r: Refinement;
  q: string;
  onMade: (t: RefineTicket, said: string) => void;
  onCancel: () => void;
}) {
  const places = [
    ...(r.backlogLabel ? (["backlog"] as const) : []),
    ...(r.next ? (["next"] as const) : []),
  ];
  const [project, setProject] = useState(r.projects[0] ?? "");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState(NEW_ISSUE_TEMPLATE);
  const [priority, setPriority] = useState("");
  const [labels, setLabels] = useState<string[]>([]);
  const [why, setWhy] = useState("");
  const onLabels = useCallback((c: { labels?: string[] }) => {
    if (c.labels) setLabels(c.labels);
  }, []);
  const [estimate, setEstimate] = useState("");
  const [place, setPlace] = useState<"backlog" | "next" | "">(places[0] ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!r.projects.length || !places.length) {
    return (
      <div className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3 text-sm">
        <p>
          {!r.projects.length
            ? "No projects in this group could be read, so an issue can't be created here."
            : "There's nowhere for a new issue to go yet: set the team's backlog label (Settings → Planning), or create the next sprint's milestone."}
        </p>
        <Button type="button" variant="ghost" className="min-h-11 self-start" onClick={onCancel}>
          Close
        </Button>
      </div>
    );
  }
  return (
    <form
      aria-label="New issue"
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!title.trim()) {
          setError("Give it a title.");
          return;
        }
        setBusy(true);
        setError("");
        send("POST", `/api/v1/sessions/refinement/issues?${q}`, {
          project,
          title: title.trim(),
          // The untouched template says nothing: left empty rather than as headings alone.
          description: description === NEW_ISSUE_TEMPLATE ? "" : description,
          ...(priority && { priority }),
          ...(estimate && Number(estimate) > 0 && { estimateDays: Number(estimate) }),
          ...(labels.length && { labels }),
          place,
        })
          .then((v) => {
            const t = RefineTicketSchema.parse(v);
            const warning = (v as { warning?: string | null }).warning;
            onMade(t, `Created ${t.ref} in GitLab.${warning ? ` ${warning}.` : ""}`);
          })
          .catch((err: Error) => setError(err.message))
          .finally(() => setBusy(false));
      }}
    >
      {/* From the project's templates, or drafted from a note (#438), beside the ticket (#455). */}
      <TicketHelper
        group={new URLSearchParams(q).get("group") ?? ""}
        project={project}
        // Calibrated on the sprint the refinement is for (#470 review).
        milestone={new URLSearchParams(q).get("milestone")}
        title={title}
        // OpenRituals' own starting text isn't the person's: replaced without asking.
        description={description === NEW_ISSUE_TEMPLATE ? "" : description}
        onFill={(f) => {
          if (f.title) setTitle(f.title);
          setDescription(f.description);
        }}
        // The draft's estimate and labels (#470): a priority label goes in Priority.
        onSuggest={(x) => {
          if (x.estimateDays !== null) {
            setEstimate(String(x.estimateDays));
            setWhy(x.estimateWhy);
          }
          const p = x.labels.find((l) => r.priorities.includes(l));
          if (p) setPriority(p);
          setLabels((was) =>
            mergeLabels(
              was,
              x.labels.filter((l) => !r.priorities.includes(l)),
            ),
          );
        }}
      >
        <div className="grid gap-3 @md:grid-cols-2">
          <Field label="Project">
            {(id) => (
              <select
                id={id}
                className={SELECT}
                value={project}
                onChange={(e) => setProject(e.target.value)}
              >
                {r.projects.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Title">
            {(id) => (
              <Input
                id={id}
                value={title}
                maxLength={255}
                onChange={(e) => setTitle(e.target.value)}
              />
            )}
          </Field>
        </div>
        <Field label="Description: why, and the acceptance criteria as a task list">
          {(id) => (
            <Textarea
              id={id}
              rows={8}
              className="font-mono text-sm"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          )}
        </Field>
      </TicketHelper>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Priority">
          {(id) => (
            <select
              id={id}
              className={SELECT}
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
            >
              <option value="">None</option>
              {r.priorities.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Estimate (days)">
          {(id) => (
            <Input
              id={id}
              type="number"
              min={0}
              max={100}
              step={0.25}
              inputMode="decimal"
              value={estimate}
              aria-describedby={why ? "new-est-why" : undefined}
              onChange={(e) => {
                setEstimate(e.target.value);
                setWhy("");
              }}
            />
          )}
        </Field>
      </div>
      {why && (
        <p id="new-est-why" className="text-xs text-ink-2">
          The draft's estimate assumes: {why}
        </p>
      )}
      <TicketExtras
        group={new URLSearchParams(q).get("group") ?? ""}
        project={project}
        estimateDays={null}
        labels={labels}
        withEstimate={false}
        hide={r.priorities}
        onChange={onLabels}
      />
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-sm font-semibold">Where it goes</legend>
        <RadioGroup value={place} onValueChange={(v) => setPlace(v as "backlog" | "next")}>
          {places.map((p) => (
            <div key={p} className="flex min-h-11 items-center gap-2">
              <RadioGroupItem id={`new-place-${p}`} value={p} />
              <Label htmlFor={`new-place-${p}`}>
                {p === "backlog"
                  ? `The backlog (${r.backlogLabel})`
                  : `The next sprint (${r.next?.title ?? ""})`}
              </Label>
            </div>
          ))}
        </RadioGroup>
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11" disabled={busy}>
          {busy ? "Creating…" : "Create in GitLab"}
        </Button>
        <Button type="button" variant="ghost" className="min-h-11" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
