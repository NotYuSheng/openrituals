import { type TeamSettings, TeamSettingsSchema } from "@openrituals/shared";
import { ChevronRight } from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { send } from "./api.js";
import { openPage, pageHref, settingsChanged } from "./nav.js";
import { changed, type SettingsSection } from "./settingsLayout.js";

/** A native select, the kit's height and look. */
export const SELECT = "h-11 rounded-md border border-input bg-card px-2 text-sm";
export const CARD = "flex flex-col gap-3 rounded-xl border border-border bg-card p-4 sm:p-5";

/**
 * Tells the page that a part of it (a section's form, the chat webhook) has unsaved changes, so
 * leaving asks first (#258). Keyed, so one part saving doesn't hide another's changes.
 */
export const DirtyContext = createContext<(key: string, dirty: boolean) => void>(() => undefined);

/** Reports `dirty` for one part of the page while it's shown. */
export function useReportDirty(dirty: boolean) {
  const key = useId();
  const report = useContext(DirtyContext);
  useEffect(() => {
    report(key, dirty);
    return () => report(key, false);
  }, [key, dirty, report]);
}

/** Saves part of the team's settings; the API merges it into what's stored. */
export async function patchSettings(group: string, body: unknown): Promise<TeamSettings> {
  const v = await send("PATCH", `/api/v1/team-settings?group=${encodeURIComponent(group)}`, body);
  const saved = TeamSettingsSchema.parse((v as { settings: unknown }).settings);
  settingsChanged(); // Health, Today and the rest show the new rules
  return saved;
}

/** What a team section gets from the page. */
export interface SectionProps {
  group: string;
  settings: TeamSettings;
  editable: boolean;
  onSaved: (settings: TeamSettings) => void;
}

/**
 * A section's draft against what's saved: `dirty` when they differ, `undo` puts it back.
 * Reported to the page while dirty.
 */
export function useDraft<T>(saved: T): {
  draft: T;
  set: (change: Partial<T>) => void;
  dirty: boolean;
  undo: () => void;
} {
  const [draft, setDraft] = useState(saved);
  const dirty = changed(draft, saved);
  useReportDirty(dirty);
  return {
    draft,
    set: (change) => setDraft((d) => ({ ...d, ...change })),
    dirty,
    undo: () => setDraft(saved),
  };
}

/**
 * One section's form: its fields, then Save (only when something changed) and Undo. Read-only
 * for people who can't change it, with a note saying who can.
 */
export function SectionForm({
  title,
  editable,
  dirty,
  onSave,
  onUndo,
  children,
}: {
  title: string;
  editable: boolean;
  dirty: boolean;
  /** Saves the draft (the page then says so), or throws to show the error. */
  onSave: () => Promise<unknown>;
  onUndo: () => void;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!dirty || busy) return;
        setBusy(true);
        setError(null);
        onSave()
          .catch((err: Error) => setError(err.message))
          .finally(() => setBusy(false));
      }}
    >
      <fieldset disabled={!editable || busy} className="flex min-w-0 flex-col gap-4">
        <legend className="sr-only">{title}</legend>
        {children}
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-warn-ink">
          {error}
        </p>
      )}
      {editable ? (
        <div className="sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-10 md:bottom-0 -mx-1 flex flex-wrap items-center gap-2 bg-background/95 px-1 py-3 backdrop-blur">
          <Button type="submit" disabled={!dirty || busy}>
            {busy ? "Saving…" : `Save ${title.toLowerCase()}`}
          </Button>
          {dirty && !busy && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                onUndo();
                setError(null);
              }}
            >
              Undo changes
            </Button>
          )}
          <span aria-live="polite" className="text-sm text-muted-foreground">
            {dirty ? "Not saved yet" : ""}
          </span>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          Maintainers and Owners of the group can change these.
        </p>
      )}
    </form>
  );
}

/** A titled group of fields in a section; `folded` for ones rarely changed. */
export function Group({
  title,
  hint,
  folded = false,
  children,
}: {
  title: string;
  hint?: ReactNode;
  folded?: boolean;
  children: ReactNode;
}) {
  const body = (
    <>
      {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
      {children}
    </>
  );
  if (folded) {
    return (
      // Not a flex box: closed, it's one line (a flex details keeps room for its content).
      <details className="group rounded-xl border border-border bg-card px-4 py-1 sm:px-5">
        <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 font-semibold [&::-webkit-details-marker]:hidden">
          <ChevronRight
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
          />
          {title}
        </summary>
        <div className="flex flex-col gap-3 pt-1 pb-4">{body}</div>
      </details>
    );
  }
  return (
    <fieldset className={CARD}>
      <legend className="float-left mb-1 w-full font-semibold">{title}</legend>
      {body}
    </fieldset>
  );
}

/** A labelled field, with an optional hint read with it. */
export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: (id: string, describedBy: string | undefined) => ReactNode;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="leading-snug">
        {label}
      </Label>
      {children(id, hintId)}
      {hint && (
        <p id={hintId} className="text-[13px] text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}

/** A checkbox whose label fills the row (a 44px target), with an optional hint. */
export function Check({
  label,
  hint,
  checked,
  onChange,
}: {
  label: ReactNode;
  hint?: ReactNode;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col">
      <div className="flex min-h-11 items-center gap-3">
        <Checkbox
          id={id}
          checked={checked}
          onCheckedChange={(v) => onChange(v === true)}
          aria-describedby={hint ? `${id}-hint` : undefined}
        />
        <Label
          htmlFor={id}
          className="flex min-h-11 flex-1 cursor-pointer items-center font-normal"
        >
          {label}
        </Label>
      </div>
      {hint && (
        <p id={`${id}-hint`} className="-mt-1.5 pl-7 text-[13px] text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}

/** Mon–Sun as seven checkboxes in a row, for a team's or a person's days. */
export function DayChecks({
  label,
  days,
  onChange,
}: {
  label: string;
  days: readonly boolean[];
  onChange: (days: boolean[]) => void;
}) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-1">
      <span id={id} className="text-sm font-medium">
        {label}
      </span>
      <div className="flex flex-wrap gap-x-4">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d, i) => (
          <Check
            key={d}
            label={d}
            checked={days[i] ?? false}
            onChange={(v) => onChange(days.map((x, j) => (j === i ? v : x)))}
          />
        ))}
      </div>
    </div>
  );
}

/** A link to one section of Settings (#258), opened in place. */
export function SettingsLink({
  group,
  section,
  children,
  className,
}: {
  group: string;
  section: SettingsSection;
  children: ReactNode;
  className?: string;
}) {
  return (
    <a
      href={pageHref("settings", group, { section })}
      className={className ?? "text-primary underline"}
      onClick={(e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        openPage("settings", group, { section });
      }}
    >
      {children}
    </a>
  );
}
