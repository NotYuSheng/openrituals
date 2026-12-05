import {
  type Milestone,
  MilestoneSchema,
  overlappingSprints,
  suggestNextSprint,
} from "@openrituals/shared";
import { Plus } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { send } from "./api.js";
import { localToday } from "./Roadmap.js";

/**
 * "New sprint" (#175): creates the team's next sprint as a GitLab group milestone, with the
 * person's own access. The form starts from a suggestion and warns about overlapping dates.
 */
export function NewSprintButton({
  group,
  milestones,
  onCreated,
}: {
  group: string;
  milestones: readonly Milestone[];
  onCreated: (m: Milestone) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" className="min-h-11" onClick={() => setOpen(true)}>
        <Plus aria-hidden="true" />
        New sprint
      </Button>
      {open && (
        <NewSprintDialog
          group={group}
          milestones={milestones}
          onClose={(m) => {
            setOpen(false);
            if (m) onCreated(m);
          }}
        />
      )}
    </>
  );
}

function NewSprintDialog({
  group,
  milestones,
  onClose,
}: {
  group: string;
  milestones: readonly Milestone[];
  onClose: (created: Milestone | null) => void;
}) {
  const id = useId();
  const suggested = suggestNextSprint(milestones, localToday());
  const [title, setTitle] = useState(suggested.title);
  const [startDate, setStart] = useState(suggested.startDate);
  const [dueDate, setDue] = useState(suggested.dueDate);
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const datesOk = Boolean(startDate && dueDate && startDate <= dueDate);
  const overlaps = datesOk ? overlappingSprints(milestones, startDate, dueDate) : [];

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const raw = await send("POST", `/api/v1/milestones?group=${encodeURIComponent(group)}`, {
        title: title.trim(),
        startDate,
        dueDate,
        description: description.trim(),
      });
      const made = MilestoneSchema.safeParse((raw as { milestone?: unknown } | null)?.milestone);
      if (made.success) {
        onClose(made.data);
        return;
      }
      // An agent-style answer (a draft waiting for approval) is shown, not treated as made.
      setStatus("Sent for approval: it's in your Inbox.");
      setBusy(false);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose(null)}>
      <DialogContent showCloseButton={!busy} className="sm:max-w-md">
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <DialogHeader>
            <DialogTitle>New sprint</DialogTitle>
            <DialogDescription>
              Created in GitLab as a milestone of {group}, with your access. Suggested from the
              latest sprint: change anything.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-t`}>Title</Label>
            <Input
              id={`${id}-t`}
              required
              maxLength={255}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-s`}>Starts</Label>
              <Input
                id={`${id}-s`}
                type="date"
                required
                value={startDate}
                onChange={(e) => setStart(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-d`}>Ends</Label>
              <Input
                id={`${id}-d`}
                type="date"
                required
                value={dueDate}
                onChange={(e) => setDue(e.target.value)}
              />
            </div>
          </div>
          {startDate && dueDate && !datesOk && (
            <p className="text-sm text-destructive">It ends before it starts.</p>
          )}
          {overlaps.length > 0 && (
            <p className="rounded-md bg-warn-soft px-2.5 py-2 text-sm text-warn-ink" role="status">
              Overlaps{" "}
              {overlaps.map((m) => `${m.title} (${m.startDate} – ${m.dueDate})`).join(", ")}. GitLab
              allows it, but tickets and capacity are counted per sprint.
            </p>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-x`}>Description (optional)</Label>
            <Textarea
              id={`${id}-x`}
              rows={3}
              maxLength={10_000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {status && (
            <p role="status" className="text-sm text-muted-foreground">
              {status}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={busy}
              onClick={() => onClose(null)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              className="min-h-11"
              disabled={busy || !title.trim() || !datesOk || status !== null}
            >
              {overlaps.length ? "Create anyway" : "Create sprint"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
