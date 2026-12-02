import {
  AvailabilityResponseSchema,
  type HealthPerson,
  HealthResponseSchema,
  type Milestone,
  MilestonesResponseSchema,
  type RagLevel,
  type SprintItem,
  SprintResponseSchema,
  type Standup,
  type StandupFeed,
  StandupFeedSchema,
  type StandupPosted,
  StandupPostedSchema,
  type TeamIntegrations,
  TeamIntegrationsSchema,
} from "@openrituals/shared";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { fetchParsed, send } from "./api.js";
import { LEVEL_LABEL } from "./healthLayout.js";
import { ReminderSetting } from "./Reminders.js";
import { localToday } from "./Roadmap.js";
import { currentSprint, dayLabel, MARK, offReason } from "./standupLayout.js";

interface Context {
  milestone: Milestone | null;
  items: SprintItem[];
  suggestion: HealthPerson | null;
  off: string | null;
  integrations: TeamIntegrations | null;
}

/** Today (#24): post your standup, and see the team's. */
export function TodayPage({ group, myId }: { group: string; myId: number }) {
  const today = localToday();
  const [feed, setFeed] = useState<StandupFeed | null>(null);
  const [context, setContext] = useState<Context | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const loadFeed = useCallback(() => {
    const n = seq.current;
    fetchParsed(`/api/v1/standups?${new URLSearchParams({ group, today })}`, (v) =>
      StandupFeedSchema.parse(v),
    )
      .then((v) => n === seq.current && setFeed(v))
      .catch((err: Error) => n === seq.current && setError(err.message));
  }, [group, today]);

  useEffect(() => {
    if (!group) return;
    const n = ++seq.current;
    setFeed(null);
    setContext(null);
    setError(null);
    loadFeed();
    // What the form needs: the sprint, your tickets in it, what the tickets say, and whether
    // you're working today. Each part is optional; the form works without it.
    (async () => {
      try {
        const g = encodeURIComponent(group);
        const milestones = await fetchParsed(`/api/v1/milestones?group=${g}`, (v) =>
          MilestonesResponseSchema.parse(v),
        ).catch(() => null);
        const milestone = currentSprint(milestones?.milestones ?? [], today);
        const q = milestone && new URLSearchParams({ group, milestone: milestone.id, today });
        const [sprint, health, availability, integrations] = await Promise.all([
          q
            ? fetchParsed(`/api/v1/sprint?${q}`, (v) => SprintResponseSchema.parse(v)).catch(
                () => null,
              )
            : null,
          q
            ? fetchParsed(`/api/v1/health?${q}`, (v) => HealthResponseSchema.parse(v)).catch(
                () => null,
              )
            : null,
          fetchParsed(
            `/api/v1/availability?${new URLSearchParams({ group, from: today, to: today })}`,
            (v) => AvailabilityResponseSchema.parse(v),
          ).catch(() => null),
          fetchParsed(`/api/v1/team-integrations?group=${g}`, (v) =>
            TeamIntegrationsSchema.parse(v),
          ).catch(() => null),
        ]);
        if (n !== seq.current) return;
        setContext({
          milestone,
          items: sprint?.sprint.items.filter((i) => i.state === "open") ?? [],
          suggestion: health?.people.find((p) => p.gitlabUserId === myId) ?? null,
          off: availability ? offReason(availability, myId, today) : null,
          integrations,
        });
      } catch (err) {
        // The form still works without its context; say what went wrong.
        if (n === seq.current) {
          setError((err as Error).message);
          setContext({
            milestone: null,
            items: [],
            suggestion: null,
            off: null,
            integrations: null,
          });
        }
      }
    })();
  }, [group, today, myId, loadFeed]);

  const mine = feed?.entries.find((e) => e.gitlabUserId === myId && e.date === today) ?? null;

  return (
    <section aria-labelledby="today-h" style={{ marginTop: 32 }}>
      <h2 id="today-h" style={{ fontSize: 20 }}>
        Today
      </h2>
      {!group && <p>Choose a GitLab group above.</p>}
      {error && <p role="alert">{error}</p>}
      {group && context && feed && (
        <StandupForm
          key={`${group}:${today}`}
          group={group}
          today={today}
          context={context}
          existing={mine}
          onPosted={loadFeed}
        />
      )}
      {group && (!context || !feed) && !error && <p>Loading today…</p>}
      {feed && <TeamFeed feed={feed} />}
      {group && <ReminderSetting group={group} />}
      {context?.integrations?.editable && (
        <ChatSetting
          group={group}
          current={context.integrations.chat.url}
          onSaved={(url) =>
            setContext((c) =>
              c?.integrations
                ? {
                    ...c,
                    integrations: { ...c.integrations, chat: { configured: Boolean(url), url } },
                  }
                : c,
            )
          }
        />
      )}
    </section>
  );
}

function StandupForm({
  group,
  today,
  context,
  existing,
  onPosted,
}: {
  group: string;
  today: string;
  context: Context;
  existing: Standup | null;
  onPosted: () => void;
}) {
  const id = useId();
  const suggested = context.suggestion?.level ?? null;
  const [notWorking, setNotWorking] = useState(existing?.notWorking ?? context.off !== null);
  const [tickets, setTickets] = useState<string[]>(existing?.tickets ?? []);
  const [done, setDone] = useState(existing?.done ?? "");
  const [next, setNext] = useState(existing?.next ?? "");
  const [blockers, setBlockers] = useState(existing?.blockers ?? "");
  const [rag, setRag] = useState<RagLevel | null>(existing?.rag ?? suggested);
  const [showAll, setShowAll] = useState(false);
  const [toChat, setToChat] = useState(false);
  const [toTickets, setToTickets] = useState(false);
  const chatReady = context.integrations?.chat.configured ?? false;
  const commentsReady = context.integrations?.comments.available ?? false;
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  const myUsername = context.suggestion?.username;
  const choices = context.items.filter(
    (i) =>
      showAll ||
      tickets.includes(i.ref) ||
      (myUsername ? i.assignees.some((a) => a.username === myUsername) : true),
  );

  const post = async () => {
    setBusy(true);
    setStatus("");
    try {
      const posted = StandupPostedSchema.parse(
        await send(
          "PUT",
          `/api/v1/standups/mine?${new URLSearchParams({
            group,
            date: today,
            tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
          })}`,
          {
            milestone: context.milestone?.id ?? null,
            tickets,
            done,
            next,
            blockers,
            rag: notWorking ? null : rag,
            notWorking,
            share: {
              chat: toChat && chatReady,
              comment: toTickets && commentsReady && !notWorking,
            },
          },
        ),
      );
      setStatus(postedMessage(posted));
      // Sharing is per post: an update shouldn't post to the chat or the tickets again.
      setToChat(false);
      setToTickets(false);
      onPosted();
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="su-form"
      aria-labelledby={`${id}-h`}
      onSubmit={(e) => {
        e.preventDefault();
        void post();
      }}
    >
      <h3 id={`${id}-h`} className="hl-h">
        Your standup{context.milestone ? ` · ${context.milestone.title}` : ""}
      </h3>
      {existing && (
        <p className="hl-muted">
          Posted at{" "}
          {new Date(existing.updatedAt).toLocaleTimeString("en-GB", {
            hour: "2-digit",
            minute: "2-digit",
          })}
          ; you can change it until the end of the day.
        </p>
      )}
      {context.off && (
        <p className="su-offnote">
          You're not working today: {context.off}. Nothing to post, and it won't count as missed.
        </p>
      )}
      <label className="av-check">
        <input
          type="checkbox"
          checked={notWorking}
          onChange={(e) => setNotWorking(e.target.checked)}
        />
        Not working today
      </label>

      {!notWorking && (
        <>
          <fieldset className="su-tickets">
            <legend>Tickets you touched</legend>
            {choices.length === 0 && (
              <p className="hl-muted">
                {context.milestone
                  ? "No open tickets of yours in this sprint."
                  : "No active sprint."}
              </p>
            )}
            {choices.map((i) => (
              <label key={i.ref} className="av-check">
                <input
                  type="checkbox"
                  checked={tickets.includes(i.ref)}
                  onChange={(e) =>
                    setTickets(
                      e.target.checked ? [...tickets, i.ref] : tickets.filter((t) => t !== i.ref),
                    )
                  }
                />
                <span>
                  <strong>{i.ref}</strong> {i.title}
                </span>
              </label>
            ))}
            {context.items.length > 0 && (
              <button type="button" className="su-link" onClick={() => setShowAll(!showAll)}>
                {showAll ? "Only my tickets" : "Show everyone's tickets"}
              </button>
            )}
          </fieldset>
          <TextArea label="Done" value={done} onChange={setDone} />
          <TextArea label="Next" value={next} onChange={setNext} />
          <TextArea label="Blockers" value={blockers} onChange={setBlockers} />
          <fieldset className="su-rag">
            <legend>Will your due dates hold?</legend>
            {context.suggestion && (
              <p className="hl-muted">
                The tickets say <strong>{LEVEL_LABEL[context.suggestion.level]}</strong>
                {context.suggestion.reasons.length
                  ? `: ${context.suggestion.reasons.map((r) => r.message).join("; ")}`
                  : ""}
                .
              </p>
            )}
            {(["green", "amber", "red"] as const).map((l) => (
              <label key={l} className="av-radio">
                <input
                  type="radio"
                  name={`${id}-rag`}
                  checked={rag === l}
                  onChange={() => setRag(l)}
                />
                {LEVEL_LABEL[l]}
                {l === suggested && <span className="hl-muted"> (suggested)</span>}
              </label>
            ))}
          </fieldset>
        </>
      )}
      <fieldset className="su-share">
        <legend>Also share it (optional)</legend>
        <label className="av-check">
          <input
            type="checkbox"
            checked={toChat && chatReady}
            disabled={!chatReady}
            onChange={(e) => setToChat(e.target.checked)}
          />
          Post to the team's chat
          {!chatReady && (
            <span className="hl-muted"> (a lead can add the chat's webhook below)</span>
          )}
        </label>
        <label className="av-check">
          <input
            type="checkbox"
            checked={toTickets && commentsReady}
            disabled={!commentsReady || notWorking}
            onChange={(e) => setToTickets(e.target.checked)}
          />
          Comment on the picked tickets in GitLab
          {!commentsReady && (
            <span className="hl-muted"> (needs OpenRituals to have write access to GitLab)</span>
          )}
        </label>
      </fieldset>
      <div className="su-post">
        <button type="submit" className="av-primary" disabled={busy || (!notWorking && !rag)}>
          {existing ? "Update standup" : "Post standup"}
        </button>
        <span aria-live="polite" className="hl-muted">
          {status}
        </span>
      </div>
    </form>
  );
}

/** "Posted." plus where it was shared, and anything that failed. */
export function postedMessage(p: StandupPosted): string {
  const parts = ["Posted."];
  if (p.shared.chat) {
    parts.push(
      p.shared.chat.ok ? "Sent to the chat." : `The chat post failed: ${p.shared.chat.error}`,
    );
  }
  const ok = p.shared.comments.filter((c) => c.ok).map((c) => c.ref);
  const bad = p.shared.comments.filter((c) => !c.ok);
  if (ok.length) parts.push(`Commented on ${ok.join(", ")}.`);
  for (const c of bad) parts.push(`No comment on ${c.ref}: ${c.error}.`);
  return parts.join(" ");
}

/** For leads: the chat's incoming webhook (a secret: anyone with it can post). */
function ChatSetting({
  group,
  current,
  onSaved,
}: {
  group: string;
  current: string | null;
  onSaved: (url: string | null) => void;
}) {
  const id = useId();
  const [url, setUrl] = useState(current ?? "");
  const [status, setStatus] = useState("");
  const save = async (value: string | null) => {
    setStatus("");
    try {
      await send("PATCH", `/api/v1/team-integrations?group=${encodeURIComponent(group)}`, {
        chatWebhookUrl: value,
      });
      setStatus(value ? "Saved. Standups can now be posted to the chat." : "Removed.");
      if (!value) setUrl("");
      onSaved(value);
    } catch (err) {
      setStatus((err as Error).message);
    }
  };
  return (
    <section aria-labelledby={`${id}-h`} className="hc">
      <h3 id={`${id}-h`}>Team chat</h3>
      <p className="hc-empty">
        An incoming webhook address (Slack, Mattermost, Rocket.Chat and others that take Slack's
        format). Only Maintainers and Owners see it.
      </p>
      <form
        className="cal-created-row"
        onSubmit={(e) => {
          e.preventDefault();
          void save(url.trim() || null);
        }}
      >
        <label htmlFor={`${id}-url`} className="sr-only">
          Chat webhook address
        </label>
        <input
          id={`${id}-url`}
          type="url"
          inputMode="url"
          placeholder="https://chat.example.com/hooks/…"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <button type="submit">Save</button>
        {current && (
          <button type="button" onClick={() => save(null)}>
            Remove
          </button>
        )}
      </form>
      <p className="hc-status" aria-live="polite">
        {status}
      </p>
    </section>
  );
}

function TextArea({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const id = useId();
  return (
    <div className="av-field su-text">
      <label htmlFor={id}>{label}</label>
      <textarea
        id={id}
        value={value}
        maxLength={2000}
        rows={2}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

function TeamFeed({ feed }: { feed: StandupFeed }) {
  const byId = new Map(feed.people.map((p) => [p.gitlabUserId, p]));
  const todays = feed.entries.filter((e) => e.date === feed.today);
  return (
    <section aria-labelledby="su-team-h">
      <h3 id="su-team-h" className="hl-h">
        Team
      </h3>
      <div className="cap-scroll">
        <table className="cap-table su-record">
          <caption className="sr-only">Standups over the last five working days</caption>
          <thead>
            <tr>
              <th scope="col">Person</th>
              {feed.days.map((d) => (
                <th key={d} scope="col">
                  {dayLabel(d)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {feed.people.map((p) => (
              <tr key={p.gitlabUserId}>
                <th scope="row">{p.name}</th>
                {p.marks.map((m, i) => (
                  <td key={feed.days[i]} className={`su-mark su-${m}`}>
                    <span aria-hidden="true">{MARK[m].symbol}</span>
                    <span className="sr-only">{MARK[m].label}</span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="av-legend" aria-label="Legend">
        {(["posted", "missed", "not_working", "off", "due"] as const).map((m) => (
          <li key={m}>
            <span className={`av-swatch su-${m}`}>{MARK[m].symbol}</span>
            {MARK[m].label}
          </li>
        ))}
      </ul>
      {todays.length === 0 && <p className="hl-muted">No standups posted today yet.</p>}
      <ul className="hl-people">
        {todays.map((e) => (
          <li key={e.gitlabUserId} className="hl-person">
            <div className="hl-person-head">
              <strong>{byId.get(e.gitlabUserId)?.name ?? "Someone"}</strong>
              {e.rag && <span className={`rag rag-${e.rag}`}>{LEVEL_LABEL[e.rag]}</span>}
              {e.notWorking && <span className="hl-muted">Not working today</span>}
            </div>
            {e.tickets.length > 0 && <p className="su-refs">{e.tickets.join(", ")}</p>}
            {e.done && (
              <p>
                <strong>Done:</strong> {e.done}
              </p>
            )}
            {e.next && (
              <p>
                <strong>Next:</strong> {e.next}
              </p>
            )}
            {e.blockers && (
              <p>
                <strong>Blockers:</strong> {e.blockers}
              </p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
