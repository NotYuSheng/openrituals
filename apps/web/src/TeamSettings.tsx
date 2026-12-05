import {
  AGENT_WRITE_MODES,
  type AgentWriteMode,
  DEFAULT_AMBER_PROMPT,
  DEFAULT_PREP_ITEMS,
  DEFAULT_READY,
  DEFAULT_RED_PROMPT,
  DRAFT_KIND_NAME,
  DRAFT_KINDS,
  PREP_LINKS,
  type PrepItem,
  type PrepLink,
  READY_CHECK_NAMES,
  READY_CHECKS,
  type ReadyCheck,
  STATUS_NAMES,
  type StatusLabels,
  type TeamAccount,
  TeamAccountSchema,
  type TeamSettings,
  TeamSettingsSchema,
  TICKET_STATUSES,
} from "@openrituals/shared";
import { Fragment, type ReactNode, useCallback, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { fetchParsed, send } from "./api.js";
import { parseReactionSet } from "./StandupReactions.js";

/** Agent write modes (#128), in words for leads. */
export const AGENT_WRITE_MODE_NAME: Record<AgentWriteMode, string> = {
  direct: "At once (tokens with write:direct)",
  draft: "Wait for approval in the Inbox",
  off: "Not allowed",
};

/** "Every N sprints" as typed, read as a whole number from 1 to 6 (blank: 1). */
export const everyOf = (text: string) =>
  Math.min(6, Math.max(1, Math.round(Number(text.trim()) || 1)));

/** "a, b , c" → ["a", "b", "c"]: labels can contain spaces but not commas. */
export const splitLabels = (text: string) =>
  text
    .split(",")
    .map((l) => l.trim())
    .filter(Boolean);

/** Team settings (#20, #23) for leads: RAG thresholds and which labels mean which status. */
export function TeamSettingsDialog({
  group,
  settings,
  onClose,
}: {
  group: string;
  settings: TeamSettings;
  onClose: (saved: boolean) => void;
}) {
  const id = useId();
  const close = useCallback(() => onClose(false), [onClose]);
  const [rag, setRag] = useState(settings.rag);
  const [labels, setLabels] = useState<Record<keyof StatusLabels, string>>(
    () =>
      Object.fromEntries(
        TICKET_STATUSES.map((s) => [s, settings.statusLabels[s].join(", ")]),
      ) as Record<keyof StatusLabels, string>,
  );
  // Planning: load limit as a percentage; spike cap in days, blank for none.
  const savedPct = String(Math.round(settings.planning.loadLimit * 1000) / 10);
  const [limitPct, setLimitPct] = useState(savedPct);
  const [productGoal, setProductGoal] = useState(settings.planning.productGoal);
  const [spikeCap, setSpikeCap] = useState(
    settings.planning.spikeCapDays === null ? "" : String(settings.planning.spikeCapDays),
  );
  const [agents, setAgents] = useState(settings.agents);
  const [standup, setStandup] = useState(settings.standup);
  const [cadence, setCadence] = useState(settings.cadence);
  const [assist, setAssist] = useState(settings.assist);
  // Getting ready for the next ritual (#204): the checklist, and how many working days before.
  const [prepItems, setPrepItems] = useState<PrepItem[]>(settings.prep.items);
  const [prepDays, setPrepDays] = useState(String(settings.prep.daysBefore));
  const setPrepItem = (i: number, change: Partial<PrepItem>) =>
    setPrepItems(prepItems.map((x, j) => (j === i ? { ...x, ...change } : x)));
  // As typed, so a field can be cleared and retyped; read when saving.
  const [every, setEvery] = useState({
    retro: String(settings.cadence.retroEvery),
    session: String(settings.cadence.sessionEvery),
  });
  // What counts as ready for a sprint (#238), labels as typed.
  const ready = settings.session.ready;
  const [readyLabels, setReadyLabels] = useState(ready.labels.join(", "));
  const [readyNeeds, setReadyNeeds] = useState<ReadyCheck[]>(ready.needs);
  const [priorityLabels, setPriorityLabels] = useState(ready.priorityLabels.join(", "));
  const [whyLength, setWhyLength] = useState(String(ready.whyLength));
  const savedNotPeople = settings.members.notPeople.join(", ");
  const [notPeople, setNotPeople] = useState(savedNotPeople);
  // The group's accounts to choose from (#68); the text below stays the list, so a username
  // can still be typed.
  const [accounts, setAccounts] = useState<TeamAccount[]>([]);
  useEffect(() => {
    let live = true;
    fetchParsed(`/api/v1/team-settings/accounts?group=${encodeURIComponent(group)}`, (v) =>
      TeamAccountSchema.array().parse((v as { accounts?: unknown }).accounts ?? []),
    )
      .then((a) => live && setAccounts(a))
      .catch(() => undefined); // the text field still works
    return () => {
      live = false;
    };
  }, [group]);
  const listed = new Set(splitLabels(notPeople).map((u) => u.replace(/^@/, "").toLowerCase()));
  const toggleAccount = (username: string, on: boolean) => {
    const rest = splitLabels(notPeople).filter(
      (u) => u.replace(/^@/, "").toLowerCase() !== username.toLowerCase(),
    );
    setNotPeople((on ? [...rest, username] : rest).join(", "));
  };
  const [reactions, setReactions] = useState(settings.standup.reactions.join(" "));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const num = (key: "amberOverdueTickets" | "amberLoad" | "redLoad") => (v: string) =>
    setRag({ ...rag, [key]: Number(v) });

  const save = async () => {
    const pctValue = Number(limitPct);
    const limitChanged = limitPct.trim() !== savedPct;
    if (limitChanged && (!limitPct.trim() || pctValue < 10 || pctValue > 200)) {
      setError("The load limit must be between 10% and 200%");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const statusLabels = Object.fromEntries(
        TICKET_STATUSES.map((s) => [s, splitLabels(labels[s])]),
      );
      await send("PATCH", `/api/v1/team-settings?group=${encodeURIComponent(group)}`, {
        rag,
        statusLabels,
        planning: {
          // Only when changed, so saving other settings never rounds the stored limit.
          ...(limitChanged && { loadLimit: pctValue / 100 }),
          spikeCapDays: spikeCap.trim() === "" ? null : Number(spikeCap),
          productGoal: productGoal.trim(),
        },
        agents,
        assist,
        // Blank items are left out; an empty list turns the checklist off.
        prep: {
          // A cleared field keeps what was saved; otherwise a whole number of days, 0 to 10.
          daysBefore:
            prepDays.trim() === "" || Number.isNaN(Number(prepDays))
              ? settings.prep.daysBefore
              : Math.min(10, Math.max(0, Math.round(Number(prepDays)))),
          items: prepItems.map((i) => ({ ...i, text: i.text.trim() })).filter((i) => i.text),
        },
        session: {
          ready: {
            // Emptied, the defaults: a ticket must have some way to be marked ready.
            labels: splitLabels(readyLabels).length
              ? splitLabels(readyLabels)
              : DEFAULT_READY.labels,
            needs: READY_CHECKS.filter((c) => readyNeeds.includes(c)),
            // Emptied, the defaults: with none, no ticket could ever have a priority.
            priorityLabels: splitLabels(priorityLabels).length
              ? splitLabels(priorityLabels)
              : DEFAULT_READY.priorityLabels,
            whyLength:
              whyLength.trim() === "" || Number.isNaN(Number(whyLength))
                ? ready.whyLength
                : Math.min(1000, Math.max(1, Math.round(Number(whyLength)))),
          },
        },
        cadence: {
          ...cadence,
          retroEvery: everyOf(every.retro),
          sessionEvery: everyOf(every.session),
        },
        // An emptied prompt goes back to the default rather than being refused.
        standup: {
          ...standup,
          amberPrompt: standup.amberPrompt.trim() || DEFAULT_AMBER_PROMPT,
          redPrompt: standup.redPrompt.trim() || DEFAULT_RED_PROMPT,
          reactions: parseReactionSet(reactions),
        },
        // Only when changed: it refreshes who's in the team for everyone (#132).
        ...(notPeople.trim() !== savedNotPeople && {
          members: { notPeople: splitLabels(notPeople).map((u) => u.replace(/^@/, "")) },
        }),
      }).then((v) => TeamSettingsSchema.parse((v as { settings: unknown }).settings));
      onClose(true);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  const field = (label: string, input: (id: string) => ReactNode) => {
    const fid = `${id}-${label.replace(/\W+/g, "-")}`;
    return (
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={fid} className="leading-snug">
          {label}
        </Label>
        {input(fid)}
      </div>
    );
  };
  const check = (label: string, checked: boolean, on: (v: boolean) => void) => {
    const fid = `${id}-${label.replace(/\W+/g, "-")}`;
    return (
      <div className="flex min-h-11 items-center gap-3">
        <Checkbox id={fid} checked={checked} onCheckedChange={(v) => on(v === true)} />
        <Label htmlFor={fid} className="font-normal">
          {label}
        </Label>
      </div>
    );
  };
  const GROUP = "flex flex-col gap-3 rounded-lg border border-border p-4";
  const LEGEND = "px-1 text-sm font-semibold";

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose(false)}>
      <DialogContent
        // A stray click outside must not throw away edits: Escape or Cancel closes.
        onInteractOutside={(e) => e.preventDefault()}
        aria-describedby={undefined}
        className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <DialogHeader>
            <DialogTitle>Team settings</DialogTitle>
          </DialogHeader>
          <fieldset className={GROUP}>
            <legend className={LEGEND}>When the tickets say amber or red</legend>
            {field("Amber once this many tickets are past due", (fid) => (
              <Input
                id={fid}
                type="number"
                min={1}
                max={100}
                step={1}
                required
                value={rag.amberOverdueTickets}
                onChange={(e) => num("amberOverdueTickets")(e.target.value)}
              />
            ))}
            {field("Amber when work left is over (× days left)", (fid) => (
              <Input
                id={fid}
                type="number"
                min={0.1}
                max={10}
                step={0.1}
                required
                value={rag.amberLoad}
                onChange={(e) => num("amberLoad")(e.target.value)}
              />
            ))}
            {field("Red when work left is over (× days left)", (fid) => (
              <Input
                id={fid}
                type="number"
                min={0.1}
                max={10}
                step={0.1}
                required
                value={rag.redLoad}
                onChange={(e) => num("redLoad")(e.target.value)}
              />
            ))}
            {check("Red when a ticket can't be finished before it's due", rag.redUnfit, (v) =>
              setRag({ ...rag, redUnfit: v }),
            )}
            {check("Red when a ticket is blocked", rag.redBlocked, (v) =>
              setRag({ ...rag, redBlocked: v }),
            )}
          </fieldset>
          <fieldset className={GROUP}>
            <legend className={LEGEND}>Planning</legend>
            {field("Warn when someone is planned past this share of their days (%)", (fid) => (
              <Input
                id={fid}
                type="number"
                min={10}
                max={200}
                value={limitPct}
                onChange={(e) => setLimitPct(e.target.value)}
              />
            ))}
            {field("Longest a spike may be estimated at (days; blank for no cap)", (fid) => (
              <Input
                id={fid}
                type="number"
                min={0.5}
                max={30}
                step={0.5}
                value={spikeCap}
                onChange={(e) => setSpikeCap(e.target.value)}
              />
            ))}
            {field("Product goal: what the product is working towards now", (fid) => (
              <Input
                id={fid}
                maxLength={500}
                placeholder="e.g. Imports customers can trust, by the spring release"
                value={productGoal}
                onChange={(e) => setProductGoal(e.target.value)}
              />
            ))}
            <p className="-mt-1 text-sm text-muted-foreground">
              Sprint goals should serve it; the goal coach asks for it when it isn't set.
            </p>
          </fieldset>
          <fieldset className={GROUP}>
            <legend className={LEGEND}>Assistance (an LLM, if this instance has one)</legend>
            <p className="text-sm text-muted-foreground">
              Suggestions only: people decide, and nothing is written for them. Every request shows
              what was sent to the model.
            </p>
            {check("Sprint goal coach and check in Planning", assist.planning, (v) =>
              setAssist({ ...assist, planning: v }),
            )}
            {check("Tidy up in the standup form", assist.standups, (v) =>
              setAssist({ ...assist, standups: v }),
            )}
            {check("Help me write my retro notes (each person's own sprint)", assist.retros, (v) =>
              setAssist({ ...assist, retros: v }),
            )}
            {check(
              "Send people's names (otherwise they're replaced: Person A, Person B…)",
              assist.includeNames,
              (v) => setAssist({ ...assist, includeNames: v }),
            )}
          </fieldset>
          <fieldset className={GROUP}>
            <legend className={LEGEND}>Retros and sprint sessions</legend>
            {(
              [
                ["retro", "Retro"],
                ["session", "Sprint session"],
              ] as const
            ).map(([k, name]) => (
              <div key={k} className="grid grid-cols-2 gap-3">
                {field(`${name}: every … sprints`, (fid) => (
                  <Input
                    id={fid}
                    type="number"
                    min={1}
                    max={6}
                    value={every[k]}
                    onChange={(e) => setEvery({ ...every, [k]: e.target.value })}
                  />
                ))}
                {field(`${name}: on`, (fid) => (
                  <select
                    id={fid}
                    className="h-11 rounded-md border border-input bg-card px-2 text-sm"
                    value={String(cadence[`${k}Day`])}
                    onChange={(e) =>
                      setCadence({
                        ...cadence,
                        [`${k}Day`]:
                          e.target.value === "last" || e.target.value === "first"
                            ? e.target.value
                            : Number(e.target.value),
                      })
                    }
                  >
                    <option value="last">The sprint's last day</option>
                    <option value="first">The first day of the next sprint</option>
                    {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d, i) => (
                      <option key={d} value={i}>
                        {d} of the sprint's last week
                      </option>
                    ))}
                  </select>
                ))}
              </div>
            ))}
          </fieldset>
          <fieldset className={GROUP}>
            <legend className={LEGEND}>Getting ready for the sprint session</legend>
            <p className="text-sm text-muted-foreground">
              A checklist on Today in the days before the next retro or sprint session, each person
              ticking off their own. Prep done beforehand keeps the session itself short. Remove
              every item to turn it off.
            </p>
            {field("Shows this many working days before", (fid) => (
              <Input
                id={fid}
                type="number"
                min={0}
                max={10}
                className="max-w-28"
                value={prepDays}
                onChange={(e) => setPrepDays(e.target.value)}
              />
            ))}
            <ol className="flex flex-col gap-3">
              {prepItems.map((item, i) => (
                <li
                  key={item.id}
                  className="flex flex-col gap-2 rounded-lg border border-border p-3"
                >
                  {field(`Item ${i + 1}`, (fid) => (
                    <Input
                      id={fid}
                      value={item.text}
                      maxLength={200}
                      onChange={(e) => setPrepItem(i, { text: e.target.value })}
                    />
                  ))}
                  <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
                    {field(`Item ${i + 1}: for`, (fid) => (
                      <select
                        id={fid}
                        className="h-11 rounded-md border border-input bg-card px-2 text-sm"
                        value={item.who}
                        onChange={(e) =>
                          setPrepItem(i, { who: e.target.value === "leads" ? "leads" : "everyone" })
                        }
                      >
                        <option value="everyone">Everyone</option>
                        <option value="leads">Leads only</option>
                      </select>
                    ))}
                    {field(`Item ${i + 1}: prepares`, (fid) => (
                      <select
                        id={fid}
                        className="h-11 rounded-md border border-input bg-card px-2 text-sm"
                        value={item.part ?? ""}
                        onChange={(e) =>
                          setPrepItem(i, {
                            part:
                              (["review", "retro", "refine", "plan"] as const).find(
                                (p) => p === e.target.value,
                              ) ?? null,
                          })
                        }
                      >
                        <option value="">The whole session</option>
                        <option value="review">Sprint Review</option>
                        <option value="retro">Retro</option>
                        <option value="refine">Backlog refinement</option>
                        <option value="plan">Sprint Planning</option>
                      </select>
                    ))}
                    {field(`Item ${i + 1}: done in`, (fid) => (
                      <select
                        id={fid}
                        className="h-11 rounded-md border border-input bg-card px-2 text-sm"
                        value={item.link ?? ""}
                        onChange={(e) =>
                          setPrepItem(i, {
                            link: (PREP_LINKS as readonly string[]).includes(e.target.value)
                              ? (e.target.value as PrepLink)
                              : null,
                          })
                        }
                      >
                        <option value="">Elsewhere</option>
                        <option value="tickets">Your tickets</option>
                        <option value="retro">The retro</option>
                        <option value="availability">Availability</option>
                        <option value="planning">Planning</option>
                        <option value="session">The sprint session</option>
                      </select>
                    ))}
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      onClick={() => setPrepItems(prepItems.filter((_, j) => j !== i))}
                    >
                      Remove<span className="sr-only"> item {i + 1}</span>
                    </Button>
                  </div>
                </li>
              ))}
            </ol>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={prepItems.length >= 20}
                onClick={() =>
                  setPrepItems([
                    ...prepItems,
                    {
                      id: `item-${Date.now().toString(36)}`,
                      text: "",
                      who: "everyone",
                      link: null,
                      part: null,
                    },
                  ])
                }
              >
                Add an item
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="min-h-11"
                onClick={() => setPrepItems(DEFAULT_PREP_ITEMS)}
              >
                Back to the suggested list
              </Button>
            </div>
          </fieldset>
          <fieldset className={GROUP}>
            <legend className={LEGEND}>Ready for a sprint</legend>
            <p className="text-sm text-muted-foreground">
              Backlog refinement checks each proposed ticket against this, and leads mark the ready
              ones with the first Ready label.
            </p>
            {field("Ready labels (comma-separated; the first is added)", (fid) => (
              <Input
                id={fid}
                value={readyLabels}
                onChange={(e) => setReadyLabels(e.target.value)}
              />
            ))}
            <div className="flex flex-col">
              <span className="text-sm font-medium">A ticket needs</span>
              {READY_CHECKS.map((c) => (
                <Fragment key={c}>
                  {check(READY_CHECK_NAMES[c], readyNeeds.includes(c), (on) =>
                    setReadyNeeds(on ? [...readyNeeds, c] : readyNeeds.filter((x) => x !== c)),
                  )}
                </Fragment>
              ))}
            </div>
            {field("Priority labels start with (comma-separated)", (fid) => (
              <Input
                id={fid}
                value={priorityLabels}
                onChange={(e) => setPriorityLabels(e.target.value)}
              />
            ))}
            {field("Characters of description that say why", (fid) => (
              <Input
                id={fid}
                type="number"
                min={1}
                max={1000}
                inputMode="numeric"
                value={whyLength}
                onChange={(e) => setWhyLength(e.target.value)}
              />
            ))}
          </fieldset>
          <fieldset className={GROUP}>
            <legend className={LEGEND}>Standups</legend>
            <div role="group" aria-labelledby={`${id}-sdays`} className="flex flex-col gap-1">
              <span id={`${id}-sdays`} className="text-sm font-medium">
                Standup days (people can set their own on Today)
              </span>
              <div className="flex flex-wrap gap-x-3">
                {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d, i) => (
                  <div key={d}>
                    {check(d, standup.days[i] ?? false, (v) =>
                      setStandup({
                        ...standup,
                        days: standup.days.map((x, j) => (j === i ? v : x)),
                      }),
                    )}
                  </div>
                ))}
              </div>
            </div>
            {field("Usual standup time (blank for any time)", (fid) => (
              <Input
                id={fid}
                type="time"
                value={standup.time ?? ""}
                onChange={(e) => setStandup({ ...standup, time: e.target.value || null })}
              />
            ))}
            {field("Team time zone (blank: none)", (fid) => (
              <>
                <Input
                  id={fid}
                  list={`${fid}-zones`}
                  value={standup.timeZone ?? ""}
                  onChange={(e) => setStandup({ ...standup, timeZone: e.target.value || null })}
                />
                <datalist id={`${fid}-zones`}>
                  {(Intl.supportedValuesOf?.("timeZone") ?? []).map((z) => (
                    <option key={z} value={z} />
                  ))}
                </datalist>
              </>
            ))}
            {field("Post by (a deadline in the team's time zone; blank: none)", (fid) => (
              <Input
                id={fid}
                type="time"
                value={standup.postBy ?? ""}
                onChange={(e) => setStandup({ ...standup, postBy: e.target.value || null })}
              />
            ))}
            {standup.postBy &&
              check("Tell the team's leads who is late, once a day", standup.lateToLeads, (v) =>
                setStandup({ ...standup, lateToLeads: v }),
              )}
            {field("How the team stands up", (fid) => (
              <select
                id={fid}
                className="h-11 rounded-md border border-input bg-card px-2 text-sm"
                value={standup.mode}
                onChange={(e) =>
                  setStandup({ ...standup, mode: e.target.value as typeof standup.mode })
                }
              >
                <option value="async">Async: post any time that day</option>
                <option value="meeting">A meeting, at the standup time</option>
              </select>
            ))}
            {field("Read receipts on updates", (fid) => (
              <select
                id={fid}
                className="h-11 rounded-md border border-input bg-card px-2 text-sm"
                value={standup.readReceipts}
                onChange={(e) =>
                  setStandup({
                    ...standup,
                    readReceipts: e.target.value as typeof standup.readReceipts,
                  })
                }
              >
                <option value="auto">Automatic: seen when someone opens or views it</option>
                <option value="manual">Manual: a Seen button</option>
                <option value="off">Off</option>
              </select>
            ))}
            {field("Reaction emoji (empty turns reactions off)", (fid) => (
              <Input
                id={fid}
                value={reactions}
                placeholder="e.g. 👍 🎉 👀"
                onChange={(e) => setReactions(e.target.value)}
              />
            ))}
            {check(
              "Let standups be added as comments on their tickets",
              standup.ticketComments,
              (v) => setStandup({ ...standup, ticketComments: v }),
            )}
            <p className="text-sm text-muted-foreground">
              Amber and red mean someone could use support. These prompts ask them what would help,
              so whoever reads it can act.
            </p>
            {field("Amber prompt", (fid) => (
              <Input
                id={fid}
                maxLength={300}
                value={standup.amberPrompt}
                onChange={(e) => setStandup({ ...standup, amberPrompt: e.target.value })}
              />
            ))}
            {field("Red prompt", (fid) => (
              <Input
                id={fid}
                maxLength={300}
                value={standup.redPrompt}
                onChange={(e) => setStandup({ ...standup, redPrompt: e.target.value })}
              />
            ))}
            {check(
              "Every update says what got done and what's next (blockers optional)",
              standup.requireDoneNext,
              (v) => setStandup({ ...standup, requireDoneNext: v }),
            )}
            {check(
              "Red must say what would help before it's posted",
              standup.requireHelpOnRed,
              (v) => setStandup({ ...standup, requireHelpOnRed: v }),
            )}
          </fieldset>
          <fieldset className={GROUP}>
            <legend className={LEGEND}>Members</legend>
            {accounts.length > 0 && (
              <fieldset className="flex flex-col">
                <legend className="text-sm font-medium">
                  Accounts that aren't people (tick to leave out of the team)
                </legend>
                <ul className="flex max-h-60 flex-col overflow-y-auto">
                  {accounts.map((a, i) => {
                    // Ids from the position, not the label: two labels can read alike.
                    const aid = `${id}-acct-${i}`;
                    return (
                      <li key={a.username} className="flex min-h-11 items-center gap-3">
                        <Checkbox
                          id={aid}
                          checked={listed.has(a.username.toLowerCase())}
                          onCheckedChange={(v) => toggleAccount(a.username, v === true)}
                        />
                        {/* The label fills the row: a 44 px target, not just the box. */}
                        <Label
                          htmlFor={aid}
                          className="flex min-h-11 flex-1 cursor-pointer items-center font-normal"
                        >
                          {a.name} (@{a.username})
                          {a.looksLikeBot && (
                            <span className="text-muted-foreground"> · looks like a bot</span>
                          )}
                        </Label>
                      </li>
                    );
                  })}
                </ul>
              </fieldset>
            )}
            {field("Usernames left out (comma-separated)", (fid) => (
              <Input
                id={fid}
                value={notPeople}
                placeholder="e.g. sonarqube, renovate"
                onChange={(e) => setNotPeople(e.target.value)}
                aria-describedby={`${fid}-note`}
              />
            ))}
            <p
              id={`${id}-${"Usernames left out (comma-separated)".replace(/\W+/g, "-")}-note`}
              className="-mt-1 text-sm text-muted-foreground"
            >
              Integrations that sign in as ordinary GitLab users (SonarQube, Renovate, a CI user).
              They're left out of Availability, capacity, Health and reminders here; nothing changes
              in GitLab. Bot users and access-token accounts are left out already.
            </p>
          </fieldset>
          <fieldset className={GROUP}>
            <legend className={LEGEND}>Agents (API tokens)</legend>
            <p className="text-sm text-muted-foreground">
              What agents may do as a person, kind by kind. "At once" needs a token with
              write:direct; other tokens' writes still wait in their person's Inbox.
            </p>
            {DRAFT_KINDS.map((kind) => (
              <Fragment key={kind}>
                {field(`${DRAFT_KIND_NAME[kind]}s`, (fid) => (
                  <select
                    id={fid}
                    className="h-11 rounded-md border border-input bg-card px-2 text-sm"
                    value={agents.writes[kind]}
                    onChange={(e) =>
                      setAgents({
                        ...agents,
                        writes: { ...agents.writes, [kind]: e.target.value as AgentWriteMode },
                      })
                    }
                  >
                    {AGENT_WRITE_MODES.map((m) => (
                      <option key={m} value={m}>
                        {AGENT_WRITE_MODE_NAME[m]}
                      </option>
                    ))}
                  </select>
                ))}
              </Fragment>
            ))}
            {field("Days a draft waits for approval before it expires", (fid) => (
              <Input
                id={fid}
                type="number"
                min={1}
                max={30}
                value={agents.draftExpiryDays}
                onChange={(e) => setAgents({ ...agents, draftExpiryDays: Number(e.target.value) })}
              />
            ))}
          </fieldset>
          <fieldset className={GROUP}>
            <legend className={LEGEND}>Status labels (comma-separated, any case)</legend>
            {TICKET_STATUSES.map((s) => (
              <div key={s}>
                {field(STATUS_NAMES[s], (fid) => (
                  <Input
                    id={fid}
                    value={labels[s]}
                    onChange={(e) => setLabels({ ...labels, [s]: e.target.value })}
                  />
                ))}
              </div>
            ))}
            <p className="text-sm text-muted-foreground">
              GitLab Free lets a ticket carry two of these at once; Health flags tickets that do.
            </p>
          </fieldset>
          {error && (
            <p role="alert" className="text-sm text-warn-ink">
              {error}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
