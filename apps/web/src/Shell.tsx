import {
  type AgentWriteMode,
  DRAFT_KINDS,
  type DraftKind,
  describeDays,
  type Meta,
  type RitualDay,
  STATUS_NAMES,
  type TeamSettings,
  TeamSettingsSchema,
  TICKET_STATUSES,
} from "@openrituals/shared";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { fetchParsed } from "./api.js";
import { EditionFeatures, editionText, useEdition } from "./Edition.js";
import { LlmConnectionCard } from "./LlmConnection.js";
import { TeamSettingsDialog } from "./TeamSettings.js";
import { TimeOffTypesCard } from "./TimeOffTypes.js";

const CARD = "flex flex-col gap-2.5 rounded-xl border border-border bg-card p-4";
const CHIP = "rounded bg-muted px-2 py-0.5 font-mono text-xs text-ink-2";

/** One "name: value" row of a card's list. */
function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

const DAY_NAME = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
/** "every sprint, on its last day", "every 2 sprints, Thu of its last week". */
const ritualCadence = (every: number, day: RitualDay) =>
  `${every === 1 ? "every sprint" : `every ${every} sprints`}, ${day === "last" ? "on its last day" : day === "first" ? "on the first day of the next sprint" : `${DAY_NAME[day]} of its last week`}`;

const AGENT_KIND_PLURAL: Record<DraftKind, string> = {
  chat_post: "chat posts",
  ticket_comment: "ticket comments",
  gitlab_issue: "GitLab issues",
  gitlab_change: "GitLab changes",
  gitlab_milestone: "new sprints",
};

const AGENT_SUMMARY: Record<AgentWriteMode, string> = {
  direct: "at once with write:direct",
  draft: "wait for approval",
  off: "not allowed",
};

/** "80%" from 0.8. */
const pct = (n: number) => `${Math.round(n * 1000) / 10}%`;
const onOff = (on: boolean) => (on ? "on" : "off");

/** The team's rules as shown on Settings, in plain words. */
export function ruleRows(s: TeamSettings): { name: string; value: string }[] {
  return [
    { name: "Planning load limit", value: pct(s.planning.loadLimit) },
    {
      name: "Spike timebox",
      value:
        s.planning.spikeCapDays === null
          ? "none"
          : `${s.planning.spikeCapDays} day${s.planning.spikeCapDays === 1 ? "" : "s"}`,
    },
    { name: "Product goal", value: s.planning.productGoal || "not set" },
    {
      name: "Amber when past due",
      value: `${s.rag.amberOverdueTickets} or more tickets`,
    },
    { name: "Amber when work left is over", value: `${s.rag.amberLoad} × days left` },
    { name: "Red when work left is over", value: `${s.rag.redLoad} × days left` },
    { name: "Red when a ticket can't fit", value: onOff(s.rag.redUnfit) },
    { name: "Red when a ticket is blocked", value: onOff(s.rag.redBlocked) },
    {
      name: "Standups",
      value: `${describeDays(s.standup.days)}${s.standup.time ? ` at ${s.standup.time}` : ""}${s.standup.timeZone ? ` (${s.standup.timeZone})` : ""}, ${s.standup.mode === "meeting" ? "a meeting" : "async"}`,
    },
    {
      name: "Assistance (LLM)",
      value:
        [
          s.assist.planning && "planning",
          s.assist.standups && "standups",
          s.assist.retros && "retros",
        ]
          .filter(Boolean)
          .join(", ") || "off",
    },
    {
      name: "Retros",
      value: ritualCadence(s.cadence.retroEvery, s.cadence.retroDay),
    },
    {
      name: "Sprint sessions",
      value: ritualCadence(s.cadence.sessionEvery, s.cadence.sessionDay),
    },
    {
      name: "Standups on tickets",
      value: s.standup.ticketComments ? "allowed" : "off",
    },
    {
      name: "Standup deadline",
      value: s.standup.postBy
        ? `${s.standup.postBy}${s.standup.timeZone ? ` ${s.standup.timeZone}` : ""}${
            s.standup.lateToLeads ? ", leads told who's late" : ""
          }`
        : "none",
    },
    {
      name: "Read receipts on updates",
      value: { auto: "automatic", manual: "manual (Seen button)", off: "off" }[
        s.standup.readReceipts
      ],
    },
    {
      name: "Reactions",
      value: s.standup.reactions.length ? s.standup.reactions.join(" ") : "off",
    },
    {
      name: "Done and Doing next required",
      value: s.standup.requireDoneNext ? "yes" : "no",
    },
    {
      name: "Red standups must say what would help",
      value: s.standup.requireHelpOnRed ? "yes" : "no, asked",
    },
    {
      name: "Accounts that aren't people",
      value: s.members.notPeople.length ? s.members.notPeople.join(", ") : "none",
    },
    ...DRAFT_KINDS.map((kind) => ({
      name: `Agents: ${AGENT_KIND_PLURAL[kind]}`,
      value: AGENT_SUMMARY[s.agents.writes[kind]],
    })),
    {
      name: "Drafts expire after",
      value: `${s.agents.draftExpiryDays} day${s.agents.draftExpiryDays === 1 ? "" : "s"}`,
    },
  ];
}

/** Team → Settings (rebuilt on the kit in #78): the GitLab connection and the team's rules. */
export function SettingsPage({ group, meta }: { group: string; meta: Meta }) {
  const [settings, setSettings] = useState<{ value: TeamSettings; editable: boolean } | null>(null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const ed = useEdition(group);
  const load = useCallback(() => {
    const n = ++seq.current;
    setSettings(null);
    setError(null);
    if (!group) return;
    fetchParsed(`/api/v1/team-settings?group=${encodeURIComponent(group)}`, (v) => {
      const o = v as { settings: unknown; editable?: unknown };
      return { value: TeamSettingsSchema.parse(o.settings), editable: Boolean(o.editable) };
    })
      .then((v) => n === seq.current && setSettings(v))
      .catch((err: Error) => n === seq.current && setError(err.message));
  }, [group]);
  useEffect(load, [load]);

  const pending = (
    <>
      {error && (
        <p role="alert" className="text-sm text-warn-ink">
          {error}
        </p>
      )}
      {!group && <p className="text-muted-foreground">Choose a team with the team switcher.</p>}
      {group && !settings && !error && <p className="text-muted-foreground">Loading…</p>}
    </>
  );

  return (
    <section aria-labelledby="settings-h" className="flex flex-col gap-4 pt-2">
      <h2 id="settings-h" className="text-[26px] font-bold">
        Settings
      </h2>
      {pending}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-4">
        <section aria-labelledby="gl-h" className={CARD}>
          <h3 id="gl-h" className="font-bold">
            GitLab connection
          </h3>
          <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-2">
            <Row name="Instance">
              <span className="font-mono text-xs">{meta.gitlabUrl ?? "not configured"}</span>
            </Row>
            <Row name="Sign-in">
              {meta.signIn.gitlab ? (
                <>
                  OAuth app · <span className="font-semibold text-ok">working</span>
                </>
              ) : (
                "not configured"
              )}
            </Row>
            <Row name="Version">
              {ed.edition ? (ed.edition.version ?? "unknown") : ed.error ? "unknown" : "…"}
            </Row>
            <Row name="Edition">
              {ed.edition ? (
                <>
                  <span className="font-semibold">{editionText(ed.edition).plan}</span>{" "}
                  <span className="text-muted-foreground">({editionText(ed.edition).how})</span>
                </>
              ) : ed.error ? (
                <>
                  Free <span className="text-muted-foreground">(couldn't detect)</span>
                </>
              ) : (
                "Detecting…"
              )}
            </Row>
            <Row name="Group">{group || "none chosen"}</Row>
            <Row name="OpenRituals">{meta.version}</Row>
          </dl>
          {ed.edition?.note && <p className="text-sm text-muted-foreground">{ed.edition.note}</p>}
          {ed.error && (
            <p role="alert" className="text-sm text-warn-ink">
              {ed.error}
            </p>
          )}
          <Button
            variant="outline"
            className="self-start"
            disabled={ed.busy}
            onClick={() => void ed.detectAgain()}
          >
            {ed.busy ? "Detecting…" : "Detect again"}
          </Button>
          <p aria-live="polite" className="sr-only">
            {ed.busy ? "" : ed.edition ? `Edition: ${editionText(ed.edition).plan}` : ""}
          </p>
        </section>

        <section aria-labelledby="st-h" className={CARD}>
          <h3 id="st-h" className="font-bold">
            Status labels
          </h3>
          <p className="text-[13px] text-muted-foreground">
            On Free, <code className="font-mono">status::</code> labels are ordinary labels, so
            GitLab won't stop a ticket having two. OpenRituals treats them as one status and Health
            flags tickets that have two.
          </p>
          {settings && (
            <dl className="flex flex-col gap-2">
              {TICKET_STATUSES.map((s) => (
                <div key={s} className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                  <dt className="w-24 flex-none text-ink-2">{STATUS_NAMES[s]}</dt>
                  <dd className="flex min-w-0 flex-wrap gap-1.5">
                    {s === "done" && <span className={CHIP}>closed</span>}
                    {settings.value.statusLabels[s].map((l) => (
                      <span key={l} className={CHIP}>
                        {l}
                      </span>
                    ))}
                    {s !== "done" && !settings.value.statusLabels[s].length && (
                      <span className="text-muted-foreground">none</span>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </section>

        <section aria-labelledby="rules-h" className={CARD}>
          <h3 id="rules-h" className="font-bold">
            Team rules
          </h3>
          {settings && (
            <>
              <dl className="flex flex-col">
                {ruleRows(settings.value).map((r) => (
                  <div
                    key={r.name}
                    className="flex items-baseline justify-between gap-3 border-b border-muted py-1.5 last:border-0"
                  >
                    <dt className="text-ink-2">{r.name}</dt>
                    <dd className="font-semibold whitespace-nowrap tabular-nums">{r.value}</dd>
                  </div>
                ))}
              </dl>
              {settings.editable ? (
                <Button variant="outline" className="self-start" onClick={() => setEditing(true)}>
                  Edit team settings
                </Button>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Maintainers and Owners can change these.
                </p>
              )}
            </>
          )}
        </section>

        {group && <TimeOffTypesCard key={group} group={group} />}
        {/* Leads only: the team's model for assistance (#202). */}
        {group && settings?.editable && (
          <LlmConnectionCard key={`llm:${group}`} group={group} className={CARD} />
        )}
      </div>
      <EditionFeatures edition={ed.edition} />
      {editing && settings && (
        <TeamSettingsDialog
          group={group}
          settings={settings.value}
          onClose={(saved) => {
            setEditing(false);
            if (saved) load();
          }}
        />
      )}
    </section>
  );
}
