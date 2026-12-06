import { describeDays, type StandupFeed } from "@openrituals/shared";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { send } from "./api.js";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

type Choice = "team" | "own" | "none";

/**
 * Today (#133): whose standup days these are, and which: the team's, their own, or none (a
 * stakeholder or a lead who facilitates). Everyone sets their own; leads anyone's.
 */
export function StandupDaysSetting({
  group,
  feed,
  teamDays,
  lead,
  onSaved,
}: {
  group: string;
  feed: StandupFeed;
  teamDays: readonly boolean[];
  lead: boolean;
  onSaved: () => void;
}) {
  const id = useId();
  const [who, setWho] = useState(feed.me.gitlabUserId);
  // You, even if the team lists you as not a person (#132) and you're not among its people.
  const person =
    feed.people.find((p) => p.gitlabUserId === who) ??
    (who === feed.me.gitlabUserId ? { ...feed.me, username: "", name: "You" } : undefined);
  const current: Choice = !person?.ownDays
    ? "team"
    : person.standupDays.some(Boolean)
      ? "own"
      : "none";
  const [choice, setChoice] = useState<Choice>(current);
  // Their own days start from what they have, or the team's when that's none (#313).
  const startDays = (p?: { standupDays: readonly boolean[] }) =>
    p?.standupDays.some(Boolean) ? [...p.standupDays] : [...teamDays];
  const [days, setDays] = useState<boolean[]>(startDays(person));
  // Without their own days they're asked on the team's, unless the team keeps standups to
  // developers and they aren't one (#313): then none.
  const asked = person?.works ?? true;
  const teamText = asked
    ? `The team's (${describeDays(teamDays)})`
    : "The team's: none, as standups are for developers only";
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const mine = who === feed.me.gitlabUserId;

  const pick = (id: number) => {
    const p =
      feed.people.find((x) => x.gitlabUserId === id) ??
      (id === feed.me.gitlabUserId ? feed.me : undefined);
    setWho(id);
    setChoice(!p?.ownDays ? "team" : p.standupDays.some(Boolean) ? "own" : "none");
    setDays(startDays(p));
    setStatus("");
  };

  const save = async () => {
    setBusy(true);
    setStatus("");
    try {
      const q = new URLSearchParams({ group });
      if (!mine && person) q.set("person", person.username);
      const value = choice === "team" ? null : choice === "none" ? days.map(() => false) : days;
      await send("PUT", `/api/v1/standups/days?${q}`, { days: value });
      setStatus(
        choice === "team"
          ? asked
            ? `Saved: the team's days (${describeDays(teamDays)}).`
            : "Saved: the team's, so no standups (they're for developers only)."
          : choice === "none"
            ? "Saved: no standups."
            : `Saved: ${describeDays(days)}.`,
      );
      onSaved();
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-labelledby={`${id}-h`}
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <h3 id={`${id}-h`} className="font-bold">
        Standup days
      </h3>
      {lead && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-who`}>Whose</Label>
          <select
            id={`${id}-who`}
            className="h-11 max-w-xs rounded-md border border-input bg-card px-2 text-sm"
            value={who}
            onChange={(e) => pick(Number(e.target.value))}
          >
            {feed.people.map((p) => (
              <option key={p.gitlabUserId} value={p.gitlabUserId}>
                {p.gitlabUserId === feed.me.gitlabUserId ? `${p.name} (you)` : p.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <RadioGroup
        value={choice}
        onValueChange={(v) => setChoice(v as Choice)}
        aria-label={mine ? "Your standup days" : `${person?.name ?? "Their"}'s standup days`}
        className="flex flex-col gap-1"
      >
        {(
          [
            ["team", teamText],
            ["own", mine ? "My own days" : "Their own days"],
            ["none", mine ? "I don't post standups" : "They don't post standups"],
          ] as const
        ).map(([value, text]) => (
          <Label
            key={value}
            htmlFor={`${id}-${value}`}
            className="flex min-h-11 cursor-pointer items-center gap-2 font-normal"
          >
            <RadioGroupItem id={`${id}-${value}`} value={value} />
            {text}
          </Label>
        ))}
      </RadioGroup>
      {choice === "own" && (
        <fieldset className="flex flex-wrap gap-x-3">
          <legend className="sr-only">Days</legend>
          {WEEKDAYS.map((d, i) => (
            <Label
              key={d}
              htmlFor={`${id}-d${i}`}
              className="flex min-h-11 cursor-pointer items-center gap-1.5 font-normal"
            >
              <Checkbox
                id={`${id}-d${i}`}
                checked={days[i] ?? false}
                onCheckedChange={(v) => setDays(days.map((x, j) => (j === i ? v === true : x)))}
              />
              {d}
            </Label>
          ))}
        </fieldset>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="outline"
          disabled={busy || (choice === "own" && !days.some(Boolean))}
          onClick={() => void save()}
        >
          Save standup days
        </Button>
        <span aria-live="polite" className="text-sm text-muted-foreground">
          {status}
        </span>
      </div>
    </section>
  );
}
