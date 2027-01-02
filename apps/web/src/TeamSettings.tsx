import {
  AGENT_WRITE_MODES,
  type AgentWriteMode,
  ATTACHMENT_KIND_NAMES,
  ATTACHMENT_KINDS,
  type AttachmentStatus,
  AttachmentStatusSchema,
  type AttachmentUsage,
  AttachmentUsageSchema,
  DEFAULT_AMBER_PROMPT,
  DEFAULT_PREP_ITEMS,
  DEFAULT_READY,
  DEFAULT_RED_PROMPT,
  DRAFT_KIND_NAME,
  DRAFT_KINDS,
  type DueDateMeans,
  PREP_LINKS,
  PREP_WHO,
  PREP_WHO_NAMES,
  type PrepItem,
  type PrepLink,
  type PrepWho,
  READY_CHECK_NAMES,
  READY_CHECKS,
  type ReadyCheck,
  type RefinementDay,
  type RitualDay,
  ROLE_NAMES,
  STATUS_NAMES,
  sizeText,
  TEAM_ROLES,
  type TeamAccount,
  TeamAccountSchema,
  type TeamRole,
  TICKET_STATUSES,
} from "@openrituals/shared";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { forgetAssistStatus, ProductGoalCheck } from "./Assist.js";
import { forgetAttachmentStatus, useAttachmentStatus } from "./Attach.js";
import { fetchParsed, send } from "./api.js";
import {
  CARD,
  Check,
  DayChecks,
  Field,
  Group,
  patchSettings,
  SELECT,
  SectionForm,
  type SectionProps,
  useDraft,
} from "./SettingsFields.js";
import { parseReactionSet } from "./StandupReactions.js";
import { changed } from "./settingsLayout.js";

/** Agent write modes (#128), in words for leads. */
export const AGENT_WRITE_MODE_NAME: Record<AgentWriteMode, string> = {
  direct: "At once (if the agent's token allows it)",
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

/** A whole number from typed text within [min, max]; blank or not a number: `fallback`. */
const wholeIn = (text: string, min: number, max: number, fallback: number) =>
  text.trim() === "" || Number.isNaN(Number(text))
    ? fallback
    : Math.min(max, Math.max(min, Math.round(Number(text))));

const ZONES = () => Intl.supportedValuesOf?.("timeZone") ?? [];

/** Team & people (#258): the team's time zone and the accounts that aren't people (#68, #132). */
export function TeamPeopleSection({ group, settings, editable, onSaved }: SectionProps) {
  const savedNotPeople = settings.members.notPeople.join(", ");
  const { draft, set, dirty, undo } = useDraft({
    timeZone: settings.standup.timeZone ?? "",
    notPeople: savedNotPeople,
    roles: settings.members.roles as Record<string, TeamRole[]>,
    reportersAreStakeholders: settings.members.reportersAreStakeholders,
    developersOnly: settings.members.developersOnly,
  });
  // The group's accounts to choose from (#68); the text field stays the list, so a username
  // that isn't listed can still be typed.
  // Everyone sees people's roles (#298); leads change them.
  const [accounts, setAccounts] = useState<TeamAccount[] | null>(null);
  const [accountsError, setAccountsError] = useState<string | null>(null);
  const [accountsTry, setAccountsTry] = useState(0);
  useEffect(() => {
    let live = true;
    setAccountsError(null);
    fetchParsed(`/api/v1/team-settings/accounts?group=${encodeURIComponent(group)}`, (v) =>
      TeamAccountSchema.array().parse((v as { accounts?: unknown }).accounts ?? []),
    )
      .then((a) => live && setAccounts(a))
      .catch((err: Error) => {
        if (!live) return;
        // The usernames field still works; roles need the list, so say so.
        setAccounts(null);
        setAccountsError(err.message);
      });
    return () => {
      live = false;
    };
  }, [group, accountsTry]);
  const plain = (u: string) => u.replace(/^@/, "").toLowerCase();
  const listed = new Set(splitLabels(draft.notPeople).map(plain));
  const toggle = (username: string, on: boolean) => {
    const rest = splitLabels(draft.notPeople).filter((u) => plain(u) !== username.toLowerCase());
    set({ notPeople: (on ? [...rest, username] : rest).join(", ") });
  };
  return (
    <SectionForm
      title="Team & people"
      editable={editable}
      dirty={dirty}
      onUndo={undo}
      onSave={async () => {
        onSaved(
          await patchSettings(group, {
            standup: { timeZone: draft.timeZone.trim() || null },
            // Only what changed: it refreshes who's in the team for everyone (#132, #298).
            ...((draft.notPeople.trim() !== savedNotPeople ||
              changed(draft.roles, settings.members.roles) ||
              draft.reportersAreStakeholders !== settings.members.reportersAreStakeholders ||
              draft.developersOnly !== settings.members.developersOnly) && {
              members: {
                ...(draft.notPeople.trim() !== savedNotPeople && {
                  notPeople: splitLabels(draft.notPeople).map((u) => u.replace(/^@/, "")),
                }),
                // Only the people whose roles changed, [] for back to GitLab's: another lead's
                // edits to other people stand.
                ...(changed(draft.roles, settings.members.roles) && {
                  roles: roleChanges(settings.members.roles, draft.roles),
                }),
                ...(draft.reportersAreStakeholders !==
                  settings.members.reportersAreStakeholders && {
                  reportersAreStakeholders: draft.reportersAreStakeholders,
                }),
                ...(draft.developersOnly !== settings.members.developersOnly && {
                  developersOnly: draft.developersOnly,
                }),
              },
            }),
          }),
        );
      }}
    >
      <Group title="Time zone">
        <Field
          label="Team time zone"
          hint="Standup times and deadlines, and updates written ahead, follow it. Blank: each person's own time zone."
        >
          {(id, hint) => (
            <>
              <Input
                id={id}
                aria-describedby={hint}
                list={`${id}-zones`}
                placeholder="e.g. Europe/London"
                className="max-w-sm"
                value={draft.timeZone}
                onChange={(e) => set({ timeZone: e.target.value })}
              />
              <datalist id={`${id}-zones`}>
                {ZONES().map((z) => (
                  <option key={z} value={z} />
                ))}
              </datalist>
            </>
          )}
        </Field>
      </Group>
      <Group
        title="Roles"
        hint="Who's asked to do what around the rituals; see the Roles guide. By default from GitLab: Maintainers and Owners are product owner and facilitator, everyone else a developer (Reporters and Guests can count as stakeholders, below). Stakeholders are left out of standups, capacity and the retro, and offered the review. What people may do stays GitLab's."
      >
        {accounts === null && !accountsError && (
          <p className="text-sm text-muted-foreground">Loading the group's members…</p>
        )}
        {accountsError && (
          <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-warn-ink">
            Couldn't load the group's members: {accountsError}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11"
              onClick={() => setAccountsTry((n) => n + 1)}
            >
              Try again
            </Button>
          </p>
        )}
        {accounts && (
          <ul aria-label="People and their roles" className="flex flex-col divide-y divide-border">
            {accounts
              .filter((a) => !listed.has(a.username.toLowerCase()))
              .map((a, i) => {
                // Usernames match in any case, as on the server.
                const own = Object.entries(draft.roles).find(
                  ([u]) => u.toLowerCase() === a.username.toLowerCase(),
                )?.[1];
                const roles =
                  own ?? gitlabDefaultRoles(a.gitlabRole, draft.reportersAreStakeholders);
                const setRoles = (next: TeamRole[] | null) => {
                  const rest = Object.fromEntries(
                    Object.entries(draft.roles).filter(
                      ([u]) => u.toLowerCase() !== a.username.toLowerCase(),
                    ),
                  );
                  set({ roles: next?.length ? { ...rest, [a.username]: next } : rest });
                };
                return (
                  <li key={a.username} className="flex flex-col gap-1 py-2">
                    <span>
                      {a.name} <span className="text-muted-foreground">@{a.username}</span>{" "}
                      <span className="text-xs text-muted-foreground">
                        GitLab {a.gitlabRole} · {own ? "set here" : "from GitLab"}
                      </span>
                    </span>
                    <span className="flex flex-wrap items-center gap-x-4">
                      {TEAM_ROLES.map((r) => {
                        const rid = `${group}-role-${i}-${r}`;
                        return (
                          <span key={r} className="flex min-h-11 items-center gap-2">
                            <Checkbox
                              id={rid}
                              checked={roles.includes(r)}
                              // Everyone has a role: the last one stays (Use GitLab's resets).
                              disabled={roles.length === 1 && roles.includes(r)}
                              onCheckedChange={(v) =>
                                setRoles(
                                  v === true
                                    ? TEAM_ROLES.filter((x) => x === r || roles.includes(x))
                                    : roles.filter((x) => x !== r),
                                )
                              }
                            />
                            <Label htmlFor={rid} className="font-normal">
                              {ROLE_NAMES[r]}
                              <span className="sr-only"> for {a.name}</span>
                            </Label>
                          </span>
                        );
                      })}
                      {own && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="min-h-11"
                          onClick={() => setRoles(null)}
                        >
                          Use GitLab's<span className="sr-only"> roles for {a.name}</span>
                        </Button>
                      )}
                    </span>
                  </li>
                );
              })}
          </ul>
        )}
        <Check
          label="GitLab Reporters and Guests are stakeholders unless set here"
          hint="Off (the default): they count as developers. On: they're left out of standups, capacity and the retro, and offered the review."
          checked={draft.reportersAreStakeholders}
          onChange={(v) => set({ reportersAreStakeholders: v })}
        />
        <Check
          label="Standups and capacity are for developers only"
          hint="Off (the default): everyone on the team is asked for standups and counted in capacity. On: product owners and facilitators who aren't also developers aren't asked for standups (unless they choose their own days) or counted in capacity; work assigned to them still shows."
          checked={draft.developersOnly}
          onChange={(v) => set({ developersOnly: v })}
        />
      </Group>
      <Group
        title="Accounts that aren't people"
        hint="Integrations that sign in as ordinary GitLab users (SonarQube, Renovate, a CI user). Ticked, they're left out of Availability, capacity, Health, standups and reminders here; nothing changes in GitLab. Bot users and access-token accounts are left out already."
      >
        {editable && accounts === null && (
          <p className="text-sm text-muted-foreground">Loading the group's members…</p>
        )}
        {accounts && accounts.length > 0 && (
          <ul aria-label="The group's members" className="flex flex-col">
            {accounts.map((a, i) => {
              // Ids from the position, not the label: two labels can read alike.
              const aid = `${group}-acct-${i}`;
              return (
                <li key={a.username} className="flex min-h-11 items-center gap-3">
                  <Checkbox
                    id={aid}
                    checked={listed.has(a.username.toLowerCase())}
                    onCheckedChange={(v) => toggle(a.username, v === true)}
                  />
                  <Label
                    htmlFor={aid}
                    className="flex min-h-11 flex-1 cursor-pointer flex-wrap items-center gap-x-1.5 font-normal"
                  >
                    {a.name} <span className="text-muted-foreground">@{a.username}</span>
                    {a.looksLikeBot && (
                      <span className="rounded bg-amber-soft px-1.5 py-0.5 text-xs font-semibold text-amber-ink">
                        looks like a bot
                      </span>
                    )}
                  </Label>
                </li>
              );
            })}
          </ul>
        )}
        <Field
          label="Usernames left out (comma-separated)"
          hint={editable ? "The ticks above fill this in; type any that aren't listed." : undefined}
        >
          {(id, hint) => (
            <Input
              id={id}
              aria-describedby={hint}
              value={draft.notPeople}
              placeholder="none"
              onChange={(e) => set({ notPeople: e.target.value })}
            />
          )}
        </Field>
      </Group>
    </SectionForm>
  );
}

/** Standups (#258): when, what an update says, and how people respond to it. */
export function StandupsSection({ group, settings, editable, onSaved }: SectionProps) {
  const s = settings.standup;
  const { draft, set, dirty, undo } = useDraft({
    days: s.days,
    time: s.time ?? "",
    mode: s.mode,
    postBy: s.postBy ?? "",
    chatReminderAt: s.chatReminderAt ?? "",
    lateToLeads: s.lateToLeads,
    lateToPerson: s.lateToPerson,
    flagPostedLate: s.flagPostedLate,
    requireDoneNext: s.requireDoneNext,
    requireTickets: s.requireTickets,
    requireHelpOnRed: s.requireHelpOnRed,
    amberPrompt: s.amberPrompt,
    redPrompt: s.redPrompt,
    reactions: s.reactions.join(" "),
    readReceipts: s.readReceipts,
    pinning: s.pinning,
    ticketComments: s.ticketComments,
    backfillDays: String(s.backfillDays),
  });
  return (
    <SectionForm
      title="Standups"
      editable={editable}
      dirty={dirty}
      onUndo={undo}
      onSave={async () => {
        onSaved(
          await patchSettings(group, {
            standup: {
              ...draft,
              time: draft.time || null,
              postBy: draft.postBy || null,
              chatReminderAt: draft.chatReminderAt || null,
              // An emptied prompt goes back to the default rather than being refused.
              amberPrompt: draft.amberPrompt.trim() || DEFAULT_AMBER_PROMPT,
              redPrompt: draft.redPrompt.trim() || DEFAULT_RED_PROMPT,
              reactions: parseReactionSet(draft.reactions),
              backfillDays: wholeIn(draft.backfillDays, 0, 90, s.backfillDays),
            },
          }),
        );
      }}
    >
      <Group
        title="When"
        hint={`Times are in the team's time zone${s.timeZone ? ` (${s.timeZone})` : ", set in Team & people (none yet: each person's own)"}.`}
      >
        <DayChecks
          label="Standup days (people can choose their own in Your standups)"
          days={draft.days}
          onChange={(days) => set({ days })}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="How the team stands up">
            {(id) => (
              <select
                id={id}
                className={SELECT}
                value={draft.mode}
                onChange={(e) => set({ mode: e.target.value as typeof draft.mode })}
              >
                <option value="async">Async: post any time that day</option>
                <option value="meeting">A meeting, at the standup time</option>
              </select>
            )}
          </Field>
          <Field
            label="Usual standup time"
            hint="When the team stands up (a meeting's time), shown on Today. It never makes anyone late. Blank: any time."
          >
            {(id, hint) => (
              <Input
                id={id}
                type="time"
                aria-describedby={hint}
                value={draft.time}
                onChange={(e) => set({ time: e.target.value })}
              />
            )}
          </Field>
          <Field
            label="Post by"
            hint="The deadline for the day's update. After it, anyone who hasn't posted is late: Today tells them, and a notice goes out just after the deadline. Blank: none."
          >
            {(id, hint) => (
              <Input
                id={id}
                type="time"
                aria-describedby={hint}
                value={draft.postBy}
                onChange={(e) => set({ postBy: e.target.value })}
              />
            )}
          </Field>
          <Field
            label="Remind in the team chat at"
            hint="One message in the team's chat naming who works that day and hasn't posted yet; none when everyone has. Needs the chat webhook below and the team's time zone (Team & people). Starts tomorrow if the time has passed today. Blank: none."
          >
            {(id, hint) => (
              <Input
                id={id}
                type="time"
                aria-describedby={hint}
                value={draft.chatReminderAt}
                onChange={(e) => set({ chatReminderAt: e.target.value })}
              />
            )}
          </Field>
        </div>
        <Field
          label="Days back people can post or change their update"
          hint="For a day someone forgot, or to fix an earlier update. 0: today only."
        >
          {(id, hint) => (
            <Input
              id={id}
              type="number"
              inputMode="numeric"
              min={0}
              max={90}
              className="max-w-28"
              aria-describedby={hint}
              value={draft.backfillDays}
              onChange={(e) => set({ backfillDays: e.target.value })}
            />
          )}
        </Field>
        {draft.postBy && (
          <>
            <Check
              label="Mark updates posted after the deadline as late"
              hint={
                "Off: once someone posts, they aren't flagged (\"Posted late\"); until then they're still late."
              }
              checked={draft.flagPostedLate}
              onChange={(v) => set({ flagPostedLate: v })}
            />
            <Check
              label="Tell each person who hasn't posted that they're late"
              hint="A notification and a push at the deadline. Off: they're still shown as late in the app."
              checked={draft.lateToPerson}
              onChange={(v) => set({ lateToPerson: v })}
            />
            <Check
              label="Tell the team's leads who is late, once a day"
              checked={draft.lateToLeads}
              onChange={(v) => set({ lateToLeads: v })}
            />
          </>
        )}
      </Group>
      <Group
        title="What an update must say"
        folded
        hint="Amber and red mean someone could use support. The prompts ask them what would help, so whoever reads it can act."
      >
        <Check
          label="Every update says what got done and what's next (blockers optional)"
          checked={draft.requireDoneNext}
          onChange={(v) => set({ requireDoneNext: v })}
        />
        <Check
          label="Every update names the ticket for what got done and what's next (a part can be marked not on a ticket)"
          checked={draft.requireTickets}
          onChange={(v) => set({ requireTickets: v })}
        />
        <Check
          label="Red must say what would help before it's posted"
          checked={draft.requireHelpOnRed}
          onChange={(v) => set({ requireHelpOnRed: v })}
        />
        <Field label="Amber prompt">
          {(id) => (
            <Input
              id={id}
              maxLength={300}
              value={draft.amberPrompt}
              onChange={(e) => set({ amberPrompt: e.target.value })}
            />
          )}
        </Field>
        <Field label="Red prompt">
          {(id) => (
            <Input
              id={id}
              maxLength={300}
              value={draft.redPrompt}
              onChange={(e) => set({ redPrompt: e.target.value })}
            />
          )}
        </Field>
      </Group>
      <Group title="Reactions, read receipts, tickets and pins" folded>
        <Field label="Reaction emoji" hint="Separated by spaces. Empty turns reactions off.">
          {(id, hint) => (
            <Input
              id={id}
              aria-describedby={hint}
              value={draft.reactions}
              placeholder="e.g. 👍 🎉 👀"
              onChange={(e) => set({ reactions: e.target.value })}
            />
          )}
        </Field>
        <Field label="Read receipts on updates">
          {(id) => (
            <select
              id={id}
              className={SELECT}
              value={draft.readReceipts}
              onChange={(e) => set({ readReceipts: e.target.value as typeof draft.readReceipts })}
            >
              <option value="auto">Automatic: seen when someone opens or views it</option>
              <option value="manual">Manual: a Seen button</option>
              <option value="off">Off</option>
            </select>
          )}
        </Field>
        <Check
          label="Let standups be added as comments on their tickets"
          checked={draft.ticketComments}
          onChange={(v) => set({ ticketComments: v })}
        />
        <Field label="Who can pin team conversation messages">
          {(id) => (
            <select
              id={id}
              className={SELECT}
              value={draft.pinning}
              onChange={(e) => set({ pinning: e.target.value as typeof draft.pinning })}
            >
              <option value="everyone">Everyone in the team</option>
              <option value="leads">Leads only</option>
            </select>
          )}
        </Field>
      </Group>
    </SectionForm>
  );
}

/** Sprints (#258): planning limits, the product goal and what counts as ready (#238). */
export function SprintsSection({ group, settings, editable, onSaved }: SectionProps) {
  const p = settings.planning;
  const ready = settings.session.ready;
  const savedPct = String(Math.round(p.loadLimit * 1000) / 10);
  const { draft, set, dirty, undo } = useDraft({
    limitPct: savedPct,
    spikeCap: p.spikeCapDays === null ? "" : String(p.spikeCapDays),
    productGoal: p.productGoal,
    backlogLabel: p.backlogLabel ?? "",
    unsortedLabels: p.unsortedLabels.join(", "),
    blockedLabel: p.blockedLabel ?? "",
    dueDateMeans: p.dueDateMeans,
    todoLabels: p.todoLabels.join(", "),
    closedLabels: p.closedLabels.join(", "),
    checkStatuses: p.checkStatuses,
    uncheckedLabels: p.uncheckedLabels.join(", "),
    backlogUnassigned: p.backlogUnassigned,
    epicsAssigned: p.epicsAssigned,
    closedNeedsComment: p.closedNeedsComment,
    readyLabels: ready.labels.join(", "),
    readyNeeds: ready.needs as ReadyCheck[],
    priorityLabels: ready.priorityLabels.join(", "),
    whyLength: String(ready.whyLength),
    splitDays: String(ready.splitDays),
  });
  return (
    <SectionForm
      title="Sprints"
      editable={editable}
      dirty={dirty}
      onUndo={undo}
      onSave={async () => {
        const pct = Number(draft.limitPct);
        const limitChanged = draft.limitPct.trim() !== savedPct;
        if (limitChanged && (!draft.limitPct.trim() || pct < 10 || pct > 200)) {
          throw new Error("The load limit must be between 10% and 200%");
        }
        onSaved(
          await patchSettings(group, {
            planning: {
              // Only when changed, so saving other settings never rounds the stored limit.
              ...(limitChanged && { loadLimit: pct / 100 }),
              spikeCapDays: draft.spikeCap.trim() === "" ? null : Number(draft.spikeCap),
              productGoal: draft.productGoal.trim(),
              // Sorting into the backlog (#335): blank turns it off.
              backlogLabel: draft.backlogLabel.trim() || null,
              unsortedLabels: splitLabels(draft.unsortedLabels),
              blockedLabel: draft.blockedLabel.trim() || null,
              dueDateMeans: draft.dueDateMeans,
              todoLabels: splitLabels(draft.todoLabels),
              closedLabels: splitLabels(draft.closedLabels),
              checkStatuses: draft.checkStatuses,
              uncheckedLabels: splitLabels(draft.uncheckedLabels),
              backlogUnassigned: draft.backlogUnassigned,
              epicsAssigned: draft.epicsAssigned,
              closedNeedsComment: draft.closedNeedsComment,
            },
            session: {
              ready: {
                // Emptied, the defaults: a ticket must have some way to be marked ready.
                labels: splitLabels(draft.readyLabels).length
                  ? splitLabels(draft.readyLabels)
                  : DEFAULT_READY.labels,
                needs: READY_CHECKS.filter((c) => draft.readyNeeds.includes(c)),
                // Emptied, the defaults: with none, no ticket could ever have a priority.
                priorityLabels: splitLabels(draft.priorityLabels).length
                  ? splitLabels(draft.priorityLabels)
                  : DEFAULT_READY.priorityLabels,
                whyLength: wholeIn(draft.whyLength, 1, 1000, ready.whyLength),
                // Only when changed, and as typed (#295): never rounded or silently turned off.
                ...(draft.splitDays !== String(ready.splitDays) && {
                  splitDays: dayCount(draft.splitDays, ready.splitDays),
                }),
              },
            },
          }),
        );
      }}
    >
      <Group title="Product goal">
        <Field
          label="What the product is working towards now"
          hint="One long-term objective for the product, shared by the whole team and all its projects. Every sprint goal should move towards it, and the goal coach checks sprint goals against it."
        >
          {(id, hint) => (
            <Input
              id={id}
              aria-describedby={hint}
              maxLength={500}
              placeholder="e.g. Teams can move their data in without help, by the spring release"
              value={draft.productGoal}
              onChange={(e) => set({ productGoal: e.target.value })}
            />
          )}
        </Field>
        <details className="text-sm">
          <summary className="inline-flex min-h-11 cursor-pointer items-center font-medium text-primary">
            How to write one
          </summary>
          <div className="flex flex-col gap-2 pb-1 text-ink-2">
            <ul className="list-disc space-y-1 pl-5">
              <li>
                <strong>An outcome</strong> for the people who use the product or for the business,
                not a list of features.
              </li>
              <li>
                <strong>One goal at a time.</strong> When it's met, or no longer worth it, set the
                next.
              </li>
              <li>
                <strong>You can tell when it's met:</strong> a number, a date, or something you
                could show.
              </li>
              <li>
                <strong>Months of work:</strong> bigger than one sprint, more concrete than a
                vision.
              </li>
            </ul>
            <p>
              <strong>Weak:</strong> "Build the import tool, the API and the new dashboard."
              <br />
              <strong>Better:</strong> "New teams can bring their existing data in themselves in
              under an hour, by the spring release."
            </p>
          </div>
        </details>
        {editable && (
          <ProductGoalCheck
            group={group}
            goal={draft.productGoal}
            onUse={(productGoal) => set({ productGoal })}
          />
        )}
      </Group>
      <Group title="Planning">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Load limit (%)"
            hint="Planning warns when someone is planned past this share of their working days."
          >
            {(id, hint) => (
              <Input
                id={id}
                type="number"
                min={10}
                max={200}
                step="any"
                aria-describedby={hint}
                value={draft.limitPct}
                onChange={(e) => set({ limitPct: e.target.value })}
              />
            )}
          </Field>
          <Field
            label="Spike timebox (days)"
            hint="The longest a spike may be estimated at. Blank: no cap."
          >
            {(id, hint) => (
              <Input
                id={id}
                type="number"
                min={0.5}
                max={30}
                step="any"
                aria-describedby={hint}
                value={draft.spikeCap}
                onChange={(e) => set({ spikeCap: e.target.value })}
              />
            )}
          </Field>
        </div>
      </Group>
      <Group title="Ticket dates">
        <Field
          label="The due date means"
          hint="The day it was finished: open tickets need no due date and are never overdue. The Roadmap draws them from their start date to today, and only a ticket being worked on needs a start date."
        >
          {(id, hint) => (
            <select
              id={id}
              aria-describedby={hint}
              className={SELECT}
              value={draft.dueDateMeans}
              onChange={(e) => set({ dueDateMeans: e.target.value as DueDateMeans })}
            >
              <option value="plan">When it should be finished (a plan)</option>
              <option value="finished">The day it was finished</option>
            </select>
          )}
        </Field>
      </Group>
      <Group
        title="Sorting into the backlog"
        hint="Optional. With a backlog label, Planning lists open issues nobody has sorted under Unsorted, and you put them into the backlog (or Blocked) on purpose. The labels are written to GitLab with the plan. Labels as GitLab spells them."
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Backlog label"
            hint="Added when an issue is sorted into the backlog. Blank: no sorting."
          >
            {(id, hint) => (
              <Input
                id={id}
                aria-describedby={hint}
                placeholder="e.g. status::In Refinement"
                value={draft.backlogLabel}
                onChange={(e) => set({ backlogLabel: e.target.value })}
              />
            )}
          </Field>
          <Field
            label="Blocked label"
            hint="Added when an issue is moved to Blocked. Blank: the first blocked status label."
          >
            {(id, hint) => (
              <Input
                id={id}
                aria-describedby={hint}
                placeholder="e.g. status::Blocked"
                value={draft.blockedLabel}
                onChange={(e) => set({ blockedLabel: e.target.value })}
              />
            )}
          </Field>
        </div>
        <Field
          label="Not sorted yet (comma-separated)"
          hint="Labels a new issue has before anyone sorts it, taken off when it's sorted. An issue with none of the team's status, Ready or backlog labels counts as unsorted too."
        >
          {(id, hint) => (
            <Input
              id={id}
              aria-describedby={hint}
              placeholder="e.g. status::New"
              value={draft.unsortedLabels}
              onChange={(e) => set({ unsortedLabels: e.target.value })}
            />
          )}
        </Field>
      </Group>
      <Group
        title="Status checks"
        hint="Each ticket on the Roadmap shows its status. The checks point out one that doesn't fit, such as In progress in no sprint, or Done with boxes not ticked, and say what to do. Nothing is changed in GitLab. Draft is the Not sorted yet labels above; the labels for In progress, Review and Done are in Health signals."
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="To Do labels (comma-separated)"
            hint="Planned into a sprint and not started."
          >
            {(id, hint) => (
              <Input
                id={id}
                aria-describedby={hint}
                value={draft.todoLabels}
                onChange={(e) => set({ todoLabels: e.target.value })}
              />
            )}
          </Field>
          <Field
            label="Closed labels (comma-separated)"
            hint="Not needed any more: obsolete, a duplicate, or carried elsewhere."
          >
            {(id, hint) => (
              <Input
                id={id}
                aria-describedby={hint}
                value={draft.closedLabels}
                onChange={(e) => set({ closedLabels: e.target.value })}
              />
            )}
          </Field>
        </div>
        <Check
          label="Point out tickets whose status doesn't fit"
          checked={draft.checkStatuses}
          onChange={(v) => set({ checkStatuses: v })}
        />
        {draft.checkStatuses && (
          <>
            <Check
              label="A ticket in the backlog should have nobody assigned"
              checked={draft.backlogUnassigned}
              onChange={(v) => set({ backlogUnassigned: v })}
            />
            <Check
              label="A ticket closed as not needed should have a comment saying why"
              checked={draft.closedNeedsComment}
              onChange={(v) => set({ closedNeedsComment: v })}
            />
            <Check
              label="An epic in progress should have somebody assigned"
              checked={draft.epicsAssigned}
              onChange={(v) => set({ epicsAssigned: v })}
            />
            <Field
              label="Labels of epics (comma-separated)"
              hint="And of any others that run across sprints. None of the other checks apply to them."
            >
              {(id, hint) => (
                <Input
                  id={id}
                  aria-describedby={hint}
                  value={draft.uncheckedLabels}
                  onChange={(e) => set({ uncheckedLabels: e.target.value })}
                />
              )}
            </Field>
          </>
        )}
      </Group>
      <Group
        title="Ready for a sprint"
        hint="Backlog refinement checks each proposed ticket against this, and leads mark the ready ones with the first Ready label."
      >
        <Field label="Ready labels (comma-separated)" hint="The first is the one added.">
          {(id, hint) => (
            <Input
              id={id}
              aria-describedby={hint}
              value={draft.readyLabels}
              onChange={(e) => set({ readyLabels: e.target.value })}
            />
          )}
        </Field>
        <div role="group" aria-label="A ticket needs" className="flex flex-col">
          <span className="text-sm font-medium">A ticket needs</span>
          {READY_CHECKS.map((c) => (
            <Check
              key={c}
              label={READY_CHECK_NAMES[c]}
              checked={draft.readyNeeds.includes(c)}
              onChange={(on) =>
                set({
                  readyNeeds: on
                    ? [...draft.readyNeeds, c]
                    : draft.readyNeeds.filter((x) => x !== c),
                })
              }
            />
          ))}
        </div>
      </Group>
      <Group title="How priority and “why” are read" folded>
        <Field label="Priority labels start with (comma-separated)">
          {(id) => (
            <Input
              id={id}
              value={draft.priorityLabels}
              onChange={(e) => set({ priorityLabels: e.target.value })}
            />
          )}
        </Field>
        <Field
          label="Characters of description that say why"
          hint="A description at least this long counts as saying why the ticket matters."
        >
          {(id, hint) => (
            <Input
              id={id}
              type="number"
              min={1}
              max={1000}
              inputMode="numeric"
              className="max-w-40"
              aria-describedby={hint}
              value={draft.whyLength}
              onChange={(e) => set({ whyLength: e.target.value })}
            />
          )}
        </Field>
        <Field
          label="Suggest splitting tickets estimated over (days)"
          hint="Refinement hints that a ticket this big may be worth splitting into smaller ones. 0: never."
        >
          {(id, hint) => (
            <Input
              id={id}
              type="number"
              min={0}
              max={30}
              step="any"
              inputMode="decimal"
              className="max-w-40"
              aria-describedby={hint}
              value={draft.splitDays}
              onChange={(e) => set({ splitDays: e.target.value })}
            />
          )}
        </Field>
      </Group>
    </SectionForm>
  );
}

/** Days from a field (0 to 30); a cleared or out-of-range one keeps what was saved. */
const dayCount = (v: string, saved: number) => {
  const n = Number(v);
  return v.trim() !== "" && Number.isFinite(n) && n >= 0 && n <= 30 ? n : saved;
};

/** The people whose roles a draft changes (#298): theirs now, or [] for back to GitLab's. */
function roleChanges(
  saved: Record<string, TeamRole[]>,
  draft: Record<string, TeamRole[]>,
): Record<string, TeamRole[]> {
  const out: Record<string, TeamRole[]> = {};
  for (const [u, roles] of Object.entries(draft)) {
    if (changed(roles, saved[u] ?? [])) out[u] = roles;
  }
  for (const u of Object.keys(saved)) if (!(u in draft)) out[u] = [];
  return out;
}

/**
 * The roles someone's GitLab role gives (#298), with the draft's Reporters-and-Guests choice, so
 * the list follows that checkbox before it's saved. As `rolesOf` on the server.
 */
function gitlabDefaultRoles(gitlabRole: string, reportersAreStakeholders: boolean): TeamRole[] {
  if (gitlabRole === "Owner" || gitlabRole === "Maintainer")
    return ["product_owner", "facilitator"];
  if (gitlabRole === "Developer" || !reportersAreStakeholders) return ["developer"];
  return ["stakeholder"];
}

const DAY_OPTIONS = (
  <>
    <option value="last">The sprint's last day</option>
    <option value="first">The first day of the next sprint</option>
    {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d, i) => (
      <option key={d} value={i}>
        {d} of the sprint's last week
      </option>
    ))}
  </>
);
const ritualDay = (v: string): RitualDay => (v === "last" || v === "first" ? v : Number(v));
const refinementDay = (v: string): RefinementDay => (v === "none" || v === "mid" ? v : Number(v));

/** Retros & sessions (#258): how often and when, and the checklist to get ready (#204). */
export function RitualsSection({ group, settings, editable, onSaved }: SectionProps) {
  const c = settings.cadence;
  const { draft, set, dirty, undo } = useDraft({
    retroEvery: String(c.retroEvery),
    retroDay: String(c.retroDay),
    sessionEvery: String(c.sessionEvery),
    sessionDay: String(c.sessionDay),
    retroAnonymous: c.retroAnonymous,
    retroVoting: c.retroVoting,
    retroOrder: c.retroOrder,
    retroCardsWhileWriting: c.retroCardsWhileWriting,
    retroSteps: c.retroSteps,
    retroActionIssues: c.retroActionIssues,
    refinementDay: String(c.refinementDay),
    prepDays: String(settings.prep.daysBefore),
    prepItems: settings.prep.items as PrepItem[],
  });
  const setItem = (i: number, change: Partial<PrepItem>) =>
    set({ prepItems: draft.prepItems.map((x, j) => (j === i ? { ...x, ...change } : x)) });
  const cadence = (k: "retro" | "session", name: string) => (
    <Group title={name === "Retro" ? "Retros" : "Sprint sessions"}>
      <div className="grid gap-4 sm:grid-cols-[10rem_minmax(0,1fr)]">
        <Field label="Every … sprints">
          {(id) => (
            <Input
              id={id}
              type="number"
              min={1}
              max={6}
              value={draft[`${k}Every`]}
              onChange={(e) => set({ [`${k}Every`]: e.target.value })}
            />
          )}
        </Field>
        <Field label="On">
          {(id) => (
            <select
              id={id}
              className={SELECT}
              value={draft[`${k}Day`]}
              onChange={(e) => set({ [`${k}Day`]: e.target.value })}
            >
              {DAY_OPTIONS}
            </select>
          )}
        </Field>
      </div>
    </Group>
  );
  return (
    <SectionForm
      title="Retros & sessions"
      editable={editable}
      dirty={dirty}
      onUndo={undo}
      onSave={async () => {
        onSaved(
          await patchSettings(group, {
            cadence: {
              retroEvery: everyOf(draft.retroEvery),
              retroDay: ritualDay(draft.retroDay),
              sessionEvery: everyOf(draft.sessionEvery),
              sessionDay: ritualDay(draft.sessionDay),
              retroAnonymous: draft.retroAnonymous,
              retroVoting: draft.retroVoting,
              retroOrder: draft.retroOrder,
              retroCardsWhileWriting: draft.retroCardsWhileWriting,
              retroSteps: draft.retroSteps,
              retroActionIssues: draft.retroActionIssues,
              refinementDay: refinementDay(draft.refinementDay),
            },
            prep: {
              // A cleared field keeps what was saved; otherwise a whole number of days, 0 to 10.
              daysBefore: wholeIn(draft.prepDays, 0, 10, settings.prep.daysBefore),
              // Blank items are left out; an empty list turns the checklist off.
              items: draft.prepItems
                .map((i) => ({ ...i, text: i.text.trim() }))
                .filter((i) => i.text),
            },
          }),
        );
      }}
    >
      {cadence("retro", "Retro")}
      <Check
        label="New retros hide who wrote each card"
        hint="Off: cards show their author. The lead can change it during a retro: showing names applies to cards written from then on; hiding them hides every name."
        checked={draft.retroAnonymous}
        onChange={(v) => set({ retroAnonymous: v })}
      />
      <Check
        label="Committed retro actions also become GitLab issues"
        hint="Off: actions are kept in OpenRituals, with their owner and due date, and the next retro checks each. On: committing also files each as an issue, labelled retro."
        checked={draft.retroActionIssues}
        onChange={(v) => set({ retroActionIssues: v })}
      />
      <Check
        label="The lead moves everyone's screen from step to step"
        hint="Off (the default): each retro step is a tab anyone opens, for a team in one room or on a shared screen; only revealing cards, ending a dot vote and committing are done together. On: for a team on their own screens, the lead moves the retro and everyone follows. New retros follow this."
        checked={draft.retroSteps === "lead"}
        onChange={(v) => set({ retroSteps: v ? "lead" : "free" })}
      />
      <Check
        label="Show everyone's cards while writing"
        hint="Off: others' cards show only once the team votes or decides, so nobody is swayed by what's already there. Authors follow the retro's own setting either way."
        checked={draft.retroCardsWhileWriting === "shown"}
        onChange={(v) => set({ retroCardsWhileWriting: v ? "shown" : "hidden" })}
      />
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-sm font-semibold">The retro's first two steps (#374)</legend>
        {(
          [
            [
              "last_actions_first",
              "Last retro's actions, then write",
              "The retro starts with last retro's actions, then everyone writes their cards.",
            ],
            [
              "write_first",
              "Write first, then last retro's actions",
              "Everyone writes their cards on their own before the session; the session starts by going through last retro's actions together. New retros only.",
            ],
          ] as const
        ).map(([value, label, hint]) => (
          <label key={value} className="flex min-h-11 cursor-pointer items-start gap-2 py-1">
            <input
              type="radio"
              name="retro-order"
              className="mt-1 size-5"
              checked={draft.retroOrder === value}
              onChange={() => set({ retroOrder: value })}
            />
            <span>
              <span className="font-medium">{label}</span>
              <span className="block text-sm text-muted-foreground">{hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-sm font-semibold">The retro's third step (#345)</legend>
        {(
          [
            [
              "decide",
              "Decide together",
              "Face to face: someone presents each card, the team talks it through, and a lead records whether the team agrees.",
            ],
            [
              "dots",
              "Dot votes",
              "Each person has 3 votes for what to discuss first. Suits larger teams with more cards than time.",
            ],
          ] as const
        ).map(([value, label, hint]) => (
          <label key={value} className="flex min-h-11 cursor-pointer items-start gap-2 py-1">
            <input
              type="radio"
              name="retro-voting"
              className="mt-1 size-5"
              checked={draft.retroVoting === value}
              onChange={() => set({ retroVoting: value })}
            />
            <span>
              <span className="font-medium">{label}</span>
              <span className="block text-sm text-muted-foreground">{hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {cadence("session", "Sprint session")}
      <Group
        title="Refinement meeting"
        hint="Refinement is mostly prep work on Rituals → Review, its Refine next sprint step. Some teams also meet once a sprint to go through the next sprint's issues together: pick a day a few days before your sprint session. Today shows the meeting when it's next; a day off moves it to the working day before (or after, if there's none in the sprint)."
      >
        <Field label="On">
          {(id) => (
            <select
              id={id}
              className={SELECT}
              value={draft.refinementDay}
              onChange={(e) => set({ refinementDay: e.target.value })}
            >
              <option value="none">No meeting</option>
              <option value="mid">The middle of the sprint</option>
              {["Mon", "Tue", "Wed", "Thu", "Fri"].map((d, i) => (
                <option key={d} value={i}>
                  The sprint's last {d}
                </option>
              ))}
            </select>
          )}
        </Field>
      </Group>
      <Group
        title="Getting ready for the sprint session"
        hint="A checklist on Today in the days before the next retro or sprint session, each person ticking off their own. Built-in items whose text is unchanged check themselves against the sprint. Remove every item to turn it off."
      >
        <Field
          label="Shows this many working days before"
          hint="Each person's own: leave, public holidays and days they don't work aren't counted; a half day is. It also shows on days off right before the first one, and someone away right before the session sees it before they go."
        >
          {(id) => (
            <Input
              id={id}
              type="number"
              min={0}
              max={10}
              className="max-w-28"
              value={draft.prepDays}
              onChange={(e) => set({ prepDays: e.target.value })}
            />
          )}
        </Field>
        {/* Each item: its text on one line, then who, which part and where, side by side. */}
        <ol className="flex flex-col divide-y divide-border border-y border-border">
          {draft.prepItems.map((item, i) => {
            const fid = `${group}-prep-${item.id}`;
            const label = (what: string, field: string) => (
              <label htmlFor={`${fid}-${field}`} className="text-[13px] text-ink-2">
                {what}
                <span className="sr-only"> (item {i + 1})</span>
              </label>
            );
            return (
              <li
                key={item.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-2 gap-y-2 py-3 sm:grid-cols-[repeat(3,minmax(0,1fr))_auto]"
              >
                <div className="flex flex-col gap-1 sm:col-span-3">
                  {label(`Item ${i + 1}`, "text")}
                  <Input
                    id={`${fid}-text`}
                    value={item.text}
                    maxLength={200}
                    title={item.text}
                    onChange={(e) => setItem(i, { text: e.target.value })}
                  />
                </div>
                <div className="col-span-2 flex flex-col gap-1 sm:col-span-1 sm:row-start-2">
                  {label("For", "who")}
                  <select
                    id={`${fid}-who`}
                    className={SELECT}
                    value={item.who}
                    onChange={(e) => setItem(i, { who: e.target.value as PrepWho })}
                  >
                    {PREP_WHO.map((w) => (
                      <option key={w} value={w}>
                        {PREP_WHO_NAMES[w]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="col-span-2 flex flex-col gap-1 sm:col-span-1 sm:row-start-2">
                  {label("Prepares", "part")}
                  <select
                    id={`${fid}-part`}
                    className={SELECT}
                    value={item.part ?? ""}
                    onChange={(e) =>
                      setItem(i, {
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
                </div>
                <div className="col-span-2 flex flex-col gap-1 sm:col-span-1 sm:row-start-2">
                  {label("Done in", "link")}
                  <select
                    id={`${fid}-link`}
                    className={SELECT}
                    value={item.link ?? ""}
                    onChange={(e) =>
                      setItem(i, {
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
                </div>
                <Button
                  type="button"
                  variant="outline"
                  className="col-start-2 row-start-1 min-h-11 sm:col-start-4"
                  onClick={() => set({ prepItems: draft.prepItems.filter((_, j) => j !== i) })}
                >
                  Remove<span className="sr-only"> item {i + 1}</span>
                </Button>
              </li>
            );
          })}
        </ol>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={draft.prepItems.length >= 20}
            onClick={() =>
              set({
                prepItems: [
                  ...draft.prepItems,
                  {
                    id: `item-${Date.now().toString(36)}`,
                    text: "",
                    who: "everyone",
                    link: null,
                    part: null,
                  },
                ],
              })
            }
          >
            Add an item
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="min-h-11"
            onClick={() => set({ prepItems: DEFAULT_PREP_ITEMS })}
          >
            Back to the suggested list
          </Button>
        </div>
      </Group>
    </SectionForm>
  );
}

/** Health signals (#258): status labels (#23) and the amber and red thresholds (#20). */
export function HealthSection({ group, settings, editable, onSaved }: SectionProps) {
  const r = settings.rag;
  const { draft, set, dirty, undo } = useDraft({
    labels: Object.fromEntries(
      TICKET_STATUSES.map((st) => [st, settings.statusLabels[st].join(", ")]),
    ) as Record<(typeof TICKET_STATUSES)[number], string>,
    amberOverdueTickets: String(r.amberOverdueTickets),
    amberLoad: String(r.amberLoad),
    redLoad: String(r.redLoad),
    redUnfit: r.redUnfit,
    redBlocked: r.redBlocked,
    amberWaitingDays: String(r.amberWaitingDays),
    flagUnestimated: r.amberUnestimatedHours !== null,
    amberUnestimatedHours: String(r.amberUnestimatedHours ?? 4),
  });
  const num = (
    label: string,
    key:
      | "amberOverdueTickets"
      | "amberLoad"
      | "redLoad"
      | "amberWaitingDays"
      | "amberUnestimatedHours",
    hint: string,
    whole = false,
    range: [number, number] = whole ? [1, 100] : [0.1, 10],
  ) => (
    <Field label={label} hint={hint}>
      {(id, h) => (
        <Input
          id={id}
          type="number"
          min={range[0]}
          max={range[1]}
          step={whole ? 1 : "any"}
          required
          className="max-w-40"
          aria-describedby={h}
          value={draft[key]}
          onChange={(e) => set({ [key]: e.target.value })}
        />
      )}
    </Field>
  );
  return (
    <SectionForm
      title="Health signals"
      editable={editable}
      dirty={dirty}
      onUndo={undo}
      onSave={async () => {
        onSaved(
          await patchSettings(group, {
            statusLabels: Object.fromEntries(
              TICKET_STATUSES.map((st) => [st, splitLabels(draft.labels[st])]),
            ),
            rag: {
              amberOverdueTickets: Number(draft.amberOverdueTickets),
              amberLoad: Number(draft.amberLoad),
              redLoad: Number(draft.redLoad),
              redUnfit: draft.redUnfit,
              redBlocked: draft.redBlocked,
              amberWaitingDays: Number(draft.amberWaitingDays),
              amberUnestimatedHours: draft.flagUnestimated
                ? Number(draft.amberUnestimatedHours)
                : null,
            },
          }),
        );
      }}
    >
      <Group
        title="Status labels"
        hint="The GitLab labels that mean each status, comma-separated, any case. Waiting means the next step is with someone outside the team (a review, a reply, an approval): it isn't overdue or blocked, and asks for a follow-up once it goes quiet. On Free a ticket can carry two at once; Health flags tickets that do. A closed ticket is always done."
      >
        <div className="grid gap-4 sm:grid-cols-2">
          {TICKET_STATUSES.map((st) => (
            <Field key={st} label={STATUS_NAMES[st]}>
              {(id) => (
                <Input
                  id={id}
                  value={draft.labels[st]}
                  placeholder="none"
                  onChange={(e) => set({ labels: { ...draft.labels, [st]: e.target.value } })}
                />
              )}
            </Field>
          ))}
        </div>
      </Group>
      <Group title="Amber" hint="Someone's tickets look at risk.">
        {/* Nothing is past due where the due date is the day it was finished (#533). */}
        {settings.planning.dueDateMeans === "plan" &&
          num(
            "Tickets past their due date",
            "amberOverdueTickets",
            "Amber once this many of someone's tickets are past due.",
            true,
          )}
        {num(
          "Work left compared with days left (×)",
          "amberLoad",
          "Amber when someone's work left is more than this many times their days left. 1: exactly full.",
        )}
        {num(
          "Days a waiting ticket can go without a change",
          "amberWaitingDays",
          "After this many days with no change in GitLab, a waiting ticket asks for a follow-up: amber here, and on its person's Today. 0: never.",
          true,
          [0, 90],
        )}
        <Check
          label="Amber when a ticket has no time estimate"
          checked={draft.flagUnestimated}
          onChange={(v) => set({ flagUnestimated: v })}
        />
        {draft.flagUnestimated &&
          num(
            "Hours a new ticket can go without an estimate",
            "amberUnestimatedHours",
            "Counted from when the ticket was created in GitLab; after that it's amber here and on its person's Today. 0: at once.",
            true,
            [0, 168],
          )}
      </Group>
      <Group title="Red" hint="Someone's sprint needs help now.">
        {num(
          "Work left compared with days left (×)",
          "redLoad",
          "Red when someone's work left is more than this many times their days left.",
        )}
        <Check
          label={
            settings.planning.dueDateMeans === "finished"
              ? "Red when a ticket can't be finished before the sprint ends"
              : "Red when a ticket can't be finished before it's due"
          }
          checked={draft.redUnfit}
          onChange={(v) => set({ redUnfit: v })}
        />
        <Check
          label="Red when a ticket is blocked"
          checked={draft.redBlocked}
          onChange={(v) => set({ redBlocked: v })}
        />
      </Group>
    </SectionForm>
  );
}

/** Assistance (#258): which helpers are on (#202). The connection itself is its own card. */
export function AssistSection({ group, settings, editable, onSaved }: SectionProps) {
  const { draft, set, dirty, undo } = useDraft(settings.assist);
  return (
    <SectionForm
      title="Assistance"
      editable={editable}
      dirty={dirty}
      onUndo={undo}
      onSave={async () => {
        onSaved(await patchSettings(group, { assist: draft }));
        forgetAssistStatus(group);
      }}
    >
      <Group
        title="Helpers"
        hint="Suggestions only: people decide, and nothing is written for them. Every request shows what was sent to the model."
      >
        <Check
          label="Goal coach: sprint goals in Planning, and the product goal in Settings"
          checked={draft.planning}
          onChange={(v) => set({ planning: v })}
        />
        <Check
          label="Tidy up in the standup form"
          checked={draft.standups}
          onChange={(v) => set({ standups: v })}
        />
        <Check
          label="Refine in replies, comments and the team conversation"
          checked={draft.messages}
          onChange={(v) => set({ messages: v })}
        />
        <Check
          label="Help me write my retro notes (each person's own sprint)"
          checked={draft.retros}
          onChange={(v) => set({ retros: v })}
        />
        <Check
          label="Suggest what to do for someone amber or red on Health (on by default)"
          hint="Sends that person's sprint (their reasons, capacity and tickets) when a lead or they ask."
          checked={draft.health}
          onChange={(v) => set({ health: v })}
        />
        <Check
          label="Send people's names"
          hint="Otherwise they're replaced: Person A, Person B…"
          checked={draft.includeNames}
          onChange={(v) => set({ includeNames: v })}
        />
      </Group>
    </SectionForm>
  );
}

/** Agents (#258): what agents may do as a person, kind by kind (#128). */
export function AgentsSection({ group, settings, editable, onSaved }: SectionProps) {
  const a = settings.agents;
  const { draft, set, dirty, undo } = useDraft({
    writes: a.writes,
    draftExpiryDays: String(a.draftExpiryDays),
  });
  return (
    <SectionForm
      title="Agent rules"
      editable={editable}
      dirty={dirty}
      onUndo={undo}
      onSave={async () => {
        onSaved(
          await patchSettings(group, {
            agents: {
              writes: draft.writes,
              draftExpiryDays: wholeIn(draft.draftExpiryDays, 1, 30, a.draftExpiryDays),
            },
          }),
        );
      }}
    >
      <Group
        title="What agents may do"
        hint={
          // How rules and tokens combine (#526), in plain words.
          "For the whole team, set by leads: for each kind of write to GitLab or chat, whether anyone's agent does it at once, waits for its person's approval in their Inbox, or can't. \"At once\" also needs that person's token to allow it (\"Also write to GitLab and chat\"). With a token that can only change things in OpenRituals it waits for approval; a read-only token can't write at all."
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          {DRAFT_KINDS.map((kind) => (
            <Field key={kind} label={`${DRAFT_KIND_NAME[kind]}s`}>
              {(id) => (
                <select
                  id={id}
                  className={SELECT}
                  value={draft.writes[kind]}
                  onChange={(e) =>
                    set({
                      writes: { ...draft.writes, [kind]: e.target.value as AgentWriteMode },
                    })
                  }
                >
                  {AGENT_WRITE_MODES.map((m) => (
                    <option key={m} value={m}>
                      {AGENT_WRITE_MODE_NAME[m]}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          ))}
        </div>
        <Field label="Drafts expire after (days)" hint="How long a draft waits for approval.">
          {(id, hint) => (
            <Input
              id={id}
              type="number"
              min={1}
              max={30}
              className="max-w-28"
              aria-describedby={hint}
              value={draft.draftExpiryDays}
              onChange={(e) => set({ draftExpiryDays: e.target.value })}
            />
          )}
        </Field>
      </Group>
    </SectionForm>
  );
}

/**
 * Attachments (#506): the team's limits, for leads to change; the space used, by person, for
 * leads; and your own files in the team, to delete.
 */
export function AttachmentsSection({ group, settings, editable, onSaved }: SectionProps) {
  const { draft, set, dirty, undo } = useDraft(settings.attachments);
  const status = useAttachmentStatus(group);
  const instanceMax = status?.instanceMaxFileMb ?? null;
  const number = (
    label: string,
    hint: string,
    key: "maxFileMb" | "maxPerItem" | "personMb" | "teamMb" | "keepDays",
    min: number,
    max: number,
  ) => (
    <Field label={label} hint={hint}>
      {(id, hintId) => (
        <Input
          id={id}
          type="number"
          min={min}
          max={max}
          step={1}
          aria-describedby={hintId}
          value={draft[key]}
          onChange={(e) => set({ [key]: Math.round(Number(e.target.value)) })}
        />
      )}
    </Field>
  );
  return (
    <>
      {status && !status.storage && (
        <p className="rounded-xl border border-border bg-card px-4 py-3">
          File attachments need storage, which this instance doesn't have yet: whoever runs it sets
          an S3-compatible bucket (see the configuration docs). These settings apply once it does.
        </p>
      )}
      <SectionForm
        title="Attachments"
        editable={editable}
        dirty={dirty}
        onUndo={undo}
        onSave={async () => {
          onSaved(await patchSettings(group, { attachments: draft }));
          forgetAttachmentStatus(group);
        }}
      >
        <Group
          title="Files"
          hint="People attach files to standup updates, replies and comments, and the team conversation. Only the team's people can open them."
        >
          <Check
            label="People can attach files"
            checked={draft.enabled}
            onChange={(v) => set({ enabled: v })}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            {number(
              "Largest file (MB)",
              instanceMax
                ? `This instance allows at most ${instanceMax} MB.`
                : "This instance sets its own cap too.",
              "maxFileMb",
              1,
              instanceMax ?? 100,
            )}
            {number("Files per update, reply or message", "Up to 20.", "maxPerItem", 1, 20)}
            {number(
              "Space per person (MB)",
              "All of one person's files in the team.",
              "personMb",
              1,
              100_000,
            )}
            {number("Space for the team (MB)", "All the team's files.", "teamMb", 1, 1_000_000)}
            {number(
              "Keep files for (days)",
              "From upload; then the file is deleted and its link says it expired. 0 keeps them. A change applies to files uploaded after it.",
              "keepDays",
              0,
              3650,
            )}
          </div>
        </Group>
        <Group
          title="Kinds of file"
          hint="Others are refused. SVG and web pages never are allowed."
        >
          {ATTACHMENT_KINDS.map((k) => (
            <Check
              key={k}
              label={ATTACHMENT_KIND_NAMES[k]}
              checked={draft.kinds.includes(k)}
              onChange={(v) =>
                set({
                  kinds: v
                    ? ATTACHMENT_KINDS.filter((x) => x === k || draft.kinds.includes(x))
                    : draft.kinds.filter((x) => x !== k),
                })
              }
            />
          ))}
        </Group>
      </SectionForm>
      {status?.storage && <AttachmentSpace group={group} lead={editable} />}
    </>
  );
}

/** The space files take, and your own files to delete (#506). */
function AttachmentSpace({ group, lead }: { group: string; lead: boolean }) {
  const [status, setStatus] = useState<AttachmentStatus | null>(null);
  const [usage, setUsage] = useState<AttachmentUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Said beside what they're about, keeping the rest usable (#515 review).
  const [usageError, setUsageError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    setUsageError(null);
    const g = encodeURIComponent(group);
    fetchParsed(`/api/v1/attachments?group=${g}`, (v) => AttachmentStatusSchema.parse(v))
      .then((s) => live && setStatus(s))
      .catch((err: Error) => live && setError(err.message));
    if (lead) {
      fetchParsed(`/api/v1/attachments/usage?group=${g}`, (v) => AttachmentUsageSchema.parse(v))
        .then((u) => live && setUsage(u))
        .catch((err: Error) => live && setUsageError(err.message));
    }
    return () => {
      live = false;
    };
  }, [group, lead, n]);
  if (error) {
    return (
      <p role="alert" className="text-sm text-warn-ink">
        {error}
      </p>
    );
  }
  if (!status) return <p className="text-muted-foreground">Loading files…</p>;
  const { limits, used } = status;
  return (
    <section className={CARD} aria-labelledby={`${group}-files-h`}>
      <h4 id={`${group}-files-h`} className="font-semibold">
        Space used
      </h4>
      <p className="text-sm">
        You: {sizeText(used.mine)} of {limits.personMb} MB. The team: {sizeText(used.team)} of{" "}
        {limits.teamMb} MB.
      </p>
      {lead && usageError && (
        <p role="alert" className="text-sm text-warn-ink">
          Space by person couldn't be loaded: {usageError}{" "}
          <Button variant="link" className="min-h-11 px-0" onClick={() => setN((x) => x + 1)}>
            Try again
          </Button>
        </p>
      )}
      {lead && usage && usage.people.length > 0 && (
        <table className="mt-2 w-full max-w-md text-sm">
          <caption className="sr-only">Space used by each person</caption>
          <thead>
            <tr className="text-left text-muted-foreground">
              <th className="py-1 font-normal">Person</th>
              <th className="py-1 font-normal">Files</th>
              <th className="py-1 font-normal">Space</th>
            </tr>
          </thead>
          <tbody>
            {usage.people.map((p) => (
              <tr key={p.gitlabUserId} className="border-t border-border">
                <td className="py-1">{p.name ?? "Someone no longer in the team"}</td>
                <td className="py-1">{p.files}</td>
                <td className="py-1">{sizeText(p.bytes)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h4 className="mt-4 font-semibold">Your files</h4>
      {deleteError && (
        <p role="alert" className="text-sm text-warn-ink">
          {deleteError}
        </p>
      )}
      {status.files.length === 0 ? (
        <p className="text-sm text-muted-foreground">None in this team.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {status.files.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-x-3 py-1 text-sm">
              <a href={f.url} className="text-primary underline">
                {f.name}
              </a>
              <span className="text-muted-foreground">
                {sizeText(f.size)} · {f.attached ? "attached" : "not attached yet"}
                {f.expiresAt && ` · kept until ${new Date(f.expiresAt).toLocaleDateString()}`}
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto min-h-11"
                aria-label={`Delete ${f.name}`}
                onClick={async () => {
                  if (
                    !window.confirm(
                      `Delete ${f.name}? Where it's attached, its link stops working.`,
                    )
                  )
                    return;
                  setDeleteError(null);
                  try {
                    await send(
                      "DELETE",
                      `/api/v1/attachments/${f.id}?group=${encodeURIComponent(group)}`,
                    );
                    forgetAttachmentStatus(group);
                    setN((x) => x + 1);
                  } catch (err) {
                    setDeleteError(`${f.name} wasn't deleted: ${(err as Error).message}`);
                  }
                }}
              >
                Delete
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
